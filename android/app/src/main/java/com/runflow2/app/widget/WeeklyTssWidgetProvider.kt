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
import com.runflow2.app.core.util.Format
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Weekly Training Load (TSS) home-screen widget.
 * Responsive across 2×2 compact square, 4×2 standard wide, and 4×3+ tall stretches:
 * - Compact (2×2): Hero TSS progress ring + tap-to-cycle sport pill + actual/planned summary card.
 * - Standard (3×2 / 4×2): Hero TSS progress ring + multi-sport breakdown (All) or 7-day bars (Run/Bike/Swim).
 * - Tall (4×3 / 4×4+): Shows BOTH the hero ring + 3-sport breakdown AND a Mon–Sun daily TSS bar chart below.
 */
class WeeklyTssWidgetProvider : BaseRunFlowWidgetProvider() {

    private enum class Variant { COMPACT_2X2, STANDARD_4X2, TALL }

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
        val filter = config.tssSport
        val progress = snapshot.weeklyTss.forFilter(filter)
        val accent = WidgetChartRenderer.sportAccent(filter, palette)

        val ringCenter = if (progress.plannedTss > 0.0) {
            "${progress.percentInt}%"
        } else if (progress.actualTss > 0.0) {
            "${progress.actualTss.roundToInt()}"
        } else {
            "0"
        }
        val ringSub = if (progress.plannedTss > 0.0) snapshot.loadMetric else "${snapshot.loadMetric} done"
        val ringProgress = if (progress.plannedTss > 0.0) progress.progressFraction else if (progress.actualTss > 0.0) 1f else 0f

        // Compact shared bitmaps keep total RemoteViews(map) parcel well under 1 MB Binder cap.
        val ringBmp = WidgetChartRenderer.renderProgressRing(
            context = context,
            progress = ringProgress,
            centerTop = ringCenter,
            centerBottom = ringSub,
            accentColor = accent,
            palette = palette,
            sizePx = 136,
        )
        val multiSportBmp = WidgetChartRenderer.renderMultiSportBreakdown(
            context = context,
            weeklyTss = snapshot.weeklyTss,
            unit = snapshot.unit,
            palette = palette,
            widthPx = 300,
            heightPx = 128,
        )
        val dailyBmp = WidgetChartRenderer.renderDailyLoadBars(
            context = context,
            days = snapshot.weeklyTss.dailyForFilter(filter),
            accentColor = accent,
            palette = palette,
            widthPx = 310,
            heightPx = 124,
        )

        val compact = buildVariant(context, appWidgetId, snapshot, palette, filter, progress, accent, ringBmp, multiSportBmp, dailyBmp, Variant.COMPACT_2X2)
        val standard = buildVariant(context, appWidgetId, snapshot, palette, filter, progress, accent, ringBmp, multiSportBmp, dailyBmp, Variant.STANDARD_4X2)
        val tall = buildVariant(context, appWidgetId, snapshot, palette, filter, progress, accent, ringBmp, multiSportBmp, dailyBmp, Variant.TALL)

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

    private fun buildVariant(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        palette: WidgetPalette,
        filter: TssSportFilter,
        progress: SportLoadProgress,
        accent: Int,
        ringBmp: Bitmap,
        multiSportBmp: Bitmap,
        dailyBmp: Bitmap,
        variant: Variant,
    ): RemoteViews {
        val layoutRes = when (variant) {
            Variant.COMPACT_2X2 -> R.layout.widget_weekly_tss_compact
            Variant.STANDARD_4X2 -> R.layout.widget_weekly_tss
            Variant.TALL -> R.layout.widget_weekly_tss_tall
        }
        val views = RemoteViews(context.packageName, layoutRes)

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setBgTint(views, R.id.tss_content_card, palette.card)
        RunFlowWidgets.setIconTint(views, R.id.tss_header_icon, accent)
        views.setTextColor(R.id.tss_title, palette.onSurface)
        views.setTextColor(R.id.tss_hero_fraction, palette.onSurface)
        views.setTextColor(R.id.tss_footer_summary, palette.onSurfaceVariant)

        views.setImageViewResource(
            R.id.tss_header_icon,
            when (filter) {
                TssSportFilter.ALL -> R.drawable.ic_widget_bolt
                TssSportFilter.RUN -> R.drawable.ic_widget_run
                TssSportFilter.BIKE -> R.drawable.ic_widget_bike
                TssSportFilter.SWIM -> R.drawable.ic_widget_swim
            },
        )

        val actualStr = progress.actualTss.roundToInt().toString()
        val plannedStr = if (progress.plannedTss > 0.0) progress.plannedTss.roundToInt().toString() else "—"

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

        views.setImageViewBitmap(R.id.tss_ring_image, ringBmp)

        if (variant == Variant.COMPACT_2X2) {
            views.setTextViewText(R.id.tss_title, "Weekly")
            views.setTextViewText(R.id.tss_cycle_pill, filter.shortLabel)
            RunFlowWidgets.setBgTint(views, R.id.tss_cycle_pill, RunFlowWidgets.softTintedContainer(accent, palette))
            views.setTextColor(R.id.tss_cycle_pill, accent)
            val cycleIntent = Intent(context, WeeklyTssWidgetProvider::class.java).apply {
                action = ACTION_SET_SPORT
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                putExtra(EXTRA_SPORT, filter.next().wire)
            }
            views.setOnClickPendingIntent(
                R.id.tss_cycle_pill,
                PendingIntent.getBroadcast(
                    context,
                    appWidgetId * 10 + 109,
                    cycleIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
            views.setTextViewText(R.id.tss_hero_fraction, "$actualStr / $plannedStr ${snapshot.loadMetric}")
            views.setTextViewText(R.id.tss_footer_summary, sessionsText)
            views.setOnClickPendingIntent(R.id.tss_content_card, tapPi)
            views.setOnClickPendingIntent(R.id.tss_ring_image, tapPi)
            return views
        }

        views.setTextViewText(
            R.id.tss_title,
            when (filter) {
                TssSportFilter.ALL -> "Weekly Load"
                TssSportFilter.RUN -> "Run Load"
                TssSportFilter.BIKE -> "Bike Load"
                TssSportFilter.SWIM -> "Swim Load"
            },
        )
        views.setTextColor(R.id.tss_hero_sub, palette.onSurfaceVariant)
        views.setTextViewText(R.id.tss_hero_fraction, "$actualStr / $plannedStr")
        views.setTextViewText(
            R.id.tss_hero_sub,
            when {
                progress.plannedTss <= 0.0 -> "${snapshot.loadMetric} logged"
                progress.isEstimatedPlan -> "est. ${snapshot.loadMetric}"
                else -> "planned ${snapshot.loadMetric}"
            },
        )
        views.setTextViewText(R.id.tss_footer_summary, footer)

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

        val rightBmp = if (filter == TssSportFilter.ALL || variant == Variant.TALL) multiSportBmp else dailyBmp
        views.setImageViewBitmap(R.id.tss_breakdown_image, rightBmp)
        views.setOnClickPendingIntent(R.id.tss_content_card, tapPi)

        if (variant == Variant.TALL) {
            RunFlowWidgets.setBgTint(views, R.id.tss_daily_card, palette.card)
            views.setTextColor(R.id.tss_daily_label, palette.onSurfaceVariant)
            views.setTextViewText(
                R.id.tss_daily_label,
                "Daily ${filter.shortLabel} ${snapshot.loadMetric} · Mon–Sun",
            )
            views.setImageViewBitmap(R.id.tss_daily_chart_image, dailyBmp)
            views.setOnClickPendingIntent(R.id.tss_daily_card, tapPi)
        }

        return views
    }
}
