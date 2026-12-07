package com.runflow2.app.data

import com.runflow2.app.data.db.GoalEntity
import com.runflow2.app.data.db.WorkoutEntity
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

private val isoDay = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")

internal fun parsePlanDate(value: String?): LocalDate? =
    value?.takeIf(isoDay::matches)?.let { runCatching { LocalDate.parse(it) }.getOrNull() }

data class PlanDateResolution(val date: LocalDate?, val source: String) {
    val needsReview: Boolean get() = date == null
}

/**
 * Resolves a legacy date only from a clean server label or the original storage zone.
 * A pending local edit must use its own provenance. The existing millis and queued
 * payload stay intact. A null result represents an unresolved date.
 */
fun resolveLegacyPlanDate(
    legacyEpochMillis: Long,
    originalStorageZone: String?,
    serverDate: String?,
    dirty: Boolean,
): PlanDateResolution {
    if (!dirty) {
        parsePlanDate(serverDate)?.let { return PlanDateResolution(it, "server") }
    }
    val zone = originalStorageZone?.takeIf { it in ZoneId.getAvailableZoneIds() }
        ?.let(ZoneId::of)
    if (zone == null) return PlanDateResolution(null, "unknown")
    val date = Instant.ofEpochMilli(legacyEpochMillis).atZone(zone).toLocalDate()
    return PlanDateResolution(date, "known_zone")
}

/** Calendar display retains the legacy fallback while canonical dates await review. */
fun WorkoutEntity.scheduledDay(zone: ZoneId = ZoneId.systemDefault()): LocalDate =
    readPlanDay(scheduledDateLocal, scheduledDate, zone)

fun GoalEntity.raceDay(zone: ZoneId = ZoneId.systemDefault()): LocalDate =
    readPlanDay(raceDateLocal, raceDate, zone)

fun GoalEntity.planStartDay(zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
    parsePlanDate(planStartDateLocal) ?: planStartDate?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() }

private fun readPlanDay(canonical: String?, legacyMillis: Long, zone: ZoneId): LocalDate =
    parsePlanDate(canonical) ?: Instant.ofEpochMilli(legacyMillis).atZone(zone).toLocalDate()

/**
 * Whether a workout carries the calendar day it was scheduled on. False for a
 * legacy row ("legacy unverified"): it only has epoch millis recorded in a zone
 * that is no longer known, so the day it shows is the device's current reading
 * of them and can differ by one day after a time-zone change. Such a row must
 * not be treated as a confirmed base for a Move or an upload; the user
 * confirms the day first (see `WorkoutMoves.confirmDate`).
 */
val WorkoutEntity.hasVerifiedDate: Boolean
    get() = parsePlanDate(scheduledDateLocal) != null
