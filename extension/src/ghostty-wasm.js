/**
 * ShellZero Ghostty VT 1.1.0 WebAssembly Wrapper (zero dependencies)
 *
 * Uses official prebuilt ghostty-vt-1.1.0-small.wasm (MIT license, 0 imports).
 * All wasm32 struct sizes and field offsets match ghostty_type_json() verbatim.
 */

const RESULT_SUCCESS = 0;
const RESULT_OUT_OF_SPACE = -3;

// DEC Private Modes
export const MODE_CURSOR_KEYS = 1;
export const MODE_CURSOR_VISIBLE = 25;
export const MODE_MOUSE_NORMAL = 1000;
export const MODE_MOUSE_BUTTON = 1002;
export const MODE_MOUSE_ANY = 1003;
export const MODE_MOUSE_SGR = 1006;
export const MODE_ALT_SCREEN = 1049;
export const MODE_BRACKETED_PASTE = 2004;
export const MODE_SYNCHRONIZED_OUTPUT = 2026;
export const MODE_GRAPHEME_CLUSTER = 2027;

// GhosttyCellWide values
export const WIDE_NARROW = 0;
export const WIDE_DOUBLE = 1;
export const WIDE_SPACER_TAIL = 2;
export const WIDE_SPACER_HEAD = 3;

// GhosttyStyleFlags bits
export const STYLE_BOLD = 1 << 0;
export const STYLE_ITALIC = 1 << 1;
export const STYLE_FAINT = 1 << 2;
export const STYLE_BLINK = 1 << 3;
export const STYLE_INVERSE = 1 << 4;
export const STYLE_INVISIBLE = 1 << 5;
export const STYLE_STRIKETHROUGH = 1 << 6;
export const STYLE_OVERLINE = 1 << 7;

export const UNDERLINE_NONE = 0;
export const UNDERLINE_SINGLE = 1;
export const UNDERLINE_DOUBLE = 2;
export const UNDERLINE_CURLY = 3;
export const UNDERLINE_DOTTED = 4;
export const UNDERLINE_DASHED = 5;

export function styleUnderline(flags) {
  return (flags >> 8) & 0x7;
}

// GhosttyTerminalOption / Data enums
const TERM_OPT_MODE = 35;
const TERM_DATA_COLS = 1;
const TERM_DATA_ROWS = 2;
const TERM_DATA_CURSOR_X = 3;
const TERM_DATA_CURSOR_Y = 4;
const TERM_DATA_ACTIVE_SCREEN = 6;
const TERM_DATA_CURSOR_VISIBLE = 7;
const TERM_DATA_SCROLLBAR = 9;
const TERM_DATA_TITLE = 12;
const TERM_DATA_MODE = 37;

// GhosttyRenderStateData enums
const RS_DATA_COLS = 1;
const RS_DATA_ROWS = 2;
const RS_DATA_DIRTY = 3;
const RS_DATA_ROW_ITERATOR = 4;
const RS_DATA_CURSOR = 18;
const RS_DATA_COLORS = 19;

// GhosttyRenderStateRowData enums
const RS_ROW_DIRTY = 1;
const RS_ROW_CELLS = 3;

// GhosttyRenderStateRowCellsData enums
const RS_CELL_RAW = 1;
const RS_CELL_STYLE = 2;
const RS_CELL_BG_COLOR = 5;
const RS_CELL_FG_COLOR = 6;
const RS_CELL_GRAPHEMES_UTF8 = 9;

// GhosttyCellData
const CELL_DATA_WIDE = 3;

// GhosttyFormatterOption
const FMT_OPT_UNWRAP = 2;
const FMT_OPT_TRIM = 3;

// GhosttySearchOption / Data
const SEARCH_OPT_NEEDLE = 1;
const SEARCH_DATA_TOTAL_MATCHES = 3;
const SEARCH_DATA_SELECTED_INDEX = 4;

// GhosttyRenderStateDirty
export const DIRTY_FALSE = 0;
export const DIRTY_PARTIAL = 1;
export const DIRTY_FULL = 2;

const MAX_OSC52_BYTES = 1024 * 1024; // 1 MiB safety cap

// GhosttyTerminalScrollViewportTag
export const SCROLL_TOP = 0;
export const SCROLL_BOTTOM = 1;
export const SCROLL_DELTA = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function packMode(num, ansi = false) {
  return (num & 0x7fff) | (ansi ? 0x8000 : 0);
}

/**
 * Loads and wraps an instantiated libghostty-vt 1.1.0 WASM module.
 */
export class GhosttyVT {
  constructor(exports) {
    this.e = exports;
    this._cachedBuf = null;
    this._u8 = null;
    this._dv = null;
    this._u32 = null;
  }

  /**
   * Load from a browser URL (fetch/instantiateStreaming) or a raw ArrayBuffer/Uint8Array (Node/tests).
   */
  static async load(source) {
    let instance;
    if (typeof source === "string") {
      const resp = await fetch(source);
      if (!resp.ok) {
        throw new Error(`Failed to fetch ghostty-vt.wasm (${resp.status})`);
      }
      if (typeof WebAssembly.instantiateStreaming === "function") {
        try {
          ({ instance } = await WebAssembly.instantiateStreaming(resp.clone()));
        } catch {
          const bytes = await resp.arrayBuffer();
          ({ instance } = await WebAssembly.instantiate(bytes));
        }
      } else {
        const bytes = await resp.arrayBuffer();
        ({ instance } = await WebAssembly.instantiate(bytes));
      }
    } else {
      ({ instance } = await WebAssembly.instantiate(source));
    }
    return new GhosttyVT(instance.exports);
  }

  _views() {
    const buf = this.e.memory.buffer;
    if (buf !== this._cachedBuf) {
      this._cachedBuf = buf;
      this._u8 = new Uint8Array(buf);
      this._dv = new DataView(buf);
      this._u32 = new Uint32Array(buf);
    }
    return { u8: this._u8, dv: this._dv, u32: this._u32 };
  }

  _alloc(len) {
    const ptr = this.e.ghostty_wasm_alloc(len);
    if (ptr === 0 && len > 0) {
      throw new Error(`ghostty_wasm_alloc(${len}) out of memory`);
    }
    return ptr;
  }

  _free(ptr, len) {
    if (ptr !== 0) {
      this.e.ghostty_wasm_free(ptr, len);
    }
  }

  /**
   * Measure terminal column width of a single Unicode codepoint (0, 1, or 2).
   */
  codepointWidth(cp) {
    return this.e.ghostty_unicode_codepoint_width(cp >>> 0);
  }

  /**
   * Measure terminal column width of a full string using DEC Mode 2027
   * grapheme clustering rules (identical to Ghostty's screen layout).
   */
  stringWidth(str) {
    if (!str) return 0;
    const cps = [];
    for (const ch of str) {
      cps.push(ch.codePointAt(0));
    }
    const byteLen = cps.length * 4;
    const cpsPtr = this._alloc(byteLen);
    const widthPtr = this._alloc(4);
    try {
      const { dv } = this._views();
      for (let i = 0; i < cps.length; i++) {
        dv.setUint32(cpsPtr + i * 4, cps[i], true);
      }
      let total = 0;
      for (let i = 0; i < cps.length; ) {
        const consumed = this.e.ghostty_unicode_grapheme_width(
          cpsPtr + i * 4,
          cps.length - i,
          widthPtr,
        );
        if (consumed <= 0) break;
        total += this._views().u8[widthPtr];
        i += consumed;
      }
      return total;
    } finally {
      this._free(widthPtr, 4);
      this._free(cpsPtr, byteLen);
    }
  }

  /**
   * Create a new virtual terminal instance with DEC Mode 2027 enabled.
   */
  createTerminal(cols = 80, rows = 24) {
    return new GhosttyTerminal(this, cols, rows);
  }
}

/**
 * High-performance terminal emulator instance backed by libghostty-vt WASM.
 */
export class GhosttyTerminal {
  constructor(vt, cols, rows) {
    this.vt = vt;
    this.e = vt.e;
    this.closed = false;

    this._slot = this.e.ghostty_wasm_alloc_opaque();
    if (!this._slot) throw new Error("ghostty_wasm_alloc_opaque OOM");

    const takeOpaque = (fn) => {
      const res = fn(this._slot);
      if (res !== RESULT_SUCCESS) {
        throw new Error(`libghostty-vt constructor failed (${res})`);
      }
      return this.e.ghostty_wasm_take_opaque(this._slot);
    };

    this._term = takeOpaque((s) => this.e.ghostty_terminal_new(0, s, cols, rows));
    this._render = takeOpaque((s) => this.e.ghostty_render_state_new(0, s));
    this._rowIter = takeOpaque((s) => this.e.ghostty_render_state_row_iterator_new(0, s));
    this._cells = takeOpaque((s) => this.e.ghostty_render_state_row_cells_new(0, s));
    this._search = 0;
    this._osc52Carry = "";

    // Pre-allocated scratch buffers reused on every render frame (zero per-frame allocs).
    this._scratchScalar = vt._alloc(32); // u16/u32/u64/bool/mode/string/scroll
    this._scratchCursor = vt._alloc(20); // GhosttyRenderStateCursor
    this._scratchColors = vt._alloc(784); // GhosttyRenderStateColors
    this._scratchStyle = vt._alloc(16); // GhosttyStyle
    this._scratchRGB = vt._alloc(8); // GhosttyColorRgb (fg/bg)
    this._scratchGBuf = vt._alloc(12); // GhosttyBuffer
    this._utf8Cap = 128;
    this._utf8Buf = vt._alloc(this._utf8Cap);

    // Enable DEC Mode 2027 (Grapheme Clustering) by default for Vietnamese/CJK/Emoji parity.
    this.setMode(MODE_GRAPHEME_CLUSTER, true, false);
  }

  _ensureOpen() {
    if (this.closed) throw new Error("GhosttyTerminal is closed");
  }

  /**
   * Feeds raw VT/UTF-8 bytes into libghostty-vt.
   * Optional callbacks:
   *   - onReply(Uint8Array): responds immediately to DSR (6n), DA1/DA2, DECRQM.
   *   - onOsc52(string): receives write-only OSC 52 remote clipboard payloads (tmux/nvim).
   */
  write(data, onReply = null, onOsc52 = null) {
    this._ensureOpen();
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    if (!bytes || bytes.length === 0) return;
    const ptr = this.vt._alloc(bytes.length);
    try {
      this.vt._views().u8.set(bytes, ptr);
      this.e.ghostty_terminal_vt_write(this._term, ptr, bytes.length);
    } finally {
      this.vt._free(ptr, bytes.length);
    }
    if (onReply) {
      this._scanAndReplyQueries(bytes, onReply);
    }
    if (onOsc52) {
      this._scanOsc52(bytes, onOsc52);
    }
  }

  _scanOsc52(bytes, onOsc52) {
    // Fast path: skip decoding unless carrying an open OSC 52 or seeing ESC (0x1b).
    if (!this._osc52Carry && !bytes.includes(0x1b)) return;
    const chunk = decoder.decode(bytes);
    let buf = this._osc52Carry + chunk;
    this._osc52Carry = "";

    let idx = 0;
    while (idx < buf.length) {
      const start = buf.indexOf("\x1b]52;", idx);
      if (start === -1) break;
      const bel = buf.indexOf("\x07", start + 5);
      const st = buf.indexOf("\x1b\\", start + 5);
      let end = -1;
      let skipLen = 0;
      if (bel !== -1 && (st === -1 || bel < st)) {
        end = bel;
        skipLen = 1;
      } else if (st !== -1) {
        end = st;
        skipLen = 2;
      }
      if (end === -1) {
        // Incomplete OSC 52 spanning chunks; buffer safely up to 1 MiB.
        const rem = buf.slice(start);
        if (rem.length <= MAX_OSC52_BYTES) {
          this._osc52Carry = rem;
        }
        break;
      }
      const body = buf.slice(start + 5, end);
      const semi = body.indexOf(";");
      if (semi !== -1) {
        const payload = body.slice(semi + 1).trim();
        // Write-only policy: ignore "?" clipboard read probes from remote hosts.
        if (payload && payload !== "?" && payload.length <= MAX_OSC52_BYTES) {
          try {
            const bin = atob(payload);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            onOsc52(decoder.decode(out));
          } catch {
            // ignore malformed base64
          }
        }
      }
      idx = end + skipLen;
    }
  }

  _ensureSearch() {
    if (this._search) return this._search;
    const res = this.e.ghostty_search_new(0, this._slot, this._term);
    if (res !== RESULT_SUCCESS) {
      throw new Error(`ghostty_search_new failed (${res})`);
    }
    this._search = this.e.ghostty_wasm_take_opaque(this._slot);
    return this._search;
  }

  _readSearchStats() {
    if (!this._search) return { total: 0, selectedIndex: -1 };
    const sc = this._scratchScalar;
    this.e.ghostty_search_get(this._search, SEARCH_DATA_TOTAL_MATCHES, sc);
    const total = this.vt._views().dv.getUint32(sc, true);
    const selRes = this.e.ghostty_search_get(this._search, SEARCH_DATA_SELECTED_INDEX, sc + 4);
    const selectedIndex = selRes === RESULT_SUCCESS ? this.vt._views().dv.getUint32(sc + 4, true) : -1;
    return { total, selectedIndex };
  }

  /**
   * Searches the entire terminal scrollback + active screen via libghostty-vt
   * and scrolls the viewport to the newest match when found.
   */
  searchStart(query) {
    this._ensureOpen();
    if (!query) {
      this.searchClear();
      return { total: 0, selectedIndex: -1 };
    }
    const sh = this._ensureSearch();
    const bytes = encoder.encode(query);
    const strBuf = this.vt._alloc(bytes.length);
    try {
      this.vt._views().u8.set(bytes, strBuf);
      const sc = this._scratchScalar;
      const { dv } = this.vt._views();
      dv.setUint32(sc + 0, strBuf, true);
      dv.setUint32(sc + 4, bytes.length, true);
      this.e.ghostty_search_set(sh, SEARCH_OPT_NEEDLE, sc);
      this.e.ghostty_search_run(sh);
      const stats = this._readSearchStats();
      if (stats.total > 0 && stats.selectedIndex < 0) {
        this.e.ghostty_search_select_next(sh);
        return this._readSearchStats();
      }
      return stats;
    } finally {
      this.vt._free(strBuf, bytes.length);
    }
  }

  searchNext() {
    this._ensureOpen();
    if (!this._search) return { total: 0, selectedIndex: -1 };
    this.e.ghostty_search_select_next(this._search);
    return this._readSearchStats();
  }

  searchPrev() {
    this._ensureOpen();
    if (!this._search) return { total: 0, selectedIndex: -1 };
    this.e.ghostty_search_select_prev(this._search);
    return this._readSearchStats();
  }

  searchClear() {
    if (!this._search) return;
    this.e.ghostty_search_set(this._search, SEARCH_OPT_NEEDLE, 0);
  }

  _scanAndReplyQueries(bytes, onReply) {
    // Fast path: bail immediately if chunk contains no ESC (0x1b).
    if (!bytes.includes(0x1b)) return;
    const text = decoder.decode(bytes);
    // Match CSI queries: DSR (5n / 6n), DA1 (c / 0c), DA2 (>c / >0c), DECRQM (?N$p)
    const re = /\x1b\[(\?(\d+)\$p|>0?c|0?c|5n|6n)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const seq = m[1];
      if (seq === "6n") {
        const cur = this.cursor();
        onReply(encoder.encode(`\x1b[${cur.y + 1};${cur.x + 1}R`));
      } else if (seq === "5n") {
        onReply(encoder.encode("\x1b[0n"));
      } else if (seq === "c" || seq === "0c") {
        // VT220 with ANSI color & UTF-8 capability
        onReply(encoder.encode("\x1b[?62;22c"));
      } else if (seq === ">c" || seq === ">0c") {
        // Secondary DA: xterm-compatible ShellZero 1.1.0
        onReply(encoder.encode("\x1b[>1;110;0c"));
      } else if (m[2]) {
        const modeNum = parseInt(m[2], 10);
        const supported =
          modeNum === MODE_GRAPHEME_CLUSTER ||
          modeNum === MODE_SYNCHRONIZED_OUTPUT ||
          modeNum === MODE_BRACKETED_PASTE ||
          modeNum === MODE_CURSOR_KEYS ||
          modeNum === MODE_CURSOR_VISIBLE ||
          modeNum === MODE_ALT_SCREEN ||
          modeNum === MODE_MOUSE_NORMAL ||
          modeNum === MODE_MOUSE_BUTTON ||
          modeNum === MODE_MOUSE_ANY ||
          modeNum === MODE_MOUSE_SGR;
        if (!supported) {
          onReply(encoder.encode(`\x1b[?${modeNum};0$y`));
        } else {
          const isSet = this.getMode(modeNum, false);
          onReply(encoder.encode(`\x1b[?${modeNum};${isSet ? 1 : 2}$y`));
        }
      }
    }
  }

  /**
   * Returns true if the remote TUI (tmux, vim, btop) has requested mouse tracking.
   */
  isMouseTracking() {
    return (
      this.getMode(MODE_MOUSE_NORMAL, false) ||
      this.getMode(MODE_MOUSE_BUTTON, false) ||
      this.getMode(MODE_MOUSE_ANY, false)
    );
  }

  resize(cols, rows, cellWidthPx = 10, cellHeightPx = 20) {
    this._ensureOpen();
    const res = this.e.ghostty_terminal_resize(
      this._term,
      Math.max(2, cols | 0),
      Math.max(2, rows | 0),
      cellWidthPx | 0,
      cellHeightPx | 0,
    );
    if (res !== RESULT_SUCCESS) {
      throw new Error(`ghostty_terminal_resize failed (${res})`);
    }
  }

  scrollViewport(tag, delta = 0) {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    const { u8, dv } = this.vt._views();
    u8.fill(0, ptr, ptr + 24);
    dv.setInt32(ptr + 0, tag, true);
    if (tag === SCROLL_DELTA) {
      dv.setInt32(ptr + 8, delta | 0, true);
    }
    this.e.ghostty_terminal_scroll_viewport(this._term, ptr);
  }

  setMode(modeNum, value, ansi = false) {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    const { dv, u8 } = this.vt._views();
    dv.setUint16(ptr, packMode(modeNum, ansi), true);
    u8[ptr + 2] = value ? 1 : 0;
    u8[ptr + 3] = 0;
    return this.e.ghostty_terminal_set(this._term, TERM_OPT_MODE, ptr) === RESULT_SUCCESS;
  }

  getMode(modeNum, ansi = false) {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    const { dv, u8 } = this.vt._views();
    dv.setUint16(ptr, packMode(modeNum, ansi), true);
    u8[ptr + 2] = 0;
    const res = this.e.ghostty_terminal_get(this._term, TERM_DATA_MODE, ptr);
    if (res !== RESULT_SUCCESS) return false;
    return this.vt._views().u8[ptr + 2] !== 0;
  }

  size() {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    this.e.ghostty_terminal_get(this._term, TERM_DATA_COLS, ptr);
    this.e.ghostty_terminal_get(this._term, TERM_DATA_ROWS, ptr + 4);
    const { dv } = this.vt._views();
    return {
      cols: dv.getUint16(ptr, true),
      rows: dv.getUint16(ptr + 4, true),
    };
  }

  cursor() {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    this.e.ghostty_terminal_get(this._term, TERM_DATA_CURSOR_X, ptr);
    this.e.ghostty_terminal_get(this._term, TERM_DATA_CURSOR_Y, ptr + 4);
    this.e.ghostty_terminal_get(this._term, TERM_DATA_CURSOR_VISIBLE, ptr + 8);
    const { dv, u8 } = this.vt._views();
    return {
      x: dv.getUint16(ptr, true),
      y: dv.getUint16(ptr + 4, true),
      visible: u8[ptr + 8] !== 0,
    };
  }

  activeScreen() {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    this.e.ghostty_terminal_get(this._term, TERM_DATA_ACTIVE_SCREEN, ptr);
    return this.vt._views().dv.getInt32(ptr, true);
  }

  scrollbar() {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    const { u8, dv } = this.vt._views();
    u8.fill(0, ptr, ptr + 24);
    const res = this.e.ghostty_terminal_get(this._term, TERM_DATA_SCROLLBAR, ptr);
    if (res !== RESULT_SUCCESS) {
      return { total: 0, offset: 0, len: 0, atBottom: true };
    }
    const v = this.vt._views().dv;
    const total = Number(v.getBigUint64(ptr + 0, true));
    const offset = Number(v.getBigUint64(ptr + 8, true));
    const len = Number(v.getBigUint64(ptr + 16, true));
    return {
      total,
      offset,
      len,
      atBottom: offset + len >= total,
    };
  }

  title() {
    this._ensureOpen();
    const ptr = this._scratchScalar;
    const res = this.e.ghostty_terminal_get(this._term, TERM_DATA_TITLE, ptr);
    if (res !== RESULT_SUCCESS) return "";
    const { dv, u8 } = this.vt._views();
    const strPtr = dv.getUint32(ptr, true);
    const strLen = dv.getUint32(ptr + 4, true);
    if (!strPtr || strLen === 0) return "";
    return decoder.decode(u8.subarray(strPtr, strPtr + strLen));
  }

  plainText(unwrap = true, trim = true) {
    this._ensureOpen();
    const resNew = this.e.ghostty_formatter_terminal_new(0, this._slot, this._term);
    if (resNew !== RESULT_SUCCESS) {
      throw new Error(`ghostty_formatter_terminal_new failed (${resNew})`);
    }
    const fmt = this.e.ghostty_wasm_take_opaque(this._slot);
    try {
      const ptr = this._scratchScalar;
      this.vt._views().u8[ptr] = unwrap ? 1 : 0;
      this.e.ghostty_formatter_set(fmt, FMT_OPT_UNWRAP, ptr);
      this.vt._views().u8[ptr] = trim ? 1 : 0;
      this.e.ghostty_formatter_set(fmt, FMT_OPT_TRIM, ptr);

      const outPtrSlot = ptr;
      const outLenSlot = ptr + 8;
      const res = this.e.ghostty_formatter_format_alloc(fmt, 0, outPtrSlot, outLenSlot);
      if (res !== RESULT_SUCCESS) {
        throw new Error(`ghostty_formatter_format_alloc failed (${res})`);
      }
      const { dv, u8 } = this.vt._views();
      const bufPtr = dv.getUint32(outPtrSlot, true);
      const bufLen = dv.getUint32(outLenSlot, true);
      if (!bufPtr || bufLen === 0) return "";
      const text = decoder.decode(u8.subarray(bufPtr, bufPtr + bufLen));
      this.e.ghostty_free(0, bufPtr, bufLen);
      return text;
    } finally {
      this.e.ghostty_formatter_free(fmt);
    }
  }

  /**
   * Updates Ghostty's internal RenderState and returns the complete viewport
   * frame (per-cell UTF-8 graphemes, wide flags, TrueColor RGB, styles, cursor).
   */
  snapshot() {
    this._ensureOpen();
    const upRes = this.e.ghostty_render_state_update(this._render, this._term);
    if (upRes !== RESULT_SUCCESS) {
      throw new Error(`ghostty_render_state_update failed (${upRes})`);
    }

    const sc = this._scratchScalar;
    this.e.ghostty_render_state_get(this._render, RS_DATA_COLS, sc);
    this.e.ghostty_render_state_get(this._render, RS_DATA_ROWS, sc + 4);
    this.e.ghostty_render_state_get(this._render, RS_DATA_DIRTY, sc + 8);

    // Cursor sized struct (20 bytes)
    let { u8, dv } = this.vt._views();
    u8.fill(0, this._scratchCursor, this._scratchCursor + 20);
    dv.setUint32(this._scratchCursor, 20, true);
    this.e.ghostty_render_state_get(this._render, RS_DATA_CURSOR, this._scratchCursor);

    // Colors sized struct (784 bytes)
    ({ u8, dv } = this.vt._views());
    u8.fill(0, this._scratchColors, this._scratchColors + 784);
    dv.setUint32(this._scratchColors, 784, true);
    this.e.ghostty_render_state_get(this._render, RS_DATA_COLORS, this._scratchColors);

    ({ u8, dv } = this.vt._views());
    const cols = dv.getUint16(sc, true);
    const rows = dv.getUint16(sc + 4, true);
    const dirty = dv.getInt32(sc + 8, true);

    const cursor = {
      hasValue: u8[this._scratchCursor + 4] !== 0,
      x: dv.getUint16(this._scratchCursor + 6, true),
      y: dv.getUint16(this._scratchCursor + 8, true),
      wideTail: u8[this._scratchCursor + 10] !== 0,
      visible: u8[this._scratchCursor + 11] !== 0,
      blinking: u8[this._scratchCursor + 12] !== 0,
      visualStyle: dv.getInt32(this._scratchCursor + 16, true),
    };

    const background = [
      u8[this._scratchColors + 4],
      u8[this._scratchColors + 5],
      u8[this._scratchColors + 6],
    ];
    const foreground = [
      u8[this._scratchColors + 7],
      u8[this._scratchColors + 8],
      u8[this._scratchColors + 9],
    ];

    // Populate row iterator
    dv.setUint32(sc, this._rowIter, true);
    const iterRes = this.e.ghostty_render_state_get(this._render, RS_DATA_ROW_ITERATOR, sc);
    if (iterRes !== RESULT_SUCCESS) {
      throw new Error(`get row iterator failed (${iterRes})`);
    }

    const grid = [];
    let rowIdx = 0;

    while (this.e.ghostty_render_state_row_iterator_next(this._rowIter)) {
      this.e.ghostty_render_state_row_get(this._rowIter, RS_ROW_DIRTY, sc);
      const rowDirty = this.vt._views().u8[sc] !== 0;

      this.vt._views().dv.setUint32(sc, this._cells, true);
      const cellsRes = this.e.ghostty_render_state_row_get(this._rowIter, RS_ROW_CELLS, sc);
      if (cellsRes !== RESULT_SUCCESS) {
        throw new Error(`row_get cells failed (${cellsRes})`);
      }

      const cells = [];
      while (this.e.ghostty_render_state_row_cells_next(this._cells)) {
        // 1. Read cell wide property via ghostty_cell_get (portable ABI)
        let wide = WIDE_NARROW;
        if (this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_RAW, sc) === RESULT_SUCCESS) {
          const rawCell = this.vt._views().dv.getBigUint64(sc, true);
          if (this.e.ghostty_cell_get(rawCell, CELL_DATA_WIDE, sc + 8) === RESULT_SUCCESS) {
            wide = this.vt._views().dv.getInt32(sc + 8, true);
          }
        }

        // 2. Read full UTF-8 grapheme cluster
        let grapheme = "";
        if (wide !== WIDE_SPACER_TAIL && wide !== WIDE_SPACER_HEAD) {
          const gbuf = this._scratchGBuf;
          ({ dv } = this.vt._views());
          dv.setUint32(gbuf + 0, this._utf8Buf, true);
          dv.setUint32(gbuf + 4, this._utf8Cap, true);
          dv.setUint32(gbuf + 8, 0, true);
          let gRes = this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_GRAPHEMES_UTF8, gbuf);
          if (gRes === RESULT_OUT_OF_SPACE) {
            const needed = this.vt._views().dv.getUint32(gbuf + 8, true);
            this.vt._free(this._utf8Buf, this._utf8Cap);
            this._utf8Cap = Math.max(needed, this._utf8Cap * 2);
            this._utf8Buf = this.vt._alloc(this._utf8Cap);
            ({ dv } = this.vt._views());
            dv.setUint32(gbuf + 0, this._utf8Buf, true);
            dv.setUint32(gbuf + 4, this._utf8Cap, true);
            dv.setUint32(gbuf + 8, 0, true);
            gRes = this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_GRAPHEMES_UTF8, gbuf);
          }
          if (gRes === RESULT_SUCCESS) {
            ({ dv, u8 } = this.vt._views());
            const gLen = dv.getUint32(gbuf + 8, true);
            if (gLen > 0) {
              grapheme = decoder.decode(u8.subarray(this._utf8Buf, this._utf8Buf + gLen));
            }
          }
        }

        // 3. Read cell style flags, underline color & resolved FG/BG RGB colors
        let flags = 0;
        let ulColor = null;
        if (this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_STYLE, this._scratchStyle) === RESULT_SUCCESS) {
          ({ u8, dv } = this.vt._views());
          flags = dv.getUint16(this._scratchStyle + 12, true);
          if (u8[this._scratchStyle + 8] === 2) {
            ulColor = [
              u8[this._scratchStyle + 9],
              u8[this._scratchStyle + 10],
              u8[this._scratchStyle + 11],
            ];
          }
        }

        let fg = null;
        if (this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_FG_COLOR, this._scratchRGB) === RESULT_SUCCESS) {
          ({ u8 } = this.vt._views());
          fg = [u8[this._scratchRGB], u8[this._scratchRGB + 1], u8[this._scratchRGB + 2]];
        }

        let bg = null;
        if (this.e.ghostty_render_state_row_cells_get(this._cells, RS_CELL_BG_COLOR, this._scratchRGB) === RESULT_SUCCESS) {
          ({ u8 } = this.vt._views());
          bg = [u8[this._scratchRGB], u8[this._scratchRGB + 1], u8[this._scratchRGB + 2]];
        }

        cells.push({ grapheme, wide, flags, fg, bg, ulColor });
      }

      grid.push({ y: rowIdx, dirty: rowDirty, cells });
      rowIdx++;
    }

    this.e.ghostty_render_state_clean(this._render);
    return { cols, rows, dirty, cursor, background, foreground, grid };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this._search) {
      this.e.ghostty_search_free(this._search);
      this._search = 0;
    }
    this.e.ghostty_render_state_row_cells_free(this._cells);
    this.e.ghostty_render_state_row_iterator_free(this._rowIter);
    this.e.ghostty_render_state_free(this._render);
    this.e.ghostty_terminal_free(this._term);
    this.e.ghostty_wasm_free_opaque(this._slot);
    this.vt._free(this._scratchScalar, 32);
    this.vt._free(this._scratchCursor, 20);
    this.vt._free(this._scratchColors, 784);
    this.vt._free(this._scratchStyle, 16);
    this.vt._free(this._scratchRGB, 8);
    this.vt._free(this._scratchGBuf, 12);
    this.vt._free(this._utf8Buf, this._utf8Cap);
  }
}
