/**
 * ShellZero 10-Second Setup Command Generator & Clipboard URL Extractor
 *
 * Pure, DOM-free helpers so both the Extension UI and automated Node tests
 * verify exact OS/Browser/Extension-ID commands.
 */

export function detectOS(userAgent = "", platform = "") {
  const s = `${platform} ${userAgent}`.toLowerCase();
  if (s.includes("mac") || s.includes("darwin")) return "macos";
  if (s.includes("win")) return "windows";
  return "linux";
}

export function detectBrowser(userAgent = "") {
  return userAgent.toLowerCase().includes("firefox") ? "firefox" : "chromium";
}

export function buildInstallCommand({ os, browser, extensionId, source = "local" }) {
  const id = extensionId || "<extension-id>";
  const isFF = browser === "firefox";

  if (os === "windows") {
    if (source === "release") {
      return isFF
        ? `$ff=1; irm https://keyrook.com/shellzero/install.ps1 | iex`
        : `$id="${id}"; irm https://keyrook.com/shellzero/install.ps1 | iex`;
    }
    return isFF
      ? `& "$HOME\\Documents\\shellzero\\scripts\\install-host.ps1" -Firefox`
      : `& "$HOME\\Documents\\shellzero\\scripts\\install-host.ps1" -ChromeId "${id}"`;
  }

  // macOS & Linux
  if (source === "release") {
    return isFF
      ? `curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --firefox`
      : `curl -fsSL https://keyrook.com/shellzero/install.sh | sh -s -- --chrome-id ${id}`;
  }
  return isFF
    ? `~/Documents/shellzero/scripts/install-host.sh --firefox`
    : `~/Documents/shellzero/scripts/install-host.sh --chrome-id ${id}`;
}

export function buildWSCommand({ os, source = "local" }) {
  if (source === "release") {
    return "shellzero-host --ws 127.0.0.1:47321";
  }
  if (os === "windows") {
    return `& "$HOME\\Documents\\shellzero\\.tmp\\shellzero-host.exe" --ws 127.0.0.1:47321`;
  }
  return `~/Documents/shellzero/.tmp/shellzero-host --ws 127.0.0.1:47321`;
}

export function openTerminalHint(os) {
  switch (os) {
    case "macos":
      return "Press Cmd + Space → type Terminal → paste (Cmd + V) → Enter.";
    case "windows":
      return "Press Win + X → click Terminal / PowerShell → paste (Ctrl + V) → Enter.";
    default:
      return "Press Ctrl + Alt + T → paste (Ctrl + Shift + V) → Enter.";
  }
}

/**
 * Extracts a clean ws:// or wss:// URL even if the user copied multiple lines
 * of terminal output from `shellzero-host --ws`.
 */
export function extractWebSocketURL(clipboardText) {
  if (!clipboardText) return "";
  const m = String(clipboardText).match(/wss?:\/\/[^\s"'<>]+/);
  return m ? m[0].trim() : "";
}

/**
 * Safely quotes a file path or filename for POSIX shells (zsh/bash/sh) when it
 * contains whitespace or shell metacharacters, preserving Vietnamese/Unicode intact.
 */
export function shellQuoteArg(arg) {
  const s = String(arg || "").normalize("NFC");
  if (!s) return "''";
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s)) {
    return s;
  }
  return `'${s.replace(/'/g, "'\\''")}'`;
}
