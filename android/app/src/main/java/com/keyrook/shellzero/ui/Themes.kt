package com.keyrook.shellzero.ui

import android.graphics.Color

data class TerminalTheme(
    val id: String,
    val name: String,
    val isLight: Boolean,
    val bg: Int,
    val bar: Int,
    val surface: Int,
    val border: Int,
    val fg: Int,
    val muted: Int,
    val cursor: Int,
    val accent: Int,
    val selection: Int,
)

object Themes {
    val ALL: List<TerminalTheme> = listOf(
        // 1. Official Keyrook Dark — warm espresso/charcoal tokens from keyrook-brand/src/tokens.ts
        TerminalTheme(
            id = "keyrook-night",
            name = "Keyrook Night",
            isLight = false,
            bg = KeyrookTokens.NEUTRAL_950,       // #161513
            bar = KeyrookTokens.NEUTRAL_900,      // #1F1D1A
            surface = KeyrookTokens.NEUTRAL_800,  // #2A2723
            border = KeyrookTokens.NEUTRAL_700,   // #3D3933
            fg = KeyrookTokens.PAPER,             // #FAF7F0
            muted = KeyrookTokens.NEUTRAL_400,    // #A59E91
            cursor = KeyrookTokens.BLUE_300,      // #99B7F2
            accent = KeyrookTokens.BLUE_500,      // #3465CE
            selection = 0x4799B7F2.toInt(),
        ),
        // 2. Official Keyrook Light — archival paper & warm ink tokens from keyrook-brand/src/tokens.ts
        TerminalTheme(
            id = "keyrook-paper",
            name = "Keyrook Paper",
            isLight = true,
            bg = KeyrookTokens.PAPER,             // #FAF7F0
            bar = KeyrookTokens.NEUTRAL_100,      // #F2EDE3
            surface = KeyrookTokens.NEUTRAL_0,    // #FFFFFF
            border = KeyrookTokens.NEUTRAL_200,   // #E5DFD3
            fg = KeyrookTokens.INK,               // #1E1C19
            muted = KeyrookTokens.NEUTRAL_600,    // #5A554C
            cursor = KeyrookTokens.BLUE_500,      // #3465CE
            accent = KeyrookTokens.BLUE_600,      // #2A54AF
            selection = 0x383465CE.toInt(),
        ),
        TerminalTheme(
            id = "tokyo",
            name = "Tokyo Night",
            isLight = false,
            bg = 0xFF1A1B26.toInt(),
            bar = 0xFF1F2335.toInt(),
            surface = 0xFF24283B.toInt(),
            border = 0xFF343B58.toInt(),
            fg = 0xFFC0CAF5.toInt(),
            muted = 0xFF7AA2F7.toInt(),
            cursor = 0xFF7AA2F7.toInt(),
            accent = 0xFF7AA2F7.toInt(),
            selection = 0x447AA2F7.toInt(),
        ),
        TerminalTheme(
            id = "catppuccin",
            name = "Catppuccin Mocha",
            isLight = false,
            bg = 0xFF1E1E2E.toInt(),
            bar = 0xFF181825.toInt(),
            surface = 0xFF28283B.toInt(),
            border = 0xFF3B3B55.toInt(),
            fg = 0xFFCDD6F4.toInt(),
            muted = 0xFF9399B2.toInt(),
            cursor = 0xFFF5E0DC.toInt(),
            accent = 0xFF89B4FA.toInt(),
            selection = 0x4489B4FA.toInt(),
        ),
        TerminalTheme(
            id = "dracula",
            name = "Dracula",
            isLight = false,
            bg = 0xFF282A36.toInt(),
            bar = 0xFF21222C.toInt(),
            surface = 0xFF2C2F3E.toInt(),
            border = 0xFF44475A.toInt(),
            fg = 0xFFF8F8F2.toInt(),
            muted = 0xFF9AA5CE.toInt(),
            cursor = 0xFFBD93F9.toInt(),
            accent = 0xFFBD93F9.toInt(),
            selection = 0x44BD93F9.toInt(),
        ),
        TerminalTheme(
            id = "nord",
            name = "Nord",
            isLight = false,
            bg = 0xFF2E3440.toInt(),
            bar = 0xFF272C36.toInt(),
            surface = 0xFF3B4252.toInt(),
            border = 0xFF4C566A.toInt(),
            fg = 0xFFECEFF4.toInt(),
            muted = 0xFF88C0D0.toInt(),
            cursor = 0xFF88C0D0.toInt(),
            accent = 0xFF88C0D0.toInt(),
            selection = 0x4488C0D0.toInt(),
        ),
        TerminalTheme(
            id = "gruvbox",
            name = "Gruvbox Dark",
            isLight = false,
            bg = 0xFF282828.toInt(),
            bar = 0xFF1D2021.toInt(),
            surface = 0xFF32302F.toInt(),
            border = 0xFF504945.toInt(),
            fg = 0xFFEBDBB2.toInt(),
            muted = 0xFFA89984.toInt(),
            cursor = 0xFFFABD2F.toInt(),
            accent = 0xFFFABD2F.toInt(),
            selection = 0x44FABD2F.toInt(),
        ),
        TerminalTheme(
            id = "solarized",
            name = "Solarized Dark",
            isLight = false,
            bg = 0xFF002B36.toInt(),
            bar = 0xFF00212B.toInt(),
            surface = 0xFF073642.toInt(),
            border = 0xFF1A4A57.toInt(),
            fg = 0xFF93A1A1.toInt(),
            muted = 0xFF839496.toInt(),
            cursor = 0xFF2AA198.toInt(),
            accent = 0xFF2AA198.toInt(),
            selection = 0x442AA198.toInt(),
        ),
        TerminalTheme(
            id = "dark",
            name = "Pure Black (OLED)",
            isLight = false,
            bg = 0xFF000000.toInt(),
            bar = 0xFF0C0B0A.toInt(),
            surface = KeyrookTokens.NEUTRAL_950,
            border = KeyrookTokens.NEUTRAL_800,
            fg = KeyrookTokens.PAPER,
            muted = KeyrookTokens.NEUTRAL_400,
            cursor = KeyrookTokens.BLUE_300,
            accent = KeyrookTokens.BLUE_500,
            selection = 0x4799B7F2.toInt(),
        ),
        TerminalTheme(
            id = "light",
            name = "Crisp Light",
            isLight = true,
            bg = 0xFFFFFFFF.toInt(),
            bar = 0xFFF4F6F9.toInt(),
            surface = 0xFFFFFFFF.toInt(),
            border = 0xFFD8DFE8.toInt(),
            fg = KeyrookTokens.INK,
            muted = 0xFF5A6475.toInt(),
            cursor = KeyrookTokens.BLUE_500,
            accent = KeyrookTokens.BLUE_600,
            selection = 0x333465CE.toInt(),
        ),
    )

    // Every selectable accent holds >= 4.5:1 WCAG AA contrast with KeyrookTokens.contrastTextOn().
    val ACCENTS: List<Pair<String, String>> = listOf(
        "Auto" to "",
        "Keyrook Blue" to "#3465CE",
        "Keyrook Green" to "#2E9D57",
        "Keyrook Yellow" to "#ECAE1A",
        "Keyrook Red" to "#BD3B2E",
        "Cyan" to "#58D1EB",
        "Lavender" to "#CBA6F7",
    )

    private val LEGACY_THEME_ALIASES = mapOf(
        "tokyo-night" to "tokyo",
        "catppuccin-mocha" to "catppuccin",
        "gruvbox-dark" to "gruvbox",
        "solarized-dark" to "solarized",
    )

    fun canonicalId(id: String): String = LEGACY_THEME_ALIASES[id] ?: id

    fun byId(id: String): TerminalTheme {
        val norm = canonicalId(id)
        return ALL.firstOrNull { it.id == norm } ?: ALL.first()
    }

    /** Resolves user accent override; empty string or legacy off-brand hex uses [theme.accent]. */
    fun resolveAccent(theme: TerminalTheme, accentHex: String): Int {
        val trimmed = accentHex.trim()
        if (trimmed.isEmpty() || trimmed.equals("#296FF2", ignoreCase = true)) {
            return theme.accent
        }
        return parseHexOr(trimmed, theme.accent)
    }

    /**
     * Resolves terminal cursor color while guaranteeing >= 3.0:1 non-text contrast (WCAG 1.4.11)
     * against [theme.bg] (e.g., darkening bright Yellow on Keyrook Paper / Crisp Light).
     */
    fun resolveCursor(theme: TerminalTheme, accentHex: String): Int {
        val trimmed = accentHex.trim()
        val candidate = if (trimmed.isEmpty() || trimmed.equals("#296FF2", ignoreCase = true)) {
            theme.cursor
        } else {
            parseHexOr(trimmed, theme.cursor)
        }
        if (KeyrookTokens.contrastRatio(candidate, theme.bg) >= 3.0) {
            return candidate
        }
        if (trimmed.equals("#ECAE1A", ignoreCase = true) && theme.isLight) {
            return KeyrookTokens.YELLOW_800
        }
        return theme.cursor
    }

    internal fun parseHexOr(hex: String, fallback: Int): Int {
        val clean = hex.trim().removePrefix("#")
        if (clean.length == 6 || clean.length == 8) {
            val parsed = clean.toLongOrNull(16)
            if (parsed != null) {
                return if (clean.length == 6) (0xFF000000L or parsed).toInt() else parsed.toInt()
            }
        }
        return try {
            Color.parseColor(hex)
        } catch (_: Throwable) {
            fallback
        }
    }
}
