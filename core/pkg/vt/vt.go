// Package vt provides Go bindings to libghostty-vt (MIT) for virtual terminal
// emulation, Unicode grapheme width measurement (DEC Mode 2027), and cell grid
// snapshot extraction for native mobile renderers.
package vt

// Common DEC private mode numbers used by ShellZero.
const (
	ModeCursorKeys        uint16 = 1
	ModeCursorVisible     uint16 = 25
	ModeAltScreen         uint16 = 1049
	ModeBracketedPaste    uint16 = 2004
	ModeSynchronizedOut   uint16 = 2026
	ModeGraphemeCluster   uint16 = 2027
)

// WideKind describes a cell's horizontal column occupancy in the terminal grid.
type WideKind uint8

const (
	WideNarrow     WideKind = 0 // 1-column glyph
	WideDouble     WideKind = 1 // 2-column glyph (CJK, wide emoji)
	WideSpacerTail WideKind = 2 // trailing spacer after a 2-column glyph; do not draw
	WideSpacerHead WideKind = 3 // soft-wrap spacer at row end before a wide glyph
)

// ScreenKind distinguishes the primary buffer from the alternate screen (vim, tmux, btop).
type ScreenKind uint8

const (
	ScreenPrimary   ScreenKind = 0
	ScreenAlternate ScreenKind = 1
)

// RGB is a resolved 24-bit TrueColor value.
type RGB struct {
	R uint8
	G uint8
	B uint8
}

// Style holds the rendering attributes for a cell.
type Style struct {
	Bold          bool
	Italic        bool
	Faint         bool
	Inverse       bool
	Invisible     bool
	Strikethrough bool
	Overline      bool
	HasFG         bool
	FG            RGB
	HasBG         bool
	BG            RGB
}

// Cell represents one rendered grid cell extracted from libghostty-vt.
type Cell struct {
	Grapheme string // Full UTF-8 grapheme cluster (empty if blank/spacer)
	Wide     WideKind
	Style    Style
}

// Row represents a single viewport row in a RenderSnapshot.
type Row struct {
	Y     int
	Dirty bool
	Cells []Cell
}

// CursorState describes cursor position and visibility inside the viewport.
type CursorState struct {
	X        uint16
	Y        uint16
	Visible  bool
	Blinking bool
	WideTail bool
}

// RenderSnapshot is an immutable frame extracted from libghostty-vt suitable
// for native Metal (iOS) or Canvas/GPU (Android) rendering and automated tests.
type RenderSnapshot struct {
	Cols       uint16
	Rows       uint16
	Cursor     CursorState
	Background RGB
	Foreground RGB
	Grid       []Row
}
