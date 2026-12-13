/**
 * ShellZero Extension Transport Layer
 *
 * Bridges the browser UI to:
 *   1. Native Messaging Host ("com.keyrook.shellzero.host") — Local PTY + SSH2
 *   2. Loopback / Custom WebSocket Host (shellzero-host --ws ...) — Local PTY + SSH2
 *   3. Built-in Offline Multilingual Playground — instant zero-setup demo & typography test
 */

export const NATIVE_HOST_NAME = "com.keyrook.shellzero.host";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

export function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * Manages a single shared bridge (Native Messaging or WebSocket) to shellzero-host.
 */
export class HostBridge {
  constructor(callbacks) {
    this.cb = callbacks; // { onStatus, onHello, onOutput, onOpened, onExit, onError, onHostKeyPrompt }
    this.mode = "disconnected"; // "native" | "ws" | "disconnected"
    this.port = null;
    this.ws = null;
    this.sshHosts = [];
    this.defaultShell = "";
    this.hostVersion = "";
  }

  connectNative() {
    this.disconnect();
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.runtime?.connectNative) {
      this.cb.onStatus?.("disconnected", "Native Messaging API unavailable");
      return false;
    }
    try {
      const port = api.runtime.connectNative(NATIVE_HOST_NAME);
      this.port = port;
      this.mode = "native";
      port.onMessage.addListener((msg) => this._handleMessage(msg));
      port.onDisconnect.addListener(() => {
        const errMsg = api.runtime.lastError?.message || "Host disconnected";
        this.port = null;
        this.mode = "disconnected";
        this.cb.onStatus?.("disconnected", errMsg);
      });
      this.send({ type: "hello" });
      return true;
    } catch (err) {
      this.mode = "disconnected";
      this.cb.onStatus?.("disconnected", String(err.message || err));
      return false;
    }
  }

  connectWebSocket(url) {
    this.disconnect();
    return new Promise((resolve, reject) => {
      let settled = false;
      try {
        const ws = new WebSocket(url);
        this.ws = ws;
        ws.addEventListener("open", () => {
          this.mode = "ws";
          this.send({ type: "hello" });
          settled = true;
          resolve(true);
        });
        ws.addEventListener("message", (ev) => {
          try {
            this._handleMessage(JSON.parse(ev.data));
          } catch {
            // ignore malformed frame
          }
        });
        ws.addEventListener("close", () => {
          if (this.ws === ws) {
            this.ws = null;
            this.mode = "disconnected";
            this.cb.onStatus?.("disconnected", "WebSocket closed");
          }
          if (!settled) {
            settled = true;
            reject(new Error("WebSocket closed before handshake"));
          }
        });
        ws.addEventListener("error", () => {
          if (!settled) {
            settled = true;
            reject(new Error("WebSocket connection failed"));
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  disconnect() {
    if (this.port) {
      try {
        this.port.disconnect();
      } catch {}
      this.port = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.mode = "disconnected";
  }

  isConnected() {
    return this.mode === "native" || this.mode === "ws";
  }

  send(msg) {
    if (this.mode === "native" && this.port) {
      this.port.postMessage(msg);
      return true;
    }
    if (this.mode === "ws" && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  openLocal(id, cols, rows, shell = "") {
    return this.send({ type: "open_local", id, cols, rows, shell });
  }

  openSSH(id, opts) {
    return this.send({ type: "open_ssh", id, ...opts });
  }

  sendInput(id, bytes) {
    return this.send({ type: "input", id, data: bytesToBase64(bytes) });
  }

  resize(id, cols, rows) {
    return this.send({ type: "resize", id, cols, rows });
  }

  closeSession(id) {
    return this.send({ type: "close", id });
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case "hello_ok":
        this.hostVersion = msg.version || "";
        this.defaultShell = msg.default_shell || "";
        this.sshHosts = Array.isArray(msg.ssh_hosts) ? msg.ssh_hosts : [];
        this.cb.onStatus?.(this.mode, `host v${this.hostVersion}`);
        this.cb.onHello?.(msg);
        break;
      case "opened":
        this.cb.onOpened?.(msg.id, msg.kind, msg.label);
        break;
      case "output":
        if (msg.data) {
          this.cb.onOutput?.(msg.id, base64ToBytes(msg.data));
        }
        break;
      case "exit":
        this.cb.onExit?.(msg.id, msg.reason || "closed");
        break;
      case "error":
        this.cb.onError?.(msg.id, msg.message || "unknown error");
        break;
      case "hostkey_prompt":
        this.cb.onHostKeyPrompt?.(msg);
        break;
    }
  }
}

/**
 * Offline local playground session powered purely by libghostty-vt WASM so the
 * user can immediately verify Vietnamese Telex/VNI IME, CJK, Emoji ZWJ, Arabic,
 * Thai, and TrueColor box rendering before installing shellzero-host.
 */
export class PlaygroundSession {
  constructor(onOutput) {
    this.onOutput = onOutput;
    this.line = "";
    this.banner();
  }

  _emit(str) {
    this.onOutput(encoder.encode(str));
  }

  _prompt() {
    this._emit("\x1b[1;38;2;88;209;235mshellzero\x1b[0m \x1b[38;2;139;148;158m(offline)\x1b[0m $ ");
  }

  banner() {
    this._emit(
      [
        "\x1b]2;ShellZero — Offline Playground\x07",
        "\x1b[1;38;2;88;209;235mShellZero\x1b[0m \x1b[38;2;139;148;158m(libghostty-vt 1.1.0 WASM · Mode 2027 Unicode)\x1b[0m",
        "Type \x1b[1mlang\x1b[0m to test multilingual rendering, \x1b[1mcolors\x1b[0m, \x1b[1mhelp\x1b[0m, or click \x1b[1m+ Connect\x1b[0m for real Local Shell / SSH.",
        "",
      ].join("\r\n"),
    );
    this._prompt();
  }

  write(bytes) {
    const str = decoder.decode(bytes);
    for (const ch of str) {
      if (ch === "\r" || ch === "\n") {
        this._emit("\r\n");
        this._run(this.line.trim());
        this.line = "";
        this._prompt();
      } else if (ch === "\x7f" || ch === "\b") {
        const chars = [...this.line];
        if (chars.length > 0) {
          chars.pop();
          this.line = chars.join("");
          this._emit("\r\x1b[2K");
          this._prompt();
          this._emit(this.line);
        }
      } else if (ch === "\x03") {
        this.line = "";
        this._emit("^C\r\n");
        this._prompt();
      } else if (ch === "\x0c") {
        this._emit("\x1b[2J\x1b[H");
        this._prompt();
        this._emit(this.line);
      } else if (ch >= " " || ch === "\t") {
        this.line += ch;
        this._emit(ch);
      }
    }
  }

  _run(cmd) {
    if (!cmd) return;
    const [head, ...rest] = cmd.split(/\s+/);
    switch (head) {
      case "help":
        this._emit(
          [
            "Built-in offline commands:",
            "  lang     — render multilingual Unicode test card (VI, CJK, Emoji, Thai, Arabic)",
            "  colors   — test 24-bit TrueColor gradient & vector box borders",
            "  echo ... — echo any Unicode / Telex / CJK text back through Ghostty VT",
            "  clear    — clear screen",
            "",
            "For real zsh/bash & SSH2, start shellzero-host or click '+ Connect'.",
            "",
          ].join("\r\n"),
        );
        break;
      case "clear":
        this._emit("\x1b[2J\x1b[H");
        break;
      case "echo":
        this._emit(rest.join(" ") + "\r\n");
        break;
      case "lang":
        this._emit(
          [
            "┌──────────────────────────────────────────────┐",
            "│ \x1b[1;38;2;88;209;235mShellZero Multilingual Verification Card\x1b[0m     │",
            "├──────────────────────────────────────────────┤",
            "│ Tiếng Việt: Nguyễn Thị Mỹ Phượng — ệ ữ ắ ộ ự │",
            "│ CJK / KR:   中文 / 日本語 / 한국어 OK        │",
            "│ Emoji ZWJ:  👨‍👩‍👧‍👦 🇻🇳 👍🏽 ❤️‍🔥                     │",
            "│ Thai/Indic: กี๋ กึ้ ภาษาไทย · नमस्ते          │",
            "│ Arabic RTL: مرحبا بالعالم 2026 CLI           │",
            "└──────────────────────────────────────────────┘",
            "",
          ].join("\r\n"),
        );
        break;
      case "colors": {
        let bar = "";
        for (let i = 0; i < 36; i++) {
          const r = Math.round(127 + 127 * Math.sin(i * 0.18));
          const g = Math.round(127 + 127 * Math.sin(i * 0.18 + 2.1));
          const b = Math.round(127 + 127 * Math.sin(i * 0.18 + 4.2));
          bar += `\x1b[48;2;${r};${g};${b}m \x1b[0m`;
        }
        this._emit(`TrueColor 24-bit: ${bar}\r\n`);
        break;
      }
      default:
        this._emit(`\x1b[38;2;248;81;73moffline:\x1b[0m command not found: ${head} (type 'help' or connect shellzero-host)\r\n`);
    }
  }
}
