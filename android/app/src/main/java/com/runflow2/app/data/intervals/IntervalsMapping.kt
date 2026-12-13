package com.runflow2.app.data.intervals

import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.domain.plan.structured.Duration
import com.runflow2.app.domain.plan.structured.RepeatGroup
import com.runflow2.app.domain.plan.structured.StepNode
import com.runflow2.app.domain.plan.structured.StructuredStep
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.Target
import com.runflow2.app.domain.plan.WorkoutMatcher
import com.runflow2.app.data.net.Api
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.Locale
import java.util.UUID
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Pure mapping, validation, deduplication, and workout-text formatting for the
 * standalone direct Intervals.icu Android bridge. Mirrors Web/src/lib/integrations/intervals.ts.
 */
object IntervalsMapping {

    private val ATHLETE_ID_REGEX = Regex("^(0|i\\d{1,12}|\\d{1,12})$")
    const val DUPLICATE_START_TOLERANCE_MS = 2 * 60 * 1000L
    const val DUPLICATE_TOLERANCE_RATIO = 0.10

    fun validateAthleteId(raw: String): String {
        val trimmed = raw.trim()
        require(ATHLETE_ID_REGEX.matches(trimmed)) {
            "Invalid Intervals.icu Athlete ID (expected e.g. i12345 or 0)."
        }
        return trimmed
    }

    fun mapIntervalsSport(rawType: String?): String = when (rawType?.trim()?.lowercase()) {
        "run", "trailrun", "virtualrun", "treadmill" -> "RUN"
        "virtualride", "indoorcycling" -> "VIRTUAL_RIDE"
        "ride", "gravelride", "mountainbikeride", "ebikeride", "cycling" -> "RIDE"
        "swim", "openwaterswim" -> "SWIM"
        "walk" -> "WALK"
        "hike" -> "HIKE"
        "weighttraining", "workout", "crossfit", "strength", "yoga" -> "WORKOUT"
        else -> "OTHER"
    }

    fun isImportableActivity(dto: IntervalsActivityDto): Boolean {
        if (dto.id.isNullOrBlank()) return false
        if (!dto.note.isNullOrBlank()) return false
        // Skip restricted Strava-sourced stubs without telemetry
        if (dto.source.equals("STRAVA", ignoreCase = true) &&
            dto.type.isNullOrBlank() &&
            (dto.movingTime ?: 0) <= 0 &&
            (dto.distance ?: 0.0) <= 0.0
        ) return false
        val moving = dto.movingTime ?: dto.elapsedTime ?: 0
        val dist = dto.distance ?: 0.0
        if (moving <= 0 && dist <= 0.0) return false
        return parseStartEpochMs(dto) != null
    }

    fun parseStartEpochMs(dto: IntervalsActivityDto, zone: ZoneId = ZoneId.systemDefault()): Long? {
        for (raw in listOf(dto.startDate, dto.startDateUtc, dto.startDateLocal)) {
            if (raw.isNullOrBlank()) continue
            runCatching { Instant.parse(raw).toEpochMilli() }.getOrNull()?.let { return it }
            runCatching { OffsetDateTime.parse(raw).toInstant().toEpochMilli() }.getOrNull()?.let { return it }
            runCatching { LocalDateTime.parse(raw).atZone(zone).toInstant().toEpochMilli() }.getOrNull()?.let { return it }
        }
        return null
    }

    fun isDuplicate(
        dto: IntervalsActivityDto,
        startMs: Long,
        mappedType: String,
        existingByIntervalsId: ActivityEntity?,
        sameStartWindow: List<ActivityEntity>,
    ): Boolean {
        if (existingByIntervalsId != null) return true
        val newSport = WorkoutMatcher.normalizeSport(mappedType)
        val dist = dto.distance ?: 0.0
        val moving = (dto.movingTime ?: dto.elapsedTime ?: 0).coerceAtLeast(1)
        return sameStartWindow.any { e ->
            if (WorkoutMatcher.normalizeSport(e.type) != newSport) return@any false
            if (e.distanceMeters > 0.0 && dist > 0.0) {
                abs(e.distanceMeters - dist) / max(e.distanceMeters, dist) <= DUPLICATE_TOLERANCE_RATIO
            } else {
                abs(e.movingTimeSec - moving).toDouble() / max(e.movingTimeSec, moving).coerceAtLeast(1) <= DUPLICATE_TOLERANCE_RATIO
            }
        }
    }

    fun toActivityEntity(
        dto: IntervalsActivityDto,
        startMs: Long,
        id: String = UUID.randomUUID().toString(),
        weightKg: Double = 72.0,
    ): ActivityEntity {
        val mappedType = mapIntervalsSport(dto.type)
        val moving = (dto.movingTime ?: dto.elapsedTime ?: 1).coerceAtLeast(1)
        val dist = (dto.distance ?: 0.0).coerceAtLeast(0.0)
        val km = dist / 1000.0
        val rawCadence = dto.averageCadence
        val cadence = if (rawCadence != null && rawCadence > 0.0 && rawCadence < 130.0 &&
            mappedType in setOf("RUN", "WALK", "HIKE")
        ) rawCadence * 2.0 else rawCadence

        val calories = dto.calories?.roundToInt()?.takeIf { it > 0 } ?: run {
            val met = when (mappedType) {
                "RUN" -> 9.5
                "RIDE", "VIRTUAL_RIDE" -> 7.5
                "SWIM" -> 8.0
                "WALK", "HIKE" -> 4.0
                else -> 5.0
            }
            (met * weightKg * (moving / 3600.0)).roundToInt().coerceAtLeast(1)
        }

        val isRide = mappedType == "RIDE" || mappedType == "VIRTUAL_RIDE"
        val defaultTitle = buildString {
            append(Format.activityNoun(mappedType).replaceFirstChar { it.uppercase() })
            if (km > 0.0) append(" · ${Format.oneDecimal(km)} km")
        }

        return ActivityEntity(
            id = id,
            name = dto.name?.trim()?.takeIf { it.isNotBlank() } ?: defaultTitle,
            type = mappedType,
            startDate = startMs,
            distanceMeters = dist,
            movingTimeSec = moving,
            averageHr = dto.averageHeartrate?.takeIf { it > 0.0 },
            maxHr = dto.maxHeartrate?.roundToInt()?.takeIf { it > 0 },
            averageCadence = cadence,
            totalElevation = (dto.totalElevationGain ?: 0.0).coerceAtLeast(0.0),
            calories = calories,
            trimp = (dto.trimp ?: 0.0).coerceAtLeast(0.0),
            trainingType = null,
            estimatedVdot = if (mappedType == "RUN") RunFlowRepository.estimateVdot(km, moving) else null,
            routeJson = null,
            lapsJson = null,
            intervalsActivityId = dto.id,
            averageWatts = dto.icuAverageWatts?.takeIf { it > 0.0 },
            weightedAverageWatts = dto.icuWeightedAvgWatts?.takeIf { it > 0.0 },
            npWatts = dto.icuWeightedAvgWatts?.takeIf { it > 0.0 },
            bikeTss = if (isRide) dto.icuTrainingLoad?.takeIf { it > 0.0 } else null,
        )
    }

    /**
     * Merges Intervals.icu daily wellness into [DailyEntryEntity].
     * Respects manually edited rows and preserves Health Connect sleep stage breakdowns
     * (never overwriting `sourceSleep == "hc"` with stage-less `sleepSecs`).
     */
    fun mergeWellnessIntoEntry(
        existing: DailyEntryEntity?,
        day: LocalDate,
        rhrBpm: Double?,
        hrvMs: Double?,
        sleepSecs: Double?,
        nowMs: Long = System.currentTimeMillis(),
    ): DailyEntryEntity? {
        val validRhr = rhrBpm?.roundToInt()?.takeIf { it in 30..140 }
        val validHrv = hrvMs?.takeIf { it in 5.0..300.0 }?.let { (it * 10.0).roundToInt() / 10.0 }
        val validSleepMin = sleepSecs?.takeIf { it in 60.0..86400.0 }?.let { (it / 60.0).roundToInt() }?.takeIf { it > 0 }

        if (validRhr == null && validHrv == null && validSleepMin == null) return null

        if (existing == null) {
            return DailyEntryEntity(
                date = day.toString(),
                restingHr = validRhr,
                hrvMs = validHrv,
                sleepMinutes = validSleepMin,
                deepMinutes = null,
                remMinutes = null,
                lightMinutes = null,
                exhaustionLevel = null,
                muscleSoreness = null,
                stressLevel = null,
                note = null,
                sourceRhr = if (validRhr != null) "intervals" else null,
                sourceHrv = if (validHrv != null) "intervals" else null,
                sourceSleep = if (validSleepMin != null) "intervals" else null,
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
        var hrv = existing.hrvMs
        var sourceHrv = existing.sourceHrv
        var sleepMinutes = existing.sleepMinutes
        var sourceSleep = existing.sourceSleep

        if (validRhr != null && (existing.sourceRhr == null || existing.sourceRhr == "intervals") && validRhr != existing.restingHr) {
            restingHr = validRhr
            sourceRhr = "intervals"
            changed = true
        }
        if (validHrv != null && (existing.sourceHrv == null || existing.sourceHrv == "intervals") && validHrv != existing.hrvMs) {
            hrv = validHrv
            sourceHrv = "intervals"
            changed = true
        }
        // Only write stage-less sleep if no HC or manual sleep exists
        if (validSleepMin != null && (existing.sourceSleep == null || existing.sourceSleep == "intervals") && validSleepMin != existing.sleepMinutes) {
            sleepMinutes = validSleepMin
            sourceSleep = "intervals"
            changed = true
        }
        if (!changed) return existing
        return existing.copy(
            restingHr = restingHr,
            hrvMs = hrv,
            sleepMinutes = sleepMinutes,
            sourceRhr = sourceRhr,
            sourceHrv = sourceHrv,
            sourceSleep = sourceSleep,
            updatedAt = nowMs,
            dirty = true,
        )
    }

    fun intervalsWorkoutType(workout: WorkoutEntity): String {
        val sport = workout.sport.uppercase()
        val wt = (workout.webWorkoutType ?: workout.workoutType).uppercase()
        return when {
            sport == "BIKE" || sport == "RIDE" || wt in setOf("RIDE", "LONG_RIDE", "RIDE_INTERVALS", "VIRTUAL_RIDE") -> "Ride"
            sport == "SWIM" || wt in setOf("SWIM", "SWIM_DRILL", "OPEN_WATER_SWIM") -> "Swim"
            sport == "STRENGTH" || wt in setOf("STRENGTH", "WORKOUT") -> "WeightTraining"
            else -> "Run"
        }
    }

    fun buildEventPayload(workout: WorkoutEntity, zone: ZoneId = ZoneId.systemDefault()): IntervalsEventPayload {
        val dateIso = workout.scheduledDateLocal?.takeIf { it.length >= 10 }?.substring(0, 10)
            ?: Instant.ofEpochMilli(workout.scheduledDate).atZone(zone).toLocalDate().toString()
        val title = (workout.customName?.takeIf { it.isNotBlank() } ?: workout.description.ifBlank { workout.workoutType })
            .trim()
            .take(120)
        return IntervalsEventPayload(
            category = "WORKOUT",
            startDateLocal = "${dateIso}T07:00:00",
            type = intervalsWorkoutType(workout),
            name = title,
            description = formatWorkoutForIntervals(workout),
            externalId = "runflow-${workout.id}",
        )
    }

    fun formatWorkoutForIntervals(workout: WorkoutEntity): String {
        val structured = workout.structuredStepsJson?.takeIf { it.isNotBlank() }?.let { raw ->
            runCatching { Api.json.decodeFromString(StructuredWorkoutV2.serializer(), raw) }.getOrNull()
        }
        if (structured != null && structured.steps.isNotEmpty()) {
            val isSwim = intervalsWorkoutType(workout) == "Swim"
            return structured.steps.joinToString("\n") { formatNode(it, isSwim, depth = 0) }.trim()
        }
        val mins = ((workout.targetDurationSec ?: 0) / 60).takeIf { it > 0 }?.coerceAtLeast(10) ?: 45
        val label = workout.description.trim().ifBlank { workout.workoutType }.take(80)
        return "- $label ${mins}m"
    }

    private fun formatNode(node: StepNode, isSwim: Boolean, depth: Int): String = when (node) {
        is StructuredStep -> formatStep(node, isSwim)
        is RepeatGroup -> {
            if (depth >= 3) ""
            else buildString {
                append("\n${node.times}x\n")
                append(node.steps.joinToString("\n") { formatNode(it, isSwim, depth + 1) })
                if (node.times > 1) {
                    node.setRest?.let { rest ->
                        append("\n- Recovery ${formatDuration(rest)}")
                    }
                }
                append("\n")
            }
        }
    }

    private fun formatStep(step: StructuredStep, isSwim: Boolean): String {
        val label = step.label?.takeIf { it.isNotBlank() } ?: step.kind.lowercase().replaceFirstChar { it.uppercase() }
        val measure = formatDuration(step.duration)
        val target = step.target?.let { formatTarget(it, isSwim) }
            ?: step.hrZone?.let { "Z${it} HR" }
        val targetSuffix = target?.let { " $it" } ?: ""
        return "- $label $measure$targetSuffix"
    }

    private fun formatDuration(d: Duration): String = when (d) {
        is Duration.Time -> formatSeconds(d.seconds.coerceAtLeast(1))
        is Duration.Distance -> formatDistanceForIntervals(d.meters)
        Duration.LapPress -> "10m"
    }

    private fun formatDistanceForIntervals(meters: Double): String {
        val m = meters.roundToInt().coerceAtLeast(1)
        // Intervals.icu parses bare "m" as MINUTES; meters MUST use "mtr" (or "km").
        if (m < 1000) return "${m}mtr"
        if (m % 1000 == 0) return "${m / 1000}km"
        val formatted = String.format(Locale.US, "%.2f", m / 1000.0).trimEnd('0').trimEnd('.')
        return "${formatted}km"
    }

    private fun formatSeconds(sec: Int): String {
        val m = sec / 60
        val s = sec % 60
        return when {
            m > 0 && s > 0 -> "${m}m${s}s"
            m > 0 -> "${m}m"
            else -> "${s}s"
        }
    }

    private fun formatNum(value: Double): String =
        if (value % 1.0 == 0.0) value.roundToInt().toString() else String.format(Locale.US, "%.1f", value)

    private fun formatTarget(t: Target, isSwim: Boolean): String? = when (t) {
        is Target.Power -> when {
            t.ftpPercent != null -> "${formatNum(t.ftpPercent)}%"
            t.minWatts != null && t.maxWatts != null && t.minWatts != t.maxWatts -> "${formatNum(t.minWatts)}-${formatNum(t.maxWatts)}w"
            t.minWatts != null -> "${formatNum(t.minWatts)}w"
            t.maxWatts != null -> "${formatNum(t.maxWatts)}w"
            else -> null
        }
        is Target.Hr -> when {
            t.minBpm != null && t.maxBpm != null && t.minBpm != t.maxBpm -> "${formatNum(t.minBpm)}-${formatNum(t.maxBpm)}bpm HR"
            t.minBpm != null -> "${formatNum(t.minBpm)}bpm HR"
            t.maxBpm != null -> "${formatNum(t.maxBpm)}bpm HR"
            t.zone != null -> "Z${t.zone} HR"
            else -> null
        }
        is Target.Pace -> {
            val unit = if (isSwim || t.unit.equals("sec_per_100m", ignoreCase = true)) "/100m Pace" else "/km Pace"
            val lo = t.min?.roundToInt()?.let { formatPace(it) }
            val hi = t.max?.roundToInt()?.let { formatPace(it) }
            when {
                lo != null && hi != null && lo != hi -> "$lo-$hi$unit"
                lo != null -> "$lo$unit"
                hi != null -> "$hi$unit"
                !t.zoneLabel.isNullOrBlank() -> "${t.zoneLabel} Pace"
                else -> null
            }
        }
        is Target.Rpe -> "RPE ${formatNum(t.value)}"
        Target.Free -> null
    }

    private fun formatPace(sec: Int): String {
        val m = sec / 60
        val s = sec % 60
        return String.format(Locale.US, "%d:%02d", m, s)
    }
}
