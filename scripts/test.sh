#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Ensure prebuilt libghostty-vt is present on macOS.
if [[ "$(uname -s)" == "Darwin" ]]; then
  "${ROOT_DIR}/vendor/libghostty-vt/fetch.sh"
fi

cd "${ROOT_DIR}/core"
echo "==> go vet"
go vet ./...

echo "==> go test -race -count=1"
go test -race -count=1 -v ./...

echo "==> build C-ABI static archive (libshellgo.a)"
mkdir -p "${ROOT_DIR}/.tmp"
go build -ldflags="-s -w" -buildmode=c-archive -o "${ROOT_DIR}/.tmp/libshellgo.a" ./cmd/libshellgo
ls -lh "${ROOT_DIR}/.tmp/libshellgo.a"

echo "==> verify C caller links against shellgo.h + libshellgo.a"
cat > "${ROOT_DIR}/.tmp/capi_smoke.c" <<'EOF'
#include <stdio.h>
#include <string.h>
#include "shellgo.h"

int main(void) {
    char* ver = shellgo_version();
    if (!ver || strstr(ver, "ghostty-vt/1.1.0") == NULL) {
        fprintf(stderr, "bad version: %s\n", ver ? ver : "(null)");
        return 1;
    }
    printf("C ABI version: %s\n", ver);
    shellgo_string_free(ver);

    uint64_t h = shellgo_session_new(80, 24);
    if (h == 0) return 2;

    const char* nfd = "e\xcc\x82\xcc\xa3"; /* NFD 'ệ' */
    char* nfc = shellgo_session_ime_commit(h, nfd, strlen(nfd));
    if (!nfc || strcmp(nfc, "\xe1\xbb\x87") != 0) {
        fprintf(stderr, "NFC commit mismatch\n");
        return 3;
    }
    shellgo_string_free(nfc);

    const char* msg = "ShellGo Tiếng Việt 中文 🇻🇳";
    if (shellgo_session_feed(h, (const uint8_t*)msg, strlen(msg)) != 0) return 4;
    char* pt = shellgo_session_plain_text(h, true, true);
    if (!pt || strcmp(pt, msg) != 0) {
        fprintf(stderr, "plain_text mismatch: %s\n", pt ? pt : "(null)");
        return 5;
    }
    printf("C ABI screen: %s\n", pt);
    shellgo_string_free(pt);
    shellgo_session_free(h);
    return 0;
}
EOF

if [[ "$(uname -s)" == "Darwin" ]]; then
  cc -O2 -I"${ROOT_DIR}/core/capi" \
    "${ROOT_DIR}/.tmp/capi_smoke.c" \
    "${ROOT_DIR}/.tmp/libshellgo.a" \
    "${ROOT_DIR}/vendor/libghostty-vt/dist/ghostty-vt.xcframework/macos-arm64_x86_64/libghostty-vt.a" \
    -framework CoreFoundation -framework Security -lpthread \
    -o "${ROOT_DIR}/.tmp/capi_smoke"
  "${ROOT_DIR}/.tmp/capi_smoke"
fi

echo "All ShellGo Phase 0 checks passed."
