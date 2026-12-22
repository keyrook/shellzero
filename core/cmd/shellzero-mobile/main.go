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
	"bytes"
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

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/localpty"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

const (
	coreVersion    = "0.2.0"
	maxFrameBytes  = 4 * 1024 * 1024 // 4 MiB safety cap
	frameCoalesce  = 16 * time.Millisecond
	maxOSC52Bytes  = 512 * 1024
)

type Incoming struct {
	Type              string `json:"type"`
	ID                string `json:"id,omitempty"`
	Cols              uint16 `json:"cols,omitempty"`
	Rows              uint16 `json:"rows,omitempty"`
	CellW             uint32 `json:"cell_w,omitempty"`
	CellH             uint32 `json:"cell_h,omitempty"`
	Shell             string `json:"shell,omitempty"`
	Home              string `json:"home,omitempty"`
	TmpDir            string `json:"tmpdir,omitempty"`
	Data              string   `json:"data,omitempty"` // base64 bytes
	Text              string   `json:"text,omitempty"` // UTF-8 NFC text for direct IME commit
	Seq               uint64   `json:"seq,omitempty"`  // Optional delivery ack sequence id
	ChallengeID       string   `json:"challenge_id,omitempty"`
	Answers           []string `json:"answers,omitempty"`
	Cancelled         bool     `json:"cancelled,omitempty"`
	Host              string   `json:"host,omitempty"`
	DialHost          string `json:"dial_host,omitempty"` // Pre-resolved IP from Android system DNS
	Port              int    `json:"port,omitempty"`
	User              string `json:"user,omitempty"`
	Password          string `json:"password,omitempty"`
	PrivateKeyPEM     string `json:"private_key_pem,omitempty"`
	KeyPassphrase     string `json:"key_passphrase,omitempty"`
	ProxyJump         string `json:"proxy_jump,omitempty"`
	JumpDialHost      string `json:"jump_dial_host,omitempty"` // Pre-resolved bastion IP
	JumpPassword      string `json:"jump_password,omitempty"`
	JumpPrivateKeyPEM string `json:"jump_private_key_pem,omitempty"`
	JumpKeyPassphrase string `json:"jump_key_passphrase,omitempty"`
	TrustHost         string `json:"trust_host,omitempty"`
	TrustFingerprint  string `json:"trust_fingerprint,omitempty"`
	ReplaceHostKey    bool   `json:"replace_host_key,omitempty"`
	SaveHostKey       bool   `json:"save_host_key,omitempty"`
	KnownHostsPath    string `json:"known_hosts_path,omitempty"`
	ScrollTag         string `json:"scroll_tag,omitempty"` // "top", "bottom", "delta"
	Delta             int32  `json:"delta,omitempty"`
	Action            string `json:"action,omitempty"` // search: "start"|"next"|"prev"|"clear"
	Query             string                `json:"query,omitempty"`
	Comment           string                `json:"comment,omitempty"`
	ExportPath        string                `json:"export_path,omitempty"`
	ReqID             string                `json:"req_id,omitempty"`
	Path              string                `json:"path,omitempty"`
	NewPath           string                `json:"new_path,omitempty"`
	LocalPath         string                `json:"local_path,omitempty"`
	MaxBytes          int                   `json:"max_bytes,omitempty"`
	IsDir             bool                  `json:"is_dir,omitempty"`
	TunnelID          string                `json:"tunnel_id,omitempty"`
	Tunnel            *sshclient.TunnelSpec `json:"tunnel,omitempty"`
	Line              int                   `json:"line,omitempty"`
	Marker            string                `json:"marker,omitempty"`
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

type AuthQuestion struct {
	Prompt string `json:"prompt"`
	Echo   bool   `json:"echo"`
}

type Outgoing struct {
	Type          string          `json:"type"`
	ID            string          `json:"id,omitempty"`
	Seq           uint64          `json:"seq,omitempty"`
	OK            *bool           `json:"ok,omitempty"`
	ChallengeID   string          `json:"challenge_id,omitempty"`
	Name          string          `json:"name,omitempty"`
	Instruction   string          `json:"instruction,omitempty"`
	Questions     []AuthQuestion  `json:"questions,omitempty"`
	Encrypted     *bool           `json:"encrypted,omitempty"`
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
	HostKeyStatus string          `json:"hostkey_status,omitempty"` // "unknown" | "changed"
	ExpectedKey   string          `json:"expected_key,omitempty"`
	PrivatePEM    string          `json:"private_pem,omitempty"`
	PublicKey     string          `json:"public_key,omitempty"`
	Text          string          `json:"text,omitempty"`
	ExportPath    string          `json:"export_path,omitempty"`
	ExportBytes   int             `json:"export_bytes,omitempty"`
	Cols          uint16          `json:"cols,omitempty"`
	Rows          uint16          `json:"rows,omitempty"`
	Cursor        *FrameCursor    `json:"cursor,omitempty"`
	Scrollbar     *FrameScrollbar `json:"scrollbar,omitempty"`
	Modes         *FrameModes     `json:"modes,omitempty"`
	Title         string          `json:"title,omitempty"`
	Grid          [][]CompactCell `json:"grid,omitempty"`
	SearchTotal   int                        `json:"search_total,omitempty"`
	SearchIndex   *int                       `json:"search_index,omitempty"`
	SSHRequest    *sshCLIRequest             `json:"ssh_request,omitempty"`
	ReqID         string                     `json:"req_id,omitempty"`
	Op            string                     `json:"op,omitempty"`
	Path          string                     `json:"path,omitempty"`
	LocalPath     string                     `json:"local_path,omitempty"`
	Entries       []SFTPEntry                `json:"entries,omitempty"`
	Size          int64                      `json:"size,omitempty"`
	Truncated     *bool                      `json:"truncated,omitempty"`
	Binary        *bool                      `json:"binary,omitempty"`
	BytesDone     int64                      `json:"bytes_done,omitempty"`
	BytesTotal    int64                      `json:"bytes_total,omitempty"`
	Tunnels       []sshclient.TunnelStatus   `json:"tunnels,omitempty"`
	KnownHosts    []sshclient.KnownHostEntry `json:"known_hosts,omitempty"`
}

type liveTransport interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}

type writeItem struct {
	data []byte
	seq  uint64
}

type mobileSession struct {
	id         string
	gen        uint64
	kind       string
	label      string
	term       *vt.Terminal
	transport  liveTransport
	sshClient  *sshclient.Client
	tunnels    *sshclient.TunnelManager
	playground *playgroundShell
	sendFn     func(Outgoing)
	onEOF      func(id string, gen uint64, reason string)
	ctx        context.Context
	cancel     context.CancelFunc

	sftpMu     sync.Mutex
	sftpClient *sftp.Client

	mu         sync.Mutex
	dirty      bool
	closed     bool
	osc52Carry string
	lastTitle  string
	dirtyCh    chan struct{}
	writeCh    chan writeItem
	stopCh     chan struct{}
}

func newMobileSession(
	id string,
	gen uint64,
	kind, label string,
	cols, rows uint16,
	tr liveTransport,
	pg *playgroundShell,
	sendFn func(Outgoing),
	onEOF func(id string, gen uint64, reason string),
) (*mobileSession, error) {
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
	ctx, cancel := context.WithCancel(context.Background())
	var (
		sshCl *sshclient.Client
		tMgr  *sshclient.TunnelManager
	)
	if cl, ok := tr.(*sshclient.Client); ok && cl != nil {
		sshCl = cl
		if rawConn := cl.SSHClient(); rawConn != nil {
			tMgr = sshclient.NewTunnelManager(rawConn)
		}
	}
	s := &mobileSession{
		id:         id,
		gen:        gen,
		kind:       kind,
		label:      label,
		term:       term,
		transport:  tr,
		sshClient:  sshCl,
		tunnels:    tMgr,
		playground: pg,
		sendFn:     sendFn,
		onEOF:      onEOF,
		ctx:        ctx,
		cancel:     cancel,
		dirtyCh:    make(chan struct{}, 1),
		writeCh:    make(chan writeItem, 256),
		stopCh:     make(chan struct{}),
	}
	return s, nil
}

// startLoops begins background rendering, non-blocking transport writes, and
// transport reads. Must be called ONLY after the session is registered and
// "opened" has been emitted so "closed" can never race ahead of "opened".
func (s *mobileSession) startLoops() {
	go s.renderLoop()
	if s.transport != nil {
		go s.writeLoop()
		go s.readLoop()
	}
}

func (s *mobileSession) emitInputAck(seq uint64, ok bool, msg string) {
	if seq == 0 {
		return
	}
	v := ok
	s.sendFn(Outgoing{
		Type:    "input_ack",
		ID:      s.id,
		Seq:     seq,
		OK:      &v,
		Message: msg,
	})
}

func (s *mobileSession) writeLoop() {
	for {
		select {
		case <-s.stopCh:
			return
		case item := <-s.writeCh:
			if len(item.data) == 0 {
				s.emitInputAck(item.seq, true, "")
				continue
			}
			if _, err := s.transport.Write(item.data); err != nil {
				s.emitInputAck(item.seq, false, err.Error())
				// Surface transport write errors immediately instead of exiting silently.
				if s.onEOF != nil {
					s.onEOF(s.id, s.gen, err.Error())
				} else {
					s.close()
				}
				return
			}
			s.emitInputAck(item.seq, true, "")
		}
	}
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

func (s *mobileSession) enqueueTransportWrite(data []byte) {
	s.enqueueTransportWriteSeq(data, 0)
}

func (s *mobileSession) enqueueTransportWriteSeq(data []byte, seq uint64) {
	if len(data) == 0 {
		s.emitInputAck(seq, true, "")
		return
	}
	if s.transport == nil {
		s.emitInputAck(seq, false, "transport closed")
		return
	}
	cp := append([]byte(nil), data...)
	select {
	case <-s.stopCh:
		s.emitInputAck(seq, false, "session closed")
	case s.writeCh <- writeItem{data: cp, seq: seq}:
	default:
		// Bounded queue full (stalled peer); never block the daemon command loop,
		// and explicitly report failure to acked senders (e.g. Compose Bar).
		s.emitInputAck(seq, false, "input queue full")
	}
}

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
					s.enqueueTransportWrite([]byte(fmt.Sprintf("\x1b[%d;%dR", cy+1, cx+1)))
				}
			case seq == "5n":
				s.enqueueTransportWrite([]byte("\x1b[0n"))
			case seq == "c" || seq == "0c":
				s.enqueueTransportWrite([]byte("\x1b[?62;22c"))
			case seq == ">c" || seq == ">0c":
				s.enqueueTransportWrite([]byte("\x1b[>1;110;0c"))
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
					s.enqueueTransportWrite([]byte(fmt.Sprintf("\x1b[?%d;0$y", num)))
				} else {
					on, _ := s.term.Mode(uint16(num), false)
					st := 2
					if on {
						st = 1
					}
					s.enqueueTransportWrite([]byte(fmt.Sprintf("\x1b[?%d;%d$y", num, st)))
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
			s.mu.Lock()
			alreadyClosed := s.closed
			s.mu.Unlock()
			if !alreadyClosed {
				s.emitFrame()
				if s.onEOF != nil {
					s.onEOF(s.id, s.gen, reason)
				} else {
					s.sendFn(Outgoing{Type: "closed", ID: s.id, Reason: reason})
					s.close()
				}
			}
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
	s.writeInputSeq(data, 0)
}

func (s *mobileSession) writeInputSeq(data []byte, seq uint64) {
	if len(data) == 0 {
		s.emitInputAck(seq, true, "")
		return
	}
	if s.playground != nil {
		s.playground.handleInput(data, s.feedBytes)
		s.emitInputAck(seq, true, "")
		return
	}
	s.enqueueTransportWriteSeq(data, seq)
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
		go func(tr liveTransport, c, r uint16) {
			_ = tr.Resize(c, r)
		}(s.transport, cols, rows)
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

	if s.cancel != nil {
		s.cancel()
	}
	// Close the underlying SSH/PTY transport FIRST so stalled SFTP or remote
	// cancel-tcpip-forward channels immediately unblock instead of delaying teardown.
	if s.transport != nil {
		_ = s.transport.Close()
	}
	if s.tunnels != nil {
		s.tunnels.CloseAll()
	}
	s.sftpMu.Lock()
	sc := s.sftpClient
	s.sftpClient = nil
	s.sftpMu.Unlock()
	if sc != nil {
		_ = sc.Close()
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
	onSSH   func(sshCLIRequest)
}

func newPlaygroundShell(emit func([]byte), onSSH func(sshCLIRequest)) *playgroundShell {
	pg := &playgroundShell{onSSH: onSSH}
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
			"  \x1b[1mssh\x1b[0m      Connect via SSH2 (e.g. ssh user@host, ssh -p 2222 user@host, ssh --list)\r\n" +
			"  \x1b[1mhosts\x1b[0m    List saved SSH hosts\r\n" +
			"  \x1b[1mtools\x1b[0m    List CLI utilities available in Local Shell\r\n" +
			"  \x1b[1mdemo\x1b[0m     Multilingual Unicode + TUI box-drawing benchmark\r\n" +
			"  \x1b[1mcolors\x1b[0m   24-bit TrueColor gradient test\r\n" +
			"  \x1b[1mecho\x1b[0m     Echo UTF-8 text\r\n" +
			"  \x1b[1muname\x1b[0m    System & engine info\r\n" +
			"  \x1b[1mdate\x1b[0m     Current local time\r\n" +
			"  \x1b[1mclear\x1b[0m    Clear screen\r\n"))
	case "ssh":
		req, showHelp, err := parseSSHCommandArgs(fields[1:])
		if showHelp {
			emit([]byte("usage: ssh [-p port] [-l user] [-J jump_host] [-i saved_key_name] [user@]host\r\n" +
				"       ssh <saved_host_alias> | ssh --list | ssh --ui\r\n"))
			return
		}
		if err != nil {
			emit([]byte(fmt.Sprintf("ssh: %v\r\n", err)))
			return
		}
		if req.ListOnly {
			var outBuf bytes.Buffer
			_ = runCLIHosts(&outBuf, &outBuf)
			emit([]byte(strings.ReplaceAll(outBuf.String(), "\n", "\r\n")))
			return
		}
		if p.onSSH != nil {
			p.onSSH(req)
		}
		if req.OpenUI {
			emit([]byte("Opening ShellZero SSH Hosts...\r\n"))
		} else {
			dest := req.Host
			if req.User != "" {
				dest = req.User + "@" + req.Host
			}
			if req.Port > 0 && req.Port != 22 {
				dest += ":" + strconv.Itoa(req.Port)
			}
			emit([]byte(fmt.Sprintf("Opening ShellZero SSH2 session for %s...\r\n", dest)))
		}
	case "hosts":
		var outBuf bytes.Buffer
		_ = runCLIHosts(&outBuf, &outBuf)
		emit([]byte(strings.ReplaceAll(outBuf.String(), "\n", "\r\n")))
	case "tools":
		var outBuf bytes.Buffer
		printToolsHelp(&outBuf)
		emit([]byte(strings.ReplaceAll(outBuf.String(), "\n", "\r\n")))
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
			"\x1b[38;2;153;183;242m┌──────────────────────────────────────────┐\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m \x1b[1mShellZero Multilingual Engine (Mode 2027)\x1b[0m \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m├──────────────────────────────────────────┤\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m CJK: 中文 · 日本語 · 한국어 OK          \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m BiDi: مرحبا بالعالم · שלום 123           \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m Latin/Accents: Café · Über · Tiếng Việt \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m Indic/Thai: नमस्ते · ภาษาไทย             \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m│\x1b[0m Emoji ZWJ: 🚀 👨‍👩‍👧‍👦 👍🏽 ❤️‍🔥 🌍                 \x1b[38;2;153;183;242m│\x1b[0m\r\n" +
				"\x1b[38;2;153;183;242m└──────────────────────────────────────────┘\x1b[0m\r\n"))
	default:
		emit([]byte(fmt.Sprintf("playground: command not found: %s (try 'help' or 'demo')\r\n", fields[0])))
	}
}

type inFlightAttempt struct {
	gen    uint64
	cancel context.CancelFunc
}

type authResponse struct {
	answers   []string
	cancelled bool
}

type daemon struct {
	writeMu     sync.Mutex
	mu          sync.Mutex
	nextGen     uint64
	nextChal    uint64
	sessions    map[string]*mobileSession
	inFlight    map[string]inFlightAttempt
	authWaiters map[string]chan authResponse
	sftpCancels map[string]context.CancelFunc
}

func newDaemon() *daemon {
	return &daemon{
		sessions:    make(map[string]*mobileSession),
		inFlight:    make(map[string]inFlightAttempt),
		authWaiters: make(map[string]chan authResponse),
		sftpCancels: make(map[string]context.CancelFunc),
	}
}

func (d *daemon) send(msg Outgoing) {
	payload, err := json.Marshal(msg)
	if err != nil {
		return
	}
	if len(payload) > maxFrameBytes {
		// Never drop silently; inform the UI when an outbound payload exceeds the frame cap.
		fallback, _ := json.Marshal(Outgoing{
			Type:    "error",
			ID:      msg.ID,
			Message: fmt.Sprintf("response too large (%d bytes)", len(payload)),
		})
		payload = fallback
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

// beginAttempt cancels any prior in-flight open and closes any existing session
// for id, then registers a new generation-tagged attempt before spawning work.
func (d *daemon) beginAttempt(id string, timeout time.Duration) (uint64, context.Context, context.CancelFunc) {
	var ctx context.Context
	var cancel context.CancelFunc
	if timeout > 0 {
		ctx, cancel = context.WithTimeout(context.Background(), timeout)
	} else {
		ctx, cancel = context.WithCancel(context.Background())
	}

	d.mu.Lock()
	d.nextGen++
	gen := d.nextGen
	prevInFlight, hasPrev := d.inFlight[id]
	d.inFlight[id] = inFlightAttempt{gen: gen, cancel: cancel}
	prevSess := d.sessions[id]
	delete(d.sessions, id)
	d.mu.Unlock()

	if hasPrev && prevInFlight.cancel != nil {
		prevInFlight.cancel()
	}
	if prevSess != nil {
		prevSess.close()
	}
	return gen, ctx, cancel
}

// finishAttempt clears the in-flight entry if this generation still owns it.
func (d *daemon) finishAttempt(id string, gen uint64) {
	d.mu.Lock()
	if cur, ok := d.inFlight[id]; ok && cur.gen == gen {
		delete(d.inFlight, id)
	}
	d.mu.Unlock()
}

// commitSession installs s and emits "opened" atomically under d.mu so a
// concurrent closeSession can never interleave and leave "opened" after "closed".
func (d *daemon) commitSession(id string, gen uint64, s *mobileSession, kind, label string) bool {
	d.mu.Lock()
	cur, ok := d.inFlight[id]
	if !ok || cur.gen != gen {
		d.mu.Unlock()
		go s.close()
		return false
	}
	delete(d.inFlight, id)
	d.sessions[id] = s
	d.send(Outgoing{Type: "opened", ID: id, Kind: kind, Label: label})
	d.mu.Unlock()
	return true
}

func (d *daemon) onSessionEOF(id string, gen uint64, reason string) {
	d.mu.Lock()
	cur := d.sessions[id]
	if cur != nil && cur.gen == gen {
		delete(d.sessions, id)
		d.send(Outgoing{Type: "closed", ID: id, Reason: reason})
	} else {
		cur = nil
	}
	d.mu.Unlock()

	if cur != nil {
		go cur.close()
	}
}

func (d *daemon) closeSession(id string) {
	d.mu.Lock()
	att, hasAtt := d.inFlight[id]
	if hasAtt {
		delete(d.inFlight, id)
	}
	s := d.sessions[id]
	delete(d.sessions, id)
	d.mu.Unlock()

	if hasAtt && att.cancel != nil {
		att.cancel()
	}
	if s != nil {
		// Tear down asynchronously so a slow transport can never stall the daemon command loop.
		go s.close()
	}
}

func (d *daemon) closeAll() {
	d.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(d.inFlight))
	for k, att := range d.inFlight {
		if att.cancel != nil {
			cancels = append(cancels, att.cancel)
		}
		delete(d.inFlight, k)
	}
	for k, c := range d.sftpCancels {
		if c != nil {
			cancels = append(cancels, c)
		}
		delete(d.sftpCancels, k)
	}
	all := make([]*mobileSession, 0, len(d.sessions))
	for k, s := range d.sessions {
		all = append(all, s)
		delete(d.sessions, k)
	}
	d.mu.Unlock()

	for _, c := range cancels {
		c()
	}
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
		if msg.ID == "" {
			return
		}
		gen, ctx, cancel := d.beginAttempt(msg.ID, 15*time.Second)
		go func() {
			defer cancel()
			d.handleOpenLocal(msg, gen, ctx)
		}()

	case "open_playground":
		if msg.ID == "" {
			return
		}
		gen, _, cancel := d.beginAttempt(msg.ID, 0)
		d.handleOpenPlayground(msg, gen)
		cancel()

	case "open_ssh":
		if msg.ID == "" {
			return
		}
		// Allow up to 90s total so users can answer 2FA/TOTP keyboard-interactive challenges
		// while TCP dial itself remains strictly capped at 15s inside sshclient.
		gen, ctx, cancel := d.beginAttempt(msg.ID, 90*time.Second)
		go func() {
			defer cancel()
			d.handleOpenSSH(msg, gen, ctx)
		}()

	case "auth_response":
		if msg.ChallengeID == "" {
			return
		}
		d.mu.Lock()
		ch, ok := d.authWaiters[msg.ChallengeID]
		if ok {
			delete(d.authWaiters, msg.ChallengeID)
		}
		d.mu.Unlock()
		if ok {
			select {
			case ch <- authResponse{answers: msg.Answers, cancelled: msg.Cancelled}:
			default:
			}
		}

	case "input":
		s := d.get(msg.ID)
		if s == nil {
			if msg.Seq > 0 {
				v := false
				d.send(Outgoing{Type: "input_ack", ID: msg.ID, Seq: msg.Seq, OK: &v, Message: "session not found"})
			}
			return
		}
		if msg.Text != "" {
			s.writeInputSeq([]byte(sgunicode.NormalizeNFC(msg.Text)), msg.Seq)
			return
		}
		if msg.Data != "" {
			if raw, err := base64.StdEncoding.DecodeString(msg.Data); err == nil {
				s.writeInputSeq(raw, msg.Seq)
				return
			}
			if msg.Seq > 0 {
				v := false
				d.send(Outgoing{Type: "input_ack", ID: msg.ID, Seq: msg.Seq, OK: &v, Message: "invalid base64 input"})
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
			sel := st.SelectedIndex
			d.send(Outgoing{Type: "search_result", ID: msg.ID, SearchTotal: st.Total, SearchIndex: &sel})
			s.emitFrame()
		}

	case "export_log":
		if s := d.get(msg.ID); s != nil {
			txt, err := s.term.PlainText(true, true)
			if err != nil {
				d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
				return
			}
			if msg.ExportPath != "" {
				if err := os.MkdirAll(filepath.Dir(msg.ExportPath), 0o700); err != nil {
					d.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("export mkdir failed: %v", err)})
					return
				}
				if err := os.WriteFile(msg.ExportPath, []byte(txt), 0o600); err != nil {
					d.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("export write failed: %v", err)})
					return
				}
				d.send(Outgoing{
					Type:        "log_exported",
					ID:          msg.ID,
					ExportPath:  msg.ExportPath,
					ExportBytes: len(txt),
				})
				return
			}
			d.send(Outgoing{Type: "log_exported", ID: msg.ID, Text: txt, ExportBytes: len(txt)})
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

	case "inspect_key":
		pemBytes := []byte(msg.PrivateKeyPEM)
		passBytes := []byte(msg.KeyPassphrase)
		info, err := sshclient.InspectPrivateKey(pemBytes, passBytes)
		clear(pemBytes)
		clear(passBytes)
		if err != nil {
			d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
			return
		}
		enc := info.Encrypted
		d.send(Outgoing{
			Type:        "key_inspected",
			ID:          msg.ID,
			KeyType:     info.KeyType,
			Fingerprint: info.Fingerprint,
			PublicKey:   info.PublicKey,
			Encrypted:   &enc,
		})

	case "sftp_list":
		d.handleSFTPList(msg)

	case "sftp_preview":
		d.handleSFTPPreview(msg)

	case "sftp_download":
		d.handleSFTPDownload(msg)

	case "sftp_upload":
		d.handleSFTPUpload(msg)

	case "sftp_mkdir":
		d.handleSFTPMkdir(msg)

	case "sftp_rename":
		d.handleSFTPRename(msg)

	case "sftp_delete":
		d.handleSFTPDelete(msg)

	case "sftp_cancel":
		d.cancelSFTP(msg.ReqID)

	case "tunnel_start":
		d.handleTunnelStart(msg)

	case "tunnel_stop":
		d.handleTunnelStop(msg)

	case "tunnel_list":
		d.handleTunnelList(msg)

	case "known_hosts_list":
		d.handleKnownHostsList(msg)

	case "known_hosts_remove":
		d.handleKnownHostsRemove(msg)

	case "close":
		d.closeSession(msg.ID)
	}
}

func (d *daemon) handleOpenPlayground(msg Incoming, gen uint64) {
	if msg.ID == "" {
		return
	}
	s, err := newMobileSession(msg.ID, gen, "playground", "playground", msg.Cols, msg.Rows, nil, nil, d.send, d.onSessionEOF)
	if err != nil {
		d.finishAttempt(msg.ID, gen)
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	pg := newPlaygroundShell(s.feedBytes, func(req sshCLIRequest) {
		r := req
		d.send(Outgoing{
			Type:       "ssh_request",
			ID:         msg.ID,
			SSHRequest: &r,
		})
	})
	s.playground = pg
	if !d.commitSession(msg.ID, gen, s, "playground", "playground") {
		return
	}
	s.emitFrame()
	s.startLoops()
}

func (d *daemon) handleOpenLocal(msg Incoming, gen uint64, ctx context.Context) {
	if msg.ID == "" {
		return
	}
	homeDir := msg.Home
	if homeDir == "" {
		homeDir = os.Getenv("HOME")
	}
	var extraEnv []string
	extraEnv = append(extraEnv, "SHELLZERO_SESSION_ID="+msg.ID)
	if exePath, err := os.Executable(); err == nil && exePath != "" {
		extraEnv = append(extraEnv, "SHELLZERO_BIN="+exePath)
	}
	if homeDir != "" {
		_ = os.MkdirAll(homeDir, 0o700)
		if resolved, err := filepath.EvalSymlinks(homeDir); err == nil && resolved != "" {
			homeDir = resolved
		}
		_ = os.MkdirAll(filepath.Join(homeDir, ".ssh"), 0o700)
		_ = os.MkdirAll(filepath.Join(homeDir, "bin"), 0o755)
		rcPath := filepath.Join(homeDir, ".shellzerorc")
		rcContent := buildLocalShellRC()
		if err := writeFileAtomicMode(rcPath, []byte(rcContent), 0o600); err == nil {
			extraEnv = append(extraEnv, "ENV="+rcPath)
		}
		extraEnv = append(
			extraEnv,
			"HOME="+homeDir,
			"HISTSIZE=2000",
		)
	}
	if msg.TmpDir != "" {
		_ = os.MkdirAll(msg.TmpDir, 0o700)
		extraEnv = append(extraEnv, "TMPDIR="+msg.TmpDir)
	}
	extraEnv = append(extraEnv, "PS1=shellzero $ ")

	if ctx.Err() != nil {
		d.finishAttempt(msg.ID, gen)
		return
	}
	p, err := localpty.Start(localpty.Options{
		Shell: msg.Shell,
		Dir:   homeDir,
		Cols:  msg.Cols,
		Rows:  msg.Rows,
		Env:   extraEnv,
	})
	if err != nil {
		if ctx.Err() != nil {
			d.finishAttempt(msg.ID, gen)
			return
		}
		// Graceful fallback to built-in Playground if device SELinux denies /dev/ptmx.
		d.handleOpenPlayground(msg, gen)
		if s := d.get(msg.ID); s != nil && s.gen == gen {
			s.feedBytes([]byte("\r\n\x1b[33mNote: local PTY unavailable on this device (" + err.Error() + "). Running Offline Playground; tap SSH to connect to any server.\x1b[0m\r\n"))
			if s.playground != nil {
				s.playground.prompt(s.feedBytes)
			}
		}
		return
	}
	label := filepath.Base(p.Shell())
	s, err := newMobileSession(msg.ID, gen, "local", label, msg.Cols, msg.Rows, p, nil, d.send, d.onSessionEOF)
	if err != nil {
		_ = p.Close()
		d.finishAttempt(msg.ID, gen)
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	if !d.commitSession(msg.ID, gen, s, "local", label) {
		return
	}
	s.emitFrame()
	s.startLoops()
}

type hostKeyPromptErr struct {
	host        string
	fingerprint string
	keyType     string
	status      string // "unknown" | "changed"
	expectedKey string
}

func (e *hostKeyPromptErr) Error() string {
	return fmt.Sprintf("verify host key %s (%s, %s)", e.fingerprint, e.keyType, e.status)
}

func (d *daemon) handleOpenSSH(msg Incoming, gen uint64, ctx context.Context) {
	if msg.ID == "" {
		return
	}

	host := strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(msg.Host), "]"), "[")
	port := msg.Port
	if port <= 0 {
		port = 22
	}
	user := strings.TrimSpace(msg.User)
	if host == "" || user == "" {
		d.finishAttempt(msg.ID, gen)
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: "host and username are required"})
		return
	}

	knownPath := msg.KnownHostsPath
	if knownPath == "" {
		if h := os.Getenv("HOME"); h != "" {
			knownPath = filepath.Join(h, ".ssh", "known_hosts")
		}
	}
	knownCB, khErr := sshclient.LoadKnownHosts(knownPath)
	if khErr != nil {
		d.finishAttempt(msg.ID, gen)
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("known_hosts is unreadable or malformed (%s): %v", knownPath, khErr)})
		return
	}

	matchesTrust := func(hostname, fp string) bool {
		if msg.TrustFingerprint == "" || fp != msg.TrustFingerprint {
			return false
		}
		if msg.TrustHost != "" && knownhosts.Normalize(msg.TrustHost) != knownhosts.Normalize(hostname) {
			return false
		}
		return true
	}

	hostKeyCB := func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		fp := sshclient.FingerprintSHA256(key)

		if knownCB != nil {
			err := knownCB(hostname, remote, key)
			if err == nil {
				return nil
			}
			var revokedErr *knownhosts.RevokedError
			if errors.As(err, &revokedErr) {
				return fmt.Errorf("host key for %s (%s) is REVOKED in known_hosts; refusing connection", hostname, fp)
			}
			var keyErr *knownhosts.KeyError
			if errors.As(err, &keyErr) && len(keyErr.Want) > 0 {
				expected := make([]string, 0, len(keyErr.Want))
				for _, w := range keyErr.Want {
					expected = append(expected, fmt.Sprintf("%s %s", w.Key.Type(), sshclient.FingerprintSHA256(w.Key)))
				}
				expectedStr := strings.Join(expected, ", ")
				if msg.ReplaceHostKey && matchesTrust(hostname, fp) {
					if msg.SaveHostKey && knownPath != "" {
						if saveErr := sshclient.ReplaceKnownHost(knownPath, hostname, key); saveErr != nil {
							return fmt.Errorf("failed to update known_hosts: %w", saveErr)
						}
					}
					return nil
				}
				return &hostKeyPromptErr{
					host:        hostname,
					fingerprint: fp,
					keyType:     key.Type(),
					status:      "changed",
					expectedKey: expectedStr,
				}
			}
			if !errors.As(err, &keyErr) {
				return fmt.Errorf("host key verification failed for %s: %w", hostname, err)
			}
		}

		// Unknown host (first-use TOFU): only allow when explicitly approved for this host & fingerprint.
		if !msg.ReplaceHostKey && matchesTrust(hostname, fp) {
			if msg.SaveHostKey && knownPath != "" {
				if saveErr := sshclient.AppendKnownHost(knownPath, hostname, key); saveErr != nil {
					return fmt.Errorf("failed to save known_hosts: %w", saveErr)
				}
			}
			return nil
		}
		return &hostKeyPromptErr{
			host:        hostname,
			fingerprint: fp,
			keyType:     key.Type(),
			status:      "unknown",
		}
	}

	privPEM := []byte(msg.PrivateKeyPEM)
	passphrase := []byte(msg.KeyPassphrase)
	defer clear(privPEM)
	defer clear(passphrase)

	var (
		jumpOpts       *sshclient.Options
		jumpPrivPEM    []byte
		jumpPassphrase []byte
	)
	makeInteractiveCB := func(fallbackPassword, verifiedHostLabel string) func(user, instruction string, questions []string, echos []bool) ([]string, error) {
		usedFallback := false
		return func(cbUser, instruction string, questions []string, echos []bool) ([]string, error) {
			if len(questions) == 0 {
				return []string{}, nil
			}
			// Auto-answer standard single non-echo static PAM password prompt once,
			// strictly excluding OTP / OATH / 2FA / verification code challenges.
			if fallbackPassword != "" && !usedFallback && len(questions) == 1 && !echos[0] &&
				sshclient.IsStaticPasswordPrompt(questions[0]) {
				usedFallback = true
				return []string{fallbackPassword}, nil
			}
			d.mu.Lock()
			d.nextChal++
			cid := fmt.Sprintf("chal-%d", d.nextChal)
			ch := make(chan authResponse, 1)
			d.authWaiters[cid] = ch
			d.mu.Unlock()

			qs := make([]AuthQuestion, len(questions))
			for i, q := range questions {
				echo := false
				if i < len(echos) {
					echo = echos[i]
				}
				qs[i] = AuthQuestion{Prompt: q, Echo: echo}
			}
			d.send(Outgoing{
				Type:        "auth_prompt",
				ID:          msg.ID,
				Host:        verifiedHostLabel,
				ChallengeID: cid,
				Name:        cbUser,
				Instruction: instruction,
				Questions:   qs,
			})

			select {
			case resp := <-ch:
				if resp.cancelled {
					return nil, errors.New("authentication cancelled")
				}
				ans := make([]string, len(questions))
				for i := range questions {
					if i < len(resp.answers) {
						ans[i] = resp.answers[i]
					}
				}
				return ans, nil
			case <-ctx.Done():
				d.mu.Lock()
				delete(d.authWaiters, cid)
				d.mu.Unlock()
				return nil, ctx.Err()
			}
		}
	}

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
		} else {
			jHost = strings.TrimPrefix(strings.TrimSuffix(jHost, "]"), "[")
		}
		// Never forward the target host's password to the bastion!
		// Bastion uses its own key/password if given, otherwise reuses target public-key auth.
		if msg.JumpPrivateKeyPEM != "" {
			jumpPrivPEM = []byte(msg.JumpPrivateKeyPEM)
			jumpPassphrase = []byte(msg.JumpKeyPassphrase)
		} else if msg.JumpPassword == "" && len(privPEM) > 0 {
			jumpPrivPEM = append([]byte(nil), privPEM...)
			jumpPassphrase = append([]byte(nil), passphrase...)
		}
		defer clear(jumpPrivPEM)
		defer clear(jumpPassphrase)

		if len(jumpPrivPEM) == 0 && msg.JumpPassword == "" {
			d.finishAttempt(msg.ID, gen)
			d.send(Outgoing{
				Type:    "error",
				ID:      msg.ID,
				Message: "ProxyJump requires an SSH key or dedicated jump-host credentials (target passwords are never sent to bastions).",
			})
			return
		}
		jumpLabel := fmt.Sprintf("ProxyJump · %s@%s:%d", jUser, jHost, jPort)
		jumpOpts = &sshclient.Options{
			Host:                jHost,
			DialHost:            strings.TrimSpace(msg.JumpDialHost),
			Port:                jPort,
			User:                jUser,
			Password:            msg.JumpPassword,
			PrivateKeyPEM:       jumpPrivPEM,
			KeyPassphrase:       jumpPassphrase,
			KeyboardInteractive: makeInteractiveCB(msg.JumpPassword, jumpLabel),
			HostKeyCallback:     hostKeyCB,
		}
	}

	targetLabel := fmt.Sprintf("%s@%s:%d", user, host, port)
	client, err := sshclient.Connect(ctx, sshclient.Options{
		Host:                host,
		DialHost:            strings.TrimSpace(msg.DialHost),
		Port:                port,
		User:                user,
		Password:            msg.Password,
		PrivateKeyPEM:       privPEM,
		KeyPassphrase:       passphrase,
		KeyboardInteractive: makeInteractiveCB(msg.Password, targetLabel),
		ProxyJump:           jumpOpts,
		HostKeyCallback:     hostKeyCB,
		Cols:                msg.Cols,
		Rows:                msg.Rows,
		KeepAliveInterval:   15 * time.Second,
		KeepAliveTimeout:    10 * time.Second,
		KeepAliveMaxMissed:  2,
	})
	if err != nil {
		d.finishAttempt(msg.ID, gen)
		if ctx.Err() != nil && errors.Is(err, context.Canceled) {
			return
		}
		var pe *hostKeyPromptErr
		if errors.As(err, &pe) {
			d.send(Outgoing{
				Type:          "hostkey_prompt",
				ID:            msg.ID,
				Host:          pe.host,
				Fingerprint:   pe.fingerprint,
				KeyType:       pe.keyType,
				HostKeyStatus: pe.status,
				ExpectedKey:   pe.expectedKey,
			})
			return
		}
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}

	label := fmt.Sprintf("%s@%s", user, host)
	s, err := newMobileSession(msg.ID, gen, "ssh", label, msg.Cols, msg.Rows, client, nil, d.send, d.onSessionEOF)
	if err != nil {
		_ = client.Close()
		d.finishAttempt(msg.ID, gen)
		d.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	if !d.commitSession(msg.ID, gen, s, "ssh", label) {
		return
	}
	s.emitFrame()
	s.startLoops()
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

func buildLocalShellRC() string {
	return `# ShellZero macOS/Ubuntu-style interactive shell environment (generated on startup).
# Put your own persistent aliases, exports, and functions in ~/.shellzerorc.local.
export PATH="$HOME/bin:$PATH"
export HISTSIZE=2000
export PAGER="${PAGER:-more}"

_sz_p() {
  case "$PWD" in
    "$HOME") REPLY='~' ;;
    "$HOME"/*) REPLY="~/${PWD#"$HOME"/}" ;;
    *) REPLY="$PWD" ;;
  esac
}

if [ -n "${KSH_VERSION:-}" ]; then
  PS1=$'\x01\r\x01\033[1;34m\x01shellzero\x01\033[0m\x01 \x01\033[36m\x01${|_sz_p;}\x01\033[0m\x01 $ '
else
  PS1='shellzero $ '
fi

alias ll='ls -la'
alias la='ls -A'
alias l='ls -CF'
alias ..='cd ..'
alias ...='cd ../..'
alias cls='clear'
alias h='fc -l 1'

if ! command -v clear >/dev/null 2>&1; then
  clear() { printf '\033[2J\033[H'; }
fi

if [ -n "${SHELLZERO_BIN:-}" ] && [ -x "${SHELLZERO_BIN}" ]; then
  ssh()       { "$SHELLZERO_BIN" --cli ssh "$@"; }
  hosts()     { "$SHELLZERO_BIN" --cli hosts "$@"; }
  alias ssh-keygen='"$SHELLZERO_BIN" --cli ssh-keygen'
  curl()      { "$SHELLZERO_BIN" --cli curl "$@"; }
  jq()        { "$SHELLZERO_BIN" --cli jq "$@"; }
  dig()       { "$SHELLZERO_BIN" --cli dig "$@"; }
  nslookup()  { "$SHELLZERO_BIN" --cli nslookup "$@"; }
  nc()        { "$SHELLZERO_BIN" --cli nc "$@"; }
  tcping()    { "$SHELLZERO_BIN" --cli tcping "$@"; }
  tree()      { "$SHELLZERO_BIN" --cli tree "$@"; }
  base64()    { "$SHELLZERO_BIN" --cli base64 "$@"; }
  sha256sum() { "$SHELLZERO_BIN" --cli sha256sum "$@"; }
  shasum()    { "$SHELLZERO_BIN" --cli shasum "$@"; }
  md5sum()    { "$SHELLZERO_BIN" --cli md5sum "$@"; }
  uuidgen()   { "$SHELLZERO_BIN" --cli uuidgen "$@"; }
  pbcopy()    { "$SHELLZERO_BIN" --cli pbcopy "$@"; }
  open()      { "$SHELLZERO_BIN" --cli open "$@"; }
  tools()     { "$SHELLZERO_BIN" --cli tools "$@"; }
fi

if [ -r "$HOME/.shellzerorc.local" ]; then
  . "$HOME/.shellzerorc.local"
fi
`
}

func main() {
	if handled, code := maybeRunCLI(os.Args); handled {
		os.Exit(code)
	}
	d := newDaemon()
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
