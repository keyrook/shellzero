#!/usr/bin/env node
/**
 * Generates Chrome / Edge / Firefox MV3 extension/_locales/<locale>/messages.json
 * directly from extension/src/i18n.js so Store metadata, commands, and context
 * menus stay 100% in sync across all 14 languages.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFEST_KEYS, MESSAGES } from "../extension/src/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const LOCALES_DIR = path.join(ROOT, "extension/_locales");

fs.rmSync(LOCALES_DIR, { recursive: true, force: true });

let count = 0;
for (const [locale, dict] of Object.entries(MESSAGES)) {
  const dir = path.join(LOCALES_DIR, locale);
  fs.mkdirSync(dir, { recursive: true });
  const payload = {};
  for (const key of MANIFEST_KEYS) {
    const msg = dict[key] || MESSAGES.en[key];
    if (!msg) throw new Error(`Missing manifest key "${key}" for locale "${locale}"`);
    payload[key] = { message: msg };
  }
  fs.writeFileSync(path.join(dir, "messages.json"), JSON.stringify(payload, null, 2) + "\n", "utf8");
  count++;
}

console.log(`Generated ${count} MV3 _locales/*/messages.json files in ${LOCALES_DIR}`);
