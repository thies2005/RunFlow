package com.runflow2.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.widget.RemoteViews
import com.runflow2.app.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Performance Load (CTL / ATL / TSB) home-screen widget (Candidate A: PMC Dial & Tri-Metric).
 * Responsive across:
 * - 1×1: Open-arc TSB status dial (signed TSB + Fresh / Neutral / Fatigued / Exhausted).
 * - 2×2 (default): TSB hero card + 5-zone spectrum bar + CTL & ATL tiles with 7d deltas.
 * - 4×2 (wide): Interactive All / Run / Bike pills, TSB + CTL/ATL summary card, and 28-day PMC chart.
 * - 2×4 / 4×3+ (tall): Stacked hero, CTL/ATL tiles, and generous 28-day PMC chart.
 */
class PerformanceLoadWidgetProvider : BaseRunFlowWidgetProvider() {

    private enum class Variant { TINY_1X1, SQUARE_2X2, WIDE_4X2, TALL }

    companion object {
        const val ACTION_SET_MODE = "com.runflow2.app.widget.PERF_LOAD_SET_MODE"
        const val EXTRA_MODE = "mode"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_SET_MODE) {
            val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            val mode = PerfLoadMode.fromWire(intent.getStringExtra(EXTRA_MODE))
            if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                WidgetPrefs.updatePerfLoadMode(context, widgetId, mode)
                val pendingResult = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        RunFlowWidgets.refreshSingleWidget(context, this@PerformanceLoadWidgetProvider, widgetId)
                    } finally {
                        pendingResult.finish()
                    }
                }
            }
            return
        }
        super.onReceive(context, intent)
    }

    override fun buildRemoteViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        options: Bundle?,
    ): RemoteViews {
        val config = WidgetPrefs.load(context, appWidgetId)
        val palette = WidgetTheme.resolve(context, config.colorStyle, snapshot.settings)
        val mode = config.perfLoadMode
        val formSnap = when (mode) {
            PerfLoadMode.OVERALL -> snapshot.form.overall
            PerfLoadMode.RUN -> snapshot.form.run
            PerfLoadMode.BIKE -> snapshot.form.bike
        }

        // Compact shared bitmaps keep total RemoteViews Binder parcel safely well under 1 MB.
        val gauge1x1 = WidgetChartRenderer.renderTsbGauge1x1(
            context = context,
            tsb = formSnap.tsb,
            status = formSnap.status,
            hasData = formSnap.hasData,
            palette = palette,
            sizePx = 148,
        )
        val zoneBar = WidgetChartRenderer.renderTsbZoneBar(
            tsb = formSnap.tsb,
            hasData = formSnap.hasData,
            palette = palette,
            widthPx = 220,
            heightPx = 22,
        )
        val pmcChart = WidgetChartRenderer.renderPerformanceLoadPmcChart(
            context = context,
            snapshot = formSnap,
            palette = palette,
            widthPx = 320,
            heightPx = 152,
        )

        val tiny = buildVariant(context, appWidgetId, mode, formSnap, palette, gauge1x1, zoneBar, pmcChart, Variant.TINY_1X1)
        val square = buildVariant(context, appWidgetId, mode, formSnap, palette, gauge1x1, zoneBar, pmcChart, Variant.SQUARE_2X2)
        val wide = buildVariant(context, appWidgetId, mode, formSnap, palette, gauge1x1, zoneBar, pmcChart, Variant.WIDE_4X2)
        val tall = buildVariant(context, appWidgetId, mode, formSnap, palette, gauge1x1, zoneBar, pmcChart, Variant.TALL)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews(
                mapOf(
                    SizeF(40f, 40f) to tiny,
                    SizeF(110f, 110f) to square,
                    SizeF(215f, 110f) to wide,
                    SizeF(110f, 225f) to tall,
                ),
            )
        } else {
            val minW = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 140) ?: 140
            val minH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 140) ?: 140
            when {
                minW < 100 && minH < 100 -> tiny
                minH >= 225 -> tall
                minW >= 215 -> wide
                else -> square
            }
        }
    }

    private fun buildVariant(
        context: Context,
        appWidgetId: Int,
        mode: PerfLoadMode,
        formSnap: FormModeSnapshot,
        palette: WidgetPalette,
        gauge1x1: Bitmap,
        zoneBar: Bitmap,
        pmcChart: Bitmap,
        variant: Variant,
    ): RemoteViews {
        val layoutRes = when (variant) {
            Variant.TINY_1X1 -> R.layout.widget_performance_load_1x1
            Variant.SQUARE_2X2 -> R.layout.widget_performance_load_2x2
            Variant.WIDE_4X2 -> R.layout.widget_performance_load_4x2
            Variant.TALL -> R.layout.widget_performance_load_tall
        }
        val views = RemoteViews(context.packageName, layoutRes)

        val accent = if (formSnap.hasData) {
            WidgetChartRenderer.tsbStatusColor(formSnap.status, palette)
        } else {
            palette.onSurfaceVariant
        }
        val statusLabel = if (formSnap.hasData) {
            WidgetChartRenderer.compactTsbStatusLabel(formSnap.status)
        } else {
            "No data"
        }
        val tsbText = if (formSnap.hasData) WidgetChartRenderer.formatSignedInt(formSnap.tsb) else "—"
        val ctlText = if (formSnap.hasData) formSnap.ctl.roundToInt().toString() else "—"
        val atlText = if (formSnap.hasData) formSnap.atl.roundToInt().toString() else "—"
        val ctlDeltaText = if (formSnap.hasData) WidgetChartRenderer.formatSignedOneDecimal(formSnap.rampRate7d) else "—"
        val atlDeltaText = if (formSnap.hasData) WidgetChartRenderer.formatSignedOneDecimal(formSnap.atlRampRate7d) else "—"
        val openAnalyticsPi = RunFlowWidgets.openAppPendingIntent(
            context = context,
            requestCode = appWidgetId * 10 + 50,
            destination = RunFlowWidgets.DEST_ANALYTICS,
            analyticsSection = mode.analyticsSection,
        )

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)

        if (variant == Variant.TINY_1X1) {
            views.setImageViewBitmap(R.id.perf_gauge_1x1, gauge1x1)
            views.setOnClickPendingIntent(android.R.id.background, openAnalyticsPi)
            return views
        }

        // Common header & TSB/CTL/ATL styling
        RunFlowWidgets.setBgTint(views, R.id.perf_hero_card, palette.card)
        RunFlowWidgets.setIconTint(views, R.id.perf_header_icon, accent)
        views.setImageViewResource(
            R.id.perf_header_icon,
            when (mode) {
                PerfLoadMode.OVERALL -> R.drawable.ic_widget_insights
                PerfLoadMode.RUN -> R.drawable.ic_widget_run
                PerfLoadMode.BIKE -> R.drawable.ic_widget_bike
            },
        )
        views.setTextColor(R.id.perf_title, palette.onSurface)
        views.setTextViewText(
            R.id.perf_title,
            when (variant) {
                Variant.WIDE_4X2 -> when (mode) {
                    PerfLoadMode.OVERALL -> "Performance Load"
                    PerfLoadMode.RUN -> "Run Load"
                    PerfLoadMode.BIKE -> "Bike Load"
                }
                else -> when (mode) {
                    PerfLoadMode.OVERALL -> "Perf. Load"
                    PerfLoadMode.RUN -> "Run Load"
                    PerfLoadMode.BIKE -> "Bike Load"
                }
            },
        )

        views.setTextViewText(R.id.perf_tsb_value, tsbText)
        views.setTextColor(R.id.perf_tsb_value, palette.onSurface)
        views.setTextViewText(R.id.perf_status_pill, statusLabel)
        RunFlowWidgets.setBgTint(views, R.id.perf_status_pill, RunFlowWidgets.softTintedContainer(accent, palette))
        views.setTextColor(R.id.perf_status_pill, accent)
        views.setImageViewBitmap(R.id.perf_zone_bar, zoneBar)

        RunFlowWidgets.setIconTint(views, R.id.perf_ctl_dot, palette.ctlLine)
        RunFlowWidgets.setIconTint(views, R.id.perf_atl_dot, palette.atlLine)
        views.setTextColor(R.id.perf_ctl_label, palette.onSurfaceVariant)
        views.setTextColor(R.id.perf_atl_label, palette.onSurfaceVariant)
        views.setTextViewText(R.id.perf_ctl_value, ctlText)
        views.setTextColor(R.id.perf_ctl_value, palette.onSurface)
        views.setTextViewText(R.id.perf_atl_value, atlText)
        views.setTextColor(R.id.perf_atl_value, palette.onSurface)

        when (variant) {
            Variant.SQUARE_2X2 -> {
                views.setTextColor(R.id.perf_tsb_unit, palette.onSurfaceVariant)
                views.setTextViewText(
                    R.id.perf_secondary_badge,
                    formSnap.primaryBadge ?: if (formSnap.hasData) "7d ${WidgetChartRenderer.formatRampRate(formSnap.rampRate7d)}" else "",
                )
                views.setTextColor(R.id.perf_secondary_badge, palette.onSurfaceVariant)
                RunFlowWidgets.setBgTint(views, R.id.perf_ctl_card, palette.card)
                RunFlowWidgets.setBgTint(views, R.id.perf_atl_card, palette.card)
                views.setTextViewText(R.id.perf_ctl_delta, ctlDeltaText)
                views.setTextColor(R.id.perf_ctl_delta, palette.ctlLine)
                views.setTextViewText(R.id.perf_atl_delta, atlDeltaText)
                views.setTextColor(R.id.perf_atl_delta, palette.atlLine)
                views.setOnClickPendingIntent(android.R.id.background, openAnalyticsPi)
            }

            Variant.WIDE_4X2 -> {
                views.setTextColor(R.id.perf_tsb_unit, palette.onSurfaceVariant)
                bindModePills(context, views, appWidgetId, mode, palette)
                bindPmcChartCard(views, formSnap, palette, pmcChart, showRampPrefix = true)
                views.setOnClickPendingIntent(R.id.perf_hero_card, openAnalyticsPi)
                views.setOnClickPendingIntent(R.id.perf_chart_card, openAnalyticsPi)
            }

            Variant.TALL -> {
                views.setTextViewText(
                    R.id.perf_secondary_badge,
                    formSnap.primaryBadge ?: "",
                )
                views.setTextColor(R.id.perf_secondary_badge, palette.onSurfaceVariant)
                RunFlowWidgets.setBgTint(views, R.id.perf_ctl_card, palette.card)
                RunFlowWidgets.setBgTint(views, R.id.perf_atl_card, palette.card)
                views.setTextViewText(R.id.perf_ctl_delta, ctlDeltaText)
                views.setTextColor(R.id.perf_ctl_delta, palette.ctlLine)
                views.setTextViewText(R.id.perf_atl_delta, atlDeltaText)
                views.setTextColor(R.id.perf_atl_delta, palette.atlLine)
                bindCyclePill(context, views, appWidgetId, mode, palette)
                bindPmcChartCard(views, formSnap, palette, pmcChart, showRampPrefix = false)
                views.setOnClickPendingIntent(R.id.perf_hero_card, openAnalyticsPi)
                views.setOnClickPendingIntent(R.id.perf_ctl_card, openAnalyticsPi)
                views.setOnClickPendingIntent(R.id.perf_atl_card, openAnalyticsPi)
                views.setOnClickPendingIntent(R.id.perf_chart_card, openAnalyticsPi)
            }

            Variant.TINY_1X1 -> Unit
        }

        return views
    }

    private fun bindCyclePill(
        context: Context,
        views: RemoteViews,
        appWidgetId: Int,
        selectedMode: PerfLoadMode,
        palette: WidgetPalette,
    ) {
        views.setTextViewText(R.id.perf_cycle_pill, selectedMode.shortLabel)
        RunFlowWidgets.setBgTint(views, R.id.perf_cycle_pill, palette.primaryContainer)
        views.setTextColor(R.id.perf_cycle_pill, palette.onPrimaryContainer)
        val cycleIntent = Intent(context, PerformanceLoadWidgetProvider::class.java).apply {
            action = ACTION_SET_MODE
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            putExtra(EXTRA_MODE, selectedMode.next().wire)
        }
        val pi = PendingIntent.getBroadcast(
            context,
            appWidgetId * 10 + 509,
            cycleIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.perf_cycle_pill, pi)
    }

    private fun bindModePills(
        context: Context,
        views: RemoteViews,
        appWidgetId: Int,
        selectedMode: PerfLoadMode,
        palette: WidgetPalette,
    ) {
        val pills = listOf(
            R.id.perf_pill_overall to PerfLoadMode.OVERALL,
            R.id.perf_pill_run to PerfLoadMode.RUN,
            R.id.perf_pill_bike to PerfLoadMode.BIKE,
        )
        pills.forEachIndexed { idx, (viewId, pillMode) ->
            val selected = pillMode == selectedMode
            if (selected) {
                RunFlowWidgets.setBgTint(views, viewId, palette.primaryContainer)
                views.setTextColor(viewId, palette.onPrimaryContainer)
            } else {
                RunFlowWidgets.setBgTint(views, viewId, palette.cardElevated)
                views.setTextColor(viewId, palette.onSurfaceVariant)
            }
            val clickIntent = Intent(context, PerformanceLoadWidgetProvider::class.java).apply {
                action = ACTION_SET_MODE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                putExtra(EXTRA_MODE, pillMode.wire)
            }
            val pi = PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + idx + 500,
                clickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(viewId, pi)
        }
    }

    private fun bindPmcChartCard(
        views: RemoteViews,
        formSnap: FormModeSnapshot,
        palette: WidgetPalette,
        pmcChart: Bitmap,
        showRampPrefix: Boolean,
    ) {
        RunFlowWidgets.setBgTint(views, R.id.perf_chart_card, palette.card)
        RunFlowWidgets.setIconTint(views, R.id.perf_leg_ctl_dot, palette.ctlLine)
        RunFlowWidgets.setIconTint(views, R.id.perf_leg_atl_dot, palette.atlLine)
        RunFlowWidgets.setIconTint(views, R.id.perf_leg_tsb_dot, palette.tsbLine)
        views.setTextColor(R.id.perf_leg_ctl, palette.onSurfaceVariant)
        views.setTextColor(R.id.perf_leg_atl, palette.onSurfaceVariant)
        views.setTextColor(R.id.perf_leg_tsb, palette.onSurfaceVariant)
        views.setTextColor(R.id.perf_ramp_label, palette.onSurfaceVariant)
        val rampStr = if (formSnap.hasData) {
            val formatted = WidgetChartRenderer.formatRampRate(formSnap.rampRate7d)
            if (showRampPrefix) "Ramp $formatted" else formatted
        } else {
            ""
        }
        views.setTextViewText(R.id.perf_ramp_label, rampStr)
        views.setImageViewBitmap(R.id.perf_pmc_chart, pmcChart)
    }
}
