#!/usr/bin/env bash
set -euo pipefail

# Builds ShellZero for Android (Go mobile core + native Kotlin APK) using
# local portable toolchain (or standard ANDROID_HOME / JAVA_HOME in CI).
#
# Usage:
#   ./scripts/build-android.sh          # build debug APK
#   ./scripts/build-android.sh release  # build release APK / AAB

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="${1:-debug}"

# Auto-discover portable Keyrook Android toolchain when env vars aren't set
SHARED_TOOLCHAIN="${HOME}/Documents/authenticator-x/.toolchain"
if [[ -z "${ANDROID_HOME:-}" && -d "${SHARED_TOOLCHAIN}/android-sdk" ]]; then
  export ANDROID_HOME="${SHARED_TOOLCHAIN}/android-sdk"
fi
if [[ -z "${JAVA_HOME:-}" && -d "${SHARED_TOOLCHAIN}/jdk/Contents/Home" ]]; then
  export JAVA_HOME="${SHARED_TOOLCHAIN}/jdk/Contents/Home"
fi
if [[ -z "${GRADLE_USER_HOME:-}" ]]; then
  export GRADLE_USER_HOME="${ROOT_DIR}/.tmp/gradle"
fi

echo "==> 1. Ensure verified libghostty-vt 1.1.0 WASM is synced"
"${ROOT_DIR}/vendor/libghostty-vt/fetch.sh" --wasm

echo "==> 2. Cross-compile shellzero-mobile Go core (arm64-v8a + x86_64, 16 KB ELF aligned)"
mkdir -p "${ROOT_DIR}/android/app/src/main/jniLibs/arm64-v8a" "${ROOT_DIR}/android/app/src/main/jniLibs/x86_64"
(
  cd "${ROOT_DIR}/core"
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w -R 65536" \
    -o "${ROOT_DIR}/android/app/src/main/jniLibs/arm64-v8a/libshellzero_core.so" ./cmd/shellzero-mobile
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w -R 16384" \
    -o "${ROOT_DIR}/android/app/src/main/jniLibs/x86_64/libshellzero_core.so" ./cmd/shellzero-mobile
)
ls -lh "${ROOT_DIR}/android/app/src/main/jniLibs/"*/libshellzero_core.so

echo "==> 2b. Verify 16 KB ELF PT_LOAD alignment on every shipped Android binary"
python3 - "${ROOT_DIR}/android/app/src/main/jniLibs/arm64-v8a/libshellzero_core.so" \
          "${ROOT_DIR}/android/app/src/main/jniLibs/x86_64/libshellzero_core.so" <<'PY'
import struct, sys
for path in sys.argv[1:]:
    with open(path, "rb") as f:
        eh = f.read(64)
        if eh[:4] != b"\x7fELF" or eh[4] != 2:
            raise SystemExit(f"Not a 64-bit ELF: {path}")
        e_phoff = struct.unpack("<Q", eh[32:40])[0]
        e_phentsize, e_phnum = struct.unpack("<HH", eh[54:58])
        f.seek(e_phoff)
        load_aligns = []
        for _ in range(e_phnum):
            ph = f.read(e_phentsize)
            p_type, _flags, _off, _vaddr, _paddr, _filesz, _memsz, p_align = struct.unpack("<IIQQQQQQ", ph[:56])
            if p_type == 1:  # PT_LOAD
                load_aligns.append(p_align)
                if p_align < 16384 or (p_align % 16384) != 0:
                    raise SystemExit(f"FAIL: {path} has PT_LOAD p_align={hex(p_align)} (< 16 KB)")
        if not load_aligns:
            raise SystemExit(f"FAIL: {path} has no PT_LOAD segments")
        print(f"OK 16KB align: {path} -> {[hex(a) for a in load_aligns]}")
PY

echo "==> 3. Build native Android Kotlin app (${MODE})"
cd "${ROOT_DIR}/android"
if [[ "${MODE}" == "release" ]]; then
  if [[ -z "${SHELLZERO_ANDROID_KEYSTORE:-}" && "${ALLOW_UNSIGNED:-0}" != "1" ]]; then
    echo "ERROR: Release builds require SHELLZERO_ANDROID_KEYSTORE (plus SHELLZERO_ANDROID_KEYSTORE_PASS, SHELLZERO_ANDROID_KEY_ALIAS, SHELLZERO_ANDROID_KEY_PASS)." >&2
    echo "       Set ALLOW_UNSIGNED=1 only for local dry-run verification." >&2
    exit 1
  fi
  ./gradlew testReleaseUnitTest assembleRelease bundleRelease
  ls -lh app/build/outputs/apk/release/ app/build/outputs/bundle/release/ 2>/dev/null || true
else
  ./gradlew testDebugUnitTest assembleDebug
  ls -lh app/build/outputs/apk/debug/app-debug.apk
fi
