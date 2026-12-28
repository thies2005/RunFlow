package com.runflow2.app.core.export

import android.database.Cursor
import androidx.room.withTransaction
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.AppDatabase
import com.runflow2.app.data.db.ChatMessageEntity
import com.runflow2.app.data.repo.SettingsRepository
import com.runflow2.app.data.sync.parseSnapshotJson
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.PlanSnapshotEntity
import com.runflow2.app.data.db.ProfileEntity
import com.runflow2.app.data.db.WorkoutEntity
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.double
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.longOrNull
import java.io.InputStream
import java.io.OutputStream

/**
 * Manages full offline local backup export and restore (.runflow.json).
 *
 * Exports:
 * - ProfileEntity
 * - GoalEntity
 * - WorkoutEntity
 * - ActivityEntity
 * - DailyEntryEntity
 * - PlanSnapshotEntity — whole-plan undo history only. A targeted Move
 *   snapshot records one request of the account sync (its key and receipt);
 *   the sync queue is not part of a backup, so it could never be replayed
 *   after a restore, and its before-image is not a whole-plan snapshot.
 */
class LocalBackupManager(
    private val db: AppDatabase,
    private val settings: SettingsRepository? = null,
) {
    companion object {
        const val MAX_BACKUP_BYTES = 25 * 1024 * 1024 // 25 MB

        private val VALID_RACE_TYPES = com.runflow2.app.domain.model.RaceType.entries.map { it.name }.toSet()

        fun sanitizeRaceType(raw: String?): String {
            val normalized = raw?.trim()?.uppercase() ?: return "NONE"
            return if (normalized in VALID_RACE_TYPES) normalized else "NONE"
        }
    }

    data class Summary(
        val profilesCount: Int,
        val goalsCount: Int,
        val workoutsCount: Int,
        val activitiesCount: Int,
        val dailyEntriesCount: Int,
        val planSnapshotsCount: Int,
    ) {
        val totalCount: Int
            get() = profilesCount + goalsCount + workoutsCount + activitiesCount + dailyEntriesCount + planSnapshotsCount
    }

    /** Parsed and validated without modifying the database or settings. */
    @ConsistentCopyVisibility
    data class PreparedBackup internal constructor(
        internal val profiles: List<ProfileEntity>,
        internal val goals: List<GoalEntity>,
        internal val workouts: List<WorkoutEntity>,
        internal val activities: List<ActivityEntity>,
        internal val dailyEntries: List<DailyEntryEntity>,
        internal val planSnapshots: List<PlanSnapshotEntity>,
        internal val messages: List<ChatMessageEntity>,
        internal val analytics: AnalyticsSettings?,
    )

    @ConsistentCopyVisibility
    data class AnalyticsSettings internal constructor(
        val ftp: Int, val autoFtp: Boolean, val crossTraining: Boolean,
        val myWhoosh: Boolean, val correction: Double, val loadMetric: String, val effortMode: String,
    )

    private val json = Json {
        prettyPrint = true
        ignoreUnknownKeys = true
        isLenient = true
    }

    suspend fun exportTo(outputStream: OutputStream) {
        val jsonString = exportToString()
        outputStream.write(jsonString.toByteArray(Charsets.UTF_8))
        outputStream.flush()
    }

    suspend fun exportToString(): String {
        val localSettings = settings?.settingsOnce()
        val root = db.withTransaction {
        val profile = db.profileDao().get()
        val goals = db.goalDao().observeAll().first()
        val activities = db.activityDao().all()
        val workouts = readAllWorkouts()
        val dailyEntries = readAllDailyEntries()
        val planSnapshots = readAllPlanSnapshots()

        buildJsonObject {
            put("format", JsonPrimitive("runflow-backup"))
            put("version", JsonPrimitive(2))
            put("exportedAt", JsonPrimitive(System.currentTimeMillis()))

            localSettings?.let { settings ->
                put("analyticsSettings", buildJsonObject {
                    put("ftpWatts", JsonPrimitive(settings.ftpWatts))
                    put("autoEstimateFtp", JsonPrimitive(settings.autoEstimateFtp))
                    put("includeCrossTraining", JsonPrimitive(settings.includeCrossTraining))
                    put("matchToMyWhoosh", JsonPrimitive(settings.matchToMyWhoosh))
                    put("effectiveVo2maxCorrection", JsonPrimitive(settings.effectiveVo2maxCorrection))
                    put("primaryLoadMetric", JsonPrimitive(settings.primaryLoadMetric))
                    put("effortCardMode", JsonPrimitive(settings.effortCardMode))
                })
            }
            put("chatMessages", buildJsonArray {
                db.openHelper.readableDatabase.query("SELECT * FROM chat_messages ORDER BY createdAt, id").use { c ->
                    while (c.moveToNext()) add(buildJsonObject {
                        put("id", JsonPrimitive(c.reqString("id")))
                        put("sessionId", JsonPrimitive(c.reqString("sessionId")))
                        put("role", JsonPrimitive(c.reqString("role")))
                        put("content", JsonPrimitive(c.reqString("content")))
                        put("createdAt", JsonPrimitive(c.reqLong("createdAt")))
                        c.optString("activityId")?.let { put("activityId", JsonPrimitive(it)) }
                        c.optString("cardsJson")?.let { put("cardsJson", JsonPrimitive(it)) }
                    })
                }
            })
            put("profiles", buildJsonArray {
                profile?.let { add(mapProfileToJson(it)) }
            })
            put("goals", buildJsonArray {
                goals.forEach { add(mapGoalToJson(it)) }
            })
            put("workouts", buildJsonArray {
                workouts.forEach { add(mapWorkoutToJson(it)) }
            })
            put("activities", buildJsonArray {
                activities.forEach { add(mapActivityToJson(it)) }
            })
            put("dailyEntries", buildJsonArray {
                dailyEntries.forEach { add(mapDailyEntryToJson(it)) }
            })
            put("planSnapshots", buildJsonArray {
                planSnapshots.forEach { add(mapPlanSnapshotToJson(it)) }
            })
        }

        }
        return json.encodeToString(JsonObject.serializer(), root)
    }

    suspend fun importFrom(inputStream: InputStream): Result<Summary> = runCatching {
        applyPrepared(prepareImportFrom(inputStream))
    }

    /** Reads and validates before the caller disconnects or starts a restore. Does not close the stream. */
    fun prepareImportFrom(inputStream: InputStream): PreparedBackup =
        prepareImport(readBoundedUtf8(inputStream, MAX_BACKUP_BYTES))

    private fun readBoundedUtf8(inputStream: InputStream, maxBytes: Int): String {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val read = inputStream.read(buf)
            if (read < 0) break
            total += read
            if (total > maxBytes) {
                throw IllegalArgumentException("Backup file too large (exceeds ${maxBytes / (1024 * 1024)} MB)")
            }
            out.write(buf, 0, read)
        }
        return out.toString(Charsets.UTF_8.name())
    }

    suspend fun importFromString(content: String): Summary = applyPrepared(prepareImport(content))

    /** Must be called before disconnecting or performing any other destructive operation. */
    fun prepareImport(content: String): PreparedBackup {
        val root = json.parseToJsonElement(content).jsonObject

        val format = root["format"]?.jsonPrimitive?.contentOrNull
        if (format != "runflow-backup") {
            throw IllegalArgumentException("Unsupported backup format: $format")
        }

        val version = root["version"]?.jsonPrimitive?.intOrNull
        require(version == 1 || version == 2) { "Unsupported backup version: $version" }
        val requiredArrays = listOf("profiles", "goals", "workouts", "activities", "dailyEntries", "planSnapshots")
        require(requiredArrays.all { root[it] is JsonArray }) { "Backup is missing required tables" }
        if (version == 2) require(root["chatMessages"] is JsonArray) { "Backup is missing chat messages" }

        val profileElements = root["profiles"]?.jsonArray.orEmpty()
        val goalElements = root["goals"]?.jsonArray.orEmpty()
        val workoutElements = root["workouts"]?.jsonArray.orEmpty()
        val activityElements = root["activities"]?.jsonArray.orEmpty()
        val dailyEntryElements = root["dailyEntries"]?.jsonArray.orEmpty()
        // A backup made after a Move may still carry targeted snapshots. They
        // are not undo history and cannot be restored as whole-plan rows, so
        // they are left out instead of failing the whole restore. Files that
        // do not state a scope predate targeted snapshots and are kept whole.
        val snapshotElements = root["planSnapshots"]?.jsonArray.orEmpty().filter { element ->
            val scope = runCatching { element.jsonObject["scope"]?.jsonPrimitive?.contentOrNull }.getOrNull()
            scope == null || scope == PlanSnapshotEntity.WHOLE_PLAN
        }

        fun requireFields(rows: List<JsonElement>, fields: List<String>) {
            require(rows.all { row -> row is JsonObject && fields.all { row[it] is JsonPrimitive && row[it] !is JsonNull } }) {
                "Backup row is missing required fields"
            }
        }
        requireFields(profileElements, listOf("id", "name"))
        requireFields(goalElements, listOf("id", "name", "raceDate"))
        requireFields(workoutElements, listOf("id", "goalId", "scheduledDate", "workoutType"))
        requireFields(activityElements, listOf("id", "name", "type", "startDate", "distanceMeters", "movingTimeSec"))
        requireFields(dailyEntryElements, listOf("date"))
        requireFields(snapshotElements, listOf("id", "goalId", "createdAtEpochMs", "workoutsJson"))

        val profiles = profileElements.map { mapJsonToProfile(it.jsonObject) }
        val goals = goalElements.map { mapJsonToGoal(it.jsonObject) }
        val workouts = workoutElements.map { mapJsonToWorkout(it.jsonObject) }
        val activities = activityElements.map { mapJsonToActivity(it.jsonObject) }
        val dailyEntries = dailyEntryElements.map { mapJsonToDailyEntry(it.jsonObject) }
        val planSnapshots = snapshotElements.map { mapJsonToPlanSnapshot(it.jsonObject) }
        val messages = root["chatMessages"]?.jsonArray.orEmpty().map { element ->
            val o = element.jsonObject
            ChatMessageEntity(id = o.getValue("id").jsonPrimitive.content,
                sessionId = o.getValue("sessionId").jsonPrimitive.content,
                role = o.getValue("role").jsonPrimitive.content,
                content = o.getValue("content").jsonPrimitive.content,
                createdAt = o.getValue("createdAt").jsonPrimitive.long,
                activityId = o["activityId"]?.jsonPrimitive?.contentOrNull,
                cardsJson = o["cardsJson"]?.jsonPrimitive?.contentOrNull)
        }
        fun unique(values: List<String>) = values.all { it.isNotBlank() } && values.distinct().size == values.size
        require(profiles.size <= 1 && profiles.all { it.id == 1 }) { "Invalid profile" }
        require(unique(goals.map { it.id }) && unique(workouts.map { it.id }) &&
            unique(activities.map { it.id }) && unique(dailyEntries.map { it.date }) &&
            unique(messages.map { it.id })) { "Invalid or duplicate backup identifiers" }
        require(planSnapshots.all { it.id > 0 } && planSnapshots.map { it.id }.distinct().size == planSnapshots.size) { "Invalid snapshots" }
        require(planSnapshots.all { parseSnapshotJson(it.workoutsJson) != null }) { "Invalid snapshot contents" }
        val localActivityIds = activities.map { it.id }.toSet()
        val remoteIds = activities.mapNotNull { activity -> activity.serverId?.let { it to activity.id } }
        require(remoteIds.map { it.first }.distinct().size == remoteIds.size) { "Ambiguous remote activity identifiers" }
        val remoteToLocal = remoteIds.toMap()
        // Local identifiers take precedence; remap remote server IDs to local IDs,
        // and gracefully null out dangling references to deleted/pruned activities
        // so restores never abort.
        fun localActivityId(id: String?): String? = when {
            id == null -> null
            id in localActivityIds -> id
            else -> remoteToLocal[id]
        }
        val normalizedWorkouts = workouts.map { workout -> workout.copy(
            activityId = localActivityId(workout.activityId),
            suggestedActivityId = localActivityId(workout.suggestedActivityId),
            dismissedActivityId = localActivityId(workout.dismissedActivityId),
        ) }
        val normalizedSnapshots = planSnapshots.map { snapshot ->
            val rows = json.parseToJsonElement(snapshot.workoutsJson).jsonArray.map { row ->
                val fields = row.jsonObject.toMutableMap()
                for (key in listOf("activityId", "suggestedActivityId", "dismissedActivityId")) {
                    if (key in fields) {
                        val value = fields[key]
                        val id = if (value == null || value is JsonNull) null else value.jsonPrimitive.content
                        fields[key] = localActivityId(id)?.let(::JsonPrimitive) ?: JsonNull
                    }
                }
                JsonObject(fields)
            }
            snapshot.copy(workoutsJson = json.encodeToString(JsonArray.serializer(), JsonArray(rows)))
        }
        val analytics = root["analyticsSettings"]?.jsonObject
        // Validate all settings before replacing any tables.
        val ftp = analytics?.getValue("ftpWatts")?.jsonPrimitive?.int
        val autoFtp = analytics?.getValue("autoEstimateFtp")?.jsonPrimitive?.boolean
        val crossTraining = analytics?.getValue("includeCrossTraining")?.jsonPrimitive?.boolean
        val myWhoosh = analytics?.getValue("matchToMyWhoosh")?.jsonPrimitive?.boolean
        val correction = analytics?.getValue("effectiveVo2maxCorrection")?.jsonPrimitive?.double
        val loadMetric = analytics?.getValue("primaryLoadMetric")?.jsonPrimitive?.contentOrNull
        val effortMode = analytics?.getValue("effortCardMode")?.jsonPrimitive?.contentOrNull
        require(ftp == null || ftp >= 0) { "Invalid FTP" }
        require(correction == null || (correction.isFinite() && correction > 0)) { "Invalid calibration" }

        val parsedAnalytics = if (analytics == null) null else AnalyticsSettings(
            ftp!!, autoFtp!!, crossTraining!!, myWhoosh!!, correction!!, loadMetric!!, effortMode!!,
        )
        val normalizedMessages = messages.map { msg ->
            msg.copy(activityId = localActivityId(msg.activityId))
        }
        return PreparedBackup(profiles, goals, normalizedWorkouts, activities, dailyEntries, normalizedSnapshots, normalizedMessages, parsedAnalytics)
    }

    /** Apply only after sync has stopped and the durable restore marker has been set. */
    suspend fun applyPrepared(backup: PreparedBackup): Summary {
        val (profiles, goals, workouts, activities, dailyEntries, planSnapshots, messages, analytics) = backup
        db.withTransaction {
            db.syncQueueDao().clear()
            db.openHelper.writableDatabase.execSQL("DELETE FROM chat_messages")
            db.openHelper.writableDatabase.execSQL("DELETE FROM profile")
            profiles.firstOrNull()?.let {
                db.profileDao().upsert(it.copy(dirty = false))
            }

            db.goalDao().clear()
            for (g in goals) {
                db.goalDao().upsert(g.copy(isLocalOnly = true, dirty = false))
            }

            db.workoutDao().clear()
            if (workouts.isNotEmpty()) {
                db.workoutDao().upsertAll(workouts.map { it.copy(dirty = false) })
            }

            db.activityDao().clear()
            db.activitySyncCursorDao().clear()
            db.activitySyncCursorDao().clearAllUnseen()
            if (activities.isNotEmpty()) {
                db.activityDao().upsertAll(activities.map { it.copy(serverId = null, dirty = false) })
            }

            db.dailyEntryDao().clear()
            for (e in dailyEntries) {
                db.dailyEntryDao().upsert(e.copy(dirty = false))
            }

            db.chatDao().upsertAll(messages)
            db.openHelper.writableDatabase.execSQL("DELETE FROM plan_snapshots")
            for (s in planSnapshots) {
                db.planSnapshotDao().insertSnapshot(s)
            }
        }

        if (analytics != null && settings != null) {
            settings.setCyclingFtpSettings(analytics.ftp, analytics.autoFtp)
            settings.setIncludeCrossTraining(analytics.crossTraining)
            settings.setMatchToMyWhoosh(analytics.myWhoosh)
            settings.setEffectiveVo2maxCorrection(analytics.correction)
            settings.setPrimaryLoadMetric(analytics.loadMetric)
            settings.setEffortCardMode(analytics.effortMode)
        }
        return Summary(
            profilesCount = profiles.size,
            goalsCount = goals.size,
            workoutsCount = workouts.size,
            activitiesCount = activities.size,
            dailyEntriesCount = dailyEntries.size,
            planSnapshotsCount = planSnapshots.size,
        )
    }

    private fun readAllWorkouts(): List<WorkoutEntity> {
        val list = mutableListOf<WorkoutEntity>()
        val cursor = db.openHelper.readableDatabase.query("SELECT * FROM workouts ORDER BY scheduledDate ASC, sortIndex ASC")
        cursor.use { c ->
            while (c.moveToNext()) {
                list.add(cursorToWorkout(c))
            }
        }
        return list
    }

    private fun readAllDailyEntries(): List<DailyEntryEntity> {
        val list = mutableListOf<DailyEntryEntity>()
        val cursor = db.openHelper.readableDatabase.query("SELECT * FROM daily_entries ORDER BY date ASC")
        cursor.use { c ->
            while (c.moveToNext()) {
                list.add(cursorToDailyEntry(c))
            }
        }
        return list
    }

    /** Whole-plan undo history only; see the class note on targeted Move snapshots. */
    private fun readAllPlanSnapshots(): List<PlanSnapshotEntity> {
        val list = mutableListOf<PlanSnapshotEntity>()
        val cursor = db.openHelper.readableDatabase.query(
            "SELECT * FROM plan_snapshots WHERE scope = 'whole_plan' ORDER BY id ASC",
        )
        cursor.use { c ->
            while (c.moveToNext()) {
                list.add(cursorToPlanSnapshot(c))
            }
        }
        return list
    }

    // --- Cursor mappers ---

    private fun Cursor.optString(col: String): String? {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getString(idx) else null
    }

    private fun Cursor.reqString(col: String, default: String = ""): String {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getString(idx) else default
    }

    private fun Cursor.optInt(col: String): Int? {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getInt(idx) else null
    }

    private fun Cursor.reqInt(col: String, default: Int = 0): Int {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getInt(idx) else default
    }

    private fun Cursor.optLong(col: String): Long? {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getLong(idx) else null
    }

    private fun Cursor.reqLong(col: String, default: Long = 0L): Long {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getLong(idx) else default
    }

    private fun Cursor.optDouble(col: String): Double? {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getDouble(idx) else null
    }

    private fun Cursor.reqDouble(col: String, default: Double = 0.0): Double {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getDouble(idx) else default
    }

    private fun Cursor.reqBoolean(col: String, default: Boolean = false): Boolean {
        val idx = getColumnIndex(col)
        return if (idx >= 0 && !isNull(idx)) getInt(idx) == 1 else default
    }

    private fun cursorToWorkout(c: Cursor): WorkoutEntity {
        return WorkoutEntity(
            id = c.reqString("id"),
            goalId = c.reqString("goalId"),
            scheduledDate = c.reqLong("scheduledDate"),
            workoutType = c.reqString("workoutType"),
            phase = c.reqString("phase"),
            description = c.reqString("description"),
            targetDistanceKm = c.optDouble("targetDistanceKm"),
            targetPaceSecPerKm = c.optInt("targetPaceSecPerKm"),
            targetDurationSec = c.optInt("targetDurationSec"),
            isCompleted = c.reqBoolean("isCompleted"),
            completedAt = c.optLong("completedAt"),
            activityId = c.optString("activityId"),
            sortIndex = c.reqInt("sortIndex"),
            isDemo = c.reqBoolean("isDemo"),
            dirty = c.reqBoolean("dirty"),
            structuredStepsJson = c.optString("structuredStepsJson"),
            customName = c.optString("customName"),
            targetHrZone = c.optInt("targetHrZone"),
            targetHrMinBpm = c.optInt("targetHrMinBpm"),
            targetHrMaxBpm = c.optInt("targetHrMaxBpm"),
            targetPaceMinSecPerKm = c.optDouble("targetPaceMinSecPerKm"),
            targetPaceMaxSecPerKm = c.optDouble("targetPaceMaxSecPerKm"),
            webWorkoutType = c.optString("webWorkoutType"),
            webPhase = c.optString("webPhase"),
            targetPowerWatts = c.optInt("targetPowerWatts"),
            targetPowerMinWatts = c.optInt("targetPowerMinWatts"),
            targetPowerMaxWatts = c.optInt("targetPowerMaxWatts"),
            targetPowerZone = c.optInt("targetPowerZone"),
            targetFtpPercent = c.optInt("targetFtpPercent"),
            targetCadenceRpm = c.optInt("targetCadenceRpm"),
            targetRpe = c.optInt("targetRpe"),
            plannedTss = c.optDouble("plannedTss"),
            sport = c.reqString("sport", "RUN"),
            suggestedActivityId = c.optString("suggestedActivityId"),
            dismissedActivityId = c.optString("dismissedActivityId"),
            adaptationType = c.optString("adaptationType"),
            revision = c.optInt("revision"),
            scheduledDateLocal = c.optString("scheduledDateLocal"),
            scheduledDateSource = c.optString("scheduledDateSource"),
        )
    }

    private fun cursorToDailyEntry(c: Cursor): DailyEntryEntity {
        return DailyEntryEntity(
            date = c.reqString("date"),
            restingHr = c.optInt("restingHr"),
            hrvMs = c.optDouble("hrvMs"),
            sleepMinutes = c.optInt("sleepMinutes"),
            deepMinutes = c.optInt("deepMinutes"),
            remMinutes = c.optInt("remMinutes"),
            lightMinutes = c.optInt("lightMinutes"),
            exhaustionLevel = c.optInt("exhaustionLevel"),
            muscleSoreness = c.optInt("muscleSoreness"),
            stressLevel = c.optInt("stressLevel"),
            note = c.optString("note"),
            sourceRhr = c.optString("sourceRhr"),
            sourceHrv = c.optString("sourceHrv"),
            sourceSleep = c.optString("sourceSleep"),
            manuallyEdited = c.reqBoolean("manuallyEdited"),
            updatedAt = c.reqLong("updatedAt"),
            dirty = c.reqBoolean("dirty"),
            score = c.optDouble("score"),
            state = c.optString("state"),
            confidence = c.optString("confidence"),
            componentScoresJson = c.optString("componentScoresJson"),
        )
    }

    private fun cursorToPlanSnapshot(c: Cursor): PlanSnapshotEntity {
        return PlanSnapshotEntity(
            id = c.reqLong("id"),
            goalId = c.reqString("goalId"),
            createdAtEpochMs = c.reqLong("createdAtEpochMs"),
            workoutsJson = c.reqString("workoutsJson"),
        )
    }

    // --- JSON Builders & Parsers ---

    private fun mapProfileToJson(p: ProfileEntity): JsonObject = buildJsonObject {
        put("id", JsonPrimitive(p.id))
        put("name", JsonPrimitive(p.name))
        put("email", JsonPrimitive(p.email))
        put("sex", JsonPrimitive(p.sex))
        put("birthYear", JsonPrimitive(p.birthYear))
        put("weightKg", JsonPrimitive(p.weightKg))
        put("heightCm", JsonPrimitive(p.heightCm))
        put("hrMax", JsonPrimitive(p.hrMax))
        put("hrRest", JsonPrimitive(p.hrRest))
        put("hrZone1Max", JsonPrimitive(p.hrZone1Max))
        put("hrZone2Max", JsonPrimitive(p.hrZone2Max))
        put("hrZone3Max", JsonPrimitive(p.hrZone3Max))
        put("hrZone4Max", JsonPrimitive(p.hrZone4Max))
        put("hrZone5Max", JsonPrimitive(p.hrZone5Max))
        put("hrZone6Max", JsonPrimitive(p.hrZone6Max))
        put("hrZonesAuto", JsonPrimitive(p.hrZonesAuto))
        put("thresholdHr", JsonPrimitive(p.thresholdHr))
        put("thresholdPaceSecPerKm", JsonPrimitive(p.thresholdPaceSecPerKm))
        put("vdotCorrection", JsonPrimitive(p.vdotCorrection))
        p.manualVdot?.let { put("manualVdot", JsonPrimitive(it)) }
        put("autoEstimateVdot", JsonPrimitive(p.autoEstimateVdot))
        put("effectiveVo2maxCorrection", JsonPrimitive(p.effectiveVo2maxCorrection))
        put("dirty", JsonPrimitive(p.dirty))
    }

    private fun mapJsonToProfile(o: JsonObject): ProfileEntity = ProfileEntity(
        id = o["id"]?.jsonPrimitive?.int ?: 1,
        name = o["name"]?.jsonPrimitive?.contentOrNull ?: "RunFlow Athlete",
        email = o["email"]?.jsonPrimitive?.contentOrNull ?: "",
        sex = o["sex"]?.jsonPrimitive?.contentOrNull ?: "MALE",
        birthYear = o["birthYear"]?.jsonPrimitive?.int ?: 1995,
        weightKg = o["weightKg"]?.jsonPrimitive?.double ?: 72.0,
        heightCm = o["heightCm"]?.jsonPrimitive?.double ?: 178.0,
        hrMax = o["hrMax"]?.jsonPrimitive?.int ?: 192,
        hrRest = o["hrRest"]?.jsonPrimitive?.int ?: 52,
        hrZone1Max = o["hrZone1Max"]?.jsonPrimitive?.int ?: 130,
        hrZone2Max = o["hrZone2Max"]?.jsonPrimitive?.int ?: 148,
        hrZone3Max = o["hrZone3Max"]?.jsonPrimitive?.int ?: 160,
        hrZone4Max = o["hrZone4Max"]?.jsonPrimitive?.int ?: 170,
        hrZone5Max = o["hrZone5Max"]?.jsonPrimitive?.int ?: 178,
        hrZone6Max = o["hrZone6Max"]?.jsonPrimitive?.int ?: 187,
        hrZonesAuto = o["hrZonesAuto"]?.jsonPrimitive?.boolean ?: true,
        thresholdHr = o["thresholdHr"]?.jsonPrimitive?.int ?: 172,
        thresholdPaceSecPerKm = o["thresholdPaceSecPerKm"]?.jsonPrimitive?.int ?: 275,
        manualVdot = o["manualVdot"]?.jsonPrimitive?.doubleOrNull?.takeIf { it in 20.0..85.0 },
        autoEstimateVdot = o["autoEstimateVdot"]?.jsonPrimitive?.boolean ?: true,
        vdotCorrection = o["vdotCorrection"]?.jsonPrimitive?.double ?: 1.0,
        effectiveVo2maxCorrection = o["effectiveVo2maxCorrection"]?.jsonPrimitive?.double ?: 1.0,
        dirty = o["dirty"]?.jsonPrimitive?.boolean ?: false,
    )

    private fun mapGoalToJson(g: GoalEntity): JsonObject = buildJsonObject {
        put("id", JsonPrimitive(g.id))
        put("name", JsonPrimitive(g.name))
        put("raceType", JsonPrimitive(g.raceType))
        put("raceDate", JsonPrimitive(g.raceDate))
        g.targetTimeSec?.let { put("targetTimeSec", JsonPrimitive(it)) }
        put("weeklyKmGoal", JsonPrimitive(g.weeklyKmGoal))
        put("planWeeks", JsonPrimitive(g.planWeeks))
        put("runsPerWeek", JsonPrimitive(g.runsPerWeek))
        put("strengthPerWeek", JsonPrimitive(g.strengthPerWeek))
        put("longRunDay", JsonPrimitive(g.longRunDay))
        put("workoutDay", JsonPrimitive(g.workoutDay))
        put("restDays", JsonPrimitive(g.restDays))
        put("taperWeeks", JsonPrimitive(g.taperWeeks))
        g.vdotAtCreation?.let { put("vdotAtCreation", JsonPrimitive(it)) }
        put("isActive", JsonPrimitive(g.isActive))
        put("createdAt", JsonPrimitive(g.createdAt))
        g.completedAt?.let { put("completedAt", JsonPrimitive(it)) }
        g.customDistanceKm?.let { put("customDistanceKm", JsonPrimitive(it)) }
        put("isDemo", JsonPrimitive(g.isDemo))
        g.planStartDate?.let { put("planStartDate", JsonPrimitive(it)) }
        put("isLocalOnly", JsonPrimitive(g.isLocalOnly))
        put("dirty", JsonPrimitive(g.dirty))
        g.creationMode?.let { put("creationMode", JsonPrimitive(it)) }
        g.guidanceLevel?.let { put("guidanceLevel", JsonPrimitive(it)) }
        g.ftpAtCreation?.let { put("ftpAtCreation", JsonPrimitive(it)) }
        g.swimCssAtCreation?.let { put("swimCssAtCreation", JsonPrimitive(it)) }
        g.phaseBlocksJson?.let { put("phaseBlocksJson", JsonPrimitive(it)) }
        g.planRevision?.let { put("planRevision", JsonPrimitive(it)) }
        g.raceDateLocal?.let { put("raceDateLocal", JsonPrimitive(it)) }
        g.raceDateSource?.let { put("raceDateSource", JsonPrimitive(it)) }
        g.planStartDateLocal?.let { put("planStartDateLocal", JsonPrimitive(it)) }
        g.planStartDateSource?.let { put("planStartDateSource", JsonPrimitive(it)) }
        put("requireWorkoutRevisions", JsonPrimitive(g.requireWorkoutRevisions))
        put("revisionedMoveAvailable", JsonPrimitive(g.revisionedMoveAvailable))
    }

    private fun mapJsonToGoal(o: JsonObject): GoalEntity = GoalEntity(
        id = o["id"]?.jsonPrimitive?.contentOrNull ?: "",
        name = o["name"]?.jsonPrimitive?.contentOrNull ?: "",
        raceType = sanitizeRaceType(o["raceType"]?.jsonPrimitive?.contentOrNull),
        raceDate = o["raceDate"]?.jsonPrimitive?.long ?: 0L,
        targetTimeSec = o["targetTimeSec"]?.jsonPrimitive?.intOrNull,
        weeklyKmGoal = o["weeklyKmGoal"]?.jsonPrimitive?.double ?: 0.0,
        planWeeks = o["planWeeks"]?.jsonPrimitive?.int ?: 0,
        runsPerWeek = o["runsPerWeek"]?.jsonPrimitive?.int ?: 0,
        strengthPerWeek = o["strengthPerWeek"]?.jsonPrimitive?.int ?: 0,
        longRunDay = o["longRunDay"]?.jsonPrimitive?.int ?: 7,
        workoutDay = o["workoutDay"]?.jsonPrimitive?.int ?: 2,
        restDays = o["restDays"]?.jsonPrimitive?.contentOrNull ?: "",
        taperWeeks = o["taperWeeks"]?.jsonPrimitive?.int ?: 0,
        vdotAtCreation = o["vdotAtCreation"]?.jsonPrimitive?.doubleOrNull,
        isActive = o["isActive"]?.jsonPrimitive?.boolean ?: false,
        createdAt = o["createdAt"]?.jsonPrimitive?.long ?: 0L,
        completedAt = o["completedAt"]?.jsonPrimitive?.longOrNull,
        customDistanceKm = o["customDistanceKm"]?.jsonPrimitive?.doubleOrNull,
        isDemo = o["isDemo"]?.jsonPrimitive?.boolean ?: false,
        planStartDate = o["planStartDate"]?.jsonPrimitive?.longOrNull,
        isLocalOnly = o["isLocalOnly"]?.jsonPrimitive?.boolean ?: true,
        dirty = o["dirty"]?.jsonPrimitive?.boolean ?: false,
        creationMode = o["creationMode"]?.jsonPrimitive?.contentOrNull,
        guidanceLevel = o["guidanceLevel"]?.jsonPrimitive?.contentOrNull,
        ftpAtCreation = o["ftpAtCreation"]?.jsonPrimitive?.intOrNull,
        swimCssAtCreation = o["swimCssAtCreation"]?.jsonPrimitive?.intOrNull,
        phaseBlocksJson = o["phaseBlocksJson"]?.jsonPrimitive?.contentOrNull,
        planRevision = o["planRevision"]?.jsonPrimitive?.intOrNull,
        raceDateLocal = o["raceDateLocal"]?.jsonPrimitive?.contentOrNull,
        raceDateSource = o["raceDateSource"]?.jsonPrimitive?.contentOrNull,
        planStartDateLocal = o["planStartDateLocal"]?.jsonPrimitive?.contentOrNull,
        planStartDateSource = o["planStartDateSource"]?.jsonPrimitive?.contentOrNull,
        requireWorkoutRevisions = o["requireWorkoutRevisions"]?.jsonPrimitive?.booleanOrNull ?: false,
        revisionedMoveAvailable = o["revisionedMoveAvailable"]?.jsonPrimitive?.booleanOrNull ?: false,
    )

    private fun mapWorkoutToJson(w: WorkoutEntity): JsonObject = buildJsonObject {
        put("id", JsonPrimitive(w.id))
        put("goalId", JsonPrimitive(w.goalId))
        put("scheduledDate", JsonPrimitive(w.scheduledDate))
        put("workoutType", JsonPrimitive(w.workoutType))
        put("phase", JsonPrimitive(w.phase))
        put("description", JsonPrimitive(w.description))
        w.targetDistanceKm?.let { put("targetDistanceKm", JsonPrimitive(it)) }
        w.targetPaceSecPerKm?.let { put("targetPaceSecPerKm", JsonPrimitive(it)) }
        w.targetDurationSec?.let { put("targetDurationSec", JsonPrimitive(it)) }
        put("isCompleted", JsonPrimitive(w.isCompleted))
        w.completedAt?.let { put("completedAt", JsonPrimitive(it)) }
        w.activityId?.let { put("activityId", JsonPrimitive(it)) }
        put("sortIndex", JsonPrimitive(w.sortIndex))
        put("isDemo", JsonPrimitive(w.isDemo))
        put("dirty", JsonPrimitive(w.dirty))
        w.structuredStepsJson?.let { put("structuredStepsJson", JsonPrimitive(it)) }
        w.customName?.let { put("customName", JsonPrimitive(it)) }
        w.targetHrZone?.let { put("targetHrZone", JsonPrimitive(it)) }
        w.targetHrMinBpm?.let { put("targetHrMinBpm", JsonPrimitive(it)) }
        w.targetHrMaxBpm?.let { put("targetHrMaxBpm", JsonPrimitive(it)) }
        w.targetPaceMinSecPerKm?.let { put("targetPaceMinSecPerKm", JsonPrimitive(it)) }
        w.targetPaceMaxSecPerKm?.let { put("targetPaceMaxSecPerKm", JsonPrimitive(it)) }
        w.webWorkoutType?.let { put("webWorkoutType", JsonPrimitive(it)) }
        w.webPhase?.let { put("webPhase", JsonPrimitive(it)) }
        w.targetPowerWatts?.let { put("targetPowerWatts", JsonPrimitive(it)) }
        w.targetPowerMinWatts?.let { put("targetPowerMinWatts", JsonPrimitive(it)) }
        w.targetPowerMaxWatts?.let { put("targetPowerMaxWatts", JsonPrimitive(it)) }
        w.targetPowerZone?.let { put("targetPowerZone", JsonPrimitive(it)) }
        w.targetFtpPercent?.let { put("targetFtpPercent", JsonPrimitive(it)) }
        w.targetCadenceRpm?.let { put("targetCadenceRpm", JsonPrimitive(it)) }
        w.targetRpe?.let { put("targetRpe", JsonPrimitive(it)) }
        w.plannedTss?.let { put("plannedTss", JsonPrimitive(it)) }
        put("sport", JsonPrimitive(w.sport))
        w.suggestedActivityId?.let { put("suggestedActivityId", JsonPrimitive(it)) }
        w.dismissedActivityId?.let { put("dismissedActivityId", JsonPrimitive(it)) }
        w.adaptationType?.let { put("adaptationType", JsonPrimitive(it)) }
        w.revision?.let { put("revision", JsonPrimitive(it)) }
        w.scheduledDateLocal?.let { put("scheduledDateLocal", JsonPrimitive(it)) }
        w.scheduledDateSource?.let { put("scheduledDateSource", JsonPrimitive(it)) }
    }

    private fun mapJsonToWorkout(o: JsonObject): WorkoutEntity = WorkoutEntity(
        id = o["id"]?.jsonPrimitive?.contentOrNull ?: "",
        goalId = o["goalId"]?.jsonPrimitive?.contentOrNull ?: "",
        scheduledDate = o["scheduledDate"]?.jsonPrimitive?.long ?: 0L,
        workoutType = o["workoutType"]?.jsonPrimitive?.contentOrNull ?: "EASY",
        phase = o["phase"]?.jsonPrimitive?.contentOrNull ?: "BASE",
        description = o["description"]?.jsonPrimitive?.contentOrNull ?: "",
        targetDistanceKm = o["targetDistanceKm"]?.jsonPrimitive?.doubleOrNull,
        targetPaceSecPerKm = o["targetPaceSecPerKm"]?.jsonPrimitive?.intOrNull,
        targetDurationSec = o["targetDurationSec"]?.jsonPrimitive?.intOrNull,
        isCompleted = o["isCompleted"]?.jsonPrimitive?.boolean ?: false,
        completedAt = o["completedAt"]?.jsonPrimitive?.longOrNull,
        activityId = o["activityId"]?.jsonPrimitive?.contentOrNull,
        sortIndex = o["sortIndex"]?.jsonPrimitive?.int ?: 0,
        isDemo = o["isDemo"]?.jsonPrimitive?.boolean ?: false,
        dirty = o["dirty"]?.jsonPrimitive?.boolean ?: false,
        structuredStepsJson = o["structuredStepsJson"]?.jsonPrimitive?.contentOrNull,
        customName = o["customName"]?.jsonPrimitive?.contentOrNull,
        targetHrZone = o["targetHrZone"]?.jsonPrimitive?.intOrNull,
        targetHrMinBpm = o["targetHrMinBpm"]?.jsonPrimitive?.intOrNull,
        targetHrMaxBpm = o["targetHrMaxBpm"]?.jsonPrimitive?.intOrNull,
        targetPaceMinSecPerKm = o["targetPaceMinSecPerKm"]?.jsonPrimitive?.doubleOrNull,
        targetPaceMaxSecPerKm = o["targetPaceMaxSecPerKm"]?.jsonPrimitive?.doubleOrNull,
        webWorkoutType = o["webWorkoutType"]?.jsonPrimitive?.contentOrNull,
        webPhase = o["webPhase"]?.jsonPrimitive?.contentOrNull,
        targetPowerWatts = o["targetPowerWatts"]?.jsonPrimitive?.intOrNull,
        targetPowerMinWatts = o["targetPowerMinWatts"]?.jsonPrimitive?.intOrNull,
        targetPowerMaxWatts = o["targetPowerMaxWatts"]?.jsonPrimitive?.intOrNull,
        targetPowerZone = o["targetPowerZone"]?.jsonPrimitive?.intOrNull,
        targetFtpPercent = o["targetFtpPercent"]?.jsonPrimitive?.intOrNull,
        targetCadenceRpm = o["targetCadenceRpm"]?.jsonPrimitive?.intOrNull,
        targetRpe = o["targetRpe"]?.jsonPrimitive?.intOrNull,
        plannedTss = o["plannedTss"]?.jsonPrimitive?.doubleOrNull,
        sport = o["sport"]?.jsonPrimitive?.contentOrNull ?: "RUN",
        suggestedActivityId = o["suggestedActivityId"]?.jsonPrimitive?.contentOrNull,
        dismissedActivityId = o["dismissedActivityId"]?.jsonPrimitive?.contentOrNull,
        adaptationType = o["adaptationType"]?.jsonPrimitive?.contentOrNull,
        revision = o["revision"]?.jsonPrimitive?.intOrNull,
        scheduledDateLocal = o["scheduledDateLocal"]?.jsonPrimitive?.contentOrNull,
        scheduledDateSource = o["scheduledDateSource"]?.jsonPrimitive?.contentOrNull,
    )

    private fun mapActivityToJson(a: ActivityEntity): JsonObject = buildJsonObject {
        put("id", JsonPrimitive(a.id))
        put("name", JsonPrimitive(a.name))
        put("type", JsonPrimitive(a.type))
        put("startDate", JsonPrimitive(a.startDate))
        put("distanceMeters", JsonPrimitive(a.distanceMeters))
        put("movingTimeSec", JsonPrimitive(a.movingTimeSec))
        a.averageHr?.let { put("averageHr", JsonPrimitive(it)) }
        a.maxHr?.let { put("maxHr", JsonPrimitive(it)) }
        a.averageCadence?.let { put("averageCadence", JsonPrimitive(it)) }
        put("totalElevation", JsonPrimitive(a.totalElevation))
        a.calories?.let { put("calories", JsonPrimitive(it)) }
        put("trimp", JsonPrimitive(a.trimp))
        a.trainingType?.let { put("trainingType", JsonPrimitive(it)) }
        put("hrZone1Sec", JsonPrimitive(a.hrZone1Sec))
        put("hrZone2Sec", JsonPrimitive(a.hrZone2Sec))
        put("hrZone3Sec", JsonPrimitive(a.hrZone3Sec))
        put("hrZone4Sec", JsonPrimitive(a.hrZone4Sec))
        put("hrZone5Sec", JsonPrimitive(a.hrZone5Sec))
        put("hrZone6Sec", JsonPrimitive(a.hrZone6Sec))
        put("hrZone7Sec", JsonPrimitive(a.hrZone7Sec))
        a.estimatedVdot?.let { put("estimatedVdot", JsonPrimitive(it)) }
        a.routeJson?.let { put("routeJson", JsonPrimitive(it)) }
        a.lapsJson?.let { put("lapsJson", JsonPrimitive(it)) }
        a.streamsJson?.let { put("streamsJson", JsonPrimitive(it)) }
        a.notes?.let { put("notes", JsonPrimitive(it)) }
        a.serverId?.let { put("serverId", JsonPrimitive(it)) }
        put("recordedLocally", JsonPrimitive(a.recordedLocally))
        a.stravaId?.let { put("stravaId", JsonPrimitive(it)) }
        put("updatedAt", JsonPrimitive(a.updatedAt))
        put("dirty", JsonPrimitive(a.dirty))
        put("isDemo", JsonPrimitive(a.isDemo))
        a.hcRecordId?.let { put("hcRecordId", JsonPrimitive(it)) }
        a.hcExportedRecordId?.let { put("hcExportedRecordId", JsonPrimitive(it)) }
        a.hcSourceSnapshotJson?.let { put("hcSourceSnapshotJson", JsonPrimitive(it)) }
        a.intervalsActivityId?.let { put("intervalsActivityId", JsonPrimitive(it)) }
        a.averageWatts?.let { put("averageWatts", JsonPrimitive(it)) }
        a.weightedAverageWatts?.let { put("weightedAverageWatts", JsonPrimitive(it)) }
        a.maxWatts?.let { put("maxWatts", JsonPrimitive(it)) }
        put("deviceWatts", JsonPrimitive(a.deviceWatts))
        a.npWatts?.let { put("npWatts", JsonPrimitive(it)) }
        a.intensityFactor?.let { put("intensityFactor", JsonPrimitive(it)) }
        a.variabilityIndex?.let { put("variabilityIndex", JsonPrimitive(it)) }
        a.bikeTss?.let { put("bikeTss", JsonPrimitive(it)) }
        a.efficiencyFactor?.let { put("efficiencyFactor", JsonPrimitive(it)) }
        a.aerobicDecoupling?.let { put("aerobicDecoupling", JsonPrimitive(it)) }
        put("powerZone1Sec", JsonPrimitive(a.powerZone1Sec))
        put("powerZone2Sec", JsonPrimitive(a.powerZone2Sec))
        put("powerZone3Sec", JsonPrimitive(a.powerZone3Sec))
        put("powerZone4Sec", JsonPrimitive(a.powerZone4Sec))
        put("powerZone5Sec", JsonPrimitive(a.powerZone5Sec))
        put("powerZone6Sec", JsonPrimitive(a.powerZone6Sec))
        put("powerZone7Sec", JsonPrimitive(a.powerZone7Sec))
    }

    private fun mapJsonToActivity(o: JsonObject): ActivityEntity = ActivityEntity(
        id = o["id"]?.jsonPrimitive?.contentOrNull ?: "",
        name = o["name"]?.jsonPrimitive?.contentOrNull ?: "",
        type = com.runflow2.app.data.sync.localTypeFromServer(o["type"]?.jsonPrimitive?.contentOrNull),
        startDate = o["startDate"]?.jsonPrimitive?.long ?: 0L,
        distanceMeters = o["distanceMeters"]?.jsonPrimitive?.double ?: 0.0,
        movingTimeSec = o["movingTimeSec"]?.jsonPrimitive?.int ?: 0,
        averageHr = o["averageHr"]?.jsonPrimitive?.doubleOrNull,
        maxHr = o["maxHr"]?.jsonPrimitive?.intOrNull,
        averageCadence = o["averageCadence"]?.jsonPrimitive?.doubleOrNull,
        totalElevation = o["totalElevation"]?.jsonPrimitive?.double ?: 0.0,
        calories = o["calories"]?.jsonPrimitive?.intOrNull,
        trimp = o["trimp"]?.jsonPrimitive?.double ?: 0.0,
        trainingType = o["trainingType"]?.jsonPrimitive?.contentOrNull,
        hrZone1Sec = o["hrZone1Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone2Sec = o["hrZone2Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone3Sec = o["hrZone3Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone4Sec = o["hrZone4Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone5Sec = o["hrZone5Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone6Sec = o["hrZone6Sec"]?.jsonPrimitive?.int ?: 0,
        hrZone7Sec = o["hrZone7Sec"]?.jsonPrimitive?.int ?: 0,
        estimatedVdot = o["estimatedVdot"]?.jsonPrimitive?.doubleOrNull,
        routeJson = o["routeJson"]?.jsonPrimitive?.contentOrNull,
        lapsJson = o["lapsJson"]?.jsonPrimitive?.contentOrNull,
        streamsJson = o["streamsJson"]?.jsonPrimitive?.contentOrNull,
        notes = o["notes"]?.jsonPrimitive?.contentOrNull,
        serverId = o["serverId"]?.jsonPrimitive?.contentOrNull,
        stravaId = o["stravaId"]?.jsonPrimitive?.contentOrNull?.takeIf { (it.toLongOrNull() ?: 0L) > 0L },
        recordedLocally = o["recordedLocally"]?.jsonPrimitive?.boolean ?: (
            o["serverId"]?.jsonPrimitive?.contentOrNull != o["id"]?.jsonPrimitive?.contentOrNull &&
                o["hcRecordId"] == null && o["intervalsActivityId"] == null &&
                o["isDemo"]?.jsonPrimitive?.boolean != true
            ),
        updatedAt = o["updatedAt"]?.jsonPrimitive?.long ?: 0L,
        dirty = o["dirty"]?.jsonPrimitive?.boolean ?: false,
        isDemo = o["isDemo"]?.jsonPrimitive?.boolean ?: false,
        hcRecordId = o["hcRecordId"]?.jsonPrimitive?.contentOrNull,
        // Never restore device-specific Health Connect export IDs onto another device/install.
        hcExportedRecordId = null,
        hcSourceSnapshotJson = o["hcSourceSnapshotJson"]?.jsonPrimitive?.contentOrNull,
        intervalsActivityId = o["intervalsActivityId"]?.jsonPrimitive?.contentOrNull,
        averageWatts = o["averageWatts"]?.jsonPrimitive?.doubleOrNull,
        weightedAverageWatts = o["weightedAverageWatts"]?.jsonPrimitive?.doubleOrNull,
        maxWatts = o["maxWatts"]?.jsonPrimitive?.doubleOrNull,
        deviceWatts = o["deviceWatts"]?.jsonPrimitive?.boolean ?: false,
        npWatts = o["npWatts"]?.jsonPrimitive?.doubleOrNull,
        intensityFactor = o["intensityFactor"]?.jsonPrimitive?.doubleOrNull,
        variabilityIndex = o["variabilityIndex"]?.jsonPrimitive?.doubleOrNull,
        bikeTss = o["bikeTss"]?.jsonPrimitive?.doubleOrNull,
        efficiencyFactor = o["efficiencyFactor"]?.jsonPrimitive?.doubleOrNull,
        aerobicDecoupling = o["aerobicDecoupling"]?.jsonPrimitive?.doubleOrNull,
        powerZone1Sec = o["powerZone1Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone2Sec = o["powerZone2Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone3Sec = o["powerZone3Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone4Sec = o["powerZone4Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone5Sec = o["powerZone5Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone6Sec = o["powerZone6Sec"]?.jsonPrimitive?.int ?: 0,
        powerZone7Sec = o["powerZone7Sec"]?.jsonPrimitive?.int ?: 0,
    )

    private fun mapDailyEntryToJson(e: DailyEntryEntity): JsonObject = buildJsonObject {
        put("date", JsonPrimitive(e.date))
        e.restingHr?.let { put("restingHr", JsonPrimitive(it)) }
        e.hrvMs?.let { put("hrvMs", JsonPrimitive(it)) }
        e.sleepMinutes?.let { put("sleepMinutes", JsonPrimitive(it)) }
        e.deepMinutes?.let { put("deepMinutes", JsonPrimitive(it)) }
        e.remMinutes?.let { put("remMinutes", JsonPrimitive(it)) }
        e.lightMinutes?.let { put("lightMinutes", JsonPrimitive(it)) }
        e.exhaustionLevel?.let { put("exhaustionLevel", JsonPrimitive(it)) }
        e.muscleSoreness?.let { put("muscleSoreness", JsonPrimitive(it)) }
        e.stressLevel?.let { put("stressLevel", JsonPrimitive(it)) }
        e.note?.let { put("note", JsonPrimitive(it)) }
        e.sourceRhr?.let { put("sourceRhr", JsonPrimitive(it)) }
        e.sourceHrv?.let { put("sourceHrv", JsonPrimitive(it)) }
        e.sourceSleep?.let { put("sourceSleep", JsonPrimitive(it)) }
        put("manuallyEdited", JsonPrimitive(e.manuallyEdited))
        put("updatedAt", JsonPrimitive(e.updatedAt))
        put("dirty", JsonPrimitive(e.dirty))
        e.score?.let { put("score", JsonPrimitive(it)) }
        e.state?.let { put("state", JsonPrimitive(it)) }
        e.confidence?.let { put("confidence", JsonPrimitive(it)) }
        e.componentScoresJson?.let { put("componentScoresJson", JsonPrimitive(it)) }
    }

    private fun mapJsonToDailyEntry(o: JsonObject): DailyEntryEntity = DailyEntryEntity(
        date = o["date"]?.jsonPrimitive?.contentOrNull ?: "",
        restingHr = o["restingHr"]?.jsonPrimitive?.intOrNull,
        hrvMs = o["hrvMs"]?.jsonPrimitive?.doubleOrNull,
        sleepMinutes = o["sleepMinutes"]?.jsonPrimitive?.intOrNull,
        deepMinutes = o["deepMinutes"]?.jsonPrimitive?.intOrNull,
        remMinutes = o["remMinutes"]?.jsonPrimitive?.intOrNull,
        lightMinutes = o["lightMinutes"]?.jsonPrimitive?.intOrNull,
        exhaustionLevel = o["exhaustionLevel"]?.jsonPrimitive?.intOrNull,
        muscleSoreness = o["muscleSoreness"]?.jsonPrimitive?.intOrNull,
        stressLevel = o["stressLevel"]?.jsonPrimitive?.intOrNull,
        note = o["note"]?.jsonPrimitive?.contentOrNull,
        sourceRhr = o["sourceRhr"]?.jsonPrimitive?.contentOrNull,
        sourceHrv = o["sourceHrv"]?.jsonPrimitive?.contentOrNull,
        sourceSleep = o["sourceSleep"]?.jsonPrimitive?.contentOrNull,
        manuallyEdited = o["manuallyEdited"]?.jsonPrimitive?.boolean ?: false,
        updatedAt = o["updatedAt"]?.jsonPrimitive?.long ?: 0L,
        dirty = o["dirty"]?.jsonPrimitive?.boolean ?: false,
        score = o["score"]?.jsonPrimitive?.doubleOrNull,
        state = o["state"]?.jsonPrimitive?.contentOrNull,
        confidence = o["confidence"]?.jsonPrimitive?.contentOrNull,
        componentScoresJson = o["componentScoresJson"]?.jsonPrimitive?.contentOrNull,
    )

    private fun mapPlanSnapshotToJson(s: PlanSnapshotEntity): JsonObject = buildJsonObject {
        put("id", JsonPrimitive(s.id))
        put("goalId", JsonPrimitive(s.goalId))
        put("createdAtEpochMs", JsonPrimitive(s.createdAtEpochMs))
        put("workoutsJson", JsonPrimitive(s.workoutsJson))
    }

    private fun mapJsonToPlanSnapshot(o: JsonObject): PlanSnapshotEntity = PlanSnapshotEntity(
        id = o["id"]?.jsonPrimitive?.long ?: 0L,
        goalId = o["goalId"]?.jsonPrimitive?.contentOrNull ?: "",
        createdAtEpochMs = o["createdAtEpochMs"]?.jsonPrimitive?.long ?: 0L,
        workoutsJson = o["workoutsJson"]?.jsonPrimitive?.contentOrNull ?: "[]",
    )
}
