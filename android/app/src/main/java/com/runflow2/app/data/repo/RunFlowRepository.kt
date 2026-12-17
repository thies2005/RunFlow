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
import com.runflow2.app.data.net.ImportPlanRequest
import com.runflow2.app.data.net.NetworkClient
import com.runflow2.app.data.health.HcSleepAggregate
import com.runflow2.app.data.health.HealthConnectMapping
import com.runflow2.app.data.sync.ReadinessChoice
import com.runflow2.app.data.sync.readinessSyncState
import com.runflow2.app.data.sync.rebaseManualEdit
import com.runflow2.app.data.sync.reconcileReadiness
import com.runflow2.app.data.workspace.WorkspaceKey
import com.runflow2.app.data.sync.ACTIVITY_WINDOW_MS
import com.runflow2.app.data.sync.createMutation
import com.runflow2.app.data.sync.updateMutation
import com.runflow2.app.data.sync.matchesRecording
import com.runflow2.app.data.sync.SyncManager
import com.runflow2.app.data.sync.MAX_PLAN_SNAPSHOTS_PER_GOAL
import com.runflow2.app.data.sync.clearsAdaptationType
import com.runflow2.app.data.sync.parseSnapshotJson
import com.runflow2.app.data.sync.remapSnapshotJson
import com.runflow2.app.data.sync.remapUploadedPlan
import com.runflow2.app.data.sync.restoreDiff
import com.runflow2.app.data.sync.revisionRequiredRequest
import com.runflow2.app.data.sync.toJsonOrNull
import com.runflow2.app.data.sync.toCreatePlanRequest
import com.runflow2.app.data.sync.toCreateRequest
import com.runflow2.app.data.sync.toCreateWorkoutPayload
import com.runflow2.app.data.sync.toEntities
import com.runflow2.app.data.sync.toEntity
import com.runflow2.app.data.sync.toImportPlanRequest
import com.runflow2.app.data.sync.toImportWorkoutRequest
import com.runflow2.app.data.net.toWireBody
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
import com.runflow2.app.domain.plan.SmartScheduler
import com.runflow2.app.domain.plan.PlanSpec
import com.runflow2.app.domain.plan.WebPlanEngine
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.person.BodyAuto
import com.runflow2.app.domain.person.Personalization
import com.runflow2.app.domain.readiness.ReadinessComposer
import com.runflow2.app.domain.readiness.ReadinessPayload
import androidx.room.withTransaction
import com.runflow2.app.data.hasVerifiedDate
import com.runflow2.app.data.scheduledDay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import retrofit2.HttpException
import java.io.IOException
import java.security.MessageDigest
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
    internal val workoutMoves = WorkoutMoves(db, authStore, network, settings)

    fun workoutMoveStates(goalId: String): Flow<List<WorkoutMoveState>> = workoutMoves.states(goalId)

    suspend fun moveWorkout(workoutId: String, date: LocalDate): WorkoutMoveResult =
        workoutMoves.move(workoutId, date).also {
            if (it is WorkoutMoveResult.Saved) workoutDao.byId(workoutId)?.goalId?.let { gid -> settings?.clearRejectedLocalGoalId(gid) }
            notifyWorkoutMove(it)
        }

    /**
     * Records the day the user confirmed for a workout whose legacy date was
     * only a device-zone reading (see `WorkoutEntity.hasVerifiedDate`). A
     * Move on such a row is refused until this has happened.
     */
    suspend fun confirmWorkoutDate(workoutId: String, date: LocalDate): WorkoutMoveResult =
        workoutMoves.confirmDate(workoutId, date).also {
            if (it is WorkoutMoveResult.Saved) workoutDao.byId(workoutId)?.goalId?.let { gid -> settings?.clearRejectedLocalGoalId(gid) }
            notifyWorkoutMove(it)
        }

    /** Plan writes of this goal that the server set aside until they carry revisions (HTTP 428). */
    fun revisionRequiredEdits(goalId: String): Flow<List<RevisionRequiredEdit>> =
        db.invalidationTracker.createFlow("sync_queue", "workouts", "goals").map {
            db.withTransaction {
                syncQueueDao.allForType(SyncManager.TYPE_REVISION_REQUIRED).mapNotNull { row ->
                    val request = row.revisionRequiredRequest() ?: return@mapNotNull null
                    if (request.originalType == SyncManager.TYPE_GOAL_UPDATE || request.originalType == SyncManager.TYPE_GOAL_DELETE) {
                        if (row.localId != goalId) return@mapNotNull null
                        RevisionRequiredEdit(row.id, request.originalType, goalDao.byId(goalId)?.name ?: "This plan")
                    } else {
                        // A refused deletion has no local row until the next pull brings the workout back.
                        val workout = workoutDao.byId(row.localId)?.takeIf { it.goalId == goalId } ?: return@mapNotNull null
                        RevisionRequiredEdit(row.id, request.originalType, workout.customName ?: workout.description)
                    }
                }
            }
        }

    suspend fun undoWorkoutMove(goalId: String, workoutId: String, snapshotId: Long): WorkoutMoveResult =
        workoutMoves.undo(goalId, workoutId, snapshotId).also {
            if (it is WorkoutMoveResult.Saved) settings?.clearRejectedLocalGoalId(goalId)
            notifyWorkoutMove(it)
        }

    suspend fun resolveWorkoutMoveConflict(
        conflict: WorkoutMoveConflict,
        choice: WorkoutMoveChoice,
    ): WorkoutMoveResult = workoutMoves.resolve(conflict, choice).also { notifyWorkoutMove(it) }

    private fun notifyWorkoutMove(result: WorkoutMoveResult) {
        if (result is WorkoutMoveResult.Saved) onMutationCommitted?.invoke("workout_move")
    }

    /** A plan write kept for review because the server requires revision-checked edits (HTTP 428). */
    data class RevisionRequiredEdit(
        /** Queue row id — a stable identity for list keys. */
        internal val rowId: Long,
        /** The outbox type the request had before it was set aside. */
        val originalType: String,
        /** What the request was about: a workout's name, or the plan's. */
        val subject: String,
    ) {
        val action: String
            get() = when (originalType) {
                SyncManager.TYPE_WORKOUT_DELETE -> "Deleted workout"
                SyncManager.TYPE_WORKOUT_CREATE -> "Added workout"
                SyncManager.TYPE_GOAL_DELETE -> "Deleted plan"
                SyncManager.TYPE_GOAL_UPDATE -> "Plan change"
                else -> "Workout edit"
            }
    }

    @Volatile
    var onMutationCommitted: ((String) -> Unit)? = null

    // ---------- profile ----------
    val profile: Flow<ProfileEntity?> = profileDao.observe()

    suspend fun profileOnce(): ProfileEntity = profileDao.get() ?: ProfileEntity()

    /** Saves locally immediately; queues an upload when logged in. */
    suspend fun saveProfile(profile: ProfileEntity) {
        if (!queueProfileUpdate(profile)) profileDao.upsert(profile)
        onMutationCommitted?.invoke("save_profile")
    }

    private suspend fun queueProfileUpdate(profile: ProfileEntity? = null): Boolean = db.withTransaction {
        val s = settings?.settingsOnce() ?: return@withTransaction false
        if (!authStore.state.value.loggedIn || !s.uploadPlansEnabled) return@withTransaction false
        val previous = profileOnce()
        val updated = profile ?: previous
        // Room stores only a year. Never turn a full web birthday into January 1
        // on an unrelated edit. Preserve an explicit year edit when coalescing.
        val serializer = com.runflow2.app.data.net.UpdateProfileRequest.serializer()
        val pendingBirthday = syncQueueDao.pendingFor(SyncManager.TYPE_PROFILE_UPDATE, "1")
            .lastOrNull { it.lastAttemptAt == null }?.let {
                runCatching { Api.json.decodeFromString(serializer, it.payloadJson).birthDate }.getOrNull()
            }
        val payload = Api.json.encodeToString(
            serializer,
            updated.toUpdateRequest(
                ftpWatts = s.ftpWatts,
                autoEstimateFtp = s.autoEstimateFtp,
                includeCrossTraining = s.includeCrossTraining,
            ).let { patch ->
                patch.copy(
                    primaryLoadMetric = s.primaryLoadMetric,
                    birthDate = if (updated.birthYear != previous.birthYear) patch.birthDate else pendingBirthday,
                )
            },
        )
        profileDao.upsert(updated.copy(dirty = true))
        syncQueueDao.deleteUnattemptedFor(SyncManager.TYPE_PROFILE_UPDATE, "1")
        syncQueueDao.insert(
            SyncQueueEntity(
                entityType = SyncManager.TYPE_PROFILE_UPDATE,
                localId = "1",
                payloadJson = payload,
            )
        )
        true
    }

    /** Sets the primary load metric and syncs to server if logged in (Decision U1). */
    suspend fun setPrimaryLoadMetric(metric: String) {
        settings?.setPrimaryLoadMetric(metric)
        if (queueProfileUpdate()) onMutationCommitted?.invoke("set_primary_load_metric")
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
        AppLog.i("Body", "auto-refresh: HR zones updated")
    }

    // ---------- activities ----------
    val activities: Flow<List<ActivityEntity>> = activityDao.observeAll()
    fun recentActivities(limit: Int): Flow<List<ActivityEntity>> = activityDao.observeRecent(limit)

    suspend fun activity(id: String): ActivityEntity? = activityDao.byId(id)

    suspend fun recentNonHcActivitiesOnce(limit: Int = 10): List<ActivityEntity> =
        activityDao.recentNonHc(limit.coerceAtLeast(1))

    suspend fun pendingHcAutoExports(sinceMs: Long, limit: Int = 10): List<ActivityEntity> =
        activityDao.pendingHcAutoExports(sinceMs, limit.coerceAtLeast(1))

    /** Health Connect import lookups (dedupe by record id / start-time window). */
    suspend fun activityByHcRecordId(hcRecordId: String): ActivityEntity? =
        activityDao.byHcRecordId(hcRecordId)

    suspend fun activitiesBetweenStart(fromMs: Long, toMs: Long): List<ActivityEntity> =
        activityDao.betweenStart(fromMs, toMs)

    suspend fun dismissFailedWorkoutMove(workoutId: String) = workoutMoves.dismissFailed(workoutId)

    /** The duplicate check and insertion share Room's writer transaction across both workers. */
    suspend fun importActivityIfNew(a: ActivityEntity): Boolean {
        val enriched = if (a.trimp <= 0.0 && a.movingTimeSec > 0 && (a.averageHr != null || a.zoneSeconds.any { it > 0 })) {
            val profile = profileDao.get()
            val isRun = a.type.equals("RUN", ignoreCase = true) || a.type.equals("TRAIL_RUN", ignoreCase = true)
            val computed = computeTrimp(
                movingTimeSec = a.movingTimeSec,
                avgHr = a.averageHr,
                zoneSeconds = a.zoneSeconds,
                distanceKm = a.distanceKm,
                thresholdPaceSecPerKm = profile?.thresholdPaceSecPerKm ?: 300,
                hrMax = profile?.hrMax ?: hrMaxFallback,
                hrRest = profile?.hrRest ?: hrRestFallback,
                isRun = isRun,
            )
            if (computed > 0.0) a.copy(trimp = computed) else a
        } else {
            a
        }
        val saved = db.withTransaction {
            if (enriched.hcRecordId?.let { activityDao.byHcRecordId(it) } != null ||
                enriched.intervalsActivityId?.let { activityDao.byIntervalsActivityId(it) } != null
            ) return@withTransaction false
            val nearby = activityDao.betweenStart(enriched.startDate - ACTIVITY_WINDOW_MS, enriched.startDate + ACTIVITY_WINDOW_MS)
            if (nearby.any { it.matchesRecording(enriched.type, enriched.startDate, enriched.distanceMeters, enriched.movingTimeSec) }) {
                return@withTransaction false
            }
            storeActivity(enriched)
            true
        }
        if (saved) afterActivitySave(enriched)
        return saved
    }

    suspend fun saveActivity(a: ActivityEntity) {
        val normalized = if (
            !a.recordedLocally &&
            !a.isDemo &&
            a.serverId.isNullOrBlank() &&
            a.hcRecordId.isNullOrBlank() &&
            a.intervalsActivityId.isNullOrBlank()
        ) a.copy(recordedLocally = true) else a
        db.withTransaction { storeActivity(normalized) }
        afterActivitySave(normalized)
    }

    /** Recheck the provider snapshot under the same lock as a user edit or upload acknowledgment. */
    suspend fun updateImportedActivity(expected: ActivityEntity, updated: ActivityEntity): Boolean {
        val saved = db.withTransaction {
            if (activityDao.byId(expected.id) != expected) return@withTransaction false
            storeActivity(updated)
            true
        }
        if (saved) afterActivitySave(updated)
        return saved
    }

    private suspend fun storeActivity(a: ActivityEntity) {
        val currentSettings = settings?.settingsOnce()
        val hcAllowed = a.hcRecordId.isNullOrBlank() || currentSettings?.healthMetricsSyncEnabled == true
        if (authStore.state.value.loggedIn && hcAllowed && currentSettings?.mayUploadActivity(a.startDate) == true && a.serverId == null) {
            activityDao.upsert(a.copy(dirty = true, updatedAt = System.currentTimeMillis()))
            queueActivityChange(a)
        } else {
            activityDao.upsert(a)
        }
    }

    private suspend fun queueActivityChange(a: ActivityEntity) {
        val creating = SyncManager.TYPE_ACTIVITY_CREATE
        val updating = SyncManager.TYPE_ACTIVITY_UPDATE
        val claimed = syncQueueDao.pendingFor(creating, a.id).any { it.lastAttemptAt != null }
        syncQueueDao.deleteUnattemptedFor(creating, a.id)
        syncQueueDao.deleteUnattemptedFor(updating, a.id)
        syncQueueDao.insert(if (a.serverId == null && !claimed) a.createMutation() else a.updateMutation())
    }

    private suspend fun afterActivitySave(a: ActivityEntity) {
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
                if (w.id !in pendingIds) w.suggestedActivityId?.let { claimedActivityIds.add(it) }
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
        var entityToSave = activity.copy(recordedLocally = true)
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

    suspend fun markActivityHcExported(activityId: String, hcRecordId: String) {
        activityDao.setHcExportedRecordId(activityId, hcRecordId)
    }

    suspend fun markActivityStravaUploaded(activityId: String, stravaId: String) {
        activityDao.setStravaId(activityId, stravaId)
    }

    suspend fun deleteActivity(id: String) {
        db.withTransaction {
            val a = activityDao.byId(id) ?: return@withTransaction
            val claimed = syncQueueDao.pendingFor(SyncManager.TYPE_ACTIVITY_CREATE, id)
                .firstOrNull { it.lastAttemptAt != null && it.idempotencyKey != null }
            // Never leave a deleted recording queued for a later consent grant.
            syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_CREATE, id)
            syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_UPDATE, id)
            syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_STRAVA_UPLOAD, id)
            val canDelete = authStore.state.value.loggedIn
            if ((a.serverId != null && canDelete) || claimed != null) {
                syncQueueDao.deletePendingFor(SyncManager.TYPE_ACTIVITY_DELETE, id)
                syncQueueDao.insert(SyncQueueEntity(
                    entityType = SyncManager.TYPE_ACTIVITY_DELETE,
                    localId = id,
                    payloadJson = buildJsonObject {
                        a.serverId?.let { put("activityId", it) }
                        put("startDate", a.startDate)
                    }.toString(),
                    idempotencyKey = claimed?.idempotencyKey,
                ))
            }
            workoutDao.clearActivityReferences(id)
            a.serverId?.let { workoutDao.clearActivityReferences(it) }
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
        db.withTransaction {
            val a = activityDao.byId(id) ?: return@withTransaction
            val name = newName.trim().take(200).ifEmpty { a.name }
            val resolvedType = newType?.takeIf { it.isNotBlank() } ?: a.type
            val resolvedTraining = newTrainingType?.takeIf { it.isNotBlank() } ?: a.trainingType
            if (name == a.name && resolvedType == a.type && resolvedTraining == a.trainingType) return@withTransaction
            val updated = a.copy(
                name = name,
                type = resolvedType,
                trainingType = resolvedTraining,
                updatedAt = System.currentTimeMillis(),
            )
            val hasCreate = syncQueueDao.pendingFor(SyncManager.TYPE_ACTIVITY_CREATE, id).isNotEmpty()
            if (hasCreate || (authStore.state.value.loggedIn && settings?.settingsOnce()?.uploadActivitiesEnabled == true && a.serverId != null)) {
                activityDao.upsert(updated.copy(dirty = true))
                queueActivityChange(updated)
            } else {
                activityDao.upsert(updated)
            }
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
            val live = workoutDao.forGoal(goalId)
            if (live.any { workoutMoves.hasActiveEdit(it.id) }) return@withTransaction null
            val liveById = live.associateBy { it.id }
            val plan = restoreDiff(live, snap)
            // rows changed since the snapshot: put their snapshot state back
            for (s in plan.updates) {
                // goalId is forced: a snapshot taken before a plan upload still
                // carries the old local goal id inside its workout entries.
                val entity = s.toEntity().copy(goalId = goalId)
                if (synced) {
                    queueWorkoutUpdate(entity, liveById[entity.id])
                } else {
                    workoutDao.upsert(entity.copy(revision = nextRevision(liveById[entity.id]?.revision)))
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
                        queueWorkoutUpdate(s.toEntity().copy(goalId = goalId), previous = null)
                    } else {
                        workoutDao.upsert(s.toEntity())
                    }
                }
            }
            // rows created since the snapshot: remove them again (same
            // outbox conventions as deleteWorkout)
            for (w in plan.removals) {
                if (synced) queueWorkoutRemoval(w)
                workoutDao.delete(w.id)
            }
            // consume the snapshot so the next undo goes one step further back
            planSnapshotDao.delete(snapshot.id)
            Triple(plan.updates.size, plan.reinstates.size, plan.removals.size)
        } ?: return false
        if (goal?.isLocalOnly == true) settings?.clearRejectedLocalGoalId(goalId)
        AppLog.i("Plan", "undo on goal $goalId: ${stats.first} update(s), ${stats.second} reinstated, ${stats.third} removed")
        onMutationCommitted?.invoke("undo_last_edit")
        return true
    }

    /**
     * Persists a workout edit. For plans that sync with the server, the edit
     * is flagged dirty and a PATCH is queued in the outbox. Local-only plans write
     * straight to Room as before. A stored adaptation the edit drops (see
     * [clearsAdaptationType]) is cleared on the server as well.
     */
    private suspend fun persistWorkoutEdit(
        w: WorkoutEntity,
        linkedServerActivityId: String? = null,
        changeSchedule: Boolean = false,
    ) {
        db.withTransaction {
            val current = workoutDao.byId(w.id) ?: return@withTransaction
            val goal = goalDao.byId(current.goalId)
            val hasActiveMove = workoutMoves.hasActiveEdit(w.id)
            if (changeSchedule && hasActiveMove) return@withTransaction
            val edit = if (changeSchedule) {
                w.copy(
                    scheduledDateLocal = Format.localDate(w.scheduledDate).toString(),
                    scheduledDateSource = "local",
                    revision = current.revision,
                )
            } else {
                w.copy(
                    scheduledDate = current.scheduledDate,
                    scheduledDateLocal = current.scheduledDateLocal,
                    scheduledDateSource = current.scheduledDateSource,
                    revision = current.revision,
                )
            }
            if (goal?.isLocalOnly == true) {
                val revision = nextRevision(current.revision) ?: return@withTransaction
                val planRevision = nextRevision(goal.planRevision) ?: return@withTransaction
                workoutDao.upsert(edit.copy(revision = revision))
                goalDao.upsert(goal.copy(planRevision = planRevision))
            } else if (goal == null || !authStore.state.value.loggedIn) {
                workoutDao.upsert(edit)
            } else {
                val linkedId = linkedServerActivityId ?: edit.activityId?.let { actId ->
                    activityDao.byId(actId)?.serverId ?: actId
                }
                queueWorkoutUpdate(edit, current, linkedId, includeSchedule = changeSchedule)
            }
        }
        settings?.clearRejectedLocalGoalId(w.goalId)
        onMutationCommitted?.invoke("workout_edit")
    }

    /**
     * Saves the legacy payload without rewriting earlier requests of unknown
     * base. Runs inside the transaction that persists the edit.
     *
     * The request is an unlink whenever it carries no activity (its wire body
     * then says `linkedActivityId: null`). An unlink supersedes the
     * never-attempted update rows of the same workout, in this transaction: a
     * queued link to an activity the user has not consented to upload can never
     * leave the device, and every later edit of that workout would otherwise
     * wait behind it. What only those rows knew travels on — an adaptation
     * clear with no server acknowledgment, and a schedule change. A row that
     * already reached the server stays: its outcome must settle before the
     * unlink is applied.
     */
    private suspend fun queueWorkoutUpdate(
        workout: WorkoutEntity,
        previous: WorkoutEntity?,
        linkedActivityId: String? = workout.activityId,
        includeSchedule: Boolean = true,
    ) {
        val serializer = com.runflow2.app.data.net.PatchWorkoutRequest.serializer()
        val pending = syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_UPDATE, workout.id).map { row ->
            row to runCatching { Api.json.decodeFromString(serializer, row.payloadJson) }.getOrNull()
        }
        // A later edit must carry a clear that still has no server acknowledgment.
        val clear = clearsAdaptationType(previous, workout) || (workout.adaptationType == null &&
            pending.any { it.second?.clearAdaptationType == true })
        val canCoalesce = linkedActivityId == null || (
            syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_CREATE, workout.id).isEmpty() &&
                !workoutMoves.hasActiveEdit(workout.id)
            )
        val superseded = if (canCoalesce) pending.filter { it.first.lastAttemptAt == null } else emptyList()
        // A pending Move owns the schedule; that day is not a legacy PATCH's to send.
        val carriesSchedule = superseded.any { it.second?.scheduledDate != null } &&
            !workoutMoves.hasActiveEdit(workout.id)
        val request = workout.toPatchRequest(linkedActivityId, clearAdaptationType = clear).let {
            if (includeSchedule || carriesSchedule) it else it.copy(scheduledDate = null)
        }
        val goal = goalDao.byId(workout.goalId)
        val base = superseded.minByOrNull { it.first.id }?.first
        val revision = previous?.revision ?: workout.revision
        val behindMove = workoutMoves.hasActiveEdit(workout.id) || superseded.any { it.second?.editedFields != null }
        val mask = if (behindMove && previous != null) {
            val before = previous.toPatchRequest().toWireBody()
            val after = workout.toPatchRequest(clearAdaptationType = clear).toWireBody()
            val changed = (before.keys + after.keys).filterTo(mutableSetOf()) { it != "scheduledDate" && before[it] != after[it] }
            superseded.forEach { changed.addAll(it.second?.editedFields.orEmpty()) }
            if (changed.isEmpty()) return
            changed
        } else null
        val revisioned = goal?.requireWorkoutRevisions == true || goal?.revisionedMoveAvailable == true ||
            base?.expectedPlanRevision != null
        workoutDao.upsert(workout.copy(dirty = true, revision = revision))
        if (superseded.isNotEmpty()) {
            syncQueueDao.deleteUnattemptedFor(SyncManager.TYPE_WORKOUT_UPDATE, workout.id)
            if (linkedActivityId == null && previous?.activityId != null) {
                AppLog.i("Plan", "unlink replaces ${superseded.size} unsent workout edit(s) for ${workout.id}")
            } else {
                AppLog.i("Plan", "replaced ${superseded.size} unsent workout edit(s) for ${workout.id}")
            }
        }
        syncQueueDao.insert(
            SyncQueueEntity(
                entityType = SyncManager.TYPE_WORKOUT_UPDATE,
                localId = workout.id,
                payloadJson = Api.json.encodeToString(serializer, request.copy(editedFields = mask)),
                expectedPlanRevision = if (revisioned) base?.expectedPlanRevision ?: goal?.planRevision else null,
                expectedWorkoutRevision = if (revisioned) base?.expectedWorkoutRevision ?: revision else null,
                idempotencyKey = "workout-edit-${java.util.UUID.randomUUID()}",
            )
        )
    }

    internal suspend fun snapshotGoalForBatch(goalId: String) {
        snapshotGoal(goalId)
    }

    suspend fun saveWorkout(
        w: WorkoutEntity,
        changeSchedule: Boolean = false,
        takeSnapshot: Boolean = true,
    ) {
        if (takeSnapshot) snapshotGoal(w.goalId)
        persistWorkoutEdit(w, changeSchedule = changeSchedule)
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
    suspend fun applyWorkoutAdaptation(
        workoutId: String,
        mode: AdaptationMode,
        recommendedDate: LocalDate? = null,
        today: LocalDate = LocalDate.now(),
    ): Boolean = db.withTransaction {
        val w = workoutDao.byId(workoutId) ?: return@withTransaction false
        if (mode == AdaptationMode.RESCHEDULE) {
            if (recommendedDate == null || w.scheduledDay() != today || w.isCompleted ||
                workoutMoves.hasActiveEdit(w.id) ||
                SmartScheduler.findSmartRescheduleDay(w, workoutDao.forGoal(w.goalId), today) != recommendedDate
            ) return@withTransaction false
        }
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
            AdaptationMode.SWAP_TO_EASY -> {
                val newDistance = w.targetDistanceKm?.let { (it * 0.75 * 10).roundToInt() / 10.0 }
                val newDuration = w.targetDurationSec?.let { (it * 0.75).roundToInt() }
                val updatedDesc = if (w.description.startsWith("[Swapped to Easy]")) w.description else "[Swapped to Easy] ${w.description}"
                val adapted = w.copy(
                    workoutType = "EASY",
                    webWorkoutType = w.webWorkoutType?.let { "EASY" },
                    targetDistanceKm = newDistance,
                    targetDurationSec = newDuration,
                    description = updatedDesc,
                    // Server API restricts adaptationType enum to REDUCE | RESCHEDULE.
                    adaptationType = "REDUCE",
                )
                persistWorkoutEdit(adapted)
            }
            AdaptationMode.RESCHEDULE -> {
                val newDate = Format.epochMillis(requireNotNull(recommendedDate))
                val updatedDesc = if (w.description.startsWith("[Rescheduled]")) w.description else "[Rescheduled] ${w.description}"
                val adapted = w.copy(
                    scheduledDate = newDate,
                    description = updatedDesc,
                    adaptationType = "RESCHEDULE",
                )
                persistWorkoutEdit(adapted, changeSchedule = true)
                return@withTransaction workoutDao.byId(w.id)?.scheduledDay() == recommendedDate
            }
        }
        true
    }

    /**
     * Matches pending workouts across the last 30 days through next 7 days against
     * activities, setting suggestedActivityId when diffRatio <= 0.60. Never marks completed.
     */
    suspend fun matchWorkoutsWithActivities(): Int {
        val now = System.currentTimeMillis()
        val windowStart = now - 30 * 86_400_000L
        val windowEnd = now + 7 * 86_400_000L
        val pending = workoutDao.pendingBetween(windowStart, windowEnd)
        if (pending.isEmpty()) return 0
        val activities = activityDao.betweenStart(windowStart - 86_400_000L, windowEnd + 86_400_000L)
        val pendingIds = pending.mapTo(mutableSetOf()) { it.id }

        val activeGoal = goalDao.observeActive().first()
        val allGoalWorkouts = if (activeGoal != null) workoutDao.forGoal(activeGoal.id) else emptyList()
        val claimedActivityIds = mutableSetOf<String>()
        for (w in allGoalWorkouts) {
            w.activityId?.let { claimedActivityIds.add(it) }
            if (w.id !in pendingIds) w.suggestedActivityId?.let { claimedActivityIds.add(it) }
        }
        val actsById = activities.associateBy { it.id }
        val actsByServerId = activities.filter { it.serverId != null }.associateBy { it.serverId!! }
        for (id in claimedActivityIds.toList()) {
            actsById[id]?.serverId?.let { claimedActivityIds.add(it) }
            actsByServerId[id]?.let { claimedActivityIds.add(it.id) }
        }

        val updated = WorkoutMatcher.matchWorkouts(pending, activities, claimedActivityIds)
        var pairedCount = 0
        db.withTransaction {
            for (w in updated) {
                val current = workoutDao.byId(w.id) ?: continue
                if (current == pending.firstOrNull { it.id == w.id }) {
                    workoutDao.upsert(w)
                    pairedCount++
                }
            }
        }
        return pairedCount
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
        targetDurationSec: Int? = null,
        takeSnapshot: Boolean = true,
    ): String {
        if (takeSnapshot) snapshotGoal(goalId)
        val goal = goalDao.byId(goalId)
        val id = UUID.randomUUID().toString()
        val entity = WorkoutEntity(
            id = id,
            goalId = goalId,
            scheduledDate = Format.epochMillis(date),
            scheduledDateLocal = date.toString(),
            scheduledDateSource = "local",
            workoutType = workoutType.name,
            phase = phase.name,
            description = name?.takeIf { it.isNotBlank() } ?: workoutType.label,
            targetDistanceKm = distanceKm,
            targetPaceSecPerKm = paceSecPerKm,
            targetDurationSec = targetDurationSec,
            customName = name?.takeIf { it.isNotBlank() },
            structuredStepsJson = structuredStepsJson,
        )
        if (goal == null || goal.isLocalOnly || !authStore.state.value.loggedIn) {
            workoutDao.upsert(entity)
            if (goal?.isLocalOnly == true) settings?.clearRejectedLocalGoalId(goalId)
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
     * local row (the next pull confirms). Cancel unsent creates and retain
     * attempted creates so sync can delete a workout whose response was lost.
     */
    suspend fun deleteWorkout(id: String, takeSnapshot: Boolean = true) {
        var removedGoalId: String? = null
        val removed = db.withTransaction {
            val w = workoutDao.byId(id) ?: return@withTransaction false
            if (workoutMoves.hasActiveEdit(id)) return@withTransaction false
            if (takeSnapshot) snapshotGoal(w.goalId)
            val goal = goalDao.byId(w.goalId)
            if (goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn) queueWorkoutRemoval(w)
            workoutDao.delete(id)
            removedGoalId = w.goalId
            true
        }
        if (removed) {
            removedGoalId?.let { settings?.clearRejectedLocalGoalId(it) }
            onMutationCommitted?.invoke("delete_workout")
        }
    }

    /** Called inside the same transaction that removes the local workout. */
    private suspend fun queueWorkoutRemoval(w: WorkoutEntity) {
        val pendingCreate = syncQueueDao.pendingFor(SyncManager.TYPE_WORKOUT_CREATE, w.id)
        syncQueueDao.deleteUnattemptedFor(SyncManager.TYPE_WORKOUT_UPDATE, w.id)
        pendingCreate.filter { it.lastAttemptAt == null }.forEach { syncQueueDao.markCompleted(it.id) }
        if (pendingCreate.isEmpty() || pendingCreate.any { it.lastAttemptAt != null }) {
            syncQueueDao.deletePendingFor(SyncManager.TYPE_WORKOUT_DELETE, w.id)
            syncQueueDao.insert(
                SyncQueueEntity(
                    entityType = SyncManager.TYPE_WORKOUT_DELETE,
                    localId = w.id,
                    payloadJson = Api.json.encodeToString(
                        com.runflow2.app.data.net.WorkoutDeletePayload.serializer(),
                        com.runflow2.app.data.net.WorkoutDeletePayload(goalId = w.goalId),
                    ),
                )
            )
        }
    }

    suspend fun shiftWorkoutDate(id: String, days: Int) {
        val w = workoutDao.byId(id) ?: return
        snapshotGoal(w.goalId)
        val date = w.scheduledDay().plusDays(days.toLong())
        persistWorkoutEdit(w.copy(scheduledDate = Format.epochMillis(date)), changeSchedule = true)
    }

    suspend fun deleteGoalWithWorkouts(id: String) {
        val deleted = db.withTransaction {
            val goal = goalDao.byId(id)
            if (workoutDao.forGoal(id).any { workoutMoves.hasActiveEdit(it.id) }) return@withTransaction false
            if (goal != null && !goal.isLocalOnly && authStore.state.value.loggedIn) {
                syncQueueDao.deleteUnattemptedFor(SyncManager.TYPE_GOAL_UPDATE, id)
                syncQueueDao.deletePendingFor(SyncManager.TYPE_GOAL_DELETE, id)
                syncQueueDao.insert(
                    SyncQueueEntity(
                        entityType = SyncManager.TYPE_GOAL_DELETE,
                        localId = id,
                        payloadJson = "{}",
                    )
                )
            }
            workoutDao.deleteForGoal(id)
            goalDao.delete(id)
            planSnapshotDao.deleteAllForGoal(id)
            true
        }
        if (deleted) {
            settings?.clearRejectedLocalGoalId(id)
            onMutationCommitted?.invoke("delete_goal")
        }
    }

    suspend fun completeGoal(id: String) {
        db.withTransaction {
            val goal = goalDao.byId(id) ?: return@withTransaction
            if (!goal.isLocalOnly && authStore.state.value.loggedIn) {
                goalDao.upsert(goal.copy(isActive = false, completedAt = System.currentTimeMillis(), dirty = true))
                val pending = syncQueueDao.pendingFor(SyncManager.TYPE_GOAL_UPDATE, id)
                val unsent = pending.filter { it.lastAttemptAt == null }.sortedBy { it.id }
                val serializer = com.runflow2.app.data.net.UpdateGoalRequest.serializer()
                var change = com.runflow2.app.data.net.UpdateGoalRequest(isActive = false)
                for (row in unsent) {
                    val prior = runCatching { Api.json.decodeFromString(serializer, row.payloadJson) }.getOrNull() ?: continue
                    change = change.copy(name = prior.name ?: change.name, targetTime = prior.targetTime ?: change.targetTime)
                    syncQueueDao.markCompleted(row.id)
                }
                syncQueueDao.insert(SyncQueueEntity(
                    entityType = SyncManager.TYPE_GOAL_UPDATE,
                    localId = id,
                    payloadJson = Api.json.encodeToString(serializer, change),
                ))
            } else {
                goalDao.complete(id, System.currentTimeMillis())
            }
        }
        settings?.clearRejectedLocalGoalId(id)
        onMutationCommitted?.invoke("complete_goal")
    }

    /** Never generate a second plan after an ambiguous POST (e.g. lost response). */
    suspend fun createPlan(spec: PlanSpec): String {
        val policy = settings?.settingsOnce()
        if (!authStore.state.value.loggedIn || policy?.connectionEnabled != true ||
            !policy.uploadPlansEnabled || policy.serverUrl.isBlank()
        ) return createPlanOffline(spec)

        network.awaitReady()
        return createPlanViaServer(spec)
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
        val startMonday = PlanMath.startMonday(spec)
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
            planStartDate = Format.epochMillis(startMonday, LocalTime.MIDNIGHT),
            isLocalOnly = true,
            // The calendar days themselves, next to the legacy millis. A day
            // read back from millis depends on the zone the device is in at
            // that moment; these do not (the workouts below carry theirs too).
            raceDateLocal = spec.raceDate.toString(),
            raceDateSource = "local",
            planStartDateLocal = startMonday.toString(),
            planStartDateSource = "local",
        )
        val generated = WebPlanEngine.generateTrainingPlan(WebPlanEngine.configFromSpec(spec))
        require(generated.isNotEmpty()) { "Plan generation produced no workouts" }
        require(generated.all { w ->
            w.totalDistance.isFinite() && w.totalDistance >= 0 &&
                (w.targetDuration == null || (w.targetDuration.isFinite() && w.targetDuration >= 0)) &&
                (w.targetPace == null || (w.targetPace.isFinite() && w.targetPace >= 0))
        }) { "Plan generation produced invalid targets" }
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
                scheduledDateLocal = w.date.toString(),
                scheduledDateSource = "local",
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
        db.withTransaction {
            goalDao.observeAll().first().filter { it.isActive }.forEach {
                goalDao.upsert(it.copy(isActive = false))
            }
            goalDao.upsert(goal)
            workoutDao.upsertAll(workouts)
        }
        goalId
    }

    /** Serializes the ported generator's steps in the canonical v2 JSON shape. */
    private val structuredJson = Json(Api.json) { encodeDefaults = true }

    private fun structuredStepsJson(plan: StructuredWorkoutV2): String {
        return structuredJson.encodeToString(StructuredWorkoutV2.serializer(), plan)
    }

    private suspend fun createPlanViaServer(spec: PlanSpec): String = withContext(Dispatchers.IO) {
        val generation = network.connectionGeneration()
        val api = network.api()
        var dto = try {
            api.createPlan(spec.toCreatePlanRequest()).goal
        } catch (error: IOException) {
            when (error) {
                is java.net.UnknownHostException, is java.net.ConnectException, is java.net.NoRouteToHostException ->
                    return@withContext createPlanOffline(spec)
                else -> throw error
            }
        }
        if (dto.workouts.isNullOrEmpty() || !dto.hasCompleteWorkoutList) {
            // Defensive: some deployments answer without embedded workouts.
            dto = api.plans().goals.firstOrNull { it.id == dto.id } ?: dto
        }
        val (goal, workouts) = dto.toEntities() ?: error("server returned an unusable plan")
        check(dto.hasCompleteWorkoutList && workouts.isNotEmpty() && workouts.size == dto.workouts.orEmpty().size) { "Incomplete generated plan" }
        network.withConnectionFence(generation) { db.withTransaction {
            goalDao.observeAll().first()
                .filter { it.isActive && it.id != goal.id }
                .forEach { goalDao.upsert(it.copy(isActive = false)) }
            workoutDao.deleteForGoal(goal.id)
            goalDao.upsert(goal)
            workoutDao.upsertAll(workouts)
        } }
        AppLog.i("Plan", "plan '${goal.name}' created via web engine (${workouts.size} workouts)")
        goal.id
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
        val generation = network.connectionGeneration()
        val policy = settings?.settingsOnce() ?: return@withContext UploadResult.Skipped
        val (goal, workouts) = db.withTransaction {
            val current = goalDao.byId(goalId) ?: return@withTransaction null
            current to workoutDao.forGoal(goalId)
        } ?: return@withContext UploadResult.Skipped
        if (!policy.mayUploadLocalPlan(goal.createdAt)) return@withContext UploadResult.Skipped
        if (!goal.isLocalOnly) return@withContext UploadResult.Skipped
        if (goalId in policy.rejectedLocalGoalIds) return@withContext UploadResult.Skipped
        if (workouts.isEmpty()) return@withContext UploadResult.Skipped // server rejects empty plans
        // Rows written before canonical days existed still travel as the
        // device-zone reading of their legacy millis. Say so instead of
        // letting a shifted day pass for a confirmed one.
        val unverifiedDates = workouts.count { !it.hasVerifiedDate }
        if (unverifiedDates > 0) {
            AppLog.w("Plan", "plan $goalId upload derives $unverifiedDates unconfirmed legacy workout date(s)" +
                " in the current time zone; confirm them on this device")
        }

        val request = goal.toImportPlanRequest(workouts.mapIndexed { i, w -> w.toImportWorkoutRequest(i) })
        val uploadedDates = request.workouts.associate { it.localId to it.scheduledDate }

        val response = try {
            network.api().importPlan(request, planImportIdempotencyKey(goal.id, request))
        } catch (e: IOException) {
            AppLog.w("Plan", "plan upload offline (${e.message ?: "io error"}) — stays local, retried next sync", e)
            return@withContext UploadResult.Retryable
        } catch (e: HttpException) {
            if (e.code() == 401 || e.code() == 429) throw e
            if (e.code() in 400..499 && e.code() != 408 && e.code() != 429) {
                // Permanent rejection (e.g. 400/422, excluding auth 403): persist the
                // rejected goalId so subsequent sync cycles stop retrying until the
                // user edits the plan or re-authenticates.
                if (e.code() != 403) {
                    settings?.addRejectedLocalGoalId(goalId)
                    if (goalDao.byId(goalId) != goal || workoutDao.forGoal(goalId) != workouts) {
                        settings?.clearRejectedLocalGoalId(goalId)
                    }
                }
                AppLog.e("Plan", "plan upload rejected: HTTP ${e.code()}", e)
                return@withContext UploadResult.Rejected(e.code())
            }
            AppLog.w("Plan", "plan upload failed: HTTP ${e.code()} — retried next sync", e)
            return@withContext UploadResult.Retryable
        }

        // Only rows added AFTER the request may lack a mapping. Retry an
        // incomplete receipt with the same key before replacing any local IDs.
        if (!response.covers(uploadedDates.keys)) return@withContext UploadResult.Retryable

        // Pending outbox items that reference the local ids: workout-scoped
        // items (localId = workout id) and goal-scoped ones (localId = goal
        // id). They are re-pointed onto the server ids inside the remap.

        var uploadedCount = 0
        network.withConnectionFence(generation) { db.withTransaction {
            // Re-read inside the transaction: edits, completions, creations or
            // deletions that happened during the upload round-trip must
            // survive the id remap (the request above used the pre-read
            // snapshot; the remap below uses the live rows).
            val liveGoal = goalDao.byId(goal.id)
            if (liveGoal == null) {
                // A simultaneous replay may already have remapped this exact import.
                if (goalDao.byId(response.goalId) != null) return@withTransaction
                syncQueueDao.insert(SyncQueueEntity(entityType = SyncManager.TYPE_GOAL_DELETE,
                    localId = response.goalId, payloadJson = "{}"))
                return@withTransaction
            }
            if (!liveGoal.isLocalOnly) return@withTransaction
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
                goal = liveGoal,
                uploadedGoal = goal,
                uploadedWorkouts = workouts.associateBy { it.id },
                workouts = fresh,
                serverGoalId = response.goalId,
                idMap = response.idMap,
                workoutQueueItems = workoutQueueItems,
                goalQueueItems = goalQueueItems,
                uploadedDates = uploadedDates,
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
        } }
        settings?.clearRejectedLocalGoalId(goalId)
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

    suspend fun importDailyHealthMetrics(day: LocalDate, rhr: Double?, hrv: Double?, sleep: HcSleepAggregate?): Boolean =
        db.withTransaction {
            val current = dailyEntryDao.byDate(day.toString())
            val merged = HealthConnectMapping.mergeIntoEntry(current, day, rhr, hrv, sleep)
            if (merged == current) return@withTransaction false
            dailyEntryDao.upsert(merged.copy(score = null, state = null, confidence = null, componentScoresJson = null))
            true
        }

    suspend fun activityByIntervalsId(id: String): ActivityEntity? = activityDao.byIntervalsActivityId(id)

    suspend fun importDailyIntervalsWellness(
        day: LocalDate,
        rhrBpm: Double?,
        hrvMs: Double?,
        sleepSecs: Double?,
    ): Boolean = db.withTransaction {
        val current = dailyEntryDao.byDate(day.toString())
        val merged = com.runflow2.app.data.intervals.IntervalsMapping.mergeWellnessIntoEntry(
            existing = current,
            day = day,
            rhrBpm = rhrBpm,
            hrvMs = hrvMs,
            sleepSecs = sleepSecs,
        ) ?: return@withTransaction false
        if (merged == current) return@withTransaction false
        dailyEntryDao.upsert(merged.copy(score = null, state = null, confidence = null, componentScoresJson = null))
        true
    }

    /** Proxy pushes read the server copy by ID. Do not send an older prescription. */
    internal suspend fun requireSyncedIntervalsWorkout(workout: WorkoutEntity) = db.withTransaction {
        val goal = goalDao.byId(workout.goalId)
        check(goal?.isLocalOnly == false && !workout.dirty && workoutDao.byId(workout.id) == workout &&
            !workoutMoves.hasActiveEdit(workout.id)) {
            "Sync this workout with RunFlow before pushing it to Intervals.icu."
        }
    }

    internal suspend fun requireSyncedIntervalsSchedule() = db.withTransaction {
        val goal = goalDao.observeActive().first()
        check(goal != null && !goal.isLocalOnly && !syncQueueDao.hasPendingPlanChanges()) {
            "Sync your plan with RunFlow before pushing upcoming workouts to Intervals.icu."
        }
        goal
    }

    suspend fun upcomingWorkoutsForActiveGoal(daysAhead: Int): List<WorkoutEntity> {
        val activeGoal = goalDao.observeActive().first() ?: return emptyList()
        val today = LocalDate.now()
        val end = today.plusDays((daysAhead - 1).coerceAtLeast(0).toLong())
        val all = workoutDao.forGoal(activeGoal.id)
        return all.filter { w ->
            if (w.isCompleted) return@filter false
            if (w.workoutType.equals("REST", ignoreCase = true)) return@filter false
            val day = w.scheduledDateLocal?.takeIf { it.length >= 10 }?.substring(0, 10)
                ?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
                ?: Format.localDate(w.scheduledDate)
            !day.isBefore(today) && !day.isAfter(end)
        }.sortedBy { it.scheduledDate }
    }

    internal val readinessConflicts: Flow<List<DailyEntryEntity>> = if (settings == null) {
        kotlinx.coroutines.flow.flowOf(emptyList())
    } else {
        combine(dailyEntryDao.observeReadinessEdits(), settings.settings, authStore.state) { rows, policy, auth ->
            val userId = auth.userId?.takeIf { it.isNotBlank() }
            if (!policy.connectionEnabled || !policy.healthMetricsSyncEnabled || policy.serverUrl.isBlank() || userId == null) {
                emptyList()
            } else {
                val key = WorkspaceKey.Account(policy.serverUrl, userId).storageKey
                rows.filter { it.readinessSyncState()?.let { state -> state.scope == key && state.conflict } == true }
            }
        }
    }

    internal suspend fun resolveReadinessConflict(expected: DailyEntryEntity, choice: ReadinessChoice) {
        val scope = expected.readinessSyncState()?.takeIf { it.conflict } ?: return
        val policy = settings?.settingsOnce() ?: return
        val userId = authStore.state.value.userId ?: return
        if (!policy.connectionEnabled || !policy.healthMetricsSyncEnabled || policy.serverUrl.isBlank() ||
            WorkspaceKey.Account(policy.serverUrl, userId).storageKey != scope.scope) return
        val applied = db.withTransaction {
            val current = dailyEntryDao.byDate(expected.date) ?: return@withTransaction false
            if (current != expected) return@withTransaction false
            val resolved = reconcileReadiness(scope.scope, current, scope.conflicting, choice)
                ?: return@withTransaction false
            dailyEntryDao.upsert(resolved)
            true
        }
        if (applied) onMutationCommitted?.invoke("resolve_readiness")
    }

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
        return db.withTransaction {
            val current = dailyEntryDao.byDate(existing.date)
            if (current != existing) return@withTransaction current
            dailyEntryDao.upsert(next)
            next
        }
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
                db.withTransaction {
                    if (dailyEntryDao.byDate(entry.date) == entry) dailyEntryDao.upsert(updated.copy(dirty = true))
                }
            }
        }
    }

    /**
     * Persists a manual daily-entry edit: stamps ownership (manuallyEdited,
     * dirty, updatedAt = now — the merge rules of both the Health Connect
     * import and the server pull defer to user-owned rows), then recomputes
     * the score cache so the caller always sees a consistent row.
     */
    suspend fun saveManualDailyEntry(entry: DailyEntryEntity, formBase: DailyEntryEntity?): DailyEntryEntity {
        val load = dailyLoadSeries()
        val withCache = db.withTransaction {
            val current = dailyEntryDao.byDate(entry.date)
            val rebased = entry.rebaseManualEdit(formBase, current)
            if (rebased == current) return@withTransaction rebased
            val stamped = rebased.copy(
                manuallyEdited = true,
                dirty = true,
                updatedAt = System.currentTimeMillis(),
            )
            readinessCacheFor(stamped, LocalDate.parse(entry.date), load).also { dailyEntryDao.upsert(it) }
        }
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

    /** Updates local cycling settings and syncs FTP/auto-estimate to the user profile on server. */
    suspend fun updateCyclingFtp(watts: Int, autoEstimate: Boolean) {
        settings?.setCyclingFtpSettings(watts, autoEstimate)
        if (queueProfileUpdate()) onMutationCommitted?.invoke("update_cycling_ftp")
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
            AppLog.i("Analytics", "server metrics cached at=$computedAt")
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

/**
 * Stable key for one plan import. The same plan serialized twice yields the
 * same key, so a retry after a lost response replays the server's first
 * answer instead of importing a second copy.
 *
 * The serialized request is part of the key on purpose. The server binds a
 * key to a single payload and answers a reused key with a different body as a
 * 422, so a key derived from the goal alone would strand a plan that was
 * edited between two attempts. An edited plan gets a fresh key here and still
 * deduplicates through the server's own local-id digest. The result fits the
 * server's `^[a-zA-Z0-9._:-]{1,128}$` contract.
 */
internal fun planImportIdempotencyKey(goalId: String, request: ImportPlanRequest): String =
    "plan-import-" + MessageDigest.getInstance("SHA-256")
        .digest((goalId + "\u0000" + Api.json.encodeToString(ImportPlanRequest.serializer(), request)).toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
