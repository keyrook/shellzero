#!/usr/bin/env node
/**
 * Keyrook Studio 1920x1080 60fps compositor for ShellZero's Android 15
 * FOREGROUND_SERVICE_SPECIAL_USE verification video.
 *
 * Keeps the real Android 15 Pixel 6 screen capture 100% authentic and unmodified
 * inside a precision titanium device frame while rendering a synchronized obsidian
 * editorial presentation (ambient volumetric lighting, spring-eased phase headlines,
 * live 5-step verification rail, and real-time service telemetry).
 *
 * Usage:
 *   node scripts/render-fgs-studio.mjs \
 *     --input .tmp/fgs-demo-<run>/fgs-demo.mp4 \
 *     --timestamps .tmp/fgs-demo-<run>/timestamps.json \
 *     --output .tmp/shellzero-fgs-studio.mp4
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

// Load Playwright from sibling keyrook.com workspace (no extra local install needed)
const require = createRequire(resolve(ROOT, '../keyrook.com/package.json'));
const { chromium } = require('playwright');

function parseArgs(argv) {
  const args = {
    input: null,
    timestamps: null,
    output: resolve(ROOT, '.tmp/shellzero-fgs-studio.mp4'),
    fps: 30,
    previewOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--input') args.input = resolve(argv[++i]);
    else if (k === '--timestamps') args.timestamps = resolve(argv[++i]);
    else if (k === '--output') args.output = resolve(argv[++i]);
    else if (k === '--fps') args.fps = Number(argv[++i]) || 30;
    else if (k === '--preview-only') args.previewOnly = true;
    else throw new Error(`Unknown flag: ${k}`);
  }
  if (!args.input || !existsSync(args.input)) throw new Error(`Missing --input video: ${args.input}`);
  if (!args.timestamps || !existsSync(args.timestamps)) throw new Error(`Missing --timestamps JSON: ${args.timestamps}`);
  return args;
}

function probeDuration(videoPath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath],
    { encoding: 'utf8' },
  ).trim();
  return parseFloat(out);
}

// Exact pixel geometry on the 1920x1080 canvas (9:20 exact ratio: 432 x 960)
const SCREEN = { x: 176, y: 60, w: 432, h: 960, rx: 34 };
const INTRO_SEC = 2.2;
const OUTRO_SEC = 2.8;

function buildStudioHtml({ markDataUri, phases, introSec, videoSec, outroSec }) {
  const configJson = JSON.stringify({ SCREEN, phases, introSec, videoSec, outroSec });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1920px;
    height: 1080px;
    overflow: hidden;
    background: #08090d;
    color: #f4f2ec;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }

  .stage {
    position: relative;
    width: 1920px;
    height: 1080px;
    background:
      radial-gradient(1100px 800px at 22% 52%, var(--glow-a, rgba(52,101,206,0.16)), transparent 68%),
      radial-gradient(900px 700px at 84% 18%, var(--glow-b, rgba(244,242,236,0.045)), transparent 66%),
      linear-gradient(145deg, #0b0d13 0%, #090a0f 55%, #07080b 100%);
  }

  /* Subtle architectural dot grid */
  .grid-bg {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(244, 242, 236, 0.055) 1px, transparent 1px);
    background-size: 32px 32px;
    mask-image: radial-gradient(ellipse 90% 90% at 50% 50%, #000 35%, transparent 100%);
    -webkit-mask-image: radial-gradient(ellipse 90% 90% at 50% 50%, #000 35%, transparent 100%);
    pointer-events: none;
  }

  /* Precision Titanium Pixel 6 Chassis around SCREEN (176, 60, 432x960) */
  .phone-wrap {
    position: absolute;
    left: ${SCREEN.x - 16}px;
    top: ${SCREEN.y - 16}px;
    width: ${SCREEN.w + 32}px;
    height: ${SCREEN.h + 32}px;
    border-radius: 50px;
    background: linear-gradient(155deg, #2d313d 0%, #171920 35%, #111318 70%, #242833 100%);
    box-shadow:
      0 42px 96px rgba(0, 0, 0, 0.72),
      0 14px 36px rgba(0, 0, 0, 0.55),
      0 0 80px var(--phone-aura, rgba(52, 101, 206, 0.16)),
      inset 0 1px 1.5px rgba(255, 255, 255, 0.22),
      inset 0 -1px 1.5px rgba(255, 255, 255, 0.08);
    padding: 16px;
  }
  .phone-wrap::before {
    /* Hardware power & volume rockers */
    content: "";
    position: absolute;
    right: -4px;
    top: 230px;
    width: 4px;
    height: 64px;
    border-radius: 0 3px 3px 0;
    background: linear-gradient(180deg, #3c4150, #1f222b);
  }
  .phone-wrap::after {
    content: "";
    position: absolute;
    right: -4px;
    top: 326px;
    width: 4px;
    height: 112px;
    border-radius: 0 3px 3px 0;
    background: linear-gradient(180deg, #3c4150, #1f222b);
  }
  .phone-inner-bezel {
    width: 100%;
    height: 100%;
    border-radius: 36px;
    background: #050507;
    box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.07);
  }

  /* Right editorial presentation panel */
  .panel {
    position: absolute;
    left: 716px;
    top: 64px;
    width: 1104px;
    height: 952px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  .brand-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 24px;
    border-bottom: 1px solid rgba(244, 242, 236, 0.08);
  }
  .brand-left {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .brand-mark {
    width: 44px;
    height: 44px;
    border-radius: 11px;
    filter: drop-shadow(0 6px 16px rgba(52, 101, 206, 0.35));
  }
  .brand-name {
    font-size: 24px;
    font-weight: 650;
    letter-spacing: -0.025em;
    color: #f4f2ec;
  }
  .brand-sep {
    width: 1px;
    height: 20px;
    background: rgba(244, 242, 236, 0.16);
  }
  .brand-sub {
    font-size: 16px;
    font-weight: 450;
    color: #969aa6;
    letter-spacing: -0.005em;
  }
  .brand-pills {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .pill {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 12.5px;
    font-weight: 550;
    letter-spacing: 0.04em;
    padding: 7px 13px;
    border-radius: 999px;
    background: rgba(244, 242, 236, 0.045);
    border: 1px solid rgba(244, 242, 236, 0.1);
    color: #c8cbd4;
  }
  .pill-cobalt {
    background: rgba(52, 101, 206, 0.16);
    border-color: rgba(84, 134, 245, 0.36);
    color: #99bbff;
  }

  /* Dynamic Hero Phase Headline */
  .hero {
    padding: 28px 0 22px;
    min-height: 158px;
  }
  .hero-kicker {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent-text, #82aaff);
    margin-bottom: 12px;
  }
  .hero-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent-dot, #4c7ef3);
    box-shadow: 0 0 14px var(--accent-dot, #4c7ef3);
  }
  .hero-title {
    font-size: 44px;
    font-weight: 680;
    line-height: 1.12;
    letter-spacing: -0.032em;
    color: #f6f4ee;
    margin-bottom: 12px;
  }
  .hero-desc {
    font-size: 19px;
    line-height: 1.48;
    color: #9ca0ad;
    max-width: 980px;
  }

  /* 5-step Architectural Timeline */
  .timeline {
    display: flex;
    flex-direction: column;
    gap: 12px;
    flex: 1;
    justify-content: center;
  }
  .step {
    position: relative;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 16px 22px;
    border-radius: 16px;
    background: rgba(255, 255, 255, 0.02);
    border: 1px solid rgba(255, 255, 255, 0.055);
    overflow: hidden;
  }
  .step.is-done {
    background: rgba(34, 197, 94, 0.035);
    border-color: rgba(34, 197, 94, 0.14);
  }
  .step.is-active {
    background: linear-gradient(105deg, rgba(52, 101, 206, 0.14) 0%, rgba(255, 255, 255, 0.035) 100%);
    border-color: rgba(102, 148, 250, 0.42);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.1);
  }
  .step.is-active.is-emerald {
    background: linear-gradient(105deg, rgba(34, 197, 94, 0.14) 0%, rgba(52, 101, 206, 0.06) 100%);
    border-color: rgba(52, 211, 153, 0.45);
  }
  .step-badge {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 13px;
    font-weight: 650;
    flex-shrink: 0;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #7c808e;
  }
  .step.is-active .step-badge {
    background: #3465ce;
    border-color: #6b96f7;
    color: #fff;
    box-shadow: 0 0 18px rgba(52, 101, 206, 0.5);
  }
  .step.is-active.is-emerald .step-badge {
    background: #16a34a;
    border-color: #4ade80;
    box-shadow: 0 0 18px rgba(34, 197, 94, 0.5);
  }
  .step.is-done .step-badge {
    background: rgba(34, 197, 94, 0.16);
    border-color: rgba(34, 197, 94, 0.35);
    color: #4ade80;
  }
  .step-body {
    flex: 1;
    min-width: 0;
  }
  .step-title {
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: #767a87;
    margin-bottom: 3px;
  }
  .step.is-done .step-title { color: #d6d9e0; }
  .step.is-active .step-title { color: #f8f6f0; }
  .step-sub {
    font-size: 14px;
    color: #5b5f6c;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
  }
  .step.is-done .step-sub { color: #8c919e; }
  .step.is-active .step-sub { color: #b7c6e8; }
  .step.is-active.is-emerald .step-sub { color: #a7e8c0; }

  .step-tag {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.05em;
    padding: 5px 11px;
    border-radius: 8px;
    text-transform: uppercase;
    color: #6b707d;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid rgba(255, 255, 255, 0.05);
  }
  .step.is-done .step-tag {
    color: #4ade80;
    background: rgba(34, 197, 94, 0.1);
    border-color: rgba(34, 197, 94, 0.22);
  }
  .step.is-active .step-tag {
    color: #bcd3ff;
    background: rgba(52, 101, 206, 0.24);
    border-color: rgba(102, 148, 250, 0.4);
  }
  .step.is-active.is-emerald .step-tag {
    color: #86efac;
    background: rgba(34, 197, 94, 0.2);
    border-color: rgba(74, 222, 128, 0.38);
  }
  .step-progress {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2.5px;
    background: linear-gradient(90deg, #3465ce, #7aa7ff);
    width: 0%;
  }
  .step.is-emerald .step-progress {
    background: linear-gradient(90deg, #16a34a, #4ade80);
  }
  .step.is-done .step-progress {
    opacity: 0;
  }
  .step-badge svg {
    width: 16px;
    height: 16px;
    display: block;
  }

  /* Bottom Telemetry Strip */
  .telemetry {
    margin-top: 20px;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 14px;
  }
  .metric {
    padding: 16px 20px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.025);
    border: 1px solid rgba(255, 255, 255, 0.075);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  .metric-label {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.09em;
    color: #7c808e;
    text-transform: uppercase;
    margin-bottom: 8px;
  }
  .metric-val {
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 16px;
    font-weight: 600;
    color: #e6e4de;
    letter-spacing: -0.01em;
  }
  .m-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #525766;
    flex-shrink: 0;
  }
  .m-dot.cobalt { background: #5a8dff; box-shadow: 0 0 10px rgba(90,141,255,0.8); }
  .m-dot.emerald { background: #22c55e; box-shadow: 0 0 12px rgba(34,197,94,0.85); }

  .footer-meta {
    margin-top: 14px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 12px;
    color: #636775;
  }

  /* Intro & Outro full-bleed luxury cards */
  .card-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background:
      radial-gradient(1040px 720px at 50% 42%, rgba(52, 101, 206, 0.24), transparent 68%),
      radial-gradient(700px 500px at 78% 82%, rgba(34, 197, 94, 0.08), transparent 65%),
      linear-gradient(155deg, #0b0d14 0%, #07080c 100%);
    opacity: 0;
    pointer-events: none;
    z-index: 50;
  }
  .card-inner {
    display: flex;
    flex-direction: column;
    align-items: center;
    will-change: transform, opacity;
  }
  .card-mark-wrap {
    width: 136px;
    height: 136px;
    border-radius: 34px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: linear-gradient(155deg, rgba(52, 101, 206, 0.14) 0%, rgba(255, 255, 255, 0.03) 100%);
    border: 1px solid rgba(110, 154, 250, 0.24);
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.55), 0 0 80px rgba(52, 101, 206, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    margin-bottom: 34px;
  }
  .card-mark {
    width: 92px;
    height: 92px;
    filter: drop-shadow(0 12px 24px rgba(0, 0, 0, 0.45));
  }
  .card-footer-url {
    position: absolute;
    bottom: 52px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 14px;
    letter-spacing: 0.06em;
    color: #6d7282;
  }
  .card-eyebrow {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #8ab0ff;
    margin-bottom: 16px;
  }
  .card-title {
    font-size: 62px;
    font-weight: 700;
    letter-spacing: -0.038em;
    color: #f6f4ee;
    margin-bottom: 18px;
  }
  .card-sub {
    font-size: 22px;
    color: #9ca0ae;
    letter-spacing: -0.01em;
    margin-bottom: 34px;
  }
  .card-chips {
    display: flex;
    gap: 14px;
  }
  .card-chip {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    padding: 11px 20px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.1);
    font-size: 15px;
    font-weight: 550;
    color: #e4e2dc;
  }
  .card-chip .ck { color: #4ade80; font-weight: 700; }
</style>
</head>
<body>
<div class="stage" id="stage">
  <div class="grid-bg"></div>

  <div class="phone-wrap" id="phoneWrap">
    <div class="phone-inner-bezel"></div>
  </div>

  <div class="panel" id="panel">
    <div>
      <div class="brand-bar">
        <div class="brand-left">
          <img class="brand-mark" src="${markDataUri}" alt="ShellZero">
          <span class="brand-name">ShellZero</span>
          <span class="brand-sep"></span>
          <span class="brand-sub">Native SSH2 Terminal for Android</span>
        </div>
        <div class="brand-pills">
          <span class="pill pill-cobalt">FOREGROUND_SERVICE_SPECIAL_USE</span>
          <span class="pill">API 35 · PIXEL 6</span>
        </div>
      </div>

      <div class="hero" id="hero">
        <div class="hero-kicker"><span class="hero-dot" id="heroDot"></span><span id="heroKicker">STEP 01 · COLD LAUNCH</span></div>
        <div class="hero-title" id="heroTitle">Zero background activity on launch</div>
        <div class="hero-desc" id="heroDesc">Local shell sessions start without launching any foreground service or ongoing notification.</div>
      </div>
    </div>

    <div class="timeline" id="timeline"></div>

    <div>
      <div class="telemetry">
        <div class="metric">
          <div class="metric-label">Foreground Service</div>
          <div class="metric-val"><span class="m-dot" id="mFgsDot"></span><span id="mFgsVal">Inactive</span></div>
        </div>
        <div class="metric">
          <div class="metric-label">SSH2 Transport</div>
          <div class="metric-val"><span class="m-dot" id="mSshDot"></span><span id="mSshVal">No remote session</span></div>
        </div>
        <div class="metric">
          <div class="metric-label">System Notification</div>
          <div class="metric-val"><span class="m-dot" id="mNotifDot"></span><span id="mNotifVal">None</span></div>
        </div>
      </div>
      <div class="footer-meta">
        <span>com.keyrook.shellzero · Unmodified real-time Android 15 screen capture</span>
        <span id="timecode">00:00.0 / 00:34.0</span>
      </div>
    </div>
  </div>

  <!-- Intro Card -->
  <div class="card-overlay" id="introCard">
    <div class="card-inner" id="introInner">
      <div class="card-mark-wrap" id="inMark"><img class="card-mark" src="${markDataUri}" alt="ShellZero"></div>
      <div class="card-eyebrow" id="inEye">KEYROOK · GOOGLE PLAY POLICY VERIFICATION</div>
      <div class="card-title" id="inTitle">ShellZero for Android</div>
      <div class="card-sub" id="inSub">Demonstrating FOREGROUND_SERVICE_SPECIAL_USE for active SSH2 sessions</div>
      <div class="card-chips" id="inChips">
        <div class="card-chip">Android 15 (API 35)</div>
        <div class="card-chip">Pixel 6 · Dark Mode</div>
        <div class="card-chip">com.keyrook.shellzero</div>
      </div>
    </div>
    <div class="card-footer-url" id="inFoot">keyrook.com/shellzero</div>
  </div>

  <!-- Outro Card -->
  <div class="card-overlay" id="outroCard">
    <div class="card-inner" id="outroInner">
      <div class="card-mark-wrap" id="outMark"><img class="card-mark" src="${markDataUri}" alt="ShellZero"></div>
      <div class="card-eyebrow" id="outEye">VERIFIED LIFECYCLE · COM.KEYROOK.SHELLZERO</div>
      <div class="card-title" id="outTitle">Transparent. User-Controlled.</div>
      <div class="card-sub" id="outSub">Foreground service runs strictly while an interactive SSH2 session is open.</div>
      <div class="card-chips" id="outChips">
        <div class="card-chip"><span class="ck">✓</span> Idle on cold launch</div>
        <div class="card-chip"><span class="ck">✓</span> Visible ongoing notification</div>
        <div class="card-chip"><span class="ck">✓</span> Instant Disconnect All</div>
      </div>
    </div>
    <div class="card-footer-url" id="outFoot">keyrook.com/shellzero</div>
  </div>
</div>

<script>
const CFG = ${configJson};
const STEPS = [
  {
    num: "01",
    kicker: "STEP 01 · COLD LAUNCH",
    title: "Zero background activity on launch",
    desc: "Opening ShellZero into the local shell starts no foreground service and posts no ongoing notification.",
    stepTitle: "Cold launch on local shell",
    stepSub: "isForeground = false · no ongoing notification",
    tagIdle: "Pending",
    tagActive: "Verifying",
    tagDone: "No FGS",
    emerald: false,
    fgs: ["", "Inactive"],
    ssh: ["", "Local shell only"],
    notif: ["", "Hidden"],
    glowA: "rgba(92, 108, 145, 0.14)",
    phoneAura: "rgba(92, 108, 145, 0.14)",
  },
  {
    num: "02",
    kicker: "STEP 02 · USER-INITIATED SSH2",
    title: "Explicit SSH2 connect & TOFU trust",
    desc: "The user taps SSH, enters host credentials, grants Android 15 notification access, and verifies the Ed25519 host key.",
    stepTitle: "Connect to deploy@prod-eu-01",
    stepSub: "POST_NOTIFICATIONS allow · SHA-256 TOFU check",
    tagIdle: "Pending",
    tagActive: "Connecting",
    tagDone: "Verified",
    emerald: false,
    fgs: ["cobalt", "Awaiting SSH2"],
    ssh: ["cobalt", "Handshake · prod-eu-01"],
    notif: ["cobalt", "Permission granted"],
    glowA: "rgba(52, 101, 206, 0.22)",
    phoneAura: "rgba(52, 101, 206, 0.26)",
  },
  {
    num: "03",
    kicker: "STEP 03 · SPECIALUSE FOREGROUND SERVICE",
    title: "Visible notification while SSH2 is active",
    desc: "Once the encrypted PTY opens, ShellZero promotes ShellZeroService with an ongoing notification and one-tap Disconnect All.",
    stepTitle: "Active SSH2 session & FGS notification",
    stepSub: "ShellZero SSH · 1 active SSH session · Disconnect All",
    tagIdle: "Pending",
    tagActive: "FGS Active",
    tagDone: "Verified",
    emerald: true,
    fgs: ["emerald", "Active · specialUse"],
    ssh: ["emerald", "Connected · prod-eu-01"],
    notif: ["emerald", "Ongoing · Disconnect All"],
    glowA: "rgba(26, 168, 92, 0.20)",
    phoneAura: "rgba(34, 197, 94, 0.26)",
  },
  {
    num: "04",
    kicker: "STEP 04 · BACKGROUND CONTINUITY",
    title: "Live PTY socket survives app switching",
    desc: "Switching to the Home screen keeps the interactive TCP/SSH2 socket open; returning immediately executes commands without reconnecting.",
    stepTitle: "Backgrounded on Home & resumed live",
    stepSub: "Socket preserved in background · uptime responds instantly",
    tagIdle: "Pending",
    tagActive: "Alive in BG",
    tagDone: "Preserved",
    emerald: true,
    fgs: ["emerald", "Active · Background"],
    ssh: ["emerald", "PTY alive · prod-eu-01"],
    notif: ["emerald", "Status bar icon visible"],
    glowA: "rgba(34, 180, 120, 0.20)",
    phoneAura: "rgba(34, 197, 94, 0.24)",
  },
  {
    num: "05",
    kicker: "STEP 05 · USER TEARDOWN",
    title: "Instant stop with one-tap Disconnect All",
    desc: "Tapping Disconnect All in the notification shade closes the SSH2 transport, calls stopForeground(), and dismisses the notification immediately.",
    stepTitle: "Tap Disconnect All in shade",
    stepSub: "stopForeground(REMOVE) · isForeground = false",
    tagIdle: "Pending",
    tagActive: "Stopping",
    tagDone: "Stopped",
    emerald: false,
    fgs: ["", "Stopped immediately"],
    ssh: ["", "Disconnected"],
    notif: ["", "Dismissed"],
    glowA: "rgba(92, 108, 145, 0.14)",
    phoneAura: "rgba(92, 108, 145, 0.14)",
  },
];

const tlEl = document.getElementById("timeline");
STEPS.forEach((s, idx) => {
  const row = document.createElement("div");
  row.className = "step";
  row.id = "step-" + idx;
  row.innerHTML =
    '<div class="step-badge" id="sb-' + idx + '">' + s.num + '</div>' +
    '<div class="step-body">' +
      '<div class="step-title">' + s.stepTitle + '</div>' +
      '<div class="step-sub">' + s.stepSub + '</div>' +
    '</div>' +
    '<div class="step-tag" id="st-' + idx + '">' + s.tagIdle + '</div>' +
    '<div class="step-progress" id="sp-' + idx + '"></div>';
  tlEl.appendChild(row);
});

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOut = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const lerp = (a, b, t) => a + (b - a) * t;
const parseRgba = (s) => s.match(/[\d.]+/g).map(Number);
const lerpRgba = (aStr, bStr, t, boost = 1) => {
  const a = parseRgba(aStr), b = parseRgba(bStr);
  const r = Math.round(lerp(a[0], b[0], t));
  const g = Math.round(lerp(a[1], b[1], t));
  const bl = Math.round(lerp(a[2], b[2], t));
  const al = Math.min(0.6, lerp(a[3], b[3], t) * boost).toFixed(4);
  return "rgba(" + r + "," + g + "," + bl + "," + al + ")";
};
const animRise = (el, p, dist = 16) => {
  const e = easeOut(p);
  el.style.opacity = e.toFixed(4);
  el.style.transform = "translateY(" + ((1 - e) * dist).toFixed(2) + "px)";
};
const fmtTime = (s) => {
  const clamped = Math.max(0, s);
  const m = Math.floor(clamped / 60);
  const rem = (clamped - m * 60).toFixed(1).padStart(4, "0");
  return String(m).padStart(2, "0") + ":" + rem;
};

window.renderAt = function(globalSec) {
  const totalSec = CFG.introSec + CFG.videoSec + CFG.outroSec;
  const introCard = document.getElementById("introCard");
  const introInner = document.getElementById("introInner");
  const outroCard = document.getElementById("outroCard");
  const outroInner = document.getElementById("outroInner");

  // Intro choreography: staggered Apple-style spring rise (0..0.85s), hold, smooth scale-dissolve out
  let introOp = 0;
  if (globalSec < CFG.introSec) {
    const fadeStart = CFG.introSec - 0.45;
    const outP = globalSec < fadeStart ? 0 : ease(clamp01((globalSec - fadeStart) / 0.45));
    introOp = 1 - outP;
    const sc = lerp(1, 1.028, outP);
    introInner.style.transform = "scale(" + sc.toFixed(4) + ")";
    animRise(document.getElementById("inMark"), globalSec / 0.42, 18);
    animRise(document.getElementById("inEye"), (globalSec - 0.10) / 0.36, 12);
    animRise(document.getElementById("inTitle"), (globalSec - 0.18) / 0.42, 16);
    animRise(document.getElementById("inSub"), (globalSec - 0.28) / 0.42, 14);
    animRise(document.getElementById("inChips"), (globalSec - 0.38) / 0.42, 12);
    document.getElementById("inFoot").style.opacity = easeOut((globalSec - 0.42) / 0.4).toFixed(4);
  }
  introCard.style.opacity = introOp.toFixed(4);

  // Outro choreography: begins rising cleanly once phone fades out at outroStart - 0.05
  const outroStart = CFG.introSec + CFG.videoSec;
  let outroOp = 0;
  if (globalSec >= outroStart - 0.10) {
    const ot = Math.max(0, globalSec - (outroStart - 0.10));
    outroOp = ease(clamp01(ot / 0.42));
    const sc = lerp(0.975, 1, easeOut(ot / 0.65));
    outroInner.style.transform = "scale(" + sc.toFixed(4) + ")";
    animRise(document.getElementById("outMark"), ot / 0.42, 16);
    animRise(document.getElementById("outEye"), (ot - 0.08) / 0.36, 12);
    animRise(document.getElementById("outTitle"), (ot - 0.16) / 0.42, 16);
    animRise(document.getElementById("outSub"), (ot - 0.26) / 0.42, 14);
    animRise(document.getElementById("outChips"), (ot - 0.36) / 0.45, 12);
    document.getElementById("outFoot").style.opacity = easeOut((ot - 0.40) / 0.4).toFixed(4);
  }
  outroCard.style.opacity = outroOp.toFixed(4);

  // Subtle stage entrance as Intro dissolves
  const stageEnter = easeOut(clamp01((globalSec - (CFG.introSec - 0.40)) / 0.55));
  document.getElementById("panel").style.transform = "translateY(" + ((1 - stageEnter) * 10).toFixed(2) + "px)";

  const vt = Math.max(0, Math.min(CFG.videoSec, globalSec - CFG.introSec));
  const P = CFG.phases; // [t0, t1, t2, t3, t4, tEnd]
  let activeIdx = 0;
  for (let i = 0; i < 5; i++) {
    if (vt >= P[i]) activeIdx = i;
  }
  const pStart = P[activeIdx];
  const pEnd = P[activeIdx + 1] || CFG.videoSec;
  const pProg = clamp01((vt - pStart) / Math.max(0.2, pEnd - pStart));
  const enterEase = easeOut(clamp01((vt - pStart) / 0.38));
  const colorBlend = ease(clamp01((vt - pStart) / 0.65));

  const prev = STEPS[Math.max(0, activeIdx - 1)];
  const cur = STEPS[activeIdx];
  const breathe = 1 + 0.09 * Math.sin(globalSec * 2.1);
  const stage = document.getElementById("stage");
  stage.style.setProperty("--glow-a", lerpRgba(prev.glowA, cur.glowA, colorBlend, breathe));
  stage.style.setProperty("--phone-aura", lerpRgba(prev.phoneAura, cur.phoneAura, colorBlend, breathe));
  stage.style.setProperty("--accent-text", cur.emerald ? "#5ee896" : "#8ab0ff");
  stage.style.setProperty("--accent-dot", cur.emerald ? "#22c55e" : "#4c7ef3");

  const hero = document.getElementById("hero");
  hero.style.opacity = (0.35 + 0.65 * enterEase).toFixed(3);
  hero.style.transform = "translateY(" + ((1 - enterEase) * 8).toFixed(2) + "px)";
  document.getElementById("heroKicker").textContent = cur.kicker;
  document.getElementById("heroTitle").textContent = cur.title;
  document.getElementById("heroDesc").textContent = cur.desc;

  // For Phase 5, switch telemetry to "Stopped" right after Disconnect All is tapped (~1.1s into Phase 5)
  const isPostDisconnect = activeIdx === 4 && (vt - pStart) > 1.25;

  const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="3.2 8.4 6.5 11.7 12.8 4.6"/></svg>';

  STEPS.forEach((s, idx) => {
    const row = document.getElementById("step-" + idx);
    const badge = document.getElementById("sb-" + idx);
    const tag = document.getElementById("st-" + idx);
    const prog = document.getElementById("sp-" + idx);
    const done = idx < activeIdx || (idx === 4 && isPostDisconnect);
    const active = idx === activeIdx && !done;
    row.className = "step" + (done ? " is-done" : "") + (active ? " is-active" : "") + (s.emerald ? " is-emerald" : "");
    badge.innerHTML = done ? CHECK_SVG : s.num;
    tag.textContent = done ? s.tagDone : (active ? s.tagActive : s.tagIdle);
    prog.style.width = active ? (pProg * 100).toFixed(2) + "%" : "0%";
  });

  // Telemetry state + subtle live pulse on active status beacons
  const fgs = (activeIdx === 4 && !isPostDisconnect) ? ["emerald", "Active · specialUse"] : cur.fgs;
  const ssh = (activeIdx === 4 && !isPostDisconnect) ? ["emerald", "Connected · prod-eu-01"] : cur.ssh;
  const notif = (activeIdx === 4 && !isPostDisconnect) ? ["emerald", "Ongoing · Disconnect All"] : cur.notif;
  const pulse = (0.76 + 0.24 * Math.sin(globalSec * 4.5)).toFixed(3);

  const fgsDot = document.getElementById("mFgsDot");
  const sshDot = document.getElementById("mSshDot");
  const notifDot = document.getElementById("mNotifDot");
  fgsDot.className = "m-dot " + fgs[0];
  fgsDot.style.opacity = fgs[0] ? pulse : "1";
  document.getElementById("mFgsVal").textContent = fgs[1];
  sshDot.className = "m-dot " + ssh[0];
  sshDot.style.opacity = ssh[0] ? pulse : "1";
  document.getElementById("mSshVal").textContent = ssh[1];
  notifDot.className = "m-dot " + notif[0];
  notifDot.style.opacity = notif[0] ? pulse : "1";
  document.getElementById("mNotifVal").textContent = notif[1];

  document.getElementById("timecode").textContent = fmtTime(globalSec) + " / " + fmtTime(totalSec);
};

window.renderAt(0);
</script>
</body>
</html>`;
}

function buildMaskSvg(w, h, rx) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect x="0" y="0" width="${w}" height="${h}" rx="${rx}" ry="${rx}" fill="#ffffff"/>
  </svg>`;
}

function buildGlassOverlaySvg(w, h, rx) {
  // Subtle Pixel 6 top punch-hole camera + whisper-thin top-left OLED glass sheen
  const cx = Math.round(w / 2);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0.45">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.065"/>
        <stop offset="28%" stop-color="#ffffff" stop-opacity="0.015"/>
        <stop offset="55%" stop-color="#ffffff" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="${w}" height="${h}" rx="${rx}" ry="${rx}" fill="url(#sheen)"/>
    <rect x="0.75" y="0.75" width="${w - 1.5}" height="${h - 1.5}" rx="${rx}" ry="${rx}" fill="none" stroke="#ffffff" stroke-opacity="0.10" stroke-width="1.5"/>
    <circle cx="${cx}" cy="17" r="7.5" fill="#06070a"/>
    <circle cx="${cx}" cy="17" r="3.2" fill="#172038"/>
    <circle cx="${cx - 1.2}" cy="15.8" r="1.1" fill="#6d8be0" fill-opacity="0.55"/>
  </svg>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const workDir = resolve(ROOT, '.tmp/fgs-studio-work');
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });

  const ts = JSON.parse(readFileSync(args.timestamps, 'utf8'));
  const rawDur = probeDuration(args.input);
  // Trim any MediaCodec encoder-flush tail cleanly at ts.total_sec when present
  const videoSec = Number(Math.min(rawDur, ts.total_sec ?? rawDur).toFixed(3));
  const phases = [
    Math.max(0, ts.phase1_cold ?? 0),
    Math.max(0.5, ts.phase2_ssh ?? 4.5),
    Math.max(1.0, ts.phase3_fgs ?? 13.5),
    Math.max(1.5, ts.phase4_bg ?? 21.0),
    Math.max(2.0, ts.phase5_stop ?? 27.0),
    videoSec,
  ];
  const totalSec = INTRO_SEC + videoSec + OUTRO_SEC;
  const fps = args.fps;
  const totalFrames = Math.ceil(totalSec * fps);

  console.log(`Source capture: ${args.input} (${videoSec}s)`);
  console.log(`Phases (sec):   ${phases.map((p) => p.toFixed(2)).join(' -> ')}`);
  console.log(`Studio render:  1920x1080 @ ${fps}fps, ${totalFrames} frames (${totalSec.toFixed(2)}s)`);

  const markPath = resolve(ROOT, '../keyrook-brand/assets/shellzero-mark-512.png');
  const markB64 = readFileSync(markPath).toString('base64');
  const markDataUri = `data:image/png;base64,${markB64}`;

  const htmlPath = resolve(workDir, 'studio.html');
  writeFileSync(htmlPath, buildStudioHtml({ markDataUri, phases, introSec: INTRO_SEC, videoSec, outroSec: OUTRO_SEC }));

  const maskPath = resolve(workDir, 'screen-mask.png');
  const glassPath = resolve(workDir, 'screen-glass.png');
  const maskHtmlPath = resolve(workDir, 'mask.html');
  const glassHtmlPath = resolve(workDir, 'glass.html');
  writeFileSync(maskHtmlPath, `<!doctype html><body style="margin:0;background:transparent">${buildMaskSvg(SCREEN.w, SCREEN.h, SCREEN.rx)}</body>`);
  writeFileSync(glassHtmlPath, `<!doctype html><body style="margin:0;background:transparent">${buildGlassOverlaySvg(SCREEN.w, SCREEN.h, SCREEN.rx)}</body>`);

  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Render crisp anti-aliased rounded screen mask & OLED glass overlay PNGs
    const assetPage = await browser.newPage({ viewport: { width: SCREEN.w, height: SCREEN.h }, deviceScaleFactor: 1 });
    await assetPage.goto(`file://${maskHtmlPath}`);
    await assetPage.screenshot({ path: maskPath, omitBackground: true });
    await assetPage.goto(`file://${glassHtmlPath}`);
    await assetPage.screenshot({ path: glassPath, omitBackground: true });
    await assetPage.close();

    // 2. Render studio backdrop frames via Playwright CDP straight into FFmpeg stdin
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    await page.goto(`file://${htmlPath}`, { waitUntil: 'load' });
    const cdp = await page.context().newCDPSession(page);

    if (args.previewOnly) {
      const sampleTimes = [0.4, INTRO_SEC + phases[0] + 1.0, INTRO_SEC + phases[2] + 1.5, INTRO_SEC + phases[4] + 1.8, totalSec - 0.6];
      for (let i = 0; i < sampleTimes.length; i++) {
        await page.evaluate((t) => window.renderAt(t), sampleTimes[i]);
        const p = resolve(workDir, `preview-${i + 1}.png`);
        await page.screenshot({ path: p });
        console.log(`Preview frame ${i + 1}: ${p}`);
      }
      return;
    }

    const bgVideoPath = resolve(workDir, 'studio-bg.mp4');
    const bgProc = spawn('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      '-framerate', String(fps),
      '-i', 'pipe:0',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '16',
      '-pix_fmt', 'yuv420p',
      bgVideoPath,
    ], { stdio: ['pipe', 'inherit', 'inherit'] });

    const tRenderStart = Date.now();
    for (let f = 0; f < totalFrames; f++) {
      const sec = f / fps;
      await page.evaluate((t) => window.renderAt(t), sec);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
      const buf = Buffer.from(data, 'base64');
      if (!bgProc.stdin.write(buf)) {
        await new Promise((r) => bgProc.stdin.once('drain', r));
      }
      if (f % 150 === 0 || f === totalFrames - 1) {
        process.stdout.write(`\rRendered studio frame ${f + 1}/${totalFrames} (${(((Date.now() - tRenderStart) / 1000)).toFixed(1)}s)`);
      }
    }
    process.stdout.write('\n');
    bgProc.stdin.end();
    await new Promise((res, rej) => bgProc.on('close', (code) => (code === 0 ? res() : rej(new Error(`bg ffmpeg exit ${code}`)))));
    await page.close();

    // 3. Composite the REAL unmodified Android 15 recording into the rounded Pixel 6 OLED cutout
    //    with smooth fade-in right as Intro finishes and fade-out cleanly before Outro rises.
    const fadeInStart = (INTRO_SEC + 0.04).toFixed(3);
    const fadeOutStart = (INTRO_SEC + videoSec - 0.36).toFixed(3);
    const filter = [
      // Scale real Android 15 capture cleanly (Lanczos) to exact 432x960, trim flush tail, shift to INTRO_SEC
      `[1:v]trim=0:${videoSec.toFixed(3)},setpts=PTS-STARTPTS,fps=${fps},scale=${SCREEN.w}:${SCREEN.h}:flags=lanczos,format=rgba,setpts=PTS+${INTRO_SEC}/TB[phone_raw]`,
      // Apply anti-aliased rounded OLED corner alpha mask (shortest=1 so looped mask ends with capture)
      `[2:v]format=rgba,alphaextract[mask_alpha]`,
      `[phone_raw][mask_alpha]alphamerge=shortest=1[phone_rounded]`,
      // Overlay subtle top glass sheen + Pixel 6 camera punch-hole (shortest=1 ends with capture)
      `[phone_rounded][3:v]overlay=0:0:format=auto:shortest=1[phone_glass]`,
      // Smooth fade-in strictly after Intro clears (frame 0 has alpha=0) and fade-out before Outro
      `[phone_glass]fade=t=in:st=${fadeInStart}:d=0.26:alpha=1,fade=t=out:st=${fadeOutStart}:d=0.30:alpha=1[phone_final]`,
      // Composite onto full-length 1920x1080 studio presentation (eof_action=pass lets Outro finish!)
      `[0:v][phone_final]overlay=${SCREEN.x}:${SCREEN.y}:eof_action=pass,format=yuv420p[outv]`,
    ].join(';');

    console.log('Compositing final 1920x1080 studio film with FFmpeg (High Profile, faststart)...');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-i', bgVideoPath,
      '-i', args.input,
      '-loop', '1', '-i', maskPath,
      '-loop', '1', '-i', glassPath,
      '-filter_complex', filter,
      '-map', '[outv]',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-level', '4.1',
      '-preset', 'slow',
      '-crf', '18',
      '-movflags', '+faststart',
      '-r', String(fps),
      '-t', totalSec.toFixed(3),
      args.output,
    ], { stdio: 'inherit' });

    const outDur = probeDuration(args.output);
    console.log(`Done! Output: ${args.output} (${outDur.toFixed(2)}s)`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
