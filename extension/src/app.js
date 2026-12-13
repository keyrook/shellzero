/**
 * ShellZero Extension Application Controller (Side Panel & Full Tab)
 */

import {
  GhosttyVT,
  MODE_BRACKETED_PASTE,
  MODE_CURSOR_KEYS,
  SCROLL_BOTTOM,
  SCROLL_DELTA,
} from "./ghostty-wasm.js";
import { BrowserIME, IMEState, INPUT_MODE_COMPOSE, INPUT_MODE_RAW } from "./ime.js";
import { THEME_ORDER, THEMES, TerminalRenderer } from "./renderer.js";
import {
  buildInstallCommand,
  buildWSCommand,
  detectBrowser,
  detectOS,
  extractWebSocketURL,
  openTerminalHint,
} from "./setup.js";
import { HostBridge, PlaygroundSession } from "./transport.js";

const $ = (id) => document.getElementById(id);

class ShellZeroApp {
  constructor() {
    this.vt = null;
    this.renderer = null;
    this.imeState = null;
    this.browserIME = null;
    this.bridge = null;
    this.tabs = new Map(); // id -> { id, title, kind, term, playground, pendingSSH }
    this.activeTabId = null;
    this.nextTabSeq = 1;
    this.rafPending = false;
    this.focused = true;
    this.theme = "dark";
    this.fontFamily = "";
    this.fontSize = 13;
    this.lineHeightRatio = 1.15;
    this.osc52Enabled = true;
    this.recentSSH = [];
    this.cols = 80;
    this.rows = 24;
    this.lastSnap = null;
    this.draggingSelection = false;
    this.pendingHostKey = null;
    this.searchMatches = [];
    this.searchActiveIdx = -1;
    this.searchTotal = 0;
    this.searchGlobalIdx = -1;
    this._toastTimer = null;
    this.setupOS = detectOS(navigator.userAgent, navigator.platform);
    this.setupBrowser = detectBrowser(navigator.userAgent);
    this.setupSource = this._detectInstallSource();
    this._autoPollTimer = null;
  }

  _detectInstallSource() {
    try {
      const api = globalThis.chrome || globalThis.browser;
      const manifest = api?.runtime?.getManifest?.();
      // Chrome/Edge/Firefox set update_url when installed from a Store; absent when loaded unpacked.
      return manifest?.update_url ? "release" : "local";
    } catch {
      return "local";
    }
  }

  _installCommand() {
    const api = globalThis.chrome || globalThis.browser;
    return buildInstallCommand({
      os: this.setupOS,
      browser: this.setupBrowser,
      extensionId: api?.runtime?.id || "",
      source: this.setupSource,
    });
  }

  _wsCommand() {
    return buildWSCommand({
      os: this.setupOS,
      source: this.setupSource,
    });
  }

  _syncSetupUI() {
    const cmd = this._installCommand();
    const wsCmd = this._wsCommand();
    $("setup-cmd").textContent = cmd;
    $("host-install-cmd").value = cmd;
    $("ws-run-cmd").value = wsCmd;
    $("setup-os-hint").textContent = openTerminalHint(this.setupOS);
    for (const b of document.querySelectorAll("[data-os]")) {
      b.classList.toggle("active", b.dataset.os === this.setupOS);
    }
    for (const b of document.querySelectorAll("[data-src]")) {
      b.classList.toggle("active", b.dataset.src === this.setupSource);
    }
  }

  _showSetupCard() {
    if (this.bridge.isConnected()) return;
    this._syncSetupUI();
    $("setup-card").hidden = false;
    this._startAutoDetectPoll();
  }

  _hideSetupCard() {
    $("setup-card").hidden = true;
    this._stopAutoDetectPoll();
    this.browserIME?.focus();
  }

  _startAutoDetectPoll() {
    if (this._autoPollTimer) return;
    this._autoPollTimer = setInterval(() => {
      if (this.bridge.isConnected()) {
        this._stopAutoDetectPoll();
        return;
      }
      // Only probe when the setup card is open and bridge is disconnected.
      if (!$("setup-card").hidden && this.bridge.mode === "disconnected") {
        this.bridge.connectNative();
      }
    }, 2000);
  }

  _stopAutoDetectPoll() {
    if (this._autoPollTimer) {
      clearInterval(this._autoPollTimer);
      this._autoPollTimer = null;
    }
  }

  _showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 1400);
  }

  _applyTheme(themeKey) {
    const key = THEMES[themeKey] ? themeKey : "dark";
    this.theme = key;
    const t = THEMES[key];
    document.documentElement.dataset.theme = t.uiScheme || "dark";
    this.renderer?.setTheme(key);
    $("btn-theme").title = `Theme: ${t.name} (click to cycle)`;
  }

  _isModalOpen() {
    return (
      !$("connect-modal").hidden ||
      !$("hostkey-modal").hidden ||
      !$("setup-card").hidden ||
      !$("settings-modal").hidden
    );
  }

  async init() {
    await this._loadSettings();

    const wasmUrl = new URL("../wasm/ghostty-vt.wasm", import.meta.url).href;
    this.vt = await GhosttyVT.load(wasmUrl);

    const canvas = $("terminal-canvas");
    this.renderer = new TerminalRenderer(canvas, {
      fontFamily: this.fontFamily,
      fontSize: this.fontSize,
      lineHeightRatio: this.lineHeightRatio,
      theme: this.theme,
    });
    this._applyTheme(this.theme);
    this._syncSetupUI();
    this._renderRecentSSH();

    this.imeState = new IMEState((s) => this.vt.stringWidth(s));
    this.browserIME = new BrowserIME($("ime-input"), this.imeState, {
      onData: (bytes) => this._sendInputToActive(bytes),
      onPreeditChange: () => this._scheduleRender(),
      onStickyChange: () => this._syncStickyButtons(),
      getAppCursorKeys: () => {
        const tab = this._activeTab();
        return tab ? tab.term.getMode(MODE_CURSOR_KEYS, false) : false;
      },
      getBracketedPaste: () => {
        const tab = this._activeTab();
        return tab ? tab.term.getMode(MODE_BRACKETED_PASTE, false) : false;
      },
      onCopy: () => this._copySelection(),
      onClear: () => this._clearActiveScreen(),
      onZoom: (delta) => this._zoomFont(delta),
      onSearch: () => this._openSearch(),
      onSwitchTab: (idx) => this._switchTabByIndex(idx),
      isModalOpen: () => this._isModalOpen(),
    });

    this.bridge = new HostBridge({
      onStatus: (mode, detail) => this._updateHostBadge(mode, detail),
      onHello: (msg) => this._onHostHello(msg),
      onOpened: (id, kind, label) => this._onRemoteOpened(id, kind, label),
      onOutput: (id, bytes) => this._onRemoteOutput(id, bytes),
      onExit: (id, reason) => this._onRemoteExit(id, reason),
      onError: (id, message) => this._onRemoteError(id, message),
      onHostKeyPrompt: (prompt) => this._showHostKeyModal(prompt),
    });

    this._bindUI();
    this._bindCanvasEvents(canvas);
    this._setupResizeObserver();

    // Open immediately (0ms startup, never blank/frozen). Probe Native Host silently;
    // if not attached after 350ms, present the effortless 10-second setup card with auto-connect.
    this._openPlaygroundTab();
    this.bridge.connectNative();
    setTimeout(() => {
      if (!this.bridge.isConnected()) {
        this._showSetupCard();
      }
    }, 350);
  }

  async _loadSettings() {
    try {
      const api = globalThis.chrome || globalThis.browser;
      if (api?.storage?.local) {
        const saved = await api.storage.local.get([
          "theme",
          "fontFamily",
          "fontSize",
          "lineHeightRatio",
          "osc52Enabled",
          "recentSSH",
          "wsUrl",
        ]);
        if (typeof saved.theme === "string" && THEMES[saved.theme]) this.theme = saved.theme;
        if (typeof saved.fontFamily === "string") this.fontFamily = saved.fontFamily;
        if (typeof saved.fontSize === "number") this.fontSize = saved.fontSize;
        if (typeof saved.lineHeightRatio === "number") this.lineHeightRatio = saved.lineHeightRatio;
        if (typeof saved.osc52Enabled === "boolean") this.osc52Enabled = saved.osc52Enabled;
        if (Array.isArray(saved.recentSSH)) this.recentSSH = saved.recentSSH.slice(0, 8);
        if (typeof saved.wsUrl === "string") $("ws-url").value = saved.wsUrl;
      }
    } catch {
      // storage optional outside extension context
    }
  }

  _rememberSSH(opts) {
    if (!opts.host && !opts.alias) return;
    const entry = {
      alias: opts.alias || "",
      host: opts.host || "",
      port: opts.port || 22,
      user: opts.user || "",
      key_path: opts.key_path || "",
      proxy_jump: opts.proxy_jump || "",
    };
    const key = `${entry.alias}|${entry.user}@${entry.host}:${entry.port}`;
    this.recentSSH = [
      entry,
      ...this.recentSSH.filter((r) => `${r.alias}|${r.user}@${r.host}:${r.port}` !== key),
    ].slice(0, 8);
    this._saveSettings({ recentSSH: this.recentSSH });
    this._renderRecentSSH();
  }

  _renderRecentSSH() {
    const wrap = $("ssh-recent-wrap");
    const list = $("ssh-recent-list");
    list.innerHTML = "";
    if (!this.recentSSH.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const item of this.recentSSH) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "recent-chip";
      btn.textContent = item.alias || `${item.user}@${item.host}${item.port && item.port !== 22 ? ":" + item.port : ""}`;
      btn.title = "1-click SSH connect";
      btn.addEventListener("click", () => {
        this._hideConnectModal();
        this._openSSHTab(item);
      });
      list.appendChild(btn);
    }
  }

  _saveSettings(patch) {
    try {
      const api = globalThis.chrome || globalThis.browser;
      api?.storage?.local?.set(patch);
    } catch {}
  }

  _activeTab() {
    return this.activeTabId ? this.tabs.get(this.activeTabId) || null : null;
  }

  _createTabRecord(kind, title) {
    const id = `t${this.nextTabSeq++}`;
    const term = this.vt.createTerminal(this.cols, this.rows);
    const tab = { id, kind, title, term, playground: null, pendingSSH: null };
    this.tabs.set(id, tab);
    this._activateTab(id);
    this._renderTabBar();
    return tab;
  }

  _openPlaygroundTab() {
    const tab = this._createTabRecord("demo", "Offline");
    tab.playground = new PlaygroundSession(
      (bytes) => {
        tab.term.write(bytes);
        this._syncTitle(tab);
        if (tab.id === this.activeTabId) this._scheduleRender();
      },
      {
        installCmd: this._installCommand(),
        onOpenSetup: () => this._showConnectModal("host"),
      },
    );
    this._scheduleRender();
    this.browserIME.focus();
  }

  _switchTabByIndex(idx) {
    const ids = [...this.tabs.keys()];
    if (idx >= 0 && idx < ids.length) {
      this._activateTab(ids[idx]);
    }
  }

  _openLocalTab(shell = "") {
    if (!this.bridge.isConnected()) {
      this._showConnectModal("host");
      return;
    }
    const tab = this._createTabRecord("local", "Local");
    this.bridge.openLocal(tab.id, this.cols, this.rows, shell);
    this.browserIME.focus();
  }

  _openSSHTab(opts) {
    if (!this.bridge.isConnected()) {
      this._showConnectModal("host");
      return;
    }
    this._rememberSSH(opts);
    const label = opts.alias || `${opts.user || "ssh"}@${opts.host}`;
    const tab = this._createTabRecord("ssh", label);
    tab.pendingSSH = { ...opts };
    tab.term.write(`\x1b[38;2;139;148;158mConnecting to ${label}...\x1b[0m\r\n`);
    this._scheduleRender();
    this.bridge.openSSH(tab.id, { ...opts, cols: this.cols, rows: this.rows });
    this.browserIME.focus();
  }

  _activateTab(id) {
    if (!this.tabs.has(id)) return;
    this.activeTabId = id;
    this.renderer.setSelection(null);
    this.renderer.invalidate();
    const tab = this.tabs.get(id);
    tab.term.resize(this.cols, this.rows, this.renderer.cellW, this.renderer.cellH);
    if (tab.kind === "local" || tab.kind === "ssh") {
      this.bridge.resize(tab.id, this.cols, this.rows);
    }
    this._renderTabBar();
    this._scheduleRender();
    this.browserIME.focus();
  }

  _closeTab(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    if (tab.kind === "local" || tab.kind === "ssh") {
      this.bridge.closeSession(id);
    }
    tab.term.close();
    this.tabs.delete(id);
    if (this.activeTabId === id) {
      const next = this.tabs.keys().next().value || null;
      this.activeTabId = next;
      if (!next) {
        this._openPlaygroundTab();
        return;
      }
    }
    this._renderTabBar();
    this._scheduleRender();
  }

  _sendInputToActive(bytes) {
    const tab = this._activeTab();
    if (!tab || !bytes || bytes.length === 0) return;
    try {
      tab.term.scrollViewport(SCROLL_BOTTOM);
      if (tab.playground) {
        tab.playground.write(bytes);
      } else if (this.bridge.isConnected()) {
        this.bridge.sendInput(tab.id, bytes);
      }
    } catch (err) {
      console.error("ShellZero input error:", err);
    }
  }

  _onHostHello(msg) {
    this._hideSetupCard();
    this._hideConnectModal();
    this._showToast(`Connected (${msg.default_shell || "shellzero-host"})`);

    const select = $("ssh-alias-select");
    select.innerHTML = '<option value="">— Custom host —</option>';
    for (const h of msg.ssh_hosts || []) {
      const opt = document.createElement("option");
      opt.value = h.Alias;
      opt.textContent = `${h.Alias} (${h.User ? h.User + "@" : ""}${h.HostName}:${h.Port || 22})`;
      select.appendChild(opt);
    }
    // Ensure the user lands immediately on a live real OS shell tab upon host connect.
    const hasRealTab = [...this.tabs.values()].some((t) => t.kind === "local" || t.kind === "ssh");
    if (!hasRealTab) {
      if (this.tabs.size === 1) {
        const only = this.tabs.values().next().value;
        if (only && only.kind === "demo" && only.playground && !only.playground.hasInteracted) {
          only.term.close();
          this.tabs.delete(only.id);
          this.activeTabId = null;
        }
      }
      this._openLocalTab();
    }
  }

  _onRemoteOpened(id, kind, label) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.kind = kind;
    tab.title = label || kind;
    this._renderTabBar();
  }

  _onRemoteOutput(id, bytes) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    const onReply = (reply) => {
      if (this.bridge.isConnected()) {
        this.bridge.sendInput(id, reply);
      }
    };
    const onOsc52 = this.osc52Enabled
      ? (text) => {
          navigator.clipboard
            ?.writeText(text)
            .then(() => this._showToast("Copied (OSC 52)"))
            .catch(() => {});
        }
      : null;
    tab.term.write(bytes, onReply, onOsc52);
    this._syncTitle(tab);
    if (id === this.activeTabId) {
      this._scheduleRender();
    }
  }

  _onRemoteExit(id, reason) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.term.write(`\r\n\x1b[38;2;139;148;158m[session ended: ${reason}]\x1b[0m\r\n`);
    if (id === this.activeTabId) this._scheduleRender();
  }

  _onRemoteError(id, message) {
    const tab = id ? this.tabs.get(id) : this._activeTab();
    if (tab) {
      tab.term.write(`\r\n\x1b[38;2;248;81;73m[error: ${message}]\x1b[0m\r\n`);
      if (tab.id === this.activeTabId) this._scheduleRender();
    }
  }

  _syncTitle(tab) {
    const t = tab.term.title();
    if (t && t !== tab.title) {
      tab.title = t;
      this._renderTabBar();
    }
  }

  _updateHostBadge(mode, detail) {
    const badge = $("host-status");
    if (mode === "native" || mode === "ws") {
      badge.textContent = mode === "native" ? "Native" : "WS";
      badge.title = `Connected (${detail})`;
      badge.className = "pill pill-ok";
    } else {
      badge.textContent = "Setup Host";
      badge.title = detail || "Click for 10-second Real Terminal & SSH setup";
      badge.className = "pill pill-warn";
    }
  }

  _renderTabBar() {
    const list = $("tab-list");
    list.innerHTML = "";
    for (const tab of this.tabs.values()) {
      const btn = document.createElement("div");
      btn.className = `tab-item${tab.id === this.activeTabId ? " active" : ""}`;
      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = tab.title;
      const close = document.createElement("button");
      close.className = "tab-close";
      close.type = "button";
      close.textContent = "×";
      close.title = "Close tab";
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        this._closeTab(tab.id);
      });
      btn.addEventListener("click", () => this._activateTab(tab.id));
      btn.append(label, close);
      list.appendChild(btn);
    }
  }

  _scheduleRender() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this._renderNow();
    });
  }

  _renderNow() {
    const tab = this._activeTab();
    if (!tab) return;
    try {
      const snap = tab.term.snapshot();
      const sb = tab.term.scrollbar();
      this.lastSnap = snap;
      if (!$("search-bar").hidden) {
        this._refreshSearchMatches(snap, false);
      }
      const preedit = this.imeState.preedit();
      this.renderer.render(snap, preedit, this.focused, sb);
      $("btn-scroll-bottom").hidden = sb.atBottom;
      if (snap.cursor) {
        const pos = this.renderer.cursorPixelPosition(snap.cursor);
        this.browserIME.positionAt(pos.x, pos.y, pos.lineHeight);
      }
    } catch (err) {
      console.error("ShellZero render error:", err);
    }
  }

  _openSearch() {
    const bar = $("search-bar");
    bar.hidden = false;
    const inp = $("search-input");
    inp.focus();
    inp.select();
    this._runFullSearch();
  }

  _closeSearch() {
    $("search-bar").hidden = true;
    const tab = this._activeTab();
    tab?.term.searchClear();
    this.searchMatches = [];
    this.searchActiveIdx = -1;
    this.searchTotal = 0;
    this.searchGlobalIdx = -1;
    this.renderer.setSearchHighlights([], -1);
    this._scheduleRender();
    this.browserIME.focus();
  }

  _runFullSearch() {
    const tab = this._activeTab();
    const q = $("search-input").value;
    if (!tab || !q) {
      tab?.term.searchClear();
      this.searchTotal = 0;
      this.searchGlobalIdx = -1;
      this.searchMatches = [];
      this.searchActiveIdx = -1;
      $("search-count").textContent = "0/0";
      this.renderer.setSearchHighlights([], -1);
      this._scheduleRender();
      return;
    }
    const stats = tab.term.searchStart(q);
    this.searchTotal = stats.total;
    this.searchGlobalIdx = stats.selectedIndex;
    this.renderer.invalidate();
    this._renderNow();
  }

  _refreshSearchMatches(snap, resetIdx) {
    const q = $("search-input").value;
    this.searchMatches = this.renderer.findMatchesInSnapshot(snap, q);
    if (this.searchMatches.length === 0) {
      this.searchActiveIdx = -1;
    } else if (resetIdx || this.searchActiveIdx < 0 || this.searchActiveIdx >= this.searchMatches.length) {
      this.searchActiveIdx = 0;
    }
    const total = Math.max(this.searchTotal, this.searchMatches.length);
    const displayIdx =
      this.searchTotal > 0 && this.searchGlobalIdx >= 0
        ? this.searchGlobalIdx + 1
        : this.searchActiveIdx >= 0
          ? this.searchActiveIdx + 1
          : 0;
    $("search-count").textContent = total === 0 ? "0/0" : `${displayIdx}/${total}`;
    this.renderer.setSearchHighlights(this.searchMatches, this.searchActiveIdx);
  }

  _stepSearch(delta) {
    const tab = this._activeTab();
    if (!tab) return;
    if (this.searchTotal > 0) {
      const stats = delta > 0 ? tab.term.searchNext() : tab.term.searchPrev();
      this.searchTotal = stats.total;
      this.searchGlobalIdx = stats.selectedIndex;
      this.renderer.invalidate();
      this._renderNow();
      return;
    }
    if (this.searchMatches.length === 0) return;
    this.searchActiveIdx = (this.searchActiveIdx + delta + this.searchMatches.length) % this.searchMatches.length;
    $("search-count").textContent = `${this.searchActiveIdx + 1}/${this.searchMatches.length}`;
    this.renderer.setSearchHighlights(this.searchMatches, this.searchActiveIdx);
    this._scheduleRender();
  }

  _setupResizeObserver() {
    const wrap = $("terminal-wrap");
    const fit = () => {
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const { cols, rows, cellW, cellH } = this.renderer.fitToContainer(rect.width, rect.height);
      const changed = cols !== this.cols || rows !== this.rows;
      this.cols = cols;
      this.rows = rows;
      if (changed) {
        for (const tab of this.tabs.values()) {
          tab.term.resize(cols, rows, cellW, cellH);
          if (tab.kind === "local" || tab.kind === "ssh") {
            this.bridge.resize(tab.id, cols, rows);
          }
        }
      }
      this._scheduleRender();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    fit();
  }

  _clearActiveScreen() {
    const tab = this._activeTab();
    if (!tab) return;
    tab.term.write("\x1b[2J\x1b[3J\x1b[H");
    this._sendInputToActive(new Uint8Array([0x0c])); // Ctrl+L to redraw prompt
    this._scheduleRender();
  }

  _zoomFont(delta) {
    this.fontSize = delta === 0 ? 13 : Math.max(9, Math.min(26, this.fontSize + delta));
    this.renderer.setFontSize(this.fontSize);
    this._saveSettings({ fontSize: this.fontSize });
    const rect = $("terminal-wrap").getBoundingClientRect();
    const { cols, rows, cellW, cellH } = this.renderer.fitToContainer(rect.width, rect.height);
    this.cols = cols;
    this.rows = rows;
    for (const tab of this.tabs.values()) {
      tab.term.resize(cols, rows, cellW, cellH);
      if (tab.kind === "local" || tab.kind === "ssh") this.bridge.resize(tab.id, cols, rows);
    }
    this._scheduleRender();
    this.browserIME.focus();
  }

  _sendMouseSGR(btn, col, row, pressed) {
    const suffix = pressed ? "M" : "m";
    const seq = `\x1b[<${btn};${col + 1};${row + 1}${suffix}`;
    this._sendInputToActive(new TextEncoder().encode(seq));
  }

  _copySelection() {
    const text = this.renderer.extractSelectedText(this.lastSnap);
    if (!text) return false;
    navigator.clipboard?.writeText(text).then(() => this._showToast("Copied")).catch(() => {});
    return true;
  }

  _openURL(url) {
    const api = globalThis.chrome || globalThis.browser;
    if (api?.tabs?.create) {
      api.tabs.create({ url });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  _bindCanvasEvents(canvas) {
    const wrap = $("terminal-wrap");

    // preventDefault() on mousedown is critical: otherwise Chrome immediately
    // blurs #ime-input back to document.body after our focus() call!
    wrap.addEventListener("mousedown", (e) => {
      if (e.target !== canvas && e.target !== wrap) return;
      if (e.button !== 0) return;
      e.preventDefault();
      this.browserIME.focus();
      const rect = canvas.getBoundingClientRect();
      const pos = this.renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, this.cols, this.rows);

      // Cmd+Click (macOS) or Ctrl+Click (Linux/Windows) opens URLs under the pointer.
      if (e.metaKey || e.ctrlKey) {
        const url = this.renderer.urlAtCell(this.lastSnap, pos.col, pos.row);
        if (url) {
          this._openURL(url);
          return;
        }
      }

      const tab = this._activeTab();
      if (tab && !e.shiftKey && tab.term.isMouseTracking()) {
        this._sendMouseSGR(0, pos.col, pos.row, true);
        return;
      }

      // Double-click selects word/path/Vietnamese token; triple-click selects full line.
      if (e.detail === 2) {
        const bounds = this.renderer.wordBoundsAt(this.lastSnap, pos.col, pos.row);
        if (bounds) {
          this.renderer.setSelection({
            startCol: bounds.startCol,
            startRow: pos.row,
            endCol: bounds.endCol,
            endRow: pos.row,
          });
          this._scheduleRender();
        }
        return;
      }
      if (e.detail >= 3) {
        const bounds = this.renderer.lineBoundsAt(this.lastSnap, pos.row);
        if (bounds) {
          this.renderer.setSelection({
            startCol: bounds.startCol,
            startRow: pos.row,
            endCol: bounds.endCol,
            endRow: pos.row,
          });
          this._scheduleRender();
        }
        return;
      }

      this.draggingSelection = true;
      this.renderer.setSelection({
        startCol: pos.col,
        startRow: pos.row,
        endCol: pos.col,
        endRow: pos.row,
      });
      this._scheduleRender();
    });

    wrap.addEventListener("mousemove", (e) => {
      if (this.draggingSelection) return;
      if (e.metaKey || e.ctrlKey) {
        const rect = canvas.getBoundingClientRect();
        const pos = this.renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, this.cols, this.rows);
        wrap.classList.toggle("link-hover", Boolean(this.renderer.urlAtCell(this.lastSnap, pos.col, pos.row)));
      } else if (wrap.classList.contains("link-hover")) {
        wrap.classList.remove("link-hover");
      }
    });

    // Right-click inside terminal: copy selection if active, otherwise paste clipboard
    // (standard desktop terminal / PowerShell ergonomics).
    wrap.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      this.browserIME.focus();
      if (this._copySelection()) {
        this.renderer.setSelection(null);
        this._scheduleRender();
      } else {
        this.browserIME.pasteFromClipboard();
      }
    });

    wrap.addEventListener("click", () => {
      this.browserIME.focus();
    });

    window.addEventListener("focus", () => {
      if (!this._isModalOpen()) {
        this.browserIME.focus();
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!this.draggingSelection) return;
      const rect = canvas.getBoundingClientRect();
      const pos = this.renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, this.cols, this.rows);
      const sel = this.renderer.selection;
      if (sel) {
        sel.endCol = pos.col;
        sel.endRow = pos.row;
        this._scheduleRender();
      }
    });

    window.addEventListener("mouseup", (e) => {
      const tab = this._activeTab();
      if (tab && !this.draggingSelection && !e.shiftKey && e.button === 0 && tab.term.isMouseTracking()) {
        const rect = canvas.getBoundingClientRect();
        const pos = this.renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, this.cols, this.rows);
        this._sendMouseSGR(0, pos.col, pos.row, false);
        return;
      }
      if (!this.draggingSelection) return;
      this.draggingSelection = false;
      const sel = this.renderer.selection;
      if (sel && sel.startCol === sel.endCol && sel.startRow === sel.endRow) {
        this.renderer.setSelection(null);
        this._scheduleRender();
      }
      this.browserIME.focus();
    });

    wrap.addEventListener(
      "wheel",
      (e) => {
        const tab = this._activeTab();
        if (!tab) return;
        e.preventDefault();
        if (!e.shiftKey && tab.term.isMouseTracking()) {
          const rect = canvas.getBoundingClientRect();
          const pos = this.renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, this.cols, this.rows);
          this._sendMouseSGR(e.deltaY > 0 ? 65 : 64, pos.col, pos.row, true);
          return;
        }
        const delta = e.deltaY > 0 ? 3 : -3;
        tab.term.scrollViewport(SCROLL_DELTA, delta);
        this._scheduleRender();
      },
      { passive: false },
    );

    $("ime-input").addEventListener("focus", () => {
      this.focused = true;
      this._scheduleRender();
    });
    $("ime-input").addEventListener("blur", () => {
      this.focused = false;
      this._scheduleRender();
    });
  }

  _syncStickyButtons() {
    $("key-ctrl").classList.toggle("active", this.imeState.stickyCtrl);
    $("key-alt").classList.toggle("active", this.imeState.stickyAlt);
  }

  _showConnectModal(pane = "local") {
    $("connect-modal").hidden = false;
    $("ws-error").textContent = "";
    for (const btn of document.querySelectorAll(".modal-tab")) {
      btn.classList.toggle("active", btn.dataset.pane === pane);
    }
    for (const el of document.querySelectorAll(".modal-pane")) {
      el.hidden = el.id !== `pane-${pane}`;
    }
    if (pane === "host") {
      setTimeout(() => $("ws-url").focus(), 0);
    } else if (pane === "ssh") {
      setTimeout(() => $("ssh-host").focus(), 0);
    }
  }

  _hideConnectModal() {
    $("connect-modal").hidden = true;
    this.browserIME.focus();
  }

  _showHostKeyModal(prompt) {
    this.pendingHostKey = prompt;
    $("hk-host").textContent = prompt.host;
    $("hk-type").textContent = prompt.key_type;
    $("hk-fp").textContent = prompt.fingerprint;
    $("hostkey-modal").hidden = false;
  }

  _bindUI() {
    // "+" opens a new real local shell tab immediately when host is connected (just like desktop Terminal).
    $("btn-new").addEventListener("click", () => {
      if (this.bridge.isConnected()) {
        this._openLocalTab();
      } else {
        this._showSetupCard();
      }
    });
    $("btn-ssh").addEventListener("click", () => {
      if (this.bridge.isConnected()) {
        this._showConnectModal("ssh");
      } else {
        this._showSetupCard();
      }
    });
    $("host-status").addEventListener("click", () => {
      if (this.bridge.isConnected()) {
        this._showConnectModal("host");
      } else {
        this._showSetupCard();
      }
    });
    $("btn-modal-close").addEventListener("click", () => this._hideConnectModal());

    // 10-Second Setup Overlay Controls
    for (const b of document.querySelectorAll("[data-os]")) {
      b.addEventListener("click", () => {
        this.setupOS = b.dataset.os;
        this._syncSetupUI();
      });
    }
    for (const b of document.querySelectorAll("[data-src]")) {
      b.addEventListener("click", () => {
        this.setupSource = b.dataset.src;
        this._syncSetupUI();
      });
    }
    $("btn-setup-copy").addEventListener("click", () => {
      const cmd = this._installCommand();
      navigator.clipboard
        ?.writeText(cmd)
        .then(() => {
          $("btn-setup-copy").textContent = "✓ Copied! Paste in Terminal & press Enter";
          this._showToast("Setup command copied");
          this._startAutoDetectPoll();
          setTimeout(() => {
            $("btn-setup-copy").textContent = "Copy Setup Command";
          }, 2600);
        })
        .catch(() => this._showToast("Select & copy command above"));
    });
    $("btn-setup-check").addEventListener("click", () => {
      $("setup-wait-text").textContent = "Checking shellzero-host…";
      this.bridge.connectNative();
      setTimeout(() => {
        if (!this.bridge.isConnected()) {
          $("setup-wait-text").textContent = "Not detected yet — run the command above, then wait 2s…";
        }
      }, 600);
    });
    $("btn-setup-ws").addEventListener("click", () => {
      this._hideSetupCard();
      this._showConnectModal("host");
    });
    $("btn-setup-offline").addEventListener("click", () => this._hideSetupCard());
    $("btn-setup-dismiss").addEventListener("click", () => this._hideSetupCard());
    $("btn-open-wizard").addEventListener("click", () => {
      this._hideConnectModal();
      this._showSetupCard();
    });

    for (const btn of document.querySelectorAll(".modal-tab")) {
      btn.addEventListener("click", () => this._showConnectModal(btn.dataset.pane));
    }

    $("btn-open-local").addEventListener("click", () => {
      const shell = $("local-shell").value.trim();
      this._hideConnectModal();
      this._openLocalTab(shell);
    });

    $("btn-open-demo").addEventListener("click", () => {
      this._hideConnectModal();
      this._openPlaygroundTab();
    });

    $("ssh-alias-select").addEventListener("change", (e) => {
      const alias = e.target.value;
      const found = this.bridge.sshHosts.find((h) => h.Alias === alias);
      if (found) {
        $("ssh-host").value = found.HostName || "";
        $("ssh-port").value = String(found.Port || 22);
        $("ssh-user").value = found.User || "";
        $("ssh-key").value = (found.IdentityFiles && found.IdentityFiles[0]) || "";
        $("ssh-jump").value = found.ProxyJump || "";
      }
    });

    $("ssh-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const opts = {
        alias: $("ssh-alias-select").value,
        host: $("ssh-host").value.trim(),
        port: parseInt($("ssh-port").value, 10) || 22,
        user: $("ssh-user").value.trim(),
        key_path: $("ssh-key").value.trim(),
        proxy_jump: $("ssh-jump").value.trim(),
        password: $("ssh-pass").value,
      };
      $("ssh-pass").value = "";
      this._hideConnectModal();
      this._openSSHTab(opts);
    });

    $("btn-copy-install").addEventListener("click", () => {
      const cmd = $("host-install-cmd").value;
      navigator.clipboard?.writeText(cmd).then(() => this._showToast("Install command copied")).catch(() => {});
    });

    $("btn-copy-ws-cmd").addEventListener("click", () => {
      const cmd = $("ws-run-cmd").value;
      navigator.clipboard?.writeText(cmd).then(() => this._showToast("Host command copied")).catch(() => {});
    });

    $("btn-ws-paste-connect").addEventListener("click", async () => {
      $("ws-error").textContent = "";
      try {
        const clip = await navigator.clipboard.readText();
        const url = extractWebSocketURL(clip);
        if (!url) {
          $("ws-error").textContent = "Clipboard does not contain a ws:// or wss:// URL.";
          return;
        }
        $("ws-url").value = url;
        this._saveSettings({ wsUrl: url });
        await this.bridge.connectWebSocket(url);
        this._hideConnectModal();
        this._openLocalTab();
      } catch (err) {
        $("ws-error").textContent = String(err.message || err);
      }
    });

    $("btn-connect-native").addEventListener("click", () => {
      this.bridge.connectNative();
      this._hideConnectModal();
    });

    // Scroll to bottom floating pill
    $("btn-scroll-bottom").addEventListener("click", () => {
      const tab = this._activeTab();
      if (tab) {
        tab.term.scrollViewport(SCROLL_BOTTOM);
        this._scheduleRender();
      }
      this.browserIME.focus();
    });

    // In-terminal search controls
    $("btn-search").addEventListener("click", () => this._openSearch());
    $("btn-search-close").addEventListener("click", () => this._closeSearch());
    $("btn-search-prev").addEventListener("click", () => this._stepSearch(-1));
    $("btn-search-next").addEventListener("click", () => this._stepSearch(1));
    $("search-input").addEventListener("input", () => {
      this._runFullSearch();
    });
    $("search-input").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeSearch();
      } else if (e.key === "Enter") {
        e.preventDefault();
        this._stepSearch(e.shiftKey ? -1 : 1);
      }
    });

    $("ws-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = $("ws-url").value.trim();
      if (!url) return;
      this._saveSettings({ wsUrl: url });
      try {
        await this.bridge.connectWebSocket(url);
        this._hideConnectModal();
        this._openLocalTab();
      } catch (err) {
        $("ws-error").textContent = String(err.message || err);
      }
    });

    $("btn-hk-cancel").addEventListener("click", () => {
      $("hostkey-modal").hidden = true;
      this.pendingHostKey = null;
      this.browserIME.focus();
    });

    $("btn-hk-trust").addEventListener("click", () => {
      const prompt = this.pendingHostKey;
      const saveKey = $("hk-save").checked;
      $("hostkey-modal").hidden = true;
      this.pendingHostKey = null;
      if (!prompt) return;
      const tab = this.tabs.get(prompt.id);
      if (tab?.pendingSSH) {
        this.bridge.openSSH(tab.id, {
          ...tab.pendingSSH,
          trust_fingerprint: prompt.fingerprint,
          save_host_key: saveKey,
          cols: this.cols,
          rows: this.rows,
        });
      }
      this.browserIME.focus();
    });

    // Settings Modal
    const syncSettingsModal = () => {
      $("set-theme").value = this.theme;
      $("set-font-family").value = this.fontFamily;
      $("set-font-size").value = String(this.fontSize);
      $("set-line-height").value = String(this.lineHeightRatio);
      $("set-osc52").checked = this.osc52Enabled;
    };
    const applySettingsLive = () => {
      this.fontFamily = $("set-font-family").value.trim();
      this.fontSize = Math.max(9, Math.min(26, parseInt($("set-font-size").value, 10) || 13));
      this.lineHeightRatio = Math.max(1.0, Math.min(1.5, parseFloat($("set-line-height").value) || 1.15));
      this.osc52Enabled = $("set-osc52").checked;
      this._applyTheme($("set-theme").value);
      this.renderer.setFontOptions({
        family: this.fontFamily,
        size: this.fontSize,
        lineHeightRatio: this.lineHeightRatio,
      });
      this._saveSettings({
        theme: this.theme,
        fontFamily: this.fontFamily,
        fontSize: this.fontSize,
        lineHeightRatio: this.lineHeightRatio,
        osc52Enabled: this.osc52Enabled,
      });
      const rect = $("terminal-wrap").getBoundingClientRect();
      const { cols, rows, cellW, cellH } = this.renderer.fitToContainer(rect.width, rect.height);
      this.cols = cols;
      this.rows = rows;
      for (const tab of this.tabs.values()) {
        tab.term.resize(cols, rows, cellW, cellH);
        if (tab.kind === "local" || tab.kind === "ssh") this.bridge.resize(tab.id, cols, rows);
      }
      this._scheduleRender();
    };
    $("btn-settings").addEventListener("click", () => {
      syncSettingsModal();
      $("settings-modal").hidden = false;
    });
    const closeSettings = () => {
      $("settings-modal").hidden = true;
      this.browserIME.focus();
    };
    $("btn-settings-close").addEventListener("click", closeSettings);
    $("btn-settings-done").addEventListener("click", closeSettings);
    for (const id of ["set-theme", "set-font-family", "set-font-size", "set-line-height", "set-osc52"]) {
      $(id).addEventListener("change", applySettingsLive);
    }
    $("btn-settings-reset").addEventListener("click", () => {
      this.theme = "dark";
      this.fontFamily = "";
      this.fontSize = 13;
      this.lineHeightRatio = 1.15;
      this.osc52Enabled = true;
      syncSettingsModal();
      applySettingsLive();
      this._showToast("Settings reset");
    });

    // IME Compose <-> Raw toggle
    $("btn-ime-mode").addEventListener("click", () => {
      const next = this.imeState.mode === INPUT_MODE_COMPOSE ? INPUT_MODE_RAW : INPUT_MODE_COMPOSE;
      const flushed = this.imeState.setMode(next);
      if (flushed) this._sendInputToActive(flushed);
      $("btn-ime-mode").textContent = next === INPUT_MODE_COMPOSE ? "IME" : "RAW";
      $("btn-ime-mode").classList.toggle("pill-warn", next === INPUT_MODE_RAW);
      this.browserIME.focus();
    });

    // Font size controls
    $("btn-font-dec").addEventListener("click", () => this._zoomFont(-1));
    $("btn-font-inc").addEventListener("click", () => this._zoomFont(1));

    // Theme cycle (5 open themes)
    $("btn-theme").addEventListener("click", () => {
      const idx = THEME_ORDER.indexOf(this.theme);
      const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
      this._applyTheme(next);
      this._saveSettings({ theme: next });
      this._showToast(THEMES[next].name);
      this._scheduleRender();
      this.browserIME.focus();
    });

    // Quick-keys bar toggle
    $("btn-keys").addEventListener("click", () => {
      const bar = $("quick-keys");
      bar.hidden = !bar.hidden;
      this.browserIME.focus();
    });

    // Pop out Side Panel into full browser tab
    $("btn-popout").addEventListener("click", () => {
      const api = globalThis.chrome || globalThis.browser;
      if (api?.tabs?.create) {
        api.tabs.create({ url: api.runtime.getURL("terminal.html") });
      } else {
        window.open(window.location.href, "_blank");
      }
    });

    // Quick-keys actions
    const seqMap = {
      esc: "\x1b",
      tab: "\t",
      up: "\x1b[A",
      down: "\x1b[B",
      left: "\x1b[D",
      right: "\x1b[C",
      pipe: "|",
      slash: "/",
      tilde: "~",
      dash: "-",
    };
    for (const btn of document.querySelectorAll("[data-key]")) {
      btn.addEventListener("click", () => {
        const k = btn.dataset.key;
        if (k === "ctrl") {
          this.imeState.stickyCtrl = !this.imeState.stickyCtrl;
          this._syncStickyButtons();
        } else if (k === "alt") {
          this.imeState.stickyAlt = !this.imeState.stickyAlt;
          this._syncStickyButtons();
        } else if (seqMap[k]) {
          this._sendInputToActive(new TextEncoder().encode(seqMap[k]));
        }
        this.browserIME.focus();
      });
    }
  }
}

new ShellZeroApp().init().catch((err) => {
  document.body.innerHTML = `<pre style="color:#f85149;padding:12px;">ShellZero failed to start:\n${String(err)}</pre>`;
});
