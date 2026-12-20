package com.keyrook.shellzero.ui

import kotlin.math.pow

/**
 * Official Keyrook Design System tokens mirrored 1:1 from `keyrook-brand/src/tokens.ts`.
 * Pure ARGB Int constants (zero runtime string parsing; identical on Android & JVM unit tests).
 * Warm charcoal ink on archival paper + 4 shifted crayons with WCAG 4.5:1 role pairs.
 */
object KeyrookTokens {
    const val WHITE: Int = 0xFFFFFFFF.toInt()

    // Ink & paper
    const val INK: Int = 0xFF1E1C19.toInt()
    const val PAPER: Int = 0xFFFAF7F0.toInt()

    // Warm neutrals
    const val NEUTRAL_0: Int = 0xFFFFFFFF.toInt()
    const val NEUTRAL_50: Int = 0xFFFAF7F0.toInt()
    const val NEUTRAL_100: Int = 0xFFF2EDE3.toInt()
    const val NEUTRAL_200: Int = 0xFFE5DFD3.toInt()
    const val NEUTRAL_300: Int = 0xFFCFC8B9.toInt()
    const val NEUTRAL_400: Int = 0xFFA59E91.toInt()
    const val NEUTRAL_500: Int = 0xFF7B746A.toInt()
    const val NEUTRAL_600: Int = 0xFF5A554C.toInt()
    const val NEUTRAL_700: Int = 0xFF3D3933.toInt()
    const val NEUTRAL_800: Int = 0xFF2A2723.toInt()
    const val NEUTRAL_900: Int = 0xFF1F1D1A.toInt()
    const val NEUTRAL_950: Int = 0xFF161513.toInt()

    // Keyrook Blue (acts)
    const val BLUE_300: Int = 0xFF99B7F2.toInt()
    const val BLUE_400: Int = 0xFF6B94E6.toInt()
    const val BLUE_500: Int = 0xFF3465CE.toInt()
    const val BLUE_600: Int = 0xFF2A54AF.toInt()

    // Keyrook Red (warns)
    const val RED_300: Int = 0xFFF1A097.toInt()
    const val RED_500: Int = 0xFFDD4839.toInt()
    const val RED_600: Int = 0xFFBD3B2E.toInt()

    // Keyrook Yellow (asks for care)
    const val YELLOW_300: Int = 0xFFF7D681.toInt()
    const val YELLOW_500: Int = 0xFFECAE1A.toInt()
    const val YELLOW_800: Int = 0xFF856012.toInt()

    // Keyrook Green (confirms)
    const val GREEN_300: Int = 0xFF8BD1A4.toInt()
    const val GREEN_500: Int = 0xFF2E9D57.toInt()
    const val GREEN_700: Int = 0xFF237140.toInt()

    // Canonical radii (`SKETCH_RADIUS` / `SKETCH_RADIUS_SMALL`)
    const val RADIUS_CARD_DP: Int = 12
    const val RADIUS_CONTROL_DP: Int = 8

    // Role text colors (guaranteed >= 4.5:1 against page/surface per `ROLES` in tokens.ts)
    fun actionText(isLight: Boolean): Int = if (isLight) BLUE_600 else BLUE_300
    fun dangerText(isLight: Boolean): Int = if (isLight) RED_600 else RED_300
    fun warningText(isLight: Boolean): Int = if (isLight) YELLOW_800 else YELLOW_300
    fun successText(isLight: Boolean): Int = if (isLight) GREEN_700 else GREEN_300

    // Role button fills (all >= 5.3:1 with WHITE)
    fun actionFill(isLight: Boolean): Int = if (isLight) BLUE_600 else BLUE_500
    const val DANGER_FILL: Int = RED_600
    const val SUCCESS_FILL: Int = GREEN_700

    /**
     * Computes exact WCAG 2.1 relative luminance and picks WHITE (#FFFFFF) or warm Keyrook INK (#1E1C19)
     * — whichever delivers higher contrast on [bgColor]. Eliminates low-contrast labels on
     * Yellow, Cyan, Green, and light accents.
     */
    fun contrastTextOn(bgColor: Int): Int {
        val lumBg = relativeLuminance(bgColor)
        val lumWhite = 1.0
        val lumInk = relativeLuminance(INK)
        val ratioWhite = (lumWhite + 0.05) / (lumBg + 0.05)
        val ratioInk = (lumBg + 0.05) / (lumInk + 0.05)
        return if (ratioInk >= ratioWhite) INK else WHITE
    }

    internal fun contrastRatio(fgColor: Int, bgColor: Int): Double {
        val l1 = relativeLuminance(fgColor)
        val l2 = relativeLuminance(bgColor)
        val hi = maxOf(l1, l2)
        val lo = minOf(l1, l2)
        return (hi + 0.05) / (lo + 0.05)
    }

    private fun relativeLuminance(color: Int): Double {
        fun lin(ch: Int): Double {
            val s = ch / 255.0
            return if (s <= 0.04045) s / 12.92 else ((s + 0.055) / 1.055).pow(2.4)
        }
        val r = (color ushr 16) and 0xFF
        val g = (color ushr 8) and 0xFF
        val b = color and 0xFF
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
    }
}
