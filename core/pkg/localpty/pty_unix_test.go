//go:build darwin || linux

package localpty_test

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/keyrook/shellzero/core/pkg/localpty"
)

func TestLocalPTYUTF8OutputAndResize(t *testing.T) {
	p, err := localpty.Start(localpty.Options{
		Shell: "/bin/sh",
		Args:  []string{"-c", "printf 'ShellZero Tiếng Việt 中文 🇻🇳\\n'; exit 0"},
		Cols:  80,
		Rows:  24,
	})
	if err != nil {
		t.Fatalf("localpty.Start: %v", err)
	}
	defer p.Close()

	_ = p.Resize(100, 30)

	done := make(chan string, 1)
	go func() {
		var out bytes.Buffer
		buf := make([]byte, 1024)
		for {
			n, err := p.Read(buf)
			if n > 0 {
				out.Write(buf[:n])
			}
			if err != nil {
				break
			}
		}
		done <- out.String()
	}()

	select {
	case got := <-done:
		if !strings.Contains(got, "ShellZero Tiếng Việt 中文 🇻🇳") {
			t.Fatalf("unexpected local PTY output: %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out reading from local PTY")
	}
}
