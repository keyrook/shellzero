// Package capi exports ShellZero's minimal handle-based C ABI for Swift (iOS)
// and Kotlin/JNI (Android) bridges.
package capi

/*
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
*/
import "C"

import (
	"fmt"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/keyrook/shellzero/core/pkg/session"
	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

const coreVersion = "0.1.0"

var (
	nextHandle atomic.Uint64
	sessions   sync.Map // map[uint64]*session.Session
)

func getSession(handle uint64) (*session.Session, bool) {
	v, ok := sessions.Load(handle)
	if !ok {
		return nil, false
	}
	return v.(*session.Session), true
}

//export shellzero_version
func shellzero_version() *C.char {
	return C.CString(fmt.Sprintf("shellzero/%s ghostty-vt/%s", coreVersion, vt.Version()))
}

//export shellzero_string_width
func shellzero_string_width(utf8 *C.char, length C.size_t) C.int32_t {
	if utf8 == nil || length == 0 {
		return 0
	}
	s := C.GoStringN(utf8, C.int(length))
	return C.int32_t(vt.StringWidth(s))
}

//export shellzero_session_new
func shellzero_session_new(cols C.uint16_t, rows C.uint16_t) C.uint64_t {
	s, err := session.New(uint16(cols), uint16(rows), nil, session.Callbacks{})
	if err != nil {
		return 0
	}
	h := nextHandle.Add(1)
	sessions.Store(h, s)
	return C.uint64_t(h)
}

//export shellzero_session_free
func shellzero_session_free(handle C.uint64_t) {
	v, ok := sessions.LoadAndDelete(uint64(handle))
	if !ok {
		return
	}
	_ = v.(*session.Session).Close()
}

//export shellzero_session_feed
func shellzero_session_feed(handle C.uint64_t, data *C.uint8_t, length C.size_t) C.int32_t {
	s, ok := getSession(uint64(handle))
	if !ok {
		return -1
	}
	if data == nil || length == 0 {
		return 0
	}
	buf := C.GoBytes(unsafe.Pointer(data), C.int(length))
	if err := s.Feed(buf); err != nil {
		return -2
	}
	return 0
}

//export shellzero_session_resize
func shellzero_session_resize(handle C.uint64_t, cols C.uint16_t, rows C.uint16_t, cellW C.uint32_t, cellH C.uint32_t) C.int32_t {
	s, ok := getSession(uint64(handle))
	if !ok {
		return -1
	}
	if err := s.Resize(uint16(cols), uint16(rows), uint32(cellW), uint32(cellH)); err != nil {
		return -2
	}
	return 0
}

//export shellzero_session_set_input_mode
func shellzero_session_set_input_mode(handle C.uint64_t, mode C.uint8_t) C.int32_t {
	s, ok := getSession(uint64(handle))
	if !ok {
		return -1
	}
	if mode == 1 {
		s.IME().SetMode(sgunicode.ModeRaw)
	} else {
		s.IME().SetMode(sgunicode.ModeCompose)
	}
	return 0
}

//export shellzero_session_ime_set_composing
func shellzero_session_ime_set_composing(handle C.uint64_t, utf8 *C.char, length C.size_t, cursorRune C.int32_t) C.int32_t {
	s, ok := getSession(uint64(handle))
	if !ok {
		return -1
	}
	var marked string
	if utf8 != nil && length > 0 {
		marked = C.GoStringN(utf8, C.int(length))
	}
	_ = s.SetComposing(marked, int(cursorRune))
	return C.int32_t(s.IME().Preedit().CellWidth)
}

//export shellzero_session_ime_commit
func shellzero_session_ime_commit(handle C.uint64_t, utf8 *C.char, length C.size_t) *C.char {
	s, ok := getSession(uint64(handle))
	if !ok {
		return nil
	}
	var text string
	if utf8 != nil && length > 0 {
		text = C.GoStringN(utf8, C.int(length))
	}
	out := s.IME().CommitText(text)
	return C.CString(string(out))
}

//export shellzero_session_plain_text
func shellzero_session_plain_text(handle C.uint64_t, unwrap C.bool, trim C.bool) *C.char {
	s, ok := getSession(uint64(handle))
	if !ok {
		return nil
	}
	txt, err := s.PlainText(bool(unwrap), bool(trim))
	if err != nil {
		return nil
	}
	return C.CString(txt)
}

//export shellzero_string_free
func shellzero_string_free(s *C.char) {
	if s != nil {
		C.free(unsafe.Pointer(s))
	}
}
