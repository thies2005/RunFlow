package com.runflow2.app.data.ai

import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.WorkoutType
import com.runflow2.app.domain.plan.structured.StructuredWorkoutV2
import com.runflow2.app.domain.plan.structured.flattenStructuredWorkout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.time.LocalDate
import kotlin.math.roundToInt

/**
 * Deterministically parses and validates fenced ```workout and ```plan-draft JSON
 * blocks emitted by local BYOK AI Coach models, producing hash-bound
 * `plan_change_proposal` and `plan_draft_proposal` cards compatible with
 * [CoachVisualCards].
 *
 * Security invariants:
 * - Never executes mutations directly; only produces a preview card bound by
 *   `proposalHash = "local-<sha256(goalId|canonicalOps)>"`.
 * - Enforces strict action allowlist (`add`, `move`, `reduce`, `modify`, `delete`),
 *   operation count cap (<= 14 in standard chat, <= 40 in Plan Studio), date bounds
 *   (2000..2100), and numeric bounds.
 */
object LocalWorkoutProposalParser {
    const val MAX_LOCAL_OPERATIONS = 14
    const val MAX_PLAN_STUDIO_OPERATIONS = 40
    const val MAX_WORKOUTS_PER_GOAL = 400
    const val LOCAL_HASH_PREFIX = "local-"
    const val LOCAL_UNDO_PREFIX = "local-undo-"

    private val json = Json { ignoreUnknownKeys = true; isLenient = false }
    private val fenceRegex = Regex("```(?:workout|runflow-workout)\\s*\\r?\\n([\\s\\S]*?)```", RegexOption.IGNORE_CASE)
    private val planDraftFenceRegex = Regex("```(?:plan-draft|plan_draft|runflow-plan-draft)\\s*\\r?\\n([\\s\\S]*?)```", RegexOption.IGNORE_CASE)
    private val isoDateOrTimestampRegex = Regex("^(\\d{4}-\\d{2}-\\d{2})(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:\\d{2})?)?$")
    private val validActions = setOf("add", "move", "reduce", "modify", "delete")

    data class ParsedLocalOp(
        val action: String,
        val workoutId: String? = null,
        val scheduledDate: String? = null,
        val workoutType: WorkoutType? = null,
        val phase: PlanPhase? = null,
        val name: String? = null,
        val description: String? = null,
        val distanceKm: Double? = null,
        val targetDurationSec: Int? = null,
        val paceSecPerKm: Int? = null,
        val targetPaceMinSecPerKm: Int? = null,
        val targetPaceMaxSecPerKm: Int? = null,
        val targetHrZone: Int? = null,
        val structuredStepsJson: String? = null,
        val summary: String,
    )

    /**
     * Extracts valid ```workout and ```plan-draft blocks from [markdown] and wraps
     * them in a serialized JSON array of visual cards, or returns `null` if none
     * are present.
     */
    fun extractCardsJson(
        markdown: String,
        goalId: String?,
        maxOperations: Int = MAX_LOCAL_OPERATIONS,
    ): String? {
        val cards = mutableListOf<JsonObject>()

        val draftCard = parsePlanDraftCard(markdown)
        if (draftCard != null) {
            cards.add(draftCard)
        }

        if (!goalId.isNullOrBlank()) {
            val cappedMax = maxOperations.coerceIn(1, MAX_PLAN_STUDIO_OPERATIONS)
            val ops = parseOperations(markdown, cappedMax)
            if (ops.isNotEmpty()) {
                val opsJson = buildJsonArray {
                    for (op in ops) {
                        add(buildJsonObject {
                            put("action", op.action)
                            op.workoutId?.let { put("workoutId", it) }
                            op.scheduledDate?.let { put("scheduledDate", it) }
                            op.workoutType?.let { put("workoutType", it.name) }
                            op.phase?.let { put("phase", it.name) }
                            op.name?.let { put("name", it) }
                            op.description?.let { put("description", it) }
                            op.distanceKm?.let { put("distanceKm", it) }
                            op.targetDurationSec?.let { put("targetDurationSec", it) }
                            op.paceSecPerKm?.let { put("paceSecPerKm", it) }
                            op.targetPaceMinSecPerKm?.let { put("targetPaceMinSecPerKm", it) }
                            op.targetPaceMaxSecPerKm?.let { put("targetPaceMaxSecPerKm", it) }
                            op.targetHrZone?.let { put("targetHrZone", it) }
                            op.structuredStepsJson?.let { put("structuredStepsJson", it) }
                        })
                    }
                }
                val proposalHash = computeLocalHash(goalId, opsJson)
                val changesJson = buildJsonArray {
                    for (op in ops) {
                        add(buildJsonObject {
                            put("summary", op.summary)
                            put("before", buildJsonObject {
                                put("scheduledDate", "")
                            })
                            put("after", buildJsonObject {
                                put("scheduledDate", op.scheduledDate.orEmpty())
                                op.targetDurationSec?.let { put("targetDuration", it) }
                            })
                        })
                    }
                }
                cards.add(buildJsonObject {
                    put("type", "plan_change_proposal")
                    put("data", buildJsonObject {
                        put("goalId", goalId)
                        put("proposalHash", proposalHash)
                        put("basePlanRevision", 0)
                        put("reason", "Local AI Coach workout proposal (applies offline-first to your active plan)")
                        put("operations", opsJson)
                        put("changes", changesJson)
                        put("safetyAdvisories", buildJsonArray {})
                    })
                })
            }
        }

        if (cards.isEmpty()) return null
        return buildJsonArray { cards.forEach { add(it) } }.toString()
    }

    fun parsePlanDraftCard(markdown: String): JsonObject? {
        for (match in planDraftFenceRegex.findAll(markdown)) {
            val raw = match.groupValues[1].trim()
            if (raw.isEmpty() || raw.length > 16_384) continue
            val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: continue
            val name = obj.str("name")?.replace(Regex("[\\r\\n\\t]+"), " ")?.trim()?.take(120)?.takeIf { it.isNotEmpty() }
                ?: continue
            val sport = obj.str("sport")?.trim()?.uppercase()?.takeIf {
                it in setOf("RUN", "BIKE", "TRIATHLON", "SWIM", "OTHER")
            } ?: "RUN"
            val raceType = obj.str("raceType")?.trim()?.take(60)?.takeIf { it.isNotEmpty() }
            val raceDate = normalizeIsoDate(obj.str("raceDate"))
            val weeks = obj.wholeInt("weeks")?.takeIf { it in 1..52 }
            val weeklyVolumeHint = obj.str("weeklyVolumeHint")?.trim()?.take(100)?.takeIf { it.isNotEmpty() }
            val method = obj.str("method")?.trim()?.take(100)?.takeIf { it.isNotEmpty() }
            val rationale = obj.str("rationale")?.replace(Regex("[\\r\\n\\t]+"), " ")?.trim()?.take(400)
                ?.takeIf { it.isNotEmpty() }
                ?: "Structured progression tailored to your goal."

            val phases = (obj["phases"] as? JsonArray)?.mapNotNull { el ->
                val p = el as? JsonObject ?: return@mapNotNull null
                val pName = p.str("name")?.trim()?.take(40)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                buildJsonObject {
                    put("name", pName)
                    p.wholeInt("weeks")?.takeIf { it in 1..52 }?.let { put("weeks", it) }
                    p.str("focus")?.trim()?.take(120)?.takeIf { it.isNotEmpty() }?.let { put("focus", it) }
                }
            }?.take(8).orEmpty()

            val sampleWeek = (obj["sampleWeek"] as? JsonArray)?.mapNotNull { el ->
                (el as? JsonPrimitive)?.contentOrNull?.trim()?.take(140)?.takeIf { it.isNotEmpty() }
            }?.take(7).orEmpty()

            return buildJsonObject {
                put("type", "plan_draft_proposal")
                put("data", buildJsonObject {
                    put("name", name)
                    put("sport", sport)
                    raceType?.let { put("raceType", it) }
                    raceDate?.let { put("raceDate", it) }
                    weeks?.let { put("weeks", it) }
                    weeklyVolumeHint?.let { put("weeklyVolumeHint", it) }
                    method?.let { put("method", it) }
                    put("rationale", rationale)
                    if (phases.isNotEmpty()) put("phases", buildJsonArray { phases.forEach { add(it) } })
                    if (sampleWeek.isNotEmpty()) put("sampleWeek", buildJsonArray { sampleWeek.forEach { add(JsonPrimitive(it)) } })
                })
            }
        }
        return null
    }

    fun computeLocalHash(goalId: String, operations: JsonArray): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$goalId|${operations}".toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }
        return "$LOCAL_HASH_PREFIX$hex"
    }

    fun parseOperations(markdown: String, maxOperations: Int = MAX_LOCAL_OPERATIONS): List<ParsedLocalOp> {
        val cap = maxOperations.coerceIn(1, MAX_PLAN_STUDIO_OPERATIONS)
        val out = mutableListOf<ParsedLocalOp>()
        for (match in fenceRegex.findAll(markdown)) {
            if (out.size >= cap) break
            val raw = match.groupValues[1].trim()
            if (raw.isEmpty() || raw.length > 65_536) continue
            val elem = runCatching { json.parseToJsonElement(raw) }.getOrNull() ?: continue
            val items: List<JsonObject> = when (elem) {
                is JsonObject -> {
                    val nested = elem["operations"] as? JsonArray ?: elem["actions"] as? JsonArray
                    if (nested != null) nested.mapNotNull { it as? JsonObject } else listOf(elem)
                }
                is JsonArray -> elem.mapNotNull { it as? JsonObject }
                else -> emptyList()
            }
            for (obj in items) {
                if (out.size >= cap) break
                parseSingleOp(obj)?.let { out.add(it) }
            }
        }
        return out
    }

    fun parseSingleOp(obj: JsonObject): ParsedLocalOp? {
        val action = obj.str("action")?.lowercase()?.takeIf { it in validActions } ?: return null
        val workoutId = obj.str("workoutId")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }
        val scheduledDate = normalizeIsoDate(obj.str("scheduledDate"))
        val rawType = obj.str("workoutType")?.trim()?.uppercase()?.replace(Regex("[\\s-]+"), "_")
        val workoutType = rawType?.let { t -> WorkoutType.entries.firstOrNull { it.name == t } }
        val rawPhase = obj.str("phase")?.trim()?.uppercase()?.replace(Regex("[\\s-]+"), "_")
        val phase = rawPhase?.let { p -> PlanPhase.entries.firstOrNull { it.name == p } }
        val name = (obj.str("name") ?: obj.str("customName"))
            ?.replace(Regex("[\\r\\n\\t]+"), " ")
            ?.trim()
            ?.take(120)
            ?.takeIf { it.isNotEmpty() }
        val description = obj.str("description")
            ?.replace(Regex("[\\r\\n\\t]+"), " ")
            ?.trim()
            ?.take(1000)
            ?.takeIf { it.isNotEmpty() }

        val distanceKm = obj.dbl("distanceKm")?.takeIf { it.isFinite() && it in 0.0..500.0 }
            ?: obj.dbl("targetDistance")?.takeIf { it.isFinite() && it in 0.0..500_000.0 }?.let { it / 1000.0 }
        val targetDurationSec = (
            obj.roundedInt("targetDurationSec")
                ?: obj.roundedInt("targetDurationSeconds")
                ?: obj.roundedInt("targetDuration")
            )?.takeIf { it in 60..86_400 }
            ?: obj.int("durationMin")?.takeIf { it in 1..1440 }?.let { it * 60 }
            ?: obj.dbl("durationMin")?.takeIf { it.isFinite() && it in 1.0..1440.0 }?.let { (it * 60.0).toInt() }
        val paceSecPerKm = (obj.roundedInt("paceSecPerKm") ?: obj.roundedInt("targetPace"))?.takeIf { it in 60..3600 }
        val targetPaceMinSecPerKm = (obj.roundedInt("targetPaceMinSecPerKm") ?: obj.roundedInt("targetPaceMin"))?.takeIf { it in 60..3600 }
        val targetPaceMaxSecPerKm = (obj.roundedInt("targetPaceMaxSecPerKm") ?: obj.roundedInt("targetPaceMax"))?.takeIf { it in 60..3600 }
        val targetHrZone = obj.wholeInt("targetHrZone")?.takeIf { it in 1..6 }
        val structuredStepsJson = extractStructuredStepsJson(obj)

        return when (action) {
            "add" -> {
                if (scheduledDate == null) return null
                val wt = workoutType ?: WorkoutType.EASY
                val distLabel = distanceKm?.let { " · ${"%.1f".format(it)} km" }.orEmpty()
                val durLabel = targetDurationSec?.let { " · ${it / 60} min" }.orEmpty()
                val stepsLabel = if (structuredStepsJson != null) " · structured" else ""
                ParsedLocalOp(
                    action = action,
                    scheduledDate = scheduledDate,
                    workoutType = wt,
                    phase = phase ?: PlanPhase.BASE,
                    name = name ?: description?.take(120),
                    description = description,
                    distanceKm = distanceKm,
                    targetDurationSec = targetDurationSec,
                    paceSecPerKm = paceSecPerKm,
                    targetPaceMinSecPerKm = targetPaceMinSecPerKm,
                    targetPaceMaxSecPerKm = targetPaceMaxSecPerKm,
                    targetHrZone = targetHrZone,
                    structuredStepsJson = structuredStepsJson,
                    summary = "Add: ${name ?: description?.take(48) ?: wt.label} on $scheduledDate$distLabel$durLabel$stepsLabel",
                )
            }
            "move" -> {
                if (workoutId == null || scheduledDate == null) return null
                ParsedLocalOp(
                    action = action,
                    workoutId = workoutId,
                    scheduledDate = scheduledDate,
                    summary = "Move workout → $scheduledDate",
                )
            }
            "reduce", "modify" -> {
                if (workoutId == null) return null
                if (
                    scheduledDate == null &&
                    distanceKm == null &&
                    targetDurationSec == null &&
                    name == null &&
                    description == null &&
                    workoutType == null &&
                    paceSecPerKm == null &&
                    targetPaceMinSecPerKm == null &&
                    targetPaceMaxSecPerKm == null &&
                    targetHrZone == null &&
                    structuredStepsJson == null &&
                    phase == null
                ) {
                    return null
                }
                val parts = buildList {
                    scheduledDate?.let { add("date $it") }
                    workoutType?.let { add(it.label) }
                    phase?.let { add(it.name) }
                    distanceKm?.let { add("${"%.1f".format(it)} km") }
                    targetDurationSec?.let { add("${it / 60} min") }
                    paceSecPerKm?.let { add("${it / 60}:${"%02d".format(it % 60)}/km") }
                    targetHrZone?.let { add("Z$it") }
                    if (structuredStepsJson != null) add("intervals")
                    name?.let { add(it) }
                    if (name == null && description != null) add(description.take(48))
                }
                ParsedLocalOp(
                    action = action,
                    workoutId = workoutId,
                    scheduledDate = scheduledDate,
                    workoutType = workoutType,
                    phase = phase,
                    name = name,
                    description = description,
                    distanceKm = distanceKm,
                    targetDurationSec = targetDurationSec,
                    paceSecPerKm = paceSecPerKm,
                    targetPaceMinSecPerKm = targetPaceMinSecPerKm,
                    targetPaceMaxSecPerKm = targetPaceMaxSecPerKm,
                    targetHrZone = targetHrZone,
                    structuredStepsJson = structuredStepsJson,
                    summary = "${action.replaceFirstChar { it.uppercase() }}: ${parts.joinToString(" · ")}",
                )
            }
            "delete" -> {
                if (workoutId == null) return null
                ParsedLocalOp(
                    action = action,
                    workoutId = workoutId,
                    summary = "Delete workout ($workoutId)",
                )
            }
            else -> null
        }
    }

    private fun extractStructuredStepsJson(obj: JsonObject): String? {
        val rawStr = obj.str("structuredStepsJson")?.trim()
        if (!rawStr.isNullOrEmpty() && rawStr.length <= 16_384) {
            val parsed = runCatching { json.parseToJsonElement(rawStr) }.getOrNull()
            if (parsed is JsonObject && parsed["steps"] is JsonArray) {
                return validateStructuredStepsJson(parsed.toString())
            }
        }
        val elem: JsonElement = obj["structuredSteps"] ?: return null
        val normalized = when (elem) {
            is JsonArray -> buildJsonObject {
                put("version", 2)
                put("source", "editor")
                put("steps", elem)
            }
            is JsonObject -> {
                if (elem["steps"] !is JsonArray) return null
                if (elem["version"] == null) {
                    buildJsonObject {
                        put("version", 2)
                        put("source", "editor")
                        elem.forEach { (k, v) -> put(k, v) }
                    }
                } else {
                    elem
                }
            }
            else -> return null
        }
        val serialized = normalized.toString()
        if (serialized.length > 16_384) return null
        return validateStructuredStepsJson(serialized)
    }

    private fun validateStructuredStepsJson(serialized: String): String? {
        if (serialized.length > 16_384) return null
        val decoded = runCatching {
            json.decodeFromString(StructuredWorkoutV2.serializer(), serialized)
        }.getOrNull() ?: return null
        if (decoded.version != 2 || decoded.steps.isEmpty()) return null
        if (flattenStructuredWorkout(decoded).isEmpty()) return null
        return serialized
    }

    private fun normalizeIsoDate(raw: String?): String? {
        val trimmed = raw?.trim() ?: return null
        val dateOnly = isoDateOrTimestampRegex.matchEntire(trimmed)?.groupValues?.get(1) ?: return null
        val parsed = runCatching { LocalDate.parse(dateOnly) }.getOrNull() ?: return null
        return if (parsed.year in 2000..2100) dateOnly else null
    }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
    private fun JsonObject.dbl(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
    private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull
    private fun JsonObject.wholeInt(key: String): Int? =
        int(key) ?: dbl(key)?.takeIf { it.isFinite() && it % 1.0 == 0.0 && it in Int.MIN_VALUE.toDouble()..Int.MAX_VALUE.toDouble() }?.toInt()
    private fun JsonObject.roundedInt(key: String): Int? =
        int(key) ?: dbl(key)?.takeIf { it.isFinite() && it in Int.MIN_VALUE.toDouble()..Int.MAX_VALUE.toDouble() }?.roundToInt()
}
