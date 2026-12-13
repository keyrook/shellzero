# ShellZero

**ShellZero** (`ShellZero: CLI & SSH Terminal`) is an open-source, lightweight, fast terminal for **Chrome / Edge / Firefox (MV3 Extension)**, **iOS**, and **Android**, published by **Keyrook** (BRICK IT ALL LLC) with zero account requirement, zero telemetry, and zero ecosystem lock-in.

## Design Goals

- **Fast and compact:** Powered by official prebuilt `libghostty-vt` 1.1.0 (MIT — 855 KB WASM for browser extension, native static C ABI for mobile) and a shared Go core (`libshellzero.a` ~2.2 MB, `shellzero-host` ~7.2 MB). Zero `node_modules`, zero WebView bloat.
- **Desktop-grade CLI compatibility:** Full VT100/xterm-256color/TrueColor emulation for `tmux`, `vim`/`neovim`, `btop`, `lazygit`, and AI coding CLIs. Supports native SSH2, `~/.ssh/config`, TOFU host-key verification, and real local PTYs.
- **Correct multilingual text & IME:** Built from day one for Vietnamese (NFC & NFD diacritics, Telex/VNI pre-edit overlay), CJK wide characters, Emoji ZWJ sequences, Thai/Devanagari combining marks, and BiDi/RTL shaping (Arabic/Hebrew) without cursor drift or broken TUI borders.

## Repository Layout

- `core/` — Shared Go core (`vt`, `unicode`, `config`, `sshclient`, `localpty`, `hostproto`, `session`, `capi`, `cmd/libshellzero`, `cmd/shellzero-host`)
- `extension/` — Zero-dependency MV3 browser extension (Chrome/Edge Side Panel, Firefox Sidebar, Full Tab) using `ghostty-vt` 1.1.0 WASM + High-DPI Canvas vector renderer
- `vendor/libghostty-vt/` — Reproducible SHA-256 verified fetch script for official `libghostty-vt` 1.1.0 Apple XCFramework and WASM
- `tests/multilingual/` — Shared golden multilingual corpus (`corpus.json`)
- `tests/extension/` — Automated Node tests for WASM, IME, manifests, and live `shellzero-host` WebSocket E2E
- `ios/` & `android/` — Native mobile clients (next milestone)

## Quick Start (Extension + `shellzero-host`)

```bash
# 1. Fetch verified libghostty-vt 1.1.0 artifacts & run all tests
./vendor/libghostty-vt/fetch.sh --all
./scripts/test.sh

# 2. Load the unpacked extension in Chrome / Edge / Brave:
#    Open chrome://extensions -> Enable Developer Mode -> Load unpacked -> select ./extension/
#    (Works immediately in Offline Playground mode to test Vietnamese/CJK/Emoji/TrueColor!)

# 3a. Connect real Local Shell & SSH via Native Messaging (recommended):
./scripts/install-host.sh --chrome-id <your-extension-id>
#    (or for Firefox: ./scripts/install-host.sh --firefox)

# 3b. Or run shellzero-host in loopback WebSocket mode without installing a manifest:
./.tmp/shellzero-host --ws 127.0.0.1:47321
#    Paste the printed ws://127.0.0.1:47321/ws?token=... URL into "+ Connect -> Host Bridge".
```

## License

MIT License — see [LICENSE](LICENSE).
Third-party dependency `libghostty-vt` is licensed under the MIT License.
