//go:build !cgo

package vt

import (
	"context"
	_ "embed"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

//go:embed ghostty-vt.wasm
var ghosttyWasmBytes []byte

const (
	wasmResultSuccess    = 0
	wasmResultOutOfSpace = -3

	termOptMode          = 35
	termDataCols         = 1
	termDataRows         = 2
	termDataCursorX      = 3
	termDataCursorY      = 4
	termDataActiveScreen = 6
	termDataCursorVis    = 7
	termDataScrollbar    = 9
	termDataTitle        = 12
	termDataMode         = 37

	rsDataCols        = 1
	rsDataRows        = 2
	rsDataDirty       = 3
	rsDataRowIterator = 4
	rsDataCursor      = 18
	rsDataColors      = 19

	rsRowDirty = 1
	rsRowCells = 3

	rsCellRaw           = 1
	rsCellStyle         = 2
	rsCellBgColor       = 5
	rsCellFgColor       = 6
	rsCellGraphemesUTF8 = 9

	cellDataWide = 3

	fmtOptUnwrap = 2
	fmtOptTrim   = 3

	searchOptNeedle        = 1
	searchDataTotalMatches = 3
	searchDataSelectedIdx  = 4

	styleFlagBold          = 1 << 0
	styleFlagItalic        = 1 << 1
	styleFlagFaint         = 1 << 2
	styleFlagInverse       = 1 << 4
	styleFlagInvisible     = 1 << 5
	styleFlagStrikethrough = 1 << 6
	styleFlagOverline      = 1 << 7
)

// ErrClosed is returned when an operation is attempted on a closed Terminal.
var ErrClosed = errors.New("vt: terminal closed")

type wasmEngine struct {
	mu  sync.Mutex
	ctx context.Context
	rt  wazero.Runtime
	mod api.Module
	mem api.Memory

	fnAlloc                  api.Function
	fnFree                   api.Function
	fnGhosttyFree            api.Function
	fnAllocOpaque            api.Function
	fnFreeOpaque             api.Function
	fnTakeOpaque             api.Function
	fnCodepointWidth         api.Function
	fnGraphemeWidth          api.Function
	fnTermNew                api.Function
	fnTermFree               api.Function
	fnTermWrite              api.Function
	fnTermResize             api.Function
	fnTermScrollViewport     api.Function
	fnTermSet                api.Function
	fnTermGet                api.Function
	fnRenderNew              api.Function
	fnRenderFree             api.Function
	fnRenderUpdate           api.Function
	fnRenderClean            api.Function
	fnRenderGet              api.Function
	fnRowIterNew             api.Function
	fnRowIterFree            api.Function
	fnRowIterNext            api.Function
	fnRowGet                 api.Function
	fnCellsNew               api.Function
	fnCellsFree              api.Function
	fnCellsNext              api.Function
	fnCellsGet               api.Function
	fnCellGet                api.Function
	fnFmtTermNew             api.Function
	fnFmtFree                api.Function
	fnFmtSet                 api.Function
	fnFmtFormatAlloc         api.Function
	fnSearchNew              api.Function
	fnSearchFree             api.Function
	fnSearchSet              api.Function
	fnSearchRun              api.Function
	fnSearchGet              api.Function
	fnSearchSelectNext       api.Function
	fnSearchSelectPrev       api.Function
	usingInterpreterFallback bool
}

var (
	sharedEngineOnce sync.Once
	sharedEngine     *wasmEngine
	sharedEngineErr  error
)

func initWasmRuntime(ctx context.Context) (wazero.Runtime, api.Module, bool, error) {
	forceInterp := os.Getenv("SHELLZERO_WASM_INTERPRETER") == "1"
	if !forceInterp {
		rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigCompiler())
		mod, err := rt.Instantiate(ctx, ghosttyWasmBytes)
		if err == nil {
			return rt, mod, false, nil
		}
		_ = rt.Close(ctx)
	}
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigInterpreter())
	mod, err := rt.Instantiate(ctx, ghosttyWasmBytes)
	if err != nil {
		_ = rt.Close(ctx)
		return nil, nil, true, err
	}
	return rt, mod, true, nil
}

func getEngine() (*wasmEngine, error) {
	sharedEngineOnce.Do(func() {
		ctx := context.Background()
		rt, mod, interp, err := initWasmRuntime(ctx)
		if err != nil {
			sharedEngineErr = fmt.Errorf("vt: init libghostty-vt wasm: %w", err)
			return
		}
		req := func(name string) api.Function {
			fn := mod.ExportedFunction(name)
			if fn == nil {
				sharedEngineErr = fmt.Errorf("vt: missing wasm export %q", name)
			}
			return fn
		}
		e := &wasmEngine{
			ctx:                      ctx,
			rt:                       rt,
			mod:                      mod,
			mem:                      mod.Memory(),
			fnAlloc:                  req("ghostty_wasm_alloc"),
			fnFree:                   req("ghostty_wasm_free"),
			fnGhosttyFree:            req("ghostty_free"),
			fnAllocOpaque:            req("ghostty_wasm_alloc_opaque"),
			fnFreeOpaque:             req("ghostty_wasm_free_opaque"),
			fnTakeOpaque:             req("ghostty_wasm_take_opaque"),
			fnCodepointWidth:         req("ghostty_unicode_codepoint_width"),
			fnGraphemeWidth:          req("ghostty_unicode_grapheme_width"),
			fnTermNew:                req("ghostty_terminal_new"),
			fnTermFree:               req("ghostty_terminal_free"),
			fnTermWrite:              req("ghostty_terminal_vt_write"),
			fnTermResize:             req("ghostty_terminal_resize"),
			fnTermScrollViewport:     req("ghostty_terminal_scroll_viewport"),
			fnTermSet:                req("ghostty_terminal_set"),
			fnTermGet:                req("ghostty_terminal_get"),
			fnRenderNew:              req("ghostty_render_state_new"),
			fnRenderFree:             req("ghostty_render_state_free"),
			fnRenderUpdate:           req("ghostty_render_state_update"),
			fnRenderClean:            req("ghostty_render_state_clean"),
			fnRenderGet:              req("ghostty_render_state_get"),
			fnRowIterNew:             req("ghostty_render_state_row_iterator_new"),
			fnRowIterFree:            req("ghostty_render_state_row_iterator_free"),
			fnRowIterNext:            req("ghostty_render_state_row_iterator_next"),
			fnRowGet:                 req("ghostty_render_state_row_get"),
			fnCellsNew:               req("ghostty_render_state_row_cells_new"),
			fnCellsFree:              req("ghostty_render_state_row_cells_free"),
			fnCellsNext:              req("ghostty_render_state_row_cells_next"),
			fnCellsGet:               req("ghostty_render_state_row_cells_get"),
			fnCellGet:                req("ghostty_cell_get"),
			fnFmtTermNew:             req("ghostty_formatter_terminal_new"),
			fnFmtFree:                req("ghostty_formatter_free"),
			fnFmtSet:                 req("ghostty_formatter_set"),
			fnFmtFormatAlloc:         req("ghostty_formatter_format_alloc"),
			fnSearchNew:              req("ghostty_search_new"),
			fnSearchFree:             req("ghostty_search_free"),
			fnSearchSet:              req("ghostty_search_set"),
			fnSearchRun:              req("ghostty_search_run"),
			fnSearchGet:              req("ghostty_search_get"),
			fnSearchSelectNext:       req("ghostty_search_select_next"),
			fnSearchSelectPrev:       req("ghostty_search_select_prev"),
			usingInterpreterFallback: interp,
		}
		if sharedEngineErr != nil {
			_ = rt.Close(ctx)
			return
		}
		sharedEngine = e
	})
	return sharedEngine, sharedEngineErr
}

func (e *wasmEngine) alloc(n uint32) (uint32, error) {
	res, err := e.fnAlloc.Call(e.ctx, uint64(n))
	if err != nil {
		return 0, err
	}
	ptr := uint32(res[0])
	if ptr == 0 && n > 0 {
		return 0, fmt.Errorf("vt: ghostty_wasm_alloc(%d) returned 0", n)
	}
	return ptr, nil
}

func (e *wasmEngine) free(ptr, n uint32) {
	if ptr != 0 {
		_, _ = e.fnFree.Call(e.ctx, uint64(ptr), uint64(n))
	}
}

func (e *wasmEngine) allocOpaque() (uint32, error) {
	res, err := e.fnAllocOpaque.Call(e.ctx)
	if err != nil {
		return 0, err
	}
	ptr := uint32(res[0])
	if ptr == 0 {
		return 0, errors.New("vt: ghostty_wasm_alloc_opaque OOM")
	}
	return ptr, nil
}

func (e *wasmEngine) takeOpaque(slot uint32) (uint32, error) {
	res, err := e.fnTakeOpaque.Call(e.ctx, uint64(slot))
	if err != nil {
		return 0, err
	}
	return uint32(res[0]), nil
}

func packMode(num uint16, ansi bool) uint16 {
	m := num & 0x7fff
	if ansi {
		m |= 0x8000
	}
	return m
}

// Version returns the embedded libghostty-vt version string.
func Version() string {
	return "1.1.0"
}

// UsingInterpreter reports whether wazero fell back to its W^X-safe interpreter.
func UsingInterpreter() bool {
	e, err := getEngine()
	if err != nil {
		return false
	}
	return e.usingInterpreterFallback
}

// CodepointWidth returns the terminal column width (0, 1, or 2) of r using libghostty-vt.
func CodepointWidth(r rune) uint8 {
	e, err := getEngine()
	if err != nil {
		return 1
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	res, err := e.fnCodepointWidth.Call(e.ctx, uint64(uint32(r)))
	if err != nil || len(res) == 0 {
		return 1
	}
	return uint8(res[0])
}

// GraphemeWidth measures the first grapheme cluster in runes under Mode 2027.
func GraphemeWidth(runes []rune) (consumed int, width uint8) {
	if len(runes) == 0 {
		return 0, 0
	}
	e, err := getEngine()
	if err != nil {
		return 1, 1
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	byteLen := uint32(len(runes) * 4)
	cpsPtr, err := e.alloc(byteLen)
	if err != nil {
		return 1, 1
	}
	defer e.free(cpsPtr, byteLen)
	wPtr, err := e.alloc(4)
	if err != nil {
		return 1, 1
	}
	defer e.free(wPtr, 4)

	buf := make([]byte, byteLen)
	for i, r := range runes {
		binary.LittleEndian.PutUint32(buf[i*4:], uint32(r))
	}
	e.mem.Write(cpsPtr, buf)
	res, err := e.fnGraphemeWidth.Call(e.ctx, uint64(cpsPtr), uint64(len(runes)), uint64(wPtr))
	if err != nil || len(res) == 0 {
		return 1, 1
	}
	w, _ := e.mem.ReadByte(wPtr)
	return int(int32(res[0])), w
}

// StringWidth measures total terminal column width under DEC Mode 2027.
func StringWidth(s string) int {
	if s == "" {
		return 0
	}
	runes := []rune(s)
	e, err := getEngine()
	if err != nil {
		return len(runes)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	byteLen := uint32(len(runes) * 4)
	cpsPtr, err := e.alloc(byteLen)
	if err != nil {
		return len(runes)
	}
	defer e.free(cpsPtr, byteLen)
	wPtr, err := e.alloc(4)
	if err != nil {
		return len(runes)
	}
	defer e.free(wPtr, 4)

	buf := make([]byte, byteLen)
	for i, r := range runes {
		binary.LittleEndian.PutUint32(buf[i*4:], uint32(r))
	}
	e.mem.Write(cpsPtr, buf)
	total := 0
	for i := 0; i < len(runes); {
		res, err := e.fnGraphemeWidth.Call(e.ctx, uint64(cpsPtr+uint32(i*4)), uint64(len(runes)-i), uint64(wPtr))
		if err != nil || len(res) == 0 {
			break
		}
		n := int(int32(res[0]))
		if n <= 0 {
			break
		}
		w, _ := e.mem.ReadByte(wPtr)
		total += int(w)
		i += n
	}
	return total
}

// Terminal wraps a libghostty-vt GhosttyTerminal inside wazero.
// Safe for concurrent use across goroutines.
type Terminal struct {
	e       *wasmEngine
	slot    uint32
	term    uint32
	render  uint32
	rowIter uint32
	cells   uint32
	search  uint32

	scratchScalar uint32
	scratchCursor uint32
	scratchColors uint32
	scratchStyle  uint32
	scratchRGB    uint32
	scratchGBuf   uint32
	utf8Buf       uint32
	utf8Cap       uint32

	closed bool
}

// NewTerminal allocates a new libghostty-vt terminal with Mode 2027 enabled.
func NewTerminal(cols, rows uint16) (*Terminal, error) {
	if cols == 0 || rows == 0 {
		return nil, fmt.Errorf("vt: invalid terminal size %dx%d", cols, rows)
	}
	e, err := getEngine()
	if err != nil {
		return nil, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()

	slot, err := e.allocOpaque()
	if err != nil {
		return nil, err
	}

	callNew := func(fn api.Function, args ...uint64) (uint32, error) {
		res, err := fn.Call(e.ctx, args...)
		if err != nil {
			return 0, err
		}
		if int32(res[0]) != wasmResultSuccess {
			return 0, fmt.Errorf("vt: wasm constructor failed (%d)", int32(res[0]))
		}
		return e.takeOpaque(slot)
	}

	term, err := callNew(e.fnTermNew, 0, uint64(slot), uint64(cols), uint64(rows))
	if err != nil {
		_, _ = e.fnFreeOpaque.Call(e.ctx, uint64(slot))
		return nil, err
	}
	render, err := callNew(e.fnRenderNew, 0, uint64(slot))
	if err != nil {
		_, _ = e.fnTermFree.Call(e.ctx, uint64(term))
		_, _ = e.fnFreeOpaque.Call(e.ctx, uint64(slot))
		return nil, err
	}
	rowIter, err := callNew(e.fnRowIterNew, 0, uint64(slot))
	if err != nil {
		_, _ = e.fnRenderFree.Call(e.ctx, uint64(render))
		_, _ = e.fnTermFree.Call(e.ctx, uint64(term))
		_, _ = e.fnFreeOpaque.Call(e.ctx, uint64(slot))
		return nil, err
	}
	cells, err := callNew(e.fnCellsNew, 0, uint64(slot))
	if err != nil {
		_, _ = e.fnRowIterFree.Call(e.ctx, uint64(rowIter))
		_, _ = e.fnRenderFree.Call(e.ctx, uint64(render))
		_, _ = e.fnTermFree.Call(e.ctx, uint64(term))
		_, _ = e.fnFreeOpaque.Call(e.ctx, uint64(slot))
		return nil, err
	}

	var (
		scScalar, scCursor, scColors, scStyle, scRGB, scGBuf, utf8Buf uint32
		utf8Cap                                                        = uint32(128)
	)
	unwind := func() {
		if utf8Buf != 0 {
			e.free(utf8Buf, utf8Cap)
		}
		if scGBuf != 0 {
			e.free(scGBuf, 12)
		}
		if scRGB != 0 {
			e.free(scRGB, 8)
		}
		if scStyle != 0 {
			e.free(scStyle, 16)
		}
		if scColors != 0 {
			e.free(scColors, 784)
		}
		if scCursor != 0 {
			e.free(scCursor, 20)
		}
		if scScalar != 0 {
			e.free(scScalar, 32)
		}
		_, _ = e.fnCellsFree.Call(e.ctx, uint64(cells))
		_, _ = e.fnRowIterFree.Call(e.ctx, uint64(rowIter))
		_, _ = e.fnRenderFree.Call(e.ctx, uint64(render))
		_, _ = e.fnTermFree.Call(e.ctx, uint64(term))
		_, _ = e.fnFreeOpaque.Call(e.ctx, uint64(slot))
	}
	if scScalar, err = e.alloc(32); err != nil {
		unwind()
		return nil, err
	}
	if scCursor, err = e.alloc(20); err != nil {
		unwind()
		return nil, err
	}
	if scColors, err = e.alloc(784); err != nil {
		unwind()
		return nil, err
	}
	if scStyle, err = e.alloc(16); err != nil {
		unwind()
		return nil, err
	}
	if scRGB, err = e.alloc(8); err != nil {
		unwind()
		return nil, err
	}
	if scGBuf, err = e.alloc(12); err != nil {
		unwind()
		return nil, err
	}
	if utf8Buf, err = e.alloc(utf8Cap); err != nil {
		unwind()
		return nil, err
	}

	t := &Terminal{
		e:             e,
		slot:          slot,
		term:          term,
		render:        render,
		rowIter:       rowIter,
		cells:         cells,
		scratchScalar: scScalar,
		scratchCursor: scCursor,
		scratchColors: scColors,
		scratchStyle:  scStyle,
		scratchRGB:    scRGB,
		scratchGBuf:   scGBuf,
		utf8Buf:       utf8Buf,
		utf8Cap:       utf8Cap,
	}

	// Enable DEC Mode 2027 (Grapheme Clustering) by default.
	var modeCfg [4]byte
	binary.LittleEndian.PutUint16(modeCfg[0:2], packMode(ModeGraphemeCluster, false))
	modeCfg[2] = 1
	e.mem.Write(scScalar, modeCfg[:])
	_, _ = e.fnTermSet.Call(e.ctx, uint64(term), termOptMode, uint64(scScalar))

	return t, nil
}

// Close releases all underlying WASM allocations.
func (t *Terminal) Close() error {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return nil
	}
	t.closed = true
	if t.search != 0 {
		_, _ = t.e.fnSearchFree.Call(t.e.ctx, uint64(t.search))
		t.search = 0
	}
	_, _ = t.e.fnCellsFree.Call(t.e.ctx, uint64(t.cells))
	_, _ = t.e.fnRowIterFree.Call(t.e.ctx, uint64(t.rowIter))
	_, _ = t.e.fnRenderFree.Call(t.e.ctx, uint64(t.render))
	_, _ = t.e.fnTermFree.Call(t.e.ctx, uint64(t.term))
	_, _ = t.e.fnFreeOpaque.Call(t.e.ctx, uint64(t.slot))
	t.e.free(t.scratchScalar, 32)
	t.e.free(t.scratchCursor, 20)
	t.e.free(t.scratchColors, 784)
	t.e.free(t.scratchStyle, 16)
	t.e.free(t.scratchRGB, 8)
	t.e.free(t.scratchGBuf, 12)
	t.e.free(t.utf8Buf, t.utf8Cap)
	return nil
}

// Write feeds raw VT/UTF-8 bytes into libghostty-vt.
func (t *Terminal) Write(data []byte) error {
	if len(data) == 0 {
		return nil
	}
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	ptr, err := t.e.alloc(uint32(len(data)))
	if err != nil {
		return err
	}
	defer t.e.free(ptr, uint32(len(data)))
	t.e.mem.Write(ptr, data)
	_, err = t.e.fnTermWrite.Call(t.e.ctx, uint64(t.term), uint64(ptr), uint64(len(data)))
	return err
}

// Resize updates grid dimensions (reflowing wrapped lines).
func (t *Terminal) Resize(cols, rows uint16, cellWidthPx, cellHeightPx uint32) error {
	if cols == 0 || rows == 0 {
		return fmt.Errorf("vt: invalid resize %dx%d", cols, rows)
	}
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	res, err := t.e.fnTermResize.Call(t.e.ctx, uint64(t.term), uint64(cols), uint64(rows), uint64(cellWidthPx), uint64(cellHeightPx))
	if err != nil {
		return err
	}
	if int32(res[0]) != wasmResultSuccess {
		return fmt.Errorf("vt: resize failed (%d)", int32(res[0]))
	}
	return nil
}

// Size returns the current terminal (cols, rows).
func (t *Terminal) Size() (cols, rows uint16, err error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return 0, 0, ErrClosed
	}
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataCols, uint64(t.scratchScalar))
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataRows, uint64(t.scratchScalar+4))
	c, _ := t.e.mem.ReadUint16Le(t.scratchScalar)
	r, _ := t.e.mem.ReadUint16Le(t.scratchScalar + 4)
	return c, r, nil
}

// Cursor returns active cursor position and visibility.
func (t *Terminal) Cursor() (x, y uint16, visible bool, err error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return 0, 0, false, ErrClosed
	}
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataCursorX, uint64(t.scratchScalar))
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataCursorY, uint64(t.scratchScalar+4))
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataCursorVis, uint64(t.scratchScalar+8))
	cx, _ := t.e.mem.ReadUint16Le(t.scratchScalar)
	cy, _ := t.e.mem.ReadUint16Le(t.scratchScalar + 4)
	vis, _ := t.e.mem.ReadByte(t.scratchScalar + 8)
	return cx, cy, vis != 0, nil
}

// Title returns the current terminal title set via OSC 0/2.
func (t *Terminal) Title() (string, error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return "", ErrClosed
	}
	res, err := t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataTitle, uint64(t.scratchScalar))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return "", nil
	}
	ptr, _ := t.e.mem.ReadUint32Le(t.scratchScalar)
	n, _ := t.e.mem.ReadUint32Le(t.scratchScalar + 4)
	if ptr == 0 || n == 0 {
		return "", nil
	}
	raw, ok := t.e.mem.Read(ptr, n)
	if !ok {
		return "", nil
	}
	return string(raw), nil
}

// ActiveScreen reports primary vs alternate screen.
func (t *Terminal) ActiveScreen() (ScreenKind, error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ScreenPrimary, ErrClosed
	}
	_, _ = t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataActiveScreen, uint64(t.scratchScalar))
	scr, _ := t.e.mem.ReadUint32Le(t.scratchScalar)
	if scr == 1 {
		return ScreenAlternate, nil
	}
	return ScreenPrimary, nil
}

// SetMode sets a DEC private mode (ansi=false) or ANSI mode (ansi=true).
func (t *Terminal) SetMode(mode uint16, ansi bool, value bool) error {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	var cfg [4]byte
	binary.LittleEndian.PutUint16(cfg[0:2], packMode(mode, ansi))
	if value {
		cfg[2] = 1
	}
	t.e.mem.Write(t.scratchScalar, cfg[:])
	res, err := t.e.fnTermSet.Call(t.e.ctx, uint64(t.term), termOptMode, uint64(t.scratchScalar))
	if err != nil {
		return err
	}
	if int32(res[0]) != wasmResultSuccess {
		return fmt.Errorf("vt: set mode %d failed (%d)", mode, int32(res[0]))
	}
	return nil
}

// Mode queries a DEC private mode (ansi=false) or ANSI mode (ansi=true).
func (t *Terminal) Mode(mode uint16, ansi bool) (bool, error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return false, ErrClosed
	}
	var cfg [4]byte
	binary.LittleEndian.PutUint16(cfg[0:2], packMode(mode, ansi))
	t.e.mem.Write(t.scratchScalar, cfg[:])
	res, err := t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataMode, uint64(t.scratchScalar))
	if err != nil {
		return false, err
	}
	if int32(res[0]) != wasmResultSuccess {
		return false, fmt.Errorf("vt: get mode %d failed (%d)", mode, int32(res[0]))
	}
	v, _ := t.e.mem.ReadByte(t.scratchScalar + 2)
	return v != 0, nil
}

// ScrollViewport scrolls scrollback history by tag (ScrollTop, ScrollBottom, ScrollDelta).
func (t *Terminal) ScrollViewport(tag int32, delta int32) error {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ErrClosed
	}
	var buf [24]byte
	binary.LittleEndian.PutUint32(buf[0:4], uint32(tag))
	if tag == ScrollDelta {
		binary.LittleEndian.PutUint32(buf[8:12], uint32(delta))
	}
	t.e.mem.Write(t.scratchScalar, buf[:])
	_, err := t.e.fnTermScrollViewport.Call(t.e.ctx, uint64(t.term), uint64(t.scratchScalar))
	return err
}

// Scrollbar returns scrollback total lines, viewport offset, and viewport height.
func (t *Terminal) Scrollbar() ScrollbarInfo {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return ScrollbarInfo{AtBottom: true}
	}
	var zeros [24]byte
	t.e.mem.Write(t.scratchScalar, zeros[:])
	res, err := t.e.fnTermGet.Call(t.e.ctx, uint64(t.term), termDataScrollbar, uint64(t.scratchScalar))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return ScrollbarInfo{AtBottom: true}
	}
	total, _ := t.e.mem.ReadUint64Le(t.scratchScalar)
	offset, _ := t.e.mem.ReadUint64Le(t.scratchScalar + 8)
	length, _ := t.e.mem.ReadUint64Le(t.scratchScalar + 16)
	return ScrollbarInfo{
		Total:    total,
		Offset:   offset,
		Len:      length,
		AtBottom: offset+length >= total,
	}
}

func (t *Terminal) readSearchStatsLocked() SearchStats {
	if t.search == 0 {
		return SearchStats{SelectedIndex: -1}
	}
	_, _ = t.e.fnSearchGet.Call(t.e.ctx, uint64(t.search), searchDataTotalMatches, uint64(t.scratchScalar))
	total, _ := t.e.mem.ReadUint32Le(t.scratchScalar)
	res, err := t.e.fnSearchGet.Call(t.e.ctx, uint64(t.search), searchDataSelectedIdx, uint64(t.scratchScalar+4))
	sel := -1
	if err == nil && int32(res[0]) == wasmResultSuccess {
		v, _ := t.e.mem.ReadUint32Le(t.scratchScalar + 4)
		sel = int(v)
	}
	return SearchStats{Total: int(total), SelectedIndex: sel}
}

// SearchStart searches scrollback + active screen via libghostty-vt.
func (t *Terminal) SearchStart(query string) SearchStats {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return SearchStats{SelectedIndex: -1}
	}
	if query == "" {
		if t.search != 0 {
			_, _ = t.e.fnSearchSet.Call(t.e.ctx, uint64(t.search), searchOptNeedle, 0)
		}
		return SearchStats{SelectedIndex: -1}
	}
	if t.search == 0 {
		res, err := t.e.fnSearchNew.Call(t.e.ctx, 0, uint64(t.slot), uint64(t.term))
		if err != nil || int32(res[0]) != wasmResultSuccess {
			return SearchStats{SelectedIndex: -1}
		}
		sh, err := t.e.takeOpaque(t.slot)
		if err != nil {
			return SearchStats{SelectedIndex: -1}
		}
		t.search = sh
	}
	raw := []byte(query)
	strBuf, err := t.e.alloc(uint32(len(raw)))
	if err != nil {
		return SearchStats{SelectedIndex: -1}
	}
	defer t.e.free(strBuf, uint32(len(raw)))
	t.e.mem.Write(strBuf, raw)
	var gs [8]byte
	binary.LittleEndian.PutUint32(gs[0:4], strBuf)
	binary.LittleEndian.PutUint32(gs[4:8], uint32(len(raw)))
	t.e.mem.Write(t.scratchScalar, gs[:])
	_, _ = t.e.fnSearchSet.Call(t.e.ctx, uint64(t.search), searchOptNeedle, uint64(t.scratchScalar))
	_, _ = t.e.fnSearchRun.Call(t.e.ctx, uint64(t.search))
	stats := t.readSearchStatsLocked()
	if stats.Total > 0 && stats.SelectedIndex < 0 {
		_, _ = t.e.fnSearchSelectNext.Call(t.e.ctx, uint64(t.search))
		return t.readSearchStatsLocked()
	}
	return stats
}

// SearchNext selects the next search match.
func (t *Terminal) SearchNext() SearchStats {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed || t.search == 0 {
		return SearchStats{SelectedIndex: -1}
	}
	_, _ = t.e.fnSearchSelectNext.Call(t.e.ctx, uint64(t.search))
	return t.readSearchStatsLocked()
}

// SearchPrev selects the previous search match.
func (t *Terminal) SearchPrev() SearchStats {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed || t.search == 0 {
		return SearchStats{SelectedIndex: -1}
	}
	_, _ = t.e.fnSearchSelectPrev.Call(t.e.ctx, uint64(t.search))
	return t.readSearchStatsLocked()
}

// SearchClear clears active search highlights.
func (t *Terminal) SearchClear() {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed || t.search == 0 {
		return
	}
	_, _ = t.e.fnSearchSet.Call(t.e.ctx, uint64(t.search), searchOptNeedle, 0)
}

// PlainText extracts screen + scrollback as UTF-8 text via GhosttyFormatter.
func (t *Terminal) PlainText(unwrap, trim bool) (string, error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return "", ErrClosed
	}
	res, err := t.e.fnFmtTermNew.Call(t.e.ctx, 0, uint64(t.slot), uint64(t.term))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return "", fmt.Errorf("vt: formatter_terminal_new failed")
	}
	fm, err := t.e.takeOpaque(t.slot)
	if err != nil {
		return "", err
	}
	defer func() { _, _ = t.e.fnFmtFree.Call(t.e.ctx, uint64(fm)) }()

	b := byte(0)
	if unwrap {
		b = 1
	}
	t.e.mem.WriteByte(t.scratchScalar, b)
	_, _ = t.e.fnFmtSet.Call(t.e.ctx, uint64(fm), fmtOptUnwrap, uint64(t.scratchScalar))
	b = 0
	if trim {
		b = 1
	}
	t.e.mem.WriteByte(t.scratchScalar, b)
	_, _ = t.e.fnFmtSet.Call(t.e.ctx, uint64(fm), fmtOptTrim, uint64(t.scratchScalar))

	outPtrSlot := t.scratchScalar
	outLenSlot := t.scratchScalar + 8
	res, err = t.e.fnFmtFormatAlloc.Call(t.e.ctx, uint64(fm), 0, uint64(outPtrSlot), uint64(outLenSlot))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return "", fmt.Errorf("vt: format_alloc failed")
	}
	bufPtr, _ := t.e.mem.ReadUint32Le(outPtrSlot)
	bufLen, _ := t.e.mem.ReadUint32Le(outLenSlot)
	if bufPtr == 0 || bufLen == 0 {
		return "", nil
	}
	defer func() { _, _ = t.e.fnGhosttyFree.Call(t.e.ctx, 0, uint64(bufPtr), uint64(bufLen)) }()
	raw, ok := t.e.mem.Read(bufPtr, bufLen)
	if !ok {
		return "", nil
	}
	return string(raw), nil
}

// Snapshot updates Ghostty's RenderState and extracts the full viewport grid.
func (t *Terminal) Snapshot() (*RenderSnapshot, error) {
	t.e.mu.Lock()
	defer t.e.mu.Unlock()
	if t.closed {
		return nil, ErrClosed
	}
	res, err := t.e.fnRenderUpdate.Call(t.e.ctx, uint64(t.render), uint64(t.term))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return nil, fmt.Errorf("vt: render_state_update failed")
	}

	sc := t.scratchScalar
	_, _ = t.e.fnRenderGet.Call(t.e.ctx, uint64(t.render), rsDataCols, uint64(sc))
	_, _ = t.e.fnRenderGet.Call(t.e.ctx, uint64(t.render), rsDataRows, uint64(sc+4))
	cols, _ := t.e.mem.ReadUint16Le(sc)
	rows, _ := t.e.mem.ReadUint16Le(sc + 4)

	// Cursor sized struct (20 bytes)
	var curBuf [20]byte
	binary.LittleEndian.PutUint32(curBuf[0:4], 20)
	t.e.mem.Write(t.scratchCursor, curBuf[:])
	_, _ = t.e.fnRenderGet.Call(t.e.ctx, uint64(t.render), rsDataCursor, uint64(t.scratchCursor))
	curRaw, _ := t.e.mem.Read(t.scratchCursor, 20)

	// Colors sized struct (784 bytes)
	var colHdr [12]byte
	binary.LittleEndian.PutUint32(colHdr[0:4], 784)
	t.e.mem.Write(t.scratchColors, colHdr[:])
	_, _ = t.e.fnRenderGet.Call(t.e.ctx, uint64(t.render), rsDataColors, uint64(t.scratchColors))
	colRaw, _ := t.e.mem.Read(t.scratchColors, 12)

	snap := &RenderSnapshot{
		Cols: cols,
		Rows: rows,
		Cursor: CursorState{
			X:        binary.LittleEndian.Uint16(curRaw[6:8]),
			Y:        binary.LittleEndian.Uint16(curRaw[8:10]),
			WideTail: curRaw[10] != 0,
			Visible:  curRaw[4] != 0 && curRaw[11] != 0,
			Blinking: curRaw[12] != 0,
		},
		Background: RGB{R: colRaw[4], G: colRaw[5], B: colRaw[6]},
		Foreground: RGB{R: colRaw[7], G: colRaw[8], B: colRaw[9]},
		Grid:       make([]Row, 0, int(rows)),
	}

	t.e.mem.WriteUint32Le(sc, t.rowIter)
	res, err = t.e.fnRenderGet.Call(t.e.ctx, uint64(t.render), rsDataRowIterator, uint64(sc))
	if err != nil || int32(res[0]) != wasmResultSuccess {
		return nil, fmt.Errorf("vt: get row iterator failed")
	}

	rowIdx := 0
	var gbufHdr [12]byte
	for {
		nextRes, err := t.e.fnRowIterNext.Call(t.e.ctx, uint64(t.rowIter))
		if err != nil || nextRes[0] == 0 {
			break
		}
		_, _ = t.e.fnRowGet.Call(t.e.ctx, uint64(t.rowIter), rsRowDirty, uint64(sc))
		dirtyByte, _ := t.e.mem.ReadByte(sc)

		t.e.mem.WriteUint32Le(sc, t.cells)
		res, err := t.e.fnRowGet.Call(t.e.ctx, uint64(t.rowIter), rsRowCells, uint64(sc))
		if err != nil || int32(res[0]) != wasmResultSuccess {
			return nil, fmt.Errorf("vt: row_get cells failed")
		}

		row := Row{
			Y:     rowIdx,
			Dirty: dirtyByte != 0,
			Cells: make([]Cell, 0, int(cols)),
		}

		for {
			cNext, err := t.e.fnCellsNext.Call(t.e.ctx, uint64(t.cells))
			if err != nil || cNext[0] == 0 {
				break
			}

			wide := WideNarrow
			if r, err := t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellRaw, uint64(sc)); err == nil && int32(r[0]) == wasmResultSuccess {
				rawCell, _ := t.e.mem.ReadUint64Le(sc)
				if r2, err := t.e.fnCellGet.Call(t.e.ctx, rawCell, cellDataWide, uint64(sc+8)); err == nil && int32(r2[0]) == wasmResultSuccess {
					w, _ := t.e.mem.ReadUint32Le(sc + 8)
					wide = WideKind(w)
				}
			}

			var grapheme string
			if wide != WideSpacerTail && wide != WideSpacerHead {
				binary.LittleEndian.PutUint32(gbufHdr[0:4], t.utf8Buf)
				binary.LittleEndian.PutUint32(gbufHdr[4:8], t.utf8Cap)
				binary.LittleEndian.PutUint32(gbufHdr[8:12], 0)
				t.e.mem.Write(t.scratchGBuf, gbufHdr[:])
				gRes, err := t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellGraphemesUTF8, uint64(t.scratchGBuf))
				if err == nil && int32(gRes[0]) == wasmResultOutOfSpace {
					needed, _ := t.e.mem.ReadUint32Le(t.scratchGBuf + 8)
					newCap := t.utf8Cap * 2
					if needed > newCap {
						newCap = needed
					}
					if newBuf, aerr := t.e.alloc(newCap); aerr == nil {
						oldBuf, oldCap := t.utf8Buf, t.utf8Cap
						t.utf8Buf = newBuf
						t.utf8Cap = newCap
						t.e.free(oldBuf, oldCap)
						binary.LittleEndian.PutUint32(gbufHdr[0:4], t.utf8Buf)
						binary.LittleEndian.PutUint32(gbufHdr[4:8], t.utf8Cap)
						binary.LittleEndian.PutUint32(gbufHdr[8:12], 0)
						t.e.mem.Write(t.scratchGBuf, gbufHdr[:])
						gRes, err = t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellGraphemesUTF8, uint64(t.scratchGBuf))
					}
				}
				if err == nil && int32(gRes[0]) == wasmResultSuccess {
					gLen, _ := t.e.mem.ReadUint32Le(t.scratchGBuf + 8)
					if gLen > 0 {
						if gRaw, ok := t.e.mem.Read(t.utf8Buf, gLen); ok {
							grapheme = string(gRaw)
						}
					}
				}
			}

			var st Style
			if r, err := t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellStyle, uint64(t.scratchStyle)); err == nil && int32(r[0]) == wasmResultSuccess {
				if stRaw, ok := t.e.mem.Read(t.scratchStyle, 16); ok {
					flags := binary.LittleEndian.Uint16(stRaw[12:14])
					st.Bold = (flags & styleFlagBold) != 0
					st.Italic = (flags & styleFlagItalic) != 0
					st.Faint = (flags & styleFlagFaint) != 0
					st.Inverse = (flags & styleFlagInverse) != 0
					st.Invisible = (flags & styleFlagInvisible) != 0
					st.Strikethrough = (flags & styleFlagStrikethrough) != 0
					st.Overline = (flags & styleFlagOverline) != 0
					st.Underline = uint8((flags >> 8) & 0x7)
					if stRaw[8] == 2 {
						st.HasULColor = true
						st.ULColor = RGB{R: stRaw[9], G: stRaw[10], B: stRaw[11]}
					}
				}
			}
			if r, err := t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellFgColor, uint64(t.scratchRGB)); err == nil && int32(r[0]) == wasmResultSuccess {
				if rgb, ok := t.e.mem.Read(t.scratchRGB, 3); ok {
					st.HasFG = true
					st.FG = RGB{R: rgb[0], G: rgb[1], B: rgb[2]}
				}
			}
			if r, err := t.e.fnCellsGet.Call(t.e.ctx, uint64(t.cells), rsCellBgColor, uint64(t.scratchRGB)); err == nil && int32(r[0]) == wasmResultSuccess {
				if rgb, ok := t.e.mem.Read(t.scratchRGB, 3); ok {
					st.HasBG = true
					st.BG = RGB{R: rgb[0], G: rgb[1], B: rgb[2]}
				}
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

	_, _ = t.e.fnRenderClean.Call(t.e.ctx, uint64(t.render))
	return snap, nil
}
