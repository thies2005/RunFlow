package com.runflow2.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import com.runflow2.app.R
import kotlinx.coroutines.runBlocking

/**
 * Planned Workouts Agenda home-screen widget.
 * Responsive across 2×2 compact spotlight+next-up and full-size scrollable agenda.
 */
class PlannedWorkoutsWidgetProvider : BaseRunFlowWidgetProvider() {

    override fun buildRemoteViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        options: Bundle?,
    ): RemoteViews {
        val config = WidgetPrefs.load(context, appWidgetId)
        val palette = WidgetTheme.resolve(context, config.colorStyle, snapshot.settings)

        val compact = buildCompactViews(context, appWidgetId, snapshot, config, palette)
        val full = buildFullViews(context, appWidgetId, snapshot, config, palette)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews(
                mapOf(
                    SizeF(110f, 110f) to compact,
                    SizeF(200f, 170f) to full,
                ),
            )
        } else {
            val minW = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 280) ?: 280
            val minH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 220) ?: 220
            if (minW < 200 || minH < 170) compact else full
        }
    }

    private fun buildCompactViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        config: WidgetConfig,
        palette: WidgetPalette,
    ): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_planned_workouts_compact)
        val agenda = snapshot.agenda
        val filteredItems = filterAgendaItems(agenda.items, config)
        val spotlight = filteredItems.firstOrNull { it.isToday && !it.isRest }
            ?: filteredItems.firstOrNull { !it.isRest && !it.isCompleted }
            ?: agenda.todaySpotlight
        val nextItem = if (spotlight != null) {
            filteredItems.firstOrNull { it.id != spotlight.id && !it.isRest }
        } else null

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setIconTint(views, R.id.agenda_header_icon, palette.primary)
        views.setTextColor(R.id.agenda_title, palette.onSurface)
        views.setTextViewText(R.id.agenda_title, agenda.goalName ?: "Planned")

        if (agenda.daysToRace != null) {
            views.setViewVisibility(R.id.agenda_countdown_pill, View.VISIBLE)
            RunFlowWidgets.setBgTint(views, R.id.agenda_countdown_pill, palette.primaryContainer)
            views.setTextColor(R.id.agenda_countdown_pill, palette.onPrimaryContainer)
            views.setTextViewText(R.id.agenda_countdown_pill, "${agenda.daysToRace}d")
        } else {
            views.setViewVisibility(R.id.agenda_countdown_pill, View.GONE)
        }

        val openPlanPi = RunFlowWidgets.openAppPendingIntent(
            context = context,
            requestCode = appWidgetId * 10 + 302,
            destination = RunFlowWidgets.DEST_PLAN,
        )

        if (spotlight != null) {
            val accent = RunFlowWidgets.workoutAccent(spotlight.workoutType, spotlight.sport, palette)
            RunFlowWidgets.setBgTint(views, R.id.agenda_spotlight_card, RunFlowWidgets.softTintedContainer(accent, palette))
            val badge = when {
                spotlight.isToday && spotlight.isCompleted -> "DONE TODAY"
                spotlight.isToday -> "TODAY"
                else -> spotlight.relativeDay.uppercase()
            }
            views.setTextViewText(R.id.agenda_spotlight_badge, badge)
            views.setTextColor(R.id.agenda_spotlight_badge, accent)
            views.setTextViewText(R.id.agenda_spotlight_title, spotlight.title)
            views.setTextColor(R.id.agenda_spotlight_title, palette.onSurface)
            views.setTextViewText(R.id.agenda_spotlight_metrics, spotlight.metricsLine)
            views.setTextColor(R.id.agenda_spotlight_metrics, palette.onSurfaceVariant)
        } else {
            RunFlowWidgets.setBgTint(views, R.id.agenda_spotlight_card, palette.card)
            views.setTextViewText(R.id.agenda_spotlight_badge, "AGENDA")
            views.setTextColor(R.id.agenda_spotlight_badge, palette.primary)
            views.setTextViewText(R.id.agenda_spotlight_title, "No sessions")
            views.setTextColor(R.id.agenda_spotlight_title, palette.onSurface)
            views.setTextViewText(R.id.agenda_spotlight_metrics, "Tap to build plan")
            views.setTextColor(R.id.agenda_spotlight_metrics, palette.onSurfaceVariant)
        }

        if (nextItem != null) {
            views.setViewVisibility(R.id.agenda_next_card, View.VISIBLE)
            RunFlowWidgets.setBgTint(views, R.id.agenda_next_card, palette.card)
            views.setTextViewText(R.id.agenda_next_label, "Next: ${nextItem.dayShort} · ${nextItem.title}")
            views.setTextColor(R.id.agenda_next_label, palette.onSurfaceVariant)
        } else {
            views.setViewVisibility(R.id.agenda_next_card, View.GONE)
        }

        views.setOnClickPendingIntent(android.R.id.background, openPlanPi)
        return views
    }

    private fun buildFullViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        config: WidgetConfig,
        palette: WidgetPalette,
    ): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_planned_workouts)

        val agenda = snapshot.agenda
        val filteredItems = filterAgendaItems(agenda.items, config)
        val spotlight = filteredItems.firstOrNull { it.isToday && !it.isRest }
            ?: filteredItems.firstOrNull { !it.isRest && !it.isCompleted }
            ?: agenda.todaySpotlight

        // Outer & header colors
        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setIconTint(views, R.id.agenda_header_icon, palette.primary)
        views.setTextColor(R.id.agenda_title, palette.onSurface)
        views.setTextColor(R.id.agenda_subtitle, palette.onSurfaceVariant)
        RunFlowWidgets.setBgTint(views, R.id.agenda_countdown_pill, palette.primaryContainer)
        views.setTextColor(R.id.agenda_countdown_pill, palette.onPrimaryContainer)
        RunFlowWidgets.setBgTint(views, R.id.agenda_refresh_btn, palette.cardElevated)
        RunFlowWidgets.setIconTint(views, R.id.agenda_refresh_btn, palette.onSurfaceVariant)

        views.setTextViewText(R.id.agenda_title, agenda.goalName ?: "Planned Workouts")
        val subtitleParts = buildList {
            agenda.currentPhase?.let { add(it) }
            if (agenda.weekTotalCount > 0) add("${agenda.weekCompletedCount}/${agenda.weekTotalCount} this week")
            if (config.agendaSport != TssSportFilter.ALL) add(config.agendaSport.label)
        }
        views.setTextViewText(
            R.id.agenda_subtitle,
            subtitleParts.joinToString(" · ").ifBlank { "Upcoming schedule" },
        )

        if (agenda.daysToRace != null) {
            views.setViewVisibility(R.id.agenda_countdown_pill, View.VISIBLE)
            views.setTextViewText(R.id.agenda_countdown_pill, "${agenda.daysToRace}d")
        } else {
            views.setViewVisibility(R.id.agenda_countdown_pill, View.GONE)
        }

        // Refresh button
        val refreshIntent = Intent(context, PlannedWorkoutsWidgetProvider::class.java).apply {
            action = RunFlowWidgets.ACTION_REFRESH
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        }
        views.setOnClickPendingIntent(
            R.id.agenda_refresh_btn,
            PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + 301,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            ),
        )

        // Header tap -> Plan tab
        val openPlanPi = RunFlowWidgets.openAppPendingIntent(
            context = context,
            requestCode = appWidgetId * 10 + 302,
            destination = RunFlowWidgets.DEST_PLAN,
        )
        views.setOnClickPendingIntent(R.id.agenda_header, openPlanPi)

        // Spotlight card
        if (spotlight != null) {
            views.setViewVisibility(R.id.agenda_spotlight_card, View.VISIBLE)
            val accent = RunFlowWidgets.workoutAccent(spotlight.workoutType, spotlight.sport, palette)
            val cardTint = RunFlowWidgets.softTintedContainer(accent, palette)
            RunFlowWidgets.setBgTint(views, R.id.agenda_spotlight_card, cardTint)
            RunFlowWidgets.setBgTint(views, R.id.agenda_spotlight_icon, accent)
            RunFlowWidgets.setIconTint(views, R.id.agenda_spotlight_icon, palette.onPrimary)
            views.setImageViewResource(
                R.id.agenda_spotlight_icon,
                if (spotlight.isCompleted) R.drawable.ic_widget_check
                else RunFlowWidgets.sportIconRes(spotlight.sport, spotlight.workoutType),
            )

            val badge = when {
                spotlight.isToday && spotlight.isCompleted -> "COMPLETED TODAY"
                spotlight.isToday -> "TODAY'S SESSION"
                else -> "NEXT UP · ${spotlight.relativeDay.uppercase()}"
            }
            views.setTextViewText(R.id.agenda_spotlight_badge, badge)
            views.setTextColor(R.id.agenda_spotlight_badge, accent)
            views.setTextViewText(R.id.agenda_spotlight_title, spotlight.title)
            views.setTextColor(R.id.agenda_spotlight_title, palette.onSurface)
            views.setTextViewText(R.id.agenda_spotlight_metrics, spotlight.metricsLine)
            views.setTextColor(R.id.agenda_spotlight_metrics, palette.onSurfaceVariant)

            if (spotlight.isRest || spotlight.isCompleted) {
                views.setViewVisibility(R.id.agenda_start_btn, View.GONE)
            } else {
                views.setViewVisibility(R.id.agenda_start_btn, View.VISIBLE)
                RunFlowWidgets.setBgTint(views, R.id.agenda_start_btn, palette.primary)
                RunFlowWidgets.setIconTint(views, R.id.agenda_start_icon, palette.onPrimary)
                views.setTextColor(R.id.agenda_start_label, palette.onPrimary)
                views.setOnClickPendingIntent(
                    R.id.agenda_start_btn,
                    RunFlowWidgets.openAppPendingIntent(
                        context = context,
                        requestCode = appWidgetId * 10 + 303,
                        destination = RunFlowWidgets.DEST_RECORD,
                        workoutId = spotlight.id,
                    ),
                )
            }
            views.setOnClickPendingIntent(R.id.agenda_spotlight_card, openPlanPi)
        } else {
            views.setViewVisibility(R.id.agenda_spotlight_card, View.GONE)
        }

        // Remaining list items (exclude the spotlight item so it isn't duplicated right underneath)
        val listItems = if (spotlight != null) {
            filteredItems.filterNot { it.id == spotlight.id }
        } else {
            filteredItems
        }

        if (listItems.isEmpty() && spotlight == null) {
            views.setViewVisibility(R.id.agenda_list, View.GONE)
            views.setViewVisibility(R.id.agenda_empty, View.VISIBLE)
            RunFlowWidgets.setBgTint(views, R.id.agenda_empty, palette.card)
            views.setTextColor(R.id.agenda_empty_title, palette.onSurface)
            views.setTextColor(R.id.agenda_empty_sub, palette.onSurfaceVariant)
            views.setOnClickPendingIntent(R.id.agenda_empty, openPlanPi)
        } else {
            views.setViewVisibility(R.id.agenda_empty, View.GONE)
            views.setViewVisibility(R.id.agenda_list, View.VISIBLE)

            // Template pending intent for row clicks
            val templateIntent = Intent(context, com.runflow2.app.MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(RunFlowWidgets.EXTRA_NAV_DESTINATION, RunFlowWidgets.DEST_PLAN)
            }
            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            views.setPendingIntentTemplate(
                R.id.agenda_list,
                PendingIntent.getActivity(context, appWidgetId * 10 + 304, templateIntent, flags),
            )

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val builder = RemoteViews.RemoteCollectionItems.Builder()
                listItems.take(12).forEachIndexed { idx, item ->
                    builder.addItem(idx.toLong(), buildRowViews(context, item, palette))
                }
                builder.setHasStableIds(true)
                builder.setViewTypeCount(1)
                views.setRemoteAdapter(R.id.agenda_list, builder.build())
            } else {
                @Suppress("DEPRECATION")
                val svcIntent = Intent(context, PlannedWorkoutsRemoteViewsService::class.java).apply {
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                    data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
                }
                @Suppress("DEPRECATION")
                views.setRemoteAdapter(R.id.agenda_list, svcIntent)
                @Suppress("DEPRECATION")
                AppWidgetManager.getInstance(context).notifyAppWidgetViewDataChanged(appWidgetId, R.id.agenda_list)
            }
        }

        return views
    }

    companion object {
        fun filterAgendaItems(
            items: List<PlannedWorkoutItem>,
            config: WidgetConfig,
        ): List<PlannedWorkoutItem> {
            val today = items.firstOrNull()?.date?.let { minOf(it, java.time.LocalDate.now()) } ?: java.time.LocalDate.now()
            val maxDate = today.plusDays(config.agendaDays.toLong())
            return items.filter { item ->
                !item.date.isAfter(maxDate) &&
                    (config.agendaShowRest || !item.isRest) &&
                    when (config.agendaSport) {
                        TssSportFilter.ALL -> true
                        TssSportFilter.RUN -> item.sport == SportCategory.RUN
                        TssSportFilter.BIKE -> item.sport == SportCategory.BIKE
                        TssSportFilter.SWIM -> item.sport == SportCategory.SWIM
                    }
            }
        }

        fun buildRowViews(
            context: Context,
            item: PlannedWorkoutItem,
            palette: WidgetPalette,
        ): RemoteViews {
            val row = RemoteViews(context.packageName, R.layout.widget_planned_workouts_row)
            val accent = RunFlowWidgets.workoutAccent(item.workoutType, item.sport, palette)

            RunFlowWidgets.setBgTint(row, R.id.agenda_row_root, palette.card)
            row.setTextViewText(R.id.agenda_row_day_short, item.dayShort.uppercase())
            row.setTextColor(R.id.agenda_row_day_short, if (item.isToday) palette.primary else palette.onSurfaceVariant)
            row.setTextViewText(R.id.agenda_row_day_num, item.dayNumber)
            row.setTextColor(R.id.agenda_row_day_num, if (item.isToday) palette.primary else palette.onSurface)

            RunFlowWidgets.setIconTint(row, R.id.agenda_row_dot, accent)

            row.setTextViewText(R.id.agenda_row_title, item.title)
            row.setTextColor(R.id.agenda_row_title, if (item.isRest) palette.onSurfaceVariant else palette.onSurface)
            row.setTextViewText(R.id.agenda_row_metrics, item.metricsLine)
            row.setTextColor(R.id.agenda_row_metrics, palette.onSurfaceVariant)

            if (item.isCompleted) {
                row.setImageViewResource(R.id.agenda_row_status_icon, R.drawable.ic_widget_check)
                RunFlowWidgets.setIconTint(row, R.id.agenda_row_status_icon, palette.statusFresh)
            } else {
                row.setImageViewResource(R.id.agenda_row_status_icon, RunFlowWidgets.sportIconRes(item.sport, item.workoutType))
                RunFlowWidgets.setIconTint(row, R.id.agenda_row_status_icon, accent)
            }

            val fillIn = Intent().apply {
                putExtra(RunFlowWidgets.EXTRA_NAV_DESTINATION, RunFlowWidgets.DEST_PLAN)
                putExtra(RunFlowWidgets.EXTRA_NAV_WORKOUT_ID, item.id)
            }
            row.setOnClickFillInIntent(R.id.agenda_row_root, fillIn)
            return row
        }
    }
}

/** API 29-30 fallback service for the scrollable Planned Workouts list. */
class PlannedWorkoutsRemoteViewsService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        return PlannedWorkoutsFactory(applicationContext, widgetId)
    }

    private class PlannedWorkoutsFactory(
        private val context: Context,
        private val appWidgetId: Int,
    ) : RemoteViewsFactory {
        private var items: List<PlannedWorkoutItem> = emptyList()
        private var palette: WidgetPalette = WidgetTheme.resolve(context, WidgetColorStyle.PIXEL_DYNAMIC)

        override fun onCreate() = Unit

        override fun onDataSetChanged() {
            val config = WidgetPrefs.load(context, appWidgetId)
            val snapshot = runBlocking { runCatching { WidgetDataLoader.load(context) }.getOrNull() } ?: return
            palette = WidgetTheme.resolve(context, config.colorStyle, snapshot.settings)
            val filtered = PlannedWorkoutsWidgetProvider.filterAgendaItems(snapshot.agenda.items, config)
            val spotlight = filtered.firstOrNull { it.isToday && !it.isRest }
                ?: filtered.firstOrNull { !it.isRest && !it.isCompleted }
                ?: snapshot.agenda.todaySpotlight
            items = if (spotlight != null) filtered.filterNot { it.id == spotlight.id } else filtered
        }

        override fun onDestroy() {
            items = emptyList()
        }

        override fun getCount(): Int = items.size.coerceAtMost(12)

        override fun getViewAt(position: Int): RemoteViews {
            val item = items.getOrNull(position) ?: return RemoteViews(context.packageName, R.layout.widget_planned_workouts_row)
            return PlannedWorkoutsWidgetProvider.buildRowViews(context, item, palette)
        }

        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount(): Int = 1
        override fun getItemId(position: Int): Long = position.toLong()
        override fun hasStableIds(): Boolean = true
    }
}
