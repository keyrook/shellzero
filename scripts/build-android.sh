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
if [[ -z "${GRADLE_USER_HOME:-}" && -d "${SHARED_TOOLCHAIN}/gradle" ]]; then
  export GRADLE_USER_HOME="${SHARED_TOOLCHAIN}/gradle"
fi

echo "==> 1. Ensure verified libghostty-vt 1.1.0 WASM is synced"
"${ROOT_DIR}/vendor/libghostty-vt/fetch.sh" --wasm

echo "==> 2. Cross-compile shellzero-mobile Go core (arm64-v8a + x86_64, 16 KB aligned)"
mkdir -p "${ROOT_DIR}/android/app/src/main/jniLibs/arm64-v8a" "${ROOT_DIR}/android/app/src/main/jniLibs/x86_64"
(
  cd "${ROOT_DIR}/core"
  CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" \
    -o "${ROOT_DIR}/android/app/src/main/jniLibs/arm64-v8a/libshellzero_core.so" ./cmd/shellzero-mobile
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" \
    -o "${ROOT_DIR}/android/app/src/main/jniLibs/x86_64/libshellzero_core.so" ./cmd/shellzero-mobile
)
ls -lh "${ROOT_DIR}/android/app/src/main/jniLibs/"*/libshellzero_core.so

echo "==> 3. Build native Android Kotlin app (${MODE})"
cd "${ROOT_DIR}/android"
if [[ "${MODE}" == "release" ]]; then
  ./gradlew assembleRelease bundleRelease
  ls -lh app/build/outputs/apk/release/ app/build/outputs/bundle/release/ 2>/dev/null || true
else
  ./gradlew testDebugUnitTest assembleDebug
  ls -lh app/build/outputs/apk/debug/app-debug.apk
fi
