/**
 * ShellZero In-Page Floating Circular Bubble (Chat-Orb Style)
 *
 * Mounts inside a closed Shadow DOM so webpage CSS/JS cannot interfere with or
 * inspect the extension iframe or its per-session security nonce.
 *
 * - Collapsed: 48x48 circular orb with ">_" mark, live output activity pulse,
 *   pointer-capture drag, and magnetic left/right edge snap.
 * - Expanded: Borderless floating terminal card (zero Chrome titlebar) with
 *   60fps topbar drag, corner resize, and instant collapse back into the orb.
 * - Lazy iframe mount: zero RAM/WASM overhead on tabs until opened; live
 *   zsh/ssh sessions persist across tabs via background.js Shared Session Hub.
 */
(() => {
  if (globalThis.__shellzeroBubbleInit) return;
  globalThis.__shellzeroBubbleInit = true;

  const api = globalThis.chrome || globalThis.browser;
  if (!api?.runtime?.id) return;

  const EXT_ORIGIN = new URL(api.runtime.getURL("")).origin;
  const EDGE_GAP = 20;
  const PANEL_MARGIN = 8;
  const MIN_W = 260;
  const MIN_H = 160;
  const MAX_STORED_W = 3840;
  const MAX_STORED_H = 2160;

  const THEME_CHROME = {
    "keyrook-night": { scheme: "dark", bg: "#161513", surface: "#2a2723", border: "#3d3933", fg: "#faf7f0", accent: "#6b94e6" },
    "keyrook-paper": { scheme: "light", bg: "#faf7f0", surface: "#ffffff", border: "#e5dfd3", fg: "#1e1c19", accent: "#2a54af" },
    dark: { scheme: "dark", bg: "#0e1116", surface: "#1b212a", border: "#2a323d", fg: "#e6edf3", accent: "#58d1eb" },
    tokyo: { scheme: "dark", bg: "#1a1b26", surface: "#24283b", border: "#323850", fg: "#c0caf5", accent: "#7aa2f7" },
    catppuccin: { scheme: "dark", bg: "#1e1e2e", surface: "#28283c", border: "#3b3c54", fg: "#cdd6f4", accent: "#cba6f7" },
    dracula: { scheme: "dark", bg: "#282a36", surface: "#313444", border: "#44475a", fg: "#f8f8f2", accent: "#bd93f9" },
    nord: { scheme: "dark", bg: "#2e3440", surface: "#3b4252", border: "#4c566a", fg: "#eceff4", accent: "#88c0d0" },
    gruvbox: { scheme: "dark", bg: "#1d2021", surface: "#282828", border: "#3c3836", fg: "#ebdbb2", accent: "#fabd2f" },
    solarized: { scheme: "dark", bg: "#002b36", surface: "#073642", border: "#154b59", fg: "#93a1a1", accent: "#2aa198" },
    light: { scheme: "light", bg: "#f8f9fb", surface: "#ffffff", border: "#d0d7de", fg: "#1a1f29", accent: "#0b6bcb" },
  };

  // BEGIN BUBBLE_I18N (auto-synced by scripts/sync-locales.mjs)
  const BUBBLE_I18N = {
    "en": {"orb":"ShellZero — Click to open · Drag to move","hide":"Hide floating bubble","resize":"Drag to resize"},
    "vi": {"orb":"ShellZero — Bấm để mở · Kéo để di chuyển","hide":"Ẩn bong bóng nổi","resize":"Kéo để chỉnh kích thước"},
    "es": {"orb":"ShellZero — Clic para abrir · Arrastra para mover","hide":"Ocultar burbuja flotante","resize":"Arrastra para redimensionar"},
    "es_419": {"orb":"ShellZero — Clic para abrir · Arrastra para mover","hide":"Ocultar burbuja flotante","resize":"Arrastra para cambiar de tamaño"},
    "pt_BR": {"orb":"ShellZero — Clique para abrir · Arraste para mover","hide":"Ocultar bolha flutuante","resize":"Arraste para redimensionar"},
    "pt_PT": {"orb":"ShellZero — Clique para abrir · Arraste para mover","hide":"Ocultar bolha flutuante","resize":"Arraste para redimensionar"},
    "de": {"orb":"ShellZero — Klicken zum Öffnen · Ziehen zum Bewegen","hide":"Blase ausblenden","resize":"Ziehen zum Skalieren"},
    "fr": {"orb":"ShellZero — Cliquer pour ouvrir · Glisser pour déplacer","hide":"Masquer la bulle flottante","resize":"Glisser pour redimensionner"},
    "it": {"orb":"ShellZero — Clicca per aprire · Trascina per spostare","hide":"Nascondi bolla flottante","resize":"Trascina per ridimensionare"},
    "ja": {"orb":"ShellZero — クリックで開く · ドラッグで移動","hide":"フローティングバブルを隠す","resize":"ドラッグしてリサイズ"},
    "ko": {"orb":"ShellZero — 클릭하여 열기 · 드래그하여 이동","hide":"플로팅 버블 숨기기","resize":"드래그하여 크기 조절"},
    "zh_CN": {"orb":"ShellZero — 点击打开 · 拖动移动","hide":"隐藏悬浮球","resize":"拖动调整大小"},
    "zh_TW": {"orb":"ShellZero — 點擊開啟 · 拖曳移動","hide":"隱藏懸浮球","resize":"拖曳調整大小"},
    "ru": {"orb":"ShellZero — Клик для открытия · Перетащите для перемещения","hide":"Скрыть кружок","resize":"Потяните для изменения размера"},
    "id": {"orb":"ShellZero — Klik untuk membuka · Seret untuk memindah","hide":"Sembunyikan gelembung","resize":"Seret untuk ubah ukuran"},
    "ar": {"orb":"ShellZero — انقر للفتح · اسحب للتحريك","hide":"إخفاء الفقاعة العائمة","resize":"اسحب لتغيير الحجم"},
    "fa": {"orb":"ShellZero — کلیک برای باز کردن · کشیدن برای جابه‌جایی","hide":"پنهان کردن حباب شناور","resize":"برای تغییر اندازه بکشید"},
    "he": {"orb":"ShellZero — לחיצה לפתיחה · גרירה להזזה","hide":"הסתרת הבועה הצפה","resize":"גררו לשינוי גודל"},
    "hi": {"orb":"ShellZero — खोलने के लिए क्लिक · ले जाने के लिए खींचें","hide":"फ्लोटिंग बबल छिपाएं","resize":"आकार बदलने के लिए खींचें"},
    "bn": {"orb":"ShellZero — খুলতে ক্লিক করুন · সরাতে টানুন","hide":"ভাসমান বাবল লুকান","resize":"আকার বদলাতে টানুন"},
    "ta": {"orb":"ShellZero — திறக்க கிளிக் · நகர்த்த இழுக்கவும்","hide":"மிதக்கும் குமிழியை மறை","resize":"அளவு மாற்ற இழுக்கவும்"},
    "te": {"orb":"ShellZero — తెరవడానికి క్లిక్ · జరపడానికి డ్రాగ్ చేయండి","hide":"ఫ్లోటింగ్ బబుల్ దాచండి","resize":"పరిమాణం మార్చడానికి డ్రాగ్ చేయండి"},
    "mr": {"orb":"ShellZero — उघडण्यासाठी क्लिक · हलवण्यासाठी ड्रॅग करा","hide":"फ्लोटिंग बबल लपवा","resize":"आकार बदलण्यासाठी ड्रॅग करा"},
    "gu": {"orb":"ShellZero — ખોલવા ક્લિક · ખસેડવા ડ્રેગ કરો","hide":"ફ્લોટિંગ બબલ છુપાવો","resize":"કદ બદલવા ડ્રેગ કરો"},
    "kn": {"orb":"ShellZero — ತೆರೆಯಲು ಕ್ಲಿಕ್ · ಸರಿಸಲು ಎಳೆಯಿರಿ","hide":"ಫ್ಲೋಟಿಂಗ್ ಬಬಲ್ ಮರೆಮಾಡಿ","resize":"ಗಾತ್ರ ಬದಲಿಸಲು ಎಳೆಯಿರಿ"},
    "ml": {"orb":"ShellZero — തുറക്കാൻ ക്ലിക്ക് · നീക്കാൻ വലിക്കുക","hide":"ഫ്ലോട്ടിംഗ് ബബിൾ മറയ്ക്കുക","resize":"വലുപ്പം മാറ്റാൻ വലിക്കുക"},
    "th": {"orb":"ShellZero — คลิกเพื่อเปิด · ลากเพื่อย้าย","hide":"ซ่อนปุ่มลอย","resize":"ลากเพื่อปรับขนาด"},
    "tr": {"orb":"ShellZero — Açmak için tıklayın · Taşımak için sürükleyin","hide":"Kayan baloncuğu gizle","resize":"Boyutlandırmak için sürükleyin"},
    "uk": {"orb":"ShellZero — Клік для відкриття · Перетягніть для переміщення","hide":"Приховати плаваючу бульбашку","resize":"Потягніть для зміни розміру"},
    "pl": {"orb":"ShellZero — Kliknij, aby otworzyć · Przeciągnij, aby przenieść","hide":"Ukryj pływającą bańkę","resize":"Przeciągnij, aby zmienić rozmiar"},
    "nl": {"orb":"ShellZero — Klik om te openen · Sleep om te verplaatsen","hide":"Zwevende bubbel verbergen","resize":"Sleep om formaat te wijzigen"},
    "sv": {"orb":"ShellZero — Klicka för att öppna · Dra för att flytta","hide":"Dölj svävande bubbla","resize":"Dra för att ändra storlek"},
    "no": {"orb":"ShellZero — Klikk for å åpne · Dra for å flytte","hide":"Skjul flytende boble","resize":"Dra for å endre størrelse"},
    "da": {"orb":"ShellZero — Klik for at åbne · Træk for at flytte","hide":"Skjul svævende boble","resize":"Træk for at ændre størrelse"},
    "fi": {"orb":"ShellZero — Avaa napsauttamalla · Siirrä vetämällä","hide":"Piilota kelluva kupla","resize":"Muuta kokoa vetämällä"},
    "cs": {"orb":"ShellZero — Kliknutím otevřete · Tažením přesunete","hide":"Skrýt plovoucí bublinu","resize":"Tažením změníte velikost"},
    "sk": {"orb":"ShellZero — Kliknutím otvoríte · Potiahnutím presuniete","hide":"Skryť plávajúcu bublinu","resize":"Potiahnutím zmeníte veľkosť"},
    "hu": {"orb":"ShellZero — Kattintás: megnyitás · Húzás: mozgatás","hide":"Lebegő buborék elrejtése","resize":"Húzza az átméretezéshez"},
    "ro": {"orb":"ShellZero — Clic pentru deschidere · Trageți pentru mutare","hide":"Ascunde bula plutitoare","resize":"Trageți pentru redimensionare"},
    "bg": {"orb":"ShellZero — Клик за отваряне · Плъзгане за преместване","hide":"Скрий плаващия балон","resize":"Плъзнете за оразмеряване"},
    "el": {"orb":"ShellZero — Κλικ για άνοιγμα · Σύρετε για μετακίνηση","hide":"Απόκρυψη αιωρούμενης φυσαλίδας","resize":"Σύρετε για αλλαγή μεγέθους"},
    "hr": {"orb":"ShellZero — Klik za otvaranje · Povucite za pomicanje","hide":"Sakrij plutajući oblačić","resize":"Povucite za promjenu veličine"},
    "sr": {"orb":"ShellZero — Кликните за отварање · Превуците за померање","hide":"Сакриј плутајући балон","resize":"Повуците за промену величине"},
    "sl": {"orb":"ShellZero — Kliknite za odprtje · Povlecite za premik","hide":"Skrij lebdeči mehurček","resize":"Povlecite za spremembo velikosti"},
    "et": {"orb":"ShellZero — Klõpsa avamiseks · Lohista liigutamiseks","hide":"Peida hõljuv mull","resize":"Lohista suuruse muutmiseks"},
    "lt": {"orb":"ShellZero — Spustelėkite atidarymui · Vilkite perkėlimui","hide":"Slėpti plaukiojantį burbulą","resize":"Vilkite dydžiui pakeisti"},
    "lv": {"orb":"ShellZero — Noklikšķiniet, lai atvērtu · Velciet, lai pārvietotu","hide":"Paslēpt peldošo burbuli","resize":"Velciet, lai mainītu izmēru"},
    "ca": {"orb":"ShellZero — Clic per obrir · Arrossega per moure","hide":"Amaga la bombolla flotant","resize":"Arrossega per redimensionar"},
    "ms": {"orb":"ShellZero — Klik untuk buka · Seret untuk alih","hide":"Sembunyikan buih terapung","resize":"Seret untuk ubah saiz"},
    "fil": {"orb":"ShellZero — I-click para buksan · I-drag para ilipat","hide":"Itago ang lumulutang na bula","resize":"I-drag upang baguhin ang laki"},
    "sw": {"orb":"ShellZero — Bofya kufungua · Buruta kusogeza","hide":"Ficha kiputo kinachoelea","resize":"Buruta kubadili ukubwa"},
    "am": {"orb":"ShellZero — ለመክፈት ጠቅ · ለማንቀሳቀስ ጎትት","hide":"ተንሳፋፊ አረፋን ደብቅ","resize":"መጠን ለመቀየር ይጎትቱ"},
  };
  // END BUBBLE_I18N

  const LATAM_REGIONS = new Set(["419", "ar", "bo", "cl", "co", "cr", "cu", "do", "ec", "gt", "hn", "mx", "ni", "pa", "pe", "pr", "py", "sv", "us", "uy", "ve"]);

  function resolveBubbleLocale(pref) {
    if (typeof pref === "string" && pref !== "auto") {
      const normPref = pref.replace(/-/g, "_");
      if (BUBBLE_I18N[normPref]) return normPref;
    }
    let raw = "en";
    try {
      raw = api?.i18n?.getUILanguage?.() || navigator.language || "en";
    } catch {}
    const parts = String(raw || "en").toLowerCase().replace(/_/g, "-").split("-").filter(Boolean);
    const [base = "en", ...rest] = parts;
    const exact = Object.keys(BUBBLE_I18N).find((k) => k.toLowerCase() === parts.join("_"));
    if (exact) return exact;
    const region = rest.find((p) => /^([a-z]{2}|\d{3})$/.test(p));
    if (base === "es") return region && LATAM_REGIONS.has(region) ? "es_419" : "es";
    if (base === "zh") return region === "tw" || region === "hk" || region === "mo" || rest.includes("hant") ? "zh_TW" : "zh_CN";
    if (base === "pt") return region && region !== "br" ? "pt_PT" : "pt_BR";
    if (base === "nb" || base === "nn") return "no";
    if (base === "iw") return "he";
    if (base === "in") return "id";
    if (base === "tl") return "fil";
    return BUBBLE_I18N[base] ? base : "en";
  }

  function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec((hex || "").trim());
    if (!m) return `rgba(88, 209, 235, ${alpha})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  let host = null;
  let shadow = null;
  let rootEl = null;
  let orbEl = null;
  let dotEl = null;
  let panelEl = null;
  let panelInnerEl = null;
  let sizeHudEl = null;
  let iframeEl = null;
  let dragShieldEl = null;

  let enabled = false;
  let isOpen = false;
  let nonce = "";

  let themeKey = "keyrook-night";
  let languagePref = "auto";
  let accentColor = "";
  let bubbleOpacity = 96;
  let bubbleBlur = 12;
  let orbSize = 54;
  let orbSide = "right"; // "left" | "right"
  let orbYRatio = 0.78;
  let panelW = 680;
  let panelH = 440;
  let panelX = null;
  let panelY = null;
  let preMaxBounds = null;

  // Active drag/resize state driven by iframe postMessage (screenX/screenY)
  let dragStart = null;
  let resizeStart = null;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function orbLeftForSide(side) {
    return side === "left" ? EDGE_GAP : Math.max(EDGE_GAP, window.innerWidth - orbSize - EDGE_GAP);
  }

  function orbTopForRatio(ratio) {
    const maxTop = Math.max(EDGE_GAP, window.innerHeight - orbSize - EDGE_GAP);
    return Math.round(clamp(ratio * window.innerHeight, EDGE_GAP, maxTop));
  }

  function applyBubbleI18n() {
    const dict = BUBBLE_I18N[resolveBubbleLocale(languagePref)] || BUBBLE_I18N.en;
    if (orbEl) {
      orbEl.title = dict.orb;
      const closeBtn = orbEl.querySelector(".sz-orb-close");
      if (closeBtn) closeBtn.title = dict.hide;
    }
    if (panelEl) {
      for (const h of panelEl.querySelectorAll(".sz-rz")) {
        h.title = dict.resize;
      }
    }
  }

  function applyAppearance() {
    if (!rootEl) return;
    const t = THEME_CHROME[themeKey] || THEME_CHROME.dark;
    const scheme = t.scheme || "dark";
    const accent = /^#[0-9a-f]{6}$/i.test(accentColor) ? accentColor : t.accent;
    const isGlass = bubbleOpacity < 100;
    const iconPx = Math.round(orbSize * 0.62);

    rootEl.style.setProperty("--sz-bg", t.bg);
    rootEl.style.setProperty("--sz-surface", t.surface);
    rootEl.style.setProperty("--sz-border", t.border);
    rootEl.style.setProperty("--sz-fg", t.fg);
    rootEl.style.setProperty("--sz-accent", accent);
    rootEl.style.setProperty("--sz-accent-ring", hexToRgba(accent, 0.54));
    rootEl.style.setProperty("--sz-accent-glow", hexToRgba(accent, 0.28));
    rootEl.style.setProperty("--sz-accent-pulse", hexToRgba(accent, 0.7));
    rootEl.style.setProperty("--sz-orb-size", `${orbSize}px`);
    rootEl.style.setProperty("--sz-orb-icon", `${iconPx}px`);
    rootEl.style.setProperty("--sz-blur", `${bubbleBlur}px`);

    // Match the iframe's used color-scheme to terminal.html so Chromium never
    // inserts an opaque white/dark canvas behind transparent glass on dark or light pages.
    if (panelEl) {
      panelEl.style.colorScheme = scheme;
    }
    if (panelInnerEl) {
      panelInnerEl.style.colorScheme = scheme;
      panelInnerEl.classList.toggle("sz-glass", isGlass);
      panelInnerEl.classList.toggle("sz-blur-on", isGlass && bubbleBlur > 0);
    }
    if (iframeEl) {
      iframeEl.style.colorScheme = scheme;
    }
  }

  function applyOrbPosition(animate = false) {
    if (!orbEl) return;
    orbEl.style.transition = animate
      ? "left 180ms cubic-bezier(0.2, 0.8, 0.2, 1), top 180ms cubic-bezier(0.2, 0.8, 0.2, 1), transform 140ms ease"
      : "transform 140ms ease";
    orbEl.style.left = `${orbLeftForSide(orbSide)}px`;
    orbEl.style.top = `${orbTopForRatio(orbYRatio)}px`;
  }

  function computeDefaultPanelPos(w, h) {
    const orbL = orbLeftForSide(orbSide);
    const orbT = orbTopForRatio(orbYRatio);
    let x = orbSide === "right" ? orbL + orbSize - w : orbL;
    let y = orbT + orbSize - h;
    if (y < PANEL_MARGIN) y = orbT;
    x = clamp(Math.round(x), PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerWidth - w - PANEL_MARGIN));
    y = clamp(Math.round(y), PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerHeight - h - PANEL_MARGIN));
    return { x, y };
  }

  function applyPanelBounds() {
    if (!panelEl) return;
    const maxW = Math.max(MIN_W, window.innerWidth - PANEL_MARGIN * 2);
    const maxH = Math.max(MIN_H, window.innerHeight - PANEL_MARGIN * 2);
    const w = clamp(Math.round(panelW), MIN_W, maxW);
    const h = clamp(Math.round(panelH), MIN_H, maxH);
    let x = panelX;
    let y = panelY;
    if (typeof x !== "number" || typeof y !== "number") {
      const d = computeDefaultPanelPos(w, h);
      x = d.x;
      y = d.y;
    } else {
      x = clamp(Math.round(x), PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerWidth - w - PANEL_MARGIN));
      y = clamp(Math.round(y), PANEL_MARGIN, Math.max(PANEL_MARGIN, window.innerHeight - h - PANEL_MARGIN));
    }
    panelEl.style.width = `${w}px`;
    panelEl.style.height = `${h}px`;
    panelEl.style.left = `${x}px`;
    panelEl.style.top = `${y}px`;
  }

  function showSizeHud(w, h) {
    if (!sizeHudEl) return;
    sizeHudEl.textContent = `${w} × ${h}`;
    sizeHudEl.classList.remove("sz-hidden");
  }

  function hideSizeHud() {
    sizeHudEl?.classList.add("sz-hidden");
  }

  function isExtAlive() {
    try {
      return Boolean(api?.runtime?.id);
    } catch {
      return false;
    }
  }

  function safeSendRuntime(msg) {
    if (!isExtAlive()) {
      enabled = false;
      unmountDOM();
      return;
    }
    try {
      const p = api.runtime.sendMessage(msg);
      p?.catch?.(() => {});
    } catch {
      enabled = false;
      unmountDOM();
    }
  }

  function saveLayout(patch) {
    if (!isExtAlive()) return;
    try {
      api.storage?.local?.set?.(patch)?.catch?.(() => {});
    } catch {}
  }

  async function loadLayout() {
    try {
      const saved = await api.storage?.local?.get?.([
        "language",
        "theme",
        "accentColor",
        "bubbleOpacity",
        "bubbleBlur",
        "bubbleOrbSize",
        "bubbleSide",
        "bubbleYRatio",
        "bubblePanelW",
        "bubblePanelH",
      ]);
      if (typeof saved?.language === "string") languagePref = saved.language;
      if (typeof saved?.theme === "string" && THEME_CHROME[saved.theme]) themeKey = saved.theme;
      if (typeof saved?.accentColor === "string") accentColor = saved.accentColor;
      if (typeof saved?.bubbleOpacity === "number") bubbleOpacity = clamp(Math.round(saved.bubbleOpacity), 25, 100);
      if (typeof saved?.bubbleBlur === "number") bubbleBlur = clamp(Math.round(saved.bubbleBlur), 0, 24);
      if ([46, 54, 62].includes(saved?.bubbleOrbSize)) orbSize = saved.bubbleOrbSize;
      if (saved?.bubbleSide === "left" || saved?.bubbleSide === "right") orbSide = saved.bubbleSide;
      if (typeof saved?.bubbleYRatio === "number") orbYRatio = clamp(saved.bubbleYRatio, 0.05, 0.92);
      if (typeof saved?.bubblePanelW === "number") panelW = clamp(saved.bubblePanelW, MIN_W, MAX_STORED_W);
      if (typeof saved?.bubblePanelH === "number") panelH = clamp(saved.bubblePanelH, MIN_H, MAX_STORED_H);
    } catch {}
  }

  function ensureIframeMounted() {
    if (iframeEl || !panelInnerEl || !nonce) return;
    const t = THEME_CHROME[themeKey] || THEME_CHROME.dark;
    iframeEl = document.createElement("iframe");
    iframeEl.className = "sz-frame";
    iframeEl.allow = "clipboard-read; clipboard-write";
    iframeEl.style.colorScheme = t.scheme || "dark";
    iframeEl.src = api.runtime.getURL(`terminal.html?view=bubble&nonce=${encodeURIComponent(nonce)}`);
    panelInnerEl.appendChild(iframeEl);
  }

  function setOpen(nextOpen) {
    if (!host) return;
    isOpen = Boolean(nextOpen);
    if (isOpen) {
      ensureIframeMounted();
      dotEl?.classList.remove("active-pulse");
      applyPanelBounds();
      orbEl.classList.add("sz-hidden");
      panelEl.classList.remove("sz-hidden");
      requestAnimationFrame(() => {
        panelEl?.classList.add("sz-open");
        try {
          iframeEl?.contentWindow?.postMessage({ type: "bubble_shown", nonce }, EXT_ORIGIN);
        } catch {}
      });
    } else {
      panelEl.classList.remove("sz-open");
      panelEl.classList.add("sz-hidden");
      orbEl.classList.remove("sz-hidden");
      applyOrbPosition(false);
    }
  }

  function mountDOM() {
    if (host) return;
    // Remove any orphaned orb left behind by a previous extension reload.
    for (const stale of document.querySelectorAll('[data-shellzero-bubble="1"]')) {
      stale.remove();
    }
    host = document.createElement("div");
    host.setAttribute("data-shellzero-bubble", "1");
    host.style.cssText =
      "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;";
    shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      * { box-sizing: border-box; }
      .sz-hidden { display: none !important; }

      .sz-root {
        --sz-bg: #0e1116;
        --sz-surface: #1b212a;
        --sz-border: #2a323d;
        --sz-fg: #e6edf3;
        --sz-accent: #58d1eb;
        --sz-accent-ring: rgba(88, 209, 235, 0.54);
        --sz-accent-glow: rgba(88, 209, 235, 0.28);
        --sz-accent-pulse: rgba(88, 209, 235, 0.7);
        --sz-orb-size: 54px;
        --sz-orb-icon: 24px;
      }

      .sz-orb {
        position: fixed;
        width: var(--sz-orb-size);
        height: var(--sz-orb-size);
        border-radius: 50%;
        background: var(--sz-bg);
        border: 1.5px solid var(--sz-accent-ring);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(0, 0, 0, 0.35);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: grab;
        pointer-events: auto;
        user-select: none;
        touch-action: none;
      }
      .sz-orb:hover {
        transform: scale(1.07);
        border-color: var(--sz-accent);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.56), 0 0 14px var(--sz-accent-glow);
      }
      .sz-orb.dragging {
        cursor: grabbing;
        transform: scale(1.04);
      }
      .sz-orb svg {
        width: var(--sz-orb-icon);
        height: var(--sz-orb-icon);
        pointer-events: none;
      }

      .sz-dot {
        position: absolute;
        right: 3px;
        bottom: 3px;
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: #3fb950;
        border: 2px solid var(--sz-bg);
        pointer-events: none;
      }
      .sz-dot.active-pulse {
        background: var(--sz-accent);
        animation: sz-ring 1.3s infinite;
      }
      @keyframes sz-ring {
        0% { box-shadow: 0 0 0 0 var(--sz-accent-pulse); }
        70% { box-shadow: 0 0 0 7px rgba(0, 0, 0, 0); }
        100% { box-shadow: 0 0 0 0 rgba(0, 0, 0, 0); }
      }

      .sz-orb-close {
        position: absolute;
        top: -6px;
        right: -6px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        border: 1px solid var(--sz-border);
        background: var(--sz-surface);
        color: var(--sz-fg);
        font-size: 14px;
        line-height: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0;
        transform: scale(0.85);
        transition: opacity 120ms ease, transform 120ms ease, color 120ms ease, border-color 120ms ease;
        padding: 0;
      }
      .sz-orb:hover .sz-orb-close {
        opacity: 1;
        transform: scale(1);
      }
      .sz-orb-close:hover {
        color: #f85149;
        border-color: #f85149;
      }

      .sz-panel {
        position: fixed;
        overflow: visible;
        overscroll-behavior: contain;
        background: transparent;
        pointer-events: auto;
        opacity: 0;
        transform: scale(0.95);
        transition: opacity 130ms ease, transform 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      .sz-panel.sz-open {
        opacity: 1;
        transform: none;
      }
      .sz-panel.sz-resizing {
        transition: none;
      }
      .sz-panel-inner {
        position: relative;
        width: 100%;
        height: 100%;
        border-radius: 12px;
        overflow: hidden;
        overscroll-behavior: contain;
        background: var(--sz-bg);
        border: 1px solid var(--sz-border);
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.04);
      }
      .sz-panel-inner.sz-glass {
        background: transparent;
      }
      .sz-panel-inner.sz-glass.sz-blur-on {
        backdrop-filter: blur(var(--sz-blur, 12px)) saturate(135%);
        -webkit-backdrop-filter: blur(var(--sz-blur, 12px)) saturate(135%);
      }
      .sz-frame {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: var(--sz-bg);
      }
      .sz-panel-inner.sz-glass .sz-frame {
        background: transparent;
      }

      /* 8-direction native-style edge & corner resize handles */
      .sz-rz {
        position: absolute;
        z-index: 4;
        touch-action: none;
        user-select: none;
      }
      .sz-rz-n, .sz-rz-s { left: 12px; right: 12px; height: 10px; cursor: ns-resize; }
      .sz-rz-n { top: -6px; }
      .sz-rz-s { bottom: -6px; }
      .sz-rz-e, .sz-rz-w { top: 12px; bottom: 12px; width: 10px; cursor: ew-resize; }
      .sz-rz-e { right: -6px; }
      .sz-rz-w { left: -6px; }

      .sz-rz-n::after, .sz-rz-s::after, .sz-rz-e::after, .sz-rz-w::after {
        content: "";
        position: absolute;
        background: var(--sz-accent);
        border-radius: 999px;
        opacity: 0;
        transition: opacity 120ms ease;
      }
      .sz-rz-n::after { left: 12px; right: 12px; top: 5px; height: 2px; }
      .sz-rz-s::after { left: 12px; right: 12px; bottom: 5px; height: 2px; }
      .sz-rz-w::after { top: 12px; bottom: 12px; left: 5px; width: 2px; }
      .sz-rz-e::after { top: 12px; bottom: 12px; right: 5px; width: 2px; }
      .sz-rz:hover::after, .sz-rz.sz-rz-active::after { opacity: 0.85; }

      .sz-rz-nw, .sz-rz-ne, .sz-rz-sw, .sz-rz-se {
        width: 18px;
        height: 18px;
        z-index: 5;
      }
      .sz-rz-nw { top: -6px; left: -6px; cursor: nwse-resize; }
      .sz-rz-ne { top: -6px; right: -6px; cursor: nesw-resize; }
      .sz-rz-sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
      .sz-rz-se { bottom: -6px; right: -6px; cursor: nwse-resize; }

      .sz-rz-se::after {
        content: "";
        position: absolute;
        right: 9px;
        bottom: 9px;
        width: 9px;
        height: 9px;
        border-right: 2px solid var(--sz-fg);
        border-bottom: 2px solid var(--sz-fg);
        border-radius: 0 0 2px 0;
        opacity: 0.48;
        transition: opacity 120ms ease, border-color 120ms ease;
      }
      .sz-rz-se:hover::after, .sz-rz-se.sz-rz-active::after {
        border-color: var(--sz-accent);
        opacity: 1;
      }

      .sz-size-hud {
        position: absolute;
        left: 50%;
        bottom: 12px;
        transform: translateX(-50%);
        z-index: 6;
        padding: 3px 9px;
        border-radius: 999px;
        background: var(--sz-surface);
        border: 1px solid var(--sz-accent-ring);
        color: var(--sz-fg);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
        pointer-events: none;
        white-space: nowrap;
      }

      .sz-drag-shield {
        position: fixed;
        inset: 0;
        z-index: 10;
        pointer-events: auto;
        cursor: grabbing;
      }
    `;
    shadow.appendChild(style);

    orbEl = document.createElement("div");
    orbEl.className = "sz-orb";
    orbEl.title = "ShellZero — Click to open · Drag to move";
    orbEl.innerHTML = `
      <svg viewBox="0 0 100 100" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M22 17.5 C40.5 16.8 59.5 17.1 78 17.8 C83.8 18 87 21.4 86.7 27.2 C86.2 42.5 86.4 58 86.8 73 C87 78.8 83.8 82.2 78 82 C59.5 81.3 40.5 81.7 22 82.3 C16.2 82.5 13 79.1 13.3 73.2 C13.8 58 13.6 42.4 13.2 27.4 C13 21.5 16.2 17.7 22 17.5" stroke="#3465CE" stroke-width="8.8"/>
        <path d="M15.2 35.6 C38.4 35 61.6 35.3 84.8 35.9" stroke="#3465CE" stroke-width="6.8"/>
        <path d="M28.2 48.2 C34 52.2 39.8 56.1 45.2 59.6 C39.6 63.4 33.8 67.2 28 71.2" stroke="#ECAE1A" stroke-width="9"/>
        <path d="M51.5 70.6 C58.2 70.1 65 70.3 71.8 70.8" stroke="#DD4839" stroke-width="9"/>
        <circle cx="72.5" cy="26.8" r="4.2" fill="#2E9D57"/>
      </svg>
      <span class="sz-dot"></span>
      <button type="button" class="sz-orb-close" title="Hide floating bubble">×</button>
    `;
    dotEl = orbEl.querySelector(".sz-dot");
    const closeBtn = orbEl.querySelector(".sz-orb-close");

    closeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      safeSendRuntime({ type: "bubble_set_global", enabled: false });
    });

    // Smooth pointer-capture drag + magnetic left/right edge snap on the circular orb.
    orbEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = orbEl.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      let moved = false;
      let curLeft = origLeft;
      let curTop = origTop;

      orbEl.style.transition = "none";
      try {
        orbEl.setPointerCapture(e.pointerId);
      } catch {}

      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
        moved = true;
        orbEl.classList.add("dragging");
        curLeft = clamp(origLeft + dx, EDGE_GAP / 2, window.innerWidth - orbSize - EDGE_GAP / 2);
        curTop = clamp(origTop + dy, EDGE_GAP, window.innerHeight - orbSize - EDGE_GAP);
        orbEl.style.left = `${Math.round(curLeft)}px`;
        orbEl.style.top = `${Math.round(curTop)}px`;
      };

      const onEnd = (ev) => {
        orbEl.removeEventListener("pointermove", onMove);
        orbEl.removeEventListener("pointerup", onEnd);
        orbEl.removeEventListener("pointercancel", onEnd);
        orbEl.classList.remove("dragging");
        try {
          orbEl.releasePointerCapture(ev.pointerId);
        } catch {}

        if (!moved) {
          setOpen(true);
          return;
        }
        // Magnetic snap to closest side edge + persist across tabs.
        orbSide = curLeft + orbSize / 2 < window.innerWidth / 2 ? "left" : "right";
        orbYRatio = clamp(curTop / Math.max(1, window.innerHeight), 0.05, 0.92);
        panelX = null;
        panelY = null;
        applyOrbPosition(true);
        saveLayout({ bubbleSide: orbSide, bubbleYRatio: orbYRatio });
      };

      orbEl.addEventListener("pointermove", onMove);
      orbEl.addEventListener("pointerup", onEnd);
      orbEl.addEventListener("pointercancel", onEnd);
    });

    panelEl = document.createElement("div");
    panelEl.className = "sz-panel sz-hidden";

    panelInnerEl = document.createElement("div");
    panelInnerEl.className = "sz-panel-inner";
    panelEl.appendChild(panelInnerEl);

    sizeHudEl = document.createElement("div");
    sizeHudEl.className = "sz-size-hud sz-hidden";
    panelEl.appendChild(sizeHudEl);

    const CURSOR_BY_DIR = {
      n: "ns-resize",
      s: "ns-resize",
      e: "ew-resize",
      w: "ew-resize",
      nw: "nwse-resize",
      se: "nwse-resize",
      ne: "nesw-resize",
      sw: "nesw-resize",
    };

    for (const dir of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
      const handle = document.createElement("div");
      handle.className = `sz-rz sz-rz-${dir}`;
      handle.dataset.dir = dir;
      handle.title = "Drag to resize";

      handle.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || !panelEl) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const rect = panelEl.getBoundingClientRect();
        const origL = rect.left;
        const origT = rect.top;
        const origR = rect.right;
        const origB = rect.bottom;
        const origW = rect.width;
        const origH = rect.height;

        panelEl.classList.add("sz-resizing");
        handle.classList.add("sz-rz-active");
        if (dragShieldEl) {
          dragShieldEl.style.cursor = CURSOR_BY_DIR[dir];
          dragShieldEl.classList.remove("sz-hidden");
        }
        showSizeHud(Math.round(origW), Math.round(origH));

        try {
          handle.setPointerCapture(e.pointerId);
        } catch {}

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          let newL = origL;
          let newT = origT;
          let newW = origW;
          let newH = origH;

          if (dir.includes("e")) {
            const maxW = Math.max(MIN_W, vw - origL - PANEL_MARGIN);
            newW = clamp(Math.round(origW + dx), MIN_W, maxW);
          }
          if (dir.includes("w")) {
            const maxW = Math.max(MIN_W, origR - PANEL_MARGIN);
            newW = clamp(Math.round(origW - dx), MIN_W, maxW);
            newL = Math.round(origR - newW);
          }
          if (dir.includes("s")) {
            const maxH = Math.max(MIN_H, vh - origT - PANEL_MARGIN);
            newH = clamp(Math.round(origH + dy), MIN_H, maxH);
          }
          if (dir.includes("n")) {
            const maxH = Math.max(MIN_H, origB - PANEL_MARGIN);
            newH = clamp(Math.round(origH - dy), MIN_H, maxH);
            newT = Math.round(origB - newH);
          }

          panelX = newL;
          panelY = newT;
          panelW = Math.round(newW);
          panelH = Math.round(newH);
          panelEl.style.left = `${newL}px`;
          panelEl.style.top = `${newT}px`;
          panelEl.style.width = `${panelW}px`;
          panelEl.style.height = `${panelH}px`;
          showSizeHud(panelW, panelH);
        };

        const onEnd = (ev) => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onEnd);
          window.removeEventListener("pointercancel", onEnd);
          panelEl?.classList.remove("sz-resizing");
          handle.classList.remove("sz-rz-active");
          dragShieldEl?.classList.add("sz-hidden");
          hideSizeHud();
          try {
            handle.releasePointerCapture(ev.pointerId);
          } catch {}
          preMaxBounds = null;
          saveLayout({ bubblePanelW: panelW, bubblePanelH: panelH, bubblePanelPreset: "custom" });
          try {
            iframeEl?.contentWindow?.postMessage({ type: "bubble_shown", nonce }, EXT_ORIGIN);
          } catch {}
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
      });

      panelEl.appendChild(handle);
    }

    dragShieldEl = document.createElement("div");
    dragShieldEl.className = "sz-drag-shield sz-hidden";

    rootEl = document.createElement("div");
    rootEl.className = "sz-root";
    rootEl.append(orbEl, panelEl, dragShieldEl);
    shadow.appendChild(rootEl);
    document.documentElement.appendChild(host);
    applyAppearance();
    applyBubbleI18n();
    applyOrbPosition(false);
  }

  function unmountDOM() {
    if (host) {
      host.remove();
      host = null;
      shadow = null;
      rootEl = null;
      orbEl = null;
      dotEl = null;
      panelEl = null;
      panelInnerEl = null;
      sizeHudEl = null;
      iframeEl = null;
      dragShieldEl = null;
    }
    isOpen = false;
  }

  // Handle smooth 60fps drag, resize, and collapse requests from inside the ShellZero iframe.
  window.addEventListener("message", (e) => {
    if (!enabled || !nonce) return;
    if (e.origin !== EXT_ORIGIN) return;
    const msg = e.data;
    if (!msg || msg.nonce !== nonce) return;

    switch (msg.type) {
      case "bubble_collapse":
        setOpen(false);
        break;
      case "bubble_hide":
        safeSendRuntime({ type: "bubble_set_global", enabled: false });
        break;
      case "bubble_drag_start": {
        if (!panelEl) return;
        const rect = panelEl.getBoundingClientRect();
        dragStart = {
          screenX: msg.screenX,
          screenY: msg.screenY,
          left: rect.left,
          top: rect.top,
          w: rect.width,
          h: rect.height,
        };
        break;
      }
      case "bubble_drag_move": {
        if (!dragStart || !panelEl) return;
        const x = clamp(
          Math.round(dragStart.left + (msg.screenX - dragStart.screenX)),
          PANEL_MARGIN,
          Math.max(PANEL_MARGIN, window.innerWidth - dragStart.w - PANEL_MARGIN),
        );
        const y = clamp(
          Math.round(dragStart.top + (msg.screenY - dragStart.screenY)),
          PANEL_MARGIN,
          Math.max(PANEL_MARGIN, window.innerHeight - dragStart.h - PANEL_MARGIN),
        );
        panelX = x;
        panelY = y;
        panelEl.style.left = `${x}px`;
        panelEl.style.top = `${y}px`;
        break;
      }
      case "bubble_drag_end":
        if (dragStart && panelEl) {
          const rect = panelEl.getBoundingClientRect();
          orbSide = rect.left + rect.width / 2 < window.innerWidth / 2 ? "left" : "right";
          orbYRatio = clamp(rect.top / Math.max(1, window.innerHeight), 0.05, 0.92);
          saveLayout({ bubbleSide: orbSide, bubbleYRatio: orbYRatio });
        }
        dragStart = null;
        break;
      case "bubble_resize_start": {
        if (!panelEl) return;
        const rect = panelEl.getBoundingClientRect();
        resizeStart = {
          screenX: msg.screenX,
          screenY: msg.screenY,
          left: rect.left,
          top: rect.top,
          w: rect.width,
          h: rect.height,
        };
        break;
      }
      case "bubble_resize_move": {
        if (!resizeStart || !panelEl) return;
        const maxW = Math.max(MIN_W, window.innerWidth - resizeStart.left - PANEL_MARGIN);
        const maxH = Math.max(MIN_H, window.innerHeight - resizeStart.top - PANEL_MARGIN);
        panelW = clamp(Math.round(resizeStart.w + (msg.screenX - resizeStart.screenX)), MIN_W, maxW);
        panelH = clamp(Math.round(resizeStart.h + (msg.screenY - resizeStart.screenY)), MIN_H, maxH);
        panelEl.style.width = `${panelW}px`;
        panelEl.style.height = `${panelH}px`;
        break;
      }
      case "bubble_resize_end":
        resizeStart = null;
        preMaxBounds = null;
        saveLayout({ bubblePanelW: panelW, bubblePanelH: panelH, bubblePanelPreset: "custom" });
        break;
      case "bubble_toggle_size": {
        if (!panelEl) return;
        const fullW = Math.max(MIN_W, window.innerWidth - PANEL_MARGIN * 2);
        const fullH = Math.max(MIN_H, window.innerHeight - PANEL_MARGIN * 2);
        const isNearMax = panelW >= fullW - 40 && panelH >= fullH - 40;
        if (isNearMax) {
          panelW = preMaxBounds?.w || 680;
          panelH = preMaxBounds?.h || 440;
          panelX = typeof preMaxBounds?.x === "number" ? preMaxBounds.x : null;
          panelY = typeof preMaxBounds?.y === "number" ? preMaxBounds.y : null;
          preMaxBounds = null;
        } else {
          const rect = panelEl.getBoundingClientRect();
          preMaxBounds = { w: Math.round(rect.width), h: Math.round(rect.height), x: Math.round(rect.left), y: Math.round(rect.top) };
          panelW = fullW;
          panelH = fullH;
          panelX = PANEL_MARGIN;
          panelY = PANEL_MARGIN;
        }
        applyPanelBounds();
        saveLayout({ bubblePanelW: panelW, bubblePanelH: panelH, bubblePanelPreset: "custom" });
        break;
      }
      default:
        break;
    }
  });

  window.addEventListener("resize", () => {
    if (!enabled) return;
    applyOrbPosition(false);
    if (isOpen) applyPanelBounds();
  });

  // React to background messages (toggle, activity pulse).
  api.runtime.onMessage.addListener((msg) => {
    if (!isExtAlive() || !msg || !msg.type) return;
    if (msg.type === "bubble_set_enabled") {
      if (msg.enabled) {
        enableAndMount(Boolean(msg.open));
      } else {
        enabled = false;
        unmountDOM();
      }
    } else if (msg.type === "bubble_activity") {
      if (enabled && !isOpen && msg.active) {
        dotEl?.classList.add("active-pulse");
      }
    }
  });

  // Sync orb side/position and enable state across tabs automatically.
  api.storage?.onChanged?.addListener((changes, area) => {
    if (!isExtAlive() || area !== "local") return;
    if (changes.bubbleEnabled) {
      if (changes.bubbleEnabled.newValue) {
        enableAndMount(false);
      } else {
        enabled = false;
        unmountDOM();
      }
      return;
    }
    if (!enabled) return;
    let posChanged = false;
    let styleChanged = false;
    let sizeChanged = false;
    if (typeof changes.language?.newValue === "string") {
      languagePref = changes.language.newValue;
      applyBubbleI18n();
    }
    if (typeof changes.theme?.newValue === "string" && THEME_CHROME[changes.theme.newValue]) {
      themeKey = changes.theme.newValue;
      styleChanged = true;
    }
    if (typeof changes.accentColor?.newValue === "string") {
      accentColor = changes.accentColor.newValue;
      styleChanged = true;
    }
    if (typeof changes.bubbleOpacity?.newValue === "number") {
      bubbleOpacity = clamp(Math.round(changes.bubbleOpacity.newValue), 25, 100);
      styleChanged = true;
    }
    if (typeof changes.bubbleBlur?.newValue === "number") {
      bubbleBlur = clamp(Math.round(changes.bubbleBlur.newValue), 0, 24);
      styleChanged = true;
    }
    if ([46, 54, 62].includes(changes.bubbleOrbSize?.newValue)) {
      orbSize = changes.bubbleOrbSize.newValue;
      styleChanged = true;
      posChanged = true;
    }
    if (changes.bubbleSide?.newValue) {
      orbSide = changes.bubbleSide.newValue;
      posChanged = true;
    }
    if (typeof changes.bubbleYRatio?.newValue === "number") {
      orbYRatio = clamp(changes.bubbleYRatio.newValue, 0.05, 0.92);
      posChanged = true;
    }
    if (changes.bubblePanelPreset?.newValue === "max") {
      panelW = Math.max(MIN_W, window.innerWidth - PANEL_MARGIN * 2);
      panelH = Math.max(MIN_H, window.innerHeight - PANEL_MARGIN * 2);
      panelX = PANEL_MARGIN;
      panelY = PANEL_MARGIN;
      sizeChanged = true;
    } else {
      if (typeof changes.bubblePanelW?.newValue === "number") {
        panelW = clamp(changes.bubblePanelW.newValue, MIN_W, MAX_STORED_W);
        sizeChanged = true;
      }
      if (typeof changes.bubblePanelH?.newValue === "number") {
        panelH = clamp(changes.bubblePanelH.newValue, MIN_H, MAX_STORED_H);
        sizeChanged = true;
      }
    }
    if (styleChanged) applyAppearance();
    if (posChanged && !isOpen) applyOrbPosition(true);
    if (sizeChanged && isOpen) applyPanelBounds();
  });

  async function enableAndMount(openImmediately = false) {
    try {
      const cfg = await api.runtime.sendMessage({ type: "get_bubble_config" });
      if (!cfg?.nonce || !cfg.enabled) {
        enabled = false;
        unmountDOM();
        return;
      }
      nonce = cfg.nonce;
      enabled = true;
      await loadLayout();
      mountDOM();
      if (openImmediately) {
        setOpen(true);
      }
    } catch {}
  }

  // Initial check on script load.
  enableAndMount(false);
})();
