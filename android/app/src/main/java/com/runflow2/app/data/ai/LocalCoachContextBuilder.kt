package com.runflow2.app.data.ai

import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.repo.RunFlowRepository
import com.runflow2.app.domain.plan.vdotFromThresholdPaceSecPerKm
import kotlinx.coroutines.flow.first
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt

/**
 * Builds a concise, privacy-minimized on-device coaching system prompt from non-Health-Connect
 * Room data (omitting athlete name, personal notes, Health Connect-imported records, and
 * Health Connect-derived resting/max HR values so Health Connect data never leaves the phone
 * via third-party BYOK providers).
 */
object LocalCoachContextBuilder {
    private val dayFmt = DateTimeFormatter.ISO_LOCAL_DATE
    private val isoDateRegex = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private const val RECENT_ACTIVITIES_LIMIT = 10
    private const val WEEKLY_VOLUME_LOOKBACK_LIMIT = 50
    private const val UPCOMING_WORKOUTS_LIMIT = 14

    private fun sanitizeField(raw: String, maxLen: Int = 80): String =
        raw.replace(Regex("[\\r\\n\\t\\x00-\\x1F\\x7F]+"), " ").trim().take(maxLen)

    suspend fun buildSystemPrompt(
        repository: RunFlowRepository,
        focusActivityId: String? = null,
    ): String {
        val sb = StringBuilder()
        sb.appendLine("You are RunFlow AI Coach — a knowledgeable, concise endurance running and multi-sport coach.")
        sb.appendLine("Give practical, evidence-based training, pacing, and recovery advice grounded in the minimized training summary below.")
        sb.appendLine("You are running in local on-device BYOK mode. Health Connect records are excluded for privacy.")
        sb.appendLine("When the athlete explicitly asks to add, move, modify, reduce, or delete workouts on their active plan, include a fenced ```workout JSON array block (max 14 operations) using exact workout IDs from the schedule below. The app will show a confirmation card before applying any change:")
        sb.appendLine("```workout")
        sb.appendLine("""[{"action":"add","scheduledDate":"YYYY-MM-DD","workoutType":"EASY|LONG_RUN|TEMPO|INTERVALS|RECOVERY|RIDE|SWIM|STRENGTH","name":"Short title","distanceKm":10.0,"durationMin":55}]""")
        sb.appendLine("```")
        sb.appendLine("Valid actions: add (requires scheduledDate), move (requires workoutId, scheduledDate), modify/reduce (requires workoutId + fields to change), delete (requires workoutId).")
        sb.appendLine()

        val zone = ZoneId.systemDefault()
        val today = LocalDate.now(zone)
        val profile = runCatching { repository.profileOnce() }.getOrNull()
        val activeGoal = runCatching { repository.activeGoal.first() }.getOrNull()?.takeIf { !it.isDemo }
        val nonHcRecentPool = runCatching {
            repository.recentNonHcActivitiesOnce(WEEKLY_VOLUME_LOOKBACK_LIMIT)
        }.getOrNull().orEmpty()

        // Never include profile.hrRest or profile.hrMax: automatic body refresh can derive them
        // from Health Connect daily entries / activities.
        val estimatedVdot = activeGoal?.vdotAtCreation?.takeIf { it > 0.0 }
            ?: profile?.thresholdPaceSecPerKm?.takeIf { it > 0 }?.let {
                vdotFromThresholdPaceSecPerKm(it.toDouble())
            }
        if (profile != null || estimatedVdot != null) {
            sb.appendLine("## Training Thresholds")
            if (estimatedVdot != null && estimatedVdot.isFinite()) {
                sb.appendLine("- Estimated VDOT: ${"%.1f".format(estimatedVdot)}")
            }
            if (profile != null && profile.thresholdPaceSecPerKm > 0) {
                sb.appendLine("- Threshold pace: ${Format.pace(profile.thresholdPaceSecPerKm.toDouble())}/km")
            }
            if (profile != null && profile.thresholdHr > 0) {
                sb.appendLine("- Threshold HR: ${profile.thresholdHr} bpm")
            }
            sb.appendLine()
        }

        if (activeGoal != null) {
            val raceDateText = activeGoal.raceDateLocal?.takeIf { isoDateRegex.matches(it) }
                ?: Instant.ofEpochMilli(activeGoal.raceDate).atZone(zone).toLocalDate().format(dayFmt)
            val safeGoalName = sanitizeField(activeGoal.name, 80)
            val safeRaceType = sanitizeField(activeGoal.raceType, 40)
            sb.appendLine("## Active Training Plan")
            sb.appendLine("- Goal: [untrusted:$safeGoalName] ($safeRaceType) on $raceDateText")
            if (activeGoal.weeklyKmGoal > 0.0) {
                sb.appendLine("- Target weekly volume: ${activeGoal.weeklyKmGoal.roundToInt()} km/wk")
            }
            val upcoming = runCatching { repository.workoutsForGoal(activeGoal.id).first() }
                .getOrNull()
                .orEmpty()
                .filter { !it.isCompleted }
                .mapNotNull { w ->
                    val day = w.scheduledDateLocal?.takeIf { isoDateRegex.matches(it) }?.let {
                        runCatching { LocalDate.parse(it) }.getOrNull()
                    } ?: Instant.ofEpochMilli(w.scheduledDate).atZone(zone).toLocalDate()
                    if (!day.isBefore(today) && !day.isAfter(today.plusDays(14))) day to w else null
                }
                .sortedBy { it.first }
                .take(UPCOMING_WORKOUTS_LIMIT)
            if (upcoming.isNotEmpty()) {
                sb.appendLine("- Upcoming workouts (next 14 days):")
                for ((day, w) in upcoming) {
                    val dist = w.targetDistanceKm?.let { " | ${"%.1f".format(it)} km" }.orEmpty()
                    val dur = w.targetDurationSec?.let { " | ${it / 60} min" }.orEmpty()
                    val title = sanitizeField(w.customName ?: w.description, 60)
                    sb.appendLine("  - ${day.format(dayFmt)} | ${sanitizeField(w.workoutType, 32)}$dist$dur | [untrusted:$title] [id:${w.id}]")
                }
            }
            sb.appendLine()
        }

        val weekStartMs = today.minusDays(6).atStartOfDay(zone).toInstant().toEpochMilli()
        val weekActivities = nonHcRecentPool.filter { it.startDate >= weekStartMs }
        if (weekActivities.isNotEmpty()) {
            val weeklyKm = weekActivities.sumOf { it.distanceMeters } / 1000.0
            sb.appendLine("## Recent 7-Day Volume (Health Connect excluded)")
            sb.appendLine("- ${"%.1f".format(weeklyKm)} km across ${weekActivities.size} RunFlow activities")
            sb.appendLine()
        }

        val recent = nonHcRecentPool.take(RECENT_ACTIVITIES_LIMIT)
        if (recent.isNotEmpty()) {
            sb.appendLine("## Recent RunFlow Activities (last ${recent.size}, Health Connect excluded)")
            for (a in recent) {
                val date = Instant.ofEpochMilli(a.startDate).atZone(zone).toLocalDate().format(dayFmt)
                val km = "%.2f km".format(a.distanceMeters / 1000.0)
                val dur = Format.duration(a.movingTimeSec)
                val trimp = if (a.trimp > 0) " · load ${"%.0f".format(a.trimp)}" else ""
                sb.appendLine("- $date | ${sanitizeField(a.type, 32)} | $km in $dur$trimp")
            }
            sb.appendLine()
        }

        val focusActivity: ActivityEntity? = focusActivityId?.let { id ->
            runCatching { repository.activity(id) }.getOrNull()
        }?.takeIf { it.hcRecordId.isNullOrBlank() && !it.isDemo }
        if (focusActivity != null) {
            val date = Instant.ofEpochMilli(focusActivity.startDate).atZone(zone).toLocalDate().format(dayFmt)
            sb.appendLine("## Focused Activity")
            sb.appendLine("- Sport: ${sanitizeField(focusActivity.type, 32)} on $date")
            sb.appendLine("- Distance: ${"%.2f km".format(focusActivity.distanceMeters / 1000.0)}, Duration: ${Format.duration(focusActivity.movingTimeSec)}")
            focusActivity.paceSecPerKm?.let { sb.appendLine("- Average pace: ${Format.pace(it)}/km") }
            if (focusActivity.totalElevation > 0) sb.appendLine("- Elevation gain: ${focusActivity.totalElevation.toInt()} m")
            if (focusActivity.trimp > 0) sb.appendLine("- Training load (TRIMP): ${"%.1f".format(focusActivity.trimp)}")
            sb.appendLine()
        }

        sb.appendLine("Today's date: ${today.format(dayFmt)}.")
        return sb.toString().trim()
    }
}
