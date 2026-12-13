#!/usr/bin/env bash
set -euo pipefail

# Packages clean, Store-ready ShellZero browser extension archives into dist/:
#   - dist/shellzero-chrome-edge-<version>.zip  (Chrome Web Store & Edge Add-ons)
#   - dist/shellzero-firefox-<version>.xpi      (Mozilla Firefox Add-ons / AMO)

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXT_DIR="${ROOT_DIR}/extension"
DIST_DIR="${ROOT_DIR}/dist"

# Ensure verified ghostty-vt.wasm and _locales/*/messages.json are synced
"${ROOT_DIR}/vendor/libghostty-vt/fetch.sh" --wasm
node "${ROOT_DIR}/scripts/sync-locales.mjs"

VERSION="$(node -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).version);' "${EXT_DIR}/manifest.json")"

mkdir -p "${DIST_DIR}"
STAGE="$(mktemp -d "${ROOT_DIR}/.tmp/pkg.XXXXXX")"
trap 'rm -rf "${STAGE}"' EXIT

copy_common() {
  local target="$1"
  mkdir -p "${target}"
  cp -R "${EXT_DIR}/src" "${EXT_DIR}/content" "${EXT_DIR}/wasm" "${EXT_DIR}/icons" "${EXT_DIR}/_locales" "${target}/"
  cp "${EXT_DIR}/background.js" "${EXT_DIR}/terminal.html" "${EXT_DIR}/styles.css" "${target}/"
  cp "${ROOT_DIR}/LICENSE" "${target}/LICENSE"
}

# 1. Chrome Web Store & Microsoft Edge Add-ons (.zip)
CHROME_STAGE="${STAGE}/chrome"
copy_common "${CHROME_STAGE}"
cp "${EXT_DIR}/manifest.json" "${CHROME_STAGE}/manifest.json"
CHROME_ZIP="${DIST_DIR}/shellzero-chrome-edge-${VERSION}.zip"
rm -f "${CHROME_ZIP}"
(cd "${CHROME_STAGE}" && zip -qr -9 "${CHROME_ZIP}" .)

# 2. Firefox Add-ons (.xpi)
FF_STAGE="${STAGE}/firefox"
copy_common "${FF_STAGE}"
cp "${EXT_DIR}/manifest.firefox.json" "${FF_STAGE}/manifest.json"
FF_XPI="${DIST_DIR}/shellzero-firefox-${VERSION}.xpi"
rm -f "${FF_XPI}"
(cd "${FF_STAGE}" && zip -qr -9 "${FF_XPI}" .)

echo "Packaged Store archives:"
ls -lh "${CHROME_ZIP}" "${FF_XPI}"
