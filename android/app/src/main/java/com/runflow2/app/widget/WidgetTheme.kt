package com.runflow2.app.widget

import android.content.Context
import android.content.res.Configuration
import android.graphics.Typeface
import android.os.Build
import androidx.annotation.ColorInt
import androidx.annotation.RequiresApi
import androidx.compose.ui.graphics.toArgb
import androidx.core.content.ContextCompat
import androidx.core.content.res.ResourcesCompat
import com.runflow2.app.R
import com.runflow2.app.data.repo.AppSettings
import com.runflow2.app.data.repo.ThemeMode
import com.runflow2.app.data.repo.ThemePreset
import com.runflow2.app.ui.theme.alpineCobaltDark
import com.runflow2.app.ui.theme.alpineCobaltLight
import com.runflow2.app.ui.theme.runflowOrangeDark
import com.runflow2.app.ui.theme.runflowOrangeLight
import com.runflow2.app.ui.theme.withAmoledBlack

/**
 * Resolved Pixel Material You / RunFlow theme tokens for widget RemoteViews
 * and high-DPI Canvas bitmaps.
 */
data class WidgetPalette(
    val isDark: Boolean,
    @param:ColorInt val background: Int,
    @param:ColorInt val card: Int,
    @param:ColorInt val cardElevated: Int,
    @param:ColorInt val primary: Int,
    @param:ColorInt val onPrimary: Int,
    @param:ColorInt val primaryContainer: Int,
    @param:ColorInt val onPrimaryContainer: Int,
    @param:ColorInt val secondaryContainer: Int,
    @param:ColorInt val onSecondaryContainer: Int,
    @param:ColorInt val onSurface: Int,
    @param:ColorInt val onSurfaceVariant: Int,
    @param:ColorInt val outlineVariant: Int,
    @param:ColorInt val track: Int,
    // Sport semantic colors
    @param:ColorInt val runAccent: Int,
    @param:ColorInt val bikeAccent: Int,
    @param:ColorInt val swimAccent: Int,
    // Form / Readiness semantic colors
    @param:ColorInt val statusPeaked: Int,
    @param:ColorInt val statusFresh: Int,
    @param:ColorInt val statusNeutral: Int,
    @param:ColorInt val statusFatigued: Int,
    @param:ColorInt val statusVeryFatigued: Int,
    @param:ColorInt val ctlLine: Int,
    @param:ColorInt val atlLine: Int,
    @param:ColorInt val tsbLine: Int,
)

object WidgetTheme {

    fun isSystemDark(context: Context): Boolean =
        (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

    fun resolve(
        context: Context,
        style: WidgetColorStyle,
        settings: AppSettings = AppSettings(),
        forceDark: Boolean? = null,
    ): WidgetPalette {
        val dark = forceDark ?: when {
            style == WidgetColorStyle.PIXEL_DYNAMIC || Build.VERSION.SDK_INT < Build.VERSION_CODES.S -> isSystemDark(context)
            settings.themeMode == ThemeMode.DARK -> true
            settings.themeMode == ThemeMode.LIGHT -> false
            else -> isSystemDark(context)
        }
        val useDynamic = style == WidgetColorStyle.PIXEL_DYNAMIC || settings.themePreset == ThemePreset.DYNAMIC

        return if (useDynamic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            resolvePixelDynamic(context, dark)
        } else {
            resolveRunFlowBrand(settings, dark)
        }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun resolvePixelDynamic(context: Context, dark: Boolean): WidgetPalette {
        fun sys(resId: Int): Int = ContextCompat.getColor(context, resId)

        return if (dark) {
            WidgetPalette(
                isDark = true,
                background = sys(android.R.color.system_neutral1_900),
                card = sys(android.R.color.system_neutral1_800),
                cardElevated = sys(android.R.color.system_neutral2_800),
                primary = sys(android.R.color.system_accent1_200),
                onPrimary = sys(android.R.color.system_accent1_900),
                primaryContainer = sys(android.R.color.system_accent1_700),
                onPrimaryContainer = sys(android.R.color.system_accent1_100),
                secondaryContainer = sys(android.R.color.system_accent2_700),
                onSecondaryContainer = sys(android.R.color.system_accent2_100),
                onSurface = sys(android.R.color.system_neutral1_50),
                onSurfaceVariant = sys(android.R.color.system_neutral2_200),
                outlineVariant = sys(android.R.color.system_neutral2_700),
                track = sys(android.R.color.system_neutral2_700),
                runAccent = 0xFF60A5FA.toInt(),
                bikeAccent = 0xFFFB923C.toInt(),
                swimAccent = 0xFF38BDF8.toInt(),
                statusPeaked = 0xFF38BDF8.toInt(),
                statusFresh = 0xFF4ADE80.toInt(),
                statusNeutral = 0xFFFBBF24.toInt(),
                statusFatigued = 0xFFFB923C.toInt(),
                statusVeryFatigued = 0xFFF87171.toInt(),
                ctlLine = 0xFF4ADE80.toInt(),
                atlLine = 0xFFFB923C.toInt(),
                tsbLine = 0xFF38BDF8.toInt(),
            )
        } else {
            WidgetPalette(
                isDark = false,
                background = sys(android.R.color.system_neutral1_50),
                card = sys(android.R.color.system_neutral1_0),
                cardElevated = sys(android.R.color.system_neutral2_100),
                primary = sys(android.R.color.system_accent1_600),
                onPrimary = sys(android.R.color.system_neutral1_0),
                primaryContainer = sys(android.R.color.system_accent1_100),
                onPrimaryContainer = sys(android.R.color.system_accent1_900),
                secondaryContainer = sys(android.R.color.system_accent2_100),
                onSecondaryContainer = sys(android.R.color.system_accent2_900),
                onSurface = sys(android.R.color.system_neutral1_900),
                onSurfaceVariant = sys(android.R.color.system_neutral2_600),
                outlineVariant = sys(android.R.color.system_neutral2_200),
                track = sys(android.R.color.system_neutral2_200),
                runAccent = 0xFF1B4D9E.toInt(),
                bikeAccent = 0xFFEA580C.toInt(),
                swimAccent = 0xFF0284C7.toInt(),
                statusPeaked = 0xFF0284C7.toInt(),
                statusFresh = 0xFF15803D.toInt(),
                statusNeutral = 0xFFB45309.toInt(),
                statusFatigued = 0xFFC2410C.toInt(),
                statusVeryFatigued = 0xFFDC2626.toInt(),
                ctlLine = 0xFF15803D.toInt(),
                atlLine = 0xFFEA580C.toInt(),
                tsbLine = 0xFF0284C7.toInt(),
            )
        }
    }

    private fun resolveRunFlowBrand(settings: AppSettings, dark: Boolean): WidgetPalette {
        val base = when (settings.themePreset) {
            ThemePreset.RUNFLOW_ORANGE -> if (dark) runflowOrangeDark() else runflowOrangeLight()
            else -> if (dark) alpineCobaltDark() else alpineCobaltLight()
        }
        val scheme = if (dark) base.withAmoledBlack(settings.amoledBlack) else base

        return WidgetPalette(
            isDark = dark,
            background = scheme.surfaceContainerLow.toArgb(),
            card = if (dark) scheme.surfaceContainerHigh.toArgb() else scheme.surfaceContainerLowest.toArgb(),
            cardElevated = scheme.surfaceContainerHighest.toArgb(),
            primary = scheme.primary.toArgb(),
            onPrimary = scheme.onPrimary.toArgb(),
            primaryContainer = scheme.primaryContainer.toArgb(),
            onPrimaryContainer = scheme.onPrimaryContainer.toArgb(),
            secondaryContainer = scheme.secondaryContainer.toArgb(),
            onSecondaryContainer = scheme.onSecondaryContainer.toArgb(),
            onSurface = scheme.onSurface.toArgb(),
            onSurfaceVariant = scheme.onSurfaceVariant.toArgb(),
            outlineVariant = scheme.outlineVariant.toArgb(),
            track = scheme.surfaceContainerHighest.toArgb(),
            runAccent = if (dark) 0xFF4D8EFF.toInt() else 0xFF1B4D9E.toInt(),
            bikeAccent = if (dark) 0xFFFB923C.toInt() else 0xFFEA580C.toInt(),
            swimAccent = if (dark) 0xFF38BDF8.toInt() else 0xFF0284C7.toInt(),
            statusPeaked = if (dark) 0xFF38BDF8.toInt() else 0xFF0284C7.toInt(),
            statusFresh = if (dark) 0xFF4ADE80.toInt() else 0xFF15803D.toInt(),
            statusNeutral = if (dark) 0xFFFBBF24.toInt() else 0xFFB45309.toInt(),
            statusFatigued = if (dark) 0xFFFB923C.toInt() else 0xFFC2410C.toInt(),
            statusVeryFatigued = if (dark) 0xFFF87171.toInt() else 0xFFDC2626.toInt(),
            ctlLine = if (dark) 0xFF4ADE80.toInt() else 0xFF15803D.toInt(),
            atlLine = if (dark) 0xFFFB923C.toInt() else 0xFFEA580C.toInt(),
            tsbLine = if (dark) 0xFF38BDF8.toInt() else 0xFF0284C7.toInt(),
        )
    }

    fun font(context: Context, bold: Boolean = false): Typeface {
        val base = runCatching { ResourcesCompat.getFont(context, R.font.google_sans_flex) }.getOrNull()
            ?: Typeface.SANS_SERIF
        return if (bold) Typeface.create(base, Typeface.BOLD) else base
    }
}
