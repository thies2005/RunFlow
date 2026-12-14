package com.runflow2.app.data.ai

import com.runflow2.app.core.util.Format
import com.runflow2.app.data.db.ActivityEntity
import com.runflow2.app.data.repo.RunFlowRepository
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * Builds a concise, privacy-minimized on-device coaching system prompt from non-Health-Connect
 * Room data (omitting athlete name, personal notes, and Health Connect-imported records so Health
 * Connect data never leaves the phone via third-party BYOK providers).
 */
object LocalCoachContextBuilder {
    private val dayFmt = DateTimeFormatter.ISO_LOCAL_DATE

    suspend fun buildSystemPrompt(
        repository: RunFlowRepository,
        focusActivityId: String? = null,
    ): String {
        val sb = StringBuilder()
        sb.appendLine("You are RunFlow AI Coach — a knowledgeable, concise endurance running and multi-sport coach.")
        sb.appendLine("Give practical, evidence-based training, pacing, and recovery advice grounded in the minimized training summary below.")
        sb.appendLine("You are running in local on-device BYOK mode (read-only context; you cannot directly edit plans or database records).")
        sb.appendLine()

        val profile = runCatching { repository.profileOnce() }.getOrNull()
        if (profile != null) {
            sb.appendLine("## Training Thresholds")
            if (profile.thresholdPaceSecPerKm > 0) {
                sb.appendLine("- Threshold pace: ${Format.pace(profile.thresholdPaceSecPerKm.toDouble())}/km")
            }
            if (profile.thresholdHr > 0) sb.appendLine("- Threshold HR: ${profile.thresholdHr} bpm")
            if (profile.hrMax > 0) sb.appendLine("- HR Max / Rest: ${profile.hrMax} / ${profile.hrRest} bpm")
            sb.appendLine()
        }

        val zone = ZoneId.systemDefault()
        val recent = runCatching { repository.recentNonHcActivitiesOnce(10) }.getOrNull().orEmpty()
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

        sb.appendLine("Today's date: ${LocalDate.now(zone).format(dayFmt)}.")
        return sb.toString().trim()
    }
}
