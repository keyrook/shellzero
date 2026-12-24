#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Ensure prebuilt libghostty-vt (Apple XCFramework + WASM) is present and verified.
if [[ "$(uname -s)" == "Darwin" ]]; then
  "${ROOT_DIR}/vendor/libghostty-vt/fetch.sh" --all
else
  "${ROOT_DIR}/vendor/libghostty-vt/fetch.sh" --wasm
fi

cd "${ROOT_DIR}/core"
echo "==> go vet"
go vet ./...

echo "==> go test -race -count=1"
go test -race -count=1 -v ./...

mkdir -p "${ROOT_DIR}/.tmp"

echo "==> build shellzero-host & mock-ssh (stripped)"
go build -ldflags="-s -w" -o "${ROOT_DIR}/.tmp/shellzero-host" ./cmd/shellzero-host
go build -ldflags="-s -w" -o "${ROOT_DIR}/.tmp/mock-ssh" ./cmd/mock-ssh
ls -lh "${ROOT_DIR}/.tmp/shellzero-host" "${ROOT_DIR}/.tmp/mock-ssh"

echo "==> build C-ABI static archive (libshellzero.a)"
go build -ldflags="-s -w" -buildmode=c-archive -o "${ROOT_DIR}/.tmp/libshellzero.a" ./cmd/libshellzero
ls -lh "${ROOT_DIR}/.tmp/libshellzero.a"

echo "==> verify C caller links against shellzero.h + libshellzero.a"
cat > "${ROOT_DIR}/.tmp/capi_smoke.c" <<'EOF'
#include <stdio.h>
#include <string.h>
#include "shellzero.h"

int main(void) {
    char* ver = shellzero_version();
    if (!ver || strstr(ver, "ghostty-vt/1.1.0") == NULL) {
        fprintf(stderr, "bad version: %s\n", ver ? ver : "(null)");
        return 1;
    }
    printf("C ABI version: %s\n", ver);
    shellzero_string_free(ver);

    uint64_t h = shellzero_session_new(80, 24);
    if (h == 0) return 2;

    const char* nfd = "e\xcc\x82\xcc\xa3"; /* NFD 'ệ' */
    char* nfc = shellzero_session_ime_commit(h, nfd, strlen(nfd));
    if (!nfc || strcmp(nfc, "\xe1\xbb\x87") != 0) {
        fprintf(stderr, "NFC commit mismatch\n");
        return 3;
    }
    shellzero_string_free(nfc);

    const char* msg = "ShellZero Tiếng Việt 中文 🇻🇳";
    if (shellzero_session_feed(h, (const uint8_t*)msg, strlen(msg)) != 0) return 4;
    char* pt = shellzero_session_plain_text(h, true, true);
    if (!pt || strcmp(pt, msg) != 0) {
        fprintf(stderr, "plain_text mismatch: %s\n", pt ? pt : "(null)");
        return 5;
    }
    printf("C ABI screen: %s\n", pt);
    shellzero_string_free(pt);
    shellzero_session_free(h);
    return 0;
}
EOF

if [[ "$(uname -s)" == "Darwin" ]]; then
  cc -O2 -I"${ROOT_DIR}/core/capi" \
    "${ROOT_DIR}/.tmp/capi_smoke.c" \
    "${ROOT_DIR}/.tmp/libshellzero.a" \
    "${ROOT_DIR}/vendor/libghostty-vt/dist/ghostty-vt.xcframework/macos-arm64_x86_64/libghostty-vt.a" \
    -framework CoreFoundation -framework Security -lpthread \
    -o "${ROOT_DIR}/.tmp/capi_smoke"
  "${ROOT_DIR}/.tmp/capi_smoke"
fi

echo "==> extension WASM + IME + live shellzero-host WebSocket tests"
node --test "${ROOT_DIR}/tests/extension/extension.test.mjs"

echo "All ShellZero checks passed."
