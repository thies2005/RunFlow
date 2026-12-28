package com.runflow2.app.domain.analytics

import com.runflow2.app.core.math.VdotMath
import com.runflow2.app.domain.model.ActivityType
import java.time.LocalDate
import kotlin.math.roundToInt

enum class TrainingVdotSource { MANUAL, AUTO_BEST_EFFORT, GOAL_FALLBACK, DEFAULT }

/** Only performance estimates take a correction. The manual and goal values are already training VDOTs. */
data class TrainingVdot(
    val value: Double,
    val source: TrainingVdotSource,
    val autoEstimatedVdot: Double?,
    val currentVdot: Double?,
) {
    companion object {
        const val DEFAULT = 45.0

        fun bestEffort(activities: List<ActivityInput>, today: LocalDate): Double? {
            val cutoff = today.minusDays(90)
            return activities.asSequence()
                .filter { it.type == ActivityType.RUN && it.date > cutoff && it.date <= today }
                .filter { it.distanceKm >= 5.0 && it.movingTimeSec > 0 }
                .map { VdotMath.vdot(it.distanceKm * 1000.0, it.movingTimeSec.toDouble()) }
                .filter { it.isFinite() }
                // Web calculateVdot rounds each performance before qualification and correction.
                .map { (it * 10).roundToInt() / 10.0 }
                .filter { it > 20.0 }
                .maxOrNull()
        }

        fun corrected(raw: Double?, factor: Double): Double? =
            raw?.let { (it * factor * 10).roundToInt() / 10.0 }

        fun resolve(
            autoEstimateVdot: Boolean,
            manualVdot: Double?,
            autoEstimatedVdot: Double?,
            currentVdot: Double?,
        ): TrainingVdot {
            val manual = manualVdot?.takeIf { !autoEstimateVdot && it.isFinite() && it > 0 }
            val estimate = autoEstimatedVdot?.takeIf { it.isFinite() && it > 0 }
            val goal = currentVdot?.takeIf { it.isFinite() && it > 0 }
            val source = when {
                manual != null -> TrainingVdotSource.MANUAL
                estimate != null -> TrainingVdotSource.AUTO_BEST_EFFORT
                goal != null -> TrainingVdotSource.GOAL_FALLBACK
                else -> TrainingVdotSource.DEFAULT
            }
            return TrainingVdot(manual ?: estimate ?: goal ?: DEFAULT, source, estimate, goal)
        }
    }
}
