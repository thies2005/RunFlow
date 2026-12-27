package com.runflow2.app.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.os.Build
import android.os.Bundle
import android.widget.RemoteViews
import androidx.annotation.ColorInt
import androidx.annotation.DrawableRes
import androidx.annotation.IdRes
import androidx.core.graphics.ColorUtils
import com.runflow2.app.MainActivity
import com.runflow2.app.R
import com.runflow2.app.core.util.AppLog
import com.runflow2.app.domain.model.WorkoutType
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Navigation request carried from a home-screen widget tap into MainActivity/RunFlowRoot. */
data class WidgetNavRequest(
    val destination: String,
    val analyticsSection: String? = null,
    val workoutId: String? = null,
)

object RunFlowWidgets {
    const val EXTRA_NAV_DESTINATION = "com.runflow2.app.widget.NAV_DESTINATION"
    const val EXTRA_NAV_ANALYTICS_SECTION = "com.runflow2.app.widget.NAV_ANALYTICS_SECTION"
    const val EXTRA_NAV_WORKOUT_ID = "com.runflow2.app.widget.NAV_WORKOUT_ID"

    const val DEST_DASHBOARD = "dashboard"
    const val DEST_PLAN = "plan"
    const val DEST_RECORD = "record"
    const val DEST_ANALYTICS = "analytics"

    const val ACTION_REFRESH = "com.runflow2.app.widget.ACTION_REFRESH"

    private val widgetScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val allProviders: List<Pair<Class<out BaseRunFlowWidgetProvider>, () -> BaseRunFlowWidgetProvider>> = listOf(
        WeeklyTssWidgetProvider::class.java to ::WeeklyTssWidgetProvider,
        PlannedWorkoutsWidgetProvider::class.java to ::PlannedWorkoutsWidgetProvider,
        FormAnalyticsWidgetProvider::class.java to ::FormAnalyticsWidgetProvider,
        TodayWorkoutWidgetProvider::class.java to ::TodayWorkoutWidgetProvider,
        RaceCountdownWidgetProvider::class.java to ::RaceCountdownWidgetProvider,
        PerformanceLoadWidgetProvider::class.java to ::PerformanceLoadWidgetProvider,
    )

    fun refreshAll(context: Context) {
        val appContext = context.applicationContext
        widgetScope.launch {
            refreshAllSuspend(appContext)
        }
    }

    suspend fun refreshAllSuspend(context: Context) {
        val appContext = context.applicationContext
        val manager = AppWidgetManager.getInstance(appContext)
        val activeEntries = allProviders.mapNotNull { (cls, factory) ->
            val ids = manager.getAppWidgetIds(ComponentName(appContext, cls))
            if (ids.isEmpty()) null else Triple(cls, factory, ids)
        }
        if (activeEntries.isEmpty()) return

        val snapshot = runCatching { WidgetDataLoader.load(appContext) }
            .onFailure { AppLog.w("Widgets", "Failed loading widget snapshot", it) }
            .getOrNull() ?: return

        WidgetPrefs.recordRenderedDarkMode(appContext, WidgetTheme.isSystemDark(appContext))

        for ((cls, factory, ids) in activeEntries) {
            runCatching {
                val provider = factory()
                for (id in ids) {
                    val options = manager.getAppWidgetOptions(id)
                    val views = provider.buildRemoteViews(appContext, id, snapshot, options)
                    manager.updateAppWidget(id, views)
                }
            }.onFailure { AppLog.w("Widgets", "Failed updating ${cls.simpleName}", it) }
        }
    }

    suspend fun refreshSingleWidget(
        context: Context,
        provider: BaseRunFlowWidgetProvider,
        appWidgetId: Int,
    ) {
        val appContext = context.applicationContext
        val manager = AppWidgetManager.getInstance(appContext)
        val snapshot = runCatching { WidgetDataLoader.load(appContext) }
            .onFailure { AppLog.w("Widgets", "Failed loading snapshot for widget $appWidgetId", it) }
            .getOrNull() ?: return
        WidgetPrefs.recordRenderedDarkMode(appContext, WidgetTheme.isSystemDark(appContext))
        val options = manager.getAppWidgetOptions(appWidgetId)
        val views = provider.buildRemoteViews(appContext, appWidgetId, snapshot, options)
        manager.updateAppWidget(appWidgetId, views)
    }

    fun openAppPendingIntent(
        context: Context,
        requestCode: Int,
        destination: String,
        analyticsSection: String? = null,
        workoutId: String? = null,
    ): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(EXTRA_NAV_DESTINATION, destination)
            if (analyticsSection != null) putExtra(EXTRA_NAV_ANALYTICS_SECTION, analyticsSection)
            if (workoutId != null) putExtra(EXTRA_NAV_WORKOUT_ID, workoutId)
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    fun parseNavRequest(intent: Intent?): WidgetNavRequest? {
        val dest = intent?.getStringExtra(EXTRA_NAV_DESTINATION)?.takeIf { it.isNotBlank() } ?: return null
        return WidgetNavRequest(
            destination = dest,
            analyticsSection = intent.getStringExtra(EXTRA_NAV_ANALYTICS_SECTION),
            workoutId = intent.getStringExtra(EXTRA_NAV_WORKOUT_ID),
        )
    }

    fun setBgTint(views: RemoteViews, @IdRes viewId: Int, @ColorInt color: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColorStateList(viewId, "setBackgroundTintList", ColorStateList.valueOf(color))
        }
    }

    fun setIconTint(views: RemoteViews, @IdRes viewId: Int, @ColorInt color: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColorStateList(viewId, "setImageTintList", ColorStateList.valueOf(color))
        } else {
            views.setInt(viewId, "setColorFilter", color)
        }
    }

    @DrawableRes
    fun sportIconRes(sport: SportCategory, workoutType: WorkoutType? = null): Int {
        if (workoutType == WorkoutType.REST) return R.drawable.ic_widget_rest
        return when (sport) {
            SportCategory.RUN -> R.drawable.ic_widget_run
            SportCategory.BIKE -> R.drawable.ic_widget_bike
            SportCategory.SWIM -> R.drawable.ic_widget_swim
            SportCategory.OTHER -> R.drawable.ic_widget_bolt
        }
    }

    @ColorInt
    fun workoutAccent(type: WorkoutType, sport: SportCategory, palette: WidgetPalette): Int = when (type) {
        WorkoutType.REST -> palette.onSurfaceVariant
        WorkoutType.EASY, WorkoutType.RECOVERY -> palette.statusFresh
        WorkoutType.TEMPO -> palette.statusNeutral
        WorkoutType.INTERVALS, WorkoutType.REPETITIONS, WorkoutType.RIDE_INTERVALS -> palette.statusVeryFatigued
        WorkoutType.LONG_RUN, WorkoutType.RACE -> palette.runAccent
        WorkoutType.RIDE, WorkoutType.LONG_RIDE -> palette.bikeAccent
        WorkoutType.SWIM, WorkoutType.SWIM_DRILL, WorkoutType.OPEN_WATER_SWIM -> palette.swimAccent
        else -> when (sport) {
            SportCategory.RUN -> palette.runAccent
            SportCategory.BIKE -> palette.bikeAccent
            SportCategory.SWIM -> palette.swimAccent
            SportCategory.OTHER -> palette.primary
        }
    }

    @ColorInt
    fun softTintedContainer(@ColorInt accent: Int, palette: WidgetPalette): Int =
        ColorUtils.blendARGB(
            palette.card,
            accent,
            if (palette.isDark) 0.24f else 0.14f,
        )
}

abstract class BaseRunFlowWidgetProvider : AppWidgetProvider() {

    abstract fun buildRemoteViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        options: Bundle?,
    ): RemoteViews

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        val pendingResult = goAsync()
        val appContext = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val snapshot = runCatching { WidgetDataLoader.load(appContext) }.getOrNull() ?: return@launch
                for (id in appWidgetIds) {
                    val options = appWidgetManager.getAppWidgetOptions(id)
                    val views = buildRemoteViews(appContext, id, snapshot, options)
                    appWidgetManager.updateAppWidget(id, views)
                }
            } catch (e: Exception) {
                AppLog.w("Widgets", "onUpdate failed for ${javaClass.simpleName}", e)
            } finally {
                pendingResult.finish()
            }
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        val pendingResult = goAsync()
        val appContext = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val snapshot = runCatching { WidgetDataLoader.load(appContext) }.getOrNull() ?: return@launch
                val views = buildRemoteViews(appContext, appWidgetId, snapshot, newOptions)
                appWidgetManager.updateAppWidget(appWidgetId, views)
            } catch (e: Exception) {
                AppLog.w("Widgets", "onAppWidgetOptionsChanged failed for ${javaClass.simpleName}", e)
            } finally {
                pendingResult.finish()
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == RunFlowWidgets.ACTION_REFRESH ||
            intent.action == Intent.ACTION_CONFIGURATION_CHANGED ||
            intent.action == Intent.ACTION_DATE_CHANGED ||
            intent.action == Intent.ACTION_TIMEZONE_CHANGED
        ) {
            val appWidgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            val pendingResult = goAsync()
            val appContext = context.applicationContext
            CoroutineScope(Dispatchers.IO).launch {
                try {
                    if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                        RunFlowWidgets.refreshSingleWidget(appContext, this@BaseRunFlowWidgetProvider, appWidgetId)
                    } else {
                        val mgr = AppWidgetManager.getInstance(appContext)
                        val ids = mgr.getAppWidgetIds(ComponentName(appContext, this@BaseRunFlowWidgetProvider.javaClass))
                        if (ids.isNotEmpty()) {
                            val snapshot = runCatching { WidgetDataLoader.load(appContext) }.getOrNull() ?: return@launch
                            for (id in ids) {
                                val views = buildRemoteViews(appContext, id, snapshot, mgr.getAppWidgetOptions(id))
                                mgr.updateAppWidget(id, views)
                            }
                        }
                    }
                } finally {
                    pendingResult.finish()
                }
            }
        }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        for (id in appWidgetIds) {
            WidgetPrefs.delete(context, id)
        }
    }
}
