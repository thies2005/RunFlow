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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
            if (ids.isEmpty()) null else factory to ids
        }
        if (activeEntries.isEmpty()) return

        val snapshot = runCatching { WidgetDataLoader.load(appContext) }
            .onFailure { AppLog.w("Widgets", "Failed loading widget snapshot", it) }
            .getOrNull() ?: return

        WidgetPrefs.recordRenderedDarkMode(appContext, WidgetTheme.isSystemDark(appContext))

        for ((factory, ids) in activeEntries) {
            publish(appContext, factory(), ids, snapshot)
        }
    }

    private fun publish(
        context: Context,
        provider: BaseRunFlowWidgetProvider,
        ids: IntArray,
        snapshot: WidgetSnapshot,
    ) {
        val manager = AppWidgetManager.getInstance(context)
        for (id in ids) {
            try {
                val views = provider.buildRemoteViews(context, id, snapshot, manager.getAppWidgetOptions(id))
                manager.updateAppWidget(id, views)
            } catch (e: Exception) {
                AppLog.w("Widgets", "Failed updating ${provider.javaClass.simpleName} #$id", e)
            }
        }
    }

    suspend fun refreshWidgets(
        context: Context,
        provider: BaseRunFlowWidgetProvider,
        ids: IntArray,
    ) = withContext(Dispatchers.IO) {
        if (ids.isEmpty()) return@withContext
        try {
            val snapshot = WidgetDataLoader.load(context) ?: return@withContext
            publish(context, provider, ids, snapshot)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            AppLog.w("Widgets", "Failed loading ${provider.javaClass.simpleName}", e)
        }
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

    protected fun refresh(context: Context, ids: IntArray) {
        if (ids.isEmpty()) return
        val pendingResult = goAsync()
        val appContext = context.applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                RunFlowWidgets.refreshWidgets(appContext, this@BaseRunFlowWidgetProvider, ids)
            } finally {
                pendingResult.finish()
            }
        }
    }

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) =
        refresh(context, appWidgetIds)

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) = refresh(context, intArrayOf(appWidgetId))

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            RunFlowWidgets.ACTION_REFRESH, Intent.ACTION_CONFIGURATION_CHANGED,
            Intent.ACTION_DATE_CHANGED, Intent.ACTION_TIMEZONE_CHANGED, Intent.ACTION_TIME_CHANGED -> {
                val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                val ids = if (id == AppWidgetManager.INVALID_APPWIDGET_ID) {
                    AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, javaClass))
                } else intArrayOf(id)
                refresh(context, ids)
            }
            else -> super.onReceive(context, intent)
        }
    }

    override fun onRestored(context: Context, oldWidgetIds: IntArray, newWidgetIds: IntArray) {
        WidgetPrefs.restore(context, oldWidgetIds, newWidgetIds)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        for (id in appWidgetIds) {
            WidgetPrefs.delete(context, id)
        }
    }
}
