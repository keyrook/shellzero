package unicode_test

import (
	"bytes"
	"testing"

	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

func TestVietnameseTelexIMEWorkflow(t *testing.T) {
	ime := sgunicode.NewIMEController(vt.StringWidth)

	// Step 1: User types Vietnamese Telex ("a" -> "ă" -> "ắ" -> "ắng")
	// Nothing should be sent to the PTY while composing.
	for _, stage := range []string{"a", "ă", "ắ", "ắn", "ắng"} {
		if pty := ime.SetComposing(stage, len([]rune(stage))); len(pty) != 0 {
			t.Fatalf("composing %q leaked %x to PTY", stage, pty)
		}
		pe := ime.Preedit()
		if !pe.Active || pe.Text != stage || pe.CellWidth != len([]rune(stage)) {
			t.Fatalf("unexpected preedit state for %q: %+v", stage, pe)
		}
	}

	// Step 2: User presses backspace mid-composition -> edits pre-edit only, zero PTY bytes.
	pty, handled := ime.Backspace()
	if !handled || len(pty) != 0 {
		t.Fatalf("backspace during preedit should stay local; got handled=%v pty=%x", handled, pty)
	}
	if got := ime.Preedit().Text; got != "ắn" {
		t.Fatalf("expected preedit 'ắn' after backspace, got %q", got)
	}

	// Step 3: OS commits decomposed macOS NFD Vietnamese syllable -> must normalize to NFC!
	nfd := sgunicode.NormalizeNFD("Phượng ")
	nfc := sgunicode.NormalizeNFC("Phượng ")
	if nfd == nfc {
		t.Fatal("test invariant broken: expected NFD != NFC")
	}
	committed := ime.CommitText(nfd)
	if string(committed) != nfc {
		t.Fatalf("CommitText did not normalize to NFC: got %x want %x", committed, []byte(nfc))
	}
	if ime.Preedit().Active {
		t.Fatal("preedit must clear after commit")
	}

	// Step 4: Backspace with empty preedit sends DEL (0x7f) to PTY.
	pty, handled = ime.Backspace()
	if handled || !bytes.Equal(pty, []byte{0x7f}) {
		t.Fatalf("expected DEL 0x7f to PTY, got handled=%v pty=%x", handled, pty)
	}

	// Step 5: Enter key while composing commits NFC text first, then sends \r.
	_ = ime.SetComposing(sgunicode.NormalizeNFD("Việt"), 4)
	seq := ime.RawKey([]byte{'\r'}, true)
	want := append([]byte(sgunicode.NormalizeNFC("Việt")), '\r')
	if !bytes.Equal(seq, want) {
		t.Fatalf("RawKey flush mismatch: got %x want %x", seq, want)
	}

	// Step 6: Switch to Raw mode (for vim Normal mode) -> immediate passthrough.
	ime.SetMode(sgunicode.ModeRaw)
	if out := ime.SetComposing("j", 1); string(out) != "j" {
		t.Fatalf("ModeRaw expected immediate 'j', got %q", out)
	}
}

func TestGraphemeSafeSelectionBoundaries(t *testing.T) {
	// Vietnamese NFD must collapse into exact same grapheme count and columns as NFC.
	nfc := "ệ ữ ắ"
	nfd := sgunicode.NormalizeNFD(nfc)

	gNFC := sgunicode.SplitGraphemes(nfc, vt.GraphemeWidth)
	gNFD := sgunicode.SplitGraphemes(nfd, vt.GraphemeWidth)
	if len(gNFC) != len(gNFD) {
		t.Fatalf("grapheme count mismatch NFC(%d) != NFD(%d)", len(gNFC), len(gNFD))
	}
	for i := range gNFC {
		if gNFC[i].ColStart != gNFD[i].ColStart || gNFC[i].Width != gNFD[i].Width {
			t.Fatalf("cluster %d layout mismatch: NFC=%+v NFD=%+v", i, gNFC[i], gNFD[i])
		}
	}

	// Emoji ZWJ, flag, skin tone must stay indivisible width-2 clusters.
	emojis := "👨‍👩‍👧‍👦🇻🇳👍🏽"
	clusters := sgunicode.SplitGraphemes(emojis, vt.GraphemeWidth)
	if len(clusters) != 3 {
		t.Fatalf("expected 3 emoji clusters, got %d: %+v", len(clusters), clusters)
	}
	for i, c := range clusters {
		if c.Width != 2 || c.ColStart != i*2 {
			t.Fatalf("emoji cluster %d wrong layout: %+v", i, c)
		}
	}
}

func TestBiDiAndBoxDrawingClassification(t *testing.T) {
	if sgunicode.AnalyzeBiDi("Xin chào ShellZero 中文").HasRTL {
		t.Fatal("LTR string falsely flagged as RTL")
	}

	ar := sgunicode.AnalyzeBiDi("مرحبا بالعالم 2026 CLI")
	if !ar.HasRTL || len(ar.VisualRun) == 0 {
		t.Fatalf("expected RTL runs for Arabic, got %+v", ar)
	}

	for _, r := range []rune{'─', '│', '┌', '┘', '█', '▀', '⠀', '\uE0B0'} {
		if !sgunicode.IsBoxDrawingOrPowerline(r) {
			t.Fatalf("expected %U to be vector-drawn box/powerline glyph", r)
		}
	}
	for _, r := range []rune{'A', 'ệ', '中', '😀'} {
		if sgunicode.IsBoxDrawingOrPowerline(r) {
			t.Fatalf("unexpected vector classification for %U", r)
		}
	}
}
