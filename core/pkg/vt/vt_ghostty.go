//go:build cgo

package vt

/*
#cgo darwin CFLAGS: -DGHOSTTY_STATIC -I${SRCDIR}/../../../vendor/libghostty-vt/dist/ghostty-vt.xcframework/macos-arm64_x86_64/Headers
#cgo darwin LDFLAGS: ${SRCDIR}/../../../vendor/libghostty-vt/dist/ghostty-vt.xcframework/macos-arm64_x86_64/libghostty-vt.a
#cgo linux LDFLAGS: -lghostty-vt

#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <ghostty/vt.h>

static GhosttyResult shellzero_terminal_set_mode(GhosttyTerminal term, uint16_t mode_num, bool ansi, bool val) {
    GhosttyTerminalModeConfig cfg;
    cfg.mode = ghostty_mode_new(mode_num, ansi);
    cfg.value = val;
    return ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_MODE, &cfg);
}

static GhosttyResult shellzero_terminal_get_mode(GhosttyTerminal term, uint16_t mode_num, bool ansi, bool *out_val) {
    GhosttyTerminalModeConfig cfg;
    cfg.mode = ghostty_mode_new(mode_num, ansi);
    cfg.value = false;
    GhosttyResult res = ghostty_terminal_get(term, GHOSTTY_TERMINAL_DATA_MODE, &cfg);
    if (res == GHOSTTY_SUCCESS && out_val != NULL) {
        *out_val = cfg.value;
    }
    return res;
}

static GhosttyResult shellzero_render_cursor(GhosttyRenderState state, GhosttyRenderStateCursor *out) {
    memset(out, 0, sizeof(*out));
    out->size = sizeof(*out);
    return ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_CURSOR, out);
}

static GhosttyResult shellzero_render_colors(GhosttyRenderState state, GhosttyRenderStateColors *out) {
    memset(out, 0, sizeof(*out));
    out->size = sizeof(*out);
    return ghostty_render_state_get(state, GHOSTTY_RENDER_STATE_DATA_COLORS, out);
}

static GhosttyResult shellzero_cell_grapheme_utf8(
    GhosttyRenderStateRowCells cells,
    uint8_t *buf,
    size_t cap,
    size_t *out_len
) {
    GhosttyBuffer gb;
    gb.ptr = buf;
    gb.cap = cap;
    gb.len = 0;
    GhosttyResult res = ghostty_render_state_row_cells_get(
        cells,
        GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8,
        &gb
    );
    if (out_len != NULL) {
        *out_len = gb.len;
    }
    return res;
}

static GhosttyCellWide shellzero_cell_wide(GhosttyRenderStateRowCells cells) {
    GhosttyCell raw = 0;
    if (ghostty_render_state_row_cells_get(cells, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, &raw) != GHOSTTY_SUCCESS) {
        return GHOSTTY_CELL_WIDE_NARROW;
    }
    GhosttyCellWide wide = GHOSTTY_CELL_WIDE_NARROW;
    ghostty_cell_get(raw, GHOSTTY_CELL_DATA_WIDE, &wide);
    return wide;
}

static GhosttyResult shellzero_scroll_viewport(GhosttyTerminal term, int32_t tag, int32_t delta) {
    GhosttyTerminalScrollViewport b;
    memset(&b, 0, sizeof(b));
    b.tag = (GhosttyTerminalScrollViewportTag)tag;
    if (tag == GHOSTTY_TERMINAL_SCROLL_VIEWPORT_DELTA) {
        b.value.delta = delta;
    }
    return ghostty_terminal_scroll_viewport(term, b);
}

static GhosttyResult shellzero_search_set_needle(GhosttySearch sh, const char *ptr, size_t len) {
    if (ptr == NULL || len == 0) {
        return ghostty_search_set(sh, GHOSTTY_SEARCH_OPT_NEEDLE, NULL);
    }
    GhosttyString s;
    s.ptr = (const uint8_t *)ptr;
    s.len = len;
    return ghostty_search_set(sh, GHOSTTY_SEARCH_OPT_NEEDLE, &s);
}
*/
import "C"

import (
	"errors"
	"fmt"
	"sync"
	"unsafe"
)

var (
	// ErrClosed is returned when an operation is attempted on a closed Terminal.
	ErrClosed = errors.New("vt: terminal closed")
)

// Version returns the compiled libghostty-vt version string (e.g. "1.1.0").
func Version() string {
	return C.GHOSTTY_VT_VERSION
}

// CodepointWidth returns the terminal column width (0, 1, or 2) of a single
// Unicode codepoint using libghostty-vt's exact width table.
func CodepointWidth(r rune) uint8 {
	return uint8(C.ghostty_unicode_codepoint_width(C.uint32_t(r)))
}

// GraphemeWidth measures the first grapheme cluster in runes using libghostty-vt's
// Mode 2027 grapheme clustering rules, returning the number of runes consumed
// and its display width in terminal cells (0, 1, or 2).
func GraphemeWidth(runes []rune) (consumed int, width uint8) {
	if len(runes) == 0 {
		return 0, 0
	}
	cps := make([]C.uint32_t, len(runes))
	for i, r := range runes {
		cps[i] = C.uint32_t(r)
	}
	var w C.uint8_t
	n := C.ghostty_unicode_grapheme_width(&cps[0], C.size_t(len(cps)), &w)
	return int(n), uint8(w)
}

// StringWidth measures the total terminal column width of s under DEC Mode 2027
// grapheme clustering — guaranteed identical to the libghostty-vt screen layout.
func StringWidth(s string) int {
	if s == "" {
		return 0
	}
	runes := []rune(s)
	cps := make([]C.uint32_t, len(runes))
	for i, r := range runes {
		cps[i] = C.uint32_t(r)
	}
	total := 0
	for i := 0; i < len(cps); {
		var w C.uint8_t
		n := int(C.ghostty_unicode_grapheme_width(&cps[i], C.size_t(len(cps)-i), &w))
		if n <= 0 {
			break
		}
		total += int(w)
		i += n
	}
	return total
}

// Terminal wraps a libghostty-vt GhosttyTerminal and reusable render state.
// All methods are safe for concurrent use.
type Terminal struct {
	mu      sync.Mutex
	term    C.GhosttyTerminal
	render  C.GhosttyRenderState
	rowIter C.GhosttyRenderStateRowIterator
	cells   C.GhosttyRenderStateRowCells
	search  C.GhosttySearch
	closed  bool
}

// NewTerminal allocates a new libghostty-vt terminal of the given dimensions
// with DEC Mode 2027 (Grapheme Clustering) enabled by default.
func NewTerminal(cols, rows uint16) (*Terminal, error) {
	if cols == 0 || rows == 0 {
		return nil, fmt.Errorf("vt: invalid terminal size %dx%d", cols, rows)
	}

	var term C.GhosttyTerminal
	if res := C.ghostty_terminal_new(nil, &term, C.uint16_t(cols), C.uint16_t(rows)); res != C.GHOSTTY_SUCCESS {
		return nil, fmt.Errorf("vt: ghostty_terminal_new failed (%d)", int(res))
	}

	// Enable DEC Mode 2027 (Grapheme Clustering) by default for accurate
	// Vietnamese combining marks, Emoji ZWJ, and complex Unicode scripts.
	_ = C.shellzero_terminal_set_mode(term, C.uint16_t(ModeGraphemeCluster), C.bool(false), C.bool(true))

	var render C.GhosttyRenderState
	if res := C.ghostty_render_state_new(nil, &render); res != C.GHOSTTY_SUCCESS {
		C.ghostty_terminal_free(term)
		return nil, fmt.Errorf("vt: ghostty_render_state_new failed (%d)", int(res))
	}

	var rowIter C.GhosttyRenderStateRowIterator
	if res := C.ghostty_render_state_row_iterator_new(nil, &rowIter); res != C.GHOSTTY_SUCCESS {
		C.ghostty_render_state_free(render)
		C.ghostty_terminal_free(term)
		return nil, fmt.Errorf("vt: ghostty_render_state_row_iterator_new failed (%d)", int(res))
	}

	var cells C.GhosttyRenderStateRowCells
	if res := C.ghostty_render_state_row_cells_new(nil, &cells); res != C.GHOSTTY_SUCCESS {
		C.ghostty_render_state_row_iterator_free(rowIter)
		C.ghostty_render_state_free(render)
		C.ghostty_terminal_free(term)
		return nil, fmt.Errorf("vt: ghostty_render_state_row_cells_new failed (%d)", int(res))
	}

	return &Terminal{
		term:    term,
		render:  render,
		rowIter: rowIter,
		cells:   cells,
	}, nil
}

// Close releases all underlying C resources. Safe to call multiple times.
func (t *Terminal) Close() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return nil
	}
	t.closed = true
	if t.search != nil {
		C.ghostty_search_free(t.search)
		t.search = nil
	}
	C.ghostty_render_state_row_cells_free(t.cells)
	C.ghostty_render_state_row_iterator_free(t.rowIter)
	C.ghostty_render_state_free(t.render)
	C.ghostty_terminal_free(t.term)
	t.cells = nil
	t.rowIter = nil
	t.render = nil
	t.term = nil
	return nil
}

// Write feeds raw VT/UTF-8 bytes into the terminal state machine.
func (t *Terminal) Write(data []byte) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	if len(data) == 0 {
		return nil
	}
	C.ghostty_terminal_vt_write(t.term, (*C.uint8_t)(unsafe.Pointer(&data[0])), C.size_t(len(data)))
	return nil
}

// Resize updates the terminal grid dimensions (reflowing wrapped lines).
func (t *Terminal) Resize(cols, rows uint16, cellWidthPx, cellHeightPx uint32) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	if cols == 0 || rows == 0 {
		return fmt.Errorf("vt: invalid resize %dx%d", cols, rows)
	}
	res := C.ghostty_terminal_resize(
		t.term,
		C.uint16_t(cols),
		C.uint16_t(rows),
		C.uint32_t(cellWidthPx),
		C.uint32_t(cellHeightPx),
	)
	if res != C.GHOSTTY_SUCCESS {
		return fmt.Errorf("vt: resize failed (%d)", int(res))
	}
	return nil
}

// Size returns the current terminal (cols, rows).
func (t *Terminal) Size() (cols, rows uint16, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return 0, 0, ErrClosed
	}
	var c, r C.uint16_t
	if res := C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_COLS, unsafe.Pointer(&c)); res != C.GHOSTTY_SUCCESS {
		return 0, 0, fmt.Errorf("vt: get cols failed (%d)", int(res))
	}
	if res := C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_ROWS, unsafe.Pointer(&r)); res != C.GHOSTTY_SUCCESS {
		return 0, 0, fmt.Errorf("vt: get rows failed (%d)", int(res))
	}
	return uint16(c), uint16(r), nil
}

// Cursor returns the active cursor position (0-indexed) and visibility flag.
func (t *Terminal) Cursor() (x, y uint16, visible bool, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return 0, 0, false, ErrClosed
	}
	var cx, cy C.uint16_t
	var vis C.bool
	C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_CURSOR_X, unsafe.Pointer(&cx))
	C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_CURSOR_Y, unsafe.Pointer(&cy))
	C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, unsafe.Pointer(&vis))
	return uint16(cx), uint16(cy), bool(vis), nil
}

// Title returns the current terminal title set via OSC 0/2.
func (t *Terminal) Title() (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return "", ErrClosed
	}
	var gs C.GhosttyString
	if res := C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_TITLE, unsafe.Pointer(&gs)); res != C.GHOSTTY_SUCCESS {
		return "", fmt.Errorf("vt: get title failed (%d)", int(res))
	}
	if gs.ptr == nil || gs.len == 0 {
		return "", nil
	}
	return C.GoStringN((*C.char)(unsafe.Pointer(gs.ptr)), C.int(gs.len)), nil
}

// ActiveScreen reports whether the terminal is in the primary or alternate screen.
func (t *Terminal) ActiveScreen() (ScreenKind, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ScreenPrimary, ErrClosed
	}
	var scr C.GhosttyTerminalScreen
	if res := C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, unsafe.Pointer(&scr)); res != C.GHOSTTY_SUCCESS {
		return ScreenPrimary, fmt.Errorf("vt: get active screen failed (%d)", int(res))
	}
	if scr == C.GHOSTTY_TERMINAL_SCREEN_ALTERNATE {
		return ScreenAlternate, nil
	}
	return ScreenPrimary, nil
}

// SetMode sets a DEC private mode (ansi=false) or ANSI mode (ansi=true).
func (t *Terminal) SetMode(mode uint16, ansi bool, value bool) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	res := C.shellzero_terminal_set_mode(t.term, C.uint16_t(mode), C.bool(ansi), C.bool(value))
	if res != C.GHOSTTY_SUCCESS {
		return fmt.Errorf("vt: set mode %d failed (%d)", mode, int(res))
	}
	return nil
}

// Mode queries a DEC private mode (ansi=false) or ANSI mode (ansi=true).
func (t *Terminal) Mode(mode uint16, ansi bool) (bool, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return false, ErrClosed
	}
	var val C.bool
	res := C.shellzero_terminal_get_mode(t.term, C.uint16_t(mode), C.bool(ansi), &val)
	if res != C.GHOSTTY_SUCCESS {
		return false, fmt.Errorf("vt: get mode %d failed (%d)", mode, int(res))
	}
	return bool(val), nil
}

// ScrollViewport scrolls scrollback history by tag (ScrollTop, ScrollBottom, ScrollDelta).
func (t *Terminal) ScrollViewport(tag int32, delta int32) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	if res := C.shellzero_scroll_viewport(t.term, C.int32_t(tag), C.int32_t(delta)); res != C.GHOSTTY_SUCCESS {
		return fmt.Errorf("vt: scroll_viewport failed (%d)", int(res))
	}
	return nil
}

// Scrollbar returns viewport position inside scrollback history.
func (t *Terminal) Scrollbar() ScrollbarInfo {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return ScrollbarInfo{AtBottom: true}
	}
	var sb C.GhosttyTerminalScrollbar
	if C.ghostty_terminal_get(t.term, C.GHOSTTY_TERMINAL_DATA_SCROLLBAR, unsafe.Pointer(&sb)) != C.GHOSTTY_SUCCESS {
		return ScrollbarInfo{AtBottom: true}
	}
	return ScrollbarInfo{
		Total:    uint64(sb.total),
		Offset:   uint64(sb.offset),
		Len:      uint64(sb.len),
		AtBottom: uint64(sb.offset)+uint64(sb.len) >= uint64(sb.total),
	}
}

func (t *Terminal) readSearchStatsLocked() SearchStats {
	if t.search == nil {
		return SearchStats{SelectedIndex: -1}
	}
	var total C.size_t
	C.ghostty_search_get(t.search, C.GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, unsafe.Pointer(&total))
	var sel C.size_t
	selIdx := -1
	if C.ghostty_search_get(t.search, C.GHOSTTY_SEARCH_DATA_SELECTED_INDEX, unsafe.Pointer(&sel)) == C.GHOSTTY_SUCCESS {
		selIdx = int(sel)
	}
	return SearchStats{Total: int(total), SelectedIndex: selIdx}
}

// SearchStart searches scrollback + active screen via libghostty-vt.
func (t *Terminal) SearchStart(query string) SearchStats {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return SearchStats{SelectedIndex: -1}
	}
	if query == "" {
		if t.search != nil {
			_ = C.shellzero_search_set_needle(t.search, nil, 0)
		}
		return SearchStats{SelectedIndex: -1}
	}
	if t.search == nil {
		if C.ghostty_search_new(nil, &t.search, t.term) != C.GHOSTTY_SUCCESS {
			return SearchStats{SelectedIndex: -1}
		}
	}
	cs := C.CString(query)
	defer C.free(unsafe.Pointer(cs))
	_ = C.shellzero_search_set_needle(t.search, cs, C.size_t(len(query)))
	_ = C.ghostty_search_run(t.search)
	stats := t.readSearchStatsLocked()
	if stats.Total > 0 && stats.SelectedIndex < 0 {
		_ = C.ghostty_search_select_next(t.search)
		return t.readSearchStatsLocked()
	}
	return stats
}

// SearchNext selects the next search match.
func (t *Terminal) SearchNext() SearchStats {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed || t.search == nil {
		return SearchStats{SelectedIndex: -1}
	}
	_ = C.ghostty_search_select_next(t.search)
	return t.readSearchStatsLocked()
}

// SearchPrev selects the previous search match.
func (t *Terminal) SearchPrev() SearchStats {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed || t.search == nil {
		return SearchStats{SelectedIndex: -1}
	}
	_ = C.ghostty_search_select_prev(t.search)
	return t.readSearchStatsLocked()
}

// SearchClear clears active search highlights.
func (t *Terminal) SearchClear() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed || t.search == nil {
		return
	}
	_ = C.shellzero_search_set_needle(t.search, nil, 0)
}

// PlainText extracts the terminal screen as UTF-8 plain text using GhosttyFormatter.
func (t *Terminal) PlainText(unwrap, trim bool) (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return "", ErrClosed
	}

	var fm C.GhosttyFormatter
	if res := C.ghostty_formatter_terminal_new(nil, &fm, t.term); res != C.GHOSTTY_SUCCESS {
		return "", fmt.Errorf("vt: formatter_new failed (%d)", int(res))
	}
	defer C.ghostty_formatter_free(fm)

	cUnwrap := C.bool(unwrap)
	cTrim := C.bool(trim)
	_ = C.ghostty_formatter_set(fm, C.GHOSTTY_FORMATTER_OPT_UNWRAP, unsafe.Pointer(&cUnwrap))
	_ = C.ghostty_formatter_set(fm, C.GHOSTTY_FORMATTER_OPT_TRIM, unsafe.Pointer(&cTrim))

	var outPtr *C.uint8_t
	var outLen C.size_t
	if res := C.ghostty_formatter_format_alloc(fm, nil, &outPtr, &outLen); res != C.GHOSTTY_SUCCESS {
		return "", fmt.Errorf("vt: format_alloc failed (%d)", int(res))
	}
	if outPtr == nil || outLen == 0 {
		return "", nil
	}
	defer C.ghostty_free(nil, outPtr, outLen)
	return C.GoStringN((*C.char)(unsafe.Pointer(outPtr)), C.int(outLen)), nil
}

// Snapshot updates the render state and extracts the current viewport grid,
// including per-cell UTF-8 grapheme clusters, wide-character flags, styles, and colors.
func (t *Terminal) Snapshot() (*RenderSnapshot, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return nil, ErrClosed
	}

	if res := C.ghostty_render_state_update(t.render, t.term); res != C.GHOSTTY_SUCCESS {
		return nil, fmt.Errorf("vt: render_state_update failed (%d)", int(res))
	}

	var cols, rows C.uint16_t
	C.ghostty_render_state_get(t.render, C.GHOSTTY_RENDER_STATE_DATA_COLS, unsafe.Pointer(&cols))
	C.ghostty_render_state_get(t.render, C.GHOSTTY_RENDER_STATE_DATA_ROWS, unsafe.Pointer(&rows))

	var cCursor C.GhosttyRenderStateCursor
	C.shellzero_render_cursor(t.render, &cCursor)

	var cColors C.GhosttyRenderStateColors
	C.shellzero_render_colors(t.render, &cColors)

	snap := &RenderSnapshot{
		Cols: uint16(cols),
		Rows: uint16(rows),
		Cursor: CursorState{
			X:        uint16(cCursor.viewport_x),
			Y:        uint16(cCursor.viewport_y),
			Visible:  bool(cCursor.visible),
			Blinking: bool(cCursor.blinking),
			WideTail: bool(cCursor.wide_tail),
		},
		Background: RGB{R: uint8(cColors.background.r), G: uint8(cColors.background.g), B: uint8(cColors.background.b)},
		Foreground: RGB{R: uint8(cColors.foreground.r), G: uint8(cColors.foreground.g), B: uint8(cColors.foreground.b)},
		Grid:       make([]Row, 0, int(rows)),
	}

	if res := C.ghostty_render_state_get(t.render, C.GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, unsafe.Pointer(&t.rowIter)); res != C.GHOSTTY_SUCCESS {
		return nil, fmt.Errorf("vt: get row iterator failed (%d)", int(res))
	}

	// Reusable small scratch buffer for UTF-8 grapheme extraction.
	utf8Buf := make([]byte, 128)
	rowIdx := 0

	for C.ghostty_render_state_row_iterator_next(t.rowIter) {
		var dirty C.bool
		C.ghostty_render_state_row_get(t.rowIter, C.GHOSTTY_RENDER_STATE_ROW_DATA_DIRTY, unsafe.Pointer(&dirty))

		if res := C.ghostty_render_state_row_get(t.rowIter, C.GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, unsafe.Pointer(&t.cells)); res != C.GHOSTTY_SUCCESS {
			return nil, fmt.Errorf("vt: row_get cells failed (%d)", int(res))
		}

		row := Row{
			Y:     rowIdx,
			Dirty: bool(dirty),
			Cells: make([]Cell, 0, int(cols)),
		}

		for C.ghostty_render_state_row_cells_next(t.cells) {
			wide := WideKind(C.shellzero_cell_wide(t.cells))

			var grapheme string
			if wide != WideSpacerTail && wide != WideSpacerHead {
				var gLen C.size_t
				res := C.shellzero_cell_grapheme_utf8(
					t.cells,
					(*C.uint8_t)(unsafe.Pointer(&utf8Buf[0])),
					C.size_t(len(utf8Buf)),
					&gLen,
				)
				if res == C.GHOSTTY_OUT_OF_SPACE && int(gLen) > len(utf8Buf) {
					utf8Buf = make([]byte, int(gLen))
					res = C.shellzero_cell_grapheme_utf8(
						t.cells,
						(*C.uint8_t)(unsafe.Pointer(&utf8Buf[0])),
						C.size_t(len(utf8Buf)),
						&gLen,
					)
				}
				if res == C.GHOSTTY_SUCCESS && gLen > 0 {
					grapheme = string(utf8Buf[:int(gLen)])
				}
			}

			var st Style
			var cStyle C.GhosttyStyle
			if C.ghostty_render_state_row_cells_get(t.cells, C.GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, unsafe.Pointer(&cStyle)) == C.GHOSTTY_SUCCESS {
				flags := cStyle.flags
				st.Bold = (flags & C.GHOSTTY_STYLE_FLAG_BOLD) != 0
				st.Italic = (flags & C.GHOSTTY_STYLE_FLAG_ITALIC) != 0
				st.Faint = (flags & C.GHOSTTY_STYLE_FLAG_FAINT) != 0
				st.Inverse = (flags & C.GHOSTTY_STYLE_FLAG_INVERSE) != 0
				st.Invisible = (flags & C.GHOSTTY_STYLE_FLAG_INVISIBLE) != 0
				st.Strikethrough = (flags & C.GHOSTTY_STYLE_FLAG_STRIKETHROUGH) != 0
				st.Overline = (flags & C.GHOSTTY_STYLE_FLAG_OVERLINE) != 0
			}
			var fg, bg C.GhosttyColorRgb
			if C.ghostty_render_state_row_cells_get(t.cells, C.GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR, unsafe.Pointer(&fg)) == C.GHOSTTY_SUCCESS {
				st.HasFG = true
				st.FG = RGB{R: uint8(fg.r), G: uint8(fg.g), B: uint8(fg.b)}
			}
			if C.ghostty_render_state_row_cells_get(t.cells, C.GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR, unsafe.Pointer(&bg)) == C.GHOSTTY_SUCCESS {
				st.HasBG = true
				st.BG = RGB{R: uint8(bg.r), G: uint8(bg.g), B: uint8(bg.b)}
			}

			row.Cells = append(row.Cells, Cell{
				Grapheme: grapheme,
				Wide:     wide,
				Style:    st,
			})
		}

		snap.Grid = append(snap.Grid, row)
		rowIdx++
	}

	_ = C.ghostty_render_state_clean(t.render)
	return snap, nil
}
