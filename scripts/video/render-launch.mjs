#!/usr/bin/env node
/**
 * ShellZero for Android — Official 60fps Apple-Keynote Product Launch Film.
 *
 * Built for:
 *  - YouTube @keyrook-com (Public)
 *  - Google Play Store listing promo video
 *  - keyrook.com/shellzero/ self-hosted HTML5 video player (zero trackers)
 *
 * Outputs (in .tmp/launch-film/publish/):
 *  - shellzero-android.mp4          (1920x1080 @ 60fps, H.264 High + AAC 48kHz -14 LUFS)
 *  - shellzero-android-poster.png   (1920x1080 crisp video poster for keyrook.com)
 *  - thumbnail-1280x720.png         (1280x720 high-impact YouTube/Play thumbnail)
 *  - captions/shellzero-android.{en,vi,ja,ko,de,es,fr}.{srt,vtt}
 *
 * Usage:
 *   node scripts/video/render-launch.mjs --stills
 *   node scripts/video/render-launch.mjs
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const WORK = resolve(ROOT, '.tmp/launch-film');
const VOICE_DIR = resolve(WORK, 'voice');
const SCREENS_DIR = resolve(WORK, 'screens');
const PUB_DIR = resolve(WORK, 'publish');
const CAP_DIR = resolve(PUB_DIR, 'captions');
mkdirSync(CAP_DIR, { recursive: true });

const OUT_MP4 = resolve(PUB_DIR, 'shellzero-android.mp4');
const OUT_POSTER = resolve(PUB_DIR, 'shellzero-android-poster.png');
const OUT_THUMB = resolve(PUB_DIR, 'thumbnail-1280x720.png');

const require = createRequire(resolve(ROOT, '../keyrook.com/package.json'));
const { chromium } = require('playwright');

const WIDTH = 1920;
const HEIGHT = 1080;

const argv = process.argv.slice(2);
const STILLS_ONLY = argv.includes('--stills');
const fpsIdx = argv.indexOf('--fps');
const FPS = fpsIdx >= 0 ? Number(argv[fpsIdx + 1]) || 60 : 60;

const PACE = {
  '01': { lead: 0.65, tail: 0.75 },
  '02': { lead: 0.40, tail: 0.85 },
  '03': { lead: 0.38, tail: 0.85 },
  '04': { lead: 0.35, tail: 0.90 },
  '05': { lead: 0.35, tail: 0.95 },
  '06': { lead: 0.40, tail: 1.00 },
  '07': { lead: 0.55, tail: 2.75 },
};

const probeDur = (file) =>
  Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
      encoding: 'utf8',
    }).trim(),
  );

// 1. Word-timed timeline from ElevenLabs alignments
const script = JSON.parse(readFileSync(resolve(__dirname, 'launch-script.en.json'), 'utf8'));
const scenes = [];
const words = {};
let clock = 0;
for (const { id, text } of script.scenes) {
  const mp3 = resolve(VOICE_DIR, `${id}.mp3`);
  const metaPath = resolve(VOICE_DIR, `${id}.json`);
  if (!existsSync(mp3) || !existsSync(metaPath)) {
    throw new Error(`Missing voice for scene ${id}. Run: node scripts/video/launch-voice.mjs voice`);
  }
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const { lead, tail } = PACE[id];
  const voiceAt = clock + lead;
  const dur = probeDur(mp3);
  const speechEnd = voiceAt + dur;
  const end = speechEnd + tail;
  scenes.push({ id, text, start: clock, voiceAt, speechEnd, end });

  const { characters, character_start_times_seconds: starts } = meta.alignment;
  const map = {};
  let w = '', at = 0;
  const flush = () => {
    if (!w) return;
    let k = w.toLowerCase();
    let n = 1;
    while (k in map) k = `${w.toLowerCase()}#${++n}`;
    map[k] = voiceAt + at;
    w = '';
  };
  characters.forEach((c, i) => {
    if (/[\p{L}\p{N}'’-]/u.test(c)) {
      if (!w) at = starts[i];
      w += c;
    } else flush();
  });
  flush();
  words[id] = map;
  clock = end;
}
const DURATION = Number(clock.toFixed(3));
console.log(`Launch Film Timeline: ${scenes.length} scenes, ${DURATION.toFixed(2)}s @ ${FPS}fps`);
for (const s of scenes) {
  console.log(`  ${s.id}  ${s.start.toFixed(2)} -> ${s.end.toFixed(2)}  (voice ${s.voiceAt.toFixed(2)}..${s.speechEnd.toFixed(2)})`);
}

const S = Object.fromEntries(scenes.map((s) => [s.id, s]));
const W = (id, key, fallbackOffset = 0) => words[id]?.[key.toLowerCase()] ?? S[id].voiceAt + fallbackOffset;

const CUES = {
  // Scene 02: Native SSH2 + ProxyJump + Ed25519 TOFU macro
  s2SheetUp: W('02', 'straight', 0.35),
  s2TapConnect: W('02', 'proxyjump', 3.4) + 0.55,
  s2TofuZoomIn: W('02', 'ed25519', 4.35) - 0.12,
  s2TapTrust: W('02', 'hand', 6.66) + 0.32,
  // Scene 03: Live Ubuntu 24.04 + docker ps + uptime + macro on crisp ANSI terminal
  s3DockerReveal: S['03'].start + 0.25,
  s3MacroIn: W('03', 'crisp', 2.77) - 0.20,
  s3UptimeReveal: W('03', 'unicode', 4.60) - 0.15,
  // Scene 04: Background continuity (Home + live status bar icon) -> return -> FGS shade -> Disconnect All
  s4HomeStart: S['04'].start + 0.10,
  s4SbZoomIn: W('04', 'live', 1.73) - 0.15,
  s4SbZoomOut: W('04', 'return', 3.73) - 0.28,
  s4TapDock: W('04', 'return', 3.73) + 0.02,
  s4ShadeDown: W('04', 'end', 4.98) - 0.28,
  s4NotifMacroIn: W('04', 'end', 4.98) - 0.05,
  s4TapDisconnect: W('04', 'tap', 5.60) + 0.08,
  s4CardGone: W('04', 'tap', 5.60) + 0.24,
  // Scene 05: Appearance & Settings (10 curated themes + RAW mode)
  s5SheetUp: S['05'].start + 0.15,
  s5ThemesMacroIn: W('05', 'ten', 0.80) - 0.10,
  s5PanDownRaw: W('05', 'raw', 3.71) - 0.30,
  // Scene 06: Typographic Manifesto ("No accounts. No cloud relay. No tracking. MIT open source.")
  s6Beat1: W('06', 'no', 0.0),
  s6Beat2: W('06', 'no#2', 0.97),
  s6Beat3: W('06', 'no#3', 2.31),
  s6Mit: W('06', 'mit', 3.35),
  // Scene 07: ShellZero for Android, by Keyrook
  s7ByKeyrook: W('07', 'by', 1.13),
};

const TAP_SOUNDS = [
  { at: CUES.s2TapConnect, kind: 'tap' },
  { at: CUES.s2TapTrust, kind: 'confirm' },
  { at: CUES.s4TapDock, kind: 'tap' },
  { at: CUES.s4TapDisconnect, kind: 'confirm' },
];

const keyrookWordmarkSvg = readFileSync(
  resolve(ROOT, '../keyrook-brand/assets/keyrook-wordmark-on-dark.svg'),
  'utf8',
);

function buildStageHtml() {
  const cfg = JSON.stringify({ scenes, S, CUES, DURATION });
  const screenPath = (fn) => pathToFileURL(resolve(SCREENS_DIR, fn)).href;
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
    background: #070708;
    color: #f5f5f7;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }

  .studio {
    position: relative;
    width: 1920px;
    height: 1080px;
    background:
      radial-gradient(1280px 880px at 60% 24%, rgba(255, 255, 255, 0.052) 0%, rgba(255, 255, 255, 0.018) 44%, transparent 78%),
      radial-gradient(960px 520px at 56% 96%, rgba(255, 255, 255, 0.024) 0%, transparent 72%),
      linear-gradient(180deg, #0d0d0f 0%, #08080a 52%, #050506 100%);
    overflow: hidden;
  }

  .grain {
    position: absolute;
    inset: 0;
    opacity: 0.036;
    mix-blend-mode: overlay;
    pointer-events: none;
    z-index: 90;
  }

  .cam-world {
    position: absolute;
    inset: 0;
    transform-origin: 960px 540px;
    perspective: 2400px;
    will-change: transform;
  }

  .phone-shadow {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 490px;
    height: 1010px;
    margin-left: -245px;
    margin-top: -505px;
    border-radius: 62px;
    background: rgba(0, 0, 0, 0.85);
    filter: blur(54px);
    transform-origin: center center;
    pointer-events: none;
  }

  .phone-rig {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 462px;
    height: 990px;
    margin-left: -231px;
    margin-top: -495px;
    transform-style: preserve-3d;
    will-change: transform, opacity;
  }

  .chassis {
    position: relative;
    width: 462px;
    height: 990px;
    border-radius: 50px;
    padding: 15px;
    background: linear-gradient(150deg, #3c3c42 0%, #1c1c20 28%, #111114 66%, #2a2a30 100%);
    box-shadow:
      0 32px 84px rgba(0, 0, 0, 0.78),
      0 8px 24px rgba(0, 0, 0, 0.62),
      inset 0 1.2px 1.5px rgba(255, 255, 255, 0.28),
      inset 0 -1px 1.5px rgba(255, 255, 255, 0.08),
      inset 1px 0 1px rgba(255, 255, 255, 0.10),
      inset -1px 0 1px rgba(0, 0, 0, 0.6);
  }

  .chassis-rim {
    position: absolute;
    inset: 0;
    border-radius: 50px;
    pointer-events: none;
    background: linear-gradient(115deg, transparent 20%, rgba(255,255,255,0.13) 48%, rgba(255,255,255,0.03) 56%, transparent 78%);
    mix-blend-mode: screen;
    opacity: 0.72;
  }

  .btn-power {
    position: absolute;
    right: -3.5px;
    top: 235px;
    width: 3.5px;
    height: 62px;
    border-radius: 0 2.5px 2.5px 0;
    background: linear-gradient(180deg, #4b4b52, #202025 55%, #34343a);
  }
  .btn-vol {
    position: absolute;
    right: -3.5px;
    top: 328px;
    width: 3.5px;
    height: 112px;
    border-radius: 0 2.5px 2.5px 0;
    background: linear-gradient(180deg, #4b4b52, #202025 55%, #34343a);
  }

  .screen {
    position: relative;
    width: 432px;
    height: 960px;
    border-radius: 36px;
    overflow: hidden;
    background: #080809;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.06);
  }

  .scr-layer {
    position: absolute;
    inset: 0;
    width: 432px;
    height: 960px;
    display: block;
    object-fit: fill;
    opacity: 0;
    will-change: transform, opacity;
  }

  .shade-wrap {
    position: absolute;
    inset: 0;
    width: 432px;
    height: 960px;
    overflow: hidden;
    will-change: transform, opacity;
    z-index: 25;
  }
  .shade-base {
    position: absolute;
    inset: 0;
    width: 432px;
    height: 960px;
    display: block;
  }
  .shade-empty-label {
    position: absolute;
    left: 0;
    right: 0;
    top: 312px;
    text-align: center;
    font-size: 14.5px;
    font-weight: 450;
    color: rgba(232, 234, 240, 0.42);
    opacity: 0;
  }
  .fgs-card {
    position: absolute;
    left: 16.8px;
    top: 280.4px;
    width: 398.4px;
    height: 166px;
    border-radius: 25.6px;
    transform-origin: center top;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.34);
    opacity: 0;
    will-change: transform, opacity;
  }

  .sb-halo {
    position: absolute;
    left: 62.5px;
    top: 13.5px;
    width: 25px;
    height: 25px;
    border-radius: 50%;
    border: 2px solid rgba(52, 101, 206, 0.94);
    box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.35), 0 0 16px rgba(52, 101, 206, 0.55);
    opacity: 0;
    pointer-events: none;
    z-index: 38;
  }

  .touch-dot {
    position: absolute;
    width: 36px;
    height: 36px;
    margin-left: -18px;
    margin-top: -18px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.24);
    border: 1.5px solid rgba(255, 255, 255, 0.82);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.38);
    pointer-events: none;
    opacity: 0;
    z-index: 42;
  }
  .touch-ripple {
    position: absolute;
    width: 72px;
    height: 72px;
    margin-left: -36px;
    margin-top: -36px;
    border-radius: 50%;
    border: 1.8px solid rgba(255, 255, 255, 0.72);
    pointer-events: none;
    opacity: 0;
    z-index: 41;
  }

  .oled-glass {
    position: absolute;
    inset: 0;
    border-radius: 36px;
    pointer-events: none;
    z-index: 48;
    background: linear-gradient(128deg, rgba(255,255,255,0.055) 0%, rgba(255,255,255,0.012) 26%, transparent 48%);
    box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.085);
  }
  .camera-dot {
    position: absolute;
    left: 50%;
    top: 11px;
    width: 14px;
    height: 14px;
    margin-left: -7px;
    border-radius: 50%;
    background: radial-gradient(circle at 38% 36%, #2a3348 0%, #090b10 48%, #040507 100%);
    box-shadow: inset 0 0 0 1px rgba(255,255,255,0.06);
    z-index: 49;
    pointer-events: none;
  }

  .editorial {
    position: absolute;
    left: 148px;
    top: 0;
    width: 780px;
    height: 1080px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    pointer-events: none;
    z-index: 55;
  }
  .ed-kicker {
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 13px;
    font-weight: 550;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: #6e6e73;
    margin-bottom: 20px;
    height: 20px;
    overflow: hidden;
  }
  .ed-headline-mask {
    overflow: hidden;
    margin-bottom: 22px;
    padding-bottom: 6px;
  }
  .ed-headline {
    font-size: 72px;
    font-weight: 660;
    line-height: 1.04;
    letter-spacing: -0.04em;
    color: #f5f5f7;
    white-space: nowrap;
  }
  .ed-sub-mask {
    overflow: hidden;
    max-width: 560px;
  }
  .ed-sub {
    font-size: 24px;
    font-weight: 420;
    line-height: 1.46;
    letter-spacing: -0.012em;
    color: #86868b;
  }

  .chapter-rail {
    position: absolute;
    left: 148px;
    bottom: 84px;
    display: flex;
    gap: 10px;
    z-index: 56;
    opacity: 0;
  }
  .rail-seg {
    width: 52px;
    height: 2.5px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.14);
    overflow: hidden;
  }
  .rail-fill {
    height: 100%;
    width: 0%;
    background: #f5f5f7;
    border-radius: 2px;
  }

  .corner-brand {
    position: absolute;
    left: 148px;
    top: 72px;
    display: flex;
    align-items: center;
    gap: 13px;
    z-index: 56;
    opacity: 0;
  }
  .corner-brand span {
    font-size: 17px;
    font-weight: 580;
    letter-spacing: -0.02em;
    color: rgba(245, 245, 247, 0.78);
  }

  /* Opening & Closing Center Stages */
  .center-stage {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    z-index: 65;
  }
  .mark-svg path {
    stroke-dasharray: 1 1;
    stroke-dashoffset: 1;
  }
  .hero-word-mask {
    overflow: hidden;
    margin-top: 26px;
    padding-bottom: 6px;
  }
  .hero-word {
    font-size: 86px;
    font-weight: 680;
    letter-spacing: -0.044em;
    line-height: 1.02;
    color: #f5f5f7;
  }
  .hero-tag-mask {
    overflow: hidden;
    margin-top: 16px;
  }
  .hero-tag {
    font-size: 27px;
    font-weight: 420;
    letter-spacing: -0.014em;
    color: #86868b;
  }

  /* Scene 06: Apple-Keynote Typographic Privacy Manifesto (pure typography, zero cards) */
  .manifesto-stage {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 18px;
    pointer-events: none;
    z-index: 64;
    opacity: 0;
  }
  .mf-line-mask {
    overflow: hidden;
    padding: 4px 12px;
  }
  .mf-line {
    font-size: 84px;
    font-weight: 680;
    letter-spacing: -0.044em;
    line-height: 1.06;
    color: #f5f5f7;
    text-align: center;
  }
  .mf-sub-mask {
    overflow: hidden;
    margin-top: 24px;
  }
  .mf-sub {
    font-size: 28px;
    font-weight: 450;
    letter-spacing: -0.014em;
    color: #a1a1a6;
    text-align: center;
  }
  .mf-dot {
    color: #3465CE;
    margin: 0 12px;
  }

  .byline {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 22px;
    opacity: 0;
  }
  .byline-prefix {
    font-size: 23px;
    font-weight: 400;
    color: #86868b;
    letter-spacing: -0.01em;
    margin-top: -10px;
  }
  .byline-wordmark svg {
    height: 36px;
    width: auto;
    display: block;
  }
  .byline-wordmark path {
    stroke-dasharray: 1 1;
    stroke-dashoffset: 1;
  }
  .outro-sub {
    font-size: 22px;
    font-weight: 430;
    color: #86868b;
    letter-spacing: -0.01em;
    margin-top: 10px;
    opacity: 0;
  }
  .outro-url {
    position: absolute;
    bottom: 66px;
    font-family: "SF Mono", ui-monospace, Menlo, monospace;
    font-size: 14px;
    letter-spacing: 0.08em;
    color: rgba(245, 245, 247, 0.36);
    opacity: 0;
  }
</style>
</head>
<body>
<div class="studio">
  <svg class="grain" width="1920" height="1080" xmlns="http://www.w3.org/2000/svg">
    <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="3" stitchTiles="stitch"/></filter>
    <rect width="1920" height="1080" filter="url(#g)"/>
  </svg>

  <div class="corner-brand" id="cornerBrand">
    <svg width="24" height="24" viewBox="0 0 100 100" fill="none">
      <path d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.8" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.8" stroke-linecap="round"/>
      <path d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="8.8" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="8.8" stroke-linecap="round"/>
      <circle cx="72.5" cy="26.8" r="4.2" fill="#2E9D57"/>
    </svg>
    <span>ShellZero</span>
  </div>

  <div class="editorial" id="editorial">
    <div class="ed-kicker"><div id="edKicker"></div></div>
    <div class="ed-headline-mask"><div class="ed-headline" id="edHeadline"></div></div>
    <div class="ed-sub-mask"><div class="ed-sub" id="edSub"></div></div>
  </div>

  <div class="chapter-rail" id="chapterRail">
    <div class="rail-seg"><div class="rail-fill" id="rf0"></div></div>
    <div class="rail-seg"><div class="rail-fill" id="rf1"></div></div>
    <div class="rail-seg"><div class="rail-fill" id="rf2"></div></div>
    <div class="rail-seg"><div class="rail-fill" id="rf3"></div></div>
  </div>

  <!-- 3D Camera World -->
  <div class="cam-world" id="camWorld">
    <div class="phone-shadow" id="phoneShadow"></div>
    <div class="phone-rig" id="phoneRig">
      <div class="chassis">
        <div class="btn-power"></div>
        <div class="btn-vol"></div>
        <div class="chassis-rim" id="chassisRim"></div>
        <div class="screen" id="screen">
          <img class="scr-layer" id="scrHome" src="${screenPath('s08_home_bg.png')}">
          <img class="scr-layer" id="scrLocal" src="${screenPath('s01_local.png')}">
          <img class="scr-layer" id="scrSheet" src="${screenPath('s03_ssh_sheet.png')}">
          <img class="scr-layer" id="scrTofu" src="${screenPath('s05_tofu.png')}">
          <img class="scr-layer" id="scrDocker" src="${screenPath('s06_ssh_docker.png')}">
          <img class="scr-layer" id="scrUptime" src="${screenPath('s09_ssh_uptime.png')}">
          <img class="scr-layer" id="scrSettings" src="${screenPath('s11_settings_themes.png')}">

          <div id="termCurtain" style="position:absolute;left:0;right:0;top:116px;height:0px;background:#0e0e0e;opacity:0;pointer-events:none;z-index:20;"></div>

          <div class="shade-wrap" id="shadeWrap" style="transform:translateY(-100%)">
            <img class="shade-base" src="${screenPath('s07_shade_base.png')}">
            <div class="shade-empty-label" id="shadeEmptyLabel">No notifications</div>
            <img class="fgs-card" id="fgsCard" src="${screenPath('s07_fgs_card.png')}">
          </div>

          <div class="sb-halo" id="sbHalo"></div>
          <div class="touch-ripple" id="touchRipple"></div>
          <div class="touch-dot" id="touchDot"></div>
          <div class="oled-glass"></div>
          <div class="camera-dot"></div>
        </div>
      </div>
    </div>
  </div>

  <!-- Scene 01: Opening -->
  <div class="center-stage" id="introStage">
    <svg class="mark-svg" id="introMark" width="116" height="116" viewBox="0 0 100 100" fill="none">
      <path pathLength="1" id="im0" d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round"/>
      <path pathLength="1" id="im1" d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.5" stroke-linecap="round"/>
      <path pathLength="1" id="im2" d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="8.6" stroke-linecap="round" stroke-linejoin="round"/>
      <path pathLength="1" id="im3" d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="8.6" stroke-linecap="round"/>
      <circle id="im4" cx="72.5" cy="26.8" r="3.9" fill="#2E9D57" opacity="0"/>
    </svg>
    <div class="hero-word-mask"><div class="hero-word" id="introWord">ShellZero</div></div>
    <div class="hero-tag-mask"><div class="hero-tag" id="introTag">A real SSH2 terminal, now on Android.</div></div>
  </div>

  <!-- Scene 06: Pure Typographic Privacy Manifesto -->
  <div class="manifesto-stage" id="manifestoStage">
    <div class="mf-line-mask"><div class="mf-line" id="mf1">No accounts.</div></div>
    <div class="mf-line-mask"><div class="mf-line" id="mf2">No cloud relay.</div></div>
    <div class="mf-line-mask"><div class="mf-line" id="mf3">No tracking.</div></div>
    <div class="mf-sub-mask"><div class="mf-sub" id="mfSub">MIT Open Source<span class="mf-dot">·</span>Free forever</div></div>
  </div>

  <!-- Scene 07: Closing Signature -->
  <div class="center-stage" id="outroStage" style="opacity:0">
    <svg class="mark-svg" id="outroMark" width="96" height="96" viewBox="0 0 100 100" fill="none">
      <path pathLength="1" id="om0" d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round"/>
      <path pathLength="1" id="om1" d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.5" stroke-linecap="round"/>
      <path pathLength="1" id="om2" d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="8.6" stroke-linecap="round" stroke-linejoin="round"/>
      <path pathLength="1" id="om3" d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="8.6" stroke-linecap="round"/>
      <circle id="om4" cx="72.5" cy="26.8" r="3.9" fill="#2E9D57" opacity="0"/>
    </svg>
    <div class="hero-word-mask"><div class="hero-word" id="outroWord" style="font-size:76px">ShellZero</div></div>
    <div class="outro-sub" id="outroSub">for Android · Google Play</div>
    <div class="byline" id="outroByline">
      <span class="byline-prefix">by</span>
      <span class="byline-wordmark" id="keyrookWordmark">${keyrookWordmarkSvg.replace(/<path /g, '<path pathLength="1" ')}</span>
    </div>
    <div class="outro-url" id="outroUrl">keyrook.com/shellzero</div>
  </div>
</div>

<script>
const CFG = ${cfg};
const { S, CUES } = CFG;

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const prog = (t, a, b) => clamp((t - a) / Math.max(0.0001, b - a));
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3);
const easeOutExpo = (x) => (x >= 1 ? 1 : x <= 0 ? 0 : 1 - Math.pow(2, -10 * x));
const easeInOut = (x) => {
  const c = clamp(x);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};
const easeQuint = (x) => {
  const c = clamp(x);
  return c < 0.5 ? 16 * Math.pow(c, 5) : 1 - Math.pow(-2 * c + 2, 5) / 2;
};
const lerp = (a, b, t) => a + (b - a) * t;
const $ = (id) => document.getElementById(id);

const CHAPTERS = [
  {
    id: '02',
    kicker: '01 · NATIVE SSH2',
    headline: 'Direct to your server.',
    sub: 'Ed25519 keys, ProxyJump, and TOFU host-key checks — straight from your phone.',
  },
  {
    id: '03',
    kicker: '02 · NATIVE SPEED',
    headline: 'Native Go. Zero WebView.',
    sub: 'TrueColor ANSI rendering, full Unicode & global IME, instant response.',
  },
  {
    id: '04',
    kicker: '03 · ALWAYS ALIVE',
    headline: 'Never drops.',
    sub: 'Switch apps freely without losing your socket. Disconnect in one tap.',
  },
  {
    id: '05',
    kicker: '04 · TAILORED TO YOU',
    headline: 'Ten curated themes.',
    sub: 'Keyrook Night, Paper, OLED black, custom accents, and RAW mode for vim & tmux.',
  },
];

function drawMark(prefix, localT) {
  $(prefix + '0').style.strokeDashoffset = (1 - easeOut(prog(localT, 0.0, 0.58))).toFixed(4);
  $(prefix + '1').style.strokeDashoffset = (1 - easeOut(prog(localT, 0.25, 0.62))).toFixed(4);
  $(prefix + '2').style.strokeDashoffset = (1 - easeOut(prog(localT, 0.38, 0.76))).toFixed(4);
  $(prefix + '3').style.strokeDashoffset = (1 - easeOut(prog(localT, 0.52, 0.84))).toFixed(4);
  $(prefix + '4').setAttribute('opacity', easeOut(prog(localT, 0.62, 0.88)).toFixed(4));
}

function evalTouch(t, events) {
  const dot = $('touchDot');
  const rip = $('touchRipple');
  let active = null;
  for (const ev of events) {
    if (ev.type === 'tap' && t >= ev.at - 0.22 && t <= ev.at + 0.50) { active = ev; break; }
    if (ev.type === 'swipe' && t >= ev.fromT && t <= ev.toT + 0.15) { active = ev; break; }
  }
  if (!active) { dot.style.opacity = '0'; rip.style.opacity = '0'; return; }
  if (active.type === 'tap') {
    const x = active.x * 432;
    const y = active.y * 960;
    const inP = easeOut(prog(t, active.at - 0.22, active.at - 0.04));
    const pressP = prog(t, active.at - 0.04, active.at + 0.08);
    const outP = prog(t, active.at + 0.14, active.at + 0.34);
    const sc = pressP > 0 && pressP < 1 ? lerp(1, 0.78, Math.sin(pressP * Math.PI)) : 1;
    dot.style.left = x.toFixed(1) + 'px';
    dot.style.top = y.toFixed(1) + 'px';
    dot.style.opacity = (inP * (1 - easeOut(outP))).toFixed(4);
    dot.style.transform = 'scale(' + sc.toFixed(3) + ')';
    const rP = prog(t, active.at, active.at + 0.44);
    if (rP > 0 && rP < 1) {
      rip.style.left = x.toFixed(1) + 'px';
      rip.style.top = y.toFixed(1) + 'px';
      rip.style.opacity = ((1 - easeOut(rP)) * 0.75).toFixed(4);
      rip.style.transform = 'scale(' + lerp(0.45, 1.35, easeOut(rP)).toFixed(3) + ')';
    } else rip.style.opacity = '0';
  } else {
    const p = easeInOut(prog(t, active.fromT, active.toT));
    const x = lerp(active.x1, active.x2, p) * 432;
    const y = lerp(active.y1, active.y2, p) * 960;
    const fadeIn = easeOut(prog(t, active.fromT, active.fromT + 0.08));
    const fadeOut = 1 - easeOut(prog(t, active.toT - 0.04, active.toT + 0.12));
    dot.style.left = x.toFixed(1) + 'px';
    dot.style.top = y.toFixed(1) + 'px';
    dot.style.opacity = (fadeIn * fadeOut * 0.92).toFixed(4);
    dot.style.transform = 'scale(0.92)';
    rip.style.opacity = '0';
  }
}

const TOUCH_EVENTS = [
  { type: 'tap', at: CUES.s2TapConnect, x: 0.824, y: 0.591 },
  { type: 'tap', at: CUES.s2TapTrust, x: 0.827, y: 0.933 },
  { type: 'tap', at: CUES.s4TapDock, x: 0.833, y: 0.818 },
  { type: 'swipe', fromT: CUES.s4ShadeDown - 0.06, toT: CUES.s4ShadeDown + 0.30, x1: 0.5, y1: 0.05, x2: 0.5, y2: 0.44 },
  { type: 'tap', at: CUES.s4TapDisconnect, x: 0.273, y: 0.432 },
];

window.seek = function(t) {
  // === 1. OPENING STAGE (Scene 01) ===
  const introStage = $('introStage');
  if (t < S['02'].start + 0.25) {
    const outP = easeInOut(prog(t, S['01'].end - 0.65, S['01'].end));
    introStage.style.opacity = (1 - outP).toFixed(4);
    introStage.style.transform = 'scale(' + lerp(1, 0.96, outP).toFixed(4) + ')';
    drawMark('im', t);
    const wP = easeOutExpo(prog(t, S['01'].voiceAt - 0.08, S['01'].voiceAt + 0.65));
    $('introWord').style.transform = 'translateY(' + lerp(96, 0, wP).toFixed(2) + 'px)';
    $('introWord').style.opacity = clamp(wP * 1.4).toFixed(4);
    const tagP = easeOutExpo(prog(t, S['01'].voiceAt + 0.95, S['01'].voiceAt + 1.80));
    $('introTag').style.transform = 'translateY(' + lerp(36, 0, tagP).toFixed(2) + 'px)';
    $('introTag').style.opacity = clamp(tagP * 1.4).toFixed(4);
  } else {
    introStage.style.opacity = '0';
  }

  // === 2. PRIVACY MANIFESTO (Scene 06) ===
  const mfStage = $('manifestoStage');
  if (t >= S['06'].start - 0.1 && t <= S['07'].start + 0.25) {
    const outP = easeInOut(prog(t, S['06'].end - 0.55, S['06'].end));
    mfStage.style.opacity = (1 - outP).toFixed(4);
    mfStage.style.transform = 'scale(' + lerp(1, 0.96, outP).toFixed(4) + ')';

    const b1 = easeOutExpo(prog(t, CUES.s6Beat1 - 0.06, CUES.s6Beat1 + 0.52));
    const b2 = easeOutExpo(prog(t, CUES.s6Beat2 - 0.06, CUES.s6Beat2 + 0.52));
    const b3 = easeOutExpo(prog(t, CUES.s6Beat3 - 0.06, CUES.s6Beat3 + 0.52));
    const bm = easeOutExpo(prog(t, CUES.s6Mit - 0.06, CUES.s6Mit + 0.65));

    $('mf1').style.transform = 'translateY(' + lerp(96, 0, b1).toFixed(2) + 'px)';
    $('mf1').style.opacity = clamp(b1 * 1.4).toFixed(4);
    $('mf2').style.transform = 'translateY(' + lerp(96, 0, b2).toFixed(2) + 'px)';
    $('mf2').style.opacity = clamp(b2 * 1.4).toFixed(4);
    $('mf3').style.transform = 'translateY(' + lerp(96, 0, b3).toFixed(2) + 'px)';
    $('mf3').style.opacity = clamp(b3 * 1.4).toFixed(4);
    $('mfSub').style.transform = 'translateY(' + lerp(36, 0, bm).toFixed(2) + 'px)';
    $('mfSub').style.opacity = clamp(bm * 1.4).toFixed(4);
  } else {
    mfStage.style.opacity = '0';
  }

  // === 3. CLOSING SIGNATURE (Scene 07) ===
  const outroStage = $('outroStage');
  if (t >= S['07'].start - 0.1) {
    const local = t - S['07'].start;
    outroStage.style.opacity = easeOut(prog(local, 0.12, 0.68)).toFixed(4);
    drawMark('om', local - 0.10);
    const owP = easeOutExpo(prog(t, S['07'].voiceAt - 0.08, S['07'].voiceAt + 0.62));
    $('outroWord').style.transform = 'translateY(' + lerp(86, 0, owP).toFixed(2) + 'px)';
    $('outroWord').style.opacity = clamp(owP * 1.4).toFixed(4);

    const subP = easeOut(prog(t, S['07'].voiceAt + 0.52, S['07'].voiceAt + 1.10));
    $('outroSub').style.opacity = subP.toFixed(4);
    $('outroSub').style.transform = 'translateY(' + lerp(12, 0, subP).toFixed(2) + 'px)';

    const byP = easeOut(prog(t, CUES.s7ByKeyrook - 0.06, CUES.s7ByKeyrook + 0.60));
    $('outroByline').style.opacity = byP.toFixed(4);
    $('outroByline').style.transform = 'translateY(' + lerp(14, 0, byP).toFixed(2) + 'px)';
    document.querySelectorAll('#keyrookWordmark path').forEach((p, idx) => {
      const sp = easeOut(prog(t, CUES.s7ByKeyrook + 0.05 + idx * 0.045, CUES.s7ByKeyrook + 0.48 + idx * 0.045));
      p.style.strokeDashoffset = (1 - sp).toFixed(4);
    });
    $('outroUrl').style.opacity = easeOut(prog(t, CUES.s7ByKeyrook + 0.50, CUES.s7ByKeyrook + 1.20)).toFixed(4);
  } else {
    outroStage.style.opacity = '0';
  }

  // === 4. PHONE 3D RIG & MACRO CAMERA CHOREOGRAPHY (Scenes 02..05) ===
  const phoneIn = easeOutExpo(prog(t, S['02'].start - 0.35, S['02'].start + 0.68));
  const phoneOut = easeInOut(prog(t, S['06'].start - 0.25, S['06'].start + 0.42));
  const phoneVis = clamp(phoneIn * (1 - phoneOut));

  let phoneX = 318;
  let phoneY = lerp(110, 0, phoneIn) + lerp(0, 64, phoneOut);
  let rotY = lerp(-18, -5.5, phoneIn) + Math.sin(t * 0.48) * 1.2 + lerp(0, 16, phoneOut);
  let rotX = lerp(7, 0.8, phoneIn) + Math.cos(t * 0.38) * 0.4;
  let phoneScale = lerp(0.92, 1.0, phoneIn) * lerp(1.0, 0.90, phoneOut);

  let camZoom = 1.0, camX = 0, camY = 0, edDim = 1.0;

  // Macro 1 (Scene 02): Ed25519 Verify SSH Host Key
  const zTofu = easeQuint(prog(t, CUES.s2TofuZoomIn, CUES.s2TofuZoomIn + 0.85)) * (1 - easeQuint(prog(t, S['03'].start - 0.10, S['03'].start + 0.72)));
  if (zTofu > 0.0001) {
    camZoom = lerp(camZoom, 1.56, zTofu);
    camX = lerp(camX, -155, zTofu);
    camY = lerp(camY, -365, zTofu);
    rotY = lerp(rotY, 3.6, zTofu);
    rotX = lerp(rotX, 3.0, zTofu);
    edDim = lerp(edDim, 0.58, zTofu);
  }

  // Macro 2 (Scene 03): Crisp ANSI Ubuntu terminal close-up (top half of screen)
  const zTerm = easeQuint(prog(t, CUES.s3MacroIn, CUES.s3MacroIn + 0.90)) * (1 - easeQuint(prog(t, S['04'].start - 0.20, S['04'].start + 0.55)));
  if (zTerm > 0.0001) {
    camZoom = lerp(camZoom, 1.54, zTerm);
    camX = lerp(camX, -125, zTerm);
    camY = lerp(camY, 275, zTerm);
    rotY = lerp(rotY, -3.0, zTerm);
    rotX = lerp(rotX, -1.8, zTerm);
    edDim = lerp(edDim, 0.58, zTerm);
  }

  // Macro 3a (Scene 04): Status bar live FGS icon on Home screen
  const zSb = easeQuint(prog(t, CUES.s4SbZoomIn, CUES.s4SbZoomIn + 0.75)) * (1 - easeQuint(prog(t, CUES.s4SbZoomOut, CUES.s4SbZoomOut + 0.55)));
  if (zSb > 0.0001) {
    camZoom = lerp(camZoom, 1.52, zSb);
    camX = lerp(camX, -58, zSb);
    camY = lerp(camY, 415, zSb);
    rotY = lerp(rotY, -2.5, zSb);
    rotX = lerp(rotX, -2.4, zSb);
    edDim = lerp(edDim, 0.62, zSb);
  }

  // Macro 3b (Scene 04 end): ShellZero SSH Notification & Disconnect All
  const zNotif = easeQuint(prog(t, CUES.s4NotifMacroIn, CUES.s4NotifMacroIn + 0.72)) * (1 - easeQuint(prog(t, S['05'].start - 0.18, S['05'].start + 0.50)));
  if (zNotif > 0.0001) {
    camZoom = lerp(camZoom, 1.68, zNotif);
    camX = lerp(camX, -175, zNotif);
    camY = lerp(camY, 108, zNotif);
    rotY = lerp(rotY, 3.8, zNotif);
    rotX = lerp(rotX, -1.6, zNotif);
    edDim = lerp(edDim, 0.58, zNotif);
  }

  // Macro 4 (Scene 05): 10 Curated Themes Grid -> gentle glide down to Accents & RAW mode
  const zThemes = easeQuint(prog(t, CUES.s5ThemesMacroIn, CUES.s5ThemesMacroIn + 0.85)) * (1 - easeQuint(prog(t, S['06'].start - 0.35, S['06'].start + 0.35)));
  const panRaw = easeInOut(prog(t, CUES.s5PanDownRaw, CUES.s5PanDownRaw + 1.15));
  if (zThemes > 0.0001) {
    camZoom = lerp(camZoom, 1.48, zThemes);
    camX = lerp(camX, -140, zThemes);
    camY = lerp(camY, lerp(95, -245, panRaw), zThemes);
    rotY = lerp(rotY, lerp(-3.2, 3.2, panRaw), zThemes);
    rotX = lerp(rotX, lerp(-1.2, 2.2, panRaw), zThemes);
    edDim = lerp(edDim, 0.60, zThemes);
  }

  $('camWorld').style.transform =
    'translate3d(' + camX.toFixed(2) + 'px,' + camY.toFixed(2) + 'px,0) scale(' + camZoom.toFixed(4) + ')';
  $('phoneRig').style.opacity = phoneVis.toFixed(4);
  $('phoneRig').style.transform =
    'translate3d(' + phoneX.toFixed(2) + 'px,' + phoneY.toFixed(2) + 'px,0) ' +
    'rotateY(' + rotY.toFixed(2) + 'deg) rotateX(' + rotX.toFixed(2) + 'deg) scale(' + phoneScale.toFixed(4) + ')';
  $('phoneShadow').style.opacity = (phoneVis * 0.78).toFixed(4);
  $('phoneShadow').style.transform =
    'translate3d(' + (phoneX + rotY * -3.5).toFixed(2) + 'px,' + (phoneY + 34).toFixed(2) + 'px,0) scale(' + (phoneScale * 0.96).toFixed(4) + ')';
  $('chassisRim').style.background =
    'linear-gradient(' + (112 + rotY * 2.2).toFixed(1) + 'deg, transparent 18%, rgba(255,255,255,0.13) 47%, rgba(255,255,255,0.03) 56%, transparent 80%)';

  // === 5. 60 FPS PHONE SCREEN LAYERS ===
  ['scrHome', 'scrLocal', 'scrSheet', 'scrTofu', 'scrDocker', 'scrUptime', 'scrSettings'].forEach((id) => {
    const el = $(id);
    el.style.opacity = '0';
    el.style.transform = 'none';
    el.style.zIndex = '1';
  });
  $('termCurtain').style.opacity = '0';
  $('sbHalo').style.opacity = '0';

  if (t < CUES.s2TapConnect + 0.14) {
    $('scrLocal').style.opacity = '1';
    $('scrLocal').style.zIndex = '2';
    if (t >= CUES.s2SheetUp) {
      const sp = easeOutExpo(prog(t, CUES.s2SheetUp, CUES.s2SheetUp + 0.44));
      $('scrSheet').style.opacity = '1';
      $('scrSheet').style.zIndex = '4';
      $('scrSheet').style.transform = 'translateY(' + lerp(960, 0, sp).toFixed(1) + 'px)';
    }
  } else if (t < S['03'].start + 0.05) {
    $('scrTofu').style.opacity = '1';
    $('scrTofu').style.zIndex = '3';
  } else if (t < CUES.s4HomeStart) {
    if (t < CUES.s3UptimeReveal) {
      $('scrDocker').style.opacity = '1';
      $('scrDocker').style.zIndex = '3';
      const revP = easeOut(prog(t, CUES.s3DockerReveal, CUES.s3DockerReveal + 0.95));
      if (revP < 1) {
        const topY = lerp(112, 310, revP);
        $('termCurtain').style.opacity = '1';
        $('termCurtain').style.top = topY.toFixed(1) + 'px';
        $('termCurtain').style.height = Math.max(0, 320 - topY).toFixed(1) + 'px';
      }
    } else {
      $('scrUptime').style.opacity = '1';
      $('scrUptime').style.zIndex = '3';
      const upP = easeOut(prog(t, CUES.s3UptimeReveal, CUES.s3UptimeReveal + 0.85));
      if (upP < 1) {
        const topY = lerp(248, 342, upP);
        $('termCurtain').style.opacity = '1';
        $('termCurtain').style.top = topY.toFixed(1) + 'px';
        $('termCurtain').style.height = Math.max(0, 348 - topY).toFixed(1) + 'px';
      }
    }
  } else if (t < CUES.s4TapDock + 0.22) {
    const homeP = easeOutExpo(prog(t, CUES.s4HomeStart, CUES.s4HomeStart + 0.40));
    $('scrHome').style.opacity = '1';
    $('scrHome').style.zIndex = '2';
    $('scrHome').style.transform = 'scale(' + lerp(1.05, 1.0, homeP).toFixed(4) + ')';
    if (homeP < 0.99) {
      $('scrUptime').style.opacity = (1 - homeP).toFixed(4);
      $('scrUptime').style.zIndex = '4';
      $('scrUptime').style.transform = 'scale(' + lerp(1.0, 0.86, homeP).toFixed(4) + ')';
    }
    if (zSb > 0.15) {
      const pulse = 1 + 0.08 * Math.sin(t * 5.2);
      $('sbHalo').style.opacity = ((zSb - 0.15) / 0.85 * 0.94).toFixed(4);
      $('sbHalo').style.transform = 'scale(' + pulse.toFixed(3) + ')';
    }
  } else if (t < CUES.s5SheetUp) {
    const retP = easeOutExpo(prog(t, CUES.s4TapDock + 0.22, CUES.s4TapDock + 0.56));
    $('scrHome').style.opacity = retP < 0.99 ? '1' : '0';
    $('scrHome').style.zIndex = '2';
    $('scrUptime').style.opacity = retP.toFixed(4);
    $('scrUptime').style.zIndex = '4';
    $('scrUptime').style.transform = 'scale(' + lerp(0.92, 1.0, retP).toFixed(4) + ')';
  } else {
    $('scrUptime').style.opacity = '1';
    $('scrUptime').style.zIndex = '2';
    const setP = easeOutExpo(prog(t, CUES.s5SheetUp, CUES.s5SheetUp + 0.45));
    $('scrSettings').style.opacity = '1';
    $('scrSettings').style.zIndex = '5';
    $('scrSettings').style.transform = 'translateY(' + lerp(960, 0, setP).toFixed(1) + 'px)';
  }

  // === 6. NOTIFICATION SHADE (Scene 04 end: Disconnect All) ===
  let shadeY = -100;
  let fgsDismissP = 0;
  if (t >= CUES.s4ShadeDown && t <= S['05'].start + 0.15) {
    const down = easeOutExpo(prog(t, CUES.s4ShadeDown, CUES.s4ShadeDown + 0.36));
    const up = easeInOut(prog(t, S['05'].start - 0.32, S['05'].start + 0.05));
    shadeY = lerp(-100, 0, down * (1 - up));
    fgsDismissP = easeOut(prog(t, CUES.s4CardGone, CUES.s4CardGone + 0.25));
    $('fgsCard').style.opacity = (1 - fgsDismissP).toFixed(4);
    $('fgsCard').style.transform =
      'translateY(' + lerp(0, -18, fgsDismissP).toFixed(2) + 'px) scale(' + lerp(1, 0.94, fgsDismissP).toFixed(4) + ')';
    $('shadeEmptyLabel').style.opacity = easeOut(prog(fgsDismissP, 0.35, 1.0)).toFixed(4);
  }
  $('shadeWrap').style.transform = 'translateY(' + shadeY.toFixed(2) + '%)';

  evalTouch(t, TOUCH_EVENTS);

  // === 7. MINIMAL EDITORIAL COPY & 4-SEGMENT RAIL (Scenes 02..05) ===
  const chromeVis = clamp(
    easeOut(prog(t, S['02'].start, S['02'].start + 0.55)) *
    (1 - easeInOut(prog(t, S['06'].start - 0.25, S['06'].start + 0.30))),
  );
  $('cornerBrand').style.opacity = (chromeVis * 0.95).toFixed(4);
  $('chapterRail').style.opacity = chromeVis.toFixed(4);

  let activeIdx = -1;
  for (let i = 0; i < CHAPTERS.length; i++) {
    const sc = S[CHAPTERS[i].id];
    if (t >= sc.start && t < sc.end) activeIdx = i;
  }
  const edEl = $('editorial');
  if (activeIdx >= 0) {
    const ch = CHAPTERS[activeIdx];
    const sc = S[ch.id];
    const inP = easeOutExpo(prog(t, sc.start + 0.04, sc.start + 0.68));
    const outP = easeInOut(prog(t, sc.end - 0.32, sc.end));
    const vis = clamp(inP * (1 - outP)) * edDim;

    edEl.style.opacity = vis.toFixed(4);
    $('edKicker').textContent = ch.kicker;
    $('edKicker').style.transform = 'translateY(' + lerp(18, 0, inP).toFixed(2) + 'px)';
    $('edHeadline').textContent = ch.headline;
    $('edHeadline').style.transform = 'translateY(' + lerp(84, 0, inP).toFixed(2) + 'px)';
    const subP = easeOutExpo(prog(t, sc.start + 0.16, sc.start + 0.82));
    $('edSub').textContent = ch.sub;
    $('edSub').style.transform = 'translateY(' + lerp(34, 0, subP).toFixed(2) + 'px)';

    for (let i = 0; i < 4; i++) {
      const fill = $('rf' + i);
      if (i < activeIdx) fill.style.width = '100%';
      else if (i === activeIdx) fill.style.width = (prog(t, sc.start, sc.end) * 100).toFixed(2) + '%';
      else fill.style.width = '0%';
    }
  } else {
    edEl.style.opacity = '0';
  }
};

window.seek(0);
window.ready = true;
</script>
</body>
</html>`;
}

// Bespoke 1280x720 High-Impact YouTube / Google Play Thumbnail HTML
function buildThumbHtml() {
  const screenHref = pathToFileURL(resolve(SCREENS_DIR, 's09_ssh_uptime.png')).href;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 720px; overflow: hidden;
    background:
      radial-gradient(860px 620px at 74% 34%, rgba(255,255,255,0.068) 0%, rgba(255,255,255,0.015) 48%, transparent 78%),
      linear-gradient(180deg, #0e0e11 0%, #070709 100%);
    color: #f5f5f7;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
    position: relative;
  }
  .grain { position: absolute; inset: 0; opacity: 0.036; mix-blend-mode: overlay; }
  .left {
    position: absolute; left: 84px; top: 0; width: 640px; height: 720px;
    display: flex; flex-direction: column; justify-content: center;
  }
  .brand { display: flex; align-items: center; gap: 16px; margin-bottom: 34px; }
  .brand span { font-size: 28px; font-weight: 650; letter-spacing: -0.025em; color: #f5f5f7; }
  .brand small { font-size: 16px; font-weight: 450; color: #86868b; margin-left: 6px; }
  h1 {
    font-size: 76px; font-weight: 700; line-height: 1.02; letter-spacing: -0.044em;
    color: #f5f5f7; margin-bottom: 24px;
  }
  p {
    font-size: 26px; font-weight: 430; line-height: 1.4; color: #98989d; letter-spacing: -0.012em;
    max-width: 520px;
  }
  .phone-wrap {
    position: absolute; right: 78px; top: 44px;
    transform: perspective(1800px) rotateY(-12deg) rotateX(3deg);
  }
  .chassis {
    width: 382px; height: 816px; border-radius: 44px; padding: 13px;
    background: linear-gradient(150deg, #42424a 0%, #1c1c20 30%, #101013 70%, #2d2d34 100%);
    box-shadow: 0 36px 90px rgba(0,0,0,0.85), inset 0 1.2px 1.5px rgba(255,255,255,0.30);
  }
  .screen {
    width: 356px; height: 790px; border-radius: 32px; overflow: hidden; background: #080809;
    position: relative;
  }
  .screen img { width: 100%; height: 100%; object-fit: cover; object-position: top; display: block; }
  .camera {
    position: absolute; left: 50%; top: 10px; width: 12px; height: 12px; margin-left: -6px;
    border-radius: 50%; background: #050608;
  }
</style></head>
<body>
  <svg class="grain" width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
    <filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="3" stitchTiles="stitch"/></filter>
    <rect width="1280" height="720" filter="url(#g)"/>
  </svg>
  <div class="left">
    <div class="brand">
      <svg width="44" height="44" viewBox="0 0 100 100" fill="none">
        <path d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.5" stroke-linecap="round"/>
        <path d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="8.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="8.6" stroke-linecap="round"/>
        <circle cx="72.5" cy="26.8" r="3.9" fill="#2E9D57"/>
      </svg>
      <span>ShellZero<small>by Keyrook</small></span>
    </div>
    <h1>Real SSH2.<br>On Android.</h1>
    <p>Native Go core. Zero WebView. MIT open source and free forever.</p>
  </div>
  <div class="phone-wrap">
    <div class="chassis">
      <div class="screen">
        <img src="${screenHref}">
        <div class="camera"></div>
      </div>
    </div>
  </div>
</body></html>`;
}

// 2. Render stills or full 60fps Launch Film
const stageHtmlPath = resolve(WORK, 'stage-launch.html');
writeFileSync(stageHtmlPath, buildStageHtml());
const thumbHtmlPath = resolve(WORK, 'thumb-launch.html');
writeFileSync(thumbHtmlPath, buildThumbHtml());

const browser = await chromium.launch({ headless: true });

// Always generate bespoke 1280x720 YouTube/Play thumbnail
{
  const tp = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await tp.goto(pathToFileURL(thumbHtmlPath).href, { waitUntil: 'load' });
  await tp.screenshot({ path: OUT_THUMB });
  await tp.close();
}

const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
await page.goto(pathToFileURL(stageHtmlPath).href, { waitUntil: 'load' });
await page.waitForFunction(() => window.ready === true);
const cdp = await page.context().newCDPSession(page);

if (STILLS_ONLY) {
  const dir = resolve(WORK, 'stills');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const checks = [
    ['01_intro', S['01'].voiceAt + 2.0],
    ['02_ssh_sheet', CUES.s2SheetUp + 1.0],
    ['03_tofu_macro', CUES.s2TofuZoomIn + 1.2],
    ['04_ansi_macro', CUES.s3MacroIn + 1.2],
    ['05_home_sb_macro', CUES.s4SbZoomIn + 1.0],
    ['06_notif_disconnect', CUES.s4TapDisconnect + 0.02],
    ['07_themes_macro', CUES.s5ThemesMacroIn + 1.1],
    ['08_themes_raw', CUES.s5PanDownRaw + 1.3],
    ['09_manifesto', CUES.s6Mit + 1.1],
    ['10_outro', S['07'].voiceAt + 1.7],
  ];
  for (const [name, at] of checks) {
    await page.evaluate((sec) => window.seek(sec), at);
    await page.screenshot({ path: resolve(dir, `${name}.png`) });
  }
  await browser.close();
  if (pageErrors.length) throw new Error(pageErrors.join('\n'));
  console.log(`Saved ${checks.length} Launch Film stills + thumbnail to ${dir}`);
  process.exit(0);
}

// Full 60fps master encode
const picturePath = resolve(WORK, 'picture-launch.mp4');
const totalFrames = Math.ceil(DURATION * FPS);
const encoder = spawn(
  'ffmpeg',
  [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe',
    '-framerate', String(FPS),
    '-c:v', 'mjpeg',
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-profile:v', 'high',
    '-level', '4.2',
    '-preset', 'slow',
    '-crf', '16',
    '-pix_fmt', 'yuv420p',
    '-r', String(FPS),
    '-movflags', '+faststart',
    picturePath,
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
const encodedDone = new Promise((res, rej) =>
  encoder.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exit ${code}`)))),
);

const posterFrame = Math.round((CUES.s3MacroIn + 1.3) * FPS);
const t0 = Date.now();
for (let f = 0; f < totalFrames; f++) {
  const sec = f / FPS;
  await page.evaluate((s) => window.seek(s), sec);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 96 });
  const buf = Buffer.from(data, 'base64');
  if (!encoder.stdin.write(buf)) await new Promise((r) => encoder.stdin.once('drain', r));
  if (f === posterFrame) {
    await page.screenshot({ path: OUT_POSTER });
  }
  if (f % (FPS * 5) === 0 || f === totalFrames - 1) {
    process.stdout.write(`\rRendered ${f + 1}/${totalFrames} frames (${sec.toFixed(1)}s / ${DURATION.toFixed(1)}s in ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
}
process.stdout.write('\n');
encoder.stdin.end();
await encodedDone;
await browser.close();
if (pageErrors.length) throw new Error(pageErrors.join('\n'));

// 3. Studio Audio Master (-14 LUFS, 48kHz stereo AAC 256kbps)
console.log('Mastering Launch Film studio audio (-14 LUFS, 48kHz AAC)...');
const tapWav = resolve(WORK, 'fx-tap.wav');
const confirmWav = resolve(WORK, 'fx-confirm.wav');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'anoisesrc=d=0.04:c=pink:a=0.45:r=48000',
  '-f', 'lavfi', '-i', 'sine=f=1680:d=0.045:r=48000',
  '-filter_complex',
  '[0]bandpass=f=2400:w=900,afade=t=out:st=0:d=0.025[n];[1]volume=0.28,afade=t=out:st=0:d=0.038[s];[n][s]amix=inputs=2:normalize=0,volume=0.42',
  '-ac', '1', tapWav,
]);
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'sine=f=1320:d=0.07:r=48000',
  '-f', 'lavfi', '-i', 'sine=f=1980:d=0.09:r=48000',
  '-filter_complex',
  '[0]volume=0.22,afade=t=out:st=0:d=0.065[a];[1]adelay=18:all=1,volume=0.16,afade=t=out:st=0.018:d=0.07[b];[a][b]amix=inputs=2:normalize=0,volume=0.55',
  '-ac', '1', confirmWav,
]);

const audioInputs = [];
const graph = [];
scenes.forEach((sc, i) => {
  audioInputs.push('-i', resolve(VOICE_DIR, `${sc.id}.mp3`));
  graph.push(`[${i}]aresample=48000,aformat=channel_layouts=mono,highpass=f=75,adelay=${Math.round(sc.voiceAt * 1000)}:all=1[v${i}]`);
});
graph.push(
  `${scenes.map((_, i) => `[v${i}]`).join('')}amix=inputs=${scenes.length}:normalize=0,loudnorm=I=-16:TP=-2:LRA=7,asplit=2[voice][key]`,
);

let nextIdx = scenes.length;
const fxLabels = [];
for (const ev of TAP_SOUNDS) {
  audioInputs.push('-i', ev.kind === 'confirm' ? confirmWav : tapWav);
  graph.push(`[${nextIdx}]adelay=${Math.round(ev.at * 1000)}:all=1,volume=0.48[fx${nextIdx}]`);
  fxLabels.push(`[fx${nextIdx}]`);
  nextIdx++;
}
const mixParts = ['[voice]'];
if (fxLabels.length) {
  graph.push(`${fxLabels.join('')}amix=inputs=${fxLabels.length}:normalize=0,aformat=channel_layouts=stereo[fx]`);
  mixParts.push('[fx]');
}

const musicMp3 = resolve(WORK, 'music.mp3');
if (existsSync(musicMp3)) {
  audioInputs.push('-i', musicMp3);
  graph.push(
    `[${nextIdx}]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${DURATION.toFixed(3)},afade=t=in:st=0:d=1.4,afade=t=out:st=${(DURATION - 2.6).toFixed(3)}:d=2.6,volume=0.40[bed0]`,
  );
  graph.push(`[key]aformat=channel_layouts=stereo,apad=whole_dur=${DURATION.toFixed(3)}[keyst]`);
  graph.push('[bed0][keyst]sidechaincompress=threshold=0.025:ratio=5:attack=55:release=680:makeup=1[bed]');
  mixParts.push('[bed]');
} else {
  graph.push('[key]anullsink');
}

graph.push(`${mixParts.join('')}amix=inputs=${mixParts.length}:normalize=0:duration=longest,apad=whole_dur=${DURATION.toFixed(3)}[mix]`);

const soundWav = resolve(WORK, 'sound-launch.wav');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  ...audioInputs,
  '-filter_complex', graph.join(';'),
  '-map', '[mix]',
  '-ar', '48000', '-ac', '2',
  soundWav,
]);

const ebu = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', soundWav, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], {
  encoding: 'utf8',
}).stderr;
const iLufs = Number(/\bI:\s+(-?[\d.]+) LUFS/.exec(ebu)?.[1] ?? -16);
const truePeak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(ebu.slice(ebu.lastIndexOf('True peak')))?.[1] ?? -2);
const gainDb = Math.min(-14 - iLufs, -1.5 - truePeak);

execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-i', picturePath,
  '-i', soundWav,
  '-c:v', 'copy',
  '-af', `volume=${gainDb.toFixed(2)}dB`,
  '-c:a', 'aac',
  '-b:a', '256k',
  '-ar', '48000',
  '-shortest',
  '-movflags', '+faststart',
  OUT_MP4,
]);

// 4. Write synchronized 7-language SRT (YouTube) + WebVTT (keyrook.com) captions
const fmtSrt = (s) => {
  const ms = Math.round(s * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};
const fmtVtt = (s) => fmtSrt(s).replace(',', '.');

for (const [lang, lines] of Object.entries(script.captions)) {
  if (lines.length !== scenes.length) throw new Error(`Caption count mismatch for ${lang}`);
  const srt = scenes.map((sc, i) => `${i + 1}\n${fmtSrt(sc.voiceAt)} --> ${fmtSrt(sc.speechEnd)}\n${lines[i]}\n`).join('\n');
  const vtt = `WEBVTT\n\n` + scenes.map((sc, i) => `${fmtVtt(sc.voiceAt)} --> ${fmtVtt(sc.speechEnd)}\n${lines[i]}\n`).join('\n');
  writeFileSync(resolve(CAP_DIR, `shellzero-android.${lang}.srt`), srt);
  writeFileSync(resolve(CAP_DIR, `shellzero-android.${lang}.vtt`), vtt);
}

console.log(`Mastered Launch Film: ${OUT_MP4} (${DURATION.toFixed(2)}s @ ${FPS}fps, audio ${(iLufs + gainDb).toFixed(1)} LUFS)`);
console.log(`Poster: ${OUT_POSTER}`);
console.log(`Thumbnail: ${OUT_THUMB}`);
console.log(`Captions: ${Object.keys(script.captions).length} languages (.srt + .vtt) in ${CAP_DIR}`);
