import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  GhosttyVT,
  MODE_BRACKETED_PASTE,
  MODE_SYNCHRONIZED_OUTPUT,
  SCROLL_BOTTOM,
  SCROLL_DELTA,
  STYLE_BOLD,
  UNDERLINE_CURLY,
  UNDERLINE_DOUBLE,
  UNDERLINE_SINGLE,
  styleUnderline,
} from "../../extension/src/ghostty-wasm.js";
import {
  LOCALE_LIST,
  SUPPORTED_LOCALES,
  isRTL,
  loadLocale,
  resolveLocale,
  t,
} from "../../extension/src/i18n.js";
import {
  STORE_LOCALES,
  UI_LOCALES,
  storeLocaleProblems,
  uiLocaleProblems,
} from "../../scripts/store-rules.mjs";
import { BrowserIME, IMEState, INPUT_MODE_RAW } from "../../extension/src/ime.js";
import {
  ACCENT_PRESETS,
  THEME_ORDER,
  THEMES,
  TerminalRenderer,
  contrastTextForHex,
  hexToRgba,
} from "../../extension/src/renderer.js";
import {
  buildInstallCommand,
  buildWSCommand,
  detectBrowser,
  detectOS,
  extractWebSocketURL,
  openTerminalHint,
  shellQuoteArg,
} from "../../extension/src/setup.js";
import { HostBridge, PlaygroundSession } from "../../extension/src/transport.js";
import {
  formatBindEndpoint,
  formatBytes,
  formatTunnelSummary,
  joinRemotePath,
  matchesSSHQuery,
  parentRemotePath,
  validateTunnelInput,
} from "../../extension/src/ssh-tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const WASM_PATH = path.join(ROOT, "extension/wasm/ghostty-vt.wasm");
const CORPUS_PATH = path.join(ROOT, "tests/multilingual/corpus.json");

const wasmBytes = fs.readFileSync(WASM_PATH);
const vt = await GhosttyVT.load(wasmBytes);
const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));

test("extension manifests are valid MV3 and all assets exist", () => {
  for (const name of ["manifest.json", "manifest.firefox.json"]) {
    const manifestPath = path.join(ROOT, "extension", name);
    const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.equal(m.manifest_version, 3);
    assert.equal(m.default_locale, "en", `missing default_locale in ${name}`);
    assert.equal(m.name, "__MSG_extName__", `manifest name must use __MSG_extName__ in ${name}`);
    assert.equal(m.short_name, "__MSG_extShortName__", `manifest short_name must use __MSG_extShortName__ in ${name}`);
    assert.equal(m.description, "__MSG_extDescription__", `manifest description must use __MSG_extDescription__ in ${name}`);
    assert.equal(m.action.default_title, "__MSG_actionTitle__", `action title must use __MSG_actionTitle__ in ${name}`);
    assert.ok(m.content_security_policy.extension_pages.includes("wasm-unsafe-eval"));
    assert.ok(m.commands && Object.keys(m.commands).length > 0, `missing global commands in ${name}`);
    assert.ok(m.commands["open-float"], `missing open-float command in ${name}`);
    assert.ok(m.permissions.includes("contextMenus"), `missing contextMenus permission in ${name}`);
    assert.ok(m.permissions.includes("scripting"), `missing scripting permission in ${name}`);
    assert.ok(
      Array.isArray(m.optional_host_permissions) && m.optional_host_permissions.includes("https://*/*"),
      `missing optional_host_permissions in ${name}`,
    );
    for (const iconRel of Object.values(m.icons)) {
      assert.ok(fs.existsSync(path.join(ROOT, "extension", iconRel)), `missing ${iconRel}`);
    }
    assert.equal(m.icons["32"], "icons/icon-32.png", `missing 32px Retina icon in ${name}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "brand/shellzero-mark.svg")));
  assert.ok(fs.existsSync(path.join(ROOT, "brand/shellzero-mark-512.png")));
  assert.ok(fs.existsSync(path.join(ROOT, "extension/terminal.html")));
  assert.ok(fs.existsSync(path.join(ROOT, "extension/background.js")));
  assert.ok(fs.existsSync(path.join(ROOT, "extension/content/bubble.js")));
  const html = fs.readFileSync(path.join(ROOT, "extension/terminal.html"), "utf8");
  for (const id of [
    "app-root",
    "topbar",
    "pip-drag-handle",
    "pip-resize-grip",
    "pip-mini-chip",
    "pip-mini-drag",
    "btn-more",
    "more-menu",
    "btn-bubble",
    "btn-bubble-close",
    "btn-menu-bubble",
    "btn-pip-collapse",
    "btn-pip-expand",
    "btn-pip-mini-dock",
    "btn-float",
    "pip-placeholder",
    "btn-pip-return",
    "float-launch-card",
    "btn-float-now",
    "btn-float-stay",
    "settings-modal",
    "set-language",
    "theme-grid",
    "accent-swatches",
    "set-accent-custom",
    "font-preview",
    "set-font-size",
    "set-line-height",
    "set-padding",
    "set-cursor-blink",
    "set-copy-select",
    "set-osc52",
    "set-bubble-enabled",
    "set-opacity",
    "set-blur",
    "set-panel-w",
    "set-panel-h",
    "set-quick-keys",
    "btn-settings-export",
    "btn-settings-import",
    "btn-settings-reset",
    "btn-snippets",
    "btn-export-log",
    "snippets-modal",
    "snippet-search",
    "snippet-form",
    "snippet-list",
    "ssh-pinned-wrap",
    "ssh-pinned-list",
    "ssh-label",
    "btn-ssh-pin",
    "ssh-search",
    "btn-ssh-reload",
    "btn-ssh-known-hosts",
    "reconnect-banner",
    "btn-reconnect-now",
    "btn-sftp",
    "btn-tunnels",
    "btn-known-hosts",
    "sftp-modal",
    "sftp-list",
    "sftp-preview-body",
    "tunnels-modal",
    "tunnel-form",
    "known-hosts-modal",
    "kh-list",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `terminal.html missing #${id}`);
  }
  const bubbleSrc = fs.readFileSync(path.join(ROOT, "extension/content/bubble.js"), "utf8");
  for (const dir of ['"n"', '"s"', '"e"', '"w"', '"nw"', '"ne"', '"sw"', '"se"']) {
    assert.ok(bubbleSrc.includes(dir), `bubble.js missing resize direction ${dir}`);
  }
  const appSrc = fs.readFileSync(path.join(ROOT, "extension/src/app.js"), "utf8");
  assert.ok(!/^\s*window\.close\(/m.test(appSrc), "app.js must not call window.close() inside Chrome Side Panel");
  assert.ok(!appSrc.includes('$("set-theme")'), "app.js must not reference removed #set-theme select");
});

test("52-language UI i18n, 55-locale SEO Store Kit, _locales, RTL, and Store PNG assets", async () => {
  assert.equal(LOCALE_LIST.length, 52, "expected 52 UI locales");
  assert.equal(UI_LOCALES.length, 52, "expected 52 UI_LOCALES");
  assert.equal(STORE_LOCALES.length, 55, "expected 55 STORE_LOCALES (52 + en_AU/en_GB/en_US)");
  assert.equal(SUPPORTED_LOCALES.length, 53, "expected auto + 52 locales in selector");
  assert.equal(SUPPORTED_LOCALES[0].code, "auto");

  const enDict = (await import(pathToFileURL(path.join(ROOT, "extension/src/locales/en.js")).href)).default;
  const enWhatsNew = JSON.parse(fs.readFileSync(path.join(ROOT, "store/whats-new/en.json"), "utf8"));

  // 1. Validate all 52 UI locale modules for 100% key parity, placeholders, and non-English translation.
  for (const loc of UI_LOCALES) {
    const uiPath = path.join(ROOT, "extension/src/locales", `${loc}.js`);
    assert.ok(fs.existsSync(uiPath), `missing extension/src/locales/${loc}.js`);
    const dict = (await import(pathToFileURL(uiPath).href)).default;
    const problems = uiLocaleProblems(loc, dict, enDict);
    assert.deepEqual(problems, [], `UI locale ${loc} problems: ${problems.join("; ")}`);
  }

  // 2. Validate all 55 Store SEO locales & synced MV3 _locales/*/messages.json files.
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
  for (const loc of STORE_LOCALES) {
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "store/locales", `${loc}.json`), "utf8"));
    const listing = fs.readFileSync(path.join(ROOT, "store/listings", `${loc}.txt`), "utf8");
    const terms = JSON.parse(fs.readFileSync(path.join(ROOT, "store/terms", `${loc}.json`), "utf8"));
    const wn = JSON.parse(fs.readFileSync(path.join(ROOT, "store/whats-new", `${loc}.json`), "utf8"));
    const problems = storeLocaleProblems(loc, meta, listing, terms, wn, enWhatsNew);
    assert.deepEqual(problems, [], `Store locale ${loc} problems: ${problems.join("; ")}`);

    const mv3Path = path.join(ROOT, "extension/_locales", loc, "messages.json");
    assert.ok(fs.existsSync(mv3Path), `missing extension/_locales/${loc}/messages.json`);
    const mv3 = JSON.parse(fs.readFileSync(mv3Path, "utf8"));
    for (const [mv3Key, storeKey] of STORE_TO_MV3) {
      assert.equal(mv3[mv3Key]?.message, meta[storeKey], `_locales/${loc}/messages.json mismatch for ${mv3Key}`);
    }
  }

  // 3. Every data-i18n* attribute in terminal.html and static t("...") in app.js must exist in en.js.
  const html = fs.readFileSync(path.join(ROOT, "extension/terminal.html"), "utf8");
  const htmlKeys = [...html.matchAll(/data-i18n(?:-(?:placeholder|title|aria))?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(htmlKeys.length >= 90, `expected >= 90 data-i18n attributes, got ${htmlKeys.length}`);
  for (const k of htmlKeys) {
    assert.ok(Object.hasOwn(enDict, k), `terminal.html references unknown i18n key: ${k}`);
  }
  const appSrc = fs.readFileSync(path.join(ROOT, "extension/src/app.js"), "utf8");
  for (const m of appSrc.matchAll(/\bt\(\s*["']([a-z0-9_]+)["']/g)) {
    assert.ok(Object.hasOwn(enDict, m[1]), `app.js references unknown i18n key: ${m[1]}`);
  }

  // 4. Bubble content script carries all 52 locales.
  const bubbleSrc = fs.readFileSync(path.join(ROOT, "extension/content/bubble.js"), "utf8");
  for (const loc of UI_LOCALES) {
    assert.ok(bubbleSrc.includes(`"${loc}":`), `bubble.js missing BUBBLE_I18N locale ${loc}`);
  }

  // 5. Locale resolution, RTL detection (ar, fa, he), and lazy loadLocale interpolation.
  assert.equal(resolveLocale("auto", "vi-VN"), "vi");
  assert.equal(resolveLocale("auto", "es-MX"), "es_419");
  assert.equal(resolveLocale("auto", "es-ES"), "es");
  assert.equal(resolveLocale("auto", "pt-PT"), "pt_PT");
  assert.equal(resolveLocale("auto", "pt-BR"), "pt_BR");
  assert.equal(resolveLocale("auto", "zh-Hant-TW"), "zh_TW");
  assert.equal(resolveLocale("auto", "zh-HK"), "zh_TW");
  assert.equal(resolveLocale("auto", "zh-CN"), "zh_CN");
  assert.equal(resolveLocale("auto", "nb-NO"), "no");
  assert.equal(resolveLocale("auto", "iw-IL"), "he");
  assert.equal(resolveLocale("auto", "in-ID"), "id");
  assert.equal(resolveLocale("auto", "tl-PH"), "fil");
  assert.equal(resolveLocale("auto", "ar-SA"), "ar");
  assert.equal(resolveLocale("auto", "fa-IR"), "fa");
  assert.equal(resolveLocale("auto", "xx-ZZ"), "en");
  assert.equal(isRTL("ar"), true);
  assert.equal(isRTL("fa"), true);
  assert.equal(isRTL("he"), true);
  assert.equal(isRTL("en"), false);

  await loadLocale("ja");
  assert.equal(t("status_connected_title", { detail: "host v0.1.0" }, "ja"), "接続済み (host v0.1.0) — クリックでクイック SSH");
  await loadLocale("vi");
  assert.equal(t("toast_win_size", { w: 680, h: 440 }, "vi"), "Cỡ cửa sổ nổi: 680×440");
  await loadLocale("he");
  assert.equal(isRTL("he"), true);
  await loadLocale("en");

  // 6. Store graphics exist with exact PNG dimensions required by Chrome Web Store & Edge Add-ons.
  const pngDim = (rel) => {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${rel} is not a PNG`);
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  };
  assert.deepEqual(pngDim("store/assets/promo/icon-128.png"), { w: 128, h: 128 });
  assert.deepEqual(pngDim("store/assets/promo/edge-logo-300x300.png"), { w: 300, h: 300 });
  assert.deepEqual(pngDim("store/assets/promo/small-440x280.png"), { w: 440, h: 280 });
  assert.deepEqual(pngDim("store/assets/promo/marquee-1400x560.png"), { w: 1400, h: 560 });
  for (const shot of ["1-terminal.png", "2-floating-bubble.png", "3-ssh-pinned.png", "4-snippets-split.png", "5-customize.png"]) {
    assert.deepEqual(pngDim(`store/assets/screenshots/${shot}`), { w: 1280, h: 800 });
  }
  assert.ok(fs.existsSync(path.join(ROOT, "docs/store-listing.md")));
  assert.ok(fs.existsSync(path.join(ROOT, "docs/privacy-policy.md")));
});

test("Ghostty VT WASM passes shared multilingual golden corpus + fragmented UTF-8", () => {
  for (const tc of corpus.cases) {
    assert.equal(vt.stringWidth(tc.text), tc.expected_width, `width mismatch for ${tc.id}`);

    const term = vt.createTerminal(80, 24);
    term.write(tc.text);
    assert.equal(term.cursor().x, tc.expected_width, `cursor.x mismatch for ${tc.id}`);
    assert.equal(term.plainText(true, true), tc.text, `plainText mismatch for ${tc.id}`);
    term.close();

    // Feed 1 byte at a time to simulate mobile/WebSocket UTF-8 fragmentation.
    const raw = new TextEncoder().encode(tc.text);
    const frag = vt.createTerminal(80, 24);
    for (let i = 0; i < raw.length; i++) {
      frag.write(raw.subarray(i, i + 1));
    }
    assert.equal(frag.plainText(true, true), tc.text, `fragmented UTF-8 failed for ${tc.id}`);
    frag.close();
  }
});

test("Ghostty VT WASM cell-by-cell NFC vs NFD Vietnamese parity & TrueColor TUI box", () => {
  const nfc = "Nguyễn Thị Mỹ Phượng — ệ ữ ắ ộ ự";
  const nfd = nfc.normalize("NFD");

  const tNFC = vt.createTerminal(60, 8);
  const tNFD = vt.createTerminal(60, 8);
  tNFC.write(nfc);
  tNFD.write(nfd);
  const sNFC = tNFC.snapshot();
  const sNFD = tNFD.snapshot();
  assert.equal(sNFC.cursor.x, sNFD.cursor.x);
  for (let c = 0; c < sNFC.cursor.x; c++) {
    assert.equal(sNFD.grid[0].cells[c].grapheme.normalize("NFC"), sNFC.grid[0].cells[c].grapheme);
    assert.equal(sNFD.grid[0].cells[c].wide, sNFC.grid[0].cells[c].wide);
  }
  tNFC.close();
  tNFD.close();

  const table = [
    "┌────────────────────┐",
    "│\x1b[1;38;2;255;128;64mTiếng Việt: ệ ữ ắ ộ \x1b[0m│",
    "│中文 日本語 한국어  │",
    "│Emoji: 👨‍👩‍👧‍👦 🇻🇳 👍🏽     │",
    "└────────────────────┘",
  ].join("\r\n");

  const t = vt.createTerminal(40, 10);
  t.write(table);
  const snap = t.snapshot();
  for (let r = 0; r < 5; r++) {
    const want = r === 0 ? "┐" : r === 4 ? "┘" : "│";
    assert.equal(snap.grid[r].cells[21].grapheme, want, `row ${r} border misaligned`);
  }
  const styled = snap.grid[1].cells[1];
  assert.ok((styled.flags & STYLE_BOLD) !== 0);
  assert.deepEqual(styled.fg, [255, 128, 64]);

  // Verify alt screen, modes, OSC title, and resize reflow
  t.write("\x1b]2;ShellZero Tiếng Việt\x07\x1b[?2004h\x1b[?2026h");
  assert.equal(t.title(), "ShellZero Tiếng Việt");
  assert.equal(t.getMode(MODE_BRACKETED_PASTE), true);
  assert.equal(t.getMode(MODE_SYNCHRONIZED_OUTPUT), true);
  t.close();
});

test("Browser IMEState handles Vietnamese Telex pre-edit, NFC commit, Raw mode, and VT keys", () => {
  const ime = new IMEState((s) => vt.stringWidth(s));
  ime.compositionStart();
  for (const stage of ["a", "ă", "ắ", "ắng"]) {
    assert.equal(ime.compositionUpdate(stage), null, "composing must not leak bytes to PTY");
    assert.equal(ime.preedit().active, true);
    assert.equal(ime.preedit().cellWidth, [...stage].length);
  }

  const nfd = "Phượng ".normalize("NFD");
  const committed = ime.compositionEnd(nfd);
  assert.equal(new TextDecoder().decode(committed), "Phượng ".normalize("NFC"));
  assert.equal(ime.preedit().active, false);

  // VT key encoding
  assert.deepEqual(ime.encodeKey({ key: "c", ctrlKey: true }), new Uint8Array([0x03]));
  assert.equal(new TextDecoder().decode(ime.encodeKey({ key: "ArrowUp" }, false)), "\x1b[A");
  assert.equal(new TextDecoder().decode(ime.encodeKey({ key: "ArrowUp" }, true)), "\x1bOA");
  assert.equal(new TextDecoder().decode(ime.encodeKey({ key: "Tab", shiftKey: true })), "\x1b[Z");

  // Bracketed paste + NFC normalization
  const pasted = ime.encodePaste("e\u0302\u0323", true);
  assert.equal(new TextDecoder().decode(pasted), "\x1b[200~ệ\x1b[201~");

  // Raw mode flushes pending preedit and passes vim keys directly
  ime.compositionStart();
  ime.compositionUpdate("Việt".normalize("NFD"));
  const flushed = ime.setMode(INPUT_MODE_RAW);
  assert.equal(new TextDecoder().decode(flushed), "Việt".normalize("NFC"));
  assert.equal(new TextDecoder().decode(ime.encodeKey({ key: "j" })), "j");

  // Regression: paste or Enter mid-composition must reset isComposing so typing never freezes.
  ime.setMode("compose");
  ime.compositionStart();
  ime.compositionUpdate("ắ");
  assert.equal(ime.isComposing, true);
  ime.encodePaste("echo Phượng\r\n", false);
  assert.equal(ime.isComposing, false);
  assert.equal(ime.preedit().active, false);

  ime.compositionStart();
  ime.compositionUpdate("a");
  ime.encodeKey({ key: "Enter" });
  assert.equal(ime.isComposing, false);
});

test("Multi-window PiP migration: BrowserIME.attachDocument & TerminalRenderer._dpr follow active window", () => {
  const makeTarget = () => {
    const map = new Map();
    return {
      listeners: map,
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      emit(type, ev) {
        for (const fn of map.get(type) || []) fn(ev);
      },
    };
  };

  const mainWin = { devicePixelRatio: 2, navigator: {} };
  const mainDoc = { ...makeTarget(), defaultView: mainWin, activeElement: null };
  const pipWin = { devicePixelRatio: 1, navigator: {} };
  const pipDoc = { ...makeTarget(), defaultView: pipWin, activeElement: null };

  const textarea = {
    ...makeTarget(),
    ownerDocument: mainDoc,
    value: "",
    style: {},
    focus() {
      const doc = this.ownerDocument;
      doc.activeElement = this;
    },
  };

  const received = [];
  let snippetsOpened = 0;
  const state = new IMEState((s) => vt.stringWidth(s));
  const bIME = new BrowserIME(textarea, state, {
    onData: (b) => received.push(new TextDecoder().decode(b)),
    onSnippets: () => {
      snippetsOpened++;
    },
    isModalOpen: () => false,
  });

  // Main document receives Ctrl+C before floating & Cmd+Shift+S opens Snippets
  mainDoc.emit("keydown", { key: "c", ctrlKey: true, preventDefault() {} });
  mainDoc.emit("keydown", { key: "S", metaKey: true, shiftKey: true, preventDefault() {} });
  assert.deepEqual(received, ["\x03"]);
  assert.equal(snippetsOpened, 1);

  // Migrate into floating PiP document: old doc detaches, new doc handles events
  textarea.ownerDocument = pipDoc;
  bIME.attachDocument(pipDoc, pipWin);
  mainDoc.emit("keydown", { key: "d", ctrlKey: true, preventDefault() {} });
  assert.deepEqual(received, ["\x03"], "mainDoc should no longer capture keydown while floating");
  pipDoc.emit("keydown", { key: "d", ctrlKey: true, preventDefault() {} });
  assert.deepEqual(received, ["\x03", "\x04"]);

  // Dock back to main document
  textarea.ownerDocument = mainDoc;
  bIME.attachDocument(mainDoc, mainWin);
  pipDoc.emit("keydown", { key: "l", ctrlKey: true, preventDefault() {} });
  assert.deepEqual(received, ["\x03", "\x04"]);
  mainDoc.emit("keydown", { key: "l", ctrlKey: true, preventDefault() {} });
  assert.deepEqual(received, ["\x03", "\x04", "\x0c"]);

  // Renderer DPR follows whichever window currently owns the canvas
  const fakeRenderer = Object.create(TerminalRenderer.prototype);
  fakeRenderer.canvas = { ownerDocument: mainDoc };
  assert.equal(fakeRenderer._dpr(), 2);
  fakeRenderer.canvas = { ownerDocument: pipDoc };
  assert.equal(fakeRenderer._dpr(), 1);
});

test("Ghostty VT WASM answers DSR/DA1/DECRQM Mode 2027 queries & Playground handles CRLF/bracketed paste", () => {
  const replies = [];
  const t = vt.createTerminal(80, 24);
  t.write("Hello\x1b[6n\x1b[c\x1b[?2027$p", (r) => replies.push(new TextDecoder().decode(r)));
  assert.deepEqual(replies, ["\x1b[1;6R", "\x1b[?62;22c", "\x1b[?2027;1$y"]);
  t.close();

  // HostBridge must stay disconnected until hello_ok completes.
  const bridge = new HostBridge({});
  assert.equal(bridge.isConnected(), false);

  // PlaygroundSession strips bracketed paste & handles CRLF without double-executing.
  const chunks = [];
  const pg = new PlaygroundSession((b) => chunks.push(new TextDecoder().decode(b)), {
    installCmd: "./scripts/install-host.sh --chrome-id testid123",
  });
  chunks.length = 0;
  pg.write(new TextEncoder().encode("\x1b[200~echo Xin chào Phượng\r\n\x1b[201~"));
  const joined = chunks.join("");
  assert.ok(joined.includes("Xin chào Phượng"));
  assert.ok(!joined.includes("200~"));
  assert.equal(chunks.length, 1, "PlaygroundSession should batch pasted output into 1 emit");

  // Typing ssh while offline prints helpful install hint with auto-detected command.
  chunks.length = 0;
  pg.write(new TextEncoder().encode("ssh kanto@100.92.112.41\r"));
  const sshHint = chunks.join("");
  assert.ok(sshHint.includes("./scripts/install-host.sh --chrome-id testid123"));
});

test("Ghostty VT WASM extracts underline styles, RGB underline color, scrollbar, search matches, and URLs", () => {
  const t = vt.createTerminal(60, 6);
  t.write("\x1b[4mS\x1b[4:2mD\x1b[4:3;58:2::248:81:73mC\x1b[0m Visit https://keyrook.com/shellzero.\r\n");
  for (let i = 0; i < 12; i++) {
    t.write(`Line ${i}: Tiếng Việt ệ ữ 中文\r\n`);
  }

  // Scrollbar reports scrollback > viewport and responds to scrollViewport.
  let sb = t.scrollbar();
  assert.ok(sb.total > sb.len, `expected scrollback > len, got ${JSON.stringify(sb)}`);
  assert.equal(sb.atBottom, true);

  t.scrollViewport(SCROLL_DELTA, -5);
  sb = t.scrollbar();
  assert.equal(sb.atBottom, false);

  t.scrollViewport(SCROLL_BOTTOM);
  assert.equal(t.scrollbar().atBottom, true);

  // Check underline styles + RGB underline color on a fresh terminal row 0.
  const t2 = vt.createTerminal(60, 4);
  t2.write("\x1b[4mS\x1b[4:2mD\x1b[4:3;58:2::248:81:73mC\x1b[0m Visit https://keyrook.com/shellzero. 中文 ệ");
  const snap = t2.snapshot();
  assert.equal(styleUnderline(snap.grid[0].cells[0].flags), UNDERLINE_SINGLE);
  assert.equal(styleUnderline(snap.grid[0].cells[1].flags), UNDERLINE_DOUBLE);
  assert.equal(styleUnderline(snap.grid[0].cells[2].flags), UNDERLINE_CURLY);
  assert.deepEqual(snap.grid[0].cells[2].ulColor, [248, 81, 73]);

  // Verify URL extraction & search match spanning wide CJK / Vietnamese chars (without DOM canvas).
  const fakeRenderer = Object.create(TerminalRenderer.prototype);
  assert.equal(fakeRenderer.urlAtCell(snap, 12, 0), "https://keyrook.com/shellzero");
  assert.equal(fakeRenderer.urlAtCell(snap, 0, 0), null);
  const matches = fakeRenderer.findMatchesInSnapshot(snap, "中文");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].endCol - matches[0].startCol + 1, 4); // 2 wide CJK chars = 4 columns!
  assert.equal(THEME_ORDER.length, 10);
  assert.equal(THEMES["keyrook-night"].bg, "#161513");
  assert.equal(THEMES["keyrook-paper"].bg, "#faf7f0");
  for (const key of THEME_ORDER) {
    const t = THEMES[key];
    assert.ok(t && t.ui && t.ui.bar && t.ui.surface && t.ui.border && t.ui.muted && t.ui.accent, `theme ${key} missing ui palette`);
  }
  assert.ok(ACCENT_PRESETS.length >= 6);
  assert.equal(hexToRgba("#58d1eb", 0.5), "rgba(88, 209, 235, 0.5)");
  assert.equal(contrastTextForHex("#58d1eb"), "#0b1117");
  assert.equal(contrastTextForHex("#0b6bcb"), "#ffffff");

  fakeRenderer.theme = THEMES.tokyo;
  fakeRenderer.accentColor = "";
  fakeRenderer.cursorStyle = "block";
  fakeRenderer.paddingX = 10;
  fakeRenderer.paddingY = 8;
  fakeRenderer.bgOpacity = 1;
  fakeRenderer.setAppearance({ accentColor: "#ff79c6", cursorStyle: "bar", padding: 16, bgOpacity: 0.35 });
  assert.equal(fakeRenderer._cursorColor(), "#ff79c6");
  assert.equal(fakeRenderer._selectionColor(), "rgba(255, 121, 198, 0.28)");
  assert.equal(fakeRenderer.cursorStyle, "bar");
  assert.equal(fakeRenderer.paddingX, 16);
  assert.equal(fakeRenderer.paddingY, 13);
  assert.equal(fakeRenderer.bgOpacity, 0.35);

  t2.close();
  t.close();
});

test("10-second setup command generator & clipboard WebSocket URL extractor", () => {
  assert.equal(detectOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)", "MacIntel"), "macos");
  assert.equal(detectOS("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32"), "windows");
  assert.equal(detectOS("Mozilla/5.0 (X11; Ubuntu; Linux x86_64)", "Linux x86_64"), "linux");
  assert.equal(detectBrowser("Mozilla/5.0 Gecko/20100101 Firefox/135.0"), "firefox");
  assert.equal(detectBrowser("Mozilla/5.0 Chrome/134.0.0.0 Safari/537.36"), "chromium");

  const macCmd = buildInstallCommand({ os: "macos", browser: "chromium", extensionId: "abcd1234", source: "local" });
  assert.equal(macCmd, "~/Documents/shellzero/scripts/install-host.sh --chrome-id abcd1234");

  const winCmd = buildInstallCommand({ os: "windows", browser: "chromium", extensionId: "abcd1234", source: "local" });
  assert.ok(winCmd.includes("install-host.ps1") && winCmd.includes("-ChromeId \"abcd1234\""));

  const ffRel = buildInstallCommand({ os: "linux", browser: "firefox", extensionId: "", source: "release" });
  assert.ok(ffRel.includes("https://keyrook.com/shellzero/install.sh") && ffRel.includes("--firefox"));

  assert.ok(buildWSCommand({ os: "macos", source: "local" }).includes("--ws 127.0.0.1:47321"));
  assert.ok(openTerminalHint("macos").includes("Cmd + Space"));
  assert.ok(openTerminalHint("windows").includes("PowerShell"));

  // Extract clean ws:// URL even from multi-line shellzero-host stderr output
  const messyClip = "ShellZero Host WebSocket ready:\n  ws://127.0.0.1:47321/ws?token=deadbeef01\n";
  assert.equal(extractWebSocketURL(messyClip), "ws://127.0.0.1:47321/ws?token=deadbeef01");
  assert.equal(extractWebSocketURL("just random text"), "");

  // Safe shell path quoting for drag-and-drop (ASCII, spaces, Vietnamese NFD, single quotes)
  assert.equal(shellQuoteArg("/tmp/app.log"), "/tmp/app.log");
  assert.equal(shellQuoteArg("/Users/me/Ảnh chụp 2026.png".normalize("NFD")), "'/Users/me/Ảnh chụp 2026.png'");
  assert.equal(shellQuoteArg("it's a file.txt"), "'it'\\''s a file.txt'");
});

test("Full scrollback search (ghostty_search_*), chunked OSC 52 clipboard, and word/line selection", () => {
  const t = vt.createTerminal(60, 6);
  t.write("TOP_MATCH_Phượng line 0\r\n");
  for (let i = 1; i <= 30; i++) {
    t.write(`history row ${i}\r\n`);
  }
  t.write("BOTTOM_MATCH_Phượng ssh kanto@100.92.112.41\r\n");

  // 1. Full scrollback search finds matches both in scrollback and active screen.
  const first = t.searchStart("match_Phượng");
  assert.equal(first.total, 2);
  const next = t.searchNext();
  assert.equal(next.total, 2);
  assert.equal(t.scrollbar().atBottom, false, "searchNext must scroll viewport up to scrollback match");
  t.searchClear();
  t.scrollViewport(SCROLL_BOTTOM);

  // 1b. Export full scrollback + active screen log via plainText(true, true).
  const fullLog = t.plainText(true, true);
  assert.ok(fullLog.includes("TOP_MATCH_Phượng line 0"), "exported log must include scrollback top");
  assert.ok(fullLog.includes("BOTTOM_MATCH_Phượng ssh kanto@100.92.112.41"), "exported log must include active screen");

  // 2. Chunked OSC 52 write-only clipboard (accepts UTF-8 copy, ignores '?' read probe).
  const copied = [];
  const payloadB64 = Buffer.from("Xin chào Phượng 🇻🇳", "utf8").toString("base64");
  const oscSeq = `\x1b]52;c;${payloadB64}\x07`;
  t.write(oscSeq.slice(0, 12), null, (txt) => copied.push(txt));
  t.write(oscSeq.slice(12), null, (txt) => copied.push(txt));
  t.write("\x1b]52;c;?\x07", null, (txt) => copied.push(txt)); // read probe must be ignored!
  assert.deepEqual(copied, ["Xin chào Phượng 🇻🇳"]);

  // 3. Double-click word selection & triple-click line selection (Vietnamese + user@host).
  const t2 = vt.createTerminal(60, 4);
  t2.write("ssh kanto@100.92.112.41 Phượng   ");
  const snap = t2.snapshot();
  const fakeRenderer = Object.create(TerminalRenderer.prototype);
  const hostWord = fakeRenderer.wordBoundsAt(snap, 8, 0);
  assert.deepEqual(hostWord, { startCol: 4, endCol: 22 });
  const viWord = fakeRenderer.wordBoundsAt(snap, 26, 0);
  assert.deepEqual(viWord, { startCol: 24, endCol: 29 });
  const line = fakeRenderer.lineBoundsAt(snap, 0);
  assert.deepEqual(line, { startCol: 0, endCol: 29 });

  t2.close();
  t.close();
});

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

test("live end-to-end shellzero-host --ws auth + local PTY -> Ghostty VT WASM", async () => {
  const hostBin = path.join(ROOT, ".tmp/shellzero-host");
  assert.ok(fs.existsSync(hostBin), `build ${hostBin} before running extension tests`);

  const port = await getFreePort();
  const token = "shellzero-test-token-0123456789abcdef";
  const proc = spawn(hostBin, ["--ws", `127.0.0.1:${port}`, "--token", token], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    // Wait for host readiness line on stderr
    await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("shellzero-host start timeout")), 5000);
      proc.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        if (buf.includes("WebSocket ready")) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`shellzero-host exited early with ${code}: ${buf}`));
      });
    });

    // 1. Wrong token must be rejected (HTTP 401)
    const badResp = await fetch(`http://127.0.0.1:${port}/ws?token=wrong`);
    assert.equal(badResp.status, 401);

    // 2. Authorized WebSocket -> real local PTY -> Ghostty VT WASM screen
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const term = vt.createTerminal(80, 24);
    const marker = "WASM_HOST_OK_Phượng_中文_🇻🇳";

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS PTY echo timeout")), 6000);
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "hello" }));
      });
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === "hello_ok") {
          ws.send(JSON.stringify({ type: "open_local", id: "e2e", cols: 80, rows: 24, shell: "/bin/sh" }));
        } else if (msg.type === "opened" && msg.id === "e2e") {
          const cmd = `printf '${marker}\\n'\n`;
          const b64 = Buffer.from(cmd, "utf8").toString("base64");
          ws.send(JSON.stringify({ type: "input", id: "e2e", data: b64 }));
        } else if (msg.type === "output" && msg.id === "e2e") {
          term.write(Buffer.from(msg.data, "base64"));
          if (term.plainText(true, true).includes(marker)) {
            clearTimeout(timer);
            resolve();
          }
        }
      });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    assert.ok(term.plainText(true, true).includes(marker));
    ws.send(JSON.stringify({ type: "close", id: "e2e" }));
    ws.close();
    term.close();
  } finally {
    proc.kill("SIGTERM");
  }
});

test("v0.2.0 ssh-tools helpers (SFTP paths, bytes, IPv6 brackets, tunnel validation, search)", () => {
  assert.equal(joinRemotePath("/", "nginx.conf"), "/nginx.conf");
  assert.equal(joinRemotePath("/var/log/", "app.log"), "/var/log/app.log");
  assert.equal(parentRemotePath("/var/log/app.log"), "/var/log");
  assert.equal(parentRemotePath("/var"), "/");
  assert.equal(parentRemotePath("/"), "/");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBindEndpoint("::1", 8080), "[::1]:8080");
  assert.equal(
    formatTunnelSummary({ kind: "local", bind_addr: "127.0.0.1", bind_port: 8080, target_host: "127.0.0.1", target_port: 80 }),
    "127.0.0.1:8080 → 127.0.0.1:80",
  );
  assert.equal(
    formatTunnelSummary({ kind: "dynamic", bind_addr: "127.0.0.1", bind_port: 1080 }),
    "SOCKS5 127.0.0.1:1080",
  );
  assert.deepEqual(validateTunnelInput({ kind: "local", bindPort: "8080", targetHost: "127.0.0.1", targetPort: "80" }), {
    spec: { kind: "local", bind_addr: "127.0.0.1", bind_port: 8080, target_host: "127.0.0.1", target_port: 80 },
  });
  assert.deepEqual(validateTunnelInput({ kind: "dynamic", bindPort: "1080" }), {
    spec: { kind: "dynamic", bind_addr: "127.0.0.1", bind_port: 1080 },
  });
  assert.equal(validateTunnelInput({ kind: "local", bindPort: "70000", targetHost: "127.0.0.1", targetPort: "80" }).error, "port_range");
  assert.equal(matchesSSHQuery({ label: "Prod EU", host: "10.0.0.5", user: "ops" }, "prod"), true);
  assert.equal(matchesSSHQuery({ Alias: "staging", HostName: "10.0.0.9" }, "missing"), false);
});

test("live end-to-end shellzero-host v0.2.0 WebSocket SSH2 + SFTP + -L Port Forwarding + Known Hosts", async () => {
  const hostBin = path.join(ROOT, ".tmp/shellzero-host");
  const mockBin = path.join(ROOT, ".tmp/mock-ssh");
  assert.ok(fs.existsSync(hostBin), `build ${hostBin} before running extension tests`);
  assert.ok(fs.existsSync(mockBin), `build ${mockBin} before running extension tests`);

  const wsPort = await getFreePort();
  const sshPort = await getFreePort();
  const token = "shellzero-v020-e2e-token-9876543210";

  const mockProc = spawn(mockBin, [`127.0.0.1:${sshPort}`], { stdio: ["ignore", "pipe", "pipe"] });
  const hostProc = spawn(hostBin, ["--ws", `127.0.0.1:${wsPort}`, "--token", token], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  const waitStderr = (proc, needle, name) =>
    new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`${name} start timeout: ${buf}`)), 6000);
      proc.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        if (buf.includes(needle)) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`${name} exited early (${code}): ${buf}`));
      });
    });

  try {
    await Promise.all([
      waitStderr(mockProc, "mock-ssh listening", "mock-ssh"),
      waitStderr(hostProc, "WebSocket ready", "shellzero-host"),
    ]);

    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws?token=${token}`);
    const queue = [];
    const waiters = [];
    const nextMsg = (pred, label, timeoutMs = 8000) =>
      new Promise((resolve, reject) => {
        const idx = queue.findIndex(pred);
        if (idx >= 0) {
          resolve(queue.splice(idx, 1)[0]);
          return;
        }
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), timeoutMs);
        waiters.push({
          pred,
          resolve: (m) => {
            clearTimeout(timer);
            resolve(m);
          },
        });
      });

    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      const wi = waiters.findIndex((w) => w.pred(m));
      if (wi >= 0) {
        waiters.splice(wi, 1)[0].resolve(m);
      } else {
        queue.push(m);
      }
    });

    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    const send = (obj) => ws.send(JSON.stringify(obj));

    // 1. Hello advertises 0.2.0 + capabilities
    send({ type: "hello" });
    const hello = await nextMsg((m) => m.type === "hello_ok", "hello_ok");
    assert.equal(hello.version, "0.2.0");
    assert.ok(Array.isArray(hello.capabilities) && hello.capabilities.includes("sftp") && hello.capabilities.includes("tunnels"));

    // 2. Connect SSH2 -> TOFU prompt -> Trust (save_host_key: false so host ~/.ssh/known_hosts stays untouched)
    send({ type: "open_ssh", id: "ssh-e2e", host: "127.0.0.1", port: sshPort, user: "shellzero", password: "ci-test-password", cols: 80, rows: 24 });
    const prompt = await nextMsg((m) => m.type === "hostkey_prompt" && m.id === "ssh-e2e", "hostkey_prompt");
    assert.ok(prompt.fingerprint.startsWith("SHA256:"));

    send({
      type: "open_ssh",
      id: "ssh-e2e",
      host: "127.0.0.1",
      port: sshPort,
      user: "shellzero",
      password: "ci-test-password",
      trust_fingerprint: prompt.fingerprint,
      save_host_key: false,
      cols: 80,
      rows: 24,
    });
    const opened = await nextMsg((m) => m.type === "opened" && m.id === "ssh-e2e", "opened");
    assert.equal(opened.kind, "ssh");

    // 3. SFTP list, preview, chunked upload + download round-trip, delete
    send({ type: "sftp_list", id: "ssh-e2e", req_id: "ls1", path: "" });
    const ls = await nextMsg((m) => m.type === "sftp_list_ok" && m.req_id === "ls1", "sftp_list_ok");
    assert.ok(ls.entries.some((e) => e.name === "README.txt"));

    send({ type: "sftp_preview", id: "ssh-e2e", req_id: "pv1", path: "/README.txt" });
    const pv = await nextMsg((m) => m.type === "sftp_preview_ok" && m.req_id === "pv1", "sftp_preview_ok");
    assert.equal(pv.binary, false);
    assert.ok(pv.content.includes("Tiếng Việt"));

    const uploadText = "Extension v0.2.0 SFTP round-trip OK · Tiếng Việt · 中文\n";
    const uploadBytes = Buffer.from(uploadText, "utf8");
    send({ type: "sftp_upload_start", id: "ssh-e2e", req_id: "up1", path: "/ext-v020.txt", total: uploadBytes.length });
    await nextMsg((m) => m.type === "sftp_upload_ready" && m.req_id === "up1", "sftp_upload_ready");
    send({ type: "sftp_upload_chunk", id: "ssh-e2e", req_id: "up1", seq: 0, data: uploadBytes.toString("base64") });
    await nextMsg((m) => m.type === "sftp_upload_ack" && m.req_id === "up1", "sftp_upload_ack");
    send({ type: "sftp_upload_finish", id: "ssh-e2e", req_id: "up1" });
    await nextMsg((m) => m.type === "sftp_op_ok" && m.req_id === "up1", "sftp_upload_finish");

    send({ type: "sftp_download", id: "ssh-e2e", req_id: "dl1", path: "/ext-v020.txt" });
    const dlChunks = [];
    while (true) {
      const ch = await nextMsg((m) => m.type === "sftp_download_chunk" && m.req_id === "dl1", "sftp_download_chunk");
      if (ch.data) dlChunks.push(Buffer.from(ch.data, "base64"));
      if (ch.eof) break;
    }
    assert.equal(Buffer.concat(dlChunks).toString("utf8"), uploadText);

    send({ type: "sftp_delete", id: "ssh-e2e", req_id: "del1", path: "/ext-v020.txt", is_dir: false });
    await nextMsg((m) => m.type === "sftp_op_ok" && m.req_id === "del1", "sftp_delete");

    // 4. SSH Port Forwarding (-L loopback -> mock-ssh built-in 127.0.0.1:18080 HTTP echo)
    send({
      type: "tunnel_start",
      id: "ssh-e2e",
      req_id: "t1",
      tunnel: { kind: "local", bind_addr: "127.0.0.1", bind_port: 0, target_host: "127.0.0.1", target_port: 18080 },
    });
    const tStart = await nextMsg((m) => m.type === "tunnel_list_ok" && m.req_id === "t1", "tunnel_start");
    assert.equal(tStart.tunnels.length, 1);
    const tun = tStart.tunnels[0];
    const httpRes = await fetch(`http://127.0.0.1:${tun.bind_port}/`);
    assert.equal((await httpRes.text()).trim(), "SHELLZERO-TUNNEL-OK");

    send({ type: "tunnel_stop", id: "ssh-e2e", req_id: "t2", tunnel_id: tun.id });
    const tStop = await nextMsg((m) => m.type === "tunnel_list_ok" && m.req_id === "t2", "tunnel_stop");
    assert.equal((tStop.tunnels || []).length, 0);

    // 5. Known Hosts & SSH Config Reload respond cleanly
    send({ type: "known_hosts_list", req_id: "kh1" });
    const kh = await nextMsg((m) => m.type === "known_hosts_data" && m.req_id === "kh1", "known_hosts_data");
    assert.ok(Array.isArray(kh.known_hosts || []));

    send({ type: "ssh_hosts_reload", req_id: "rel1" });
    await nextMsg((m) => m.type === "ssh_hosts_data" && m.req_id === "rel1", "ssh_hosts_data");

    send({ type: "close", id: "ssh-e2e" });
    ws.close();
  } finally {
    hostProc.kill("SIGTERM");
    mockProc.kill("SIGTERM");
  }
});
