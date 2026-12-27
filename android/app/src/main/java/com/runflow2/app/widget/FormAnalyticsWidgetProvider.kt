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
 * Analytic Form & Readiness widget.
 * Configurable (and tappable right on the home screen) between:
 * Overall Form, Run Form, Bike Form, and Recovery Form.
 * Responsive across 2×2 compact square, 4×2 wide, and 4×3+ tall stretches.
 */
class FormAnalyticsWidgetProvider : BaseRunFlowWidgetProvider() {

    private enum class Variant { COMPACT_2X2, STANDARD_4X2, TALL }

    companion object {
        const val ACTION_SET_MODE = "com.runflow2.app.widget.FORM_SET_MODE"
        const val EXTRA_MODE = "mode"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_SET_MODE) {
            val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            val mode = FormWidgetMode.fromWire(intent.getStringExtra(EXTRA_MODE))
            if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                WidgetPrefs.updateFormMode(context, widgetId, mode)
                val pendingResult = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        RunFlowWidgets.refreshSingleWidget(context, this@FormAnalyticsWidgetProvider, widgetId)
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
        val mode = config.formMode

        // Compact shared sparkline bitmaps keep total RemoteViews(map) parcel well under 1 MB.
        val compactChart = renderChart(context, snapshot, mode, palette, widthPx = 220, heightPx = 104)
        val wideChart = renderChart(context, snapshot, mode, palette, widthPx = 360, heightPx = 152)

        val compact = buildVariant(context, appWidgetId, snapshot, mode, palette, compactChart, Variant.COMPACT_2X2)
        val standard = buildVariant(context, appWidgetId, snapshot, mode, palette, wideChart, Variant.STANDARD_4X2)
        val tall = buildVariant(context, appWidgetId, snapshot, mode, palette, wideChart, Variant.TALL)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews(
                mapOf(
                    SizeF(110f, 110f) to compact,
                    SizeF(205f, 110f) to standard,
                    SizeF(205f, 225f) to tall,
                ),
            )
        } else {
            val minW = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280) ?: 280
            val minH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 150) ?: 150
            val maxH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minH) ?: minH
            when {
                minW < 200 -> compact
                maxOf(minH, maxH) >= 225 -> tall
                else -> standard
            }
        }
    }

    private fun renderChart(
        context: Context,
        snapshot: WidgetSnapshot,
        mode: FormWidgetMode,
        palette: WidgetPalette,
        widthPx: Int,
        heightPx: Int,
    ): Bitmap = if (mode == FormWidgetMode.RECOVERY) {
        WidgetChartRenderer.renderRecoverySparkline(
            context = context,
            recovery = snapshot.form.recovery,
            palette = palette,
            widthPx = widthPx,
            heightPx = heightPx,
        )
    } else {
        val formSnap = when (mode) {
            FormWidgetMode.OVERALL -> snapshot.form.overall
            FormWidgetMode.RUN -> snapshot.form.run
            FormWidgetMode.BIKE -> snapshot.form.bike
            FormWidgetMode.RECOVERY -> snapshot.form.overall
        }
        WidgetChartRenderer.renderFormSparkline(
            context = context,
            snapshot = formSnap,
            palette = palette,
            widthPx = widthPx,
            heightPx = heightPx,
        )
    }

    private fun buildVariant(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        mode: FormWidgetMode,
        palette: WidgetPalette,
        chart: Bitmap,
        variant: Variant,
    ): RemoteViews {
        val layoutRes = when (variant) {
            Variant.COMPACT_2X2 -> R.layout.widget_form_analytics_compact
            Variant.STANDARD_4X2 -> R.layout.widget_form_analytics
            Variant.TALL -> R.layout.widget_form_analytics_tall
        }
        val views = RemoteViews(context.packageName, layoutRes)
        val isCompact = variant == Variant.COMPACT_2X2
        val isTall = variant == Variant.TALL

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setBgTint(views, R.id.form_content_card, palette.card)
        views.setTextColor(R.id.form_title, palette.onSurface)
        views.setTextColor(R.id.form_hero_value, palette.onSurface)
        views.setTextColor(R.id.form_secondary_metrics, palette.onSurfaceVariant)

        views.setTextViewText(R.id.form_title, if (isCompact) "Form" else mode.label)
        views.setImageViewResource(
            R.id.form_header_icon,
            when (mode) {
                FormWidgetMode.OVERALL -> R.drawable.ic_widget_insights
                FormWidgetMode.RUN -> R.drawable.ic_widget_run
                FormWidgetMode.BIKE -> R.drawable.ic_widget_bike
                FormWidgetMode.RECOVERY -> R.drawable.ic_widget_rest
            },
        )

        if (isCompact) {
            val shortPill = when (mode) {
                FormWidgetMode.OVERALL -> "All"
                FormWidgetMode.RUN -> "Run"
                FormWidgetMode.BIKE -> "Bike"
                FormWidgetMode.RECOVERY -> "Rec"
            }
            views.setTextViewText(R.id.form_cycle_pill, shortPill)
            RunFlowWidgets.setBgTint(views, R.id.form_cycle_pill, palette.primaryContainer)
            views.setTextColor(R.id.form_cycle_pill, palette.onPrimaryContainer)
            val cycleIntent = Intent(context, FormAnalyticsWidgetProvider::class.java).apply {
                action = ACTION_SET_MODE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                putExtra(EXTRA_MODE, mode.next().wire)
            }
            views.setOnClickPendingIntent(
                R.id.form_cycle_pill,
                PendingIntent.getBroadcast(
                    context,
                    appWidgetId * 10 + 209,
                    cycleIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        } else {
            val pills = listOf(
                R.id.form_pill_overall to FormWidgetMode.OVERALL,
                R.id.form_pill_run to FormWidgetMode.RUN,
                R.id.form_pill_bike to FormWidgetMode.BIKE,
                R.id.form_pill_recovery to FormWidgetMode.RECOVERY,
            )
            pills.forEachIndexed { idx, (viewId, pillMode) ->
                val selected = pillMode == mode
                if (selected) {
                    RunFlowWidgets.setBgTint(views, viewId, palette.primaryContainer)
                    views.setTextColor(viewId, palette.onPrimaryContainer)
                } else {
                    RunFlowWidgets.setBgTint(views, viewId, palette.cardElevated)
                    views.setTextColor(viewId, palette.onSurfaceVariant)
                }
                val clickIntent = Intent(context, FormAnalyticsWidgetProvider::class.java).apply {
                    action = ACTION_SET_MODE
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                    putExtra(EXTRA_MODE, pillMode.wire)
                }
                val pi = PendingIntent.getBroadcast(
                    context,
                    appWidgetId * 10 + idx + 200,
                    clickIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                views.setOnClickPendingIntent(viewId, pi)
            }
        }

        if (mode == FormWidgetMode.RECOVERY) {
            val rec = snapshot.form.recovery
            val accent = WidgetChartRenderer.readinessStateColor(rec.state, palette)
            RunFlowWidgets.setIconTint(views, R.id.form_header_icon, accent)

            views.setTextViewText(
                R.id.form_hero_value,
                rec.score?.roundToInt()?.toString() ?: "—",
            )
            views.setTextViewText(R.id.form_status_pill, rec.stateLabel)
            RunFlowWidgets.setBgTint(views, R.id.form_status_pill, RunFlowWidgets.softTintedContainer(accent, palette))
            views.setTextColor(R.id.form_status_pill, accent)

            val bio = if (isTall) {
                rec.dateLabel
            } else {
                buildList {
                    rec.rhrBpm?.let { add("RHR $it") }
                    rec.hrvMs?.let { add("HRV ${it.roundToInt()}ms") }
                    if (!isCompact) rec.sleepMinutes?.let { add(WidgetChartRenderer.formatSleepShort(it)) }
                }.joinToString(" · ").ifBlank { rec.dateLabel }
            }
            views.setTextViewText(R.id.form_secondary_metrics, bio)
            views.setImageViewBitmap(R.id.form_chart_image, chart)

            if (isTall) {
                bindTallTiles(
                    views = views,
                    palette = palette,
                    t1 = "Resting HR" to (rec.rhrBpm?.let { "$it bpm" } ?: "—"),
                    t2 = "HRV" to (rec.hrvMs?.let { "${it.roundToInt()} ms" } ?: "—"),
                    t3 = "Sleep" to WidgetChartRenderer.formatSleepShort(rec.sleepMinutes),
                )
            }
        } else {
            val formSnap = when (mode) {
                FormWidgetMode.OVERALL -> snapshot.form.overall
                FormWidgetMode.RUN -> snapshot.form.run
                FormWidgetMode.BIKE -> snapshot.form.bike
                FormWidgetMode.RECOVERY -> snapshot.form.overall
            }
            val accent = WidgetChartRenderer.tsbStatusColor(formSnap.status, palette)
            RunFlowWidgets.setIconTint(views, R.id.form_header_icon, accent)

            views.setTextViewText(
                R.id.form_hero_value,
                if (formSnap.hasData) WidgetChartRenderer.formatSignedInt(formSnap.tsb) else "—",
            )
            views.setTextViewText(
                R.id.form_status_pill,
                if (formSnap.hasData) {
                    if (isCompact) WidgetChartRenderer.compactTsbStatusLabel(formSnap.status) else formSnap.status.label
                } else {
                    "No data"
                },
            )
            RunFlowWidgets.setBgTint(views, R.id.form_status_pill, RunFlowWidgets.softTintedContainer(accent, palette))
            views.setTextColor(R.id.form_status_pill, accent)

            val metricsLine = if (formSnap.hasData) {
                val base = "CTL ${formSnap.ctl.roundToInt()} · ATL ${formSnap.atl.roundToInt()}"
                when {
                    isTall -> formSnap.primaryBadge ?: base
                    isCompact -> base
                    else -> formSnap.primaryBadge?.let { "$base · $it" } ?: base
                }
            } else {
                "Log ${mode.shortLabel.lowercase()} sessions"
            }
            views.setTextViewText(R.id.form_secondary_metrics, metricsLine)
            views.setImageViewBitmap(R.id.form_chart_image, chart)

            if (isTall) {
                bindTallTiles(
                    views = views,
                    palette = palette,
                    t1 = "Fitness (CTL)" to if (formSnap.hasData) formSnap.ctl.roundToInt().toString() else "—",
                    t2 = "Fatigue (ATL)" to if (formSnap.hasData) formSnap.atl.roundToInt().toString() else "—",
                    t3 = "7d Ramp" to if (formSnap.hasData) WidgetChartRenderer.formatRampRate(formSnap.rampRate7d) else "—",
                )
            }
        }

        views.setOnClickPendingIntent(
            R.id.form_content_card,
            RunFlowWidgets.openAppPendingIntent(
                context = context,
                requestCode = appWidgetId * 10 + 2,
                destination = RunFlowWidgets.DEST_ANALYTICS,
                analyticsSection = mode.analyticsSection,
            ),
        )
        return views
    }

    private fun bindTallTiles(
        views: RemoteViews,
        palette: WidgetPalette,
        t1: Pair<String, String>,
        t2: Pair<String, String>,
        t3: Pair<String, String>,
    ) {
        val ids = listOf(
            Triple(R.id.form_tile_1, R.id.form_tile_1_label, R.id.form_tile_1_val) to t1,
            Triple(R.id.form_tile_2, R.id.form_tile_2_label, R.id.form_tile_2_val) to t2,
            Triple(R.id.form_tile_3, R.id.form_tile_3_label, R.id.form_tile_3_val) to t3,
        )
        for ((res, data) in ids) {
            RunFlowWidgets.setBgTint(views, res.first, palette.card)
            views.setTextViewText(res.second, data.first)
            views.setTextColor(res.second, palette.onSurfaceVariant)
            views.setTextViewText(res.third, data.second)
            views.setTextColor(res.third, palette.onSurface)
        }
    }
}
