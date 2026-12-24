/**
 * ShellZero MV3 Background Worker
 *
 * Responsibilities:
 *   - Opens Side Panel on Chrome/Edge or Tab on Firefox
 *   - Manages dynamic Floating Circular Bubble registration (optional <all_urls> permission)
 *   - Hosts a shared Native Messaging Session Hub so Floating Bubble tabs keep live
 *     zsh / ssh sessions alive with zero disconnects when switching browser tabs
 *   - Exposes right-click & keyboard-command launchers for Bubble, PiP, and Full Tab
 */

import { loadLocale, t as i18nT } from "./src/i18n.js";

const api = globalThis.chrome || globalThis.browser;

async function bgMsg(key, langPref = "auto") {
  if (langPref && langPref !== "auto") {
    const loc = await loadLocale(langPref);
    return i18nT(key, null, loc);
  }
  try {
    const nativeMsg = api?.i18n?.getMessage?.(key);
    if (nativeMsg) return nativeMsg;
  } catch {}
  const loc = await loadLocale("auto");
  return i18nT(key, null, loc);
}

const NATIVE_HOST_NAME = "com.keyrook.shellzero.host";
const BUBBLE_SCRIPT_ID = "shellzero-bubble-script";
const BUBBLE_ORIGINS = ["http://*/*", "https://*/*"];
const MAX_SESSION_BUFFER_BYTES = 131072; // 128 KiB ring buffer per live bubble session

function isInjectableUrl(url) {
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  if (/^https?:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons)/i.test(url)) {
    return false;
  }
  return true;
}

function safeTabsSendMessage(tabId, msg) {
  if (!tabId || !api?.tabs?.sendMessage) return;
  try {
    Promise.resolve(api.tabs.sendMessage(tabId, msg)).catch(() => {});
  } catch {}
}

if (api?.sidePanel?.setPanelBehavior) {
  api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else if (api?.action?.onClicked) {
  api.action.onClicked.addListener(() => {
    api.tabs.create({ url: api.runtime.getURL("terminal.html?view=tab") }).catch?.(() => {});
  });
}

// ---------------------------------------------------------------------------
// Per-session Nonce (prevents hostile websites from framing terminal.html)
// ---------------------------------------------------------------------------

async function ensureBubbleNonce() {
  try {
    if (api?.storage?.session) {
      const saved = await api.storage.session.get("bubbleNonce");
      if (typeof saved.bubbleNonce === "string" && saved.bubbleNonce.length >= 16) {
        return saved.bubbleNonce;
      }
      const nonce = crypto.randomUUID();
      await api.storage.session.set({ bubbleNonce: nonce });
      return nonce;
    }
  } catch {}
  if (!globalThis.__szFallbackNonce) {
    globalThis.__szFallbackNonce = crypto.randomUUID();
  }
  return globalThis.__szFallbackNonce;
}

// ---------------------------------------------------------------------------
// Shared Native Messaging Session Hub (Zero-Drop Cross-Tab Bubble Sessions)
// ---------------------------------------------------------------------------

const hub = {
  port: null,
  mode: "disconnected", // disconnected | connecting | native
  detail: "",
  helloMsg: null,
  sessions: new Map(), // sessionId -> { id, kind, label, lastShell, lastSSH, cols, rows, ended, chunks: string[], bytes: number }
  clients: new Set(),
  reqOwners: new Map(), // reqId -> { port, sessionId, isTransfer }
};

function sendToOwnerOrBroadcast(msg, { clearOwner = false, broadcastFallback = true } = {}) {
  const reqId = msg?.req_id;
  if (reqId && hub.reqOwners.has(reqId)) {
    const owner = hub.reqOwners.get(reqId);
    if (clearOwner) hub.reqOwners.delete(reqId);
    if (owner?.port && hub.clients.has(owner.port)) {
      try {
        owner.port.postMessage(msg);
      } catch {
        hub.clients.delete(owner.port);
      }
    }
    return;
  }
  if (broadcastFallback) {
    broadcastToBubbleClients(msg);
  }
}

function broadcastToBubbleClients(msg) {
  for (const client of [...hub.clients]) {
    try {
      client.postMessage(msg);
    } catch {
      hub.clients.delete(client);
    }
  }
}

async function notifyActiveTabActivity() {
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (tab?.id && !tab.discarded && isInjectableUrl(tab.url)) {
      safeTabsSendMessage(tab.id, { type: "bubble_activity", active: true });
    }
  } catch {}
}

function appendSessionChunk(session, b64Data) {
  if (!session || typeof b64Data !== "string" || !b64Data) return;
  const approx = Math.floor((b64Data.length * 3) / 4);
  session.chunks.push(b64Data);
  session.bytes += approx;
  while (session.bytes > MAX_SESSION_BUFFER_BYTES && session.chunks.length > 1) {
    const dropped = session.chunks.shift();
    session.bytes -= Math.floor((dropped.length * 3) / 4);
  }
}

function ensureHubNativeConnected() {
  if (hub.port && (hub.mode === "native" || hub.mode === "connecting")) {
    return;
  }
  if (!api?.runtime?.connectNative) {
    hub.mode = "disconnected";
    hub.detail = "Native Messaging unavailable";
    broadcastToBubbleClients({ type: "hub_status", mode: hub.mode, detail: hub.detail });
    return;
  }
  try {
    const port = api.runtime.connectNative(NATIVE_HOST_NAME);
    hub.port = port;
    hub.mode = "connecting";
    hub.detail = "Connecting native host...";
    broadcastToBubbleClients({ type: "hub_status", mode: hub.mode, detail: hub.detail });

    port.onMessage.addListener((msg) => {
      if (hub.port !== port) return;
      handleHubNativeMessage(msg);
    });

    port.onDisconnect.addListener(() => {
      const errMsg = api.runtime?.lastError?.message || "Host not installed";
      if (hub.port !== port) return;
      hub.port = null;
      hub.mode = "disconnected";
      hub.detail = errMsg;
      hub.helloMsg = null;
      for (const s of hub.sessions.values()) {
        s.ended = true;
      }
      hub.reqOwners.clear();
      broadcastToBubbleClients({ type: "hub_status", mode: hub.mode, detail: hub.detail });
    });

    port.postMessage({ type: "hello" });
  } catch (err) {
    hub.port = null;
    hub.mode = "disconnected";
    hub.detail = String(err?.message || err);
    broadcastToBubbleClients({ type: "hub_status", mode: hub.mode, detail: hub.detail });
  }
}

function handleHubNativeMessage(msg) {
  if (!msg || !msg.type) return;
  switch (msg.type) {
    case "hello_ok":
      hub.mode = "native";
      hub.detail = `host v${msg.version || "0.2.0"}`;
      hub.helloMsg = msg;
      broadcastToBubbleClients({ type: "hub_status", mode: hub.mode, detail: hub.detail });
      broadcastToBubbleClients(msg);
      break;
    case "ssh_hosts_data":
      if (hub.helloMsg && Array.isArray(msg.ssh_hosts)) {
        hub.helloMsg = { ...hub.helloMsg, ssh_hosts: msg.ssh_hosts };
      }
      sendToOwnerOrBroadcast(msg, { clearOwner: true, broadcastFallback: true });
      break;
    case "opened": {
      let s = hub.sessions.get(msg.id);
      if (!s) {
        s = {
          id: msg.id,
          kind: msg.kind || "local",
          label: msg.label || msg.kind || "Local",
          lastShell: "",
          lastSSH: null,
          cols: 80,
          rows: 24,
          ended: false,
          chunks: [],
          bytes: 0,
        };
        hub.sessions.set(msg.id, s);
      } else {
        s.kind = msg.kind || s.kind;
        s.label = msg.label || s.label;
        s.ended = false;
      }
      broadcastToBubbleClients(msg);
      break;
    }
    case "output": {
      const s = hub.sessions.get(msg.id);
      if (s && msg.data) {
        appendSessionChunk(s, msg.data);
      }
      broadcastToBubbleClients(msg);
      if (hub.clients.size === 0) {
        notifyActiveTabActivity();
      }
      break;
    }
    case "exit": {
      const s = hub.sessions.get(msg.id);
      if (s) s.ended = true;
      broadcastToBubbleClients(msg);
      break;
    }
    case "error": {
      const s = msg.id && !msg.req_id ? hub.sessions.get(msg.id) : null;
      if (s) s.ended = true;
      if (msg.req_id) {
        sendToOwnerOrBroadcast(msg, { clearOwner: true, broadcastFallback: false });
      } else {
        broadcastToBubbleClients(msg);
      }
      break;
    }
    case "hostkey_prompt":
    case "tunnel_list_ok":
    case "tunnel_event":
      if (msg.req_id) hub.reqOwners.delete(msg.req_id);
      broadcastToBubbleClients(msg);
      break;
    case "tunnel_err":
    case "known_hosts_data":
    case "sftp_list_ok":
    case "sftp_preview_ok":
    case "sftp_op_ok":
    case "sftp_err":
      sendToOwnerOrBroadcast(msg, { clearOwner: true, broadcastFallback: false });
      break;
    case "sftp_upload_ready":
    case "sftp_upload_ack":
      sendToOwnerOrBroadcast(msg, { clearOwner: false, broadcastFallback: false });
      break;
    case "sftp_download_chunk":
      sendToOwnerOrBroadcast(msg, { clearOwner: Boolean(msg.eof), broadcastFallback: false });
      break;
    default:
      break;
  }
}

function serializeHubState() {
  const sessions = [];
  for (const s of hub.sessions.values()) {
    sessions.push({
      id: s.id,
      kind: s.kind,
      label: s.label,
      lastShell: s.lastShell,
      lastSSH: s.lastSSH,
      cols: s.cols,
      rows: s.rows,
      ended: s.ended,
      chunks: s.chunks,
    });
  }
  return {
    type: "sync_state",
    mode: hub.mode,
    detail: hub.detail,
    helloMsg: hub.helloMsg,
    sessions,
  };
}

api?.runtime?.onConnect?.addListener((port) => {
  if (port.name !== "shellzero-bubble-bridge") return;
  hub.clients.add(port);

  port.onDisconnect.addListener(() => {
    void api.runtime?.lastError;
    hub.clients.delete(port);
    // Cancel any in-flight SFTP uploads/downloads owned by the disconnected Bubble view.
    for (const [reqId, owner] of [...hub.reqOwners.entries()]) {
      if (owner.port !== port) continue;
      hub.reqOwners.delete(reqId);
      if (owner.isTransfer && hub.port && hub.mode === "native") {
        try {
          hub.port.postMessage({ type: "sftp_cancel", id: owner.sessionId || "", req_id: reqId });
        } catch {}
      }
    }
  });

  port.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === "connect_native") {
      ensureHubNativeConnected();
      port.postMessage(serializeHubState());
      return;
    }
    if (msg.req_id) {
      if (msg.type === "sftp_cancel") {
        hub.reqOwners.delete(msg.req_id);
      } else if (
        msg.type.startsWith("sftp_") ||
        msg.type.startsWith("tunnel_") ||
        msg.type.startsWith("known_hosts_") ||
        msg.type === "ssh_hosts_reload"
      ) {
        const prev = hub.reqOwners.get(msg.req_id);
        hub.reqOwners.set(msg.req_id, {
          port,
          sessionId: msg.id || prev?.sessionId || "",
          isTransfer:
            Boolean(prev?.isTransfer) ||
            msg.type === "sftp_download" ||
            msg.type === "sftp_upload_start",
        });
      }
    }
    if (msg.type === "open_local") {
      hub.sessions.set(msg.id, {
        id: msg.id,
        kind: "local",
        label: "Local",
        lastShell: msg.shell || "",
        lastSSH: null,
        cols: msg.cols || 80,
        rows: msg.rows || 24,
        ended: false,
        chunks: [],
        bytes: 0,
      });
    } else if (msg.type === "open_ssh") {
      // Never retain password in background metadata; forward once to native host.
      const { alias, host, port: sshPort, user, key_path, proxy_jump, tunnels } = msg;
      const label = alias || `${user || "ssh"}@${host}`;
      const existing = hub.sessions.get(msg.id);
      const safeMeta = { alias, host, port: sshPort, user, key_path, proxy_jump, ...(Array.isArray(tunnels) ? { tunnels } : {}) };
      if (existing) {
        existing.kind = "ssh";
        existing.label = label;
        existing.lastSSH = safeMeta;
        existing.ended = false;
      } else {
        hub.sessions.set(msg.id, {
          id: msg.id,
          kind: "ssh",
          label,
          lastShell: "",
          lastSSH: safeMeta,
          cols: msg.cols || 80,
          rows: msg.rows || 24,
          ended: false,
          chunks: [],
          bytes: 0,
        });
      }
    } else if (msg.type === "resize") {
      const s = hub.sessions.get(msg.id);
      if (s) {
        s.cols = msg.cols || s.cols;
        s.rows = msg.rows || s.rows;
      }
    } else if (msg.type === "close") {
      hub.sessions.delete(msg.id);
    }

    if (hub.port && hub.mode === "native") {
      try {
        hub.port.postMessage(msg);
      } catch {}
    }
  });

  // Immediately sync live state (and auto-connect native host if not already connected).
  ensureHubNativeConnected();
  port.postMessage(serializeHubState());
});

// ---------------------------------------------------------------------------
// Dynamic Floating Circular Bubble Injection
// ---------------------------------------------------------------------------

async function hasBubbleHostPermission() {
  if (!api?.permissions?.contains) return false;
  try {
    return await api.permissions.contains({ origins: BUBBLE_ORIGINS });
  } catch {
    return false;
  }
}

async function injectBubbleIntoTab(tabId) {
  if (!tabId || !api?.scripting?.executeScript) return false;
  try {
    await api.scripting.executeScript({
      target: { tabId, allFrames: false },
      files: ["content/bubble.js"],
    });
    return true;
  } catch {
    return false;
  }
}

async function syncBubbleRegistration(enabled, openActiveTab = false) {
  if (!api?.scripting) return false;
  await ensureBubbleNonce();

  if (!enabled) {
    try {
      const existing = await api.scripting.getRegisteredContentScripts({ ids: [BUBBLE_SCRIPT_ID] });
      if (existing && existing.length > 0) {
        await api.scripting.unregisterContentScripts({ ids: [BUBBLE_SCRIPT_ID] });
      }
    } catch {}
    try {
      const permitted = await hasBubbleHostPermission();
      if (permitted) {
        const tabs = await api.tabs.query({});
        for (const t of tabs) {
          if (t.id && !t.discarded && isInjectableUrl(t.url)) {
            safeTabsSendMessage(t.id, { type: "bubble_set_enabled", enabled: false });
          }
        }
      }
    } catch {}
    return true;
  }

  const permitted = await hasBubbleHostPermission();
  if (!permitted) return false;

  try {
    const existing = await api.scripting.getRegisteredContentScripts({ ids: [BUBBLE_SCRIPT_ID] });
    if (!existing || existing.length === 0) {
      await api.scripting.registerContentScripts([
        {
          id: BUBBLE_SCRIPT_ID,
          matches: BUBBLE_ORIGINS,
          js: ["content/bubble.js"],
          runAt: "document_idle",
          allFrames: false,
          persistAcrossSessions: true,
        },
      ]);
    }
  } catch {}

  try {
    const tabs = await api.tabs.query({ currentWindow: true });
    let activeInjected = false;
    for (const t of tabs) {
      if (!t.id || t.discarded || !isInjectableUrl(t.url)) continue;
      const injected = await injectBubbleIntoTab(t.id);
      if (injected) {
        if (t.active) activeInjected = true;
        safeTabsSendMessage(t.id, {
          type: "bubble_set_enabled",
          enabled: true,
          open: Boolean(openActiveTab && t.active),
        });
      }
    }
    return activeInjected;
  } catch {
    return false;
  }
}

async function restoreBubbleStateOnStartup() {
  try {
    const saved = await api.storage?.local?.get?.("bubbleEnabled");
    if (saved?.bubbleEnabled) {
      await syncBubbleRegistration(true, false);
    }
  } catch {}
}

// ---------------------------------------------------------------------------
// Floating Always-on-Top PiP Launcher & Side Panel Helpers
// ---------------------------------------------------------------------------

async function openFloatingLauncher(returnTabId) {
  // Chrome/Edge: reuse or open tiny pinned launcher tab for true Always-on-Top Document PiP.
  if (api?.sidePanel) {
    const base = api.runtime.getURL("terminal.html");
    const suffix = returnTabId ? `?float=1&returnTab=${returnTabId}` : "?float=1";
    const targetUrl = `${base}${suffix}`;
    try {
      const pinned = await api.tabs.query({ pinned: true, currentWindow: true });
      const existing = pinned.find((t) => typeof t.url === "string" && t.url.startsWith(base));
      if (existing?.id) {
        await api.tabs.update(existing.id, { url: targetUrl, active: true });
        return;
      }
    } catch {}
    await api.tabs.create({
      url: targetUrl,
      pinned: true,
      active: true,
    });
    return;
  }
  // Firefox fallback: compact floating popup window.
  if (api?.windows?.create) {
    await api.windows.create({
      url: api.runtime.getURL("terminal.html?view=tab"),
      type: "popup",
      width: 560,
      height: 360,
    });
  }
}

async function closeSidePanelCleanly() {
  if (!api?.sidePanel?.setOptions) return;
  try {
    await api.sidePanel.setOptions({ enabled: false });
    await api.sidePanel.setOptions({ path: "terminal.html", enabled: true });
  } catch {}
}

let _registeringMenus = false;
let _pendingMenuLang = null;
async function registerContextMenus(langOverride = null) {
  if (!api?.contextMenus) return;
  if (_registeringMenus) {
    _pendingMenuLang = langOverride;
    return;
  }
  _registeringMenus = true;
  let langPref = langOverride;
  if (langPref == null) {
    try {
      const saved = await api.storage?.local?.get?.("language");
      langPref = typeof saved?.language === "string" ? saved.language : "auto";
    } catch {
      langPref = "auto";
    }
  }
  const [titleBubble, titleFloat, titleTab] = await Promise.all([
    bgMsg("ctxBubble", langPref),
    bgMsg("ctxFloat", langPref),
    bgMsg("ctxTab", langPref),
  ]);
  const ignoreErr = () => {
    void api.runtime?.lastError;
  };
  api.contextMenus.removeAll(() => {
    void api.runtime?.lastError;
    api.contextMenus.create(
      {
        id: "shellzero-bubble",
        title: titleBubble,
        contexts: ["action"],
      },
      ignoreErr,
    );
    api.contextMenus.create(
      {
        id: "shellzero-float",
        title: titleFloat,
        contexts: ["action"],
      },
      ignoreErr,
    );
    api.contextMenus.create(
      {
        id: "shellzero-tab",
        title: titleTab,
        contexts: ["action"],
      },
      () => {
        void api.runtime?.lastError;
        _registeringMenus = false;
        if (_pendingMenuLang !== null) {
          const next = _pendingMenuLang;
          _pendingMenuLang = null;
          registerContextMenus(next);
        }
      },
    );
  });
}

api?.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local" || !changes.language) return;
  registerContextMenus(changes.language.newValue || "auto");
});

api?.runtime?.onInstalled?.addListener(() => {
  registerContextMenus();
  restoreBubbleStateOnStartup();
});
api?.runtime?.onStartup?.addListener(() => {
  registerContextMenus();
  restoreBubbleStateOnStartup();
});

api?.runtime?.onMessage?.addListener((msg, sender, sendResponse) => {
  if (sender?.id && sender.id !== api.runtime.id) return false;
  if (!msg || !msg.type) return false;

  if (msg.type === "close_side_panel") {
    closeSidePanelCleanly().finally(() => sendResponse?.({ ok: true }));
    return true;
  }

  if (msg.type === "get_bubble_config") {
    Promise.all([ensureBubbleNonce(), api.storage?.local?.get?.(["bubbleEnabled"])])
      .then(([nonce, saved]) => {
        sendResponse?.({
          nonce,
          enabled: Boolean(saved?.bubbleEnabled),
          hasActiveSessions: hub.sessions.size > 0,
        });
      })
      .catch(() => sendResponse?.({ nonce: "", enabled: false }));
    return true;
  }

  if (msg.type === "bubble_set_global") {
    const enabled = Boolean(msg.enabled);
    const openNow = Boolean(msg.openNow);
    (async () => {
      await api.storage?.local?.set?.({ bubbleEnabled: enabled });
      const ok = await syncBubbleRegistration(enabled, openNow);
      if (enabled && openNow && msg.closeSidePanel) {
        await closeSidePanelCleanly();
      }
      sendResponse?.({ ok, enabled });
    })().catch(() => sendResponse?.({ ok: false, enabled: false }));
    return true;
  }

  return false;
});

api?.contextMenus?.onClicked?.addListener(async (info, tab) => {
  if (info.menuItemId === "shellzero-bubble") {
    try {
      const saved = await api.storage?.local?.get?.("bubbleEnabled");
      const next = !saved?.bubbleEnabled;
      if (next) {
        let granted = await hasBubbleHostPermission();
        if (!granted && api.permissions?.request) {
          granted = await api.permissions.request({ origins: BUBBLE_ORIGINS });
        }
        if (!granted) return;
      }
      await api.storage?.local?.set?.({ bubbleEnabled: next });
      await syncBubbleRegistration(next, next);
    } catch {}
  } else if (info.menuItemId === "shellzero-float") {
    openFloatingLauncher(tab?.id).catch?.(() => {});
  } else if (info.menuItemId === "shellzero-tab") {
    api.tabs.create({ url: api.runtime.getURL("terminal.html?view=tab") }).catch?.(() => {});
  }
});

api?.commands?.onCommand?.addListener(async (command) => {
  if (command !== "open-float") return;
  try {
    const [cur] = await api.tabs.query({ active: true, currentWindow: true });
    await openFloatingLauncher(cur?.id);
  } catch {
    await openFloatingLauncher(null);
  }
});
