/**
 * ShellZero MV3 Background Worker
 * Opens the terminal in the browser Side Panel on Chrome/Edge, or a Tab on Firefox.
 */

const api = globalThis.chrome || globalThis.browser;

if (api?.sidePanel?.setPanelBehavior) {
  api.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} else if (api?.action?.onClicked) {
  api.action.onClicked.addListener(() => {
    api.tabs.create({ url: api.runtime.getURL("terminal.html") });
  });
}
