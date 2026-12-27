package com.runflow2.app.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.runflow2.app.R
import kotlin.math.roundToInt

/**
 * Glanceable Today's Workout & One-Tap Quick Start home-screen widget.
 * Truly responsive across square (2×2), short (4×1), standard (4×2), and tall (4×3+) stretches!
 */
class TodayWorkoutWidgetProvider : BaseRunFlowWidgetProvider() {

    private enum class SizeMode { SQUARE, COMPACT, STANDARD, TALL }

    override fun buildRemoteViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        options: Bundle?,
    ): RemoteViews {
        val config = WidgetPrefs.load(context, appWidgetId)
        val palette = WidgetTheme.resolve(context, config.colorStyle, snapshot.settings)

        val square = buildVariant(context, appWidgetId, snapshot, palette, SizeMode.SQUARE)
        val compact = buildVariant(context, appWidgetId, snapshot, palette, SizeMode.COMPACT)
        val standard = buildVariant(context, appWidgetId, snapshot, palette, SizeMode.STANDARD)
        val tall = buildVariant(context, appWidgetId, snapshot, palette, SizeMode.TALL)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews(
                mapOf(
                    SizeF(110f, 110f) to square,
                    SizeF(205f, 70f) to compact,
                    SizeF(205f, 130f) to standard,
                    SizeF(205f, 220f) to tall,
                ),
            )
        } else {
            val minW = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280) ?: 280
            val minH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 140) ?: 140
            when {
                minW < 200 && minH >= 110 -> square
                minH < 120 -> compact
                minH >= 220 -> tall
                else -> standard
            }
        }
    }

    private fun buildVariant(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        palette: WidgetPalette,
        mode: SizeMode,
    ): RemoteViews {
        val layoutRes = when (mode) {
            SizeMode.SQUARE -> R.layout.widget_today_workout_square
            SizeMode.COMPACT -> R.layout.widget_today_workout_compact
            SizeMode.STANDARD -> R.layout.widget_today_workout
            SizeMode.TALL -> R.layout.widget_today_workout_tall
        }
        val views = RemoteViews(context.packageName, layoutRes)
        val hasFullHeader = mode == SizeMode.STANDARD || mode == SizeMode.TALL

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        if (mode != SizeMode.COMPACT) {
            RunFlowWidgets.setBgTint(views, R.id.today_card, palette.card)
        }
        if (hasFullHeader) {
            RunFlowWidgets.setBgTint(views, R.id.today_tss_pill, palette.cardElevated)
            views.setTextColor(R.id.today_plan_name, palette.onSurfaceVariant)
            views.setTextColor(R.id.today_tss_pill, palette.onSurfaceVariant)
            views.setTextColor(R.id.today_workout_desc, palette.onSurfaceVariant)
        }
        views.setTextColor(R.id.today_workout_title, palette.onSurface)

        val agenda = snapshot.agenda
        val spotlight = agenda.todaySpotlight

        if (hasFullHeader) {
            views.setTextViewText(R.id.today_plan_name, agenda.goalName ?: "RunFlow")
        }

        if (spotlight == null) {
            if (mode != SizeMode.COMPACT) {
                views.setTextViewText(R.id.today_day_pill, "READY")
                RunFlowWidgets.setBgTint(views, R.id.today_day_pill, palette.primaryContainer)
                views.setTextColor(R.id.today_day_pill, palette.onPrimaryContainer)
            }
            if (hasFullHeader) {
                views.setViewVisibility(R.id.today_tss_pill, View.GONE)
                views.setTextViewText(R.id.today_workout_desc, "Tap Start to record a run, ride, or swim")
            }

            views.setImageViewResource(R.id.today_sport_icon, R.drawable.ic_widget_run)
            RunFlowWidgets.setBgTint(views, R.id.today_sport_icon, palette.primaryContainer)
            RunFlowWidgets.setIconTint(views, R.id.today_sport_icon, palette.onPrimaryContainer)

            views.setTextViewText(R.id.today_workout_title, "Free Session")
            views.setTextViewText(R.id.today_workout_metrics, "No planned workout today")
            views.setTextColor(R.id.today_workout_metrics, palette.primary)

            RunFlowWidgets.setBgTint(views, R.id.today_start_btn, palette.primary)
            views.setImageViewResource(R.id.today_start_icon, R.drawable.ic_widget_play)
            RunFlowWidgets.setIconTint(views, R.id.today_start_icon, palette.onPrimary)
            views.setTextViewText(R.id.today_start_label, "Start")
            views.setTextColor(R.id.today_start_label, palette.onPrimary)
            views.setViewVisibility(R.id.today_start_btn, View.VISIBLE)

            if (mode == SizeMode.TALL) {
                views.setViewVisibility(R.id.today_next_card, View.GONE)
            }

            views.setOnClickPendingIntent(
                R.id.today_start_btn,
                RunFlowWidgets.openAppPendingIntent(context, appWidgetId * 10 + 31, RunFlowWidgets.DEST_RECORD),
            )
            views.setOnClickPendingIntent(
                R.id.today_card,
                RunFlowWidgets.openAppPendingIntent(context, appWidgetId * 10 + 32, RunFlowWidgets.DEST_PLAN),
            )
            return views
        }

        val accent = RunFlowWidgets.workoutAccent(spotlight.workoutType, spotlight.sport, palette)
        val badgeAccent = if (spotlight.isCompleted) palette.statusFresh else accent

        if (mode != SizeMode.COMPACT) {
            val badgeText = when {
                spotlight.isToday && spotlight.isCompleted -> "DONE TODAY"
                spotlight.isToday && spotlight.isRest -> "REST DAY"
                spotlight.isToday -> "TODAY"
                else -> spotlight.relativeDay.uppercase()
            }
            views.setTextViewText(R.id.today_day_pill, badgeText)
            RunFlowWidgets.setBgTint(views, R.id.today_day_pill, RunFlowWidgets.softTintedContainer(badgeAccent, palette))
            views.setTextColor(R.id.today_day_pill, badgeAccent)
        }

        if (hasFullHeader) {
            if (spotlight.plannedTss != null && spotlight.plannedTss > 0.0) {
                views.setViewVisibility(R.id.today_tss_pill, View.VISIBLE)
                views.setTextViewText(R.id.today_tss_pill, "${spotlight.plannedTss.roundToInt()} TSS")
            } else {
                views.setViewVisibility(R.id.today_tss_pill, View.GONE)
            }

            val secondaryLine = when {
                spotlight.isCompleted && agenda.nextAfterToday != null ->
                    "Next: ${agenda.nextAfterToday.relativeDay} · ${agenda.nextAfterToday.title}"
                spotlight.description.isNotBlank() ->
                    spotlight.description.replace('\n', ' ').trim()
                else -> "${agenda.weekCompletedCount}/${agenda.weekTotalCount} workouts this week"
            }
            views.setTextViewText(R.id.today_workout_desc, secondaryLine)
        }

        views.setImageViewResource(
            R.id.today_sport_icon,
            if (spotlight.isCompleted) R.drawable.ic_widget_check else RunFlowWidgets.sportIconRes(spotlight.sport, spotlight.workoutType),
        )
        RunFlowWidgets.setBgTint(views, R.id.today_sport_icon, RunFlowWidgets.softTintedContainer(badgeAccent, palette))
        RunFlowWidgets.setIconTint(views, R.id.today_sport_icon, badgeAccent)

        views.setTextViewText(R.id.today_workout_title, spotlight.title)
        val cleanMetrics = if (mode != SizeMode.COMPACT && spotlight.plannedTss != null && spotlight.plannedTss > 0.0) {
            spotlight.metricsLine.replace(Regex("""\s*·\s*\d+\s*TSS$"""), "")
        } else {
            spotlight.metricsLine
        }
        views.setTextViewText(R.id.today_workout_metrics, cleanMetrics)
        views.setTextColor(R.id.today_workout_metrics, badgeAccent)

        if (spotlight.isRest) {
            views.setViewVisibility(R.id.today_start_btn, View.GONE)
        } else if (spotlight.isCompleted) {
            views.setViewVisibility(R.id.today_start_btn, View.VISIBLE)
            RunFlowWidgets.setBgTint(views, R.id.today_start_btn, RunFlowWidgets.softTintedContainer(palette.statusFresh, palette))
            views.setImageViewResource(R.id.today_start_icon, R.drawable.ic_widget_check)
            RunFlowWidgets.setIconTint(views, R.id.today_start_icon, palette.statusFresh)
            views.setTextViewText(R.id.today_start_label, "Done")
            views.setTextColor(R.id.today_start_label, palette.statusFresh)
            views.setOnClickPendingIntent(
                R.id.today_start_btn,
                RunFlowWidgets.openAppPendingIntent(context, appWidgetId * 10 + 31, RunFlowWidgets.DEST_PLAN),
            )
        } else {
            views.setViewVisibility(R.id.today_start_btn, View.VISIBLE)
            RunFlowWidgets.setBgTint(views, R.id.today_start_btn, palette.primary)
            views.setImageViewResource(R.id.today_start_icon, R.drawable.ic_widget_play)
            RunFlowWidgets.setIconTint(views, R.id.today_start_icon, palette.onPrimary)
            views.setTextViewText(R.id.today_start_label, "Start")
            views.setTextColor(R.id.today_start_label, palette.onPrimary)
            views.setOnClickPendingIntent(
                R.id.today_start_btn,
                RunFlowWidgets.openAppPendingIntent(
                    context,
                    appWidgetId * 10 + 31,
                    RunFlowWidgets.DEST_RECORD,
                    workoutId = spotlight.id,
                ),
            )
        }

        val openPlanPi = RunFlowWidgets.openAppPendingIntent(
            context,
            appWidgetId * 10 + 32,
            RunFlowWidgets.DEST_PLAN,
        )
        views.setOnClickPendingIntent(R.id.today_card, openPlanPi)

        if (mode == SizeMode.TALL) {
            val next = agenda.nextAfterToday
            if (next != null) {
                views.setViewVisibility(R.id.today_next_card, View.VISIBLE)
                RunFlowWidgets.setBgTint(views, R.id.today_next_card, palette.card)
                RunFlowWidgets.setBgTint(views, R.id.today_next_badge, palette.cardElevated)
                views.setTextColor(R.id.today_next_badge, palette.onSurfaceVariant)
                views.setTextViewText(R.id.today_next_badge, next.relativeDay.uppercase())
                val compactNextMetrics = next.metricsLine.split(" · ").take(2).joinToString(" · ")
                views.setTextViewText(R.id.today_next_text, "${next.title} · $compactNextMetrics")
                views.setTextColor(R.id.today_next_text, palette.onSurface)
                views.setOnClickPendingIntent(R.id.today_next_card, openPlanPi)
            } else {
                views.setViewVisibility(R.id.today_next_card, View.GONE)
            }
        }

        return views
    }
}
