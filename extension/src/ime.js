/**
 * ShellZero Browser IME & VT Keyboard Controller
 *
 * Prevents Vietnamese (Telex/VNI), CJK, and Hangul IME corruption in browsers:
 *   - While composing (compositionstart -> compositionupdate), ZERO bytes are
 *     sent to the PTY; text stays in the pre-edit overlay rendered at cursor.
 *   - On commit (compositionend / direct input), text is normalized to UTF-8 NFC
 *     so macOS/Linux shells and readline receive canonical diacritics.
 *   - Self-heals aborted compositions (on blur, paste, Enter/Esc/Backspace, or
 *     non-composing input events) so the terminal can NEVER deadlock.
 *   - Supports document-level paste + auto-refocus so Cmd+V / Ctrl+Shift+V and
 *     typing always work in Chrome Side Panel and Full Tab.
 */

export const INPUT_MODE_COMPOSE = "compose";
export const INPUT_MODE_RAW = "raw";

const encoder = new TextEncoder();

/**
 * Pure, DOM-free IME & key-encoding state machine (directly unit-testable in Node).
 */
export class IMEState {
  constructor(widthFn = (s) => [...s].length) {
    this.widthFn = widthFn;
    this.mode = INPUT_MODE_COMPOSE;
    this.normalizeNFC = true;
    this.isComposing = false;
    this.preeditText = "";
    this.stickyCtrl = false;
    this.stickyAlt = false;
  }

  setMode(mode) {
    this.mode = mode === INPUT_MODE_RAW ? INPUT_MODE_RAW : INPUT_MODE_COMPOSE;
    if (this.mode === INPUT_MODE_RAW && this.preeditText) {
      const flushed = this._encodeText(this.preeditText);
      this.preeditText = "";
      this.isComposing = false;
      return flushed;
    }
    return null;
  }

  resetComposition() {
    this.isComposing = false;
    this.preeditText = "";
  }

  compositionStart() {
    if (this.mode === INPUT_MODE_RAW) return;
    this.isComposing = true;
    this.preeditText = "";
  }

  compositionUpdate(text) {
    if (this.mode === INPUT_MODE_RAW) {
      return text ? this._encodeText(text) : null;
    }
    this.isComposing = true;
    this.preeditText = text || "";
    return null;
  }

  compositionEnd(text) {
    this.isComposing = false;
    const finalText = text !== undefined ? text : this.preeditText;
    this.preeditText = "";
    if (!finalText) return null;
    return this._encodeText(finalText);
  }

  commitDirect(text) {
    this.isComposing = false;
    this.preeditText = "";
    if (!text) return null;
    return this._encodeText(text);
  }

  preedit() {
    if (!this.preeditText) {
      return { active: false, text: "", cellWidth: 0 };
    }
    return {
      active: true,
      text: this.preeditText,
      cellWidth: this.widthFn(this.preeditText),
    };
  }

  encodePaste(text, bracketedPaste) {
    // Any paste immediately ends any stale composition state so typing never locks up.
    this.resetComposition();
    if (!text) return null;
    const norm = this.normalizeNFC ? text.normalize("NFC") : text;
    if (bracketedPaste) {
      return encoder.encode(`\x1b[200~${norm}\x1b[201~`);
    }
    return encoder.encode(norm);
  }

  /**
   * Encodes a KeyboardEvent-like descriptor into VT escape bytes, or returns null
   * if the browser's input/IME pipeline should handle the key as text.
   */
  encodeKey(ev, appCursorKeys = false) {
    if (ev.isComposing || ev.keyCode === 229 || ev.key === "Process") {
      return null;
    }

    const ctrl = Boolean(ev.ctrlKey || this.stickyCtrl);
    const alt = Boolean(ev.altKey || this.stickyAlt);
    const shift = Boolean(ev.shiftKey);
    const meta = Boolean(ev.metaKey);

    // Let browser shortcuts like Cmd+C / Cmd+V / Cmd+R pass through on macOS.
    if (meta) return null;

    const consumeSticky = () => {
      this.stickyCtrl = false;
      this.stickyAlt = false;
    };

    const key = ev.key;

    // CSI modifier code (xterm convention: 1 + shift(1) + alt(2) + ctrl(4))
    const modParam = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    const modSuffix = modParam > 1 ? `;${modParam}` : "";

    switch (key) {
      case "Enter":
        consumeSticky();
        this.resetComposition();
        return encoder.encode(alt ? "\x1b\r" : "\r");
      case "Backspace":
        consumeSticky();
        this.resetComposition();
        return encoder.encode(alt ? "\x1b\x7f" : "\x7f");
      case "Tab":
        consumeSticky();
        this.resetComposition();
        if (shift) return encoder.encode("\x1b[Z");
        return encoder.encode("\t");
      case "Escape":
        consumeSticky();
        this.resetComposition();
        return encoder.encode("\x1b");
      case "ArrowUp":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}A` : appCursorKeys ? "\x1bOA" : "\x1b[A");
      case "ArrowDown":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}B` : appCursorKeys ? "\x1bOB" : "\x1b[B");
      case "ArrowRight":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}C` : appCursorKeys ? "\x1bOC" : "\x1b[C");
      case "ArrowLeft":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}D` : appCursorKeys ? "\x1bOD" : "\x1b[D");
      case "Home":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}H` : appCursorKeys ? "\x1bOH" : "\x1b[H");
      case "End":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}F` : appCursorKeys ? "\x1bOF" : "\x1b[F");
      case "Insert":
        consumeSticky();
        return encoder.encode(`\x1b[2${modSuffix}~`);
      case "Delete":
        consumeSticky();
        return encoder.encode(`\x1b[3${modSuffix}~`);
      case "PageUp":
        consumeSticky();
        return encoder.encode(`\x1b[5${modSuffix}~`);
      case "PageDown":
        consumeSticky();
        return encoder.encode(`\x1b[6${modSuffix}~`);
      case "F1":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}P` : "\x1bOP");
      case "F2":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}Q` : "\x1bOQ");
      case "F3":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}R` : "\x1bOR");
      case "F4":
        consumeSticky();
        return encoder.encode(modSuffix ? `\x1b[1${modSuffix}S` : "\x1bOS");
      case "F5":
        consumeSticky();
        return encoder.encode(`\x1b[15${modSuffix}~`);
      case "F6":
        consumeSticky();
        return encoder.encode(`\x1b[17${modSuffix}~`);
      case "F7":
        consumeSticky();
        return encoder.encode(`\x1b[18${modSuffix}~`);
      case "F8":
        consumeSticky();
        return encoder.encode(`\x1b[19${modSuffix}~`);
      case "F9":
        consumeSticky();
        return encoder.encode(`\x1b[20${modSuffix}~`);
      case "F10":
        consumeSticky();
        return encoder.encode(`\x1b[21${modSuffix}~`);
      case "F11":
        consumeSticky();
        return encoder.encode(`\x1b[23${modSuffix}~`);
      case "F12":
        consumeSticky();
        return encoder.encode(`\x1b[24${modSuffix}~`);
      case "Shift":
      case "Control":
      case "Alt":
      case "Meta":
      case "CapsLock":
      case "Dead":
        return null;
    }

    // Ctrl+key combinations (A..Z, [, \, ], ^, _, Space)
    if (ctrl && key && key.length === 1) {
      consumeSticky();
      this.resetComposition();
      const ch = key.toLowerCase();
      const code = ch.charCodeAt(0);
      if (code >= 97 && code <= 122) {
        const ctrlByte = code - 96; // Ctrl+A = 1 .. Ctrl+Z = 26
        return alt ? new Uint8Array([0x1b, ctrlByte]) : new Uint8Array([ctrlByte]);
      }
      if (key === " " || key === "@") return new Uint8Array([0x00]);
      if (key === "[") return new Uint8Array([0x1b]);
      if (key === "\\") return new Uint8Array([0x1c]);
      if (key === "]") return new Uint8Array([0x1d]);
      if (key === "^") return new Uint8Array([0x1e]);
      if (key === "_") return new Uint8Array([0x1f]);
    }

    // Alt+printable key -> ESC prefix
    if (alt && key && key.length === 1) {
      consumeSticky();
      this.resetComposition();
      return encoder.encode(`\x1b${key}`);
    }

    // In Raw mode, forward single ASCII printable keys directly on keydown
    // without waiting for IME composition (ideal for vim Normal mode).
    if (this.mode === INPUT_MODE_RAW && key && key.length === 1 && key.charCodeAt(0) < 0x80) {
      this.resetComposition();
      return encoder.encode(key);
    }

    return null;
  }

  _encodeText(text) {
    const out = this.normalizeNFC ? text.normalize("NFC") : text;
    return encoder.encode(out);
  }
}

function isOtherFormControl(el, imeEl) {
  if (!el || el === imeEl) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

/**
 * Binds an IMEState instance to a hidden <textarea> positioned over the
 * active terminal cursor cell for native browser IME (Telex/VNI/CJK/Hangul).
 */
export class BrowserIME {
  constructor(textarea, state, callbacks) {
    this.el = textarea;
    this.state = state;
    // callbacks: { onData, onPreeditChange, onStickyChange, getAppCursorKeys, getBracketedPaste, onCopy, onClear, onZoom, onSearch, onSwitchTab, onSplit, isModalOpen }
    this.cb = callbacks;
    this._suppressNextInput = false;
    this._lastPasteHandledAt = 0;
    this._doc = null;
    this._win = null;
    this._onDocPaste = (e) => this._handleDocPaste(e);
    this._onDocKeyDown = (e) => this._handleDocKeyDown(e);
    this._bindElement();
    const initialDoc = textarea?.ownerDocument || globalThis.document;
    const initialWin = initialDoc?.defaultView || globalThis.window;
    if (initialDoc) {
      this.attachDocument(initialDoc, initialWin);
    }
  }

  /**
   * Moves document-level keydown/paste listeners cleanly when ShellZero floats
   * into or docks back from a Document Picture-in-Picture window.
   */
  attachDocument(doc, win) {
    if (this._doc) {
      this._doc.removeEventListener("paste", this._onDocPaste);
      this._doc.removeEventListener("keydown", this._onDocKeyDown);
    }
    this._doc = doc;
    this._win = win || doc?.defaultView || globalThis.window;
    this._doc.addEventListener("paste", this._onDocPaste);
    this._doc.addEventListener("keydown", this._onDocKeyDown);
  }

  focus() {
    if (this.cb.isModalOpen?.()) return;
    if (this._doc && this._doc.activeElement !== this.el) {
      this.el.focus({ preventScroll: true });
    }
  }

  positionAt(xPx, yPx, lineHeightPx) {
    this.el.style.left = `${Math.max(0, Math.round(xPx))}px`;
    this.el.style.top = `${Math.max(0, Math.round(yPx))}px`;
    this.el.style.height = `${Math.max(16, Math.round(lineHeightPx))}px`;
  }

  _emit(bytes) {
    if (bytes && bytes.length > 0 && this.cb.onData) {
      this.cb.onData(bytes);
    }
  }

  _handlePasteText(text) {
    this.state.resetComposition();
    this.el.value = "";
    this._suppressNextInput = true;
    queueMicrotask(() => {
      this._suppressNextInput = false;
    });
    if (text) {
      const out = this.state.encodePaste(text, Boolean(this.cb.getBracketedPaste?.()));
      this._emit(out);
    }
    this.cb.onPreeditChange?.();
    this.focus();
  }

  pasteFromClipboard() {
    const nav = this._win?.navigator || navigator;
    if (!nav.clipboard?.readText) return;
    nav.clipboard
      .readText()
      .then((txt) => {
        if (txt) {
          this._lastPasteHandledAt = performance.now();
          this._handlePasteText(txt);
        }
      })
      .catch(() => {});
  }

  _bindElement() {
    this.el.addEventListener("compositionstart", () => {
      this.state.compositionStart();
      this.cb.onPreeditChange?.();
    });

    this.el.addEventListener("compositionupdate", (e) => {
      const out = this.state.compositionUpdate(e.data ?? this.el.value);
      if (out) {
        this._emit(out);
        this.el.value = "";
      }
      this.cb.onPreeditChange?.();
    });

    this.el.addEventListener("compositionend", (e) => {
      const committed = e.data ?? this.el.value;
      const out = this.state.compositionEnd(committed);
      this.el.value = "";
      this._suppressNextInput = true;
      queueMicrotask(() => {
        this._suppressNextInput = false;
      });
      this._emit(out);
      this.cb.onPreeditChange?.();
    });

    this.el.addEventListener("blur", () => {
      // Self-heal if browser aborts IME composition without firing compositionend.
      if (this.state.isComposing || this.state.preeditText) {
        this.state.resetComposition();
        this.el.value = "";
        this.cb.onPreeditChange?.();
      }
    });

    this.el.addEventListener("input", (e) => {
      if (e.isComposing) return;
      if (this.state.isComposing) {
        this.state.resetComposition();
        this.cb.onPreeditChange?.();
      }
      if (this._suppressNextInput) {
        this._suppressNextInput = false;
        this.el.value = "";
        return;
      }
      const val = this.el.value;
      this.el.value = "";
      if (!val) return;
      const out = this.state.commitDirect(val);
      this._emit(out);
    });
  }

  _handleDocPaste(e) {
    if (this.cb.isModalOpen?.() || isOtherFormControl(this._doc?.activeElement, this.el)) {
      return;
    }
    const now = performance.now();
    if (now - this._lastPasteHandledAt < 30) {
      e.preventDefault();
      return;
    }
    this._lastPasteHandledAt = now;
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain") || "";
    this._handlePasteText(text);
  }

  _handleDocKeyDown(e) {
    if (this.cb.isModalOpen?.() || isOtherFormControl(this._doc?.activeElement, this.el)) {
      return;
    }
    if (this._doc && this._doc.activeElement !== this.el) {
      this.focus();
    }

    const keyLower = (e.key || "").toLowerCase();

    // Cmd+C / Ctrl+Shift+C copies terminal selection when present.
    if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && keyLower === "c") {
      if (this.cb.onCopy?.()) {
        e.preventDefault();
        return;
      }
    }

    // Cmd+F / Ctrl+Shift+F opens in-terminal search bar.
    if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && keyLower === "f") {
      e.preventDefault();
      this.cb.onSearch?.();
      return;
    }

    // Cmd+Shift+S / Ctrl+Shift+S opens saved Snippets & Macros.
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && keyLower === "s") {
      e.preventDefault();
      this.cb.onSnippets?.();
      return;
    }

    // Cmd+1..9 switches terminal tabs like macOS Terminal / iTerm / Ghostty.
    if (e.metaKey && !e.ctrlKey && !e.altKey && e.key >= "1" && e.key <= "9") {
      e.preventDefault();
      this.cb.onSwitchTab?.(parseInt(e.key, 10) - 1);
      return;
    }

    // Cmd+D splits pane side-by-side; Cmd+Shift+D splits pane vertically (like iTerm2/Ghostty).
    if (e.metaKey && !e.ctrlKey && !e.altKey && keyLower === "d") {
      e.preventDefault();
      this.cb.onSplit?.(e.shiftKey ? "column" : "row");
      return;
    }

    // Cmd+K clears screen like macOS Terminal / Ghostty.
    if (e.metaKey && !e.ctrlKey && !e.altKey && keyLower === "k") {
      e.preventDefault();
      this.cb.onClear?.();
      return;
    }

    // Cmd+= / Cmd+- / Cmd+0 zooms font size like desktop terminals.
    if (e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0")) {
      e.preventDefault();
      this.cb.onZoom?.(e.key === "0" ? 0 : e.key === "-" ? -1 : 1);
      return;
    }

    // Cmd+V / Ctrl+Shift+V: let native document paste fire first; if Chrome Side Panel
    // or PiP swallows the native paste event, fall back to clipboard.readText().
    if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && keyLower === "v") {
      this.state.resetComposition();
      this.cb.onPreeditChange?.();
      const before = this._lastPasteHandledAt;
      const nav = this._win?.navigator || navigator;
      setTimeout(() => {
        if (this._lastPasteHandledAt === before && nav.clipboard?.readText) {
          nav.clipboard
            .readText()
            .then((txt) => {
              if (txt && this._lastPasteHandledAt === before) {
                this._lastPasteHandledAt = performance.now();
                this._handlePasteText(txt);
              }
            })
            .catch(() => {});
        }
      }, 40);
      return;
    }

    const encoded = this.state.encodeKey(e, Boolean(this.cb.getAppCursorKeys?.()));
    if (encoded) {
      e.preventDefault();
      this.el.value = "";
      this._emit(encoded);
      this.cb.onPreeditChange?.();
      this.cb.onStickyChange?.();
    }
  }
}
