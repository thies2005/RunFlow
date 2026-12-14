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
    private const val RECENT_ACTIVITIES_LIMIT = 10
    private const val WEEKLY_VOLUME_LOOKBACK_LIMIT = 50

    suspend fun buildSystemPrompt(
        repository: RunFlowRepository,
        focusActivityId: String? = null,
    ): String {
        val sb = StringBuilder()
        sb.appendLine("You are RunFlow AI Coach — a knowledgeable, concise endurance running and multi-sport coach.")
        sb.appendLine("Give practical, evidence-based training, pacing, and recovery advice grounded in the minimized training summary below.")
        sb.appendLine("You are running in local on-device BYOK mode (read-only context; you cannot directly edit plans or database records).")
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
            val raceDateText = activeGoal.raceDateLocal?.takeIf { it.isNotBlank() }
                ?: Instant.ofEpochMilli(activeGoal.raceDate).atZone(zone).toLocalDate().format(dayFmt)
            sb.appendLine("## Active Training Plan")
            sb.appendLine("- Goal: ${activeGoal.name} (${activeGoal.raceType}) on $raceDateText")
            if (activeGoal.weeklyKmGoal > 0.0) {
                sb.appendLine("- Target weekly volume: ${activeGoal.weeklyKmGoal.roundToInt()} km/wk")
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
                sb.appendLine("- $date | ${a.type} | $km in $dur$trimp")
            }
            sb.appendLine()
        }

        val focusActivity: ActivityEntity? = focusActivityId?.let { id ->
            runCatching { repository.activity(id) }.getOrNull()
        }?.takeIf { it.hcRecordId.isNullOrBlank() && !it.isDemo }
        if (focusActivity != null) {
            val date = Instant.ofEpochMilli(focusActivity.startDate).atZone(zone).toLocalDate().format(dayFmt)
            sb.appendLine("## Focused Activity")
            sb.appendLine("- Sport: ${focusActivity.type} on $date")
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
