package com.runflow2.app.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import com.runflow2.app.data.repo.ThemePreset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.max
import kotlin.math.min

class ThemeContrastTest {

    private fun contrastRatio(fg: Color, bg: Color): Double {
        val l1 = fg.luminance().toDouble()
        val l2 = bg.luminance().toDouble()
        val lighter = max(l1, l2)
        val darker = min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }

    @Test
    fun presetSchemesMeetWcagContrastAndHaveNoPurpleLeakage() {
        val schemes = listOf(
            "AlpineLight" to alpineCobaltLight(),
            "AlpineDark" to alpineCobaltDark(),
            "AlpineAmoled" to alpineCobaltDark().withAmoledBlack(true),
            "OrangeLight" to runflowOrangeLight(),
            "OrangeDark" to runflowOrangeDark(),
            "OrangeAmoled" to runflowOrangeDark().withAmoledBlack(true),
        )
        for ((name, scheme) in schemes) {
            assertTrue("$name onPrimary/primary", contrastRatio(scheme.onPrimary, scheme.primary) >= 4.5)
            assertTrue("$name onSecondary/secondary", contrastRatio(scheme.onSecondary, scheme.secondary) >= 4.5)
            assertTrue("$name onTertiary/tertiary", contrastRatio(scheme.onTertiary, scheme.tertiary) >= 4.5)
            assertTrue("$name onSurface/surface", contrastRatio(scheme.onSurface, scheme.surface) >= 7.0)
            assertTrue("$name onSurfaceVariant/surface", contrastRatio(scheme.onSurfaceVariant, scheme.surface) >= 4.5)
            assertTrue("$name onPrimaryContainer/primaryContainer", contrastRatio(scheme.onPrimaryContainer, scheme.primaryContainer) >= 4.5)
            assertTrue("$name onError/error", contrastRatio(scheme.onError, scheme.error) >= 4.5)
            assertTrue("$name onErrorContainer/errorContainer", contrastRatio(scheme.onErrorContainer, scheme.errorContainer) >= 4.5)
            assertTrue("$name inverseOnSurface/inverseSurface", contrastRatio(scheme.inverseOnSurface, scheme.inverseSurface) >= 4.5)
            assertTrue("$name onPrimaryFixed/primaryFixed", contrastRatio(scheme.onPrimaryFixed, scheme.primaryFixed) >= 4.5)
            assertTrue("$name onPrimaryFixedVariant/primaryFixedDim", contrastRatio(scheme.onPrimaryFixedVariant, scheme.primaryFixedDim) >= 4.5)
            assertTrue("$name onSecondaryFixed/secondaryFixed", contrastRatio(scheme.onSecondaryFixed, scheme.secondaryFixed) >= 4.5)
            assertTrue("$name onTertiaryFixed/tertiaryFixed", contrastRatio(scheme.onTertiaryFixed, scheme.tertiaryFixed) >= 4.5)
            assertEquals("$name surfaceTint equals primary", scheme.primary, scheme.surfaceTint)
            // Ensure M3 default purple tokens never leaked into fixed tokens
            assertNotEquals("$name primaryFixed not default purple", Color(0xFFEADDFF), scheme.primaryFixed)
            assertNotEquals("$name secondaryFixed not default purple", Color(0xFFE8DEF8), scheme.secondaryFixed)
            assertNotEquals("$name tertiaryFixed not default purple", Color(0xFFFFD8E4), scheme.tertiaryFixed)
        }
    }

    @Test
    fun amoledBlackDarkensAllSurfaceTiers() {
        val darkSchemes = listOf(
            "AlpineDark" to alpineCobaltDark(),
            "OrangeDark" to runflowOrangeDark(),
        )
        for ((name, dark) in darkSchemes) {
            val amoled = dark.withAmoledBlack(true)
            assertEquals("$name background", Color.Black, amoled.background)
            assertEquals("$name surface", Color.Black, amoled.surface)
            assertEquals("$name surfaceDim", Color.Black, amoled.surfaceDim)
            assertEquals("$name surfaceContainerLowest", Color.Black, amoled.surfaceContainerLowest)
            assertTrue("$name surfaceVariant darkened", amoled.surfaceVariant.luminance() < dark.surfaceVariant.luminance())
            assertTrue("$name surfaceBright darkened", amoled.surfaceBright.luminance() < dark.surfaceBright.luminance())
            assertTrue("$name surfaceContainerLow darkened", amoled.surfaceContainerLow.luminance() < dark.surfaceContainerLow.luminance())
            assertTrue("$name surfaceContainer darkened", amoled.surfaceContainer.luminance() < dark.surfaceContainer.luminance())
            assertTrue("$name surfaceContainerHigh darkened", amoled.surfaceContainerHigh.luminance() < dark.surfaceContainerHigh.luminance())
            assertTrue("$name surfaceContainerHighest darkened", amoled.surfaceContainerHighest.luminance() < dark.surfaceContainerHighest.luminance())
            assertTrue(
                "$name monotonic container tiers",
                amoled.surfaceContainerLowest.luminance() <= amoled.surfaceContainerLow.luminance() &&
                    amoled.surfaceContainerLow.luminance() <= amoled.surfaceContainer.luminance() &&
                    amoled.surfaceContainer.luminance() <= amoled.surfaceContainerHigh.luminance() &&
                    amoled.surfaceContainerHigh.luminance() <= amoled.surfaceContainerHighest.luminance(),
            )
        }
    }

    @Test
    fun semanticColorsHaveDistinctZonesAndAccessiblePairs() {
        val schemePairs = listOf(
            ThemePreset.ALPINE_COBALT to listOf(alpineCobaltLight(), alpineCobaltDark()),
            ThemePreset.RUNFLOW_ORANGE to listOf(runflowOrangeLight(), runflowOrangeDark()),
            ThemePreset.DYNAMIC to listOf(alpineCobaltLight(), alpineCobaltDark()),
        )
        for ((preset, schemes) in schemePairs) {
            for (scheme in schemes) {
                val sem = createSemanticColors(scheme, preset)
                assertEquals(7, sem.zones.size)
                assertEquals("zones must be distinct for $preset", 7, sem.zones.toSet().size)
                assertEquals(7, sem.zonePairs.size)
                assertEquals(5, sem.paceGradient.size)
                for (pair in sem.zonePairs) {
                    assertTrue(
                        "$preset zone onAccent contrast >= 4.5",
                        contrastRatio(pair.onAccent, pair.accent) >= 4.5,
                    )
                    assertTrue(
                        "$preset zone onContainer contrast >= 4.5",
                        contrastRatio(pair.onContainer, pair.container) >= 4.5,
                    )
                }
            }
        }
    }
}
