package com.runflow2.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.runflow2.app.ui.theme.semanticColors
import java.time.LocalDate
import kotlin.math.roundToInt

/** Sport categories for the Overview multi-sport weekly time volume chart. */
enum class SportVolumeBucket(val label: String) {
    RUN("Run"),
    RIDE("Ride"),
    SWIM("Swim"),
    STRENGTH("Strength"),
    OTHER("Other"),
}

/** One calendar week of moving time (in hours) split across sport buckets. */
data class WeeklySportVolume(
    val weekStart: LocalDate,
    val hoursBySport: Map<SportVolumeBucket, Double>,
) {
    val totalHours: Double get() = hoursBySport.values.sum()
}

private fun formatHoursCompact(hours: Double): String {
    val totalMin = (hours * 60.0).roundToInt().coerceAtLeast(0)
    val h = totalMin / 60
    val m = totalMin % 60
    return when {
        h == 0 && m == 0 -> "0h"
        h == 0 -> "${m}m"
        m == 0 -> "${h}h"
        else -> "${h}h ${m}m"
    }
}

/**
 * Weekly stacked time-volume bar chart matching WeeklyVolumeBars styling,
 * with color-coded blocks for each sport category and a compact legend.
 */
@Composable
fun MultiSportWeeklyVolumeBars(
    weeks: List<WeeklySportVolume>,
    modifier: Modifier = Modifier,
) {
    val peakHours = weeks.maxOfOrNull { it.totalHours } ?: 0.0
    val scaleMaxHours = peakHours.coerceAtLeast(0.5)
    val labelColor = MaterialTheme.colorScheme.onSurfaceVariant
    val outline = MaterialTheme.colorScheme.outlineVariant
    val sem = MaterialTheme.semanticColors

    val sportColors = mapOf(
        SportVolumeBucket.RUN to MaterialTheme.colorScheme.primary,
        SportVolumeBucket.RIDE to sem.streamPower,
        SportVolumeBucket.SWIM to sem.ctl,
        SportVolumeBucket.STRENGTH to MaterialTheme.colorScheme.tertiary,
        SportVolumeBucket.OTHER to sem.streamCadence,
    )
    val stackOrder = listOf(
        SportVolumeBucket.RUN,
        SportVolumeBucket.RIDE,
        SportVolumeBucket.SWIM,
        SportVolumeBucket.STRENGTH,
        SportVolumeBucket.OTHER,
    )
    val activeSports = stackOrder.filter { sport ->
        weeks.any { (it.hoursBySport[sport] ?: 0.0) > 0.0 }
    }
    val latestHours = weeks.lastOrNull()?.totalHours ?: 0.0

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Canvas(
            Modifier
                .fillMaxWidth()
                .height(120.dp)
                .semantics {
                    contentDescription = "Weekly multi-sport volume bar chart: latest ${formatHoursCompact(latestHours)}, max ${formatHoursCompact(peakHours)}"
                },
        ) {
            val n = weeks.size.coerceAtLeast(1)
            val gap = 3.dp.toPx()
            val bw = (size.width - gap * (n - 1)) / n
            val base = size.height
            val usableH = base - 8f
            val radius = (bw / 3f).coerceAtLeast(2f)

            weeks.forEachIndexed { i, wk ->
                val totalFrac = (wk.totalHours / scaleMaxHours).toFloat().coerceIn(0f, 1f)
                val totalBh = totalFrac * usableH
                if (totalBh > 0.5f && wk.totalHours > 0.0) {
                    val left = i * (bw + gap)
                    val top = base - totalBh
                    val alpha = if (i == weeks.lastIndex) 1f else 0.62f
                    val barPath = Path().apply {
                        addRoundRect(
                            RoundRect(
                                left = left,
                                top = top,
                                right = left + bw,
                                bottom = base,
                                topLeftCornerRadius = CornerRadius(radius, radius),
                                topRightCornerRadius = CornerRadius(radius, radius),
                                bottomLeftCornerRadius = CornerRadius(0f, 0f),
                                bottomRightCornerRadius = CornerRadius(0f, 0f),
                            ),
                        )
                    }
                    val nonZero = stackOrder.mapNotNull { sport ->
                        val hrs = wk.hoursBySport[sport] ?: 0.0
                        if (hrs > 0.0) sport to hrs else null
                    }
                    if (nonZero.isNotEmpty()) {
                        val minSeg = minOf(1f, totalBh / nonZero.size)
                        val clamped = nonZero.map { (_, hrs) ->
                            ((hrs / wk.totalHours) * totalBh).toFloat().coerceAtLeast(minSeg)
                        }
                        val excess = (clamped.sum() - totalBh).coerceAtLeast(0f)
                        val reducible = clamped.sumOf { (it - minSeg).coerceAtLeast(0f).toDouble() }.toFloat()
                        val finalHeights = if (excess > 0f && reducible > 0f) {
                            clamped.map { h ->
                                val above = (h - minSeg).coerceAtLeast(0f)
                                h - excess * (above / reducible)
                            }
                        } else {
                            clamped
                        }
                        clipPath(barPath) {
                            var cursorY = base
                            nonZero.forEachIndexed { idx, (sport, _) ->
                                val segH = finalHeights[idx]
                                val segTop = if (idx == nonZero.lastIndex) top else (cursorY - segH).coerceAtLeast(top)
                                val color = sportColors[sport] ?: outline
                                drawRect(
                                    color = color.copy(alpha = alpha),
                                    topLeft = Offset(left, segTop),
                                    size = Size(bw, (cursorY - segTop).coerceAtLeast(0f)),
                                )
                                cursorY = segTop
                            }
                        }
                    }
                }
            }
            drawLine(outline, Offset(0f, base), Offset(size.width, base), 1f)
        }

        Row(Modifier.fillMaxWidth()) {
            Text(
                formatHoursCompact(latestHours),
                style = MaterialTheme.typography.labelSmall,
                color = labelColor,
            )
            Spacer(Modifier.weight(1f))
            Text(
                "max ${formatHoursCompact(peakHours)}",
                style = MaterialTheme.typography.labelSmall,
                color = labelColor,
            )
        }

        if (activeSports.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                activeSports.forEach { sport ->
                    val sportTotal = weeks.sumOf { it.hoursBySport[sport] ?: 0.0 }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box(
                            Modifier
                                .size(8.dp)
                                .background(sportColors[sport] ?: outline, CircleShape),
                        )
                        Text(
                            "${sport.label} ${formatHoursCompact(sportTotal)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = labelColor,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}
