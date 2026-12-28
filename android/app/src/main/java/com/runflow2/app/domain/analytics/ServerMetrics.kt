package com.runflow2.app.domain.analytics

import kotlinx.serialization.Serializable

/** The resolved server VDOT may already include a manual override or a goal fallback.
 * Only the separate automatic estimate is eligible to supply training paces locally. */
@Serializable
data class ServerMetricSnapshot(
    val bestEffortVdot: Double,
    val aerobicVo2max: Double?,
    val computedAtMs: Long,
    val autoEstimatedVdot: Double? = null,
    val vdotCorrectionFactor: Double? = null,
    val currentVdot: Double? = null,
    val autoEstimateVdot: Boolean? = null,
    val manualVdot: Double? = null,
    val vdotSource: String? = null,
)

/** Which source a displayed metric value came from (UI must never mix them). */
enum class MetricSource { SERVER, LOCAL }

object ServerMetrics {

    /**
     * How long a server snapshot stays authoritative. The server recomputes
     * whenever its data changes and its own cache lives 24 h, so a snapshot
     * older than 24 h means the device has been offline for at least that
     * long — long enough for offline-recorded activities to move the metrics
     * the local engine sees.
     */
    const val FRESHNESS_MS = 24L * 60 * 60 * 1000

    /** A cached resolved number alone cannot distinguish manual, automatic and goal values. */
    fun freshTrainingInputs(
        snapshot: ServerMetricSnapshot?, nowMs: Long, correction: Double,
        autoEstimateVdot: Boolean, manualVdot: Double?,
    ): ServerMetricSnapshot? = snapshot?.takeIf {
        nowMs - it.computedAtMs in 0..FRESHNESS_MS &&
            it.vdotCorrectionFactor == correction && it.autoEstimateVdot == autoEstimateVdot &&
            it.manualVdot == manualVdot
    }

    fun freshBestEffortVdot(snapshot: ServerMetricSnapshot?, nowMs: Long): Double? =
        snapshot
            ?.takeIf { nowMs - it.computedAtMs in 0..FRESHNESS_MS }
            ?.bestEffortVdot
            ?.takeIf { it > 0.0 }

    /**
     * The server's aerobic-fitness trend value while fresh (> 0), else null —
     * the caller then uses its independent local HR calculation.
     */
    fun freshAerobicVo2max(snapshot: ServerMetricSnapshot?, nowMs: Long): Double? =
        snapshot
            ?.takeIf { nowMs - it.computedAtMs in 0..FRESHNESS_MS }
            ?.aerobicVo2max
            ?.takeIf { it > 0.0 }
}
