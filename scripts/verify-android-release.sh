#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AAB="${ROOT_DIR}/android/app/build/outputs/bundle/release/app-release.aab"
APK="${ROOT_DIR}/android/app/build/outputs/apk/release/app-release.apk"
PIN_FILE="${ROOT_DIR}/android/upload-certificate.sha256"

BUILD_TOOLS_DIR="$(ls -d "${ANDROID_HOME}/build-tools/"* | sort -V | tail -n 1)"
AAPT2="${BUILD_TOOLS_DIR}/aapt2"
APKSIGNER="${BUILD_TOOLS_DIR}/apksigner"

test -f "${AAB}" || { echo "FAIL: Missing ${AAB}" >&2; exit 1; }
test -f "${APK}" || { echo "FAIL: Missing ${APK}" >&2; exit 1; }
test -f "${PIN_FILE}" || { echo "FAIL: Missing ${PIN_FILE}" >&2; exit 1; }

EXPECTED_SHA="$(tr -d '[:space:]' < "${PIN_FILE}" | tr '[:lower:]' '[:upper:]')"
echo "==> Expected upload cert SHA-256: ${EXPECTED_SHA}"

echo "==> 1. Verify AAB signing certificate matches pinned upload-certificate.sha256"
jarsigner -verify "${AAB}" | grep -q "jar verified." || { echo "FAIL: jarsigner -verify failed on ${AAB}" >&2; exit 1; }
AAB_SHA="$(keytool -printcert -jarfile "${AAB}" | awk '/SHA256:/ {print $2; exit}' | tr '[:lower:]' '[:upper:]')"
echo "    AAB cert SHA-256: ${AAB_SHA}"
if [[ "${AAB_SHA}" != "${EXPECTED_SHA}" ]]; then
  echo "FAIL: AAB signing cert (${AAB_SHA}) != pinned (${EXPECTED_SHA})" >&2
  exit 1
fi

echo "==> 2. Verify APK signing certificate matches pinned upload-certificate.sha256"
APK_CERT_OUT="$("${APKSIGNER}" verify --print-certs "${APK}")"
APK_HEX="$(printf '%s\n' "${APK_CERT_OUT}" | awk '/certificate SHA-256 digest:/ {print $NF; exit}' | tr '[:lower:]' '[:upper:]')"
APK_SHA="$(printf '%s' "${APK_HEX}" | sed 's/../&:/g; s/:$//')"
echo "    APK cert SHA-256: ${APK_SHA}"
if [[ "${APK_SHA}" != "${EXPECTED_SHA}" ]]; then
  echo "FAIL: APK signing cert (${APK_SHA}) != pinned (${EXPECTED_SHA})" >&2
  exit 1
fi

echo "==> 3. Verify package metadata, API 36 targetSdk, non-debuggable, and exact allowed permissions"
BADGING="$("${AAPT2}" dump badging "${APK}")"
echo "${BADGING}" | grep -q "package: name='com.keyrook.shellzero'" || { echo "FAIL: Wrong package name" >&2; exit 1; }
echo "${BADGING}" | grep -q "sdkVersion:'26'" || { echo "FAIL: Expected minSdk 26" >&2; exit 1; }
echo "${BADGING}" | grep -q "targetSdkVersion:'36'" || { echo "FAIL: Expected targetSdk 36" >&2; exit 1; }
if echo "${BADGING}" | grep -q "application-debuggable"; then
  echo "FAIL: Release build MUST NOT be debuggable" >&2
  exit 1
fi

ALLOWED_PERMS=(
  "android.permission.INTERNET"
  "android.permission.FOREGROUND_SERVICE"
  "android.permission.FOREGROUND_SERVICE_SPECIAL_USE"
  "android.permission.POST_NOTIFICATIONS"
  "android.permission.USE_BIOMETRIC"
  "android.permission.USE_FINGERPRINT"
  "com.keyrook.shellzero.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
)

while IFS= read -r perm; do
  [[ -z "${perm}" ]] && continue
  ok=0
  for allowed in "${ALLOWED_PERMS[@]}"; do
    if [[ "${perm}" == "${allowed}" ]]; then
      ok=1
      break
    fi
  done
  if [[ "${ok}" != "1" ]]; then
    echo "FAIL: Unexpected permission in release manifest: ${perm}" >&2
    exit 1
  fi
  echo "    Allowed permission: ${perm}"
done < <(echo "${BADGING}" | sed -n "s/^uses-permission: name='\([^']*\)'.*/\1/p")

echo "==> 4. Verify 13 complete locales are bundled in APK"
LOCALES_LINE="$(echo "${BADGING}" | grep "^locales:" || true)"
echo "    ${LOCALES_LINE}"
for loc in ar de es fr hi ja ko pt-BR ru vi zh-CN zh-TW; do
  echo "${LOCALES_LINE}" | grep -q "'${loc}'" || { echo "FAIL: Missing locale ${loc} in release build" >&2; exit 1; }
done

echo "==> 5. Record release checksums"
(
  cd "${ROOT_DIR}/android/app/build/outputs/bundle/release"
  sha256sum app-release.aab ../../apk/release/app-release.apk > SHA256SUMS.txt
  cat SHA256SUMS.txt
)
echo "ALL GOOGLE PLAY RELEASE GATES PASSED!"
