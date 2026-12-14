package com.runflow2.app.data.health

import android.content.Context
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ElevationGainedRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.data.repo.SettingsRepository
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.reflect.KClass
import kotlin.math.roundToLong

/** Health Connect integration: reads runs & daily recovery metrics, and optionally exports recorded workouts. */
class HealthConnectManager(
    private val appContext: Context,
    private val repository: RunFlowRepository,
    private val settings: SettingsRepository,
) {

    /** Serializes imports across Settings, SyncWorker and startup callers. */
    private val importMutex = Mutex()

    internal suspend fun <T> pauseForRestore(block: suspend () -> T): T = importMutex.withLock { block() }

    /** Run-import read permissions: the session plus the metrics read from its window. */
    val activityPermissions = setOf(
        HealthPermission.getReadPermission(ExerciseSessionRecord::class),
        HealthPermission.getReadPermission(DistanceRecord::class),
        HealthPermission.getReadPermission(StepsRecord::class),
        HealthPermission.getReadPermission(HeartRateRecord::class),
        HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class),
        HealthPermission.getReadPermission(ElevationGainedRecord::class),
    )

    /** Daily recovery metric read permissions (resting HR / HRV / sleep → readiness inputs). */
    val healthPermissions = setOf(
        HealthPermission.getReadPermission(RestingHeartRateRecord::class),
        HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class),
        HealthPermission.getReadPermission(SleepSessionRecord::class),
    )

    /** The read permissions the import needs — also the request set in Settings. */
    val permissions = activityPermissions + healthPermissions

    /** Optional write permissions for pushing phone-recorded workouts (e.g. so Strava picks them up). */
    val exportPermissions = setOf(
        HealthPermission.getWritePermission(ExerciseSessionRecord::class),
        HealthPermission.PERMISSION_WRITE_EXERCISE_ROUTE,
        HealthPermission.getWritePermission(DistanceRecord::class),
        HealthPermission.getWritePermission(TotalCaloriesBurnedRecord::class),
        HealthPermission.getWritePermission(ElevationGainedRecord::class),
    )

    suspend fun hasExportPermissions(client: HealthConnectClient): Boolean =
        grantedPermissionsOrNull(client)?.contains(HealthPermission.getWritePermission(ExerciseSessionRecord::class)) == true

    suspend fun missingExportPermissionsOrNull(client: HealthConnectClient): Set<String>? =
        grantedPermissionsOrNull(client)?.let { granted -> exportPermissions - granted }

    sealed interface ExportResult {
        data class Exported(val recordId: String, val includedRoute: Boolean) : ExportResult
        data object Skipped : ExportResult
        data object NoPermission : ExportResult
        data object Unavailable : ExportResult
        data class Failed(val message: String) : ExportResult
    }

    sealed interface Availability {
        data object Available : Availability
        /** Not installed / needs setup on this device. */
        data object Unavailable : Availability
    }

    /** Supported multi-sport ExerciseSession types mapped to RunFlow activity types. */
    private fun mapExerciseType(exerciseType: Int): String? = when (exerciseType) {
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
        ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL -> "RUN"
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING,
        ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY -> "RIDE"
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER,
        ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL -> "SWIM"
        ExerciseSessionRecord.EXERCISE_TYPE_WALKING -> "WALK"
        ExerciseSessionRecord.EXERCISE_TYPE_HIKING -> "HIKE"
        ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
        ExerciseSessionRecord.EXERCISE_TYPE_WEIGHTLIFTING,
        ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING -> "WORKOUT"
        else -> null
    }

    fun availability(): Availability {
        val status = runCatching { HealthConnectClient.getSdkStatus(appContext) }
            .onFailure { AppLog.w(TAG, "availability check failed (${it.javaClass.simpleName})") }
            .getOrNull()
        return if (status == HealthConnectClient.SDK_AVAILABLE) {
            Availability.Available
        } else {
            Availability.Unavailable
        }
    }

    fun clientOrNull(): HealthConnectClient? =
        if (availability() == Availability.Available) {
            runCatching { HealthConnectClient.getOrCreate(appContext) }
                .onFailure { AppLog.w(TAG, "client unavailable (${it.javaClass.simpleName})") }
                .getOrNull()
        } else null

    suspend fun grantedPermissionsOrNull(client: HealthConnectClient): Set<String>? =
        try {
            client.permissionController.getGrantedPermissions()
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            AppLog.w(TAG, "permission query failed (${t.javaClass.simpleName})")
            null
        }

    suspend fun optionalPermissionsOrEmpty(client: HealthConnectClient): Set<String> =
        try {
            optionalPermissions(client)
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            AppLog.w(TAG, "feature query failed (${t.javaClass.simpleName})")
            emptySet()
        }

    /** True when the FULL set is granted — the Settings screen's granted indicator. */
    suspend fun hasAllPermissions(client: HealthConnectClient): Boolean =
        grantedPermissionsOrNull(client)?.containsAll(permissions) == true

    sealed interface ImportResult {
        data class Imported(val imported: Int, val duplicates: Int) : ImportResult
        data object NoPermission : ImportResult
        data object Unavailable : ImportResult
        data class Failed(val message: String) : ImportResult
    }

    /** First-ever import reach-back. */

    /** Runs the import when the run toggle or any metric toggle is enabled; cheap no-op otherwise. */
    suspend fun importIfEnabled(): ImportResult {
        val s = settings.settingsOnce()
        if (!s.healthConnectImportEnabled && !s.hcRestingHrEnabled && !s.hcHrvEnabled && !s.hcSleepEnabled) {
            return ImportResult.Unavailable
        }
        return importInternal(
            runs = s.healthConnectImportEnabled,
            restingHr = s.hcRestingHrEnabled,
            hrv = s.hcHrvEnabled,
            sleep = s.hcSleepEnabled,
        )
    }

    /**
     * Reads sessions from Health Connect and stores every new one as
     * a local activity. Idempotent:
     * the record id + fuzzy duplicate check make re-runs free of duplicates.
     */
    suspend fun importRuns(nowMs: Long = System.currentTimeMillis()): ImportResult =
        importInternal(runs = true, restingHr = false, hrv = false, sleep = false, nowMs = nowMs)

    /**
     * Reads the daily recovery metrics the hc*Enabled toggles ask for into the
     * daily_entries table. Gated per metric type on its own Health Connect
     * permission — a device that writes only sleep must not block the
     * resting-HR import.
     */
    suspend fun importDailyMetrics(nowMs: Long = System.currentTimeMillis()): ImportResult {
        val s = settings.settingsOnce()
        return importInternal(
            runs = false,
            restingHr = s.hcRestingHrEnabled,
            hrv = s.hcHrvEnabled,
            sleep = s.hcSleepEnabled,
            nowMs = nowMs,
        )
    }

    /**
     * One mutex-serialized pass over everything requested. Runs and daily
     * metrics share the window derived from healthConnectLastImportAt and a
     * single combined last-import summary ("2 imported · RHR 30d · sleep 28d")
     * so interleaved imports can't overwrite each other's summary.
     */
    private suspend fun importInternal(
        runs: Boolean,
        restingHr: Boolean,
        hrv: Boolean,
        sleep: Boolean,
        nowMs: Long = System.currentTimeMillis(),
    ): ImportResult = withContext(Dispatchers.IO) {
        val client = clientOrNull() ?: run {
            AppLog.d(TAG, "import skipped — Health Connect unavailable")
            return@withContext ImportResult.Unavailable
        }

        // Serialize all callers (Settings toggle, "Import now", SyncWorker):
        // two concurrent imports would both pass the record-id check before
        // either commits, inserting the same run twice — locally and, when
        // signed in, on the server. Daily metrics share the lock so the
        // shared window and summary can't race either.
        importMutex.withLock {
            try {
                // Inside try: getGrantedPermissions is a binder IPC into the
                // Health Connect service and can throw (provider updating,
                // process death) — callers from UI coroutines must not crash.
                val granted = client.permissionController.getGrantedPermissions()
                if (granted.any { it in permissions }) settings.observeHealthConnectGrant(nowMs)
                // Re-read the complete accessible window for every category. A shared
                // cursor cannot represent categories granted/enabled at different times.
                val history = supportsHistoryRead(client) &&
                    HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY in granted
                val observed = settings.settingsOnce().hcFirstGrantObservedAt
                val sinceMs = healthReadStart(nowMs, observed, history)

                val summary = mutableListOf<String>()
                var imported = 0
                var duplicates = 0
                var runsDenied = false

                if (runs) {
                    if (HealthPermission.getReadPermission(ExerciseSessionRecord::class) !in granted) {
                        runsDenied = true
                        AppLog.d(TAG, "run import skipped — permissions not granted")
                    } else {
                        val (runImported, runDuplicates, runsPart) = importRunsLocked(client, granted, sinceMs, nowMs)
                        imported = runImported
                        duplicates = runDuplicates
                        summary += runsPart
                    }
                }
                if (restingHr || hrv || sleep) {
                    importDailyMetricsLocked(client, granted, sinceMs, nowMs, restingHr, hrv, sleep, summary)
                }

                // Preserve the old contract: a run import without permissions
                // returns NoPermission and writes no summary.
                if (runsDenied && summary.isEmpty()) {
                    return@withLock ImportResult.NoPermission
                }
                val summaryText = when {
                    summary.isNotEmpty() -> summary.joinToString(" · ")
                    restingHr || hrv || sleep -> "no daily metrics"
                    else -> "no new runs"
                }
                settings.setHealthConnectLastImport(nowMs, summaryText)
                AppLog.i(TAG, "Health Connect import: $summaryText")
                // Freshly imported runs / daily metrics may move the athlete's
                // body metrics (resting HR, believable max HR, auto zone
                // boundaries) — best-effort, never fails the import.
                runCatching { repository.refreshBodyFromData() }
                    .onFailure { AppLog.w(TAG, "body auto-refresh failed (${it.javaClass.simpleName})") }
                ImportResult.Imported(imported, duplicates)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                AppLog.w(TAG, "Health Connect import failed (${e.javaClass.simpleName})")
                ImportResult.Failed("Health Connect error (${e.javaClass.simpleName})")
            }
        }
    }

    /**
     * Reads the run sessions + their metrics over [sinceMs, now]. Must be
     * called under [importMutex]; returns (imported, duplicates, summary part).
     */
    private suspend fun importRunsLocked(
        client: HealthConnectClient,
        granted: Set<String>,
        sinceMs: Long,
        nowMs: Long,
    ): Triple<Int, Int, String> {
        val range = TimeRangeFilter.between(
            Instant.ofEpochMilli(sinceMs),
            Instant.ofEpochMilli(nowMs + 60_000),
        )

        val sessions = readAll(client, ExerciseSessionRecord::class, range)
            .filter { it.metadata.dataOrigin.packageName != appContext.packageName }
            .filter { mapExerciseType(it.exerciseType) != null }
            .sortedBy { it.startTime }
        if (sessions.isEmpty()) return Triple(0, 0, "no new runs")

        val distances = if (HealthPermission.getReadPermission(DistanceRecord::class) in granted) readAll(client, DistanceRecord::class, range) else emptyList()
        val steps = if (HealthPermission.getReadPermission(StepsRecord::class) in granted) readAll(client, StepsRecord::class, range) else emptyList()
        val heartRates = if (HealthPermission.getReadPermission(HeartRateRecord::class) in granted) readAll(client, HeartRateRecord::class, range) else emptyList()
        val elevations = if (HealthPermission.getReadPermission(ElevationGainedRecord::class) in granted) readAll(client, ElevationGainedRecord::class, range) else emptyList()
        val calories = if (HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class) in granted) readAll(client, TotalCaloriesBurnedRecord::class, range) else emptyList()

        var imported = 0
        var updated = 0
        var duplicates = 0
        sessions.forEach { session ->
            val start = session.startTime
            val end = session.endTime
            if (!end.isAfter(start)) return@forEach

            // Only metrics from the SAME source app as the session:
            // two writer apps both syncing the same run (Garmin +
            // Strava is the classic setup) would otherwise sum to
            // double the real distance/steps/calories.
            val origin = session.metadata.dataOrigin
            fun <T> List<T>.fromOrigin(metadata: (T) -> androidx.health.connect.client.records.metadata.Metadata) =
                filter { metadata(it).dataOrigin == origin }

            val distance = distances.fromOrigin { it.metadata }
                .overlapping(start, end, { it.startTime }, { it.endTime })
                .sumOf { it.distance.inMeters * overlapFraction(it.startTime, it.endTime, start, end) }
            val stepCount = steps.fromOrigin { it.metadata }
                .overlapping(start, end, { it.startTime }, { it.endTime })
                .takeIf { it.isNotEmpty() }?.sumOf { (it.count * overlapFraction(it.startTime, it.endTime, start, end)).roundToLong() }
            val hrSamples = heartRates.fromOrigin { it.metadata }
                .overlapping(start, end, { it.startTime }, { it.endTime })
                .flatMap { r -> r.samples.filter { !it.time.isBefore(start) && !it.time.isAfter(end) } }
            val avgHr = hrSamples.takeIf { it.isNotEmpty() }?.let { list ->
                list.map { it.beatsPerMinute }.average().toInt()
            }
            val maxHr = hrSamples.maxOfOrNull { it.beatsPerMinute.toInt() }
            val elevation = elevations.fromOrigin { it.metadata }
                .overlapping(start, end, { it.startTime }, { it.endTime })
                .takeIf { it.isNotEmpty() }?.sumOf { it.elevation.inMeters * overlapFraction(it.startTime, it.endTime, start, end) }
            val kcal = calories.fromOrigin { it.metadata }
                .overlapping(start, end, { it.startTime }, { it.endTime })
                .takeIf { it.isNotEmpty() }?.sumOf { it.energy.inKilocalories * overlapFraction(it.startTime, it.endTime, start, end) }?.toInt()

            val mappedType = mapExerciseType(session.exerciseType) ?: "RUN"
            val snapshot = HcRunSnapshot(
                recordId = session.metadata.id,
                title = session.title,
                startEpochMs = start.toEpochMilli(),
                endEpochMs = end.toEpochMilli(),
                distanceMeters = distance,
                steps = stepCount,
                avgHr = avgHr,
                maxHr = maxHr,
                elevationMeters = elevation,
                caloriesKcal = kcal,
                activityType = mappedType,
            )
            if (!HealthConnectMapping.isImportable(snapshot)) return@forEach

            val existingById = repository.activityByHcRecordId(snapshot.recordId)
            if (existingById != null) {
                val access = HcMetricAccess(
                    distance = HealthPermission.getReadPermission(DistanceRecord::class) in granted,
                    steps = HealthPermission.getReadPermission(StepsRecord::class) in granted,
                    heartRate = HealthPermission.getReadPermission(HeartRateRecord::class) in granted,
                    elevation = HealthPermission.getReadPermission(ElevationGainedRecord::class) in granted,
                    calories = HealthPermission.getReadPermission(TotalCaloriesBurnedRecord::class) in granted,
                )
                val merged = HealthConnectMapping.mergeImportedActivity(existingById, snapshot, repository.profileOnce().weightKg, access)
                if (merged != existingById) {
                    if (repository.updateImportedActivity(existingById, merged)) updated++ else duplicates++
                } else duplicates++
                return@forEach
            }
            val candidate = HealthConnectMapping.toActivityEntity(snapshot, weightKg = repository.profileOnce().weightKg)
            if (repository.importActivityIfNew(candidate)) imported++ else duplicates++
        }

        val summary = if (imported == 0 && updated == 0 && duplicates == 0) "no new runs"
        else "$imported imported" + (if (updated > 0) " · $updated updated" else "") +
            (if (duplicates > 0) " · $duplicates already known" else "")
        return Triple(imported + updated, duplicates, summary)
    }

    /**
     * Reads the requested daily recovery metrics over the shared window and
     * merges them into daily_entries (one row per local day). Appends one
     * summary part per type that had data ("RHR 30d", "HRV 30d", "sleep 28d";
     * sleep counts only days whose sessions passed the nap filter) and returns
     * the number of daily rows actually written. Must be called under
     * [importMutex].
     */
    private suspend fun importDailyMetricsLocked(
        client: HealthConnectClient,
        granted: Set<String>,
        sinceMs: Long,
        nowMs: Long,
        wantRestingHr: Boolean,
        wantHrv: Boolean,
        wantSleep: Boolean,
        summary: MutableList<String>,
    ): Int {
        val zone = ZoneId.systemDefault()
        val range = TimeRangeFilter.between(
            Instant.ofEpochMilli(sinceMs),
            Instant.ofEpochMilli(nowMs + 60_000),
        )
        val rhrByDay = mutableMapOf<LocalDate, Double>()
        val hrvByDay = mutableMapOf<LocalDate, Double>()
        val sleepByDay = mutableMapOf<LocalDate, HcSleepAggregate>()

        if (wantRestingHr) {
            if (HealthPermission.getReadPermission(RestingHeartRateRecord::class) in granted) {
                rhrByDay += HealthConnectMapping.aggregateRestingHr(
                    readAll(client, RestingHeartRateRecord::class, range).map { r ->
                        HcRhrSample(
                            day = r.time.atZone(zone).toLocalDate(),
                            bpm = r.beatsPerMinute.toDouble(),
                            epochMs = r.time.toEpochMilli(),
                        )
                    },
                )
            } else {
                AppLog.d(TAG, "resting-HR import skipped — permission not granted")
            }
        }
        if (wantHrv) {
            if (HealthPermission.getReadPermission(HeartRateVariabilityRmssdRecord::class) in granted) {
                hrvByDay += HealthConnectMapping.aggregateHrv(
                    readAll(client, HeartRateVariabilityRmssdRecord::class, range).map { r ->
                        HcHrvSample(
                            day = r.time.atZone(zone).toLocalDate(),
                            rmssdMs = r.heartRateVariabilityMillis,
                            epochMs = r.time.toEpochMilli(),
                        )
                    },
                )
            } else {
                AppLog.d(TAG, "HRV import skipped — permission not granted")
            }
        }
        if (wantSleep) {
            if (HealthPermission.getReadPermission(SleepSessionRecord::class) in granted) {
                sleepByDay += HealthConnectMapping.aggregateSleep(
                    readAll(client, SleepSessionRecord::class, range).map { s ->
                        HealthConnectMapping.toSleepSession(
                            startEpochMs = s.startTime.toEpochMilli(),
                            endEpochMs = s.endTime.toEpochMilli(),
                            writer = s.metadata.dataOrigin.packageName,
                            recordId = s.metadata.id,
                            stages = s.stages.map { st ->
                                HcSleepStage(
                                    startEpochMs = st.startTime.toEpochMilli(),
                                    endEpochMs = st.endTime.toEpochMilli(),
                                    kind = sleepStageKind(st.stage),
                                )
                            },
                        )
                    },
                )
            } else {
                AppLog.d(TAG, "sleep import skipped — permission not granted")
            }
        }

        val writtenDays = mutableListOf<LocalDate>()
        for (day in (rhrByDay.keys + hrvByDay.keys + sleepByDay.keys).sorted()) {
            if (repository.importDailyHealthMetrics(day, rhrByDay[day], hrvByDay[day], sleepByDay[day])) {
                writtenDays += day
            }
        }
        if (writtenDays.isNotEmpty()) {
            val loadSeries = repository.dailyLoadSeries()
            for (day in writtenDays) {
                repository.recomputeDailyReadiness(day, loadSeries = loadSeries)
            }
        }

        if (rhrByDay.isNotEmpty()) summary += "RHR ${rhrByDay.size}d"
        if (hrvByDay.isNotEmpty()) summary += "HRV ${hrvByDay.size}d"
        if (sleepByDay.isNotEmpty()) summary += "sleep ${sleepByDay.size}d"
        return writtenDays.size
    }

    /** Read all pages before advancing the displayed import timestamp. */
    private suspend fun <T : Record> readAll(client: HealthConnectClient, type: KClass<T>, range: TimeRangeFilter): List<T> {
        return collectHealthPages { token ->
            val page = client.readRecords(ReadRecordsRequest(type, range, pageToken = token))
            HealthPage(page.records, page.pageToken)
        }
    }

    fun supportsBackgroundRead(client: HealthConnectClient): Boolean =
        client.features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE

    fun supportsHistoryRead(client: HealthConnectClient): Boolean =
        client.features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE

    /** Request these only after declaring their matching manifest permissions. */
    fun optionalPermissions(client: HealthConnectClient): Set<String> = buildSet {
        if (supportsBackgroundRead(client)) add(HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND)
        if (supportsHistoryRead(client)) add(HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY)
    }

    suspend fun canReadInBackground(): Boolean {
        val client = clientOrNull() ?: return false
        val granted = grantedPermissionsOrNull(client) ?: return false
        return runCatching { supportsBackgroundRead(client) }.getOrDefault(false) &&
            HealthPermission.PERMISSION_READ_HEALTH_DATA_IN_BACKGROUND in granted
    }

    /** Auto-export hook called after saving a newly recorded workout when the setting is enabled. */
    suspend fun exportIfEnabled(activity: com.runflow2.app.data.db.ActivityEntity): ExportResult {
        if (!settings.settingsOnce().hcExportWorkoutsEnabled) return ExportResult.Skipped
        if (!HealthConnectExportMapper.isAutoExportable(activity)) return ExportResult.Skipped
        return exportActivity(activity)
    }

    /**
     * Retries recent auto-exportable workouts that were recorded while Health Connect was
     * unavailable or lacked permissions. Bounded to the last [maxAgeDays] days and [limit] rows.
     */
    suspend fun retryPendingAutoExports(
        nowMs: Long = System.currentTimeMillis(),
        maxAgeDays: Long = 7L,
        limit: Int = 10,
    ): Int = withContext(Dispatchers.IO) {
        if (!settings.settingsOnce().hcExportWorkoutsEnabled) return@withContext 0
        val client = clientOrNull() ?: return@withContext 0
        val granted = grantedPermissionsOrNull(client) ?: return@withContext 0
        if (HealthPermission.getWritePermission(ExerciseSessionRecord::class) !in granted) {
            return@withContext 0
        }
        val sinceMs = nowMs - maxAgeDays * 24L * 3600L * 1000L
        val pending = repository.pendingHcAutoExports(sinceMs = sinceMs, limit = limit)
            .filter { HealthConnectExportMapper.isAutoExportable(it) }
        if (pending.isEmpty()) return@withContext 0
        var exportedCount = 0
        for (activity in pending) {
            when (exportActivity(activity, nowMs = nowMs)) {
                is ExportResult.Exported -> exportedCount++
                ExportResult.NoPermission, ExportResult.Unavailable -> break
                ExportResult.Skipped, is ExportResult.Failed -> Unit
            }
        }
        if (exportedCount > 0) {
            AppLog.i(TAG, "retried pending auto-exports: exported=$exportedCount/${pending.size}")
        }
        exportedCount
    }

    /**
     * Exports a single local workout (and optional GPS route, distance, elevation, calories) to
     * Health Connect so Strava and other Health Connect apps can sync it.
     */
    suspend fun exportActivity(
        activity: com.runflow2.app.data.db.ActivityEntity,
        nowMs: Long = System.currentTimeMillis(),
    ): ExportResult =
        withContext(Dispatchers.IO) {
            importMutex.withLock {
                if (!HealthConnectExportMapper.isManuallyExportable(activity)) {
                    return@withLock ExportResult.Skipped
                }
                val client = clientOrNull() ?: return@withLock ExportResult.Unavailable
                try {
                    val granted = client.permissionController.getGrantedPermissions()
                    if (HealthPermission.getWritePermission(ExerciseSessionRecord::class) !in granted) {
                        return@withLock ExportResult.NoPermission
                    }
                    val built = HealthConnectExportMapper.buildRecords(
                        activity = activity,
                        includeRoute = HealthPermission.PERMISSION_WRITE_EXERCISE_ROUTE in granted,
                        includeDistance = HealthPermission.getWritePermission(DistanceRecord::class) in granted,
                        includeElevation = HealthPermission.getWritePermission(ElevationGainedRecord::class) in granted,
                        includeCalories = HealthPermission.getWritePermission(TotalCaloriesBurnedRecord::class) in granted,
                        exportTimestampMs = nowMs,
                    )
                    val response = client.insertRecords(built.all)
                    val sessionId = response.recordIdsList.firstOrNull()
                        ?: HealthConnectExportMapper.clientRecordIdFor(activity.id, "session")
                    repository.markActivityHcExported(activity.id, sessionId)
                    AppLog.i(
                        TAG,
                        "exported workout route=${built.includedRoute} records=${built.all.size}",
                    )
                    ExportResult.Exported(recordId = sessionId, includedRoute = built.includedRoute)
                } catch (e: CancellationException) {
                    throw e
                } catch (t: Throwable) {
                    AppLog.e(TAG, "export failed (${t.javaClass.simpleName})")
                    ExportResult.Failed("Could not export workout to Health Connect (${t.javaClass.simpleName}).")
                }
            }
        }

    private fun overlapFraction(recordStart: Instant, recordEnd: Instant, start: Instant, end: Instant): Double {
        val duration = recordEnd.toEpochMilli() - recordStart.toEpochMilli()
        if (duration <= 0) return 0.0
        val overlap = (minOf(recordEnd.toEpochMilli(), end.toEpochMilli()) - maxOf(recordStart.toEpochMilli(), start.toEpochMilli())).coerceAtLeast(0)
        return overlap.toDouble() / duration
    }

    /** Stage types RunFlow doesn't track (awake, out-of-bed, unknown) fall into OTHER and are ignored. */
    private fun sleepStageKind(type: Int): HcSleepStageKind = when (type) {
        SleepSessionRecord.STAGE_TYPE_DEEP -> HcSleepStageKind.DEEP
        SleepSessionRecord.STAGE_TYPE_REM -> HcSleepStageKind.REM
        SleepSessionRecord.STAGE_TYPE_LIGHT -> HcSleepStageKind.LIGHT
        else -> HcSleepStageKind.OTHER
    }

    /** Records that overlap the session window ([IntervalRecord] is internal in the SDK). */
    private fun <T> List<T>.overlapping(
        start: Instant,
        end: Instant,
        startTime: (T) -> Instant,
        endTime: (T) -> Instant,
    ): List<T> = filter { startTime(it).isBefore(end) && endTime(it).isAfter(start) }

    private companion object {
        const val TAG = "HealthConnect"
    }
}
