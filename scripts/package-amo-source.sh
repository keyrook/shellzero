#!/usr/bin/env bash
set -euo pipefail

# Packages a clean, reproducible source archive for Firefox Add-ons (AMO) review:
#   dist/shellzero-source-<version>.tar.gz
# Contains zero build artifacts, zero node_modules, and full instructions to
# reproduce dist/shellzero-firefox-<version>.xpi byte-for-byte.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist"
VERSION="$(node -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).version);' "${ROOT_DIR}/extension/manifest.json")"
OUT="${DIST_DIR}/shellzero-source-${VERSION}.tar.gz"

mkdir -p "${DIST_DIR}"
STAGE="$(mktemp -d "${ROOT_DIR}/.tmp/amo-src.XXXXXX")"
trap 'rm -rf "${STAGE}"' EXIT

PKG_DIR="${STAGE}/shellzero-${VERSION}"
mkdir -p "${PKG_DIR}"

# Export tracked source tree via git archive (guarantees zero untracked/local secrets)
git -C "${ROOT_DIR}" archive HEAD | tar -x -C "${PKG_DIR}"

cat > "${PKG_DIR}/AMO_BUILD.md" <<EOF
# Reproducing ShellZero Firefox Add-on (v${VERSION})

ShellZero uses zero JS bundlers, zero transpilers, and zero \`node_modules\`.
All JavaScript, CSS, HTML, and 52 UI locale files are shipped directly in readable ES module source form.

## Prerequisites
- Node.js >= 22 (for locale sync and tests)
- \`curl\`, \`shasum\` / \`sha256sum\`, \`zip\`

## Build Steps
\`\`\`bash
# 1. Fetch official SHA-256 verified MIT libghostty-vt 1.1.0 WASM artifact:
./vendor/libghostty-vt/fetch.sh --wasm

# 2. Sync MV3 _locales/*/messages.json and package extension:
./scripts/package-extension.sh

# Output matches submitted XPI:
#   dist/shellzero-firefox-${VERSION}.xpi
\`\`\`

## Verification
\`\`\`bash
node --test tests/extension/extension.test.mjs
\`\`\`
EOF

rm -f "${OUT}"
tar -C "${STAGE}" -czf "${OUT}" "shellzero-${VERSION}"
echo "Packaged AMO source archive:"
ls -lh "${OUT}"
