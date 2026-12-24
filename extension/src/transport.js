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
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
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
 * Only reports isConnected() === true after a verified hello_ok handshake.
 */
export class HostBridge {
  constructor(callbacks) {
    this.cb = callbacks; // { onStatus, onHello, onOutput, onOpened, onExit, onError, onHostKeyPrompt }
    this.mode = "disconnected"; // "connecting" | "native" | "ws" | "disconnected"
    this._pendingKind = null;
    this._isSharedHub = false;
    this.port = null;
    this.ws = null;
    this.sshHosts = [];
    this.defaultShell = "";
    this.hostVersion = "";
    this.capabilities = [];
  }

  supports(cap) {
    return Array.isArray(this.capabilities) && this.capabilities.includes(cap);
  }

  connectSharedHub() {
    this.disconnect();
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.runtime?.connect) {
      this.cb.onStatus?.("disconnected", "Extension runtime unavailable");
      return false;
    }
    try {
      const port = api.runtime.connect({ name: "shellzero-bubble-bridge" });
      this.port = port;
      this._isSharedHub = true;
      this.mode = "connecting";
      this._pendingKind = "native";
      port.onMessage.addListener((msg) => this._handleMessage(msg));
      port.onDisconnect.addListener(() => {
        void api.runtime?.lastError;
        if (this.port === port) {
          this.port = null;
          this._isSharedHub = false;
          this.mode = "disconnected";
          this._pendingKind = null;
          this.cb.onStatus?.("disconnected", "Background session hub disconnected");
        }
      });
      return true;
    } catch (err) {
      this.mode = "disconnected";
      this._isSharedHub = false;
      this._pendingKind = null;
      this.cb.onStatus?.("disconnected", String(err?.message || err));
      return false;
    }
  }

  connectNative() {
    if (this._isSharedHub && this.port) {
      try {
        this.port.postMessage({ type: "connect_native" });
        return true;
      } catch {
        this._isSharedHub = false;
      }
    }
    this.disconnect();
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.runtime?.connectNative) {
      this.cb.onStatus?.("disconnected", "Native Messaging API unavailable");
      return false;
    }
    try {
      const port = api.runtime.connectNative(NATIVE_HOST_NAME);
      this.port = port;
      this.mode = "connecting";
      this._pendingKind = "native";
      port.onMessage.addListener((msg) => this._handleMessage(msg));
      port.onDisconnect.addListener(() => {
        const errMsg = api.runtime.lastError?.message || "Host not installed";
        if (this.port === port) {
          this.port = null;
          this.mode = "disconnected";
          this._pendingKind = null;
          this.cb.onStatus?.("disconnected", errMsg);
        }
      });
      port.postMessage({ type: "hello" });
      return true;
    } catch (err) {
      this.mode = "disconnected";
      this._pendingKind = null;
      this.cb.onStatus?.("disconnected", String(err.message || err));
      return false;
    }
  }

  connectWebSocket(url) {
    this.disconnect();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this._helloResolve = null;
        fn(arg);
      };
      const timer = setTimeout(() => {
        this.disconnect();
        finish(reject, new Error("Timed out waiting for shellzero-host handshake"));
      }, 5000);

      try {
        const ws = new WebSocket(url);
        this.ws = ws;
        this.mode = "connecting";
        this._pendingKind = "ws";
        this._helloResolve = () => finish(resolve, true);

        ws.addEventListener("open", () => {
          ws.send(JSON.stringify({ type: "hello" }));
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
            this._pendingKind = null;
            this.cb.onStatus?.("disconnected", "WebSocket closed");
          }
          finish(reject, new Error("WebSocket closed before handshake"));
        });
        ws.addEventListener("error", () => {
          finish(reject, new Error("WebSocket connection failed"));
        });
      } catch (err) {
        this.mode = "disconnected";
        this._pendingKind = null;
        finish(reject, err);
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
    this._pendingKind = null;
    this._isSharedHub = false;
  }

  isConnected() {
    return this.mode === "native" || this.mode === "ws";
  }

  send(msg) {
    if (this.mode === "native" && this.port) {
      try {
        this.port.postMessage(msg);
        return true;
      } catch {
        return false;
      }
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

  reloadSSHHosts(reqId) {
    return this.send({ type: "ssh_hosts_reload", req_id: reqId });
  }

  sftpList(id, reqId, path = "") {
    return this.send({ type: "sftp_list", id, req_id: reqId, path });
  }

  sftpPreview(id, reqId, path, maxBytes = 65536) {
    return this.send({ type: "sftp_preview", id, req_id: reqId, path, max_bytes: maxBytes });
  }

  sftpDownload(id, reqId, path) {
    return this.send({ type: "sftp_download", id, req_id: reqId, path });
  }

  sftpUploadStart(id, reqId, path, total) {
    return this.send({ type: "sftp_upload_start", id, req_id: reqId, path, total });
  }

  sftpUploadChunk(id, reqId, seq, bytes) {
    return this.send({ type: "sftp_upload_chunk", id, req_id: reqId, seq, data: bytesToBase64(bytes) });
  }

  sftpUploadFinish(id, reqId) {
    return this.send({ type: "sftp_upload_finish", id, req_id: reqId });
  }

  sftpCancel(id, reqId) {
    return this.send({ type: "sftp_cancel", id: id || "", req_id: reqId });
  }

  sftpMkdir(id, reqId, path) {
    return this.send({ type: "sftp_mkdir", id, req_id: reqId, path });
  }

  sftpRename(id, reqId, path, newPath) {
    return this.send({ type: "sftp_rename", id, req_id: reqId, path, new_path: newPath });
  }

  sftpDelete(id, reqId, path, isDir = false) {
    return this.send({ type: "sftp_delete", id, req_id: reqId, path, is_dir: Boolean(isDir) });
  }

  tunnelStart(id, reqId, tunnel) {
    return this.send({ type: "tunnel_start", id, req_id: reqId, tunnel });
  }

  tunnelStop(id, reqId, tunnelId) {
    return this.send({ type: "tunnel_stop", id, req_id: reqId, tunnel_id: tunnelId });
  }

  tunnelList(id, reqId) {
    return this.send({ type: "tunnel_list", id, req_id: reqId });
  }

  listKnownHosts(reqId) {
    return this.send({ type: "known_hosts_list", req_id: reqId });
  }

  removeKnownHost(reqId, entry) {
    return this.send({
      type: "known_hosts_remove",
      req_id: reqId,
      line: entry.line,
      host: entry.hosts,
      marker: entry.marker || "",
      trust_fingerprint: entry.fingerprint,
    });
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case "hub_status":
        this.mode = msg.mode || "disconnected";
        this._pendingKind = this.mode === "connecting" ? "native" : null;
        this.cb.onStatus?.(this.mode, msg.detail || "");
        break;
      case "sync_state":
        this.mode = msg.mode || "disconnected";
        this._pendingKind = this.mode === "connecting" ? "native" : null;
        if (msg.helloMsg) {
          this.hostVersion = msg.helloMsg.version || "";
          this.capabilities = Array.isArray(msg.helloMsg.capabilities) ? msg.helloMsg.capabilities : [];
          this.defaultShell = msg.helloMsg.default_shell || "";
          this.sshHosts = Array.isArray(msg.helloMsg.ssh_hosts) ? msg.helloMsg.ssh_hosts : [];
        }
        this.cb.onStatus?.(this.mode, msg.detail || "");
        this.cb.onHubSync?.(msg);
        break;
      case "hello_ok":
        if (this._pendingKind) {
          this.mode = this._pendingKind;
          this._pendingKind = null;
        }
        this.hostVersion = msg.version || "";
        this.capabilities = Array.isArray(msg.capabilities) ? msg.capabilities : [];
        this.defaultShell = msg.default_shell || "";
        this.sshHosts = Array.isArray(msg.ssh_hosts) ? msg.ssh_hosts : [];
        this.cb.onStatus?.(this.mode, `host v${this.hostVersion}`);
        this.cb.onHello?.(msg);
        if (this._helloResolve) {
          this._helloResolve();
        }
        break;
      case "ssh_hosts_data":
        this.sshHosts = Array.isArray(msg.ssh_hosts) ? msg.ssh_hosts : [];
        this.cb.onSSHHostsData?.(msg);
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
        this.cb.onError?.(msg.id, msg.message || "unknown error", msg.req_id || "");
        break;
      case "hostkey_prompt":
        this.cb.onHostKeyPrompt?.(msg);
        break;
      case "sftp_list_ok":
        this.cb.onSFTPList?.({ ...msg, entries: Array.isArray(msg.entries) ? msg.entries : [] });
        break;
      case "sftp_preview_ok":
        this.cb.onSFTPPreview?.(msg);
        break;
      case "sftp_download_chunk":
        this.cb.onSFTPDownloadChunk?.(msg);
        break;
      case "sftp_upload_ready":
        this.cb.onSFTPUploadReady?.(msg);
        break;
      case "sftp_upload_ack":
        this.cb.onSFTPUploadAck?.(msg);
        break;
      case "sftp_op_ok":
        this.cb.onSFTPOpOk?.(msg);
        break;
      case "sftp_err":
        this.cb.onSFTPErr?.(msg);
        break;
      case "tunnel_list_ok":
        this.cb.onTunnelList?.({ ...msg, tunnels: Array.isArray(msg.tunnels) ? msg.tunnels : [] });
        break;
      case "tunnel_err":
        this.cb.onTunnelErr?.(msg);
        break;
      case "known_hosts_data":
        this.cb.onKnownHostsData?.({ ...msg, known_hosts: Array.isArray(msg.known_hosts) ? msg.known_hosts : [] });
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
  constructor(onOutput, opts = {}) {
    this.onOutput = onOutput;
    this.installCmd = opts.installCmd || "./scripts/install-host.sh --chrome-id <extension-id>";
    this.onOpenSetup = opts.onOpenSetup || null;
    this.line = "";
    this.hasInteracted = false;
    this.banner();
  }

  _promptStr() {
    return "\x1b[1;38;2;88;209;235mshellzero\x1b[0m \x1b[38;2;139;148;158m(offline)\x1b[0m $ ";
  }

  _emit(str) {
    if (str) {
      this.onOutput(encoder.encode(str));
    }
  }

  banner() {
    this._emit(
      [
        "\x1b]2;ShellZero — Offline Playground\x07",
        "\x1b[1;38;2;88;209;235mShellZero\x1b[0m \x1b[38;2;139;148;158m(libghostty-vt 1.1.0 WASM · Mode 2027 Unicode)\x1b[0m",
        "Type \x1b[1mlang\x1b[0m to test multilingual rendering, \x1b[1mcolors\x1b[0m, \x1b[1mhelp\x1b[0m, or click \x1b[1m+ Connect\x1b[0m for real Local Shell / SSH.",
        "",
      ].join("\r\n") + this._promptStr(),
    );
  }

  write(bytes) {
    this.hasInteracted = true;
    // Strip bracketed paste wrappers and normalize CRLF -> LF so large pastes stay fast and clean.
    let str = decoder.decode(bytes);
    str = str.replace(/\x1b\[200~/g, "").replace(/\x1b\[201~/g, "").replace(/\r\n/g, "\n");

    let out = "";
    for (const ch of str) {
      if (ch === "\r" || ch === "\n") {
        out += "\r\n";
        out += this._run(this.line.trim());
        this.line = "";
        out += this._promptStr();
      } else if (ch === "\x7f" || ch === "\b") {
        const chars = [...this.line];
        if (chars.length > 0) {
          chars.pop();
          this.line = chars.join("");
          out += "\r\x1b[2K" + this._promptStr() + this.line;
        }
      } else if (ch === "\x03") {
        this.line = "";
        out += "^C\r\n" + this._promptStr();
      } else if (ch === "\x0c") {
        out += "\x1b[2J\x1b[H" + this._promptStr() + this.line;
      } else if (ch >= " " || ch === "\t") {
        this.line += ch;
        out += ch;
      }
    }
    this._emit(out);
  }

  _run(cmd) {
    if (!cmd) return "";
    const [head, ...rest] = cmd.split(/\s+/);
    switch (head) {
      case "help":
        return [
          "Built-in offline commands:",
          "  lang     — render multilingual Unicode test card (VI, CJK, Emoji, Thai, Arabic)",
          "  colors   — test 24-bit TrueColor gradient & underline styles",
          "  echo ... — echo any Unicode / Telex / CJK text back through Ghostty VT",
          "  setup    — open Host Bridge setup to attach real zsh / bash / PowerShell & SSH",
          "  clear    — clear screen",
          "",
        ].join("\r\n");
      case "setup":
      case "connect":
        this.onOpenSetup?.();
        return "Opened Host Bridge setup.\r\n";
      case "ssh":
        return [
          `\x1b[38;2;210;153;34mOffline mode:\x1b[0m browsers block direct TCP/SSH sockets until \x1b[1mshellzero-host\x1b[0m is attached.`,
          `Attach your real shell (macOS zsh / Ubuntu bash / Windows PowerShell) once:`,
          `  \x1b[38;2;88;209;235m${this.installCmd}\x1b[0m`,
          `Or type \x1b[1msetup\x1b[0m (or click \x1b[1mOffline\x1b[0m in the top bar) to copy the command or connect via WebSocket.`,
          "",
        ].join("\r\n");
      case "clear":
        return "\x1b[2J\x1b[H";
      case "echo":
        return rest.join(" ") + "\r\n";
      case "lang":
        return [
          "┌──────────────────────────────────────────────┐",
          "│ \x1b[1;38;2;88;209;235mShellZero Multilingual Verification Card\x1b[0m     │",
          "├──────────────────────────────────────────────┤",
          "│ Tiếng Việt: Nguyễn Thị Mỹ Phượng — ệ ữ ắ ộ ự │",
          "│ CJK / KR:   中文 / 日本語 / 한국어 OK        │",
          "│ Emoji ZWJ:  👨‍👩‍👧‍👦 🇻🇳 👍🏽 ❤️‍🔥                     │",
          "│ Thai/Indic: กี๋ กึ้ ภาษาไทย · नमस्ते          │",
          "│ Arabic RTL: مرحبا بالعالم 2026 CLI           │",
          "│ Link:       https://keyrook.com              │",
          "└──────────────────────────────────────────────┘",
          "",
        ].join("\r\n");
      case "colors": {
        let bar = "";
        for (let i = 0; i < 36; i++) {
          const r = Math.round(127 + 127 * Math.sin(i * 0.18));
          const g = Math.round(127 + 127 * Math.sin(i * 0.18 + 2.1));
          const b = Math.round(127 + 127 * Math.sin(i * 0.18 + 4.2));
          bar += `\x1b[48;2;${r};${g};${b}m \x1b[0m`;
        }
        return [
          `TrueColor 24-bit: ${bar}`,
          `Underlines: \x1b[4msingle\x1b[0m  \x1b[4:2mdouble\x1b[0m  \x1b[4:3;58:2::248:81:73mcurly-lsp\x1b[0m  \x1b[4:4mdotted\x1b[0m  \x1b[4:5mdashed\x1b[0m`,
          "",
        ].join("\r\n");
      }
      default:
        return [
          `\x1b[38;2;248;81;73moffline:\x1b[0m '${head}' requires your real OS shell.`,
          `Type \x1b[1msetup\x1b[0m to attach shellzero-host (zsh / bash / PowerShell), or \x1b[1mhelp\x1b[0m for offline tests.`,
          "",
        ].join("\r\n");
    }
  }
}
