package com.runflow2.app.data.sync

import com.runflow2.app.data.parsePlanDate
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.AdaptationTypeWire
import com.runflow2.app.data.net.CreatePlanRequest
import com.runflow2.app.data.net.CreateWorkoutRequest
import com.runflow2.app.data.net.ImportPlanRequest
import com.runflow2.app.data.net.ImportWorkoutRequest
import com.runflow2.app.data.net.PatchWorkoutRequest
import com.runflow2.app.data.net.PlanGoalDto
import com.runflow2.app.data.net.PlanWorkoutDto
import com.runflow2.app.data.net.WorkoutCreatePayload
import com.runflow2.app.data.net.WorkoutDeletePayload
import com.runflow2.app.data.net.UpdateGoalRequest
import com.runflow2.app.data.net.toWireBody
import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.SyncQueueEntity
import com.runflow2.app.data.db.WorkoutEntity
import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.RaceType
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.plan.PlanSpec
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/*
 * Bridge between the server plan contract (meters, JS days 0..6, ISO dates,
 * restDays as an array) and the local Room schema (km, DayOfWeek 1..7, epoch
 * millis, restDays as CSV). Pure Kotlin so it is unit-testable on the JVM.
 */

/** Server days are 0=Sunday..6=Saturday (JS getDay); the app uses DayOfWeek 1..7. */
fun serverDayToDow(serverDay: Int?): DayOfWeek? =
    serverDay?.takeIf { it in 0..6 }?.let { DayOfWeek.of(if (it == 0) 7 else it) }

fun dowToServerDay(day: DayOfWeek): Int = day.value % 7

/**
 * Server plan dates are stored as UTC midnights ("2026-09-27T00:00:00.000Z").
 * Converting those through Instant → local zone would drift the calendar day
 * for zones behind UTC, so date-only midnights are re-anchored to local
 * midnight of the same calendar day.
 */
fun serverDateToEpochMillis(raw: String?): Long? {
    if (raw == null) return null
    val dateOnly = Regex("^(\\d{4}-\\d{2}-\\d{2})(?:$|T00:00:00)").find(raw)?.groupValues?.get(1)
    if (dateOnly != null) {
        return runCatching {
            LocalDate.parse(dateOnly).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        }.getOrNull()
    }
    return Api.parseInstant(raw)
}

/** Epoch millis (local midnight) → "yyyy-MM-dd", the server's date-only form. */
fun epochMillisToServerDate(millis: Long): String =
    Instant.ofEpochMilli(millis).atZone(ZoneId.systemDefault()).toLocalDate().toString()

/**
 * The calendar day a request carries for a plan row. The persisted canonical
 * day wins: legacy epoch millis are re-derived in the device's current zone,
 * so the same row would upload on a different day after a time-zone change.
 * Rows written before the canonical columns existed have no label
 * (`WorkoutEntity.hasVerifiedDate` is false) and keep the legacy reading —
 * callers surface that instead of mistaking it for a confirmed day.
 */
internal fun planDayOnTheWire(canonicalDay: String?, legacyEpochMillis: Long): String =
    parsePlanDate(canonicalDay)?.toString() ?: epochMillisToServerDate(legacyEpochMillis)

private fun parseWorkoutType(raw: String?): WorkoutType =
    raw?.let { runCatching { WorkoutType.valueOf(it) }.getOrNull() } ?: WorkoutType.OTHER

private fun parsePhase(raw: String?): PlanPhase =
    raw?.let { runCatching { PlanPhase.valueOf(it) }.getOrNull() } ?: PlanPhase.BASE

fun parseRaceType(raw: String?): RaceType =
    runCatching { RaceType.valueOf(raw ?: "") }.getOrDefault(RaceType.NONE)

/** The only values the server PATCH route accepts for `adaptationType` (its zod enum). */
private val SERVER_ADAPTATION_TYPES = setOf("REDUCE", "RESCHEDULE")

/**
 * Server adaptation → Room column. A value outside the server contract folds
 * to null exactly like an unknown workout type or phase does: the dashboard
 * can only render REDUCE and RESCHEDULE, and a PATCH carrying anything else
 * is rejected with a 400, which would dead-letter every later edit of the row.
 */
private fun parseAdaptationType(wire: AdaptationTypeWire?): String? =
    (wire as? AdaptationTypeWire.Adapted)?.type?.takeIf { it in SERVER_ADAPTATION_TYPES }

/**
 * displayDesc (the user-facing name) and description compose into one card
 * text. The web derives displayDesc as a prefix of description ("Intervals:
 * 5x800m" vs "Intervals: 5x800m @ 3:42/km"), so a mere "·" join would show
 * the same words twice — redundant names collapse into the fuller text.
 */
internal fun composeDescription(name: String?, desc: String?): String {
    val n = name?.trim()?.takeIf { it.isNotBlank() }
    val d = desc?.trim()?.takeIf { it.isNotBlank() }
    if (n == null) return d ?: "Workout"
    if (d == null) return n
    // Self-heal rows poisoned by the old exact-equality-only join ("n · d").
    val body = d.removePrefix("$n ·").trim()
    return when {
        body.isEmpty() || body == n -> n
        body.startsWith(n) -> body
        // Full-length names are generator-derived; a short one inside the text
        // ("Run" ⊂ "Trail Run 10k") is a coincidence, not redundancy.
        n.length >= 8 && body.contains(n) -> body
        n.contains(d) -> n
        else -> "$n · $d"
    }
}

fun PlanWorkoutDto.toWorkoutEntity(goalId: String, dirty: Boolean = false): WorkoutEntity? {
    val canonicalDate = parsePlanDate(scheduledDateLocal)?.toString()
    val dateMs = serverDateToEpochMillis(scheduledDate)
        ?: serverDateToEpochMillis(canonicalDate)
        ?: return null
    return WorkoutEntity(
        id = id,
        goalId = goalId,
        scheduledDate = dateMs,
        workoutType = parseWorkoutType(workoutType).name,
        phase = parsePhase(phase).name,
        webWorkoutType = workoutType,
        webPhase = phase,
        description = composeDescription(displayDesc ?: customName, description),
        targetDistanceKm = targetDistance?.let { it / 1000.0 },
        targetPaceSecPerKm = targetPace?.toInt(),
        targetDurationSec = targetDuration,
        customName = customName,
        targetHrZone = targetHrZone,
        targetHrMinBpm = targetHrMinBpm,
        targetHrMaxBpm = targetHrMaxBpm,
        targetPaceMinSecPerKm = targetPaceMinSecondsPerKm,
        targetPaceMaxSecPerKm = targetPaceMaxSecondsPerKm,
        structuredStepsJson = structuredSteps?.toString(),
        isCompleted = isCompleted,
        completedAt = Api.parseInstant(completedAt) ?: serverDateToEpochMillis(completedAt),
        activityId = linkedActivityId,
        sortIndex = order ?: 0,
        isDemo = false,
        dirty = dirty,
        targetPowerWatts = targetPowerWatts,
        targetPowerMinWatts = targetPowerMinWatts,
        targetPowerMaxWatts = targetPowerMaxWatts,
        targetPowerZone = targetPowerZone,
        targetFtpPercent = targetFtpPercent,
        targetCadenceRpm = targetCadenceRpm,
        targetRpe = targetRpe,
        plannedTss = plannedTss,
        sport = sport ?: "RUN",
        adaptationType = parseAdaptationType(adaptationType),
        revision = revision?.takeIf { it >= 0 },
        scheduledDateLocal = canonicalDate,
        scheduledDateSource = canonicalDate?.let { "server" },
    )
}

/** Whether the pulled payload carried an `adaptationType` key for this workout (see [AdaptationTypeWire]). */
val PlanWorkoutDto.adaptationTypeProvided: Boolean
    get() = adaptationType != AdaptationTypeWire.Unset

/** Per server workout id: did the payload state an `adaptationType`? Feed for [mergeServerWorkouts]. */
fun PlanGoalDto.adaptationTypePresence(): Map<String, Boolean> =
    workouts.orEmpty().associate { it.id to it.adaptationTypeProvided }

/**
 * Maps a server goal (+ workouts) into local rows. Returns null when the plan
 * is unusable (no dates at all). A missing raceDate (no-race plans) falls back
 * to the last scheduled workout or the canonical start date for an empty plan.
 */
fun PlanGoalDto.toEntities(): Pair<GoalEntity, List<WorkoutEntity>>? {
    val workoutEntities = workouts.orEmpty().mapNotNull { it.toWorkoutEntity(id) }
    val canonicalRaceDate = parsePlanDate(raceDateLocal)?.toString()
    val canonicalStartDate = parsePlanDate(planStartDateLocal)?.toString()
    val raceDateMs = serverDateToEpochMillis(raceDate)
        ?: serverDateToEpochMillis(canonicalRaceDate)
        ?: workoutEntities.maxOfOrNull { it.scheduledDate }
        ?: serverDateToEpochMillis(canonicalStartDate)
        ?: return null
    val startMs = serverDateToEpochMillis(planStartDate) ?: serverDateToEpochMillis(canonicalStartDate)
    val weeks = planWeeks ?: 12
    val weeklyKm = weeklyMileageGoal?.let { it / 1000.0 }
        ?: if (workoutEntities.isEmpty()) 0.0
        else workoutEntities.sumOf { it.targetDistanceKm ?: 0.0 } / weeks
    val goal = GoalEntity(
        id = id,
        name = name?.takeIf { it.isNotBlank() } ?: "Training plan",
        raceType = parseRaceType(raceType).name,
        raceDate = raceDateMs,
        targetTimeSec = targetTime,
        weeklyKmGoal = weeklyKm,
        planWeeks = weeks,
        runsPerWeek = runsPerWeek ?: 4,
        strengthPerWeek = strengthPerWeek ?: 0,
        longRunDay = (serverDayToDow(longRunDay) ?: DayOfWeek.SUNDAY).value,
        workoutDay = (serverDayToDow(workoutDay) ?: DayOfWeek.THURSDAY).value,
        restDays = restDays.orEmpty()
            .mapNotNull { serverDayToDow(it) }
            .toSet()
            .joinToString(",") { it.value.toString() },
        taperWeeks = taperWeeks ?: 2,
        vdotAtCreation = currentVdot,
        isActive = isActive,
        createdAt = Api.parseInstant(createdAt) ?: serverDateToEpochMillis(createdAt) ?: System.currentTimeMillis(),
        completedAt = Api.parseInstant(completedAt) ?: serverDateToEpochMillis(completedAt),
        customDistanceKm = customDistanceM?.let { it / 1000.0 },
        isDemo = false,
        planStartDate = startMs,
        isLocalOnly = false,
        dirty = false,
        creationMode = creationMode,
        guidanceLevel = guidanceLevel,
        ftpAtCreation = ftpAtCreation,
        swimCssAtCreation = swimCssAtCreation,
        phaseBlocksJson = phaseBlocks?.toString(),
        planRevision = planRevision?.takeIf { it >= 0 },
        raceDateLocal = canonicalRaceDate,
        raceDateSource = canonicalRaceDate?.let { "server" },
        planStartDateLocal = canonicalStartDate,
        planStartDateSource = canonicalStartDate?.let { "server" },
        requireWorkoutRevisions = requireWorkoutRevisions,
        revisionedMoveAvailable = revisionedMoveAvailable,
    )
    return goal to workoutEntities
}

/**
 * Server-wins merge for a synced plan's workouts. Rows with queued local edits
 * (dirty) survive untouched; everything else takes the server version; dirty
 * rows the server no longer has are kept until their outbox item resolves.
 *
 * [adaptationTypeProvided] (per server workout id, see
 * [PlanGoalDto.adaptationTypePresence]) tells whether the payload carried the
 * `adaptationType` key. A server that omits it made no statement, so a clean
 * row keeps its locally persisted adaptation instead of losing it to the
 * mapped default; an explicit null or a value still wins. Unknown ids count
 * as provided — plain server-wins, the behaviour before the flag existed.
 */
fun mergeServerWorkouts(
    local: List<WorkoutEntity>,
    server: List<WorkoutEntity>,
    adaptationTypeProvided: Map<String, Boolean> = emptyMap(),
): List<WorkoutEntity> {
    val localById = local.associateBy { it.id }
    val out = ArrayList<WorkoutEntity>(server.size + local.size)
    val seen = HashSet<String>(server.size)
    for (s in server) {
        seen += s.id
        val l = localById[s.id]
        out += when {
            l != null && l.dirty -> l
            l != null && s.adaptationType == null && l.adaptationType != null && adaptationTypeProvided[s.id] == false ->
                s.copy(adaptationType = l.adaptationType)
            else -> s
        }
    }
    local.filterTo(out) { it.id !in seen && it.dirty }
    return out
}

/** Wizard label → server calibration distance enum. */
fun calibrationDistanceFor(label: String): String? = when (label) {
    "5K" -> "5K"
    "10K" -> "10K"
    "Half Marathon" -> "HALF"
    "Marathon" -> "MARATHON"
    else -> null
}

/** Builds the POST /api/plans body (web's PlanCreateInputSchema) from a wizard spec. */
fun PlanSpec.toCreatePlanRequest(): CreatePlanRequest {
    val noRace = raceType == RaceType.NONE
    val startMonday = startDate.with(DayOfWeek.MONDAY)
    return CreatePlanRequest(
        baselineVdot = vdot?.takeIf { it > 0 && it <= 100 },
        baselineFtpWatts = ftpWatts?.takeIf { it in 40..1000 && (raceType.tri || (ridesPerWeek ?: 0) > 0) },
        name = name,
        sport = sport ?: when {
            noRace -> "NO_RACE"
            raceType.tri -> "TRIATHLON"
            else -> "RUN"
        },
        raceType = if (noRace) null else raceType.name,
        raceDate = if (noRace) null else raceDate.toString(),
        planStartDate = startMonday.toString(),
        durationWeeks = if (noRace) {
            ((raceDate.toEpochDay() - startMonday.toEpochDay()) / 7).toInt().coerceIn(4, 52)
        } else null,
        runsPerWeek = runsPerWeek,
        ridesPerWeek = ridesPerWeek,
        swimsPerWeek = swimsPerWeek,
        strengthPerWeek = strengthPerWeek,
        weeklyMileageGoal = weeklyKm * 1000.0,
        startWeeklyMileage = startWeeklyKm?.times(1000.0),
        maxLongRunKm = longRunKm,
        taperWeeks = taperWeeks,
        peakWeeks = peakWeeks,
        buildWeeks = buildWeeks,
        longRunDay = dowToServerDay(longRunDay),
        workoutDay = dowToServerDay(workoutDay),
        swimDay = swimDay?.let { dowToServerDay(it) },
        restDays = restDays.map { dowToServerDay(it) }.sorted(),
        targetTime = targetTimeSec,
        calibrationTime = calibrationTimeSec,
        calibrationDistance = calibrationDistance,
        customDistanceM = customDistanceKm?.let { it * 1000.0 },
        customSwimDistM = customSwimKm?.let { it * 1000.0 },
        customBikeDistM = customBikeKm?.let { it * 1000.0 },
        customRunDistM = customRunKm?.let { it * 1000.0 },
        backyardLoopDistM = backyardLoopKm?.let { it * 1000.0 },
        targetLaps = targetLaps,
        maxHeartRate = maxHeartRate,
        restingHeartRate = restingHeartRate,
        thresholdHeartRate = thresholdHeartRate,
        thresholdPaceSecondsPerKm = thresholdPaceSecPerKm?.toDouble(),
        matchToMyWhoosh = matchToMyWhoosh,
        mywhooshPlanId = mywhooshPlanId,
        planSource = "mobile",
    )
}

/**
 * Full-state PATCH payload for a workout edit (meters, s/km, date-only).
 * structuredSteps is forwarded as raw JSON ONLY when the entity carries it;
 * the server PATCH route whitelists and persists it along with the builder
 * fields below, and the pull merge re-syncs it from the server.
 *
 * adaptationType is mirrored only while the row carries a value the server
 * knows; otherwise the key stays off the wire (the server preserves its own
 * value) unless [clearAdaptationType] asks for the explicit null that clears it.
 */
fun WorkoutEntity.toPatchRequest(
    linkedServerActivityId: String? = this.activityId,
    clearAdaptationType: Boolean = false,
): PatchWorkoutRequest = PatchWorkoutRequest(
    workoutType = workoutType,
    description = description,
    targetDistance = targetDistanceKm?.let { it * 1000.0 },
    targetPace = targetPaceSecPerKm?.toDouble(),
    targetDuration = targetDurationSec,
    scheduledDate = planDayOnTheWire(scheduledDateLocal, scheduledDate),
    isCompleted = isCompleted,
    linkedActivityId = linkedServerActivityId,
    customName = customName,
    targetHrZone = targetHrZone,
    targetHrMinBpm = targetHrMinBpm,
    targetHrMaxBpm = targetHrMaxBpm,
    targetPaceMinSecondsPerKm = targetPaceMinSecPerKm,
    targetPaceMaxSecondsPerKm = targetPaceMaxSecPerKm,
    structuredSteps = structuredStepsJson?.let {
        runCatching { Api.json.parseToJsonElement(it) }.getOrNull()
    },
    targetPowerWatts = targetPowerWatts,
    targetPowerMinWatts = targetPowerMinWatts,
    targetPowerMaxWatts = targetPowerMaxWatts,
    targetPowerZone = targetPowerZone,
    targetFtpPercent = targetFtpPercent,
    targetCadenceRpm = targetCadenceRpm,
    targetRpe = targetRpe,
    plannedTss = plannedTss,
    sport = sport,
    adaptationType = adaptationType?.takeIf { it in SERVER_ADAPTATION_TYPES },
    clearAdaptationType = clearAdaptationType,
)

/**
 * Whether persisting [edited] over the [stored] row drops a known adaptation
 * — the one edit that has to reach the server as an explicit
 * `"adaptationType": null`, because an omitted key would preserve it
 * (un-complete and snapshot undo both clear the column). A row that never
 * carried one stays silent: the device never clears an adaptation it has not
 * seen, one the web may have applied since the last pull.
 */
fun clearsAdaptationType(stored: WorkoutEntity?, edited: WorkoutEntity): Boolean =
    stored?.adaptationType != null && edited.adaptationType == null

/**
 * Outbox payload for workout_create: the POST /api/plan-advanced/{goalId}/
 * workouts body (meters, s/km, date-only) plus the owning goal id. The route
 * demands a non-empty description; the caller guarantees one.
 */
fun WorkoutEntity.toCreateWorkoutPayload(goalId: String): WorkoutCreatePayload = WorkoutCreatePayload(
    goalId = goalId,
    workout = CreateWorkoutRequest(
        scheduledDate = planDayOnTheWire(scheduledDateLocal, scheduledDate),
        workoutType = workoutType,
        description = description,
        phase = phase,
        customName = customName,
        targetDistance = targetDistanceKm?.let { it * 1000.0 },
        targetPace = targetPaceSecPerKm?.toDouble(),
        targetDuration = targetDurationSec,
        structuredSteps = structuredStepsJson?.let {
            runCatching { Api.json.parseToJsonElement(it) }.getOrNull()
        },
        targetPowerWatts = targetPowerWatts,
        targetPowerMinWatts = targetPowerMinWatts,
        targetPowerMaxWatts = targetPowerMaxWatts,
        targetPowerZone = targetPowerZone,
        targetFtpPercent = targetFtpPercent,
        targetCadenceRpm = targetCadenceRpm,
        targetRpe = targetRpe,
        plannedTss = plannedTss,
        sport = sport,
    ),
)

/**
 * Applies a freshly created server workout onto its local temp row after the
 * workout_create push resolves: the server row (with its real id) wins, while
 * local-only state the create response cannot know — sort position, manual
 * completion, activity link — carries over. dirty clears; completion is OR-ed
 * so a manual complete that raced the push survives.
 */
fun reconcileCreatedWorkout(local: WorkoutEntity, server: WorkoutEntity): WorkoutEntity = server.copy(
    sortIndex = local.sortIndex,
    isCompleted = local.isCompleted || server.isCompleted,
    completedAt = local.completedAt ?: server.completedAt,
    activityId = local.activityId,
    dirty = false,
)

// ---- plan upload (POST /api/plans/import) ----

/**
 * Serializes one workout for the import endpoint. The RAW web enum columns
 * win when present (the generator's BRICK/TRANSITION_PRACTICE/ENDURANCE/…
 * values that collapse at DB-write time); the collapsed domain values are
 * the fallback for rows without them. Units follow [toCreateWorkoutPayload]:
 * distance meters, pace seconds per km, duration seconds, date-only.
 */
fun WorkoutEntity.toImportWorkoutRequest(order: Int): ImportWorkoutRequest = ImportWorkoutRequest(
    localId = id,
    scheduledDate = planDayOnTheWire(scheduledDateLocal, scheduledDate),
    workoutType = webWorkoutType ?: workoutType,
    phase = webPhase ?: phase,
    description = description,
    customName = customName,
    targetDistance = targetDistanceKm?.let { it * 1000.0 },
    targetDuration = targetDurationSec,
    targetPace = targetPaceSecPerKm?.toDouble(),
    targetHrZone = targetHrZone,
    targetHrMinBpm = targetHrMinBpm,
    targetHrMaxBpm = targetHrMaxBpm,
    targetPaceMinSecondsPerKm = targetPaceMinSecPerKm,
    targetPaceMaxSecondsPerKm = targetPaceMaxSecPerKm,
    structuredSteps = structuredStepsJson?.let {
        runCatching { Api.json.parseToJsonElement(it) }.getOrNull()
    },
    order = order,
    targetPowerWatts = targetPowerWatts,
    targetPowerMinWatts = targetPowerMinWatts,
    targetPowerMaxWatts = targetPowerMaxWatts,
    targetPowerZone = targetPowerZone,
    targetFtpPercent = targetFtpPercent,
    targetCadenceRpm = targetCadenceRpm,
    targetRpe = targetRpe,
    plannedTss = plannedTss,
    sport = sport,
)

/**
 * Serializes a device-created goal (+ its serialized workouts) for the import
 * endpoint — the same goal scalars the wizard sends to POST /api/plans, with
 * local Room units converted to the wire contract (km → meters, DayOfWeek
 * 1..7 → JS days 0..6, dates as YYYY-MM-DD).
 */
fun GoalEntity.toImportPlanRequest(workouts: List<ImportWorkoutRequest>): ImportPlanRequest {
    val race = parseRaceType(raceType)
    val noRace = race == RaceType.NONE
    return ImportPlanRequest(
        name = name,
        sport = when {
            noRace -> "RUN"
            race.tri -> "TRIATHLON"
            else -> "RUN"
        },
        raceType = if (noRace) null else race.name,
        customDistanceM = customDistanceKm?.let { it * 1000.0 },
        raceDate = if (noRace) null else planDayOnTheWire(raceDateLocal, raceDate),
        planStartDate = planStartDate?.let { planDayOnTheWire(planStartDateLocal, it) },
        targetTime = targetTimeSec,
        planWeeks = planWeeks,
        taperWeeks = taperWeeks,
        currentVdot = vdotAtCreation,
        weeklyMileageGoal = (weeklyKmGoal * 1000).roundToInt(),
        runsPerWeek = runsPerWeek,
        strengthPerWeek = strengthPerWeek,
        longRunDay = longRunDay % 7,
        workoutDay = workoutDay % 7,
        restDays = restDays.split(',').mapNotNull { it.toIntOrNull() }.map { it % 7 }.sorted(),
        creationMode = creationMode,
        workouts = workouts,
    )
}

/**
 * Pure id remap after a successful plan upload: local rows move onto the
 * server ids (goal + every workout via the idMap) while local-only state —
 * completion, activity link, sort position, structured steps, raw web enums —
 * carries over untouched. Queued outbox items survive too: workout-scoped
 * items re-point their localId onto the new workout id, goal-scoped ones onto
 * the new goal id, and goal references inside payload JSON (the goal-scoped
 * create/delete bodies) are rewritten. Everything the caller needs for ONE
 * Room transaction comes back in a [PlanRemap].
 */
data class PlanRemap(
    val goal: GoalEntity,
    val workouts: List<WorkoutEntity>,
    /** Outbox items to insert: copies of the re-pointed pending items. */
    val reQueued: List<SyncQueueEntity>,
    /** Row ids of the superseded pending items (mark them completed). */
    val consumedQueueIds: List<Long>,
)

fun remapUploadedPlan(
    goal: GoalEntity,
    workouts: List<WorkoutEntity>,
    serverGoalId: String,
    idMap: Map<String, String>,
    /** Pending outbox items per old workout id (update/create/delete). */
    workoutQueueItems: Map<String, List<SyncQueueEntity>>,
    /** Pending goal_update / goal_delete items (localId = old goal id). */
    goalQueueItems: List<SyncQueueEntity>,
    /** Wire dates sent in the import request per old workout id, to detect moves during upload. */
    uploadedDates: Map<String, String> = emptyMap(),
    uploadedGoal: GoalEntity = goal,
    uploadedWorkouts: Map<String, WorkoutEntity> = emptyMap(),
): PlanRemap {
    // Plan import creates the schedule only; completion/link state,
    // adaptations, and any date move made while the upload was in flight
    // must follow as a workout PATCH once the server workout IDs exist.
    val stateUpdates = workouts.filter { w ->
        val dateChangedDuringUpload = uploadedDates[w.id]?.let { sentDate ->
            planDayOnTheWire(w.scheduledDateLocal, w.scheduledDate) != sentDate
        } == true
        val edited = uploadedWorkouts[w.id]?.let { it.toPatchRequest() != w.toPatchRequest() } == true
        (w.isCompleted || w.activityId != null || w.adaptationType in SERVER_ADAPTATION_TYPES || dateChangedDuringUpload || edited) &&
            workoutQueueItems[w.id].orEmpty().none { it.entityType == SyncManager.TYPE_WORKOUT_UPDATE }
    }
    val dirtyWorkoutIds = stateUpdates.mapTo(mutableSetOf()) { it.id }
    workoutQueueItems.forEach { (id, items) ->
        if (items.any { it.entityType == SyncManager.TYPE_WORKOUT_UPDATE }) dirtyWorkoutIds += id
    }
    val remappedWorkouts = workouts.map { w ->
        val serverId = idMap[w.id]
        w.copy(
            // No idMap entry means the workout was created during the upload
            // round-trip (or the server echo was incomplete) — keep the local
            // id and stay dirty so the next pull cannot prune the row; its
            // create is queued below.
            id = serverId ?: w.id,
            goalId = serverGoalId,
            dirty = serverId == null || w.id in dirtyWorkoutIds,
        )
    }
    val reQueued = mutableListOf<SyncQueueEntity>()
    val consumed = mutableListOf<Long>()
    val removed = (uploadedWorkouts.keys + uploadedDates.keys) - workouts.map { it.id }.toSet()
    for (oldId in removed) {
        val serverId = idMap[oldId] ?: continue
        reQueued += SyncQueueEntity(
            entityType = SyncManager.TYPE_WORKOUT_DELETE,
            localId = serverId,
            payloadJson = Api.json.encodeToString(WorkoutDeletePayload.serializer(), WorkoutDeletePayload(serverGoalId)),
        )
    }
    val goalChange = UpdateGoalRequest(
        name = goal.name.takeIf { it != uploadedGoal.name },
        targetTime = goal.targetTimeSec.takeIf { it != uploadedGoal.targetTimeSec },
        isActive = goal.isActive.takeIf { !it || it != uploadedGoal.isActive },
    )
    if (goalChange != UpdateGoalRequest() && goalQueueItems.none { it.entityType == SyncManager.TYPE_GOAL_UPDATE }) {
        reQueued += SyncQueueEntity(
            entityType = SyncManager.TYPE_GOAL_UPDATE,
            localId = serverGoalId,
            payloadJson = Api.json.encodeToString(UpdateGoalRequest.serializer(), goalChange),
        )
    }
    // workouts the server has not seen yet must still reach it
    for (w in workouts) {
        if (idMap[w.id] == null && workoutQueueItems[w.id].orEmpty().none { it.entityType == SyncManager.TYPE_WORKOUT_CREATE }) {
            reQueued += SyncQueueEntity(
                entityType = SyncManager.TYPE_WORKOUT_CREATE,
                localId = w.id,
                payloadJson = Api.json.encodeToString(
                    WorkoutCreatePayload.serializer(),
                    w.toCreateWorkoutPayload(serverGoalId),
                ),
            )
        }
    }
    for (w in stateUpdates) {
        val patch = w.toPatchRequest()
        val before = uploadedWorkouts[w.id]?.toPatchRequest()?.toWireBody()
        val after = patch.toWireBody()
        val cleared = before?.keys.orEmpty() - after.keys
        val request = if (cleared.isEmpty()) patch else patch.copy(editedFields = after.keys + cleared)
        reQueued += SyncQueueEntity(
            entityType = SyncManager.TYPE_WORKOUT_UPDATE,
            localId = idMap[w.id] ?: w.id,
            payloadJson = Api.json.encodeToString(PatchWorkoutRequest.serializer(), request),
        )
    }
    for ((oldWorkoutId, items) in workoutQueueItems) {
        val newId = idMap[oldWorkoutId] ?: oldWorkoutId
        for (item in items) {
            reQueued += item.copy(id = 0, localId = newId, payloadJson = remapPayloadGoal(item.payloadJson, serverGoalId))
            consumed += item.id
        }
    }
    for (item in goalQueueItems) {
        reQueued += item.copy(id = 0, localId = serverGoalId, payloadJson = remapPayloadGoal(item.payloadJson, serverGoalId))
        consumed += item.id
    }
    return PlanRemap(
        goal = goal.copy(id = serverGoalId, isLocalOnly = false,
            dirty = reQueued.any { it.entityType == SyncManager.TYPE_GOAL_UPDATE }),
        workouts = remappedWorkouts,
        reQueued = reQueued,
        consumedQueueIds = consumed,
    )
}

/**
 * Rewrites the goalId inside goal-scoped outbox payloads (WorkoutCreatePayload
 * / WorkoutDeletePayload). Other payloads don't carry a goal id and pass
 * through unchanged; unparseable JSON also passes through — the item keeps
 * its old payload and dead-letters on drain exactly as it would have.
 */
private fun remapPayloadGoal(payloadJson: String, serverGoalId: String): String {
    val obj = runCatching { Api.json.parseToJsonElement(payloadJson).jsonObject }.getOrNull() ?: return payloadJson
    if (obj["goalId"] == null) return payloadJson
    return Api.json.encodeToString(
        kotlinx.serialization.json.JsonElement.serializer(),
        buildJsonObject {
            obj.forEach { (k, v) -> if (k != "goalId") put(k, v) }
            put("goalId", JsonPrimitive(serverGoalId))
        },
    )
}
