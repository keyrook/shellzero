/**
 * ShellZero Multilingual High-DPI Canvas Renderer
 *
 * Key properties:
 *   - Retina devicePixelRatio scaling (zero blur).
 *   - Pixel-aligned geometric vector drawing for Box Drawing (U+2500..U+257F),
 *     Block Elements (U+2580..U+259F), Braille (U+2800..U+28FF), and Powerline
 *     glyphs so tmux/vim/btop borders never show subpixel cracks.
 *   - Groups contiguous Arabic/Hebrew runs so native browser HarfBuzz/CoreText
 *     preserves cursive Arabic ligatures and RTL visual shaping.
 *   - Draws Vietnamese (NFC & NFD), CJK wide (2-col), Thai/Devanagari stacking
 *     marks, and Emoji ZWJ accurately in their exact Ghostty Mode 2027 cells.
 *   - Renders active IME pre-edit text directly over the terminal cursor cell.
 */

import {
  DIRTY_FULL,
  STYLE_BOLD,
  STYLE_FAINT,
  STYLE_INVERSE,
  STYLE_INVISIBLE,
  STYLE_ITALIC,
  STYLE_OVERLINE,
  STYLE_STRIKETHROUGH,
  UNDERLINE_CURLY,
  UNDERLINE_DASHED,
  UNDERLINE_DOTTED,
  UNDERLINE_DOUBLE,
  UNDERLINE_NONE,
  UNDERLINE_SINGLE,
  WIDE_DOUBLE,
  WIDE_SPACER_HEAD,
  WIDE_SPACER_TAIL,
  styleUnderline,
} from "./ghostty-wasm.js";

export function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
  if (!m) return `rgba(88, 209, 235, ${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function contrastTextForHex(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
  if (!m) return "#081217";
  const n = parseInt(m[1], 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.58 ? "#0b1117" : "#ffffff";
}

export const ACCENT_PRESETS = [
  { id: "", label: "Auto (Theme)" },
  { id: "#3465ce", label: "Keyrook Blue" },
  { id: "#58d1eb", label: "Cyan" },
  { id: "#2e9d57", label: "Keyrook Green" },
  { id: "#ecae1a", label: "Keyrook Yellow" },
  { id: "#dd4839", label: "Keyrook Red" },
  { id: "#cba6f7", label: "Lavender" },
];

export const THEMES = {
  "keyrook-night": {
    name: "Keyrook Night",
    uiScheme: "dark",
    bg: "#161513",
    fg: "#faf7f0",
    cursor: "#99b7f2",
    selection: "rgba(153, 183, 242, 0.28)",
    match: "rgba(236, 174, 26, 0.34)",
    matchActive: "rgba(243, 193, 76, 0.75)",
    scrollbar: "rgba(250, 247, 240, 0.28)",
    preeditBg: "#2a2723",
    preeditFg: "#faf7f0",
    preeditBorder: "#99b7f2",
    ui: { bar: "#1f1d1a", surface: "#2a2723", border: "#3d3933", muted: "#a59e91", accent: "#6b94e6" },
  },
  "keyrook-paper": {
    name: "Keyrook Paper",
    uiScheme: "light",
    bg: "#faf7f0",
    fg: "#1e1c19",
    cursor: "#3465ce",
    selection: "rgba(52, 101, 206, 0.22)",
    match: "rgba(236, 174, 26, 0.36)",
    matchActive: "rgba(200, 146, 21, 0.70)",
    scrollbar: "rgba(30, 28, 25, 0.26)",
    preeditBg: "#f2ede3",
    preeditFg: "#1e1c19",
    preeditBorder: "#3465ce",
    ui: { bar: "#f2ede3", surface: "#ffffff", border: "#e5dfd3", muted: "#5a554c", accent: "#2a54af" },
  },
  dark: {
    name: "ShellZero Dark",
    uiScheme: "dark",
    bg: "#0e1116",
    fg: "#e6edf3",
    cursor: "#58d1eb",
    selection: "rgba(88, 209, 235, 0.28)",
    match: "rgba(210, 153, 34, 0.35)",
    matchActive: "rgba(240, 180, 41, 0.72)",
    scrollbar: "rgba(230, 237, 243, 0.28)",
    preeditBg: "#1f2937",
    preeditFg: "#f8fafc",
    preeditBorder: "#58d1eb",
    ui: { bar: "#141921", surface: "#1b212a", border: "#2a323d", muted: "#8b949e", accent: "#58d1eb" },
  },
  tokyo: {
    name: "Tokyo Night",
    uiScheme: "dark",
    bg: "#1a1b26",
    fg: "#c0caf5",
    cursor: "#7aa2f7",
    selection: "rgba(122, 162, 247, 0.28)",
    match: "rgba(224, 175, 104, 0.35)",
    matchActive: "rgba(224, 175, 104, 0.75)",
    scrollbar: "rgba(192, 202, 245, 0.26)",
    preeditBg: "#24283b",
    preeditFg: "#c0caf5",
    preeditBorder: "#7aa2f7",
    ui: { bar: "#16161e", surface: "#24283b", border: "#323850", muted: "#787c99", accent: "#7aa2f7" },
  },
  catppuccin: {
    name: "Catppuccin Mocha",
    uiScheme: "dark",
    bg: "#1e1e2e",
    fg: "#cdd6f4",
    cursor: "#cba6f7",
    selection: "rgba(203, 166, 247, 0.28)",
    match: "rgba(249, 226, 175, 0.35)",
    matchActive: "rgba(250, 179, 135, 0.72)",
    scrollbar: "rgba(205, 214, 244, 0.26)",
    preeditBg: "#313244",
    preeditFg: "#cdd6f4",
    preeditBorder: "#cba6f7",
    ui: { bar: "#181825", surface: "#28283c", border: "#3b3c54", muted: "#9399b2", accent: "#cba6f7" },
  },
  dracula: {
    name: "Dracula",
    uiScheme: "dark",
    bg: "#282a36",
    fg: "#f8f8f2",
    cursor: "#bd93f9",
    selection: "rgba(189, 147, 249, 0.30)",
    match: "rgba(241, 250, 140, 0.32)",
    matchActive: "rgba(255, 121, 198, 0.68)",
    scrollbar: "rgba(248, 248, 242, 0.26)",
    preeditBg: "#44475a",
    preeditFg: "#f8f8f2",
    preeditBorder: "#ff79c6",
    ui: { bar: "#21222c", surface: "#313444", border: "#44475a", muted: "#9aa0be", accent: "#bd93f9" },
  },
  nord: {
    name: "Nord",
    uiScheme: "dark",
    bg: "#2e3440",
    fg: "#eceff4",
    cursor: "#88c0d0",
    selection: "rgba(136, 192, 208, 0.28)",
    match: "rgba(235, 203, 139, 0.34)",
    matchActive: "rgba(208, 135, 112, 0.72)",
    scrollbar: "rgba(236, 239, 244, 0.26)",
    preeditBg: "#3b4252",
    preeditFg: "#eceff4",
    preeditBorder: "#88c0d0",
    ui: { bar: "#272c36", surface: "#3b4252", border: "#4c566a", muted: "#9aa6b8", accent: "#88c0d0" },
  },
  gruvbox: {
    name: "Gruvbox Dark",
    uiScheme: "dark",
    bg: "#1d2021",
    fg: "#ebdbb2",
    cursor: "#fabd2f",
    selection: "rgba(250, 189, 47, 0.26)",
    match: "rgba(215, 153, 33, 0.35)",
    matchActive: "rgba(254, 128, 25, 0.72)",
    scrollbar: "rgba(235, 219, 178, 0.26)",
    preeditBg: "#3c3836",
    preeditFg: "#fbf1c7",
    preeditBorder: "#fabd2f",
    ui: { bar: "#191b1c", surface: "#282828", border: "#3c3836", muted: "#a89984", accent: "#fabd2f" },
  },
  solarized: {
    name: "Solarized Dark",
    uiScheme: "dark",
    bg: "#002b36",
    fg: "#93a1a1",
    cursor: "#2aa198",
    selection: "rgba(42, 161, 152, 0.30)",
    match: "rgba(181, 137, 0, 0.35)",
    matchActive: "rgba(203, 75, 22, 0.72)",
    scrollbar: "rgba(147, 161, 161, 0.28)",
    preeditBg: "#073642",
    preeditFg: "#eee8d5",
    preeditBorder: "#2aa198",
    ui: { bar: "#00232c", surface: "#073642", border: "#154b59", muted: "#657b83", accent: "#2aa198" },
  },
  light: {
    name: "ShellZero Light",
    uiScheme: "light",
    bg: "#f8f9fb",
    fg: "#1a1f29",
    cursor: "#0b6bcb",
    selection: "rgba(11, 107, 203, 0.22)",
    match: "rgba(210, 153, 34, 0.32)",
    matchActive: "rgba(217, 119, 6, 0.65)",
    scrollbar: "rgba(26, 31, 41, 0.26)",
    preeditBg: "#e2e8f0",
    preeditFg: "#0f172a",
    preeditBorder: "#0b6bcb",
    ui: { bar: "#eef1f5", surface: "#ffffff", border: "#d0d7de", muted: "#57606a", accent: "#0b6bcb" },
  },
};

export const THEME_ORDER = [
  "keyrook-night",
  "keyrook-paper",
  "dark",
  "tokyo",
  "catppuccin",
  "dracula",
  "nord",
  "gruvbox",
  "solarized",
  "light",
];

const FONT_STACK = [
  '"JetBrains Mono"',
  '"SF Mono"',
  '"Menlo"',
  '"Cascadia Mono"',
  '"Consolas"',
  '"DejaVu Sans Mono"',
  '"Noto Sans Mono"',
  '"PingFang SC"',
  '"Hiragino Sans"',
  '"Noto Sans CJK SC"',
  '"Apple Color Emoji"',
  '"Noto Color Emoji"',
  "monospace",
].join(", ");

const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function rgbCss(rgb) {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

// Box-drawing bitmask: L=1, R=2, U=4, D=8, heavy=16, double=32, rounded=64
const BOX_MAP = new Map([
  [0x2500, 1 | 2], // ─
  [0x2501, 1 | 2 | 16], // ━
  [0x2502, 4 | 8], // │
  [0x2503, 4 | 8 | 16], // ┃
  [0x250c, 2 | 8], // ┌
  [0x250f, 2 | 8 | 16], // ┏
  [0x2510, 1 | 8], // ┐
  [0x2513, 1 | 8 | 16], // ┓
  [0x2514, 2 | 4], // └
  [0x2517, 2 | 4 | 16], // ┗
  [0x2518, 1 | 4], // ┘
  [0x251b, 1 | 4 | 16], // ┛
  [0x251c, 2 | 4 | 8], // ├
  [0x2523, 2 | 4 | 8 | 16], // ┣
  [0x2524, 1 | 4 | 8], // ┤
  [0x252b, 1 | 4 | 8 | 16], // ┫
  [0x252c, 1 | 2 | 8], // ┬
  [0x2533, 1 | 2 | 8 | 16], // ┳
  [0x2534, 1 | 2 | 4], // ┴
  [0x253b, 1 | 2 | 4 | 16], // ┻
  [0x253c, 1 | 2 | 4 | 8], // ┼
  [0x254b, 1 | 2 | 4 | 8 | 16], // ╋
  [0x2550, 1 | 2 | 32], // ═
  [0x2551, 4 | 8 | 32], // ║
  [0x2554, 2 | 8 | 32], // ╔
  [0x2557, 1 | 8 | 32], // ╗
  [0x255a, 2 | 4 | 32], // ╚
  [0x255d, 1 | 4 | 32], // ╝
  [0x2560, 2 | 4 | 8 | 32], // ╠
  [0x2563, 1 | 4 | 8 | 32], // ╣
  [0x2566, 1 | 2 | 8 | 32], // ╦
  [0x2569, 1 | 2 | 4 | 32], // ╩
  [0x256c, 1 | 2 | 4 | 8 | 32], // ╬
  [0x256d, 2 | 8 | 64], // ╭
  [0x256e, 1 | 8 | 64], // ╮
  [0x256f, 1 | 4 | 64], // ╯
  [0x2570, 2 | 4 | 64], // ╰
  [0x2574, 1], // ╴
  [0x2575, 4], // ╵
  [0x2576, 2], // ╶
  [0x2577, 8], // ╷
]);

/**
 * Draws Box Drawing, Block Elements, Braille, and Powerline triangles
 * geometrically in exact cell pixel coordinates. Returns true if drawn.
 */
function drawVectorGlyph(ctx, grapheme, x, y, w, h, color) {
  if (!grapheme || grapheme.length > 2) return false;
  const cp = grapheme.codePointAt(0);
  if (grapheme.length !== (cp > 0xffff ? 2 : 1)) return false;

  // 1. Box drawing lines/corners/junctions
  const mask = BOX_MAP.get(cp);
  if (mask !== undefined) {
    const heavy = (mask & 16) !== 0;
    const dbl = (mask & 32) !== 0;
    const rounded = (mask & 64) !== 0;
    const lw = Math.max(1, Math.round(heavy ? Math.max(2, w * 0.22) : Math.max(1, w * 0.12)));
    const cx = Math.floor(x + w / 2) + (lw % 2 === 1 ? 0.5 : 0);
    const cy = Math.floor(y + h / 2) + (lw % 2 === 1 ? 0.5 : 0);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = "butt";
    ctx.beginPath();

    if (rounded) {
      const r = Math.min(w, h) * 0.42;
      if ((mask & (2 | 8)) === (2 | 8)) {
        ctx.moveTo(x + w, cy);
        ctx.arcTo(cx, cy, cx, y + h, r);
        ctx.lineTo(cx, y + h);
      } else if ((mask & (1 | 8)) === (1 | 8)) {
        ctx.moveTo(x, cy);
        ctx.arcTo(cx, cy, cx, y + h, r);
        ctx.lineTo(cx, y + h);
      } else if ((mask & (1 | 4)) === (1 | 4)) {
        ctx.moveTo(x, cy);
        ctx.arcTo(cx, cy, cx, y, r);
        ctx.lineTo(cx, y);
      } else if ((mask & (2 | 4)) === (2 | 4)) {
        ctx.moveTo(x + w, cy);
        ctx.arcTo(cx, cy, cx, y, r);
        ctx.lineTo(cx, y);
      }
      ctx.stroke();
      ctx.restore();
      return true;
    }

    if (dbl) {
      const gap = Math.max(1.5, Math.round(lw * 1.4));
      if (mask & 1) {
        ctx.moveTo(x, cy - gap);
        ctx.lineTo(cx, cy - gap);
        ctx.moveTo(x, cy + gap);
        ctx.lineTo(cx, cy + gap);
      }
      if (mask & 2) {
        ctx.moveTo(cx, cy - gap);
        ctx.lineTo(x + w, cy - gap);
        ctx.moveTo(cx, cy + gap);
        ctx.lineTo(x + w, cy + gap);
      }
      if (mask & 4) {
        ctx.moveTo(cx - gap, y);
        ctx.lineTo(cx - gap, cy);
        ctx.moveTo(cx + gap, y);
        ctx.lineTo(cx + gap, cy);
      }
      if (mask & 8) {
        ctx.moveTo(cx - gap, cy);
        ctx.lineTo(cx - gap, y + h);
        ctx.moveTo(cx + gap, cy);
        ctx.lineTo(cx + gap, y + h);
      }
      ctx.stroke();
      ctx.restore();
      return true;
    }

    if (mask & 1) {
      ctx.moveTo(x, cy);
      ctx.lineTo(cx + lw / 2, cy);
    }
    if (mask & 2) {
      ctx.moveTo(cx - lw / 2, cy);
      ctx.lineTo(x + w, cy);
    }
    if (mask & 4) {
      ctx.moveTo(cx, y);
      ctx.lineTo(cx, cy + lw / 2);
    }
    if (mask & 8) {
      ctx.moveTo(cx, cy - lw / 2);
      ctx.lineTo(cx, y + h);
    }
    ctx.stroke();
    ctx.restore();
    return true;
  }

  // 2. Block Elements (U+2580..U+259F)
  if (cp >= 0x2580 && cp <= 0x259f) {
    ctx.save();
    ctx.fillStyle = color;
    if (cp === 0x2580) {
      ctx.fillRect(x, y, w, h / 2); // ▀
    } else if (cp >= 0x2581 && cp <= 0x2588) {
      const frac = (cp - 0x2580) / 8; // ▁..█
      ctx.fillRect(x, y + h * (1 - frac), w, h * frac);
    } else if (cp >= 0x2589 && cp <= 0x258f) {
      const frac = (0x2590 - cp) / 8; // ▉..▏
      ctx.fillRect(x, y, w * frac, h);
    } else if (cp === 0x2590) {
      ctx.fillRect(x + w / 2, y, w / 2, h); // ▐
    } else if (cp === 0x2591 || cp === 0x2592 || cp === 0x2593) {
      ctx.globalAlpha = cp === 0x2591 ? 0.25 : cp === 0x2592 ? 0.5 : 0.75; // ░▒▓
      ctx.fillRect(x, y, w, h);
    } else {
      ctx.restore();
      return false;
    }
    ctx.restore();
    return true;
  }

  // 3. Braille Patterns (U+2800..U+28FF — crisp 2x4 dots for btop/htop)
  if (cp >= 0x2800 && cp <= 0x28ff) {
    const bits = cp - 0x2800;
    if (bits === 0) return true;
    ctx.save();
    ctx.fillStyle = color;
    const dotW = Math.max(1.5, w * 0.22);
    const dotH = Math.max(1.5, h * 0.13);
    const coords = [
      [0.28, 0.16], [0.28, 0.40], [0.28, 0.64],
      [0.72, 0.16], [0.72, 0.40], [0.72, 0.64],
      [0.28, 0.86], [0.72, 0.86],
    ];
    for (let i = 0; i < 8; i++) {
      if (bits & (1 << i)) {
        const [rx, ry] = coords[i];
        ctx.fillRect(x + w * rx - dotW / 2, y + h * ry - dotH / 2, dotW, dotH);
      }
    }
    ctx.restore();
    return true;
  }

  // 4. Powerline solid triangles (U+E0B0, U+E0B2)
  if (cp === 0xe0b0 || cp === 0xe0b2) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    if (cp === 0xe0b0) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x, y + h);
    } else {
      ctx.moveTo(x + w, y);
      ctx.lineTo(x, y + h / 2);
      ctx.lineTo(x + w, y + h);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  return false;
}

export class TerminalRenderer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.fontFamily = opts.fontFamily || "";
    this.fontSize = opts.fontSize || 13;
    this.lineHeightRatio = opts.lineHeightRatio || 1.15;
    this.theme = THEMES[opts.theme || "dark"] || THEMES.dark;
    this.accentColor = typeof opts.accentColor === "string" ? opts.accentColor : "";
    this.cursorStyle = opts.cursorStyle || "block"; // "block" | "bar" | "underline"
    this.bgOpacity =
      typeof opts.bgOpacity === "number" && Number.isFinite(opts.bgOpacity)
        ? Math.max(0.2, Math.min(1, opts.bgOpacity))
        : 1;
    const pad = typeof opts.padding === "number" ? Math.max(4, Math.min(22, opts.padding)) : 10;
    this.paddingX = pad;
    this.paddingY = Math.max(4, Math.round(pad * 0.8));
    this.cellW = 8;
    this.cellH = 18;
    this.baselineOffset = 14;
    this.selection = null; // { startCol, startRow, endCol, endRow }
    this.searchMatches = []; // [{ row, startCol, endCol }]
    this.activeSearchIdx = -1;
    this._forceFullRedraw = true;
    this._prevCursorRow = -1;
    this._prevPreeditRow = -1;
    this._prevFocused = null;
    this._prevBlinkOn = true;
    this._prevScrollSig = "";
    this.lastRenderStats = { full: true, rowsDrawn: 0, totalRows: 0 };
    this._measure();
  }

  invalidate() {
    this._forceFullRedraw = true;
  }

  setFontSize(px) {
    this.fontSize = Math.max(9, Math.min(28, px));
    this._measure();
    this._forceFullRedraw = true;
  }

  setFontOptions({ family, size, lineHeightRatio } = {}) {
    if (typeof family === "string") this.fontFamily = family.trim();
    if (typeof size === "number" && Number.isFinite(size)) {
      this.fontSize = Math.max(9, Math.min(28, size));
    }
    if (typeof lineHeightRatio === "number" && Number.isFinite(lineHeightRatio)) {
      this.lineHeightRatio = Math.max(1.0, Math.min(1.5, lineHeightRatio));
    }
    this._measure();
    this._forceFullRedraw = true;
  }

  setTheme(themeKey) {
    this.theme = THEMES[themeKey] || THEMES.dark;
    this._forceFullRedraw = true;
  }

  setAppearance({ accentColor, cursorStyle, padding, bgOpacity } = {}) {
    if (typeof accentColor === "string") this.accentColor = accentColor.trim();
    if (cursorStyle === "block" || cursorStyle === "bar" || cursorStyle === "underline") {
      this.cursorStyle = cursorStyle;
    }
    if (typeof padding === "number" && Number.isFinite(padding)) {
      const p = Math.max(4, Math.min(22, Math.round(padding)));
      this.paddingX = p;
      this.paddingY = Math.max(4, Math.round(p * 0.8));
    }
    if (typeof bgOpacity === "number" && Number.isFinite(bgOpacity)) {
      this.bgOpacity = Math.max(0.2, Math.min(1, bgOpacity));
    }
    this._forceFullRedraw = true;
  }

  _cursorColor() {
    return this.accentColor || this.theme.cursor;
  }

  _selectionColor() {
    return this.accentColor ? hexToRgba(this.accentColor, this.theme.uiScheme === "light" ? 0.22 : 0.28) : this.theme.selection;
  }

  setSelection(sel) {
    this.selection = sel;
    this._forceFullRedraw = true;
  }

  setSearchHighlights(matches = [], activeIdx = -1) {
    this.searchMatches = matches;
    this.activeSearchIdx = activeIdx;
    this._forceFullRedraw = true;
  }

  /**
   * Computes grapheme-aware word bounds at (col, row) for double-click selection
   * (preserves Vietnamese diacritics, URLs, file paths, and user@host tokens).
   */
  wordBoundsAt(snap, col, row) {
    if (!snap || row < 0 || row >= snap.grid.length) return null;
    const cells = snap.grid[row].cells;
    if (col < 0 || col >= cells.length) return null;
    let c = col;
    if (cells[c].wide === WIDE_SPACER_TAIL && c > 0) c--;

    const isWordChar = (g) => {
      if (!g || /^\s+$/.test(g)) return false;
      return !/^[()[\]{}<>"'`,;|\\]+$/.test(g);
    };

    const g0 = cells[c].grapheme || "";
    if (!g0 || /^\s+$/.test(g0)) return { startCol: c, endCol: c };
    const targetWord = isWordChar(g0);

    let startCol = c;
    while (startCol > 0) {
      let prev = startCol - 1;
      if (cells[prev].wide === WIDE_SPACER_TAIL && prev > 0) prev--;
      const gp = cells[prev].grapheme || "";
      if (!gp || /^\s+$/.test(gp) || isWordChar(gp) !== targetWord) break;
      startCol = prev;
    }

    let endCol = cells[c].wide === WIDE_DOUBLE ? Math.min(cells.length - 1, c + 1) : c;
    while (endCol + 1 < cells.length) {
      const next = endCol + 1;
      if (cells[next].wide === WIDE_SPACER_TAIL) {
        endCol = next;
        continue;
      }
      const gn = cells[next].grapheme || "";
      if (!gn || /^\s+$/.test(gn) || isWordChar(gn) !== targetWord) break;
      endCol = cells[next].wide === WIDE_DOUBLE ? Math.min(cells.length - 1, next + 1) : next;
    }
    return { startCol, endCol };
  }

  /**
   * Computes non-empty trimmed line bounds at row for triple-click selection.
   */
  lineBoundsAt(snap, row) {
    if (!snap || row < 0 || row >= snap.grid.length) return null;
    const cells = snap.grid[row].cells;
    let endCol = cells.length - 1;
    while (endCol > 0) {
      const g = cells[endCol].grapheme;
      if (g && g !== " ") break;
      endCol--;
    }
    return { startCol: 0, endCol };
  }

  /**
   * Finds all case-insensitive occurrences of query on the current viewport grid.
   */
  findMatchesInSnapshot(snap, query) {
    if (!snap || !query) return [];
    const needle = query.toLowerCase();
    const matches = [];
    for (let r = 0; r < snap.grid.length; r++) {
      const cells = snap.grid[r].cells;
      // Map visible character index -> terminal column index
      let text = "";
      const colOfChar = [];
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (cell.wide === WIDE_SPACER_TAIL || cell.wide === WIDE_SPACER_HEAD) continue;
        const g = cell.grapheme || " ";
        for (let k = 0; k < g.length; k++) {
          colOfChar.push(c);
        }
        text += g;
      }
      const lower = text.toLowerCase();
      let pos = 0;
      while ((pos = lower.indexOf(needle, pos)) !== -1) {
        const startCol = colOfChar[pos] ?? 0;
        const endCharIdx = Math.min(colOfChar.length - 1, pos + needle.length - 1);
        let endCol = colOfChar[endCharIdx] ?? startCol;
        if (cells[endCol]?.wide === WIDE_DOUBLE) {
          endCol += 1;
        }
        matches.push({ row: r, startCol, endCol });
        pos += Math.max(1, needle.length);
      }
    }
    return matches;
  }

  /**
   * Returns an http(s):// URL under (col, row) if present, else null.
   */
  urlAtCell(snap, col, row) {
    if (!snap || row < 0 || row >= snap.grid.length) return null;
    const cells = snap.grid[row].cells;
    let line = "";
    const colOfChar = [];
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      if (cell.wide === WIDE_SPACER_TAIL || cell.wide === WIDE_SPACER_HEAD) continue;
      const g = cell.grapheme || " ";
      for (let k = 0; k < g.length; k++) colOfChar.push(c);
      line += g;
    }
    const urlRe = /https?:\/\/[^\s"'<>`]+/g;
    let m;
    while ((m = urlRe.exec(line)) !== null) {
      let url = m[0].replace(/[.,;:!?)\]]+$/, "");
      const startCol = colOfChar[m.index] ?? 0;
      const endCol = colOfChar[Math.min(colOfChar.length - 1, m.index + url.length - 1)] ?? startCol;
      if (col >= startCol && col <= endCol) {
        return url;
      }
    }
    return null;
  }

  _font(flags = 0) {
    const italic = flags & STYLE_ITALIC ? "italic " : "";
    const bold = flags & STYLE_BOLD ? "600 " : "400 ";
    const stack = this.fontFamily ? `"${this.fontFamily.replace(/"/g, "")}", ${FONT_STACK}` : FONT_STACK;
    return `${italic}${bold}${this.fontSize}px ${stack}`;
  }

  _measure() {
    this.ctx.font = this._font(0);
    const m = this.ctx.measureText("M");
    this.cellW = Math.max(6, Math.ceil(m.width));
    const ascent = m.fontBoundingBoxAscent || Math.ceil(this.fontSize * 0.82);
    const descent = m.fontBoundingBoxDescent || Math.ceil(this.fontSize * 0.25);
    this.cellH = Math.max(this.fontSize + 4, Math.ceil((ascent + descent) * this.lineHeightRatio));
    this.baselineOffset = Math.ceil(ascent + (this.cellH - (ascent + descent)) / 2);
  }

  _dpr() {
    const win = this.canvas?.ownerDocument?.defaultView || globalThis;
    return win.devicePixelRatio || 1;
  }

  /**
   * Computes exact grid (cols, rows) that fit inside the canvas's CSS container
   * and updates the canvas backing buffer for crisp Retina DPR rendering.
   */
  fitToContainer(cssWidth, cssHeight) {
    const dpr = this._dpr();
    const w = Math.max(120, Math.floor(cssWidth));
    const h = Math.max(80, Math.floor(cssHeight));
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._forceFullRedraw = true;

    const cols = Math.max(16, Math.floor((w - this.paddingX * 2) / this.cellW));
    const rows = Math.max(4, Math.floor((h - this.paddingY * 2) / this.cellH));
    return { cols, rows, cellW: this.cellW, cellH: this.cellH };
  }

  pixelToCell(offsetX, offsetY, maxCols, maxRows) {
    const col = Math.max(0, Math.min(maxCols - 1, Math.floor((offsetX - this.paddingX) / this.cellW)));
    const row = Math.max(0, Math.min(maxRows - 1, Math.floor((offsetY - this.paddingY) / this.cellH)));
    return { col, row };
  }

  cursorPixelPosition(cursor) {
    return {
      x: this.paddingX + cursor.x * this.cellW,
      y: this.paddingY + cursor.y * this.cellH,
      lineHeight: this.cellH,
    };
  }

  _isSelected(col, row) {
    if (!this.selection) return false;
    let { startCol, startRow, endCol, endRow } = this.selection;
    if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
      [startCol, startRow, endCol, endRow] = [endCol, endRow, startCol, startRow];
    }
    if (row < startRow || row > endRow) return false;
    if (row === startRow && row === endRow) return col >= startCol && col <= endCol;
    if (row === startRow) return col >= startCol;
    if (row === endRow) return col <= endCol;
    return true;
  }

  extractSelectedText(snap) {
    if (!this.selection || !snap) return "";
    let { startCol, startRow, endCol, endRow } = this.selection;
    if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
      [startCol, startRow, endCol, endRow] = [endCol, endRow, startCol, startRow];
    }
    const lines = [];
    for (let r = Math.max(0, startRow); r <= Math.min(snap.grid.length - 1, endRow); r++) {
      const cells = snap.grid[r].cells;
      const c0 = r === startRow ? Math.max(0, startCol) : 0;
      const c1 = r === endRow ? Math.min(cells.length - 1, endCol) : cells.length - 1;
      let line = "";
      for (let c = c0; c <= c1; c++) {
        const cell = cells[c];
        if (cell.wide === WIDE_SPACER_TAIL || cell.wide === WIDE_SPACER_HEAD) continue;
        line += cell.grapheme || " ";
      }
      lines.push(line.replace(/\s+$/, ""));
    }
    return lines.join("\n");
  }

  _drawUnderline(ctx, kind, x, y, w, h, color) {
    if (kind === UNDERLINE_NONE) return;
    const uy = y + Math.min(h - 1.5, this.baselineOffset + 2);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    if (kind === UNDERLINE_SINGLE) {
      ctx.fillRect(x, uy, w, 1);
    } else if (kind === UNDERLINE_DOUBLE) {
      ctx.fillRect(x, uy - 1, w, 1);
      ctx.fillRect(x, uy + 1, w, 1);
    } else if (kind === UNDERLINE_CURLY) {
      ctx.beginPath();
      const step = Math.max(3, w / 2);
      const amp = 1.4;
      ctx.moveTo(x, uy);
      for (let sx = x; sx < x + w; sx += step) {
        ctx.quadraticCurveTo(sx + step * 0.25, uy - amp, sx + step * 0.5, uy);
        ctx.quadraticCurveTo(sx + step * 0.75, uy + amp, Math.min(x + w, sx + step), uy);
      }
      ctx.stroke();
    } else if (kind === UNDERLINE_DOTTED) {
      ctx.setLineDash([1.5, 1.5]);
      ctx.beginPath();
      ctx.moveTo(x, uy + 0.5);
      ctx.lineTo(x + w, uy + 0.5);
      ctx.stroke();
    } else if (kind === UNDERLINE_DASHED) {
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(x, uy + 0.5);
      ctx.lineTo(x + w, uy + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Renders one Ghostty RenderSnapshot using incremental dirty-row redraws
   * whenever possible, plus clamped IME pre-edit overlay & translucent scrollbar.
   */
  render(snap, preedit = null, focused = true, scrollbar = null, cursorBlinkOn = true) {
    const ctx = this.ctx;
    const dpr = this._dpr();
    const cssW = this.canvas.width / dpr;
    const cssH = this.canvas.height / dpr;
    const cw = this.cellW;
    const ch = this.cellH;
    const selCss = this._selectionColor();
    const curCss = this._cursorColor();

    const scrollSig = scrollbar ? `${scrollbar.total}:${scrollbar.offset}:${scrollbar.len}` : "";
    const curRow = snap.cursor?.hasValue ? snap.cursor.y : -1;
    const preeditRow = preedit?.active && snap.cursor ? snap.cursor.y : -1;

    const fullRedraw =
      this._forceFullRedraw ||
      snap.dirty === DIRTY_FULL ||
      scrollSig !== this._prevScrollSig ||
      focused !== this._prevFocused;

    const isGlass = this.bgOpacity < 0.999;
    const bgCssFill = isGlass ? hexToRgba(this.theme.bg, this.bgOpacity) : this.theme.bg;

    if (fullRedraw) {
      if (isGlass) ctx.clearRect(0, 0, cssW, cssH);
      ctx.fillStyle = bgCssFill;
      ctx.fillRect(0, 0, cssW, cssH);
    }

    ctx.textBaseline = "alphabetic";
    let rowsDrawn = 0;

    for (let r = 0; r < snap.grid.length; r++) {
      const row = snap.grid[r];
      const mustDraw =
        fullRedraw ||
        row.dirty ||
        r === curRow ||
        r === this._prevCursorRow ||
        (cursorBlinkOn !== this._prevBlinkOn && r === curRow) ||
        r === preeditRow ||
        r === this._prevPreeditRow;
      if (!mustDraw) continue;

      rowsDrawn++;
      const y = this.paddingY + r * ch;
      const cells = row.cells;

      if (!fullRedraw) {
        if (isGlass) ctx.clearRect(0, y, cssW - 7, ch + 0.5);
        ctx.fillStyle = bgCssFill;
        ctx.fillRect(0, y, cssW - 7, ch + 0.5);
      }

      // Pass 1: Backgrounds & selection highlights
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        const inv = (cell.flags & STYLE_INVERSE) !== 0;
        let bgCss = cell.bg ? rgbCss(cell.bg) : null;
        if (inv) {
          bgCss = cell.fg ? rgbCss(cell.fg) : this.theme.fg;
        }
        const x = this.paddingX + c * cw;
        if (bgCss) {
          ctx.fillStyle = bgCss;
          ctx.fillRect(x, y, cw + 0.5, ch + 0.5);
        }
        if (this._isSelected(c, r)) {
          ctx.fillStyle = selCss;
          ctx.fillRect(x, y, cw, ch);
        }
      }

      // Pass 1b: Search match highlights on this row
      if (this.searchMatches.length > 0) {
        for (let i = 0; i < this.searchMatches.length; i++) {
          const m = this.searchMatches[i];
          if (m.row !== r) continue;
          ctx.fillStyle = i === this.activeSearchIdx ? this.theme.matchActive : this.theme.match;
          ctx.fillRect(
            this.paddingX + m.startCol * cw,
            y,
            (m.endCol - m.startCol + 1) * cw,
            ch,
          );
        }
      }

      // Pass 2: Glyphs (vector box-drawing, RTL shaped runs, or grapheme clusters)
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (cell.wide === WIDE_SPACER_TAIL || cell.wide === WIDE_SPACER_HEAD) continue;
        if (!cell.grapheme || cell.grapheme === " " || (cell.flags & STYLE_INVISIBLE)) continue;

        const inv = (cell.flags & STYLE_INVERSE) !== 0;
        const fgCss = inv
          ? cell.bg
            ? rgbCss(cell.bg)
            : this.theme.bg
          : cell.fg
            ? rgbCss(cell.fg)
            : this.theme.fg;

        const x = this.paddingX + c * cw;
        const spanW = cell.wide === WIDE_DOUBLE ? cw * 2 : cw;

        // Crisp vector rendering for box-drawing / block / braille / powerline
        if (drawVectorGlyph(ctx, cell.grapheme, x, y, spanW, ch, fgCss)) {
          continue;
        }

        // Group contiguous Arabic/Hebrew RTL runs so HarfBuzz/CoreText preserves
        // cursive ligature shaping instead of breaking letters cell-by-cell.
        if (RTL_CHAR_RE.test(cell.grapheme)) {
          let end = c + 1;
          let runText = cell.grapheme;
          while (
            end < cells.length &&
            cells[end].grapheme &&
            cells[end].flags === cell.flags &&
            RTL_CHAR_RE.test(cells[end].grapheme)
          ) {
            runText += cells[end].grapheme;
            end++;
          }
          const runW = (end - c) * cw;
          ctx.save();
          ctx.font = this._font(cell.flags);
          ctx.fillStyle = fgCss;
          if (cell.flags & STYLE_FAINT) ctx.globalAlpha = 0.6;
          ctx.direction = "rtl";
          ctx.textAlign = "right";
          ctx.fillText(runText, x + runW, y + this.baselineOffset, runW);
          ctx.restore();
          c = end - 1;
          continue;
        }

        ctx.save();
        ctx.font = this._font(cell.flags);
        ctx.fillStyle = fgCss;
        if (cell.flags & STYLE_FAINT) ctx.globalAlpha = 0.6;
        // Constrain maxWidth only when a wide/emoji glyph exceeds its grid slot.
        const measured = ctx.measureText(cell.grapheme).width;
        if (measured > spanW + 1) {
          ctx.fillText(cell.grapheme, x, y + this.baselineOffset, spanW);
        } else {
          ctx.fillText(cell.grapheme, x, y + this.baselineOffset);
        }

        const ulKind = styleUnderline(cell.flags);
        if (ulKind !== UNDERLINE_NONE) {
          const ulCss = cell.ulColor ? rgbCss(cell.ulColor) : fgCss;
          this._drawUnderline(ctx, ulKind, x, y, spanW, ch, ulCss);
        }
        if (cell.flags & STYLE_STRIKETHROUGH) {
          ctx.fillRect(x, y + Math.floor(ch * 0.52), spanW, 1);
        }
        if (cell.flags & STYLE_OVERLINE) {
          ctx.fillRect(x, y + 1, spanW, 1);
        }
        ctx.restore();
      }
    }

    // Pass 2b: Translucent scrollback thumb when history exists
    if (scrollbar && scrollbar.total > scrollbar.len && scrollbar.len > 0) {
      const trackH = Math.max(20, cssH - 8);
      const thumbH = Math.max(20, Math.round((scrollbar.len / scrollbar.total) * trackH));
      const maxOff = Math.max(1, scrollbar.total - scrollbar.len);
      const thumbY = 4 + Math.round((scrollbar.offset / maxOff) * (trackH - thumbH));
      ctx.save();
      ctx.fillStyle = this.theme.scrollbar;
      ctx.beginPath();
      ctx.roundRect(cssW - 6, thumbY, 4, thumbH, 2);
      ctx.fill();
      ctx.restore();
    }

    // Pass 3: Cursor (Block / Bar / Underline + Focus & Blink states)
    if (snap.cursor && snap.cursor.visible && snap.cursor.hasValue && (!focused || cursorBlinkOn)) {
      const cx = this.paddingX + snap.cursor.x * cw;
      const cy = this.paddingY + snap.cursor.y * ch;
      ctx.save();
      if (focused) {
        ctx.fillStyle = curCss;
        if (this.cursorStyle === "bar") {
          ctx.fillRect(cx, cy + 1, 2, Math.max(4, ch - 2));
        } else if (this.cursorStyle === "underline") {
          ctx.fillRect(cx, cy + ch - 2.5, Math.max(2, cw), 2.5);
        } else {
          ctx.globalAlpha = 0.8;
          ctx.fillRect(cx, cy, Math.max(2, cw), ch);
        }
      } else {
        ctx.strokeStyle = curCss;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(cx + 0.75, cy + 0.75, cw - 1.5, ch - 1.5);
      }
      ctx.restore();
    }

    // Pass 4: Live IME Pre-Edit Overlay right at active cursor cell (clamped to viewport)
    if (preedit && preedit.active && preedit.text && snap.cursor) {
      const pw = Math.max(cw, preedit.cellWidth * cw + 6);
      const rawPx = this.paddingX + snap.cursor.x * cw;
      const px = Math.max(this.paddingX, Math.min(rawPx, Math.max(this.paddingX, cssW - pw - 8)));
      const py = this.paddingY + snap.cursor.y * ch;
      ctx.save();
      ctx.fillStyle = this.theme.preeditBg;
      ctx.fillRect(px, py, pw, ch);
      ctx.fillStyle = curCss;
      ctx.fillRect(px, py + ch - 2, pw, 2);
      ctx.font = this._font(0);
      ctx.fillStyle = this.theme.preeditFg;
      ctx.fillText(preedit.text, px + 3, py + this.baselineOffset);
      ctx.restore();
    }

    this._forceFullRedraw = false;
    this._prevCursorRow = curRow;
    this._prevPreeditRow = preeditRow;
    this._prevFocused = focused;
    this._prevBlinkOn = cursorBlinkOn;
    this._prevScrollSig = scrollSig;
    this.lastRenderStats = { full: fullRedraw, rowsDrawn, totalRows: snap.grid.length };
  }
}
