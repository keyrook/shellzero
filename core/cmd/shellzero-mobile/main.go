// Command shellzero-mobile is ShellZero's ultra-lightweight native mobile engine
// binary (packaged as libshellzero_core.so on Android).
//
// It runs official libghostty-vt 1.1.0 (DEC Mode 2027 grapheme clustering,
// TrueColor, alternate screen, reflow, scrollback search), real local POSIX PTY
// (/system/bin/sh on Android), native SSH2 (Ed25519/RSA/ECDSA, ProxyJump, TOFU
// host-key verification, mobile keepalives), and OpenSSH Ed25519 key generation
// over private stdin/stdout 4-byte length-prefixed JSON frames — zero open TCP
// ports, zero WebView, zero telemetry.
package main

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/localpty"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

const (
	coreVersion    = "0.1.0"
	maxFrameBytes  = 4 * 1024 * 1024 // 4 MiB safety cap
	frameCoalesce  = 16 * time.Millisecond
	maxOSC52Bytes  = 512 * 1024
)

type Incoming struct {
	Type             string `json:"type"`
	ID               string `json:"id,omitempty"`
	Cols             uint16 `json:"cols,omitempty"`
	Rows             uint16 `json:"rows,omitempty"`
	CellW            uint32 `json:"cell_w,omitempty"`
	CellH            uint32 `json:"cell_h,omitempty"`
	Shell            string `json:"shell,omitempty"`
	Home             string `json:"home,omitempty"`
	TmpDir           string `json:"tmpdir,omitempty"`
	Data             string `json:"data,omitempty"` // base64 bytes
	Text             string `json:"text,omitempty"` // UTF-8 NFC text for direct IME commit
	Host             string `json:"host,omitempty"`
	Port             int    `json:"port,omitempty"`
	User             string `json:"user,omitempty"`
	Password         string `json:"password,omitempty"`
	PrivateKeyPEM    string `json:"private_key_pem,omitempty"`
	KeyPassphrase    string `json:"key_passphrase,omitempty"`
	ProxyJump        string `json:"proxy_jump,omitempty"`
	TrustFingerprint string `json:"trust_fingerprint,omitempty"`
	SaveHostKey      bool   `json:"save_host_key,omitempty"`
	KnownHostsPath   string `json:"known_hosts_path,omitempty"`
	ScrollTag        string `json:"scroll_tag,omitempty"` // "top", "bottom", "delta"
	Delta            int32  `json:"delta,omitempty"`
	Action           string `json:"action,omitempty"` // search: "start"|"next"|"prev"|"clear"
	Query            string `json:"query,omitempty"`
	Comment          string `json:"comment,omitempty"`
}

// CompactCell is a space-efficient cell payload for native Kotlin/Swift canvas drawing.
// Trailing empty default cells on each row are omitted to keep frames tiny (~2-6 KB).
type CompactCell struct {
	G  string `json:"g,omitempty"`  // UTF-8 grapheme cluster
	W  uint8  `json:"w,omitempty"`  // 0=narrow, 1=double, 2=spacerTail, 3=spacerHead
	F  uint16 `json:"f,omitempty"`  // style bitmask (bits 0..7 + underline<<8)
	FG uint32 `json:"fg,omitempty"` // 0 = default, else 0x01RRGGBB
	BG uint32 `json:"bg,omitempty"` // 0 = default, else 0x01RRGGBB
	UL uint32 `json:"ul,omitempty"` // 0 = default, else 0x01RRGGBB
}

type FrameCursor struct {
	X        uint16 `json:"x"`
	Y        uint16 `json:"y"`
	Visible  bool   `json:"visible"`
	Blinking bool   `json:"blinking"`
	WideTail bool   `json:"wide_tail"`
}

type FrameScrollbar struct {
	Total    uint64 `json:"total"`
	Offset   uint64 `json:"offset"`
	Len      uint64 `json:"len"`
	AtBottom bool   `json:"at_bottom"`
}

type FrameModes struct {
	AltScreen      bool `json:"alt_screen"`
	AppCursor      bool `json:"app_cursor"`
	BracketedPaste bool `json:"bracketed_paste"`
	MouseTracking  bool `json:"mouse_tracking"`
	MouseSGR       bool `json:"mouse_sgr"`
}

type Outgoing struct {
	Type          string          `json:"type"`
	ID            string          `json:"id,omitempty"`
	Version       string          `json:"version,omitempty"`
	VTVersion     string          `json:"vt_version,omitempty"`
	DefaultShell  string          `json:"default_shell,omitempty"`
	Kind          string          `json:"kind,omitempty"`
	Label         string          `json:"label,omitempty"`
	Message       string          `json:"message,omitempty"`
	Reason        string          `json:"reason,omitempty"`
	Host          string          `json:"host,omitempty"`
	Fingerprint   string          `json:"fingerprint,omitempty"`
	KeyType       string          `json:"key_type,omitempty"`
	PrivatePEM    string          `json:"private_pem,omitempty"`
	PublicKey     string          `json:"public_key,omitempty"`
	Text          string          `json:"text,omitempty"`
	Cols          uint16          `json:"cols,omitempty"`
	Rows          uint16          `json:"rows,omitempty"`
	Cursor        *FrameCursor    `json:"cursor,omitempty"`
	Scrollbar     *FrameScrollbar `json:"scrollbar,omitempty"`
	Modes         *FrameModes     `json:"modes,omitempty"`
	Title         string          `json:"title,omitempty"`
	Grid          [][]CompactCell `json:"grid,omitempty"`
	SearchTotal   int             `json:"search_total,omitempty"`
	SearchIndex   int             `json:"search_index,omitempty"`
}

type liveTransport interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}

type mobileSession struct {
	id         string
	kind       string
	label      string
	term       *vt.Terminal
	transport  liveTransport
	playground *playgroundShell
	sendFn     func(Outgoing)

	mu         sync.Mutex
	dirty      bool
	closed     bool
	osc52Carry string
	lastTitle  string
	dirtyCh    chan struct{}
	stopCh     chan struct{}
}

func newMobileSession(id, kind, label string, cols, rows uint16, tr liveTransport, pg *playgroundShell, sendFn func(Outgoing)) (*mobileSession, error) {
	if cols < 2 {
		cols = 48
	}
	if rows < 2 {
		rows = 24
	}
	term, err := vt.NewTerminal(cols, rows)
	if err != nil {
		return nil, err
	}
	s := &mobileSession{
		id:         id,
		kind:       kind,
		label:      label,
		term:       term,
		transport:  tr,
		playground: pg,
		sendFn:     sendFn,
		dirtyCh:    make(chan struct{}, 1),
		stopCh:     make(chan struct{}),
	}
	go s.renderLoop()
	if tr != nil {
		go s.readLoop()
	}
	return s, nil
}

func (s *mobileSession) markDirty() {
	select {
	case s.dirtyCh <- struct{}{}:
	default:
	}
}

func (s *mobileSession) renderLoop() {
	for {
		select {
		case <-s.stopCh:
			return
		case <-s.dirtyCh:
			// Brief coalesce window to cap at ~60 Hz during high-throughput output.
			timer := time.NewTimer(frameCoalesce)
			select {
			case <-s.stopCh:
				timer.Stop()
				return
			case <-timer.C:
			}
			s.emitFrame()
		}
	}
}

func (s *mobileSession) feedBytes(raw []byte) {
	if len(raw) == 0 {
		return
	}
	_ = s.term.Write(raw)
	s.scanQueriesAndOSC52(raw)
	s.markDirty()
}

var csiQueryRe = regexp.MustCompile(`\x1b\[(\?(\d+)\$p|>0?c|0?c|5n|6n)`)

func (s *mobileSession) scanQueriesAndOSC52(raw []byte) {
	hasEsc := false
	for _, b := range raw {
		if b == 0x1b {
			hasEsc = true
			break
		}
	}

	s.mu.Lock()
	carry := s.osc52Carry
	s.mu.Unlock()

	if !hasEsc && carry == "" {
		return
	}
	chunk := string(raw)

	// 1. Auto-reply to VT terminal capability/cursor queries.
	if hasEsc && s.transport != nil {
		for _, m := range csiQueryRe.FindAllStringSubmatch(chunk, -1) {
			seq := m[1]
			switch {
			case seq == "6n":
				if cx, cy, _, err := s.term.Cursor(); err == nil {
					_, _ = s.transport.Write([]byte(fmt.Sprintf("\x1b[%d;%dR", cy+1, cx+1)))
				}
			case seq == "5n":
				_, _ = s.transport.Write([]byte("\x1b[0n"))
			case seq == "c" || seq == "0c":
				_, _ = s.transport.Write([]byte("\x1b[?62;22c"))
			case seq == ">c" || seq == ">0c":
				_, _ = s.transport.Write([]byte("\x1b[>1;110;0c"))
			case m[2] != "":
				num, _ := strconv.Atoi(m[2])
				supported := num == int(vt.ModeGraphemeCluster) ||
					num == int(vt.ModeSynchronizedOut) ||
					num == int(vt.ModeBracketedPaste) ||
					num == int(vt.ModeCursorKeys) ||
					num == int(vt.ModeCursorVisible) ||
					num == int(vt.ModeAltScreen) ||
					num == int(vt.ModeMouseNormal) ||
					num == int(vt.ModeMouseButton) ||
					num == int(vt.ModeMouseAny) ||
					num == int(vt.ModeMouseSGR)
				if !supported {
					_, _ = s.transport.Write([]byte(fmt.Sprintf("\x1b[?%d;0$y", num)))
				} else {
					on, _ := s.term.Mode(uint16(num), false)
					st := 2
					if on {
						st = 1
					}
					_, _ = s.transport.Write([]byte(fmt.Sprintf("\x1b[?%d;%d$y", num, st)))
				}
			}
		}
	}

	// 2. Write-only OSC 52 remote clipboard support (ignore "?" read probes).
	buf := carry + chunk
	nextCarry := ""
	for idx := 0; idx < len(buf); {
		start := strings.Index(buf[idx:], "\x1b]52;")
		if start < 0 {
			break
		}
		start += idx
		bel := strings.IndexByte(buf[start+5:], '\x07')
		st := strings.Index(buf[start+5:], "\x1b\\")
		end := -1
		skip := 0
		if bel >= 0 && (st < 0 || bel < st) {
			end = start + 5 + bel
			skip = 1
		} else if st >= 0 {
			end = start + 5 + st
			skip = 2
		}
		if end < 0 {
			rem := buf[start:]
			if len(rem) <= maxOSC52Bytes {
				nextCarry = rem
			}
			break
		}
		body := buf[start+5 : end]
		if semi := strings.IndexByte(body, ';'); semi >= 0 {
			payload := strings.TrimSpace(body[semi+1:])
			if payload != "" && payload != "?" && len(payload) <= maxOSC52Bytes {
				if decoded, err := base64.StdEncoding.DecodeString(payload); err == nil {
					s.sendFn(Outgoing{Type: "osc52", ID: s.id, Text: string(decoded)})
				}
			}
		}
		idx = end + skip
	}
	s.mu.Lock()
	s.osc52Carry = nextCarry
	s.mu.Unlock()
}

func (s *mobileSession) readLoop() {
	buf := make([]byte, 16*1024)
	for {
		n, err := s.transport.Read(buf)
		if n > 0 {
			s.feedBytes(buf[:n])
		}
		if err != nil {
			reason := "eof"
			if !errors.Is(err, io.EOF) {
				reason = err.Error()
			}
			s.emitFrame()
			s.sendFn(Outgoing{Type: "closed", ID: s.id, Reason: reason})
			return
		}
	}
}

func packRGB(rgb vt.RGB) uint32 {
	return 0x01000000 | (uint32(rgb.R) << 16) | (uint32(rgb.G) << 8) | uint32(rgb.B)
}

func packStyleFlags(st vt.Style) uint16 {
	var f uint16
	if st.Bold {
		f |= 1 << 0
	}
	if st.Italic {
		f |= 1 << 1
	}
	if st.Faint {
		f |= 1 << 2
	}
	if st.Inverse {
		f |= 1 << 4
	}
	if st.Invisible {
		f |= 1 << 5
	}
	if st.Strikethrough {
		f |= 1 << 6
	}
	if st.Overline {
		f |= 1 << 7
	}
	f |= (uint16(st.Underline&0x7) << 8)
	return f
}

func (s *mobileSession) emitFrame() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()

	snap, err := s.term.Snapshot()
	if err != nil {
		return
	}
	sb := s.term.Scrollbar()
	title, _ := s.term.Title()
	scr, _ := s.term.ActiveScreen()
	appCur, _ := s.term.Mode(vt.ModeCursorKeys, false)
	bp, _ := s.term.Mode(vt.ModeBracketedPaste, false)
	mNorm, _ := s.term.Mode(vt.ModeMouseNormal, false)
	mBtn, _ := s.term.Mode(vt.ModeMouseButton, false)
	mAny, _ := s.term.Mode(vt.ModeMouseAny, false)
	mSgr, _ := s.term.Mode(vt.ModeMouseSGR, false)

	grid := make([][]CompactCell, len(snap.Grid))
	for i, row := range snap.Grid {
		// Trim trailing blank cells with default style for compact wire frames.
		lastNonEmpty := -1
		for j := len(row.Cells) - 1; j >= 0; j-- {
			c := row.Cells[j]
			if c.Grapheme != "" || c.Wide != vt.WideNarrow || c.Style.HasBG || c.Style.HasFG || packStyleFlags(c.Style) != 0 {
				lastNonEmpty = j
				break
			}
		}
		if lastNonEmpty < 0 {
			grid[i] = []CompactCell{}
			continue
		}
		out := make([]CompactCell, lastNonEmpty+1)
		for j := 0; j <= lastNonEmpty; j++ {
			c := row.Cells[j]
			cc := CompactCell{
				G: c.Grapheme,
				W: uint8(c.Wide),
				F: packStyleFlags(c.Style),
			}
			if c.Style.HasFG {
				cc.FG = packRGB(c.Style.FG)
			}
			if c.Style.HasBG {
				cc.BG = packRGB(c.Style.BG)
			}
			if c.Style.HasULColor {
				cc.UL = packRGB(c.Style.ULColor)
			}
			out[j] = cc
		}
		grid[i] = out
	}

	s.sendFn(Outgoing{
		Type:  "frame",
		ID:    s.id,
		Cols:  snap.Cols,
		Rows:  snap.Rows,
		Title: title,
		Cursor: &FrameCursor{
			X:        snap.Cursor.X,
			Y:        snap.Cursor.Y,
			Visible:  snap.Cursor.Visible,
			Blinking: snap.Cursor.Blinking,
			WideTail: snap.Cursor.WideTail,
		},
		Scrollbar: &FrameScrollbar{
			Total:    sb.Total,
			Offset:   sb.Offset,
			Len:      sb.Len,
			AtBottom: sb.AtBottom,
		},
		Modes: &FrameModes{
			AltScreen:      scr == vt.ScreenAlternate,
			AppCursor:      appCur,
			BracketedPaste: bp,
			MouseTracking:  mNorm || mBtn || mAny,
			MouseSGR:       mSgr,
		},
		Grid: grid,
	})
}

func (s *mobileSession) writeInput(data []byte) {
	if len(data) == 0 {
		return
	}
	if s.playground != nil {
		s.playground.handleInput(data, s.feedBytes)
		return
	}
	if s.transport != nil {
		_, _ = s.transport.Write(data)
	}
}

func (s *mobileSession) resize(cols, rows uint16, cellW, cellH uint32) {
	if cols < 2 || rows < 2 {
		return
	}
	if cellW == 0 {
		cellW = 10
	}
	if cellH == 0 {
		cellH = 20
	}
	_ = s.term.Resize(cols, rows, cellW, cellH)
	if s.transport != nil {
		_ = s.transport.Resize(cols, rows)
	}
	s.emitFrame()
}

func (s *mobileSession) close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	close(s.stopCh)
	s.mu.Unlock()

	if s.transport != nil {
		_ = s.transport.Close()
	}
	_ = s.term.Close()
}

// playgroundShell provides an instant local multilingual test shell when no
// remote server is connected or if a device restricts /dev/ptmx.
type playgroundShell struct {
	mu      sync.Mutex
	line    []rune
	history []string
	histIdx int
}

func newPlaygroundShell(emit func([]byte)) *playgroundShell {
	pg := &playgroundShell{}
	banner := "\x1b[1;38;2;41;111;242mShellZero\x1b[0m \x1b[38;2;139;148;158mv" + coreVersion +
		" · libghostty-vt " + vt.Version() + " · Offline Playground\x1b[0m\r\n" +
		"\x1b[38;2;139;148;158mType \x1b[38;2;230;237;243mhelp\x1b[38;2;139;148;158m, \x1b[38;2;230;237;243mdemo\x1b[38;2;139;148;158m, \x1b[38;2;230;237;243mcolors\x1b[38;2;139;148;158m, or tap \x1b[38;2;102;187;106mSSH\x1b[38;2;139;148;158m to connect to a server.\x1b[0m\r\n"
	emit([]byte(banner))
	pg.prompt(emit)
	return pg
}

func (p *playgroundShell) prompt(emit func([]byte)) {
	emit([]byte("\x1b[1;38;2;41;111;242mshellzero\x1b[0m \x1b[38;2;139;148;158m~\x1b[0m $ "))
}

func (p *playgroundShell) handleInput(raw []byte, emit func([]byte)) {
	p.mu.Lock()
	defer p.mu.Unlock()

	s := string(raw)
	if s == "\x1b[A" { // Up
		if len(p.history) > 0 && p.histIdx > 0 {
			p.histIdx--
			p.replaceLine([]rune(p.history[p.histIdx]), emit)
		}
		return
	}
	if s == "\x1b[B" { // Down
		if p.histIdx < len(p.history)-1 {
			p.histIdx++
			p.replaceLine([]rune(p.history[p.histIdx]), emit)
		} else {
			p.histIdx = len(p.history)
			p.replaceLine(nil, emit)
		}
		return
	}

	for _, r := range s {
		switch r {
		case '\r', '\n':
			emit([]byte("\r\n"))
			cmd := strings.TrimSpace(string(p.line))
			p.line = nil
			if cmd != "" {
				p.history = append(p.history, cmd)
				p.histIdx = len(p.history)
				p.exec(cmd, emit)
			}
			p.prompt(emit)
		case 0x7f, '\b':
			if len(p.line) > 0 {
				removed := p.line[len(p.line)-1]
				p.line = p.line[:len(p.line)-1]
				w := vt.StringWidth(string(removed))
				if w < 1 {
					w = 1
				}
				emit([]byte(strings.Repeat("\b \b", w)))
			}
		case 0x03: // Ctrl+C
			p.line = nil
			emit([]byte("^C\r\n"))
			p.prompt(emit)
		case 0x0c: // Ctrl+L
			emit([]byte("\x1b[2J\x1b[H"))
			p.prompt(emit)
			if len(p.line) > 0 {
				emit([]byte(string(p.line)))
			}
		default:
			if r >= 0x20 || r == '\t' {
				p.line = append(p.line, r)
				emit([]byte(string(r)))
			}
		}
	}
}

func (p *playgroundShell) replaceLine(next []rune, emit func([]byte)) {
	emit([]byte("\r\x1b[2K"))
	p.prompt(emit)
	p.line = append([]rune(nil), next...)
	if len(p.line) > 0 {
		emit([]byte(string(p.line)))
	}
}

func (p *playgroundShell) exec(cmd string, emit func([]byte)) {
	fields := strings.Fields(cmd)
	if len(fields) == 0 {
		return
	}
	switch fields[0] {
	case "help":
		emit([]byte("Built-in playground commands:\r\n" +
			"  \x1b[1mdemo\x1b[0m     Multilingual Unicode + TUI box-drawing benchmark\r\n" +
			"  \x1b[1mcolors\x1b[0m   24-bit TrueColor gradient test\r\n" +
			"  \x1b[1mecho\x1b[0m     Echo UTF-8 text\r\n" +
			"  \x1b[1muname\x1b[0m    System & engine info\r\n" +
			"  \x1b[1mdate\x1b[0m     Current local time\r\n" +
			"  \x1b[1mclear\x1b[0m    Clear screen\r\n"))
	case "clear":
		emit([]byte("\x1b[2J\x1b[H"))
	case "date":
		emit([]byte(time.Now().Format(time.RFC1123) + "\r\n"))
	case "uname":
		emit([]byte(fmt.Sprintf("ShellZero %s (libghostty-vt %s, Go %s %s/%s)\r\n",
			coreVersion, vt.Version(), runtime.Version(), runtime.GOOS, runtime.GOARCH)))
	case "echo":
		rest := strings.TrimSpace(strings.TrimPrefix(cmd, "echo"))
		emit([]byte(rest + "\r\n"))
	case "colors":
		var b strings.Builder
		for i := 0; i < 36; i++ {
			r := uint8(255 - i*7)
			g := uint8(80 + (i*5)%175)
			bl := uint8(70 + i*5)
			fmt.Fprintf(&b, "\x1b[48;2;%d;%d;%dm ", r, g, bl)
		}
		b.WriteString("\x1b[0m\r\n")
		emit([]byte(b.String()))
	case "demo":
		emit([]byte(
			"\x1b[38;2;122;162;247m┌──────────────────────────────────────────┐\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m \x1b[1mShellZero Multilingual Engine (Mode 2027)\x1b[0m \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m├──────────────────────────────────────────┤\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m VI: Tiếng Việt ệ ữ ắ ộ ự (NFC = NFD)     \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m CJK: 中文 / 日本語 / 한국어 OK          \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m Emoji: 🇻🇳 👨‍👩‍👧‍👦 👍🏽 ❤️‍🔥 🚀                 \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m Thai/Indic: กี๋ ภาษาไทย · नमस्ते         \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m│\x1b[0m BiDi: مرحبا بالعالم · שלום 123           \x1b[38;2;122;162;247m│\x1b[0m\r\n" +
				"\x1b[38;2;122;162;247m└──────────────────────────────────────────┘\x1b[0m\r\n"))
	default:
		emit([]byte(fmt.Sprintf("playground: command not found: %s (try 'help' or 'demo')\r\n", fields[0])))
	}
}

type daemon struct {
	writeMu  sync.Mutex
	mu       sync.Mutex
	sessions map[string]*mobileSession
}

func (d *daemon) send(msg Outgoing) {
	payload, err := json.Marshal(msg)
	if err != nil || len(payload) > maxFrameBytes {
		return
	}
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(payload)))
	d.writeMu.Lock()
	defer d.writeMu.Unlock()
	_, _ = os.Stdout.Write(hdr[:])
	_, _ = os.Stdout.Write(payload)
}

func (d *daemon) get(id string) *mobileSession {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.sessions[id]
}

func (d *daemon) closeSession(id string) {
	d.mu.Lock()
	s := d.sessions[id]
	delete(d.sessions, id)
	d.mu.Unlock()
	if s != nil {
		s.close()
	}
}

func (d *daemon) closeAll() {
	d.mu.Lock()
	all := make([]*mobileSession, 0, len(d.sessions))
	for k, s := range d.sessions {
		all = append(all, s)
		delete(d.sessions, k)
	}
	d.mu.Unlock()
	for _, s := range all {
		s.close()
	}
}

func (d *daemon) handle(msg Incoming) {
	switch msg.Type {
	case "hello", "ping":
		d.send(Outgoing{
			Type:         "hello_ok",
			Version:      coreVersion,
			VTVersion:    vt.Version(),
			DefaultShell: localpty.DefaultShell(),
		})

	case "open_local":
		go d.handleOpenLocal(msg)

	case "open_playground":
		d.handleOpenPlayground(msg)

	case "open_ssh":
		go d.handleOpenSSH(msg)

	case "input":
		s := d.get(msg.ID)
		if s == nil {
			return
		}
		if msg.Text != "" {
			s.writeInput([]byte(sgunicode.NormalizeNFC(msg.Text)))
			return
		}
		if msg.Data != "" {
			if raw, err := base64.StdEncoding.DecodeString(msg.Data); err == nil {
				s.writeInput(raw)
			}
		}

	case "resize":
		if s := d.get(msg.ID); s != nil {
			s.resize(msg.Cols, msg.Rows, msg.CellW, msg.CellH)
		}

	case "scroll":
		if s := d.get(msg.ID); s != nil {
			tag := vt.ScrollDelta
			switch msg.ScrollTag {
			case "top":
				tag = vt.ScrollTop
			case "bottom":
				tag = vt.ScrollBottom
			}
			_ = s.term.ScrollViewport(tag, msg.Delta)
			s.emitFrame()
		}

	case "search":
		if s := d.get(msg.ID); s != nil {
			var st vt.SearchStats
			switch msg.Action {
			case "start":
				st = s.term.SearchStart(msg.Query)
			case "next":
				st = s.term.SearchNext()
			case "prev":
				st = s.term.SearchPrev()
			default:
				s.term.SearchClear()
				st = vt.SearchStats{SelectedIndex: -1}
			}
			d.send(Outgoing{Type: "search_result", ID: msg.ID, SearchTotal: st.Total, SearchIndex: st.SelectedIndex})
			s.emitFrame()
		}

	case "export_log":
		if s := d.get(msg.ID); s != nil {
			txt, err := s.term.PlainText(true, true)
			if err != nil {
				d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
				return
			}
			d.send(Outgoing{Type: "log_exported", ID: msg.ID, Text: txt})
		}

	case "keygen_ed25519":
		comment := msg.Comment
		if comment == "" {
			comment = "shellzero@android"
		}
		k, err := sshclient.GenerateEd25519Key(comment)
		if err != nil {
			d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
			return
		}
		d.send(Outgoing{
			Type:        "keygen_ok",
			ID:          msg.ID,
			PrivatePEM:  k.PrivatePEM,
			PublicKey:   k.PublicKey,
			Fingerprint: k.Fingerprint,
			KeyType:     k.KeyType,
		})

	case "close":
		d.closeSession(msg.ID)
	}
}

func (d *daemon) handleOpenPlayground(msg Incoming) {
	if msg.ID == "" {
		return
	}
	d.closeSession(msg.ID)
	var pg *playgroundShell
	s, err := newMobileSession(msg.ID, "playground", "playground", msg.Cols, msg.Rows, nil, nil, d.send)
	if err != nil {
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	pg = newPlaygroundShell(s.feedBytes)
	s.playground = pg
	d.mu.Lock()
	d.sessions[msg.ID] = s
	d.mu.Unlock()
	d.send(Outgoing{Type: "opened", ID: msg.ID, Kind: "playground", Label: "playground"})
	s.emitFrame()
}

func (d *daemon) handleOpenLocal(msg Incoming) {
	if msg.ID == "" {
		return
	}
	d.closeSession(msg.ID)
	homeDir := msg.Home
	if homeDir == "" {
		homeDir = os.Getenv("HOME")
	}
	var extraEnv []string
	if homeDir != "" {
		_ = os.MkdirAll(homeDir, 0o700)
		rcPath := filepath.Join(homeDir, ".shellzerorc")
		rcContent := "# ShellZero clean Android/POSIX shell prompt\n" +
			"PS1=$'\\x01\\r\\x01\\033[1;36m\\x01shellzero\\x01\\033[0m\\x01 $ '\n" +
			"alias ll='ls -la'\n"
		_ = os.WriteFile(rcPath, []byte(rcContent), 0o600)
		extraEnv = append(extraEnv, "HOME="+homeDir, "ENV="+rcPath)
	}
	if msg.TmpDir != "" {
		_ = os.MkdirAll(msg.TmpDir, 0o700)
		extraEnv = append(extraEnv, "TMPDIR="+msg.TmpDir)
	}
	extraEnv = append(extraEnv, "PS1=shellzero $ ")

	p, err := localpty.Start(localpty.Options{
		Shell: msg.Shell,
		Dir:   homeDir,
		Cols:  msg.Cols,
		Rows:  msg.Rows,
		Env:   extraEnv,
	})
	if err != nil {
		// Graceful fallback to built-in Playground if device SELinux denies /dev/ptmx.
		d.handleOpenPlayground(msg)
		if s := d.get(msg.ID); s != nil {
			s.feedBytes([]byte("\r\n\x1b[33mNote: local PTY unavailable on this device (" + err.Error() + "). Running Offline Playground; tap SSH to connect to any server.\x1b[0m\r\n"))
			if s.playground != nil {
				s.playground.prompt(s.feedBytes)
			}
		}
		return
	}
	label := filepath.Base(p.Shell())
	s, err := newMobileSession(msg.ID, "local", label, msg.Cols, msg.Rows, p, nil, d.send)
	if err != nil {
		_ = p.Close()
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	d.mu.Lock()
	d.sessions[msg.ID] = s
	d.mu.Unlock()
	d.send(Outgoing{Type: "opened", ID: msg.ID, Kind: "local", Label: label})
	s.emitFrame()
}

type hostKeyPromptErr struct {
	host        string
	fingerprint string
	keyType     string
}

func (e *hostKeyPromptErr) Error() string {
	return fmt.Sprintf("verify host key %s (%s)", e.fingerprint, e.keyType)
}

func (d *daemon) handleOpenSSH(msg Incoming) {
	if msg.ID == "" {
		return
	}
	d.closeSession(msg.ID)

	host := strings.TrimSpace(msg.Host)
	port := msg.Port
	if port <= 0 {
		port = 22
	}
	user := strings.TrimSpace(msg.User)
	if host == "" || user == "" {
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: "host and username are required"})
		return
	}

	knownPath := msg.KnownHostsPath
	if knownPath == "" {
		if h := os.Getenv("HOME"); h != "" {
			knownPath = filepath.Join(h, ".ssh", "known_hosts")
		}
	}
	var knownCB ssh.HostKeyCallback
	if knownPath != "" {
		if cb, err := knownhosts.New(knownPath); err == nil {
			knownCB = cb
		}
	}

	hostKeyCB := func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		fp := sshclient.FingerprintSHA256(key)
		if msg.TrustFingerprint != "" && fp == msg.TrustFingerprint {
			if msg.SaveHostKey && knownPath != "" {
				_ = sshclient.AppendKnownHost(knownPath, hostname, key)
			}
			return nil
		}
		if knownCB != nil {
			if err := knownCB(hostname, remote, key); err == nil {
				return nil
			}
		}
		return &hostKeyPromptErr{host: hostname, fingerprint: fp, keyType: key.Type()}
	}

	var jumpOpts *sshclient.Options
	if pj := strings.TrimSpace(msg.ProxyJump); pj != "" {
		jUser := user
		jHost := pj
		jPort := 22
		if at := strings.IndexByte(jHost, '@'); at >= 0 {
			jUser = jHost[:at]
			jHost = jHost[at+1:]
		}
		if h, pStr, err := net.SplitHostPort(jHost); err == nil {
			jHost = h
			if pn, err := strconv.Atoi(pStr); err == nil && pn > 0 {
				jPort = pn
			}
		}
		jumpOpts = &sshclient.Options{
			Host:            jHost,
			Port:            jPort,
			User:            jUser,
			Password:        msg.Password,
			PrivateKeyPEM:   []byte(msg.PrivateKeyPEM),
			KeyPassphrase:   []byte(msg.KeyPassphrase),
			HostKeyCallback: hostKeyCB,
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	client, err := sshclient.Connect(ctx, sshclient.Options{
		Host:              host,
		Port:              port,
		User:              user,
		Password:          msg.Password,
		PrivateKeyPEM:     []byte(msg.PrivateKeyPEM),
		KeyPassphrase:     []byte(msg.KeyPassphrase),
		ProxyJump:         jumpOpts,
		HostKeyCallback:   hostKeyCB,
		Cols:              msg.Cols,
		Rows:              msg.Rows,
		KeepAliveInterval: 15 * time.Second,
	})
	if err != nil {
		var pe *hostKeyPromptErr
		if errors.As(err, &pe) {
			d.send(Outgoing{
				Type:        "hostkey_prompt",
				ID:          msg.ID,
				Host:        pe.host,
				Fingerprint: pe.fingerprint,
				KeyType:     pe.keyType,
			})
			return
		}
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}

	label := fmt.Sprintf("%s@%s", user, host)
	s, err := newMobileSession(msg.ID, "ssh", label, msg.Cols, msg.Rows, client, nil, d.send)
	if err != nil {
		_ = client.Close()
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	d.mu.Lock()
	d.sessions[msg.ID] = s
	d.mu.Unlock()
	d.send(Outgoing{Type: "opened", ID: msg.ID, Kind: "ssh", Label: label})
	s.emitFrame()
}

func readFrame(r io.Reader) (Incoming, error) {
	var msg Incoming
	var n uint32
	if err := binary.Read(r, binary.LittleEndian, &n); err != nil {
		return msg, err
	}
	if n == 0 || n > maxFrameBytes {
		return msg, fmt.Errorf("invalid frame length %d", n)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return msg, err
	}
	if err := json.Unmarshal(buf, &msg); err != nil {
		return msg, err
	}
	return msg, nil
}

func main() {
	d := &daemon{sessions: make(map[string]*mobileSession)}
	defer d.closeAll()
	for {
		msg, err := readFrame(os.Stdin)
		if err != nil {
			if errors.Is(err, io.EOF) {
				return
			}
			d.send(Outgoing{Type: "error", Message: err.Error()})
			return
		}
		d.handle(msg)
	}
}
