# ShellZero Architecture

## Stack Summary

1. **VT Emulation Core (`libghostty-vt` 1.1.0, MIT, C ABI):**
   - Prebuilt official `.xcframework` for Apple platforms (macOS, iOS, iOS Simulator) fetched with SHA-256 verification.
   - Android `.so` libraries (`arm64-v8a`, `x86_64`, 16 KB page-size aligned) built in CI.
   - Handles VT100/VT220/xterm-256color/TrueColor, DEC Mode 2027 (Grapheme Clustering), DEC Mode 2026 (Synchronized Output), alternate screen, reflow, and Kitty keyboard protocol.

2. **Shared Core (`core/`, Go):**
   - `pkg/vt`: Safe Go bindings to `libghostty-vt` (plus pure-Go fallback build tag for environments where the C library has not been fetched yet).
   - `pkg/unicode`: NFC normalization for IME commits, UAX #29 grapheme cluster segmentation, accurate East Asian / Emoji / combining cell widths, IME pre-edit state machine (`Compose` vs `Raw` mode), BiDi run helpers, and grapheme-safe selection boundaries.
   - `pkg/config`: Open `config.toml` + OpenSSH `~/.ssh/config` parser.
   - `pkg/sshclient`: Native SSH2 client (`golang.org/x/crypto/ssh`) with Ed25519/RSA/ECDSA keys, TOFU/known_hosts verification, UTF-8 PTY setup, resize, and keepalive.
   - `pkg/session`: Transport-agnostic terminal session tying together VT state, IME/Raw input controller, UTF-8 stream decoder, and pluggable transports (SSH, Mosh, Android local PTY, iOS WASI shell).
   - `capi`: Minimal C ABI bridge (`shellzero.h`) for Swift and Kotlin/JNI consumers.

3. **Native Mobile Layers (Phase 1–3):**
   - **iOS (`ios/`):** Swift + Metal grid renderer + CoreText shaping + `UITextInput` pre-edit overlay + Keychain + in-process WASI local shell.
   - **Android (`android/`):** Kotlin + Hardware Canvas/GLES renderer + TextShaper/HarfBuzz + `InputConnection` pre-edit overlay + Keystore + native local PTY (`nativeLibraryDir`).
