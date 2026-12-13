# ShellGo

**ShellGo** (`ShellGo: CLI & SSH Terminal`) is an open-source, lightweight, fast mobile terminal for **iOS** and **Android**, published by **Keyrook** (BRICK IT ALL LLC) with zero account requirement, zero telemetry, and zero ecosystem lock-in.

## Design Goals

- **Fast and compact:** No WebView, no Electron. Built on native GPU renderers (Swift/Metal on iOS, Kotlin/Canvas-GPU on Android), prebuilt `libghostty-vt` (MIT), and a shared Go core.
- **Desktop-grade CLI compatibility:** Full VT/xterm-256color/TrueColor emulation for `tmux`, `vim`/`neovim`, `btop`, `lazygit`, and AI coding CLIs. Supports SSH2, Mosh/reconnect, SFTP, OpenSSH `~/.ssh/config`, and platform-compliant local shells.
- **Correct multilingual text & IME:** Built from day one for Vietnamese (NFC & NFD diacritics, Telex/VNI IME pre-edit), CJK wide characters, Emoji ZWJ sequences, Thai/Devanagari/Khmer combining scripts, and BiDi RTL (Arabic/Hebrew) without cursor drift or broken TUI borders.

## Repository Layout

- `core/` — Shared Go core (`vt`, `unicode`, `config`, `sshclient`, `session`, `capi`)
- `vendor/libghostty-vt/` — Reproducible SHA-256 verified fetch script for official `libghostty-vt` prebuilts
- `tests/multilingual/` — Automated multilingual, IME, Unicode width, TUI, and live SSH test suite
- `ios/` — Native iOS client (Phase 1+)
- `android/` — Native Android client (Phase 1+)
- `docs/` — Technical architecture and protocol notes

## Quick Start (macOS / Linux)

```bash
# 1. Fetch official prebuilt libghostty-vt 1.1.0 (verified by SHA-256)
./vendor/libghostty-vt/fetch.sh

# 2. Run the full Go core + multilingual + live SSH test suite
./scripts/test.sh
```

## License

MIT License — see [LICENSE](LICENSE).
Third-party dependency `libghostty-vt` is licensed under the MIT License.
