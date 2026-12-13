package hostproto_test

import (
	"bytes"
	"encoding/base64"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/keyrook/shellzero/core/pkg/hostproto"
)

func TestNativeMessagingFramingRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	orig := hostproto.Outgoing{
		Type:         "hello_ok",
		Version:      hostproto.HostVersion,
		DefaultShell: "/bin/zsh",
	}
	if err := hostproto.WriteNativeMessage(&buf, orig); err != nil {
		t.Fatalf("WriteNativeMessage: %v", err)
	}
	// Verify framing decodes cleanly with Incoming reader shape.
	msg, err := hostproto.ReadNativeMessage(&buf)
	if err != nil {
		t.Fatalf("ReadNativeMessage: %v", err)
	}
	if msg.Type != "hello_ok" {
		t.Fatalf("expected type hello_ok, got %q", msg.Type)
	}
}

func TestRouterLocalSessionMultilingualEcho(t *testing.T) {
	var (
		mu       sync.Mutex
		opened   bool
		helloOK  bool
		outBytes bytes.Buffer
	)
	gotEcho := make(chan struct{}, 1)

	router := hostproto.NewRouter(func(msg hostproto.Outgoing) error {
		mu.Lock()
		defer mu.Unlock()
		switch msg.Type {
		case "hello_ok":
			helloOK = true
		case "opened":
			if msg.ID == "s1" && msg.Kind == "local" {
				opened = true
			}
		case "output":
			raw, err := base64.StdEncoding.DecodeString(msg.Data)
			if err == nil {
				outBytes.Write(raw)
				if strings.Contains(outBytes.String(), "SHELLZERO_VI_OK_Phượng_中文_🇻🇳") {
					select {
					case gotEcho <- struct{}{}:
					default:
					}
				}
			}
		}
		return nil
	})
	defer router.CloseAll()

	router.Handle(hostproto.Incoming{Type: "hello"})
	router.Handle(hostproto.Incoming{
		Type:  "open_local",
		ID:    "s1",
		Cols:  80,
		Rows:  24,
		Shell: "/bin/sh",
	})
	router.Handle(hostproto.Incoming{
		Type: "resize",
		ID:   "s1",
		Cols: 100,
		Rows: 30,
	})
	cmd := "printf 'SHELLZERO_VI_OK_Phượng_中文_🇻🇳\\n'\n"
	router.Handle(hostproto.Incoming{
		Type: "input",
		ID:   "s1",
		Data: base64.StdEncoding.EncodeToString([]byte(cmd)),
	})

	select {
	case <-gotEcho:
	case <-time.After(5 * time.Second):
		mu.Lock()
		t.Fatalf("timed out waiting for local shell echo; opened=%v hello=%v output=%q", opened, helloOK, outBytes.String())
		mu.Unlock()
	}

	router.Handle(hostproto.Incoming{Type: "close", ID: "s1"})
}
