package com.runflow2.app.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.runflow2.app.data.repo.ThemePreset

// Brand seeds
val AlpineCobalt = Color(0xFF1B4D9E)
val AlpineCobaltDark = Color(0xFF4D8EFF)
val BrandOrange = Color(0xFFFF6B35)
val BrandOrangeDark = Color(0xFFE55A25)
val BrandOrangeLight = Color(0xFFFF8B5E)

// Curated WCAG-verified semantic seed colors
val ChartCtl = Color(0xFF15803D)
val ChartAtl = Color(0xFFEA580C)
val ChartTsb = Color(0xFF0284C7)
val Vo2Accent = Color(0xFFD97706)
val MarathonBlue = Color(0xFF1D4ED8)

val StatusPeaked = Color(0xFF0284C7)
val StatusFresh = Color(0xFF15803D)
val StatusNeutral = Color(0xFFD97706)
val StatusFatigued = Color(0xFFEA580C)
val StatusVeryFatigued = Color(0xFFDC2626)

val SuccessGreen = Color(0xFF15803D)
val WarningAmber = Color(0xFFD97706)
val TrophyGoldLight = Color(0xFFB45309)
val TrophyGoldDark = Color(0xFFFBBF24)

// Curated HR / Power zone colors Z1..Z7 (Light & Dark WCAG-verified accents)
val ZoneColorsLight = listOf(
    Color(0xFF475569), // Z1 Recovery (Slate)
    Color(0xFF0D9488), // Z2 Endurance (Teal)
    Color(0xFF15803D), // Z3 Tempo (Emerald)
    Color(0xFFB45309), // Z4 Threshold (Amber)
    Color(0xFFC2410C), // Z5 VO2max (Orange)
    Color(0xFFDC2626), // Z6 Anaerobic (Coral Red)
    Color(0xFF991B1B), // Z7 Neuromuscular (Crimson)
)

val ZoneColorsDark = listOf(
    Color(0xFF94A3B8), // Z1 Recovery (Slate)
    Color(0xFF2DD4BF), // Z2 Endurance (Teal)
    Color(0xFF4ADE80), // Z3 Tempo (Emerald)
    Color(0xFFFBBF24), // Z4 Threshold (Amber)
    Color(0xFFFB923C), // Z5 VO2max (Orange)
    Color(0xFFF87171), // Z6 Anaerobic (Coral Red)
    Color(0xFFEF4444), // Z7 Neuromuscular (Crimson)
)

// Seed HR / Power zone colors Z1..Z7 (for Dynamic mode harmonization)
val ZoneColors = listOf(
    Color(0xFF64748B),
    Color(0xFF14B8A6),
    Color(0xFF22C55E),
    Color(0xFFF59E0B),
    Color(0xFFF97316),
    Color(0xFFEF4444),
    Color(0xFFDC2626),
)

@Immutable
data class ColorPair(
    val accent: Color,
    val onAccent: Color,
    val container: Color,
    val onContainer: Color,
)

@Immutable
data class RunFlowSemanticColors(
    val isDark: Boolean,
    val ctl: Color,
    val atl: Color,
    val tsb: Color,
    val vo2: Color,
    val marathon: Color,
    val statusPeaked: Color,
    val statusFresh: Color,
    val statusNeutral: Color,
    val statusFatigued: Color,
    val statusVeryFatigued: Color,
    val good: Color,
    val warn: Color,
    val trophy: Color,
    val zones: List<Color>,
    val zonePairs: List<ColorPair>,
    val paceGradient: List<Color>,
    val streamHr: Color,
    val streamPace: Color,
    val streamGap: Color,
    val streamElev: Color,
    val streamCadence: Color,
    val streamPower: Color,
    val primaryColor: Color,
    val harmonizeCap: Float,
) {
    fun harmonizePair(seed: Color): ColorPair = buildPair(seed, primaryColor.toLch(), isDark, harmonizeCap)
}

private fun contrastingOnColor(bg: Color): Color =
    if (bg.luminance() > 0.179f) Color(0xFF111316) else Color.White

private fun buildPair(
    seed: Color,
    primaryLch: Lch,
    isDark: Boolean,
    harmonizeCap: Float,
): ColorPair {
    val h = if (harmonizeCap > 0f) seed.toLch().harmonizedToward(primaryLch, harmonizeCap) else seed.toLch()
    return if (isDark) {
        val accent = if (harmonizeCap == 0f && seed.luminance() > 0.22f) seed else h.atTone(76f, maxChroma = 64f)
        ColorPair(
            accent = accent,
            onAccent = contrastingOnColor(accent),
            container = h.atTone(24f, maxChroma = 38f),
            onContainer = h.atTone(92f, maxChroma = 34f),
        )
    } else {
        val accent = if (harmonizeCap == 0f && seed.luminance() < 0.28f) seed else h.atTone(42f, maxChroma = 68f)
        ColorPair(
            accent = accent,
            onAccent = contrastingOnColor(accent),
            container = h.atTone(93f, maxChroma = 28f),
            onContainer = h.atTone(18f, maxChroma = 44f),
        )
    }
}

internal fun createSemanticColors(
    scheme: ColorScheme,
    preset: ThemePreset = ThemePreset.ALPINE_COBALT,
): RunFlowSemanticColors {
    val isDark = scheme.surface.luminance() < 0.5f
    val primaryLch = scheme.primary.toLch()
    val harmonizeCap = if (preset == ThemePreset.DYNAMIC) 8f else 0f

    if (harmonizeCap == 0f) {
        val zoneSeeds = if (isDark) ZoneColorsDark else ZoneColorsLight
        val zonePairs = zoneSeeds.map { buildPair(it, primaryLch, isDark, 0f) }
        val zones = zonePairs.map { it.accent }
        val paceGrad = if (isDark) {
            listOf(Color(0xFF38BDF8), Color(0xFF2DD4BF), Color(0xFF4ADE80), Color(0xFFFB923C), Color(0xFFF87171))
        } else {
            listOf(Color(0xFF0284C7), Color(0xFF0D9488), Color(0xFF15803D), Color(0xFFEA580C), Color(0xFFDC2626))
        }

        return RunFlowSemanticColors(
            isDark = isDark,
            ctl = if (isDark) Color(0xFF4ADE80) else Color(0xFF15803D),
            atl = if (isDark) Color(0xFFFB923C) else Color(0xFFEA580C),
            tsb = if (isDark) Color(0xFF38BDF8) else Color(0xFF0284C7),
            vo2 = if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309),
            marathon = if (isDark) Color(0xFF60A5FA) else Color(0xFF1D4ED8),
            statusPeaked = if (isDark) Color(0xFF38BDF8) else Color(0xFF0284C7),
            statusFresh = if (isDark) Color(0xFF4ADE80) else Color(0xFF15803D),
            statusNeutral = if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309),
            statusFatigued = if (isDark) Color(0xFFFB923C) else Color(0xFFC2410C),
            statusVeryFatigued = if (isDark) Color(0xFFF87171) else Color(0xFFDC2626),
            good = if (isDark) Color(0xFF4ADE80) else Color(0xFF15803D),
            warn = if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309),
            trophy = if (isDark) TrophyGoldDark else TrophyGoldLight,
            zones = zones,
            zonePairs = zonePairs,
            paceGradient = paceGrad,
            streamHr = if (isDark) Color(0xFFF87171) else Color(0xFFDC2626),
            streamPace = if (isDark) Color(0xFF60A5FA) else Color(0xFF1D4ED8),
            streamGap = if (isDark) Color(0xFF38BDF8) else Color(0xFF0284C7),
            streamElev = if (isDark) Color(0xFF4ADE80) else Color(0xFF15803D),
            streamCadence = if (isDark) Color(0xFFFBBF24) else Color(0xFFB45309),
            streamPower = if (isDark) Color(0xFFFB923C) else Color(0xFFEA580C),
            primaryColor = scheme.primary,
            harmonizeCap = 0f,
        )
    }

    fun accent(seed: Color): Color {
        val h = seed.toLch().harmonizedToward(primaryLch, harmonizeCap)
        return if (isDark) h.atTone(76f, maxChroma = 64f) else h.atTone(44f, maxChroma = 68f)
    }

    val zonePairs = ZoneColors.map { buildPair(it, primaryLch, isDark, harmonizeCap) }
    val zones = zonePairs.map { it.accent }
    val paceGrad = listOf(
        accent(Color(0xFF0284C7)),
        accent(Color(0xFF0D9488)),
        accent(Color(0xFF15803D)),
        accent(Color(0xFFEA580C)),
        accent(Color(0xFFDC2626)),
    )

    return RunFlowSemanticColors(
        isDark = isDark,
        ctl = accent(ChartCtl),
        atl = accent(ChartAtl),
        tsb = accent(ChartTsb),
        vo2 = accent(Vo2Accent),
        marathon = accent(MarathonBlue),
        statusPeaked = accent(StatusPeaked),
        statusFresh = accent(StatusFresh),
        statusNeutral = accent(StatusNeutral),
        statusFatigued = accent(StatusFatigued),
        statusVeryFatigued = accent(StatusVeryFatigued),
        good = accent(SuccessGreen),
        warn = accent(WarningAmber),
        trophy = accent(if (isDark) TrophyGoldDark else TrophyGoldLight),
        zones = zones,
        zonePairs = zonePairs,
        paceGradient = paceGrad,
        streamHr = accent(Color(0xFFDC2626)),
        streamPace = accent(Color(0xFF1D4ED8)),
        streamGap = accent(Color(0xFF0284C7)),
        streamElev = accent(Color(0xFF15803D)),
        streamCadence = accent(Color(0xFFD97706)),
        streamPower = accent(Color(0xFFEA580C)),
        primaryColor = scheme.primary,
        harmonizeCap = harmonizeCap,
    )
}

val LocalRunFlowColors = staticCompositionLocalOf {
    createSemanticColors(alpineCobaltDark(), ThemePreset.ALPINE_COBALT)
}

val MaterialTheme.semanticColors: RunFlowSemanticColors
    @Composable
    @ReadOnlyComposable
    get() = LocalRunFlowColors.current
