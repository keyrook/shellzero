#!/usr/bin/env node
/**
 * Validates any subset (or all 52 UI + 55 Store) of ShellZero locales
 * against Chrome Web Store, Microsoft Edge Add-ons, and Firefox AMO rules.
 *
 * Usage:
 *   node scripts/check-locales.mjs               # validate all 55 store + 52 UI
 *   node scripts/check-locales.mjs en vi ja      # validate only listed codes
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  STORE_EN_COPIES,
  STORE_LOCALES,
  UI_LOCALES,
  storeLocaleProblems,
  uiLocaleProblems,
} from "./store-rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const enDict = (await import(pathToFileURL(path.join(ROOT, "extension/src/locales/en.js")).href)).default;
const enWhatsNew = JSON.parse(fs.readFileSync(path.join(ROOT, "store/whats-new/en.json"), "utf8"));

const requested = process.argv.slice(2);
const targets = requested.length ? requested : STORE_LOCALES;

let failed = 0;
for (const code of targets) {
  const issues = [];
  const isUi = UI_LOCALES.includes(code);
  const isEnCopy = STORE_EN_COPIES.includes(code);

  if (isUi) {
    const uiPath = path.join(ROOT, "extension/src/locales", `${code}.js`);
    if (!fs.existsSync(uiPath)) {
      issues.push(`missing ${uiPath}`);
    } else {
      const dict = (await import(pathToFileURL(uiPath).href)).default;
      issues.push(...uiLocaleProblems(code, dict, enDict));
    }
  }

  const metaPath = path.join(ROOT, "store/locales", `${code}.json`);
  const listPath = path.join(ROOT, "store/listings", `${code}.txt`);
  const termPath = path.join(ROOT, "store/terms", `${code}.json`);
  const wnPath = path.join(ROOT, "store/whats-new", `${code}.json`);

  for (const [label, p] of [["store/locales", metaPath], ["store/listings", listPath], ["store/terms", termPath], ["store/whats-new", wnPath]]) {
    if (!fs.existsSync(p)) issues.push(`missing ${label}/${code}`);
  }
  if (fs.existsSync(metaPath) && fs.existsSync(listPath) && fs.existsSync(termPath) && fs.existsSync(wnPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      const listing = fs.readFileSync(listPath, "utf8");
      const terms = JSON.parse(fs.readFileSync(termPath, "utf8"));
      const wn = JSON.parse(fs.readFileSync(wnPath, "utf8"));
      issues.push(...storeLocaleProblems(code, meta, listing, terms, wn, enWhatsNew));
    } catch (err) {
      issues.push(`parse error: ${err.message}`);
    }
  }

  if (issues.length) {
    failed++;
    console.error(`✖ ${code} (${issues.length} issues):`);
    for (const msg of issues) console.error(`    - ${msg}`);
  } else {
    console.log(`✓ ${code}${isEnCopy ? " (store EN copy)" : ""}`);
  }
}

if (failed > 0) {
  console.error(`\nFailed ${failed}/${targets.length} locale(s).`);
  process.exit(1);
}
console.log(`\nAll ${targets.length} locale(s) passed every UI & Store SEO rule.`);
