package com.runflow2.app.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import androidx.annotation.ColorInt
import androidx.core.graphics.ColorUtils
import com.runflow2.app.core.util.DistanceUnit
import com.runflow2.app.core.util.Format
import com.runflow2.app.domain.model.TsbStatus
import com.runflow2.app.domain.readiness.ReadinessState
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * High-DPI Canvas bitmap renderers for Pixel Material 3 Expressive home screen widgets.
 * All bitmaps stay compact in pixel dimensions to stay well within RemoteViews Binder limits
 * while rendering silky anti-aliased curves, rings, and typography.
 */
object WidgetChartRenderer {

    private fun newBitmap(widthPx: Int, heightPx: Int): Bitmap =
        Bitmap.createBitmap(widthPx.coerceAtLeast(1), heightPx.coerceAtLeast(1), Bitmap.Config.ARGB_8888)

    fun tsbStatusColor(status: TsbStatus, palette: WidgetPalette): Int = when (status) {
        TsbStatus.PEAKED -> palette.statusPeaked
        TsbStatus.FRESH -> palette.statusFresh
        TsbStatus.NEUTRAL -> palette.statusNeutral
        TsbStatus.FATIGUED -> palette.statusFatigued
        TsbStatus.VERY_FATIGUED -> palette.statusVeryFatigued
    }

    /** Compact single-word status label that fits cleanly on 1×1 gauges and tight pills. */
    fun compactTsbStatusLabel(status: TsbStatus): String = when (status) {
        TsbStatus.PEAKED -> "Peaked"
        TsbStatus.FRESH -> "Fresh"
        TsbStatus.NEUTRAL -> "Neutral"
        TsbStatus.FATIGUED -> "Fatigued"
        TsbStatus.VERY_FATIGUED -> "Exhausted"
    }

    /** Maps TSB in [-32, +28] onto [0.06f, 0.96f] for gauge fill and spectrum bar thumb. */
    fun tsbZoneFraction(tsb: Double): Float =
        (((tsb + 32.0) / 60.0).toFloat()).coerceIn(0.06f, 0.96f)

    fun readinessStateColor(state: ReadinessState, palette: WidgetPalette): Int = when (state) {
        ReadinessState.EXCELLENT -> palette.statusFresh
        ReadinessState.GOOD -> palette.statusFresh
        ReadinessState.MODERATE -> palette.statusNeutral
        ReadinessState.REDUCED -> palette.statusFatigued
        ReadinessState.REST -> palette.statusVeryFatigued
        ReadinessState.UNAVAILABLE -> palette.onSurfaceVariant
    }

    fun sportAccent(filter: TssSportFilter, palette: WidgetPalette): Int = when (filter) {
        TssSportFilter.ALL -> palette.primary
        TssSportFilter.RUN -> palette.runAccent
        TssSportFilter.BIKE -> palette.bikeAccent
        TssSportFilter.SWIM -> palette.swimAccent
    }

    /**
     * Pixel Watch / Fitbit style thick rounded-cap circular progress gauge.
     */
    fun renderProgressRing(
        context: Context,
        progress: Float,
        centerTop: String,
        centerBottom: String,
        @ColorInt accentColor: Int,
        palette: WidgetPalette,
        sizePx: Int = 216,
    ): Bitmap {
        val bmp = newBitmap(sizePx, sizePx)
        val canvas = Canvas(bmp)
        val stroke = sizePx * 0.105f
        val pad = stroke / 2f + sizePx * 0.04f
        val oval = RectF(pad, pad, sizePx - pad, sizePx - pad)

        // Track ring
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            color = palette.track
            strokeCap = Paint.Cap.ROUND
        }
        canvas.drawArc(oval, 0f, 360f, false, trackPaint)

        // Progress arc
        val clamped = progress.coerceIn(0f, 1f)
        if (clamped > 0.005f) {
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke
                color = accentColor
                strokeCap = Paint.Cap.ROUND
            }
            canvas.drawArc(oval, -90f, clamped * 360f, false, arcPaint)
        }

        // Center hero value
        val boldFont = WidgetTheme.font(context, bold = true)
        val regFont = WidgetTheme.font(context, bold = false)

        val valuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurface
            textAlign = Paint.Align.CENTER
            typeface = boldFont
            textSize = if (centerTop.length <= 3) sizePx * 0.27f else sizePx * 0.22f
        }
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurfaceVariant
            textAlign = Paint.Align.CENTER
            typeface = regFont
            textSize = sizePx * 0.105f
            letterSpacing = 0.06f
        }

        val cx = sizePx / 2f
        val cy = sizePx / 2f
        if (centerBottom.isNotBlank()) {
            canvas.drawText(centerTop, cx, cy + valuePaint.textSize * 0.14f, valuePaint)
            canvas.drawText(centerBottom.uppercase(), cx, cy + valuePaint.textSize * 0.14f + subPaint.textSize * 1.45f, subPaint)
        } else {
            val fm = valuePaint.fontMetrics
            canvas.drawText(centerTop, cx, cy - (fm.ascent + fm.descent) / 2f, valuePaint)
        }
        return bmp
    }

    /**
     * 3-sport breakdown rows (Running, Cycling, Swimming) with rounded Pixel progress bars.
     */
    fun renderMultiSportBreakdown(
        context: Context,
        weeklyTss: WeeklyTssData,
        unit: DistanceUnit,
        palette: WidgetPalette,
        widthPx: Int = 520,
        heightPx: Int = 216,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val boldFont = WidgetTheme.font(context, bold = true)
        val regFont = WidgetTheme.font(context, bold = false)

        val rows = listOf(
            Triple("Run", weeklyTss.run, palette.runAccent),
            Triple("Bike", weeklyTss.bike, palette.bikeAccent),
            Triple("Swim", weeklyTss.swim, palette.swimAccent),
        )

        val rowHeight = heightPx / 3f
        val dotRadius = 7f
        val barHeight = 14f

        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = boldFont
            textSize = 26f
            color = palette.onSurface
        }
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = regFont
            textSize = 22f
            color = palette.onSurfaceVariant
        }
        val valuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = boldFont
            textSize = 24f
            color = palette.onSurface
            textAlign = Paint.Align.RIGHT
        }
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.track
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }

        rows.forEachIndexed { idx, (name, data, accent) ->
            val top = idx * rowHeight
            val textY = top + rowHeight * 0.44f

            // Sport dot
            dotPaint.color = accent
            canvas.drawCircle(dotRadius + 2f, textY - 8f, dotRadius, dotPaint)

            // Sport name + distance
            canvas.drawText(name, dotRadius * 2f + 16f, textY, labelPaint)
            val distStr = if (data.actualDistanceKm > 0.0) {
                if (data.sport == TssSportFilter.SWIM && data.actualDistanceKm < 10.0) {
                    " · ${(data.actualDistanceKm * 1000).roundToInt()}m"
                } else {
                    " · ${Format.distance(data.actualDistanceKm, unit, 1)}"
                }
            } else ""
            if (distStr.isNotEmpty()) {
                val nameWidth = labelPaint.measureText(name)
                canvas.drawText(distStr, dotRadius * 2f + 16f + nameWidth, textY, subPaint)
            }

            // Right-aligned actual / planned TSS
            val rightText = if (data.plannedTss > 0.0) {
                "${data.actualTss.roundToInt()} / ${data.plannedTss.roundToInt()}"
            } else if (data.actualTss > 0.0) {
                "${data.actualTss.roundToInt()} TSS"
            } else {
                "—"
            }
            canvas.drawText(rightText, widthPx - 4f, textY, valuePaint)

            // Rounded progress bar
            val barTop = top + rowHeight * 0.62f
            val barRect = RectF(2f, barTop, widthPx - 2f, barTop + barHeight)
            canvas.drawRoundRect(barRect, barHeight / 2f, barHeight / 2f, trackPaint)

            val fraction = when {
                data.plannedTss > 0.0 -> data.progressFraction
                data.actualTss > 0.0 -> 1f
                else -> 0f
            }
            if (fraction > 0.01f) {
                fillPaint.color = accent
                val fillRight = max(2f + barHeight, 2f + (widthPx - 4f) * fraction)
                val fillRect = RectF(2f, barTop, min(fillRight, widthPx - 2f), barTop + barHeight)
                canvas.drawRoundRect(fillRect, barHeight / 2f, barHeight / 2f, fillPaint)
            }
        }
        return bmp
    }

    /**
     * 7-day Mon..Sun mini pill bar chart (actual vs planned) for single-sport Weekly TSS view.
     */
    fun renderDailyLoadBars(
        context: Context,
        days: List<DailyLoadPoint>,
        @ColorInt accentColor: Int,
        palette: WidgetPalette,
        widthPx: Int = 520,
        heightPx: Int = 236,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        if (days.isEmpty()) return bmp

        val boldFont = WidgetTheme.font(context, bold = true)
        val regFont = WidgetTheme.font(context, bold = false)

        val maxVal = max(
            days.maxOfOrNull { max(it.actualTss, it.plannedTss) } ?: 0.0,
            40.0,
        )

        val topPad = 36f
        val bottomLabelH = 44f
        val chartH = heightPx - topPad - bottomLabelH
        val colW = widthPx.toFloat() / days.size
        val barW = min(colW * 0.44f, 32f)

        val plannedPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = ColorUtils.setAlphaComponent(accentColor, if (palette.isDark) 62 else 48)
        }
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.track
        }
        val actualPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = accentColor
        }
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = 23f
        }
        val valPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            textAlign = Paint.Align.CENTER
            textSize = 18f
            typeface = regFont
            color = palette.onSurfaceVariant
        }

        days.forEachIndexed { idx, day ->
            val cx = colW * idx + colW / 2f
            val left = cx - barW / 2f
            val right = cx + barW / 2f
            val bottom = topPad + chartH

            // Subtle base track capsule
            val baseRect = RectF(left, topPad + chartH * 0.88f, right, bottom)
            canvas.drawRoundRect(baseRect, barW / 2f, barW / 2f, trackPaint)

            // Planned ghost bar
            if (day.plannedTss > 0.0) {
                val pH = max(barW, (day.plannedTss / maxVal).toFloat().coerceIn(0f, 1f) * chartH)
                val pRect = RectF(left, bottom - pH, right, bottom)
                canvas.drawRoundRect(pRect, barW / 2f, barW / 2f, plannedPaint)
            }

            // Actual filled bar
            if (day.actualTss > 0.0) {
                val aH = max(barW, (day.actualTss / maxVal).toFloat().coerceIn(0f, 1f) * chartH)
                val aRect = RectF(left, bottom - aH, right, bottom)
                canvas.drawRoundRect(aRect, barW / 2f, barW / 2f, actualPaint)
                canvas.drawText("${day.actualTss.roundToInt()}", cx, max(20f, bottom - aH - 10f), valPaint)
            } else if (day.plannedTss > 0.0) {
                val pH = max(barW, (day.plannedTss / maxVal).toFloat().coerceIn(0f, 1f) * chartH)
                canvas.drawText("${day.plannedTss.roundToInt()}", cx, max(20f, bottom - pH - 10f), valPaint)
            }

            // Day initial
            labelPaint.typeface = if (day.isToday) boldFont else regFont
            labelPaint.color = if (day.isToday) accentColor else palette.onSurfaceVariant
            canvas.drawText(day.dayInitial, cx, heightPx - 12f, labelPaint)

            // Today pill underline dot
            if (day.isToday) {
                canvas.drawCircle(cx, heightPx - 3f, 3.5f, actualPaint)
            }
        }
        return bmp
    }

    /**
     * Smooth 28-day Form (TSB) area sparkline with zero-baseline and optional CTL fitness guide.
     */
    fun renderFormSparkline(
        context: Context,
        snapshot: FormModeSnapshot,
        palette: WidgetPalette,
        widthPx: Int = 580,
        heightPx: Int = 250,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val accent = tsbStatusColor(snapshot.status, palette)
        val regFont = WidgetTheme.font(context, bold = false)

        val padL = 14f
        val padR = 18f
        val padT = 18f
        val padB = 34f
        val plotW = widthPx - padL - padR
        val plotH = heightPx - padT - padB

        val series = snapshot.series
        if (series.size < 2 || !snapshot.hasData) {
            val emptyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = palette.onSurfaceVariant
                typeface = regFont
                textSize = 24f
                textAlign = Paint.Align.CENTER
            }
            val midY = padT + plotH / 2f
            val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = palette.outlineVariant
                strokeWidth = 2.5f
                pathEffect = DashPathEffect(floatArrayOf(10f, 8f), 0f)
            }
            canvas.drawLine(padL, midY, widthPx - padR, midY, linePaint)
            canvas.drawText("Record activities to track ${snapshot.mode.label.lowercase()}", widthPx / 2f, midY - 14f, emptyPaint)
            return bmp
        }

        val tsbValues = series.map { it.tsb }
        val minVal = min(tsbValues.minOrNull() ?: -10.0, -10.0)
        val maxVal = max(tsbValues.maxOrNull() ?: 10.0, 10.0)
        val span = (maxVal - minVal).coerceAtLeast(10.0)

        fun xFor(i: Int): Float = padL + (i.toFloat() / (series.size - 1)) * plotW
        fun yForTsb(v: Double): Float = padT + ((maxVal - v) / span).toFloat() * plotH

        // Subtle zero baseline
        val zeroY = yForTsb(0.0).coerceIn(padT, padT + plotH)
        val zeroPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ColorUtils.setAlphaComponent(palette.onSurfaceVariant, 100)
            strokeWidth = 2.2f
            pathEffect = DashPathEffect(floatArrayOf(8f, 8f), 0f)
        }
        canvas.drawLine(padL, zeroY, widthPx - padR, zeroY, zeroPaint)

        // Subtle CTL normalized dashed context curve
        val ctlValues = series.map { it.ctl }
        val ctlMax = (ctlValues.maxOrNull() ?: 1.0).coerceAtLeast(1.0)
        val ctlMin = (ctlValues.minOrNull() ?: 0.0).coerceAtMost(ctlMax - 1.0)
        val ctlSpan = (ctlMax - ctlMin).coerceAtLeast(5.0)
        if (ctlMax > 0.5) {
            val ctlPath = Path()
            series.forEachIndexed { i, pt ->
                val x = xFor(i)
                val y = padT + plotH * 0.15f + ((ctlMax - pt.ctl) / ctlSpan).toFloat() * (plotH * 0.65f)
                if (i == 0) ctlPath.moveTo(x, y) else ctlPath.lineTo(x, y)
            }
            val ctlPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 3f
                color = ColorUtils.setAlphaComponent(palette.ctlLine, 125)
                pathEffect = DashPathEffect(floatArrayOf(10f, 6f), 0f)
                strokeCap = Paint.Cap.ROUND
            }
            canvas.drawPath(ctlPath, ctlPaint)
        }

        // Smooth Bezier TSB line & gradient area fill
        val linePath = Path()
        val fillPath = Path()
        val pts = series.mapIndexed { i, p -> xFor(i) to yForTsb(p.tsb) }
        linePath.moveTo(pts.first().first, pts.first().second)
        fillPath.moveTo(pts.first().first, padT + plotH)
        fillPath.lineTo(pts.first().first, pts.first().second)

        for (i in 1 until pts.size) {
            val (x0, y0) = pts[i - 1]
            val (x1, y1) = pts[i]
            val midX = (x0 + x1) / 2f
            linePath.cubicTo(midX, y0, midX, y1, x1, y1)
            fillPath.cubicTo(midX, y0, midX, y1, x1, y1)
        }
        fillPath.lineTo(pts.last().first, padT + plotH)
        fillPath.close()

        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = LinearGradient(
                0f, padT, 0f, padT + plotH,
                ColorUtils.setAlphaComponent(accent, if (palette.isDark) 82 else 64),
                ColorUtils.setAlphaComponent(accent, 0),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawPath(fillPath, fillPaint)

        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 5.5f
            color = accent
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        canvas.drawPath(linePath, linePaint)

        // Glowing endpoint dot
        val (endX, endY) = pts.last()
        val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = ColorUtils.setAlphaComponent(accent, 70)
        }
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = accent
        }
        val innerDotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.card
        }
        canvas.drawCircle(endX, endY, 13f, haloPaint)
        canvas.drawCircle(endX, endY, 7.5f, dotPaint)
        canvas.drawCircle(endX, endY, 3.2f, innerDotPaint)

        // Axis annotations
        val axisPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurfaceVariant
            typeface = regFont
            textSize = 20f
        }
        canvas.drawText("28d ago", padL, heightPx - 6f, axisPaint)
        axisPaint.textAlign = Paint.Align.CENTER
        canvas.drawText("0 baseline · dashed = fitness", widthPx / 2f, heightPx - 6f, axisPaint)
        axisPaint.textAlign = Paint.Align.RIGHT
        canvas.drawText("Today", widthPx - padR, heightPx - 6f, axisPaint)

        return bmp
    }

    /**
     * 14-day Readiness trend sparkline for Recovery Form mode.
     */
    fun renderRecoverySparkline(
        context: Context,
        recovery: RecoveryFormSnapshot,
        palette: WidgetPalette,
        widthPx: Int = 580,
        heightPx: Int = 250,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val accent = readinessStateColor(recovery.state, palette)
        val regFont = WidgetTheme.font(context, bold = false)

        val padL = 14f
        val padR = 18f
        val padT = 18f
        val padB = 34f
        val plotW = widthPx - padL - padR
        val plotH = heightPx - padT - padB

        val validPoints = recovery.trend14d.mapIndexedNotNull { idx, pt ->
            pt.score?.let { idx to it }
        }
        if (validPoints.size < 2) {
            val emptyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = palette.onSurfaceVariant
                typeface = regFont
                textSize = 24f
                textAlign = Paint.Align.CENTER
            }
            val midY = padT + plotH / 2f
            canvas.drawText(
                if (validPoints.size == 1) "Log daily wellness to build a 14-day trend"
                else "Sync sleep & HRV or log wellness for readiness",
                widthPx / 2f,
                midY,
                emptyPaint,
            )
            return bmp
        }

        val totalSlots = (recovery.trend14d.size - 1).coerceAtLeast(1)
        fun xFor(slot: Int): Float = padL + (slot.toFloat() / totalSlots) * plotW
        fun yFor(score: Double): Float = padT + ((100.0 - score.coerceIn(0.0, 100.0)) / 100.0).toFloat() * plotH

        // Optimal threshold dashed line at 70
        val optY = yFor(70.0)
        val guidePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ColorUtils.setAlphaComponent(palette.statusFresh, 90)
            strokeWidth = 2f
            pathEffect = DashPathEffect(floatArrayOf(8f, 8f), 0f)
        }
        canvas.drawLine(padL, optY, widthPx - padR, optY, guidePaint)

        val pts = validPoints.map { (slot, score) -> xFor(slot) to yFor(score) }
        val linePath = Path()
        val fillPath = Path()
        linePath.moveTo(pts.first().first, pts.first().second)
        fillPath.moveTo(pts.first().first, padT + plotH)
        fillPath.lineTo(pts.first().first, pts.first().second)

        for (i in 1 until pts.size) {
            val (x0, y0) = pts[i - 1]
            val (x1, y1) = pts[i]
            val midX = (x0 + x1) / 2f
            linePath.cubicTo(midX, y0, midX, y1, x1, y1)
            fillPath.cubicTo(midX, y0, midX, y1, x1, y1)
        }
        fillPath.lineTo(pts.last().first, padT + plotH)
        fillPath.close()

        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = LinearGradient(
                0f, padT, 0f, padT + plotH,
                ColorUtils.setAlphaComponent(accent, if (palette.isDark) 82 else 64),
                ColorUtils.setAlphaComponent(accent, 0),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawPath(fillPath, fillPaint)

        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 5.5f
            color = accent
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        canvas.drawPath(linePath, linePaint)

        val (endX, endY) = pts.last()
        val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = ColorUtils.setAlphaComponent(accent, 70)
        }
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = accent
        }
        val innerDotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.card
        }
        canvas.drawCircle(endX, endY, 13f, haloPaint)
        canvas.drawCircle(endX, endY, 7.5f, dotPaint)
        canvas.drawCircle(endX, endY, 3.2f, innerDotPaint)

        val axisPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurfaceVariant
            typeface = regFont
            textSize = 20f
        }
        canvas.drawText("14d ago", padL, heightPx - 6f, axisPaint)
        axisPaint.textAlign = Paint.Align.CENTER
        canvas.drawText("Readiness trend (0–100)", widthPx / 2f, heightPx - 6f, axisPaint)
        axisPaint.textAlign = Paint.Align.RIGHT
        canvas.drawText("Today", widthPx - padR, heightPx - 6f, axisPaint)

        return bmp
    }

    /**
     * Expressive Pixel-style open radial countdown gauge with centered Google Sans Flex count.
     */
    fun renderCountdownArc(
        context: Context,
        progress: Float,
        heroText: String,
        subText: String,
        palette: WidgetPalette,
        sizePx: Int = 220,
    ): Bitmap {
        val bmp = newBitmap(sizePx, sizePx)
        val canvas = Canvas(bmp)
        val stroke = sizePx * 0.105f
        val pad = stroke / 2f + sizePx * 0.045f
        val oval = RectF(pad, pad, sizePx - pad, sizePx - pad)

        // Open 270-degree Pixel gauge arc (135° to 405°)
        val startAngle = 135f
        val sweepTotal = 270f

        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            color = palette.track
            strokeCap = Paint.Cap.ROUND
        }
        canvas.drawArc(oval, startAngle, sweepTotal, false, trackPaint)

        val clamped = progress.coerceIn(0f, 1f)
        if (clamped > 0.01f) {
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke
                color = palette.primary
                strokeCap = Paint.Cap.ROUND
            }
            canvas.drawArc(oval, startAngle, sweepTotal * clamped, false, arcPaint)
        }

        val boldFont = WidgetTheme.font(context, bold = true)
        val regFont = WidgetTheme.font(context, bold = false)

        val valuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurface
            textAlign = Paint.Align.CENTER
            typeface = boldFont
            textSize = if (heroText.length <= 3) sizePx * 0.30f else sizePx * 0.22f
        }
        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.primary
            textAlign = Paint.Align.CENTER
            typeface = boldFont
            textSize = sizePx * 0.105f
            letterSpacing = 0.08f
        }

        val cx = sizePx / 2f
        val cy = sizePx / 2f
        canvas.drawText(heroText, cx, cy + valuePaint.textSize * 0.16f, valuePaint)
        canvas.drawText(subText.uppercase(), cx, cy + valuePaint.textSize * 0.16f + subPaint.textSize * 1.65f, subPaint)

        return bmp
    }

    /**
     * Crisp Material 3 rounded horizontal progress pill bar for Race Countdown plan progress.
     */
    fun renderHorizontalProgressPill(
        progress: Float,
        palette: WidgetPalette,
        widthPx: Int = 360,
        heightPx: Int = 20,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val r = heightPx / 2f
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.track
        }
        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = palette.primary
        }
        canvas.drawRoundRect(RectF(0f, 0f, widthPx.toFloat(), heightPx.toFloat()), r, r, trackPaint)
        val clamped = progress.coerceIn(0f, 1f)
        if (clamped > 0.01f) {
            val fillW = max(heightPx.toFloat(), widthPx * clamped)
            canvas.drawRoundRect(RectF(0f, 0f, min(fillW, widthPx.toFloat()), heightPx.toFloat()), r, r, fillPaint)
        }
        return bmp
    }

    /**
     * Compact 1×1 open-arc TSB status gauge (Candidate A) showing signed TSB and Fresh/Exhausted status.
     */
    fun renderTsbGauge1x1(
        context: Context,
        tsb: Double,
        status: TsbStatus,
        hasData: Boolean,
        palette: WidgetPalette,
        sizePx: Int = 156,
    ): Bitmap {
        val bmp = newBitmap(sizePx, sizePx)
        val canvas = Canvas(bmp)
        val stroke = sizePx * 0.082f
        val pad = stroke / 2f + sizePx * 0.045f
        val oval = RectF(pad, pad, sizePx - pad, sizePx - pad)

        val accent = if (hasData) tsbStatusColor(status, palette) else palette.onSurfaceVariant
        val startAngle = 135f
        val sweepTotal = 270f

        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            color = palette.track
            strokeCap = Paint.Cap.ROUND
        }
        canvas.drawArc(oval, startAngle, sweepTotal, false, trackPaint)

        if (hasData) {
            val frac = tsbZoneFraction(tsb)
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = stroke
                color = accent
                strokeCap = Paint.Cap.ROUND
            }
            canvas.drawArc(oval, startAngle, sweepTotal * frac, false, arcPaint)
        }

        val boldFont = WidgetTheme.font(context, bold = true)
        val heroText = if (hasData) formatSignedInt(tsb) else "—"
        val statusLabel = if (hasData) compactTsbStatusLabel(status).uppercase() else "NO DATA"

        val valuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurface
            textAlign = Paint.Align.CENTER
            typeface = boldFont
            textSize = if (heroText.length <= 3) sizePx * 0.24f else sizePx * 0.20f
        }
        val statusPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = accent
            textAlign = Paint.Align.CENTER
            typeface = boldFont
            textSize = if (statusLabel.length >= 8) sizePx * 0.092f else sizePx * 0.105f
            letterSpacing = 0.03f
        }

        val cx = sizePx / 2f
        val cy = sizePx / 2f
        canvas.drawText(heroText, cx, cy + valuePaint.textSize * 0.10f, valuePaint)
        canvas.drawText(statusLabel, cx, cy + valuePaint.textSize * 0.10f + statusPaint.textSize * 1.55f, statusPaint)
        return bmp
    }

    /**
     * 5-zone horizontal TSB spectrum bar (Exhausted -> Fatigued -> Neutral -> Fresh -> Peaked)
     * with a crisp circular position thumb.
     */
    fun renderTsbZoneBar(
        tsb: Double,
        hasData: Boolean,
        palette: WidgetPalette,
        widthPx: Int = 240,
        heightPx: Int = 24,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val barH = heightPx * 0.46f
        val top = (heightPx - barH) / 2f
        val padX = heightPx * 0.5f
        val rect = RectF(padX, top, widthPx - padX, top + barH)

        val barPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = LinearGradient(
                rect.left, 0f, rect.right, 0f,
                intArrayOf(
                    palette.statusVeryFatigued,
                    palette.statusFatigued,
                    palette.statusNeutral,
                    palette.statusFresh,
                    palette.statusPeaked,
                ),
                floatArrayOf(0f, 0.25f, 0.52f, 0.78f, 1f),
                Shader.TileMode.CLAMP,
            )
            alpha = if (hasData) 230 else 110
        }
        canvas.drawRoundRect(rect, barH / 2f, barH / 2f, barPaint)

        if (hasData) {
            val frac = tsbZoneFraction(tsb)
            val cx = rect.left + rect.width() * frac
            val cy = heightPx / 2f
            val outerR = heightPx * 0.44f
            val innerR = heightPx * 0.27f

            val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = palette.card
            }
            val thumbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = palette.onSurface
            }
            canvas.drawCircle(cx, cy, outerR, borderPaint)
            canvas.drawCircle(cx, cy, innerR, thumbPaint)
        }
        return bmp
    }

    /**
     * 28-day Performance Management Chart (CTL solid green, ATL dashed orange, TSB sky-blue curve + fill)
     * for the stretched Performance Load widget.
     */
    fun renderPerformanceLoadPmcChart(
        context: Context,
        snapshot: FormModeSnapshot,
        palette: WidgetPalette,
        widthPx: Int = 340,
        heightPx: Int = 160,
    ): Bitmap {
        val bmp = newBitmap(widthPx, heightPx)
        val canvas = Canvas(bmp)
        val regFont = WidgetTheme.font(context, bold = false)

        val padL = 10f
        val padR = 12f
        val padT = 12f
        val padB = 26f
        val plotW = widthPx - padL - padR
        val plotH = heightPx - padT - padB

        val series = snapshot.series
        if (series.size < 2 || !snapshot.hasData) {
            val midY = padT + plotH / 2f
            val dashPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = palette.outlineVariant
                strokeWidth = 2f
                pathEffect = DashPathEffect(floatArrayOf(8f, 6f), 0f)
            }
            canvas.drawLine(padL, midY, widthPx - padR, midY, dashPaint)
            val emptyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = palette.onSurfaceVariant
                typeface = regFont
                textSize = 18f
                textAlign = Paint.Align.CENTER
            }
            canvas.drawText("Log workouts to plot CTL · ATL · TSB", widthPx / 2f, midY - 10f, emptyPaint)
            return bmp
        }

        fun xFor(i: Int): Float = padL + (i.toFloat() / (series.size - 1)) * plotW

        // Shared vertical scale for CTL and ATL
        val loadMin = (series.minOfOrNull { min(it.ctl, it.atl) } ?: 0.0) - 5.0
        val loadMax = (series.maxOfOrNull { max(it.ctl, it.atl) } ?: 10.0) + 5.0
        val loadSpan = (loadMax - loadMin).coerceAtLeast(10.0)
        fun yForLoad(v: Double): Float = padT + ((loadMax - v) / loadSpan).toFloat() * plotH

        // Independent zero-centered scale for TSB
        val tsbMin = min(series.minOfOrNull { it.tsb } ?: -15.0, -15.0) - 3.0
        val tsbMax = max(series.maxOfOrNull { it.tsb } ?: 15.0, 15.0) + 3.0
        val tsbSpan = (tsbMax - tsbMin).coerceAtLeast(20.0)
        fun yForTsb(v: Double): Float = padT + ((tsbMax - v) / tsbSpan).toFloat() * plotH

        val zeroY = yForTsb(0.0).coerceIn(padT, padT + plotH)
        val zeroPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ColorUtils.setAlphaComponent(palette.onSurfaceVariant, 105)
            strokeWidth = 1.8f
            pathEffect = DashPathEffect(floatArrayOf(6f, 6f), 0f)
        }
        canvas.drawLine(padL, zeroY, widthPx - padR, zeroY, zeroPaint)

        fun smoothLine(pts: List<Pair<Float, Float>>): Path {
            val path = Path()
            path.moveTo(pts.first().first, pts.first().second)
            for (i in 1 until pts.size) {
                val (x0, y0) = pts[i - 1]
                val (x1, y1) = pts[i]
                val midX = (x0 + x1) / 2f
                path.cubicTo(midX, y0, midX, y1, x1, y1)
            }
            return path
        }

        val ctlPts = series.mapIndexed { i, p -> xFor(i) to yForLoad(p.ctl) }
        val atlPts = series.mapIndexed { i, p -> xFor(i) to yForLoad(p.atl) }
        val tsbPts = series.mapIndexed { i, p -> xFor(i) to yForTsb(p.tsb) }

        // TSB soft fill towards zero baseline
        val tsbLinePath = smoothLine(tsbPts)
        val tsbAreaPath = Path(tsbLinePath).apply {
            lineTo(tsbPts.last().first, zeroY)
            lineTo(tsbPts.first().first, zeroY)
            close()
        }
        val tsbFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = ColorUtils.setAlphaComponent(palette.tsbLine, if (palette.isDark) 44 else 34)
        }
        canvas.drawPath(tsbAreaPath, tsbFillPaint)

        // CTL solid green line
        val ctlPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3.6f
            color = palette.ctlLine
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        canvas.drawPath(smoothLine(ctlPts), ctlPaint)

        // ATL dashed orange line
        val atlPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3.2f
            color = palette.atlLine
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            pathEffect = DashPathEffect(floatArrayOf(8f, 5f), 0f)
        }
        canvas.drawPath(smoothLine(atlPts), atlPaint)

        // TSB solid sky-blue line
        val tsbPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 3.8f
            color = palette.tsbLine
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        canvas.drawPath(tsbLinePath, tsbPaint)

        // Endpoint dots
        val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        dotPaint.color = palette.ctlLine
        canvas.drawCircle(ctlPts.last().first, ctlPts.last().second, 4.4f, dotPaint)
        dotPaint.color = palette.atlLine
        canvas.drawCircle(atlPts.last().first, atlPts.last().second, 4.2f, dotPaint)

        val (tx, ty) = tsbPts.last()
        dotPaint.color = ColorUtils.setAlphaComponent(palette.tsbLine, 70)
        canvas.drawCircle(tx, ty, 8.5f, dotPaint)
        dotPaint.color = palette.tsbLine
        canvas.drawCircle(tx, ty, 4.8f, dotPaint)

        val axisPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = palette.onSurfaceVariant
            typeface = regFont
            textSize = 15f
        }
        canvas.drawText("28d ago", padL, heightPx - 4f, axisPaint)
        axisPaint.textAlign = Paint.Align.CENTER
        canvas.drawText("0 baseline", widthPx / 2f, heightPx - 4f, axisPaint)
        axisPaint.textAlign = Paint.Align.RIGHT
        canvas.drawText("Today", widthPx - padR, heightPx - 4f, axisPaint)

        return bmp
    }

    /**
     * Format signed integer like "+6", "-12", "0".
     */
    fun formatSignedInt(value: Double): String {
        val r = value.roundToInt()
        return when {
            r > 0 -> "+$r"
            else -> "$r"
        }
    }

    fun formatSignedOneDecimal(delta: Double): String {
        val rounded = (delta * 10.0).roundToInt() / 10.0
        if (abs(rounded) < 0.05) return "0.0"
        val prefix = if (rounded > 0) "+" else ""
        return "$prefix${Format.oneDecimal(rounded)}"
    }

    fun formatSleepShort(minutes: Int?): String {
        if (minutes == null || minutes <= 0) return "—"
        val h = minutes / 60
        val m = minutes % 60
        return if (m == 0) "${h}h" else "${h}h ${m}m"
    }

    fun formatRampRate(delta: Double): String {
        val rounded = (delta * 10.0).roundToInt() / 10.0
        val prefix = if (rounded > 0) "+" else ""
        return if (abs(rounded) < 0.05) "0.0/wk" else "${prefix}${Format.oneDecimal(rounded)}/wk"
    }
}
