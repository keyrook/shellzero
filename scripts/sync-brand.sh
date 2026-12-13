#!/usr/bin/env bash
set -euo pipefail

# Syncs ShellZero's official brand assets rendered by ../keyrook-brand.
# Edit ../keyrook-brand/src/shellzero.ts and run `npm run render` there first.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRAND_DIR="${KEYROOK_BRAND_DIR:-${ROOT_DIR}/../keyrook-brand}"

if [[ ! -f "${BRAND_DIR}/assets/shellzero-mark.svg" ]]; then
  echo "error: ${BRAND_DIR}/assets/shellzero-mark.svg not found; run 'npm run render' in keyrook-brand" >&2
  exit 1
fi

mkdir -p "${ROOT_DIR}/brand" "${ROOT_DIR}/extension/icons"

cp "${BRAND_DIR}/assets/shellzero-mark.svg" "${ROOT_DIR}/brand/shellzero-mark.svg"
cp "${BRAND_DIR}/assets/shellzero-mark-compact.svg" "${ROOT_DIR}/brand/shellzero-mark-compact.svg"
cp "${BRAND_DIR}/assets/shellzero-mark-512.png" "${ROOT_DIR}/brand/shellzero-mark-512.png"
cp "${BRAND_DIR}/assets/keyrook-mark.svg" "${ROOT_DIR}/brand/keyrook-mark.svg"
cp "${BRAND_DIR}/assets/keyrook-mark-on-dark.svg" "${ROOT_DIR}/brand/keyrook-mark-on-dark.svg"

for size in 16 32 48 128; do
  cp "${BRAND_DIR}/assets/shellzero-icon-${size}.png" "${ROOT_DIR}/extension/icons/icon-${size}.png"
done

if command -v git >/dev/null 2>&1 && git -C "${BRAND_DIR}" rev-parse HEAD >/dev/null 2>&1; then
  git -C "${BRAND_DIR}" rev-parse HEAD > "${ROOT_DIR}/brand/FROM"
fi

echo "Synced ShellZero brand assets from ${BRAND_DIR} ($(cat "${ROOT_DIR}/brand/FROM" 2>/dev/null || echo local))"
ls -lh "${ROOT_DIR}/extension/icons/" "${ROOT_DIR}/brand/"
