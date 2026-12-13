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
  const ORB_SIZE = 54;
  const EDGE_GAP = 20;

  let host = null;
  let shadow = null;
  let orbEl = null;
  let dotEl = null;
  let panelEl = null;
  let iframeEl = null;
  let dragShieldEl = null;

  let enabled = false;
  let isOpen = false;
  let nonce = "";

  let orbSide = "right"; // "left" | "right"
  let orbYRatio = 0.78;
  let panelW = 680;
  let panelH = 440;
  let panelX = null;
  let panelY = null;

  // Active drag/resize state driven by iframe postMessage (screenX/screenY)
  let dragStart = null;
  let resizeStart = null;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function orbLeftForSide(side) {
    return side === "left" ? EDGE_GAP : Math.max(EDGE_GAP, window.innerWidth - ORB_SIZE - EDGE_GAP);
  }

  function orbTopForRatio(ratio) {
    const maxTop = Math.max(EDGE_GAP, window.innerHeight - ORB_SIZE - EDGE_GAP);
    return Math.round(clamp(ratio * window.innerHeight, EDGE_GAP, maxTop));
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
    let x = orbSide === "right" ? orbL + ORB_SIZE - w : orbL;
    let y = orbT + ORB_SIZE - h;
    if (y < EDGE_GAP) y = orbT;
    x = clamp(Math.round(x), EDGE_GAP, Math.max(EDGE_GAP, window.innerWidth - w - EDGE_GAP));
    y = clamp(Math.round(y), EDGE_GAP, Math.max(EDGE_GAP, window.innerHeight - h - EDGE_GAP));
    return { x, y };
  }

  function applyPanelBounds() {
    if (!panelEl) return;
    const maxW = Math.max(340, window.innerWidth - EDGE_GAP * 2);
    const maxH = Math.max(220, window.innerHeight - EDGE_GAP * 2);
    const w = clamp(Math.round(panelW), 340, maxW);
    const h = clamp(Math.round(panelH), 220, maxH);
    let x = panelX;
    let y = panelY;
    if (typeof x !== "number" || typeof y !== "number") {
      const d = computeDefaultPanelPos(w, h);
      x = d.x;
      y = d.y;
    } else {
      x = clamp(Math.round(x), EDGE_GAP, Math.max(EDGE_GAP, window.innerWidth - w - EDGE_GAP));
      y = clamp(Math.round(y), EDGE_GAP, Math.max(EDGE_GAP, window.innerHeight - h - EDGE_GAP));
    }
    panelEl.style.width = `${w}px`;
    panelEl.style.height = `${h}px`;
    panelEl.style.left = `${x}px`;
    panelEl.style.top = `${y}px`;
  }

  function saveLayout(patch) {
    try {
      api.storage?.local?.set?.(patch);
    } catch {}
  }

  async function loadLayout() {
    try {
      const saved = await api.storage?.local?.get?.([
        "bubbleSide",
        "bubbleYRatio",
        "bubblePanelW",
        "bubblePanelH",
      ]);
      if (saved?.bubbleSide === "left" || saved?.bubbleSide === "right") orbSide = saved.bubbleSide;
      if (typeof saved?.bubbleYRatio === "number") orbYRatio = clamp(saved.bubbleYRatio, 0.05, 0.92);
      if (typeof saved?.bubblePanelW === "number") panelW = clamp(saved.bubblePanelW, 340, 1400);
      if (typeof saved?.bubblePanelH === "number") panelH = clamp(saved.bubblePanelH, 220, 1000);
    } catch {}
  }

  function ensureIframeMounted() {
    if (iframeEl || !panelEl || !nonce) return;
    iframeEl = document.createElement("iframe");
    iframeEl.className = "sz-frame";
    iframeEl.allow = "clipboard-read; clipboard-write";
    iframeEl.src = api.runtime.getURL(`terminal.html?view=bubble&nonce=${encodeURIComponent(nonce)}`);
    panelEl.appendChild(iframeEl);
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

      .sz-orb {
        position: fixed;
        width: ${ORB_SIZE}px;
        height: ${ORB_SIZE}px;
        border-radius: 50%;
        background: #0e1116;
        border: 1.5px solid rgba(88, 209, 235, 0.52);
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
        border-color: #58d1eb;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.56), 0 0 14px rgba(88, 209, 235, 0.25);
      }
      .sz-orb.dragging {
        cursor: grabbing;
        transform: scale(1.04);
      }
      .sz-orb svg {
        width: 24px;
        height: 24px;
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
        border: 2px solid #0e1116;
        pointer-events: none;
      }
      .sz-dot.active-pulse {
        background: #58d1eb;
        animation: sz-ring 1.3s infinite;
      }
      @keyframes sz-ring {
        0% { box-shadow: 0 0 0 0 rgba(88, 209, 235, 0.7); }
        70% { box-shadow: 0 0 0 7px rgba(88, 209, 235, 0); }
        100% { box-shadow: 0 0 0 0 rgba(88, 209, 235, 0); }
      }

      .sz-orb-close {
        position: absolute;
        top: -6px;
        right: -6px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        border: 1px solid #30363d;
        background: #1c2128;
        color: #c9d1d9;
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
        border-radius: 12px;
        overflow: hidden;
        overscroll-behavior: contain;
        background: #0e1116;
        border: 1px solid #2d333b;
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.04);
        pointer-events: auto;
        opacity: 0;
        transform: scale(0.95);
        transition: opacity 130ms ease, transform 130ms cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      .sz-panel.sz-open {
        opacity: 1;
        transform: scale(1);
      }
      .sz-frame {
        width: 100%;
        height: 100%;
        border: 0;
        display: block;
        background: #0e1116;
      }
      .sz-drag-shield {
        position: fixed;
        inset: 0;
        z-index: 2;
        pointer-events: auto;
        cursor: grabbing;
      }
      .sz-drag-shield.resizing {
        cursor: nwse-resize;
      }
    `;
    shadow.appendChild(style);

    orbEl = document.createElement("div");
    orbEl.className = "sz-orb";
    orbEl.title = "ShellZero — Click to open · Drag to move";
    orbEl.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="#58d1eb" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="4 17 10 11 4 5"></polyline>
        <line x1="12" y1="19" x2="20" y2="19"></line>
      </svg>
      <span class="sz-dot"></span>
      <button type="button" class="sz-orb-close" title="Hide floating bubble">×</button>
    `;
    dotEl = orbEl.querySelector(".sz-dot");
    const closeBtn = orbEl.querySelector(".sz-orb-close");

    closeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      api.runtime.sendMessage({ type: "bubble_set_global", enabled: false }).catch?.(() => {});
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
        curLeft = clamp(origLeft + dx, EDGE_GAP / 2, window.innerWidth - ORB_SIZE - EDGE_GAP / 2);
        curTop = clamp(origTop + dy, EDGE_GAP, window.innerHeight - ORB_SIZE - EDGE_GAP);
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
        orbSide = curLeft + ORB_SIZE / 2 < window.innerWidth / 2 ? "left" : "right";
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

    dragShieldEl = document.createElement("div");
    dragShieldEl.className = "sz-drag-shield sz-hidden";

    shadow.append(orbEl, panelEl, dragShieldEl);
    document.documentElement.appendChild(host);
    applyOrbPosition(false);
  }

  function unmountDOM() {
    if (host) {
      host.remove();
      host = null;
      shadow = null;
      orbEl = null;
      dotEl = null;
      panelEl = null;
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
        api.runtime.sendMessage({ type: "bubble_set_global", enabled: false }).catch?.(() => {});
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
          EDGE_GAP,
          Math.max(EDGE_GAP, window.innerWidth - dragStart.w - EDGE_GAP),
        );
        const y = clamp(
          Math.round(dragStart.top + (msg.screenY - dragStart.screenY)),
          EDGE_GAP,
          Math.max(EDGE_GAP, window.innerHeight - dragStart.h - EDGE_GAP),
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
        const maxW = Math.max(340, window.innerWidth - resizeStart.left - EDGE_GAP);
        const maxH = Math.max(220, window.innerHeight - resizeStart.top - EDGE_GAP);
        panelW = clamp(Math.round(resizeStart.w + (msg.screenX - resizeStart.screenX)), 340, maxW);
        panelH = clamp(Math.round(resizeStart.h + (msg.screenY - resizeStart.screenY)), 220, maxH);
        panelEl.style.width = `${panelW}px`;
        panelEl.style.height = `${panelH}px`;
        break;
      }
      case "bubble_resize_end":
        resizeStart = null;
        saveLayout({ bubblePanelW: panelW, bubblePanelH: panelH });
        break;
      case "bubble_toggle_size": {
        if (!panelEl) return;
        const expanded = panelW > 780;
        panelW = expanded ? 680 : 920;
        panelH = expanded ? 440 : 580;
        applyPanelBounds();
        saveLayout({ bubblePanelW: panelW, bubblePanelH: panelH });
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
    if (!msg || !msg.type) return;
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
    if (area !== "local") return;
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
    let changed = false;
    if (changes.bubbleSide?.newValue) {
      orbSide = changes.bubbleSide.newValue;
      changed = true;
    }
    if (typeof changes.bubbleYRatio?.newValue === "number") {
      orbYRatio = clamp(changes.bubbleYRatio.newValue, 0.05, 0.92);
      changed = true;
    }
    if (changed && !isOpen) {
      applyOrbPosition(true);
    }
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
