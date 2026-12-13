// Package session connects a pluggable Transport (SSH, Mosh, Android local PTY,
// or iOS WASI shell) to libghostty-vt and ShellZero's multilingual IME controller.
package session

import (
	"errors"
	"io"
	"sync"

	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

// Transport abstracts the underlying shell I/O channel (SSH2, Mosh, local PTY, WASI).
type Transport interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}

// Callbacks receive asynchronous notifications for native iOS/Android UI updates.
type Callbacks struct {
	OnDirty func()
	OnTitle func(title string)
	OnClose func(err error)
}

// Session represents one live terminal tab/pane.
type Session struct {
	term      *vt.Terminal
	ime       *sgunicode.IMEController
	transport Transport
	cb        Callbacks

	mu        sync.Mutex
	lastTitle string
	closed    bool
	done      chan struct{}
}

// New creates a Session backed by libghostty-vt (Mode 2027 enabled) and an
// optional Transport. When transport is non-nil, a background reader pump feeds
// incoming bytes directly into the VT state machine.
func New(cols, rows uint16, transport Transport, cb Callbacks) (*Session, error) {
	term, err := vt.NewTerminal(cols, rows)
	if err != nil {
		return nil, err
	}
	ime := sgunicode.NewIMEController(vt.StringWidth)

	s := &Session{
		term:      term,
		ime:       ime,
		transport: transport,
		cb:        cb,
		done:      make(chan struct{}),
	}

	if transport != nil {
		go s.readLoop()
	} else {
		close(s.done)
	}
	return s, nil
}

func (s *Session) readLoop() {
	defer close(s.done)
	buf := make([]byte, 16*1024)
	for {
		n, err := s.transport.Read(buf)
		if n > 0 {
			_ = s.Feed(buf[:n])
		}
		if err != nil {
			if s.cb.OnClose != nil {
				if errors.Is(err, io.EOF) {
					s.cb.OnClose(nil)
				} else {
					s.cb.OnClose(err)
				}
			}
			return
		}
	}
}

// Feed injects raw VT/UTF-8 bytes into the terminal emulator (used by the
// transport pump, local bridges, and headless tests).
func (s *Session) Feed(data []byte) error {
	if err := s.term.Write(data); err != nil {
		return err
	}
	if s.cb.OnTitle != nil {
		if title, err := s.term.Title(); err == nil {
			s.mu.Lock()
			changed := title != s.lastTitle
			if changed {
				s.lastTitle = title
			}
			s.mu.Unlock()
			if changed {
				s.cb.OnTitle(title)
			}
		}
	}
	if s.cb.OnDirty != nil {
		s.cb.OnDirty()
	}
	return nil
}

// Resize resizes both the VT grid (reflowing lines) and the remote/local PTY.
func (s *Session) Resize(cols, rows uint16, cellW, cellH uint32) error {
	if err := s.term.Resize(cols, rows, cellW, cellH); err != nil {
		return err
	}
	if s.transport != nil {
		if err := s.transport.Resize(cols, rows); err != nil {
			return err
		}
	}
	if s.cb.OnDirty != nil {
		s.cb.OnDirty()
	}
	return nil
}

// IME returns the session's multilingual IME pre-edit controller.
func (s *Session) IME() *sgunicode.IMEController {
	return s.ime
}

// SetComposing updates the mobile IME pre-edit buffer and writes to the
// transport immediately only when in ModeRaw.
func (s *Session) SetComposing(marked string, cursorRune int) error {
	out := s.ime.SetComposing(marked, cursorRune)
	if len(out) > 0 {
		return s.writeTransport(out)
	}
	if s.cb.OnDirty != nil {
		s.cb.OnDirty()
	}
	return nil
}

// CommitText commits IME text as canonical UTF-8 NFC to the transport.
func (s *Session) CommitText(text string) error {
	out := s.ime.CommitText(text)
	if len(out) == 0 {
		return nil
	}
	return s.writeTransport(out)
}

// Backspace deletes inside the local pre-edit overlay if composing, otherwise
// sends DEL (0x7f) to the transport.
func (s *Session) Backspace() error {
	out, handled := s.ime.Backspace()
	if handled {
		if s.cb.OnDirty != nil {
			s.cb.OnDirty()
		}
		return nil
	}
	return s.writeTransport(out)
}

// SendRawKey sends a raw escape/control key sequence, optionally flushing any
// in-progress IME syllable first.
func (s *Session) SendRawKey(seq []byte, flushPreedit bool) error {
	out := s.ime.RawKey(seq, flushPreedit)
	if len(out) == 0 {
		return nil
	}
	return s.writeTransport(out)
}

func (s *Session) writeTransport(data []byte) error {
	if s.transport == nil {
		return nil
	}
	_, err := s.transport.Write(data)
	return err
}

// Terminal exposes the underlying libghostty-vt terminal for rendering & queries.
func (s *Session) Terminal() *vt.Terminal {
	return s.term
}

// Snapshot returns the latest rendered viewport frame.
func (s *Session) Snapshot() (*vt.RenderSnapshot, error) {
	return s.term.Snapshot()
}

// PlainText returns the active screen formatted as UTF-8 plain text.
func (s *Session) PlainText(unwrap, trim bool) (string, error) {
	return s.term.PlainText(unwrap, trim)
}

// Done is closed when the transport reader loop exits.
func (s *Session) Done() <-chan struct{} {
	return s.done
}

// Close closes the transport (if any), waits for the reader loop, and frees VT memory.
func (s *Session) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.mu.Unlock()

	if s.transport != nil {
		_ = s.transport.Close()
		<-s.done
	}
	return s.term.Close()
}
