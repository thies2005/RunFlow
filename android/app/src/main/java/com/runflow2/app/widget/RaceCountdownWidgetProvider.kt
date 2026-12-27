package com.runflow2.app.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.runflow2.app.R
import com.runflow2.app.core.util.Format
import kotlin.math.roundToInt

/**
 * Expressive Race Countdown (or Weekly Volume glance when no race is active) widget.
 * Responsive across compact (2×2), full-width (4×2), and large/tall (4×3+) layouts.
 */
class RaceCountdownWidgetProvider : BaseRunFlowWidgetProvider() {

    private enum class Variant { COMPACT, WIDE, LARGE }

    override fun buildRemoteViews(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        options: Bundle?,
    ): RemoteViews {
        val config = WidgetPrefs.load(context, appWidgetId)
        val palette = WidgetTheme.resolve(context, config.colorStyle, snapshot.settings)

        // Reuse compact crisp bitmaps across variants (keeps total Binder parcel tiny: ~135 KB!)
        val data = snapshot.countdown
        val heroText = if (data.hasActiveRace) {
            (data.daysRemaining ?: 0).toString()
        } else {
            Format.distanceShort(data.weekDistanceKm, snapshot.unit)
        }
        val subText = if (data.hasActiveRace) {
            if (data.daysRemaining == 1) "DAY" else "DAYS"
        } else {
            Format.distanceUnitLabel(snapshot.unit)
        }
        val arcBmp = WidgetChartRenderer.renderCountdownArc(
            context = context,
            progress = data.planProgress,
            heroText = heroText,
            subText = subText,
            palette = palette,
            sizePx = 176,
        )
        val progressBarBmp = WidgetChartRenderer.renderHorizontalProgressPill(
            progress = data.planProgress,
            palette = palette,
            widthPx = 320,
            heightPx = 16,
        )

        val compact = buildVariant(context, appWidgetId, snapshot, palette, arcBmp, progressBarBmp, Variant.COMPACT)
        val wide = buildVariant(context, appWidgetId, snapshot, palette, arcBmp, progressBarBmp, Variant.WIDE)
        val large = buildVariant(context, appWidgetId, snapshot, palette, arcBmp, progressBarBmp, Variant.LARGE)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            RemoteViews(
                mapOf(
                    SizeF(110f, 110f) to compact,
                    SizeF(200f, 110f) to wide,
                    SizeF(200f, 215f) to large,
                ),
            )
        } else {
            val minW = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 140) ?: 140
            val minH = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 140) ?: 140
            when {
                minW >= 200 && minH >= 215 -> large
                minW >= 200 -> wide
                else -> compact
            }
        }
    }

    private fun buildVariant(
        context: Context,
        appWidgetId: Int,
        snapshot: WidgetSnapshot,
        palette: WidgetPalette,
        arcBmp: Bitmap,
        progressBarBmp: Bitmap,
        variant: Variant,
    ): RemoteViews {
        val layoutRes = when (variant) {
            Variant.COMPACT -> R.layout.widget_race_countdown
            Variant.WIDE -> R.layout.widget_race_countdown_wide
            Variant.LARGE -> R.layout.widget_race_countdown_large
        }
        val views = RemoteViews(context.packageName, layoutRes)
        val data = snapshot.countdown

        RunFlowWidgets.setBgTint(views, android.R.id.background, palette.background)
        RunFlowWidgets.setBgTint(views, R.id.countdown_footer_card, palette.card)
        RunFlowWidgets.setIconTint(views, R.id.countdown_icon, palette.primary)
        views.setTextColor(R.id.countdown_title, palette.onSurface)

        views.setImageViewResource(
            R.id.countdown_icon,
            if (data.hasActiveRace) R.drawable.ic_widget_flag else R.drawable.ic_widget_run,
        )
        views.setTextViewText(R.id.countdown_title, data.title)
        views.setImageViewBitmap(R.id.countdown_arc_image, arcBmp)

        if (variant != Variant.COMPACT) {
            val hasTarget = data.hasActiveRace || data.weekWorkoutsPlanned > 0
            views.setViewVisibility(R.id.countdown_progress_bar, if (hasTarget) View.VISIBLE else View.GONE)
        }

        val phasePillText = listOfNotNull(data.phaseLabel, data.weekProgressLabel).joinToString(" · ")
            .ifBlank { if (data.hasActiveRace) "Race Plan" else "This Week" }

        val metaText = when {
            variant != Variant.COMPACT && data.vdot != null -> "VDOT ${Format.oneDecimal(data.vdot)}"
            variant != Variant.COMPACT && data.marathonShape != null -> "Shape ${data.marathonShape.roundToInt()}%"
            data.targetTimeText != null -> data.targetTimeText
            data.vdot != null -> "VDOT ${Format.oneDecimal(data.vdot)}"
            else -> null
        }

        val pctComplete = (data.planProgress * 100f).roundToInt()

        views.setTextViewText(R.id.countdown_phase_pill, phasePillText)
        when (variant) {
            Variant.COMPACT -> {
                views.setTextColor(R.id.countdown_phase_pill, palette.primary)
                if (metaText != null) {
                    views.setViewVisibility(R.id.countdown_meta_text, View.VISIBLE)
                    views.setTextViewText(R.id.countdown_meta_text, metaText)
                    views.setTextColor(R.id.countdown_meta_text, palette.onSurfaceVariant)
                } else {
                    views.setViewVisibility(R.id.countdown_meta_text, View.GONE)
                }
            }

            Variant.WIDE -> {
                views.setTextViewText(R.id.countdown_header_label, if (data.hasActiveRace) "Race Countdown" else "Weekly Focus")
                views.setTextColor(R.id.countdown_header_label, palette.onSurface)
                views.setTextViewText(R.id.countdown_date_pill, data.subtitle.ifBlank { "Active Plan" })
                RunFlowWidgets.setBgTint(views, R.id.countdown_date_pill, palette.primaryContainer)
                views.setTextColor(R.id.countdown_date_pill, palette.onPrimaryContainer)

                val subtitleText = if (data.hasActiveRace) {
                    listOfNotNull(
                        data.targetTimeText?.let { "Goal $it" },
                        "$pctComplete% through plan",
                    ).joinToString(" · ")
                } else {
                    "${data.weekProgressLabel} this week"
                }
                views.setTextViewText(R.id.countdown_subtitle, subtitleText)
                views.setTextColor(R.id.countdown_subtitle, palette.onSurfaceVariant)
                views.setImageViewBitmap(R.id.countdown_progress_bar, progressBarBmp)

                RunFlowWidgets.setBgTint(views, R.id.countdown_phase_pill, palette.primaryContainer)
                views.setTextColor(R.id.countdown_phase_pill, palette.onPrimaryContainer)

                if (metaText != null) {
                    views.setViewVisibility(R.id.countdown_meta_text, View.VISIBLE)
                    views.setTextViewText(R.id.countdown_meta_text, metaText)
                    RunFlowWidgets.setBgTint(views, R.id.countdown_meta_text, palette.cardElevated)
                    views.setTextColor(R.id.countdown_meta_text, palette.onSurfaceVariant)
                } else {
                    views.setViewVisibility(R.id.countdown_meta_text, View.GONE)
                }
            }

            Variant.LARGE -> {
                views.setTextViewText(R.id.countdown_header_label, if (data.hasActiveRace) "Race Countdown" else "Weekly Focus")
                views.setTextColor(R.id.countdown_header_label, palette.onSurface)
                views.setTextViewText(R.id.countdown_date_pill, data.subtitle.ifBlank { "Active Plan" })
                RunFlowWidgets.setBgTint(views, R.id.countdown_date_pill, palette.primaryContainer)
                views.setTextColor(R.id.countdown_date_pill, palette.onPrimaryContainer)

                val subtitleText = if (data.hasActiveRace) {
                    listOfNotNull(
                        data.targetTimeText?.let { "Goal $it" },
                        "$pctComplete% plan complete",
                    ).joinToString(" · ")
                } else {
                    "${Format.distance(data.weekDistanceKm, snapshot.unit, 1)} logged this week"
                }
                views.setTextViewText(R.id.countdown_subtitle, subtitleText)
                views.setTextColor(R.id.countdown_subtitle, palette.onSurfaceVariant)
                views.setImageViewBitmap(R.id.countdown_progress_bar, progressBarBmp)

                val caption = if (data.weekWorkoutsPlanned > 0) {
                    "${data.weekWorkoutsDone}/${data.weekWorkoutsPlanned} workouts completed this week"
                } else {
                    "${data.weekWorkoutsDone} sessions logged this week"
                }
                views.setTextViewText(R.id.countdown_progress_caption, caption)
                views.setTextColor(R.id.countdown_progress_caption, palette.onSurfaceVariant)

                listOf(R.id.countdown_tile_1, R.id.countdown_tile_2, R.id.countdown_tile_3).forEach { id ->
                    RunFlowWidgets.setBgTint(views, id, palette.card)
                }
                listOf(R.id.countdown_tile_1_label, R.id.countdown_tile_2_label, R.id.countdown_tile_3_label).forEach { id ->
                    views.setTextColor(id, palette.onSurfaceVariant)
                }
                views.setTextColor(R.id.countdown_phase_pill, palette.primary)
                views.setTextViewText(R.id.countdown_meta_text, metaText ?: "${data.weekWorkoutsDone} done")
                views.setTextColor(R.id.countdown_meta_text, palette.onSurface)
                views.setTextViewText(R.id.countdown_week_text, Format.distance(data.weekDistanceKm, snapshot.unit, 1))
                views.setTextColor(R.id.countdown_week_text, palette.onSurface)
            }
        }

        views.setOnClickPendingIntent(
            android.R.id.background,
            RunFlowWidgets.openAppPendingIntent(
                context = context,
                requestCode = appWidgetId * 10 + 4,
                destination = if (data.hasActiveRace) RunFlowWidgets.DEST_PLAN else RunFlowWidgets.DEST_DASHBOARD,
            ),
        )
        return views
    }
}
