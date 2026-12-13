package com.runflow2.app.data.sync

import com.runflow2.app.data.db.DailyEntryEntity
import com.runflow2.app.data.net.Api
import com.runflow2.app.data.net.ServerReadinessDto
import com.runflow2.app.domain.readiness.ComponentScoreJson
import com.runflow2.app.domain.readiness.DataConfidence
import com.runflow2.app.domain.readiness.ReadinessJson
import com.runflow2.app.domain.readiness.ReadinessPayload
import com.runflow2.app.domain.readiness.ReadinessState
import java.time.LocalDate
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.encodeToJsonElement
import kotlin.math.roundToInt

internal const val READINESS_CONTRACT_HEADER = "Readiness-Conditional-Writes"

private enum class Input(val group: String, val key: String, val legacyKey: String? = null) {
    RHR("rhrJson", "todayRhr", "restingHrBpm"),
    HRV("hrvJson", "todayHrv", "rmssdMs"),
    SLEEP("sleepJson", "totalDurationMinutes", "durationMinutes"),
    DEEP("sleepJson", "deepMinutes"),
    REM("sleepJson", "remMinutes"),
    LIGHT("sleepJson", "lightMinutes"),
    EXHAUSTION("subjectiveJson", "exhaustionLevel", "fatigue"),
    SORENESS("subjectiveJson", "muscleSoreness", "soreness"),
    STRESS("subjectiveJson", "stressLevel", "stress"),
    NOTE("subjectiveJson", "note", "notes"),
}

@Serializable
internal data class ReadinessSyncState(
    val scope: String,
    val base: ServerReadinessDto?,
    val conflicting: ServerReadinessDto? = null,
    val conflict: Boolean = false,
)

internal fun DailyEntryEntity.readinessSyncState(): ReadinessSyncState? =
    readinessSyncJson?.let { Api.json.decodeFromString(ReadinessSyncState.serializer(), it) }

internal enum class ReadinessChoice { LOCAL, SERVER }

private fun DailyEntryEntity.withSyncState(state: ReadinessSyncState) =
    copy(readinessSyncJson = Api.json.encodeToString(ReadinessSyncState.serializer(), state))

private fun JsonElement?.asObject(): JsonObject? = when (this) {
    is JsonObject -> this
    is JsonPrimitive -> if (isString) runCatching { Api.json.parseToJsonElement(content) as? JsonObject }.getOrNull() else null
    else -> null
}

private fun ServerReadinessDto?.group(name: String): JsonObject? = when (name) {
    "rhrJson" -> this?.rhrJson
    "hrvJson" -> this?.hrvJson
    "sleepJson" -> this?.sleepJson
    "subjectiveJson" -> this?.subjectiveJson
    else -> null
}.asObject()

private fun ServerReadinessDto?.input(field: Input): JsonPrimitive? {
    val group = group(field.group)
    val raw = (group?.get(field.key) ?: field.legacyKey?.let { group?.get(it) }) as? JsonPrimitive ?: return null
    if (raw is JsonNull) return JsonNull
    return when (field) {
        Input.NOTE -> raw.contentOrNull?.let(::JsonPrimitive)
        Input.HRV -> raw.doubleOrNull?.takeIf(Double::isFinite)?.let(::JsonPrimitive)
        Input.EXHAUSTION, Input.SORENESS, Input.STRESS -> {
            val numeric = raw.doubleOrNull?.takeIf(Double::isFinite) ?: return null
            val scale = (group?.get("subjectiveScale") as? JsonPrimitive)?.doubleOrNull?.roundToInt()
            val normalized = if (scale == 5) {
                ((numeric - 1.0) * 2.25 + 1.0).roundToInt().coerceIn(1, 10)
            } else {
                numeric.roundToInt().coerceIn(1, 10)
            }
            JsonPrimitive(normalized)
        }
        else -> raw.doubleOrNull?.takeIf(Double::isFinite)?.roundToInt()?.let(::JsonPrimitive)
    }
}

private fun decodeServerConfidence(wire: String?): DataConfidence =
    when (wire?.trim()?.uppercase()) {
        "HIGH" -> DataConfidence.FULL
        "MEDIUM" -> DataConfidence.PARTIAL
        "LOW" -> DataConfidence.ESTIMATED
        else -> ReadinessJson.dataConfidenceFromWire(wire)
    }

private fun DailyEntryEntity.input(field: Input): JsonPrimitive? = when (field) {
    Input.RHR -> restingHr?.let(::JsonPrimitive)
    Input.HRV -> hrvMs?.let(::JsonPrimitive)
    Input.SLEEP -> sleepMinutes?.let(::JsonPrimitive)
    Input.DEEP -> deepMinutes?.let(::JsonPrimitive)
    Input.REM -> remMinutes?.let(::JsonPrimitive)
    Input.LIGHT -> lightMinutes?.let(::JsonPrimitive)
    Input.EXHAUSTION -> exhaustionLevel?.let(::JsonPrimitive)
    Input.SORENESS -> muscleSoreness?.let(::JsonPrimitive)
    Input.STRESS -> stressLevel?.let(::JsonPrimitive)
    Input.NOTE -> note?.let(::JsonPrimitive)
}

private fun DailyEntryEntity.withInputs(value: (Input) -> JsonPrimitive?): DailyEntryEntity {
    fun int(field: Input) = value(field)?.doubleOrNull?.roundToInt()
    return copy(
        restingHr = int(Input.RHR),
        hrvMs = value(Input.HRV)?.doubleOrNull,
        sleepMinutes = int(Input.SLEEP),
        deepMinutes = int(Input.DEEP),
        remMinutes = int(Input.REM),
        lightMinutes = int(Input.LIGHT),
        exhaustionLevel = int(Input.EXHAUSTION),
        muscleSoreness = int(Input.SORENESS),
        stressLevel = int(Input.STRESS),
        note = value(Input.NOTE)?.contentOrNull,
    )
}

private fun JsonPrimitive?.valueOrAbsent() = this?.takeUnless { it is JsonNull }

/** Rebase fields the form actually edited over a potentially newer Room row. */
internal fun DailyEntryEntity.rebaseManualEdit(formBase: DailyEntryEntity?, current: DailyEntryEntity?) =
    (current ?: this).withInputs { field ->
        if (input(field) != formBase?.input(field)) input(field) else current?.input(field)
    }.let {
        it.copy(
            sourceRhr = if (input(Input.RHR) != formBase?.input(Input.RHR)) "manual" else it.sourceRhr,
            sourceHrv = if (input(Input.HRV) != formBase?.input(Input.HRV)) "manual" else it.sourceHrv,
            sourceSleep = if (input(Input.SLEEP) != formBase?.input(Input.SLEEP)) "manual" else it.sourceSleep,
        )
    }

private fun DailyEntryEntity.withoutScore() =
    copy(score = null, state = null, confidence = null, componentScoresJson = null)

private fun ServerReadinessDto.source(field: Input): String? =
    when ((group(field.group)?.get("source") as? JsonPrimitive)?.contentOrNull?.uppercase()) {
        "WEB_CHECKIN", "MANUAL" -> "manual"
        "HC", "HEALTH_CONNECT" -> "hc"
        "INTERVALS_ICU" -> "intervals"
        else -> if (Input.entries.any { it.group == field.group && input(it).valueOrAbsent() != null }) "sync" else null
    }

private fun ServerReadinessDto.toDailyEntry(): DailyEntryEntity? {
    if (date.length != 10 || runCatching { LocalDate.parse(date) }.isFailure) return null
    val scoreState = ReadinessJson.readinessStateFromWire(state)
    val available = scoreState != ReadinessState.UNAVAILABLE
    return DailyEntryEntity(
        date = date,
        restingHr = null, hrvMs = null, sleepMinutes = null, deepMinutes = null,
        remMinutes = null, lightMinutes = null, exhaustionLevel = null, muscleSoreness = null,
        stressLevel = null, note = null,
        sourceRhr = source(Input.RHR),
        sourceHrv = source(Input.HRV),
        sourceSleep = source(Input.SLEEP),
        updatedAt = Api.parseInstant(updatedAt) ?: 0L,
        score = if (available) compositeScore else null,
        state = if (available) scoreState.wireName else null,
        confidence = if (available) decodeServerConfidence(confidence).wireName else null,
        componentScoresJson = if (available) componentScores?.toString() else null,
    ).withInputs { input(it) }
}

internal data class ReadinessConflictValue(val label: String, val local: String?, val server: String?)

internal fun DailyEntryEntity.readinessConflictValues(): List<ReadinessConflictValue> {
    val sync = readinessSyncState()?.takeIf { it.conflict } ?: return emptyList()
    return Input.entries.mapNotNull { field ->
        val local = input(field)
        val before = sync.base.input(field)
        val remote = sync.conflicting.input(field)
        if (local == before.valueOrAbsent() || before == remote || local == remote.valueOrAbsent()) return@mapNotNull null
        val label = when (field) {
            Input.RHR -> "Resting heart rate"
            Input.HRV -> "HRV"
            Input.SLEEP -> "Sleep minutes"
            Input.DEEP -> "Deep sleep minutes"
            Input.REM -> "REM sleep minutes"
            Input.LIGHT -> "Light sleep minutes"
            Input.EXHAUSTION -> "Exhaustion"
            Input.SORENESS -> "Muscle soreness"
            Input.STRESS -> "Stress"
            Input.NOTE -> "Note"
        }
        ReadinessConflictValue(label, local?.contentOrNull, remote?.contentOrNull)
    }
}

/**
 * The durable server base remains fixed during an unresolved conflict. This
 * preserves both field intents across retries/restarts, independent of clocks.
 */
internal fun reconcileReadiness(
    scope: String,
    local: DailyEntryEntity?,
    remote: ServerReadinessDto?,
    choice: ReadinessChoice? = null,
): DailyEntryEntity? {
    val remoteEntry = remote?.toDailyEntry()
    if (remote != null && (remoteEntry == null || (local != null && remote.date != local.date))) return local
    val previous = local?.readinessSyncState()
    // Until Room itself switches files, never reuse synced inputs across owners.
    if (previous != null && previous.scope != scope) return local
    val next = ReadinessSyncState(scope, remote)
    if (local == null) return remoteEntry?.withSyncState(next)
    if (!local.dirty) {
        if (remoteEntry == null || (previous != null && previous.base == remote)) return local
        return remoteEntry.copy(
            sourceRhr = if (local.restingHr == remoteEntry.restingHr) local.sourceRhr else remoteEntry.sourceRhr,
            sourceHrv = if (local.hrvMs == remoteEntry.hrvMs) local.sourceHrv else remoteEntry.sourceHrv,
            sourceSleep = if (Input.entries.filter { it.group == "sleepJson" }.all { local.input(it) == remoteEntry.input(it) })
                local.sourceSleep else remoteEntry.sourceSleep,
            manuallyEdited = local.manuallyEdited,
        ).withSyncState(next)
    }

    val base = previous?.base
    val localChanges = Input.entries.filter { local.input(it) != base.input(it).valueOrAbsent() }
    // A recomputation can be the only pending edit. Its cache is valid
    // against the same revision, even if all of the raw fields match.
    if (previous != null && base == remote && localChanges.isEmpty() && !previous.conflict &&
        (local.score != remoteEntry?.score || local.state != remoteEntry?.state ||
            local.confidence != remoteEntry?.confidence || local.componentScoresJson != remoteEntry?.componentScoresJson)
    ) return local
    val overlaps = localChanges.filter {
        val current = remote.input(it)
        current != base.input(it) && current.valueOrAbsent() != local.input(it)
    }.toSet()
    if (overlaps.isNotEmpty() && choice == null) {
        return local.withSyncState(ReadinessSyncState(scope, base, remote, conflict = true))
    }
    val kept = if (choice == ReadinessChoice.SERVER) localChanges.toSet() - overlaps else localChanges.toSet()
    val uploadFields = kept.filter { local.input(it) != remote.input(it).valueOrAbsent() }
    val mergedInputs: (Input) -> JsonPrimitive? = { if (it in kept) local.input(it) else remote.input(it) }
    val matchesRemote = Input.entries.all { mergedInputs(it).valueOrAbsent() == remote.input(it).valueOrAbsent() }
    val materialized = local.withInputs(mergedInputs).copy(
        sourceRhr = if (Input.RHR in kept || local.restingHr == remoteEntry?.restingHr) local.sourceRhr else remoteEntry?.sourceRhr,
        sourceHrv = if (Input.HRV in kept || local.hrvMs == remoteEntry?.hrvMs) local.sourceHrv else remoteEntry?.sourceHrv,
        sourceSleep = if (kept.any { it.group == "sleepJson" } ||
            Input.entries.filter { it.group == "sleepJson" }.all { local.input(it) == remoteEntry?.input(it) })
            local.sourceSleep else remoteEntry?.sourceSleep,
        dirty = uploadFields.isNotEmpty(),
    ).withSyncState(next)
    return if (matchesRemote) materialized.copy(
        score = remoteEntry?.score, state = remoteEntry?.state, confidence = remoteEntry?.confidence,
        componentScoresJson = remoteEntry?.componentScoresJson,
    ) else if (Input.entries.all { local.input(it) == materialized.input(it) }) {
        materialized
    } else materialized.withoutScore()
}

/** A response can acknowledge the sent inputs while a newer local edit stays dirty. */
internal fun acknowledgeReadiness(
    scope: String,
    sent: DailyEntryEntity,
    current: DailyEntryEntity,
    canonical: ServerReadinessDto,
): DailyEntryEntity {
    val projected = reconcileReadiness(scope, current.copy(
        dirty = false,
        readinessSyncJson = null,
    ), canonical) ?: current.withSyncState(ReadinessSyncState(scope, canonical))
    val edited = Input.entries.filter {
        sent.input(it) != current.input(it) && projected.input(it) != current.input(it)
    }.toSet()
    if (edited.isEmpty()) return projected.copy(dirty = false)
    return projected.withInputs { if (it in edited) current.input(it) else projected.input(it) }.copy(
        sourceRhr = if (Input.RHR in edited) current.sourceRhr else projected.sourceRhr,
        sourceHrv = if (Input.HRV in edited) current.sourceHrv else projected.sourceHrv,
        sourceSleep = if (edited.any { it.group == "sleepJson" }) current.sourceSleep else projected.sourceSleep,
        updatedAt = current.updatedAt,
        dirty = true,
    ).withoutScore()
}

/** Put only edited input keys on top of the original server JSON, including explicit clears. */
internal fun readinessWriteBody(
    entry: DailyEntryEntity,
    remote: ServerReadinessDto?,
    payload: ReadinessPayload,
): JsonObject {
    val result = (ReadinessJson.json.encodeToJsonElement(payload) as JsonObject).toMutableMap()
    for ((name, fields) in Input.entries.groupBy(Input::group)) {
        val original = remote.group(name)
        val changed = fields.filter { entry.input(it) != remote.input(it).valueOrAbsent() }
        val generated = result.remove(name).asObject()
        if (changed.isEmpty() && name == "subjectiveJson") continue
        if (original == null && changed.isEmpty() && generated == null) continue
        val merged = original.orEmpty().toMutableMap()
        if (name != "subjectiveJson") {
            // Generated diagnostic values form one set with the new score.
            for (key in derivedKeys[name].orEmpty()) {
                merged.remove(key)
                generated?.get(key)?.let { merged[key] = it }
            }
        }
        if (name == "subjectiveJson") {
            generated?.get("enteredAt")?.let { merged["enteredAt"] = it }
            val wasScale5 = (original?.get("subjectiveScale") as? JsonPrimitive)?.doubleOrNull?.roundToInt() == 5
            if (wasScale5 && changed.isNotEmpty()) {
                merged["subjectiveScale"] = JsonPrimitive(10)
                for (field in listOf(Input.EXHAUSTION, Input.SORENESS, Input.STRESS)) {
                    val value = entry.input(field) ?: JsonNull
                    merged[field.key] = value
                    field.legacyKey?.let { merged[it] = value }
                }
            }
        }
        for (field in changed) {
            val value = entry.input(field) ?: JsonNull
            merged[field.key] = value
            field.legacyKey?.let { merged[it] = value }
        }
        if (changed.isNotEmpty()) {
            val source = when (name) {
                "rhrJson" -> entry.sourceRhr
                "hrvJson" -> entry.sourceHrv
                "sleepJson" -> entry.sourceSleep
                else -> null
            }
            when (source) {
                "manual", "hc" -> merged["source"] = JsonPrimitive(source)
                "intervals" -> merged["source"] = JsonPrimitive("INTERVALS_ICU")
            }
        }
        result[name] = JsonObject(merged)
    }
    if (payload.loadJson == null) result.remove("loadJson")
    return JsonObject(result)
}

private val derivedKeys = mapOf(
    "rhrJson" to setOf("baselineRhr", "rhrDelta", "trendDirection"),
    "hrvJson" to setOf("baselineHrv", "hrvDelta", "trendDirection"),
    "sleepJson" to setOf("deepPercent", "remPercent"),
)

internal fun DailyEntryEntity.cachedComponentScores(): Map<String, ComponentScoreJson> =
    componentScoresJson?.let { ReadinessJson.decodePayload("""{"componentScores":$it}""") }?.componentScores
        ?: emptyMap()

// Rotate after attempted days, including 409s and permanent per-day failures.
internal fun readinessBatch(entries: List<DailyEntryEntity>, after: String?, limit: Int) =
    entries.sortedWith(compareBy({ after != null && it.date <= after }, { it.date })).take(limit)
