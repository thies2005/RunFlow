package com.runflow2.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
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
 * Dynamically adapts its chart aspect ratio and switches to a 3-tile KPI tall layout when stretched vertically.
 */
class FormAnalyticsWidgetProvider : BaseRunFlowWidgetProvider() {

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

        val minWidthDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280) ?: 280
        val maxWidthDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minWidthDp) ?: minWidthDp
        val minHeightDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 150) ?: 150
        val maxHeightDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minHeightDp) ?: minHeightDp
        val effW = maxOf(minWidthDp, maxWidthDp).coerceIn(180, 560)
        val effH = maxOf(minHeightDp, maxHeightDp).coerceIn(110, 480)
        val isTall = effH >= 230

        // Compute natural aspect-matched chart pixel size (zero distortion, safe under Binder cap)
        val chartAreaW = (effW - 52).coerceAtLeast(140)
        val chartAreaH = if (isTall) (effH - 180).coerceAtLeast(96) else (effH - 104).coerceAtLeast(72)
        val chartPxW = 540
        val chartPxH = ((chartPxW.toFloat() * chartAreaH) / chartAreaW).roundToInt().coerceIn(160, 300)

        val views = RemoteViews(
            context.packageName,
            if (isTall) R.layout.widget_form_analytics_tall else R.layout.widget_form_analytics,
        )
        val mode = config.formMode

        // Surfaces & base typography
        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setBgTint(views, R.id.form_content_card, palette.card)
        views.setTextColor(R.id.form_title, palette.onSurface)
        views.setTextColor(R.id.form_hero_value, palette.onSurface)
        views.setTextColor(R.id.form_secondary_metrics, palette.onSurfaceVariant)

        views.setTextViewText(R.id.form_title, mode.label)
        views.setImageViewResource(
            R.id.form_header_icon,
            when (mode) {
                FormWidgetMode.OVERALL -> R.drawable.ic_widget_insights
                FormWidgetMode.RUN -> R.drawable.ic_widget_run
                FormWidgetMode.BIKE -> R.drawable.ic_widget_bike
                FormWidgetMode.RECOVERY -> R.drawable.ic_widget_rest
            },
        )

        // Interactive 4-mode pills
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
                    rec.sleepMinutes?.let { add(WidgetChartRenderer.formatSleepShort(it)) }
                }.joinToString(" · ").ifBlank { rec.dateLabel }
            }
            views.setTextViewText(R.id.form_secondary_metrics, bio)

            val chart = WidgetChartRenderer.renderRecoverySparkline(
                context = context,
                recovery = rec,
                palette = palette,
                widthPx = chartPxW,
                heightPx = chartPxH,
            )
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
                if (formSnap.hasData) formSnap.status.label else "No data",
            )
            RunFlowWidgets.setBgTint(views, R.id.form_status_pill, RunFlowWidgets.softTintedContainer(accent, palette))
            views.setTextColor(R.id.form_status_pill, accent)

            val metricsLine = if (formSnap.hasData) {
                if (isTall) {
                    formSnap.primaryBadge ?: "CTL ${formSnap.ctl.roundToInt()} · ATL ${formSnap.atl.roundToInt()}"
                } else {
                    val base = "CTL ${formSnap.ctl.roundToInt()} · ATL ${formSnap.atl.roundToInt()}"
                    val badge = formSnap.primaryBadge
                    if (badge != null) "$base · $badge" else base
                }
            } else {
                "Log ${mode.shortLabel.lowercase()} sessions"
            }
            views.setTextViewText(R.id.form_secondary_metrics, metricsLine)

            val chart = WidgetChartRenderer.renderFormSparkline(
                context = context,
                snapshot = formSnap,
                palette = palette,
                widthPx = chartPxW,
                heightPx = chartPxH,
            )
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

        // Deep-link to exact Analytics tab on tap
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
