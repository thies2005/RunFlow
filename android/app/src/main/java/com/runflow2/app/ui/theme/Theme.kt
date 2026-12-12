@file:OptIn(androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package com.runflow2.app.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.runflow2.app.data.repo.ThemePreset

/**
 * Alpine Cobalt Dark — matches RunFlow Web's Alpine Pro Hub dark palette
 * (`#0D1116` canvas, `#4D8EFF` cobalt primary, `#F08046` warm orange secondary,
 * `#38BDF8` alpine cyan tertiary). Every M3 token is populated explicitly to
 * prevent default purple leakage.
 */
internal fun alpineCobaltDark(): ColorScheme = darkColorScheme(
    primary = Color(0xFF4D8EFF),
    onPrimary = Color(0xFF001C3B),
    primaryContainer = Color(0xFF15366B),
    onPrimaryContainer = Color(0xFFD7E5FF),
    secondary = Color(0xFFF08046),
    onSecondary = Color(0xFF3E1600),
    secondaryContainer = Color(0xFF5D260A),
    onSecondaryContainer = Color(0xFFFFDCCB),
    tertiary = Color(0xFF38BDF8),
    onTertiary = Color(0xFF002638),
    tertiaryContainer = Color(0xFF0A435C),
    onTertiaryContainer = Color(0xFFC9EEFF),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF690005),
    errorContainer = Color(0xFF93000A),
    onErrorContainer = Color(0xFFFFDAD6),
    background = Color(0xFF0D1116),
    onBackground = Color(0xFFE6ECF5),
    surface = Color(0xFF0D1116),
    onSurface = Color(0xFFE6ECF5),
    surfaceVariant = Color(0xFF2B3442),
    onSurfaceVariant = Color(0xFFB8C4D6),
    surfaceTint = Color(0xFF4D8EFF),
    surfaceDim = Color(0xFF0A0D12),
    surfaceBright = Color(0xFF28303D),
    surfaceContainerLowest = Color(0xFF080B0F),
    surfaceContainerLow = Color(0xFF131922),
    surfaceContainer = Color(0xFF18202B),
    surfaceContainerHigh = Color(0xFF202936),
    surfaceContainerHighest = Color(0xFF2A3443),
    outline = Color(0xFF7D8BA1),
    outlineVariant = Color(0xFF2B3544),
    inverseSurface = Color(0xFFE6ECF5),
    inverseOnSurface = Color(0xFF1A2029),
    inversePrimary = Color(0xFF1B4D9E),
    scrim = Color(0xFF000000),
    primaryFixed = Color(0xFFD7E5FF),
    onPrimaryFixed = Color(0xFF001B3E),
    primaryFixedDim = Color(0xFFA9C7FF),
    onPrimaryFixedVariant = Color(0xFF153B7A),
    secondaryFixed = Color(0xFFFFDCCB),
    onSecondaryFixed = Color(0xFF351100),
    secondaryFixedDim = Color(0xFFFFB691),
    onSecondaryFixedVariant = Color(0xFF7A320E),
    tertiaryFixed = Color(0xFFC9EEFF),
    onTertiaryFixed = Color(0xFF001F2D),
    tertiaryFixedDim = Color(0xFF8BD8FF),
    onTertiaryFixedVariant = Color(0xFF0A4D68),
)

/**
 * Alpine Cobalt Light — matches RunFlow Web's Alpine Pro Hub light palette
 * (`#F3F5F7` cool alabaster canvas, `#1B4D9E` cobalt primary, `#C44D1B` warm
 * orange secondary, `#0E7490` alpine cyan tertiary).
 */
internal fun alpineCobaltLight(): ColorScheme = lightColorScheme(
    primary = Color(0xFF1B4D9E),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFD7E5FF),
    onPrimaryContainer = Color(0xFF09214D),
    secondary = Color(0xFFC44D1B),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFFFDFD1),
    onSecondaryContainer = Color(0xFF3B1300),
    tertiary = Color(0xFF0E7490),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFCCF0FA),
    onTertiaryContainer = Color(0xFF042632),
    error = Color(0xFFBA1A1A),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFFDAD6),
    onErrorContainer = Color(0xFF410002),
    background = Color(0xFFF3F5F7),
    onBackground = Color(0xFF131922),
    surface = Color(0xFFF3F5F7),
    onSurface = Color(0xFF131922),
    surfaceVariant = Color(0xFFDFE5EE),
    onSurfaceVariant = Color(0xFF434E5E),
    surfaceTint = Color(0xFF1B4D9E),
    surfaceDim = Color(0xFFD8DEE7),
    surfaceBright = Color(0xFFFAFBFD),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFEEF1F5),
    surfaceContainer = Color(0xFFE7ECF2),
    surfaceContainerHigh = Color(0xFFE0E6EE),
    surfaceContainerHighest = Color(0xFFD9E0E9),
    outline = Color(0xFF6E7A8C),
    outlineVariant = Color(0xFFC5CEDB),
    inverseSurface = Color(0xFF202733),
    inverseOnSurface = Color(0xFFF0F3F7),
    inversePrimary = Color(0xFF8CB4FF),
    scrim = Color(0xFF000000),
    primaryFixed = Color(0xFFD7E5FF),
    onPrimaryFixed = Color(0xFF09214D),
    primaryFixedDim = Color(0xFFA9C7FF),
    onPrimaryFixedVariant = Color(0xFF153B7A),
    secondaryFixed = Color(0xFFFFDFD1),
    onSecondaryFixed = Color(0xFF3B1300),
    secondaryFixedDim = Color(0xFFFFB691),
    onSecondaryFixedVariant = Color(0xFF8F3610),
    tertiaryFixed = Color(0xFFCCF0FA),
    onTertiaryFixed = Color(0xFF042632),
    tertiaryFixedDim = Color(0xFF8BD8FF),
    onTertiaryFixedVariant = Color(0xFF0A556B),
)

/**
 * RunFlow Orange Dark — classic RunFlow warm orange accent on neutral slate surfaces.
 */
internal fun runflowOrangeDark(): ColorScheme = darkColorScheme(
    primary = Color(0xFFFFB59A),
    onPrimary = Color(0xFF561F00),
    primaryContainer = Color(0xFF79310B),
    onPrimaryContainer = Color(0xFFFFDBCF),
    secondary = Color(0xFFE7BDB0),
    onSecondary = Color(0xFF442A20),
    secondaryContainer = Color(0xFF5D4035),
    onSecondaryContainer = Color(0xFFFFDBCF),
    tertiary = Color(0xFF8AD6C6),
    onTertiary = Color(0xFF00382F),
    tertiaryContainer = Color(0xFF005145),
    onTertiaryContainer = Color(0xFFA6F2E2),
    error = Color(0xFFFFB4AB),
    onError = Color(0xFF690005),
    errorContainer = Color(0xFF93000A),
    onErrorContainer = Color(0xFFFFDAD6),
    background = Color(0xFF111316),
    onBackground = Color(0xFFE3E2E6),
    surface = Color(0xFF111316),
    onSurface = Color(0xFFE3E2E6),
    surfaceVariant = Color(0xFF3A3D43),
    onSurfaceVariant = Color(0xFFC4C6D0),
    surfaceTint = Color(0xFFFFB59A),
    surfaceDim = Color(0xFF0C0E11),
    surfaceBright = Color(0xFF35383E),
    surfaceContainerLowest = Color(0xFF0C0E11),
    surfaceContainerLow = Color(0xFF191C20),
    surfaceContainer = Color(0xFF1D2024),
    surfaceContainerHigh = Color(0xFF282A2F),
    surfaceContainerHighest = Color(0xFF33353A),
    outline = Color(0xFF8E9099),
    outlineVariant = Color(0xFF35383F),
    inverseSurface = Color(0xFFE3E2E6),
    inverseOnSurface = Color(0xFF2E3035),
    inversePrimary = Color(0xFF9C4319),
    scrim = Color(0xFF000000),
    primaryFixed = Color(0xFFFFDBCF),
    onPrimaryFixed = Color(0xFF380D00),
    primaryFixedDim = Color(0xFFFFB59A),
    onPrimaryFixedVariant = Color(0xFF79310B),
    secondaryFixed = Color(0xFFFFDBCF),
    onSecondaryFixed = Color(0xFF2C160D),
    secondaryFixedDim = Color(0xFFE7BDB0),
    onSecondaryFixedVariant = Color(0xFF5D4035),
    tertiaryFixed = Color(0xFFA6F2E2),
    onTertiaryFixed = Color(0xFF00201B),
    tertiaryFixedDim = Color(0xFF8AD6C6),
    onTertiaryFixedVariant = Color(0xFF005145),
)

/**
 * RunFlow Orange Light — classic RunFlow warm orange accent on alabaster surfaces.
 */
internal fun runflowOrangeLight(): ColorScheme = lightColorScheme(
    primary = Color(0xFFC84B17),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFFFDBCF),
    onPrimaryContainer = Color(0xFF380D00),
    secondary = Color(0xFF77574B),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFFFDBCF),
    onSecondaryContainer = Color(0xFF2C160D),
    tertiary = Color(0xFF006B5D),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFA6F2E2),
    onTertiaryContainer = Color(0xFF00201B),
    error = Color(0xFFBA1A1A),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFFDAD6),
    onErrorContainer = Color(0xFF410002),
    background = Color(0xFFF8F9FB),
    onBackground = Color(0xFF191C20),
    surface = Color(0xFFF8F9FB),
    onSurface = Color(0xFF191C20),
    surfaceVariant = Color(0xFFE0E2EC),
    onSurfaceVariant = Color(0xFF44474E),
    surfaceTint = Color(0xFFC84B17),
    surfaceDim = Color(0xFFD9DBE0),
    surfaceBright = Color(0xFFFFFFFF),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF2F3F7),
    surfaceContainer = Color(0xFFECEEF2),
    surfaceContainerHigh = Color(0xFFE6E8EC),
    surfaceContainerHighest = Color(0xFFE1E2E7),
    outline = Color(0xFF74777F),
    outlineVariant = Color(0xFFC4C6D0),
    inverseSurface = Color(0xFF2E3035),
    inverseOnSurface = Color(0xFFF0F0F5),
    inversePrimary = Color(0xFFFFB59A),
    scrim = Color(0xFF000000),
    primaryFixed = Color(0xFFFFDBCF),
    onPrimaryFixed = Color(0xFF380D00),
    primaryFixedDim = Color(0xFFFFB59A),
    onPrimaryFixedVariant = Color(0xFF79310B),
    secondaryFixed = Color(0xFFFFDBCF),
    onSecondaryFixed = Color(0xFF2C160D),
    secondaryFixedDim = Color(0xFFE7BDB0),
    onSecondaryFixedVariant = Color(0xFF5D4035),
    tertiaryFixed = Color(0xFFA6F2E2),
    onTertiaryFixed = Color(0xFF00201B),
    tertiaryFixedDim = Color(0xFF8AD6C6),
    onTertiaryFixedVariant = Color(0xFF005145),
)

/**
 * Converts a dark [ColorScheme] into an AMOLED pitch-black scheme while preserving
 * subtle tonal separation across surface tiers (including `surfaceDim`, `surfaceBright`,
 * and `surfaceVariant`).
 */
fun ColorScheme.withAmoledBlack(enabled: Boolean): ColorScheme {
    if (!enabled) return this
    return copy(
        background = Color.Black,
        surface = Color.Black,
        surfaceDim = Color.Black,
        surfaceBright = lerp(surfaceBright, Color.Black, 0.45f),
        surfaceVariant = lerp(surfaceVariant, Color.Black, 0.50f),
        surfaceContainerLowest = Color.Black,
        surfaceContainerLow = lerp(surfaceContainerLow, Color.Black, 0.55f),
        surfaceContainer = lerp(surfaceContainer, Color.Black, 0.45f),
        surfaceContainerHigh = lerp(surfaceContainerHigh, Color.Black, 0.35f),
        surfaceContainerHighest = lerp(surfaceContainerHighest, Color.Black, 0.25f),
    )
}

val RunflowShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

/**
 * Android 15/16 Pixel Settings segmented card geometry:
 * 24dp outer corners, 4dp inner corners, 2dp vertical spacing between items.
 */
object SegmentedCardShapes {
    val ItemGap: Dp = 2.dp

    fun shapeForIndex(
        index: Int,
        count: Int,
        outerRadius: Dp = 24.dp,
        innerRadius: Dp = 4.dp,
    ): RoundedCornerShape = when {
        count <= 1 -> RoundedCornerShape(outerRadius)
        index == 0 -> RoundedCornerShape(
            topStart = outerRadius,
            topEnd = outerRadius,
            bottomStart = innerRadius,
            bottomEnd = innerRadius,
        )
        index == count - 1 -> RoundedCornerShape(
            topStart = innerRadius,
            topEnd = innerRadius,
            bottomStart = outerRadius,
            bottomEnd = outerRadius,
        )
        else -> RoundedCornerShape(innerRadius)
    }
}

@Composable
fun RunFlowTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    themePreset: ThemePreset = ThemePreset.ALPINE_COBALT,
    amoledBlack: Boolean = false,
    content: @Composable () -> Unit,
) {
    val effectivePreset = if (themePreset == ThemePreset.DYNAMIC && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        ThemePreset.ALPINE_COBALT
    } else {
        themePreset
    }
    val baseScheme = when (effectivePreset) {
        ThemePreset.DYNAMIC -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val context = LocalContext.current
                if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
            } else {
                if (darkTheme) alpineCobaltDark() else alpineCobaltLight()
            }
        }
        ThemePreset.RUNFLOW_ORANGE -> {
            if (darkTheme) runflowOrangeDark() else runflowOrangeLight()
        }
        ThemePreset.ALPINE_COBALT -> {
            if (darkTheme) alpineCobaltDark() else alpineCobaltLight()
        }
    }
    val colorScheme = if (darkTheme) baseScheme.withAmoledBlack(amoledBlack) else baseScheme
    val semanticColors = remember(colorScheme, effectivePreset) { createSemanticColors(colorScheme, effectivePreset) }

    val view = androidx.compose.ui.platform.LocalView.current
    androidx.compose.runtime.SideEffect {
        (view.context as? android.app.Activity)?.window?.let { window ->
            androidx.core.view.WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !darkTheme
                isAppearanceLightNavigationBars = !darkTheme
            }
        }
    }
    CompositionLocalProvider(LocalRunFlowColors provides semanticColors) {
        MaterialExpressiveTheme(
            colorScheme = colorScheme,
            shapes = RunflowShapes,
            typography = RunflowTypography,
            content = content,
        )
    }
}
