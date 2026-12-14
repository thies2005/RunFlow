package com.runflow2.app.data.ai

import com.runflow2.app.domain.model.PlanPhase
import com.runflow2.app.domain.model.WorkoutType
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
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.time.LocalDate

/**
 * Deterministically parses and validates fenced ```workout JSON proposal blocks
 * emitted by local BYOK AI Coach models, producing a hash-bound
 * `plan_change_proposal` card compatible with [PlanChangeProposalCard].
 *
 * Security invariants:
 * - Never executes mutations directly; only produces a preview card bound by
 *   `proposalHash = "local-<sha256(goalId|canonicalOps)>"`.
 * - Enforces strict action allowlist (`add`, `move`, `reduce`, `modify`, `delete`),
 *   operation count cap (<= 14), date bounds (2000..2100), and numeric bounds.
 */
object LocalWorkoutProposalParser {
    const val MAX_LOCAL_OPERATIONS = 14
    const val MAX_WORKOUTS_PER_GOAL = 400
    const val LOCAL_HASH_PREFIX = "local-"
    const val LOCAL_UNDO_PREFIX = "local-undo-"

    private val json = Json { ignoreUnknownKeys = true; isLenient = false }
    private val fenceRegex = Regex("```(?:workout|runflow-workout)\\s*\\r?\\n([\\s\\S]*?)```", RegexOption.IGNORE_CASE)
    private val dateRegex = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val validActions = setOf("add", "move", "reduce", "modify", "delete")

    data class ParsedLocalOp(
        val action: String,
        val workoutId: String? = null,
        val scheduledDate: String? = null,
        val workoutType: WorkoutType? = null,
        val phase: PlanPhase? = null,
        val name: String? = null,
        val distanceKm: Double? = null,
        val targetDurationSec: Int? = null,
        val paceSecPerKm: Int? = null,
        val summary: String,
    )

    /**
     * Extracts valid workout proposal blocks from [markdown] and wraps them in a
     * serialized JSON array containing a single `plan_change_proposal` card for [goalId],
     * or returns `null` if no valid operations are present.
     */
    fun extractCardsJson(markdown: String, goalId: String?): String? {
        if (goalId.isNullOrBlank()) return null
        val ops = parseOperations(markdown)
        if (ops.isEmpty()) return null

        val opsJson = buildJsonArray {
            for (op in ops) {
                add(buildJsonObject {
                    put("action", op.action)
                    op.workoutId?.let { put("workoutId", it) }
                    op.scheduledDate?.let { put("scheduledDate", it) }
                    op.workoutType?.let { put("workoutType", it.name) }
                    op.phase?.let { put("phase", it.name) }
                    op.name?.let { put("name", it) }
                    op.distanceKm?.let { put("distanceKm", it) }
                    op.targetDurationSec?.let { put("targetDurationSec", it) }
                    op.paceSecPerKm?.let { put("paceSecPerKm", it) }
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
        val card = buildJsonObject {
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
        }
        return buildJsonArray { add(card) }.toString()
    }

    fun computeLocalHash(goalId: String, operations: JsonArray): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$goalId|${operations}".toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }
        return "$LOCAL_HASH_PREFIX$hex"
    }

    fun parseOperations(markdown: String): List<ParsedLocalOp> {
        val out = mutableListOf<ParsedLocalOp>()
        for (match in fenceRegex.findAll(markdown)) {
            if (out.size >= MAX_LOCAL_OPERATIONS) break
            val raw = match.groupValues[1].trim()
            if (raw.isEmpty() || raw.length > 32_768) continue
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
                if (out.size >= MAX_LOCAL_OPERATIONS) break
                parseSingleOp(obj)?.let { out.add(it) }
            }
        }
        return out
    }

    fun parseSingleOp(obj: JsonObject): ParsedLocalOp? {
        val action = obj.str("action")?.lowercase()?.takeIf { it in validActions } ?: return null
        val workoutId = obj.str("workoutId")?.trim()?.takeIf { it.isNotEmpty() && it.length <= 128 }
        val scheduledDate = obj.str("scheduledDate")?.trim()?.takeIf { isValidDate(it) }
        val rawType = obj.str("workoutType")?.trim()?.uppercase()
        val workoutType = rawType?.let { t -> WorkoutType.entries.firstOrNull { it.name == t } }
        val rawPhase = obj.str("phase")?.trim()?.uppercase()
        val phase = rawPhase?.let { p -> PlanPhase.entries.firstOrNull { it.name == p } }
        val name = (obj.str("name") ?: obj.str("description") ?: obj.str("customName"))
            ?.replace(Regex("[\\r\\n\\t]+"), " ")
            ?.trim()
            ?.take(120)
            ?.takeIf { it.isNotEmpty() }

        val distanceKm = obj.dbl("distanceKm")?.takeIf { it.isFinite() && it in 0.0..500.0 }
            ?: obj.dbl("targetDistance")?.takeIf { it.isFinite() && it in 0.0..500_000.0 }?.let { it / 1000.0 }
        val targetDurationSec = obj.int("targetDurationSec")?.takeIf { it in 60..86_400 }
            ?: obj.int("targetDuration")?.takeIf { it in 60..86_400 }
            ?: obj.int("durationMin")?.takeIf { it in 1..1440 }?.let { it * 60 }
            ?: obj.dbl("durationMin")?.takeIf { it.isFinite() && it in 1.0..1440.0 }?.let { (it * 60.0).toInt() }
        val paceSecPerKm = obj.int("paceSecPerKm")?.takeIf { it in 60..3600 }

        return when (action) {
            "add" -> {
                if (scheduledDate == null) return null
                val wt = workoutType ?: WorkoutType.EASY
                val distLabel = distanceKm?.let { " · ${"%.1f".format(it)} km" }.orEmpty()
                val durLabel = targetDurationSec?.let { " · ${it / 60} min" }.orEmpty()
                ParsedLocalOp(
                    action = action,
                    scheduledDate = scheduledDate,
                    workoutType = wt,
                    phase = phase ?: PlanPhase.BASE,
                    name = name,
                    distanceKm = distanceKm,
                    targetDurationSec = targetDurationSec,
                    paceSecPerKm = paceSecPerKm,
                    summary = "Add: ${name ?: wt.label} on $scheduledDate$distLabel$durLabel",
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
                    workoutType == null &&
                    paceSecPerKm == null &&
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
                    name?.let { add(it) }
                }
                ParsedLocalOp(
                    action = action,
                    workoutId = workoutId,
                    scheduledDate = scheduledDate,
                    workoutType = workoutType,
                    phase = phase,
                    name = name,
                    distanceKm = distanceKm,
                    targetDurationSec = targetDurationSec,
                    paceSecPerKm = paceSecPerKm,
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

    private fun isValidDate(value: String): Boolean {
        if (!dateRegex.matches(value)) return false
        val parsed = runCatching { LocalDate.parse(value) }.getOrNull() ?: return false
        return parsed.year in 2000..2100
    }

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
    private fun JsonObject.dbl(key: String): Double? = (this[key] as? JsonPrimitive)?.doubleOrNull
    private fun JsonObject.int(key: String): Int? = (this[key] as? JsonPrimitive)?.intOrNull
}
