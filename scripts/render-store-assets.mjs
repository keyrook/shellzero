#!/usr/bin/env node
/**
 * Renders Keyrook-editorial Store graphics (Warm Paper #FAF7F0 + Charcoal Ink
 * #1E1C19 + tactile ink frames + Espresso Night #161513 terminal contrast)
 * matching Keyrook Passhold and Keyrook Authenticator's official Store artwork.
 *
 * Outputs (zero alpha on RGB promo/screenshots, zero browser names/logos):
 *   - store/assets/promo/icon-128.png                (128x128)
 *   - store/assets/promo/edge-logo-300x300.png       (300x300)
 *   - store/assets/promo/small-440x280.png           (440x280)
 *   - store/assets/promo/marquee-1400x560.png        (1400x560)
 *   - store/assets/screenshots/1-terminal.png        (1280x800)
 *   - store/assets/screenshots/2-floating-bubble.png (1280x800)
 *   - store/assets/screenshots/3-ssh-pinned.png      (1280x800)
 *   - store/assets/screenshots/4-snippets-split.png  (1280x800)
 *   - store/assets/screenshots/5-customize.png       (1280x800)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PROMO_DIR = path.join(ROOT, "store/assets/promo");
const SHOTS_DIR = path.join(ROOT, "store/assets/screenshots");
fs.mkdirSync(PROMO_DIR, { recursive: true });
fs.mkdirSync(SHOTS_DIR, { recursive: true });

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
  throw new Error("No Chromium binary found to render Store graphics.");
}

const CHROMIUM = findChromium();
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "shellzero-assets-"));

const MARK_SVG = `<svg viewBox="0 0 100 100" fill="none" stroke-linecap="round" stroke-linejoin="round" xmlns="http://www.w3.org/2000/svg">
  <path d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.8"/>
  <path d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.8"/>
  <path d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="9"/>
  <path d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="9"/>
  <circle cx="72.5" cy="26.8" r="4.2" fill="#2E9D57"/>
</svg>`;

const BASE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: #FAF7F0; color: #1E1C19;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .mono { font-family: "JetBrains Mono", "SF Mono", Menlo, ui-monospace, monospace; }

  /* Keyrook Editorial Tokens */
  .paper { background: #FAF7F0; color: #1E1C19; }
  .night { background: #161513; color: #FAF7F0; }
  .c-cobalt { color: #3465CE; }
  .c-blue { color: #6B94E6; }
  .c-yellow { color: #ECAE1A; }
  .c-red { color: #E77468; }
  .c-green { color: #5DB87E; }
  .c-muted-dark { color: #A59E91; }
  .c-muted-light { color: #5A554C; }

  /* Tactile Keyrook ink pill (matches Keyrook Authenticator marquee & small promo) */
  .ink-pill {
    display: inline-flex; align-items: center; gap: 7px;
    padding: 8px 14px; border-radius: 9px;
    background: #FFFFFF; border: 1.5px solid #1E1C19;
    box-shadow: 0 2px 0 rgba(30,28,25,0.16);
    font-size: 13.5px; font-weight: 600; color: #1E1C19; white-space: nowrap;
  }
  .ink-pill svg { width: 15px; height: 15px; flex-shrink: 0; }

  .dark-pill {
    display: inline-flex; align-items: center; gap: 7px;
    padding: 8px 14px; border-radius: 9px;
    background: #1F1D1A; border: 1px solid #4A453E;
    font-size: 13.5px; font-weight: 500; color: #FAF7F0; white-space: nowrap;
  }

  /* Minimal Editorial Browser Frame (matches Keyrook Authenticator 01-autofill.png) */
  .browser {
    background: #FFFFFF;
    border: 1.5px solid #1E1C19;
    border-radius: 14px;
    box-shadow: 0 18px 42px rgba(30,28,25,0.10), 0 2px 0 rgba(30,28,25,0.08);
    overflow: hidden;
    display: flex; flex-direction: column;
  }
  .browser-top {
    height: 44px; padding: 0 14px;
    background: #F4F0E7; border-bottom: 1px solid #E5DFD3;
    display: flex; align-items: center; gap: 12px; flex-shrink: 0;
  }
  .dots { display: flex; gap: 7px; }
  .dots span { width: 10px; height: 10px; border-radius: 50%; background: #D8D1C4; }
  .addr {
    flex: 1; height: 28px; padding: 0 12px;
    border-radius: 7px; background: #FFFFFF; border: 1px solid #E2DCD0;
    display: flex; align-items: center; gap: 7px;
    font-size: 12.5px; color: #5A554C;
  }
  .addr strong { color: #1E1C19; font-weight: 600; }
  .ext-btn {
    width: 30px; height: 30px; border-radius: 7px;
    background: #FFFFFF; border: 1px solid #E2DCD0;
    display: flex; align-items: center; justify-content: center; padding: 4px;
  }

  /* ShellZero Terminal Chrome */
  .term-frame {
    background: #161513; color: #FAF7F0;
    display: flex; flex-direction: column; overflow: hidden;
  }
  .term-bar {
    height: 40px; padding: 0 12px;
    background: #1F1D1A; border-bottom: 1px solid #332F2A;
    display: flex; align-items: center; gap: 6px; flex-shrink: 0;
  }
  .t-tab {
    padding: 5px 10px; border-radius: 6px;
    font-size: 12.5px; color: #A59E91; display: inline-flex; align-items: center; gap: 6px;
  }
  .t-tab.active {
    background: #161513; color: #FAF7F0; border: 1px solid #3D3933;
    box-shadow: inset 0 -2px 0 #6B94E6; font-weight: 600;
  }
  .t-ssh {
    margin-left: auto; padding: 4px 10px; border-radius: 999px;
    background: #2A2723; border: 1px solid rgba(93,184,126,0.5);
    font-size: 12px; font-weight: 600; color: #FAF7F0;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .t-icon {
    width: 26px; height: 26px; border-radius: 6px;
    background: #2A2723; border: 1px solid #3D3933; color: #A59E91;
    display: inline-flex; align-items: center; justify-content: center; font-size: 13px;
  }
  .dot-sm { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }

  /* Screenshot editorial wrapper (1280x800, matches Authenticator 01-autofill.png) */
  .ed-shot {
    width: 1280px; height: 800px;
    padding: 46px 70px 0;
    background: #FAF7F0;
    display: flex; flex-direction: column; gap: 28px;
  }
  .ed-kicker { display: flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 700; color: #1E1C19; }
  .ed-kicker svg { width: 26px; height: 26px; }
  .ed-title { font-size: 46px; font-weight: 750; letter-spacing: -0.032em; line-height: 1.08; color: #1E1C19; margin-top: 8px; }
  .ed-sub { font-size: 19px; color: #5A554C; line-height: 1.45; margin-top: 10px; }
`;

function renderPage(name, width, height, bodyHtml, outPath) {
  const htmlPath = path.join(TMP, `${name}.html`);
  fs.writeFileSync(
    htmlPath,
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><style>${BASE_CSS}</style></head><body>${bodyHtml}</body></html>`,
  );
  execFileSync(
    CHROMIUM,
    [
      "--headless",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      `--window-size=${width},${height}`,
      `--screenshot=${outPath}`,
      `file://${htmlPath}`,
    ],
    { stdio: "pipe" },
  );
}

// 1. Store Icon 128x128 (official Keyrook Brand rendered PNG)
fs.copyFileSync(path.join(ROOT, "extension/icons/icon-128.png"), path.join(PROMO_DIR, "icon-128.png"));

// 2. Edge Store Logo 300x300 — pure clean white canvas + bold centered mark (matches Passhold edge-logo)
renderPage(
  "edge-logo",
  300,
  300,
  `<div style="width:300px;height:300px;background:#FFFFFF;display:flex;align-items:center;justify-content:center;">
     <div style="width:214px;height:214px;">${MARK_SVG}</div>
   </div>`,
  path.join(PROMO_DIR, "edge-logo-300x300.png"),
);

// 3. Small Promo Tile 440x280 — Keyrook Warm Paper editorial split (matches Authenticator small-440x280)
renderPage(
  "small-promo",
  440,
  280,
  `<div style="width:440px;height:280px;background:#FAF7F0;position:relative;overflow:hidden;padding:24px 0 24px 26px;display:flex;align-items:stretch;">
     <div style="width:222px;display:flex;flex-direction:column;justify-content:space-between;padding-right:10px;">
       <div style="width:48px;height:48px;">${MARK_SVG}</div>
       <div>
         <div style="font-size:32px;font-weight:800;letter-spacing:-0.035em;line-height:1.05;color:#1E1C19;">ShellZero</div>
         <div style="font-size:15px;color:#5A554C;line-height:1.35;margin-top:6px;">SSH terminal &amp;<br/>local CLI shell</div>
       </div>
       <div style="display:flex;gap:7px;">
         <span class="ink-pill" style="padding:5px 9px;font-size:11.5px;border-radius:7px;">Open source</span>
         <span class="ink-pill" style="padding:5px 9px;font-size:11.5px;border-radius:7px;">52 langs</span>
       </div>
     </div>
     <div style="position:absolute;right:-26px;top:22px;bottom:-14px;width:216px;border-radius:12px 0 0 0;border:1.5px solid #1E1C19;background:#161513;box-shadow:-4px 6px 20px rgba(30,28,25,0.16);overflow:hidden;display:flex;flex-direction:column;">
       <div style="height:32px;padding:0 10px;background:#1F1D1A;border-bottom:1px solid #332F2A;display:flex;align-items:center;gap:6px;">
         <span style="padding:3px 7px;border-radius:4px;background:#161513;border:1px solid #3D3933;color:#FAF7F0;font-size:10.5px;font-weight:600;box-shadow:inset 0 -1.5px 0 #6B94E6;">prod-eu</span>
         <span style="font-size:10.5px;color:#A59E91;">zsh</span>
         <span style="margin-left:auto;width:7px;height:7px;border-radius:50%;background:#5DB87E;"></span>
       </div>
       <div class="mono" style="padding:12px 11px;font-size:11px;line-height:1.72;color:#FAF7F0;white-space:nowrap;">
         <div><span class="c-green">ops@eu-01</span>$ ssh prod</div>
         <div class="c-muted-dark">Connected (SSH2)</div>
         <div style="margin-top:6px;"><span class="c-green">ops@eu-01</span>$ kubectl</div>
         <div>api-gw   <span class="c-green">Running</span></div>
         <div>worker   <span class="c-green">Running</span></div>
         <div>db-read  <span class="c-green">Running</span></div>
         <div style="margin-top:6px;"><span class="c-green">ops@eu-01</span>$ <span style="display:inline-block;width:6px;height:12px;background:#6B94E6;vertical-align:middle;"></span></div>
       </div>
     </div>
   </div>`,
  path.join(PROMO_DIR, "small-440x280.png"),
);

// 4. Marquee Promo Tile 1400x560 — Keyrook Warm Paper + ink-bordered Browser + Espresso Terminal (matches Authenticator marquee)
renderPage(
  "marquee-promo",
  1400,
  560,
  `<div style="width:1400px;height:560px;background:#FAF7F0;padding:54px 0 0 78px;display:flex;gap:56px;overflow:hidden;">
     <div style="width:540px;display:flex;flex-direction:column;justify-content:center;padding-bottom:46px;">
       <div style="display:flex;align-items:center;gap:11px;">
         <div style="width:36px;height:36px;">${MARK_SVG}</div>
         <span style="font-size:21px;font-weight:750;letter-spacing:-0.02em;">ShellZero</span>
         <span style="font-size:13px;color:#5A554C;padding:2px 9px;border-radius:999px;border:1px solid #DDD6C8;background:#F3EFE6;">by Keyrook</span>
       </div>
       <div style="font-size:60px;font-weight:800;letter-spacing:-0.038em;line-height:1.03;color:#1E1C19;margin-top:24px;">Your SSH terminal,<br/>always in reach.</div>
       <div style="font-size:20px;color:#5A554C;line-height:1.45;margin-top:20px;">Real local shell &amp; native SSH2. Floating glass.<br/>Open source, 52 languages, zero telemetry.</div>
       <div style="display:flex;gap:11px;margin-top:28px;">
         <span class="ink-pill"><svg viewBox="0 0 16 16" fill="none" stroke="#3465CE" stroke-width="1.8"><polyline points="4 5 7.5 8 4 11"/><line x1="8.5" y1="11" x2="12" y2="11"/></svg>Native SSH2</span>
         <span class="ink-pill"><svg viewBox="0 0 16 16" fill="none" stroke="#3465CE" stroke-width="1.8"><rect x="2" y="3" width="12" height="10" rx="2"/><rect x="8" y="7" width="4" height="4" rx="1" fill="#3465CE" stroke="none"/></svg>Floating glass</span>
         <span class="ink-pill"><svg viewBox="0 0 16 16" fill="none" stroke="#3465CE" stroke-width="1.8"><polyline points="5.5 4.5 2 8 5.5 11.5"/><polyline points="10.5 4.5 14 8 10.5 11.5"/></svg>Open source</span>
       </div>
     </div>

     <!-- Crisp Ink-Bordered Browser Frame bleeding cleanly off bottom-right -->
     <div style="flex:1;position:relative;padding-top:4px;">
       <div class="browser" style="width:740px;height:520px;border-bottom-left-radius:0;border-bottom-right-radius:0;border-bottom:0;">
         <div class="browser-top">
           <div class="dots"><span></span><span></span><span></span></div>
           <div class="addr"><strong>northwind.example</strong>/deployments/eu-west-1</div>
           <div class="ext-btn">${MARK_SVG}</div>
         </div>
         <div style="flex:1;display:flex;min-height:0;">
           <div style="width:270px;background:#FFFFFF;padding:24px 22px;border-right:1px solid #E5DFD3;display:flex;flex-direction:column;gap:14px;">
             <div style="display:flex;align-items:center;gap:9px;">
               <span style="width:26px;height:26px;border-radius:6px;background:#3465CE;color:#FFFFFF;font-weight:800;font-size:13px;display:inline-flex;align-items:center;justify-content:center;">N</span>
               <strong style="font-size:15px;">Northwind Cloud</strong>
             </div>
             <div style="font-size:18px;font-weight:750;letter-spacing:-0.02em;">Release v2.14.0</div>
             <div style="padding:12px;border-radius:9px;background:#FAF7F0;border:1px solid #E5DFD3;">
               <div style="font-size:11.5px;color:#5A554C;">Cluster Health</div>
               <div style="font-size:18px;font-weight:750;color:#237140;margin-top:2px;">12 / 12 Ready</div>
             </div>
             <div style="padding:12px;border-radius:9px;background:#FAF7F0;border:1px solid #E5DFD3;">
               <div style="font-size:11.5px;color:#5A554C;">Region Latency</div>
               <div style="font-size:18px;font-weight:750;color:#2A54AF;margin-top:2px;">11.4 ms</div>
             </div>
             <div style="margin-top:auto;font-size:12px;color:#5A554C;">Zero window switching — live CLI runs right beside your console.</div>
           </div>
           <div class="term-frame" style="flex:1;">
             <div class="term-bar">
               <span class="t-tab active">prod-eu ×</span>
               <span class="t-tab">zsh</span>
               <span class="t-tab">+</span>
               <span class="t-ssh"><span class="dot-sm" style="background:#5DB87E"></span>SSH</span>
               <span class="t-icon">⋯</span>
             </div>
             <div class="mono" style="flex:1;padding:18px 20px;font-size:13.5px;line-height:1.72;">
               <div><span class="c-green">deploy@eu-west-1</span>:<span class="c-blue">~/app</span>$ git status -sb</div>
               <div class="c-muted-dark">## main...origin/main</div>
               <div style="margin-top:10px;"><span class="c-green">deploy@eu-west-1</span>:<span class="c-blue">~/app</span>$ kubectl get pods</div>
               <div style="display:grid;grid-template-columns:165px 86px 1fr;gap:1px 10px;margin-top:4px;font-size:12.5px;">
                 <span class="c-muted-dark">NAME</span><span class="c-muted-dark">READY</span><span class="c-muted-dark">STATUS</span>
                 <span>api-gateway-7d8</span><span>2/2</span><span class="c-green">Running</span>
                 <span>worker-pool-9c2</span><span>4/4</span><span class="c-green">Running</span>
                 <span>redis-cache-0</span><span>1/1</span><span class="c-green">Running</span>
                 <span>postgres-rw-0</span><span>1/1</span><span class="c-green">Running</span>
               </div>
               <div style="margin-top:12px;"><span class="c-green">deploy@eu-west-1</span>:<span class="c-blue">~/app</span>$ <span class="c-yellow">./smoke-test.sh</span></div>
               <div class="c-green">✓ 24/24 endpoints healthy (11.4ms p95)</div>
               <div style="margin-top:10px;"><span class="c-green">deploy@eu-west-1</span>:<span class="c-blue">~/app</span>$ <span style="display:inline-block;width:8px;height:16px;background:#6B94E6;vertical-align:middle;"></span></div>
             </div>
           </div>
         </div>
       </div>
     </div>
   </div>`,
  path.join(PROMO_DIR, "marquee-1400x560.png"),
);

// 5. Screenshot 1 (1280x800): Real SSH & local shell right beside your tabs (Warm Paper editorial)
renderPage(
  "shot-1",
  1280,
  800,
  `<div class="ed-shot">
     <div>
       <div class="ed-kicker">${MARK_SVG}<span>ShellZero</span></div>
       <div class="ed-title">Real SSH &amp; local shell, right beside your tabs</div>
       <div class="ed-sub">Native-speed WebAssembly VT emulation for zsh, bash, PowerShell, tmux and vim — without leaving the page.</div>
     </div>
     <div class="browser" style="flex:1;border-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0;">
       <div class="browser-top">
         <div class="dots"><span></span><span></span><span></span></div>
         <div class="addr"><strong>cloud.northwind.example</strong>/clusters/prod-eu-west</div>
         <div class="ext-btn">${MARK_SVG}</div>
       </div>
       <div style="flex:1;display:flex;min-height:0;">
         <div style="flex:1;background:#FFFFFF;padding:32px 36px;border-right:1.5px solid #E5DFD3;display:flex;flex-direction:column;gap:18px;">
           <div style="display:flex;align-items:center;gap:10px;">
             <span style="width:28px;height:28px;border-radius:7px;background:#3465CE;color:#FFFFFF;font-weight:800;font-size:14px;display:inline-flex;align-items:center;justify-content:center;">N</span>
             <strong style="font-size:16px;">Northwind Production</strong>
             <span style="margin-left:auto;padding:3px 10px;border-radius:999px;background:#EAF6EE;color:#237140;font-size:12px;font-weight:700;">Healthy</span>
           </div>
           <div style="font-size:23px;font-weight:750;letter-spacing:-0.025em;">Rolling Deploy Runbook</div>
           <div style="font-size:14.5px;color:#5A554C;line-height:1.55;">Inspect pods, verify database replicas, and stream live service logs from the side panel while reading your runbook.</div>
           <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">
             <div style="padding:16px;border-radius:10px;background:#FAF7F0;border:1px solid #E5DFD3;">
               <div style="font-size:12px;color:#5A554C;">Active Nodes</div>
               <div style="font-size:24px;font-weight:800;color:#1E1C19;margin-top:4px;">12 / 12</div>
             </div>
             <div style="padding:16px;border-radius:10px;background:#FAF7F0;border:1px solid #E5DFD3;">
               <div style="font-size:12px;color:#5A554C;">API Latency (p95)</div>
               <div style="font-size:24px;font-weight:800;color:#2A54AF;margin-top:4px;">11.4 ms</div>
             </div>
           </div>
           <div class="mono" style="padding:14px 16px;border-radius:10px;background:#FAF7F0;border:1px solid #E5DFD3;font-size:12.5px;line-height:1.65;color:#1E1C19;">
             <div class="c-muted-light"># Quick verify command</div>
             <div>ssh prod-eu "kubectl rollout status deploy/api"</div>
           </div>
         </div>
         <div class="term-frame" style="flex:1.18;">
           <div class="term-bar">
             <span class="t-tab active">prod-eu ×</span>
             <span class="t-tab">local zsh ×</span>
             <span class="t-tab">+</span>
             <span class="t-ssh"><span class="dot-sm" style="background:#5DB87E"></span>SSH</span>
             <span class="t-icon">⋯</span>
           </div>
           <div class="mono" style="flex:1;padding:22px 24px;font-size:14px;line-height:1.72;">
             <div><span class="c-green">deploy@prod-eu</span>:<span class="c-blue">~/cluster</span>$ kubectl get pods -n production</div>
             <div style="display:grid;grid-template-columns:220px 80px 105px 1fr;gap:2px 10px;margin-top:6px;font-size:13px;">
               <span class="c-muted-dark">NAME</span><span class="c-muted-dark">READY</span><span class="c-muted-dark">STATUS</span><span class="c-muted-dark">AGE</span>
               <span>api-gateway-7d8b4f</span><span>2/2</span><span class="c-green">Running</span><span>14d</span>
               <span>auth-service-5a9c1</span><span>2/2</span><span class="c-green">Running</span><span>14d</span>
               <span>worker-queue-9c2e8</span><span>4/4</span><span class="c-green">Running</span><span>9d</span>
               <span>postgres-primary-0</span><span>1/1</span><span class="c-green">Running</span><span>42d</span>
             </div>
             <div style="margin-top:16px;"><span class="c-green">deploy@prod-eu</span>:<span class="c-blue">~/cluster</span>$ kubectl rollout status deploy/api-gateway</div>
             <div class="c-yellow">Waiting for deployment spec update to be observed...</div>
             <div class="c-green">deployment "api-gateway" successfully rolled out ✓</div>
             <div style="margin-top:16px;"><span class="c-green">deploy@prod-eu</span>:<span class="c-blue">~/cluster</span>$ <span style="display:inline-block;width:9px;height:17px;background:#6B94E6;vertical-align:middle;"></span></div>
           </div>
         </div>
       </div>
     </div>
   </div>`,
  path.join(SHOTS_DIR, "1-terminal.png"),
);

// 6. Screenshot 2 (1280x800): Float as a frosted-glass bubble over any web page
renderPage(
  "shot-2",
  1280,
  800,
  `<div class="ed-shot">
     <div>
       <div class="ed-kicker">${MARK_SVG}<span>ShellZero</span></div>
       <div class="ed-title">Float as frosted glass over any web page</div>
       <div class="ed-sub">Optional draggable orb with adjustable opacity, glass blur, 8-direction resize, and persistent cross-tab sessions.</div>
     </div>
     <div class="browser" style="flex:1;border-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0;position:relative;">
       <div class="browser-top">
         <div class="dots"><span></span><span></span><span></span></div>
         <div class="addr"><strong>metrics.northwind.example</strong>/live-telemetry</div>
         <div class="ext-btn">${MARK_SVG}</div>
       </div>
       <div style="flex:1;background:#FFFFFF;padding:28px 34px;position:relative;overflow:hidden;">
         <!-- Clean light-mode observability page behind frosted glass -->
         <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;">
           <div style="padding:18px 20px;border-radius:12px;background:#FAF7F0;border:1px solid #E5DFD3;">
             <div style="font-size:12px;font-weight:600;color:#5A554C;">THROUGHPUT</div>
             <div style="font-size:32px;font-weight:800;color:#2A54AF;margin-top:4px;">48,210/s</div>
             <div style="height:46px;margin-top:10px;background:linear-gradient(180deg,rgba(52,101,206,0.22),transparent);border-top:2px solid #3465CE;"></div>
           </div>
           <div style="padding:18px 20px;border-radius:12px;background:#FAF7F0;border:1px solid #E5DFD3;">
             <div style="font-size:12px;font-weight:600;color:#5A554C;">CPU UTILIZATION</div>
             <div style="font-size:32px;font-weight:800;color:#237140;margin-top:4px;">29.4%</div>
             <div style="height:46px;margin-top:10px;background:linear-gradient(180deg,rgba(46,157,87,0.22),transparent);border-top:2px solid #2E9D57;"></div>
           </div>
           <div style="padding:18px 20px;border-radius:12px;background:#FAF7F0;border:1px solid #E5DFD3;">
             <div style="font-size:12px;font-weight:600;color:#5A554C;">ERROR BUDGET</div>
             <div style="font-size:32px;font-weight:800;color:#856012;margin-top:4px;">99.99%</div>
             <div style="height:46px;margin-top:10px;background:linear-gradient(180deg,rgba(236,174,26,0.22),transparent);border-top:2px solid #ECAE1A;"></div>
           </div>
         </div>
         <div style="margin-top:18px;padding:20px 24px;border-radius:12px;background:#FAF7F0;border:1px solid #E5DFD3;height:280px;">
           <div style="font-size:15px;font-weight:700;color:#1E1C19;">Global Region Traffic</div>
           <div style="display:flex;gap:18px;align-items:flex-end;height:205px;margin-top:14px;">
             <div style="flex:1;height:78%;background:rgba(52,101,206,0.34);border-radius:8px 8px 0 0;"></div>
             <div style="flex:1;height:94%;background:rgba(236,174,26,0.36);border-radius:8px 8px 0 0;"></div>
             <div style="flex:1;height:62%;background:rgba(46,157,87,0.34);border-radius:8px 8px 0 0;"></div>
             <div style="flex:1;height:86%;background:rgba(221,72,57,0.34);border-radius:8px 8px 0 0;"></div>
             <div style="flex:1;height:72%;background:rgba(52,101,206,0.30);border-radius:8px 8px 0 0;"></div>
           </div>
         </div>

         <!-- Frosted-Glass Floating Terminal Card -->
         <div style="position:absolute;left:145px;top:64px;width:740px;height:405px;border-radius:14px;border:1.5px solid #1E1C19;background:rgba(22,21,19,0.82);backdrop-filter:blur(14px) saturate(140%);box-shadow:0 24px 60px rgba(30,28,25,0.32);display:flex;flex-direction:column;overflow:hidden;color:#FAF7F0;">
           <div class="term-bar" style="background:rgba(31,29,26,0.88);">
             <span class="c-muted-dark" style="font-size:13px;">⠿</span>
             <span class="t-tab active">prod-eu ×</span>
             <span class="t-tab">staging ×</span>
             <span class="t-tab">+</span>
             <span class="t-ssh"><span class="dot-sm" style="background:#5DB87E"></span>SSH</span>
             <span class="t-icon">⋯</span>
             <span class="t-icon">−</span>
             <span class="t-icon">×</span>
           </div>
           <div class="mono" style="flex:1;padding:18px 22px;font-size:14px;line-height:1.72;">
             <div><span class="c-green">ops@prod-eu</span>:<span class="c-blue">~</span>$ tail -f /var/log/api/gateway.log</div>
             <div><span class="c-muted-dark">16:42:01</span> <span class="c-green">200 OK</span>  GET  /v2/health        <span class="c-blue">1.8ms</span></div>
             <div><span class="c-muted-dark">16:42:02</span> <span class="c-green">200 OK</span>  POST /v2/deployments   <span class="c-blue">11.4ms</span></div>
             <div><span class="c-muted-dark">16:42:03</span> <span class="c-yellow">202 ACC</span> worker-eu-04 synced    <span class="c-blue">4.2ms</span></div>
             <div><span class="c-muted-dark">16:42:04</span> <span class="c-green">200 OK</span>  GET  /v2/metrics       <span class="c-blue">2.1ms</span></div>
             <div style="margin-top:12px;"><span class="c-green">ops@prod-eu</span>:<span class="c-blue">~</span>$ <span style="display:inline-block;width:9px;height:17px;background:#6B94E6;vertical-align:middle;"></span></div>
           </div>
           <div class="mono" style="position:absolute;left:50%;bottom:12px;transform:translateX(-50%);padding:3px 11px;border-radius:999px;background:#2A2723;border:1px solid #6B94E6;font-size:11.5px;font-weight:600;">740 × 405</div>
         </div>

         <!-- Floating Circular Orb -->
         <div style="position:absolute;right:38px;bottom:42px;width:64px;height:64px;border-radius:50%;background:#161513;border:2px solid #3465CE;box-shadow:0 10px 26px rgba(30,28,25,0.32);display:flex;align-items:center;justify-content:center;padding:11px;">
           ${MARK_SVG}
           <span style="position:absolute;right:4px;bottom:4px;width:12px;height:12px;border-radius:50%;background:#2E9D57;border:2px solid #161513;"></span>
         </div>
       </div>
     </div>
   </div>`,
  path.join(SHOTS_DIR, "2-floating-bubble.png"),
);

// 7. Screenshot 3 (1280x800): One-click SSH with pinned servers & ~/.ssh/config
renderPage(
  "shot-3",
  1280,
  800,
  `<div class="ed-shot">
     <div>
       <div class="ed-kicker">${MARK_SVG}<span>ShellZero</span></div>
       <div class="ed-title">One-click SSH with pinned servers</div>
       <div class="ed-sub">Reads ~/.ssh/config, supports SSH Agent, ProxyJump and TOFU host keys — passwords are never stored.</div>
     </div>
     <div style="flex:1;display:flex;gap:26px;align-items:flex-start;padding-top:6px;">
       <!-- Main Quick SSH Connect Modal Card -->
       <div style="flex:1.2;background:#161513;color:#FAF7F0;border:1.5px solid #1E1C19;border-radius:16px;padding:24px 26px;box-shadow:0 18px 44px rgba(30,28,25,0.16);display:flex;flex-direction:column;gap:15px;">
         <div style="display:flex;align-items:center;justify-content:space-between;">
           <strong style="font-size:18px;">ShellZero Connect</strong>
           <div style="display:flex;gap:6px;">
             <span class="t-tab">Local Shell</span>
             <span class="t-tab active">SSH</span>
             <span class="t-tab">Host Bridge</span>
           </div>
         </div>
         <div>
           <div style="font-size:12px;color:#A59E91;margin-bottom:8px;">Pinned servers</div>
           <div style="display:flex;flex-wrap:wrap;gap:8px;">
             <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:#24211E;border:1px solid #6B94E6;font-size:12.5px;font-weight:600;"><span class="dot-sm" style="background:#3FB950"></span>Prod EU <span class="mono c-muted-dark" style="font-size:11.5px;">deploy@10.0.12.4</span></span>
             <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:#24211E;border:1px solid #3D3933;font-size:12.5px;font-weight:600;"><span class="dot-sm" style="background:#58D1EB"></span>US Staging <span class="mono c-muted-dark" style="font-size:11.5px;">ops@us-stg.internal</span></span>
             <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:#24211E;border:1px solid #3D3933;font-size:12.5px;font-weight:600;"><span class="dot-sm" style="background:#FABD2F"></span>DB Bastion <span class="mono c-muted-dark" style="font-size:11.5px;">dba@10.0.4.8</span></span>
             <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border-radius:999px;background:#24211E;border:1px solid #3D3933;font-size:12.5px;font-weight:600;"><span class="dot-sm" style="background:#F85149"></span>GPU Node <span class="mono c-muted-dark" style="font-size:11.5px;">ml@gpu-01:2222</span></span>
           </div>
         </div>
         <div style="display:flex;flex-direction:column;gap:11px;">
           <div>
             <div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">From ~/.ssh/config</div>
             <div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">prod-eu (deploy@10.0.12.4:22) ▾</div>
           </div>
           <div style="display:flex;gap:10px;">
             <div style="flex:1;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">Host</div><div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">10.0.12.4</div></div>
             <div style="width:96px;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">Port</div><div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">22</div></div>
           </div>
           <div style="display:flex;gap:10px;">
             <div style="flex:1;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">User</div><div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">deploy</div></div>
             <div style="flex:1;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">Key path (uses SSH Agent)</div><div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">~/.ssh/id_ed25519</div></div>
           </div>
           <div style="display:flex;gap:10px;">
             <div style="flex:1;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">ProxyJump (optional)</div><div class="mono" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">ops@bastion.internal</div></div>
             <div style="flex:1;"><div style="font-size:11.5px;color:#A59E91;margin-bottom:4px;">Password (never stored)</div><div class="mono c-green" style="padding:9px 12px;border-radius:8px;background:#1F1D1A;border:1px solid #3D3933;font-size:13px;">SSH Agent unlocked ✓</div></div>
           </div>
         </div>
         <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:2px;">
           <span style="padding:8px 15px;border-radius:8px;border:1px solid #3D3933;background:#2A2723;font-size:13px;font-weight:600;">★ Pin Server</span>
           <span style="padding:8px 18px;border-radius:8px;background:#6B94E6;color:#161513;font-size:13px;font-weight:700;">Connect SSH</span>
         </div>
       </div>

       <!-- Side Security Card: TOFU Host Key Verification -->
       <div style="flex:0.78;display:flex;flex-direction:column;gap:18px;">
         <div style="background:#FFFFFF;border:1.5px solid #1E1C19;border-radius:16px;padding:22px 24px;box-shadow:0 12px 28px rgba(30,28,25,0.08);display:flex;flex-direction:column;gap:12px;">
           <strong style="font-size:16px;">Verify SSH Host Key</strong>
           <div style="font-size:13px;color:#5A554C;line-height:1.45;">TOFU verification checks every server against your local <span class="mono">~/.ssh/known_hosts</span>.</div>
           <div class="mono" style="padding:11px 12px;border-radius:8px;background:#FAF7F0;border:1px solid #E5DFD3;font-size:11.5px;line-height:1.6;">
             <div><span class="c-muted-light">Key:</span> ssh-ed25519</div>
             <div style="word-break:break-all;"><span class="c-muted-light">FP:</span> SHA256:9xK4mN2pQ7rT8vW1zA3bC5dE</div>
           </div>
           <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
             <span style="padding:7px 12px;border-radius:7px;border:1px solid #D5CEC1;font-size:12.5px;font-weight:600;">Cancel</span>
             <span style="padding:7px 14px;border-radius:7px;background:#3465CE;color:#FFFFFF;font-size:12.5px;font-weight:600;">Trust &amp; Connect</span>
           </div>
         </div>
         <div style="display:flex;flex-direction:column;gap:9px;">
           <span class="ink-pill" style="justify-content:flex-start;">✓ Direct SSH2 — no relay servers</span>
           <span class="ink-pill" style="justify-content:flex-start;">✓ Press Enter to reconnect in place</span>
           <span class="ink-pill" style="justify-content:flex-start;">✓ Zero cloud account required</span>
         </div>
       </div>
     </div>
   </div>`,
  path.join(SHOTS_DIR, "3-ssh-pinned.png"),
);

// 8. Screenshot 4 (1280x800): Split panes, saved snippets & UTF-8 log export
renderPage(
  "shot-4",
  1280,
  800,
  `<div class="ed-shot">
     <div>
       <div class="ed-kicker">${MARK_SVG}<span>ShellZero</span></div>
       <div class="ed-title">Split panes, snippets &amp; UTF-8 logs</div>
       <div class="ed-sub">Split horizontally or vertically, run saved macros in one click, and export full scrollback as .txt.</div>
     </div>
     <div class="browser" style="flex:1;border-bottom:0;border-bottom-left-radius:0;border-bottom-right-radius:0;background:#161513;">
       <div class="term-bar" style="height:44px;padding:0 16px;">
         <span class="t-tab active">prod-eu <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="8" y1="2.5" x2="8" y2="13.5"/></svg> ×</span>
         <span class="t-tab">local-zsh ×</span>
         <span class="t-tab">+</span>
         <span class="t-ssh"><span class="dot-sm" style="background:#5DB87E"></span>SSH</span>
         <span class="t-icon">⋯</span>
       </div>
       <div style="flex:1;display:flex;position:relative;min-height:0;background:#161513;color:#FAF7F0;">
         <div class="mono" style="flex:1;padding:22px 24px;font-size:14px;line-height:1.72;border-right:1px solid #332F2A;box-shadow:inset 0 2px 0 #6B94E6;">
           <div><span class="c-green">dev@workstation</span>:<span class="c-blue">~/service</span>$ git log -n 4 --oneline</div>
           <div><span class="c-yellow">a4f92c1</span> feat: zero-downtime health checks</div>
           <div><span class="c-yellow">8c1e7b3</span> perf: pool postgres read replicas</div>
           <div><span class="c-yellow">5d3a09f</span> fix: graceful SIGTERM drain</div>
           <div><span class="c-yellow">1b8e4d2</span> chore: bump container base image</div>
           <div style="margin-top:14px;"><span class="c-green">dev@workstation</span>:<span class="c-blue">~/service</span>$ go test -race ./...</div>
           <div class="c-green">ok  github.com/northwind/api/pkg/router   1.42s</div>
           <div class="c-green">ok  github.com/northwind/api/pkg/worker   0.88s</div>
         </div>
         <div class="mono" style="flex:1;padding:22px 24px;font-size:14px;line-height:1.72;opacity:0.35;">
           <div><span class="c-green">ops@prod-eu</span>:<span class="c-blue">~</span>$ htop</div>
           <div>CPU [||||||||          29.4%]</div>
           <div>Mem [||||||            2.4G/16G]</div>
           <div>Tasks: 84, 1 running</div>
         </div>

         <!-- Crisp Snippets & Macros Modal -->
         <div style="position:absolute;right:34px;top:24px;width:490px;background:#24211E;border:1.5px solid #6B94E6;border-radius:14px;padding:18px 20px;box-shadow:0 24px 60px rgba(0,0,0,0.65);display:flex;flex-direction:column;gap:11px;">
           <div style="display:flex;align-items:center;justify-content:space-between;">
             <strong style="font-size:16px;">Snippets &amp; Macros</strong>
             <span style="padding:5px 12px;border-radius:7px;background:#6B94E6;color:#161513;font-size:12px;font-weight:700;">+ New</span>
           </div>
           <div style="padding:8px 12px;border-radius:8px;background:#161513;border:1px solid #3D3933;color:#A59E91;font-size:13px;">Search snippets or commands...</div>
           <div style="display:flex;flex-direction:column;gap:8px;">
             <div style="padding:10px 12px;border-radius:9px;background:#161513;border:1px solid #6B94E6;">
               <div style="display:flex;align-items:center;gap:8px;"><strong style="font-size:13.5px;">Docker Containers</strong><span style="font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(107,148,230,0.18);color:#6B94E6;font-weight:700;">Run ↵</span></div>
               <div class="mono c-muted-dark" style="font-size:12px;margin-top:3px;">docker ps --format "table {{.Names}}\t{{.Status}}"</div>
             </div>
             <div style="padding:10px 12px;border-radius:9px;background:#161513;border:1px solid #3D3933;">
               <div style="display:flex;align-items:center;gap:8px;"><strong style="font-size:13.5px;">Kubernetes Pods</strong><span style="font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(107,148,230,0.18);color:#6B94E6;font-weight:700;">Run ↵</span></div>
               <div class="mono c-muted-dark" style="font-size:12px;margin-top:3px;">kubectl get pods -A --sort-by=.status.startTime</div>
             </div>
             <div style="padding:10px 12px;border-radius:9px;background:#161513;border:1px solid #3D3933;">
               <div style="display:flex;align-items:center;gap:8px;"><strong style="font-size:13.5px;">Tail Service Log</strong><span style="font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid #3D3933;color:#A59E91;font-weight:700;">Paste</span></div>
               <div class="mono c-muted-dark" style="font-size:12px;margin-top:3px;">journalctl -u api.service -f -n 100</div>
             </div>
             <div style="padding:10px 12px;border-radius:9px;background:#161513;border:1px solid #3D3933;">
               <div style="display:flex;align-items:center;gap:8px;"><strong style="font-size:13.5px;">Disk &amp; Memory</strong><span style="font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(107,148,230,0.18);color:#6B94E6;font-weight:700;">Run ↵</span></div>
               <div class="mono c-muted-dark" style="font-size:12px;margin-top:3px;">df -h &amp;&amp; free -h</div>
             </div>
           </div>
         </div>
       </div>
     </div>
   </div>`,
  path.join(SHOTS_DIR, "4-snippets-split.png"),
);

// 9. Screenshot 5 (1280x800): Light, dark & 52 languages (flat Espresso Ink — matches Keyrook Authenticator 07-light-dark.png!)
renderPage(
  "shot-5",
  1280,
  800,
  `<div style="width:1280px;height:800px;background:#161513;color:#FAF7F0;padding:74px 72px;display:flex;align-items:center;gap:52px;">
     <div style="width:410px;display:flex;flex-direction:column;gap:22px;">
       <div style="display:flex;align-items:center;gap:11px;">
         <div style="width:32px;height:32px;">${MARK_SVG}</div>
         <span style="font-size:18px;font-weight:700;">ShellZero</span>
       </div>
       <div style="font-size:52px;font-weight:750;letter-spacing:-0.035em;line-height:1.06;">Light, dark &amp;<br/>52 languages.</div>
       <div style="font-size:18px;color:#A59E91;line-height:1.55;">10 curated themes including Keyrook Paper &amp; Night, Nerd Fonts, full Unicode &amp; IME, and right-to-left UI.</div>
       <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:6px;">
         <span class="dark-pill"><span class="c-blue">✓</span> 10 curated themes</span>
         <span class="dark-pill"><span class="c-yellow">✓</span> 52 languages + RTL</span>
         <span class="dark-pill"><span class="c-green">✓</span> Nerd Fonts &amp; IME</span>
       </div>
     </div>

     <!-- Side-by-side Keyrook Paper (Light) + Keyrook Night (Dark) cards -->
     <div style="flex:1;display:flex;gap:22px;align-items:center;">
       <!-- Keyrook Paper Light Card -->
       <div style="flex:1;height:520px;border-radius:16px;background:#FAF7F0;color:#1E1C19;border:1px solid #E5DFD3;box-shadow:0 24px 60px rgba(0,0,0,0.45);overflow:hidden;display:flex;flex-direction:column;">
         <div style="height:42px;padding:0 14px;background:#F2EDE3;border-bottom:1px solid #E5DFD3;display:flex;align-items:center;justify-content:space-between;font-size:13px;">
           <span style="font-weight:700;">Keyrook Paper</span>
           <span style="display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:#FFFFFF;border:1px solid #D5CEC1;font-size:11.5px;font-weight:600;"><span class="dot-sm" style="background:#237140"></span>SSH</span>
         </div>
         <div class="mono" style="flex:1;padding:18px;font-size:12.5px;line-height:1.78;">
           <div><span style="color:#2A54AF;font-weight:700;">$</span> echo "Global Unicode"</div>
           <div>English · Español · Français</div>
           <div>日本語 · 한국어 · 简体中文</div>
           <div>हिन्दी · ไทย · Tiếng Việt</div>
           <div><bdi>العربية · فارسی · עברית</bdi></div>
           <div style="margin-top:14px;"><span style="color:#2A54AF;font-weight:700;">$</span> git status -sb</div>
           <div style="color:#5A554C;">## main...origin/main</div>
           <div style="margin-top:14px;"><span style="color:#2A54AF;font-weight:700;">$</span> <span style="display:inline-block;width:8px;height:15px;background:#2A54AF;vertical-align:middle;"></span></div>
         </div>
         <div style="padding:11px 16px;border-top:1px solid #E5DFD3;background:#F2EDE3;font-size:11.5px;color:#5A554C;display:flex;justify-content:space-between;">
           <span>IME · RAW</span>
           <span>JetBrainsMono NF</span>
         </div>
       </div>

       <!-- Keyrook Night Dark Card (slightly taller & elevated, matching Authenticator 07-light-dark.png) -->
       <div style="flex:1;height:560px;border-radius:16px;background:#1B1A17;color:#FAF7F0;border:1px solid #3D3933;box-shadow:0 28px 70px rgba(0,0,0,0.65);overflow:hidden;display:flex;flex-direction:column;">
         <div style="height:44px;padding:0 14px;background:#24211E;border-bottom:1px solid #3D3933;display:flex;align-items:center;justify-content:space-between;font-size:13px;">
           <span style="font-weight:700;">Keyrook Night</span>
           <span style="display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:#161513;border:1px solid rgba(93,184,126,0.5);font-size:11.5px;font-weight:600;"><span class="dot-sm" style="background:#5DB87E"></span>SSH</span>
         </div>
         <div style="padding:16px;display:flex;flex-direction:column;gap:12px;flex:1;">
           <div style="font-size:11.5px;color:#A59E91;">Language · 52 supported</div>
           <div style="padding:9px 11px;border-radius:8px;background:#161513;border:1px solid #6B94E6;font-size:12.5px;display:flex;justify-content:space-between;">
             <span>Auto (Browser)</span><span class="c-muted-dark">▾</span>
           </div>
           <div style="font-size:11.5px;color:#A59E91;margin-top:2px;">10 Curated Themes</div>
           <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px;">
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1.5px solid #6B94E6;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#6B94E6"></span>Keyrook Night</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#FAF7F0"></span>Keyrook Paper</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#7AA2F7"></span>Tokyo Night</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#CBA6F7"></span>Catppuccin</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#BD93F9"></span>Dracula</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#88C0D0"></span>Nord</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#FABD2F"></span>Gruvbox</div>
             <div style="padding:8px 9px;border-radius:8px;background:#161513;border:1px solid #3D3933;display:flex;align-items:center;gap:7px;"><span class="dot-sm" style="background:#2AA198"></span>Solarized</div>
           </div>
           <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
             <span style="font-size:11.5px;color:#A59E91;">Accent</span>
             <span style="width:18px;height:18px;border-radius:50%;background:#3465CE;border:2px solid #FAF7F0;"></span>
             <span style="width:18px;height:18px;border-radius:50%;background:#ECAE1A;"></span>
             <span style="width:18px;height:18px;border-radius:50%;background:#DD4839;"></span>
             <span style="width:18px;height:18px;border-radius:50%;background:#2E9D57;"></span>
             <span style="width:18px;height:18px;border-radius:50%;background:#58D1EB;"></span>
           </div>
           <div style="margin-top:auto;padding-top:12px;border-top:1px solid #332F2A;font-size:11.5px;color:#A59E91;display:flex;justify-content:space-between;">
             <span>MIT Open Source</span>
             <span>by Keyrook</span>
           </div>
         </div>
       </div>
     </div>
   </div>`,
  path.join(SHOTS_DIR, "5-customize.png"),
);

fs.rmSync(TMP, { recursive: true, force: true });
console.log("✓ Rendered all 4 Keyrook-editorial Store promo assets and 5 showcase screenshots (1280x800).");
