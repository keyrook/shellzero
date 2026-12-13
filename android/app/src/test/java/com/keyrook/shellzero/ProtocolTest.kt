package com.keyrook.shellzero

import com.keyrook.shellzero.core.CompactCell
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.Protocol
import com.keyrook.shellzero.ui.Themes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolTest {

    @Test
    fun parseMultilingualFrameAndStyles() {
        val json = """
            {
              "type": "frame",
              "id": "tab-1",
              "cols": 48,
              "rows": 24,
              "title": "prod-eu",
              "cursor": {"x": 4, "y": 1, "visible": true, "blinking": true, "wide_tail": false},
              "scrollbar": {"total": 120, "offset": 96, "len": 24, "at_bottom": true},
              "modes": {"alt_screen": false, "app_cursor": true, "bracketed_paste": true, "mouse_tracking": false, "mouse_sgr": false},
              "grid": [
                [
                  {"g": "ệ", "w": 0, "f": 1, "fg": 19558386},
                  {"g": "中", "w": 1, "f": 258, "fg": 19558386, "bg": 17633559},
                  {"g": "", "w": 2},
                  {"g": "🇻🇳", "w": 1},
                  {"g": "", "w": 2},
                  {"g": "م", "w": 0}
                ]
              ]
            }
        """.trimIndent()

        val ev = Protocol.parseEvent(json) as CoreEvent.Frame
        val f = ev.frame
        assertEquals("tab-1", f.sessionId)
        assertEquals(48, f.cols)
        assertEquals(24, f.rows)
        assertEquals("prod-eu", f.title)
        assertTrue(f.modes.appCursor)
        assertTrue(f.modes.bracketedPaste)
        assertFalse(f.modes.altScreen)

        val row0 = f.grid[0]
        assertEquals("ệ", row0[0].grapheme)
        assertTrue(row0[0].bold)
        assertEquals(0xFF2A6FF2.toInt(), CompactCell.toArgb(row0[0].fg))

        assertEquals("中", row0[1].grapheme)
        assertEquals(CompactCell.WIDE_DOUBLE, row0[1].wide)
        assertTrue(row0[1].italic)
        assertEquals(1, row0[1].underline)

        assertEquals(CompactCell.WIDE_SPACER_TAIL, row0[2].wide)
        assertEquals("🇻🇳", row0[3].grapheme)
        assertEquals("م", row0[5].grapheme)
    }

    @Test
    fun allTenCuratedThemesExist() {
        assertEquals(10, Themes.ALL.size)
        assertEquals("keyrook-night", Themes.byId("keyrook-night").id)
        assertTrue(Themes.byId("keyrook-paper").isLight)
        assertFalse(Themes.byId("tokyo-night").isLight)
    }
}
