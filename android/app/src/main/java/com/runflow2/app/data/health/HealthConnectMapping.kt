package com.runflow2.app.data.health

import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.repo.RunFlowRepository
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * One running session read from Health Connect — the transfer type between
 * the Health Connect SDK records and the local [ActivityEntity]. Kept free of
 * SDK/Android types so mapping + dedupe are unit-testable.
 */
@Serializable
data class HcRunSnapshot(
    val recordId: String,
    val title: String?,
    val startEpochMs: Long,
    val endEpochMs: Long,
    val distanceMeters: Double,
    val steps: Long?,
    val avgHr: Int?,
    val maxHr: Int?,
    val elevationMeters: Double?,
    val caloriesKcal: Int?,
    val activityType: String = "RUN",
)

/**
 * One resting-HR reading (Health Connect stores one per measurement, not a
 * continuous stream). [day] is the local calendar date of [epochMs].
 */
data class HcRhrSample(val day: LocalDate, val bpm: Double, val epochMs: Long)

/**
 * One HRV (RMSSD) reading. Like resting HR: point samples, aggregated to one
 * value per day — the LAST sample of the day wins (wearables refine the
 * nightly reading towards the morning; the final value is the considered one).
 */
data class HcHrvSample(val day: LocalDate, val rmssdMs: Double, val epochMs: Long)

/** Which tracked bucket a sleep stage falls into; everything else is ignored. */
enum class HcSleepStageKind { DEEP, REM, LIGHT, OTHER }

/** One sleep stage inside a session (SDK Stage reduced to ms + bucket). */
data class HcSleepStage(val startEpochMs: Long, val endEpochMs: Long, val kind: HcSleepStageKind)

/**
 * One sleep session with its stage minutes already summed. [totalMinutes] is
 * the wall-clock session length (start..end) and can exceed deep+rem+light —
 * awake time inside the session is deliberately not redistributed.
 */
data class HcSleepSession(
    val startEpochMs: Long,
    val endEpochMs: Long,
    val deepMinutes: Int,
    val remMinutes: Int,
    val lightMinutes: Int,
    val totalMinutes: Int,
)

/** Aggregated per-day sleep minutes — the daily_entries sleep columns. */
data class HcSleepAggregate(
    val sleepMinutes: Int,
    val deepMinutes: Int,
    val remMinutes: Int,
    val lightMinutes: Int,
)

/** Metric permissions available during this import pass. */
data class HcMetricAccess(
    val distance: Boolean = true,
    val steps: Boolean = true,
    val heartRate: Boolean = true,
    val elevation: Boolean = true,
    val calories: Boolean = true,
)

/**
 * Pure mapping/dedupe logic for the Health Connect import.
 * [isDuplicate] implements two layers of protection:
 *  1. the Health Connect record id — a re-import of the same session never
 *     lands twice;
 *  2. a fuzzy start-time + distance match — a session already recorded by
 *     RunFlow itself, synced from the server, or imported from another source
 *     app writing the same workout into Health Connect is skipped.
 */
object HealthConnectMapping {

    const val DUPLICATE_START_TOLERANCE_MS = 2 * 60 * 1000L
    const val DUPLICATE_DISTANCE_TOLERANCE = 0.10

    fun movingTimeSec(s: HcRunSnapshot): Int =
        ((s.endEpochMs - s.startEpochMs) / 1000L).toInt().coerceAtLeast(1)

    fun isImportable(s: HcRunSnapshot): Boolean =
        s.endEpochMs > s.startEpochMs

    /**
     * True when the session is already known: by Health Connect record id, or
     * by a start-time neighbour (±2 min) whose distance is within ±10%.
     */
    fun isDuplicate(
        s: HcRunSnapshot,
        existingByRecordId: ActivityEntity?,
        sameStartWindow: List<ActivityEntity>,
    ): Boolean {
        if (existingByRecordId != null) return true
        return sameStartWindow.any { e ->
            e.type == s.activityType && e.distanceMeters > 0 &&
                abs(e.distanceMeters - s.distanceMeters) / max(e.distanceMeters, s.distanceMeters) <=
                DUPLICATE_DISTANCE_TOLERANCE
        }
    }

    fun defaultName(s: HcRunSnapshot): String {
        val date = Instant.ofEpochMilli(s.startEpochMs).atZone(ZoneId.systemDefault()).toLocalDate()
        val label = Format.activityNoun(s.activityType).replaceFirstChar { it.uppercase() }
        return if (s.distanceMeters > 0) {
            "$label ${Format.dateWithYear(date)} · ${Format.oneDecimal(s.distanceMeters / 1000.0)} km"
        } else {
            "$label ${Format.dateWithYear(date)}"
        }
    }

    fun toActivityEntity(s: HcRunSnapshot, id: String = UUID.randomUUID().toString(), weightKg: Double = 72.0): ActivityEntity {
        val moving = movingTimeSec(s)
        val km = s.distanceMeters / 1000.0
        return ActivityEntity(
            id = id,
            name = s.title?.takeIf { it.isNotBlank() } ?: defaultName(s),
            type = s.activityType,
            startDate = s.startEpochMs,
            distanceMeters = s.distanceMeters,
            movingTimeSec = moving,
            averageHr = s.avgHr?.toDouble(),
            maxHr = s.maxHr,
            averageCadence = s.steps?.let { st -> if (moving > 0) st * 60.0 / moving else null },
            totalElevation = s.elevationMeters ?: 0.0,
            // Source apps that don't write TotalCaloriesBurned leave kcal null —
            // fall back to the MET estimate instead of importing calorie-less runs.
            calories = s.caloriesKcal ?: estimateCalories(s, weightKg),
            trimp = 0.0,
            trainingType = null,
            estimatedVdot = RunFlowRepository.estimateVdot(km, moving),
            routeJson = null,
            lapsJson = null,
            hcRecordId = s.recordId,
            hcSourceSnapshotJson = Json.encodeToString(s),
        )
    }

    /** Update only fields which still match the previously imported source value. */
    fun mergeImportedActivity(existing: ActivityEntity, snapshot: HcRunSnapshot, weightKg: Double, access: HcMetricAccess = HcMetricAccess()): ActivityEntity {
        val previous = existing.hcSourceSnapshotJson?.let {
            runCatching { Json.decodeFromString<HcRunSnapshot>(it) }.getOrNull()
        }
        val effective = if (previous == null) snapshot else snapshot.copy(
            distanceMeters = if (access.distance) snapshot.distanceMeters else previous.distanceMeters,
            steps = if (access.steps) snapshot.steps else previous.steps,
            avgHr = if (access.heartRate) snapshot.avgHr else previous.avgHr,
            maxHr = if (access.heartRate) snapshot.maxHr else previous.maxHr,
            elevationMeters = if (access.elevation) snapshot.elevationMeters else previous.elevationMeters,
            caloriesKcal = if (access.calories) snapshot.caloriesKcal else previous.caloriesKcal,
        )
        val serialized = Json.encodeToString(effective)
        // Older records lack a trustworthy baseline. Preserve their content.
        if (previous == null) return existing.copy(hcSourceSnapshotJson = serialized)
        val old = toActivityEntity(previous, existing.id, weightKg)
        val fresh = toActivityEntity(effective, existing.id, weightKg)
        return existing.copy(
            name = if (existing.name == old.name) fresh.name else existing.name,
            type = if (existing.type == old.type) fresh.type else existing.type,
            startDate = if (existing.startDate == old.startDate) fresh.startDate else existing.startDate,
            distanceMeters = if (existing.distanceMeters == old.distanceMeters) fresh.distanceMeters else existing.distanceMeters,
            movingTimeSec = if (existing.movingTimeSec == old.movingTimeSec) fresh.movingTimeSec else existing.movingTimeSec,
            averageHr = if (access.heartRate && existing.averageHr == old.averageHr) fresh.averageHr else existing.averageHr,
            maxHr = if (access.heartRate && existing.maxHr == old.maxHr) fresh.maxHr else existing.maxHr,
            averageCadence = if (access.steps && existing.averageCadence == old.averageCadence) fresh.averageCadence else existing.averageCadence,
            totalElevation = if (access.elevation && existing.totalElevation == old.totalElevation) fresh.totalElevation else existing.totalElevation,
            calories = if (access.calories && existing.calories == old.calories) fresh.calories else existing.calories,
            estimatedVdot = if (existing.estimatedVdot == old.estimatedVdot) fresh.estimatedVdot else existing.estimatedVdot,
            hcSourceSnapshotJson = serialized,
        )
    }

    /** MET fallback for sessions whose source app wrote no calorie records. */
    fun estimateCalories(s: HcRunSnapshot, weightKg: Double = 72.0): Int? =
        com.runflow2.app.core.math.CalorieMath.estimate(movingTimeSec(s), s.distanceMeters, weightKg)

    // ---- daily recovery metrics (readiness inputs) ----

    /** Sessions shorter than this are naps — they don't count as nightly sleep. */
    const val MIN_SLEEP_SESSION_MINUTES = 180

    /** Adjacent sleep segments separated by at most 60 min coalesce into one night. */
    const val SLEEP_COALESCE_GAP_MS = 60 * 60 * 1000L

    /** Per-day resting HR: the MINIMUM reading of the day (lowest = most rested). */
    fun aggregateRestingHr(samples: List<HcRhrSample>): Map<LocalDate, Double> =
        samples.groupBy { it.day }.mapValues { (_, day) -> day.minOf { it.bpm } }

    /** Per-day HRV: the LAST sample of the day (max epochMs) — see [HcHrvSample]. */
    fun aggregateHrv(samples: List<HcHrvSample>): Map<LocalDate, Double> =
        samples.groupBy { it.day }.mapValues { (_, day) -> day.maxBy { it.epochMs }.rmssdMs }

    /**
     * Builds a session from its stages: sums the tracked stage minutes and
     * guards untracked/malformed stages (awake, out-of-bed, zero-length) —
     * they contribute nothing instead of crashing or double-counting.
     */
    fun toSleepSession(startEpochMs: Long, endEpochMs: Long, stages: List<HcSleepStage>): HcSleepSession {
        fun minutesOf(kind: HcSleepStageKind) = stages
            .filter { it.kind == kind && it.endEpochMs > it.startEpochMs }
            .sumOf { ((it.endEpochMs - it.startEpochMs) / 60_000L).toInt() }
        return HcSleepSession(
            startEpochMs = startEpochMs,
            endEpochMs = endEpochMs,
            deepMinutes = minutesOf(HcSleepStageKind.DEEP),
            remMinutes = minutesOf(HcSleepStageKind.REM),
            lightMinutes = minutesOf(HcSleepStageKind.LIGHT),
            totalMinutes = ((endEpochMs - startEpochMs) / 60_000L).coerceAtLeast(0).toInt(),
        )
    }

    /**
     * Per-day sleep aggregation. Adjacent segments separated by at most
     * [SLEEP_COALESCE_GAP_MS] are coalesced into a single sleep episode first
     * so split overnight recordings are not dropped as naps; remaining episodes
     * shorter than [MIN_SLEEP_SESSION_MINUTES] are dropped as naps. Each
     * episode belongs ENTIRELY to the local calendar date of its END
     * (wake-morning attribution).
     */
    fun aggregateSleep(sessions: List<HcSleepSession>, zone: ZoneId = ZoneId.systemDefault()): Map<LocalDate, HcSleepAggregate> {
        if (sessions.isEmpty()) return emptyMap()
        val sorted = sessions.sortedBy { it.startEpochMs }
        val merged = mutableListOf<HcSleepSession>()
        for (s in sorted) {
            val last = merged.lastOrNull()
            if (last != null && s.startEpochMs - last.endEpochMs <= SLEEP_COALESCE_GAP_MS) {
                merged[merged.lastIndex] = HcSleepSession(
                    startEpochMs = last.startEpochMs,
                    endEpochMs = max(last.endEpochMs, s.endEpochMs),
                    deepMinutes = last.deepMinutes + s.deepMinutes,
                    remMinutes = last.remMinutes + s.remMinutes,
                    lightMinutes = last.lightMinutes + s.lightMinutes,
                    totalMinutes = last.totalMinutes + s.totalMinutes,
                )
            } else {
                merged += s
            }
        }
        return merged.asSequence()
            .filter { it.totalMinutes >= MIN_SLEEP_SESSION_MINUTES }
            .groupBy { Instant.ofEpochMilli(it.endEpochMs).atZone(zone).toLocalDate() }
            .mapValues { (_, day) ->
                HcSleepAggregate(
                    sleepMinutes = day.sumOf { it.totalMinutes },
                    deepMinutes = day.sumOf { it.deepMinutes },
                    remMinutes = day.sumOf { it.remMinutes },
                    lightMinutes = day.sumOf { it.lightMinutes },
                )
            }
    }

    /**
     * Merges one day's Health-Connect aggregates into a daily entry, returning
     * the row to upsert. The merge rule, precisely:
     *  - a manually edited row (manuallyEdited = true) is fully user-owned —
     *    nothing is written, updatedAt/dirty stay untouched;
     *  - otherwise HC fills ONLY null fields and refreshes stale HC-written
     *    ones (source* == "hc"); a field whose source is "manual" is never
     *    overwritten (defensive — manual edits also set manuallyEdited);
     *  - source* = "hc" is stamped only on fields HC actually wrote;
     *  - dirty flips true and updatedAt moves to [nowMs] whenever any field
     *    changed; a no-op merge returns [existing] unchanged;
     *  - subjective fields (exhaustion/soreness/stress/note) and the cached
     *    readiness score are carried over as-is.
     * Sleep is one field group: all four minute columns are written together
     * under sourceSleep. The caller only merges days that have data, so a
     * missing row plus a present metric creates a new entry (dirty = true).
     */
    fun mergeIntoEntry(
        existing: DailyEntryEntity?,
        day: LocalDate,
        rhr: Double?,
        hrv: Double?,
        sleep: HcSleepAggregate?,
        nowMs: Long = System.currentTimeMillis(),
    ): DailyEntryEntity {
        val newRhr = rhr?.roundToInt()
        if (existing == null) {
            return DailyEntryEntity(
                date = day.toString(),
                restingHr = newRhr,
                hrvMs = hrv,
                sleepMinutes = sleep?.sleepMinutes,
                deepMinutes = sleep?.deepMinutes,
                remMinutes = sleep?.remMinutes,
                lightMinutes = sleep?.lightMinutes,
                exhaustionLevel = null,
                muscleSoreness = null,
                stressLevel = null,
                note = null,
                sourceRhr = if (newRhr != null) "hc" else null,
                sourceHrv = if (hrv != null) "hc" else null,
                sourceSleep = if (sleep != null) "hc" else null,
                manuallyEdited = false,
                updatedAt = nowMs,
                dirty = true,
                score = null,
                state = null,
                confidence = null,
                componentScoresJson = null,
            )
        }
        if (existing.manuallyEdited) return existing

        var changed = false
        var restingHr = existing.restingHr
        var sourceRhr = existing.sourceRhr
        var hrvMs = existing.hrvMs
        var sourceHrv = existing.sourceHrv
        var sleepMinutes = existing.sleepMinutes
        var deepMinutes = existing.deepMinutes
        var remMinutes = existing.remMinutes
        var lightMinutes = existing.lightMinutes
        var sourceSleep = existing.sourceSleep

        if (newRhr != null && existing.sourceRhr != "manual" && newRhr != existing.restingHr) {
            restingHr = newRhr
            sourceRhr = "hc"
            changed = true
        }
        if (hrv != null && existing.sourceHrv != "manual" && hrv != existing.hrvMs) {
            hrvMs = hrv
            sourceHrv = "hc"
            changed = true
        }
        if (sleep != null && existing.sourceSleep != "manual" && sleep != existing.sleepAggregate()) {
            sleepMinutes = sleep.sleepMinutes
            deepMinutes = sleep.deepMinutes
            remMinutes = sleep.remMinutes
            lightMinutes = sleep.lightMinutes
            sourceSleep = "hc"
            changed = true
        }
        if (!changed) return existing
        return existing.copy(
            restingHr = restingHr,
            hrvMs = hrvMs,
            sleepMinutes = sleepMinutes,
            deepMinutes = deepMinutes,
            remMinutes = remMinutes,
            lightMinutes = lightMinutes,
            sourceRhr = sourceRhr,
            sourceHrv = sourceHrv,
            sourceSleep = sourceSleep,
            updatedAt = nowMs,
            dirty = true,
        )
    }

    private fun DailyEntryEntity.sleepAggregate() = HcSleepAggregate(
        sleepMinutes = sleepMinutes ?: 0,
        deepMinutes = deepMinutes ?: 0,
        remMinutes = remMinutes ?: 0,
        lightMinutes = lightMinutes ?: 0,
    )
}
