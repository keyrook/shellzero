#!/usr/bin/env node
/**
 * Prepares 100% authentic, retail-clean 1080x2400 ShellZero Android 15 screen layers
 * from real captured PNGs:
 *  - Keeps every single ShellZero app pixel and Android 15 Material You notification pixel real.
 *  - Removes ONLY Android Emulator developer-only debug icons ("Serial console enabled" square
 *    in the status bar and emulator-only "AT Translated Set 2 / Serial console enabled" shade rows).
 *  - Splits the real ShellZero SSH FGS notification card (996x415) into its own rounded layer so
 *    Disconnect All can animate cleanly at 60fps.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const SRC = resolve(ROOT, '.tmp/keynote/screens');
const OUT = resolve(ROOT, '.tmp/keynote/screens-clean');
mkdirSync(OUT, { recursive: true });

const require = createRequire(resolve(ROOT, '../keyrook.com/package.json'));
const { chromium } = require('playwright');

const loadUri = (name) => {
  const p = resolve(SRC, name);
  if (!existsSync(p)) throw new Error(`Missing source screen: ${p}`);
  return 'data:image/png;base64,' + readFileSync(p).toString('base64');
};

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const uris = {
    cold: loadUri('01-cold-launch.png'),
    shadeEmpty: loadUri('02-shade-no-fgs.png'),
    sshSheet: loadUri('03c-ssh-dots.png'),
    tofu: loadUri('04-tofu-verify.png'),
    docker: loadUri('05-ssh-connected.png'),
    shadeFgs: loadUri('06-fgs-notification.png'),
    home: loadUri('07-home-backgrounded.png'),
    uptime: loadUri('08-resumed-alive.png'),
    allow: loadUri('10-allow-notif.png'),
    disc: loadUri('11-disconnected-term.png'),
  };

  const results = await page.evaluate(async (U) => {
    const load = (src) =>
      new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = src;
      });
    const make = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return [c, c.getContext('2d')];
    };
    const toB64 = (c) => c.toDataURL('image/png').split(',')[1];

    // Helper: patch a rectangle in status bar using clean dark background sampled right beside it
    const cleanStatusRect = (ctx, x, y, w, h, sampleX = 320, sampleY = 62) => {
      const px = ctx.getImageData(sampleX, sampleY, 1, 1).data;
      ctx.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
      ctx.fillRect(x, y, w, h);
    };

    const out = {};

    // 1. s01_local: clean local shell (erase emulator serial-console square x=162..208)
    {
      const im = await load(U.cold);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 160, 32, 110, 66);
      out['s01_local.png'] = toB64(c);
    }

    // 2. s03_ssh_sheet: real SSH Hosts filled sheet with clean status bar (no emulator icons)
    {
      const im = await load(U.sshSheet);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 160, 32, 115, 66);
      out['s03_ssh_sheet.png'] = toB64(c);
    }

    // 3. s04_allow: Android 15 Allow ShellZero notifications modal, clean status bar
    {
      const im = await load(U.allow);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 160, 32, 115, 66);
      out['s04_allow.png'] = toB64(c);
    }

    // 4. s05_tofu: Verify SSH Host Key (SHA-256 Ed25519), clean status bar
    {
      const im = await load(U.tofu);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 160, 32, 115, 66);
      out['s05_tofu.png'] = toB64(c);
    }

    // 5. s06_ssh_docker: Live Ubuntu 24.04 + docker ps, KEEP real ShellZero FGS icon (166..199), erase emulator square (218..268)
    {
      const im = await load(U.docker);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 214, 32, 60, 66);
      out['s06_ssh_docker.png'] = toB64(c);
    }

    // 6. s07_shade_base: Real Android 15 Dark Mode shade header + clean rounded tray (#121318), zero emulator debug cards
    {
      const im = await load(U.shadeFgs);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      // Fill the notification tray interior cleanly below top curved lip (y=600..2330), keeping bottom home pill intact!
      ctx.fillStyle = '#121318';
      ctx.fillRect(0, 600, 1080, 1720);
      out['s07_shade_base.png'] = toB64(c);
    }

    // 7. s07_fgs_card: Exact real 996x415 ShellZero SSH notification card from 06-fgs-notification.png,
    //    clipped to crisp Android 15 standalone rounded card (r=64px)
    {
      const im = await load(U.shadeFgs);
      const w = 996, h = 415, r = 64;
      const [c, ctx] = make(w, h);
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.lineTo(w - r, 0);
      ctx.quadraticCurveTo(w, 0, w, r);
      ctx.lineTo(w, h - r);
      ctx.quadraticCurveTo(w, h, w - r, h);
      ctx.lineTo(r, h);
      ctx.quadraticCurveTo(0, h, 0, h - r);
      ctx.lineTo(0, r);
      ctx.quadraticCurveTo(0, 0, r, 0);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(im, 42, 701, w, h, 0, 0, w, h);
      out['s07_fgs_card.png'] = toB64(c);
    }

    // 8. s08_home_bg: Real Pixel Home screen, KEEP real ShellZero FGS icon (166..199), patch ONLY emulator square (218..264) from clean wallpaper beside it
    {
      const im = await load(U.home);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      // Smooth wallpaper patch over x=216..266, y=34..92 using clean wallpaper slice x=272..322
      ctx.drawImage(im, 272, 34, 50, 58, 216, 34, 50, 58);
      out['s08_home_bg.png'] = toB64(c);
    }

    // 9. s09_ssh_uptime: Real resumed terminal with docker ps + uptime, KEEP ShellZero FGS icon, erase emulator square
    {
      const im = await load(U.uptime);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 214, 32, 60, 66);
      out['s09_ssh_uptime.png'] = toB64(c);
    }

    // 10. s10_disconnected: Real post-Disconnect All terminal (red dot, NO ShellZero FGS icon), erase emulator square
    {
      const im = await load(U.disc);
      const [c, ctx] = make(1080, 2400);
      ctx.drawImage(im, 0, 0);
      cleanStatusRect(ctx, 160, 32, 115, 66);
      out['s10_disconnected.png'] = toB64(c);
    }

    return out;
  }, uris);

  for (const [fn, b64] of Object.entries(results)) {
    writeFileSync(resolve(OUT, fn), Buffer.from(b64, 'base64'));
  }
  console.log(`Prepared ${Object.keys(results).length} clean 1080x2400 assets in ${OUT}`);
} finally {
  await browser.close();
}
