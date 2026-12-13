/**
 * ShellZero Browser IME & VT Keyboard Controller
 *
 * Prevents Vietnamese (Telex/VNI), CJK, and Hangul IME corruption in browsers:
 *   - While composing (compositionstart -> compositionupdate), ZERO bytes are
 *     sent to the PTY; text stays in the pre-edit overlay rendered at cursor.
 *   - On commit (compositionend / direct input), text is normalized to UTF-8 NFC
 *     so macOS/Linux shells and readline receive canonical diacritics.
 *   - Supports 1-click toggle between Compose mode and Raw key mode (for vim).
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
        return encoder.encode(alt ? "\x1b\r" : "\r");
      case "Backspace":
        consumeSticky();
        return encoder.encode(alt ? "\x1b\x7f" : "\x7f");
      case "Tab":
        consumeSticky();
        if (shift) return encoder.encode("\x1b[Z");
        return encoder.encode("\t");
      case "Escape":
        consumeSticky();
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
      return encoder.encode(`\x1b${key}`);
    }

    // In Raw mode, forward single ASCII printable keys directly on keydown
    // without waiting for IME composition (ideal for vim Normal mode).
    if (this.mode === INPUT_MODE_RAW && key && key.length === 1 && key.charCodeAt(0) < 0x80) {
      return encoder.encode(key);
    }

    return null;
  }

  _encodeText(text) {
    const out = this.normalizeNFC ? text.normalize("NFC") : text;
    return encoder.encode(out);
  }
}

/**
 * Binds an IMEState instance to a hidden <textarea> positioned over the
 * active terminal cursor cell for native browser IME (Telex/VNI/CJK/Hangul).
 */
export class BrowserIME {
  constructor(textarea, state, callbacks) {
    this.el = textarea;
    this.state = state;
    this.cb = callbacks; // { onData(Uint8Array), onPreeditChange(), getAppCursorKeys(), getBracketedPaste(), onCopy() }
    this._suppressNextInput = false;
    this._bind();
  }

  focus() {
    this.el.focus({ preventScroll: true });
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

  _bind() {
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

    this.el.addEventListener("input", (e) => {
      if (this.state.isComposing || e.isComposing) return;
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

    this.el.addEventListener("keydown", (e) => {
      // Ctrl+Shift+C / Cmd+C copies terminal selection when present.
      if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && e.key.toLowerCase() === "c") {
        if (this.cb.onCopy?.()) {
          e.preventDefault();
          return;
        }
      }
      // Ctrl+Shift+V lets browser paste event handle clipboard.
      if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && e.key.toLowerCase() === "v") {
        return;
      }

      const encoded = this.state.encodeKey(e, Boolean(this.cb.getAppCursorKeys?.()));
      if (encoded) {
        e.preventDefault();
        this.el.value = "";
        this._emit(encoded);
        this.cb.onStickyChange?.();
      }
    });

    this.el.addEventListener("paste", (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") || "";
      const out = this.state.encodePaste(text, Boolean(this.cb.getBracketedPaste?.()));
      this.el.value = "";
      this._emit(out);
    });
  }
}
