package com.runflow2.app.data.intervals

import com.runflow2.app.core.math.TrainingPaces
import com.runflow2.app.core.util.Format
import com.runflow2.app.domain.model.PaceZone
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
import com.runflow2.app.data.net.Api
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.util.Locale
import java.util.UUID
import com.runflow2.app.data.sync.matchesRecording
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Pure mapping, validation, deduplication, and workout-text formatting for the
 * standalone direct Intervals.icu Android bridge. Mirrors Web/src/lib/integrations/intervals.ts.
 */
object IntervalsMapping {

    private val ATHLETE_ID_REGEX = Regex("^(0|i\\d{1,12}|\\d{1,12})$")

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
        for ((index, raw) in listOf(dto.startDate, dto.startDateUtc, dto.startDateLocal).withIndex()) {
            if (raw.isNullOrBlank()) continue
            runCatching { Instant.parse(raw).toEpochMilli() }.getOrNull()?.let { return it }
            runCatching { OffsetDateTime.parse(raw).toInstant().toEpochMilli() }.getOrNull()?.let { return it }
            val effectiveZone = if (index < 2) ZoneId.of("UTC") else
                dto.timezone?.let { runCatching { ZoneId.of(it.trim()) }.getOrNull() } ?: zone
            runCatching { LocalDateTime.parse(raw).atZone(effectiveZone).toInstant().toEpochMilli() }.getOrNull()?.let { return it }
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
        return sameStartWindow.any {
            it.matchesRecording(mappedType, startMs, dto.distance ?: 0.0, dto.movingTime ?: dto.elapsedTime ?: 0)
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

    enum class IntervalsTargetMode { PACE, HR, POWER, NOTES }

    private val WALK_REGEX = Regex("\\bwalk(?:ing)?\\b", RegexOption.IGNORE_CASE)
    private const val WALK_PACE_RANGE = "12:00-9:30/km Pace"

    private val NEWLINE_TAB_REGEX = Regex("[\\r\\n\\t]+")
    private val BANG_DIRECTIVE_REGEX = Regex("<!>")
    private val RAMP_PREFIX_REGEX = Regex("\\b\\d+\\^")
    private val LEADING_BULLET_REGEX = Regex("^[\\s\\-#*•]+")
    private val TRAILING_REPEAT_REGEX = Regex("\\b\\d+\\s*[x×]\\s*$", RegexOption.IGNORE_CASE)
    private val REPEAT_PAREN_REGEX = Regex("\\b\\d+\\s*[x×]\\s*(?=\\()", RegexOption.IGNORE_CASE)
    private val REPEAT_TOKEN_REGEX = Regex("\\b\\d+\\s*[x×]\\s*\\d+(?:\\.\\d+)?\\s*(?:km|mtr|meters?|mi|yds?|y|mins?|secs?|hrs?|[hms])?\\b", RegexOption.IGNORE_CASE)
    private val COMPOUND_HMS_REGEX = Regex("\\b\\d+h\\d+m(?:\\d+s)?\\b", RegexOption.IGNORE_CASE)
    private val COMPOUND_MS_REGEX = Regex("\\b\\d+m\\d+s?\\b", RegexOption.IGNORE_CASE)
    private val PRIME_MIN_REGEX = Regex("\\b\\d+'\\d*\"?", RegexOption.IGNORE_CASE)
    private val DOUBLE_PRIME_SEC_REGEX = Regex("\\b\\d+\"")
    private val MEASURE_TOKEN_REGEX = Regex("\\b\\d+(?:\\.\\d+)?[-\\s]*(?:km|mtr|meters?|mi|yds?|y|mins?|secs?|hrs?|[hms])\\b", RegexOption.IGNORE_CASE)
    private val PACE_TOKEN_REGEX = Regex("\\b\\d{1,2}:\\d{2}(?:\\s*[-–]\\s*\\d{1,2}:\\d{2})?(?:/(?:km|mi|100m|100y|500m|400m|250m))?\\b", RegexOption.IGNORE_CASE)
    private val UNIT_SLASH_REGEX = Regex("/(?:km|mi|100m|100y|500m|400m|250m)\\b", RegexOption.IGNORE_CASE)
    private val ZONE_TOKEN_REGEX = Regex("\\bZ[1-7](?:\\s*[-–]\\s*Z?[1-7])?\\b", RegexOption.IGNORE_CASE)
    private val DANIELS_PACE_REGEX = Regex("\\b[EMTIR]\\s+pace\\b", RegexOption.IGNORE_CASE)
    private val POWER_HR_CADENCE_REGEX = Regex("\\b(?:\\d+(?:\\.\\d+)?\\s*[-–]\\s*)?\\d+(?:\\.\\d+)?\\s*(?:%|(?:watts?|w|rpm|bpm)\\b)", RegexOption.IGNORE_CASE)
    private val SMOOTHING_DIRECTIVE_REGEX = Regex("\\b(?:hr|power|pace)=\\d+s\\b", RegexOption.IGNORE_CASE)
    private val INTENSITY_DIRECTIVE_REGEX = Regex("\\bintensity=[a-z]+\\b", RegexOption.IGNORE_CASE)
    private val PRESS_LAP_REGEX = Regex("\\bpress\\s+lap\\b", RegexOption.IGNORE_CASE)
    private val PARSER_KEYWORD_REGEX = Regex("\\b(?:LTHR|MMP|FTP|maxeffort|free|ramp)\\b", RegexOption.IGNORE_CASE)
    private val EMPTY_PARENS_REGEX = Regex("\\(\\s*\\)")
    private val TRAILING_SEP_REGEX = Regex("\\s*[-–/]+\\s*$")
    private val LEADING_SEP_REGEX = Regex("^\\s*[-–/]+\\s*")
    private val MULTI_SPACE_REGEX = Regex("\\s+")
    private val RPE_IN_LABEL_REGEX = Regex("\\bRPE\\s+\\d", RegexOption.IGNORE_CASE)
    private val VALID_ZONE_KEY_REGEX = Regex("^Z[1-6]$")

    private fun JsonObject.number(key: String) =
        (get(key) as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it > 0 }

    private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull

    private fun legacyStep(item: JsonObject, builderKind: String? = null): StructuredStep? {
        val kind = builderKind ?: when (val type = item.text("type")?.lowercase()) {
            "warmup", "cooldown", "steady", "recovery", "transition" -> type
            else -> "work"
        }
        val meters = item.number("distanceMeters") ?: item.number("distanceM") ?: item.number("distance")
        val seconds = item.number("durationSeconds") ?: item.number("durationS") ?: item.number("durationM")?.times(60)
        val duration = when {
            meters != null -> Duration.Distance(meters)
            seconds != null -> Duration.Time(seconds.roundToInt().coerceAtLeast(1))
            else -> return null
        }
        val pace = item.number("paceSecondsPerKm") ?: item.number("targetPace")
        val letter = item.text("pace")?.uppercase()?.takeIf { it in setOf("E", "M", "T", "I", "R") }
        val zone = item.number("hrZone")?.toInt()?.takeIf { it in 1..6 }
        return StructuredStep(
            kind = kind, label = item.text("name") ?: item.text("description"), duration = duration,
            target = if (pace != null || letter != null) Target.Pace(min = pace, zoneLabel = letter) else null,
            hrZone = zone,
        )
    }

    private fun legacyNodes(items: JsonArray, depth: Int = 0): List<StepNode> {
        if (depth > 4) return emptyList()
        return items.mapNotNull { raw ->
            val item = raw as? JsonObject ?: return@mapNotNull null
            if (item.text("type") != "repeat") return@mapNotNull legacyStep(item)
            val children = item["steps"] as? JsonArray ?: return@mapNotNull null
            val steps = legacyNodes(children, depth + 1)
            if (steps.isEmpty()) return@mapNotNull null
            RepeatGroup(times = (item.number("repeat") ?: 1.0).roundToInt().coerceIn(1, 100), steps = steps)
        }
    }

    private fun builderNodes(root: JsonObject, main: JsonArray): List<StepNode> = buildList {
        (root["warmup"] as? JsonObject)?.let { legacyStep(it, "warmup") }?.let { add(it) }
        for (raw in main) {
            val item = raw as? JsonObject ?: continue
            val work = legacyStep(item, "work") ?: continue
            val reps = (item.number("reps") ?: 1.0).roundToInt().coerceIn(1, 100)
            val rest = item.number("restSeconds")?.let { Duration.Time(it.roundToInt().coerceAtLeast(1)) }
            add(RepeatGroup(times = reps, steps = listOf(work), setRest = rest))
        }
        (root["cooldown"] as? JsonObject)?.let { legacyStep(it, "cooldown") }?.let { add(it) }
    }

    private fun exportSteps(raw: String?): List<StepNode> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val input = Api.json.parseToJsonElement(raw)
            val root = if (input is JsonArray) JsonObject(mapOf("steps" to input)) else input as? JsonObject
                ?: return emptyList()
            val main = root["main"] as? JsonArray
            if (main != null && "steps" !in root) return builderNodes(root, main)
            val structured = runCatching { Api.json.decodeFromJsonElement(StructuredWorkoutV2.serializer(), root) }.getOrNull()
            if (structured != null) {
                val leaves = collectAllSteps(structured.steps)
                return structured.steps.takeIf { leaves.isNotEmpty() && leaves.all { step ->
                    when (val d = step.duration) {
                        is Duration.Time -> d.seconds > 0
                        is Duration.Distance -> d.meters.isFinite() && d.meters > 0
                        Duration.LapPress -> true
                    }
                } }.orEmpty()
            }
            if (root.number("version") == 2.0) return emptyList()
            legacyNodes(root["steps"] as? JsonArray ?: return emptyList())
        }.getOrDefault(emptyList())
    }

    private fun Int?.positive() = this?.takeIf { it > 0 }

    private fun scalarDuration(w: WorkoutEntity): String? =
        w.targetDurationSec.positive()?.let { formatSeconds(it) }
            ?: w.targetDistanceKm?.takeIf { it.isFinite() && it > 0 }?.let { formatDistanceForIntervals(it * 1000) }

    private fun scalarTarget(w: WorkoutEntity, type: String): Pair<String, String>? {
        fun range(min: Int?, max: Int?, exact: Int? = null): String? {
            val a = min.positive() ?: max.positive() ?: exact.positive() ?: return null
            val b = max.positive() ?: a
            return if (a == b) "$a" else "${minOf(a, b)}-${maxOf(a, b)}"
        }
        if (type == "Ride") {
            w.targetFtpPercent.positive()?.let { return "POWER" to "$it%" }
            range(w.targetPowerMinWatts, w.targetPowerMaxWatts, w.targetPowerWatts)?.let { return "POWER" to "${it}w" }
            w.targetPowerZone?.takeIf { it in 1..7 }?.let { return "POWER" to "Z$it" }
        } else {
            val min = w.targetPaceMinSecPerKm?.takeIf { it.isFinite() && it > 0 }
            val max = w.targetPaceMaxSecPerKm?.takeIf { it.isFinite() && it > 0 }
            val pace = min ?: max ?: w.targetPaceSecPerKm.positive()?.toDouble()
            if (pace != null) return "PACE" to formatPaceRange(pace, max ?: pace, type == "Swim")
        }
        range(w.targetHrMinBpm, w.targetHrMaxBpm)?.let { return "HR" to "${it}bpm HR" }
        w.targetHrZone?.takeIf { it in 1..6 }?.let { return "HR" to "Z$it HR" }
        w.targetRpe?.takeIf { it in 1..10 }?.let { return "HR" to "Z${rpeToHrZone(it.toDouble())} HR" }
        return null
    }

    fun resolveIntervalsEventTarget(workout: WorkoutEntity): String? {
        val type = intervalsWorkoutType(workout)
        if (type == "WeightTraining") return null
        val steps = exportSteps(workout.structuredStepsJson)
        if (steps.isNotEmpty()) return resolveWorkoutTargetMode(steps, type).name
        return scalarDuration(workout)?.let { scalarTarget(workout, type)?.first }
    }

    fun buildEventPayload(
        workout: WorkoutEntity,
        zone: ZoneId = ZoneId.systemDefault(),
        trainingPaces: TrainingPaces? = null,
    ): IntervalsEventPayload {
        val dateIso = workout.scheduledDateLocal?.takeIf { it.length >= 10 }?.substring(0, 10)
            ?: Instant.ofEpochMilli(workout.scheduledDate).atZone(zone).toLocalDate().toString()
        val title = (
            workout.customName?.takeIf { it.isNotBlank() }
                ?: workout.description.takeIf { it.isNotBlank() }
                ?: workout.workoutType.takeIf { it.isNotBlank() }
                ?: "Workout"
            )
            .trim()
            .take(120)
        return IntervalsEventPayload(
            category = "WORKOUT",
            startDateLocal = "${dateIso}T07:00:00",
            type = intervalsWorkoutType(workout),
            name = title,
            description = formatWorkoutForIntervals(workout, trainingPaces),
            target = resolveIntervalsEventTarget(workout),
            externalId = "runflow-${workout.id}",
        )
    }

    fun formatWorkoutForIntervals(
        workout: WorkoutEntity,
        trainingPaces: TrainingPaces? = null,
    ): String {
        val intervalsType = intervalsWorkoutType(workout)
        val steps = exportSteps(workout.structuredStepsJson)
        if (steps.isNotEmpty()) {
            return renderStepsToIntervalsText(
                steps = steps,
                intervalsType = intervalsType,
                trainingPaces = trainingPaces,
                fallbackDescription = workout.description.takeIf { it.isNotBlank() }
                    ?: workout.customName?.takeIf { it.isNotBlank() }
                    ?: workout.workoutType,
            )
        }
        if (intervalsType == "WeightTraining") {
            return (
                workout.description.takeIf { it.isNotBlank() }
                    ?: workout.customName?.takeIf { it.isNotBlank() }
                    ?: workout.workoutType.takeIf { it.isNotBlank() }
                    ?: "Strength"
                ).trim()
        }
        val label = sanitizeIntervalsLabel(
            workout.description.takeIf { it.isNotBlank() } ?: workout.customName?.takeIf { it.isNotBlank() },
            workout.workoutType.ifBlank { "Workout" },
        ).take(80)
        val duration = scalarDuration(workout)
        val rpe = workout.targetRpe?.takeIf { it in 1..10 }
        val cadence = workout.targetCadenceRpm.positive()?.takeIf { intervalsType == "Ride" }
        return listOfNotNull(
            duration?.let { "-" }, label, rpe?.let { "RPE $it" }, duration,
            scalarTarget(workout, intervalsType)?.second, cadence?.let { "${it}rpm" },
        ).joinToString(" ")
    }

    /**
     * Strips any token Intervals.icu's plain-text parser treats as a target, duration,
     * distance, cadence, ramp, or directive so cue text never hijacks parsed steps.
     */
    fun sanitizeIntervalsLabel(raw: String?, fallback: String): String {
        if (raw.isNullOrBlank()) return fallback
        val cleaned = raw
            .replace(NEWLINE_TAB_REGEX, " ")
            .replace(BANG_DIRECTIVE_REGEX, " ")
            .replace(RAMP_PREFIX_REGEX, " ")
            .replace(LEADING_BULLET_REGEX, "")
            .replace(TRAILING_REPEAT_REGEX, "")
            .replace(SMOOTHING_DIRECTIVE_REGEX, " ")
            .replace(INTENSITY_DIRECTIVE_REGEX, " ")
            .replace(PRESS_LAP_REGEX, " ")
            .replace(REPEAT_PAREN_REGEX, " ")
            .replace(REPEAT_TOKEN_REGEX, " ")
            .replace(COMPOUND_HMS_REGEX, " ")
            .replace(COMPOUND_MS_REGEX, " ")
            .replace(PRIME_MIN_REGEX, " ")
            .replace(DOUBLE_PRIME_SEC_REGEX, " ")
            .replace(MEASURE_TOKEN_REGEX, " ")
            .replace(PACE_TOKEN_REGEX, " ")
            .replace(UNIT_SLASH_REGEX, " ")
            .replace(ZONE_TOKEN_REGEX, " ")
            .replace(DANIELS_PACE_REGEX, " ")
            .replace(POWER_HR_CADENCE_REGEX, " ")
            .replace(PARSER_KEYWORD_REGEX, " ")
            .replace('+', ' ')
            .replace('@', ' ')
            .replace(EMPTY_PARENS_REGEX, " ")
            .replace(TRAILING_SEP_REGEX, "")
            .replace(LEADING_SEP_REGEX, "")
            .replace(MULTI_SPACE_REGEX, " ")
            .trim()
        return cleaned.ifBlank { fallback }
    }

    private fun isWalkStep(step: StructuredStep): Boolean {
        val combined = "${step.label.orEmpty()} ${step.note.orEmpty()}"
        return WALK_REGEX.containsMatchIn(combined)
    }

    private fun defaultStepLabel(kind: String): String = when (kind.lowercase()) {
        "warmup" -> "Warmup"
        "work" -> "Work"
        "recovery" -> "Recovery"
        "cooldown" -> "Cooldown"
        "steady" -> "Steady"
        "transition" -> "Transition"
        else -> kind.lowercase().replaceFirstChar { it.uppercase() }
    }

    private fun rpeToHrZone(rpe: Double): Int = when {
        rpe <= 3.0 -> 1
        rpe <= 5.0 -> 2
        rpe <= 7.0 -> 3
        rpe <= 8.0 -> 4
        else -> 5
    }

    private fun collectAllSteps(nodes: List<StepNode>): List<StructuredStep> {
        val out = mutableListOf<StructuredStep>()
        for (n in nodes) {
            when (n) {
                is StructuredStep -> out.add(n)
                is RepeatGroup -> out.addAll(collectAllSteps(n.steps))
            }
        }
        return out
    }

    private fun hasExplicitPaceTarget(step: StructuredStep): Boolean {
        val t = step.target as? Target.Pace ?: return false
        return t.min != null || t.max != null || !t.zoneLabel.isNullOrBlank()
    }

    private fun hasExplicitPowerTarget(step: StructuredStep): Boolean {
        val t = step.target as? Target.Power ?: return false
        return t.ftpPercent != null || t.minWatts != null || t.maxWatts != null ||
            (!t.zoneLabel.isNullOrBlank() && resolvePowerZoneLabelToIntervals(t.zoneLabel) != null)
    }

    fun resolveWorkoutTargetMode(steps: List<StepNode>, intervalsType: String): IntervalsTargetMode {
        if (intervalsType == "WeightTraining") return IntervalsTargetMode.NOTES
        val all = collectAllSteps(steps)
        val main = all.filter { it.kind.equals("work", true) || it.kind.equals("steady", true) }
        val pool = main.ifEmpty { all }

        return when (intervalsType) {
            "Ride" -> if (pool.any(::hasExplicitPowerTarget) || all.any(::hasExplicitPowerTarget)) {
                IntervalsTargetMode.POWER
            } else {
                IntervalsTargetMode.HR
            }
            "Swim" -> if (pool.any(::hasExplicitPaceTarget) || all.any(::hasExplicitPaceTarget)) {
                IntervalsTargetMode.PACE
            } else {
                IntervalsTargetMode.HR
            }
            else -> {
                if (pool.any(::hasExplicitPaceTarget)) return IntervalsTargetMode.PACE
                val mainHasAnyTarget = pool.any { (it.target != null && it.target !is Target.Free) || it.hrZone != null }
                if (!mainHasAnyTarget && all.any(::hasExplicitPaceTarget)) IntervalsTargetMode.PACE else IntervalsTargetMode.HR
            }
        }
    }

    private fun findSlowestWorkPaceSec(steps: List<StepNode>): Double? {
        var slowest: Double? = null
        for (s in collectAllSteps(steps)) {
            if ((s.kind.equals("work", true) || s.kind.equals("steady", true))) {
                val p = s.target as? Target.Pace ?: continue
                if (p.unit.equals("sec_per_100m", ignoreCase = true)) continue
                val cand = when {
                    p.min != null && p.max != null -> maxOf(p.min, p.max)
                    p.max != null -> p.max
                    p.min != null -> p.min
                    else -> continue
                }
                if (cand > 0.0) {
                    slowest = if (slowest == null) cand else maxOf(slowest, cand)
                }
            }
        }
        return slowest
    }

    private fun formatPaceRange(secA: Double, secB: Double, isSwim: Boolean): String {
        val slowerSec = maxOf(secA.roundToInt(), secB.roundToInt()).coerceAtLeast(1)
        val fasterSec = minOf(secA.roundToInt(), secB.roundToInt()).coerceAtLeast(1)
        val slower = formatPace(slowerSec)
        val faster = formatPace(fasterSec)
        return if (isSwim) {
            if (slower == faster) "$faster/100m Pace" else "$slower/100m-$faster/100m Pace"
        } else {
            if (slower == faster) "$faster/km Pace" else "$slower-$faster/km Pace"
        }
    }

    private fun resolvePaceZoneLabel(
        rawLabel: String,
        isSwim: Boolean,
        trainingPaces: TrainingPaces?,
    ): String {
        val key = rawLabel.trim().uppercase(Locale.US).replace(Regex("\\s+PACE$"), "")
        if (!isSwim && trainingPaces != null && trainingPaces.vdot > 0.0) {
            val (easyFast, easySlow) = trainingPaces.range(PaceZone.EASY)
            if (easySlow > 0.0 && easyFast > 0.0) {
                when (key) {
                    "Z1", "RECOVERY", "REC" -> return formatPaceRange(easySlow * 1.12, easySlow, false)
                    "E", "Z2", "EASY" -> return formatPaceRange(easySlow, easyFast, false)
                    "M", "Z3", "MARATHON" -> {
                        val m = trainingPaces.mid(PaceZone.MARATHON)
                        return formatPaceRange(m + 5.0, m - 5.0, false)
                    }
                    "T", "Z4", "THRESHOLD", "TEMPO" -> {
                        val t = trainingPaces.mid(PaceZone.THRESHOLD)
                        return formatPaceRange(t + 5.0, t - 5.0, false)
                    }
                    "I", "Z5", "INTERVAL", "VO2" -> {
                        val i = trainingPaces.mid(PaceZone.INTERVAL)
                        return formatPaceRange(i + 5.0, i - 5.0, false)
                    }
                    "R", "Z6", "REPETITION", "REP" -> {
                        val r = trainingPaces.mid(PaceZone.REPETITION)
                        return formatPaceRange(r + 5.0, r - 5.0, false)
                    }
                }
            }
        }
        return when (key) {
            "RECOVERY", "REC" -> "Z1 Pace"
            "E", "EASY" -> "Z2 Pace"
            "M", "MARATHON" -> "Z3 Pace"
            "T", "THRESHOLD", "TEMPO" -> "Z4 Pace"
            "I", "INTERVAL", "VO2" -> "Z5 Pace"
            "R", "REPETITION", "REP" -> "Z6 Pace"
            else -> if (VALID_ZONE_KEY_REGEX.matches(key)) "$key Pace" else "Z2 Pace"
        }
    }

    private fun resolveAnalyticsJogRecoveryPace(
        trainingPaces: TrainingPaces?,
        slowestWorkPaceSec: Double?,
        isSwim: Boolean,
    ): String {
        if (isSwim) return "Z1 Pace"
        if (trainingPaces != null && trainingPaces.vdot > 0.0) {
            val easySlow = trainingPaces.range(PaceZone.EASY).second
            if (easySlow > 0.0) {
                return formatPaceRange(easySlow * 1.12, easySlow, false)
            }
        }
        if (slowestWorkPaceSec != null && slowestWorkPaceSec > 0.0) {
            val fast = (slowestWorkPaceSec * 1.25).roundToInt().coerceIn(360, 780)
            val slow = maxOf(fast + 15, (slowestWorkPaceSec * 1.55).roundToInt()).coerceAtMost(780)
            return formatPaceRange(slow.toDouble(), fast.toDouble(), false)
        }
        return "Z1 Pace"
    }

    private fun resolveAnalyticsEasyPace(
        trainingPaces: TrainingPaces?,
        slowestWorkPaceSec: Double?,
        isSwim: Boolean,
    ): String {
        if (isSwim) return "Z2 Pace"
        if (trainingPaces != null && trainingPaces.vdot > 0.0) {
            val (easyFast, easySlow) = trainingPaces.range(PaceZone.EASY)
            if (easySlow > 0.0 && easyFast > 0.0) {
                return formatPaceRange(easySlow, easyFast, false)
            }
        }
        if (slowestWorkPaceSec != null && slowestWorkPaceSec > 0.0) {
            val fast = (slowestWorkPaceSec * 1.20).roundToInt().coerceIn(360, 780)
            val slow = maxOf(fast + 15, (slowestWorkPaceSec * 1.38).roundToInt()).coerceAtMost(780)
            return formatPaceRange(slow.toDouble(), fast.toDouble(), false)
        }
        return "Z2 Pace"
    }

    private fun resolvePowerZoneLabelToIntervals(zoneLabel: String): String? {
        val raw = zoneLabel.trim()
        if (raw.isEmpty()) return null
        val pctMatch = Regex("""(\d+(?:\.\d+)?)\s*%""").find(raw)
        if (pctMatch != null) return "${pctMatch.groupValues[1]}%"
        val upper = raw.uppercase(java.util.Locale.US)
        val zMatch = Regex("""Z([1-7])""").find(upper)
        if (zMatch != null) return "Z${zMatch.groupValues[1]}"
        return when {
            "RECOVERY" in upper -> "Z1"
            "ANAEROBIC" in upper -> "Z6"
            "ENDURANCE" in upper || "AEROBIC" in upper -> "Z2"
            "TEMPO" in upper -> "Z3"
            "THRESHOLD" in upper || "FTP" in upper -> "Z4"
            "VO2" in upper -> "Z5"
            "SPRINT" in upper || "NEUROMUSCULAR" in upper -> "Z7"
            else -> null
        }
    }

    private fun coerceTargetForMode(
        step: StructuredStep,
        mode: IntervalsTargetMode,
        isSwim: Boolean,
        trainingPaces: TrainingPaces?,
        slowestWorkPaceSec: Double?,
    ): String {
        when (mode) {
            IntervalsTargetMode.POWER -> {
                val t = step.target as? Target.Power
                if (t != null) {
                    when {
                        t.ftpPercent != null -> return "${formatNum(t.ftpPercent)}%"
                        t.minWatts != null && t.maxWatts != null -> {
                            val lo = minOf(t.minWatts, t.maxWatts)
                            val hi = maxOf(t.minWatts, t.maxWatts)
                            return if (lo == hi) "${formatNum(lo)}w" else "${formatNum(lo)}-${formatNum(hi)}w"
                        }
                        t.minWatts != null -> return "${formatNum(t.minWatts)}w"
                        t.maxWatts != null -> return "${formatNum(t.maxWatts)}w"
                        !t.zoneLabel.isNullOrBlank() -> resolvePowerZoneLabelToIntervals(t.zoneLabel)?.let { return it }
                    }
                }
                return when (step.kind.lowercase()) {
                    "recovery", "transition" -> "50%"
                    "warmup", "cooldown" -> "55%"
                    else -> "65%"
                }
            }
            IntervalsTargetMode.HR -> {
                val t = step.target as? Target.Hr
                if (t != null) {
                    when {
                        t.minBpm != null && t.maxBpm != null -> {
                            val lo = minOf(t.minBpm, t.maxBpm)
                            val hi = maxOf(t.minBpm, t.maxBpm)
                            return if (lo == hi) "${formatNum(lo)}bpm HR" else "${formatNum(lo)}-${formatNum(hi)}bpm HR"
                        }
                        t.minBpm != null -> return "${formatNum(t.minBpm)}bpm HR"
                        t.maxBpm != null -> return "${formatNum(t.maxBpm)}bpm HR"
                        t.zone != null -> return "Z${t.zone} HR"
                    }
                }
                step.hrZone?.let { return "Z${it} HR" }
                val rpe = step.target as? Target.Rpe
                if (rpe != null) return "Z${rpeToHrZone(rpe.value)} HR"
                return if (
                    step.kind.equals("warmup", true) ||
                    step.kind.equals("cooldown", true) ||
                    step.kind.equals("recovery", true) ||
                    step.kind.equals("transition", true) ||
                    isWalkStep(step)
                ) "Z1 HR" else "Z2 HR"
            }
            IntervalsTargetMode.PACE -> {
                val t = step.target as? Target.Pace
                if (t != null) {
                    val stepIsSwim = isSwim || t.unit.equals("sec_per_100m", ignoreCase = true)
                    when {
                        t.min != null && t.max != null -> return formatPaceRange(t.min, t.max, stepIsSwim)
                        t.min != null -> return formatPaceRange(t.min, t.min, stepIsSwim)
                        t.max != null -> return formatPaceRange(t.max, t.max, stepIsSwim)
                        !t.zoneLabel.isNullOrBlank() -> return resolvePaceZoneLabel(t.zoneLabel, stepIsSwim, trainingPaces)
                    }
                }
                if (!isSwim && isWalkStep(step)) return WALK_PACE_RANGE
                if (step.kind.equals("recovery", true) || step.kind.equals("transition", true)) {
                    return resolveAnalyticsJogRecoveryPace(trainingPaces, slowestWorkPaceSec, isSwim)
                }
                if (step.kind.equals("warmup", true) || step.kind.equals("cooldown", true)) {
                    return resolveAnalyticsEasyPace(trainingPaces, slowestWorkPaceSec, isSwim)
                }
                val zoneHint = (step.target as? Target.Hr)?.zone
                    ?: step.hrZone
                    ?: (step.target as? Target.Rpe)?.let { rpeToHrZone(it.value) }
                if (zoneHint != null) {
                    return resolvePaceZoneLabel("Z${zoneHint.coerceIn(1, 6)}", isSwim, trainingPaces)
                }
                return resolveAnalyticsEasyPace(trainingPaces, slowestWorkPaceSec, isSwim)
            }
            IntervalsTargetMode.NOTES -> return ""
        }
    }

    private fun makeSetRestStep(duration: Duration): StructuredStep = StructuredStep(
        kind = "recovery",
        label = "Recovery",
        duration = duration,
    )

    private fun normalizeRepeatNodes(nodes: List<StepNode>, depth: Int = 0): List<StepNode> {
        if (depth > 4) return emptyList()
        val out = mutableListOf<StepNode>()
        for (node in nodes) {
            if (node !is RepeatGroup) {
                out.add(node)
                continue
            }
            val times = node.times.coerceIn(1, 100)
            val normalizedChildren = normalizeRepeatNodes(node.steps, depth + 1)
            if (normalizedChildren.isEmpty()) continue

            if (normalizedChildren.any { it is RepeatGroup }) {
                for (i in 0 until times) {
                    out.addAll(normalizedChildren)
                    if (i < times - 1 && node.setRest != null) {
                        out.add(makeSetRestStep(node.setRest))
                    }
                }
                continue
            }

            if (times <= 1 || normalizedChildren.size <= 1) {
                for (i in 0 until times) {
                    out.addAll(normalizedChildren)
                    if (i < times - 1 && node.setRest != null) {
                        out.add(makeSetRestStep(node.setRest))
                    }
                }
                continue
            }

            if (node.setRest == null) {
                out.add(RepeatGroup(times = times, steps = normalizedChildren, label = node.label))
            } else {
                // Repeat only sets followed by rest. Flatten single sets.
                val steps = normalizedChildren + makeSetRestStep(node.setRest)
                if (times == 2) out.addAll(steps)
                else out.add(RepeatGroup(times = times - 1, steps = steps, label = node.label))
                out.addAll(normalizedChildren)
            }
        }
        return out
    }

    private fun formatStrengthStepLine(s: StructuredStep): String {
        val label = (s.label?.takeIf { it.isNotBlank() } ?: defaultStepLabel(s.kind))
            .replace(NEWLINE_TAB_REGEX, " ")
            .trim()
        val dur = when (val d = s.duration) {
            is Duration.Time -> formatSeconds(d.seconds.coerceAtLeast(1))
            is Duration.Distance -> formatDistanceForIntervals(d.meters)
            Duration.LapPress -> "lap"
        }
        val note = s.note?.takeIf { it.isNotBlank() }?.let { " (${it.replace(NEWLINE_TAB_REGEX, " ").trim()})" } ?: ""
        return "$label $dur$note"
    }

    private fun formatStrengthNodes(nodes: List<StepNode>, indent: String = "", depth: Int = 0): List<String> {
        if (depth > 4) return emptyList()
        val lines = mutableListOf<String>()
        for (node in nodes) {
            when (node) {
                is RepeatGroup -> {
                    val times = node.times.coerceIn(1, 100)
                    val childLines = formatStrengthNodes(node.steps, "$indent  ", depth + 1)
                    if (childLines.isEmpty()) continue
                    if (times > 1) {
                        val restSuffix = node.setRest?.let {
                            " (rest ${formatStrengthStepLine(makeSetRestStep(it))})"
                        } ?: ""
                        lines.add("$indent${times}x:$restSuffix")
                        lines.addAll(childLines)
                    } else {
                        lines.addAll(formatStrengthNodes(node.steps, indent, depth + 1))
                    }
                }
                is StructuredStep -> lines.add("$indent${formatStrengthStepLine(node)}")
            }
        }
        return lines
    }

    private fun formatStrengthNotes(steps: List<StepNode>, fallbackDescription: String): String {
        val lines = formatStrengthNodes(steps)
        if (lines.isEmpty()) return fallbackDescription.trim()
        return lines.joinToString("\n").trim()
    }

    private fun renderSingleStep(
        step: StructuredStep,
        mode: IntervalsTargetMode,
        isSwim: Boolean,
        trainingPaces: TrainingPaces?,
        slowestWorkPaceSec: Double?,
    ): String {
        var label = sanitizeIntervalsLabel(step.label, defaultStepLabel(step.kind))
        val rpe = step.target as? Target.Rpe
        if (rpe != null && !RPE_IN_LABEL_REGEX.containsMatchIn(label)) {
            label = "$label RPE ${formatNum(rpe.value)}"
        }
        val measure = formatDuration(step.duration)
        val target = coerceTargetForMode(step, mode, isSwim, trainingPaces, slowestWorkPaceSec)
        val isRest = step.kind.equals("recovery", true) || step.kind.equals("transition", true)
        val restSuffix = if (isRest) " intensity=rest" else ""
        return "- $label $measure $target$restSuffix"
    }

    private fun renderStepsToIntervalsText(
        steps: List<StepNode>,
        intervalsType: String,
        trainingPaces: TrainingPaces?,
        fallbackDescription: String,
    ): String {
        val mode = resolveWorkoutTargetMode(steps, intervalsType)
        if (mode == IntervalsTargetMode.NOTES) {
            return formatStrengthNotes(steps, fallbackDescription)
        }
        val isSwim = intervalsType == "Swim"
        val slowestWorkPaceSec = if (mode == IntervalsTargetMode.PACE && !isSwim) findSlowestWorkPaceSec(steps) else null
        val normalized = normalizeRepeatNodes(steps)

        val blocks = mutableListOf<String>()
        val currentFlat = mutableListOf<String>()
        fun flushFlat() {
            if (currentFlat.isNotEmpty()) {
                blocks.add(currentFlat.joinToString("\n"))
                currentFlat.clear()
            }
        }
        for (node in normalized) {
            when (node) {
                is RepeatGroup -> {
                    flushFlat()
                    val childLines = node.steps.filterIsInstance<StructuredStep>().map { s ->
                        renderSingleStep(s, mode, isSwim, trainingPaces, slowestWorkPaceSec)
                    }
                    blocks.add("${node.times}x\n${childLines.joinToString("\n")}")
                }
                is StructuredStep -> {
                    currentFlat.add(renderSingleStep(node, mode, isSwim, trainingPaces, slowestWorkPaceSec))
                }
            }
        }
        flushFlat()
        return blocks.joinToString("\n\n").trim()
    }

    private fun formatDuration(d: Duration): String = when (d) {
        is Duration.Time -> formatSeconds(d.seconds.coerceAtLeast(1))
        is Duration.Distance -> formatDistanceForIntervals(d.meters)
        Duration.LapPress -> "press lap 10m"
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

    private fun formatPace(sec: Int): String {
        val m = sec / 60
        val s = sec % 60
        return String.format(Locale.US, "%d:%02d", m, s)
    }
}
