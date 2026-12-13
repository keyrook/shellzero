/**
 * ShellZero Store SEO, Localization & Store-Policy Rules
 *
 * Enforces Chrome Web Store, Microsoft Edge Add-ons, and Firefox AMO rules
 * across all 52 UI languages and 55 Store locales:
 *   - appName: "<localized keyword> - ShellZero", <= 45 chars (Edge hard cap)
 *   - appShortName: <= 12 chars
 *   - appDescription: 1..132 chars (Chrome hard cap), contains name keyword
 *   - description.txt: 250..10,000 chars, keyword in first 300 chars, <= 5x spam cap
 *   - searchTerms: 1..7 terms, <= 30 chars each, <= 21 words total (Edge limit)
 *   - captions: exactly 5 screenshot captions, 1..60 chars each
 *   - Zero rival terminal names & zero browser names in any script (Edge 1.1.2)
 *   - 100% UI key & placeholder parity with <20% untranslated check
 */

export const UI_LOCALES = [
  "en", "vi", "es", "es_419", "pt_BR", "pt_PT", "de", "fr", "it", "ja",
  "ko", "zh_CN", "zh_TW", "ru", "id", "ar", "fa", "he", "hi", "bn",
  "ta", "te", "mr", "gu", "kn", "ml", "th", "tr", "uk", "pl",
  "nl", "sv", "no", "da", "fi", "cs", "sk", "hu", "ro", "bg",
  "el", "hr", "sr", "sl", "et", "lt", "lv", "ca", "ms", "fil",
  "sw", "am",
];

export const STORE_EN_COPIES = ["en_AU", "en_GB", "en_US"];
export const STORE_LOCALES = [...UI_LOCALES, ...STORE_EN_COPIES];
export const RTL_LOCALES = new Set(["ar", "fa", "he"]);

export const STORE_LOCALE_FIELDS = [
  "appName",
  "appShortName",
  "appDescription",
  "actionTitle",
  "cmdToggle",
  "cmdFloat",
  "ctxBubble",
  "ctxFloat",
  "ctxTab",
];

const charLen = (s) => [...String(s || "")].length;
const extractVars = (s) => [...String(s || "").matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

/** Competing terminal/SSH products — naming rivals triggers Chrome Web Store keyword-spam rejections. */
const RIVAL_NAMES = [
  "Termius",
  "PuTTY",
  "iTerm2",
  "iTerm",
  "MobaXterm",
  "Xshell",
  "SecureCRT",
  "Blink Shell",
  "SSHGate",
  "Tabby",
  "Alacritty",
  "WezTerm",
  "Kitty",
  "Warp Terminal",
  "Hyper Terminal",
  "Electerm",
  "WindTerm",
  "FinalShell",
  "JuiceSSH",
  "Termux",
  "Royal TSX",
  "Secure Shell App",
];

/** Browser names forbidden by Microsoft Edge Add-ons policy 1.1.2 (one listing/package serves all stores). */
const BROWSER_WORDS = ["Chrome", "Chromium", "Firefox", "Safari", "Opera", "Brave", "Edge", "Vivaldi"];
const BROWSER_SCRIPTS = [
  "クローム", "ファイアフォックス", "サファリ", "エッジ",
  "크롬", "파이어폭스", "사파리", "엣지",
  "Хром", "Файрфокс", "Сафари", "Опера", "Эдж",
  "谷歌浏览器", "火狐", "微软浏览器", "Chrome浏览器",
  "كروم", "فايرفوكس", "سفاري", "إيدج",
  "כרום", "פיירפוקס", "ספארי",
  "โครม", "ไฟร์ฟอกซ์",
  "क्रोम", "फायरफॉक्स", "ক্রোম", "குரோம்", "క్రోమ్", "ಕ್ರೋಮ್", "ക്രോം", "ક્રોમ",
  "Κρομ", "Φάιρφοξ",
];

export function browsersNamed(text) {
  const s = String(text || "");
  return [
    ...BROWSER_WORDS.filter((name) => new RegExp(`(^|[^\\p{L}])${name}($|[^\\p{L}])`, "iu").test(s)),
    ...BROWSER_SCRIPTS.filter((name) => s.includes(name)),
  ];
}

export function rivalsNamed(text) {
  const s = String(text || "");
  return RIVAL_NAMES.filter((name) => new RegExp(`(^|[^\\p{L}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`, "iu").test(s));
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

export function uiLocaleProblems(code, dict, enDict) {
  const problems = [];
  const enKeys = Object.keys(enDict).sort();
  const keys = Object.keys(dict || {}).sort();

  for (const k of enKeys) {
    if (!Object.hasOwn(dict, k)) problems.push(`ui.${k}: missing`);
  }
  for (const k of keys) {
    if (!Object.hasOwn(enDict, k)) problems.push(`ui.${k}: extra key not in en`);
  }

  let sameAsEn = 0;
  for (const k of enKeys) {
    const val = dict[k];
    if (typeof val !== "string" || !val.trim()) {
      problems.push(`ui.${k}: empty`);
      continue;
    }
    if (JSON.stringify(extractVars(val)) !== JSON.stringify(extractVars(enDict[k]))) {
      problems.push(`ui.${k}: placeholder mismatch (got ${extractVars(val).join(",")}, want ${extractVars(enDict[k]).join(",")})`);
    }
    if (val === enDict[k]) sameAsEn++;
  }
  if (code !== "en" && sameAsEn / enKeys.length > 0.22) {
    problems.push(`ui: ${sameAsEn}/${enKeys.length} strings identical to English (>22%)`);
  }
  return problems;
}

export function storeLocaleProblems(code, storeMeta, listing, terms, whatsNew, enWhatsNew) {
  const problems = [];
  const bcp47 = code.replace(/_/g, "-");
  const lower = (s) => {
    try {
      return String(s || "").toLocaleLowerCase(bcp47);
    } catch {
      return String(s || "").toLowerCase();
    }
  };

  for (const f of STORE_LOCALE_FIELDS) {
    if (typeof storeMeta?.[f] !== "string" || !storeMeta[f].trim()) {
      problems.push(`store.${f}: missing or empty`);
    }
  }
  if (!storeMeta?.appName?.includes("ShellZero")) {
    problems.push("store.appName: must include ShellZero");
  }
  if (charLen(storeMeta?.appName) > 45) {
    problems.push(`store.appName: ${charLen(storeMeta.appName)} chars > 45 (Edge limit)`);
  }
  if (charLen(storeMeta?.appShortName) > 12) {
    problems.push(`store.appShortName: ${charLen(storeMeta.appShortName)} chars > 12`);
  }
  if (charLen(storeMeta?.appDescription) < 20 || charLen(storeMeta?.appDescription) > 132) {
    problems.push(`store.appDescription: ${charLen(storeMeta?.appDescription)} chars (must be 20..132)`);
  }

  const listLen = charLen(listing);
  if (listLen < 250 || listLen > 10000) {
    problems.push(`listing: ${listLen} chars (must be 250..10000)`);
  }

  // Zero browser names and zero rival names everywhere
  const textChecks = [
    ["store.appName", storeMeta?.appName],
    ["store.appDescription", storeMeta?.appDescription],
    ["store.actionTitle", storeMeta?.actionTitle],
    ["store.cmdToggle", storeMeta?.cmdToggle],
    ["store.cmdFloat", storeMeta?.cmdFloat],
    ["store.ctxBubble", storeMeta?.ctxBubble],
    ["store.ctxFloat", storeMeta?.ctxFloat],
    ["store.ctxTab", storeMeta?.ctxTab],
    ["listing", listing],
    ["whatsNew.notes", whatsNew?.notes],
  ];
  for (const [where, txt] of textChecks) {
    for (const b of browsersNamed(txt)) problems.push(`${where}: names browser "${b}" (Edge policy 1.1.2)`);
    for (const r of rivalsNamed(txt)) problems.push(`${where}: names rival "${r}" (keyword spam risk)`);
  }

  // Brand repetition cap (Chrome Web Store spam cap <= 5)
  const brandCount = [...String(listing || "").matchAll(/ShellZero/g)].length;
  if (brandCount < 1 || brandCount > 5) {
    problems.push(`listing: ShellZero appears ${brandCount} times (must be 1..5)`);
  }
  if (!/Keyrook/.test(listing || "")) {
    problems.push("listing: must mention Keyrook");
  }

  // Primary SEO keyword phrase from appName ("<phrase> - ShellZero")
  const phrase = lower((storeMeta?.appName || "").replace(/\s*[-–—]\s*ShellZero$/, "").trim());
  if (!phrase || phrase === lower(storeMeta?.appName)) {
    problems.push('store.appName: must follow "<localized keyword> - ShellZero" format');
  } else {
    if (!lower(storeMeta?.appDescription).includes(phrase)) {
      problems.push(`store.appDescription: must contain name phrase "${phrase}"`);
    }
    const opening = [...String(listing || "")].slice(0, 300).join("");
    if (!lower(opening).includes(phrase)) {
      problems.push(`listing: must contain name phrase "${phrase}" in first 300 chars`);
    }
    const phraseCount = countOccurrences(lower(listing), phrase);
    if (phraseCount > 5) {
      problems.push(`listing: name phrase "${phrase}" appears ${phraseCount} times (>5 spam risk)`);
    }
  }

  // Edge search terms & screenshot captions
  const searchTerms = terms?.searchTerms;
  const captions = terms?.captions;
  if (!Array.isArray(searchTerms) || searchTerms.length < 1 || searchTerms.length > 7) {
    problems.push(`terms.searchTerms: must have 1..7 entries`);
  } else {
    let totalWords = 0;
    const seen = new Set();
    for (const term of searchTerms) {
      if (typeof term !== "string" || !term.trim()) {
        problems.push("terms.searchTerms: empty term");
        continue;
      }
      if (charLen(term) > 30) {
        problems.push(`terms.searchTerms: "${term}" is ${charLen(term)} chars (>30)`);
      }
      for (const b of browsersNamed(term)) problems.push(`terms.searchTerms: "${term}" names browser "${b}"`);
      for (const r of rivalsNamed(term)) problems.push(`terms.searchTerms: "${term}" names rival "${r}"`);
      const lt = lower(term.trim());
      if (seen.has(lt)) problems.push(`terms.searchTerms: duplicate "${term}"`);
      seen.add(lt);
      totalWords += term.trim().split(/[\s-]+/).filter(Boolean).length;

      const tCount = countOccurrences(lower(listing), lt);
      if (tCount > 5) {
        problems.push(`listing: searchTerm "${term}" appears ${tCount} times (>5 spam risk)`);
      }
    }
    if (totalWords > 21) {
      problems.push(`terms.searchTerms: ${totalWords} words total (>21 Edge limit)`);
    }
  }

  if (!Array.isArray(captions) || captions.length !== 5) {
    problems.push("terms.captions: must have exactly 5 screenshot captions");
  } else {
    for (const cap of captions) {
      if (typeof cap !== "string" || charLen(cap.trim()) < 1 || charLen(cap) > 60) {
        problems.push(`terms.captions: "${cap}" length ${charLen(cap)} (must be 1..60)`);
      }
      for (const b of browsersNamed(cap)) problems.push(`terms.captions: "${cap}" names browser "${b}"`);
      for (const r of rivalsNamed(cap)) problems.push(`terms.captions: "${cap}" names rival "${r}"`);
    }
  }

  // What's new release notes (<= 500 chars)
  if (!whatsNew || whatsNew.release !== enWhatsNew.release) {
    problems.push(`whatsNew.release: mismatch (got ${whatsNew?.release}, want ${enWhatsNew.release})`);
  }
  if (typeof whatsNew?.notes !== "string" || !whatsNew.notes.trim() || charLen(whatsNew.notes) > 500) {
    problems.push(`whatsNew.notes: length ${charLen(whatsNew?.notes)} (must be 1..500)`);
  }
  if (!String(whatsNew?.notes || "").includes("ShellZero")) {
    problems.push("whatsNew.notes: must mention ShellZero");
  }
  if (!String(whatsNew?.notes || "").includes("Keyrook")) {
    problems.push("whatsNew.notes: must mention Keyrook");
  }
  if (code !== "en" && !STORE_EN_COPIES.includes(code) && whatsNew?.notes === enWhatsNew.notes) {
    problems.push("whatsNew.notes: identical to English");
  }

  // Prevent accidental untranslated English listing copy
  if (code !== "en" && !STORE_EN_COPIES.includes(code)) {
    if (listing && listing.includes("ShellZero is a fast, lightweight, open-source")) {
      problems.push("listing: appears untranslated English");
    }
  }

  return problems;
}
