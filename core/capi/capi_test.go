package capi

import (
	"strings"
	"testing"
)

func TestCABIHandleLifecycleAndIME(t *testing.T) {
	verStr := callVersion()
	if !strings.Contains(verStr, "shellzero/") || !strings.Contains(verStr, "ghostty-vt/1.1.0") {
		t.Fatalf("unexpected version string: %q", verStr)
	}

	h := callSessionNew(80, 24)
	if h == 0 {
		t.Fatal("shellzero_session_new failed")
	}
	defer callSessionFree(h)

	// Measure multilingual width via C ABI
	if w := callStringWidth("Nguyễn 中文 🇻🇳"); w != 14 {
		t.Fatalf("shellzero_string_width = %d, want 14", w)
	}

	// Test IME preedit + NFC commit via C ABI
	if pw := callSessionSetComposing(h, "ắn", 2); pw != 2 {
		t.Fatalf("preedit width = %d, want 2", pw)
	}

	if got := callSessionCommit(h, "e\u0302\u0323"); got != "ệ" {
		t.Fatalf("ime_commit NFC mismatch: got %q (%x), want \"ệ\"", got, []byte(got))
	}

	// Feed UTF-8 bytes into VT and read plain text back via C ABI
	msg := "ShellZero Tiếng Việt 🇻🇳"
	if rc := callSessionFeed(h, []byte(msg)); rc != 0 {
		t.Fatalf("shellzero_session_feed rc = %d", rc)
	}
	if got := callSessionPlainText(h, true, true); got != msg {
		t.Fatalf("plain_text mismatch: got %q, want %q", got, msg)
	}
}
