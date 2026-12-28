package com.runflow2.app.data.net

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.ResponseBody
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.HTTP
import retrofit2.http.Header
import retrofit2.http.Tag
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * Wire contract for https://runflow.schuelken.uk — mirrors the Flutter app's
 * Dio models exactly (see flutter/lib/data/models and api_constants.dart).
 * Mobile API lives under /api/mobile/v1, the AI coach under /api/ai.
 */
object Api {
    const val DEFAULT_BASE_URL = "https://runflow.schuelken.uk"

    val json: Json = Json {
        ignoreUnknownKeys = true
        explicitNulls = false
        encodeDefaults = false
        coerceInputValues = true
        isLenient = true
    }

    /** Lenient ISO-8601 parsing: instant, offset and (rare) plain forms. */
    fun parseInstant(raw: String?): Long? = runCatching {
        when {
            raw == null -> null
            raw.endsWith("Z") || raw.substringAfterLast('T', "").contains("Z") ->
                Instant.parse(raw).toEpochMilli()
            raw.length > 19 -> OffsetDateTime.parse(raw).toInstant().toEpochMilli()
            else -> OffsetDateTime.parse("${raw}Z").toInstant().toEpochMilli()
        }
    }.getOrNull()

    fun formatUtcDate(epochMillis: Long): String =
        DateTimeFormatter.ISO_INSTANT.format(Instant.ofEpochMilli(epochMillis))

    fun localDateString(epochMillis: Long): String {
        val d = Instant.ofEpochMilli(epochMillis).atZone(ZoneId.systemDefault()).toLocalDate()
        return "%04d-%02d-%02d".format(d.year, d.monthValue, d.dayOfMonth)
    }

    /**
     * Returns true only for loopback (`localhost`, `127.0.0.1`, `::1`, `10.0.2.2`) hosts.
     * Private LAN (RFC 1918) and CGNAT hosts require HTTPS so untrusted Wi-Fi networks
     * cannot silently downgrade traffic to cleartext HTTP.
     */
    fun isCleartextAllowedHost(host: String): Boolean {
        val normalized = host.trim().lowercase().removePrefix("[").removeSuffix("]")
        return normalized == "localhost" || normalized == "127.0.0.1" || normalized == "::1" || normalized == "10.0.2.2"
    }

    /**
     * Server URLs are origin-only (scheme + host + optional port). Paths like
     * /api/mobile/v1 must never be part of the base: API endpoints are
     * host-absolute, but the OAuth redirect URI is built by concatenation and
     * a path would silently produce a nonexistent callback URL.
     *
     * Insecure HTTP is upgraded to HTTPS for all non-loopback hosts;
     * explicit `http://` is preserved only for loopback (`localhost`, `127.0.0.1`,
     * `::1`, `10.0.2.2`). Bare hostnames without a scheme always default to `https://`.
     */
    fun normalizeServerUrl(input: String): String {
        val raw = input.trim()
        if (raw.isEmpty()) return ""
        val withScheme = if (raw.startsWith("http://", ignoreCase = true) || raw.startsWith("https://", ignoreCase = true)) {
            raw
        } else {
            "https://$raw"
        }
        return run {
            val uri = try { java.net.URI(withScheme) } catch (e: java.net.URISyntaxException) { throw IllegalArgumentException("Invalid server URL", e) }
            require(uri.userInfo == null && uri.query == null && uri.fragment == null && (uri.path.isNullOrEmpty() || uri.path == "/")) { "Enter a server origin without a path, credentials, query or fragment" }
            require(uri.scheme.equals("http", true) || uri.scheme.equals("https", true)) { "Unsupported scheme" }
            val host = uri.host?.lowercase() ?: throw IllegalArgumentException("Missing host")
            require(uri.port in -1..65535) { "Invalid port" }
            val scheme = if (isCleartextAllowedHost(host) && uri.scheme?.equals("http", ignoreCase = true) == true) "http" else "https"
            val port = if (uri.port > 0 && !(scheme == "https" && uri.port == 443) && !(scheme == "http" && uri.port == 80)) ":${uri.port}" else ""
            "$scheme://$host$port"
        }
    }
}

// ---------- auth ----------

@Serializable
data class EmailLoginRequest(val email: String, val password: String)

@Serializable
data class RegisterRequest(
    val email: String,
    val password: String,
    val name: String? = null,
)

@Serializable
data class ForgotPasswordRequest(val email: String)

@Serializable
data class ForgotPasswordResponse(
    val success: Boolean = false,
    val message: String? = null,
)

@Serializable
data class StravaLoginRequest(
    val code: String,
    val redirectUri: String? = null,
    val codeVerifier: String? = null,
)

@Serializable
data class RefreshRequest(val refreshToken: String)

@Serializable
data class AuthResponse(
    val accessToken: String,
    val refreshToken: String,
    val expiresIn: Long? = null,
    val tokenType: String? = null,
    val user: UserDto? = null,
)

@Serializable
data class UserDto(
    val id: String,
    val email: String? = null,
    val name: String? = null,
    val image: String? = null,
    val sex: String? = null,
    val birthDate: String? = null,
    val hrMax: Int? = null,
    val hrRest: Int? = null,
    val weight: Double? = null,
    val height: Double? = null,
    val vdotCorrectionFactor: Double? = null,
    val manualVdot: Double? = null,
    val autoEstimateVdot: Boolean? = null,
    val effectiveVo2maxCorrectionFactor: Double? = null,
    val includeCrossTraining: Boolean? = null,
    val emailVerified: Boolean? = null,
    val ftpWatts: Int? = null,
    val autoEstimateFtp: Boolean? = null,
    val swimCssSecPer100m: Int? = null,
    val primaryLoadMetric: String? = null,
    val hrZone1Max: Int? = null,
    val hrZone2Max: Int? = null,
    val hrZone3Max: Int? = null,
    val hrZone4Max: Int? = null,
    val hrZone5Max: Int? = null,
    val hrZone6Max: Int? = null,
    val thresholdHeartRate: Int? = null,
    val thresholdPace: Int? = null,
    val stravaConnected: Boolean? = null,
    val stravaHasWriteScope: Boolean? = null,
)

@Serializable
data class StravaLinkResponse(
    val stravaConnected: Boolean = true,
    val stravaHasWriteScope: Boolean = false,
    val stravaId: String? = null,
)

@Serializable
data class DisconnectStravaRequest(
    val deleteActivities: Boolean = false,
)

@Serializable
data class DisconnectStravaResponse(
    val message: String? = null,
    val activitiesDeleted: Int = 0,
)

@Serializable
data class DeleteAccountRequest(
    val confirm: String,
)

@Serializable
data class DeleteAccountResponse(
    val success: Boolean = false,
)

typealias UserProfileDto = UserDto

// ---------- activities ----------

/**
 * Strava-style stream arrays stored inline on the server's Activity row
 * (`Activity.streams Json`). Same key names on the wire, including the
 * snake_case `velocity_smooth`. The list endpoint never returns streams;
 * only GET /activities/{id} does.
 */
@Serializable
data class ActivityStreamsDto(
    val time: List<Double> = emptyList(), // seconds from start
    val latlng: List<List<Double>>? = null,
    val altitude: List<Double>? = null, // meters
    val heartrate: List<Double>? = null, // bpm
    val cadence: List<Double>? = null, // rpm (Strava); spm after doubling
    @SerialName("velocity_smooth") val velocitySmooth: List<Double>? = null, // m/s
    val watts: List<Double>? = null, // watts
)

@Serializable
data class CreateActivityRequest(
    val source: String? = null,
    val name: String,
    val type: String,
    val startDate: String, // UTC ISO
    val timezone: String? = null, // IANA timezone for local-time Strava fallback
    val distance: Double, // meters
    val movingTime: Int, // seconds
    val elapsedTime: Int, // seconds
    val averageHr: Double? = null,
    val maxHr: Int? = null,
    val averageCadence: Double? = null,
    val totalElevation: Double? = null,
    val hasHeartrate: Boolean? = null,
    val calories: Double? = null,
    val averageWatts: Double? = null,
    val npWatts: Double? = null,
    val trainingType: String? = null,
    val notes: String? = null,
    val streams: ActivityStreamsDto? = null,
)

@Serializable
data class UpdateActivityRequest(
    val name: String? = null,
    val notes: String? = null,
    val type: String? = null,
    val trainingType: String? = null,
)

@Serializable
data class StravaUploadResponse(
    val status: String = "uploaded",
    val stravaId: String? = null,
    val uploadId: Long? = null,
    val usedGpx: Boolean = false,
)

@Serializable
data class ActivityDto(
    val id: String,
    val stravaId: String? = null,
    val type: String? = null,
    val name: String? = null,
    val startDate: String? = null,
    val distance: Double = 0.0,
    val movingTime: Int = 0,
    val averageSpeed: Double? = null,
    val averageHr: Double? = null,
    val maxHr: Int? = null,
    val averageCadence: Double? = null,
    val hasHeartrate: Boolean = false,
    val totalElevation: Double = 0.0,
    val trimp: Double? = null,
    val runningTss: Double? = null,
    val estimatedVdot: Double? = null,
    val trainingType: String? = null,
    @SerialName("hrZone1Time") val hrZone1Time: Int = 0,
    @SerialName("hrZone2Time") val hrZone2Time: Int = 0,
    @SerialName("hrZone3Time") val hrZone3Time: Int = 0,
    @SerialName("hrZone4Time") val hrZone4Time: Int = 0,
    @SerialName("hrZone5Time") val hrZone5Time: Int = 0,
    @SerialName("hrZone6Time") val hrZone6Time: Int = 0,
    @SerialName("hrZone7Time") val hrZone7Time: Int = 0,
    val calories: Double? = null,
    // ---- v13 cycling power metrics ----
    val averageWatts: Double? = null,
    val weightedAverageWatts: Double? = null,
    val maxWatts: Double? = null,
    val deviceWatts: Boolean = false,
    val npWatts: Double? = null,
    val intensityFactor: Double? = null,
    val variabilityIndex: Double? = null,
    val bikeTss: Double? = null,
    val efficiencyFactor: Double? = null,
    val aerobicDecoupling: Double? = null,
    @SerialName("powerZone1Time") val powerZone1Time: Int = 0,
    @SerialName("powerZone2Time") val powerZone2Time: Int = 0,
    @SerialName("powerZone3Time") val powerZone3Time: Int = 0,
    @SerialName("powerZone4Time") val powerZone4Time: Int = 0,
    @SerialName("powerZone5Time") val powerZone5Time: Int = 0,
    @SerialName("powerZone6Time") val powerZone6Time: Int = 0,
    @SerialName("powerZone7Time") val powerZone7Time: Int = 0,
    // Only present in the single-activity detail response (GET /activities/{id}).
    val streams: ActivityStreamsDto? = null,
)

@Serializable
data class ActivitiesResponse(
    val activities: List<ActivityDto>,
    val total: Int = -1, // Legacy servers without totals cannot authorize pruning.
    val limit: Int = 0,
    val offset: Int = 0,
    val hasMore: Boolean = false,
)

@Serializable
data class ActivityChangesResponse(
    val activities: List<ActivityDto>,
    val deletedIds: List<String>,
    val cursor: String,
    val hasMore: Boolean,
    val reset: Boolean = false,
)

@Serializable
data class ActivityWrapper(val activity: ActivityDto)

// ---------- profile ----------

@Serializable
data class UpdateProfileRequest(
    val name: String? = null,
    val sex: String? = null,
    val birthDate: String? = null,
    val hrMax: Int? = null,
    val hrRest: Int? = null,
    val weight: Double? = null,
    val height: Double? = null,
    val vdotCorrectionFactor: Double? = null,
    val manualVdot: Double? = null,
    val autoEstimateVdot: Boolean? = null,
    val effectiveVo2maxCorrectionFactor: Double? = null,
    val includeCrossTraining: Boolean? = null,
    val ftpWatts: Int? = null,
    val autoEstimateFtp: Boolean? = null,
    val swimCssSecPer100m: Int? = null,
    val primaryLoadMetric: String? = null,
) {
    /** Explicitly clear only this nullable field when requested; otherwise omit unset VDOT keys. */
    fun toPatchJson(clearManualVdot: Boolean = false): JsonObject {
        val fields = Api.json.encodeToJsonElement(serializer(), this).jsonObject
        return if (clearManualVdot && manualVdot == null) {
            JsonObject(fields + ("manualVdot" to JsonNull))
        } else fields
    }
}

@Serializable
data class UserWrapper(val user: UserDto)

// ---------- plans ----------
//
// The server generates plans (VDOT resolution → phases → sport dispatch) and
// /api/plans accepts the mobile JWT, so the app delegates creation to the web
// engine and reconciles plans like any other entity. DTOs stay narrow, with
// one exception: structuredSteps arrives as arbitrary JSON in two server
// shapes (generator flat {"steps":[…]} and builder nested
// {"warmup":…,"main":[…],"cooldown":…}) and is captured as a raw JsonElement,
// stringified only when persisted. The builder's HR/pace ranges are captured
// too (ints for bpm, seconds-per-km doubles for pace); zone *label* strings
// and other web-only fields (color, …) are still dropped via
// ignoreUnknownKeys. adaptationType is the second exception: whether the key
// was on the wire matters as much as its value (see [AdaptationTypeWire]).

/**
 * What a server payload stated about a workout's `adaptationType` — the one
 * plan field whose *presence* carries meaning. Older servers have no such
 * column and omit the key; the candidate backend serializes the column
 * verbatim, i.e. an explicit JSON null once an adaptation was cleared.
 * kotlinx.serialization maps both onto `null` for a plain `String?`
 * (explicitNulls=false), so absence is kept as the property default:
 *
 *  - [Unset]    key absent          → no statement; the device keeps what it stored
 *  - `null`     key present, null   → the server cleared the adaptation
 *  - [Adapted]  key present, value  → the server's value
 *
 * Declared on [PlanWorkoutDto] as `AdaptationTypeWire? = Unset`; the property
 * must stay nullable with a non-null default, that is what tells the states
 * apart when decoding.
 */
sealed interface AdaptationTypeWire {
    data object Unset : AdaptationTypeWire
    data class Adapted(val type: String) : AdaptationTypeWire
}

/**
 * Bare string on the wire. [AdaptationTypeWire.Unset] re-encodes as `""` so a
 * decode → encode round trip keeps "absent" (encodeDefaults=false drops it
 * while it still equals the default).
 */
object AdaptationTypeWireSerializer : KSerializer<AdaptationTypeWire> {
    override val descriptor: SerialDescriptor =
        PrimitiveSerialDescriptor("AdaptationTypeWire", PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: AdaptationTypeWire) {
        encoder.encodeString((value as? AdaptationTypeWire.Adapted)?.type ?: "")
    }

    override fun deserialize(decoder: Decoder): AdaptationTypeWire =
        decoder.decodeString()
            .takeIf { it.isNotEmpty() }
            ?.let { AdaptationTypeWire.Adapted(it) }
            ?: AdaptationTypeWire.Unset
}

@Serializable
data class PlanWorkoutDto(
    val id: String,
    val goalId: String? = null,
    val scheduledDate: String? = null, // ISO; plan dates are UTC midnights
    val workoutType: String? = null,
    val description: String? = null,
    val phase: String? = null,
    val order: Int? = null,
    val targetDistance: Double? = null, // meters
    val targetDuration: Int? = null, // seconds
    val targetPace: Double? = null, // seconds per km
    // builder target range: pace bounds in seconds per km, HR bounds in bpm
    val targetPaceMinSecondsPerKm: Double? = null,
    val targetPaceMaxSecondsPerKm: Double? = null,
    val targetHrZone: Int? = null,
    val targetHrMinBpm: Int? = null,
    val targetHrMaxBpm: Int? = null,
    val structuredSteps: JsonElement? = null, // raw shape; parsed at record time
    val isCompleted: Boolean = false,
    val completedAt: String? = null,
    val linkedActivityId: String? = null,
    val customName: String? = null,
    val displayDesc: String? = null,
    // ---- v13 targets ----
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val targetPowerZone: Int? = null,
    val targetFtpPercent: Int? = null,
    val targetCadenceRpm: Int? = null,
    val targetRpe: Int? = null,
    val plannedTss: Double? = null,
    val sport: String? = null,
    // ---- v16 linking & adaptation ----
    // REDUCE | RESCHEDULE from the server, null once it cleared the
    // adaptation, [AdaptationTypeWire.Unset] when the key was not on the wire
    @Serializable(with = AdaptationTypeWireSerializer::class)
    val adaptationType: AdaptationTypeWire? = AdaptationTypeWire.Unset,
    val revision: Int? = null,
    val scheduledDateLocal: String? = null,
    // ---- revisioned Move receipt (PATCH response only) ----
    // A revisioned edit answers with the workout plus the resulting plan
    // revision and the server snapshot that recorded it. Absent on every
    // other read, so legacy callers that never look at them are unaffected.
    val planRevision: Int? = null,
    val snapshotId: String? = null,
)

@Serializable
data class PlanGoalDto(
    val id: String,
    val name: String? = null,
    val raceType: String? = null,
    val raceDate: String? = null, // ISO
    val planStartDate: String? = null,
    val createdAt: String? = null,
    val targetTime: Int? = null, // seconds
    val currentVdot: Double? = null,
    val weeklyMileageGoal: Double? = null, // meters
    val planWeeks: Int? = null,
    val runsPerWeek: Int? = null,
    val strengthPerWeek: Int? = null,
    val taperWeeks: Int? = null,
    val longRunDay: Int? = null, // 0=Sunday..6=Saturday
    val workoutDay: Int? = null,
    val swimDay: Int? = null,
    val restDays: List<Int>? = null, // 0..6
    val isActive: Boolean = false,
    val completedAt: String? = null,
    val sport: String? = null,
    val customDistanceM: Double? = null,
    // builder plan metadata
    val creationMode: String? = null,
    val guidanceLevel: String? = null,
    // ---- v13 ----
    val ftpAtCreation: Int? = null,
    val swimCssAtCreation: Int? = null,
    val phaseBlocks: JsonElement? = null,
    val workouts: List<PlanWorkoutDto>? = null,
    val workoutCoverage: WorkoutCoverage? = null,
    @SerialName("_count") val counts: PlanCounts? = null,
    val planRevision: Int? = null,
    val raceDateLocal: String? = null,
    val planStartDateLocal: String? = null,
    val requireWorkoutRevisions: Boolean = false,
    val revisionedMoveAvailable: Boolean = false,
) {
    // Older servers omit coverage. Only an explicit array can authorize pruning.
    val hasCompleteWorkoutList: Boolean
        get() {
            val rows = workouts ?: return false
            if (counts?.workouts != null && counts.workouts != rows.size) return false
            return workoutCoverage?.let { it.complete && it.returned == rows.size && it.total == rows.size } ?: true
        }
}

@Serializable
data class WorkoutCoverage(val complete: Boolean, val returned: Int, val total: Int)

@Serializable
data class PlanCounts(val workouts: Int? = null)

@Serializable
data class PlansResponse(val goals: List<PlanGoalDto>) {
    init {
        // Validate identity before Room can upsert a row under another goal
        // or use a duplicate to satisfy the server's coverage count.
        val goalIds = mutableSetOf<String>()
        val workoutIds = mutableSetOf<String>()
        for (goal in goals) {
            require(goal.id.isNotBlank() && goalIds.add(goal.id)) { "Invalid plan ID in snapshot" }
            for (row in goal.workouts.orEmpty()) {
                require(row.id.isNotBlank() && workoutIds.add(row.id) &&
                    (row.goalId == null || row.goalId == goal.id)) { "Invalid workout ID in snapshot" }
            }
        }
    }
}

@Serializable
data class CreatePlanResponse(val goal: PlanGoalDto, val plan: PlanGoalDto? = null)

/**
 * Body for POST /api/plans/import — an explicit workout list (NO server-side
 * regeneration), the upload path for device-created plans. Units mirror
 * [CreatePlanRequest]/[CreateWorkoutRequest]: meters, seconds, seconds per km,
 * date-only strings, JS days 0..6. workoutType/phase carry the RAW web enum
 * values so server-only types (BRICK, TRANSITION_PRACTICE, …) and phases
 * (ENDURANCE, TUNE_UP, …) survive the round trip.
 */
@Serializable
data class ImportPlanRequest(
    val name: String,
    val sport: String? = null, // RUN | TRIATHLON
    val raceType: String? = null, // null for no-race plans
    val customDistanceM: Double? = null,
    val raceDate: String? = null, // YYYY-MM-DD
    val planStartDate: String? = null, // YYYY-MM-DD
    val targetTime: Int? = null, // seconds
    val planWeeks: Int? = null,
    val taperWeeks: Int? = null,
    val peakWeeks: Int? = null,
    val buildWeeks: Int? = null,
    val currentVdot: Double? = null,
    val weeklyMileageGoal: Int? = null, // meters
    val runsPerWeek: Int? = null,
    val ridesPerWeek: Int? = null,
    val swimsPerWeek: Int? = null,
    val strengthPerWeek: Int? = null,
    val longRunDay: Int? = null, // 0=Sunday..6=Saturday
    val workoutDay: Int? = null,
    val restDays: List<Int>? = null, // 0..6
    val creationMode: String? = null, // server defaults to EXPERT_MANUAL
    val workouts: List<ImportWorkoutRequest>,
)

/** One workout of [ImportPlanRequest]; [localId] is echoed back in the idMap. */
@Serializable
data class ImportWorkoutRequest(
    val localId: String,
    val scheduledDate: String, // YYYY-MM-DD
    val workoutType: String, // raw web enum value
    val phase: String, // raw web enum value
    val description: String? = null,
    val customName: String? = null,
    val targetDistance: Double? = null, // meters
    val targetDuration: Int? = null, // seconds
    val targetPace: Double? = null, // seconds per km
    val targetHrZone: Int? = null,
    val targetHrMinBpm: Int? = null,
    val targetHrMaxBpm: Int? = null,
    val targetPaceMinSecondsPerKm: Double? = null,
    val targetPaceMaxSecondsPerKm: Double? = null,
    val structuredSteps: JsonElement? = null, // generator flat shape, raw
    val order: Int, // explicit, always sent (server default is the array index)
    // ---- v13 targets ----
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val targetPowerZone: Int? = null,
    val targetFtpPercent: Int? = null,
    val targetCadenceRpm: Int? = null,
    val targetRpe: Int? = null,
    val plannedTss: Double? = null,
    val sport: String? = null,
    // ---- v16 linking & adaptation ----
    val adaptationType: String? = null,
)

/** Response of POST /api/plans/import: new goal id + localId → server workout id. */
@Serializable
data class ImportPlanResponse(
    val goalId: String,
    val idMap: Map<String, String> = emptyMap(),
) {
    fun covers(localIds: Set<String>): Boolean = goalId.isNotBlank() && idMap.keys == localIds &&
        idMap.values.none { it.isBlank() } && idMap.values.toSet().size == localIds.size
}

/** Body for POST /api/plans — the web's PlanCreateInputSchema (distances in meters, days 0..6). */
@Serializable
data class CreatePlanRequest(
    val name: String,
    val baselineVdot: Double? = null,
    val baselineFtpWatts: Int? = null,
    val sport: String? = null, // RUN | TRIATHLON | NO_RACE
    val raceType: String? = null,
    val raceDate: String? = null, // YYYY-MM-DD (parses as UTC midnight server-side)
    val planStartDate: String? = null,
    val durationWeeks: Int? = null, // plan length for NO_RACE plans
    val runsPerWeek: Int? = null,
    val ridesPerWeek: Int? = null,
    val swimsPerWeek: Int? = null,
    val strengthPerWeek: Int? = null,
    val weeklyMileageGoal: Double? = null, // meters
    val startWeeklyMileage: Double? = null, // meters; null = server derives from history
    val maxLongRunKm: Double? = null, // kilometers
    val taperWeeks: Int? = null,
    val peakWeeks: Int? = null,
    val buildWeeks: Int? = null,
    val longRunDay: Int? = null, // 0=Sunday..6=Saturday
    val workoutDay: Int? = null,
    val swimDay: Int? = null,
    val restDays: List<Int>? = null, // 0..6
    val targetTime: Int? = null, // seconds
    val calibrationTime: Int? = null, // seconds
    val calibrationDistance: String? = null, // 5K | 10K | HALF | MARATHON
    val customDistanceM: Double? = null,
    val customSwimDistM: Double? = null,
    val customBikeDistM: Double? = null,
    val customRunDistM: Double? = null,
    val backyardLoopDistM: Double? = null, // meters; goal metadata on the server
    val targetLaps: Int? = null, // backyard laps goal (1-100)
    val maxHeartRate: Int? = null,
    val restingHeartRate: Int? = null,
    val thresholdHeartRate: Int? = null,
    val thresholdPaceSecondsPerKm: Double? = null,
    val matchToMyWhoosh: Boolean? = null,
    val mywhooshPlanId: String? = null,
    val planSource: String? = null,
)

@Serializable
data class PatchWorkoutRequest(
    val workoutType: String? = null,
    val description: String? = null,
    val targetDistance: Double? = null, // meters
    val targetPace: Double? = null, // seconds per km
    val targetDuration: Int? = null, // seconds
    val scheduledDate: String? = null, // YYYY-MM-DD
    val isCompleted: Boolean? = null,
    // builder fields (seconds per km / bpm as on the wire)
    val customName: String? = null,
    val targetHrZone: Int? = null,
    val targetHrMinBpm: Int? = null,
    val targetHrMaxBpm: Int? = null,
    val targetPaceMinSecondsPerKm: Double? = null,
    val targetPaceMaxSecondsPerKm: Double? = null,
    // builder structuredSteps (nested builder JSON, raw); the server PATCH
    // route whitelists and persists it
    val structuredSteps: JsonElement? = null,
    // ---- v13 targets ----
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val targetPowerZone: Int? = null,
    val targetFtpPercent: Int? = null,
    val targetCadenceRpm: Int? = null,
    val targetRpe: Int? = null,
    val plannedTss: Double? = null,
    val sport: String? = null,
    // ---- v16 linking & adaptation ----
    val linkedActivityId: String? = null,
    /** REDUCE | RESCHEDULE persists the adaptation; omitted (null) preserves the server value. */
    val adaptationType: String? = null,
    /**
     * Outbox-only marker: the server must clear the persisted adaptation. It
     * reads an explicit `"adaptationType": null` as "clear", but a null
     * [adaptationType] never reaches the wire on its own (explicitNulls=false
     * drops it), so the intent rides inside the queued payload as this flag
     * and [toWireBody] expands it. Only the wire body is ever sent.
     */
    val clearAdaptationType: Boolean = false,
    /** Outbox-only field mask for edits queued behind a Move. */
    val editedFields: Set<String>? = null,
    // ---- revisioned workout edits ----
    val expectedPlanRevision: Int? = null,
    val expectedWorkoutRevision: Int? = null,
)

/**
 * The outbox sends full workout state; null explicitly removes an old link.
 * `adaptationType` follows the server's three-way contract instead of the
 * local column: a REDUCE/RESCHEDULE string is mirrored, an omitted key
 * preserves the server value and [PatchWorkoutRequest.clearAdaptationType]
 * becomes an explicit null that clears it.
 */
fun PatchWorkoutRequest.toWireBody(): kotlinx.serialization.json.JsonObject {
    // encodeDefaults=false keeps the outbox-only marker off the wire once it
    // is back at its default
    val source = copy(clearAdaptationType = false, editedFields = null)
    val fields = Api.json.encodeToJsonElement(PatchWorkoutRequest.serializer(), source)
        as kotlinx.serialization.json.JsonObject
    val body = LinkedHashMap(fields)
    if (isCompleted != null && linkedActivityId == null) {
        body["linkedActivityId"] = kotlinx.serialization.json.JsonNull
    }
    if (clearAdaptationType && adaptationType == null) {
        body["adaptationType"] = kotlinx.serialization.json.JsonNull
    }
    editedFields?.let { mask ->
        body.keys.retainAll(mask + setOf("expectedPlanRevision", "expectedWorkoutRevision"))
        mask.forEach { body.putIfAbsent(it, kotlinx.serialization.json.JsonNull) }
    }
    return kotlinx.serialization.json.JsonObject(body)
}


@Serializable
data class UpdateGoalRequest(
    val name: String? = null,
    val targetTime: Int? = null,
    val isActive: Boolean? = null,
)

/**
 * Body for POST /api/plan-advanced/{goalId}/workouts. The route requires a
 * valid scheduledDate, a server WorkoutType and a non-empty description;
 * everything else is optional and defaults server-side.
 */
@Serializable
data class CreateWorkoutRequest(
    val scheduledDate: String, // YYYY-MM-DD
    val workoutType: String,
    val description: String,
    val phase: String? = null, // server PlanPhase name
    val customName: String? = null,
    val targetDistance: Double? = null, // meters
    val targetPace: Double? = null, // seconds per km
    val targetDuration: Int? = null, // seconds
    val structuredSteps: JsonElement? = null, // builder nested shape, raw
    // ---- v13 targets ----
    val targetPowerWatts: Int? = null,
    val targetPowerMinWatts: Int? = null,
    val targetPowerMaxWatts: Int? = null,
    val targetPowerZone: Int? = null,
    val targetFtpPercent: Int? = null,
    val targetCadenceRpm: Int? = null,
    val targetRpe: Int? = null,
    val plannedTss: Double? = null,
    val sport: String? = null,
    // ---- v16 linking & adaptation ----
    val adaptationType: String? = null,
)

/** Outbox payload for workout_create: the create body plus the owning goal. */
@Serializable
data class WorkoutCreatePayload(
    val goalId: String,
    val workout: CreateWorkoutRequest,
)

/** Outbox payload for workout_delete: the delete route is goal-scoped. */
@Serializable
data class WorkoutDeletePayload(val goalId: String)

@Serializable
data class WorkoutWrapper(val workout: PlanWorkoutDto)

@Serializable
data class GoalWrapper(val goal: PlanGoalDto)

// ---------- server-side sync trigger ----------

@Serializable
data class TriggerSyncRequest(val automatic: Boolean)

@Serializable
data class TriggerSyncResponse(
    val success: Boolean = false,
    val activitiesSynced: Int = 0,
    val lastSyncAt: String? = null,
    val syncStarted: Boolean = false,
)

@Serializable
data class ServerSyncProgress(val syncInProgress: Boolean, val lastSyncAt: String? = null)

// ---------- AI activity feedback (web's "AI overview") ----------

/** Mirrors the server's ActivityAiFeedback row (three markdown sections). */
@Serializable
data class AiFeedbackDto(
    val id: String? = null,
    val activityId: String? = null,
    val plannedComparison: String? = null,
    val progressAnalysis: String? = null,
    val goalTrajectory: String? = null,
    val generatedAt: String? = null,
)

/**
 * GET returns {feedback, cached}; a successful POST can also return
 * {queued: true, message} when the LLM run exceeds the server's 90 s
 * budget (it enqueues a background job instead).
 */
@Serializable
data class AiFeedbackResponse(
    val feedback: AiFeedbackDto? = null,
    val cached: Boolean = false,
    val queued: Boolean = false,
    val message: String? = null,
)

@Serializable
data class GenerateFeedbackRequest(
    val activityId: String,
    val regenerate: Boolean = false,
)

// ---------- AI coach ----------

@Serializable
data class ChatSessionDto(
    val id: String,
    val title: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
)

@Serializable
data class ChatSessionsWrapper(val sessions: List<ChatSessionDto> = emptyList())

@Serializable
data class ChatSessionWrapper(val session: ChatSessionDto)

@Serializable
data class ChatMessageDto(
    val id: String,
    val sessionId: String? = null,
    val role: String = "user",
    val content: String = "",
    val createdAt: String? = null,
    val activityId: String? = null,
    val metadata: kotlinx.serialization.json.JsonObject? = null,
)

@Serializable
data class ChatMessagesWrapper(val messages: List<ChatMessageDto> = emptyList())

@Serializable
data class SendChatRequest(
    val message: String,
    val sessionId: String,
    val clientLocalDate: String,
    // When set, the server injects this activity's full context into the
    // coach's system prompt ("discuss this run" threads).
    val activityId: String? = null,
    val activityIds: List<String>? = null,
    val mode: String? = null,
    val modelOverride: String? = null,
)

@Serializable
data class AvailableModelDto(
    val id: String,
    val label: String,
    val providerType: String = "",
    val supportsReasoning: Boolean = false,
    val tierHint: String = "balanced",
)

@Serializable
data class AiModeDefaultsDto(
    val fast: String? = null,
    val deep: String? = null,
)

@Serializable
data class AiSettingsResponseDto(
    val availableModels: List<AvailableModelDto> = emptyList(),
    val modeDefaults: AiModeDefaultsDto? = null,
    val isByok: Boolean = false,
)

@Serializable
data class PlanChangeApplyRequest(
    val operations: kotlinx.serialization.json.JsonArray,
    val expectedPlanRevision: Int,
    val proposalHash: String,
    val idempotencyKey: String,
)

@Serializable
data class PlanChangeUndoRequest(
    val receiptId: String,
)

// ---------- Intervals.icu integration ----------

@Serializable
data class IntervalsConnectionDto(
    val id: String = "",
    val externalAthleteId: String? = null,
    val autoPullActivities: Boolean = true,
    val autoPushWorkouts: Boolean = false,
    val lastSyncAt: String? = null,
    val lastSyncStatus: String? = null,
    val lastError: String? = null,
)

@Serializable
data class IntervalsConnectionResponse(
    val connected: Boolean = false,
    val connection: IntervalsConnectionDto? = null,
)

@Serializable
data class ConnectIntervalsRequest(
    val athleteId: String,
    val apiKey: String,
)

@Serializable
data class UpdateIntervalsSettingsRequest(
    val autoPushWorkouts: Boolean? = null,
    val autoPullActivities: Boolean? = null,
)

@Serializable
data class PushIntervalsRequest(
    val goalId: String? = null,
    val expectedPlanRevision: Int? = null,
    val expectedWorkoutRevision: Int? = null,
    val mode: String? = null,
    val daysAhead: Int? = null,
    val workoutId: String? = null,
)

@Serializable
data class PushIntervalsResponse(
    val pushed: Int = 0,
    val failed: Int = 0,
    val total: Int = 0,
    val daysAhead: Int = 14,
    val updated: Int = 0,
    val alreadyPushed: Boolean = false,
    val externalEventId: String? = null,
    val pushedWorkoutIds: List<String> = emptyList(),
)

@Serializable
data class SyncIntervalsRequest(
    val daysBack: Int,
)

@Serializable
data class SyncIntervalsResponse(
    val activitiesImported: Int = 0,
    val activitiesDeduplicated: Int = 0,
    val wellnessSynced: Int = 0,
    val pairedWorkouts: Int = 0,
)

// ---------- readiness (daily health metrics + score sync) ----------
//
// Mirrors Web/src/lib/readiness/serialization.ts serializeDailyRecord: the
// *Json columns can contain legacy shapes and additional server inputs.
// Keep their raw values so the per-day base and a conditional update can
// preserve fields Android does not edit.

@Serializable
data class ServerReadinessDto(
    val id: String? = null,
    val date: String = "", // yyyy-MM-dd
    val etag: String? = null,
    val compositeScore: Double = 0.0,
    val state: String = "unavailable",
    val confidence: String = "unavailable",
    val componentScores: JsonElement? = null,
    val reasons: JsonElement? = null,
    val rhrJson: JsonElement? = null,
    val sleepJson: JsonElement? = null,
    val loadJson: JsonElement? = null,
    val subjectiveJson: JsonElement? = null,
    val hrvJson: JsonElement? = null,
    val overrideJson: JsonElement? = null,
    val computedAt: String? = null, // ISO-8601
    val syncedAt: String? = null, // ISO-8601
    val maxHr: Int? = null,
    val restingHr: Int? = null,
    val createdAt: String? = null, // ISO-8601
    val updatedAt: String? = null, // ISO-8601
)

/** Body of PUT /api/mobile/v1/readiness/baseline (server ReadinessBaseline row). */
@Serializable
data class BaselineDto(
    val rhrMedian30Day: Double? = null,
    val sleepAverage28Day: Double? = null,
)

// ---------- analytics (server-side two-metric stats) ----------

/**
 * GET /api/mobile/v1/analytics/stats — the server's two-metric computation
 * (the same shared helper behind the web's /api/analytics/stats):
 * bestEffortVdot is THE planning metric (training paces, plan creation,
 * projections), aerobicVo2max the HR-based fitness trend (display only).
 * Every field is nullable so an older server without them still parses — the
 * app then runs its on-device engine only. The full response carries many
 * more fields; ignoreUnknownKeys drops them.
 */
@Serializable
data class AnalyticsStatsDto(
    val bestEffortVdot: Double? = null, // resolved training VDOT
    val autoEstimatedVdot: Double? = null,
    val vdotSource: String? = null,
    val manualVdot: Double? = null,
    val autoEstimateVdot: Boolean? = null,
    val vdotCorrectionFactor: Double? = null,
    val currentVdot: Double? = null,
    val aerobicVo2max: Double? = null,
    val computedAt: String? = null, // ISO-8601 — the freshness anchor for the cache
)

// ---------- cycling analytics ----------

@Serializable
data class CogganZoneDto(
    val zone: Int = 1,
    val name: String = "",
    val minWatts: Int = 0,
    val maxWatts: Int = 0,
    val minWkg: Double? = null,
    val maxWkg: Double? = null,
)

@Serializable
data class CyclingFtpDto(
    val ftpWatts: Int? = null,
    val eFtpWatts: Int? = null,
    val autoEstimateFtp: Boolean = true,
    val weightKg: Double? = null,
    val wPerKg: Double? = null,
    val zones: List<CogganZoneDto> = emptyList(),
)

@Serializable
data class CyclingSummaryDto(
    val totalRides: Int = 0,
    val totalDistanceM: Double = 0.0,
    val totalMovingTimeSec: Int = 0,
    val totalElevationM: Double = 0.0,
    val totalKilojoules: Double = 0.0,
    val avgWatts: Double? = null,
    val maxWatts: Double? = null,
    val avgNpWatts: Double? = null,
    val avgIf: Double? = null,
    val avgVi: Double? = null,
    val totalBikeTss: Double = 0.0,
    val avgEfficiencyFactor: Double? = null,
    val avgDecouplingPct: Double? = null,
)

@Serializable
data class CyclingRideSeriesDto(
    val id: String = "",
    val date: String = "",
    val name: String = "",
    val distanceM: Double = 0.0,
    val movingTimeSec: Int = 0,
    val avgWatts: Double? = null,
    val npWatts: Double? = null,
    val maxWatts: Double? = null,
    @SerialName("if") val ifFactor: Double? = null,
    val vi: Double? = null,
    val bikeTss: Double? = null,
    val ef: Double? = null,
    val decouplingPct: Double? = null,
    val deviceWatts: Boolean = false,
)

@Serializable
data class CyclingPmcPointDto(
    val date: String = "",
    val ctlCombined: Double = 0.0,
    val atlCombined: Double = 0.0,
    val tsbCombined: Double = 0.0,
    val ctlRunning: Double = 0.0,
    val atlRunning: Double = 0.0,
    val tsbRunning: Double = 0.0,
    val ctlBike: Double = 0.0,
    val atlBike: Double = 0.0,
    val tsbBike: Double = 0.0,
    val runTss: Double = 0.0,
    val bikeTss: Double = 0.0,
    val trimp: Double = 0.0,
)

@Serializable
data class CyclingAnalyticsDto(
    val ftp: CyclingFtpDto? = null,
    val summary: CyclingSummaryDto? = null,
    val zoneDistributionSec: List<Int> = emptyList(),
    val ridesSeries: List<CyclingRideSeriesDto> = emptyList(),
    val pmcSeries: List<CyclingPmcPointDto> = emptyList(),
)

/**
 * All paths are absolute (leading slash) so one Retrofit instance serves both
 * the /api/mobile/v1 API and the /api/ai coach endpoints.
 */
interface RunFlowApi {
    // auth (unauthenticated endpoints)
    @POST("/api/mobile/v1/auth/email-login")
    suspend fun emailLogin(@Body body: EmailLoginRequest): AuthResponse

    @POST("/api/mobile/v1/auth/register")
    suspend fun register(@Body body: RegisterRequest): AuthResponse

    @POST("/api/mobile/v1/auth/forgot-password")
    suspend fun forgotPassword(@Body body: ForgotPasswordRequest): ForgotPasswordResponse

    @POST("/api/mobile/v1/auth/logout")
    suspend fun logout(): retrofit2.Response<Unit>

    @POST("/api/mobile/v1/auth/login")
    suspend fun stravaLogin(@Body body: StravaLoginRequest): AuthResponse

    @POST("/api/mobile/v1/auth/strava/link")
    suspend fun linkStrava(@Body body: StravaLoginRequest): StravaLinkResponse

    @POST("/api/user/strava/disconnect")
    suspend fun disconnectStrava(@Body body: DisconnectStravaRequest): DisconnectStravaResponse

    @HTTP(method = "DELETE", path = "/api/user/delete", hasBody = true)
    suspend fun deleteAccount(@Body body: DeleteAccountRequest): DeleteAccountResponse

    @POST("/api/mobile/v1/auth/refresh")
    suspend fun refresh(@Body body: RefreshRequest): AuthResponse

    // activities
    @GET("/api/mobile/v1/activities")
    suspend fun activities(
        @Query("limit") limit: Int = 100,
        @Query("offset") offset: Int = 0,
    ): ActivitiesResponse

    @GET("/api/mobile/v1/activities/changes")
    suspend fun activityChanges(@Query("cursor") cursor: String? = null): ActivityChangesResponse

    @POST("/api/mobile/v1/activities")
    suspend fun createActivity(
        @Body body: CreateActivityRequest,
        @Header("Idempotency-Key") recordingKey: String? = null,
    ): ActivityWrapper

    @DELETE("/api/mobile/v1/activities")
    suspend fun cancelActivityCreate(@Header("Idempotency-Key") recordingKey: String): retrofit2.Response<Unit>

    @PUT("/api/mobile/v1/activities/{id}")
    suspend fun updateActivity(@Path("id") id: String, @Body body: UpdateActivityRequest): ActivityWrapper

    @DELETE("/api/mobile/v1/activities/{id}")
    suspend fun deleteActivity(@Path("id") id: String): retrofit2.Response<Unit>

    /** Full record including `streams` — the list endpoint deliberately omits them. */
    @GET("/api/mobile/v1/activities/{id}")
    suspend fun activityDetail(@Path("id") id: String): ActivityWrapper

    /** Server-backed Strava upload (GPX when streams exist, manual Strava activity otherwise). */
    @POST("/api/mobile/v1/activities/{id}/strava-upload")
    suspend fun uploadActivityToStrava(@Path("id") id: String, @Header("X-RunFlow-Automatic") automatic: Boolean? = null): retrofit2.Response<StravaUploadResponse>

    // profile
    @GET("/api/mobile/v1/user/profile")
    suspend fun profile(): UserWrapper

    @PATCH("/api/mobile/v1/user/profile")
    suspend fun updateProfile(@Body body: JsonObject): UserWrapper

    // plans — /api/plans is the web app's own API and accepts the mobile JWT.
    // POST runs the full server generation pipeline and returns the goal
    // including all generated workouts (201, aliased as both goal and plan).
    @GET("/api/plans")
    suspend fun plans(): PlansResponse

    /**
     * Server-side plan export (the web layout engine): format "pdf" | "csv".
     * 404 when the goal only exists locally — the caller falls back to the
     * on-device renderer.
     */
    @Streaming
    @GET("/api/mobile/v1/goals/{id}/export")
    suspend fun exportPlan(@Path("id") id: String, @Query("format") format: String): ResponseBody

    @POST("/api/plans")
    suspend fun createPlan(@Body body: CreatePlanRequest): CreatePlanResponse

    // Uploads a device-created plan (explicit workout list — the server does
    // NOT regenerate). Returns the new server goal id plus a localId → server
    // workout id map for the local remap. (201, raw web enums stored
    // verbatim.) [idempotencyKey] is omitted when null; a stable one lets a
    // retry after a lost response replay the first answer instead of
    // importing the plan twice.
    @POST("/api/plans/import")
    suspend fun importPlan(
        @Body body: ImportPlanRequest,
        @Header("Idempotency-Key") idempotencyKey: String? = null,
    ): ImportPlanResponse

    // workout-level edits (targets, description, date shift, completion).
    // A revisioned Move additionally sends [idempotencyKey]; the header is
    // omitted when null, so legacy full-state PATCH callers are unchanged.
    @PATCH("/api/mobile/v1/workouts/{id}")
    suspend fun patchWorkout(
        @Path("id") id: String,
        @Body body: kotlinx.serialization.json.JsonObject,
        @Header("Idempotency-Key") idempotencyKey: String? = null,
    ): PlanWorkoutDto

    // workout create/delete on existing plans (goal-scoped web routes that
    // accept the mobile JWT; create snapshots, returns 201 + { workout })
    @POST("/api/plan-advanced/{goalId}/workouts")
    suspend fun createWorkout(
        @Path("goalId") goalId: String,
        @Header("Idempotency-Key") idempotencyKey: String,
        @Body body: CreateWorkoutRequest,
    ): WorkoutWrapper

    @DELETE("/api/plan-advanced/{goalId}/workouts/{workoutId}")
    suspend fun deleteWorkout(
        @Path("goalId") goalId: String,
        @Path("workoutId") workoutId: String,
    ): retrofit2.Response<Unit>

    // goal-level edits (metadata only) and delete (hard delete)
    @PUT("/api/mobile/v1/goals/{id}")
    suspend fun updateGoal(@Path("id") id: String, @Body body: UpdateGoalRequest): GoalWrapper

    @DELETE("/api/mobile/v1/goals/{id}")
    suspend fun deleteGoal(@Path("id") id: String): retrofit2.Response<Unit>

    // server-side sync (e.g. Strava import); 409 = already running
    @POST("/api/mobile/v1/sync")
    suspend fun triggerServerSync(@Body request: TriggerSyncRequest): TriggerSyncResponse

    @GET("/api/mobile/v1/sync?progress=1")
    suspend fun serverSyncProgress(): ServerSyncProgress

    // analytics — the server's two-metric stats (web-parity computation).
    // Cached on-device after a sync and preferred while fresh; offline or
    // stale, the on-device engine (AnalyticsEngine) stays authoritative.
    @GET("/api/mobile/v1/analytics/stats")
    suspend fun analyticsStats(): AnalyticsStatsDto

    @GET("/api/mobile/v1/analytics/cycling")
    suspend fun cyclingAnalytics(@Query("range") range: String = "90d"): CyclingAnalyticsDto

    // readiness — daily health metrics + computed score. The POST upserts by
    // (userId, date) and answers the serialized record; the body is ignored.
    @POST("/api/mobile/v1/readiness/daily")
    suspend fun postReadinessDaily(
        @Body body: kotlinx.serialization.json.JsonObject,
        @Header("If-Match") ifMatch: String?,
        @Header("If-None-Match") ifNoneMatch: String?,
        @Tag scope: ReadinessRequestScope? = null,
    ): retrofit2.Response<ServerReadinessDto>

    @GET("/api/mobile/v1/readiness/daily")
    suspend fun getReadinessDaily(
        @Query("date") date: String,
        @Tag scope: ReadinessRequestScope? = null,
    ): retrofit2.Response<JsonElement>

    @GET("/api/mobile/v1/readiness/history")
    suspend fun getReadinessHistory(
        @Query("start") start: String, // yyyy-MM-dd inclusive
        @Query("end") end: String, // yyyy-MM-dd inclusive
        @Tag scope: ReadinessRequestScope? = null,
    ): List<ServerReadinessDto>

    @PUT("/api/mobile/v1/readiness/baseline")
    suspend fun putReadinessBaseline(
        @Body body: BaselineDto,
        @Tag scope: ReadinessRequestScope? = null,
    ): retrofit2.Response<Unit>

    // AI coach
    @GET("/api/ai/chat/sessions")
    suspend fun chatSessions(): ChatSessionsWrapper

    // AI overview per activity (web's "AI Coach Feedback")
    @GET("/api/mobile/v1/ai/activity-feedback")
    suspend fun activityFeedback(@Query("activityId") activityId: String): AiFeedbackResponse

    // Raw response: a queued 429 or an on-demand timeout still carries a JSON body.
    @POST("/api/mobile/v1/ai/activity-feedback")
    suspend fun generateActivityFeedback(@Body body: GenerateFeedbackRequest): retrofit2.Response<AiFeedbackResponse>

    @POST("/api/ai/chat/sessions")
    suspend fun createChatSession(): ChatSessionWrapper

    @DELETE("/api/ai/chat/sessions")
    suspend fun deleteChatSession(@Query("sessionId") sessionId: String): retrofit2.Response<Unit>

    @GET("/api/ai/chat/history")
    suspend fun chatHistory(@Query("sessionId") sessionId: String): ChatMessagesWrapper

    /** Per-activity thread ("discuss this run") — the server filters by activityId. */
    @GET("/api/ai/chat/history")
    suspend fun chatHistoryByActivity(@Query("activityId") activityId: String): ChatMessagesWrapper

    @GET("/api/ai/settings")
    suspend fun aiSettings(): AiSettingsResponseDto

    @POST("/api/plan-advanced/{goalId}/plan-change/apply")
    suspend fun applyPlanChange(
        @Path("goalId") goalId: String,
        @Body body: PlanChangeApplyRequest,
    ): retrofit2.Response<JsonElement>

    @POST("/api/plan-advanced/{goalId}/plan-change/undo")
    suspend fun undoPlanChange(
        @Path("goalId") goalId: String,
        @Body body: PlanChangeUndoRequest,
    ): retrofit2.Response<JsonElement>

    // Intervals.icu two-way integration
    @GET("/api/integrations/intervals/connection")
    suspend fun intervalsConnection(): IntervalsConnectionResponse

    @POST("/api/integrations/intervals/connection")
    suspend fun connectIntervals(@Body body: ConnectIntervalsRequest): IntervalsConnectionResponse

    @PATCH("/api/integrations/intervals/connection")
    suspend fun updateIntervalsSettings(@Body body: UpdateIntervalsSettingsRequest): IntervalsConnectionResponse

    @DELETE("/api/integrations/intervals/connection")
    suspend fun disconnectIntervals(): retrofit2.Response<Unit>

    @POST("/api/integrations/intervals/push")
    suspend fun pushIntervalsWorkouts(@Body body: PushIntervalsRequest): PushIntervalsResponse

    @POST("/api/integrations/intervals/sync")
    suspend fun syncIntervals(@Body body: SyncIntervalsRequest): SyncIntervalsResponse
}
