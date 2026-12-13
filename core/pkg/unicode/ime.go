// Package unicode implements ShellZero's multilingual text safety layer:
//   - Mobile IME pre-edit state machine (Compose vs Raw mode) so Telex/VNI,
//     CJK, and Korean composition never corrupts the remote PTY stream.
//   - UTF-8 NFC normalization on IME commit so macOS/Linux shells and readline
//     receive canonical Vietnamese diacritics.
//   - Grapheme cluster segmentation with exact DEC Mode 2027 cell widths
//     (matching libghostty-vt bit-for-bit).
//   - UAX #9 BiDi analysis for RTL languages (Arabic, Hebrew) without
//     reordering TUI box-drawing frames.
package unicode

import (
	"sync"

	"golang.org/x/text/unicode/norm"
)

// InputMode controls how keyboard events flow from mobile OS input layers
// (UITextInput on iOS, InputConnection on Android) to the terminal PTY.
type InputMode uint8

const (
	// ModeCompose keeps in-progress IME syllables (Telex/VNI, CJK, Hangul)
	// inside a local pre-edit overlay rendered at the terminal cursor and
	// emits canonical UTF-8 NFC only when committed.
	ModeCompose InputMode = 0

	// ModeRaw forwards every key immediately without IME buffering (ideal for
	// vim Normal mode, tmux prefixes, less, and Ctrl/Alt chords).
	ModeRaw InputMode = 1
)

// WidthFunc measures the terminal display width of a string (e.g. vt.StringWidth).
type WidthFunc func(string) int

// PreeditState describes the currently active IME composition overlay.
type PreeditState struct {
	Text      string // Uncommitted composing text (e.g. "a" -> "ă" -> "ắ")
	CursorCol int    // Caret column offset inside Text (in terminal cells)
	CellWidth int    // Total terminal column width occupied by Text
	Active    bool
}

// IMEController mediates between native mobile IMEs and the terminal PTY.
// All methods are safe for concurrent use.
type IMEController struct {
	mu           sync.Mutex
	mode         InputMode
	normalizeNFC bool
	widthFn      WidthFunc
	markedText   string
	cursorRune   int
}

// NewIMEController creates a controller defaulting to Compose mode with NFC
// normalization enabled. If widthFn is nil, rune count is used as fallback.
func NewIMEController(widthFn WidthFunc) *IMEController {
	if widthFn == nil {
		widthFn = func(s string) int { return len([]rune(s)) }
	}
	return &IMEController{
		mode:         ModeCompose,
		normalizeNFC: true,
		widthFn:      widthFn,
	}
}

// SetMode switches between Compose and Raw input modes. Switching to Raw mode
// returns any uncommitted pre-edit text normalized as UTF-8 bytes so nothing
// the user was mid-typing is silently lost.
func (c *IMEController) SetMode(mode InputMode) (flushed []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.mode = mode
	if mode == ModeRaw && c.markedText != "" {
		flushed = c.encodeCommitLocked(c.markedText)
		c.markedText = ""
		c.cursorRune = 0
	}
	return flushed
}

// Mode returns the current input mode.
func (c *IMEController) Mode() InputMode {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.mode
}

// SetNormalizeNFC enables or disables NFC normalization on committed text.
func (c *IMEController) SetNormalizeNFC(enabled bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.normalizeNFC = enabled
}

// SetComposing updates the native IME's marked/composing text (e.g. during
// Vietnamese Telex/VNI, Pinyin, Kana, or Hangul composition).
// In ModeCompose, nothing is sent to the PTY until CommitText is called.
// In ModeRaw, text is immediately encoded and returned for the PTY.
func (c *IMEController) SetComposing(marked string, cursorRune int) (ptyBytes []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.mode == ModeRaw {
		c.markedText = ""
		c.cursorRune = 0
		if marked == "" {
			return nil
		}
		return c.encodeCommitLocked(marked)
	}

	runes := []rune(marked)
	if cursorRune < 0 {
		cursorRune = 0
	}
	if cursorRune > len(runes) {
		cursorRune = len(runes)
	}
	c.markedText = marked
	c.cursorRune = cursorRune
	return nil
}

// CommitText finalizes an IME syllable/word or direct text insertion, clears
// any active pre-edit overlay, normalizes to UTF-8 NFC (when enabled), and
// returns the exact byte slice to write to the PTY.
func (c *IMEController) CommitText(text string) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.markedText = ""
	c.cursorRune = 0
	if text == "" {
		return nil
	}
	return c.encodeCommitLocked(text)
}

// CancelComposing discards the active pre-edit buffer without sending to PTY.
func (c *IMEController) CancelComposing() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.markedText = ""
	c.cursorRune = 0
}

// Backspace handles the backspace key cleanly:
//   - If an IME pre-edit is active, removes the rune before the pre-edit caret
//     locally and returns (nil, true) without corrupting the PTY.
//   - Otherwise returns ([]byte{0x7f}, false) for the PTY.
func (c *IMEController) Backspace() (ptyBytes []byte, handledInPreedit bool) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.mode == ModeCompose && c.markedText != "" {
		runes := []rune(c.markedText)
		if c.cursorRune > 0 && c.cursorRune <= len(runes) {
			runes = append(runes[:c.cursorRune-1], runes[c.cursorRune:]...)
			c.cursorRune--
			c.markedText = string(runes)
		}
		return nil, true
	}
	return []byte{0x7f}, false
}

// RawKey encodes a non-text control/escape sequence (Esc, Tab, Ctrl+C, arrows).
// If pre-edit text is active and flushPreedit is true, the committed NFC bytes
// are prepended before seq so Enter/Tab/Arrow after a Vietnamese syllable commits
// cleanly in the expected order.
func (c *IMEController) RawKey(seq []byte, flushPreedit bool) []byte {
	c.mu.Lock()
	defer c.mu.Unlock()

	var out []byte
	if c.markedText != "" {
		if flushPreedit {
			out = append(out, c.encodeCommitLocked(c.markedText)...)
		}
		c.markedText = ""
		c.cursorRune = 0
	}
	out = append(out, seq...)
	return out
}

// Preedit returns a snapshot of the current IME overlay state for rendering
// directly on top of the terminal cursor cell.
func (c *IMEController) Preedit() PreeditState {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.markedText == "" {
		return PreeditState{}
	}
	runes := []rune(c.markedText)
	prefix := string(runes[:c.cursorRune])
	return PreeditState{
		Text:      c.markedText,
		CursorCol: c.widthFn(prefix),
		CellWidth: c.widthFn(c.markedText),
		Active:    true,
	}
}

func (c *IMEController) encodeCommitLocked(s string) []byte {
	if c.normalizeNFC {
		s = norm.NFC.String(s)
	}
	return []byte(s)
}
