package com.runflow2.app.data.ai

import com.runflow2.app.data.net.Api
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Structured events emitted by the RunFlow v2 AI Coach SSE stream
 * (`POST /api/ai/chat`).
 */
sealed interface SseEvent {
    data class SessionId(val sessionId: String) : SseEvent
    data class Token(val text: String) : SseEvent
    data class Thinking(val text: String) : SseEvent
    data class ToolStatus(
        val id: String,
        val name: String,
        val label: String,
        val status: String,
    ) : SseEvent
    data class Card(val rawJson: String) : SseEvent
    data class Error(val message: String, val code: String?) : SseEvent
    data object Done : SseEvent
}

/**
 * Incremental parser for the AI coach's SSE stream. Supports both the legacy
 * token-only API ([feed]/[finish]) and the full v2 event stream
 * ([feedEvents]/[finishEvents]) carrying `sessionId`, `token`, `thinking`,
 * `toolStatus`, `card`, `error`, and `[DONE]`. Chunks can split anywhere
 * (including mid-line and multi-byte), so partial input is buffered until
 * the next call.
 */
class SseParser {

    private var buffer = ""
    private var done = false

    /** Set when a payload carries {"error": "..."} — surfaced by the repository. */
    var errorPayload: String? = null
        private set

    /** Set when a payload carries {"errorCode": "..."}. */
    var errorCode: String? = null
        private set

    /** Feed a raw chunk; returns the token strings completed by this chunk. */
    fun feed(chunk: String): List<String> =
        feedEvents(chunk).mapNotNull { (it as? SseEvent.Token)?.text }

    /** Flush any final buffered line; returns any remaining token strings. */
    fun finish(): List<String> =
        finishEvents().mapNotNull { (it as? SseEvent.Token)?.text }

    /** Feed a raw chunk; returns all v2 [SseEvent]s completed by this chunk. */
    fun feedEvents(chunk: String): List<SseEvent> {
        if (done) return emptyList()
        buffer += chunk
        val events = mutableListOf<SseEvent>()
        val lines = buffer.split('\n')
        buffer = lines.last() // keep the trailing partial line
        for (line in lines.dropLast(1)) {
            events += parseLineEvents(line)
            if (done) break
        }
        return events
    }

    /** Flush any final buffered line (servers end with a newline; safety net). */
    fun finishEvents(): List<SseEvent> {
        if (done || buffer.isEmpty()) return emptyList()
        val last = buffer
        buffer = ""
        return parseLineEvents(last)
    }

    val isDone: Boolean get() = done

    private fun parseLineEvents(line: String): List<SseEvent> {
        val trimmed = line.trimEnd('\r')
        if (!trimmed.startsWith("data:")) return emptyList()
        val data = trimmed.removePrefix("data:").trim()
        if (data.isEmpty()) return emptyList()
        if (data == "[DONE]") {
            done = true
            return listOf(SseEvent.Done)
        }

        val events = mutableListOf<SseEvent>()
        val obj = runCatching { Api.json.parseToJsonElement(data) as? JsonObject }.getOrNull()
        if (obj != null) {
            val sid = (obj["sessionId"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()
            if (!sid.isNullOrEmpty()) {
                events += SseEvent.SessionId(sid)
            }

            val rawErr = (obj["error"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val cleanedErr = cleanErrorMessage(rawErr)
            val errCode = (obj["errorCode"] as? JsonPrimitive)
                ?.takeIf { it.isString }
                ?.contentOrNull
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
            if (cleanedErr != null) {
                if (errorPayload == null) errorPayload = cleanedErr
                if (errorCode == null && errCode != null) errorCode = errCode
                events += SseEvent.Error(cleanedErr, errCode)
            } else if (errorCode == null && errCode != null) {
                errorCode = errCode
            }

            val thinking = (obj["thinking"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            if (!thinking.isNullOrEmpty()) {
                events += SseEvent.Thinking(thinking)
            }

            val toolObj = obj["toolStatus"] as? JsonObject
            if (toolObj != null) {
                val id = (toolObj["id"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val name = (toolObj["name"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val label = (toolObj["label"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val status = (toolObj["status"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                if (name.isNotEmpty() || label.isNotEmpty()) {
                    events += SseEvent.ToolStatus(
                        id = id.ifEmpty { name },
                        name = name,
                        label = label.ifEmpty { name },
                        status = status.ifEmpty { "running" },
                    )
                }
            }

            val cardObj = obj["card"] as? JsonObject
            if (cardObj != null) {
                events += SseEvent.Card(cardObj.toString())
            }

            val token = (obj["token"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            if (token != null) {
                events += SseEvent.Token(token)
            }
            return events
        }

        // Fallback for malformed JSON fragments
        val rawErr = cleanErrorMessage(extractStringField(data, "error"))
        if (rawErr != null) {
            if (errorPayload == null) errorPayload = rawErr
            events += SseEvent.Error(rawErr, null)
        }
        extractStringField(data, "token")?.let { events += SseEvent.Token(it) }
        return events
    }

    private fun extractStringField(data: String, field: String): String? {
        val key = "\"$field\""
        val keyIdx = data.indexOf(key)
        if (keyIdx < 0) return null
        var i = data.indexOf('"', keyIdx + key.length)
        if (i < 0) return null
        val sb = StringBuilder()
        while (++i < data.length) {
            val c = data[i]
            when {
                c == '\\' && i + 1 < data.length -> {
                    i++
                    when (val e = data[i]) {
                        'n' -> sb.append('\n')
                        't' -> sb.append('\t')
                        'r' -> sb.append('\r')
                        'u' -> {
                            if (i + 4 < data.length) {
                                sb.append(runCatching { data.substring(i + 1, i + 5).toInt(16).toChar() }.getOrNull() ?: '?')
                                i += 4
                            }
                        }
                        else -> sb.append(e)
                    }
                }
                c == '"' -> return sb.toString()
                else -> sb.append(c)
            }
        }
        return null
    }
}
