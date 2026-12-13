# ShellZero

**ShellZero** (`ShellZero: CLI & SSH Terminal`) is an open-source, lightweight, fast terminal for **Chrome / Edge / Firefox (MV3 Extension)**, **iOS**, and **Android**, published by **Keyrook** (BRICK IT ALL LLC) with zero account requirement, zero telemetry, and zero ecosystem lock-in.

## Design Goals

- **Fast and compact:** Powered by official prebuilt `libghostty-vt` 1.1.0 (MIT — 855 KB WASM for browser extension, native static C ABI for mobile) and a shared Go core (`libshellzero.a` ~2.2 MB, `shellzero-host` ~7.2 MB). Zero `node_modules`, zero WebView bloat.
- **Desktop-grade CLI compatibility:** Full VT100/xterm-256color/TrueColor emulation for `tmux`, `vim`/`neovim`, `btop`, `lazygit`, and AI coding CLIs. Supports native SSH2, `~/.ssh/config`, TOFU host-key verification, and real local PTYs.
- **Correct multilingual text & IME:** Built from day one for CJK wide characters, Emoji ZWJ sequences, Latin & diacritic scripts (including NFC/NFD parity and Telex/VNI), Indic/Thai combining marks, and BiDi/RTL shaping (Arabic, Persian, Hebrew) without cursor drift or broken TUI borders.

## Repository Layout

- `core/` — Shared Go core (`vt`, `unicode`, `config`, `sshclient`, `localpty`, `hostproto`, `session`, `capi`, `cmd/libshellzero`, `cmd/shellzero-host`)
- `extension/` — Zero-dependency MV3 browser extension (Chrome/Edge Side Panel, Firefox Sidebar, Full Tab) using `ghostty-vt` 1.1.0 WASM + High-DPI Canvas vector renderer
- `vendor/libghostty-vt/` — Reproducible SHA-256 verified fetch script for official `libghostty-vt` 1.1.0 Apple XCFramework and WASM
- `tests/multilingual/` — Shared golden multilingual corpus (`corpus.json`)
- `tests/extension/` — Automated Node tests for WASM, IME, manifests, and live `shellzero-host` WebSocket E2E
- `android/` — Native Android Kotlin terminal app (`com.keyrook.shellzero`, minSdk 26 / targetSdk 36): Hardware Skia + HarfBuzz Canvas renderer (zero WebView), bundled `libghostty-vt` 1.1.0 + Go SSH2 & local PTY core (`libshellzero_core.so`, 16 KB ELF aligned), Android Keystore AES-256-GCM SSH key vault + Ed25519 generator, BiometricPrompt lock, 1-hand Quick Keys bar, IME/RAW toggle, 10 themes, 52 UI languages
- `ios/` — Native Swift + Metal iOS client (next milestone)

## Quick Start (Extension + `shellzero-host`)

```bash
# 1. Fetch verified libghostty-vt 1.1.0 artifacts & run all tests
./vendor/libghostty-vt/fetch.sh --all
./scripts/test.sh

# 2. Load the unpacked extension in Chrome / Edge / Brave:
#    Open chrome://extensions -> Enable Developer Mode -> Load unpacked -> select ./extension/
#    (Works immediately in Offline Playground mode to test Vietnamese/CJK/Emoji/TrueColor!)

# 3a. Connect real Local Shell & SSH via Native Messaging (recommended):
#     Store installs (auto-registers Chrome, Edge, Brave, Chromium, and Firefox):
curl -fsSL https://keyrook.com/shellzero/install.sh | sh
#     Or Windows PowerShell:
#     irm https://keyrook.com/shellzero/install.ps1 | iex
#     Or build from source for an unpacked dev extension:
./scripts/install-host.sh --chrome-id <your-extension-id>
#     (or --all / --firefox)

# 3b. Or run shellzero-host in loopback WebSocket mode without installing a manifest:
./.tmp/shellzero-host --ws 127.0.0.1:47321
#    Paste the printed ws://127.0.0.1:47321/ws?token=... URL into "Offline -> Host Bridge".

# 4. Package Store-ready archives & assemble 55-locale Store Submission Kit:
./scripts/package-extension.sh
node scripts/store-kit.mjs
#    -> dist/shellzero-chrome-edge-0.1.0.zip (Chrome Web Store / Edge Add-ons)
#    -> dist/shellzero-firefox-0.1.0.xpi     (Firefox Add-ons / AMO)
#    -> release/store-kit-0.1.0/index.html   (1-click copy station for 55 locales + Privacy)

# 5. Cross-build shellzero-host for macOS, Linux, and Windows:
./scripts/build-hosts.sh

# 6. Build native Android APK (arm64-v8a + x86_64, runs JUnit tests):
./scripts/build-android.sh debug
#    -> android/app/build/outputs/apk/debug/app-debug.apk
```

## Shortcuts & Desktop Features

- **Minimal SVG Header & `⋯` Menu**: Clean, uncluttered top bar (`+`, `● SSH`, `⋯`, Floating Bubble, PiP) with all secondary actions (`Split Pane`, `Find`, `IME/RAW`, `Quick Keys`, `Theme`, `Font Size`, `Settings`) tucked neatly inside `⋯` with shortcuts
- **Floating Circular Bubble (Chat Orb on Web Pages)**: Optional-permission draggable `>_` orb (`Compact` / `Normal` / `Large`) with live theme/accent sync, magnetic left/right edge snap, pulsing output dot, true see-through frosted glass floating card (`25–100%` opacity + `0–24px` glass blur on both dark and light sites, **8-direction edge & corner free resize** from `260×160` up to full viewport with live dimension HUD, double-click topbar Maximize/Restore, click `−` to collapse back into the orb), and zero-drop cross-tab `zsh`/`ssh` session sync via Background Session Hub
- **Always-on-Top OS Window (PiP)**: Float ShellZero above every browser tab and desktop app (VS Code, Finder, Slack…), drag `⠿` or top bar (`Option+Drag` anywhere), resize bottom-right corner `⌟`, or click `−` to shrink into a compact `280×86` bar
- `Cmd+Shift+Y` (macOS) / `Alt+Shift+T` (Linux & Windows): Toggle ShellZero Side Panel from any tab
- `Cmd+D` / `Cmd+Shift+D` / `◫`: Split pane side-by-side or top/bottom
- `Enter` on an ended SSH/Local session: Reconnect immediately in the same tab
- Drag & drop files or text: Insert safely quoted file paths or text into the active pane
- `Cmd+V` / `Ctrl+Shift+V` / Right-click: Paste (NFC-normalized, Bracketed Paste Mode 2004 aware)
- `Cmd+C` / `Ctrl+Shift+C` / Right-click with selection: Copy (`Ctrl+C` always sends `^C` SIGINT)
- `Cmd+F` / `Ctrl+Shift+F`: Search entire scrollback (`ghostty_search_*`) with auto-scroll & highlights
- `Cmd+Click` / `Ctrl+Click`: Open `http(s)://` URLs directly in a browser tab
- Double-click / Triple-click: Grapheme-aware word/path & line selection
- `Cmd+K`: Clear screen & scrollback; `Cmd+1..9`: Switch tabs; `Cmd +/-/0`: Zoom font size; **Double-click any tab** to rename inline
- **Snippets & Macros (`Cmd+Shift+S` / `Ctrl+Shift+S`)**: Save reusable commands with 1-click **Run ↵** or **Paste** mode, instant search filter, and JSON Export/Import
- **Pinned SSH Servers**: Pin favorite SSH hosts with custom labels and color tags (`Green` / `Cyan` / `Amber` / `Red` / `Purple`), 1-click pin from Quick Reconnect, zero password storage
- **Export Session Log (`.txt`)**: Save the entire scrollback + active screen output as UTF-8 `.txt` from `⋯` menu
- **Customize ShellZero Studio (`⋯ → Customize & Settings…`)**: 3-tab live customizer (`Appearance` / `Terminal` / `Floating`) with **52 UI languages (55 Store locales — 100% Chrome Web Store coverage)** including lazy-loaded per-locale dictionaries, full **RTL layout (`ar`, `fa`, `he`)** while keeping CLI grids strictly LTR, 10 curated color palettes (Keyrook Night, Keyrook Paper, Dark, Tokyo Night, Catppuccin Mocha, Dracula, Nord, Gruvbox Dark, Solarized Dark, Light), Keyrook crayon & custom accent swatches + picker, Nerd Font / monospace picker with live multilingual preview, font size / line height / padding sliders, cursor style (`Block` / `Bar` / `Underline`) & blink toggle, Copy-on-Select, default IME/RAW mode, OSC 52 remote clipboard, floating glass opacity & blur, orb/card size presets & custom W×H, and JSON Export / Import / Reset

## License

MIT License — see [LICENSE](LICENSE).
Third-party dependency `libghostty-vt` is licensed under the MIT License.
