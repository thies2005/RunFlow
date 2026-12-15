package com.runflow2.app.data.ai

import androidx.room.withTransaction
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.ChatMessageEntity
import com.runflow2.app.data.net.AiModeDefaultsDto
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AvailableModelDto
import com.runflow2.app.data.net.ChatSessionDto
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.PlanChangeApplyRequest
import com.runflow2.app.data.net.PlanChangeUndoRequest
import com.runflow2.app.data.net.SendChatRequest
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.ForwardingSource
import okio.buffer
import retrofit2.HttpException
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

private const val MAX_ERROR_BODY_BYTES = 16_384L
private const val MAX_STREAM_RESPONSE_BYTES = 2L * 1024 * 1024
internal const val MAX_ASSISTANT_REPLY_CHARS = 512 * 1024
private val LEADING_ERROR_PREFIX = Regex("^(?:[A-Za-z]*Error:\\s*)+", RegexOption.IGNORE_CASE)

data class CoachToolStatus(
    val id: String,
    val name: String,
    val label: String,
    val status: String, // running | done | error
)

sealed interface PlanChangeActionResult {
    data class Applied(val receiptId: String?) : PlanChangeActionResult
    data object Undone : PlanChangeActionResult
    data class Conflict(val message: String) : PlanChangeActionResult
    data class Error(val message: String) : PlanChangeActionResult
}

internal fun cleanErrorMessage(raw: String?): String? {
    val cleaned = raw
        ?.trim()
        ?.replace(LEADING_ERROR_PREFIX, "")
        ?.trim()
    return cleaned?.takeIf { it.isNotEmpty() }
}

internal fun readBoundedBody(body: ResponseBody?, maxBytes: Long = MAX_ERROR_BODY_BYTES): String {
    if (body == null) return ""
    return runCatching {
        body.use {
            val source = it.source()
            source.request(maxBytes + 1)
            source.readUtf8(minOf(source.buffer.size, maxBytes))
        }
    }.getOrDefault("")
}

internal fun parseHttpErrorMessage(
    code: Int,
    rawBody: String?,
    fallback: String? = null,
): String {
    val obj = rawBody
        ?.takeIf { it.isNotBlank() }
        ?.let { runCatching { Api.json.parseToJsonElement(it) as? JsonObject }.getOrNull() }

    val serverError = cleanErrorMessage(
        (obj?.get("error") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    )
    val errorCode = (obj?.get("errorCode") as? JsonPrimitive)
        ?.takeIf { it.isString }
        ?.contentOrNull
        ?.trim()
        ?.takeIf { it.isNotEmpty() }

    if (code == 401) {
        if (errorCode == "AUTH_FAILED") {
            return serverError ?: "AI provider authentication failed. Please check your AI settings."
        }
        if (serverError != null && !serverError.equals("Unauthorized", ignoreCase = true)) {
            return serverError
        }
        return "Session expired. Please sign in again."
    }

    if (serverError != null) {
        return serverError
    }

    if (fallback != null) {
        return fallback
    }

    return when (code) {
        402, 403 -> "AI coach is not enabled for your account."
        else -> "AI service temporarily unavailable ($code)"
    }
}

private fun extractHttpErrorMessage(e: HttpException, fallback: String? = null): String {
    val rawBody = readBoundedBody(e.response()?.errorBody())
    return parseHttpErrorMessage(e.code(), rawBody, fallback)
}

/**
 * AI coach chat backed by the RunFlow server's v2 AI endpoints. Messages and
 * visual cards are cached in Room so conversations can be reread offline;
 * streaming responses update the cache incrementally.
 */
class AiCoachRepository(
    private val db: AppDatabase,
    private val client: NetworkClient,
    private val settings: SettingsRepository,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val localAiStore: LocalAiCredentialStore? = null,
    private val repository: com.runflow2.app.data.repo.RunFlowRepository? = null,
) {

    private val _streaming = MutableStateFlow(false)
    val streaming: StateFlow<Boolean> = _streaming

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error

    private val _lastFailedPrompt = MutableStateFlow<String?>(null)
    val lastFailedPrompt: StateFlow<String?> = _lastFailedPrompt

    private val _toolStatuses = MutableStateFlow<List<CoachToolStatus>>(emptyList())
    val toolStatuses: StateFlow<List<CoachToolStatus>> = _toolStatuses

    private val _thinkingText = MutableStateFlow<String?>(null)
    val thinkingText: StateFlow<String?> = _thinkingText

    private val _sessions = MutableStateFlow<List<ChatSessionDto>>(emptyList())
    val sessions: StateFlow<List<ChatSessionDto>> = _sessions

    private val _availableModels = MutableStateFlow<List<AvailableModelDto>>(emptyList())
    val availableModels: StateFlow<List<AvailableModelDto>> = _availableModels

    private val _modeDefaults = MutableStateFlow<AiModeDefaultsDto?>(null)
    val modeDefaults: StateFlow<AiModeDefaultsDto?> = _modeDefaults

    private val streamSequence = AtomicLong(0L)
    @Volatile private var activeStreamId: Long = 0L
    private var activeStream: Job? = null
    @Volatile private var activeCall: Call? = null

    fun observeArchivedMessages() = db.chatDao().observeAll()

    fun observeMessages(sessionId: String) = db.chatDao().observeForSession(sessionId)

    /** Messages of an activity thread ("discuss this run"), across sessions. */
    fun observeMessagesForActivity(activityId: String) = db.chatDao().observeForActivity(activityId)

    fun clearError() {
        _error.value = null
        _lastFailedPrompt.value = null
    }

    /** Refreshes the list of server chat sessions for the session switcher. */
    suspend fun refreshSessions(): List<ChatSessionDto> {
        val generation = client.connectionGeneration()
        return runCatching {
            val list = client.api().chatSessions().sessions.sortedByDescending {
                Api.parseInstant(it.updatedAt) ?: Api.parseInstant(it.createdAt) ?: 0L
            }
            client.withConnectionFence(generation) { _sessions.value = list }
            list
        }.getOrDefault(_sessions.value)
    }

    /** Loads tier-allowed models and fast/deep defaults from GET /api/ai/settings. */
    suspend fun loadAiSettings() {
        val generation = client.connectionGeneration()
        runCatching {
            val dto = client.api().aiSettings()
            client.withConnectionFence(generation) {
                _availableModels.value = dto.availableModels
                _modeDefaults.value = dto.modeDefaults
            }
        }
    }

    /** Returns the active session id, creating or reusing a server session. */
    suspend fun ensureSession(): String {
        val generation = client.connectionGeneration()
        client.withConnectionFence(generation) { Unit }
        settings.settingsOnce().aiSessionId.takeIf { it.isNotBlank() }?.let { return it }
        val existing = refreshSessions()
        val session = existing.firstOrNull() ?: client.api().createChatSession().session
        client.withConnectionFence(generation) { settings.setAiSessionId(session.id) }
        return session.id
    }

    /**
     * Session id for an activity thread: reuses the session of the newest
     * locally cached activity message (threads keep their server session), or
     * creates a fresh one. Never touches the general aiSessionId setting, so
     * the main coach conversation is unaffected by activity chats.
     */
    suspend fun ensureActivitySession(activityId: String): String {
        val generation = client.connectionGeneration()
        db.chatDao().newestForActivity(activityId)?.sessionId?.takeIf { it.isNotBlank() }?.let {
            return it
        }
        val session = client.api().createChatSession().session.id
        return client.withConnectionFence(generation) { session }
    }

    /** Selects an existing general coach session and loads its history. */
    suspend fun selectSession(sessionId: String) {
        clearError()
        val generation = client.connectionGeneration()
        client.withConnectionFence(generation) { settings.setAiSessionId(sessionId) }
        loadHistory(sessionId)
    }

    /** Deletes a chat session on the server and removes its local cache. */
    suspend fun deleteSession(sessionId: String): Boolean {
        val generation = client.connectionGeneration()
        return runCatching {
            val resp = client.api().deleteChatSession(sessionId)
            if (resp.isSuccessful || resp.code() == 404) {
                client.withConnectionFence(generation) {
                    db.chatDao().deleteForSession(sessionId)
                    _sessions.value = _sessions.value.filterNot { it.id == sessionId }
                    if (settings.settingsOnce().aiSessionId == sessionId) {
                        val next = _sessions.value.firstOrNull()?.id.orEmpty()
                        settings.setAiSessionId(next)
                    }
                }
                true
            } else {
                false
            }
        }.getOrDefault(false)
    }

    /** Replaces the local cache with the server-side history. */
    suspend fun loadHistory(sessionId: String) {
        val generation = client.connectionGeneration()
        try {
            val history = client.api().chatHistory(sessionId).messages
            client.withConnectionFence(generation) {
                db.withTransaction {
                    db.chatDao().deleteForSession(sessionId)
                    db.chatDao().upsertAll(
                        history.map {
                            ChatMessageEntity(
                                id = it.id,
                                sessionId = sessionId,
                                role = it.role,
                                content = it.content,
                                createdAt = Api.parseInstant(it.createdAt) ?: 0L,
                                cardsJson = (it.metadata?.get("cards") as? JsonArray)?.takeIf { c -> c.isNotEmpty() }?.toString(),
                            )
                        }
                    )
                }
            }
        } catch (_: IOException) {
            // offline: cached history stays
        } catch (e: HttpException) {
            if (e.code() != 404) {
                _error.value = extractHttpErrorMessage(e, fallback = "Could not load history (${e.code()})")
            }
        }
    }

    /** Replaces the local cache of an activity thread with the server history. */
    suspend fun loadHistoryForActivity(activityId: String) {
        val generation = client.connectionGeneration()
        try {
            val history = client.api().chatHistoryByActivity(activityId).messages
            client.withConnectionFence(generation) {
                db.withTransaction {
                    db.chatDao().upsertAll(
                        history.mapNotNull { m ->
                            m.sessionId?.let { sid ->
                                ChatMessageEntity(
                                    id = m.id,
                                    sessionId = sid,
                                    role = m.role,
                                    content = m.content,
                                    createdAt = Api.parseInstant(m.createdAt) ?: 0L,
                                    activityId = activityId,
                                    cardsJson = (m.metadata?.get("cards") as? JsonArray)?.takeIf { c -> c.isNotEmpty() }?.toString(),
                                )
                            }
                        }
                    )
                }
            }
        } catch (_: IOException) {
            // offline: cached history stays
        } catch (e: HttpException) {
            if (e.code() != 404) {
                _error.value = extractHttpErrorMessage(e, fallback = "Could not load history (${e.code()})")
            }
        }
    }

    /**
     * Starts a fresh conversation; the old one remains on the server.
     * When [forActivity] is true, the main general `aiSessionId` setting is left untouched.
     */
    suspend fun newChat(forActivity: Boolean = false): String {
        clearError()
        val generation = client.connectionGeneration()
        val session = client.api().createChatSession().session
        client.withConnectionFence(generation) {
            if (!forActivity) {
                settings.setAiSessionId(session.id)
                _sessions.value = listOf(session) + _sessions.value.filterNot { it.id == session.id }
            }
        }
        return session.id
    }

    fun cancelStreaming() {
        activeStreamId = streamSequence.incrementAndGet()
        activeStream?.cancel()
        activeStream = null
        activeCall?.cancel()
        activeCall = null
        _streaming.value = false
        _toolStatuses.value = emptyList()
        _thinkingText.value = null
    }

    /**
     * Sends a message and streams the answer into the local cache. The user
     * bubble appears immediately (optimistic); on failure both rows are
     * removed again so the cache keeps matching the server history and
     * [lastFailedPrompt] is populated so the user can retry with one tap.
     */
    fun send(
        sessionId: String,
        text: String,
        activityId: String? = null,
        mode: String = "fast",
        modelOverride: String? = null,
        onSessionReconciled: ((String) -> Unit)? = null,
    ) {
        if (_streaming.value || text.isBlank()) return
        val message = text.trim()
        val myStreamId = streamSequence.incrementAndGet()
        activeStreamId = myStreamId
        _streaming.value = true
        _error.value = null
        _lastFailedPrompt.value = null
        _toolStatuses.value = emptyList()
        _thinkingText.value = null

        activeStream = scope.launch {
            val generation = client.connectionGeneration()
            try {
                client.withConnectionFence(generation) { Unit }
            } catch (_: IOException) {
                _streaming.value = false
                _error.value = "Enable a server connection to use AI coach."
                _lastFailedPrompt.value = message
                return@launch
            }
            val userId = UUID.randomUUID().toString()
            val assistantId = UUID.randomUUID().toString()
            val assistantBuffer = StringBuilder()
            val collectedCards = mutableListOf<String>()
            var effectiveSessionId = sessionId

            fun serializeCards(): String? =
                if (collectedCards.isEmpty()) null else "[${collectedCards.joinToString(",")}]"

            db.chatDao().upsert(
                ChatMessageEntity(
                    id = userId,
                    sessionId = effectiveSessionId,
                    role = "user",
                    content = message,
                    createdAt = System.currentTimeMillis(),
                    activityId = activityId,
                )
            )
            db.chatDao().upsert(
                ChatMessageEntity(
                    id = assistantId,
                    sessionId = effectiveSessionId,
                    role = "assistant",
                    content = "",
                    createdAt = System.currentTimeMillis() + 1,
                    activityId = activityId,
                )
            )
            try {
                var lastDbFlushMs = 0L
                val sseError = streamReply(
                    sessionId = effectiveSessionId,
                    message = message,
                    activityId = activityId,
                    mode = mode,
                    modelOverride = modelOverride,
                ) { event ->
                    when (event) {
                        is SseEvent.SessionId -> {
                            if (event.sessionId.isNotBlank() && event.sessionId != effectiveSessionId) {
                                val oldId = effectiveSessionId
                                effectiveSessionId = event.sessionId
                                client.withConnectionFence(generation) {
                                    db.chatDao().remapSessionId(oldId, effectiveSessionId)
                                    if (activityId == null) {
                                        settings.setAiSessionId(effectiveSessionId)
                                    }
                                }
                                onSessionReconciled?.invoke(effectiveSessionId)
                            }
                        }
                        is SseEvent.Thinking -> {
                            _thinkingText.value = ((_thinkingText.value ?: "") + event.text).takeLast(1200)
                        }
                        is SseEvent.ToolStatus -> {
                            val current = _toolStatuses.value.toMutableList()
                            val idx = current.indexOfFirst { it.id == event.id }
                            val updated = CoachToolStatus(event.id, event.name, event.label, event.status)
                            if (idx >= 0) current[idx] = updated else current += updated
                            _toolStatuses.value = current
                        }
                        is SseEvent.Card -> {
                            collectedCards += event.rawJson
                            client.withConnectionFence(generation) {
                                db.chatDao().updateContentAndCards(assistantId, assistantBuffer.toString(), serializeCards())
                            }
                        }
                        is SseEvent.Token -> {
                            val remaining = MAX_ASSISTANT_REPLY_CHARS - assistantBuffer.length
                            if (remaining > 0) {
                                assistantBuffer.append(
                                    if (event.text.length <= remaining) event.text else event.text.substring(0, remaining)
                                )
                            }
                            val now = System.currentTimeMillis()
                            if (now - lastDbFlushMs >= 80L) {
                                lastDbFlushMs = now
                                val snapshot = assistantBuffer.toString()
                                client.withConnectionFence(generation) {
                                    db.chatDao().updateContentAndCards(assistantId, snapshot, serializeCards())
                                }
                            }
                        }
                        is SseEvent.Error, SseEvent.Done -> Unit
                    }
                }
                val assistantText = assistantBuffer.toString()
                val cardsJson = serializeCards()
                when {
                    sseError != null -> {
                        db.chatDao().delete(userId)
                        db.chatDao().delete(assistantId)
                        _error.value = cleanErrorMessage(sseError) ?: sseError
                        _lastFailedPrompt.value = message
                    }
                    assistantText.isBlank() && cardsJson == null ->
                        db.chatDao().updateContentAndCards(assistantId, "(no response)", null)
                    else ->
                        db.chatDao().updateContentAndCards(assistantId, assistantText, cardsJson)
                }
            } catch (e: CancellationException) {
                val partial = assistantBuffer.toString()
                val cardsJson = serializeCards()
                withContext(NonCancellable) {
                    db.chatDao().updateContentAndCards(assistantId, partial.ifBlank { "(cancelled)" }, cardsJson)
                }
                throw e
            } catch (_: SocketTimeoutException) {
                db.chatDao().delete(userId)
                db.chatDao().delete(assistantId)
                if (activeStreamId == myStreamId) {
                    _error.value = "The coach took too long to respond. Try Fast mode or send again."
                    _lastFailedPrompt.value = message
                }
            } catch (_: IOException) {
                db.chatDao().delete(userId)
                db.chatDao().delete(assistantId)
                if (activeStreamId == myStreamId) {
                    _error.value = "No connection — message not sent. Try again when back online."
                    _lastFailedPrompt.value = message
                }
            } catch (e: HttpException) {
                db.chatDao().delete(userId)
                db.chatDao().delete(assistantId)
                if (activeStreamId == myStreamId) {
                    _error.value = extractHttpErrorMessage(e)
                    _lastFailedPrompt.value = message
                }
            } finally {
                if (activeStreamId == myStreamId) {
                    activeCall = null
                    _streaming.value = false
                    _toolStatuses.value = emptyList()
                    _thinkingText.value = null
                }
            }
        }
    }

    /** Applies an AI-proposed training plan adjustment via `/api/plan-advanced/{goalId}/plan-change/apply`. */
    suspend fun applyPlanChange(
        goalId: String,
        operations: JsonArray,
        expectedPlanRevision: Int,
        proposalHash: String,
    ): PlanChangeActionResult = withContext(Dispatchers.IO) {
        if (proposalHash.startsWith(LocalWorkoutProposalParser.LOCAL_HASH_PREFIX)) {
            return@withContext applyLocalPlanChange(goalId, operations, proposalHash)
        }
        try {
            val resp = client.api().applyPlanChange(
                goalId = goalId,
                body = PlanChangeApplyRequest(
                    operations = operations,
                    expectedPlanRevision = expectedPlanRevision,
                    proposalHash = proposalHash,
                    idempotencyKey = "chat-${proposalHash.take(48)}",
                ),
            )
            if (resp.code() == 409) {
                return@withContext PlanChangeActionResult.Conflict(
                    "Your training plan changed since this proposal was created. Ask the coach to re-propose."
                )
            }
            if (!resp.isSuccessful) {
                val msg = parseHttpErrorMessage(resp.code(), readBoundedBody(resp.errorBody()), "Failed to apply plan change.")
                return@withContext PlanChangeActionResult.Error(msg)
            }
            val obj = resp.body() as? JsonObject
            val receiptId = (obj?.get("receiptId") as? JsonPrimitive)?.contentOrNull
                ?: ((obj?.get("receipt") as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull
            PlanChangeActionResult.Applied(receiptId)
        } catch (e: IOException) {
            val msg = if (e.message?.contains("Upload consent", ignoreCase = true) == true) {
                "Enable Plan Upload in Settings to apply coach plan adjustments."
            } else {
                "Network error applying plan change."
            }
            PlanChangeActionResult.Error(msg)
        } catch (e: HttpException) {
            PlanChangeActionResult.Error(extractHttpErrorMessage(e, "Failed to apply plan change."))
        }
    }

    /** Undoes an applied plan change using its receipt ID. */
    suspend fun undoPlanChange(
        goalId: String,
        receiptId: String,
    ): PlanChangeActionResult = withContext(Dispatchers.IO) {
        if (receiptId.startsWith(LocalWorkoutProposalParser.LOCAL_UNDO_PREFIX)) {
            val repo = repository ?: return@withContext PlanChangeActionResult.Error("Local plan repository unavailable.")
            return@withContext if (repo.undoLastEdit(goalId)) {
                PlanChangeActionResult.Undone
            } else {
                PlanChangeActionResult.Conflict("No local undo snapshot available for this plan.")
            }
        }
        try {
            val resp = client.api().undoPlanChange(
                goalId = goalId,
                body = PlanChangeUndoRequest(receiptId = receiptId),
            )
            if (resp.code() == 409) {
                return@withContext PlanChangeActionResult.Conflict(
                    "This plan changed after the adjustment was applied and can no longer be automatically undone."
                )
            }
            if (!resp.isSuccessful) {
                val msg = parseHttpErrorMessage(resp.code(), readBoundedBody(resp.errorBody()), "Could not undo plan change.")
                return@withContext PlanChangeActionResult.Error(msg)
            }
            PlanChangeActionResult.Undone
        } catch (e: IOException) {
            val msg = if (e.message?.contains("Upload consent", ignoreCase = true) == true) {
                "Enable Plan Upload in Settings to undo coach plan adjustments."
            } else {
                "Network error undoing plan change."
            }
            PlanChangeActionResult.Error(msg)
        } catch (e: HttpException) {
            PlanChangeActionResult.Error(extractHttpErrorMessage(e, "Could not undo plan change."))
        }
    }

    /** Streams the reply; returns the server's error message if it sent one. */
    private suspend fun streamReply(
        sessionId: String,
        message: String,
        activityId: String? = null,
        mode: String = "fast",
        modelOverride: String? = null,
        onEvent: suspend (SseEvent) -> Unit,
    ): String? = withContext(Dispatchers.IO) {
        val body = Api.json.encodeToString(
            SendChatRequest.serializer(),
            SendChatRequest(
                message = message,
                sessionId = sessionId,
                clientLocalDate = Api.localDateString(System.currentTimeMillis()),
                activityId = activityId,
                activityIds = activityId?.let { listOf(it) },
                mode = mode,
                modelOverride = modelOverride,
            ),
        ).toRequestBody("application/json".toMediaType())

        val request = Request.Builder()
            .url("${client.baseUrl}/api/ai/chat")
            .header("Accept", "text/event-stream")
            .post(body)
            .build()

        val call = client.streamingOkHttp.newCall(request)
        activeCall = call
        val cancelHandle = currentCoroutineContext().job.invokeOnCompletion { cause ->
            if (cause != null) call.cancel()
        }
        if (!currentCoroutineContext().isActive) {
            cancelHandle.dispose()
            call.cancel()
            throw CancellationException("Stream cancelled")
        }
        try {
            call.execute().use { response ->
                if (!response.isSuccessful) {
                    val mediaType = response.body?.contentType() ?: "application/json".toMediaType()
                    val errBody = readBoundedBody(response.body)
                    throw HttpException(
                        retrofit2.Response.error<String>(
                            response.code,
                            errBody.toResponseBody(mediaType),
                        )
                    )
                }
                val rawSource = response.body?.source() ?: throw IOException("empty body")
                var totalBytes = 0L
                val source = object : ForwardingSource(rawSource) {
                    override fun read(sink: Buffer, byteCount: Long): Long {
                        val read = super.read(sink, byteCount)
                        if (read > 0L) {
                            totalBytes += read
                            if (totalBytes > MAX_STREAM_RESPONSE_BYTES) {
                                throw IOException("AI coach stream exceeded response size limit.")
                            }
                        }
                        return read
                    }
                }.buffer()
                val parser = SseParser()
                while (currentCoroutineContext().isActive && !parser.isDone) {
                    val line = source.readUtf8Line() ?: break
                    parser.feedEvents(line + "\n").forEach { onEvent(it) }
                }
                parser.finishEvents().forEach { onEvent(it) }
                parser.errorPayload
            }
        } catch (e: IOException) {
            if (!currentCoroutineContext().isActive) {
                throw CancellationException("Stream cancelled", e)
            }
            throw e
        } finally {
            cancelHandle.dispose()
            if (activeCall === call) activeCall = null
        }
    }

    internal fun localScopePrefix(provider: LocalAiProvider, baseUrl: String): String {
        val baseHash = java.security.MessageDigest.getInstance("SHA-256")
            .digest("${provider.id}|$baseUrl".toByteArray())
            .take(6)
            .joinToString("") { "%02x".format(it) }
        return "local-${provider.id}-$baseHash-"
    }

    private fun localScopePrefix(state: LocalAiConfigState): String =
        localScopePrefix(state.provider, state.baseUrl)

    private fun localPlanSessionId(prefix: String, goalId: String) =
        "${prefix}plan-${goalId.length}-$goalId"

    private suspend fun findLatestLocalPlanSession(prefix: String, goalId: String): String {
        val baseId = localPlanSessionId(prefix, goalId)
        return db.chatDao().newestForPlanSession(baseId)?.sessionId ?: baseId
    }

    /** Returns or creates a provider-scoped local-only session ID (isolated from server sessions and other providers). */
    suspend fun ensureLocalSession(activityId: String? = null, goalId: String? = null): String {
        val state = localAiStore?.state() ?: LocalAiConfigState()
        val prefix = localScopePrefix(state)
        if (activityId != null) {
            return db.chatDao().observeForActivity(activityId).first()
                .lastOrNull { it.sessionId.startsWith(prefix) }
                ?.sessionId
                ?: "${prefix}act-$activityId"
        }
        if (goalId != null) {
            return findLatestLocalPlanSession(prefix, goalId)
        }
        settings.settingsOnce().localAiSessionId.takeIf { it.startsWith(prefix) }?.let { return it }
        val fresh = "$prefix${UUID.randomUUID()}"
        settings.setLocalAiSessionId(fresh)
        return fresh
    }

    suspend fun startNewLocalSession(activityId: String? = null, goalId: String? = null): String {
        clearError()
        val state = localAiStore?.state() ?: LocalAiConfigState()
        val prefix = localScopePrefix(state)
        if (activityId != null) {
            return "${prefix}act-$activityId-${UUID.randomUUID()}"
        }
        if (goalId != null) {
            return "${localPlanSessionId(prefix, goalId)}-${UUID.randomUUID()}"
        }
        val fresh = "$prefix${UUID.randomUUID()}"
        settings.setLocalAiSessionId(fresh)
        return fresh
    }

    /**
     * Streams a reply directly from the user's configured local BYOK AI provider (OpenAI, Gemini,
     * Anthropic, or OpenAI-compatible) with privacy-minimized on-device context from Room.
     */
    fun sendLocal(
        sessionId: String,
        text: String,
        activityId: String? = null,
        goalId: String? = null,
        focusWorkoutId: String? = null,
        planStudioMode: Boolean = false,
        onSessionReconciled: ((String) -> Unit)? = null,
    ) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || _streaming.value) return
        val store = localAiStore ?: run {
            _error.value = "Local AI provider is not available."
            return
        }

        val streamId = streamSequence.incrementAndGet()
        activeStreamId = streamId
        activeStream?.cancel()
        _streaming.value = true
        _error.value = null
        _lastFailedPrompt.value = null
        _toolStatuses.value = emptyList()
        _thinkingText.value = null

        val now = System.currentTimeMillis()
        val userId = "local-u-${UUID.randomUUID()}"
        val assistantId = "local-a-${UUID.randomUUID()}"

        activeStream = scope.launch {
            var assistantStarted = false
            var effectiveSessionId = sessionId
            var insertedUserRow = false
            val reply = StringBuilder()
            try {
                val creds = store.credentials()
                if (creds == null) {
                    _error.value = "Add a local AI API key in Settings to chat without a server."
                    _lastFailedPrompt.value = trimmed
                    return@launch
                }

                // Always validate sessionId matches the active (provider, endpoint) prefix
                // immediately before reading history from Room so conversations never cross boundaries.
                val expectedPrefix = localScopePrefix(creds.provider, creds.baseUrl)
                effectiveSessionId = if (sessionId.startsWith(expectedPrefix)) {
                    sessionId
                } else {
                    val fresh = when {
                        activityId != null -> db.chatDao().observeForActivity(activityId).first()
                            .lastOrNull { it.sessionId.startsWith(expectedPrefix) }
                            ?.sessionId
                            ?: "${expectedPrefix}act-$activityId"
                        goalId != null -> findLatestLocalPlanSession(expectedPrefix, goalId)
                        else -> "$expectedPrefix${UUID.randomUUID()}".also { settings.setLocalAiSessionId(it) }
                    }
                    onSessionReconciled?.invoke(fresh)
                    fresh
                }

                val historyPairs: List<Pair<String, String>> = db.chatDao()
                    .observeForSession(effectiveSessionId)
                    .first()
                    .takeLast(16)
                    .map { it.role to it.content } + ("user" to trimmed)

                db.chatDao().upsert(
                    ChatMessageEntity(
                        id = userId,
                        sessionId = effectiveSessionId,
                        role = "user",
                        content = trimmed,
                        createdAt = now,
                        activityId = activityId,
                    ),
                )
                insertedUserRow = true

                val systemPrompt = repository?.let {
                    LocalCoachContextBuilder.buildSystemPrompt(
                        repository = it,
                        focusActivityId = activityId,
                        focusGoalId = goalId,
                        focusWorkoutId = focusWorkoutId,
                        planStudioMode = planStudioMode,
                    )
                } ?: "You are RunFlow AI Coach. Give concise, practical running and multi-sport coaching advice."

                var lastFlushAt = 0L
                LocalAiClient.streamChat(
                    creds = creds,
                    systemPrompt = systemPrompt,
                    history = historyPairs,
                ) { token ->
                    reply.append(token)
                    if (reply.isNotBlank()) assistantStarted = true
                    val t = System.currentTimeMillis()
                    if (t - lastFlushAt >= 80L && reply.isNotBlank()) {
                        lastFlushAt = t
                        db.chatDao().upsert(
                            ChatMessageEntity(
                                id = assistantId,
                                sessionId = effectiveSessionId,
                                role = "assistant",
                                content = reply.toString(),
                                createdAt = now + 1,
                                activityId = activityId,
                            ),
                        )
                    }
                }

                val finalText = reply.toString().trim()
                if (finalText.isNotEmpty()) {
                    val targetGoalId = if (goalId != null) {
                        if (repository != null) {
                            runCatching { repository.goal(goalId)?.takeIf { !it.isDemo }?.id }.getOrNull()
                        } else {
                            goalId
                        }
                    } else {
                        runCatching { repository?.activeGoal?.first()?.takeIf { !it.isDemo }?.id }.getOrNull()
                    }
                    val maxOps = if (planStudioMode) {
                        LocalWorkoutProposalParser.MAX_PLAN_STUDIO_OPERATIONS
                    } else {
                        LocalWorkoutProposalParser.MAX_LOCAL_OPERATIONS
                    }
                    val localCardsJson = LocalWorkoutProposalParser.extractCardsJson(finalText, targetGoalId, maxOps)
                    db.chatDao().upsert(
                        ChatMessageEntity(
                            id = assistantId,
                            sessionId = effectiveSessionId,
                            role = "assistant",
                            content = finalText,
                            createdAt = now + 1,
                            activityId = activityId,
                            cardsJson = localCardsJson,
                        ),
                    )
                } else {
                    withContext(NonCancellable) {
                        if (insertedUserRow) db.chatDao().delete(userId)
                        db.chatDao().delete(assistantId)
                    }
                    assistantStarted = false
                    _error.value = "No response received from ${creds.provider.displayName}."
                    _lastFailedPrompt.value = trimmed
                }
            } catch (e: CancellationException) {
                withContext(NonCancellable) {
                    val partial = reply.toString().trim()
                    if (assistantStarted && partial.isNotEmpty()) {
                        db.chatDao().upsert(
                            ChatMessageEntity(
                                id = assistantId,
                                sessionId = effectiveSessionId,
                                role = "assistant",
                                content = partial,
                                createdAt = now + 1,
                                activityId = activityId,
                            ),
                        )
                    } else if (insertedUserRow) {
                        db.chatDao().delete(userId)
                        db.chatDao().delete(assistantId)
                    }
                }
                throw e
            } catch (e: IOException) {
                withContext(NonCancellable) {
                    val partial = reply.toString().trim()
                    if (assistantStarted && partial.isNotEmpty()) {
                        db.chatDao().upsert(
                            ChatMessageEntity(
                                id = assistantId,
                                sessionId = effectiveSessionId,
                                role = "assistant",
                                content = partial,
                                createdAt = now + 1,
                                activityId = activityId,
                            ),
                        )
                    } else if (insertedUserRow) {
                        db.chatDao().delete(userId)
                        db.chatDao().delete(assistantId)
                    }
                }
                if (activeStreamId == streamId) {
                    _error.value = e.message?.take(200) ?: "Could not reach AI provider."
                    _lastFailedPrompt.value = if (!assistantStarted) trimmed else null
                }
            } catch (_: Throwable) {
                withContext(NonCancellable) {
                    if (!assistantStarted && insertedUserRow) {
                        db.chatDao().delete(userId)
                        db.chatDao().delete(assistantId)
                    }
                }
                if (activeStreamId == streamId) {
                    _error.value = "Local AI request failed."
                    _lastFailedPrompt.value = if (!assistantStarted) trimmed else null
                }
            } finally {
                withContext(NonCancellable) {
                    if (activeStreamId == streamId) {
                        _streaming.value = false
                    }
                }
            }
        }
    }

    private suspend fun applyLocalPlanChange(
        goalId: String,
        operations: JsonArray,
        proposalHash: String,
    ): PlanChangeActionResult {
        val repo = repository ?: return PlanChangeActionResult.Error("Local plan repository unavailable.")
        if (db.goalDao().byId(goalId)?.isDemo == true) {
            return PlanChangeActionResult.Error("Sample demo plans cannot be modified.")
        }
        if (operations.isEmpty() || operations.size > LocalWorkoutProposalParser.MAX_PLAN_STUDIO_OPERATIONS) {
            return PlanChangeActionResult.Error("Invalid number of workout operations.")
        }
        val expectedHash = LocalWorkoutProposalParser.computeLocalHash(goalId, operations)
        if (proposalHash != expectedHash) {
            return PlanChangeActionResult.Conflict("Proposal integrity check failed. Ask the coach to re-propose.")
        }
        val parsedOps = operations.mapNotNull { (it as? JsonObject)?.let(LocalWorkoutProposalParser::parseSingleOp) }
        if (parsedOps.size != operations.size) {
            return PlanChangeActionResult.Error("One or more proposed workout operations failed validation.")
        }
        val netAdds = parsedOps.count { it.action == "add" } - parsedOps.count { it.action == "delete" }
        if (netAdds > 0) {
            val existingCount = db.workoutDao().forGoal(goalId).size
            if (existingCount + netAdds > LocalWorkoutProposalParser.MAX_WORKOUTS_PER_GOAL) {
                return PlanChangeActionResult.Error("A training plan cannot exceed ${LocalWorkoutProposalParser.MAX_WORKOUTS_PER_GOAL} workouts.")
            }
        }
        // Pre-validate all target workouts belong to this plan before mutating anything.
        for (op in parsedOps) {
            if (op.action != "add") {
                val workoutId = op.workoutId
                    ?: return PlanChangeActionResult.Error("Missing workoutId for ${op.action} operation.")
                val existing = db.workoutDao().byId(workoutId)
                    ?: return PlanChangeActionResult.Conflict("Workout $workoutId is no longer in this plan.")
                if (existing.goalId != goalId) {
                    return PlanChangeActionResult.Error("Workout does not belong to the active plan.")
                }
            }
        }
        return try {
            // Single batch snapshot so undoLastEdit reverts the entire proposal atomically.
            repo.snapshotGoalForBatch(goalId)
            for (op in parsedOps) {
                when (op.action) {
                    "add" -> {
                        val date = java.time.LocalDate.parse(op.scheduledDate!!)
                        val workoutType = op.workoutType ?: com.runflow2.app.domain.model.WorkoutType.EASY
                        val inferredSport = inferSportForWorkoutType(workoutType)
                        val createdId = repo.createWorkoutInGoal(
                            goalId = goalId,
                            date = date,
                            workoutType = workoutType,
                            name = op.name,
                            distanceKm = op.distanceKm,
                            paceSecPerKm = op.paceSecPerKm,
                            phase = op.phase ?: com.runflow2.app.domain.model.PlanPhase.BASE,
                            structuredStepsJson = op.structuredStepsJson,
                            targetDurationSec = op.targetDurationSec,
                            takeSnapshot = false,
                        )
                        if (
                            op.description != null ||
                            op.targetPaceMinSecPerKm != null ||
                            op.targetPaceMaxSecPerKm != null ||
                            op.targetHrZone != null ||
                            inferredSport != "RUN"
                        ) {
                            db.workoutDao().byId(createdId)?.let { created ->
                                repo.saveWorkout(
                                    created.copy(
                                        sport = inferredSport,
                                        description = op.description ?: created.description,
                                        targetPaceMinSecPerKm = op.targetPaceMinSecPerKm?.toDouble() ?: created.targetPaceMinSecPerKm,
                                        targetPaceMaxSecPerKm = op.targetPaceMaxSecPerKm?.toDouble() ?: created.targetPaceMaxSecPerKm,
                                        targetHrZone = op.targetHrZone ?: created.targetHrZone,
                                    ),
                                    changeSchedule = false,
                                    takeSnapshot = false,
                                )
                            }
                        }
                    }
                    "move" -> {
                        val existing = db.workoutDao().byId(op.workoutId!!)
                            ?: return PlanChangeActionResult.Conflict("Workout ${op.workoutId} is no longer in this plan.")
                        val date = java.time.LocalDate.parse(op.scheduledDate!!)
                        val moved = existing.copy(
                            scheduledDate = com.runflow2.app.core.util.Format.epochMillis(date),
                        )
                        repo.saveWorkout(moved, changeSchedule = true, takeSnapshot = false)
                    }
                    "modify", "reduce" -> {
                        val existing = db.workoutDao().byId(op.workoutId!!)
                            ?: return PlanChangeActionResult.Conflict("Workout ${op.workoutId} is no longer in this plan.")
                        val nextDateMillis = op.scheduledDate?.let {
                            com.runflow2.app.core.util.Format.epochMillis(java.time.LocalDate.parse(it))
                        } ?: existing.scheduledDate
                        val nextSport = op.workoutType?.let { inferSportForWorkoutType(it, existing.sport) } ?: existing.sport
                        val updated = existing.copy(
                            scheduledDate = nextDateMillis,
                            workoutType = op.workoutType?.name ?: existing.workoutType,
                            sport = nextSport,
                            phase = op.phase?.name ?: existing.phase,
                            customName = op.name ?: existing.customName,
                            description = op.description ?: existing.description,
                            targetDistanceKm = op.distanceKm ?: existing.targetDistanceKm,
                            targetDurationSec = op.targetDurationSec ?: existing.targetDurationSec,
                            targetPaceSecPerKm = op.paceSecPerKm ?: existing.targetPaceSecPerKm,
                            targetPaceMinSecPerKm = op.targetPaceMinSecPerKm?.toDouble() ?: existing.targetPaceMinSecPerKm,
                            targetPaceMaxSecPerKm = op.targetPaceMaxSecPerKm?.toDouble() ?: existing.targetPaceMaxSecPerKm,
                            targetHrZone = op.targetHrZone ?: existing.targetHrZone,
                            structuredStepsJson = op.structuredStepsJson ?: existing.structuredStepsJson,
                        )
                        repo.saveWorkout(
                            updated,
                            changeSchedule = op.scheduledDate != null,
                            takeSnapshot = false,
                        )
                    }
                    "delete" -> {
                        val existing = db.workoutDao().byId(op.workoutId!!)
                        if (existing != null && existing.goalId == goalId) {
                            repo.deleteWorkout(existing.id, takeSnapshot = false)
                        }
                    }
                }
            }
            PlanChangeActionResult.Applied("${LocalWorkoutProposalParser.LOCAL_UNDO_PREFIX}$goalId")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            PlanChangeActionResult.Error(e.message?.take(160) ?: "Failed to apply local workout proposal.")
        }
    }

    private fun inferSportForWorkoutType(
        workoutType: com.runflow2.app.domain.model.WorkoutType,
        fallback: String = "RUN",
    ): String = when (workoutType) {
        com.runflow2.app.domain.model.WorkoutType.RIDE,
        com.runflow2.app.domain.model.WorkoutType.LONG_RIDE,
        com.runflow2.app.domain.model.WorkoutType.RIDE_INTERVALS -> "BIKE"
        com.runflow2.app.domain.model.WorkoutType.SWIM,
        com.runflow2.app.domain.model.WorkoutType.SWIM_DRILL,
        com.runflow2.app.domain.model.WorkoutType.OPEN_WATER_SWIM -> "SWIM"
        com.runflow2.app.domain.model.WorkoutType.STRENGTH -> "STRENGTH"
        com.runflow2.app.domain.model.WorkoutType.CROSS_TRAIN,
        com.runflow2.app.domain.model.WorkoutType.OTHER,
        com.runflow2.app.domain.model.WorkoutType.REST -> fallback
        else -> "RUN"
    }
}
