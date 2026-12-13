#!/usr/bin/env node
/**
 * Builds the complete, Store-ready submission kit in release/store-kit-<version>/:
 *   - 55 locale folders (en, vi, ja, ko, zh_CN, ..., en_AU, en_GB, en_US):
 *       name.txt, summary.txt, description.txt, search-terms.txt, captions.txt,
 *       whats-new.txt, promo/, screenshots/
 *   - Interactive 1-click Copy-Paste Station: release/store-kit-<version>/index.html
 *     (for Chrome Web Store, Microsoft Edge Add-ons, and Firefox AMO dashboards)
 *   - Copies packaged .zip & .xpi if present in dist/
 *
 * Local assembly only — never uploads or publishes anywhere.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STORE_LOCALES } from "./store-rules.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension/manifest.json"), "utf8"));
const version = manifest.version;
const KIT = path.join(ROOT, `release/store-kit-${version}`);
const PROMO_DIR = path.join(ROOT, "store/assets/promo");
const SHOTS_DIR = path.join(ROOT, "store/assets/screenshots");

const PROMO_FILES = ["icon-128.png", "edge-logo-300x300.png", "small-440x280.png", "marquee-1400x560.png"];
const SHOT_FILES = [
  "1-terminal.png",
  "2-floating-bubble.png",
  "3-ssh-pinned.png",
  "4-snippets-split.png",
  "5-customize.png",
];

const missing = [];
for (const f of PROMO_FILES) {
  if (!fs.existsSync(path.join(PROMO_DIR, f))) missing.push(`store/assets/promo/${f}`);
}
for (const f of SHOT_FILES) {
  if (!fs.existsSync(path.join(SHOTS_DIR, f))) missing.push(`store/assets/screenshots/${f}`);
}
if (missing.length) {
  console.error("Missing Store graphics (run `node scripts/render-store-assets.mjs` first):\n" + missing.map((m) => `  - ${m}`).join("\n"));
  process.exit(1);
}

fs.rmSync(KIT, { recursive: true, force: true });
fs.mkdirSync(KIT, { recursive: true });

const kitLanguages = [];
for (const code of STORE_LOCALES) {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "store/locales", `${code}.json`), "utf8"));
  const desc = fs.readFileSync(path.join(ROOT, "store/listings", `${code}.txt`), "utf8").trim();
  const terms = JSON.parse(fs.readFileSync(path.join(ROOT, "store/terms", `${code}.json`), "utf8"));
  const wn = JSON.parse(fs.readFileSync(path.join(ROOT, "store/whats-new", `${code}.json`), "utf8"));

  const dir = path.join(KIT, code);
  fs.mkdirSync(path.join(dir, "promo"), { recursive: true });
  fs.mkdirSync(path.join(dir, "screenshots"), { recursive: true });

  fs.writeFileSync(path.join(dir, "name.txt"), `${meta.appName}\n`);
  fs.writeFileSync(path.join(dir, "summary.txt"), `${meta.appDescription}\n`);
  fs.writeFileSync(path.join(dir, "description.txt"), `${desc}\n`);
  fs.writeFileSync(path.join(dir, "search-terms.txt"), `${terms.searchTerms.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "captions.txt"), `${terms.captions.join("\n")}\n`);
  fs.writeFileSync(path.join(dir, "whats-new.txt"), `${wn.notes}\n`);

  for (const f of PROMO_FILES) fs.copyFileSync(path.join(PROMO_DIR, f), path.join(dir, "promo", f));
  for (const f of SHOT_FILES) fs.copyFileSync(path.join(SHOTS_DIR, f), path.join(dir, "screenshots", f));

  kitLanguages.push({
    code,
    name: meta.appName,
    summary: meta.appDescription,
    description: desc,
    searchTerms: terms.searchTerms.join("\n"),
    captions: terms.captions.join("\n"),
    whatsNew: wn.notes,
  });
}

// Copy packaged archives if already built
for (const pkg of [`shellzero-chrome-edge-${version}.zip`, `shellzero-firefox-${version}.xpi`]) {
  const src = path.join(ROOT, "dist", pkg);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(KIT, pkg));
}

// Extract compliance answers from docs/store-listing.md
const guide = fs.readFileSync(path.join(ROOT, "docs/store-listing.md"), "utf8");
function quotedUnder(heading) {
  const idx = guide.indexOf(heading);
  if (idx < 0) throw new Error(`docs/store-listing.md missing heading: ${heading}`);
  const lines = guide.slice(idx + heading.length).split("\n");
  const first = lines.findIndex((l) => l.startsWith(">"));
  let end = lines.findIndex((l, i) => i > first && !l.startsWith(">"));
  if (end < 0) end = lines.length;
  return lines
    .slice(first, end)
    .map((l) => l.replace(/^>\s?/, ""))
    .join("\n")
    .trim();
}

const compliance = [
  ["Single purpose", quotedUnder("## 3. Single Purpose")],
  ["sidePanel", quotedUnder("**`sidePanel`**")],
  ["nativeMessaging", quotedUnder("**`nativeMessaging`**")],
  ["storage", quotedUnder("**`storage`**")],
  ["contextMenus", quotedUnder("**`contextMenus`**")],
  ["scripting", quotedUnder("**`scripting`**")],
  ["Optional host permissions (http://*/*, https://*/*)", quotedUnder("**Optional Host Permissions")],
  ["Web accessible resources", quotedUnder("**Web Accessible Resources")],
  ["Remote code", quotedUnder("## 5. Remote Code")],
  ["Chrome Reviewer Test Instructions (<=500 chars)", quotedUnder("### Chrome Web Store")],
  ["Edge Reviewer Certification Notes (<2,000 chars)", quotedUnder("### Microsoft Edge Add-ons")],
  ["Homepage URL", "https://keyrook.com/shellzero/"],
  ["Privacy Policy URL", "https://keyrook.com/shellzero/privacy/"],
  ["Support URL", "https://keyrook.com/contact/"],
];

// Prioritize top developer markets at top of paste page
const PRIORITY = ["en", "vi", "zh_CN", "zh_TW", "ja", "ko", "de", "fr", "es", "es_419", "pt_BR", "ru", "hi", "id", "ar", "tr", "pl", "nl", "it", "uk"];
const displayNames = new Intl.DisplayNames(["en"], { type: "language" });
kitLanguages.sort((a, b) => {
  const ia = PRIORITY.indexOf(a.code);
  const ib = PRIORITY.indexOf(b.code);
  return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.code.localeCompare(b.code);
});
for (const lang of kitLanguages) {
  try {
    lang.label = displayNames.of(lang.code.replace(/_/g, "-")) || lang.code;
  } catch {
    lang.label = lang.code;
  }
}

const payload = JSON.stringify({ version, compliance, languages: kitLanguages }).replace(/</g, "\\u003c");

const html = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Trạm dán Store — ShellZero ${version} (55 Locales)</title>
<style>
  :root { color-scheme: dark light; --bg:#161513; --surface:#24211e; --border:#3d3933; --fg:#faf7f0; --muted:#a59e91; --accent:#6b94e6; --ok:#5db87e; }
  @media (prefers-color-scheme: light) { :root { --bg:#faf7f0; --surface:#ffffff; --border:#e5dfd3; --fg:#1e1c19; --muted:#5a554c; --accent:#2a54af; --ok:#237140; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px 16px 64px; background:var(--bg); color:var(--fg); font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
  main { max-width: 920px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  h2 { font-size: 16px; margin: 28px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  .sub { color: var(--muted); margin: 0 0 16px; }
  .steps { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 18px 14px 34px; margin: 0 0 20px; }
  .row { display:flex; align-items:center; gap:10px; padding:9px 12px; border:1px solid var(--border); border-radius:8px; background:var(--surface); margin-bottom:8px; }
  .row.done { opacity: 0.55; }
  .row-meta { flex:1; min-width:0; }
  .row-title { font-weight:600; }
  .row-hint { font-size:12px; color:var(--muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .btns { display:flex; flex-wrap:wrap; gap:6px; flex-shrink:0; }
  button { font:12px/1 inherit; padding:7px 11px; border-radius:7px; border:1px solid var(--border); background:var(--bg); color:var(--fg); cursor:pointer; }
  button:hover { border-color: var(--accent); color: var(--accent); }
  button.copied { border-color: var(--ok); color: var(--ok); }
  .filter { width:100%; padding:9px 12px; border-radius:8px; border:1px solid var(--border); background:var(--surface); color:var(--fg); font:inherit; margin-bottom:12px; }
</style>
</head>
<body>
<main>
  <h1>Trạm dán xuất bản Store — ShellZero ${version}</h1>
  <p class="sub">55 locale chuẩn SEO (52 ngôn ngữ UI + en_AU, en_GB, en_US) · Chrome Web Store · Microsoft Edge Add-ons · Firefox AMO · Không gửi dữ liệu ra ngoài.</p>
  <ol class="steps">
    <li><strong>Package:</strong> Tải <code>shellzero-chrome-edge-${version}.zip</code> (Chrome/Edge) hoặc <code>shellzero-firefox-${version}.xpi</code> (Firefox AMO).</li>
    <li><strong>Privacy &amp; Compliance:</strong> Chép từng mục bên dưới vào tab Privacy / Certification (mọi ô thu thập dữ liệu đều để trống).</li>
    <li><strong>Store Listing theo ngôn ngữ:</strong> Chọn từng ngôn ngữ (thị trường dev lớn xếp trước), bấm chép <em>Mô tả dài</em>, <em>Từ khóa ẩn Edge</em>, <em>Tóm tắt</em> và <em>What's New</em>. Ảnh Promo (440×280, 1400×560, 300×300) và 5 ảnh 1280×800 nằm sẵn trong từng thư mục.</li>
  </ol>

  <h2>1. Privacy, Giải trình quyền &amp; Đường dẫn</h2>
  <div id="compliance"></div>

  <h2>2. Danh sách 55 Locale chuẩn SEO</h2>
  <input id="filter" class="filter" type="search" placeholder="Lọc ngôn ngữ (vd: vi, ja, ar, Spanish, Hindi...)" />
  <div id="languages"></div>
</main>
<script>
const data = ${payload};
const seen = (() => { try { return JSON.parse(localStorage.getItem("sz_store_seen_${version}") || "{}"); } catch { return {}; } })();
function markSeen(k, el) { seen[k] = 1; el?.classList.add("done"); try { localStorage.setItem("sz_store_seen_${version}", JSON.stringify(seen)); } catch {} }
async function copyText(txt, btn, key, rowEl) {
  try { await navigator.clipboard.writeText(txt); } catch { const t = document.createElement("textarea"); t.value = txt; document.body.append(t); t.select(); document.execCommand("copy"); t.remove(); }
  const orig = btn.textContent;
  btn.textContent = "✓ Đã chép";
  btn.classList.add("copied");
  if (key) markSeen(key, rowEl);
  setTimeout(() => { btn.textContent = orig; }, 1400);
}

const compEl = document.getElementById("compliance");
for (const [title, text] of data.compliance) {
  const key = "c:" + title;
  const r = document.createElement("div");
  r.className = "row" + (seen[key] ? " done" : "");
  r.innerHTML = '<div class="row-meta"><div class="row-title"></div><div class="row-hint"></div></div><div class="btns"></div>';
  r.querySelector(".row-title").textContent = title;
  r.querySelector(".row-hint").textContent = text.replace(/\\s+/g, " ").slice(0, 110);
  const b = document.createElement("button");
  b.textContent = "Chép (" + [...text].length + ")";
  b.onclick = () => copyText(text, b, key, r);
  r.querySelector(".btns").append(b);
  compEl.append(r);
}

const langEl = document.getElementById("languages");
function renderLangs(q = "") {
  langEl.innerHTML = "";
  const needle = q.trim().toLowerCase();
  for (const l of data.languages) {
    if (needle && !l.code.toLowerCase().includes(needle) && !l.label.toLowerCase().includes(needle) && !l.name.toLowerCase().includes(needle)) continue;
    const key = "l:" + l.code;
    const r = document.createElement("div");
    r.className = "row" + (seen[key] ? " done" : "");
    r.innerHTML = '<div class="row-meta"><div class="row-title"></div><div class="row-hint"></div></div><div class="btns"></div>';
    r.querySelector(".row-title").textContent = l.label + " (" + l.code + ") — " + l.name;
    r.querySelector(".row-hint").textContent = l.summary;
    const btns = r.querySelector(".btns");
    for (const [lbl, txt, mark] of [
      ["Mô tả dài", l.description, true],
      ["Từ khóa Edge", l.searchTerms, false],
      ["Tóm tắt", l.summary, false],
      ["Captions", l.captions, false],
      ["What's New", l.whatsNew, false],
    ]) {
      const b = document.createElement("button");
      b.textContent = lbl;
      b.onclick = () => copyText(txt, b, mark ? key : null, r);
      btns.append(b);
    }
    langEl.append(r);
  }
}
document.getElementById("filter").addEventListener("input", (e) => renderLangs(e.target.value));
renderLangs();
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(KIT, "index.html"), html);
console.log(`✓ Assembled Store Kit for ${STORE_LOCALES.length} locales in ${KIT}`);
console.log(`  Paste station: ${path.join(KIT, "index.html")}`);
