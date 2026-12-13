# Prebuilt `libghostty-vt`

ShellZero consumes official prebuilt releases of [`libghostty-vt`](https://ghostty.org/) (MIT License) without requiring a local Zig toolchain.

- **Pinned version:** `1.1.0`
- **Apple artifact:** `ghostty-vt-1.1.0.xcframework.zip` (`macos-arm64_x86_64`, `ios-arm64`, `ios-arm64-simulator`)
- **SHA-256:** `b5f38b438b152a9814ecb17b97b8303e61a56533613034f4486af4395def236a`
- **Android artifact (Phase 1+ CI):** `arm64-v8a` and `x86_64` `.so` libraries compiled with 16 KB page-size alignment (`-Wl,-z,max-page-size=16384`) in GitHub Actions.

Run `./vendor/libghostty-vt/fetch.sh` to download and verify the Apple XCFramework into `vendor/libghostty-vt/dist/` (gitignored).
