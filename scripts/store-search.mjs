#!/usr/bin/env node
/**
 * Measures real Chrome Web Store search rankings & Google Suggest queries
 * for ShellZero's localized SEO keywords across all 52 UI languages.
 *
 * Usage:
 *   node scripts/store-search.mjs              # all 52 languages
 *   node scripts/store-search.mjs en vi ja ko  # selected languages
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UI_LOCALES } from "./store-rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STORE_LOCALES_DIR = path.join(ROOT, "store/locales");
const OUR_CWS_ID = process.env.SHELLZERO_CWS_ID || "";
const pause = (ms = 250) => new Promise((r) => setTimeout(r, ms));

async function searchCWS(term, hl) {
  const url = `https://chromewebstore.google.com/search/${encodeURIComponent(term)}?hl=${encodeURIComponent(hl)}`;
  const res = await fetch(url, { headers: { "accept-language": hl, "user-agent": "Mozilla/5.0" } });
  const text = await res.text();
  return text
    .split('data-item-id="')
    .slice(1)
    .map((card) => ({
      id: card.slice(0, 32),
      name: (card.match(/<h2[^>]*>(.*?)<\/h2>/)?.[1] ?? "?")
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"'),
    }));
}

async function suggestGoogle(term, hl) {
  const url = `https://suggestqueries.google.com/complete/search?client=chrome&hl=${encodeURIComponent(hl)}&q=${encodeURIComponent(term)}`;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  const charset = res.headers.get("content-type")?.match(/charset=([^;]+)/i)?.[1] ?? "utf-8";
  const body = new TextDecoder(charset).decode(await res.arrayBuffer());
  return JSON.parse(body)[1] || [];
}

const requested = process.argv.slice(2);
const targets = requested.length ? requested : UI_LOCALES;

for (const code of targets) {
  const metaPath = path.join(STORE_LOCALES_DIR, `${code}.json`);
  if (!fs.existsSync(metaPath)) continue;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const phrase = meta.appName.replace(/\s*[-–—]\s*ShellZero$/, "").trim();
  const hl = code.replace(/_/g, "-");
  for (const term of new Set([phrase, "ssh terminal"])) {
    const results = await searchCWS(term, hl).catch(() => []);
    await pause();
    const sugg = await suggestGoogle(term, hl).catch(() => []);
    await pause();
    const rank = OUR_CWS_ID ? results.findIndex((r) => r.id === OUR_CWS_ID) + 1 : 0;
    const top3 = results.slice(0, 3).map((r) => r.name.slice(0, 44)).join(" | ");
    console.log(`${code}\t${term}\t${rank ? `#${rank}` : "-"}\t${results.length}\t${top3}\t${sugg.slice(0, 5).join(" ; ")}`);
  }
}
