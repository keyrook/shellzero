/**
 * ShellZero MV3 Background Worker
 * Opens the terminal in the browser Side Panel on Chrome/Edge, Sidebar/Tab on Firefox,
 * and exposes right-click & keyboard-command launchers for the Floating Always-on-Top Mini Window.
 */

const api = globalThis.chrome || globalThis.browser;

if (api?.sidePanel?.setPanelBehavior) {
  api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else if (api?.action?.onClicked) {
  api.action.onClicked.addListener(() => {
    api.tabs.create({ url: api.runtime.getURL("terminal.html") });
  });
}

async function openFloatingLauncher(returnTabId) {
  // Chrome/Edge: open tiny pinned launcher tab for true OS-level Always-on-Top Document PiP.
  if (api?.sidePanel) {
    const suffix = returnTabId ? `?float=1&returnTab=${returnTabId}` : "?float=1";
    await api.tabs.create({
      url: api.runtime.getURL(`terminal.html${suffix}`),
      pinned: true,
      active: true,
    });
    return;
  }
  // Firefox fallback: compact floating popup window.
  if (api?.windows?.create) {
    await api.windows.create({
      url: api.runtime.getURL("terminal.html"),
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

function registerContextMenus() {
  if (!api?.contextMenus) return;
  api.contextMenus.removeAll(() => {
    api.contextMenus.create({
      id: "shellzero-float",
      title: "📌 Float Always-on-Top Mini Window",
      contexts: ["action"],
    });
    api.contextMenus.create({
      id: "shellzero-tab",
      title: "↗ Open in Full Tab",
      contexts: ["action"],
    });
  });
}

api?.runtime?.onInstalled?.addListener(() => {
  registerContextMenus();
  closeSidePanelCleanly();
});
api?.runtime?.onStartup?.addListener(registerContextMenus);

api?.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "close_side_panel") {
    closeSidePanelCleanly().finally(() => sendResponse?.({ ok: true }));
    return true;
  }
  return false;
});

api?.contextMenus?.onClicked?.addListener((info, tab) => {
  if (info.menuItemId === "shellzero-float") {
    openFloatingLauncher(tab?.id);
  } else if (info.menuItemId === "shellzero-tab") {
    api.tabs.create({ url: api.runtime.getURL("terminal.html") });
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
