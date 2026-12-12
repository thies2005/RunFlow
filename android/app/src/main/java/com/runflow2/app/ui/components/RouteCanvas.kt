package com.runflow2.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.runflow2.app.ui.theme.semanticColors
import kotlin.math.roundToInt
import kotlin.math.abs

enum class RouteColorMode {
    ROUTE,
    PACE,
    HR,
}

/**
 * Pure vector GPS route canvas (100% on-device, no Google Maps / Mapbox SDK dependency).
 * Supports coloring polyline segments by Route, Pace gradient, or HR zone gradient,
 * and renders a synchronized scrub highlight dot along the GPS loop when scrubbing
 * [StreamsChart].
 */
@Composable
fun RouteCanvas(
    points: List<Pair<Double, Double>>,
    modifier: Modifier = Modifier,
    strokeColor: Color = MaterialTheme.colorScheme.primary,
    trailColor: Color = MaterialTheme.colorScheme.outlineVariant,
    mode: RouteColorMode = RouteColorMode.ROUTE,
    paceValues: List<Double>? = null,
    hrValues: List<Int>? = null,
    scrubFraction: Float? = null,
) {
    val sem = MaterialTheme.semanticColors
    val startDot = sem.good
    val endDot = MaterialTheme.colorScheme.error
    val scrubDot = MaterialTheme.colorScheme.primary
    val scrubCore = MaterialTheme.colorScheme.surface
    val paceStops = sem.paceGradient
    val zoneColors = sem.zones
    val samples = remember(points) { routeSamples(points) }
    val routePoints = remember(samples) { samples.map { it.point } }

    Canvas(modifier.semantics { contentDescription = "GPS route from start to finish" }) {
        if (routePoints.size < 2) return@Canvas
        val projected = projectRoute(routePoints, size.width.toDouble(), size.height.toDouble())
        if (projected.size < 2) return@Canvas
        fun toOffset(index: Int): Offset {
            val coordinate = projected[index]
            return Offset(coordinate.first.toFloat(), coordinate.second.toFloat())
        }

        // 1. Draw background trail path for smooth joins
        val trailPath = Path()
        routePoints.forEachIndexed { i, _ ->
            val o = toOffset(i)
            if (i == 0) trailPath.moveTo(o.x, o.y) else trailPath.lineTo(o.x, o.y)
        }
        drawPath(trailPath, trailColor, style = Stroke(width = 7.dp.toPx(), cap = StrokeCap.Round))

        // 2. Draw foreground segments according to mode
        when (mode) {
            RouteColorMode.ROUTE -> {
                drawPath(trailPath, strokeColor, style = Stroke(width = 3.5.dp.toPx(), cap = StrokeCap.Round))
            }
            RouteColorMode.PACE -> {
                val validPace = paceValues?.filter { it.isFinite() && it > 0.0 }.orEmpty()
                if (validPace.size >= 2) {
                    val sorted = validPace.sorted()
                    val p10 = sorted[(sorted.size * 0.10).toInt()]
                    val p90 = sorted[(sorted.size * 0.90).toInt()]
                    val pSpan = (p90 - p10).coerceAtLeast(1.0)

                    for (i in 0 until routePoints.size - 1) {
                        val sampleIdx = (samples[i].fraction * (paceValues!!.size - 1)).roundToInt()
                            .coerceIn(0, paceValues.size - 1)
                        val pace = paceValues[sampleIdx]
                        // Faster pace (lower sec/km) -> green/cyan; Slower pace (higher sec/km) -> orange/red
                        val norm = ((pace - p10) / pSpan).coerceIn(0.0, 1.0).toFloat()
                        val segColor = interpolatePaceColor(norm, paceStops)
                        drawLine(
                            color = segColor,
                            start = toOffset(i),
                            end = toOffset(i + 1),
                            strokeWidth = 3.5.dp.toPx(),
                            cap = StrokeCap.Round,
                        )
                    }
                } else {
                    drawPath(trailPath, strokeColor, style = Stroke(width = 3.5.dp.toPx(), cap = StrokeCap.Round))
                }
            }
            RouteColorMode.HR -> {
                val validHr = hrValues?.filter { it > 0 }.orEmpty()
                if (validHr.size >= 2) {
                    for (i in 0 until routePoints.size - 1) {
                        val sampleIdx = (samples[i].fraction * (hrValues!!.size - 1)).roundToInt()
                            .coerceIn(0, hrValues.size - 1)
                        val hr = hrValues[sampleIdx]
                        val segColor = hrZoneColor(hr, zoneColors)
                        drawLine(
                            color = segColor,
                            start = toOffset(i),
                            end = toOffset(i + 1),
                            strokeWidth = 3.5.dp.toPx(),
                            cap = StrokeCap.Round,
                        )
                    }
                } else {
                    drawPath(trailPath, strokeColor, style = Stroke(width = 3.5.dp.toPx(), cap = StrokeCap.Round))
                }
            }
        }

        // 3. Start / finish markers
        drawCircle(startDot, 7.dp.toPx(), toOffset(0))
        drawCircle(endDot, 4.dp.toPx(), toOffset(routePoints.lastIndex))

        // 4. Synchronized chart scrubber dot
        if (scrubFraction != null && routePoints.isNotEmpty()) {
            val scrubIdx = samples.indices.minByOrNull { abs(samples[it].fraction - scrubFraction.coerceIn(0f, 1f)) } ?: 0
            val scrubCenter = toOffset(scrubIdx)
            // Outer glow halo
            drawCircle(scrubCore.copy(alpha = 0.65f), radius = 10.dp.toPx(), center = scrubCenter)
            // Accent border
            drawCircle(scrubDot, radius = 6.5.dp.toPx(), center = scrubCenter)
            // Surface core dot
            drawCircle(scrubCore, radius = 3.5.dp.toPx(), center = scrubCenter)
        }
    }
}

private fun interpolatePaceColor(ratio: Float, stops: List<Color>): Color {
    if (stops.size < 5) return stops.firstOrNull() ?: Color(0xFF0284C7)
    // ratio: 0.0 = fast, 1.0 = slow
    return when {
        ratio < 0.25f -> lerp(stops[0], stops[1], ratio / 0.25f)
        ratio < 0.50f -> lerp(stops[1], stops[2], (ratio - 0.25f) / 0.25f)
        ratio < 0.75f -> lerp(stops[2], stops[3], (ratio - 0.50f) / 0.25f)
        else -> lerp(stops[3], stops[4], (ratio - 0.75f) / 0.25f)
    }
}

private fun hrZoneColor(hr: Int, zones: List<Color>): Color {
    if (zones.size < 6) return zones.firstOrNull() ?: Color(0xFF64748B)
    return when {
        hr < 125 -> zones[0] // Z1 Recovery
        hr < 145 -> zones[1] // Z2 Endurance
        hr < 160 -> zones[2] // Z3 Tempo
        hr < 172 -> zones[3] // Z4 Threshold
        else -> zones[5]     // Z6 Anaerobic / Max
    }
}

private fun lerp(start: Color, end: Color, fraction: Float): Color {
    val f = fraction.coerceIn(0f, 1f)
    return Color(
        red = start.red + f * (end.red - start.red),
        green = start.green + f * (end.green - start.green),
        blue = start.blue + f * (end.blue - start.blue),
        alpha = start.alpha + f * (end.alpha - start.alpha),
    )
}
