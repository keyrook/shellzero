package capi

/*
#include <stdbool.h>
#include <stdlib.h>
*/
import "C"
import "unsafe"

// Go wrappers around the exported C ABI functions so Go tests can exercise
// the exact exported C symbols without importing "C" inside *_test.go files.

func callVersion() string {
	p := shellzero_version()
	if p == nil {
		return ""
	}
	defer shellzero_string_free(p)
	return C.GoString(p)
}

func callStringWidth(s string) int32 {
	cs := C.CString(s)
	defer C.free(unsafe.Pointer(cs))
	return int32(shellzero_string_width(cs, C.size_t(len(s))))
}

func callSessionNew(cols, rows uint16) uint64 {
	return uint64(shellzero_session_new(C.uint16_t(cols), C.uint16_t(rows)))
}

func callSessionFree(h uint64) {
	shellzero_session_free(C.uint64_t(h))
}

func callSessionFeed(h uint64, data []byte) int32 {
	if len(data) == 0 {
		return int32(shellzero_session_feed(C.uint64_t(h), nil, 0))
	}
	return int32(shellzero_session_feed(C.uint64_t(h), (*C.uint8_t)(unsafe.Pointer(&data[0])), C.size_t(len(data))))
}

func callSessionSetComposing(h uint64, s string, cursor int32) int32 {
	cs := C.CString(s)
	defer C.free(unsafe.Pointer(cs))
	return int32(shellzero_session_ime_set_composing(C.uint64_t(h), cs, C.size_t(len(s)), C.int32_t(cursor)))
}

func callSessionCommit(h uint64, s string) string {
	cs := C.CString(s)
	defer C.free(unsafe.Pointer(cs))
	p := shellzero_session_ime_commit(C.uint64_t(h), cs, C.size_t(len(s)))
	if p == nil {
		return ""
	}
	defer shellzero_string_free(p)
	return C.GoString(p)
}

func callSessionPlainText(h uint64, unwrap, trim bool) string {
	p := shellzero_session_plain_text(C.uint64_t(h), C.bool(unwrap), C.bool(trim))
	if p == nil {
		return ""
	}
	defer shellzero_string_free(p)
	return C.GoString(p)
}
