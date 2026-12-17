package com.runflow2.app.data.intervals

import com.runflow2.app.core.math.TrainingPaces
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.domain.model.PaceZone
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.ConnectIntervalsRequest
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.net.PushIntervalsRequest
import com.runflow2.app.data.net.PushIntervalsResponse
import com.runflow2.app.data.net.SyncIntervalsRequest
import com.runflow2.app.data.net.SyncIntervalsResponse
import com.runflow2.app.data.net.UpdateIntervalsSettingsRequest
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import retrofit2.HttpException
import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId

enum class IntervalsMode {
    /** Standalone on-device bridge directly to https://intervals.icu/api/v1/ (no RunFlow server needed). */
    DIRECT,
    /** Proxied through the user's connected RunFlow server (/api/integrations/intervals). */
    SERVER_PROXY,
}

data class IntervalsBridgeStatus(
    val mode: IntervalsMode,
    val connected: Boolean,
    val athleteId: String? = null,
    val athleteName: String? = null,
    val autoPushWorkouts: Boolean = false,
    val lastSyncAtMs: Long? = null,
    val lastSyncStatus: String? = null,
    val lastError: String? = null,
)

/**
 * Unified Intervals.icu bridge supporting both:
 * 1. Standalone DIRECT mode (Android -> Intervals.icu directly, zero RunFlow server required), and
 * 2. SERVER_PROXY mode (Android -> RunFlow server -> Intervals.icu) when signed into a RunFlow server.
 */
class IntervalsBridge(
    private val authStore: AuthStore,
    private val settings: SettingsRepository,
    private val network: NetworkClient,
    private val repository: RunFlowRepository,
    private val credentialStore: IntervalsCredentialStore,
    private val directApi: IntervalsDirectRetrofit = IntervalsDirectApi.create(),
) {
    private val syncMutex = Mutex()

    internal suspend fun <T> pauseForRestore(block: suspend () -> T): T = syncMutex.withLock { block() }

    suspend fun currentMode(): IntervalsMode {
        // A paused account must not silently start uploading to direct credentials.
        val isServer = authStore.state.value.loggedIn
        return if (isServer) IntervalsMode.SERVER_PROXY else IntervalsMode.DIRECT
    }

    suspend fun status(): IntervalsBridgeStatus {
        val mode = currentMode()
        return when (mode) {
            IntervalsMode.SERVER_PROXY -> {
                val resp = network.api().intervalsConnection()
                IntervalsBridgeStatus(
                    mode = mode,
                    connected = resp.connected,
                    athleteId = resp.connection?.externalAthleteId,
                    autoPushWorkouts = resp.connection?.autoPushWorkouts ?: false,
                    lastSyncStatus = resp.connection?.lastSyncStatus,
                    lastError = resp.connection?.lastError,
                )
            }
            IntervalsMode.DIRECT -> {
                val st = credentialStore.state()
                IntervalsBridgeStatus(
                    mode = mode,
                    connected = st.connected,
                    athleteId = st.athleteId,
                    athleteName = st.athleteName,
                    autoPushWorkouts = st.autoPushWorkouts,
                    lastSyncAtMs = st.lastSyncAt,
                    lastSyncStatus = st.lastSyncStatus,
                    lastError = st.lastError,
                )
            }
        }
    }

    suspend fun connect(athleteIdRaw: String, apiKeyRaw: String): IntervalsBridgeStatus = syncMutex.withLock {
        val mode = currentMode()
        val athleteId = IntervalsMapping.validateAthleteId(athleteIdRaw)
        val apiKey = apiKeyRaw.trim()
        require(apiKey.isNotEmpty()) { "API key is required." }

        when (mode) {
            IntervalsMode.SERVER_PROXY -> {
                val resp = network.api().connectIntervals(
                    ConnectIntervalsRequest(athleteId = athleteId, apiKey = apiKey)
                )
                if (resp.connected) credentialStore.clearPushedWorkoutIds()
                IntervalsBridgeStatus(
                    mode = mode,
                    connected = resp.connected,
                    athleteId = resp.connection?.externalAthleteId ?: athleteId,
                    autoPushWorkouts = resp.connection?.autoPushWorkouts ?: false,
                    lastSyncStatus = resp.connection?.lastSyncStatus,
                    lastError = resp.connection?.lastError,
                )
            }
            IntervalsMode.DIRECT -> {
                val authHeader = IntervalsDirectApi.basicAuthHeader(apiKey)
                val athlete = directApi.getAthlete(authHeader, athleteId)
                val canonicalId = athlete.id?.let { raw ->
                    runCatching { IntervalsMapping.validateAthleteId(raw) }.getOrNull()
                } ?: athleteId
                credentialStore.saveConnection(
                    athleteId = canonicalId,
                    apiKey = apiKey,
                    athleteName = athlete.name?.takeIf { it.isNotBlank() },
                    autoPushWorkouts = true,
                    autoPullActivities = true,
                )
                IntervalsBridgeStatus(
                    mode = mode,
                    connected = true,
                    athleteId = canonicalId,
                    athleteName = athlete.name?.takeIf { it.isNotBlank() },
                    autoPushWorkouts = true,
                )
            }
        }
    }

    suspend fun disconnect(): IntervalsBridgeStatus = syncMutex.withLock {
        val mode = currentMode()
        when (mode) {
            IntervalsMode.SERVER_PROXY -> {
                val resp = network.api().disconnectIntervals()
                if (!resp.isSuccessful) throw HttpException(resp)
                credentialStore.clearPushedWorkoutIds()
            }
            IntervalsMode.DIRECT -> {
                credentialStore.clear()
            }
        }
        IntervalsBridgeStatus(mode = mode, connected = false)
    }

    suspend fun setAutoPush(enabled: Boolean): Boolean = syncMutex.withLock {
        when (currentMode()) {
            IntervalsMode.SERVER_PROXY -> {
                val resp = network.api().updateIntervalsSettings(
                    UpdateIntervalsSettingsRequest(autoPushWorkouts = enabled)
                )
                resp.connection?.autoPushWorkouts ?: enabled
            }
            IntervalsMode.DIRECT -> {
                credentialStore.updateSettings(autoPushWorkouts = enabled)
                enabled
            }
        }
    }

    suspend fun pushedWorkoutIds(): Set<String> = credentialStore.pushedWorkoutIds()

    suspend fun isWorkoutPushed(workoutId: String): Boolean = credentialStore.isWorkoutPushed(workoutId)

    suspend fun pushUpcoming(daysAhead: Int = 14): PushIntervalsResponse = syncMutex.withLock {
        when (currentMode()) {
            IntervalsMode.SERVER_PROXY -> {
                val goal = repository.requireSyncedIntervalsSchedule()
                val previouslyPushed = credentialStore.pushedWorkoutIds()
                val resp = network.api().pushIntervalsWorkouts(
                    PushIntervalsRequest(mode = "upcoming", daysAhead = daysAhead,
                        goalId = goal.id, expectedPlanRevision = goal.planRevision)
                )
                if (resp.pushedWorkoutIds.isNotEmpty()) {
                    credentialStore.markWorkoutsPushed(resp.pushedWorkoutIds)
                }
                val allWerePushed = resp.failed == 0 && resp.pushedWorkoutIds.isNotEmpty() &&
                    resp.pushedWorkoutIds.all { it in previouslyPushed }
                resp.copy(
                    alreadyPushed = resp.alreadyPushed || allWerePushed,
                    updated = if (resp.updated > 0) resp.updated else if (allWerePushed) resp.pushed else 0,
                )
            }
            IntervalsMode.DIRECT -> pushUpcomingDirect(daysAhead)
        }
    }

    suspend fun pushSingleWorkout(workout: WorkoutEntity): PushIntervalsResponse = syncMutex.withLock {
        val wasPushed = credentialStore.isWorkoutPushed(workout.id)
        when (currentMode()) {
            IntervalsMode.SERVER_PROXY -> {
                repository.requireSyncedIntervalsWorkout(workout)
                val resp = network.api().pushIntervalsWorkouts(
                    PushIntervalsRequest(workoutId = workout.id, expectedWorkoutRevision = workout.revision)
                )
                val effectivePushed = if (resp.pushed > 0) resp.pushed else if (resp.failed == 0 && resp.externalEventId != null) 1 else resp.pushed
                val isAlready = resp.alreadyPushed || wasPushed
                if (resp.failed == 0 && (effectivePushed > 0 || resp.alreadyPushed)) {
                    credentialStore.markWorkoutsPushed(listOf(workout.id))
                }
                resp.copy(
                    pushed = effectivePushed,
                    total = if (resp.total > 0) resp.total else 1,
                    daysAhead = 1,
                    alreadyPushed = isAlready,
                    updated = if (resp.updated > 0) resp.updated else if (isAlready && effectivePushed > 0) effectivePushed else 0,
                )
            }
            IntervalsMode.DIRECT -> {
                val (rawAthleteId, apiKey) = credentialStore.credentials()
                    ?: throw IllegalStateException("Intervals.icu is not connected.")
                val athleteId = IntervalsMapping.validateAthleteId(rawAthleteId)
                val trainingPaces = resolveAnalyticsTrainingPaces()
                val payload = IntervalsMapping.buildEventPayload(workout, trainingPaces = trainingPaces)
                val authHeader = IntervalsDirectApi.basicAuthHeader(apiKey)
                if (payload.type == "Run" && payload.target == "PACE") {
                    ensureRunPaceSettings(authHeader, athleteId, trainingPaces)
                }
                val created = directApi.upsertEventsBulk(authHeader, athleteId, upsert = true, events = listOf(payload))
                val previous = if (wasPushed) setOf(workout.id) else emptySet()
                recordPush(reconcileIntervalsPush(listOf(workout.id), previous, created, 1), automatic = false)
            }
        }
    }

    suspend fun syncRecent(daysBack: Int = 14): SyncIntervalsResponse = syncMutex.withLock {
        when (currentMode()) {
            IntervalsMode.SERVER_PROXY -> {
                network.api().syncIntervals(SyncIntervalsRequest(daysBack = daysBack))
            }
            IntervalsMode.DIRECT -> syncRecentDirect(daysBack)
        }
    }

    /**
     * Background periodic sync hook for standalone DIRECT mode (called by SyncWorker).
     * Returns true if transient error occurred and WorkManager should retry.
     */
    suspend fun runBackgroundSyncIfDirect(
        nowMs: Long = System.currentTimeMillis(),
        pullThrottleMs: Long = 60L * 60L * 1000L,
        pushThrottleMs: Long = 6L * 60L * 60L * 1000L,
    ): Boolean {
        if (currentMode() != IntervalsMode.DIRECT) return false
        val st = credentialStore.state()
        if (!st.connected) return false

        var shouldRetry = false
        if (st.autoPullActivities && (st.lastSyncAt == null || nowMs - st.lastSyncAt >= pullThrottleMs)) {
            try {
                syncRecent(daysBack = 7)
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                if (e.code() == 401 || e.code() == 403) {
                    credentialStore.recordError("Intervals.icu authentication failed (${e.code()}). Reconnect in Settings.")
                } else if (e.code() == 429 || e.code() >= 500) {
                    shouldRetry = true
                }
            } catch (e: IOException) {
                shouldRetry = true
            } catch (e: Exception) {
                AppLog.e("Intervals", "Background direct pull failed", e)
            }
        }

        if (st.autoPushWorkouts && (st.lastAutoPushAt == null || nowMs - st.lastAutoPushAt >= pushThrottleMs)) {
            try {
                if (pushUpcoming(daysAhead = 14).failed > 0) shouldRetry = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: HttpException) {
                if (e.code() == 401 || e.code() == 403) {
                    credentialStore.recordPushError("Intervals.icu authentication failed (${e.code()}). Reconnect in Settings.")
                } else if (e.code() == 429 || e.code() >= 500) {
                    shouldRetry = true
                }
            } catch (e: IOException) {
                shouldRetry = true
            } catch (e: Exception) {
                AppLog.e("Intervals", "Background direct push failed", e)
            }
        }
        return shouldRetry
    }

    private suspend fun resolveAnalyticsTrainingPaces(): TrainingPaces? = try {
        val vdot = repository.analytics(rangeDays = 90).effectiveVdot
        if (vdot != null && vdot.isFinite() && vdot > 0.0) TrainingPaces(vdot) else null
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    private suspend fun ensureRunPaceSettings(
        authHeader: String,
        athleteId: String,
        trainingPaces: TrainingPaces?,
    ) {
        try {
            val current = directApi.getSportSettings(authHeader, athleteId, "Run")
            val missingThreshold = (current.thresholdPace ?: 0.0) <= 0.0
            val missingUnits = current.paceUnits.isNullOrBlank() || current.paceUnits == "NONE"
            val missingZones = current.paceZones.isNullOrEmpty()
            val hasRunFtp = (current.ftp ?: 0.0) > 0.0
            val order = current.workoutOrder.orEmpty()
            val needsPaceOrder = !hasRunFtp && order.isBlank()

            if (!missingThreshold && !missingUnits && !missingZones && !needsPaceOrder) return

            val thresholdSecPerKm = trainingPaces?.takeIf { it.vdot > 0.0 }?.mid(PaceZone.THRESHOLD)?.takeIf { it > 0.0 } ?: 300.0
            val patch = IntervalsSportSettingsDto(
                thresholdPace = if (missingThreshold) 1000.0 / thresholdSecPerKm else null,
                paceUnits = if (missingUnits) "MINS_KM" else null,
                paceZones = if (missingZones) listOf(77.5, 87.7, 94.3, 100.0, 103.4, 111.5, 999.0) else null,
                paceZoneNames = listOf("Zone 1", "Zone 2", "Zone 3", "Zone 4", "Zone 5a", "Zone 5b", "Zone 5c")
                    .takeIf { missingZones && current.paceZoneNames.isNullOrEmpty() },
                workoutOrder = if (needsPaceOrder) "PACE_HR_POWER" else null,
            )
            directApi.updateSportSettings(authHeader, athleteId, "Run", recalcHrZones = false, settings = patch)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val status = (e as? HttpException)?.code()?.let { " (HTTP $it)" }.orEmpty()
            credentialStore.recordPushError("Intervals.icu Run pace settings failed$status. Push deferred.")
            throw e
        }
    }

    private suspend fun pushUpcomingDirect(daysAhead: Int): PushIntervalsResponse {
        val (rawAthleteId, apiKey) = credentialStore.credentials()
            ?: throw IllegalStateException("Intervals.icu is not connected.")
        val athleteId = IntervalsMapping.validateAthleteId(rawAthleteId)
        val clampedDays = daysAhead.coerceIn(1, 60)
        val workouts = repository.upcomingWorkoutsForActiveGoal(clampedDays)
        if (workouts.isEmpty()) {
            credentialStore.recordAutoPushResult(System.currentTimeMillis())
            return PushIntervalsResponse(pushed = 0, failed = 0, total = 0, daysAhead = clampedDays)
        }
        val previouslyPushed = credentialStore.pushedWorkoutIds()
        val trainingPaces = resolveAnalyticsTrainingPaces()
        val payloads = workouts.map { IntervalsMapping.buildEventPayload(it, trainingPaces = trainingPaces) }
        val authHeader = IntervalsDirectApi.basicAuthHeader(apiKey)
        if (payloads.any { it.type == "Run" && it.target == "PACE" }) {
            ensureRunPaceSettings(authHeader, athleteId, trainingPaces)
        }
        val created = directApi.upsertEventsBulk(authHeader, athleteId, upsert = true, events = payloads)
        return recordPush(reconcileIntervalsPush(workouts.map { it.id }, previouslyPushed, created, clampedDays))
    }

    private suspend fun recordPush(result: PushIntervalsResponse, automatic: Boolean = true): PushIntervalsResponse {
        credentialStore.markWorkoutsPushed(result.pushedWorkoutIds)
        if (result.failed > 0) {
            credentialStore.recordPushError("Intervals.icu confirmed only ${result.pushedWorkoutIds.size}/${result.total} workouts.")
        } else if (automatic) {
            credentialStore.recordAutoPushResult(System.currentTimeMillis())
        } else {
            credentialStore.clearPushError()
        }
        return result
    }

    private suspend fun syncRecentDirect(daysBack: Int): SyncIntervalsResponse {
        val (rawAthleteId, apiKey) = credentialStore.credentials()
            ?: throw IllegalStateException("Intervals.icu is not connected.")
        val athleteId = IntervalsMapping.validateAthleteId(rawAthleteId)
        val clampedDays = daysBack.coerceIn(1, 90)
        val zone = ZoneId.systemDefault()
        val newest = LocalDate.now(zone)
        val oldest = newest.minusDays(clampedDays.toLong())
        val authHeader = IntervalsDirectApi.basicAuthHeader(apiKey)

        val activities = directApi.listActivities(authHeader, athleteId, oldest.toString(), newest.toString())
        val weightKg = repository.profileOnce()?.weightKg ?: 72.0
        var imported = 0
        var deduped = 0

        for (dto in activities) {
            if (!IntervalsMapping.isImportableActivity(dto)) continue
            val startMs = IntervalsMapping.parseStartEpochMs(dto, zone) ?: continue
            val entity = IntervalsMapping.toActivityEntity(dto, startMs, weightKg = weightKg)
            if (repository.importActivityIfNew(entity)) imported++ else deduped++
        }

        val paired = if (imported > 0) {
            repository.refreshBodyFromData()
            repository.invalidateAnalyticsCache()
            repository.matchWorkoutsWithActivities()
        } else 0

        val wellness = try {
            directApi.listWellness(authHeader, athleteId, oldest.toString(), newest.toString())
        } catch (e: HttpException) {
            credentialStore.recordError("Intervals.icu wellness fetch failed (HTTP ${e.code()}).")
            throw e
        }

        var wellnessUpdated = 0
        val changedDays = mutableListOf<LocalDate>()
        for (row in wellness) {
            val day = row.id?.let { runCatching { LocalDate.parse(it) }.getOrNull() } ?: continue
            val changed = repository.importDailyIntervalsWellness(
                day = day,
                rhrBpm = row.restingHR,
                hrvMs = row.hrv,
                sleepSecs = row.sleepSecs,
            )
            if (changed) {
                wellnessUpdated++
                changedDays += day
            }
        }

        for (day in changedDays) {
            repository.recomputeDailyReadiness(day)
        }

        credentialStore.recordSyncResult(
            nowMs = System.currentTimeMillis(),
            status = "Synced $imported activities, $wellnessUpdated wellness days",
        )
        return SyncIntervalsResponse(
            activitiesImported = imported,
            activitiesDeduplicated = deduped,
            wellnessSynced = wellnessUpdated,
            pairedWorkouts = paired,
        )
    }
}

internal fun reconcileIntervalsPush(
    requested: List<String>,
    previous: Set<String>,
    events: List<IntervalsEventResponse>,
    daysAhead: Int,
): PushIntervalsResponse {
    val byExternalId = events.associateBy { it.externalId }
    val matched = requested.filter { "runflow-$it" in byExternalId }
    // An empty upsert can mean no changes, but only trust previously confirmed IDs.
    val confirmed = if (events.isEmpty()) requested.filter { it in previous } else matched
    return PushIntervalsResponse(
        pushed = matched.size,
        failed = requested.size - confirmed.size,
        total = requested.size,
        daysAhead = daysAhead,
        updated = matched.count { it in previous },
        alreadyPushed = requested.isNotEmpty() && requested.all { it in previous } && confirmed.size == requested.size,
        externalEventId = requested.singleOrNull()?.let { byExternalId["runflow-$it"]?.id?.toString() },
        pushedWorkoutIds = confirmed,
    )
}
