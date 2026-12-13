#!/usr/bin/env node
/**
 * Syncs two generated localization artifacts from their single sources of truth:
 *   1. extension/_locales/<55 locales>/messages.json <- store/locales/<code>.json
 *   2. extension/content/bubble.js BUBBLE_I18N map   <- extension/src/locales/<52 locales>.js
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { STORE_LOCALES, UI_LOCALES } from "./store-rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const LOCALES_OUT = path.join(ROOT, "extension/_locales");
const STORE_LOCALES_DIR = path.join(ROOT, "store/locales");
const UI_LOCALES_DIR = path.join(ROOT, "extension/src/locales");
const BUBBLE_PATH = path.join(ROOT, "extension/content/bubble.js");

const STORE_TO_MV3 = [
  ["extName", "appName"],
  ["extShortName", "appShortName"],
  ["extDescription", "appDescription"],
  ["actionTitle", "actionTitle"],
  ["cmdToggle", "cmdToggle"],
  ["cmdFloat", "cmdFloat"],
  ["ctxBubble", "ctxBubble"],
  ["ctxFloat", "ctxFloat"],
  ["ctxTab", "ctxTab"],
];

// 1. Sync extension/_locales/<55 locales>/messages.json
fs.mkdirSync(LOCALES_OUT, { recursive: true });
const keepSet = new Set(STORE_LOCALES);
for (const entry of fs.readdirSync(LOCALES_OUT)) {
  if (!keepSet.has(entry)) {
    fs.rmSync(path.join(LOCALES_OUT, entry), { recursive: true, force: true });
  }
}

let generatedStore = 0;
for (const code of STORE_LOCALES) {
  const srcFile = path.join(STORE_LOCALES_DIR, `${code}.json`);
  if (!fs.existsSync(srcFile)) {
    throw new Error(`Missing store locale metadata: ${srcFile}`);
  }
  const meta = JSON.parse(fs.readFileSync(srcFile, "utf8"));
  const out = {};
  for (const [mv3Key, storeKey] of STORE_TO_MV3) {
    if (typeof meta[storeKey] !== "string" || !meta[storeKey].trim()) {
      throw new Error(`Missing ${storeKey} in ${srcFile}`);
    }
    out[mv3Key] = { message: meta[storeKey] };
  }
  const dir = path.join(LOCALES_OUT, code);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "messages.json"), `${JSON.stringify(out, null, 2)}\n`);
  generatedStore++;
}

// 2. Sync compact 52-locale BUBBLE_I18N map inside extension/content/bubble.js
const bubbleLines = ["  // BEGIN BUBBLE_I18N (auto-synced by scripts/sync-locales.mjs)", "  const BUBBLE_I18N = {"];
for (const code of UI_LOCALES) {
  const uiPath = path.join(UI_LOCALES_DIR, `${code}.js`);
  if (!fs.existsSync(uiPath)) {
    throw new Error(`Missing UI locale module: ${uiPath}`);
  }
  const dict = (await import(pathToFileURL(uiPath).href)).default;
  const entry = {
    orb: dict.bubble_orb_tip,
    hide: dict.bubble_orb_hide,
    resize: dict.bubble_resize_tip,
  };
  bubbleLines.push(`    ${JSON.stringify(code)}: ${JSON.stringify(entry)},`);
}
bubbleLines.push("  };", "  // END BUBBLE_I18N");

const bubbleSrc = fs.readFileSync(BUBBLE_PATH, "utf8");
const blockRe = /  \/\/ BEGIN BUBBLE_I18N[\s\S]*?\/\/ END BUBBLE_I18N/;
if (!blockRe.test(bubbleSrc)) {
  throw new Error("Could not find BEGIN/END BUBBLE_I18N markers in extension/content/bubble.js");
}
const updatedBubble = bubbleSrc.replace(blockRe, bubbleLines.join("\n"));
if (updatedBubble !== bubbleSrc) {
  fs.writeFileSync(BUBBLE_PATH, updatedBubble);
}

console.log(`Synced ${generatedStore} MV3 _locales/*/messages.json files and ${UI_LOCALES.length} bubble.js locales.`);
