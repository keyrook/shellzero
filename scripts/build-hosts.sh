#!/usr/bin/env bash
set -euo pipefail

# Cross-builds stripped shellzero-host binaries for macOS, Linux, and Windows
# (zero CGO required) and writes dist/hosts/SHA256SUMS.
#
# Usage:
#   ./scripts/build-hosts.sh          # build all 5 OS/arch targets
#   ./scripts/build-hosts.sh --local  # build current OS/arch only

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/dist/hosts"
mkdir -p "${OUT_DIR}"

build_one() {
  local goos="$1"
  local goarch="$2"
  local ext=""
  if [[ "${goos}" == "windows" ]]; then
    ext=".exe"
  fi
  local out="${OUT_DIR}/shellzero-host-${goos}-${goarch}${ext}"
  echo "Building ${out}..."
  (cd "${ROOT_DIR}/core" && GOOS="${goos}" GOARCH="${goarch}" CGO_ENABLED=0 go build -ldflags="-s -w" -o "${out}" ./cmd/shellzero-host)
}

if [[ "${1:-}" == "--local" ]]; then
  build_one "$(go env GOOS)" "$(go env GOARCH)"
else
  build_one darwin arm64
  build_one darwin amd64
  build_one linux amd64
  build_one linux arm64
  build_one windows amd64
fi

(
  cd "${OUT_DIR}"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 shellzero-host-* > SHA256SUMS
  else
    sha256sum shellzero-host-* > SHA256SUMS
  fi
)

ls -lh "${OUT_DIR}"
