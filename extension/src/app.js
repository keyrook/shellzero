/**
 * ShellZero Extension Application Controller (Side Panel & Full Tab)
 *
 * Features:
 *   - Multi-tab & Split Panes (Cmd+D right / Cmd+Shift+D down / toolbar toggle)
 *   - Enter-to-reconnect right in place when an SSH or Local session ends
 *   - Drag & drop files or text into the active terminal (shell-quoted NFC)
 *   - Full scrollback search (ghostty_search_*), double/triple-click selection,
 *     Cmd+Click URLs, OSC 52 remote clipboard, 5 themes, custom Nerd Font settings
 *   - 10-second auto-connecting host setup overlay & 1-click WebSocket Paste & Connect
 */

import {
  GhosttyVT,
  MODE_BRACKETED_PASTE,
  MODE_CURSOR_KEYS,
  SCROLL_BOTTOM,
  SCROLL_DELTA,
} from "./ghostty-wasm.js";
import {
  SUPPORTED_LOCALES,
  applyI18nToDocument,
  isSupportedLocale,
  loadLocale,
  t,
} from "./i18n.js";
import { BrowserIME, IMEState, INPUT_MODE_COMPOSE, INPUT_MODE_RAW } from "./ime.js";
import {
  ACCENT_PRESETS,
  THEME_ORDER,
  THEMES,
  TerminalRenderer,
  contrastTextForHex,
  hexToRgba,
} from "./renderer.js";
import {
  buildInstallCommand,
  buildWSCommand,
  detectBrowser,
  detectOS,
  extractWebSocketURL,
  shellQuoteArg,
} from "./setup.js";
import { HostBridge, PlaygroundSession, base64ToBytes } from "./transport.js";
import {
  SFTP_MAX_TRANSFER_BYTES,
  SFTP_UPLOAD_CHUNK_BYTES,
  formatBindEndpoint,
  formatBytes,
  formatTunnelSummary,
  formatUnixTime,
  joinRemotePath,
  matchesSSHQuery,
  parentRemotePath,
  validateTunnelInput,
} from "./ssh-tools.js";

let activeDoc = document;
const $ = (id) => activeDoc.getElementById(id) || document.getElementById(id);
const $$ = (sel) => activeDoc.querySelectorAll(sel);

const PANEL_PRESETS = {
  compact: { w: 560, h: 360 },
  comfort: { w: 680, h: 440 },
  wide: { w: 860, h: 540 },
};

const STARTER_SNIPPETS = [
  { id: "s_git_status", name: "Git Status", command: "git status -sb", autoRun: true },
  { id: "s_sys_info", name: "Disk & Memory", command: "df -h && (free -h 2>/dev/null || vm_stat | head -n 6)", autoRun: true },
  { id: "s_docker_ps", name: "Docker Containers", command: 'docker ps --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"', autoRun: true },
  { id: "s_tail_log", name: "Tail Log File", command: "tail -f ", autoRun: false },
];

const PIN_TAG_COLORS = ["#3fb950", "#58d1eb", "#fabd2f", "#f85149", "#cba6f7"];

const DEFAULT_SETTINGS = {
  language: "auto",
  theme: "keyrook-night",
  accentColor: "",
  fontFamily: "",
  fontSize: 13,
  lineHeightRatio: 1.15,
  padding: 10,
  cursorStyle: "block",
  cursorBlink: true,
  copyOnSelect: false,
  osc52Enabled: true,
  defaultInputMode: INPUT_MODE_COMPOSE,
  bubbleOpacity: 96,
  bubbleBlur: 12,
  bubbleOrbSize: 54,
  bubblePanelPreset: "comfort",
  showQuickKeys: false,
};

function normalizeHexColor(val) {
  if (typeof val !== "string") return "";
  const s = val.trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : "";
}

class ShellZeroApp {
  constructor() {
    this.vt = null;
    this.renderers = [null, null]; // [pane-0 renderer, pane-1 renderer]
    this.canvases = [null, null];
    this.paneEls = [null, null];
    this.imeState = null;
    this.browserIME = null;
    this.bridge = null;

    this.tabs = new Map(); // tabId -> { id, title, splitDir, activePaneIdx, panes: [pane0, pane1?] }
    this.panesBySession = new Map(); // sessionId -> { tab, pane }
    this.activeTabId = null;
    this.nextTabSeq = 1;
    this.nextSessionSeq = 1;

    this.activeWin = window;
    this.pipWin = null;
    this.pipChromeWinId = null;
    this.pipCollapsed = false;
    this._preCollapseBounds = null;
    this._pipEnteredAt = 0;
    this._pendingWinBounds = null;
    this._winUpdateInFlight = false;
    this._remoteResizeTimers = new Map();
    this.isSidePanel = false;
    this.pipWidth = 560;
    this.pipHeight = 360;
    this.pipLeft = null;
    this.pipTop = null;
    this._pipResizeTimer = null;
    this._resizeObserver = null;
    this._onWinMouseMove = null;
    this._onWinMouseUp = null;
    this._onWinFocus = null;
    this._onWinResize = null;

    const params = new URLSearchParams(window.location.search);
    this.autoFloatMode = params.get("float") === "1";
    this.isBubble = params.get("view") === "bubble";
    this.bubbleNonce = params.get("nonce") || "";
    this.bubbleEnabled = false;
    this.hasBubblePermission = false;
    const rt = parseInt(params.get("returnTab") || "", 10);
    this.returnTabId = Number.isFinite(rt) && rt > 0 ? rt : null;
    this.pendingFloatSSH = null;

    this.rafPending = false;
    this.focused = true;
    this.language = DEFAULT_SETTINGS.language;
    this._lastHostMode = "disconnected";
    this._lastHostDetail = "";
    this.theme = DEFAULT_SETTINGS.theme;
    this.accentColor = DEFAULT_SETTINGS.accentColor;
    this.fontFamily = DEFAULT_SETTINGS.fontFamily;
    this.fontSize = DEFAULT_SETTINGS.fontSize;
    this.lineHeightRatio = DEFAULT_SETTINGS.lineHeightRatio;
    this.padding = DEFAULT_SETTINGS.padding;
    this.cursorStyle = DEFAULT_SETTINGS.cursorStyle;
    this.cursorBlink = DEFAULT_SETTINGS.cursorBlink;
    this._cursorBlinkOn = true;
    this._blinkTimer = null;
    this.copyOnSelect = DEFAULT_SETTINGS.copyOnSelect;
    this.osc52Enabled = DEFAULT_SETTINGS.osc52Enabled;
    this.defaultInputMode = DEFAULT_SETTINGS.defaultInputMode;
    this.bubbleOpacity = DEFAULT_SETTINGS.bubbleOpacity;
    this.bubbleBlur = DEFAULT_SETTINGS.bubbleBlur;
    this.bubbleOrbSize = DEFAULT_SETTINGS.bubbleOrbSize;
    this.bubblePanelPreset = DEFAULT_SETTINGS.bubblePanelPreset;
    this.bubblePanelW = PANEL_PRESETS.comfort.w;
    this.bubblePanelH = PANEL_PRESETS.comfort.h;
    this.showQuickKeys = DEFAULT_SETTINGS.showQuickKeys;
    this._syncSettingsModalFn = null;
    this.recentSSH = [];
    this.pinnedSSH = [];
    this.sshPinColor = PIN_TAG_COLORS[0];
    this.snippets = [];
    this.snippetsInitialized = false;
    this._editingSnippetId = null;

    this.draggingPaneIdx = -1;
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

    // v0.2.0 SSH Tools state (SFTP, Port Forwarding, Known Hosts, Reconnect)
    this._clientUid =
      typeof crypto?.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
    this._reqSeq = 1;
    this.sshSearchQuery = "";
    this.reconnectDismissedFor = new Set();
    this.sessionTunnels = new Map(); // sessionId -> TunnelStatus[]
    this.sftp = {
      sessionId: "",
      path: "/",
      entries: [],
      showHidden: false,
      loading: false,
      listReqId: "",
      previewReqId: "",
      previewPath: "",
      previewText: "",
      inlineMode: null, // null | "mkdir" | "rename"
      inlineTarget: "",
      armedDeletePath: "",
      armedDeleteTimer: null,
      activeDownload: null, // { reqId, path, name, chunks: Uint8Array[], total, received }
      activeUpload: null, // { reqId, file, path, nextSeq, offset, total, ready }
      uploadQueue: [],
    };
    this.tunnelsModal = {
      sessionId: "",
      kind: "local",
      pollTimer: null,
    };
    this.khState = {
      entries: [],
      listReqId: "",
      removeReqId: "",
      armedKey: "",
      armedTimer: null,
    };
  }

  _nextReqId(prefix = "r") {
    return `${prefix}${this._clientUid}-${this._reqSeq++}`;
  }

  _clipboard() {
    return this.activeWin?.navigator?.clipboard || navigator.clipboard;
  }

  _detectInstallSource() {
    try {
      const api = globalThis.chrome || globalThis.browser;
      const manifest = api?.runtime?.getManifest?.();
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

  _populateLanguageSelect() {
    const sel = $("set-language");
    if (!sel) return;
    sel.innerHTML = "";
    for (const item of SUPPORTED_LOCALES) {
      const opt = activeDoc.createElement("option");
      opt.value = item.code;
      opt.textContent = item.code === "auto" ? t("lang_auto") : item.label;
      sel.appendChild(opt);
    }
    sel.value = this.language;
  }

  async _applyLanguage(pref = "auto") {
    const valid = pref === "auto" || isSupportedLocale(pref) ? pref : "auto";
    this.language = valid;
    await loadLocale(valid);
    applyI18nToDocument(document);
    if (this.pipWin && !this.pipWin.closed) {
      applyI18nToDocument(this.pipWin.document);
    }
    this._populateLanguageSelect();
    this._syncSetupUI();
    this._syncBubbleMenuUI();
    this._applyQuickKeys(this.showQuickKeys);
    this._updateHostBadge(this._lastHostMode, this._lastHostDetail);
    const customOpt = $("ssh-alias-select")?.querySelector('option[value=""]');
    if (customOpt) customOpt.textContent = t("ssh_custom_host");
    const btnFloat = $("btn-float");
    if (btnFloat) {
      btnFloat.title = this.pipWin && !this.pipWin.closed ? t("tip_dock") : t("tip_float");
    }
    const blurVal = $("val-blur");
    if (blurVal) {
      blurVal.textContent = this.bubbleBlur === 0 ? t("state_off") : `${this.bubbleBlur} px`;
    }
    if (this.tabs.size > 0) this._renderTabBar();
    this._renderPinnedSSH();
    this._renderRecentSSH();
    this._renderSnippets();
    this._syncReconnectBanner();
    this._syncTunnelKindUI();
    if (!$("sftp-modal")?.hidden) this._renderSFTPList();
    if (!$("tunnels-modal")?.hidden) this._renderTunnelsList();
    if (!$("known-hosts-modal")?.hidden) this._renderKnownHostsList();
    if (!$("settings-modal")?.hidden && this._syncSettingsModalFn) {
      this._syncSettingsModalFn();
    }
  }

  _syncSetupUI() {
    const cmd = this._installCommand();
    const wsCmd = this._wsCommand();
    $("setup-cmd").textContent = cmd;
    $("host-install-cmd").value = cmd;
    $("ws-run-cmd").value = wsCmd;
    $("setup-os-hint").textContent = t(`setup_hint_${this.setupOS}`);
    for (const b of $$("[data-os]")) {
      b.classList.toggle("active", b.dataset.os === this.setupOS);
    }
    for (const b of $$("[data-src]")) {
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

  _applyThemeVarsToDoc(doc) {
    if (!doc?.documentElement) return;
    const t = THEMES[this.theme] || THEMES.dark;
    const ui = t.ui || THEMES.dark.ui;
    const scheme = t.uiScheme || "dark";
    const accent = normalizeHexColor(this.accentColor) || ui.accent;
    const isGlass = this.isBubble && this.bubbleOpacity < 100 && doc === document;
    const alpha = isGlass ? Math.max(0.25, Math.min(1, this.bubbleOpacity / 100)) : 1;
    const root = doc.documentElement;
    root.dataset.theme = scheme;
    root.classList.toggle("is-glass", isGlass);
    root.style.setProperty("--bg", t.bg);
    root.style.setProperty("--bar", ui.bar);
    root.style.setProperty("--bar-glass", isGlass ? hexToRgba(ui.bar, Math.min(1, alpha + 0.04)) : ui.bar);
    root.style.setProperty("--surface", ui.surface);
    root.style.setProperty("--border", ui.border);
    root.style.setProperty("--fg", t.fg);
    root.style.setProperty("--muted", ui.muted);
    root.style.setProperty("--accent", accent);
    root.style.setProperty("--accent-fg", contrastTextForHex(accent));
    root.style.setProperty("--accent-soft", hexToRgba(accent, scheme === "light" ? 0.14 : 0.16));
    root.style.setProperty("--accent-ring", hexToRgba(accent, 0.48));
  }

  _applyTheme(themeKey) {
    const key = THEMES[themeKey] ? themeKey : "dark";
    this.theme = key;
    const t = THEMES[key];
    const alpha = this.isBubble && this.bubbleOpacity < 100 ? Math.max(0.25, Math.min(1, this.bubbleOpacity / 100)) : 1;
    this._applyThemeVarsToDoc(document);
    if (this.pipWin && !this.pipWin.closed) {
      this._applyThemeVarsToDoc(this.pipWin.document);
    }
    for (const r of this.renderers) {
      r?.setTheme(key);
      r?.setAppearance({
        accentColor: normalizeHexColor(this.accentColor),
        cursorStyle: this.cursorStyle,
        padding: this.padding,
        bgOpacity: alpha,
      });
    }
    const badge = $("menu-theme-badge");
    if (badge) badge.textContent = t.name.replace(/^ShellZero\s+/, "");
  }

  _startCursorBlink() {
    if (this._blinkTimer) {
      clearInterval(this._blinkTimer);
      this._blinkTimer = null;
    }
    this._cursorBlinkOn = true;
    if (!this.cursorBlink) {
      this._scheduleRender();
      return;
    }
    this._blinkTimer = setInterval(() => {
      if (!this.focused || this.pipCollapsed || this._isModalOpen()) {
        if (!this._cursorBlinkOn) {
          this._cursorBlinkOn = true;
          this._scheduleRender();
        }
        return;
      }
      this._cursorBlinkOn = !this._cursorBlinkOn;
      this._scheduleRender();
    }, 550);
  }

  _resetCursorBlink() {
    this._cursorBlinkOn = true;
    if (this.cursorBlink) {
      this._startCursorBlink();
    }
  }

  _syncInputModeUI() {
    const mode = this.imeState?.mode || this.defaultInputMode;
    const badge = $("menu-ime-badge");
    if (badge) {
      badge.textContent = mode === INPUT_MODE_COMPOSE ? "IME" : "RAW";
      badge.classList.toggle("warn", mode === INPUT_MODE_RAW);
    }
  }

  _applyQuickKeys(show) {
    this.showQuickKeys = Boolean(show);
    const bar = $("quick-keys");
    if (bar) bar.hidden = !this.showQuickKeys;
    const kb = $("menu-keys-badge");
    if (kb) kb.textContent = this.showQuickKeys ? t("state_on") : t("state_off");
    const toggle = $("set-quick-keys");
    if (toggle) toggle.checked = this.showQuickKeys;
  }

  _toggleMoreMenu(force) {
    const menu = $("more-menu");
    const btn = $("btn-more");
    if (!menu || !btn) return;
    const nextOpen = typeof force === "boolean" ? force : menu.hidden;
    menu.hidden = !nextOpen;
    btn.classList.toggle("active", nextOpen);
    btn.setAttribute("aria-expanded", String(nextOpen));
    if (nextOpen) {
      const fv = $("menu-font-val");
      if (fv) fv.textContent = String(this.fontSize);
      this._syncBubbleMenuUI();
    }
  }

  _closeMoreMenu() {
    this._toggleMoreMenu(false);
  }

  _syncBubbleMenuUI() {
    const badge = $("menu-bubble-badge");
    if (badge) {
      badge.textContent = this.bubbleEnabled ? t("state_on") : t("state_off");
      badge.classList.toggle("on", this.bubbleEnabled);
    }
    const btn = $("btn-bubble");
    if (btn) {
      btn.classList.toggle("active", this.bubbleEnabled);
      btn.title = this.bubbleEnabled ? t("tip_bubble_on") : t("tip_bubble_off");
    }
  }

  _postToBubbleParent(payload) {
    if (!this.isBubble || !this.bubbleNonce) return;
    try {
      window.parent.postMessage({ ...payload, nonce: this.bubbleNonce }, "*");
    } catch {}
  }

  _isModalOpen() {
    return (
      !$("connect-modal").hidden ||
      !$("hostkey-modal").hidden ||
      !$("setup-card").hidden ||
      !$("settings-modal").hidden ||
      !$("snippets-modal").hidden ||
      !$("sftp-modal").hidden ||
      !$("tunnels-modal").hidden ||
      !$("known-hosts-modal").hidden ||
      !$("float-launch-card").hidden
    );
  }

  async _verifyBubbleAuthorization() {
    if (!this.isBubble && window.top === window) return true;
    const api = globalThis.chrome || globalThis.browser;
    if (!this.bubbleNonce || !api?.runtime?.sendMessage) return false;
    try {
      const cfg = await api.runtime.sendMessage({ type: "get_bubble_config" });
      return Boolean(cfg?.nonce && cfg.nonce === this.bubbleNonce);
    } catch {
      return false;
    }
  }

  async init() {
    // Reject unauthorized framing by hostile websites.
    if (this.isBubble || window.top !== window) {
      const ok = await this._verifyBubbleAuthorization();
      if (!ok) {
        document.body.innerHTML = "";
        return;
      }
    }

    await this._loadSettings();
    await this._applyLanguage(this.language);

    if (this.isBubble) {
      $("app-root")?.classList.add("is-bubble");
    }

    const wasmUrl = new URL("../wasm/ghostty-vt.wasm", import.meta.url).href;
    this.vt = await GhosttyVT.load(wasmUrl);

    this.paneEls = [$("pane-0"), $("pane-1")];
    this.canvases = [$("canvas-0"), $("canvas-1")];
    const initAlpha = this.isBubble && this.bubbleOpacity < 100 ? Math.max(0.25, Math.min(1, this.bubbleOpacity / 100)) : 1;
    this.renderers = this.canvases.map(
      (cv) =>
        new TerminalRenderer(cv, {
          fontFamily: this.fontFamily,
          fontSize: this.fontSize,
          lineHeightRatio: this.lineHeightRatio,
          theme: this.theme,
          accentColor: normalizeHexColor(this.accentColor),
          cursorStyle: this.cursorStyle,
          padding: this.padding,
          bgOpacity: initAlpha,
        }),
    );

    this._applyTheme(this.theme);
    this._applyQuickKeys(this.showQuickKeys);
    this._syncSetupUI();
    this._renderPinnedSSH();
    this._renderRecentSSH();
    this._renderSnippets();

    this.imeState = new IMEState((s) => this.vt.stringWidth(s));
    if (this.defaultInputMode === INPUT_MODE_RAW) {
      this.imeState.setMode(INPUT_MODE_RAW);
    }
    this._syncInputModeUI();
    this.browserIME = new BrowserIME($("ime-input"), this.imeState, {
      onData: (bytes) => this._sendInputToActive(bytes),
      onPreeditChange: () => this._scheduleRender(),
      onStickyChange: () => this._syncStickyButtons(),
      getAppCursorKeys: () => {
        const pane = this._activePane();
        return pane ? pane.term.getMode(MODE_CURSOR_KEYS, false) : false;
      },
      getBracketedPaste: () => {
        const pane = this._activePane();
        return pane ? pane.term.getMode(MODE_BRACKETED_PASTE, false) : false;
      },
      onCopy: () => this._copySelection(),
      onClear: () => this._clearActiveScreen(),
      onZoom: (delta) => this._zoomFont(delta),
      onSearch: () => this._openSearch(),
      onSnippets: () => this._openSnippetsModal(),
      onSwitchTab: (idx) => this._switchTabByIndex(idx),
      onSplit: (dir) => this._splitActiveTab(dir),
      isModalOpen: () => this._isModalOpen(),
    });

    this.bridge = new HostBridge({
      onStatus: (mode, detail) => this._updateHostBadge(mode, detail),
      onHello: (msg) => this._onHostHello(msg),
      onHubSync: (msg) => this._onHubSync(msg),
      onSSHHostsData: (msg) => this._onSSHHostsData(msg),
      onOpened: (id, kind, label) => this._onRemoteOpened(id, kind, label),
      onOutput: (id, bytes) => this._onRemoteOutput(id, bytes),
      onExit: (id, reason) => this._onRemoteExit(id, reason),
      onError: (id, message, reqId) => this._onRemoteError(id, message, reqId),
      onHostKeyPrompt: (prompt) => this._showHostKeyModal(prompt),
      onSFTPList: (msg) => this._onSFTPList(msg),
      onSFTPPreview: (msg) => this._onSFTPPreview(msg),
      onSFTPDownloadChunk: (msg) => this._onSFTPDownloadChunk(msg),
      onSFTPUploadReady: (msg) => this._onSFTPUploadReady(msg),
      onSFTPUploadAck: (msg) => this._onSFTPUploadAck(msg),
      onSFTPOpOk: (msg) => this._onSFTPOpOk(msg),
      onSFTPErr: (msg) => this._onSFTPErr(msg),
      onTunnelList: (msg) => this._onTunnelList(msg),
      onTunnelErr: (msg) => this._onTunnelErr(msg),
      onKnownHostsData: (msg) => this._onKnownHostsData(msg),
    });

    this._bindUI();
    this._bindPaneEvents();
    this._bindDragDrop();
    this._bindFloatingDragAndResize();
    this._attachWindowContext(document, window);
    this._startCursorBlink();

    window.addEventListener("beforeunload", () => {
      if (this._blinkTimer) {
        clearInterval(this._blinkTimer);
        this._blinkTimer = null;
      }
      if (this.pipWin && !this.pipWin.closed) {
        try {
          this.pipWin.close();
        } catch {}
      }
    });

    if (this.isBubble) {
      window.addEventListener("message", (e) => {
        if (e.data?.type === "bubble_shown" && e.data?.nonce === this.bubbleNonce) {
          this._fitVisiblePanes();
          this._scheduleRender();
          this.browserIME.focus();
        }
      });

      // Trap wheel overscroll inside the floating bubble so scrolling the menu,
      // Settings modal, or terminal NEVER chains through to scroll the host webpage.
      window.addEventListener(
        "wheel",
        (e) => {
          const scroller = e.target?.closest?.("#more-menu, .modal, .setup-box, .snippet-list, .sftp-list, .sftp-preview-body, .tunnels-list, .kh-list");
          if (!scroller) {
            e.preventDefault();
            return;
          }
          const canScroll = scroller.scrollHeight > scroller.clientHeight + 1;
          const atTop = scroller.scrollTop <= 0 && e.deltaY < 0;
          const atBottom =
            scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 && e.deltaY > 0;
          if (!canScroll || atTop || atBottom) {
            e.preventDefault();
          }
        },
        { passive: false },
      );
    }

    this._openPlaygroundTab();
    if (this.autoFloatMode && window.documentPictureInPicture?.requestWindow) {
      $("float-launch-card").hidden = false;
      setTimeout(() => $("btn-float-now")?.focus(), 0);
    }
    if (this.isBubble) {
      this.bridge.connectSharedHub();
    } else {
      this.bridge.connectNative();
    }
    setTimeout(() => {
      if (!this.bridge.isConnected() && $("float-launch-card").hidden) {
        this._showSetupCard();
      }
    }, 350);

    // Non-blocking context & optional bubble permission detection.
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "tab" || this.autoFloatMode || this.isBubble) {
      this.isSidePanel = false;
    } else {
      try {
        const api = globalThis.chrome || globalThis.browser;
        if (api?.sidePanel && api?.tabs?.getCurrent) {
          api.tabs.getCurrent((tab) => {
            void api.runtime?.lastError;
            this.isSidePanel = !tab;
          });
        }
      } catch {}
    }
    try {
      const api = globalThis.chrome || globalThis.browser;
      api?.permissions?.contains?.({ origins: ["http://*/*", "https://*/*"] })?.then?.((granted) => {
        this.hasBubblePermission = Boolean(granted);
      });
      api?.storage?.onChanged?.addListener?.((changes, area) => {
        if (area !== "local") return;
        let needTheme = false;
        let needFont = false;
        let needFit = false;
        if (changes.bubbleEnabled) {
          this.bubbleEnabled = Boolean(changes.bubbleEnabled.newValue);
          this._syncBubbleMenuUI();
          const sw = $("set-bubble-enabled");
          if (sw) sw.checked = this.bubbleEnabled;
        }
        if (typeof changes.language?.newValue === "string") {
          this._applyLanguage(changes.language.newValue);
        }
        if (typeof changes.theme?.newValue === "string" && THEMES[changes.theme.newValue]) {
          this.theme = changes.theme.newValue;
          needTheme = true;
        }
        if (typeof changes.accentColor?.newValue === "string") {
          this.accentColor = normalizeHexColor(changes.accentColor.newValue);
          needTheme = true;
        }
        if (typeof changes.bubbleOpacity?.newValue === "number") {
          this.bubbleOpacity = Math.max(25, Math.min(100, Math.round(changes.bubbleOpacity.newValue)));
          needTheme = true;
        }
        if (typeof changes.bubbleBlur?.newValue === "number") {
          this.bubbleBlur = Math.max(0, Math.min(24, Math.round(changes.bubbleBlur.newValue)));
          if (!$("settings-modal").hidden && this._syncSettingsModalFn) this._syncSettingsModalFn();
        }
        if (typeof changes.bubbleOrbSize?.newValue === "number") {
          this.bubbleOrbSize = changes.bubbleOrbSize.newValue;
        }
        if (typeof changes.bubblePanelPreset?.newValue === "string") {
          const p = changes.bubblePanelPreset.newValue;
          if (PANEL_PRESETS[p] || p === "max" || p === "custom") {
            this.bubblePanelPreset = p;
            if (!$("settings-modal").hidden && this._syncSettingsModalFn) this._syncSettingsModalFn();
          }
        }
        if (typeof changes.bubblePanelW?.newValue === "number") {
          this.bubblePanelW = Math.max(260, Math.min(3840, Math.round(changes.bubblePanelW.newValue)));
          if (!$("settings-modal").hidden && this._syncSettingsModalFn) this._syncSettingsModalFn();
        }
        if (typeof changes.bubblePanelH?.newValue === "number") {
          this.bubblePanelH = Math.max(160, Math.min(2160, Math.round(changes.bubblePanelH.newValue)));
          if (!$("settings-modal").hidden && this._syncSettingsModalFn) this._syncSettingsModalFn();
        }
        if (typeof changes.fontFamily?.newValue === "string") {
          this.fontFamily = changes.fontFamily.newValue;
          needFont = true;
        }
        if (typeof changes.fontSize?.newValue === "number") {
          this.fontSize = Math.max(9, Math.min(26, changes.fontSize.newValue));
          const fv = $("menu-font-val");
          if (fv) fv.textContent = String(this.fontSize);
          needFont = true;
        }
        if (typeof changes.lineHeightRatio?.newValue === "number") {
          this.lineHeightRatio = Math.max(1.0, Math.min(1.5, changes.lineHeightRatio.newValue));
          needFont = true;
        }
        if (typeof changes.padding?.newValue === "number") {
          this.padding = Math.max(4, Math.min(22, Math.round(changes.padding.newValue)));
          needTheme = true;
          needFit = true;
        }
        if (typeof changes.cursorStyle?.newValue === "string") {
          this.cursorStyle = changes.cursorStyle.newValue;
          needTheme = true;
        }
        if (typeof changes.cursorBlink?.newValue === "boolean") {
          this.cursorBlink = changes.cursorBlink.newValue;
          this._startCursorBlink();
        }
        if (typeof changes.copyOnSelect?.newValue === "boolean") {
          this.copyOnSelect = changes.copyOnSelect.newValue;
        }
        if (typeof changes.osc52Enabled?.newValue === "boolean") {
          this.osc52Enabled = changes.osc52Enabled.newValue;
        }
        if (typeof changes.showQuickKeys?.newValue === "boolean") {
          this._applyQuickKeys(changes.showQuickKeys.newValue);
          needFit = true;
        }
        if (Array.isArray(changes.pinnedSSH?.newValue)) {
          this.pinnedSSH = changes.pinnedSSH.newValue.slice(0, 32);
          this._renderPinnedSSH();
        }
        if (Array.isArray(changes.snippets?.newValue)) {
          this.snippets = changes.snippets.newValue.slice(0, 80);
          this.snippetsInitialized = true;
          this._renderSnippets();
        }
        if (needTheme) this._applyTheme(this.theme);
        if (needFont) {
          for (const r of this.renderers) {
            r?.setFontOptions({
              family: this.fontFamily,
              size: this.fontSize,
              lineHeightRatio: this.lineHeightRatio,
            });
          }
          needFit = true;
        }
        if (needFit) this._fitVisiblePanes();
        if (needTheme || needFont || needFit) {
          this._scheduleRender();
          if (!$("settings-modal").hidden && this._syncSettingsModalFn) {
            this._syncSettingsModalFn();
          }
        }
      });
    } catch {}
    this._syncBubbleMenuUI();
  }

  async _loadSettings() {
    try {
      const api = globalThis.chrome || globalThis.browser;
      if (api?.storage?.local) {
        const saved = await api.storage.local.get([
          "language",
          "theme",
          "accentColor",
          "fontFamily",
          "fontSize",
          "lineHeightRatio",
          "padding",
          "cursorStyle",
          "cursorBlink",
          "copyOnSelect",
          "osc52Enabled",
          "defaultInputMode",
          "bubbleOpacity",
          "bubbleBlur",
          "bubbleOrbSize",
          "bubblePanelPreset",
          "bubblePanelW",
          "bubblePanelH",
          "showQuickKeys",
          "recentSSH",
          "pinnedSSH",
          "snippets",
          "snippetsInitialized",
          "wsUrl",
          "pipWidth",
          "pipHeight",
          "pipLeft",
          "pipTop",
          "bubbleEnabled",
          "pendingFloatSSH",
        ]);
        if (typeof saved.language === "string" && (saved.language === "auto" || isSupportedLocale(saved.language))) {
          this.language = saved.language;
        }
        if (typeof saved.theme === "string" && THEMES[saved.theme]) this.theme = saved.theme;
        if (typeof saved.accentColor === "string") this.accentColor = normalizeHexColor(saved.accentColor);
        if (typeof saved.fontFamily === "string") this.fontFamily = saved.fontFamily;
        if (typeof saved.fontSize === "number") this.fontSize = Math.max(9, Math.min(26, saved.fontSize));
        if (typeof saved.lineHeightRatio === "number") this.lineHeightRatio = Math.max(1.0, Math.min(1.5, saved.lineHeightRatio));
        if (typeof saved.padding === "number") this.padding = Math.max(4, Math.min(22, Math.round(saved.padding)));
        if (saved.cursorStyle === "block" || saved.cursorStyle === "bar" || saved.cursorStyle === "underline") {
          this.cursorStyle = saved.cursorStyle;
        }
        if (typeof saved.cursorBlink === "boolean") this.cursorBlink = saved.cursorBlink;
        if (typeof saved.copyOnSelect === "boolean") this.copyOnSelect = saved.copyOnSelect;
        if (typeof saved.osc52Enabled === "boolean") this.osc52Enabled = saved.osc52Enabled;
        if (saved.defaultInputMode === INPUT_MODE_COMPOSE || saved.defaultInputMode === INPUT_MODE_RAW) {
          this.defaultInputMode = saved.defaultInputMode;
        }
        if (typeof saved.bubbleOpacity === "number") {
          this.bubbleOpacity = Math.max(25, Math.min(100, Math.round(saved.bubbleOpacity)));
        }
        if (typeof saved.bubbleBlur === "number") {
          this.bubbleBlur = Math.max(0, Math.min(24, Math.round(saved.bubbleBlur)));
        }
        if ([46, 54, 62].includes(saved.bubbleOrbSize)) this.bubbleOrbSize = saved.bubbleOrbSize;
        if (
          typeof saved.bubblePanelPreset === "string" &&
          (PANEL_PRESETS[saved.bubblePanelPreset] || saved.bubblePanelPreset === "max" || saved.bubblePanelPreset === "custom")
        ) {
          this.bubblePanelPreset = saved.bubblePanelPreset;
        }
        if (typeof saved.bubblePanelW === "number") {
          this.bubblePanelW = Math.max(260, Math.min(3840, Math.round(saved.bubblePanelW)));
        }
        if (typeof saved.bubblePanelH === "number") {
          this.bubblePanelH = Math.max(160, Math.min(2160, Math.round(saved.bubblePanelH)));
        }
        if (typeof saved.showQuickKeys === "boolean") this.showQuickKeys = saved.showQuickKeys;
        if (typeof saved.bubbleEnabled === "boolean") this.bubbleEnabled = saved.bubbleEnabled;
        if (Array.isArray(saved.recentSSH)) this.recentSSH = saved.recentSSH.slice(0, 8);
        if (Array.isArray(saved.pinnedSSH)) this.pinnedSSH = saved.pinnedSSH.slice(0, 32);
        if (typeof saved.snippetsInitialized === "boolean") {
          this.snippetsInitialized = saved.snippetsInitialized;
        }
        if (Array.isArray(saved.snippets)) {
          this.snippets = saved.snippets.slice(0, 80);
          this.snippetsInitialized = true;
        } else if (!this.snippetsInitialized) {
          this.snippets = STARTER_SNIPPETS.map((s) => ({ ...s }));
        }
        if (typeof saved.wsUrl === "string") $("ws-url").value = saved.wsUrl;
        if (typeof saved.pipWidth === "number") this.pipWidth = Math.max(280, Math.min(3840, saved.pipWidth));
        if (typeof saved.pipHeight === "number") this.pipHeight = Math.max(180, Math.min(2160, saved.pipHeight));
        if (typeof saved.pipLeft === "number") this.pipLeft = Math.round(saved.pipLeft);
        if (typeof saved.pipTop === "number") this.pipTop = Math.round(saved.pipTop);
        if (
          this.autoFloatMode &&
          saved.pendingFloatSSH?.ssh &&
          Date.now() - (saved.pendingFloatSSH.ts || 0) < 15000
        ) {
          this.pendingFloatSSH = saved.pendingFloatSSH.ssh;
          api.storage.local.remove("pendingFloatSSH").catch?.(() => {});
        }
      }
    } catch {
      // storage optional outside extension context
    }
    if (!this.snippetsInitialized && this.snippets.length === 0) {
      this.snippets = STARTER_SNIPPETS.map((s) => ({ ...s }));
    }
  }

  _saveSettings(patch) {
    try {
      const api = globalThis.chrome || globalThis.browser;
      api?.storage?.local?.set?.(patch)?.catch?.(() => {});
    } catch {}
  }

  _sshKeyOf(entry) {
    return `${entry.alias || ""}|${entry.user || ""}@${entry.host || ""}:${entry.port || 22}`;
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
    const key = this._sshKeyOf(entry);
    this.recentSSH = [entry, ...this.recentSSH.filter((r) => this._sshKeyOf(r) !== key)].slice(0, 8);
    this._saveSettings({ recentSSH: this.recentSSH });
    this._renderRecentSSH();
  }

  _deleteRecentSSH(key) {
    this.recentSSH = this.recentSSH.filter((r) => this._sshKeyOf(r) !== key);
    this._saveSettings({ recentSSH: this.recentSSH });
    this._renderRecentSSH();
  }

  _sanitizeSSHPin(opts) {
    return {
      label: (opts.label || "").trim().slice(0, 32),
      color: PIN_TAG_COLORS.includes(opts.color) ? opts.color : PIN_TAG_COLORS[0],
      alias: (opts.alias || "").trim(),
      host: (opts.host || "").trim(),
      port: Math.max(1, Math.min(65535, parseInt(opts.port, 10) || 22)),
      user: (opts.user || "").trim(),
      key_path: (opts.key_path || "").trim(),
      proxy_jump: (opts.proxy_jump || "").trim(),
    };
  }

  _pinSSHHost(opts) {
    if (!opts.host && !opts.alias) {
      this._showToast(t("toast_pin_need_host"));
      return;
    }
    const entry = this._sanitizeSSHPin(opts);
    const key = this._sshKeyOf(entry);
    this.pinnedSSH = [entry, ...this.pinnedSSH.filter((p) => this._sshKeyOf(p) !== key)].slice(0, 32);
    this._saveSettings({ pinnedSSH: this.pinnedSSH });
    this._renderPinnedSSH();
    this._showToast(t("toast_pinned", { name: entry.label || entry.alias || entry.host }));
  }

  _unpinSSHHost(key) {
    this.pinnedSSH = this.pinnedSSH.filter((p) => this._sshKeyOf(p) !== key);
    this._saveSettings({ pinnedSSH: this.pinnedSSH });
    this._renderPinnedSSH();
  }

  _fillSSHForm(item) {
    $("ssh-alias-select").value = item.alias || "";
    $("ssh-host").value = item.host || "";
    $("ssh-port").value = String(item.port || 22);
    $("ssh-user").value = item.user || "";
    $("ssh-key").value = item.key_path || "";
    $("ssh-jump").value = item.proxy_jump || "";
    $("ssh-label").value = item.label || "";
    this.sshPinColor = PIN_TAG_COLORS.includes(item.color) ? item.color : PIN_TAG_COLORS[0];
    for (const dot of $$("[data-pin-color]")) {
      dot.classList.toggle("active", dot.dataset.pinColor === this.sshPinColor);
    }
  }

  _renderPinnedSSH() {
    const wrap = $("ssh-pinned-wrap");
    const list = $("ssh-pinned-list");
    if (!wrap || !list) return;
    list.innerHTML = "";
    const filtered = this.pinnedSSH.filter((item) => matchesSSHQuery(item, this.sshSearchQuery));
    if (!filtered.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const item of filtered) {
      const key = this._sshKeyOf(item);
      const chip = activeDoc.createElement("span");
      chip.className = "pinned-chip";

      const dot = activeDoc.createElement("span");
      dot.className = "pin-dot";
      dot.style.background = PIN_TAG_COLORS.includes(item.color) ? item.color : PIN_TAG_COLORS[0];

      const target = item.alias || `${item.user ? item.user + "@" : ""}${item.host}${item.port && item.port !== 22 ? ":" + item.port : ""}`;
      const connectBtn = activeDoc.createElement("button");
      connectBtn.type = "button";
      connectBtn.className = "pinned-chip-btn";
      connectBtn.title = `Connect to ${target}`;
      const titleSpan = activeDoc.createElement("span");
      titleSpan.textContent = item.label || target;
      connectBtn.appendChild(titleSpan);
      if (item.label) {
        const hostSpan = activeDoc.createElement("span");
        hostSpan.className = "pinned-chip-host";
        hostSpan.textContent = target;
        connectBtn.appendChild(hostSpan);
      }
      connectBtn.addEventListener("click", () => {
        this._hideConnectModal();
        this._openSSHTab(item);
      });

      const editBtn = activeDoc.createElement("button");
      editBtn.type = "button";
      editBtn.className = "chip-mini-btn";
      editBtn.textContent = "✎";
      editBtn.title = "Load into form to edit";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._fillSSHForm(item);
        $("ssh-label")?.focus();
      });

      const delBtn = activeDoc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "chip-mini-btn danger";
      delBtn.textContent = "×";
      delBtn.title = "Unpin server";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._unpinSSHHost(key);
      });

      chip.append(dot, connectBtn, editBtn, delBtn);
      list.appendChild(chip);
    }
  }

  _renderRecentSSH() {
    const wrap = $("ssh-recent-wrap");
    const list = $("ssh-recent-list");
    list.innerHTML = "";
    const filtered = this.recentSSH.filter((item) => matchesSSHQuery(item, this.sshSearchQuery));
    if (!filtered.length) {
      wrap.hidden = true;
      return;
    }
    wrap.hidden = false;
    for (const item of filtered) {
      const key = this._sshKeyOf(item);
      const chip = activeDoc.createElement("span");
      chip.className = "recent-chip";

      const connectBtn = activeDoc.createElement("button");
      connectBtn.type = "button";
      connectBtn.className = "recent-chip-btn";
      connectBtn.textContent =
        item.alias || `${item.user}@${item.host}${item.port && item.port !== 22 ? ":" + item.port : ""}`;
      connectBtn.title = "1-click SSH connect";
      connectBtn.addEventListener("click", () => {
        this._hideConnectModal();
        this._openSSHTab(item);
      });

      const pinBtn = activeDoc.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = "chip-mini-btn";
      pinBtn.textContent = "★";
      pinBtn.title = "Pin server";
      pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._pinSSHHost({ ...item, color: this.sshPinColor });
      });

      const delBtn = activeDoc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "recent-chip-del";
      delBtn.textContent = "×";
      delBtn.title = "Remove from Quick Reconnect";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._deleteRecentSSH(key);
      });

      chip.append(connectBtn, pinBtn, delBtn);
      list.appendChild(chip);
    }
  }

  _activeTab() {
    return this.activeTabId ? this.tabs.get(this.activeTabId) || null : null;
  }

  _activePane() {
    const tab = this._activeTab();
    if (!tab) return null;
    return tab.panes[tab.activePaneIdx] || tab.panes[0] || null;
  }

  _activeRenderer() {
    const tab = this._activeTab();
    const idx = tab ? tab.activePaneIdx : 0;
    return this.renderers[idx] || this.renderers[0];
  }

  _createPane(tab, kind, title, cols = 80, rows = 24) {
    const sessionId = `s${this.nextSessionSeq++}`;
    const term = this.vt.createTerminal(cols, rows);
    const pane = {
      sessionId,
      kind,
      title,
      term,
      playground: null,
      lastShell: "",
      lastSSH: null,
      ended: false,
      cols,
      rows,
      lastSnap: null,
    };
    this.panesBySession.set(sessionId, { tab, pane });
    return pane;
  }

  _attachPlayground(tab, pane) {
    pane.playground = new PlaygroundSession(
      (bytes) => {
        pane.term.write(bytes);
        this._syncPaneTitle(tab, pane);
        if (tab.id === this.activeTabId) this._scheduleRender();
      },
      {
        installCmd: this._installCommand(),
        onOpenSetup: () => this._showSetupCard(),
      },
    );
  }

  _createTab(kind, title, customTitle = "") {
    const id = `t${this.nextTabSeq++}`;
    const tab = {
      id,
      title,
      customTitle: (customTitle || "").trim(),
      splitDir: null,
      activePaneIdx: 0,
      panes: [],
    };
    const dim = this._measurePaneSize(0);
    const pane0 = this._createPane(tab, kind, title, dim.cols, dim.rows);
    tab.panes.push(pane0);
    this.tabs.set(id, tab);
    this._activateTab(id);
    this._renderTabBar();
    return { tab, pane: pane0 };
  }

  _openPlaygroundTab() {
    const { tab, pane } = this._createTab("demo", "Offline");
    this._attachPlayground(tab, pane);
    this._scheduleRender();
    this.browserIME.focus();
  }

  _openLocalTab(shell = "") {
    if (!this.bridge.isConnected()) {
      this._showSetupCard();
      return;
    }
    const { pane } = this._createTab("local", "Local");
    pane.lastShell = shell;
    this.bridge.openLocal(pane.sessionId, pane.cols, pane.rows, shell);
    this.browserIME.focus();
  }

  _openSSHTab(opts) {
    if (!this.bridge.isConnected()) {
      this._showSetupCard();
      return;
    }
    this._rememberSSH(opts);
    const label = opts.label || opts.alias || `${opts.user || "ssh"}@${opts.host}`;
    const { pane } = this._createTab("ssh", label, opts.label || "");
    pane.lastSSH = { ...opts };
    pane.term.write(`\x1b[38;2;139;148;158mConnecting to ${label}...\x1b[0m\r\n`);
    this._scheduleRender();
    this.bridge.openSSH(pane.sessionId, { ...opts, cols: pane.cols, rows: pane.rows });
    this.browserIME.focus();
  }

  _reconnectPane(pane) {
    if (!this.bridge.isConnected()) {
      this._showSetupCard();
      return;
    }
    pane.ended = false;
    this.reconnectDismissedFor.delete(pane.sessionId);
    this._syncReconnectBanner();
    if (pane.kind === "ssh" && pane.lastSSH) {
      const label = pane.lastSSH.alias || `${pane.lastSSH.user || "ssh"}@${pane.lastSSH.host}`;
      pane.term.write(`\x1b[38;2;88;209;235mReconnecting to ${label}...\x1b[0m\r\n`);
      this._scheduleRender();
      this.bridge.openSSH(pane.sessionId, { ...pane.lastSSH, cols: pane.cols, rows: pane.rows });
    } else if (pane.kind === "local") {
      pane.term.write(`\x1b[38;2;88;209;235mRestarting local shell...\x1b[0m\r\n`);
      this._scheduleRender();
      this.bridge.openLocal(pane.sessionId, pane.cols, pane.rows, pane.lastShell || "");
    }
  }

  _splitActiveTab(requestedDir = null) {
    const tab = this._activeTab();
    if (!tab) return;

    // Cycle or switch direction when already split.
    if (tab.panes.length === 2) {
      if (requestedDir && tab.splitDir !== requestedDir) {
        tab.splitDir = requestedDir;
        this._syncSplitDOM();
        this._fitVisiblePanes();
        this._scheduleRender();
        return;
      }
      if (!requestedDir && tab.splitDir === "row") {
        tab.splitDir = "column";
        this._syncSplitDOM();
        this._fitVisiblePanes();
        this._scheduleRender();
        return;
      }
      this._closeSplitPane();
      return;
    }

    tab.splitDir = requestedDir || "row";
    tab.activePaneIdx = 1;
    this._syncSplitDOM();
    const dim1 = this._measurePaneSize(1);
    const kind = this.bridge.isConnected() ? "local" : "demo";
    const pane1 = this._createPane(tab, kind, kind === "local" ? "Local" : "Offline", dim1.cols, dim1.rows);
    tab.panes.push(pane1);
    this._fitVisiblePanes();

    if (kind === "local") {
      this.bridge.openLocal(pane1.sessionId, pane1.cols, pane1.rows, "");
    } else {
      this._attachPlayground(tab, pane1);
    }
    this._scheduleRender();
    this.browserIME.focus();
  }

  _closeSplitPane() {
    const tab = this._activeTab();
    if (!tab || tab.panes.length < 2) return;
    const pane1 = tab.panes.pop();
    this._destroyPane(pane1);
    tab.splitDir = null;
    tab.activePaneIdx = 0;
    this._syncSplitDOM();
    this._fitVisiblePanes();
    this._scheduleRender();
    this.browserIME.focus();
  }

  _destroyPane(pane) {
    if (!pane) return;
    this.panesBySession.delete(pane.sessionId);
    this.reconnectDismissedFor.delete(pane.sessionId);
    this.sessionTunnels.delete(pane.sessionId);
    if (this.sftp.sessionId === pane.sessionId && !$("sftp-modal")?.hidden) {
      this._closeSFTPModal();
    }
    if (this.tunnelsModal.sessionId === pane.sessionId && !$("tunnels-modal")?.hidden) {
      this._closeTunnelsModal();
    }
    if (pane.kind === "local" || pane.kind === "ssh") {
      this.bridge.closeSession(pane.sessionId);
    }
    pane.term.close();
  }

  _syncSplitDOM() {
    const tab = this._activeTab();
    const grid = $("pane-grid");
    const hasSplit = Boolean(tab && tab.panes.length === 2 && tab.splitDir);
    grid.classList.toggle("split-row", hasSplit && tab.splitDir === "row");
    grid.classList.toggle("split-col", hasSplit && tab.splitDir === "column");
    this.paneEls[1].hidden = !hasSplit;
    const activeIdx = tab ? tab.activePaneIdx : 0;
    this.paneEls[0].classList.toggle("active", activeIdx === 0);
    this.paneEls[1].classList.toggle("active", hasSplit && activeIdx === 1);
  }

  _focusPane(idx) {
    const tab = this._activeTab();
    if (!tab || idx < 0 || idx >= tab.panes.length) return;
    if (tab.activePaneIdx !== idx) {
      tab.activePaneIdx = idx;
      this._syncSplitDOM();
      this._syncReconnectBanner();
      this._syncMenuSshBadge();
      this.renderers[0].invalidate();
      this.renderers[1].invalidate();
      this._scheduleRender();
    }
    this.browserIME.focus();
  }

  _switchTabByIndex(idx) {
    const ids = [...this.tabs.keys()];
    if (idx >= 0 && idx < ids.length) {
      this._activateTab(ids[idx]);
    }
  }

  _activateTab(id) {
    if (!this.tabs.has(id)) return;
    this.activeTabId = id;
    for (const r of this.renderers) {
      r.setSelection(null);
      r.invalidate();
    }
    this._syncSplitDOM();
    this._fitVisiblePanes();
    this._renderTabBar();
    this._syncReconnectBanner();
    this._syncMenuSshBadge();
    this._scheduleRender();
    this.browserIME.focus();
  }

  _closeTab(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    for (const p of tab.panes) {
      this._destroyPane(p);
    }
    this.tabs.delete(id);
    if (this.activeTabId === id) {
      const next = this.tabs.keys().next().value || null;
      this.activeTabId = next;
      if (!next) {
        if (this.bridge.isConnected()) {
          this._openLocalTab();
        } else {
          this._openPlaygroundTab();
        }
        return;
      }
      this._syncSplitDOM();
      this._fitVisiblePanes();
    }
    this._renderTabBar();
    this._scheduleRender();
  }

  _sendInputToActive(bytes) {
    const pane = this._activePane();
    if (!pane || !bytes || bytes.length === 0) return;
    this._resetCursorBlink();

    // Press Enter on an ended SSH or Local pane to reconnect right in place.
    if (pane.ended && (bytes[0] === 0x0d || bytes[0] === 0x0a)) {
      this._reconnectPane(pane);
      return;
    }

    try {
      pane.term.scrollViewport(SCROLL_BOTTOM);
      if (pane.playground) {
        pane.playground.write(bytes);
      } else if (this.bridge.isConnected()) {
        this.bridge.sendInput(pane.sessionId, bytes);
      }
    } catch (err) {
      console.error("ShellZero input error:", err);
    }
  }

  _populateSSHHosts(hosts) {
    const select = $("ssh-alias-select");
    if (!select) return;
    const prev = select.value;
    select.innerHTML = "";
    const defOpt = activeDoc.createElement("option");
    defOpt.value = "";
    defOpt.textContent = t("ssh_custom_host");
    select.appendChild(defOpt);
    const filtered = (hosts || []).filter((h) => matchesSSHQuery(h, this.sshSearchQuery));
    for (const h of filtered) {
      const opt = activeDoc.createElement("option");
      opt.value = h.Alias;
      opt.textContent = `${h.Alias} (${h.User ? h.User + "@" : ""}${h.HostName}:${h.Port || 22})`;
      select.appendChild(opt);
    }
    if (prev && [...select.options].some((o) => o.value === prev)) {
      select.value = prev;
    }
  }

  _onSSHHostsData(msg) {
    this._populateSSHHosts(msg.ssh_hosts);
    this._showToast(t("toast_ssh_reloaded", { count: (msg.ssh_hosts || []).length }));
  }

  _onHubSync(msg) {
    if (msg.helloMsg) {
      this._hideSetupCard();
      this._hideConnectModal();
      this._populateSSHHosts(msg.helloMsg.ssh_hosts);
    }

    const remoteSessions = Array.isArray(msg.sessions) ? msg.sessions : [];
    if (remoteSessions.length > 0) {
      // Drop untouched offline demo tab before restoring live cross-tab sessions.
      if (this.tabs.size === 1) {
        const only = this.tabs.values().next().value;
        const p0 = only?.panes[0];
        if (only && only.panes.length === 1 && p0?.kind === "demo" && !p0.playground?.hasInteracted) {
          this._destroyPane(p0);
          this.tabs.delete(only.id);
          this.activeTabId = null;
        }
      }

      let lastRestoredTabId = null;
      for (const s of remoteSessions) {
        if (this.panesBySession.has(s.id)) continue;
        const m = /^s(\d+)$/.exec(s.id || "");
        if (m) {
          this.nextSessionSeq = Math.max(this.nextSessionSeq, parseInt(m[1], 10) + 1);
        }
        const tabId = `t${this.nextTabSeq++}`;
        const dim = this._measurePaneSize(0);
        const term = this.vt.createTerminal(dim.cols, dim.rows);
        const pane = {
          sessionId: s.id,
          kind: s.kind || "local",
          title: s.label || s.kind || "Local",
          term,
          playground: null,
          lastShell: s.lastShell || "",
          lastSSH: s.lastSSH || null,
          ended: Boolean(s.ended),
          cols: dim.cols,
          rows: dim.rows,
          lastSnap: null,
        };
        const tab = {
          id: tabId,
          title: pane.title,
          customTitle: "",
          splitDir: null,
          activePaneIdx: 0,
          panes: [pane],
        };
        this.panesBySession.set(s.id, { tab, pane });
        this.tabs.set(tabId, tab);
        for (const b64 of s.chunks || []) {
          try {
            term.write(base64ToBytes(b64));
          } catch {}
        }
        this._syncPaneTitle(tab, pane);
        lastRestoredTabId = tabId;
      }
      if (lastRestoredTabId) {
        this._activateTab(lastRestoredTabId);
      }
      return;
    }

    if (msg.mode === "native") {
      this._onHostHello(msg.helloMsg || {});
    }
  }

  _onHostHello(msg) {
    this._hideSetupCard();
    this._hideConnectModal();
    this._showToast(t("toast_connected", { detail: msg.default_shell || "shellzero-host" }));
    this._populateSSHHosts(msg.ssh_hosts);

    const hasRealTab = [...this.tabs.values()].some((t) =>
      t.panes.some((p) => p.kind === "local" || p.kind === "ssh"),
    );
    if (!hasRealTab) {
      if (this.tabs.size === 1) {
        const only = this.tabs.values().next().value;
        const p0 = only?.panes[0];
        if (only && only.panes.length === 1 && p0?.kind === "demo" && p0.playground && !p0.playground.hasInteracted) {
          this._destroyPane(p0);
          this.tabs.delete(only.id);
          this.activeTabId = null;
        }
      }
      if (this.pendingFloatSSH) {
        const sshOpts = this.pendingFloatSSH;
        this.pendingFloatSSH = null;
        this._openSSHTab(sshOpts);
      } else {
        this._openLocalTab();
      }
    }
  }

  _onRemoteOpened(sessionId, kind, label) {
    const ref = this.panesBySession.get(sessionId);
    if (!ref) return;
    ref.pane.kind = kind;
    ref.pane.ended = false;
    this.reconnectDismissedFor.delete(sessionId);
    ref.pane.title = label || kind;
    if (ref.tab.panes[0] === ref.pane) {
      ref.tab.title = ref.pane.title;
      this._renderTabBar();
    }
    this._syncReconnectBanner();
    this._syncMenuSshBadge();
  }

  _onRemoteOutput(sessionId, bytes) {
    const ref = this.panesBySession.get(sessionId);
    if (!ref) return;
    const onReply = (reply) => {
      if (this.bridge.isConnected()) {
        this.bridge.sendInput(sessionId, reply);
      }
    };
    const onOsc52 = this.osc52Enabled
      ? (text) => {
          this._clipboard()
            ?.writeText(text)
            .then(() => this._showToast(t("toast_copied_osc52")))
            .catch(() => {});
        }
      : null;
    ref.pane.term.write(bytes, onReply, onOsc52);
    this._syncPaneTitle(ref.tab, ref.pane);
    if (this.pipCollapsed) {
      $("pip-mini-dot")?.classList.add("has-activity");
    } else if (ref.tab.id === this.activeTabId) {
      this._scheduleRender();
    }
  }

  _onRemoteExit(sessionId, reason) {
    const ref = this.panesBySession.get(sessionId);
    if (!ref) return;
    ref.pane.ended = true;
    this.reconnectDismissedFor.delete(sessionId);
    this.sessionTunnels.delete(sessionId);
    if (this.sftp.sessionId === sessionId && !$("sftp-modal")?.hidden) {
      this._closeSFTPModal();
    }
    if (this.tunnelsModal.sessionId === sessionId && !$("tunnels-modal")?.hidden) {
      this._closeTunnelsModal();
    }
    const hint =
      ref.pane.kind === "ssh" || ref.pane.kind === "local" ? " — press Enter to reconnect" : "";
    ref.pane.term.write(`\r\n\x1b[38;2;139;148;158m[session ended: ${reason}${hint}]\x1b[0m\r\n`);
    if (ref.tab.id === this.activeTabId) {
      this._syncReconnectBanner();
      this._syncMenuSshBadge();
      this._scheduleRender();
    }
  }

  _onRemoteError(sessionId, message, reqId = "") {
    if (reqId && (reqId === this.khState.listReqId || reqId === this.khState.removeReqId)) {
      if (reqId === this.khState.removeReqId) this.khState.removeReqId = "";
      const errEl = $("kh-error");
      if (errEl) {
        errEl.textContent = message;
        errEl.hidden = false;
      }
      return;
    }
    // Never mark a live terminal pane ended on request-scoped errors (e.g. another view's Known Hosts / reload request).
    if (reqId && !sessionId) {
      return;
    }
    const ref = sessionId ? this.panesBySession.get(sessionId) : null;
    const pane = ref ? ref.pane : !reqId ? this._activePane() : null;
    if (pane) {
      if (pane.kind === "ssh" || pane.kind === "local") {
        pane.ended = true;
        this.reconnectDismissedFor.delete(pane.sessionId);
      }
      pane.term.write(`\r\n\x1b[38;2;248;81;73m[error: ${message}]\x1b[0m\r\n`);
      if (pane.ended) {
        pane.term.write(`\x1b[38;2;139;148;158m[press Enter to retry]\x1b[0m\r\n`);
      }
      this._syncReconnectBanner();
      this._scheduleRender();
    }
  }

  _syncPaneTitle(tab, pane) {
    const t = pane.term.title();
    if (t && t !== pane.title) {
      pane.title = t;
      if (tab.panes[0] === pane) {
        tab.title = t;
        this._renderTabBar();
      }
    }
  }

  _updateHostBadge(mode, detail) {
    this._lastHostMode = mode;
    this._lastHostDetail = detail || "";
    const badge = $("host-status");
    const label = $("host-status-label");
    if (!badge) return;
    if (mode === "native" || mode === "ws") {
      if (label) label.textContent = t("status_ssh");
      badge.title = t("status_connected_title", { detail: detail || "host" });
      badge.className = "status-pill pill-ok";
    } else {
      if (label) label.textContent = t("status_setup");
      badge.title = detail || t("status_setup_title");
      badge.className = "status-pill pill-warn";
    }
  }

  _tabDisplayTitle(tab) {
    if (!tab) return "ShellZero";
    return tab.customTitle || tab.title || "ShellZero";
  }

  _startTabRename(tab, btn, labelEl) {
    if (!tab || !btn || !labelEl) return;
    if (btn.querySelector(".tab-rename-input")) return;
    const input = activeDoc.createElement("input");
    input.type = "text";
    input.className = "tab-rename-input";
    input.maxLength = 40;
    input.value = this._tabDisplayTitle(tab);
    input.setAttribute("aria-label", "Rename tab");

    let finished = false;
    const commit = (save) => {
      if (finished) return;
      finished = true;
      if (save) {
        tab.customTitle = input.value.trim();
      }
      this._renderTabBar();
      this.browserIME.focus();
    };

    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("dblclick", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        commit(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        commit(false);
      }
    });
    input.addEventListener("blur", () => commit(true));

    labelEl.replaceWith(input);
    input.focus();
    input.select();
  }

  _renderTabBar() {
    const list = $("tab-list");
    list.innerHTML = "";
    for (const tab of this.tabs.values()) {
      const btn = activeDoc.createElement("div");
      btn.className = `tab-item${tab.id === this.activeTabId ? " active" : ""}`;
      const label = activeDoc.createElement("span");
      label.className = "tab-label";
      const display = this._tabDisplayTitle(tab);
      label.textContent = tab.panes.length === 2 ? `${display} ◫` : display;
      label.title = t("tip_rename_tab");
      const close = activeDoc.createElement("button");
      close.className = "tab-close";
      close.type = "button";
      close.textContent = "×";
      close.title = t("tip_close_tab");
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        this._closeTab(tab.id);
      });
      btn.addEventListener("click", (e) => {
        if (e.target.closest(".tab-rename-input, .tab-close")) return;
        this._activateTab(tab.id);
      });
      btn.addEventListener("dblclick", (e) => {
        if (e.target.closest(".tab-close, .tab-rename-input")) return;
        e.stopPropagation();
        this._startTabRename(tab, btn, label);
      });
      btn.append(label, close);
      list.appendChild(btn);
    }
    this._syncMiniChip();
  }

  _syncMiniChip() {
    const titleEl = $("pip-mini-title");
    const badgeEl = $("pip-mini-badge");
    if (!titleEl || !badgeEl) return;
    const tab = this._activeTab();
    titleEl.textContent = this._tabDisplayTitle(tab);
    const extra = this.tabs.size - 1;
    if (extra > 0) {
      badgeEl.textContent = `+${extra}`;
      badgeEl.hidden = false;
    } else {
      badgeEl.hidden = true;
    }
  }

  _exportActiveLog() {
    const tab = this._activeTab();
    const pane = this._activePane();
    if (!pane) return;
    const text = pane.term.plainText(true, true);
    if (!text) {
      this._showToast(t("toast_nothing_export"));
      return;
    }
    const slug = this._tabDisplayTitle(tab)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "session";
    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    const filename = `shellzero-${slug}-${stamp}.txt`;
    try {
      const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = activeDoc.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      activeDoc.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      this._showToast(t("toast_saved_file", { name: filename }));
    } catch {
      this._clipboard()
        ?.writeText(text)
        .then(() => this._showToast(t("toast_log_copied")))
        .catch(() => this._showToast(t("toast_export_failed")));
    }
  }

  _openSnippetsModal() {
    this._closeMoreMenu();
    $("snippet-form").hidden = true;
    this._editingSnippetId = null;
    $("snippet-search").value = "";
    this._renderSnippets();
    $("snippets-modal").hidden = false;
    setTimeout(() => $("snippet-search")?.focus(), 0);
  }

  _closeSnippetsModal() {
    $("snippets-modal").hidden = true;
    $("snippet-form").hidden = true;
    this._editingSnippetId = null;
    this.browserIME.focus();
  }

  _showSnippetForm(item = null) {
    this._editingSnippetId = item ? item.id : null;
    $("snippet-name").value = item ? item.name : "";
    $("snippet-cmd").value = item ? item.command : "";
    $("snippet-autorun").checked = item ? Boolean(item.autoRun) : true;
    $("snippet-form").hidden = false;
    setTimeout(() => $("snippet-name")?.focus(), 0);
  }

  _saveSnippet({ name, command, autoRun }) {
    const cleanName = (name || "").trim().slice(0, 48);
    const cleanCmd = (command || "").replace(/\r\n?/g, "\n").trimEnd();
    if (!cleanName || !cleanCmd) return;
    if (this._editingSnippetId) {
      this.snippets = this.snippets.map((s) =>
        s.id === this._editingSnippetId ? { ...s, name: cleanName, command: cleanCmd, autoRun: Boolean(autoRun) } : s,
      );
    } else {
      const id = `sn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      this.snippets = [{ id, name: cleanName, command: cleanCmd, autoRun: Boolean(autoRun) }, ...this.snippets].slice(0, 80);
    }
    this.snippetsInitialized = true;
    this._editingSnippetId = null;
    $("snippet-form").hidden = true;
    this._saveSettings({ snippets: this.snippets, snippetsInitialized: true });
    this._renderSnippets();
    this._showToast(t("toast_saved_name", { name: cleanName }));
  }

  _deleteSnippet(id) {
    this.snippets = this.snippets.filter((s) => s.id !== id);
    this.snippetsInitialized = true;
    this._saveSettings({ snippets: this.snippets, snippetsInitialized: true });
    this._renderSnippets();
  }

  _runSnippet(item) {
    if (!item?.command) return;
    this._closeSnippetsModal();
    const pane = this._activePane();
    if (!pane) return;
    const cmd = item.command.normalize("NFC");
    if (item.autoRun && !cmd.includes("\n")) {
      this._sendInputToActive(new TextEncoder().encode(`${cmd}\r`));
    } else {
      const bracketed = Boolean(pane.term.getMode(MODE_BRACKETED_PASTE, false));
      const encoded = this.imeState.encodePaste(cmd, bracketed);
      this._sendInputToActive(encoded);
      if (item.autoRun) {
        this._sendInputToActive(new Uint8Array([0x0d]));
      }
    }
    this._showToast(item.autoRun ? t("toast_ran_name", { name: item.name }) : t("toast_inserted_name", { name: item.name }));
  }

  _renderSnippets() {
    const list = $("snippet-list");
    if (!list) return;
    const q = ($("snippet-search")?.value || "").trim().toLowerCase();
    const filtered = q
      ? this.snippets.filter(
          (s) => s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q),
        )
      : this.snippets;
    list.innerHTML = "";
    if (filtered.length === 0) {
      const empty = activeDoc.createElement("div");
      empty.className = "snippet-empty";
      empty.textContent = q ? t("snippets_no_match") : t("snippets_empty");
      list.appendChild(empty);
      return;
    }
    for (const item of filtered) {
      const row = activeDoc.createElement("div");
      row.className = "snippet-row";

      const runBtn = activeDoc.createElement("button");
      runBtn.type = "button";
      runBtn.className = "snippet-run";
      runBtn.title = item.autoRun ? "Click to run immediately" : "Click to paste into terminal";

      const top = activeDoc.createElement("div");
      top.className = "snippet-top";
      const title = activeDoc.createElement("span");
      title.className = "snippet-title";
      title.textContent = item.name;
      const mode = activeDoc.createElement("span");
      mode.className = `snippet-mode${item.autoRun ? " autorun" : ""}`;
      mode.textContent = item.autoRun ? t("snippet_mode_run") : t("snippet_mode_paste");
      top.append(title, mode);

      const code = activeDoc.createElement("div");
      code.className = "snippet-code";
      code.textContent = item.command.replace(/\n/g, " ↵ ");

      runBtn.append(top, code);
      runBtn.addEventListener("click", () => this._runSnippet(item));

      const editBtn = activeDoc.createElement("button");
      editBtn.type = "button";
      editBtn.className = "chip-mini-btn";
      editBtn.textContent = "✎";
      editBtn.title = "Edit snippet";
      editBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._showSnippetForm(item);
      });

      const delBtn = activeDoc.createElement("button");
      delBtn.type = "button";
      delBtn.className = "chip-mini-btn danger";
      delBtn.textContent = "×";
      delBtn.title = "Delete snippet";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._deleteSnippet(item.id);
      });

      row.append(runBtn, editBtn, delBtn);
      list.appendChild(row);
    }
  }

  _scheduleRender() {
    if (this.rafPending) return;
    this.rafPending = true;
    const raf = this.activeWin?.requestAnimationFrame?.bind(this.activeWin) || requestAnimationFrame;
    raf(() => {
      this.rafPending = false;
      this._renderNow();
    });
  }

  _renderNow() {
    const tab = this._activeTab();
    if (!tab) return;
    try {
      for (let i = 0; i < tab.panes.length; i++) {
        const pane = tab.panes[i];
        const renderer = this.renderers[i];
        const isActive = i === tab.activePaneIdx;
        const snap = pane.term.snapshot();
        const sb = pane.term.scrollbar();
        pane.lastSnap = snap;
        if (isActive && !$("search-bar").hidden) {
          this._refreshSearchMatches(snap, false);
        }
        const preedit = isActive ? this.imeState.preedit() : null;
        renderer.render(snap, preedit, this.focused && isActive, sb, this._cursorBlinkOn);
        if (isActive) {
          $("btn-scroll-bottom").hidden = sb.atBottom;
          if (snap.cursor) {
            const pos = renderer.cursorPixelPosition(snap.cursor);
            const paneRect = this.paneEls[i].getBoundingClientRect();
            const wrapRect = $("terminal-wrap").getBoundingClientRect();
            this.browserIME.positionAt(
              paneRect.left - wrapRect.left + pos.x,
              paneRect.top - wrapRect.top + pos.y,
              pos.lineHeight,
            );
          }
        }
      }
    } catch (err) {
      console.error("ShellZero render error:", err);
    }
  }

  _measurePaneSize(idx) {
    const el = this.paneEls[idx];
    const r = this.renderers[idx];
    const rect = el.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) {
      return { cols: 80, rows: 24, cellW: r.cellW, cellH: r.cellH };
    }
    return r.fitToContainer(rect.width, rect.height);
  }

  _fitVisiblePanes() {
    if (this.pipCollapsed) return;
    const tab = this._activeTab();
    const visibleCount = tab && tab.panes.length === 2 ? 2 : 1;
    for (let i = 0; i < visibleCount; i++) {
      const rect = this.paneEls[i].getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) continue;
      const { cols, rows, cellW, cellH } = this.renderers[i].fitToContainer(rect.width, rect.height);
      if (tab && tab.panes[i]) {
        const pane = tab.panes[i];
        if (pane.cols !== cols || pane.rows !== rows) {
          pane.cols = cols;
          pane.rows = rows;
          pane.term.resize(cols, rows, cellW, cellH);
          if (pane.kind === "local" || pane.kind === "ssh") {
            const sid = pane.sessionId;
            clearTimeout(this._remoteResizeTimers.get(sid));
            this._remoteResizeTimers.set(
              sid,
              setTimeout(() => {
                this._remoteResizeTimers.delete(sid);
                if (this.panesBySession.has(sid)) {
                  this.bridge.resize(sid, pane.cols, pane.rows);
                }
              }, 80),
            );
          }
        }
      }
    }
  }

  _attachWindowContext(doc, win) {
    if (this.activeWin) {
      if (this._onWinMouseMove) this.activeWin.removeEventListener("mousemove", this._onWinMouseMove);
      if (this._onWinMouseUp) this.activeWin.removeEventListener("mouseup", this._onWinMouseUp);
      if (this._onWinFocus) this.activeWin.removeEventListener("focus", this._onWinFocus);
      if (this._onWinResize) this.activeWin.removeEventListener("resize", this._onWinResize);
    }
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    activeDoc = doc;
    this.activeWin = win;
    this.rafPending = false;
    this.browserIME?.attachDocument(doc, win);

    if (this._onWinMouseMove) win.addEventListener("mousemove", this._onWinMouseMove);
    if (this._onWinMouseUp) win.addEventListener("mouseup", this._onWinMouseUp);
    if (this._onWinFocus) win.addEventListener("focus", this._onWinFocus);
    if (this._onWinResize) win.addEventListener("resize", this._onWinResize);

    const RO = win.ResizeObserver || ResizeObserver;
    this._resizeObserver = new RO(() => {
      this._fitVisiblePanes();
      this._scheduleRender();
    });
    const wrap = $("terminal-wrap");
    if (wrap) this._resizeObserver.observe(wrap);

    for (const r of this.renderers) {
      r?.invalidate();
    }
    this._fitVisiblePanes();
    this._scheduleRender();
  }

  _toggleFloat(forcePopup = false) {
    if (forcePopup) {
      this._openPopupFallback();
      return;
    }

    if (this.pipWin && !this.pipWin.closed) {
      this._dockFromPiP(true);
      return;
    }

    const dpip = window.documentPictureInPicture;
    if (dpip && typeof dpip.requestWindow === "function") {
      // Chrome blocks Document PiP inside chrome.sidePanel; hand off directly to a pinned tab.
      if (this.isSidePanel) {
        this._launchPinnedPiPTab();
        return;
      }
      // Must be called synchronously inside user gesture before any await.
      dpip
        .requestWindow({
          width: this.pipWidth,
          height: this.pipHeight,
          disallowReturnToOpener: true,
        })
        .then((pipWin) => this._enterPiP(pipWin))
        .catch(() => this._launchPinnedPiPTab());
      return;
    }

    this._openPopupFallback();
  }

  _queuePiPBounds(bounds) {
    if (!this.pipChromeWinId) return;
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.windows?.update) return;
    this._pendingWinBounds = { ...(this._pendingWinBounds || {}), ...bounds };
    if (this._winUpdateInFlight) return;
    this._flushPiPBounds();
  }

  _flushPiPBounds() {
    if (!this._pendingWinBounds || !this.pipChromeWinId) {
      this._winUpdateInFlight = false;
      return;
    }
    const api = globalThis.chrome || globalThis.browser;
    const next = this._pendingWinBounds;
    this._pendingWinBounds = null;
    this._winUpdateInFlight = true;
    api.windows
      .update(this.pipChromeWinId, next)
      .catch(() => {})
      .finally(() => {
        this._winUpdateInFlight = false;
        if (this._pendingWinBounds) {
          this._flushPiPBounds();
        }
      });
  }

  async _resolvePiPChromeWindowId(pipWin) {
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.windows?.getAll) return null;
    try {
      let openerWinId = null;
      if (api.tabs?.getCurrent) {
        const selfTab = await new Promise((resolve) =>
          api.tabs.getCurrent((t) => {
            void api.runtime?.lastError;
            resolve(t || null);
          }),
        );
        openerWinId = selfTab?.windowId ?? null;
      }
      const wins = await api.windows.getAll({ populate: false });
      const pipTagged = wins.find((w) => w.alwaysOnTop && (openerWinId == null || w.id !== openerWinId));
      if (pipTagged) return pipTagged.id;

      let best = null;
      let bestScore = Infinity;
      for (const w of wins) {
        if (openerWinId != null && w.id === openerWinId) continue;
        const score =
          Math.abs((w.left ?? 0) - pipWin.screenX) +
          Math.abs((w.top ?? 0) - pipWin.screenY) +
          Math.abs((w.width ?? 0) - pipWin.outerWidth) +
          Math.abs((w.height ?? 0) - pipWin.outerHeight);
        if (score < bestScore) {
          bestScore = score;
          best = w;
        }
      }
      return best ? best.id : null;
    } catch {
      return null;
    }
  }

  _toggleBubbleMode(enable) {
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.runtime?.sendMessage) return;

    if (!enable) {
      this.bubbleEnabled = false;
      this._syncBubbleMenuUI();
      api.runtime.sendMessage({ type: "bubble_set_global", enabled: false }).catch?.(() => {});
      this._showToast(t("toast_bubble_off"));
      return;
    }

    const enableAndOpen = () => {
      this.bubbleEnabled = true;
      this._syncBubbleMenuUI();
      api.runtime
        .sendMessage({
          type: "bubble_set_global",
          enabled: true,
          openNow: true,
          closeSidePanel: Boolean(this.isSidePanel),
        })
        .then((res) => {
          if (res?.ok) {
            this._showToast(t("toast_bubble_on"));
          } else {
            this._showToast(t("toast_bubble_switch"));
          }
        })
        .catch(() => {});
    };

    if (this.hasBubblePermission || !api.permissions?.request) {
      enableAndOpen();
      return;
    }

    // Request optional host permission synchronously inside the user click gesture.
    api.permissions
      .request({ origins: ["http://*/*", "https://*/*"] })
      .then((granted) => {
        this.hasBubblePermission = Boolean(granted);
        if (granted) {
          enableAndOpen();
        } else {
          this._showToast(t("toast_bubble_perm"));
        }
      })
      .catch(() => {});
  }

  _bindFloatingDragAndResize() {
    const topbar = $("topbar");
    const dragHandle = $("pip-drag-handle");
    const miniDrag = $("pip-mini-drag");
    const resizeGrip = $("pip-resize-grip");
    const wrap = $("terminal-wrap");

    const canFloatDrag = () => this.isBubble || Boolean(this.pipWin && !this.pipWin.closed);

    const startMoveDrag = (e, captureEl, opts = {}) => {
      if (!canFloatDrag() || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (this.isBubble) {
        const startScreenX = e.screenX;
        const startScreenY = e.screenY;
        let moved = false;
        $("app-root")?.classList.add("is-dragging");
        try {
          captureEl.setPointerCapture(e.pointerId);
        } catch {}
        this._postToBubbleParent({ type: "bubble_drag_start", screenX: startScreenX, screenY: startScreenY });

        const onMove = (ev) => {
          if (!moved && Math.abs(ev.screenX - startScreenX) + Math.abs(ev.screenY - startScreenY) < 3) return;
          moved = true;
          this._postToBubbleParent({ type: "bubble_drag_move", screenX: ev.screenX, screenY: ev.screenY });
        };
        const onEnd = (ev) => {
          captureEl.removeEventListener("pointermove", onMove);
          captureEl.removeEventListener("pointerup", onEnd);
          captureEl.removeEventListener("pointercancel", onEnd);
          $("app-root")?.classList.remove("is-dragging");
          try {
            captureEl.releasePointerCapture(ev.pointerId);
          } catch {}
          this._postToBubbleParent({ type: "bubble_drag_end" });
          this.browserIME.focus();
        };
        captureEl.addEventListener("pointermove", onMove);
        captureEl.addEventListener("pointerup", onEnd);
        captureEl.addEventListener("pointercancel", onEnd);
        return;
      }

      const pipWin = this.pipWin;
      const startScreenX = e.screenX;
      const startScreenY = e.screenY;
      const startWinX = pipWin.screenX;
      const startWinY = pipWin.screenY;
      let lastLeft = startWinX;
      let lastTop = startWinY;
      let moved = false;

      if (!this.pipChromeWinId) {
        this._resolvePiPChromeWindowId(pipWin).then((id) => {
          if (id) this.pipChromeWinId = id;
        });
      }

      $("app-root")?.classList.add("is-dragging");
      try {
        captureEl.setPointerCapture(e.pointerId);
      } catch {}

      const onMove = (ev) => {
        const dx = ev.screenX - startScreenX;
        const dy = ev.screenY - startScreenY;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
        moved = true;
        const scr = pipWin.screen || window.screen;
        const minTop = scr?.availTop ?? 0;
        lastLeft = Math.round(startWinX + dx);
        lastTop = Math.max(minTop, Math.round(startWinY + dy));
        this._queuePiPBounds({ left: lastLeft, top: lastTop });
      };

      const onEnd = (ev) => {
        captureEl.removeEventListener("pointermove", onMove);
        captureEl.removeEventListener("pointerup", onEnd);
        captureEl.removeEventListener("pointercancel", onEnd);
        $("app-root")?.classList.remove("is-dragging");
        try {
          captureEl.releasePointerCapture(ev.pointerId);
        } catch {}
        if (moved) {
          if (!this.pipCollapsed) {
            this.pipLeft = lastLeft;
            this.pipTop = lastTop;
            this._saveSettings({ pipLeft: lastLeft, pipTop: lastTop });
          } else if (this._preCollapseBounds) {
            this._preCollapseBounds.chipMoved = true;
          }
        } else if (opts.onClickWithoutDrag) {
          opts.onClickWithoutDrag();
          return;
        }
        this.browserIME.focus();
      };

      captureEl.addEventListener("pointermove", onMove);
      captureEl.addEventListener("pointerup", onEnd);
      captureEl.addEventListener("pointercancel", onEnd);
    };

    dragHandle.addEventListener("pointerdown", (e) => startMoveDrag(e, dragHandle));
    miniDrag.addEventListener("pointerdown", (e) =>
      startMoveDrag(e, miniDrag, {
        onClickWithoutDrag: () => this._setPiPCollapsed(false),
      }),
    );

    // Drag from any empty space in the top bar (not on buttons/tabs).
    topbar.addEventListener("pointerdown", (e) => {
      if (!canFloatDrag() || e.button !== 0) return;
      if (e.target.closest("button, input, select, .tab-item, #pip-drag-handle, #more-menu")) return;
      startMoveDrag(e, topbar);
    });

    // Double-click empty top bar or drag handle while floating to toggle Compact <-> Expanded.
    const toggleSize = (e) => {
      if (!canFloatDrag()) return;
      if (e.target.closest("button, input, select, .tab-item, #more-menu")) return;
      if (this.isBubble) {
        this._postToBubbleParent({ type: "bubble_toggle_size" });
        return;
      }
      if (!this.pipChromeWinId) return;
      const expanded = this.pipWin.outerWidth > 700;
      const nextW = expanded ? 560 : 860;
      const nextH = expanded ? 360 : 520;
      this.pipWidth = nextW;
      this.pipHeight = nextH;
      this._queuePiPBounds({ width: nextW, height: nextH });
      this._saveSettings({ pipWidth: nextW, pipHeight: nextH });
    };
    topbar.addEventListener("dblclick", toggleSize);
    dragHandle.addEventListener("dblclick", toggleSize);

    // Bonus: Alt/Option + Drag anywhere on the terminal area moves the floating window/bubble too.
    wrap.addEventListener(
      "pointerdown",
      (e) => {
        if (canFloatDrag() && e.altKey && e.button === 0) {
          startMoveDrag(e, wrap);
        }
      },
      true,
    );

    // Effortless bottom-right corner resize grip while floating (both Bubble & PiP).
    resizeGrip.addEventListener("pointerdown", (e) => {
      if (!canFloatDrag() || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (this.isBubble) {
        try {
          resizeGrip.setPointerCapture(e.pointerId);
        } catch {}
        this._postToBubbleParent({ type: "bubble_resize_start", screenX: e.screenX, screenY: e.screenY });
        const onMove = (ev) => {
          this._postToBubbleParent({ type: "bubble_resize_move", screenX: ev.screenX, screenY: ev.screenY });
        };
        const onEnd = (ev) => {
          resizeGrip.removeEventListener("pointermove", onMove);
          resizeGrip.removeEventListener("pointerup", onEnd);
          resizeGrip.removeEventListener("pointercancel", onEnd);
          try {
            resizeGrip.releasePointerCapture(ev.pointerId);
          } catch {}
          this._postToBubbleParent({ type: "bubble_resize_end" });
          this.browserIME.focus();
        };
        resizeGrip.addEventListener("pointermove", onMove);
        resizeGrip.addEventListener("pointerup", onEnd);
        resizeGrip.addEventListener("pointercancel", onEnd);
        return;
      }

      const pipWin = this.pipWin;
      const startScreenX = e.screenX;
      const startScreenY = e.screenY;
      const startW = pipWin.outerWidth;
      const startH = pipWin.outerHeight;
      let lastW = startW;
      let lastH = startH;

      try {
        resizeGrip.setPointerCapture(e.pointerId);
      } catch {}

      const onMove = (ev) => {
        lastW = Math.max(280, Math.min(3840, Math.round(startW + (ev.screenX - startScreenX))));
        lastH = Math.max(180, Math.min(2160, Math.round(startH + (ev.screenY - startScreenY))));
        this._queuePiPBounds({ width: lastW, height: lastH });
      };

      const onEnd = (ev) => {
        resizeGrip.removeEventListener("pointermove", onMove);
        resizeGrip.removeEventListener("pointerup", onEnd);
        resizeGrip.removeEventListener("pointercancel", onEnd);
        try {
          resizeGrip.releasePointerCapture(ev.pointerId);
        } catch {}
        this.pipWidth = lastW;
        this.pipHeight = lastH;
        this._saveSettings({ pipWidth: lastW, pipHeight: lastH });
        this.browserIME.focus();
      };

      resizeGrip.addEventListener("pointermove", onMove);
      resizeGrip.addEventListener("pointerup", onEnd);
      resizeGrip.addEventListener("pointercancel", onEnd);
    });
  }

  /**
   * Chrome restricts Document Picture-in-Picture to top-level tabs (rejecting calls
   * from inside chrome.sidePanel). When triggered from Side Panel, hand off cleanly
   * to a tiny pinned tab that opens the true always-on-top PiP window, closes the
   * Side Panel via sidePanel.setOptions (avoiding Chromium's window.close() blank-grey
   * bug), and returns the user straight back to their previous tab.
   */
  async _launchPinnedPiPTab() {
    const api = globalThis.chrome || globalThis.browser;
    if (!api?.tabs?.create) {
      this._openPopupFallback();
      return;
    }
    try {
      const selfTab = api.tabs.getCurrent ? await api.tabs.getCurrent() : null;
      if (selfTab) {
        // Already in a top-level tab yet PiP still failed — fall back to mini popup.
        this._openPopupFallback();
        return;
      }

      // Preserve active SSH host target (never password) across the handoff.
      const pane = this._activePane();
      if (pane?.kind === "ssh" && pane.lastSSH && api.storage?.local) {
        const { alias, host, port, user, key_path, proxy_jump } = pane.lastSSH;
        await api.storage.local.set({
          pendingFloatSSH: {
            ts: Date.now(),
            ssh: { alias, host, port, user, key_path, proxy_jump },
          },
        });
      }

      const activeTabs = api.tabs.query ? await api.tabs.query({ active: true, currentWindow: true }) : [];
      const curTabId = activeTabs?.[0]?.id;
      const base = api.runtime.getURL("terminal.html");
      const suffix = curTabId ? `?float=1&returnTab=${curTabId}` : "?float=1";
      const targetUrl = `${base}${suffix}`;

      // Reuse existing pinned ShellZero launcher tab if one is already open.
      let reused = false;
      try {
        const pinned = await api.tabs.query({ pinned: true, currentWindow: true });
        const existing = pinned.find((t) => typeof t.url === "string" && t.url.startsWith(base));
        if (existing?.id) {
          await api.tabs.update(existing.id, { url: targetUrl, active: true });
          reused = true;
        }
      } catch {}
      if (!reused) {
        await api.tabs.create({
          url: targetUrl,
          pinned: true,
          active: true,
        });
      }
      // Never call window.close() inside Side Panel — ask background worker to close cleanly.
      api.runtime?.sendMessage?.({ type: "close_side_panel" })?.catch?.(() => {});
    } catch {
      this._openPopupFallback();
    }
  }

  _copyStylesToPiP(pipDoc) {
    pipDoc.title = "ShellZero";
    this._applyThemeVarsToDoc(pipDoc);
    applyI18nToDocument(pipDoc);
    for (const sheet of document.styleSheets) {
      try {
        const cssText = [...sheet.cssRules].map((r) => r.cssText).join("\n");
        const style = pipDoc.createElement("style");
        style.textContent = cssText;
        pipDoc.head.appendChild(style);
      } catch {
        if (sheet.href) {
          const link = pipDoc.createElement("link");
          link.rel = "stylesheet";
          link.href = sheet.href;
          link.addEventListener("load", () => {
            this._fitVisiblePanes();
            this._scheduleRender();
          });
          pipDoc.head.appendChild(link);
        }
      }
    }
    if (pipDoc.head.children.length === 0) {
      const link = pipDoc.createElement("link");
      link.rel = "stylesheet";
      link.href = new URL("../styles.css", import.meta.url).href;
      link.addEventListener("load", () => {
        this._fitVisiblePanes();
        this._scheduleRender();
      });
      pipDoc.head.appendChild(link);
    }
  }

  async _setPiPCollapsed(collapsed) {
    const pipWin = this.pipWin;
    if (!pipWin || pipWin.closed) return;
    if (this.pipCollapsed === collapsed) return;

    if (!this.pipChromeWinId) {
      this.pipChromeWinId = await this._resolvePiPChromeWindowId(pipWin);
    }

    const appRoot = $("app-root");
    const scr = pipWin.screen || window.screen;
    const availL = scr?.availLeft ?? 0;
    const availT = scr?.availTop ?? 0;
    const availW = scr?.availWidth ?? 1440;
    const availH = scr?.availHeight ?? 900;

    if (collapsed) {
      const curW = Math.max(280, Math.round(pipWin.outerWidth || this.pipWidth));
      const curH = Math.max(180, Math.round(pipWin.outerHeight || this.pipHeight));
      const curL = Math.round(pipWin.screenX);
      const curT = Math.round(pipWin.screenY);
      this._preCollapseBounds = { left: curL, top: curT, width: curW, height: curH, chipMoved: false };
      this.pipCollapsed = true;
      this._syncMiniChip();
      appRoot?.classList.add("is-collapsed");

      const miniW = 280;
      const miniH = 86;
      // Tuck toward the right edge if currently on the right half of the display.
      const onRightHalf = curL + curW / 2 > availL + availW / 2;
      const miniL = onRightHalf ? Math.max(availL, curL + curW - miniW) : curL;
      this._queuePiPBounds({ left: miniL, top: curT, width: miniW, height: miniH });
    } else {
      const pre = this._preCollapseBounds;
      this.pipCollapsed = false;
      this._preCollapseBounds = null;
      appRoot?.classList.remove("is-collapsed");
      $("pip-mini-dot")?.classList.remove("has-activity");

      const targetW = pre?.width || this.pipWidth;
      const targetH = pre?.height || this.pipHeight;
      let targetL = pre && !pre.chipMoved ? pre.left : Math.round(pipWin.screenX);
      let targetT = pre && !pre.chipMoved ? pre.top : Math.round(pipWin.screenY);
      // Keep expanded terminal comfortably inside visible display bounds.
      targetL = Math.max(availL, Math.min(availL + availW - targetW, targetL));
      targetT = Math.max(availT, Math.min(availT + availH - targetH, targetT));

      this._queuePiPBounds({ left: targetL, top: targetT, width: targetW, height: targetH });
      for (const r of this.renderers) r?.invalidate();
      setTimeout(() => {
        this._fitVisiblePanes();
        this._scheduleRender();
        this.browserIME.focus();
      }, 60);
    }
  }

  _enterPiP(pipWin) {
    if (!pipWin) return;
    this.pipWin = pipWin;
    this.pipChromeWinId = null;
    this.pipCollapsed = false;
    this._preCollapseBounds = null;
    this._pipEnteredAt = Date.now();
    this._pendingWinBounds = null;
    this._winUpdateInFlight = false;
    this.draggingPaneIdx = -1;
    const pipDoc = pipWin.document;
    this._copyStylesToPiP(pipDoc);

    const launchCard = $("float-launch-card");
    if (launchCard) launchCard.hidden = true;

    const appRoot = $("app-root");
    const placeholder = document.getElementById("pip-placeholder");
    appRoot.classList.add("is-floating");
    appRoot.classList.remove("is-collapsed");
    pipDoc.body.append(appRoot);
    if (placeholder) placeholder.hidden = false;

    this._attachWindowContext(pipDoc, pipWin);
    this._syncMiniChip();

    const btnFloat = $("btn-float");
    if (btnFloat) {
      btnFloat.classList.add("active");
      btnFloat.title = t("tip_dock");
    }

    pipWin.addEventListener("pagehide", () => {
      this._dockFromPiP(false);
    });

    // Identify the underlying Chrome window ID for smooth 60fps topbar drag & corner resize,
    // and restore the user's last floating position clamped to the current display.
    this._resolvePiPChromeWindowId(pipWin).then((winId) => {
      if (!winId || this.pipWin !== pipWin || pipWin.closed) return;
      this.pipChromeWinId = winId;
      const patch = {};
      if (typeof this.pipLeft === "number" && typeof this.pipTop === "number") {
        const scr = pipWin.screen || window.screen;
        const minL = scr?.availLeft ?? 0;
        const maxL = minL + (scr?.availWidth ?? 1440) - 160;
        const minT = scr?.availTop ?? 0;
        const maxT = minT + (scr?.availHeight ?? 900) - 120;
        patch.left = Math.max(minL, Math.min(maxL, this.pipLeft));
        patch.top = Math.max(minT, Math.min(maxT, this.pipTop));
      }
      if (pipWin.outerHeight < this.pipHeight - 30) {
        patch.width = this.pipWidth;
        patch.height = this.pipHeight;
      }
      if (Object.keys(patch).length > 0) {
        this._queuePiPBounds(patch);
      }
    });

    if (this.returnTabId) {
      const tabToRestore = this.returnTabId;
      this.returnTabId = null;
      const api = globalThis.chrome || globalThis.browser;
      api?.tabs?.update?.(tabToRestore, { active: true })?.catch?.(() => {});
    }

    if (!this.bridge.isConnected()) {
      this._showSetupCard();
    } else {
      this._showToast(t("toast_pip_hint"));
    }
    pipWin.focus();
    this.browserIME.focus();
  }

  _dockFromPiP(closeWindow = false) {
    const pipWin = this.pipWin;
    if (!pipWin) return;
    this.pipWin = null;
    this.pipChromeWinId = null;
    this.pipCollapsed = false;
    this._preCollapseBounds = null;
    this._pendingWinBounds = null;
    this._winUpdateInFlight = false;
    this.draggingPaneIdx = -1;

    const appRoot = pipWin.document.getElementById("app-root") || document.getElementById("app-root");
    const placeholder = document.getElementById("pip-placeholder");
    if (appRoot) {
      appRoot.classList.remove("is-floating", "is-dragging", "is-collapsed");
      if (appRoot.parentNode !== document.body) {
        document.body.insertBefore(appRoot, placeholder);
      }
    }
    $("pip-mini-dot")?.classList.remove("has-activity");
    if (placeholder) placeholder.hidden = true;

    this._attachWindowContext(document, window);

    const btnFloat = $("btn-float");
    if (btnFloat) {
      btnFloat.classList.remove("active");
      btnFloat.title = t("tip_float");
    }

    if (closeWindow && !pipWin.closed) {
      try {
        pipWin.close();
      } catch {}
    }
    this.browserIME.focus();
  }

  _openPopupFallback() {
    const api = globalThis.chrome || globalThis.browser;
    if (api?.windows?.create) {
      api.windows.create({
        url: api.runtime.getURL("terminal.html"),
        type: "popup",
        width: this.pipWidth,
        height: this.pipHeight,
      });
    } else {
      window.open(
        window.location.href,
        "shellzero_float",
        `popup,width=${this.pipWidth},height=${this.pipHeight}`,
      );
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
    const pane = this._activePane();
    pane?.term.searchClear();
    this.searchMatches = [];
    this.searchActiveIdx = -1;
    this.searchTotal = 0;
    this.searchGlobalIdx = -1;
    for (const r of this.renderers) r.setSearchHighlights([], -1);
    this._scheduleRender();
    this.browserIME.focus();
  }

  _runFullSearch() {
    const pane = this._activePane();
    const q = $("search-input").value;
    if (!pane || !q) {
      pane?.term.searchClear();
      this.searchTotal = 0;
      this.searchGlobalIdx = -1;
      this.searchMatches = [];
      this.searchActiveIdx = -1;
      $("search-count").textContent = "0/0";
      for (const r of this.renderers) r.setSearchHighlights([], -1);
      this._scheduleRender();
      return;
    }
    const stats = pane.term.searchStart(q);
    this.searchTotal = stats.total;
    this.searchGlobalIdx = stats.selectedIndex;
    this._activeRenderer().invalidate();
    this._renderNow();
  }

  _refreshSearchMatches(snap, resetIdx) {
    const q = $("search-input").value;
    const r = this._activeRenderer();
    this.searchMatches = r.findMatchesInSnapshot(snap, q);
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
    r.setSearchHighlights(this.searchMatches, this.searchActiveIdx);
  }

  _stepSearch(delta) {
    const pane = this._activePane();
    if (!pane) return;
    if (this.searchTotal > 0) {
      const stats = delta > 0 ? pane.term.searchNext() : pane.term.searchPrev();
      this.searchTotal = stats.total;
      this.searchGlobalIdx = stats.selectedIndex;
      this._activeRenderer().invalidate();
      this._renderNow();
      return;
    }
    if (this.searchMatches.length === 0) return;
    this.searchActiveIdx = (this.searchActiveIdx + delta + this.searchMatches.length) % this.searchMatches.length;
    $("search-count").textContent = `${this.searchActiveIdx + 1}/${this.searchMatches.length}`;
    this._activeRenderer().setSearchHighlights(this.searchMatches, this.searchActiveIdx);
    this._scheduleRender();
  }

  _clearActiveScreen() {
    const pane = this._activePane();
    if (!pane) return;
    pane.term.write("\x1b[2J\x1b[3J\x1b[H");
    this._sendInputToActive(new Uint8Array([0x0c]));
    this._activeRenderer().invalidate();
    this._scheduleRender();
  }

  _zoomFont(delta) {
    this.fontSize = delta === 0 ? 13 : Math.max(9, Math.min(26, this.fontSize + delta));
    for (const r of this.renderers) r.setFontSize(this.fontSize);
    const fv = $("menu-font-val");
    if (fv) fv.textContent = String(this.fontSize);
    this._saveSettings({ fontSize: this.fontSize });
    this._fitVisiblePanes();
    this._scheduleRender();
    this.browserIME.focus();
  }

  _sendMouseSGR(btn, col, row, pressed) {
    const suffix = pressed ? "M" : "m";
    this._sendInputToActive(new TextEncoder().encode(`\x1b[<${btn};${col + 1};${row + 1}${suffix}`));
  }

  _copySelection() {
    const pane = this._activePane();
    const r = this._activeRenderer();
    const text = r.extractSelectedText(pane?.lastSnap);
    if (!text) return false;
    this._clipboard()?.writeText(text).then(() => this._showToast(t("toast_copied"))).catch(() => {});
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

  _bindDragDrop() {
    const wrap = $("terminal-wrap");
    let dragDepth = 0;

    wrap.addEventListener("dragenter", (e) => {
      e.preventDefault();
      dragDepth++;
      wrap.classList.add("drag-over");
    });

    wrap.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });

    wrap.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) wrap.classList.remove("drag-over");
    });

    wrap.addEventListener("drop", (e) => {
      e.preventDefault();
      dragDepth = 0;
      wrap.classList.remove("drag-over");
      this.browserIME.focus();
      const dt = e.dataTransfer;
      if (!dt) return;

      let insertText = "";
      if (dt.files && dt.files.length > 0) {
        const quoted = [...dt.files].map((f) => shellQuoteArg(f.path || f.name));
        insertText = quoted.join(" ") + " ";
      } else {
        insertText = dt.getData("text/uri-list") || dt.getData("text/plain") || "";
      }
      if (!insertText) return;
      const pane = this._activePane();
      const bracketed = Boolean(pane?.term.getMode(MODE_BRACKETED_PASTE, false));
      const encoded = this.imeState.encodePaste(insertText, bracketed);
      this._sendInputToActive(encoded);
      this._showToast(t("toast_dropped"));
    });
  }

  _bindPaneEvents() {
    for (let idx = 0; idx < 2; idx++) {
      const paneEl = this.paneEls[idx];
      const canvas = this.canvases[idx];
      const renderer = this.renderers[idx];

      paneEl.addEventListener("mousedown", (e) => {
        if (!$("more-menu").hidden) this._closeMoreMenu();
        if (e.target !== canvas && e.target !== paneEl) return;
        if (e.button !== 0) return;
        if (e.altKey && (this.isBubble || (this.pipWin && !this.pipWin.closed))) return;
        e.preventDefault();
        this._focusPane(idx);

        const tab = this._activeTab();
        const pane = tab?.panes[idx];
        if (!pane) return;

        const rect = canvas.getBoundingClientRect();
        const pos = renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, pane.cols, pane.rows);

        if (e.metaKey || e.ctrlKey) {
          const url = renderer.urlAtCell(pane.lastSnap, pos.col, pos.row);
          if (url) {
            this._openURL(url);
            return;
          }
        }

        if (!e.shiftKey && pane.term.isMouseTracking()) {
          this._sendMouseSGR(0, pos.col, pos.row, true);
          return;
        }

        if (e.detail === 2) {
          const bounds = renderer.wordBoundsAt(pane.lastSnap, pos.col, pos.row);
          if (bounds) {
            renderer.setSelection({
              startCol: bounds.startCol,
              startRow: pos.row,
              endCol: bounds.endCol,
              endRow: pos.row,
            });
            if (this.copyOnSelect) this._copySelection();
            this._scheduleRender();
          }
          return;
        }
        if (e.detail >= 3) {
          const bounds = renderer.lineBoundsAt(pane.lastSnap, pos.row);
          if (bounds) {
            renderer.setSelection({
              startCol: bounds.startCol,
              startRow: pos.row,
              endCol: bounds.endCol,
              endRow: pos.row,
            });
            if (this.copyOnSelect) this._copySelection();
            this._scheduleRender();
          }
          return;
        }

        this.draggingPaneIdx = idx;
        renderer.setSelection({
          startCol: pos.col,
          startRow: pos.row,
          endCol: pos.col,
          endRow: pos.row,
        });
        this._scheduleRender();
      });

      paneEl.addEventListener("mousemove", (e) => {
        if (this.draggingPaneIdx !== -1) return;
        const tab = this._activeTab();
        const pane = tab?.panes[idx];
        if (!pane) return;
        if (e.metaKey || e.ctrlKey) {
          const rect = canvas.getBoundingClientRect();
          const pos = renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, pane.cols, pane.rows);
          $("terminal-wrap").classList.toggle("link-hover", Boolean(renderer.urlAtCell(pane.lastSnap, pos.col, pos.row)));
        } else {
          $("terminal-wrap").classList.remove("link-hover");
        }
      });

      paneEl.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this._focusPane(idx);
        if (this._copySelection()) {
          renderer.setSelection(null);
          this._scheduleRender();
        } else {
          this.browserIME.pasteFromClipboard();
        }
      });

      paneEl.addEventListener("click", (e) => {
        if (e.target === canvas || e.target === paneEl) {
          this._focusPane(idx);
        }
      });

      paneEl.addEventListener(
        "wheel",
        (e) => {
          const tab = this._activeTab();
          const pane = tab?.panes[idx];
          if (!pane) return;
          e.preventDefault();
          if (!e.shiftKey && pane.term.isMouseTracking()) {
            this._focusPane(idx);
            const rect = canvas.getBoundingClientRect();
            const pos = renderer.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, pane.cols, pane.rows);
            this._sendMouseSGR(e.deltaY > 0 ? 65 : 64, pos.col, pos.row, true);
            return;
          }
          pane.term.scrollViewport(SCROLL_DELTA, e.deltaY > 0 ? 3 : -3);
          this._scheduleRender();
        },
        { passive: false },
      );
    }

    this._onWinMouseMove = (e) => {
      const idx = this.draggingPaneIdx;
      if (idx === -1) return;
      const tab = this._activeTab();
      const pane = tab?.panes[idx];
      if (!pane) return;
      const rect = this.canvases[idx].getBoundingClientRect();
      const r = this.renderers[idx];
      const pos = r.pixelToCell(e.clientX - rect.left, e.clientY - rect.top, pane.cols, pane.rows);
      if (r.selection) {
        r.selection.endCol = pos.col;
        r.selection.endRow = pos.row;
        r.invalidate();
        this._scheduleRender();
      }
    };

    this._onWinMouseUp = (e) => {
      const pane = this._activePane();
      if (pane && this.draggingPaneIdx === -1 && !e.shiftKey && e.button === 0 && pane.term.isMouseTracking()) {
        const idx = this._activeTab()?.activePaneIdx || 0;
        const rect = this.canvases[idx].getBoundingClientRect();
        const pos = this.renderers[idx].pixelToCell(e.clientX - rect.left, e.clientY - rect.top, pane.cols, pane.rows);
        this._sendMouseSGR(0, pos.col, pos.row, false);
        return;
      }
      if (this.draggingPaneIdx === -1) return;
      const r = this.renderers[this.draggingPaneIdx];
      this.draggingPaneIdx = -1;
      const sel = r.selection;
      if (sel && sel.startCol === sel.endCol && sel.startRow === sel.endRow) {
        r.setSelection(null);
        this._scheduleRender();
      } else if (sel && this.copyOnSelect) {
        this._copySelection();
      }
      this.browserIME.focus();
    };

    this._onWinFocus = () => {
      if (!this._isModalOpen()) this.browserIME.focus();
    };

    this._onWinResize = () => {
      if (this.pipWin && this.activeWin === this.pipWin && !this.pipCollapsed && Date.now() - this._pipEnteredAt > 800) {
        clearTimeout(this._pipResizeTimer);
        this._pipResizeTimer = setTimeout(() => {
          if (!this.pipWin || this.pipWin.closed || this.pipCollapsed) return;
          const w = Math.max(280, Math.min(3840, Math.round(this.pipWin.outerWidth)));
          const h = Math.max(180, Math.min(2160, Math.round(this.pipWin.outerHeight)));
          this.pipWidth = w;
          this.pipHeight = h;
          this._saveSettings({ pipWidth: w, pipHeight: h });
        }, 300);
      }
      this._fitVisiblePanes();
      this._scheduleRender();
    };

    $("ime-input").addEventListener("focus", () => {
      this.focused = true;
      this._resetCursorBlink();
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
    for (const btn of $$(".modal-tab")) {
      btn.classList.toggle("active", btn.dataset.pane === pane);
    }
    for (const el of $$(".modal-pane")) {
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
    $("btn-new").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.bridge.isConnected()) {
        this._openLocalTab();
      } else {
        this._showSetupCard();
      }
    });
    $("btn-more").addEventListener("click", (e) => {
      e.stopPropagation();
      this._toggleMoreMenu();
    });
    $("topbar").addEventListener("mousedown", (e) => {
      if (!$("more-menu").hidden && !e.target.closest("#more-menu, #btn-more")) {
        this._closeMoreMenu();
      }
    });
    $("btn-snippets").addEventListener("click", () => this._openSnippetsModal());
    $("btn-sftp")?.addEventListener("click", () => this._openSFTPModal());
    $("btn-tunnels")?.addEventListener("click", () => this._openTunnelsModal());
    $("btn-known-hosts")?.addEventListener("click", () => this._openKnownHostsModal());
    $("btn-ssh-known-hosts")?.addEventListener("click", () => {
      this._hideConnectModal();
      this._openKnownHostsModal();
    });
    $("btn-ssh-reload")?.addEventListener("click", () => {
      if (!this._requireV020Host("ssh_reload")) return;
      this.bridge.reloadSSHHosts(this._nextReqId("rel"));
    });
    $("ssh-search")?.addEventListener("input", (e) => {
      this.sshSearchQuery = e.target.value || "";
      this._renderPinnedSSH();
      this._renderRecentSSH();
      this._populateSSHHosts(this.bridge.sshHosts);
    });
    $("btn-reconnect-now")?.addEventListener("click", () => {
      const pane = this._activePane();
      if (pane && pane.ended) this._reconnectPane(pane);
    });
    $("btn-reconnect-dismiss")?.addEventListener("click", () => {
      const pane = this._activePane();
      if (pane) this.reconnectDismissedFor.add(pane.sessionId);
      this._syncReconnectBanner();
    });
    this._bindSshToolsUI();
    $("btn-export-log").addEventListener("click", () => {
      this._closeMoreMenu();
      this._exportActiveLog();
    });
    $("btn-split").addEventListener("click", () => {
      this._closeMoreMenu();
      this._splitActiveTab();
    });
    $("btn-close-split").addEventListener("click", () => this._closeSplitPane());
    $("btn-ssh").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.bridge.isConnected()) {
        this._showConnectModal("ssh");
      } else {
        this._showSetupCard();
      }
    });
    $("host-status").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.bridge.isConnected()) {
        this._showConnectModal("ssh");
      } else {
        this._showSetupCard();
      }
    });
    $("btn-menu-host").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.bridge.isConnected()) {
        this._showConnectModal("host");
      } else {
        this._showSetupCard();
      }
    });
    $("btn-modal-close").addEventListener("click", () => this._hideConnectModal());

    // 10-Second Setup Overlay Controls
    for (const b of $$("[data-os]")) {
      b.addEventListener("click", () => {
        this.setupOS = b.dataset.os;
        this._syncSetupUI();
      });
    }
    for (const b of $$("[data-src]")) {
      b.addEventListener("click", () => {
        this.setupSource = b.dataset.src;
        this._syncSetupUI();
      });
    }
    $("btn-setup-copy").addEventListener("click", () => {
      const cmd = this._installCommand();
      this._clipboard()
        ?.writeText(cmd)
        .then(() => {
          $("btn-setup-copy").textContent = t("setup_copied");
          this._showToast(t("toast_setup_copied"));
          this._startAutoDetectPoll();
          setTimeout(() => {
            $("btn-setup-copy").textContent = t("setup_copy");
          }, 2600);
        })
        .catch(() => this._showToast(t("toast_clipboard_denied")));
    });
    $("btn-setup-check").addEventListener("click", () => {
      $("setup-wait-text").textContent = t("setup_checking");
      this.bridge.connectNative();
      setTimeout(() => {
        if (!this.bridge.isConnected()) {
          $("setup-wait-text").textContent = t("setup_not_found");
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

    for (const btn of $$(".modal-tab")) {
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

    for (const dot of $$("[data-pin-color]")) {
      dot.addEventListener("click", () => {
        this.sshPinColor = dot.dataset.pinColor || PIN_TAG_COLORS[0];
        for (const d of $$("[data-pin-color]")) {
          d.classList.toggle("active", d.dataset.pinColor === this.sshPinColor);
        }
      });
    }

    $("btn-ssh-pin").addEventListener("click", () => {
      this._pinSSHHost({
        label: $("ssh-label").value,
        color: this.sshPinColor,
        alias: $("ssh-alias-select").value,
        host: $("ssh-host").value,
        port: $("ssh-port").value,
        user: $("ssh-user").value,
        key_path: $("ssh-key").value,
        proxy_jump: $("ssh-jump").value,
      });
    });

    $("ssh-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const opts = {
        label: $("ssh-label").value.trim(),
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

    // Snippets & Macros Modal
    $("btn-snippets-close").addEventListener("click", () => this._closeSnippetsModal());
    $("btn-snippet-new").addEventListener("click", () => this._showSnippetForm(null));
    $("btn-snippet-cancel").addEventListener("click", () => {
      $("snippet-form").hidden = true;
      this._editingSnippetId = null;
    });
    $("snippet-search").addEventListener("input", () => this._renderSnippets());
    $("snippet-form").addEventListener("submit", (e) => {
      e.preventDefault();
      this._saveSnippet({
        name: $("snippet-name").value,
        command: $("snippet-cmd").value,
        autoRun: $("snippet-autorun").checked,
      });
    });
    $("snippets-modal").addEventListener("mousedown", (e) => {
      if (e.target === $("snippets-modal")) this._closeSnippetsModal();
    });
    $("snippets-modal").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeSnippetsModal();
      }
    });

    $("btn-copy-install").addEventListener("click", () => {
      const cmd = $("host-install-cmd").value;
      this._clipboard()?.writeText(cmd).then(() => this._showToast(t("toast_install_copied"))).catch(() => {});
    });

    $("btn-copy-ws-cmd").addEventListener("click", () => {
      const cmd = $("ws-run-cmd").value;
      this._clipboard()?.writeText(cmd).then(() => this._showToast(t("toast_host_copied"))).catch(() => {});
    });

    $("btn-ws-paste-connect").addEventListener("click", async () => {
      $("ws-error").textContent = "";
      try {
        const clip = await this._clipboard().readText();
        const url = extractWebSocketURL(clip);
        if (!url) {
          $("ws-error").textContent = t("ws_err_no_url");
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

    $("btn-scroll-bottom").addEventListener("click", () => {
      const pane = this._activePane();
      if (pane) {
        pane.term.scrollViewport(SCROLL_BOTTOM);
        this._scheduleRender();
      }
      this.browserIME.focus();
    });

    // In-terminal search controls
    $("btn-search").addEventListener("click", () => {
      this._closeMoreMenu();
      this._openSearch();
    });
    $("btn-search-close").addEventListener("click", () => this._closeSearch());
    $("btn-search-prev").addEventListener("click", () => this._stepSearch(-1));
    $("btn-search-next").addEventListener("click", () => this._stepSearch(1));
    $("search-input").addEventListener("input", () => this._runFullSearch());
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
      const ref = this.panesBySession.get(prompt.id);
      if (ref?.pane.lastSSH) {
        this.bridge.openSSH(ref.pane.sessionId, {
          ...ref.pane.lastSSH,
          trust_fingerprint: prompt.fingerprint,
          save_host_key: saveKey,
          cols: ref.pane.cols,
          rows: ref.pane.rows,
        });
      }
      this.browserIME.focus();
    });

    // Customize ShellZero Studio (Appearance / Terminal / Floating)
    const themeGrid = $("theme-grid");
    if (themeGrid && themeGrid.children.length === 0) {
      for (const key of THEME_ORDER) {
        const t = THEMES[key];
        const card = activeDoc.createElement("button");
        card.type = "button";
        card.className = "theme-card";
        card.dataset.themeKey = key;

        const sw = activeDoc.createElement("span");
        sw.className = "theme-swatch";
        sw.style.background = t.bg;

        const swBar = activeDoc.createElement("span");
        swBar.className = "theme-swatch-bar";
        swBar.style.background = t.ui.bar;

        const swBody = activeDoc.createElement("span");
        swBody.className = "theme-swatch-body";

        const swDot = activeDoc.createElement("span");
        swDot.className = "theme-swatch-dot";
        swDot.style.background = t.ui.accent;

        const swLine = activeDoc.createElement("span");
        swLine.className = "theme-swatch-line";
        swLine.style.background = t.fg;

        swBody.append(swDot, swLine);
        sw.append(swBar, swBody);

        const nm = activeDoc.createElement("span");
        nm.className = "theme-name";
        nm.textContent = t.name.replace(/^ShellZero\s+/, "");

        card.append(sw, nm);
        card.addEventListener("click", () => {
          this._applyTheme(key);
          this._saveSettings({ theme: key });
          syncSettingsModal();
          this._scheduleRender();
        });
        themeGrid.appendChild(card);
      }
    }

    const accentWrap = $("accent-swatches");
    if (accentWrap && accentWrap.children.length === 0) {
      for (const preset of ACCENT_PRESETS) {
        const dot = activeDoc.createElement("button");
        dot.type = "button";
        dot.className = preset.id ? "accent-dot" : "accent-dot auto-dot";
        dot.dataset.accentHex = preset.id;
        dot.title = preset.label;
        dot.setAttribute("aria-label", preset.label);
        if (preset.id) dot.style.background = preset.id;
        dot.addEventListener("click", () => {
          this.accentColor = preset.id;
          this._applyTheme(this.theme);
          this._saveSettings({ accentColor: this.accentColor });
          syncSettingsModal();
          this._scheduleRender();
        });
        accentWrap.appendChild(dot);
      }
    }

    const updateFontPreview = () => {
      const prev = $("font-preview");
      if (!prev) return;
      const t = THEMES[this.theme] || THEMES.dark;
      const stack = this.fontFamily
        ? `"${this.fontFamily.replace(/"/g, "")}", ui-monospace, SFMono-Regular, Menlo, monospace`
        : "ui-monospace, SFMono-Regular, Menlo, monospace";
      prev.style.fontFamily = stack;
      prev.style.fontSize = `${this.fontSize}px`;
      prev.style.lineHeight = String(this.lineHeightRatio);
      prev.style.background = t.bg;
      prev.style.color = t.fg;
    };

    const syncSettingsModal = () => {
      const tObj = THEMES[this.theme] || THEMES.dark;
      const langSel = $("set-language");
      if (langSel) langSel.value = this.language;
      for (const card of $$("[data-theme-key]")) {
        card.classList.toggle("active", card.dataset.themeKey === this.theme);
      }
      for (const dot of $$("[data-accent-hex]")) {
        dot.classList.toggle("active", dot.dataset.accentHex === this.accentColor);
      }
      const customPicker = $("set-accent-custom");
      if (customPicker) customPicker.value = normalizeHexColor(this.accentColor) || tObj.ui.accent;

      $("set-font-family").value = this.fontFamily;
      $("set-font-size").value = String(this.fontSize);
      $("val-font-size").textContent = `${this.fontSize} px`;
      $("set-line-height").value = String(this.lineHeightRatio);
      $("val-line-height").textContent = `${this.lineHeightRatio.toFixed(2)}×`;
      $("set-padding").value = String(this.padding);
      $("val-padding").textContent = `${this.padding} px`;
      updateFontPreview();

      for (const btn of $$("[data-cursor]")) {
        btn.classList.toggle("active", btn.dataset.cursor === this.cursorStyle);
      }
      for (const btn of $$("[data-input-mode]")) {
        btn.classList.toggle("active", btn.dataset.inputMode === this.defaultInputMode);
      }
      $("set-cursor-blink").checked = this.cursorBlink;
      $("set-copy-select").checked = this.copyOnSelect;
      $("set-osc52").checked = this.osc52Enabled;

      $("set-bubble-enabled").checked = this.bubbleEnabled;
      $("set-opacity").value = String(this.bubbleOpacity);
      $("val-opacity").textContent = `${this.bubbleOpacity}%`;
      $("set-blur").value = String(this.bubbleBlur);
      $("val-blur").textContent = this.bubbleBlur === 0 ? t("state_off") : `${this.bubbleBlur} px`;
      for (const btn of $$("[data-orb-size]")) {
        btn.classList.toggle("active", Number(btn.dataset.orbSize) === this.bubbleOrbSize);
      }
      for (const btn of $$("[data-panel-preset]")) {
        btn.classList.toggle("active", btn.dataset.panelPreset === this.bubblePanelPreset);
      }
      const pwIn = $("set-panel-w");
      const phIn = $("set-panel-h");
      if (pwIn && activeDoc.activeElement !== pwIn) pwIn.value = String(this.bubblePanelW);
      if (phIn && activeDoc.activeElement !== phIn) phIn.value = String(this.bubblePanelH);
      $("set-quick-keys").checked = this.showQuickKeys;
    };
    this._syncSettingsModalFn = syncSettingsModal;

    const applyTypographyLive = () => {
      this.fontFamily = $("set-font-family").value.trim();
      this.fontSize = Math.max(9, Math.min(26, parseInt($("set-font-size").value, 10) || 13));
      this.lineHeightRatio = Math.max(1.0, Math.min(1.5, parseFloat($("set-line-height").value) || 1.15));
      this.padding = Math.max(4, Math.min(22, parseInt($("set-padding").value, 10) || 10));

      $("val-font-size").textContent = `${this.fontSize} px`;
      $("val-line-height").textContent = `${this.lineHeightRatio.toFixed(2)}×`;
      $("val-padding").textContent = `${this.padding} px`;
      const fv = $("menu-font-val");
      if (fv) fv.textContent = String(this.fontSize);
      updateFontPreview();

      for (const r of this.renderers) {
        r.setFontOptions({
          family: this.fontFamily,
          size: this.fontSize,
          lineHeightRatio: this.lineHeightRatio,
        });
        r.setAppearance({ padding: this.padding });
      }
      this._saveSettings({
        fontFamily: this.fontFamily,
        fontSize: this.fontSize,
        lineHeightRatio: this.lineHeightRatio,
        padding: this.padding,
      });
      this._fitVisiblePanes();
      this._scheduleRender();
    };

    const showSettingsTab = (tabName) => {
      for (const btn of $$("[data-stab]")) {
        btn.classList.toggle("active", btn.dataset.stab === tabName);
      }
      for (const pane of $$(".settings-pane")) {
        pane.hidden = pane.id !== `stab-${tabName}`;
      }
    };
    for (const btn of $$("[data-stab]")) {
      btn.addEventListener("click", () => showSettingsTab(btn.dataset.stab));
    }

    $("btn-settings").addEventListener("click", () => {
      this._closeMoreMenu();
      syncSettingsModal();
      $("settings-modal").hidden = false;
    });
    const closeSettings = () => {
      $("settings-modal").hidden = true;
      this.browserIME.focus();
    };
    $("btn-settings-close").addEventListener("click", closeSettings);
    $("btn-settings-done").addEventListener("click", closeSettings);
    $("settings-modal").addEventListener("mousedown", (e) => {
      if (e.target === $("settings-modal")) closeSettings();
    });
    $("settings-modal").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSettings();
      }
    });

    $("set-language")?.addEventListener("change", (e) => {
      this._applyLanguage(e.target.value).then(() => {
        this._saveSettings({ language: this.language });
      });
    });

    $("set-accent-custom").addEventListener("input", (e) => {
      const hex = normalizeHexColor(e.target.value);
      if (!hex) return;
      this.accentColor = hex;
      this._applyTheme(this.theme);
      this._saveSettings({ accentColor: hex });
      for (const dot of $$("[data-accent-hex]")) {
        dot.classList.toggle("active", dot.dataset.accentHex === hex);
      }
      this._scheduleRender();
    });

    $("set-font-family").addEventListener("change", applyTypographyLive);
    $("set-font-family").addEventListener("input", applyTypographyLive);
    $("set-font-size").addEventListener("input", applyTypographyLive);
    $("set-line-height").addEventListener("input", applyTypographyLive);
    $("set-padding").addEventListener("input", applyTypographyLive);

    for (const btn of $$("[data-cursor]")) {
      btn.addEventListener("click", () => {
        this.cursorStyle = btn.dataset.cursor;
        this._applyTheme(this.theme);
        this._saveSettings({ cursorStyle: this.cursorStyle });
        syncSettingsModal();
        this._scheduleRender();
      });
    }

    for (const btn of $$("[data-input-mode]")) {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.inputMode === INPUT_MODE_RAW ? INPUT_MODE_RAW : INPUT_MODE_COMPOSE;
        this.defaultInputMode = mode;
        const flushed = this.imeState.setMode(mode);
        if (flushed) this._sendInputToActive(flushed);
        this._syncInputModeUI();
        this._saveSettings({ defaultInputMode: mode });
        syncSettingsModal();
      });
    }

    $("set-cursor-blink").addEventListener("change", (e) => {
      this.cursorBlink = Boolean(e.target.checked);
      this._startCursorBlink();
      this._saveSettings({ cursorBlink: this.cursorBlink });
    });

    $("set-copy-select").addEventListener("change", (e) => {
      this.copyOnSelect = Boolean(e.target.checked);
      this._saveSettings({ copyOnSelect: this.copyOnSelect });
    });

    $("set-osc52").addEventListener("change", (e) => {
      this.osc52Enabled = Boolean(e.target.checked);
      this._saveSettings({ osc52Enabled: this.osc52Enabled });
    });

    $("set-bubble-enabled").addEventListener("change", (e) => {
      this._toggleBubbleMode(Boolean(e.target.checked));
    });

    $("set-opacity").addEventListener("input", (e) => {
      const val = Math.max(25, Math.min(100, parseInt(e.target.value, 10) || 96));
      this.bubbleOpacity = val;
      $("val-opacity").textContent = `${val}%`;
      this._applyTheme(this.theme);
      this._saveSettings({ bubbleOpacity: val });
      this._scheduleRender();
    });

    $("set-blur").addEventListener("input", (e) => {
      const val = Math.max(0, Math.min(24, parseInt(e.target.value, 10) || 0));
      this.bubbleBlur = val;
      $("val-blur").textContent = val === 0 ? t("state_off") : `${val} px`;
      this._saveSettings({ bubbleBlur: val });
    });

    for (const btn of $$("[data-orb-size]")) {
      btn.addEventListener("click", () => {
        const sz = parseInt(btn.dataset.orbSize, 10);
        if (![46, 54, 62].includes(sz)) return;
        this.bubbleOrbSize = sz;
        this._saveSettings({ bubbleOrbSize: sz });
        syncSettingsModal();
        this._showToast(t("toast_orb_size", { size: btn.textContent }));
      });
    }

    for (const btn of $$("[data-panel-preset]")) {
      btn.addEventListener("click", () => {
        const key = btn.dataset.panelPreset;
        if (key === "max") {
          this.bubblePanelPreset = "max";
          this._saveSettings({ bubblePanelPreset: "max" });
          syncSettingsModal();
          this._showToast(t("toast_win_full"));
          return;
        }
        const dims = PANEL_PRESETS[key];
        if (!dims) return;
        this.bubblePanelPreset = key;
        this.bubblePanelW = dims.w;
        this.bubblePanelH = dims.h;
        this._saveSettings({ bubblePanelPreset: key, bubblePanelW: dims.w, bubblePanelH: dims.h });
        syncSettingsModal();
        this._showToast(t("toast_win_size", { w: dims.w, h: dims.h }));
      });
    }

    const applyCustomPanelSize = () => {
      const w = Math.max(260, Math.min(3840, parseInt($("set-panel-w").value, 10) || this.bubblePanelW));
      const h = Math.max(160, Math.min(2160, parseInt($("set-panel-h").value, 10) || this.bubblePanelH));
      this.bubblePanelW = w;
      this.bubblePanelH = h;
      $("set-panel-w").value = String(w);
      $("set-panel-h").value = String(h);
      this.bubblePanelPreset = "custom";
      for (const btn of $$("[data-panel-preset]")) {
        btn.classList.remove("active");
      }
      this._saveSettings({ bubblePanelPreset: "custom", bubblePanelW: w, bubblePanelH: h });
    };
    $("set-panel-w").addEventListener("change", applyCustomPanelSize);
    $("set-panel-h").addEventListener("change", applyCustomPanelSize);

    $("set-quick-keys").addEventListener("change", (e) => {
      this._applyQuickKeys(Boolean(e.target.checked));
      this._saveSettings({ showQuickKeys: this.showQuickKeys });
      this._fitVisiblePanes();
      this._scheduleRender();
    });

    $("btn-settings-export").addEventListener("click", () => {
      const payload = {
        shellzero_settings: 1,
        language: this.language,
        theme: this.theme,
        accentColor: this.accentColor,
        fontFamily: this.fontFamily,
        fontSize: this.fontSize,
        lineHeightRatio: this.lineHeightRatio,
        padding: this.padding,
        cursorStyle: this.cursorStyle,
        cursorBlink: this.cursorBlink,
        copyOnSelect: this.copyOnSelect,
        osc52Enabled: this.osc52Enabled,
        defaultInputMode: this.defaultInputMode,
        bubbleOpacity: this.bubbleOpacity,
        bubbleBlur: this.bubbleBlur,
        bubbleOrbSize: this.bubbleOrbSize,
        bubblePanelPreset: this.bubblePanelPreset,
        bubblePanelW: this.bubblePanelW,
        bubblePanelH: this.bubblePanelH,
        showQuickKeys: this.showQuickKeys,
        pinnedSSH: this.pinnedSSH.map((p) => this._sanitizeSSHPin(p)),
        snippets: this.snippets.map((s) => ({
          id: s.id,
          name: s.name,
          command: s.command,
          autoRun: Boolean(s.autoRun),
        })),
      };
      this._clipboard()
        ?.writeText(JSON.stringify(payload, null, 2))
        .then(() => this._showToast(t("toast_settings_copied")))
        .catch(() => this._showToast(t("toast_clipboard_denied")));
    });

    $("btn-settings-import").addEventListener("click", async () => {
      try {
        const raw = await this._clipboard().readText();
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== "object") throw new Error("invalid");
        const patch = {};
        if (typeof obj.language === "string" && (obj.language === "auto" || isSupportedLocale(obj.language))) {
          this.language = obj.language;
          patch.language = obj.language;
        }
        if (typeof obj.theme === "string" && THEMES[obj.theme]) {
          this.theme = obj.theme;
          patch.theme = obj.theme;
        }
        if (typeof obj.accentColor === "string") {
          this.accentColor = normalizeHexColor(obj.accentColor);
          patch.accentColor = this.accentColor;
        }
        if (typeof obj.fontFamily === "string") {
          this.fontFamily = obj.fontFamily.trim().slice(0, 120);
          patch.fontFamily = this.fontFamily;
        }
        if (typeof obj.fontSize === "number" && Number.isFinite(obj.fontSize)) {
          this.fontSize = Math.max(9, Math.min(26, Math.round(obj.fontSize)));
          patch.fontSize = this.fontSize;
        }
        if (typeof obj.lineHeightRatio === "number" && Number.isFinite(obj.lineHeightRatio)) {
          this.lineHeightRatio = Math.max(1.0, Math.min(1.5, Math.round(obj.lineHeightRatio * 20) / 20));
          patch.lineHeightRatio = this.lineHeightRatio;
        }
        if (typeof obj.padding === "number" && Number.isFinite(obj.padding)) {
          this.padding = Math.max(4, Math.min(22, Math.round(obj.padding)));
          patch.padding = this.padding;
        }
        if (obj.cursorStyle === "block" || obj.cursorStyle === "bar" || obj.cursorStyle === "underline") {
          this.cursorStyle = obj.cursorStyle;
          patch.cursorStyle = this.cursorStyle;
        }
        if (typeof obj.cursorBlink === "boolean") {
          this.cursorBlink = obj.cursorBlink;
          patch.cursorBlink = this.cursorBlink;
        }
        if (typeof obj.copyOnSelect === "boolean") {
          this.copyOnSelect = obj.copyOnSelect;
          patch.copyOnSelect = this.copyOnSelect;
        }
        if (typeof obj.osc52Enabled === "boolean") {
          this.osc52Enabled = obj.osc52Enabled;
          patch.osc52Enabled = this.osc52Enabled;
        }
        if (obj.defaultInputMode === INPUT_MODE_COMPOSE || obj.defaultInputMode === INPUT_MODE_RAW) {
          this.defaultInputMode = obj.defaultInputMode;
          this.imeState.setMode(this.defaultInputMode);
          this._syncInputModeUI();
          patch.defaultInputMode = this.defaultInputMode;
        }
        if (typeof obj.bubbleOpacity === "number" && Number.isFinite(obj.bubbleOpacity)) {
          this.bubbleOpacity = Math.max(25, Math.min(100, Math.round(obj.bubbleOpacity)));
          patch.bubbleOpacity = this.bubbleOpacity;
        }
        if (typeof obj.bubbleBlur === "number" && Number.isFinite(obj.bubbleBlur)) {
          this.bubbleBlur = Math.max(0, Math.min(24, Math.round(obj.bubbleBlur)));
          patch.bubbleBlur = this.bubbleBlur;
        }
        if ([46, 54, 62].includes(obj.bubbleOrbSize)) {
          this.bubbleOrbSize = obj.bubbleOrbSize;
          patch.bubbleOrbSize = this.bubbleOrbSize;
        }
        if (typeof obj.bubblePanelPreset === "string" && (PANEL_PRESETS[obj.bubblePanelPreset] || obj.bubblePanelPreset === "max" || obj.bubblePanelPreset === "custom")) {
          this.bubblePanelPreset = obj.bubblePanelPreset;
          patch.bubblePanelPreset = this.bubblePanelPreset;
          if (PANEL_PRESETS[this.bubblePanelPreset]) {
            this.bubblePanelW = PANEL_PRESETS[this.bubblePanelPreset].w;
            this.bubblePanelH = PANEL_PRESETS[this.bubblePanelPreset].h;
            patch.bubblePanelW = this.bubblePanelW;
            patch.bubblePanelH = this.bubblePanelH;
          }
        }
        if (typeof obj.bubblePanelW === "number" && Number.isFinite(obj.bubblePanelW)) {
          this.bubblePanelW = Math.max(260, Math.min(3840, Math.round(obj.bubblePanelW)));
          patch.bubblePanelW = this.bubblePanelW;
        }
        if (typeof obj.bubblePanelH === "number" && Number.isFinite(obj.bubblePanelH)) {
          this.bubblePanelH = Math.max(160, Math.min(2160, Math.round(obj.bubblePanelH)));
          patch.bubblePanelH = this.bubblePanelH;
        }
        if (typeof obj.showQuickKeys === "boolean") {
          this._applyQuickKeys(obj.showQuickKeys);
          patch.showQuickKeys = this.showQuickKeys;
        }
        if (Array.isArray(obj.pinnedSSH)) {
          this.pinnedSSH = obj.pinnedSSH
            .filter((p) => p && typeof p === "object" && (p.host || p.alias))
            .slice(0, 32)
            .map((p) => this._sanitizeSSHPin(p));
          patch.pinnedSSH = this.pinnedSSH;
          this._renderPinnedSSH();
        }
        if (Array.isArray(obj.snippets)) {
          this.snippets = obj.snippets
            .filter((s) => s && typeof s.name === "string" && typeof s.command === "string" && s.name.trim() && s.command.trim())
            .slice(0, 80)
            .map((s, idx) => ({
              id: typeof s.id === "string" && s.id ? s.id : `imp_${idx}`,
              name: s.name.trim().slice(0, 48),
              command: s.command.replace(/\r\n?/g, "\n").trimEnd(),
              autoRun: Boolean(s.autoRun),
            }));
          this.snippetsInitialized = true;
          patch.snippets = this.snippets;
          patch.snippetsInitialized = true;
          this._renderSnippets();
        }
        if (Object.keys(patch).length === 0) {
          this._showToast(t("toast_settings_none"));
          return;
        }
        if (patch.language) await this._applyLanguage(this.language);
        this._applyTheme(this.theme);
        for (const r of this.renderers) {
          r.setFontOptions({
            family: this.fontFamily,
            size: this.fontSize,
            lineHeightRatio: this.lineHeightRatio,
          });
        }
        this._startCursorBlink();
        this._saveSettings(patch);
        syncSettingsModal();
        this._fitVisiblePanes();
        this._scheduleRender();
        this._showToast(t("toast_settings_imported"));
      } catch {
        this._showToast(t("toast_settings_invalid"));
      }
    });

    $("btn-settings-reset").addEventListener("click", async () => {
      Object.assign(this, {
        language: DEFAULT_SETTINGS.language,
        theme: DEFAULT_SETTINGS.theme,
        accentColor: DEFAULT_SETTINGS.accentColor,
        fontFamily: DEFAULT_SETTINGS.fontFamily,
        fontSize: DEFAULT_SETTINGS.fontSize,
        lineHeightRatio: DEFAULT_SETTINGS.lineHeightRatio,
        padding: DEFAULT_SETTINGS.padding,
        cursorStyle: DEFAULT_SETTINGS.cursorStyle,
        cursorBlink: DEFAULT_SETTINGS.cursorBlink,
        copyOnSelect: DEFAULT_SETTINGS.copyOnSelect,
        osc52Enabled: DEFAULT_SETTINGS.osc52Enabled,
        defaultInputMode: DEFAULT_SETTINGS.defaultInputMode,
        bubbleOpacity: DEFAULT_SETTINGS.bubbleOpacity,
        bubbleBlur: DEFAULT_SETTINGS.bubbleBlur,
        bubbleOrbSize: DEFAULT_SETTINGS.bubbleOrbSize,
        bubblePanelPreset: DEFAULT_SETTINGS.bubblePanelPreset,
        bubblePanelW: PANEL_PRESETS.comfort.w,
        bubblePanelH: PANEL_PRESETS.comfort.h,
      });
      this.imeState.setMode(this.defaultInputMode);
      this._syncInputModeUI();
      this._applyQuickKeys(DEFAULT_SETTINGS.showQuickKeys);
      await this._applyLanguage(this.language);
      this._applyTheme(this.theme);
      for (const r of this.renderers) {
        r.setFontOptions({
          family: this.fontFamily,
          size: this.fontSize,
          lineHeightRatio: this.lineHeightRatio,
        });
      }
      this._startCursorBlink();
      const comfort = PANEL_PRESETS.comfort;
      this._saveSettings({
        ...DEFAULT_SETTINGS,
        bubblePanelW: comfort.w,
        bubblePanelH: comfort.h,
      });
      syncSettingsModal();
      this._fitVisiblePanes();
      this._scheduleRender();
      this._showToast(t("toast_defaults_restored"));
    });

    // IME Compose <-> Raw toggle
    $("btn-ime-mode").addEventListener("click", () => {
      const next = this.imeState.mode === INPUT_MODE_COMPOSE ? INPUT_MODE_RAW : INPUT_MODE_COMPOSE;
      const flushed = this.imeState.setMode(next);
      if (flushed) this._sendInputToActive(flushed);
      this._syncInputModeUI();
      this._showToast(next === INPUT_MODE_COMPOSE ? t("toast_input_ime") : t("toast_input_raw"));
      this.browserIME.focus();
    });

    $("btn-font-dec").addEventListener("click", () => this._zoomFont(-1));
    $("btn-font-inc").addEventListener("click", () => this._zoomFont(1));

    $("btn-theme").addEventListener("click", () => {
      const idx = THEME_ORDER.indexOf(this.theme);
      const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length];
      this._applyTheme(next);
      this._saveSettings({ theme: next });
      this._showToast(THEMES[next].name);
      this._scheduleRender();
      this.browserIME.focus();
    });

    $("btn-keys").addEventListener("click", () => {
      this._applyQuickKeys(!this.showQuickKeys);
      this._saveSettings({ showQuickKeys: this.showQuickKeys });
      this._fitVisiblePanes();
      this._scheduleRender();
      this.browserIME.focus();
    });

    $("btn-bubble").addEventListener("click", () => {
      this._closeMoreMenu();
      this._toggleBubbleMode(!this.bubbleEnabled);
    });
    $("btn-bubble-close").addEventListener("click", () => {
      this._closeMoreMenu();
      this._postToBubbleParent({ type: "bubble_hide" });
    });
    $("btn-menu-bubble").addEventListener("click", () => {
      this._closeMoreMenu();
      this._toggleBubbleMode(!this.bubbleEnabled);
    });
    $("btn-menu-pip").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.isBubble) {
        this._postToBubbleParent({ type: "bubble_collapse" });
        const api = globalThis.chrome || globalThis.browser;
        api?.tabs?.create?.({ url: api.runtime.getURL("terminal.html?float=1"), pinned: true, active: true });
      } else {
        this._toggleFloat(false);
      }
    });

    $("btn-pip-collapse").addEventListener("click", () => {
      this._closeMoreMenu();
      if (this.isBubble) {
        this._postToBubbleParent({ type: "bubble_collapse" });
      } else {
        this._setPiPCollapsed(true);
      }
    });
    $("btn-pip-expand").addEventListener("click", () => this._setPiPCollapsed(false));
    $("btn-pip-mini-dock").addEventListener("click", () => this._dockFromPiP(true));
    $("btn-float").addEventListener("click", (e) => {
      this._closeMoreMenu();
      this._toggleFloat(e.shiftKey);
    });
    $("btn-float-now").addEventListener("click", () => this._toggleFloat(false));
    $("btn-float-stay").addEventListener("click", () => {
      $("float-launch-card").hidden = true;
      if (!this.bridge.isConnected()) this._showSetupCard();
      this.browserIME.focus();
    });
    $("btn-pip-return").addEventListener("click", () => this._dockFromPiP(true));

    $("btn-popout").addEventListener("click", () => {
      this._closeMoreMenu();
      const api = globalThis.chrome || globalThis.browser;
      if (api?.tabs?.create) {
        api.tabs.create({ url: api.runtime.getURL("terminal.html?view=tab") });
      } else {
        window.open(window.location.href, "_blank");
      }
    });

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
    for (const btn of $$("[data-key]")) {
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

  // =========================================================================
  // v0.2.0 SSH Tools: Reconnect Banner, SFTP Browser, Port Forwarding & Known Hosts
  // =========================================================================

  _requireV020Host(cap) {
    if (!this.bridge.isConnected()) {
      this._showSetupCard();
      return false;
    }
    if (!this.bridge.supports(cap)) {
      this._showToast(t("toast_host_upgrade"));
      this._showConnectModal("host");
      return false;
    }
    return true;
  }

  _requireActiveSSHPane(cap) {
    if (!this._requireV020Host(cap)) return null;
    const pane = this._activePane();
    if (!pane || pane.kind !== "ssh" || pane.ended) {
      this._showToast(t("toast_ssh_only"));
      return null;
    }
    return pane;
  }

  _syncReconnectBanner() {
    const banner = $("reconnect-banner");
    if (!banner) return;
    const pane = this._activePane();
    const show = Boolean(
      pane &&
      pane.kind === "ssh" &&
      pane.ended &&
      pane.lastSSH &&
      !this.reconnectDismissedFor.has(pane.sessionId),
    );
    banner.hidden = !show;
    if (show) {
      const text = $("reconnect-banner-text");
      if (text) text.textContent = t("reconnect_dropped");
    }
  }

  _syncMenuSshBadge() {
    const badge = $("menu-tunnels-badge");
    if (!badge) return;
    const pane = this._activePane();
    const list = pane ? this.sessionTunnels.get(pane.sessionId) || [] : [];
    badge.textContent = list.length > 0 ? String(list.length) : "-L/-R/-D";
  }

  _bindSshToolsUI() {
    // SFTP Modal controls
    $("btn-sftp-close")?.addEventListener("click", () => this._closeSFTPModal());
    $("sftp-modal")?.addEventListener("mousedown", (e) => {
      if (e.target === $("sftp-modal")) this._closeSFTPModal();
    });
    $("sftp-modal")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeSFTPModal();
      }
    });
    $("btn-sftp-up")?.addEventListener("click", () => {
      const parent = parentRemotePath(this.sftp.path);
      if (parent !== this.sftp.path) this._requestSFTPList(parent);
    });
    $("sftp-path")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this._requestSFTPList($("sftp-path").value);
      }
    });
    $("btn-sftp-hidden")?.addEventListener("click", () => {
      this.sftp.showHidden = !this.sftp.showHidden;
      $("btn-sftp-hidden")?.classList.toggle("btn-accent", this.sftp.showHidden);
      this._renderSFTPList();
    });
    $("btn-sftp-refresh")?.addEventListener("click", () => this._requestSFTPList(this.sftp.path));
    $("sftp-filter")?.addEventListener("input", () => this._renderSFTPList());
    $("btn-sftp-mkdir")?.addEventListener("click", () => this._openSFTPInline("mkdir", "", ""));
    $("btn-sftp-inline-cancel")?.addEventListener("click", () => this._closeSFTPInline());
    $("sftp-inline-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      this._submitSFTPInline();
    });
    $("btn-sftp-upload")?.addEventListener("click", () => $("sftp-file-input")?.click());
    $("sftp-file-input")?.addEventListener("change", (e) => {
      const files = [...(e.target.files || [])];
      e.target.value = "";
      if (files.length) this._enqueueSFTPUploads(files);
    });
    $("btn-sftp-cancel")?.addEventListener("click", () => this._cancelActiveSFTPTransfer());
    $("btn-sftp-preview-back")?.addEventListener("click", () => {
      $("sftp-preview-view").hidden = true;
      $("sftp-browser-view").hidden = false;
    });
    $("btn-sftp-preview-copy")?.addEventListener("click", () => {
      this._clipboard()
        ?.writeText(this.sftp.previewText || "")
        .then(() => this._showToast(t("toast_copied")))
        .catch(() => this._showToast(t("toast_clipboard_denied")));
    });
    $("btn-sftp-preview-dl")?.addEventListener("click", () => {
      if (this.sftp.previewPath) this._startSFTPDownload(this.sftp.previewPath);
    });

    // SFTP drag-and-drop upload inside SFTP modal
    const sftpBox = $("sftp-modal")?.querySelector(".sftp-modal-box");
    if (sftpBox) {
      let sftpDrag = 0;
      sftpBox.addEventListener("dragenter", (e) => {
        e.preventDefault();
        e.stopPropagation();
        sftpDrag++;
        sftpBox.classList.add("is-drop-target");
      });
      sftpBox.addEventListener("dragover", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      });
      sftpBox.addEventListener("dragleave", (e) => {
        e.stopPropagation();
        sftpDrag = Math.max(0, sftpDrag - 1);
        if (sftpDrag === 0) sftpBox.classList.remove("is-drop-target");
      });
      sftpBox.addEventListener("drop", (e) => {
        e.preventDefault();
        e.stopPropagation();
        sftpDrag = 0;
        sftpBox.classList.remove("is-drop-target");
        const files = [...(e.dataTransfer?.files || [])];
        if (files.length) this._enqueueSFTPUploads(files);
      });
    }

    // Port Forwarding Modal controls
    $("btn-tunnels-close")?.addEventListener("click", () => this._closeTunnelsModal());
    $("tunnels-modal")?.addEventListener("mousedown", (e) => {
      if (e.target === $("tunnels-modal")) this._closeTunnelsModal();
    });
    $("tunnels-modal")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeTunnelsModal();
      }
    });
    for (const btn of $$("[data-tunnel-kind]")) {
      btn.addEventListener("click", () => {
        this.tunnelsModal.kind = btn.dataset.tunnelKind || "local";
        this._syncTunnelKindUI();
      });
    }
    $("tunnel-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      this._submitNewTunnel();
    });

    // Known Hosts Modal controls
    $("btn-kh-close")?.addEventListener("click", () => this._closeKnownHostsModal());
    $("btn-kh-refresh")?.addEventListener("click", () => this._requestKnownHosts());
    $("kh-search")?.addEventListener("input", () => this._renderKnownHostsList());
    $("known-hosts-modal")?.addEventListener("mousedown", (e) => {
      if (e.target === $("known-hosts-modal")) this._closeKnownHostsModal();
    });
    $("known-hosts-modal")?.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        this._closeKnownHostsModal();
      }
    });
  }

  // --- SFTP File Browser ---

  _openSFTPModal() {
    this._closeMoreMenu();
    const pane = this._requireActiveSSHPane("sftp");
    if (!pane) return;
    this.sftp.sessionId = pane.sessionId;
    this.sftp.entries = [];
    this.sftp.path = "";
    this.sftp.inlineMode = null;
    this.sftp.armedDeletePath = "";
    $("sftp-session-label").textContent = pane.title || "";
    $("sftp-filter").value = "";
    $("sftp-error").hidden = true;
    $("sftp-inline-form").hidden = true;
    $("sftp-preview-view").hidden = true;
    $("sftp-browser-view").hidden = false;
    $("sftp-modal").hidden = false;
    this._requestSFTPList("");
  }

  _closeSFTPModal() {
    this._cancelActiveSFTPTransfer();
    this._closeSFTPInline();
    if (this.sftp.armedDeleteTimer) {
      clearTimeout(this.sftp.armedDeleteTimer);
      this.sftp.armedDeleteTimer = null;
    }
    this.sftp.armedDeletePath = "";
    this.sftp.sessionId = "";
    $("sftp-modal").hidden = true;
    this.browserIME.focus();
  }

  _requestSFTPList(remotePath) {
    if (!this.sftp.sessionId) return;
    const reqId = this._nextReqId("sftp-ls-");
    this.sftp.listReqId = reqId;
    this.sftp.loading = true;
    $("sftp-error").hidden = true;
    this._renderSFTPList();
    this.bridge.sftpList(this.sftp.sessionId, reqId, remotePath);
  }

  _onSFTPList(msg) {
    if (msg.id !== this.sftp.sessionId || msg.req_id !== this.sftp.listReqId) return;
    this.sftp.loading = false;
    this.sftp.path = msg.path || "/";
    this.sftp.entries = Array.isArray(msg.entries) ? msg.entries : [];
    const pathInput = $("sftp-path");
    if (pathInput) pathInput.value = this.sftp.path;
    this._renderSFTPList();
  }

  _openSFTPInline(mode, initialVal, targetPath) {
    this.sftp.inlineMode = mode;
    this.sftp.inlineTarget = targetPath || "";
    const inp = $("sftp-inline-input");
    inp.value = initialVal || "";
    inp.placeholder = mode === "mkdir" ? t("sftp_folder_placeholder") : t("sftp_rename_placeholder");
    $("sftp-inline-form").hidden = false;
    inp.focus();
    inp.select();
  }

  _closeSFTPInline() {
    this.sftp.inlineMode = null;
    this.sftp.inlineTarget = "";
    const form = $("sftp-inline-form");
    if (form) form.hidden = true;
  }

  _submitSFTPInline() {
    const val = $("sftp-inline-input").value;
    if (!val || !val.trim() || !this.sftp.sessionId) return;
    if (this.sftp.inlineMode === "mkdir") {
      const target = val.startsWith("/") ? val : joinRemotePath(this.sftp.path, val);
      this.bridge.sftpMkdir(this.sftp.sessionId, this._nextReqId("sftp-mk-"), target);
    } else if (this.sftp.inlineMode === "rename" && this.sftp.inlineTarget) {
      const dir = parentRemotePath(this.sftp.inlineTarget);
      const dst = val.startsWith("/") ? val : joinRemotePath(dir, val);
      this.bridge.sftpRename(this.sftp.sessionId, this._nextReqId("sftp-rn-"), this.sftp.inlineTarget, dst);
    }
    this._closeSFTPInline();
  }

  _startSFTPPreview(remotePath) {
    if (!this.sftp.sessionId) return;
    const reqId = this._nextReqId("sftp-pv-");
    this.sftp.previewReqId = reqId;
    this.sftp.previewPath = remotePath;
    $("sftp-error").hidden = true;
    this.bridge.sftpPreview(this.sftp.sessionId, reqId, remotePath, 65536);
  }

  _onSFTPPreview(msg) {
    if (msg.id !== this.sftp.sessionId || msg.req_id !== this.sftp.previewReqId) return;
    this.sftp.previewPath = msg.path || this.sftp.previewPath;
    this.sftp.previewText = msg.binary ? "" : msg.content || "";
    $("sftp-preview-path").textContent = this.sftp.previewPath;
    const note = $("sftp-preview-note");
    const body = $("sftp-preview-body");
    if (msg.binary) {
      note.textContent = t("sftp_binary_notice");
      note.hidden = false;
      body.textContent = "";
    } else {
      if (msg.truncated) {
        note.textContent = t("sftp_truncated_notice", { size: formatBytes(msg.size) });
        note.hidden = false;
      } else {
        note.hidden = true;
      }
      body.textContent = this.sftp.previewText;
    }
    $("sftp-browser-view").hidden = true;
    $("sftp-preview-view").hidden = false;
  }

  _startSFTPDownload(remotePath) {
    if (!this.sftp.sessionId) return;
    if (this.sftp.activeDownload || this.sftp.activeUpload) return;
    const reqId = this._nextReqId("sftp-dl-");
    const name = remotePath.split("/").filter(Boolean).pop() || "download";
    this.sftp.activeDownload = { reqId, path: remotePath, name, chunks: [], total: 0, received: 0 };
    $("sftp-error").hidden = true;
    this._showSFTPProgress(t("sftp_downloading", { name }), 0);
    this.bridge.sftpDownload(this.sftp.sessionId, reqId, remotePath);
  }

  _onSFTPDownloadChunk(msg) {
    const dl = this.sftp.activeDownload;
    if (!dl || msg.id !== this.sftp.sessionId || msg.req_id !== dl.reqId) return;
    if (msg.data) {
      const bytes = base64ToBytes(msg.data);
      dl.chunks.push(bytes);
      dl.received += bytes.length;
    }
    dl.total = msg.total || dl.received;
    const pct = dl.total > 0 ? Math.min(100, Math.round((dl.received / dl.total) * 100)) : 100;
    this._showSFTPProgress(`${t("sftp_downloading", { name: dl.name })} (${formatBytes(dl.received)})`, pct);

    if (msg.eof) {
      const blob = new Blob(dl.chunks, { type: "application/octet-stream" });
      const fileName = msg.name || dl.name;
      this.sftp.activeDownload = null;
      this._hideSFTPProgress();
      try {
        const url = URL.createObjectURL(blob);
        const a = activeDoc.createElement("a");
        a.href = url;
        a.download = fileName;
        activeDoc.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this._showToast(t("toast_sftp_downloaded", { name: fileName }));
      } catch {
        this._showToast(t("toast_export_failed"));
      }
    }
  }

  _enqueueSFTPUploads(files) {
    if (!this.sftp.sessionId) return;
    // Pin destination directory at enqueue time so navigating folders mid-batch never misdirects queued files.
    const targetDir = this.sftp.path || "/";
    for (const file of files) {
      if (file.size > SFTP_MAX_TRANSFER_BYTES) {
        this._showToast(t("err_sftp_size"));
        continue;
      }
      this.sftp.uploadQueue.push({ file, remotePath: joinRemotePath(targetDir, file.name) });
    }
    if (!this.sftp.activeUpload && !this.sftp.activeDownload) {
      this._pumpSFTPUploadQueue();
    }
  }

  _pumpSFTPUploadQueue() {
    if (!this.sftp.sessionId || this.sftp.activeUpload || this.sftp.uploadQueue.length === 0) return;
    const item = this.sftp.uploadQueue.shift();
    const { file, remotePath } = item;
    const reqId = this._nextReqId("sftp-up-");
    this.sftp.activeUpload = {
      reqId,
      file,
      path: remotePath,
      nextSeq: 0,
      offset: 0,
      total: file.size,
      ready: false,
    };
    $("sftp-error").hidden = true;
    this._showSFTPProgress(t("sftp_uploading", { name: file.name }), 0);
    this.bridge.sftpUploadStart(this.sftp.sessionId, reqId, remotePath, file.size);
  }

  _onSFTPUploadReady(msg) {
    const up = this.sftp.activeUpload;
    if (!up || msg.id !== this.sftp.sessionId || msg.req_id !== up.reqId) return;
    up.ready = true;
    this._sendNextSFTPUploadChunk();
  }

  _onSFTPUploadAck(msg) {
    const up = this.sftp.activeUpload;
    if (!up || msg.id !== this.sftp.sessionId || msg.req_id !== up.reqId) return;
    const pct = up.total > 0 ? Math.min(100, Math.round((msg.offset / up.total) * 100)) : 100;
    this._showSFTPProgress(`${t("sftp_uploading", { name: up.file.name })} (${pct}%)`, pct);
    this._sendNextSFTPUploadChunk();
  }

  async _sendNextSFTPUploadChunk() {
    const up = this.sftp.activeUpload;
    if (!up || !up.ready) return;
    if (up.offset >= up.total) {
      this.bridge.sftpUploadFinish(this.sftp.sessionId, up.reqId);
      return;
    }
    const end = Math.min(up.offset + SFTP_UPLOAD_CHUNK_BYTES, up.total);
    const slice = up.file.slice(up.offset, end);
    const seq = up.nextSeq++;
    up.offset = end;
    try {
      const ab = await slice.arrayBuffer();
      if (this.sftp.activeUpload !== up) return;
      this.bridge.sftpUploadChunk(this.sftp.sessionId, up.reqId, seq, new Uint8Array(ab));
    } catch {
      this._cancelActiveSFTPTransfer();
    }
  }

  _cancelActiveSFTPTransfer() {
    if (this.sftp.activeDownload) {
      this.bridge.sftpCancel(this.sftp.sessionId, this.sftp.activeDownload.reqId);
      this.sftp.activeDownload = null;
    }
    if (this.sftp.activeUpload) {
      this.bridge.sftpCancel(this.sftp.sessionId, this.sftp.activeUpload.reqId);
      this.sftp.activeUpload = null;
    }
    this.sftp.uploadQueue = [];
    this._hideSFTPProgress();
  }

  _onSFTPOpOk(msg) {
    if (msg.id !== this.sftp.sessionId) return;
    if (msg.op === "upload" && this.sftp.activeUpload?.reqId === msg.req_id) {
      const name = this.sftp.activeUpload.file.name;
      this.sftp.activeUpload = null;
      this._hideSFTPProgress();
      this._showToast(t("toast_sftp_uploaded", { name }));
      if (this.sftp.uploadQueue.length > 0) {
        this._pumpSFTPUploadQueue();
      } else {
        this._requestSFTPList(this.sftp.path);
      }
      return;
    }
    if (msg.op === "mkdir") this._showToast(t("toast_sftp_created"));
    else if (msg.op === "rename") this._showToast(t("toast_sftp_renamed"));
    else if (msg.op === "delete") this._showToast(t("toast_sftp_deleted"));
    this._requestSFTPList(this.sftp.path);
  }

  _onSFTPErr(msg) {
    if (msg.id && msg.id !== this.sftp.sessionId) return;
    if (this.sftp.activeDownload?.reqId === msg.req_id) {
      this.sftp.activeDownload = null;
      this._hideSFTPProgress();
    }
    if (this.sftp.activeUpload?.reqId === msg.req_id) {
      this.sftp.activeUpload = null;
      this.sftp.uploadQueue = [];
      this._hideSFTPProgress();
    }
    if (msg.req_id === this.sftp.listReqId) {
      this.sftp.loading = false;
      this._renderSFTPList();
    }
    if (msg.message && msg.message !== "transfer cancelled") {
      const errEl = $("sftp-error");
      if (errEl) {
        errEl.textContent = msg.message;
        errEl.hidden = false;
      }
    }
  }

  _showSFTPProgress(label, pct) {
    const box = $("sftp-progress");
    if (!box) return;
    box.hidden = false;
    $("sftp-progress-label").textContent = label;
    $("sftp-progress-bar").style.width = `${pct}%`;
  }

  _hideSFTPProgress() {
    const box = $("sftp-progress");
    if (box) box.hidden = true;
  }

  _renderSFTPList() {
    const list = $("sftp-list");
    if (!list) return;
    list.innerHTML = "";
    if (this.sftp.loading) {
      const p = activeDoc.createElement("div");
      p.className = "snippet-empty";
      p.textContent = t("sftp_loading");
      list.appendChild(p);
      return;
    }
    const q = ($("sftp-filter")?.value || "").trim().toLowerCase();
    const visible = this.sftp.entries.filter((e) => {
      if (!this.sftp.showHidden && e.name.startsWith(".")) return false;
      if (q && !e.name.toLowerCase().includes(q)) return false;
      return true;
    });
    if (visible.length === 0) {
      const p = activeDoc.createElement("div");
      p.className = "snippet-empty";
      p.textContent = t("sftp_empty");
      list.appendChild(p);
      return;
    }
    for (const item of visible) {
      const row = activeDoc.createElement("div");
      row.className = "sftp-row";

      const main = activeDoc.createElement("button");
      main.type = "button";
      main.className = "sftp-row-main";
      main.addEventListener("click", () => {
        if (item.is_dir) {
          this._requestSFTPList(item.path);
        } else {
          this._startSFTPPreview(item.path);
        }
      });

      const ic = activeDoc.createElement("span");
      ic.className = "sftp-ic";
      ic.textContent = item.is_dir ? "📁" : item.is_symlink ? "↗" : "📄";

      const info = activeDoc.createElement("span");
      info.className = "sftp-info";
      const nameEl = activeDoc.createElement("span");
      nameEl.className = "sftp-name";
      nameEl.textContent = item.name;
      const metaEl = activeDoc.createElement("span");
      metaEl.className = "sftp-meta";
      const parts = [];
      if (!item.is_dir) parts.push(formatBytes(item.size));
      if (item.mode) parts.push(item.mode);
      if (item.mod_time) parts.push(formatUnixTime(item.mod_time));
      metaEl.textContent = parts.join(" · ");
      info.append(nameEl, metaEl);
      main.append(ic, info);

      const actions = activeDoc.createElement("div");
      actions.className = "sftp-row-actions";

      if (!item.is_dir) {
        const dlBtn = activeDoc.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn";
        dlBtn.textContent = t("sftp_download");
        dlBtn.addEventListener("click", () => this._startSFTPDownload(item.path));
        actions.appendChild(dlBtn);
      }

      const rnBtn = activeDoc.createElement("button");
      rnBtn.type = "button";
      rnBtn.className = "btn";
      rnBtn.textContent = t("sftp_rename");
      rnBtn.addEventListener("click", () => this._openSFTPInline("rename", item.name, item.path));
      actions.appendChild(rnBtn);

      const delBtn = activeDoc.createElement("button");
      delBtn.type = "button";
      const armed = this.sftp.armedDeletePath === item.path;
      delBtn.className = `btn${armed ? " btn-danger-soft" : ""}`;
      delBtn.textContent = armed ? t("sftp_confirm_delete") : t("sftp_delete");
      delBtn.addEventListener("click", () => {
        if (this.sftp.armedDeletePath !== item.path) {
          this.sftp.armedDeletePath = item.path;
          if (this.sftp.armedDeleteTimer) clearTimeout(this.sftp.armedDeleteTimer);
          this.sftp.armedDeleteTimer = setTimeout(() => {
            this.sftp.armedDeletePath = "";
            this._renderSFTPList();
          }, 4000);
          this._renderSFTPList();
          return;
        }
        this.sftp.armedDeletePath = "";
        this.bridge.sftpDelete(this.sftp.sessionId, this._nextReqId("sftp-del-"), item.path, item.is_dir);
      });
      actions.appendChild(delBtn);

      row.append(main, actions);
      list.appendChild(row);
    }
  }

  // --- SSH Port Forwarding (-L / -R / -D) ---

  _openTunnelsModal() {
    this._closeMoreMenu();
    const pane = this._requireActiveSSHPane("tunnels");
    if (!pane) return;
    this.tunnelsModal.sessionId = pane.sessionId;
    $("tunnels-session-label").textContent = pane.title || "";
    $("tunnel-error").hidden = true;
    $("tunnels-modal").hidden = false;
    this._syncTunnelKindUI();
    this._requestTunnelList();
    if (this.tunnelsModal.pollTimer) clearInterval(this.tunnelsModal.pollTimer);
    this.tunnelsModal.pollTimer = setInterval(() => {
      if ($("tunnels-modal").hidden || !this.tunnelsModal.sessionId) return;
      this._requestTunnelList();
    }, 2000);
  }

  _closeTunnelsModal() {
    if (this.tunnelsModal.pollTimer) {
      clearInterval(this.tunnelsModal.pollTimer);
      this.tunnelsModal.pollTimer = null;
    }
    this.tunnelsModal.sessionId = "";
    $("tunnels-modal").hidden = true;
    this.browserIME.focus();
  }

  _syncTunnelKindUI() {
    const k = this.tunnelsModal.kind;
    for (const btn of $$("[data-tunnel-kind]")) {
      btn.classList.toggle("active", btn.dataset.tunnelKind === k);
    }
    const lbl = $("tunnel-bind-port-label");
    if (lbl) {
      lbl.textContent =
        k === "remote" ? t("tunnel_remote_port") : k === "dynamic" ? t("tunnel_socks_port") : t("tunnel_bind_port");
    }
    const isDyn = k === "dynamic";
    const thWrap = $("tunnel-target-host-wrap");
    const tpWrap = $("tunnel-target-port-wrap");
    if (thWrap) thWrap.hidden = isDyn;
    if (tpWrap) tpWrap.hidden = isDyn;
  }

  _requestTunnelList() {
    if (!this.tunnelsModal.sessionId) return;
    this.bridge.tunnelList(this.tunnelsModal.sessionId, this._nextReqId("tun-ls-"));
  }

  _submitNewTunnel() {
    if (!this.tunnelsModal.sessionId) return;
    const errEl = $("tunnel-error");
    errEl.hidden = true;
    const res = validateTunnelInput({
      kind: this.tunnelsModal.kind,
      bindPort: $("tunnel-bind-port").value,
      targetHost: $("tunnel-target-host").value,
      targetPort: $("tunnel-target-port").value,
    });
    if (res.error) {
      errEl.textContent = res.error === "target_host" ? t("err_tunnel_host") : t("err_tunnel_port");
      errEl.hidden = false;
      return;
    }
    this.bridge.tunnelStart(this.tunnelsModal.sessionId, this._nextReqId("tun-st-"), res.spec);
  }

  _onTunnelList(msg) {
    const list = Array.isArray(msg.tunnels) ? msg.tunnels : [];
    const prevCount = (this.sessionTunnels.get(msg.id) || []).length;
    this.sessionTunnels.set(msg.id, list);
    this._syncMenuSshBadge();
    if (msg.req_id?.startsWith("tun-st-")) {
      this._showToast(t("toast_tunnel_started"));
      if ($("tunnel-bind-port")) $("tunnel-bind-port").value = "";
      if ($("tunnel-target-port")) $("tunnel-target-port").value = "";
    } else if (msg.req_id?.startsWith("tun-sp-") && list.length < prevCount) {
      this._showToast(t("toast_tunnel_stopped"));
    }
    if (msg.id === this.tunnelsModal.sessionId && !$("tunnels-modal").hidden) {
      this._renderTunnelsList();
    }
  }

  _onTunnelErr(msg) {
    if (msg.id && msg.id !== this.tunnelsModal.sessionId) return;
    const errEl = $("tunnel-error");
    if (errEl) {
      errEl.textContent = msg.message || "Tunnel error";
      errEl.hidden = false;
    }
  }

  _renderTunnelsList() {
    const listEl = $("tunnels-list");
    if (!listEl) return;
    listEl.innerHTML = "";
    const tunnels = this.sessionTunnels.get(this.tunnelsModal.sessionId) || [];
    if (tunnels.length === 0) {
      const p = activeDoc.createElement("div");
      p.className = "snippet-empty";
      p.textContent = t("tunnels_empty");
      listEl.appendChild(p);
      return;
    }
    for (const tun of tunnels) {
      const row = activeDoc.createElement("div");
      row.className = "tunnel-row";

      const badge = activeDoc.createElement("span");
      badge.className = "tunnel-badge";
      badge.textContent = tun.kind === "remote" ? "-R" : tun.kind === "dynamic" ? "-D" : "-L";

      const info = activeDoc.createElement("div");
      info.className = "tunnel-info";
      const specEl = activeDoc.createElement("span");
      specEl.className = "tunnel-spec";
      specEl.textContent = formatTunnelSummary(tun);
      const statsEl = activeDoc.createElement("span");
      statsEl.className = "tunnel-stats";
      statsEl.textContent = `↑ ${formatBytes(tun.bytes_tx)} · ↓ ${formatBytes(tun.bytes_rx)} · ${tun.active_conns || 0} conn`;
      info.append(specEl, statsEl);

      const actions = activeDoc.createElement("div");
      actions.className = "tunnel-row-actions";

      const copyBtn = activeDoc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn";
      copyBtn.textContent = t("btn_copy");
      copyBtn.addEventListener("click", () => {
        const ep = formatBindEndpoint(tun.bind_addr, tun.bind_port);
        this._clipboard()
          ?.writeText(ep)
          .then(() => this._showToast(t("toast_copied")))
          .catch(() => {});
      });

      const stopBtn = activeDoc.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "btn btn-danger-soft";
      stopBtn.textContent = t("btn_tunnel_stop");
      stopBtn.addEventListener("click", () => {
        this.bridge.tunnelStop(this.tunnelsModal.sessionId, this._nextReqId("tun-sp-"), tun.id);
      });

      actions.append(copyBtn, stopBtn);
      row.append(badge, info, actions);
      listEl.appendChild(row);
    }
  }

  // --- Trusted SSH Hosts (~/.ssh/known_hosts) ---

  _openKnownHostsModal() {
    this._closeMoreMenu();
    if (!this._requireV020Host("known_hosts")) return;
    this.khState.armedKey = "";
    $("kh-search").value = "";
    $("kh-error").hidden = true;
    $("known-hosts-modal").hidden = false;
    this._requestKnownHosts();
  }

  _closeKnownHostsModal() {
    if (this.khState.armedTimer) {
      clearTimeout(this.khState.armedTimer);
      this.khState.armedTimer = null;
    }
    this.khState.armedKey = "";
    $("known-hosts-modal").hidden = true;
    this.browserIME.focus();
  }

  _requestKnownHosts() {
    const reqId = this._nextReqId("kh-ls-");
    this.khState.listReqId = reqId;
    $("kh-error").hidden = true;
    this.bridge.listKnownHosts(reqId);
  }

  _onKnownHostsData(msg) {
    this.khState.entries = Array.isArray(msg.known_hosts) ? msg.known_hosts : [];
    if (msg.req_id && msg.req_id === this.khState.removeReqId) {
      this.khState.removeReqId = "";
      this._showToast(t("toast_kh_removed"));
    }
    if (!$("known-hosts-modal").hidden) {
      this._renderKnownHostsList();
    }
  }

  _renderKnownHostsList() {
    const listEl = $("kh-list");
    if (!listEl) return;
    listEl.innerHTML = "";
    const q = ($("kh-search")?.value || "").trim().toLowerCase();
    const visible = this.khState.entries.filter((e) => {
      if (!q) return true;
      return (
        (e.hosts || "").toLowerCase().includes(q) ||
        (e.fingerprint || "").toLowerCase().includes(q) ||
        (e.key_type || "").toLowerCase().includes(q)
      );
    });
    if (visible.length === 0) {
      const p = activeDoc.createElement("div");
      p.className = "snippet-empty";
      p.textContent = t("kh_empty");
      listEl.appendChild(p);
      return;
    }
    for (const entry of visible) {
      const rowKey = `${entry.line}:${entry.fingerprint}`;
      const row = activeDoc.createElement("div");
      row.className = "kh-row";

      const info = activeDoc.createElement("div");
      info.className = "kh-info";
      const hostEl = activeDoc.createElement("span");
      hostEl.className = "kh-host";
      hostEl.textContent = entry.hashed ? `${t("kh_hashed")} (#${entry.line})` : entry.hosts;
      const fpEl = activeDoc.createElement("span");
      fpEl.className = "kh-fp";
      fpEl.textContent = `${entry.key_type} · ${entry.fingerprint}`;
      info.append(hostEl, fpEl);

      const actions = activeDoc.createElement("div");
      actions.className = "kh-row-actions";

      const copyBtn = activeDoc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn";
      copyBtn.textContent = t("btn_copy");
      copyBtn.addEventListener("click", () => {
        this._clipboard()
          ?.writeText(entry.fingerprint || "")
          .then(() => this._showToast(t("toast_copied")))
          .catch(() => {});
      });

      const armed = this.khState.armedKey === rowKey;
      const rmBtn = activeDoc.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = `btn${armed ? " btn-danger-soft" : ""}`;
      rmBtn.textContent = armed ? t("sftp_confirm_delete") : t("btn_kh_remove");
      rmBtn.addEventListener("click", () => {
        if (this.khState.armedKey !== rowKey) {
          this.khState.armedKey = rowKey;
          if (this.khState.armedTimer) clearTimeout(this.khState.armedTimer);
          this.khState.armedTimer = setTimeout(() => {
            this.khState.armedKey = "";
            this._renderKnownHostsList();
          }, 4000);
          this._renderKnownHostsList();
          return;
        }
        this.khState.armedKey = "";
        const reqId = this._nextReqId("kh-rm-");
        this.khState.removeReqId = reqId;
        this.bridge.removeKnownHost(reqId, entry);
      });

      actions.append(copyBtn, rmBtn);
      row.append(info, actions);
      listEl.appendChild(row);
    }
  }
}

new ShellZeroApp().init().catch((err) => {
  const pre = document.createElement("pre");
  pre.style.color = "#f85149";
  pre.style.padding = "12px";
  pre.textContent = `ShellZero failed to start:\n${String(err)}`;
  document.body.replaceChildren(pre);
});
