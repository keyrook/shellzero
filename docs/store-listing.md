# ShellZero — Store Listing, SEO & Compliance Guide

Complete submission blueprint for **Chrome Web Store**, **Microsoft Edge Add-ons**, and **Firefox Add-ons (AMO)** across all **55 Store locales** (52 full UI languages + `en_AU`, `en_GB`, `en_US`).

> Nothing in this guide names a rival terminal product or any browser brand (per Microsoft Edge Add-ons Policy 1.1.2 and Chrome Web Store Keyword Spam guidelines). Every claim matches shipped code in `extension/` and `core/`.

---

## 1. SEO Strategy & Keyword Architecture

Live search measurement across Chrome Web Store shows `"SSH Terminal"` (and its native equivalent per language) is the #1 high-intent query in this category globally, followed by `"SSH Client"`, `"CLI Terminal"`, `"Local Shell"`, `"Web Terminal"`, and `"Floating Terminal"`.

Every one of the 55 Store locales in `store/` is validated automatically by `scripts/store-rules.mjs`:

| Field | Store Limit | ShellZero Rule |
| :--- | :--- | :--- |
| **Name** (`store/locales/<code>.json → appName`) | `<= 45` chars (Edge cap; Chrome allows 75) | `<localized SSH Terminal phrase> - ShellZero` (e.g., `SSH Terminal - ShellZero`, `Terminal SSH - ShellZero`, `SSH 终端 - ShellZero`, `SSHターミナル - ShellZero`) |
| **Short Name** (`appShortName`) | `<= 12` chars | `ShellZero` (9 chars) |
| **Summary** (`appDescription`) | `20..132` chars (Chrome cap) | Leads with exact name phrase, followed by CLI & local shell, open-source SSH client, floating bubble, split panes, snippets, full Unicode & IME |
| **Long Description** (`store/listings/<code>.txt`) | `250..10,000` chars | Primary keyword in first 300 chars; `"ShellZero"` `1..5` times; primary phrase and each search term `<= 5` times; mentions `Keyrook` |
| **Hidden Search Terms** (`store/terms/<code>.json → searchTerms`) | `1..7` terms, `<= 30` chars each, `<= 21` words total (Edge limit) | 7 localized high-intent developer queries, zero duplicates |
| **Screenshot Captions** (`store/terms/<code>.json → captions`) | Exactly `5` captions, `1..60` chars each | Concise benefit-led caption per screenshot |
| **Release Notes** (`store/whats-new/<code>.json`) | `1..500` chars | Localized release highlights mentioning `ShellZero` and `Keyrook` |

**Hard bans enforced by CI (`scripts/store-rules.mjs`):**
- Zero rival terminal product names.
- Zero browser names in any script (Latin, CJK, Cyrillic, Arabic, Hebrew, Thai, Greek, Indic).
- Zero anonymous testimonials or unverified claims (no `"unlimited"`).

---

## 2. Dashboard Listing Fields

- **Category (Chrome Web Store):** `Developer Tools`
- **Category (Microsoft Edge Add-ons):** `Developer tools`
- **Category (Firefox AMO):** `Web Development`
- **Homepage URL:** `https://keyrook.com/shellzero/`
- **Privacy Policy URL:** `https://keyrook.com/shellzero/privacy/`
- **Support URL:** `https://keyrook.com/contact/`
- **Source Code / Repository:** MIT open source (published by Keyrook / BRICK IT ALL LLC)
- **Visual Assets (`store/assets/`):**
  - Store Icon: `promo/icon-128.png` (`128×128`)
  - Edge Store Logo: `promo/edge-logo-300x300.png` (`300×300`)
  - Small Promo Tile (mandatory for Chrome Web Store ranking): `promo/small-440x280.png` (`440×280`)
  - Marquee Promo Tile: `promo/marquee-1400x560.png` (`1400×560`)
  - 5 Showcase Screenshots (`1280×800`):
    1. `screenshots/1-terminal.png`
    2. `screenshots/2-floating-bubble.png`
    3. `screenshots/3-ssh-pinned.png`
    4. `screenshots/4-snippets-split.png`
    5. `screenshots/5-customize.png`

---

## 3. Single Purpose

> Provide a fast, lightweight, open-source SSH terminal, SSH client and local command-line shell inside the browser with full Unicode and IME support.

---

## 4. Permission Justifications

**`sidePanel`**

> Displays the ShellZero terminal workspace in the browser's side panel alongside the active web page so developers can run CLI commands and SSH sessions without leaving their documentation or cloud console.

**`nativeMessaging`**

> Connects exclusively to ShellZero's optional, user-installed local open-source bridge (`com.keyrook.shellzero.host`) to spawn real local shells (`zsh`, `bash`, `PowerShell`) and native SSH2 sessions using the user's local `~/.ssh/config` and SSH agent. No remote server is contacted by ShellZero itself; without the host bridge installed, ShellZero runs locally in Offline Playground mode.

**`storage`**

> Saves user interface preferences (selected language, color theme, accent color, Nerd Font family, font size, cursor style, floating bubble layout, pinned SSH host metadata without passwords, and user-created command snippets) locally in `chrome.storage.local`, and stores an ephemeral per-session random nonce in `chrome.storage.session` to prevent unauthorized websites from framing the terminal iframe.

**`contextMenus`**

> Adds three right-click shortcuts on the ShellZero toolbar icon so users can toggle the optional Floating Bubble, launch the Always-on-Top mini window, or open ShellZero in a full browser tab.

**`scripting`**

> Dynamically registers and injects `content/bubble.js` only when the user explicitly opts in to the Floating Bubble feature and grants the optional `http://*/*` and `https://*/*` host permission. Used solely to render the draggable circular bubble and floating terminal frame inside a closed Shadow DOM; it never reads, modifies, or exfiltrates webpage content.

**Optional Host Permissions (`http://*/*`, `https://*/*`)**

> Optional and never requested at install. Requested only when the user explicitly enables the "Floating Bubble on Web Pages" toggle so the draggable circular terminal orb and frosted-glass terminal overlay can appear over web pages the user visits. The script runs inside a closed Shadow DOM, reads zero webpage data, and can be disabled at any time.

**Web Accessible Resources (`terminal.html`, `styles.css`, `src/*`, `src/locales/*`, `wasm/*`, `icons/*`)**

> Required so the optional Floating Bubble Shadow DOM can mount `terminal.html` and load its local WebAssembly VT engine (`ghostty-vt.wasm`), styles, icons, and active UI locale module. `terminal.html` verifies the per-session cryptographic nonce from the background service worker before initializing, preventing hostile web pages from framing or probing the extension.

---

## 5. Remote Code

> **No.** All JavaScript, CSS, WebAssembly (`ghostty-vt.wasm`), icons, and 52 UI locale files are bundled inside the extension package. The Content Security Policy (`script-src 'self' 'wasm-unsafe-eval'; object-src 'self';`) forbids loading or executing any external scripts.

---

## 6. Data Usage & Privacy Disclosures

- **Does ShellZero collect or transmit any user data?** **No.** Leave **all** data collection checkboxes unchecked on Chrome Web Store, Microsoft Edge Add-ons, and Firefox AMO (`data_collection_permissions: none`).
- **Certifications (confirm all three):**
  - I do not sell or transfer user data to third parties.
  - I do not use or transfer user data for purposes unrelated to the item's single purpose.
  - I do not use or transfer user data to determine creditworthiness or for lending purposes.
- **No account required:** ShellZero works without signing in to Keyrook or any third-party account, and SSH passwords are never persisted to storage.

---

## 7. Notes for Certification / Reviewer Test Instructions

### Chrome Web Store (<= 500 chars)

> Click the ShellZero icon to open the Side Panel. Click "Try Offline Preview" to test the WebAssembly terminal immediately (supports Vietnamese Telex/NFD, CJK, Emoji, Arabic, split panes Cmd+D, scrollback search Cmd+F, Snippets Cmd+Shift+S, Customize Studio with 52 languages and 10 themes). Optional: toggle "Floating Bubble" in the "..." menu to test the draggable frosted-glass overlay (requests optional host permission only on click). No account or sign-in required.

### Microsoft Edge Add-ons (< 2,000 chars)

> ShellZero requires no account, login, or server setup to review.
>
> 1. Click the ShellZero toolbar button to open the terminal side panel (or right-click the toolbar icon -> "Open in Full Tab").
> 2. On first run, the setup card explains the optional open-source `shellzero-host` local bridge for real local shells (`zsh`/`bash`/`PowerShell`) and native SSH2 connections. Click "Try Offline Preview" (or `×`) to test immediately without installing anything.
> 3. In Offline Playground, type `help`, `demo`, `colors`, or `echo Xin chào 中文 🇻🇳` to verify the bundled WebAssembly VT engine, TrueColor rendering, and Unicode/IME support.
> 4. Open the `⋯` menu to test:
>    - Split Pane (`Cmd+D` / `Ctrl+D`) and Find in Scrollback (`Cmd+F`)
>    - Snippets & Macros (`Cmd+Shift+S`) and Export Session Log (`.txt`)
>    - Customize & Settings: switch between all 52 UI languages (including Arabic, Persian, and Hebrew RTL layouts while CLI grids remain LTR), 10 color palettes, custom accent colors, cursor styles, and JSON export/import.
> 5. Optional Floating Bubble: click the bubble toggle inside the `⋯` menu (or top bar). Only at this moment does ShellZero request optional `http://*/*` and `https://*/*` host permission to inject `content/bubble.js` inside a closed Shadow DOM. It renders a draggable circular orb and frosted-glass terminal overlay and never reads webpage content.
> 6. Native Messaging (`com.keyrook.shellzero.host`) is optional and connects only to the user's own local `shellzero-host` binary if the user chooses to install it. Zero telemetry or remote code is used.
