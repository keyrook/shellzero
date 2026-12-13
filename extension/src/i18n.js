/**
 * ShellZero Multilingual UI Engine (52 Languages + 3 RTL Locales: ar, fa, he)
 *
 * Zero-dependency lazy-loaded i18n with instant live switching across Side Panel,
 * Full Tab, Picture-in-Picture, Floating Bubble, and Toolbar Context Menus.
 * English is bundled synchronously as instant fallback; the other 51 locales are
 * loaded on demand from `./locales/<code>.js` (~8 KB each) with in-memory caching.
 *
 * Terminal grids, commands, and paths stay strictly LTR even in RTL UI locales
 * (Arabic, Persian, Hebrew), following @keyrook/brand.
 */

import enDict from "./locales/en.js";

export const LOCALE_LIST = [
  { code: "en", label: "English" },
  { code: "vi", label: "Tiếng Việt" },
  { code: "es", label: "Español (España)" },
  { code: "es_419", label: "Español (Latinoamérica)" },
  { code: "pt_BR", label: "Português (Brasil)" },
  { code: "pt_PT", label: "Português (Portugal)" },
  { code: "de", label: "Deutsch" },
  { code: "fr", label: "Français" },
  { code: "it", label: "Italiano" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "zh_CN", label: "简体中文" },
  { code: "zh_TW", label: "繁體中文" },
  { code: "ru", label: "Русский" },
  { code: "id", label: "Bahasa Indonesia" },
  { code: "ar", label: "العربية" },
  { code: "fa", label: "فارسی" },
  { code: "he", label: "עברית" },
  { code: "hi", label: "हिन्दी" },
  { code: "bn", label: "বাংলা" },
  { code: "ta", label: "தமிழ்" },
  { code: "te", label: "తెలుగు" },
  { code: "mr", label: "मराठी" },
  { code: "gu", label: "ગુજરાતી" },
  { code: "kn", label: "ಕನ್ನಡ" },
  { code: "ml", label: "മലയാളം" },
  { code: "th", label: "ไทย" },
  { code: "tr", label: "Türkçe" },
  { code: "uk", label: "Українська" },
  { code: "pl", label: "Polski" },
  { code: "nl", label: "Nederlands" },
  { code: "sv", label: "Svenska" },
  { code: "no", label: "Norsk bokmål" },
  { code: "da", label: "Dansk" },
  { code: "fi", label: "Suomi" },
  { code: "cs", label: "Čeština" },
  { code: "sk", label: "Slovenčina" },
  { code: "hu", label: "Magyar" },
  { code: "ro", label: "Română" },
  { code: "bg", label: "Български" },
  { code: "el", label: "Ελληνικά" },
  { code: "hr", label: "Hrvatski" },
  { code: "sr", label: "Српски" },
  { code: "sl", label: "Slovenščina" },
  { code: "et", label: "Eesti" },
  { code: "lt", label: "Lietuvių" },
  { code: "lv", label: "Latviešu" },
  { code: "ca", label: "Català" },
  { code: "ms", label: "Bahasa Melayu" },
  { code: "fil", label: "Filipino" },
  { code: "sw", label: "Kiswahili" },
  { code: "am", label: "አማርኛ" },
];

export const SUPPORTED_LOCALES = [{ code: "auto", label: "Auto (Browser)" }, ...LOCALE_LIST];
export const LOCALE_CODES = new Set(LOCALE_LIST.map((l) => l.code));
export const RTL_LOCALES = new Set(["ar", "fa", "he"]);

const LATIN_AMERICAN_REGIONS = new Set([
  "419", "ar", "bo", "cl", "co", "cr", "cu", "do", "ec", "gt",
  "hn", "mx", "ni", "pa", "pe", "pr", "py", "sv", "us", "uy", "ve",
]);

const LOADED_DICTS = new Map([["en", enDict]]);

// Explicit static import table so extension linters (Mozilla AMO) verify every
// lazy-loaded locale specifier statically with zero dynamic path interpolation.
const LOCALE_LOADERS = {
  vi: () => import("./locales/vi.js"),
  es: () => import("./locales/es.js"),
  es_419: () => import("./locales/es_419.js"),
  pt_BR: () => import("./locales/pt_BR.js"),
  pt_PT: () => import("./locales/pt_PT.js"),
  de: () => import("./locales/de.js"),
  fr: () => import("./locales/fr.js"),
  it: () => import("./locales/it.js"),
  ja: () => import("./locales/ja.js"),
  ko: () => import("./locales/ko.js"),
  zh_CN: () => import("./locales/zh_CN.js"),
  zh_TW: () => import("./locales/zh_TW.js"),
  ru: () => import("./locales/ru.js"),
  id: () => import("./locales/id.js"),
  ar: () => import("./locales/ar.js"),
  fa: () => import("./locales/fa.js"),
  he: () => import("./locales/he.js"),
  hi: () => import("./locales/hi.js"),
  bn: () => import("./locales/bn.js"),
  ta: () => import("./locales/ta.js"),
  te: () => import("./locales/te.js"),
  mr: () => import("./locales/mr.js"),
  gu: () => import("./locales/gu.js"),
  kn: () => import("./locales/kn.js"),
  ml: () => import("./locales/ml.js"),
  th: () => import("./locales/th.js"),
  tr: () => import("./locales/tr.js"),
  uk: () => import("./locales/uk.js"),
  pl: () => import("./locales/pl.js"),
  nl: () => import("./locales/nl.js"),
  sv: () => import("./locales/sv.js"),
  no: () => import("./locales/no.js"),
  da: () => import("./locales/da.js"),
  fi: () => import("./locales/fi.js"),
  cs: () => import("./locales/cs.js"),
  sk: () => import("./locales/sk.js"),
  hu: () => import("./locales/hu.js"),
  ro: () => import("./locales/ro.js"),
  bg: () => import("./locales/bg.js"),
  el: () => import("./locales/el.js"),
  hr: () => import("./locales/hr.js"),
  sr: () => import("./locales/sr.js"),
  sl: () => import("./locales/sl.js"),
  et: () => import("./locales/et.js"),
  lt: () => import("./locales/lt.js"),
  lv: () => import("./locales/lv.js"),
  ca: () => import("./locales/ca.js"),
  ms: () => import("./locales/ms.js"),
  fil: () => import("./locales/fil.js"),
  sw: () => import("./locales/sw.js"),
  am: () => import("./locales/am.js"),
};

let currentLocale = "en";

export function isSupportedLocale(code) {
  return typeof code === "string" && LOCALE_CODES.has(code);
}

export function isRTL(locale = currentLocale) {
  return RTL_LOCALES.has(locale);
}

export function resolveLocale(pref = "auto", browserLang = "") {
  if (typeof pref === "string" && pref !== "auto") {
    const normalizedPref = pref.replace(/-/g, "_");
    if (LOCALE_CODES.has(normalizedPref)) return normalizedPref;
  }

  let raw = browserLang;
  if (!raw) {
    try {
      const api = globalThis.chrome || globalThis.browser;
      raw = api?.i18n?.getUILanguage?.() || globalThis.navigator?.language || "en";
    } catch {
      raw = "en";
    }
  }

  const parts = String(raw || "en").toLowerCase().replace(/_/g, "-").split("-").filter(Boolean);
  const [base = "en", ...rest] = parts;
  const exactUnderscore = parts.join("_");
  for (const code of LOCALE_CODES) {
    if (code.toLowerCase() === exactUnderscore) return code;
  }

  const region = rest.find((p) => /^([a-z]{2}|\d{3})$/.test(p));
  if (base === "es") return region && LATIN_AMERICAN_REGIONS.has(region) ? "es_419" : "es";
  if (base === "zh") {
    if (region === "tw" || region === "hk" || region === "mo" || rest.includes("hant")) return "zh_TW";
    return "zh_CN";
  }
  if (base === "pt") return region && region !== "br" ? "pt_PT" : "pt_BR";
  if (base === "nb" || base === "nn") return "no";
  if (base === "iw") return "he";
  if (base === "in") return "id";
  if (base === "tl") return "fil";
  if (LOCALE_CODES.has(base)) return base;
  return "en";
}

export async function loadLocale(pref = "auto", browserLang = "") {
  const loc = resolveLocale(pref, browserLang);
  if (!LOADED_DICTS.has(loc) && Object.prototype.hasOwnProperty.call(LOCALE_LOADERS, loc)) {
    try {
      const mod = await LOCALE_LOADERS[loc]();
      if (mod?.default && typeof mod.default === "object") {
        LOADED_DICTS.set(loc, mod.default);
      }
    } catch {
      // Fall back cleanly to English if a locale module cannot be loaded.
    }
  }
  currentLocale = LOADED_DICTS.has(loc) ? loc : "en";
  return currentLocale;
}

export function setLocale(pref = "auto", browserLang = "") {
  const loc = resolveLocale(pref, browserLang);
  currentLocale = LOADED_DICTS.has(loc) ? loc : "en";
  return currentLocale;
}

export function getLocale() {
  return currentLocale;
}

export function getLoadedDictionary(locale = currentLocale) {
  return LOADED_DICTS.get(locale) || enDict;
}

export function t(key, vars = null, locale = currentLocale) {
  const dict = LOADED_DICTS.get(locale) || enDict;
  let out = dict[key] ?? enDict[key] ?? key;
  if (vars && typeof vars === "object") {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
}

export function applyI18nToDocument(doc, locale = currentLocale) {
  if (!doc?.documentElement) return;
  const loc = LOADED_DICTS.has(locale) ? locale : "en";
  doc.documentElement.lang = loc.replace(/_/g, "-");
  doc.documentElement.dir = isRTL(loc) ? "rtl" : "ltr";

  for (const el of doc.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(key, null, loc);
  }
  for (const el of doc.querySelectorAll("[data-i18n-placeholder]")) {
    const key = el.getAttribute("data-i18n-placeholder");
    if (key) el.setAttribute("placeholder", t(key, null, loc));
  }
  for (const el of doc.querySelectorAll("[data-i18n-title]")) {
    const key = el.getAttribute("data-i18n-title");
    if (key) el.setAttribute("title", t(key, null, loc));
  }
  for (const el of doc.querySelectorAll("[data-i18n-aria]")) {
    const key = el.getAttribute("data-i18n-aria");
    if (key) el.setAttribute("aria-label", t(key, null, loc));
  }
}
