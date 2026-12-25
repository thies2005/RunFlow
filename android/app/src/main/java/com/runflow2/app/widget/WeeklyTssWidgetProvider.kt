package com.runflow2.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.RemoteViews
import com.runflow2.app.R
import com.runflow2.app.core.util.Format
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Weekly Training Load (TSS) home-screen widget.
 * Responsive across full-width, narrow, and tall stretches:
 * - Standard (3x2 / 4x2): Hero TSS progress ring + multi-sport breakdown (All) or 7-day bars (Run/Bike/Swim).
 * - Tall (4x3 / 4x4+): Shows BOTH the hero ring + 3-sport breakdown AND a Mon–Sun daily TSS bar chart below.
 */
class WeeklyTssWidgetProvider : BaseRunFlowWidgetProvider() {

    companion object {
        const val ACTION_SET_SPORT = "com.runflow2.app.widget.TSS_SET_SPORT"
        const val EXTRA_SPORT = "sport"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == ACTION_SET_SPORT) {
            val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            val sport = TssSportFilter.fromWire(intent.getStringExtra(EXTRA_SPORT))
            if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                WidgetPrefs.updateTssSport(context, widgetId, sport)
                val pendingResult = goAsync()
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        RunFlowWidgets.refreshSingleWidget(context, this@WeeklyTssWidgetProvider, widgetId)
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

        val minHeightDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 150) ?: 150
        val maxHeightDp = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minHeightDp) ?: minHeightDp
        val effectiveHeightDp = maxOf(minHeightDp, maxHeightDp)
        val isTall = effectiveHeightDp >= 230

        val views = RemoteViews(
            context.packageName,
            if (isTall) R.layout.widget_weekly_tss_tall else R.layout.widget_weekly_tss,
        )

        val filter = config.tssSport
        val progress = snapshot.weeklyTss.forFilter(filter)
        val accent = WidgetChartRenderer.sportAccent(filter, palette)

        // Apply resolved palette surfaces
        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setBgTint(views, R.id.tss_content_card, palette.card)
        RunFlowWidgets.setIconTint(views, R.id.tss_header_icon, accent)
        views.setTextColor(R.id.tss_title, palette.onSurface)
        views.setTextColor(R.id.tss_hero_fraction, palette.onSurface)
        views.setTextColor(R.id.tss_hero_sub, palette.onSurfaceVariant)
        views.setTextColor(R.id.tss_footer_summary, palette.onSurfaceVariant)

        // Header icon & title
        views.setImageViewResource(
            R.id.tss_header_icon,
            when (filter) {
                TssSportFilter.ALL -> R.drawable.ic_widget_bolt
                TssSportFilter.RUN -> R.drawable.ic_widget_run
                TssSportFilter.BIKE -> R.drawable.ic_widget_bike
                TssSportFilter.SWIM -> R.drawable.ic_widget_swim
            },
        )
        views.setTextViewText(
            R.id.tss_title,
            when (filter) {
                TssSportFilter.ALL -> "Weekly Load"
                TssSportFilter.RUN -> "Run Load"
                TssSportFilter.BIKE -> "Bike Load"
                TssSportFilter.SWIM -> "Swim Load"
            },
        )

        // Interactive 4-pill sport selector
        val pills = listOf(
            R.id.tss_pill_all to TssSportFilter.ALL,
            R.id.tss_pill_run to TssSportFilter.RUN,
            R.id.tss_pill_bike to TssSportFilter.BIKE,
            R.id.tss_pill_swim to TssSportFilter.SWIM,
        )
        pills.forEachIndexed { idx, (viewId, pillSport) ->
            val selected = pillSport == filter
            val pillAccent = WidgetChartRenderer.sportAccent(pillSport, palette)
            if (selected) {
                RunFlowWidgets.setBgTint(views, viewId, RunFlowWidgets.softTintedContainer(pillAccent, palette))
                views.setTextColor(viewId, pillAccent)
            } else {
                RunFlowWidgets.setBgTint(views, viewId, palette.cardElevated)
                views.setTextColor(viewId, palette.onSurfaceVariant)
            }
            val clickIntent = Intent(context, WeeklyTssWidgetProvider::class.java).apply {
                action = ACTION_SET_SPORT
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                putExtra(EXTRA_SPORT, pillSport.wire)
            }
            val pi = PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + idx + 100,
                clickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(viewId, pi)
        }

        // Left hero circular gauge (compact pixel size keeps Binder parcel well below 1MB)
        val ringCenter = if (progress.plannedTss > 0.0) {
            "${progress.percentInt}%"
        } else if (progress.actualTss > 0.0) {
            "${progress.actualTss.roundToInt()}"
        } else {
            "0"
        }
        val ringSub = if (progress.plannedTss > 0.0) snapshot.loadMetric else "${snapshot.loadMetric} done"
        val ringProgress = if (progress.plannedTss > 0.0) progress.progressFraction else if (progress.actualTss > 0.0) 1f else 0f

        val ringBmp = WidgetChartRenderer.renderProgressRing(
            context = context,
            progress = ringProgress,
            centerTop = ringCenter,
            centerBottom = ringSub,
            accentColor = accent,
            palette = palette,
            sizePx = 176,
        )
        views.setImageViewBitmap(R.id.tss_ring_image, ringBmp)

        val actualStr = progress.actualTss.roundToInt().toString()
        val plannedStr = if (progress.plannedTss > 0.0) progress.plannedTss.roundToInt().toString() else "—"
        views.setTextViewText(R.id.tss_hero_fraction, "$actualStr / $plannedStr")
        views.setTextViewText(
            R.id.tss_hero_sub,
            when {
                progress.plannedTss <= 0.0 -> "${snapshot.loadMetric} logged"
                progress.isEstimatedPlan -> "est. ${snapshot.loadMetric}"
                else -> "planned ${snapshot.loadMetric}"
            },
        )

        // Right panel: Combined shows Run/Bike/Swim bars; individual sport shows Mon-Sun daily bars
        // In tall mode, upper panel always shows 3-sport breakdown (when All) or sport bars,
        // and lower panel shows the Mon–Sun daily TSS bar chart!
        val rightBmp = if (filter == TssSportFilter.ALL || isTall) {
            WidgetChartRenderer.renderMultiSportBreakdown(
                context = context,
                weeklyTss = snapshot.weeklyTss,
                unit = snapshot.unit,
                palette = palette,
                widthPx = 440,
                heightPx = 184,
            )
        } else {
            WidgetChartRenderer.renderDailyLoadBars(
                context = context,
                days = snapshot.weeklyTss.dailyForFilter(filter),
                accentColor = accent,
                palette = palette,
                widthPx = 440,
                heightPx = 196,
            )
        }
        views.setImageViewBitmap(R.id.tss_breakdown_image, rightBmp)

        // Footer summary line
        val distText = if (progress.actualDistanceKm > 0.0) {
            if (filter == TssSportFilter.SWIM && progress.actualDistanceKm < 10.0) {
                "${(progress.actualDistanceKm * 1000).roundToInt()} m"
            } else {
                Format.distance(progress.actualDistanceKm, snapshot.unit, 1)
            }
        } else null
        val sessionsText = if (progress.plannedSessions > 0) {
            "${progress.completedSessions}/${progress.plannedSessions} workouts"
        } else {
            "${progress.completedSessions} logged"
        }
        val footer = listOfNotNull(sessionsText, distText).joinToString(" · ")
        views.setTextViewText(R.id.tss_footer_summary, footer)

        // Tap card to open Dashboard / Analytics
        val tapDest = when (filter) {
            TssSportFilter.ALL -> RunFlowWidgets.DEST_DASHBOARD to null
            TssSportFilter.RUN -> RunFlowWidgets.DEST_ANALYTICS to "volume"
            TssSportFilter.BIKE -> RunFlowWidgets.DEST_ANALYTICS to "cycling"
            TssSportFilter.SWIM -> RunFlowWidgets.DEST_DASHBOARD to null
        }
        val tapPi = RunFlowWidgets.openAppPendingIntent(
            context = context,
            requestCode = appWidgetId * 10 + 1,
            destination = tapDest.first,
            analyticsSection = tapDest.second,
        )
        views.setOnClickPendingIntent(R.id.tss_content_card, tapPi)

        if (isTall) {
            RunFlowWidgets.setBgTint(views, R.id.tss_daily_card, palette.card)
            views.setTextColor(R.id.tss_daily_label, palette.onSurfaceVariant)
            views.setTextViewText(
                R.id.tss_daily_label,
                "Daily ${filter.shortLabel} ${snapshot.loadMetric} · Mon–Sun",
            )
            val dailyBmp = WidgetChartRenderer.renderDailyLoadBars(
                context = context,
                days = snapshot.weeklyTss.dailyForFilter(filter),
                accentColor = accent,
                palette = palette,
                widthPx = 480,
                heightPx = 176,
            )
            views.setImageViewBitmap(R.id.tss_daily_chart_image, dailyBmp)
            views.setOnClickPendingIntent(R.id.tss_daily_card, tapPi)
        }

        return views
    }
}
