package com.runflow2.app.data.repo

import com.runflow2.app.core.math.TrainingLoad
import com.runflow2.app.core.math.VdotMath
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityDao
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.DailyEntryDao
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.GoalDao
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.PlanSnapshotDao
import com.runflow2.app.data.db.PlanSnapshotEntity
import com.runflow2.app.data.db.ProfileDao
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.db.SyncQueueDao
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.db.WorkoutDao
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AiFeedbackDto
import com.runflow2.app.data.net.AuthStore
import com.runflow2.app.data.net.GenerateFeedbackRequest
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.sync.SyncManager
import com.runflow2.app.data.sync.MAX_PLAN_SNAPSHOTS_PER_GOAL
import com.runflow2.app.data.sync.parseSnapshotJson
import com.runflow2.app.data.sync.remapSnapshotJson
import com.runflow2.app.data.sync.remapUploadedPlan
import com.runflow2.app.data.sync.restoreDiff
import com.runflow2.app.data.sync.toJsonOrNull
import com.runflow2.app.data.sync.toCreatePlanRequest
import com.runflow2.app.data.sync.toCreateRequest
import com.runflow2.app.data.sync.toCreateWorkoutPayload
import com.runflow2.app.data.sync.toEntities
import com.runflow2.app.data.sync.toEntity
import com.runflow2.app.data.sync.toImportPlanRequest
import com.runflow2.app.data.sync.toImportWorkoutRequest
import com.runflow2.app.data.sync.toPatchRequest
import com.runflow2.app.data.sync.toSnapshotJson
import com.runflow2.app.data.sync.toUpdateRequest
import com.runflow2.app.domain.analytics.ActivityInput
import com.runflow2.app.domain.analytics.AnalyticsBundle
import com.runflow2.app.domain.analytics.AnalyticsEngine
import com.runflow2.app.domain.analytics.MetricSource
import com.runflow2.app.domain.analytics.ServerMetricSnapshot
import com.runflow2.app.domain.analytics.ServerMetrics
import com.runflow2.app.domain.model.ActivityType
import com.runflow2.app.domain.plan.AdaptationMode
import com.runflow2.app.domain.plan.WorkoutMatcher
import kotlin.math.roundToInt
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.RaceType
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.plan.PlanMath
import com.runflow2.app.domain.plan.PlanSpec
import com.runflow2.app.domain.plan.WebPlanEngine
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.person.BodyAuto
import com.runflow2.app.domain.person.Personalization
import com.runflow2.app.domain.readiness.ReadinessComposer
import com.runflow2.app.domain.readiness.ReadinessPayload
import androidx.room.withTransaction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import retrofit2.HttpException
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.util.UUID
import kotlin.math.roundToInt

class RunFlowRepository(
    private val db: AppDatabase,
    private val activityDao: ActivityDao,
    private val goalDao: GoalDao,
    private val workoutDao: WorkoutDao,
    private val profileDao: ProfileDao,
    private val syncQueueDao: SyncQueueDao,
    private val planSnapshotDao: PlanSnapshotDao,
    private val dailyEntryDao: DailyEntryDao,
    private val authStore: AuthStore,
    private val network: NetworkClient,
    // Settings access for the body auto-refresh day-stamp. Optional so the
    // container call site stays source-compatible either way; when absent the
    // once-per-day gate of [refreshBodyFromData] is simply inactive (the
    // refresh itself still runs — it is read-only unless something changed).
    private val settings: SettingsRepository? = null,
) {
    @Volatile
    var onMutationCommitted: ((String) -> Unit)? = null

    // ---------- profile ----------
    val profile: Flow<ProfileEntity?> = profileDao.observe()

    suspend fun profileOnce(): ProfileEntity = profileDao.get() ?: ProfileEntity()

    /** Saves locally immediately; queues an upload when logged in. */
    suspend fun saveProfile(profile: ProfileEntity) {
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.let { it.connectionEnabled && it.uploadPlansEnabled } == true) {
            val s = settings?.settingsOnce()
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.UpdateProfileRequest.serializer(),
                profile.toUpdateRequest(
                    ftpWatts = s?.ftpWatts,
                    autoEstimateFtp = s?.autoEstimateFtp,
                    includeCrossTraining = s?.includeCrossTraining,
                ).copy(primaryLoadMetric = s?.primaryLoadMetric),
            )
            db.withTransaction {
                profileDao.upsert(profile.copy(dirty = true))
                syncQueueDao.deletePendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1")
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_PROFILE_UPDATE,
                        localId = "1",
                        payloadJson = payload,
                    )
                )
            }
        } else {
            profileDao.upsert(profile)
        }
        onMutationCommitted?.invoke("save_profile")
    }

    /** Sets the primary load metric and syncs to server if logged in (Decision U1). */
    suspend fun setPrimaryLoadMetric(metric: String) {
        settings?.setPrimaryLoadMetric(metric)
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.let { it.connectionEnabled && it.uploadPlansEnabled } == true) {
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.UpdateProfileRequest.serializer(),
                com.runflow2.app.data.net.UpdateProfileRequest(primaryLoadMetric = metric),
            )
            db.withTransaction {
                syncQueueDao.deletePendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1")
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_PROFILE_UPDATE,
                        localId = "1",
                        payloadJson = payload,
                    )
                )
            }
            withContext(Dispatchers.IO) {
                runCatching {
                    network.api().updateProfile(
                        com.runflow2.app.data.net.UpdateProfileRequest(primaryLoadMetric = metric)
                    )
                }
            }
        }
        onMutationCommitted?.invoke("set_primary_load_metric")
    }

    /**
     * Auto-updates the athlete's body metrics from recorded data (max once per
     * day, and only stamped when something actually changed so later saves the
     * same day still re-check): hrRest from the median of the last 30 days of
     * daily-entry resting HR (Health Connect / manual form), hrMax raised to
     * the highest believable observed max HR from recent runs, and — when
     * hrZonesAuto is on — the six zone boundaries recomputed from Karvonen.
     * Manual edits win by construction: values only move when the data-driven
     * candidate differs, hrMax is never lowered, and the zone guard rejects
     * anything that is not strictly increasing inside 1..hrMax.
     */
    suspend fun refreshBodyFromData() {
        val today = LocalDate.now()
        val lastDay = settings?.bodyAutoRefreshDay?.first()
        if (lastDay != null && lastDay == today.toEpochDay()) return

        val account = authStore.state.value
        val stored = profileDao.get()
        if (account.loggedIn) {
            val store = settings ?: return
            val s = store.settingsOnce()
            if (account.userId.isNullOrBlank() || stored == null || stored.dirty ||
                s.profileHydrationKey != store.profileHydrationKey(account.userId, s.serverUrl)) return
        }
        val profile = stored ?: profileOnce()
        val rhrValues = dailyEntryDao.range(
            startDate = today.minusDays(29).toString(),
            endDate = today.toString(),
        ).mapNotNull { it.restingHr?.takeIf { rhr -> rhr > 0 }?.toDouble() }

        // Believable max-HR observations from the last 90 days of activities.
        val nowMs = System.currentTimeMillis()
        val sinceMs = nowMs - 90L * 24 * 3600 * 1000
        val efforts = activityDao.betweenStart(sinceMs, nowMs)
            .map { BodyAuto.HrEffort(maxHr = it.maxHr, averageHr = it.averageHr) }

        val updates = BodyAuto.compute(profile.hrRest, profile.hrMax, rhrValues, efforts)
        val newHrRest = updates.hrRest ?: profile.hrRest
        val newHrMax = updates.hrMax ?: profile.hrMax

        // Zones: only in auto mode, only when the Karvonen result is sane
        // (strictly increasing, inside 1..hrMax) — otherwise the stored
        // boundaries stay untouched.
        val currentZoneMaxes = listOf(
            profile.hrZone1Max, profile.hrZone2Max, profile.hrZone3Max,
            profile.hrZone4Max, profile.hrZone5Max, profile.hrZone6Max,
        )
        val newZoneMaxes = if (profile.hrZonesAuto) {
            Personalization.karvonenZoneMaxes(newHrMax, newHrRest)
                ?.takeIf { z ->
                    z.zipWithNext().all { (a, b) -> b > a } && z.first() > 0 && z.last() <= newHrMax
                }
        } else {
            null
        }
        val zoneChanged = newZoneMaxes != null && newZoneMaxes != currentZoneMaxes
        if (updates.hrRest == null && updates.hrMax == null && !zoneChanged) return

        val derived = profile.copy(
                hrRest = newHrRest,
                hrMax = newHrMax,
                hrZone1Max = newZoneMaxes?.getOrNull(0) ?: profile.hrZone1Max,
                hrZone2Max = newZoneMaxes?.getOrNull(1) ?: profile.hrZone2Max,
                hrZone3Max = newZoneMaxes?.getOrNull(2) ?: profile.hrZone3Max,
                hrZone4Max = newZoneMaxes?.getOrNull(3) ?: profile.hrZone4Max,
                hrZone5Max = newZoneMaxes?.getOrNull(4) ?: profile.hrZone5Max,
                hrZone6Max = newZoneMaxes?.getOrNull(5) ?: profile.hrZone6Max,
            )
        // Only update the derived fields locally, never enqueue a full profile
        // assembled from defaults or overwrite a concurrent manual edit.
        db.withTransaction {
            val current = profileDao.get()
            if (current != null && current == profile && !current.dirty) profileDao.upsert(derived)
        }
        settings?.setBodyAutoRefreshDay(today.toEpochDay())
        AppLog.i("Body", "auto-refresh: hrRest=$newHrRest hrMax=$newHrMax zones=$newZoneMaxes")
    }

    // ---------- activities ----------
    val activities: Flow<List<ActivityEntity>> = activityDao.observeAll()
    fun recentActivities(limit: Int): Flow<List<ActivityEntity>> = activityDao.observeRecent(limit)

    suspend fun activity(id: String): ActivityEntity? = activityDao.byId(id)

    /** Health Connect import lookups (dedupe by record id / start-time window). */
    suspend fun activityByHcRecordId(hcRecordId: String): ActivityEntity? =
        activityDao.byHcRecordId(hcRecordId)

    suspend fun activitiesBetweenStart(fromMs: Long, toMs: Long): List<ActivityEntity> =
        activityDao.betweenStart(fromMs, toMs)

    /** Saves locally immediately; queues an upload when logged in. */
    suspend fun saveActivity(a: ActivityEntity) {
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.mayUploadActivity(a.startDate) == true && a.serverId == null) {
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.CreateActivityRequest.serializer(),
                a.toCreateRequest(),
            )
            db.withTransaction {
                activityDao.upsert(a.copy(dirty = true, updatedAt = System.currentTimeMillis()))
                syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_CREATE, a.id)
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_ACTIVITY_CREATE,
                        localId = a.id,
                        payloadJson = payload,
                    )
                )
            }
        } else {
            activityDao.upsert(a)
        }

        // Auto-match same-day pending workouts (Decision U2 / D6)
        runCatching {
            val actDate = Format.localDate(a.startDate)
            val dayStart = Format.epochMillis(actDate)
            val dayEnd = dayStart + 86_400_000L - 1
            val pending = workoutDao.pendingBetween(dayStart, dayEnd)
            val activeGoal = goalDao.observeActive().first()
            val allGoalWorkouts = if (activeGoal != null) workoutDao.forGoal(activeGoal.id) else emptyList()
            val claimedActivityIds = mutableSetOf<String>()
            for (w in allGoalWorkouts) {
                w.activityId?.let { claimedActivityIds.add(it) }
                w.suggestedActivityId?.let { claimedActivityIds.add(it) }
            }
            val acts = activityDao.betweenStart(dayStart - 86_400_000L, dayEnd + 86_400_000L)
            for (act in acts) {
                if (act.id in claimedActivityIds) act.serverId?.let { claimedActivityIds.add(it) }
                if (act.serverId != null && act.serverId in claimedActivityIds) claimedActivityIds.add(act.id)
            }
            if (a.id !in claimedActivityIds && (a.serverId == null || a.serverId !in claimedActivityIds)) {
                for (w in pending) {
                    if (w.workoutType.equals("REST", ignoreCase = true)) continue
                    if (w.dismissedActivityId == a.id) continue
                    if (WorkoutMatcher.sportsMatch(w.sport, w.workoutType, a.type)) {
                        val diff = WorkoutMatcher.computeDiffRatio(w, a)
                        if (diff <= WorkoutMatcher.MAX_DIFF_RATIO) {
                            val currentSuggested = w.suggestedActivityId?.let { activityDao.byId(it) }
                            val currentDiff = currentSuggested?.let { WorkoutMatcher.computeDiffRatio(w, it) } ?: Double.MAX_VALUE
                            if (diff < currentDiff) {
                                workoutDao.upsert(w.copy(suggestedActivityId = a.id))
                                claimedActivityIds.add(a.id)
                                a.serverId?.let { claimedActivityIds.add(it) }
                            }
                        }
                    }
                }
            }
        }.onFailure { AppLog.w("WorkoutMatcher", "auto-matching after saveActivity failed (${it.message})") }

        // A newly saved run can move the athlete's body metrics (believable
        // max HR) — refresh in the background; a failure here must never
        // fail or delay the save itself.
        runCatching { refreshBodyFromData() }
            .onFailure { if (it is kotlinx.coroutines.CancellationException) throw it; AppLog.w("Body", "auto-refresh after save failed (${it.message})") }

        onMutationCommitted?.invoke("save_activity")
    }

    /**
     * Saves an in-app recorded activity.
     * When [activity.averageHr] is null, computes pace-based TRIMP via [TrainingLoad.trimpFromPace]
     * instead of a flat constant (Task 5.4 / P0-8).
     * When [workoutId] is provided (in-app recording started from a scheduled workout),
     * immediately links and completes the workout (Task 5.3 / Decision U2).
     */
    suspend fun saveRecording(
        activity: ActivityEntity,
        workoutId: String? = null,
    ): ActivityEntity {
        var entityToSave = activity
        if (entityToSave.averageHr == null && entityToSave.movingTimeSec > 0 && entityToSave.distanceMeters > 0) {
            val profile = profileOnce()
            val thresholdPace = profile.thresholdPaceSecPerKm
            val pace = entityToSave.paceSecPerKm
            val isRun = entityToSave.type.equals("RUN", ignoreCase = true)
            val computedTrimp = if (isRun && pace != null && pace > 0.0 && thresholdPace > 0) {
                val minutes = entityToSave.movingTimeSec / 60.0
                val avgSpeed = 1000.0 / pace
                val thresholdSpeed = 1000.0 / thresholdPace
                TrainingLoad.trimpFromPace(minutes, avgSpeed, thresholdSpeed)
            } else {
                computeTrimp(
                    movingTimeSec = entityToSave.movingTimeSec,
                    avgHr = null,
                    zoneSeconds = entityToSave.zoneSeconds,
                    distanceKm = entityToSave.distanceKm,
                    thresholdPaceSecPerKm = thresholdPace,
                    hrMax = profile.hrMax,
                    hrRest = profile.hrRest,
                    isRun = isRun,
                )
            }
            entityToSave = entityToSave.copy(trimp = computedTrimp)
        }
        saveActivity(entityToSave)
        if (workoutId != null) {
            completeWorkoutWithActivity(workoutId, entityToSave.id)
        }
        return entityToSave
    }

    suspend fun deleteActivity(id: String) {
        val a = activityDao.byId(id) ?: return
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.let { it.connectionEnabled && it.uploadActivitiesEnabled } == true) {
            val pendingCreates = syncQueueDao.pendingFor(SyncManager.TYPE_ACTIVITY_CREATE, id)
            db.withTransaction {
                pendingCreates.forEach { syncQueueDao.markCompleted(it.id) }
                syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_UPDATE, id)
                if (a.serverId != null) {
                    val payload = buildJsonObject {
                        put("activityId", a.serverId)
                    }.toString()
                    syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_DELETE, id)
                    syncQueueDao.insert(
                        SyncQueueEntity(
                            entityType = SyncManager.TYPE_ACTIVITY_DELETE,
                            localId = id,
                            payloadJson = payload,
                        )
                    )
                }
                activityDao.delete(id)
            }
        } else {
            activityDao.delete(id)
        }
        invalidateAnalyticsCache()
        onMutationCommitted?.invoke("delete_activity")
    }

    /**
     * Updates an activity's name, sport type, and/or trainingType. Synced rows
     * flag dirty and queue an activity_update outbox item with the server id.
     */
    suspend fun updateActivityDetails(
        id: String,
        newName: String,
        newType: String? = null,
        newTrainingType: String? = null,
    ) {
        val a = activityDao.byId(id) ?: return
        val name = newName.trim().take(200).ifEmpty { a.name }
        val resolvedType = newType?.takeIf { it.isNotBlank() } ?: a.type
        val resolvedTraining = newTrainingType?.takeIf { it.isNotBlank() } ?: a.trainingType
        if (name == a.name && resolvedType == a.type && resolvedTraining == a.trainingType) return
        val updated = a.copy(
            name = name,
            type = resolvedType,
            trainingType = resolvedTraining,
            updatedAt = System.currentTimeMillis(),
        )
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.let { it.connectionEnabled && it.uploadActivitiesEnabled } == true && a.serverId != null) {
            val payload = buildJsonObject {
                put("activityId", a.serverId!!)
                put("name", name)
                put("type", com.runflow2.app.data.sync.serverTypeFromLocal(resolvedType))
                if (resolvedTraining != null) put("trainingType", resolvedTraining)
            }.toString()
            db.withTransaction {
                activityDao.upsert(updated.copy(dirty = true))
                syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_UPDATE, a.id)
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_ACTIVITY_UPDATE,
                        localId = a.id,
                        payloadJson = payload,
                    )
                )
            }
        } else {
            activityDao.upsert(updated)
        }
        invalidateAnalyticsCache()
        onMutationCommitted?.invoke("update_activity")
    }

    suspend fun renameActivity(id: String, newName: String) =
        updateActivityDetails(id = id, newName = newName)

    suspend fun clearActivities() = db.withTransaction {
        activityDao.clear()
        db.activitySyncCursorDao().clear()
        db.activitySyncCursorDao().clearAllUnseen()
    }

    /**
     * Fetches the full server record for a synced activity and caches its
     * streams into the local row (first successful fetch only — local or
     * previously cached streams are never overwritten). Returns true when
     * streams were cached and the caller should reload the row.
     */
    suspend fun fetchAndCacheStreams(activityId: String, serverId: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val detail = network.api().activityDetail(serverId).activity
            val streams = detail.streams ?: return@runCatching false
            if (streams.time.size < 2) return@runCatching false
            val json = streams.toJsonOrNull() ?: return@runCatching false
            val existing = activityDao.byId(activityId) ?: return@runCatching false
            if (existing.streamsJson != null || existing.serverId != serverId || settings?.settingsOnce()?.connectionEnabled != true) return@runCatching false
            activityDao.updateStreams(activityId, json)
            // Compute and cache 7-zone Coggan power seconds when watts stream is present
            if (!streams.watts.isNullOrEmpty() && existing.powerZoneSeconds.sum() == 0) {
                val s = settings?.settingsOnce()
                val profile = profileOnce()
                val activeFtp = (s?.ftpWatts?.takeIf { it > 0 })
                    ?: AnalyticsEngine.estimateBikeFtpFromVdot(existing.estimatedVdot ?: 45.0, profile.weightKg)
                    ?: 200
                val pZones = AnalyticsEngine.calculatePowerZoneTimes(streams.watts, streams.time, activeFtp)
                if (pZones.size == 7 && pZones.sum() > 0) {
                    activityDao.updatePowerZones(
                        activityId,
                        pZones[0], pZones[1], pZones[2], pZones[3], pZones[4], pZones[5], pZones[6],
                    )
                    invalidateAnalyticsCache()
                }
            }
            // The detail record also carries fields old list pulls missed —
            // pick up an energy value the local row lacks while we're here.
            if (existing.calories == null && detail.calories != null) {
                activityDao.updateCalories(activityId, detail.calories.toInt())
            }
            AppLog.i("Activity", "cached ${streams.time.size} stream samples for $activityId")
            true
        }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }.getOrDefault(false)
    }

    // ---------- AI activity feedback (web's "AI overview") ----------

    sealed interface AiFeedbackResult {
        data class Ready(val feedback: AiFeedbackDto) : AiFeedbackResult
        data object None : AiFeedbackResult
        data class Queued(val message: String) : AiFeedbackResult
        data class Error(val message: String) : AiFeedbackResult
    }

    /** Loads the cached server-side feedback, if any. */
    suspend fun loadActivityFeedback(serverId: String): AiFeedbackResult = withContext(Dispatchers.IO) {
        runCatching {
            val res = network.api().activityFeedback(serverId)
            res.feedback?.let { AiFeedbackResult.Ready(it) } ?: AiFeedbackResult.None
        }.getOrDefault(AiFeedbackResult.Error("Could not load the AI analysis"))
    }

    /**
     * Triggers on-demand generation. The server allows 90 s; this client's
     * read timeout is 30 s, so slow generations surface as [AiFeedbackResult.Queued]
     * while the server keeps working and caches the result.
     */
    suspend fun generateActivityFeedback(serverId: String, regenerate: Boolean): AiFeedbackResult =
        withContext(Dispatchers.IO) {
            try {
                val res = network.api().generateActivityFeedback(
                    GenerateFeedbackRequest(activityId = serverId, regenerate = regenerate)
                )
                when {
                    res.isSuccessful -> {
                        val body = res.body()
                        when {
                            body?.queued == true ->
                                AiFeedbackResult.Queued(body.message ?: "Queued — it will appear shortly.")
                            body?.feedback != null -> AiFeedbackResult.Ready(body.feedback)
                            else -> loadActivityFeedback(serverId)
                        }
                    }
                    res.code() == 429 ->
                        AiFeedbackResult.Queued("Server busy — the analysis is queued and will appear shortly.")
                    res.code() == 403 -> AiFeedbackResult.Error("AI features are not enabled on your account.")
                    else -> AiFeedbackResult.Error("Server error ${res.code()}")
                }
            } catch (e: java.io.IOException) {
                AiFeedbackResult.Queued("Still generating — tap refresh in a moment.")
            }
        }

    // ---------- goals & workouts ----------
    val activeGoal: Flow<GoalEntity?> = goalDao.observeActive()
    val goals: Flow<List<GoalEntity>> = goalDao.observeAll()

    fun workoutsForGoal(goalId: String): Flow<List<WorkoutEntity>> = workoutDao.observeForGoal(goalId)

    suspend fun workout(id: String): WorkoutEntity? = workoutDao.byId(id)

    suspend fun goal(id: String): GoalEntity? = goalDao.byId(id)

    suspend fun pendingWorkoutsToday(today: LocalDate): List<WorkoutEntity> {
        val from = Format.epochMillis(today)
        val to = Format.epochMillis(today.plusDays(1)) - 1
        return workoutDao.pendingBetween(from, to)
    }

    // ---------- plan edit snapshots (undo) ----------

    /** Undo depth for the UI: how many snapshots exist for a goal. */
    fun snapshotCountForGoal(goalId: String): Flow<Int> = planSnapshotDao.snapshotCountForGoal(goalId)

    /**
     * Captures the goal's current workouts as an undo snapshot (web:
     * snapshot.ts createSnapshot — the API routes auto-snapshot before every
     * workout mutation). Taken for local-only plans too: undo is pure local
     * and must work offline. The history is pruned to the newest
     * [MAX_PLAN_SNAPSHOTS_PER_GOAL] rows per goal.
     */
    private suspend fun snapshotGoal(goalId: String) {
        planSnapshotDao.insertSnapshot(
            PlanSnapshotEntity(
                goalId = goalId,
                createdAtEpochMs = System.currentTimeMillis(),
                workoutsJson = workoutDao.forGoal(goalId).toSnapshotJson(),
            )
        )
        planSnapshotDao.deleteOldestBeyond(goalId, MAX_PLAN_SNAPSHOTS_PER_GOAL)
    }

    /**
     * Undoes the last plan edit by restoring the goal's newest snapshot
     * (web: snapshot.ts restoreFromSnapshot, but as an id-diff instead of a
     * delete-all-and-recreate so sync state survives). Everything happens in
     * one transaction; the consumed snapshot is deleted so the next undo goes
     * one step further back. Returns false when there is nothing to undo.
     */
    suspend fun undoLastEdit(goalId: String): Boolean {
        val snapshot = planSnapshotDao.latestForGoal(goalId, 1).firstOrNull() ?: return false
        val snap = parseSnapshotJson(snapshot.workoutsJson)
        if (snap == null) {
            // Corrupt snapshot: useless data — drop it so undo can reach older ones.
            planSnapshotDao.delete(snapshot.id)
            return false
        }
        val goal = goalDao.byId(goalId)
        val synced = goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn
        val stats = db.withTransaction {
            val plan = restoreDiff(workoutDao.forGoal(goalId), snap)
            // rows changed since the snapshot: put their snapshot state back
            for (s in plan.updates) {
                // goalId is forced: a snapshot taken before a plan upload still
                // carries the old local goal id inside its workout entries.
                val entity = s.toEntity().copy(goalId = goalId)
                if (synced) {
                    val payload = Api.json.encodeToString(
                        com.runflow2.app.data.net.PatchWorkoutRequest.serializer(),
                        entity.toPatchRequest(),
                    )
                    workoutDao.upsert(entity.copy(dirty = true))
                    syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, entity.id)
                    syncQueueDao.insert(
                        SyncQueueEntity(
                            entityType = SyncManager.TYPE_WORKOUT_UPDATE,
                            localId = entity.id,
                            payloadJson = payload,
                        )
                    )
                } else {
                    workoutDao.upsert(entity)
                }
            }
            // rows deleted since the snapshot: bring them back
            for (s in plan.reinstates) {
                val pendingDelete = syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_DELETE, s.id)
                if (pendingDelete.isEmpty() && synced) {
                    // The server row is gone (delete already pushed) or the
                    // create was cancelled before it ever left: re-create it
                    // server-side with a fresh temp id, exactly like a new
                    // workout — the outbox reconciles temp → server id.
                    val id = UUID.randomUUID().toString()
                    val entity = s.toEntity().copy(id = id, goalId = goalId, dirty = true)
                    val payload = Api.json.encodeToString(
                        com.runflow2.app.data.net.WorkoutCreatePayload.serializer(),
                        entity.toCreateWorkoutPayload(goalId),
                    )
                    workoutDao.upsert(entity)
                    syncQueueDao.insert(
                        SyncQueueEntity(
                            entityType = SyncManager.TYPE_WORKOUT_CREATE,
                            localId = id,
                            payloadJson = payload,
                        )
                    )
                } else {
                    // Local-only plan — or the delete never left the device:
                    // cancel it and revive the row. For synced plans mark it
                    // dirty + push the snapshot state, so an edit that landed
                    // on the server between snapshot and delete can't silently
                    // overwrite the restore on the next pull.
                    pendingDelete.forEach { syncQueueDao.markCompleted(it.id) }
                    if (synced) {
                        val entity = s.toEntity().copy(goalId = goalId, dirty = true)
                        val payload = Api.json.encodeToString(
                            com.runflow2.app.data.net.PatchWorkoutRequest.serializer(),
                            entity.toPatchRequest(),
                        )
                        workoutDao.upsert(entity)
                        syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, entity.id)
                        syncQueueDao.insert(
                            SyncQueueEntity(
                                entityType = SyncManager.TYPE_WORKOUT_UPDATE,
                                localId = entity.id,
                                payloadJson = payload,
                            )
                        )
                    } else {
                        workoutDao.upsert(s.toEntity())
                    }
                }
            }
            // rows created since the snapshot: remove them again (same
            // outbox conventions as deleteWorkout)
            for (w in plan.removals) {
                if (synced) {
                    val pendingCreate = syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_CREATE, w.id)
                    if (pendingCreate.isEmpty()) {
                        syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, w.id)
                        syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_DELETE, w.id)
                        syncQueueDao.insert(
                            SyncQueueEntity(
                                entityType = SyncManager.TYPE_WORKOUT_DELETE,
                                localId = w.id,
                                payloadJson = Api.json.encodeToString(
                                    com.runflow2.app.data.net.WorkoutDeletePayload.serializer(),
                                    com.runflow2.app.data.net.WorkoutDeletePayload(goalId = goalId),
                                ),
                            )
                        )
                    } else {
                        // the server never saw this workout: cancel the create
                        pendingCreate.forEach { syncQueueDao.markCompleted(it.id) }
                    }
                }
                workoutDao.delete(w.id)
            }
            // consume the snapshot so the next undo goes one step further back
            planSnapshotDao.delete(snapshot.id)
            Triple(plan.updates.size, plan.reinstates.size, plan.removals.size)
        }
        AppLog.i("Plan", "undo on goal $goalId: ${stats.first} update(s), ${stats.second} reinstated, ${stats.third} removed")
        onMutationCommitted?.invoke("undo_last_edit")
        return true
    }

    /**
     * Persists a workout edit. For plans that sync with the server, the edit
     * is flagged dirty and a full-state PATCH is queued in the outbox (the
     * outbox keeps the newest payload per workout); local-only plans write
     * straight to Room as before.
     */
    private suspend fun persistWorkoutEdit(
        w: WorkoutEntity,
        linkedServerActivityId: String? = null,
    ) {
        val goal = goalDao.byId(w.goalId)
        if (goal == null || goal.isLocalOnly || !authStore.state.value.loggedIn) {
            workoutDao.upsert(w)
            onMutationCommitted?.invoke("workout_edit")
            return
        }
        val resolvedLinkedId = linkedServerActivityId ?: w.activityId?.let { actId ->
            activityDao.byId(actId)?.serverId ?: actId
        }
        val patchReq = w.toPatchRequest().copy(
            linkedActivityId = resolvedLinkedId,
            adaptationType = w.adaptationType,
        )
        val payload = Api.json.encodeToString(
            com.runflow2.app.data.net.PatchWorkoutRequest.serializer(),
            patchReq,
        )
        db.withTransaction {
            workoutDao.upsert(w.copy(dirty = true))
            syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, w.id)
            syncQueueDao.insert(
                SyncQueueEntity(
                    entityType = SyncManager.TYPE_WORKOUT_UPDATE,
                    localId = w.id,
                    payloadJson = payload,
                )
            )
        }
        onMutationCommitted?.invoke("workout_edit")
    }

    suspend fun saveWorkout(w: WorkoutEntity) {
        snapshotGoal(w.goalId)
        persistWorkoutEdit(w)
    }

    /**
     * Saves structured steps built by the interval editor. Follows
     * [saveWorkout] exactly: the row is re-loaded, swapped to the new JSON and
     * routed through [persistWorkoutEdit], which flags it dirty and enqueues
     * the workout_update outbox item for synced plans (local-only plans write
     * straight to Room).
     */
    suspend fun saveStructuredSteps(workoutId: String, json: String) {
        val w = workoutDao.byId(workoutId) ?: return
        snapshotGoal(w.goalId)
        persistWorkoutEdit(w.copy(structuredStepsJson = json))
    }

    suspend fun completeWorkout(id: String, activityId: String?) {
        completeWorkoutWithActivity(id, activityId)
    }

    suspend fun uncompleteWorkout(id: String) {
        val w = workoutDao.byId(id) ?: return
        persistWorkoutEdit(w.copy(isCompleted = false, completedAt = null, activityId = null, adaptationType = null))
    }

    /**
     * Completes a workout with an activity, completes without activity, or relinks
     * an already-completed workout to a different activity (Decision U2).
     * Resolves the serverId for outbox synchronization.
     */
    suspend fun completeWorkoutWithActivity(workoutId: String, activityId: String?) {
        val w = workoutDao.byId(workoutId) ?: return
        if (activityId != null) {
            val act = activityDao.byId(activityId)
            val serverId = act?.serverId
            val otherWorkouts = workoutDao.forGoal(w.goalId).filter { other ->
                other.id != workoutId && (
                    other.activityId == activityId ||
                    (serverId != null && other.activityId == serverId)
                )
            }
            for (other in otherWorkouts) {
                persistWorkoutEdit(other.copy(activityId = null))
            }
        }
        val resolvedServerId = activityId?.let { actId ->
            activityDao.byId(actId)?.serverId ?: actId
        }
        val updated = w.copy(
            isCompleted = true,
            completedAt = w.completedAt ?: System.currentTimeMillis(),
            activityId = activityId,
            suggestedActivityId = null,
        )
        persistWorkoutEdit(updated, linkedServerActivityId = resolvedServerId)
    }

    /**
     * Accepts a suggested activity link banner (Decision U2).
     * Links the suggested activity to the workout and marks it completed.
     */
    suspend fun acceptSuggestedActivityLink(workoutId: String) {
        val w = workoutDao.byId(workoutId) ?: return
        val actId = w.suggestedActivityId ?: return
        completeWorkoutWithActivity(workoutId, actId)
    }

    /**
     * Dismisses a suggested activity link banner (Decision U2).
     * Clears suggestedActivityId and sets dismissedActivityId so this activity
     * is never re-suggested for this workout.
     */
    suspend fun dismissSuggestedActivityLink(workoutId: String) {
        val w = workoutDao.byId(workoutId) ?: return
        val dismissedId = w.suggestedActivityId ?: w.dismissedActivityId
        val updated = w.copy(
            suggestedActivityId = null,
            dismissedActivityId = dismissedId,
        )
        persistWorkoutEdit(updated)
    }

    /**
     * Applies a workout adaptation (REDUCE or RESCHEDULE) triggered by readiness < 65
     * or athlete selection (Decision U3). Writes a PlanSnapshot first for 1-tap undo.
     */
    suspend fun applyWorkoutAdaptation(workoutId: String, mode: AdaptationMode) {
        val w = workoutDao.byId(workoutId) ?: return
        snapshotGoal(w.goalId)
        when (mode) {
            AdaptationMode.REDUCE -> {
                val newDistance = w.targetDistanceKm?.let { (it * 0.75 * 10).roundToInt() / 10.0 }
                val newDuration = w.targetDurationSec?.let { (it * 0.75).roundToInt() }
                val updatedDesc = if (w.description.startsWith("[Reduced]")) w.description else "[Reduced] ${w.description}"
                val adapted = w.copy(
                    targetDistanceKm = newDistance,
                    targetDurationSec = newDuration,
                    description = updatedDesc,
                    adaptationType = "REDUCE",
                )
                persistWorkoutEdit(adapted)
            }
            AdaptationMode.RESCHEDULE -> {
                val allWorkouts = workoutDao.forGoal(w.goalId)
                val newDate = findRescheduleDate(w, allWorkouts)
                val updatedDesc = if (w.description.startsWith("[Rescheduled]")) w.description else "[Rescheduled] ${w.description}"
                val adapted = w.copy(
                    scheduledDate = newDate,
                    description = updatedDesc,
                    adaptationType = "RESCHEDULE",
                )
                persistWorkoutEdit(adapted)
            }
        }
    }

    private fun findRescheduleDate(workout: WorkoutEntity, allWorkouts: List<WorkoutEntity>): Long {
        val currDate = Format.localDate(workout.scheduledDate)
        val hardTypes = setOf(
            "INTERVALS", "REPETITIONS", "TEMPO", "FARTLEK", "LONG_RUN", "RACE",
            "RIDE_INTERVALS", "LONG_RIDE",
        )
        val hardDates = allWorkouts
            .filter { it.id != workout.id && it.workoutType.uppercase() in hardTypes }
            .map { Format.localDate(it.scheduledDate) }
            .toSet()

        val candidateOffsets = listOf(1L, 2L, 3L, -1L, -2L)
        for (offset in candidateOffsets) {
            val candidateDate = currDate.plusDays(offset)
            val hasConflict = (-1L..1L).any { diff -> candidateDate.plusDays(diff) in hardDates }
            if (!hasConflict) {
                return Format.epochMillis(candidateDate)
            }
        }
        return Format.epochMillis(currDate.plusDays(2))
    }

    /**
     * Matches pending workouts across the last 30 days through next 7 days against
     * activities, setting suggestedActivityId when diffRatio <= 0.60. Never marks completed.
     */
    suspend fun matchWorkoutsWithActivities() {
        val now = System.currentTimeMillis()
        val windowStart = now - 30 * 86_400_000L
        val windowEnd = now + 7 * 86_400_000L
        val pending = workoutDao.pendingBetween(windowStart, windowEnd)
        if (pending.isEmpty()) return
        val activities = activityDao.betweenStart(windowStart - 86_400_000L, windowEnd + 86_400_000L)
        if (activities.isEmpty()) return

        val activeGoal = goalDao.observeActive().first()
        val allGoalWorkouts = if (activeGoal != null) workoutDao.forGoal(activeGoal.id) else emptyList()
        val claimedActivityIds = mutableSetOf<String>()
        for (w in allGoalWorkouts) {
            w.activityId?.let { claimedActivityIds.add(it) }
            w.suggestedActivityId?.let { claimedActivityIds.add(it) }
        }
        val actsById = activities.associateBy { it.id }
        val actsByServerId = activities.filter { it.serverId != null }.associateBy { it.serverId!! }
        for (id in claimedActivityIds.toList()) {
            actsById[id]?.serverId?.let { claimedActivityIds.add(it) }
            actsByServerId[id]?.let { claimedActivityIds.add(it.id) }
        }

        val updated = WorkoutMatcher.matchWorkouts(pending, activities, claimedActivityIds)
        for (w in updated) {
            workoutDao.upsert(w)
        }
    }

    /**
     * Inserts a new workout into a goal. Synced plans mint a temp local id,
     * flag it dirty and enqueue a workout_create outbox item (reconciled to
     * the server id when the push drains); local-only plans write straight to
     * Room — they upload wholesale in task 3h.
     */
    suspend fun createWorkoutInGoal(
        goalId: String,
        date: LocalDate,
        workoutType: WorkoutType,
        name: String? = null,
        distanceKm: Double? = null,
        paceSecPerKm: Int? = null,
        phase: PlanPhase,
        structuredStepsJson: String? = null,
    ): String {
        snapshotGoal(goalId)
        val goal = goalDao.byId(goalId)
        val id = UUID.randomUUID().toString()
        val entity = WorkoutEntity(
            id = id,
            goalId = goalId,
            scheduledDate = Format.epochMillis(date),
            workoutType = workoutType.name,
            phase = phase.name,
            description = name?.takeIf { it.isNotBlank() } ?: workoutType.label,
            targetDistanceKm = distanceKm,
            targetPaceSecPerKm = paceSecPerKm,
            targetDurationSec = null,
            customName = name?.takeIf { it.isNotBlank() },
            structuredStepsJson = structuredStepsJson,
        )
        if (goal == null || goal.isLocalOnly || !authStore.state.value.loggedIn) {
            workoutDao.upsert(entity)
        } else {
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.WorkoutCreatePayload.serializer(),
                entity.toCreateWorkoutPayload(goalId),
            )
            db.withTransaction {
                workoutDao.upsert(entity.copy(dirty = true))
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_WORKOUT_CREATE,
                        localId = id,
                        payloadJson = payload,
                    )
                )
            }
        }
        onMutationCommitted?.invoke("create_workout")
        return id
    }

    /**
     * Deletes a workout. Local-only plans (or signed-out users) hard-delete as
     * before; synced plans enqueue a workout_delete outbox item and delete the
     * local row (the next pull confirms). A workout whose create is still
     * queued never reached the server — its create item is cancelled instead.
     */
    suspend fun deleteWorkout(id: String) {
        val w = workoutDao.byId(id) ?: return
        snapshotGoal(w.goalId)
        val goal = goalDao.byId(w.goalId)
        if (goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn) {
            val pendingCreate = syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_CREATE, id)
            db.withTransaction {
                if (pendingCreate.isEmpty()) {
                    // superseded: drop any queued edit, then enqueue the delete
                    syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_UPDATE, id)
                    syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_DELETE, id)
                    syncQueueDao.insert(
                        SyncQueueEntity(
                            entityType = SyncManager.TYPE_WORKOUT_DELETE,
                            localId = id,
                            payloadJson = Api.json.encodeToString(
                                com.runflow2.app.data.net.WorkoutDeletePayload.serializer(),
                                com.runflow2.app.data.net.WorkoutDeletePayload(goalId = w.goalId),
                            ),
                        )
                    )
                } else {
                    // the server never saw this workout: cancel the create
                    pendingCreate.forEach { syncQueueDao.markCompleted(it.id) }
                }
                workoutDao.delete(id)
            }
        } else {
            workoutDao.delete(id)
        }
        onMutationCommitted?.invoke("delete_workout")
    }

    suspend fun shiftWorkoutDate(id: String, days: Int) {
        val w = workoutDao.byId(id) ?: return
        snapshotGoal(w.goalId)
        persistWorkoutEdit(w.copy(scheduledDate = Format.epochMillis(Format.localDate(w.scheduledDate).plusDays(days.toLong()))))
    }

    suspend fun deleteGoalWithWorkouts(id: String) {
        val goal = goalDao.byId(id)
        if (goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn) {
            db.withTransaction {
                syncQueueDao.deletePendingFor(SyncManager.TYPE_GOAL_DELETE, id)
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_GOAL_DELETE,
                        localId = id,
                        payloadJson = "{}",
                    )
                )
            }
        }
        workoutDao.deleteForGoal(id)
        goalDao.delete(id)
        planSnapshotDao.deleteAllForGoal(id)
        onMutationCommitted?.invoke("delete_goal")
    }

    suspend fun completeGoal(id: String) {
        val goal = goalDao.byId(id)
        if (goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn) {
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.UpdateGoalRequest.serializer(),
                com.runflow2.app.data.net.UpdateGoalRequest(isActive = false),
            )
            db.withTransaction {
                goalDao.upsert(goal.copy(isActive = false, completedAt = System.currentTimeMillis(), dirty = true))
                syncQueueDao.deletePendingFor(SyncManager.TYPE_GOAL_UPDATE, id)
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_GOAL_UPDATE,
                        localId = id,
                        payloadJson = payload,
                    )
                )
            }
        } else {
            goalDao.complete(id, System.currentTimeMillis())
        }
        onMutationCommitted?.invoke("complete_goal")
    }

    /**
     * Offline plan creation with the on-device port of the web generator
     * ([WebPlanEngine]): the workouts are identical to what the server would
     * generate. Used when [createPlanViaServer] cannot reach the API — this
     * is the only local generation path.
     */
    suspend fun createPlanOffline(spec: PlanSpec): String = withContext(Dispatchers.IO) {
        val goalId = UUID.randomUUID().toString()
        val weeks = PlanMath.planWeeks(spec)
        val goal = GoalEntity(
            id = goalId,
            name = spec.name,
            raceType = spec.raceType.name,
            raceDate = Format.epochMillis(spec.raceDate, LocalTime.of(9, 0)),
            targetTimeSec = spec.targetTimeSec,
            weeklyKmGoal = spec.weeklyKm,
            planWeeks = weeks,
            runsPerWeek = spec.runsPerWeek,
            strengthPerWeek = spec.strengthPerWeek,
            longRunDay = spec.longRunDay.value,
            workoutDay = spec.workoutDay.value,
            restDays = spec.restDays.joinToString(",") { it.value.toString() },
            taperWeeks = spec.taperWeeks,
            vdotAtCreation = spec.vdot,
            isActive = true,
            createdAt = System.currentTimeMillis(),
            customDistanceKm = spec.customDistanceKm,
            planStartDate = Format.epochMillis(spec.startDate.with(java.time.DayOfWeek.MONDAY), LocalTime.MIDNIGHT),
            isLocalOnly = true,
        )
        // deactivate previous active goals
        val all = goalDao.observeAll().first()
        all.filter { it.isActive }.forEach { goalDao.upsert(it.copy(isActive = false)) }
        goalDao.upsert(goal)

        val generated = WebPlanEngine.generateTrainingPlan(WebPlanEngine.configFromSpec(spec))
        val workouts = generated.mapIndexed { i, w ->
            // webWorkoutType/webPhase keep the RAW web enum values (BRICK,
            // TRANSITION_PRACTICE, ENDURANCE, …); workoutType/phase store the
            // collapsed domain values the UI renders. The upload path prefers
            // the raw columns so the server sees exactly what it would have
            // generated itself.
            WorkoutEntity(
                id = UUID.randomUUID().toString(),
                goalId = goalId,
                scheduledDate = Format.epochMillis(w.date, LocalTime.of(7, 30)),
                workoutType = WebPlanEngine.toDomainWorkoutType(w.type).name,
                phase = WebPlanEngine.toDomainPhase(w.phase).name,
                webWorkoutType = w.type,
                webPhase = w.phase,
                description = w.description,
                targetDistanceKm = w.totalDistance / 1000.0,
                targetPaceSecPerKm = w.targetPace?.roundToInt(),
                targetDurationSec = w.targetDuration?.roundToInt(),
                sortIndex = i,
                structuredStepsJson = w.structuredSteps?.let { structuredStepsJson(it) },
                targetHrZone = w.targetHrZone,
                targetHrMinBpm = w.targetHrMinBpm?.roundToInt(),
                targetHrMaxBpm = w.targetHrMaxBpm?.roundToInt(),
                targetPaceMinSecPerKm = w.targetPaceMinSecondsPerKm,
                targetPaceMaxSecPerKm = w.targetPaceMaxSecondsPerKm,
                sport = w.sport ?: "RUN",
                targetPowerWatts = w.targetPowerWatts,
                targetPowerMinWatts = w.targetPowerMinWatts,
                targetPowerMaxWatts = w.targetPowerMaxWatts,
                targetPowerZone = w.targetPowerZone,
                targetFtpPercent = w.targetFtpPercent,
                targetCadenceRpm = w.targetCadenceRpm,
                targetRpe = w.targetRpe,
                plannedTss = w.plannedTss,
            )
        }
        workoutDao.upsertAll(workouts)
        goalId
    }

    /** Serializes the ported generator's steps in the canonical v2 JSON shape. */
    private fun structuredStepsJson(plan: StructuredWorkoutV2): String {
        return Json.encodeToString(StructuredWorkoutV2.serializer(), plan)
    }

    /**
     * Creates a plan through the web engine (POST /api/plans): the server runs
     * its full generation pipeline and returns the goal with all workouts, so
     * the plan is identical on web and app from the first second. Requires a
     * signed-in session; fails with an exception when unreachable so the
     * caller can fall back to [createPlanOffline].
     */
    suspend fun createPlanViaServer(spec: PlanSpec): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            check(authStore.state.value.loggedIn) { "not signed in" }
            val api = network.api()
            var dto = api.createPlan(spec.toCreatePlanRequest()).goal
            if (dto.workouts.isEmpty()) {
                // Defensive: some deployments answer without embedded workouts.
                dto = api.plans().goals.firstOrNull { it.id == dto.id } ?: dto
            }
            val (goal, workouts) = dto.toEntities() ?: error("server returned an unusable plan")
            db.withTransaction {
                goalDao.observeAll().first()
                    .filter { it.isActive && it.id != goal.id }
                    .forEach { goalDao.upsert(it.copy(isActive = false)) }
                workoutDao.deleteForGoal(goal.id)
                goalDao.upsert(goal)
                workoutDao.upsertAll(workouts)
            }
            AppLog.i("Plan", "plan '${goal.name}' created via web engine (${workouts.size} workouts)")
            goal.id
        }
    }

    /**
     * Uploads a device-created plan to POST /api/plans/import: the goal
     * scalars plus the explicit workout list are serialized with their RAW
     * web enum values (webWorkoutType/webPhase, falling back to the collapsed
     * domain columns) and the server stores them verbatim — no regeneration,
     * so "local == server" holds after upload. On success the local ids are
     * remapped onto the server ids in ONE transaction (goal id, workout ids
     * via the idMap, queued outbox items, undo snapshots), which makes the
     * operation crash-safe: a failure mid-transaction leaves the plan fully
     * local; nothing is half-remapped.
     */
    suspend fun uploadLocalPlan(goalId: String): UploadResult = withContext(Dispatchers.IO) {
        val policy = settings?.settingsOnce() ?: return@withContext UploadResult.Skipped
        val goal = goalDao.byId(goalId) ?: return@withContext UploadResult.Skipped
        if (!policy.mayUploadLocalPlan(goal.createdAt)) return@withContext UploadResult.Skipped
        if (!goal.isLocalOnly) return@withContext UploadResult.Skipped
        val workouts = workoutDao.forGoal(goalId)
        if (workouts.isEmpty()) return@withContext UploadResult.Skipped // server rejects empty plans

        val request = goal.toImportPlanRequest(workouts.mapIndexed { i, w -> w.toImportWorkoutRequest(i) })

        val response = try {
            network.api().importPlan(request)
        } catch (e: IOException) {
            AppLog.w("Plan", "plan upload offline (${e.message ?: "io error"}) — stays local, retried next sync", e)
            return@withContext UploadResult.Retryable
        } catch (e: HttpException) {
            if (e.code() == 401 || e.code() == 429) throw e
            if (e.code() in 400..499 && e.code() != 408 && e.code() != 429) {
                // Permanent rejection (bad payload, auth): retrying can never
                // succeed. The plan stays local and un-mapped; a later sync
                // may still upload it once whatever caused the rejection is
                // fixed (e.g. re-login).
                AppLog.e("Plan", "plan upload rejected: HTTP ${e.code()}", e)
                return@withContext UploadResult.Rejected(e.code())
            }
            AppLog.w("Plan", "plan upload failed: HTTP ${e.code()} — retried next sync", e)
            return@withContext UploadResult.Retryable
        }

        // Pending outbox items that reference the local ids: workout-scoped
        // items (localId = workout id) and goal-scoped ones (localId = goal
        // id). They are re-pointed onto the server ids inside the remap.

        var uploadedCount = 0
        db.withTransaction {
            // Re-read inside the transaction: edits, completions, creations or
            // deletions that happened during the upload round-trip must
            // survive the id remap (the request above used the pre-read
            // snapshot; the remap below uses the live rows).
            val fresh = workoutDao.forGoal(goal.id)
            val workoutQueueItems = buildMap {
                for (w in fresh) {
                    for (type in uploadQueueTypes) {
                        val items = syncQueueDao.pendingFor(type, w.id)
                        if (items.isNotEmpty()) merge(w.id, items) { a, b -> a + b }
                    }
                }
            }
            val goalQueueItems = syncQueueDao.pendingFor(SyncManager.TYPE_GOAL_UPDATE, goalId) +
                syncQueueDao.pendingFor(SyncManager.TYPE_GOAL_DELETE, goalId)

            val remap = remapUploadedPlan(
                goal = goal,
                workouts = fresh,
                serverGoalId = response.goalId,
                idMap = response.idMap,
                workoutQueueItems = workoutQueueItems,
                goalQueueItems = goalQueueItems,
            )

            // swap the local-only rows for their server-identified twins
            workoutDao.deleteForGoal(goal.id)
            goalDao.delete(goal.id)
            goalDao.upsert(remap.goal)
            workoutDao.upsertAll(remap.workouts)
            // undo history follows the goal AND its workout ids to their new
            // ids — otherwise restoreDiff would see zero id overlap with the
            // server-identified rows and churn the whole plan on undo
            planSnapshotDao.latestForGoal(goal.id, MAX_PLAN_SNAPSHOTS_PER_GOAL).forEach { snap ->
                remapSnapshotJson(snap.workoutsJson, response.idMap, response.goalId)
                    ?.let { planSnapshotDao.updateWorkoutsJson(snap.id, it) }
            }
            planSnapshotDao.repointGoal(goal.id, response.goalId)
            // re-point queued edits so they land on the server rows
            remap.consumedQueueIds.forEach { syncQueueDao.markCompleted(it) }
            remap.reQueued.forEach { syncQueueDao.insert(it) }
            uploadedCount = fresh.size
        }
        AppLog.i("Plan", "plan '${goal.name}' uploaded ($uploadedCount workouts) → ${response.goalId}")
        UploadResult.Success(response.goalId, uploadedCount)
    }

    /** Outbox types whose localId references a workout id (re-pointed after upload). */
    private val uploadQueueTypes = arrayOf(
        SyncManager.TYPE_WORKOUT_CREATE,
        SyncManager.TYPE_WORKOUT_UPDATE,
        SyncManager.TYPE_WORKOUT_DELETE,
    )

    // ---------- daily entries ----------
    // Health Connect imports and the manual form write them; the readiness
    // score is computed here (ReadinessComposer) and cached on the row. The
    // dirty flag marks rows awaiting the server push (health-metrics sync).

    /** One local day's recovery entry, or null when nothing was ever recorded. */
    suspend fun dailyEntryByDate(date: String): DailyEntryEntity? = dailyEntryDao.byDate(date)

    /** Observes one day's entry — the dashboard recovery card. */
    fun dailyEntryFlow(date: LocalDate): Flow<DailyEntryEntity?> = dailyEntryDao.todayFlow(date.toString())

    /** Observes a date range — the analytics health trends. */
    fun dailyEntryRangeFlow(start: LocalDate, end: LocalDate): Flow<List<DailyEntryEntity>> =
        dailyEntryDao.rangeFlow(start.toString(), end.toString())

    suspend fun saveDailyEntry(entry: DailyEntryEntity) = dailyEntryDao.upsert(entry)

    /**
     * Recomputes the readiness score cache for [date]'s entry: loads the
     * prior-30-days rows for the baselines, the training-load series and the
     * profile, runs [ReadinessComposer.computedCache] and persists the result.
     * The row is only written (and flagged dirty) when a cache column actually
     * changed; updatedAt is left alone — derived data never pretends to be a
     * user edit in the server-vs-local merge. [loadSeries] lets callers that
     * recompute many days share one analytics pass.
     */
    suspend fun recomputeDailyReadiness(
        date: LocalDate,
        loadSeries: List<TrainingLoad.DailyLoad>? = null,
    ): DailyEntryEntity? {
        val existing = dailyEntryDao.byDate(date.toString()) ?: return null
        val updated = readinessCacheFor(existing, date, loadSeries ?: dailyLoadSeries())
        val changed = updated.score != existing.score ||
            updated.state != existing.state ||
            updated.confidence != existing.confidence ||
            updated.componentScoresJson != existing.componentScoresJson
        if (!changed) return existing
        val next = updated.copy(dirty = true)
        dailyEntryDao.upsert(next)
        return next
    }

    /**
     * One-shot migration of cached readiness scores to the current engine
     * (v2.8.0's continuous curves): recomputes every stored day. Rows only
     * write when a cache column actually changed, and changed rows flag
     * dirty so the server receives corrected scores on the next sync.
     */
    suspend fun recomputeAllReadinessScores() {
        val all = dailyEntryDao.range("0001-01-01", "9999-12-31")
        if (all.isEmpty()) return
        val series = dailyLoadSeries()
        val profile = profileOnce()
        all.forEach { entry ->
            val date = runCatching { LocalDate.parse(entry.date) }.getOrNull() ?: return@forEach
            val updated = ReadinessComposer.computedCache(
                entry = entry,
                rhrBaseline = ReadinessComposer.rhrBaselineOf(all, date),
                hrvBaseline = ReadinessComposer.hrvBaselineOf(all, date),
                load = ReadinessComposer.loadMetrics(series, date),
                profileMaxHr = profile.hrMax,
                profileRestingHr = profile.hrRest,
            )
            if (
                updated.score != entry.score ||
                updated.state != entry.state ||
                updated.confidence != entry.confidence ||
                updated.componentScoresJson != entry.componentScoresJson
            ) {
                dailyEntryDao.upsert(updated.copy(dirty = true))
            }
        }
    }

    /**
     * Persists a manual daily-entry edit: stamps ownership (manuallyEdited,
     * dirty, updatedAt = now — the merge rules of both the Health Connect
     * import and the server pull defer to user-owned rows), then recomputes
     * the score cache so the caller always sees a consistent row.
     */
    suspend fun saveManualDailyEntry(entry: DailyEntryEntity): DailyEntryEntity {
        val stamped = entry.copy(
            manuallyEdited = true,
            dirty = true,
            updatedAt = System.currentTimeMillis(),
        )
        val withCache = readinessCacheFor(stamped, LocalDate.parse(entry.date), dailyLoadSeries())
        dailyEntryDao.upsert(withCache)
        onMutationCommitted?.invoke("save_daily_entry")
        return withCache
    }

    /** Score cache for [entry] at [date], from the shared composer inputs. */
    private suspend fun readinessCacheFor(
        entry: DailyEntryEntity,
        date: LocalDate,
        loadSeries: List<TrainingLoad.DailyLoad>,
    ): DailyEntryEntity {
        val prior = dailyEntryDao.range(
            startDate = date.minusDays(ReadinessComposer.RHR_BASELINE_WINDOW_DAYS).toString(),
            endDate = date.minusDays(1).toString(),
        )
        val profile = profileOnce()
        return ReadinessComposer.computedCache(
            entry = entry,
            rhrBaseline = ReadinessComposer.rhrBaselineOf(prior, date),
            hrvBaseline = ReadinessComposer.hrvBaselineOf(prior, date),
            load = ReadinessComposer.loadMetrics(loadSeries, date),
            profileMaxHr = profile.hrMax,
            profileRestingHr = profile.hrRest,
        )
    }

    /**
     * Rebuilds the POST /readiness/daily body for [entry] from its stored
     * metrics (never from the cache columns, so the payload always carries
     * the truthful inputs of the day).
     */
    suspend fun readinessPayloadFor(
        entry: DailyEntryEntity,
        loadSeries: List<TrainingLoad.DailyLoad>,
        healthConsentSince: Long? = null,
    ): ReadinessPayload {
        val date = LocalDate.parse(entry.date)
        val prior = dailyEntryDao.range(
            startDate = date.minusDays(ReadinessComposer.RHR_BASELINE_WINDOW_DAYS).toString(),
            endDate = date.minusDays(1).toString(),
        )
        val eligiblePrior = if (healthConsentSince == null) prior else {
            val consentDate = Instant.ofEpochMilli(healthConsentSince).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
            prior.filter { runCatching { LocalDate.parse(it.date).isAfter(consentDate) }.getOrDefault(false) }
        }
        val profile = profileOnce()
        val rhrBaseline = ReadinessComposer.rhrBaselineOf(eligiblePrior, date)
        val hrvBaseline = ReadinessComposer.hrvBaselineOf(eligiblePrior, date)
        val inputs = ReadinessComposer.buildInputs(
            date = date,
            entry = entry,
            rhrBaseline = rhrBaseline,
            hrvBaseline = hrvBaseline,
            load = ReadinessComposer.loadMetrics(loadSeries, date),
            profileMaxHr = profile.hrMax,
            profileRestingHr = profile.hrRest,
        )
        return ReadinessComposer.payloadFor(
            inputs = inputs,
            hrv = ReadinessComposer.hrvMetrics(entry, hrvBaseline),
            computedAt = Instant.ofEpochMilli(entry.updatedAt),
        )
    }

    /** CTL/ATL/TRIMP per day, ending today — shared by the readiness paths. */
    suspend fun dailyLoadSeries(): List<TrainingLoad.DailyLoad> = analytics().daily

    /** Median resting HR over the previous 30 days; null under 7 values. */
    suspend fun rhrBaseline30d(): Double? {
        val today = LocalDate.now()
        val prior = dailyEntryDao.range(
            startDate = today.minusDays(ReadinessComposer.RHR_BASELINE_WINDOW_DAYS).toString(),
            endDate = today.minusDays(1).toString(),
        )
        return ReadinessComposer.rhrBaselineOf(prior, today)
    }

    /** Mean sleep minutes over the previous 28 days; null under 7 values. */
    suspend fun sleepAverage28d(): Double? {
        val today = LocalDate.now()
        val prior = dailyEntryDao.range(
            startDate = today.minusDays(ReadinessComposer.SLEEP_AVERAGE_WINDOW_DAYS).toString(),
            endDate = today.minusDays(1).toString(),
        )
        return ReadinessComposer.sleepAverageOf(prior, today)
    }

    // ---------- analytics ----------
    @Volatile
    private var cachedAnalyticsKey: String? = null
    @Volatile
    private var cachedAnalyticsBundle: AnalyticsBundle? = null

    fun invalidateAnalyticsCache() {
        cachedAnalyticsKey = null
        cachedAnalyticsBundle = null
    }

    suspend fun analytics(rangeDays: Int = 365): AnalyticsBundle = withContext(Dispatchers.Default) {
        val profile = profileOnce()
        val s = settings?.settingsOnce()
        val allRows = activityDao.all().filterNot { it.isDemo }
        val today = LocalDate.now()
        val maxUpdated = allRows.maxOfOrNull { it.updatedAt } ?: 0L
        val key = "$rangeDays|${today}|${allRows.size}|$maxUpdated|${profile.vdotCorrection}|${profile.weightKg}|${profile.hrMax}|${s?.ftpWatts}|${s?.includeCrossTraining}|${s?.effectiveVo2maxCorrection}"
        if (cachedAnalyticsKey == key) {
            cachedAnalyticsBundle?.let { return@withContext applyServerMetrics(it) }
        }
        val acts = allRows.map { it.toInput() }
        val computed = AnalyticsEngine.compute(
            activities = acts,
            today = today,
            vdotCorrection = profile.vdotCorrection,
            rangeDays = rangeDays,
            ftpWatts = s?.ftpWatts ?: 0,
            weightKg = profile.weightKg,
            includeCrossTraining = s?.includeCrossTraining ?: false,
            effectiveVo2maxCorrection = s?.effectiveVo2maxCorrection ?: 1.0,
            maxHr = profile.hrMax,
        )
        cachedAnalyticsKey = key
        cachedAnalyticsBundle = computed
        applyServerMetrics(computed)
    }

    /**
     * Revokes the server session best-effort, clears local auth tokens, and
     * purges user-scoped tables so signing into a different account never leaks
     * the previous user's cached activities, plans, or AI chat history.
     */
    suspend fun detachRemoteState() {
        db.withTransaction {
            val sql = db.openHelper.writableDatabase
            sql.execSQL("UPDATE activities SET serverId = NULL, dirty = 0")
            sql.execSQL("UPDATE goals SET isLocalOnly = 1, dirty = 0")
            sql.execSQL("UPDATE workouts SET dirty = 0")
            sql.execSQL("UPDATE profile SET dirty = 0")
            sql.execSQL("DELETE FROM chat_messages")
            syncQueueDao.clear()
            db.activitySyncCursorDao().clear()
            db.activitySyncCursorDao().clearAllUnseen()
        }
        runCatching { java.io.File(authStore.context.cacheDir, "exports").deleteRecursively() }
        runCatching { java.io.File(authStore.context.filesDir, "profile-recovery").deleteRecursively() }
        settings?.setAiSessionId("")
        settings?.clearProfileHydration()
        settings?.clearServerMetrics()
        invalidateAnalyticsCache()
    }

    suspend fun signOutAndClearUserData() {
        if (authStore.accessToken() != null) {
            runCatching { kotlinx.coroutines.withTimeoutOrNull(2000L) { network.api().logout() } }
        }
        settings?.setConnectionEnabled(false)
        network.okHttp.dispatcher.cancelAll()
        settings?.setUploadActivitiesEnabled(false)
        settings?.setUploadPlansEnabled(false)
        settings?.setHealthMetricsSyncEnabled(false)
        authStore.clear()
        detachRemoteState()
    }

    /** Updates local cycling settings and syncs FTP/auto-estimate to the user profile on server. */
    suspend fun updateCyclingFtp(watts: Int, autoEstimate: Boolean) {
        settings?.setCyclingFtpSettings(watts, autoEstimate)
        if (authStore.state.value.loggedIn && settings?.settingsOnce()?.let { it.connectionEnabled && it.uploadPlansEnabled } == true) {
            val profile = profileOnce()
            val payload = Api.json.encodeToString(
                com.runflow2.app.data.net.UpdateProfileRequest.serializer(),
                profile.toUpdateRequest(ftpWatts = watts, autoEstimateFtp = autoEstimate),
            )
            db.withTransaction {
                profileDao.upsert(profile.copy(dirty = true))
                syncQueueDao.deletePendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1")
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_PROFILE_UPDATE,
                        localId = "1",
                        payloadJson = payload,
                    )
                )
            }
            withContext(Dispatchers.IO) {
                runCatching {
                    network.api().updateProfile(
                        com.runflow2.app.data.net.UpdateProfileRequest(
                            ftpWatts = watts,
                            autoEstimateFtp = autoEstimate,
                        )
                    )
                }
            }
        }
        onMutationCommitted?.invoke("update_cycling_ftp")
    }

    suspend fun cyclingAnalytics(range: String = "90d"): com.runflow2.app.data.net.CyclingAnalyticsDto? = withContext(Dispatchers.IO) {
        if (!authStore.state.value.loggedIn) return@withContext null
        runCatching {
            network.api().cyclingAnalytics(range)
        }.getOrNull()
    }

    /**
     * Server-as-source-of-truth overlay on the on-device engine. When a fresh
     * two-metric snapshot exists (see [ServerMetrics]), the server's values
     * REPLACE the locally computed ones wholesale — never blended or averaged;
     * when it is stale, absent or reports no value, the bundle stays exactly
     * what [AnalyticsEngine] computed (the offline port — its math untouched).
     *
     * Shared-baseline two-stage pipeline (web parity): [aerobicVo2max]
     * (raw VO2max × effective-VO2max correction) is the primary
     * race-prediction VO2max, while [effectiveVdot] — the server's
     * bestEffortVdot = calibratedEffectiveVo2max × vdotCorrection — drives
     * training paces. When the server reports no aerobic value, the locally
     * computed HR-based one is kept rather than nulled out.
     */
    private suspend fun applyServerMetrics(local: AnalyticsBundle): AnalyticsBundle {
        val snapshot = settings?.serverMetricsSnapshotOnce() ?: return local
        val now = System.currentTimeMillis()
        val serverVdot = ServerMetrics.freshBestEffortVdot(snapshot, now)
        val serverAerobic = ServerMetrics.freshAerobicVo2max(snapshot, now)
        if (serverVdot == null && serverAerobic == null) return local
        if (serverVdot == null) return local.copy(aerobicVo2max = serverAerobic ?: local.aerobicVo2max)
        // The server value already includes the correction factor; rawVdot stays
        // the UNCORRECTED number the calibration UI divides by (race-result
        // correction), so invert it mechanically — still one source, no mixing.
        val raw = if (local.vdotCorrection > 0.0) serverVdot / local.vdotCorrection else serverVdot
        return local.copy(
            rawVdot = raw,
            effectiveVdot = serverVdot,
            aerobicVo2max = serverAerobic ?: local.aerobicVo2max,
            vdotSource = MetricSource.SERVER,
        )
    }

    /**
     * Fetches GET /api/mobile/v1/analytics/stats and caches the server's
     * two-metric values with their computedAt timestamp (the freshness anchor).
     * Called after a successful sync — online, the server is the source of
     * truth for both metrics; offline, [analytics] falls back to the on-device
     * engine. Responses without the two-metric fields (older servers) leave
     * the previous snapshot untouched.
     */
    suspend fun refreshServerMetrics(): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            check(authStore.state.value.loggedIn) { "not signed in" }
            val generation = network.connectionGeneration()
            val dto = network.api().analyticsStats()
            val vdot = dto.bestEffortVdot
            val computedAt = Api.parseInstant(dto.computedAt)
            if (vdot == null || computedAt == null) return@runCatching
            network.withConnectionFence(generation) { settings?.setServerMetrics(
                ServerMetricSnapshot(
                    bestEffortVdot = vdot,
                    aerobicVo2max = dto.aerobicVo2max?.takeIf { it > 0.0 },
                    computedAtMs = computedAt,
                ),
            ) }
            AppLog.i("Analytics", "server metrics cached: vdot=$vdot aerobic=${dto.aerobicVo2max} at=$computedAt")
        }
    }

    // ---------- helpers ----------
    private fun ActivityEntity.toInput() = ActivityInput(
        id = id,
        type = runCatching { ActivityType.valueOf(type) }.getOrDefault(ActivityType.RUN),
        date = Format.localDate(startDate),
        distanceKm = distanceKm,
        movingTimeSec = movingTimeSec,
        averageHr = averageHr,
        trimp = trimp,
        estimatedVdot = estimatedVdot,
        zoneSeconds = zoneSeconds,
        averageWatts = averageWatts,
        npWatts = npWatts,
        maxWatts = maxWatts,
        intensityFactor = intensityFactor,
        variabilityIndex = variabilityIndex,
        bikeTss = bikeTss,
        efficiencyFactor = efficiencyFactor,
        aerobicDecoupling = aerobicDecoupling,
        deviceWatts = deviceWatts,
        powerZoneSeconds = powerZoneSeconds,
    )

    companion object {
        fun computeTrimp(
            movingTimeSec: Int,
            avgHr: Double?,
            zoneSeconds: List<Int>,
            distanceKm: Double,
            thresholdPaceSecPerKm: Int,
            hrMax: Int = hrMaxFallback,
            hrRest: Int = hrRestFallback,
            isRun: Boolean = true,
        ): Double {
            val minutes = movingTimeSec / 60.0
            val fromHr = avgHr?.let {
                TrainingLoad.trimpFromHr(minutes, it, hrMax, hrRest)
            }
            val fromZones = TrainingLoad.trimpFromZones(zoneSeconds)
            return when {
                fromHr != null && fromHr > 0 -> fromHr
                fromZones > 0 -> fromZones
                else -> {
                    val avgSpeed = if (movingTimeSec > 0) (distanceKm * 1000.0) / movingTimeSec else 0.0
                    val thresholdSpeed = if (thresholdPaceSecPerKm > 0) 1000.0 / thresholdPaceSecPerKm else 3.0
                    TrainingLoad.trimpFallback(minutes, avgSpeed, thresholdSpeed, isRun)
                }
            }
        }

        private const val hrMaxFallback = 190
        private const val hrRestFallback = 55

        fun estimateVdot(distanceKm: Double, movingTimeSec: Int): Double? =
            AnalyticsEngine.estimateVdotFor(distanceKm, movingTimeSec)
    }
}

fun GoalEntity.raceType(): RaceType = runCatching { RaceType.valueOf(raceType) }.getOrDefault(RaceType.MARATHON)

fun WorkoutEntity.type(): WorkoutType = runCatching { WorkoutType.valueOf(workoutType) }
    .getOrDefault(WorkoutType.OTHER)

fun WorkoutEntity.phase(): PlanPhase = runCatching { PlanPhase.valueOf(phase) }.getOrDefault(PlanPhase.BASE)

fun WorkoutEntity.date(): LocalDate = Format.localDate(scheduledDate)

/** Outcome of [RunFlowRepository.uploadLocalPlan]. */
sealed interface UploadResult {
    /** Plan imported server-side; local rows re-pointed onto [serverGoalId]. */
    data class Success(val serverGoalId: String, val workoutCount: Int) : UploadResult

    /** Permanent server rejection (4xx): retrying cannot succeed this cycle. */
    data class Rejected(val code: Int) : UploadResult

    /** Network or 5xx failure: the plan stays local and retries next sync. */
    data object Retryable : UploadResult

    /** Nothing to do: goal missing, already synced, or no workouts. */
    data object Skipped : UploadResult
}

/** Older or restored plans require an additional, explicit history choice. */
internal fun com.runflow2.app.data.repo.AppSettings.mayUploadLocalPlan(createdAt: Long): Boolean =
    connectionEnabled && uploadPlansEnabled && uploadPlansConsentSince > 0L &&
        (uploadExistingPlansEnabled || createdAt > uploadPlansConsentSince)
