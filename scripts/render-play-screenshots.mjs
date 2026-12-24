#!/usr/bin/env node
/**
 * Frames real ShellZero Android 15 screenshots (1080x2400) into crisp
 * 1080x1920 Google Play Store editorial artwork matching Keyrook's Warm Paper
 * (#FAF7F0) brand identity.
 *
 * Automatically strips Android Emulator-only status-bar debug icons (the small
 * serial-console rectangle) while keeping every real ShellZero UI pixel intact.
 *
 * Usage:
 *   node scripts/render-play-screenshots.mjs --src-emu .tmp/emu-v020-shots/.tmp/emulator-artifacts
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "store-assets/play/screenshots");

function parseArgs(argv) {
  const args = {
    srcEmu: path.join(ROOT, ".tmp/emulator-artifacts"),
    srcKeynote: path.join(ROOT, ".tmp/keynote/screens-clean"),
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--src-emu" && argv[i + 1]) args.srcEmu = path.resolve(argv[++i]);
    if (argv[i] === "--src-keynote" && argv[i + 1]) args.srcKeynote = path.resolve(argv[++i]);
  }
  return args;
}

function findChromium() {
  const pwDir = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (fs.existsSync(pwDir)) {
    for (const entry of fs.readdirSync(pwDir).sort().reverse()) {
      if (entry.startsWith("chromium_headless_shell-")) {
        for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64", "chrome-headless-shell-linux64"]) {
          const bin = path.join(pwDir, entry, sub, "chrome-headless-shell");
          if (fs.existsSync(bin)) return bin;
        }
      }
    }
  }
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(macChrome)) return macChrome;
  throw new Error("No Chromium binary found to render Play Store screenshots.");
}

const args = parseArgs(process.argv.slice(2));
const CHROMIUM = findChromium();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "shellzero-play-shots-"));
fs.mkdirSync(OUT_DIR, { recursive: true });

function loadDataUri(p) {
  if (!fs.existsSync(p)) {
    throw new Error(`Missing source screenshot: ${p}`);
  }
  return `data:image/png;base64,${fs.readFileSync(p).toString("base64")}`;
}

function resolveFirst(candidates) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  throw new Error(`None of the candidate screenshots exist:\n  - ${candidates.join("\n  - ")}`);
}

const CARDS = [
  {
    file: "01-terminal.png",
    dot: "#3465CE",
    badge: "Native libghostty-vt · Go Core",
    title: "Real SSH2 & TrueColor on Android",
    sub: "Zero WebView, zero cloud relay — crisp Unicode, IME & 1-hand quick keys.",
    src: resolveFirst([
      path.join(args.srcKeynote, "s09_ssh_uptime.png"),
      path.join(args.srcKeynote, "s06_ssh_docker.png"),
      path.join(args.srcEmu, "05-ssh-live.png"),
    ]),
    stripEmuIcon: "none",
  },
  {
    file: "02-sftp-browser.png",
    dot: "#2E9D57",
    badge: "Built-in SFTP · Zero Storage Perms",
    title: "Browse & transfer files over SSH2",
    sub: "Quick-view logs, create folders, rename, delete & SAF upload/download.",
    src: resolveFirst([
      path.join(args.srcEmu, "06-sftp-browser.png"),
    ]),
    stripEmuIcon: "ssh",
    backdropTerminal: resolveFirst([
      path.join(args.srcKeynote, "s06_ssh_docker.png"),
    ]),
  },
  {
    file: "03-port-forwarding.png",
    dot: "#ECAE1A",
    badge: "SSH Tunnels · -L / -R / -D SOCKS5",
    title: "Port forwarding with live TX/RX",
    sub: "Loopback-only local tunnels (127.0.0.1), saved rules & ssh -L/-R/-D.",
    src: resolveFirst([
      path.join(args.srcEmu, "07-port-forwarding.png"),
    ]),
    stripEmuIcon: "ssh",
    backdropTerminal: resolveFirst([
      path.join(args.srcKeynote, "s06_ssh_docker.png"),
    ]),
  },
  {
    file: "04-ssh-hosts.png",
    dot: "#3465CE",
    badge: "ProxyJump · ~/.ssh/config · Keystore",
    title: "Saved hosts & Keystore Ed25519",
    sub: "Import ~/.ssh/config, manage known_hosts & lock keys with biometrics.",
    src: resolveFirst([
      path.join(args.srcEmu, "04-ssh-sheet.png"),
      path.join(args.srcKeynote, "s03_ssh_sheet.png"),
    ]),
    stripEmuIcon: "local",
  },
  {
    file: "05-themes-settings.png",
    dot: "#ECAE1A",
    badge: "10 Curated Themes · Privacy Screen",
    title: "Keyrook Night, Paper, OLED & more",
    sub: "Pinch-to-zoom, Keep Screen Awake, FLAG_SECURE & session log export.",
    src: resolveFirst([
      path.join(args.srcEmu, "03-settings-sheet.png"),
    ]),
    stripEmuIcon: "local",
  },
  {
    file: "06-tofu-security.png",
    dot: "#DD4839",
    badge: "Strict TOFU · MIT Open Source",
    title: "Verify every host key — zero telemetry",
    sub: "No accounts, no ads, no tracking. Direct SSH2 from your device.",
    src: resolveFirst([
      path.join(args.srcKeynote, "s05_tofu.png"),
      path.join(args.srcEmu, "02-terminal-commands.png"),
    ]),
    stripEmuIcon: "none",
  },
];

const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1080px; height: 1920px; overflow: hidden;
    background: #FAF7F0; color: #1E1C19;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 1080px; height: 1920px;
    padding: 58px 64px 42px;
    display: flex; flex-direction: column; align-items: center;
    background: radial-gradient(circle at 50% 0%, #FFFFFF 0%, #FAF7F0 65%, #F2ECE0 100%);
  }
  .pill {
    display: inline-flex; align-items: center; gap: 11px;
    padding: 11px 22px; border-radius: 999px;
    background: #FFFFFF; border: 1.5px solid #DED7C8;
    box-shadow: 0 3px 10px rgba(30,28,25,0.06);
    font-size: 23px; font-weight: 650; color: #1E1C19;
    letter-spacing: -0.01em;
  }
  .pill-dot {
    width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0;
  }
  h1 {
    margin-top: 24px;
    font-size: 54px; font-weight: 780; letter-spacing: -0.032em; line-height: 1.08;
    text-align: center; color: #1E1C19; max-width: 960px;
  }
  p.sub {
    margin-top: 14px;
    font-size: 26.5px; font-weight: 450; line-height: 1.38;
    text-align: center; color: #5A554C; max-width: 920px;
  }
  .device-wrap {
    margin-top: 38px;
    width: 716px;
    height: 1552px;
    border-radius: 56px;
    background: #1C1B19;
    padding: 16px;
    box-shadow:
      0 28px 64px rgba(30,28,25,0.22),
      0 6px 18px rgba(30,28,25,0.12),
      inset 0 0 0 2px rgba(255,255,255,0.12);
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .screen {
    width: 684px;
    height: 1520px;
    border-radius: 40px;
    overflow: hidden;
    background: #0A0909;
    position: relative;
  }
  .screen img {
    width: 684px;
    height: 1520px;
    display: block;
  }
  /* Cleanly covers ONLY the Android Emulator serial-console square beside the clock/FGS icon */
  .emu-mask-local {
    position: absolute;
    left: 100px;
    top: 20px;
    width: 42px;
    height: 36px;
    background: #0A0909;
  }
  .emu-mask-ssh {
    position: absolute;
    left: 134px;
    top: 20px;
    width: 42px;
    height: 36px;
    background: #0A0909;
  }
  /* Replaces the dimmed CI mock-ssh fixture banner strip above bottom sheets with real dimmed Ubuntu docker ps capture */
  .dim-term-strip {
    position: absolute;
    left: 0;
    top: 242px;
    width: 684px;
    height: 196px;
    overflow: hidden;
    background: #0A0909;
  }
  .dim-term-strip img {
    width: 684px;
    height: auto;
    margin-top: -172px;
    opacity: 0.42;
    display: block;
  }
`;

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

try {
  // Remove legacy v0.1.0 numbered filenames replaced by v0.2.0 set
  for (const oldFile of ["02-ssh-hosts.png", "03-themes-settings.png", "04-fast-launch.png"]) {
    const p = path.join(OUT_DIR, oldFile);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  for (const card of CARDS) {
    const uri = loadDataUri(card.src);
    const backdropHtml = card.backdropTerminal
      ? `<div class="dim-term-strip"><img src="${loadDataUri(card.backdropTerminal)}" alt="" /></div>`
      : "";
    const emuMaskHtml =
      card.stripEmuIcon === "ssh"
        ? '<div class="emu-mask-ssh"></div>'
        : card.stripEmuIcon === "local"
          ? '<div class="emu-mask-local"></div>'
          : "";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${CSS}</style></head><body>
      <div class="canvas">
        <div class="pill"><span class="pill-dot" style="background:${card.dot}"></span><span>${esc(card.badge)}</span></div>
        <h1>${esc(card.title)}</h1>
        <p class="sub">${esc(card.sub)}</p>
        <div class="device-wrap">
          <div class="screen">
            <img src="${uri}" alt="" />
            ${backdropHtml}
            ${emuMaskHtml}
          </div>
        </div>
      </div>
    </body></html>`;
    const htmlPath = path.join(TMP, `${card.file}.html`);
    const outPath = path.join(OUT_DIR, card.file);
    fs.writeFileSync(htmlPath, html);
    execFileSync(
      CHROMIUM,
      [
        "--headless",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--force-device-scale-factor=1",
        "--window-size=1080,1920",
        `--screenshot=${outPath}`,
        `file://${htmlPath}`,
      ],
      { stdio: "pipe" },
    );
    const stat = fs.statSync(outPath);
    console.log(`✓ ${card.file} (${(stat.size / 1024).toFixed(1)} KiB) <- ${path.relative(ROOT, card.src)}`);
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
