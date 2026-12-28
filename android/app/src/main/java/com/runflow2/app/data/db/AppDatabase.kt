package com.runflow2.app.data.db

import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RoomDatabase
import androidx.room.Upsert
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.runflow2.app.domain.model.ActivityType
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.WorkoutType
import kotlinx.coroutines.flow.Flow

@Entity(
    tableName = "activities",
    indices = [Index("serverId"), Index("hcRecordId"), Index("intervalsActivityId"), Index("startDate")],
)
data class ActivityEntity(
    @PrimaryKey val id: String,
    val name: String,
    val type: String,
    val startDate: Long, // epoch millis
    val distanceMeters: Double,
    val movingTimeSec: Int,
    val averageHr: Double?,
    val maxHr: Int?,
    val averageCadence: Double?,
    val totalElevation: Double,
    val calories: Int?,
    val trimp: Double,
    val trainingType: String?, // WorkoutType label of the session
    val hrZone1Sec: Int = 0,
    val hrZone2Sec: Int = 0,
    val hrZone3Sec: Int = 0,
    val hrZone4Sec: Int = 0,
    val hrZone5Sec: Int = 0,
    val hrZone6Sec: Int = 0,
    val hrZone7Sec: Int = 0,
    val estimatedVdot: Double?,
    val routeJson: String?, // [[lat,lng],...]
    val lapsJson: String?, // [{km,durSec,paceSecPerKm}]
    // Activity streams JSON (server shape: {time, altitude, heartrate, cadence,
    // velocity_smooth}) for the analysis charts. Cached from GET /activities/{id}
    // or synthesized at recording time; the list endpoint never carries it.
    // ---- v4 ----
    val streamsJson: String? = null,
    val notes: String? = null,
    // ---- sync metadata (v2). defaultValue mirrors the ALTER TABLE used in
    // MIGRATION_1_2 so Room's post-migration schema validation passes. ----
    val serverId: String? = null,
    @ColumnInfo(defaultValue = "0") val updatedAt: Long = 0,
    @ColumnInfo(defaultValue = "0") val dirty: Boolean = false,
    @ColumnInfo(defaultValue = "1") val isDemo: Boolean = false,
    // ---- Health Connect (v9): record id of the imported ExerciseSession,
    // the dedupe key so re-imports never duplicate a run. ----
    val hcRecordId: String? = null,
    val hcSourceSnapshotJson: String? = null,
    // ---- Health Connect export (v22): record id returned when RunFlow pushes
    // a phone-recorded/manual workout to Health Connect (e.g. for Strava sync). ----
    val hcExportedRecordId: String? = null,
    // ---- Local origin & Strava sync (v23): keeps phone-recorded activities
    // eligible for Health Connect export even after serverId is assigned, and
    // tracks Strava upload/sync status locally. ----
    @ColumnInfo(defaultValue = "0") val recordedLocally: Boolean = false,
    val stravaId: String? = null,
    // ---- Intervals.icu (v21): external activity id for direct standalone dedupe ----
    val intervalsActivityId: String? = null,
    // ---- v13: cycling power metrics ----
    val averageWatts: Double? = null,
    val weightedAverageWatts: Double? = null,
    val maxWatts: Double? = null,
    @ColumnInfo(defaultValue = "0") val deviceWatts: Boolean = false,
    val npWatts: Double? = null,
    val intensityFactor: Double? = null,
    val variabilityIndex: Double? = null,
    val bikeTss: Double? = null,
    val efficiencyFactor: Double? = null,
    val aerobicDecoupling: Double? = null,
    // ---- v15: Coggan 7-zone power durations (seconds) ----
    @ColumnInfo(defaultValue = "0") val powerZone1Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone2Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone3Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone4Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone5Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone6Sec: Int = 0,
    @ColumnInfo(defaultValue = "0") val powerZone7Sec: Int = 0,
) {
    val distanceKm: Double get() = distanceMeters / 1000.0
    val paceSecPerKm: Double? get() = if (distanceMeters > 0) movingTimeSec / distanceKm else null
    val zoneSeconds: List<Int> get() = listOf(hrZone1Sec, hrZone2Sec, hrZone3Sec, hrZone4Sec, hrZone5Sec, hrZone6Sec, hrZone7Sec)
    val powerZoneSeconds: List<Int> get() = listOf(powerZone1Sec, powerZone2Sec, powerZone3Sec, powerZone4Sec, powerZone5Sec, powerZone6Sec, powerZone7Sec)
}

@Entity(tableName = "goals")
data class GoalEntity(
    @PrimaryKey val id: String,
    val name: String,
    val raceType: String,
    val raceDate: Long,
    val targetTimeSec: Int?,
    val weeklyKmGoal: Double,
    val planWeeks: Int,
    val runsPerWeek: Int,
    val strengthPerWeek: Int,
    val longRunDay: Int, // DayOfWeek.value 1..7
    val workoutDay: Int,
    val restDays: String, // csv of DayOfWeek values
    val taperWeeks: Int,
    val vdotAtCreation: Double?,
    val isActive: Boolean,
    val createdAt: Long,
    val completedAt: Long? = null,
    val customDistanceKm: Double? = null,
    @ColumnInfo(defaultValue = "1") val isDemo: Boolean = false,
    // ---- plan sync metadata (v3). defaultValue mirrors the ALTER TABLE used
    // in MIGRATION_2_3 so Room's post-migration schema validation passes.
    // isLocalOnly plans were generated on-device and never uploaded; synced
    // plans carry the server id and reconcile through the outbox/pull. ----
    val planStartDate: Long? = null,
    @ColumnInfo(defaultValue = "1") val isLocalOnly: Boolean = true,
    @ColumnInfo(defaultValue = "0") val dirty: Boolean = false,
    // web builder plan metadata (v5): how the plan was created and how much
    // AI guidance it carries; null on generator/mobile-originated plans
    val creationMode: String? = null,
    val guidanceLevel: String? = null,
    // ---- v13 ----
    val ftpAtCreation: Int? = null,
    val swimCssAtCreation: Int? = null,
    val phaseBlocksJson: String? = null,
    // Unknown server bases stay null. Zero is a valid known revision.
    val planRevision: Int? = null,
    val raceDateLocal: String? = null,
    val raceDateSource: String? = null,
    val planStartDateLocal: String? = null,
    val planStartDateSource: String? = null,
    @ColumnInfo(defaultValue = "0") val requireWorkoutRevisions: Boolean = false,
    @ColumnInfo(defaultValue = "0") val revisionedMoveAvailable: Boolean = false,
)

@Entity(
    tableName = "workouts",
    indices = [Index("goalId"), Index("scheduledDate")],
)
data class WorkoutEntity(
    @PrimaryKey val id: String,
    val goalId: String,
    val scheduledDate: Long, // legacy epoch millis, may include a time of day
    val workoutType: String, // WorkoutType name
    val phase: String, // PlanPhase name
    val description: String,
    val targetDistanceKm: Double?,
    val targetPaceSecPerKm: Int?,
    val targetDurationSec: Int?,
    val isCompleted: Boolean = false,
    val completedAt: Long? = null,
    val activityId: String? = null,
    val sortIndex: Int = 0,
    @ColumnInfo(defaultValue = "1") val isDemo: Boolean = false,
    // dirty = a local edit is queued for the server (v3)
    @ColumnInfo(defaultValue = "0") val dirty: Boolean = false,
    // structuredSteps as received from the server (v4): generator flat shape
    // or builder nested shape, parsed by StructuredStepsParser at record time
    val structuredStepsJson: String? = null,
    // web builder fields (v5): user-titled name plus the HR/pace target range
    // the builder sets; null on generator-only workouts
    val customName: String? = null,
    val targetHrZone: Int? = null,
    val targetHrMinBpm: Int? = null,
    val targetHrMaxBpm: Int? = null,
    val targetPaceMinSecPerKm: Double? = null,
    val targetPaceMaxSecPerKm: Double? = null,
    // raw web enum values (v7): the ported web generator emits server-only
    // types/phases (BRICK, TRANSITION_PRACTICE, ENDURANCE, TUNE_UP, …) that
    // collapse into the domain enums above at write time. Keeping the raw
    // values lets the plan upload round-trip them to the server untouched;
    // null on server-pulled rows (those are already server-truth).
    val webWorkoutType: String? = null,
    val webPhase: String? = null,
    // ---- v13 ----
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val targetPowerZone: Int? = null,
    val targetFtpPercent: Int? = null,
    val targetCadenceRpm: Int? = null,
    val targetRpe: Int? = null,
    val plannedTss: Double? = null,
    @ColumnInfo(defaultValue = "RUN") val sport: String = "RUN",
    // ---- v16: auto-link suggestions and adaptation tracking ----
    val suggestedActivityId: String? = null,
    val dismissedActivityId: String? = null,
    val adaptationType: String? = null,
    val revision: Int? = null,
    val scheduledDateLocal: String? = null,
    val scheduledDateSource: String? = null,
)

@Entity(tableName = "profile")
data class ProfileEntity(
    @PrimaryKey val id: Int = 1,
    val name: String = "RunFlow Athlete",
    val email: String = "",
    val sex: String = "MALE",
    val birthYear: Int = 1995,
    val weightKg: Double = 72.0,
    val heightCm: Double = 178.0,
    val hrMax: Int = 192,
    val hrRest: Int = 52,
    val hrZone1Max: Int = 130,
    val hrZone2Max: Int = 148,
    val hrZone3Max: Int = 160,
    val hrZone4Max: Int = 170,
    val hrZone5Max: Int = 178,
    val hrZone6Max: Int = 187,
    // Auto mode: the six zone boundaries (plus hrRest/hrMax) refresh from
    // recorded data. defaultValue mirrors the ALTER TABLE used in
    // MIGRATION_11_12 so Room's post-migration schema validation passes.
    @ColumnInfo(defaultValue = "1") val hrZonesAuto: Boolean = true,
    val thresholdHr: Int = 172,
    val thresholdPaceSecPerKm: Int = 275,
    val vdotCorrection: Double = 1.0,
    val manualVdot: Double? = null,
    @ColumnInfo(defaultValue = "1") val autoEstimateVdot: Boolean = true,
    // ---- v14: mirrors the server's effectiveVo2maxCorrectionFactor so the
    // Android calibration slider syncs both directions through the profile
    // outbox. defaultValue mirrors the ALTER TABLE used in MIGRATION_13_14. ----
    @ColumnInfo(defaultValue = "1.0") val effectiveVo2maxCorrection: Double = 1.0,
    // ---- sync metadata (v2) ----
    @ColumnInfo(defaultValue = "0") val dirty: Boolean = false,
)

/** Outbox: durable queue of local mutations awaiting upload. */
@Entity(
    tableName = "sync_queue",
    indices = [Index(value = ["entityType", "dead", "localId"])],
)
data class SyncQueueEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val entityType: String, // activity_create | activity_update | profile_update | workout_create | workout_update | workout_delete | goal_update | goal_delete
    val localId: String,
    val payloadJson: String,
    val retryCount: Int = 0,
    val maxRetries: Int = 8,
    val dead: Boolean = false,
    val createdAt: Long = System.currentTimeMillis(),
    val lastAttemptAt: Long? = null,
    // Revisioned edits store their immutable body in payloadJson.
    val idempotencyKey: String? = null,
    val expectedPlanRevision: Int? = null,
    val expectedWorkoutRevision: Int? = null,
    val workspaceGeneration: Long? = null,
    val snapshotId: Long? = null,
)

@Entity(tableName = "chat_messages", indices = [Index("activityId")])
data class ChatMessageEntity(
    @PrimaryKey val id: String,
    val sessionId: String,
    val role: String, // user | assistant
    val content: String,
    val createdAt: Long,
    // ---- v10: set on "discuss this run" threads so an activity's chat
    // history can be observed across sessions (the server filters history by
    // the same field). Null on the general coach conversation. ----
    val activityId: String? = null,
    // ---- v20: JSON array of CoachVisualCard payloads emitted via SSE ----
    val cardsJson: String? = null,
)

/**
 * Before-images are stored as workout arrays (WorkoutSnapshotDto).
 * Whole-plan Undo uses the newest whole-plan snapshot for its goal.
 * A targeted edit has one workout and its own revision and request metadata.
 */
@Entity(tableName = "plan_snapshots", indices = [Index("goalId")])
data class PlanSnapshotEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val goalId: String,
    val createdAtEpochMs: Long,
    val workoutsJson: String, // JSON array of WorkoutSnapshotDto
    @ColumnInfo(defaultValue = "'whole_plan'") val scope: String = WHOLE_PLAN,
    val targetWorkoutId: String? = null,
    val changedFieldsJson: String? = null,
    val requestKey: String? = null,
    val requestHash: String? = null,
    val actorId: String? = null,
    val basePlanRevision: Int? = null,
    val baseWorkoutRevision: Int? = null,
    val resultPlanRevision: Int? = null,
    val resultWorkoutRevision: Int? = null,
    val serverSnapshotId: String? = null,
    val canonicalResponseJson: String? = null,
) {
    companion object {
        const val WHOLE_PLAN = "whole_plan"
        const val TARGETED_WORKOUT = "targeted_workout"
    }
}

/**
 * Daily recovery entry powering the readiness score (v11): one row per local
 * date. Health Connect imports fill restingHr/hrvMs/sleep* (source* = "hc");
 * manual edits set manuallyEdited and the touched metric's source to
 * "manual". dirty = local changes awaiting push to the server. The score/
 * state/confidence/componentScoresJson columns cache the computed readiness
 * result so the dashboard renders without recomputing.
 */
@Entity(tableName = "daily_entries")
data class DailyEntryEntity(
    @PrimaryKey val date: String, // local yyyy-MM-dd
    val restingHr: Int?, // bpm
    val hrvMs: Double?, // RMSS milliseconds
    val sleepMinutes: Int?,
    val deepMinutes: Int?,
    val remMinutes: Int?,
    val lightMinutes: Int?,
    val exhaustionLevel: Int?, // 1..10
    val muscleSoreness: Int?, // 1..10
    val stressLevel: Int?, // 1..10
    val note: String?,
    val sourceRhr: String?, // hc | manual; null = never set
    val sourceHrv: String?,
    val sourceSleep: String?,
    val manuallyEdited: Boolean = false,
    val updatedAt: Long,
    val dirty: Boolean = false, // needs push to server
    // ---- computed readiness cache ----
    val score: Double?,
    val state: String?,
    val confidence: String?,
    val componentScoresJson: String?,
    val readinessSyncJson: String? = null,
)

@Dao
interface ActivityDao {
    @Query("SELECT * FROM activities ORDER BY startDate DESC")
    fun observeAll(): Flow<List<ActivityEntity>>

    @Query("SELECT * FROM activities ORDER BY startDate DESC LIMIT :limit")
    fun observeRecent(limit: Int): Flow<List<ActivityEntity>>

    @Query("SELECT * FROM activities WHERE id = :id")
    suspend fun byId(id: String): ActivityEntity?

    @Query("SELECT * FROM activities WHERE serverId = :serverId LIMIT 1")
    suspend fun byServerId(serverId: String): ActivityEntity?

    @Query("SELECT * FROM activities WHERE hcRecordId = :hcRecordId LIMIT 1")
    suspend fun byHcRecordId(hcRecordId: String): ActivityEntity?

    @Query("SELECT * FROM activities WHERE intervalsActivityId = :intervalsActivityId LIMIT 1")
    suspend fun byIntervalsActivityId(intervalsActivityId: String): ActivityEntity?

    /** Candidates for Health-Connect duplicate detection (same start window). */
    @Query("SELECT * FROM activities WHERE startDate BETWEEN :fromMs AND :toMs")
    suspend fun betweenStart(fromMs: Long, toMs: Long): List<ActivityEntity>

    @Query("SELECT * FROM activities ORDER BY startDate DESC")
    suspend fun all(): List<ActivityEntity>

    @Query("SELECT * FROM activities WHERE (hcRecordId IS NULL OR hcRecordId = '') AND isDemo = 0 ORDER BY startDate DESC LIMIT :limit")
    suspend fun recentNonHc(limit: Int): List<ActivityEntity>

    @Query(
        "SELECT * FROM activities WHERE hcExportedRecordId IS NULL " +
            "AND hcRecordId IS NULL AND intervalsActivityId IS NULL " +
            "AND recordedLocally = 1 AND isDemo = 0 AND movingTimeSec > 0 " +
            "AND startDate >= :sinceMs " +
            "ORDER BY startDate DESC LIMIT :limit"
    )
    suspend fun pendingHcAutoExports(sinceMs: Long, limit: Int): List<ActivityEntity>

    @Query("SELECT * FROM activities WHERE serverId IS NULL AND isDemo = 0 AND NOT EXISTS (SELECT 1 FROM sync_queue WHERE entityType = 'activity_create' AND localId = activities.id) ORDER BY startDate ASC LIMIT :limit")
    suspend fun pendingHistoryUploads(limit: Int): List<ActivityEntity>

    @Query("SELECT serverId FROM activities WHERE serverId IS NOT NULL AND dirty = 0 AND isDemo = 0")
    suspend fun cleanServerIds(): List<String>

    @Query("DELETE FROM activities WHERE serverId = :serverId AND dirty = 0 AND isDemo = 0")
    suspend fun deleteCleanByServerId(serverId: String): Int

    @Query("SELECT * FROM activities WHERE dirty = 1")
    suspend fun dirty(): List<ActivityEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(activity: ActivityEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(activities: List<ActivityEntity>)

    @Query("UPDATE activities SET streamsJson = :streams WHERE id = :id")
    suspend fun updateStreams(id: String, streams: String?)

    @Query("UPDATE activities SET hcExportedRecordId = :recordId WHERE id = :id")
    suspend fun setHcExportedRecordId(id: String, recordId: String?)

    @Query("UPDATE activities SET stravaId = :stravaId WHERE id = :id")
    suspend fun setStravaId(id: String, stravaId: String?)

    @Query("UPDATE activities SET calories = :calories WHERE id = :id")
    suspend fun updateCalories(id: String, calories: Int)

    @Query(
        "UPDATE activities SET " +
            "powerZone1Sec = :z1, powerZone2Sec = :z2, powerZone3Sec = :z3, " +
            "powerZone4Sec = :z4, powerZone5Sec = :z5, powerZone6Sec = :z6, powerZone7Sec = :z7, " +
            "updatedAt = :updatedAt " +
            "WHERE id = :id"
    )
    suspend fun updatePowerZones(
        id: String,
        z1: Int, z2: Int, z3: Int, z4: Int, z5: Int, z6: Int, z7: Int,
        updatedAt: Long = System.currentTimeMillis(),
    )

    @Query("DELETE FROM activities WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM activities")
    suspend fun clear()

    @Query("DELETE FROM activities WHERE isDemo = 1")
    suspend fun deleteDemo()

    @Query("SELECT COUNT(*) FROM activities")
    suspend fun count(): Int
}

@Dao
interface GoalDao {
    @Query("SELECT * FROM goals WHERE isActive = 1 ORDER BY createdAt DESC LIMIT 1")
    fun observeActive(): Flow<GoalEntity?>

    @Query("SELECT * FROM goals ORDER BY createdAt DESC")
    fun observeAll(): Flow<List<GoalEntity>>

    @Query("SELECT * FROM goals WHERE id = :id")
    suspend fun byId(id: String): GoalEntity?

    @Query("SELECT * FROM goals WHERE isLocalOnly = 0")
    suspend fun serverGoals(): List<GoalEntity>

    /** Device-created plans the server has never seen, oldest first. */
    @Query("SELECT * FROM goals WHERE isLocalOnly = 1 AND (:includeExisting = 1 OR createdAt > :createdAfter) ORDER BY createdAt ASC LIMIT :limit")
    suspend fun localOnlyGoals(limit: Int, includeExisting: Boolean, createdAfter: Long): List<GoalEntity>

    @Query("SELECT id FROM goals WHERE isLocalOnly = 1 AND (:includeExisting = 1 OR createdAt > :createdAfter) ORDER BY createdAt, id")
    suspend fun localOnlyGoalIds(includeExisting: Boolean, createdAfter: Long): List<String>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(goal: GoalEntity)

    @Query("DELETE FROM goals WHERE id = :id")
    suspend fun delete(id: String)

    @Query("UPDATE goals SET isActive = 0, completedAt = :completedAt WHERE id = :id")
    suspend fun complete(id: String, completedAt: Long)

    @Query("DELETE FROM goals WHERE isDemo = 1")
    suspend fun deleteDemo()

    @Query("DELETE FROM goals")
    suspend fun clear()
}

@Dao
interface WorkoutDao {
    @Query("""UPDATE workouts SET
        activityId = CASE WHEN activityId = :oldId THEN :newId ELSE activityId END,
        suggestedActivityId = CASE WHEN suggestedActivityId = :oldId THEN :newId ELSE suggestedActivityId END,
        dismissedActivityId = CASE WHEN dismissedActivityId = :oldId THEN :newId ELSE dismissedActivityId END
        WHERE activityId = :oldId OR suggestedActivityId = :oldId OR dismissedActivityId = :oldId""")
    suspend fun repointActivity(oldId: String, newId: String)

    @Query("""UPDATE workouts SET
        activityId = CASE WHEN activityId = :activityId THEN NULL ELSE activityId END,
        suggestedActivityId = CASE WHEN suggestedActivityId = :activityId THEN NULL ELSE suggestedActivityId END,
        dismissedActivityId = CASE WHEN dismissedActivityId = :activityId THEN NULL ELSE dismissedActivityId END
        WHERE activityId = :activityId OR suggestedActivityId = :activityId OR dismissedActivityId = :activityId""")
    suspend fun clearActivityReferences(activityId: String)

    @Query("""UPDATE workouts SET
        activityId = CASE WHEN activityId IS NOT NULL AND activityId NOT IN (SELECT id FROM activities) AND activityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL) THEN NULL ELSE activityId END,
        suggestedActivityId = CASE WHEN suggestedActivityId IS NOT NULL AND suggestedActivityId NOT IN (SELECT id FROM activities) AND suggestedActivityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL) THEN NULL ELSE suggestedActivityId END,
        dismissedActivityId = CASE WHEN dismissedActivityId IS NOT NULL AND dismissedActivityId NOT IN (SELECT id FROM activities) AND dismissedActivityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL) THEN NULL ELSE dismissedActivityId END
        WHERE (activityId IS NOT NULL AND activityId NOT IN (SELECT id FROM activities) AND activityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL))
           OR (suggestedActivityId IS NOT NULL AND suggestedActivityId NOT IN (SELECT id FROM activities) AND suggestedActivityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL))
           OR (dismissedActivityId IS NOT NULL AND dismissedActivityId NOT IN (SELECT id FROM activities) AND dismissedActivityId NOT IN (SELECT serverId FROM activities WHERE serverId IS NOT NULL))""")
    suspend fun clearDanglingActivityReferences()

    @Query("SELECT * FROM workouts WHERE goalId = :goalId ORDER BY scheduledDate ASC, sortIndex ASC")
    fun observeForGoal(goalId: String): Flow<List<WorkoutEntity>>

    @Query("SELECT * FROM workouts WHERE goalId = :goalId ORDER BY scheduledDate ASC")
    suspend fun forGoal(goalId: String): List<WorkoutEntity>

    @Query("SELECT * FROM workouts WHERE scheduledDate BETWEEN :from AND :to AND isCompleted = 0 ORDER BY scheduledDate ASC")
    suspend fun pendingBetween(from: Long, to: Long): List<WorkoutEntity>

    @Query("SELECT * FROM workouts WHERE id = :id")
    suspend fun byId(id: String): WorkoutEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(workout: WorkoutEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(workouts: List<WorkoutEntity>)

    @Query("DELETE FROM workouts WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM workouts WHERE goalId = :goalId")
    suspend fun deleteForGoal(goalId: String)

    @Query("DELETE FROM workouts WHERE isDemo = 1")
    suspend fun deleteDemo()

    @Query("SELECT COUNT(*) FROM workouts")
    suspend fun count(): Int

    @Query("DELETE FROM workouts")
    suspend fun clear()
}

@Dao
interface ProfileDao {
    @Query("SELECT * FROM profile WHERE id = 1")
    fun observe(): Flow<ProfileEntity?>

    @Query("SELECT * FROM profile WHERE id = 1")
    suspend fun get(): ProfileEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(profile: ProfileEntity)
}

@Dao
interface SyncQueueDao {
    @Query("""SELECT EXISTS(SELECT 1 FROM sync_queue WHERE entityType = 'revision_required'
        OR (dead = 0 AND (entityType GLOB 'workout_*' OR entityType GLOB 'goal_*')))
        OR EXISTS(SELECT 1 FROM workouts w JOIN goals g ON g.id = w.goalId WHERE g.isActive = 1 AND w.dirty = 1)""")
    suspend fun hasPendingPlanChanges(): Boolean

    @Query("UPDATE sync_queue SET lastAttemptAt = :now, idempotencyKey = :key WHERE id = :id AND dead = 0")
    suspend fun claimActivityCreate(id: Long, now: Long, key: String): Int

    @Query("UPDATE sync_queue SET localId = :newId WHERE localId = :oldId AND entityType = 'activity_update' AND dead = 0")
    suspend fun repointActivityEdits(oldId: String, newId: String)

    @Insert
    suspend fun insert(item: SyncQueueEntity): Long

    @Query("SELECT * FROM sync_queue WHERE dead = 0 ORDER BY id ASC LIMIT :limit")
    suspend fun nextBatch(limit: Int): List<SyncQueueEntity>

    @Query("""SELECT * FROM sync_queue WHERE dead = 0 AND id > :afterId
        AND ((:activityCreates = 1 AND entityType = 'activity_create')
            OR (:activityCreates = 0 AND entityType != 'activity_create'))
        ORDER BY id ASC LIMIT :limit""")
    suspend fun nextBatchAfter(afterId: Long, limit: Int, activityCreates: Boolean): List<SyncQueueEntity>

    @Query("DELETE FROM sync_queue WHERE entityType = :type AND dead = 0 AND localId = :localId AND lastAttemptAt IS NULL")
    suspend fun deleteUnattemptedFor(type: String, localId: String)

    @Query("""DELETE FROM sync_queue WHERE id = :id AND snapshotId = :snapshotId
        AND dead = 0 AND lastAttemptAt IS NULL""")
    suspend fun deleteUnattemptedSnapshotEdit(id: Long, snapshotId: Long): Int

    @Query("SELECT * FROM sync_queue WHERE id = :id AND dead = 0")
    suspend fun pendingById(id: Long): SyncQueueEntity?

    @Query("DELETE FROM sync_queue WHERE id = :id")
    suspend fun markCompleted(id: Long)

    @Query("UPDATE sync_queue SET retryCount = retryCount + 1, lastAttemptAt = :now WHERE id = :id")
    suspend fun incrementRetry(id: Long, now: Long)

    @Query("""UPDATE sync_queue SET payloadJson = :body, idempotencyKey = :key, lastAttemptAt = :now
        WHERE id = :id AND dead = 0 AND lastAttemptAt IS NULL AND payloadJson = :original""")
    suspend fun freezeWorkoutPatch(id: Long, original: String, body: String, key: String?, now: Long): Int

    // Only our own acknowledged write can advance an unsent edit from the same base.
    @Query("""UPDATE sync_queue SET expectedPlanRevision = :plan,
        expectedWorkoutRevision = CASE WHEN localId = :workoutId THEN :revision ELSE expectedWorkoutRevision END
        WHERE entityType = 'workout_update' AND dead = 0 AND lastAttemptAt IS NULL
        AND expectedPlanRevision = :basePlan AND (localId != :workoutId OR expectedWorkoutRevision = :baseWorkout)
        AND localId IN (SELECT id FROM workouts WHERE goalId = :goalId)""")
    suspend fun advanceWorkoutEdits(goalId: String, workoutId: String, basePlan: Int, baseWorkout: Int, plan: Int, revision: Int)

    @Query("UPDATE sync_queue SET lastAttemptAt = :now WHERE id = :id AND dead = 0")
    suspend fun markAttemptStarted(id: Long, now: Long): Int

    @Query("UPDATE sync_queue SET dead = 1, lastAttemptAt = :now WHERE id = :id")
    suspend fun markDead(id: Long, now: Long)

    /**
     * Sets a pending row aside for review under [status] with [payload] instead
     * of dead-lettering it (HTTP 428 on a plan write). It is no longer
     * drained; the request stays readable in the payload. Returns 0 when the
     * row was no longer pending.
     */
    @Query("""UPDATE sync_queue SET entityType = :status, payloadJson = :payload, dead = 1, lastAttemptAt = :now
        WHERE id = :id AND dead = 0""")
    suspend fun markRevisionRequired(id: Long, status: String, payload: String, now: Long): Int

    @Query("SELECT COUNT(*) FROM sync_queue WHERE dead = 0")
    fun observePendingCount(): Flow<Int>

    @Query("SELECT * FROM sync_queue WHERE entityType = :type")
    suspend fun allForType(type: String): List<SyncQueueEntity>

    @Query("SELECT COUNT(*) FROM sync_queue WHERE dead = 1")
    suspend fun failedCount(): Int

    @Query("SELECT * FROM sync_queue WHERE dead = 1 ORDER BY id DESC LIMIT :limit")
    suspend fun failedItems(limit: Int = 10): List<SyncQueueEntity>

    @Query("SELECT COUNT(*) FROM sync_queue WHERE dead = 0")
    suspend fun pendingCount(): Int

    @Query("DELETE FROM sync_queue WHERE entityType = :type AND dead = 0 AND localId = :localId")
    suspend fun deletePendingFor(type: String, localId: String)

    @Query("SELECT * FROM sync_queue WHERE entityType = :type AND dead = 0 AND localId = :localId")
    suspend fun pendingFor(type: String, localId: String): List<SyncQueueEntity>

    @Query("SELECT payloadJson FROM sync_queue WHERE entityType = :type AND dead = 0")
    suspend fun pendingPayloads(type: String): List<String>

    @Query("DELETE FROM sync_queue")
    suspend fun clear()
}

@Dao
interface ChatDao {
    @Query("UPDATE chat_messages SET activityId = :newId WHERE activityId = :oldId")
    suspend fun repointActivity(oldId: String, newId: String)

    @Query("SELECT * FROM chat_messages ORDER BY createdAt ASC, id ASC")
    fun observeAll(): Flow<List<ChatMessageEntity>>

    @Query("SELECT * FROM chat_messages WHERE sessionId = :sessionId ORDER BY createdAt ASC, id ASC")
    fun observeForSession(sessionId: String): Flow<List<ChatMessageEntity>>

    @Query("SELECT * FROM chat_messages WHERE activityId = :activityId ORDER BY createdAt ASC, id ASC")
    fun observeForActivity(activityId: String): Flow<List<ChatMessageEntity>>

    /** Newest message row of an activity thread — carries its sessionId. */
    @Query("SELECT * FROM chat_messages WHERE activityId = :activityId ORDER BY createdAt DESC, id DESC LIMIT 1")
    suspend fun newestForActivity(activityId: String): ChatMessageEntity?

    /** Newest message row of a goal-scoped Plan Studio session (base or branched). */
    @Query(
        "SELECT * FROM chat_messages WHERE sessionId = :baseId OR instr(sessionId, :baseId || '-') = 1 " +
            "ORDER BY createdAt DESC, id DESC LIMIT 1"
    )
    suspend fun newestForPlanSession(baseId: String): ChatMessageEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(message: ChatMessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(messages: List<ChatMessageEntity>)

    @Query("UPDATE chat_messages SET content = :content WHERE id = :id")
    suspend fun updateContent(id: String, content: String)

    @Query("UPDATE chat_messages SET content = :content, cardsJson = :cardsJson WHERE id = :id")
    suspend fun updateContentAndCards(id: String, content: String, cardsJson: String?)

    @Query("UPDATE chat_messages SET sessionId = :newSessionId WHERE sessionId = :oldSessionId")
    suspend fun remapSessionId(oldSessionId: String, newSessionId: String)

    @Query("DELETE FROM chat_messages WHERE id = :id")
    suspend fun delete(id: String)

    @Query("DELETE FROM chat_messages WHERE sessionId = :sessionId")
    suspend fun deleteForSession(sessionId: String)

    @Query("DELETE FROM chat_messages WHERE activityId = :activityId")
    suspend fun deleteForActivity(activityId: String)

    @Query("DELETE FROM chat_messages")
    suspend fun clear()
}

@Dao
interface PlanSnapshotDao {
    @Insert
    suspend fun insertSnapshot(snapshot: PlanSnapshotEntity): Long

    /** Newest first (autoincrement id is monotonic, matching web's createdAt sort). */
    @Query("SELECT * FROM plan_snapshots WHERE goalId = :goalId AND scope = 'whole_plan' ORDER BY id DESC LIMIT :limit")
    suspend fun latestForGoal(goalId: String, limit: Int): List<PlanSnapshotEntity>

    @Query("SELECT * FROM plan_snapshots WHERE id = :id AND goalId = :goalId AND scope = 'whole_plan'")
    suspend fun wholePlanById(id: Long, goalId: String): PlanSnapshotEntity?

    @Query("""SELECT * FROM plan_snapshots WHERE id = :id AND goalId = :goalId
        AND targetWorkoutId = :workoutId AND scope = 'targeted_workout'""")
    suspend fun targetedById(id: Long, goalId: String, workoutId: String): PlanSnapshotEntity?

    @Query("""UPDATE plan_snapshots SET resultPlanRevision = :planRevision,
        resultWorkoutRevision = :workoutRevision, serverSnapshotId = :serverSnapshotId,
        canonicalResponseJson = :responseJson WHERE id = :id AND goalId = :goalId
        AND targetWorkoutId = :workoutId AND scope = 'targeted_workout'""")
    suspend fun recordTargetedResult(
        id: Long,
        goalId: String,
        workoutId: String,
        planRevision: Int,
        workoutRevision: Int,
        serverSnapshotId: String,
        responseJson: String,
    ): Int

    @Query("SELECT COUNT(*) FROM plan_snapshots WHERE goalId = :goalId AND scope = 'whole_plan'")
    fun snapshotCountForGoal(goalId: String): Flow<Int>

    /** Deletes everything but the newest :keep snapshots of a goal (undo depth cap). */
    @Query(
        "DELETE FROM plan_snapshots WHERE goalId = :goalId AND id IN (" +
            "SELECT id FROM plan_snapshots WHERE goalId = :goalId AND scope = 'whole_plan' ORDER BY id DESC LIMIT -1 OFFSET :keep)"
    )
    suspend fun deleteOldestBeyond(goalId: String, keep: Int)

    @Query("DELETE FROM plan_snapshots WHERE id = :id AND scope = 'whole_plan'")
    suspend fun delete(id: Long)

    @Query("DELETE FROM plan_snapshots WHERE goalId = :goalId")
    suspend fun deleteAllForGoal(goalId: String)

    /** Re-points whole-plan undo history after a plan upload remaps the goal id. */
    @Query("UPDATE plan_snapshots SET goalId = :newGoalId WHERE goalId = :oldGoalId AND scope = 'whole_plan'")
    suspend fun repointGoal(oldGoalId: String, newGoalId: String)

    /** Rewrites a snapshot's workout entries after an upload remaps their ids. */
    @Query("UPDATE plan_snapshots SET workoutsJson = :json WHERE id = :id AND scope = 'whole_plan'")
    suspend fun updateWorkoutsJson(id: Long, json: String)
}

@Dao
interface DailyEntryDao {
    @Upsert
    suspend fun upsert(entry: DailyEntryEntity)

    @Query("SELECT * FROM daily_entries WHERE date = :date")
    suspend fun byDate(date: String): DailyEntryEntity?

    /** Inclusive on both ends, ordered by date; also serves the 30-day RHR/HRV baselines. */
    @Query("SELECT * FROM daily_entries WHERE date BETWEEN :startDate AND :endDate ORDER BY date ASC")
    suspend fun range(startDate: String, endDate: String): List<DailyEntryEntity>

    @Query("SELECT * FROM daily_entries WHERE date BETWEEN :startDate AND :endDate ORDER BY date ASC")
    fun rangeFlow(startDate: String, endDate: String): Flow<List<DailyEntryEntity>>

    @Query("SELECT * FROM daily_entries WHERE date = :today")
    fun todayFlow(today: String): Flow<DailyEntryEntity?>

    @Query("SELECT * FROM daily_entries WHERE dirty = 1")
    suspend fun dirtyEntries(): List<DailyEntryEntity>

    @Query("SELECT * FROM daily_entries WHERE dirty = 1 AND readinessSyncJson IS NOT NULL ORDER BY date DESC")
    fun observeReadinessEdits(): Flow<List<DailyEntryEntity>>

    @Query("DELETE FROM daily_entries")
    suspend fun clear()
}

@Entity(tableName = "activity_sync_cursor")
data class ActivitySyncCursor(@PrimaryKey val scope: String, val cursor: String, val snapshot: Boolean)

@Entity(tableName = "activity_sync_unseen", primaryKeys = ["scope", "serverId"])
data class ActivitySyncUnseen(val scope: String, val serverId: String)

@Dao
interface ActivitySyncCursorDao {
    @Query("SELECT * FROM activity_sync_cursor WHERE scope = :scope")
    suspend fun get(scope: String): ActivitySyncCursor?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun put(cursor: ActivitySyncCursor)

    @Query("DELETE FROM activity_sync_cursor WHERE scope = :scope")
    suspend fun remove(scope: String)

    @Query("DELETE FROM activity_sync_cursor")
    suspend fun clear()

    @Query("""
        INSERT OR IGNORE INTO activity_sync_unseen (scope, serverId)
        SELECT :scope, serverId FROM activities WHERE serverId IS NOT NULL AND dirty = 0 AND isDemo = 0
    """)
    suspend fun beginSnapshot(scope: String)

    @Query("DELETE FROM activity_sync_unseen WHERE scope = :scope AND serverId IN (:ids)")
    suspend fun markSeen(scope: String, ids: List<String>)

    @Query("""
        DELETE FROM activities WHERE dirty = 0 AND isDemo = 0 AND serverId IN
        (SELECT serverId FROM activity_sync_unseen WHERE scope = :scope)
    """)
    suspend fun pruneUnseen(scope: String): Int

    @Query("DELETE FROM activity_sync_unseen WHERE scope = :scope")
    suspend fun clearUnseen(scope: String)

    @Query("DELETE FROM activity_sync_unseen")
    suspend fun clearAllUnseen()
}

@Database(
    entities = [
        ActivityEntity::class, GoalEntity::class, WorkoutEntity::class, ProfileEntity::class,
        SyncQueueEntity::class, ChatMessageEntity::class, PlanSnapshotEntity::class,
        DailyEntryEntity::class, ActivitySyncCursor::class, ActivitySyncUnseen::class,
    ],
    version = 24,
    exportSchema = true,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun activityDao(): ActivityDao
    abstract fun activitySyncCursorDao(): ActivitySyncCursorDao
    abstract fun goalDao(): GoalDao
    abstract fun workoutDao(): WorkoutDao
    abstract fun profileDao(): ProfileDao
    abstract fun syncQueueDao(): SyncQueueDao
    abstract fun chatDao(): ChatDao
    abstract fun planSnapshotDao(): PlanSnapshotDao
    abstract fun dailyEntryDao(): DailyEntryDao

    companion object {
        /**
         * v1 -> v2 adds sync metadata + outbox + chat cache. Everything that
         * existed before sync shipped is demo/seed data, so it is flagged as
         * such and cleared the first time the user logs in.
         */
        val MIGRATION_1_2: Migration = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN serverId TEXT")
                db.execSQL("ALTER TABLE activities ADD COLUMN updatedAt INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE activities ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE activities ADD COLUMN isDemo INTEGER NOT NULL DEFAULT 1")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_activities_serverId ON activities(serverId)")
                db.execSQL("ALTER TABLE goals ADD COLUMN isDemo INTEGER NOT NULL DEFAULT 1")
                db.execSQL("ALTER TABLE workouts ADD COLUMN isDemo INTEGER NOT NULL DEFAULT 1")
                db.execSQL("ALTER TABLE profile ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0")
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS sync_queue (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "entityType TEXT NOT NULL, localId TEXT NOT NULL, payloadJson TEXT NOT NULL, " +
                        "retryCount INTEGER NOT NULL, maxRetries INTEGER NOT NULL, " +
                        "dead INTEGER NOT NULL, createdAt INTEGER NOT NULL, lastAttemptAt INTEGER)"
                )
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS chat_messages (" +
                        "id TEXT NOT NULL PRIMARY KEY, sessionId TEXT NOT NULL, role TEXT NOT NULL, " +
                        "content TEXT NOT NULL, createdAt INTEGER NOT NULL)"
                )
            }
        }

        /**
         * v2 -> v3 adds plan-sync metadata. Everything is additive: existing
         * rows default to isLocalOnly = 1 (on-device plans) and dirty = 0.
         */
        val MIGRATION_2_3: Migration = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE goals ADD COLUMN planStartDate INTEGER")
                db.execSQL("ALTER TABLE goals ADD COLUMN isLocalOnly INTEGER NOT NULL DEFAULT 1")
                db.execSQL("ALTER TABLE goals ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE workouts ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0")
            }
        }

        /**
         * v3 -> v4 adds the server's structuredSteps JSON to workouts. The
         * column is nullable: rows without a structured plan simply have no
         * steps and keep falling back to the synthesized target steps.
         */
        val MIGRATION_3_4: Migration = object : Migration(3, 4) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE workouts ADD COLUMN structuredStepsJson TEXT")
            }
        }

        /**
         * v4 -> v5 adds the web builder's target fields to workouts (custom
         * name, HR zone + bpm range, pace range) and the plan metadata to
         * goals (creationMode, guidanceLevel). All nullable, purely additive.
         */
        val MIGRATION_4_5: Migration = object : Migration(4, 5) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE workouts ADD COLUMN customName TEXT")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetHrZone INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetHrMinBpm INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetHrMaxBpm INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPaceMinSecPerKm REAL")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPaceMaxSecPerKm REAL")
                db.execSQL("ALTER TABLE goals ADD COLUMN creationMode TEXT")
                db.execSQL("ALTER TABLE goals ADD COLUMN guidanceLevel TEXT")
            }
        }

        /**
         * v5 -> v6 adds the plan-snapshot history powering local undo of plan
         * edits. Purely additive: a new table, no existing column changes.
         */
        val MIGRATION_5_6: Migration = object : Migration(5, 6) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS plan_snapshots (" +
                        "id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                        "goalId TEXT NOT NULL, " +
                        "createdAtEpochMs INTEGER NOT NULL, " +
                        "workoutsJson TEXT NOT NULL)"
                )
                db.execSQL("CREATE INDEX IF NOT EXISTS index_plan_snapshots_goalId ON plan_snapshots(goalId)")
            }
        }

        /**
         * v6 -> v7 adds the raw web enum columns to workouts so offline plans
         * can upload without enum fidelity loss. Nullable, purely additive:
         * server-pulled rows stay null (they already carry server-truth
         * values in workoutType/phase).
         */
        val MIGRATION_6_7: Migration = object : Migration(6, 7) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE workouts ADD COLUMN webWorkoutType TEXT")
                db.execSQL("ALTER TABLE workouts ADD COLUMN webPhase TEXT")
            }
        }

        /**
         * v7 -> v8 adds the per-activity streams cache used by the analysis
         * charts. Nullable column, so no default is needed; existing rows
         * simply have no streams until they are fetched or recorded.
         */
        val MIGRATION_7_8: Migration = object : Migration(7, 8) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN streamsJson TEXT")
            }
        }

        /**
         * v8 -> v9 adds the Health Connect record id to activities — the
         * dedupe key for imported ExerciseSessions. Nullable, no default.
         */
        val MIGRATION_8_9: Migration = object : Migration(8, 9) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN hcRecordId TEXT")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_activities_hcRecordId ON activities(hcRecordId)")
            }
        }

        /**
         * v9 -> v10 tags chat messages with the activity they discuss (the
         * "discuss this run" coach threads). Nullable, purely additive.
         */
        val MIGRATION_9_10: Migration = object : Migration(9, 10) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN activityId TEXT")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_chat_messages_activityId ON chat_messages(activityId)")
            }
        }

        /**
         * v10 -> v11 adds the daily_entries table powering the readiness
         * score: one row per local date with Health-Connect-imported or
         * manually entered recovery metrics, sync flags, and the computed
         * score cache. Purely additive: a new table, no existing changes.
         */
        val MIGRATION_10_11: Migration = object : Migration(10, 11) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "CREATE TABLE IF NOT EXISTS daily_entries (" +
                        "date TEXT NOT NULL PRIMARY KEY, " +
                        "restingHr INTEGER, " +
                        "hrvMs REAL, " +
                        "sleepMinutes INTEGER, " +
                        "deepMinutes INTEGER, " +
                        "remMinutes INTEGER, " +
                        "lightMinutes INTEGER, " +
                        "exhaustionLevel INTEGER, " +
                        "muscleSoreness INTEGER, " +
                        "stressLevel INTEGER, " +
                        "note TEXT, " +
                        "sourceRhr TEXT, " +
                        "sourceHrv TEXT, " +
                        "sourceSleep TEXT, " +
                        "manuallyEdited INTEGER NOT NULL, " +
                        "updatedAt INTEGER NOT NULL, " +
                        "dirty INTEGER NOT NULL, " +
                        "score REAL, " +
                        "state TEXT, " +
                        "confidence TEXT, " +
                        "componentScoresJson TEXT)"
                )
            }
        }

        /**
         * v11 -> v12 adds the profile's auto-zones flag: when true the six
         * zone boundaries (and hrRest/hrMax) refresh automatically from
         * recorded data. Purely additive; existing rows default to 1 (auto
         * on) — the ALTER TABLE default matches ProfileEntity.hrZonesAuto's
         * @ColumnInfo defaultValue.
         */
        val MIGRATION_11_12: Migration = object : Migration(11, 12) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE profile ADD COLUMN hrZonesAuto INTEGER NOT NULL DEFAULT 1")
            }
        }

        /**
         * v12 -> v13 adds structured workout/plan targets, cycling power metrics,
         * and phase blocks. Purely additive; defaults match entity defaults.
         */
        val MIGRATION_12_13: Migration = object : Migration(12, 13) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPowerWatts INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPowerMinWatts INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPowerMaxWatts INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetPowerZone INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetFtpPercent INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetCadenceRpm INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN targetRpe INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN plannedTss REAL")
                db.execSQL("ALTER TABLE workouts ADD COLUMN sport TEXT NOT NULL DEFAULT 'RUN'")

                db.execSQL("ALTER TABLE goals ADD COLUMN ftpAtCreation INTEGER")
                db.execSQL("ALTER TABLE goals ADD COLUMN swimCssAtCreation INTEGER")
                db.execSQL("ALTER TABLE goals ADD COLUMN phaseBlocksJson TEXT")

                db.execSQL("ALTER TABLE activities ADD COLUMN averageWatts REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN weightedAverageWatts REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN maxWatts REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN deviceWatts INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE activities ADD COLUMN npWatts REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN intensityFactor REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN variabilityIndex REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN bikeTss REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN efficiencyFactor REAL")
                db.execSQL("ALTER TABLE activities ADD COLUMN aerobicDecoupling REAL")
            }
        }

        /**
         * v13 -> v14 adds the effective-VO2max correction factor to the profile
         * so the Android calibration slider can sync to the server through the
         * profile outbox (the server field already existed). Purely additive;
         * the default matches ProfileEntity.effectiveVo2maxCorrection's
         * @ColumnInfo defaultValue.
         */
        val MIGRATION_13_14: Migration = object : Migration(13, 14) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE profile ADD COLUMN effectiveVo2maxCorrection REAL NOT NULL DEFAULT 1.0")
            }
        }

        /**
         * v14 -> v15 adds Coggan 7-zone power duration columns to activities
         * and creates query indices on activities(startDate), workouts(goalId),
         * workouts(scheduledDate), and sync_queue(entityType, dead, localId).
         */
        val MIGRATION_14_15: Migration = object : Migration(14, 15) {
            override fun migrate(db: SupportSQLiteDatabase) {
                for (z in 1..7) {
                    db.execSQL("ALTER TABLE activities ADD COLUMN powerZone${z}Sec INTEGER NOT NULL DEFAULT 0")
                }
                db.execSQL("CREATE INDEX IF NOT EXISTS index_activities_startDate ON activities(startDate)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_workouts_goalId ON workouts(goalId)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_workouts_scheduledDate ON workouts(scheduledDate)")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_sync_queue_entityType_dead_localId ON sync_queue(entityType, dead, localId)")
            }
        }

        /**
         * v15 -> v16 adds auto-link suggestions and adaptation tracking to workouts:
         * suggestedActivityId (best match candidate awaiting user confirmation),
         * dismissedActivityId (candidate dismissed by user, prevents re-suggesting),
         * and adaptationType (e.g. REDUCE, RESCHEDULE). All nullable.
         */
        val MIGRATION_15_16: Migration = object : Migration(15, 16) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE workouts ADD COLUMN suggestedActivityId TEXT")
                db.execSQL("ALTER TABLE workouts ADD COLUMN dismissedActivityId TEXT")
                db.execSQL("ALTER TABLE workouts ADD COLUMN adaptationType TEXT")
            }
        }

        val MIGRATION_16_17: Migration = object : Migration(16, 17) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("CREATE TABLE activity_sync_cursor (scope TEXT NOT NULL PRIMARY KEY, cursor TEXT NOT NULL, snapshot INTEGER NOT NULL)")
                db.execSQL("CREATE TABLE activity_sync_unseen (scope TEXT NOT NULL, serverId TEXT NOT NULL, PRIMARY KEY(scope, serverId))")
            }
        }
        val MIGRATION_17_18: Migration = object : Migration(17, 18) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN hcSourceSnapshotJson TEXT")
            }
        }
        val MIGRATION_18_19: Migration = object : Migration(18, 19) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE daily_entries ADD COLUMN readinessSyncJson TEXT")
                // v18 never recorded original zones or authoritative date labels.
                // Keep its legacy millis and JSON intact until evidence is available.
                db.execSQL("ALTER TABLE goals ADD COLUMN planRevision INTEGER")
                db.execSQL("ALTER TABLE goals ADD COLUMN raceDateLocal TEXT")
                db.execSQL("ALTER TABLE goals ADD COLUMN raceDateSource TEXT")
                db.execSQL("ALTER TABLE goals ADD COLUMN planStartDateLocal TEXT")
                db.execSQL("ALTER TABLE goals ADD COLUMN planStartDateSource TEXT")
                db.execSQL("ALTER TABLE goals ADD COLUMN requireWorkoutRevisions INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE goals ADD COLUMN revisionedMoveAvailable INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE workouts ADD COLUMN revision INTEGER")
                db.execSQL("ALTER TABLE workouts ADD COLUMN scheduledDateLocal TEXT")
                db.execSQL("ALTER TABLE workouts ADD COLUMN scheduledDateSource TEXT")
                db.execSQL("ALTER TABLE sync_queue ADD COLUMN idempotencyKey TEXT")
                db.execSQL("ALTER TABLE sync_queue ADD COLUMN expectedPlanRevision INTEGER")
                db.execSQL("ALTER TABLE sync_queue ADD COLUMN expectedWorkoutRevision INTEGER")
                db.execSQL("ALTER TABLE sync_queue ADD COLUMN workspaceGeneration INTEGER")
                db.execSQL("ALTER TABLE sync_queue ADD COLUMN snapshotId INTEGER")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN scope TEXT NOT NULL DEFAULT 'whole_plan'")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN targetWorkoutId TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN changedFieldsJson TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN requestKey TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN requestHash TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN actorId TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN basePlanRevision INTEGER")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN baseWorkoutRevision INTEGER")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN resultPlanRevision INTEGER")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN resultWorkoutRevision INTEGER")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN serverSnapshotId TEXT")
                db.execSQL("ALTER TABLE plan_snapshots ADD COLUMN canonicalResponseJson TEXT")
            }
        }

        /**
         * v19 -> v20 adds structured AI Coach visual cards JSON to cached chat messages.
         */
        val MIGRATION_19_20: Migration = object : Migration(19, 20) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE chat_messages ADD COLUMN cardsJson TEXT")
            }
        }

        /**
         * v20 -> v21 adds intervalsActivityId + index on activities for standalone direct Intervals.icu dedupe.
         */
        val MIGRATION_20_21: Migration = object : Migration(20, 21) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN intervalsActivityId TEXT")
                db.execSQL("CREATE INDEX IF NOT EXISTS index_activities_intervalsActivityId ON activities(intervalsActivityId)")
            }
        }

        val MIGRATION_21_22: Migration = object : Migration(21, 22) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN hcExportedRecordId TEXT")
            }
        }

        val MIGRATION_23_24: Migration = object : Migration(23, 24) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE profile ADD COLUMN manualVdot REAL")
                db.execSQL("ALTER TABLE profile ADD COLUMN autoEstimateVdot INTEGER NOT NULL DEFAULT 1")
            }
        }

        val MIGRATION_22_23: Migration = object : Migration(22, 23) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE activities ADD COLUMN recordedLocally INTEGER NOT NULL DEFAULT 0")
                db.execSQL("ALTER TABLE activities ADD COLUMN stravaId TEXT")
                db.execSQL(
                    // Server pulls use id == serverId. Sync keeps each recording’s original local ID.
                    "UPDATE activities SET recordedLocally = 1 " +
                        "WHERE (serverId IS NULL OR id != serverId) AND hcRecordId IS NULL " +
                        "AND intervalsActivityId IS NULL AND isDemo = 0"
                )
            }
        }

    }
}
