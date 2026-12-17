package com.runflow2.app.data.sync

import androidx.room.withTransaction
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.data.db.ActivitySyncCursor
import com.runflow2.app.data.workspace.WorkspaceKey
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.net.ActivityDto
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.BaselineDto
import com.runflow2.app.data.net.CreateActivityRequest
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.RunFlowApi
import com.runflow2.app.data.net.ReadinessRequestScope
import com.runflow2.app.data.net.ReadinessUploadPolicy
import com.runflow2.app.data.net.ServerReadinessDto
import com.runflow2.app.data.net.TriggerSyncRequest
import com.runflow2.app.data.net.PatchWorkoutRequest
import com.runflow2.app.data.net.UpdateActivityRequest
import com.runflow2.app.data.net.UpdateGoalRequest
import com.runflow2.app.data.net.UpdateProfileRequest
import com.runflow2.app.data.net.toWireBody
import com.runflow2.app.data.net.WorkoutCreatePayload
import com.runflow2.app.data.net.WorkoutDeletePayload
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.repo.UploadResult
import com.runflow2.app.data.repo.WorkoutMoves
import com.runflow2.app.data.repo.InvalidMoveReceipt
import com.runflow2.app.data.repo.mayUploadActivity
import com.runflow2.app.data.repo.mayUploadHealthDate
import com.runflow2.app.data.sync.applyTo
import com.runflow2.app.data.sync.mergeInto
import com.runflow2.app.data.sync.reconcileCreatedWorkout
import com.runflow2.app.data.sync.toWorkoutEntity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import retrofit2.HttpException
import java.io.IOException
import java.time.LocalDate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

data class SyncStatus(
    val running: Boolean = false,
    val lastSyncAt: Long? = null,
    val lastMessage: String? = null,
)

data class SyncResult(
    val pushed: Int = 0,
    val pulled: Int = 0,
    val pruned: Int = 0,
    val failed: Int = 0,
    val skipped: Boolean = false,
    val retryable: Boolean = false,
)

/**
 * Payload of a [SyncManager.TYPE_REVISION_REQUIRED] queue row: the request the
 * server set aside, kept for review. The row keeps its `localId`.
 */
@Serializable
data class RevisionRequiredRequest(
    /** The outbox type the request had before it was set aside. */
    val originalType: String,
    val code: Int,
    /** The server's error code when it sent one (`REVISION_REQUIRED`). */
    val error: String?,
    /** The request body exactly as it was queued. */
    val payload: String,
)

/**
 * Offline-first reconciliation against the RunFlow server.
 *
 * Room is the single source of truth for the UI; this manager only
 * reconciles it with the server: server data is pulled first, preserving
 * dirty edits and queued deletion tombstones, then pending edits are pushed.
 * Completed pulls prune rows the server no longer has. The outbox survives
 * process death, reboots and indefinite offline periods.
 */
class SyncManager(
    private val db: AppDatabase,
    private val client: NetworkClient,
    private val authStore: AuthStore,
    private val settings: SettingsRepository,
    private val repository: RunFlowRepository,
    private val healthConnect: com.runflow2.app.data.health.HealthConnectManager? = null,
    private val syncScope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
    companion object {
        private const val TAG = "Sync"
        const val TYPE_ACTIVITY_CREATE = "activity_create"
        const val TYPE_ACTIVITY_UPDATE = "activity_update"
        const val TYPE_ACTIVITY_DELETE = "activity_delete"
        const val TYPE_ACTIVITY_STRAVA_UPLOAD = "activity_strava_upload"
        const val TYPE_PROFILE_UPDATE = "profile_update"
        const val TYPE_WORKOUT_CREATE = "workout_create"
        const val TYPE_WORKOUT_UPDATE = "workout_update"
        const val TYPE_WORKOUT_MOVE = WorkoutMoves.TYPE_WORKOUT_MOVE
        const val TYPE_WORKOUT_DELETE = "workout_delete"
        const val TYPE_GOAL_UPDATE = "goal_update"
        const val TYPE_GOAL_DELETE = "goal_delete"
        /** A plan that requires revision-checked edits answers a revisionless write with this status. */
        internal const val HTTP_REVISION_REQUIRED = 428
        /** Queue rows set aside for review after HTTP 428; they are kept, not drained. */
        const val TYPE_REVISION_REQUIRED = "revision_required"
        /** Why those rows were set aside, for the surfaces that list them. */
        const val REVISION_REQUIRED_MESSAGE =
            "This plan requires revision-checked edits. Update the app or review this plan on the web."
        private const val MAX_OUTBOX_PER_SYNC = 100
        private const val PAGE_SIZE = 100
        private const val MAX_PAGES = 60
        private const val STRAVA_TRIGGER_INTERVAL_MS = 6 * 60 * 60 * 1000L // 6h
        /** Device-plan uploads per sync cycle, bounding the work per drain. */
        private const val MAX_PLAN_UPLOADS_PER_SYNC = 5
        /** Readiness day-records pushed per sync cycle (a backlog after long offline periods). */
        private const val MAX_READINESS_PUSHES_PER_SYNC = 8
        /** Overlapping history window pulled on each readiness sync. */
        private const val READINESS_PULL_DAYS = 90L
    }

    private val mutex = Mutex()
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
    @Volatile private var retired = false
    private var fastPushJob: Job? = null
    private var outboxDependencyMessage: String? = null
    private var outboxReviewMessage: String? = null
    private var revisionRequiredCount = 0

    private data class ActivityDependencyDeferred(val activityId: String) : Exception()
    private class StravaUploadDeferred(message: String) : Exception(message)

    init {
        repository.onMutationCommitted = { triggerFastPush(it) }
    }

    private val _status = MutableStateFlow(SyncStatus())
    val status: StateFlow<SyncStatus> = _status

    /** Outbox depth for UI badges. */
    val pendingCount = db.syncQueueDao().observePendingCount()

    internal fun retire() {
        retired = true
        repository.onMutationCommitted = null
    }

    internal suspend fun awaitIdle() = mutex.withLock { }

    fun triggerFastPush(reason: String = "mutation") {
        if (retired) return
        fastPushJob?.cancel()
        fastPushJob = syncScope.launch {
            delay(250)
            // Cancel only the debounce, not an in-flight server write.
            syncScope.launch { pushPendingNow(reason) }
        }
    }

    suspend fun pushPendingNow(reason: String): SyncResult = guardSync("fast push", reason) { mutex.withLock {
        if (retired || !settings.settingsOnce().connectionEnabled) return SyncResult(skipped = true)
        client.awaitReady()
        client.awaitOrigin(settings.settings.map { it.serverUrl })
        authStore.state.first { it.initialized }
        if (!authStore.state.value.loggedIn) {
            AppLog.d(TAG, "pushPendingNow skipped (not signed in), reason=$reason")
            return SyncResult(skipped = true)
        }
        AppLog.i(TAG, "pushPendingNow start, reason=$reason")
        _status.value = _status.value.copy(running = true, lastMessage = "Syncing…")
        val result = try {
            withContext(Dispatchers.IO) {
                cleanDemoDataOnFirstLogin()
                if (uploadsAllowed()) uploadLocalPlans()
                val (pushed, failed, retryable) = drainOutbox()
                var readinessRetryable = false
                try {
                    if (generalReadsAllowed() && uploadsAllowed()) pushDirtyReadiness()
                } catch (e: IOException) {
                    readinessRetryable = true
                    AppLog.w(TAG, "readiness fast-push skipped (${e.message ?: "io error"})")
                } catch (e: HttpException) {
                    if (e.code() == 401) throw e
                    if (e.code() == 429) deferUploads(e, general = true)
                    AppLog.w(TAG, "readiness fast-push failed: HTTP ${e.code()}", e)
                }
                SyncResult(pushed = pushed, failed = failed, retryable = retryable || readinessRetryable)
            }
        } catch (e: IOException) {
            AppLog.w(TAG, "pushPendingNow offline (${e.message ?: "io error"}), reason=$reason", e)
            _status.value = SyncStatus(
                running = false,
                lastSyncAt = _status.value.lastSyncAt,
                lastMessage = "Offline — changes stay queued",
            )
            return SyncResult(skipped = true, retryable = true)
        } catch (e: HttpException) {
            AppLog.e(TAG, "pushPendingNow aborted: server error ${e.code()}", e)
            _status.value = SyncStatus(
                running = false,
                lastSyncAt = _status.value.lastSyncAt,
                lastMessage = "Server error ${e.code()}",
            )
            return SyncResult(failed = 1)
        } finally {
            _status.value = _status.value.copy(running = false)
        }

        val now = System.currentTimeMillis()
        val msg = buildString {
            append(if (result.pushed > 0) "↑${result.pushed} " else "")
            append(if (result.failed > 0) "⚠${result.failed}" else "")
            val pending = db.syncQueueDao().pendingCount()
            if (pending > 0) {
                append(" $pending queued")
                outboxDependencyMessage?.let { append(" — $it") }
            }
            // Shown even with nothing queued: a set-aside row is no longer pending.
            outboxReviewMessage?.let { append(" — $it") }
            if (!generalReadsAllowed()) append(" Server rate limited — retry later")
            if (isEmpty()) append("Up to date")
        }
        _status.value = SyncStatus(running = false, lastSyncAt = now, lastMessage = msg.trim())
        settings.setLastSync(now, msg.trim())
        AppLog.i(TAG, "pushPendingNow done (${msg.trim()}), reason=$reason")
        result
    } }

    suspend fun syncNow(reason: String, forceStrava: Boolean = false): SyncResult = guardSync("sync", reason) { mutex.withLock {
        if (retired) return SyncResult(skipped = true)
        healthConnect?.let { hc ->
            runCatching { hc.importIfEnabled() }.onFailure {
                if (it is CancellationException) throw it
                AppLog.w(TAG, "Health Connect import error (${it.javaClass.simpleName})")
            }
            runCatching { hc.retryPendingAutoExports() }.onFailure {
                if (it is CancellationException) throw it
                AppLog.w(TAG, "Health Connect auto-export retry error (${it.javaClass.simpleName})")
            }
        }
        if (!settings.settingsOnce().connectionEnabled) return SyncResult(skipped = true)
        client.awaitReady()
        client.awaitOrigin(settings.settings.map { it.serverUrl })
        authStore.state.first { it.initialized }
        if (!authStore.state.value.loggedIn) {
            AppLog.d(TAG, "sync skipped (not signed in), reason=$reason")
            return SyncResult(skipped = true)
        }
        AppLog.i(TAG, "sync start, reason=$reason forceStrava=$forceStrava")
        _status.value = _status.value.copy(running = true, lastMessage = "Syncing…")
        val result = try {
            withContext(Dispatchers.IO) { runSync(forceStrava) }
        } catch (e: IOException) {
            AppLog.w(TAG, "sync offline (${e.message ?: "io error"}), reason=$reason", e)
            _status.value = SyncStatus(running = false, lastSyncAt = _status.value.lastSyncAt,
                lastMessage = "Offline — changes stay queued")
            return SyncResult(skipped = true, retryable = true)
        } catch (e: HttpException) {
            AppLog.e(TAG, "sync aborted: server error ${e.code()}", e)
            _status.value = SyncStatus(running = false, lastSyncAt = _status.value.lastSyncAt,
                lastMessage = "Server error ${e.code()}")
            return SyncResult(failed = 1)
        } finally {
            // ensure running flag always clears even on unexpected throw
            _status.value = _status.value.copy(running = false)
        }

        // Pulled server data may move the athlete's body metrics (resting HR,
        // believable max HR, auto zone boundaries) — best-effort so a failure
        // here can never fail the sync.
        runCatching { repository.refreshBodyFromData() }
            .onFailure { if (it is CancellationException) throw it; AppLog.w(TAG, "body auto-refresh failed (${it.message})") }

        // The server's two-metric VDOT/VO2max stats — fetched after the pull so
        // the server's fresh computation reflects the data just synced.
        // Best-effort: a failure keeps the previous snapshot and analytics fall
        // back to the on-device engine (offline port) when it goes stale.
        if (generalReadsAllowed()) repository.refreshServerMetrics()
            .onFailure {
                if (it is CancellationException) throw it
                if (it is HttpException && it.code() == 429) deferUploads(it, general = true)
                if (it is HttpException && it.code() == 401) throw it
                AppLog.w(TAG, "server metrics refresh failed (${it.message})")
            }

        val now = System.currentTimeMillis()
        val msg = buildString {
            append(if (result.pushed > 0) "↑${result.pushed} " else "")
            append(if (result.pulled > 0) "↓${result.pulled} " else "")
            append(if (result.failed > 0) "⚠${result.failed}" else "")
            val pending = db.syncQueueDao().pendingCount()
            if (pending > 0) {
                append(" $pending queued")
                outboxDependencyMessage?.let { append(" — $it") }
            }
            // Shown even with nothing queued: a set-aside row is no longer pending.
            outboxReviewMessage?.let { append(" — $it") }
            if (!generalReadsAllowed()) append(" Server rate limited — retry later")
            if (isEmpty()) append("Up to date")
        }
        _status.value = SyncStatus(running = false, lastSyncAt = now, lastMessage = msg.trim())
        settings.setLastSync(now, msg.trim())
        AppLog.i(TAG, "sync done (${msg.trim()}), reason=$reason")
        result
    } }

    /** Explicit recovery: download first, archive local edits, then replace only the profile. */
    suspend fun restoreWebProfile(context: android.content.Context): java.io.File = mutex.withLock {
        check(!retired) { "Workspace changed" }
        withContext(Dispatchers.IO) {
            client.awaitReady()
            client.awaitOrigin(settings.settings.map { it.serverUrl })
            val account = authStore.state.first { it.initialized }
            check(account.loggedIn && !account.userId.isNullOrBlank()) { "Sign in before restoring your web profile." }
            val before = settings.settingsOnce()
            val origin = com.runflow2.app.data.net.Api.normalizeServerUrl(before.serverUrl)
            if (!generalReadsAllowed()) {
                val seconds = ((before.generalReadCooldownUntil - System.currentTimeMillis()) / 1000 + 1).coerceAtLeast(1)
                throw IOException("Server rate limited. Try again in $seconds seconds.")
            }
            val snapshot = db.withTransaction {
                ProfileRecoverySnapshot(db.profileDao().get(), db.syncQueueDao().allForType(TYPE_PROFILE_UPDATE))
            }
            _status.value = _status.value.copy(running = true, lastMessage = "Downloading web profile…")
            try {
                val server = client.api().profile().user
                check(server.id == account.userId) { "Server returned a different account. Local profile was kept." }
                check(profilePreferences(settings.settingsOnce()) == profilePreferences(before)) {
                    "Profile settings changed during download. Try again."
                }
                check(com.runflow2.app.data.net.Api.normalizeServerUrl(settings.settingsOnce().serverUrl) == origin) {
                    "Server changed during download. Try again."
                }
                val backupSettings = org.json.JSONObject().apply {
                    put("accountId", account.userId); put("server", origin)
                    put("ftpWatts", before.ftpWatts); put("autoEstimateFtp", before.autoEstimateFtp)
                    put("includeCrossTraining", before.includeCrossTraining)
                    put("effectiveVo2maxCorrection", before.effectiveVo2maxCorrection)
                    put("primaryLoadMetric", before.primaryLoadMetric)
                }
                val archive = ProfileRecovery(context.applicationContext, db, settings.workspaceStorageKey).replaceFromWeb(
                    server, account.email, snapshot, backupSettings,
                ) {
                    check(authStore.state.value.loggedIn && authStore.state.value.userId == account.userId && client.baseUrl == origin) {
                        "Account or server changed during download. Local profile was kept."
                    }
                }
                applyProfileSettings(server)
                settings.markProfileHydrated(settings.profileHydrationKey(account.userId, origin))
                authStore.updateEmailIfMissing(server.email)
                repository.invalidateAnalyticsCache()
                _status.value = _status.value.copy(lastMessage = "Web profile restored")
                AppLog.i(TAG, "Web profile restored; previous local profile archived")
                archive
            } catch (e: HttpException) {
                if (e.code() == 429) deferUploads(e, general = true)
                _status.value = _status.value.copy(lastMessage = "Web profile restore deferred")
                throw e
            } finally {
                _status.value = _status.value.copy(running = false)
            }
        }
    }

    private fun profilePreferences(s: com.runflow2.app.data.repo.AppSettings): List<Any> =
        listOf(s.ftpWatts, s.autoEstimateFtp, s.includeCrossTraining, s.effectiveVo2maxCorrection, s.primaryLoadMetric)

    private suspend fun applyProfileSettings(server: com.runflow2.app.data.net.UserDto) {
        server.ftpWatts?.let { settings.setFtpWatts(it) }
        server.autoEstimateFtp?.let { settings.setAutoEstimateFtp(it) }
        server.effectiveVo2maxCorrectionFactor?.let { settings.setEffectiveVo2maxCorrection(it) }
        server.includeCrossTraining?.let { settings.setIncludeCrossTraining(it) }
        server.primaryLoadMetric?.let { settings.setPrimaryLoadMetric(it) }
    }

    private suspend inline fun guardSync(operation: String, reason: String, block: () -> SyncResult): SyncResult =
        guardSyncFailures(block) { e ->
            AppLog.e(TAG, "$operation failed unexpectedly, reason=$reason", e)
            _status.value = _status.value.copy(running = false, lastMessage = "Sync failed — changes stay queued")
        }

    private suspend fun runSync(forceStrava: Boolean): SyncResult {
        var pushed = 0
        var failed = 0

        cleanDemoDataOnFirstLogin()

        AppLog.i(TAG, "Reconciling the active account workspace")
        // ---- profile ----
        try {
            val profile = db.profileDao().get()
            if (!generalReadsAllowed()) {
                AppLog.i(TAG, "profile pull deferred by server rate limit")
            } else if (profile == null || !profile.dirty) {
                val userId = authStore.state.value.userId
                val origin = settings.settingsOnce().serverUrl
                val generation = client.connectionGeneration()
                val server = client.api().profile().user
                if (userId.isNullOrBlank() || authStore.state.value.userId != userId ||
                    settings.settingsOnce().serverUrl != origin || server.id != userId) {
                    throw IOException("Profile account or origin changed during pull")
                }
                client.withConnectionFence(generation) {
                    val stored = db.withTransaction {
                        val current = db.profileDao().get()
                        if (current != profile || current?.dirty == true) false
                        else { db.profileDao().upsert(server.applyTo(current ?: ProfileEntity(), authStore.state.value.email)); true }
                    }
                    if (!stored) throw IOException("Profile changed during pull")
                    settings.markProfileHydrated(settings.profileHydrationKey(userId, origin))
                    applyProfileSettings(server)
                    // A Strava account may only get its email server-side later
                    // (profile:read_all scope) — persist it once it shows up.
                    authStore.updateEmailIfMissing(server.email)
                }
                AppLog.i(TAG, "profile pull succeeded")
            } else {
                AppLog.i(TAG, "profile pull skipped: local edits pending")
            }
        } catch (e: IOException) {
            // offline mid-sync: fine
            failed++
            AppLog.w(TAG, "profile pull skipped (${e.message ?: "io error"})")
        } catch (e: HttpException) {
            if (e.code() == 401) throw e
            if (e.code() == 429) deferUploads(e, general = true)
            failed++
            AppLog.w(TAG, "profile pull failed: HTTP ${e.code()}", e)
        } catch (e: CancellationException) { throw e
        } catch (e: Exception) { failed++; AppLog.e(TAG, "profile pull failed", e) }

        var pulled = 0
        var pruned = 0
        try {
            val (count, removed) = if (generalReadsAllowed()) pullPlans() else {
                AppLog.i(TAG, "plan pull deferred by server rate limit")
                0 to 0
            }
            pulled += count
            pruned += removed
            if (generalReadsAllowed()) AppLog.i(TAG, "plan pull succeeded: $count plan(s), $removed pruned")
        } catch (e: CancellationException) { throw e
        } catch (e: HttpException) {
            if (e.code() == 401) throw e
            if (e.code() == 429) deferUploads(e, general = true)
            failed++
            AppLog.w(TAG, "plan pull failed: HTTP ${e.code()}", e)
        } catch (e: Exception) { failed++; AppLog.e(TAG, "plan pull failed", e) }

        try {
            val (count, removed) = pullActivities()
            pulled += count
            pruned += removed
            AppLog.i(TAG, "activity pull succeeded: $count activity(ies), $removed pruned")
        } catch (e: CancellationException) { throw e
        } catch (e: HttpException) {
            if (e.code() == 401) throw e
            failed++
            AppLog.w(TAG, "activity pull failed: HTTP ${e.code()}", e)
        } catch (e: Exception) { failed++; AppLog.e(TAG, "activity pull failed", e) }

        if (uploadsAllowed()) uploadLocalPlans()
        val (outboxPushed, outboxFailed, outboxRetryable) = drainOutbox()
        pushed += outboxPushed
        failed += outboxFailed

        // ---- server-side Strava import. Throttled to every 6h for the
        // periodic/startup path; explicit user pulls (pull-to-refresh, manual
        // "Sync now") force it so fresh Strava activities show up on demand. ----
        val lastTrigger = settings.settingsOnce().lastStravaTriggerAt
        if (uploadsAllowed() && (forceStrava || System.currentTimeMillis() - lastTrigger > STRAVA_TRIGGER_INTERVAL_MS)) {
            try {
                val api = client.api()
                val started = try {
                    api.triggerServerSync(TriggerSyncRequest(automatic = !forceStrava))
                } catch (error: HttpException) {
                    if (error.code() != 409) throw error
                    null // Another client already started the same import.
                }
                settings.setLastStravaTrigger(System.currentTimeMillis())
                val imported = started?.activitiesSynced ?: 0
                // Startup and periodic sync stay nonblocking. A manual sync can
                // follow a short import and fetch its changes before returning.
                if (imported > 0 || (forceStrava && (started == null || started.syncStarted) &&
                        awaitStravaImport(api, started?.lastSyncAt))) {
                    try {
                        val again = pullActivities()
                        pulled += again.first
                        pruned += again.second
                        AppLog.i(TAG, "post-Strava activity pull succeeded: ${again.first} activity(ies), ${again.second} pruned")
                    } catch (e: HttpException) {
                        if (e.code() == 401) throw e
                        AppLog.w(TAG, "post-Strava activity pull failed: HTTP ${e.code()}", e)
                    }
                }
            } catch (e: HttpException) {
                if (e.code() == 401) throw e
                if (e.code() == 429) deferUploads(e)
                AppLog.w(TAG, "server Strava import failed: HTTP ${e.code()}", e)
            } catch (e: IOException) {
                AppLog.w(TAG, "server Strava import unreachable (${e.message ?: "io error"})", e)
            }
        }

        // ---- readiness: daily health metrics + score push / history pull ----
        try {
            if (generalReadsAllowed()) syncReadiness()
        } catch (e: IOException) {
            // offline mid-sync: whatever was pushed stays queued (dirty)
            AppLog.w(TAG, "readiness sync skipped (${e.message ?: "io error"})")
        } catch (e: HttpException) {
            if (e.code() == 401) throw e
            if (e.code() == 429) deferUploads(e, general = true)
            AppLog.w(TAG, "readiness sync failed: HTTP ${e.code()}", e)
        }

        // ---- workout auto-link suggestions (Decision U2 / D6) ----
        try {
            repository.matchWorkoutsWithActivities()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLog.w(TAG, "workout auto-link matching failed: ${e.message}", e)
        }

        return SyncResult(pushed = pushed, pulled = pulled, pruned = pruned, failed = failed, retryable = outboxRetryable)
    }

    private suspend fun generalReadsAllowed(): Boolean = settings.settingsOnce().generalReadCooldownUntil <= System.currentTimeMillis()

    private suspend fun uploadsAllowed(): Boolean {
        val s = settings.settingsOnce()
        val now = System.currentTimeMillis()
        return s.uploadCooldownUntil <= now && s.generalReadCooldownUntil <= now
    }

    private suspend fun deferUploads(error: HttpException, general: Boolean = false) {
        val response = error.response()
        val body = runCatching {
            response?.errorBody()?.source()?.peek()?.let { source ->
                source.request(16_385)
                source.readUtf8(minOf(source.buffer.size, 16_384))
            }
        }.getOrNull()
        val until = maxOf(settings.settingsOnce().uploadCooldownUntil,
            retryAfterUntil(response?.headers()?.get("Retry-After"), System.currentTimeMillis(), body))
        settings.setUploadCooldownUntil(until)
        if (general) settings.setGeneralReadCooldownUntil(maxOf(settings.settingsOnce().generalReadCooldownUntil, until))
        AppLog.w(TAG, "${if (general) "general requests and uploads" else "uploads"} deferred until $until after HTTP 429")
    }

    private suspend fun drainOutbox(): Triple<Int, Int, Boolean> {
        var pushed = 0
        var failed = 0
        var retryable = false
        outboxDependencyMessage = null
        outboxReviewMessage = null
        revisionRequiredCount = 0
        if (!uploadsAllowed()) {
            outboxDependencyMessage = "Uploads rate limited — retry later"
            AppLog.w(TAG, "outbox drain deferred by upload cooldown")
            return Triple(0, 0, false)
        }
        val policy = settings.settingsOnce()
        if (policy.uploadActivitiesEnabled && policy.uploadExistingActivitiesEnabled) queueExistingActivities()
        // Scan past consent/dependency blocks without charging them to the upload budget.
        // Activity creates go first, even when their IDs lie beyond the first batch.
        var afterId = 0L
        var activityCreates = true
        var attempted = 0
        var heldByPlanConsent = 0
        var heldByActivityConsent = 0
        var heldByMoveReview = 0
        drain@ while (attempted < MAX_OUTBOX_PER_SYNC) {
            val batch = db.syncQueueDao().nextBatchAfter(afterId, MAX_OUTBOX_PER_SYNC, activityCreates)
            if (batch.isEmpty()) {
                if (!activityCreates) break
                activityCreates = false
                afterId = 0L
                continue
            }
            for (candidate in batch) {
                if (attempted >= MAX_OUTBOX_PER_SYNC) break@drain
                afterId = candidate.id
                val item = db.syncQueueDao().pendingById(candidate.id) ?: continue
                val policy = settings.settingsOnce()
                if (!policy.connectionEnabled) break@drain
                if (item.entityType.startsWith("activity_")) {
                    val deleting = item.entityType == TYPE_ACTIVITY_DELETE
                    if (!deleting && !policy.uploadActivitiesEnabled) {
                        heldByActivityConsent++
                        continue
                    }
                    val activity = db.activityDao().byId(item.localId)
                    if (!deleting && activity == null) {
                        db.syncQueueDao().markCompleted(item.id)
                        continue
                    }
                    if (item.entityType == TYPE_ACTIVITY_STRAVA_UPLOAD &&
                        (!policy.stravaAutoUploadEnabled || !activity?.stravaId.isNullOrBlank() ||
                            activity == null || activity.startDate < policy.uploadActivitiesConsentSince)) {
                        db.syncQueueDao().markCompleted(item.id)
                        continue
                    }
                    val date = if (deleting) runCatching {
                        json.parseToJsonElement(item.payloadJson).jsonObject["startDate"]?.jsonPrimitive?.longOrNull
                    }.getOrNull() else activity?.startDate
                    if (!deleting && !(date?.let { policy.mayUploadActivity(it) } ?: policy.uploadExistingActivitiesEnabled)) {
                        heldByActivityConsent++
                        continue
                    }
                    if (item.entityType == TYPE_ACTIVITY_UPDATE &&
                        (activity?.serverId == null || db.syncQueueDao().pendingFor(TYPE_ACTIVITY_CREATE, item.localId).isNotEmpty() ||
                            db.syncQueueDao().pendingFor(TYPE_ACTIVITY_UPDATE, item.localId).any { it.id < item.id })) continue
                }
                if ((item.entityType.startsWith("workout_") || item.entityType.startsWith("goal_") || item.entityType == TYPE_PROFILE_UPDATE) && !policy.uploadPlansEnabled) {
                    heldByPlanConsent++
                    continue
                }
                if (item.entityType == TYPE_PROFILE_UPDATE) {
                    // An older attempted profile must settle before a newer full-state patch.
                    if (db.syncQueueDao().pendingFor(TYPE_PROFILE_UPDATE, item.localId).any { it.id < item.id }) continue
                    val s = settings.settingsOnce()
                    val account = authStore.state.value
                    val profile = db.profileDao().get()
                    val hydrated = !account.userId.isNullOrBlank() && s.profileHydrationKey == settings.profileHydrationKey(account.userId, s.serverUrl)
                    if (!hydrated && (profile == null || profile.name.trim().equals("RunFlow Athlete", ignoreCase = true))) {
                        AppLog.w(TAG, "Profile update deferred: use web profile in Settings")
                        continue
                    }
                }
                val moves = repository.workoutMoves
                val moveQueue = moves.ownsQueueType(item.entityType)
                if (moveQueue && !moves.sendsQueueType(item.entityType)) {
                    heldByMoveReview++
                    continue
                }
                if (item.entityType == TYPE_GOAL_UPDATE &&
                    db.syncQueueDao().pendingFor(TYPE_GOAL_UPDATE, item.localId).any { it.id < item.id }) continue
                if (item.entityType == TYPE_WORKOUT_UPDATE) {
                    if (moves.hasActiveEdit(item.localId)) {
                        heldByMoveReview++
                        continue
                    }
                    if (db.syncQueueDao().pendingFor(TYPE_WORKOUT_CREATE, item.localId).isNotEmpty() ||
                        db.syncQueueDao().pendingFor(TYPE_WORKOUT_UPDATE, item.localId).any { it.id < item.id }
                    ) continue
                }
                if (item.entityType == TYPE_WORKOUT_DELETE) {
                    if (moves.hasActiveEdit(item.localId)) {
                        heldByMoveReview++
                        continue
                    }
                    if (db.syncQueueDao().pendingFor(TYPE_WORKOUT_CREATE, item.localId).isNotEmpty()) continue
                }
                val now = System.currentTimeMillis()
                try {
                    attempted++
                    if (moveQueue) {
                        if (moves.push(item)) pushed++
                    } else {
                        handleOutboxItem(item.id, item.entityType, item.localId, item.payloadJson, item.idempotencyKey)
                        db.syncQueueDao().markCompleted(item.id)
                        pushed++
                    }
                } catch (e: ActivityDependencyDeferred) {
                    attempted--
                    val activity = db.activityDao().byId(e.activityId)
                    val consent = settings.settingsOnce()
                    outboxDependencyMessage = when {
                        activity != null && !consent.mayUploadActivity(activity.startDate) ->
                            "Linked workout blocked: enable activity uploads in Settings or unlink the activity"
                        db.syncQueueDao().pendingFor(TYPE_ACTIVITY_CREATE, e.activityId).isEmpty() ->
                            "Linked workout blocked: retry the activity upload or unlink the activity"
                        else -> outboxDependencyMessage ?: "Linked workouts waiting for activity upload"
                    }
                    AppLog.w(TAG, "Workout update deferred until linked activity is uploaded")
                } catch (e: StravaUploadDeferred) {
                    if (item.retryCount + 1 >= item.maxRetries) {
                        AppLog.w(TAG, "Strava auto-upload for ${item.localId} gave up after ${item.retryCount + 1} tries: ${e.message}")
                        db.syncQueueDao().markCompleted(item.id)
                    } else {
                        db.syncQueueDao().incrementRetry(item.id, now)
                        retryable = true
                        AppLog.i(TAG, "Strava auto-upload for ${item.localId} deferred: ${e.message}")
                    }
                } catch (e: HttpException) {
                    if (e.code() == 401) throw e
                    failed++
                    if (e.code() == 429) {
                        deferUploads(e, general = item.entityType !in setOf(TYPE_ACTIVITY_CREATE, TYPE_ACTIVITY_UPDATE, TYPE_ACTIVITY_DELETE, TYPE_ACTIVITY_STRAVA_UPLOAD))
                        AppLog.w(TAG, "outbox rate limited; queued items retained", e)
                        break@drain
                    } else if (moveQueue) {
                        // A request with an uncertain commit keeps its original key.
                        AppLog.w(TAG, "Workout move deferred: HTTP ${e.code()}")
                        attempted--
                        retryable = true
                        continue
                    } else if (e.code() == HTTP_REVISION_REQUIRED) {
                        // Not a bad request: the plan requires revision-checked
                        // edits. Sending it again cannot succeed, but the edit
                        // is sound, so it is set aside rather than discarded.
                        markRevisionRequired(item, e, now)
                    } else if (e.code() == 409 && item.entityType == TYPE_WORKOUT_UPDATE) {
                        markRevisionRequired(item, e, now)
                    } else if (e.code() in 400..499 && e.code() != 408) {
                        AppLog.e(TAG, "outbox ${item.entityType}(${item.localId}) dead-lettered: HTTP ${e.code()}", e)
                        markOutboxDead(item.id, item.entityType, item.localId, now)
                    } else if (item.retryCount + 1 >= item.maxRetries) {
                        AppLog.e(TAG, "outbox ${item.entityType}(${item.localId}) dead-lettered after ${item.retryCount + 1} tries: HTTP ${e.code()}", e)
                        markOutboxDead(item.id, item.entityType, item.localId, now)
                    } else {
                        db.syncQueueDao().incrementRetry(item.id, now)
                        if (item.entityType == TYPE_ACTIVITY_STRAVA_UPLOAD) retryable = true
                        AppLog.w(TAG, "outbox ${item.entityType}(${item.localId}) deferred: HTTP ${e.code()}", e)
                    }
                } catch (e: InvalidMoveReceipt) {
                    AppLog.w(TAG, "Invalid workout move response, retaining keyed request", e)
                    attempted--
                    retryable = true
                    failed++
                } catch (e: SerializationException) {
                    if (moveQueue) {
                        attempted--
                        retryable = true
                        failed++
                        continue
                    }
                    AppLog.e(TAG, "outbox ${item.entityType}(${item.localId}) dead-lettered: corrupt payload", e)
                    markOutboxDead(item.id, item.entityType, item.localId, now)
                    failed++
                } catch (e: IOException) {
                    AppLog.w(TAG, "outbox push interrupted — will retry without burning retry budget", e)
                    retryable = true
                    break@drain
                }
            }
        }
        if (outboxDependencyMessage == null) {
            when {
                heldByPlanConsent > 0 -> {
                    outboxDependencyMessage = "Plan & workout sync disabled in Settings"
                    AppLog.w(TAG, "$heldByPlanConsent queued plan/workout edit(s) waiting for Plan Sync in Settings")
                }
                heldByMoveReview > 0 -> {
                    outboxDependencyMessage = "Workout move needs review before syncing edits"
                    AppLog.w(TAG, "$heldByMoveReview queued item(s) waiting on workout move review")
                }
                heldByActivityConsent > 0 -> {
                    outboxDependencyMessage = "Activity upload disabled in Settings"
                    AppLog.w(TAG, "$heldByActivityConsent queued activity item(s) waiting for Activity Upload in Settings")
                }
            }
        }
        if (pushed > 0) AppLog.i(TAG, "pushed $pushed outbox item(s)")
        return Triple(pushed, failed, retryable)
    }

    private suspend fun queueExistingActivities() {
        val candidates = db.activityDao().pendingHistoryUploads(MAX_OUTBOX_PER_SYNC)
        for (activity in candidates) {
            val currentSettings = settings.settingsOnce()
            if (!currentSettings.connectionEnabled || !currentSettings.uploadActivitiesEnabled || !currentSettings.uploadExistingActivitiesEnabled) return
            if (!activity.hcRecordId.isNullOrBlank() && !currentSettings.healthMetricsSyncEnabled) continue
            db.withTransaction {
                val current = db.activityDao().byId(activity.id)
                if (current != null && current.serverId == null && !current.isDemo &&
                    (current.hcRecordId.isNullOrBlank() || currentSettings.healthMetricsSyncEnabled) &&
                    db.syncQueueDao().pendingFor(TYPE_ACTIVITY_CREATE, current.id).isEmpty()) {
                    db.activityDao().upsert(current.copy(dirty = true))
                    db.syncQueueDao().insert(current.createMutation())
                }
            }
        }
    }

    private suspend fun readinessScope(): WorkspaceKey.Account {
        val userId = authStore.state.value.userId?.takeIf { it.isNotBlank() }
            ?: throw IOException("Readiness sync requires a known account")
        return WorkspaceKey.Account(client.baseUrl, userId)
    }

    private suspend fun <T> applyReadinessResponse(
        scope: WorkspaceKey.Account,
        generation: Long,
        apply: suspend () -> T,
    ): T = client.withConnectionFence(generation) {
        val current = settings.settingsOnce()
        if (!current.healthMetricsSyncEnabled || authStore.state.value.userId != scope.userId ||
            Api.normalizeServerUrl(current.serverUrl) != scope.origin) {
            throw IOException("Readiness sync scope changed")
        }
        apply()
    }

    private var lastReadinessAttempt: String? = null

    private suspend fun pushDirtyReadiness(): Int {
        val policy = settings.settingsOnce()
        if (!policy.healthMetricsSyncEnabled) return 0
        val scope = readinessScope()
        val generation = client.connectionGeneration()
        val api = client.api()
        val requestScope = ReadinessRequestScope(generation, scope.origin, scope.userId)
        val series = if (policy.uploadExistingHealthEnabled) repository.dailyLoadSeries() else emptyList()

        val candidates = db.dailyEntryDao().dirtyEntries().filter { entry ->
            val previous = entry.readinessSyncState()
            policy.mayUploadHealthDate(entry.date) &&
                (previous == null || (previous.scope == scope.storageKey && !previous.conflict))
        }

        var pushed = 0
        for (candidate in readinessBatch(candidates, lastReadinessAttempt, MAX_READINESS_PUSHES_PER_SYNC)) {
            lastReadinessAttempt = candidate.date
            try {
                val read = api.getReadinessDaily(candidate.date, requestScope)
                if (!read.isSuccessful) throw HttpException(read)
                // Older servers ignore conditional headers. Only send edits to
                // a server that explicitly advertises the write contract.
                if (read.headers()[READINESS_CONTRACT_HEADER] != "1") return pushed
                val raw = read.body() ?: throw IOException("Missing readiness response")
                val remote = if (raw is JsonNull) null else Api.json.decodeFromJsonElement(ServerReadinessDto.serializer(), raw)
                if (remote != null && (remote.date != candidate.date || remote.etag == null)) {
                    throw IOException("Invalid readiness day or revision")
                }
                val sent = applyReadinessResponse(scope, generation) {
                    db.withTransaction {
                        val current = db.dailyEntryDao().byDate(candidate.date) ?: return@withTransaction null
                        val merged = reconcileReadiness(scope.storageKey, current, remote) ?: return@withTransaction null
                        if (current != merged) db.dailyEntryDao().upsert(merged)
                        merged.takeIf { it.dirty && it.readinessSyncState()?.conflict == false }
                    }
                } ?: continue
                val payload = repository.readinessPayloadFor(sent, series,
                    if (policy.uploadExistingHealthEnabled) null else policy.healthMetricsConsentSince)
                val upload = ReadinessUploadPolicy(sent.date, policy.healthMetricsConsentSince,
                    policy.uploadExistingHealthEnabled)
                val response = api.postReadinessDaily(readinessWriteBody(sent, remote, payload),
                    ifMatch = remote?.etag, ifNoneMatch = if (remote == null) "*" else null,
                    scope = requestScope.copy(upload = upload))
                // A concurrent writer won. The next sync fetches the new day
                // against the same base. The local edit remains queued.
                if (response.code() == 409) continue
                if (!response.isSuccessful) throw HttpException(response)
                val canonical = response.body()?.takeIf { it.date == sent.date && it.etag != null }
                    ?: throw IOException("Missing canonical readiness acknowledgment")
                applyReadinessResponse(scope, generation) {
                    db.withTransaction {
                        val current = db.dailyEntryDao().byDate(sent.date) ?: return@withTransaction
                        db.dailyEntryDao().upsert(acknowledgeReadiness(scope.storageKey, sent, current, canonical))
                    }
                }
                pushed++
            } catch (e: HttpException) {
                if (e.code() == 401 || e.code() == 429) throw e
                AppLog.w(TAG, "readiness push for ${candidate.date} failed: HTTP ${e.code()}", e)
            }
        }

        if (pushed > 0) {
            applyReadinessResponse(scope, generation) {
                settings.markReadinessPushed(scope.storageKey, System.currentTimeMillis())
            }
            if (policy.uploadExistingHealthEnabled && settings.settingsOnce().uploadExistingHealthEnabled) {
                val baseline = BaselineDto(
                    rhrMedian30Day = repository.rhrBaseline30d(),
                    sleepAverage28Day = repository.sleepAverage28d(),
                )
                if (baseline.rhrMedian30Day != null || baseline.sleepAverage28Day != null) {
                    val upload = ReadinessUploadPolicy(null, policy.healthMetricsConsentSince, includeHistory = true)
                    val response = api.putReadinessBaseline(baseline, requestScope.copy(upload = upload))
                    if (!response.isSuccessful) throw HttpException(response)
                }
            }
        }
        return pushed
    }

    private suspend fun syncReadiness() {
        if (!settings.settingsOnce().healthMetricsSyncEnabled) return
        val scope = readinessScope()
        val generation = client.connectionGeneration()
        val today = LocalDate.now()
        val history = client.api().getReadinessHistory(
            start = today.minusDays(READINESS_PULL_DAYS).toString(),
            end = today.toString(),
            scope = ReadinessRequestScope(generation, scope.origin, scope.userId),
        )
        val daysNeedingScore = mutableListOf<LocalDate>()
        applyReadinessResponse(scope, generation) {
            db.withTransaction {
                for (dto in history) {
                    val current = db.dailyEntryDao().byDate(dto.date)
                    val merged = reconcileReadiness(scope.storageKey, current, dto)
                    if (merged != null && merged != current) {
                        db.dailyEntryDao().upsert(merged)
                    }
                    val effective = merged ?: current
                    if (effective != null && effective.score == null &&
                        (effective.restingHr != null || effective.hrvMs != null || effective.sleepMinutes != null)
                    ) {
                        runCatching { LocalDate.parse(effective.date) }.getOrNull()?.let { daysNeedingScore += it }
                    }
                }
            }
            settings.markReadinessHistoryPulled(scope.storageKey, System.currentTimeMillis())
        }
        if (daysNeedingScore.isNotEmpty()) {
            val series = repository.dailyLoadSeries()
            for (day in daysNeedingScore.distinct()) {
                repository.recomputeDailyReadiness(day, loadSeries = series)
            }
        }
        if (uploadsAllowed()) pushDirtyReadiness()
    }

    /**
     * Uploads local-only plans (device-created, never on the server), oldest
     * first, capped at [MAX_PLAN_UPLOADS_PER_SYNC] per cycle to bound the
     * work of a single drain. Failures never abort the sync: network errors
     * and 5xx are inherently retryable and simply leave the plan local until
     * the next cycle; permanent 4xx rejections are logged and skipped the
     * same way (the plan remains device-only instead of poisoning the sync).
     */
    private suspend fun uploadLocalPlans() {
        val policy = settings.settingsOnce()
        if (!policy.connectionEnabled || !policy.uploadPlansEnabled || policy.uploadPlansConsentSince <= 0L) return
        // Wide query, success-capped loop: a permanently rejected plan must
        // not occupy an upload slot and starve later goals.
        val goals = db.goalDao().localOnlyGoalIds(policy.uploadExistingPlansEnabled, policy.uploadPlansConsentSince)
        if (goals.isEmpty()) return
        var uploaded = 0
        for (goalId in goals) {
            if (uploaded >= MAX_PLAN_UPLOADS_PER_SYNC) break
            if (goalId in policy.rejectedLocalGoalIds) continue
            try {
                when (val result = repository.uploadLocalPlan(goalId)) {
                    is UploadResult.Success -> uploaded++
                    is UploadResult.Rejected ->
                        AppLog.w(TAG, "plan $goalId upload rejected (HTTP ${result.code}) — stays local")
                    is UploadResult.Retryable ->
                        AppLog.w(TAG, "plan $goalId upload deferred (network/server) — stays local")
                    UploadResult.Skipped -> Unit
                }
            } catch (e: IOException) {
                AppLog.w(TAG, "plan $goalId upload offline (${e.message ?: "io error"}) — stays local", e)
            } catch (e: HttpException) {
                if (e.code() == 401) throw e
                if (e.code() == 429) { deferUploads(e, general = true); break }
                AppLog.w(TAG, "plan $goalId upload failed: HTTP ${e.code()} — stays local", e)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Unexpected (mapping/serialization bug): log and keep going —
                // one bad plan must not abort the whole sync.
                AppLog.e(TAG, "plan $goalId upload failed unexpectedly — stays local", e)
            }
        }
        if (uploaded > 0) AppLog.i(TAG, "uploaded $uploaded local plan(s)")
    }

    private suspend fun handleOutboxItem(queueId: Long, type: String, localId: String, payloadJson: String, idempotencyKey: String? = null) {
        val api = client.api()
        when (type) {
            TYPE_ACTIVITY_CREATE -> {
                val req = json.decodeFromString(CreateActivityRequest.serializer(), payloadJson)
                val queue = db.syncQueueDao()
                val key = idempotencyKey ?: java.util.UUID.randomUUID().toString()
                if (queue.claimActivityCreate(queueId, System.currentTimeMillis(), key) == 0) return
                // Outbox entries queued before v23 lack source metadata.
                val request = if (req.source != null) req else req.copy(
                    source = db.activityDao().byId(localId)?.toCreateRequest()?.source,
                )
                val dto = api.createActivity(request, key).activity
                val policy = settings.settingsOnce()
                db.withTransaction {
                    val dao = db.activityDao()
                    val local = dao.byId(localId) ?: return@withTransaction
                    if (queue.pendingById(queueId) == null) return@withTransaction
                    val duplicate = dao.byServerId(dto.id)?.takeIf { it.id != localId }
                    // Keep the recording ID referenced by unsent workout patches.
                    if (duplicate != null) {
                        db.workoutDao().repointActivity(duplicate.id, localId)
                        db.chatDao().repointActivity(duplicate.id, localId)
                        queue.repointActivityEdits(duplicate.id, localId)
                        dao.delete(duplicate.id)
                    }
                    val latest = queue.pendingFor(TYPE_ACTIVITY_UPDATE, localId).maxByOrNull { it.id }
                    val base = if (duplicate != null && (latest?.let {
                        json.parseToJsonElement(it.payloadJson).jsonObject["activityId"] != null
                    } ?: duplicate.dirty)) duplicate.copy(id = localId, recordedLocally = local.recordedLocally) else local
                    val merged = dto.mergeInto(base, System.currentTimeMillis())
                    val upserted = if (latest == null && duplicate?.dirty != true) merged else
                        base.copy(serverId = dto.id, dirty = true)
                    dao.upsert(upserted)
                    queue.markCompleted(queueId)
                    val shouldAutoUploadStrava =
                        policy.stravaAutoUploadEnabled &&
                            upserted.recordedLocally &&
                            upserted.hcRecordId.isNullOrBlank() &&
                            upserted.intervalsActivityId.isNullOrBlank() &&
                            upserted.stravaId.isNullOrBlank() &&
                            upserted.serverId != null &&
                            upserted.startDate >= policy.uploadActivitiesConsentSince
                    if (shouldAutoUploadStrava && queue.pendingFor(TYPE_ACTIVITY_STRAVA_UPLOAD, localId).isEmpty()) {
                        queue.insert(SyncQueueEntity(
                            entityType = TYPE_ACTIVITY_STRAVA_UPLOAD,
                            localId = localId,
                            payloadJson = buildJsonObject { put("serverId", dto.id) }.toString(),
                        ))
                    }
                }
            }
            TYPE_ACTIVITY_STRAVA_UPLOAD -> {
                val activity = db.activityDao().byId(localId) ?: return
                if (!activity.stravaId.isNullOrBlank()) return
                val serverId = activity.serverId ?: runCatching {
                    json.parseToJsonElement(payloadJson).jsonObject["serverId"]?.jsonPrimitive?.contentOrNull
                }.getOrNull() ?: return
                val resp = api.uploadActivityToStrava(serverId, automatic = true)
                if (resp.isSuccessful) {
                    val body = resp.body()
                    val stravaId = body?.stravaId?.takeIf { it.isNotBlank() }
                    if (stravaId != null) {
                        db.activityDao().setStravaId(localId, stravaId)
                        AppLog.i(TAG, "auto-uploaded activity $localId to Strava (stravaId=$stravaId)")
                    } else {
                        throw StravaUploadDeferred("Strava still processing upload (status=${body?.status ?: "processing"})")
                    }
                    return
                }
                val code = resp.code()
                if (code == 401 || code == 429 || code == 408 || code >= 500) {
                    throw HttpException(resp)
                }
                val errorCode = runCatching {
                    val raw = resp.errorBody()?.string().orEmpty()
                    json.parseToJsonElement(raw).jsonObject["code"]?.jsonPrimitive?.contentOrNull
                }.getOrNull()
                if (code == 409 && errorCode == "UPLOAD_IN_PROGRESS") {
                    throw StravaUploadDeferred("Strava upload already in progress")
                }
                // Permanent client/config rejection (e.g. STRAVA_NOT_CONNECTED, STRAVA_WRITE_SCOPE_REQUIRED,
                // ALREADY_ON_STRAVA, EXTERNAL_SOURCE_BLOCKED): complete cleanly without blocking sync.
                AppLog.w(TAG, "Strava auto-upload skipped for $localId: HTTP $code (code=${errorCode ?: "unknown"})")
            }
            TYPE_ACTIVITY_UPDATE -> {
                val queue = db.syncQueueDao()
                val serverId = db.activityDao().byId(localId)?.serverId ?: return
                if (queue.markAttemptStarted(queueId, System.currentTimeMillis()) == 0) return
                api.updateActivity(serverId, json.decodeFromString(UpdateActivityRequest.serializer(), payloadJson))
                db.withTransaction {
                    if (queue.pendingFor(TYPE_ACTIVITY_UPDATE, localId).none { it.id != queueId }) {
                        db.activityDao().byId(localId)?.let { db.activityDao().upsert(it.copy(dirty = false)) }
                    }
                    queue.markCompleted(queueId)
                }
            }
            TYPE_ACTIVITY_DELETE -> {
                if (idempotencyKey != null) {
                    val response = api.cancelActivityCreate(idempotencyKey)
                    if (!response.isSuccessful) throw HttpException(response)
                    return
                }
                val obj = runCatching { json.parseToJsonElement(payloadJson).jsonObject }.getOrNull()
                val serverId = obj?.get("activityId")?.jsonPrimitive?.content ?: localId
                val resp = api.deleteActivity(serverId)
                if (!resp.isSuccessful && resp.code() != 404) throw HttpException(resp)
            }
            TYPE_PROFILE_UPDATE -> {
                val req = json.decodeFromString(UpdateProfileRequest.serializer(), payloadJson)
                if (db.syncQueueDao().markAttemptStarted(queueId, System.currentTimeMillis()) == 0) return
                client.api().updateProfile(req)
                db.withTransaction {
                    val newer = db.syncQueueDao().pendingFor(TYPE_PROFILE_UPDATE, localId).any { it.id != queueId }
                    if (!newer) db.profileDao().get()?.let { db.profileDao().upsert(it.copy(dirty = false)) }
                    db.syncQueueDao().markCompleted(queueId)
                }
            }
            TYPE_WORKOUT_UPDATE -> {
                val localWorkout = db.workoutDao().byId(localId)
                val parentGoal = localWorkout?.let { db.goalDao().byId(it.goalId) }
                val queue = db.syncQueueDao()
                val row = queue.pendingById(queueId) ?: return
                val (wireBody, requestKey) = if (row.lastAttemptAt != null) {
                    json.parseToJsonElement(row.payloadJson).jsonObject to row.idempotencyKey
                } else {
                    var req = json.decodeFromString(PatchWorkoutRequest.serializer(), payloadJson)
                    var omitLinkedActivityId = false
                    if (req.linkedActivityId != null && req.editedFields?.contains("linkedActivityId") != false) {
                        val localAct = db.activityDao().byId(req.linkedActivityId!!)
                        if (localAct != null) {
                            if (localAct.serverId != null) {
                                req = req.copy(linkedActivityId = localAct.serverId)
                            } else {
                                val hasPendingCreate = db.syncQueueDao().pendingFor(TYPE_ACTIVITY_CREATE, localAct.id).isNotEmpty()
                                val mayUpload = settings.settingsOnce().mayUploadActivity(localAct.startDate)
                                if (hasPendingCreate && mayUpload) {
                                    throw ActivityDependencyDeferred(localAct.id)
                                } else {
                                    // Local-only / Direct-Intervals activity (or activity uploads disabled):
                                    // omit linkedActivityId from the wire body so the workout edit/completion still syncs.
                                    req = req.copy(linkedActivityId = null)
                                    omitLinkedActivityId = true
                                }
                            }
                        }
                    }
                    val planBase = row.expectedPlanRevision ?: req.expectedPlanRevision
                    val workoutBase = row.expectedWorkoutRevision ?: req.expectedWorkoutRevision
                    if (planBase != null && workoutBase != null) {
                        req = req.copy(expectedPlanRevision = planBase, expectedWorkoutRevision = workoutBase)
                    }
                    val key = if (req.expectedPlanRevision != null) idempotencyKey ?: "workout-edit-$queueId" else null
                    val resolved = req.toWireBody().let { body ->
                        if (omitLinkedActivityId) kotlinx.serialization.json.JsonObject(body.filterKeys { it != "linkedActivityId" })
                        else body
                    }
                    if (queue.freezeWorkoutPatch(queueId, payloadJson, resolved.toString(), key, System.currentTimeMillis()) == 0) return
                    resolved to key
                }
                val useRevisioned = requestKey != null
                val resp = client.api().patchWorkout(localId, wireBody, requestKey)
                db.withTransaction {
                    if (queue.pendingById(queueId) == null) return@withTransaction
                    if (parentGoal != null && row.expectedPlanRevision != null && row.expectedWorkoutRevision != null &&
                        resp.planRevision != null && resp.revision != null) {
                        queue.advanceWorkoutEdits(parentGoal.id, localId, row.expectedPlanRevision, row.expectedWorkoutRevision,
                            resp.planRevision, resp.revision)
                    }
                    val newer = db.syncQueueDao().pendingFor(TYPE_WORKOUT_UPDATE, localId).any { it.id != queueId }
                    if (!newer && !repository.workoutMoves.hasActiveEdit(localId)) {
                        db.workoutDao().byId(localId)?.let { current ->
                            db.workoutDao().upsert(
                                current.copy(
                                    dirty = false,
                                    revision = resp.revision ?: if (useRevisioned) current.revision else null,
                                )
                            )
                        }
                    } else if (resp.revision != null) {
                        db.workoutDao().byId(localId)?.let { current ->
                            db.workoutDao().upsert(current.copy(revision = resp.revision))
                        }
                    }
                    if (resp.planRevision != null && parentGoal != null) {
                        db.goalDao().byId(parentGoal.id)?.let { currentGoal ->
                            db.goalDao().upsert(currentGoal.copy(planRevision = maxOf(currentGoal.planRevision ?: 0, resp.planRevision)))
                        }
                    }
                    db.syncQueueDao().markCompleted(queueId)
                }
            }
            TYPE_WORKOUT_CREATE -> {
                val payload = json.decodeFromString(WorkoutCreatePayload.serializer(), payloadJson)
                if (db.syncQueueDao().markAttemptStarted(queueId, System.currentTimeMillis()) == 0) return
                val dto = api.createWorkout(payload.goalId, localId, payload.workout).workout
                db.withTransaction {
                    val queue = db.syncQueueDao()
                    if (queue.pendingById(queueId) == null) return@withTransaction
                    val fresh = db.workoutDao().byId(localId)
                    if (fresh != null) {
                        val server = dto.toWorkoutEntity(payload.goalId)
                            ?: throw IOException("Could not read created workout ${dto.id}")
                        val updates = queue.pendingFor(TYPE_WORKOUT_UPDATE, localId)
                        val merged = if (updates.isEmpty()) reconcileCreatedWorkout(fresh, server)
                            else fresh.copy(id = dto.id, revision = server.revision, dirty = true)
                        db.workoutDao().upsert(merged)
                        if (dto.id != localId) db.workoutDao().delete(localId)
                        val parentPlanRevision = db.goalDao().byId(payload.goalId)?.planRevision
                        updates.forEach { item ->
                            queue.insert(
                                item.copy(
                                    id = 0,
                                    localId = dto.id,
                                    expectedWorkoutRevision = item.expectedWorkoutRevision ?: server.revision,
                                    expectedPlanRevision = item.expectedPlanRevision ?: parentPlanRevision,
                                )
                            )
                            queue.markCompleted(item.id)
                        }
                    } else {
                        // Only an explicit local deletion authorizes compensation.
                        queue.pendingFor(TYPE_WORKOUT_DELETE, localId).forEach { marker ->
                            queue.insert(marker.copy(id = 0, localId = dto.id))
                            queue.markCompleted(marker.id)
                        }
                    }
                    queue.markCompleted(queueId)
                }
            }
            TYPE_WORKOUT_DELETE -> {
                val payload = json.decodeFromString(WorkoutDeletePayload.serializer(), payloadJson)
                db.syncQueueDao().deleteUnattemptedFor(TYPE_WORKOUT_UPDATE, localId)
                val resp = api.deleteWorkout(payload.goalId, localId)
                // 404 = already gone on the server: the delete still succeeded.
                if (!resp.isSuccessful && resp.code() != 404) throw HttpException(resp)
                db.syncQueueDao().deletePendingFor(TYPE_WORKOUT_UPDATE, localId)
            }
            TYPE_GOAL_UPDATE -> {
                val req = json.decodeFromString(UpdateGoalRequest.serializer(), payloadJson)
                val queue = db.syncQueueDao()
                if (queue.markAttemptStarted(queueId, System.currentTimeMillis()) == 0) return
                client.api().updateGoal(localId, req)
                db.withTransaction {
                    if (queue.pendingById(queueId) == null) return@withTransaction
                    queue.markCompleted(queueId)
                    if (queue.pendingFor(TYPE_GOAL_UPDATE, localId).isEmpty()) {
                        db.goalDao().byId(localId)?.let { db.goalDao().upsert(it.copy(dirty = false)) }
                    }
                }
            }
            TYPE_GOAL_DELETE -> {
                val resp = client.api().deleteGoal(localId)
                // 404 = already gone on the server: the delete still succeeded.
                if (!resp.isSuccessful && resp.code() != 404) throw HttpException(resp)
            }
        }
    }

    /**
     * Pulls server-generated plans into Room. Web plans arrive with server
     * ids; local edits (dirty rows) win over the server until their outbox
     * item is pushed; plans deleted on the web are pruned locally. Local-only
     * plans are never touched.
     */
    private suspend fun pullPlans(): Pair<Int, Int> {
        val generation = client.connectionGeneration()
        val userId = authStore.state.value.userId ?: return 0 to 0
        val origin = client.baseUrl
        val serverGoals = client.api().plans().goals
        return client.withConnectionFence(generation) {
            db.withTransaction {
                if (retired || authStore.state.value.userId != userId || client.baseUrl != origin) {
                    throw IOException("Plan sync workspace changed")
                }
                applyPulledPlans(serverGoals)
            }
        }
    }

    private suspend fun applyPulledPlans(serverGoals: List<com.runflow2.app.data.net.PlanGoalDto>): Pair<Int, Int> {
        val deletedGoals = db.syncQueueDao().allForType(TYPE_GOAL_DELETE).filterNot { it.dead }.map { it.localId }.toSet()
        val deletedWorkouts = db.syncQueueDao().allForType(TYPE_WORKOUT_DELETE).filterNot { it.dead }.map { it.localId }.toSet()
        var pulled = 0
        var pruned = 0
        val seenIds = HashSet<String>(serverGoals.size)
        for (g in serverGoals) {
            seenIds += g.id
            if (g.id in deletedGoals) continue
            val (goal, rawServerWorkouts) = g.toEntities() ?: continue
            val serverWorkouts = rawServerWorkouts.filterNot { it.id in deletedWorkouts }.map { sw ->
                if (sw.activityId != null) {
                    val localActId = db.activityDao().byServerId(sw.activityId)?.id ?: sw.activityId
                    sw.copy(activityId = localActId)
                } else {
                    sw
                }
            }
            val existing = db.goalDao().byId(goal.id)
            db.goalDao().upsert(if (existing?.dirty == true) existing.copy(
                revisionedMoveAvailable = goal.revisionedMoveAvailable,
                requireWorkoutRevisions = goal.requireWorkoutRevisions,
                planRevision = goal.planRevision,
            ) else goal)
            val localWorkouts = db.workoutDao().forGoal(goal.id)
            val protectedWorkouts = localWorkouts.map {
                if (repository.workoutMoves.hasOptimisticDate(it.id)) it.copy(dirty = true) else it
            }
            db.workoutDao().upsertAll(mergeServerWorkouts(protectedWorkouts, serverWorkouts, g.adaptationTypePresence()))
            val serverIds = serverWorkouts.map { it.id }.toSet()
            // An unmappable workout means this goal was only partially pulled.
            if (g.hasCompleteWorkoutList && rawServerWorkouts.size == g.workouts.orEmpty().size) {
                protectedWorkouts.filter { it.id !in serverIds && !it.dirty }.forEach {
                    db.workoutDao().delete(it.id)
                }
            } else {
                AppLog.w(TAG, "plan ${g.id} has incomplete workout data; pruning skipped")
            }
            pulled++
        }
        // Keep absent plans with an unresolved workout intent for review.
        db.goalDao().serverGoals().forEach { local ->
            if (local.id !in seenIds && !local.dirty && db.workoutDao().forGoal(local.id).none {
                    it.dirty || repository.workoutMoves.hasActiveEdit(it.id)
                }) {
                db.workoutDao().deleteForGoal(local.id)
                db.goalDao().delete(local.id)
                pruned++
            }
        }
        return pulled to pruned
    }

    private suspend fun markOutboxDead(id: Long, type: String, localId: String, now: Long) {
        db.withTransaction {
            db.syncQueueDao().markDead(id, now)
            if (type == TYPE_WORKOUT_CREATE) {
                db.workoutDao().byId(localId)?.takeIf { it.dirty }?.let {
                    db.workoutDao().upsert(it.copy(dirty = false))
                }
                db.syncQueueDao().pendingFor(TYPE_WORKOUT_UPDATE, localId).forEach {
                    db.syncQueueDao().markDead(it.id, now)
                }
                db.syncQueueDao().pendingFor(TYPE_WORKOUT_DELETE, localId).forEach {
                    db.syncQueueDao().markDead(it.id, now)
                }
            }
            // If a local deletion was rejected, its server row may have
            // been intentionally skipped earlier. Reconcile that history.
            if (type == TYPE_ACTIVITY_DELETE) {
                authStore.state.value.userId?.let { userId ->
                    val scope = "${client.baseUrl}|$userId"
                    db.activitySyncCursorDao().remove(scope)
                    db.activitySyncCursorDao().clearUnseen(scope)
                }
            }
        }
    }

    /**
     * HTTP 428 on a plan write: the server requires revision-checked edits for
     * this plan and refused the revisionless request. Sending it again can
     * never succeed, but the edit itself is sound, so the row is set aside
     * under a status of its own instead of joining the anonymous dead letters.
     * The request stays readable in the payload and the local row stays dirty,
     * so the edit remains visible on this device until it is reviewed
     * (`RunFlowRepository.revisionRequiredEdits` lists them per goal).
     */
    private suspend fun markRevisionRequired(item: SyncQueueEntity, error: HttpException, now: Long) {
        val serverError = runCatching {
            error.response()?.errorBody()?.string()
                ?.let { Api.json.parseToJsonElement(it).jsonObject["error"]?.jsonPrimitive?.content }
        }.getOrNull()
        val setAside = db.withTransaction {
            val current = db.syncQueueDao().pendingById(item.id) ?: return@withTransaction 0
            val kept = RevisionRequiredRequest(item.entityType, error.code(), serverError, current.payloadJson)
            if (item.entityType == TYPE_WORKOUT_CREATE) {
                for (type in listOf(TYPE_WORKOUT_UPDATE, TYPE_WORKOUT_DELETE)) {
                    db.syncQueueDao().pendingFor(type, item.localId).forEach { db.syncQueueDao().markDead(it.id, now) }
                }
            }
            db.syncQueueDao().markRevisionRequired(
                item.id, TYPE_REVISION_REQUIRED, Api.json.encodeToString(RevisionRequiredRequest.serializer(), kept), now,
            )
        }
        if (setAside == 1) {
            revisionRequiredCount++
            val edits = if (revisionRequiredCount == 1) "edit needs" else "edits need"
            val reason = if (error.code() == 409) "The workout changed on the server. Review your local edit."
                else REVISION_REQUIRED_MESSAGE
            outboxReviewMessage = "$revisionRequiredCount $edits review: $reason"
        }
        AppLog.w(TAG, "outbox ${item.entityType}(${item.localId}) set aside for review:" +
            " ${serverError ?: "revision required"} (HTTP ${error.code()})")
    }

    private suspend fun awaitStravaImport(api: RunFlowApi, lastSyncAt: String?): Boolean =
        withTimeoutOrNull(20_000L) {
            var sawRunning = false
            repeat(9) { attempt ->
                delay(2_000L)
                val status = api.serverSyncProgress()
                if (status.syncInProgress) {
                    sawRunning = true
                } else if (sawRunning || (status.lastSyncAt != null && status.lastSyncAt != lastSyncAt) || attempt >= 2) {
                    return@withTimeoutOrNull true
                }
            }
            false
        } ?: false

    /** Returns the number of changed rows and tombstones applied. */
    private suspend fun pullActivities(): Pair<Int, Int> {
        if (settings.settingsOnce().activityReadCooldownUntil > System.currentTimeMillis()) return 0 to 0
        return try {
            pullActivityPages()
        } catch (e: HttpException) {
            if (e.code() == 429) {
                val response = e.response()
                val body = runCatching { response?.errorBody()?.source()?.peek()?.readUtf8() }.getOrNull()
                settings.setActivityReadCooldownUntil(retryAfterUntil(response?.headers()?.get("Retry-After"),
                    System.currentTimeMillis(), body))
            }
            throw e
        }
    }

    private suspend fun <T> applyActivityPage(generation: Long, block: suspend () -> T): T =
        client.withConnectionFence(generation) { db.withTransaction { block() } }

    private suspend fun pullActivityPages(): Pair<Int, Int> {
        val userId = authStore.state.value.userId ?: return 0 to 0
        val origin = client.baseUrl
        val generation = client.connectionGeneration()
        val scope = "$origin|$userId"
        val api = client.api()
        val cursorDao = db.activitySyncCursorDao()
        fun requireCurrentAccount() {
            if (authStore.state.value.userId != userId || client.baseUrl != origin) {
                throw IOException("Activity sync session changed")
            }
        }

        suspend fun requireCurrentCheckpoint(expected: String?) {
            requireCurrentAccount()
            if (cursorDao.get(scope)?.cursor != expected) {
                throw IOException("Activity sync checkpoint changed")
            }
        }

        val checkpoint = cursorDao.get(scope)
        var cursor = checkpoint?.cursor
        var snapshot = checkpoint?.snapshot ?: true
        var resetUsed = false
        var pulled = 0
        var pruned = 0
        repeat(MAX_PAGES) { pageIndex ->
            requireCurrentAccount()
            val page = try {
                api.activityChanges(cursor)
            } catch (error: HttpException) {
                // Older servers don't have this route. Clear the cursor so an
                // upgrade/rollback cannot resume from a stale checkpoint.
                if (pageIndex == 0 && error.code() in setOf(404, 405, 501)) {
                    applyActivityPage(generation) {
                        requireCurrentCheckpoint(cursor)
                        cursorDao.remove(scope)
                        cursorDao.clearUnseen(scope)
                    }
                    return pullLegacyActivities(api, generation, ::requireCurrentAccount)
                }
                throw error
            }
            if (page.reset) {
                if (resetUsed) throw IOException("Activity change feed repeatedly requested a reset")
                resetUsed = true
                snapshot = true
                applyActivityPage(generation) {
                    requireCurrentCheckpoint(cursor)
                    cursorDao.remove(scope)
                    cursorDao.clearUnseen(scope)
                }
                cursor = null
                return@repeat
            }
            if (page.cursor.isBlank() || (page.hasMore && page.cursor == cursor)) {
                throw IOException("Invalid activity change cursor")
            }
            applyActivityPage(generation) {
                requireCurrentCheckpoint(cursor)
                if (snapshot && cursor == null) cursorDao.beginSnapshot(scope)
                pulled += applyActivityRows(page.activities)
                var pagePruned = 0
                for (id in page.deletedIds) pagePruned += db.activityDao().deleteCleanByServerId(id)
                if (snapshot) {
                    page.activities.map { it.id }.chunked(500).forEach { cursorDao.markSeen(scope, it) }
                    if (!page.hasMore) {
                        pagePruned += cursorDao.pruneUnseen(scope)
                        cursorDao.clearUnseen(scope)
                    }
                }
                if (pagePruned > 0) {
                    db.workoutDao().clearDanglingActivityReferences()
                    pruned += pagePruned
                }
                cursorDao.put(ActivitySyncCursor(scope, page.cursor, snapshot && page.hasMore))
            }
            cursor = page.cursor
            if (!page.hasMore) {
                if (!snapshot) return pulled to pruned
                // Replay writes made while the snapshot was being paginated.
                snapshot = false
            }
        }
        return pulled to pruned
    }

    /** Compatibility with servers that only expose offset pagination. */
    private suspend fun pullLegacyActivities(api: RunFlowApi, generation: Long, requireCurrentAccount: () -> Unit): Pair<Int, Int> {
        var offset = 0
        val seen = mutableSetOf<String>()
        var pulled = 0
        var expectedTotal: Int? = null
        var stable = true
        repeat(MAX_PAGES) {
            requireCurrentAccount()
            val page = api.activities(limit = PAGE_SIZE, offset = offset)
            if (page.hasMore && page.activities.isEmpty()) throw IOException("Invalid legacy activity page")
            if (expectedTotal == null) expectedTotal = page.total
            if (expectedTotal != page.total || page.activities.any { !seen.add(it.id) }) stable = false
            val pruned = applyActivityPage(generation) {
                requireCurrentAccount()
                pulled += applyActivityRows(page.activities)
                if (!page.hasMore && stable && seen.size == expectedTotal) pruneMissingActivities(seen) else 0
            }
            if (!page.hasMore) return pulled to pruned
            offset += page.activities.size
        }
        // A bounded partial scan cannot prove any rows were deleted.
        return pulled to 0
    }

    /** Called inside the same Room transaction as the cursor checkpoint. */
    private suspend fun applyActivityRows(rows: List<ActivityDto>): Int {
        if (rows.isEmpty()) return 0
        val pendingDeletes = db.syncQueueDao().pendingPayloads(TYPE_ACTIVITY_DELETE).mapNotNull { payload ->
            runCatching { json.parseToJsonElement(payload).jsonObject["activityId"]?.jsonPrimitive?.content }.getOrNull()
        }.toHashSet()
        val dao = db.activityDao()
        val now = System.currentTimeMillis()
        var count = 0
        for (dto in rows) {
            if (dto.id in pendingDeletes) continue
            val existing = dao.byServerId(dto.id) ?: Api.parseInstant(dto.startDate)?.let { start ->
                dao.betweenStart(start - ACTIVITY_WINDOW_MS, start + ACTIVITY_WINDOW_MS).singleOrNull {
                    it.serverId == null && !it.dirty && !it.isDemo &&
                        (it.hcRecordId != null || it.intervalsActivityId != null || it.hcExportedRecordId != null) &&
                        it.matchesRecording(localTypeFromServer(dto.type), start, dto.distance, dto.movingTime) &&
                        db.syncQueueDao().pendingFor(TYPE_ACTIVITY_CREATE, it.id).isEmpty()
                }
            }
            if (existing?.dirty == true) continue
            dao.upsert(dto.mergeInto(existing, now))
            count++
        }
        return count
    }

    private suspend fun pruneMissingActivities(seen: Set<String>): Int {
        val dao = db.activityDao()
        val removed = dao.cleanServerIds().filterNot { it in seen }.sumOf { dao.deleteCleanByServerId(it) }
        if (removed > 0) db.workoutDao().clearDanglingActivityReferences()
        return removed
    }

    /**
     * Demo/seed data is cleared once, the first time the user logs in. The
     * seeded demo profile keeps its metrics (they are useful defaults) but its
     * demo email must never survive a real login — the account email wins.
     */
    private suspend fun cleanDemoDataOnFirstLogin() {
        val s = settings.settingsOnce()
        if (!s.demoCleaned) {
            db.activityDao().deleteDemo()
            db.goalDao().deleteDemo()
            db.workoutDao().deleteDemo()
            val accountEmail = authStore.state.value.email
            db.profileDao().get()?.let { p ->
                if (p.email == com.runflow2.app.data.seed.DemoSeeder.DEMO_EMAIL) {
                    db.profileDao().upsert(p.copy(email = accountEmail ?: ""))
                }
            }
            settings.setDemoCleaned()
            AppLog.i(TAG, "demo data cleared on first login (account=${accountEmail ?: "unknown"})")
        }
    }
}

/** Converts unexpected sync failures into a retryable result, while preserving cancellation. */
internal suspend inline fun guardSyncFailures(block: () -> SyncResult, onFailure: (Exception) -> Unit): SyncResult =
    try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        onFailure(e)
        SyncResult(failed = 1)
    }

/** Reads a [SyncManager.TYPE_REVISION_REQUIRED] row; null when its payload is not a kept request. */
internal fun SyncQueueEntity.revisionRequiredRequest(): RevisionRequiredRequest? =
    runCatching { Api.json.decodeFromString(RevisionRequiredRequest.serializer(), payloadJson) }.getOrNull()

/** Retry-After permits delta seconds or an RFC 7231 date. Invalid values fall back to one minute. */
internal fun retryAfterUntil(header: String?, now: Long, body: String? = null): Long {
    fun secondsUntil(seconds: Long?): Long? = seconds?.takeIf { it >= 0 }?.let {
        now + it.coerceAtMost((Long.MAX_VALUE - now) / 1000) * 1000
    }
    secondsUntil(header?.trim()?.toLongOrNull())?.let { return it }
    val date = runCatching { ZonedDateTime.parse(header, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() }.getOrNull()
    if (date != null && date > now) return date
    val bodySeconds = runCatching {
        val root = Json.parseToJsonElement(body ?: return@runCatching null).jsonObject
        root["details"]?.jsonObject?.get("retryAfter")?.jsonPrimitive?.longOrNull
    }.getOrNull()
    return secondsUntil(bodySeconds) ?: now + 60_000L
}
