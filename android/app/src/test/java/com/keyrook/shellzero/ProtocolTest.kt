package com.keyrook.shellzero

import com.keyrook.shellzero.core.CompactCell
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.Protocol
import com.keyrook.shellzero.core.SshHostProfile
import com.keyrook.shellzero.core.SshRequestData
import com.keyrook.shellzero.ui.KeyrookTokens
import com.keyrook.shellzero.ui.TerminalView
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

    @Test
    fun searchResultPreservesIndexZero() {
        val json = """{"type":"search_result","id":"t1","search_total":4,"search_index":0}"""
        val ev = Protocol.parseEvent(json) as CoreEvent.SearchResult
        assertEquals("t1", ev.sessionId)
        assertEquals(4, ev.total)
        assertEquals(0, ev.selectedIndex)
    }

    @Test
    fun hostKeyPromptParsesUnknownAndChangedStatus() {
        val changedJson = """
            {
              "type": "hostkey_prompt",
              "id": "ssh-1",
              "host": "prod.example.com:22",
              "fingerprint": "SHA256:newKeyFp",
              "key_type": "ssh-ed25519",
              "hostkey_status": "changed",
              "expected_key": "ssh-ed25519 SHA256:oldKeyFp"
            }
        """.trimIndent()
        val ev = Protocol.parseEvent(changedJson) as CoreEvent.HostKeyRequired
        assertEquals("changed", ev.prompt.status)
        assertEquals("ssh-ed25519 SHA256:oldKeyFp", ev.prompt.expectedKey)
        assertEquals("SHA256:newKeyFp", ev.prompt.fingerprint)
    }

    @Test
    fun logExportedParsesFilePath() {
        val json = """{"type":"log_exported","id":"t1","export_path":"/cache/exports/log.txt","export_bytes":2048000}"""
        val ev = Protocol.parseEvent(json) as CoreEvent.LogExported
        assertEquals("/cache/exports/log.txt", ev.exportPath)
        assertEquals(2048000, ev.exportBytes)
    }

    @Test
    fun jumpHostExtractionAndIpLiteralChecks() {
        assertEquals("bastion.example.com", CoreEngine.extractHostFromJump("ops@bastion.example.com:2222"))
        assertEquals("2001:db8::1", CoreEngine.extractHostFromJump("ops@[2001:db8::1]:22"))
        assertTrue(CoreEngine.isIpLiteral("192.168.1.10"))
        assertTrue(CoreEngine.isIpLiteral("2001:db8::1"))
        assertFalse(CoreEngine.isIpLiteral("prod.example.com"))
    }

    @Test
    fun unicodeSafeDeletionNeverSplitsSurrogatePairs() {
        val text = "a🚀b" // 'a' (1) + '🚀' (2 UTF-16 units) + 'b' (1)
        assertEquals("a🚀", TerminalView.dropLastCodePoints(text, 1))
        assertEquals("a", TerminalView.dropLastCodePoints(text, 2))
        // Slicing 2 UTF-16 units from "a🚀b" lands inside '🚀'; safe helper backs up cleanly to "a".
        assertEquals("a", TerminalView.dropLastUtf16Safe(text, 2))
    }

    @Test
    fun bidiRowMapFastPathsLtrAndReordersRtlRuns() {
        val ltr = arrayOf(
            CompactCell("A", 0, 0, 0, 0, 0),
            CompactCell("B", 0, 0, 0, 0, 0),
            CompactCell("中", 1, 0, 0, 0, 0),
            CompactCell("", 2, 0, 0, 0, 0),
        )
        assertEquals(null, TerminalView.computeRowBiDiMap(ltr))

        // Mixed LTR prefix "hi " + Arabic RTL "مرح" -> Arabic characters reverse visually
        val mixed = arrayOf(
            CompactCell("h", 0, 0, 0, 0, 0),
            CompactCell("i", 0, 0, 0, 0, 0),
            CompactCell(" ", 0, 0, 0, 0, 0),
            CompactCell("م", 0, 0, 0, 0, 0), // logical 3
            CompactCell("ر", 0, 0, 0, 0, 0), // logical 4
            CompactCell("ح", 0, 0, 0, 0, 0), // logical 5
        )
        val map = TerminalView.computeRowBiDiMap(mixed)!!
        assertEquals(0, map.logicalToVisual[0])
        assertEquals(1, map.logicalToVisual[1])
        assertEquals(2, map.logicalToVisual[2])
        // In visual order: logical 5 ('ح') is left-most of the RTL span (visual 3), logical 3 ('م') is visual 5
        assertEquals(5, map.logicalToVisual[3])
        assertEquals(4, map.logicalToVisual[4])
        assertEquals(3, map.logicalToVisual[5])
        assertTrue(map.isRtlVisual[3])
        assertTrue(map.isRtlVisual[4])
        assertTrue(map.isRtlVisual[5])
        assertFalse(map.isRtlVisual[0])

        // Double-width full-width neutral inside RTL run ("א！ב"):
        // head MUST stay visually to the LEFT of its spacer tail even at odd BiDi level!
        val rtlWithWide = arrayOf(
            CompactCell("א", 0, 0, 0, 0, 0), // logical 0
            CompactCell("！", 1, 0, 0, 0, 0), // logical 1 (WIDE_DOUBLE)
            CompactCell("", 2, 0, 0, 0, 0),   // logical 2 (WIDE_SPACER_TAIL)
            CompactCell("ב", 0, 0, 0, 0, 0), // logical 3
        )
        val wideMap = TerminalView.computeRowBiDiMap(rtlWithWide)!!
        assertEquals(0, wideMap.logicalToVisual[3]) // 'ב' at visual 0
        assertEquals(1, wideMap.logicalToVisual[1]) // '！' head at visual 1 (left of tail!)
        assertEquals(2, wideMap.logicalToVisual[2]) // '！' tail at visual 2
        assertEquals(3, wideMap.logicalToVisual[0]) // 'א' at visual 3

        // Supplementary neutral emoji inside RTL run ("א😀ב"): emoji stays neutral so א and ב reverse!
        val rtlWithEmoji = arrayOf(
            CompactCell("א", 0, 0, 0, 0, 0),  // logical 0
            CompactCell("😀", 1, 0, 0, 0, 0), // logical 1 (WIDE_DOUBLE)
            CompactCell("", 2, 0, 0, 0, 0),   // logical 2 (WIDE_SPACER_TAIL)
            CompactCell("ב", 0, 0, 0, 0, 0),  // logical 3
        )
        val emojiMap = TerminalView.computeRowBiDiMap(rtlWithEmoji)!!
        assertEquals(0, emojiMap.logicalToVisual[3]) // 'ב' at visual 0
        assertEquals(1, emojiMap.logicalToVisual[1]) // '😀' head at visual 1
        assertEquals(2, emojiMap.logicalToVisual[2]) // '😀' tail at visual 2
        assertEquals(3, emojiMap.logicalToVisual[0]) // 'א' at visual 3

        // Supplementary European digits inside RTL ("א𝟙𝟚ב"): 𝟙 stays to the LEFT of 𝟚 (level 2)!
        val rtlWithSuppDigits = arrayOf(
            CompactCell("א", 0, 0, 0, 0, 0),  // logical 0
            CompactCell("𝟙", 0, 0, 0, 0, 0),  // logical 1 (U+1D7D9 EN)
            CompactCell("𝟚", 0, 0, 0, 0, 0),  // logical 2 (U+1D7DA EN)
            CompactCell("ב", 0, 0, 0, 0, 0),  // logical 3
        )
        val digitMap = TerminalView.computeRowBiDiMap(rtlWithSuppDigits)!!
        assertEquals(0, digitMap.logicalToVisual[3]) // 'ב' at visual 0
        assertEquals(1, digitMap.logicalToVisual[1]) // '𝟙' at visual 1 (left of '𝟚'!)
        assertEquals(2, digitMap.logicalToVisual[2]) // '𝟚' at visual 2
        assertEquals(3, digitMap.logicalToVisual[0]) // 'א' at visual 3
    }

    @Test
    fun keyrookBrandTokensAndWcagContrastMeetSpec() {
        val night = Themes.byId("keyrook-night")
        assertEquals(KeyrookTokens.NEUTRAL_950, night.bg)
        assertEquals(KeyrookTokens.NEUTRAL_900, night.bar)
        assertEquals(KeyrookTokens.NEUTRAL_800, night.surface)
        assertEquals(KeyrookTokens.NEUTRAL_700, night.border)
        assertEquals(KeyrookTokens.PAPER, night.fg)
        assertEquals(KeyrookTokens.BLUE_500, night.accent)

        val paper = Themes.byId("keyrook-paper")
        assertTrue(paper.isLight)
        assertEquals(KeyrookTokens.PAPER, paper.bg)
        assertEquals(KeyrookTokens.NEUTRAL_100, paper.bar)
        assertEquals(KeyrookTokens.NEUTRAL_0, paper.surface)
        assertEquals(KeyrookTokens.NEUTRAL_200, paper.border)
        assertEquals(KeyrookTokens.INK, paper.fg)
        assertEquals(KeyrookTokens.BLUE_600, paper.accent)

        // Legacy theme ID aliases migrate cleanly to extension-aligned canonical IDs
        assertEquals("tokyo", Themes.byId("tokyo-night").id)
        assertEquals("catppuccin", Themes.byId("catppuccin-mocha").id)
        assertEquals("gruvbox", Themes.byId("gruvbox-dark").id)
        assertEquals("solarized", Themes.byId("solarized-dark").id)

        // Every selectable accent preset & Keyrook role fill achieves >= 4.5:1 WCAG AA contrast
        val fills = mutableListOf(
            KeyrookTokens.BLUE_500,
            KeyrookTokens.BLUE_600,
            KeyrookTokens.GREEN_500,
            KeyrookTokens.GREEN_700,
            KeyrookTokens.YELLOW_500,
            KeyrookTokens.RED_600,
            KeyrookTokens.DANGER_FILL,
            KeyrookTokens.SUCCESS_FILL,
        )
        for ((_, hex) in Themes.ACCENTS) {
            if (hex.isNotEmpty()) {
                fills.add(Themes.parseHexOr(hex, KeyrookTokens.BLUE_500))
            }
        }
        for (bg in fills) {
            val fg = KeyrookTokens.contrastTextOn(bg)
            assertTrue(
                "Expected >= 4.5:1 contrast on 0x${bg.toUInt().toString(16)}",
                KeyrookTokens.contrastRatio(fg, bg) >= 4.5
            )
        }

        // Terminal cursor ALWAYS holds >= 3.0:1 WCAG 1.4.11 non-text contrast on light & dark themes
        for (t in listOf(night, paper)) {
            for ((_, hex) in Themes.ACCENTS) {
                val cur = Themes.resolveCursor(t, hex)
                assertTrue(
                    "Expected >= 3.0:1 cursor contrast for ${t.id} + $hex",
                    KeyrookTokens.contrastRatio(cur, t.bg) >= 3.0
                )
            }
        }

        // Role text colors hold >= 4.5:1 on both Keyrook Paper (light) and Keyrook Night (dark) surfaces
        for (roleFg in listOf(
            KeyrookTokens.actionText(true),
            KeyrookTokens.dangerText(true),
            KeyrookTokens.warningText(true),
            KeyrookTokens.successText(true),
        )) {
            assertTrue(KeyrookTokens.contrastRatio(roleFg, paper.bg) >= 4.5)
            assertTrue(KeyrookTokens.contrastRatio(roleFg, paper.surface) >= 4.5)
        }
        for (roleFg in listOf(
            KeyrookTokens.actionText(false),
            KeyrookTokens.dangerText(false),
            KeyrookTokens.warningText(false),
            KeyrookTokens.successText(false),
        )) {
            assertTrue(KeyrookTokens.contrastRatio(roleFg, night.bg) >= 4.5)
            assertTrue(KeyrookTokens.contrastRatio(roleFg, night.surface) >= 4.5)
        }
    }

    @Test
    fun parsesInputAckKeyInspectedAndAuthPromptEvents() {
        val ack = Protocol.parseEvent("""{"type":"input_ack","id":"t1","seq":42,"ok":true}""") as CoreEvent.InputAck
        assertEquals("t1", ack.sessionId)
        assertEquals(42L, ack.seq)
        assertTrue(ack.ok)

        val keyEv = Protocol.parseEvent(
            """{"type":"key_inspected","id":"req-1","key_type":"ssh-ed25519","fingerprint":"SHA256:abc","public_key":"ssh-ed25519 AAAA","encrypted":true}"""
        ) as CoreEvent.KeyInspected
        assertEquals("req-1", keyEv.key.requestId)
        assertEquals("ssh-ed25519", keyEv.key.keyType)
        assertEquals("SHA256:abc", keyEv.key.fingerprint)
        assertTrue(keyEv.key.encrypted)

        val chal = Protocol.parseEvent(
            """{"type":"auth_prompt","id":"ssh-1","host":"ProxyJump · ops@bastion:22","challenge_id":"chal-7","name":"2FA","instruction":"Enter code","questions":[{"prompt":"Verification code: ","echo":true},{"prompt":"PIN: ","echo":false}]}"""
        ) as CoreEvent.AuthPrompt
        assertEquals("ssh-1", chal.prompt.sessionId)
        assertEquals("ProxyJump · ops@bastion:22", chal.prompt.host)
        assertEquals("chal-7", chal.prompt.challengeId)
        assertEquals(2, chal.prompt.questions.size)
        assertTrue(chal.prompt.questions[0].echo)
        assertFalse(chal.prompt.questions[1].echo)
    }

    @Test
    fun hardwareKeyEncodersHonorAppCursorAndModifiers() {
        assertEquals("\u001b[A", String(TerminalView.encodeCsiLetter('A', appCursor = false, ctrl = false, alt = false, shift = false)))
        assertEquals("\u001bOA", String(TerminalView.encodeCsiLetter('A', appCursor = true, ctrl = false, alt = false, shift = false)))
        assertEquals("\u001b[1;5C", String(TerminalView.encodeCsiLetter('C', appCursor = true, ctrl = true, alt = false, shift = false)))
        assertEquals("\u001b[3;3~", String(TerminalView.encodeCsiTilde(3, ctrl = false, alt = true, shift = false)))
        assertEquals("\u001bOP", String(TerminalView.encodeSs3Function('P', ctrl = false, alt = false, shift = false)))
        assertEquals("\u001b[1;2P", String(TerminalView.encodeSs3Function('P', ctrl = false, alt = false, shift = true)))
    }

    @Test
    fun parsesCliSshRequestClipboardAndOpenUrlEventsAndResolvesSavedHosts() {
        val sshEv = Protocol.parseEvent(
            """{"type":"ssh_request","id":"loc-1","ssh_request":{"target":"deploy@10.0.0.5","user":"deploy","host":"10.0.0.5","port":2222,"proxy_jump":"ops@bastion","key_name":"prod-key"}}"""
        ) as CoreEvent.SshRequest
        assertEquals("loc-1", sshEv.request.sessionId)
        assertEquals("deploy", sshEv.request.user)
        assertEquals("10.0.0.5", sshEv.request.host)
        assertEquals(2222, sshEv.request.port)
        assertEquals("ops@bastion", sshEv.request.proxyJump)
        assertEquals("prod-key", sshEv.request.keyName)

        val clipEv = Protocol.parseEvent(
            """{"type":"local_clipboard","id":"loc-1","text":"ssh-ed25519 AAAA"}"""
        ) as CoreEvent.LocalClipboardCopy
        assertEquals("loc-1", clipEv.sessionId)
        assertEquals("ssh-ed25519 AAAA", clipEv.text)

        val urlEv = Protocol.parseEvent(
            """{"type":"open_url","id":"loc-1","text":"https://keyrook.com/shellzero/"}"""
        ) as CoreEvent.OpenUrl
        assertEquals("https://keyrook.com/shellzero/", urlEv.url)

        val hosts = listOf(
            SshHostProfile(id = "1", label = "prod", host = "10.0.0.5", port = 2222, user = "deploy", keyId = "k1"),
            SshHostProfile(id = "2", label = "staging", host = "10.0.0.6", port = 22, user = "ubuntu", keyId = "k1"),
        )
        assertEquals(
            "1",
            MainActivity.resolveSavedHostMatch(SshRequestData(sessionId = "loc-1", host = "prod"), hosts)?.id
        )
        assertEquals(
            "1",
            MainActivity.resolveSavedHostMatch(SshRequestData(sessionId = "loc-1", user = "deploy", host = "10.0.0.5", port = 2222), hosts)?.id
        )
        assertEquals(
            "2",
            MainActivity.resolveSavedHostMatch(SshRequestData(sessionId = "loc-1", host = "10.0.0.6"), hosts)?.id
        )
        // Explicit override flags must NOT silently ignore -J / -i by matching saved host.
        assertEquals(
            null,
            MainActivity.resolveSavedHostMatch(SshRequestData(sessionId = "loc-1", host = "prod", proxyJump = "ops@bastion"), hosts)
        )
    }
}
