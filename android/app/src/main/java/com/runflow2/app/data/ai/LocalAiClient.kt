package com.runflow2.app.data.ai

import com.runflow2.app.BuildConfig
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.CleartextGuardInterceptor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URI
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Direct on-device LLM client for standalone BYOK AI Coach mode (OpenAI, Google Gemini,
 * Anthropic Claude, or any OpenAI-compatible HTTPS endpoint).
 */
object LocalAiClient {
    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
    private const val ANTHROPIC_VERSION = "2023-06-01"
    private const val MAX_SSE_LINE_BYTES = 64 * 1024L

    private val defaultHttpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
            .addInterceptor(CleartextGuardInterceptor)
            .addNetworkInterceptor(CleartextGuardInterceptor)
            .build()
    }

    /**
     * Normalizes and validates a provider base URL. Release builds strictly require HTTPS;
     * debug builds additionally allow localhost / 127.0.0.1 / ::1 / 10.0.2.2 for local testing.
     */
    fun normalizeBaseUrl(raw: String, allowDebugLoopback: Boolean = BuildConfig.DEBUG): String {
        val trimmed = raw.trim().trimEnd('/')
        require(trimmed.isNotEmpty()) { "Base URL is required." }
        val uri = runCatching { URI(trimmed) }.getOrElse {
            throw IllegalArgumentException("Invalid base URL.")
        }
        val scheme = uri.scheme?.lowercase()
        val host = uri.host?.lowercase()
        require(!host.isNullOrBlank()) { "Base URL must include a valid host." }
        require(uri.userInfo == null) { "Base URL must not contain credentials." }
        require(uri.query == null && uri.fragment == null) { "Base URL must not contain query or fragment." }
        val loopback = host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "10.0.2.2"
        require(scheme == "https" || (allowDebugLoopback && scheme == "http" && loopback)) {
            "Base URL must use HTTPS."
        }
        return trimmed
    }

    /** Allowlisted safe error message per HTTP status code (never echoes raw provider bodies). */
    internal fun safeHttpErrorMessage(code: Int, model: String): String = when (code) {
        400 -> "AI provider rejected the request (400). Check the model name."
        401, 403 -> "Invalid API key or unauthorized for model $model ($code)."
        404 -> "Model or endpoint not found: $model (404)."
        429 -> "Rate limit or quota exceeded (429)."
        in 500..599 -> "AI provider is temporarily unavailable ($code)."
        else -> "AI provider request failed ($code)."
    }

    suspend fun testConnection(
        creds: LocalAiCredentials,
        httpClient: OkHttpClient = defaultHttpClient,
    ): Result<String> = runCatching {
        val sb = StringBuilder()
        streamChat(
            creds = creds,
            systemPrompt = "Reply with OK.",
            history = listOf("user" to "Say OK"),
            maxTokens = 16,
            httpClient = httpClient,
        ) { chunk ->
            if (sb.length < 120) sb.append(chunk)
        }
        val reply = sb.toString().trim()
        if (reply.isEmpty()) {
            throw IOException("Provider returned an empty response. Check the endpoint and model.")
        }
        reply
    }

    suspend fun streamChat(
        creds: LocalAiCredentials,
        systemPrompt: String,
        history: List<Pair<String, String>>,
        maxTokens: Int = 1024,
        httpClient: OkHttpClient = defaultHttpClient,
        onToken: suspend (String) -> Unit,
    ) = withContext(Dispatchers.IO) {
        val request = buildRequest(creds, systemPrompt, history, maxTokens)
        val call = httpClient.newCall(request)
        val cancelHandle = currentCoroutineContext().job.invokeOnCompletion { cause ->
            if (cause is CancellationException) call.cancel()
        }
        try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) {
                    throw IOException(safeHttpErrorMessage(resp.code, creds.model))
                }
                val source = resp.body?.source() ?: throw IOException("Empty response from AI provider.")
                var totalChars = 0
                while (currentCoroutineContext().isActive && !source.exhausted()) {
                    val line = runCatching { source.readUtf8LineStrict(MAX_SSE_LINE_BYTES) }
                        .getOrElse { e ->
                            if (!currentCoroutineContext().isActive) throw CancellationException("Stream cancelled", e)
                            break
                        }
                    if (!line.startsWith("data:")) continue
                    val payload = line.removePrefix("data:").trim()
                    if (payload.isEmpty()) continue
                    if (payload == "[DONE]") break
                    if (creds.provider == LocalAiProvider.ANTHROPIC && isAnthropicStop(payload)) break
                    val delta = when (creds.provider) {
                        LocalAiProvider.OPENAI,
                        LocalAiProvider.OPENAI_COMPATIBLE,
                        -> parseOpenAiDelta(payload)
                        LocalAiProvider.GEMINI -> parseGeminiDelta(payload)
                        LocalAiProvider.ANTHROPIC -> parseAnthropicDelta(payload)
                    }
                    if (!delta.isNullOrEmpty()) {
                        val remaining = MAX_ASSISTANT_REPLY_CHARS - totalChars
                        if (remaining <= 0) break
                        val emit = if (delta.length <= remaining) delta else delta.substring(0, remaining)
                        totalChars += emit.length
                        onToken(emit)
                    }
                }
            }
        } catch (e: IOException) {
            if (!currentCoroutineContext().isActive) throw CancellationException("Stream cancelled", e)
            throw e
        } finally {
            cancelHandle.dispose()
        }
    }

    internal fun buildRequest(
        creds: LocalAiCredentials,
        systemPrompt: String,
        history: List<Pair<String, String>>,
        maxTokens: Int,
        allowDebugLoopback: Boolean = BuildConfig.DEBUG,
    ): Request {
        val base = normalizeBaseUrl(creds.baseUrl, allowDebugLoopback = allowDebugLoopback)
        return when (creds.provider) {
            LocalAiProvider.OPENAI,
            LocalAiProvider.OPENAI_COMPATIBLE,
            -> {
                val payload = buildJsonObject {
                    put("model", creds.model)
                    put("stream", true)
                    put("max_tokens", maxTokens)
                    put("messages", buildJsonArray {
                        if (systemPrompt.isNotBlank()) {
                            add(buildJsonObject {
                                put("role", "system")
                                put("content", systemPrompt)
                            })
                        }
                        history.forEach { (role, content) ->
                            add(buildJsonObject {
                                put("role", if (role == "assistant") "assistant" else "user")
                                put("content", content)
                            })
                        }
                    })
                }.toString()
                Request.Builder()
                    .url("$base/chat/completions")
                    .header("Authorization", "Bearer ${creds.apiKey}")
                    .header("Accept", "text/event-stream")
                    .post(payload.toRequestBody(JSON_MEDIA))
                    .build()
            }
            LocalAiProvider.GEMINI -> {
                val encodedModel = URLEncoder.encode(creds.model, "UTF-8").replace("+", "%20")
                val payload = buildJsonObject {
                    if (systemPrompt.isNotBlank()) {
                        put("systemInstruction", buildJsonObject {
                            put("parts", buildJsonArray {
                                add(buildJsonObject { put("text", systemPrompt) })
                            })
                        })
                    }
                    put("contents", buildJsonArray {
                        history.forEach { (role, content) ->
                            add(buildJsonObject {
                                put("role", if (role == "assistant") "model" else "user")
                                put("parts", buildJsonArray {
                                    add(buildJsonObject { put("text", content) })
                                })
                            })
                        }
                    })
                    put("generationConfig", buildJsonObject {
                        put("maxOutputTokens", maxTokens)
                    })
                }.toString()
                Request.Builder()
                    .url("$base/models/$encodedModel:streamGenerateContent?alt=sse")
                    .header("x-goog-api-key", creds.apiKey)
                    .header("Accept", "text/event-stream")
                    .post(payload.toRequestBody(JSON_MEDIA))
                    .build()
            }
            LocalAiProvider.ANTHROPIC -> {
                val payload = buildJsonObject {
                    put("model", creds.model)
                    put("stream", true)
                    put("max_tokens", maxTokens)
                    if (systemPrompt.isNotBlank()) put("system", systemPrompt)
                    put("messages", buildJsonArray {
                        history.forEach { (role, content) ->
                            add(buildJsonObject {
                                put("role", if (role == "assistant") "assistant" else "user")
                                put("content", content)
                            })
                        }
                    })
                }.toString()
                Request.Builder()
                    .url("$base/messages")
                    .header("x-api-key", creds.apiKey)
                    .header("anthropic-version", ANTHROPIC_VERSION)
                    .header("Accept", "text/event-stream")
                    .post(payload.toRequestBody(JSON_MEDIA))
                    .build()
            }
        }
    }

    internal fun parseOpenAiDelta(payload: String): String? {
        val obj = runCatching { Api.json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return null
        val choices = obj["choices"] as? JsonArray ?: return null
        val first = choices.firstOrNull() as? JsonObject ?: return null
        val delta = first["delta"] as? JsonObject ?: return null
        return (delta["content"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    }

    internal fun parseGeminiDelta(payload: String): String? {
        val obj = runCatching { Api.json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return null
        val candidates = obj["candidates"] as? JsonArray ?: return null
        val first = candidates.firstOrNull() as? JsonObject ?: return null
        val content = first["content"] as? JsonObject ?: return null
        val parts = content["parts"] as? JsonArray ?: return null
        val sb = StringBuilder()
        for (part in parts) {
            val text = ((part as? JsonObject)?.get("text") as? JsonPrimitive)
                ?.takeIf { it.isString }?.contentOrNull
            if (!text.isNullOrEmpty()) sb.append(text)
        }
        return sb.toString().takeIf { it.isNotEmpty() }
    }

    internal fun parseAnthropicDelta(payload: String): String? {
        val obj = runCatching { Api.json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return null
        val type = (obj["type"] as? JsonPrimitive)?.contentOrNull
        if (type != "content_block_delta") return null
        val delta = obj["delta"] as? JsonObject ?: return null
        if ((delta["type"] as? JsonPrimitive)?.contentOrNull != "text_delta") return null
        return (delta["text"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    }

    private fun isAnthropicStop(payload: String): Boolean {
        val obj = runCatching { Api.json.parseToJsonElement(payload) as? JsonObject }.getOrNull() ?: return false
        return (obj["type"] as? JsonPrimitive)?.contentOrNull == "message_stop"
    }
}
