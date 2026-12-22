package sshclient

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	maxTunnelsPerSession = 32
	maxConnsPerTunnel    = 128
	socksHandshakeCap    = 10 * time.Second
	tunnelDialTimeout    = 15 * time.Second
)

// TunnelSpec defines a Local (-L), Remote (-R), or Dynamic SOCKS5 (-D) port forward.
type TunnelSpec struct {
	ID         string `json:"id,omitempty"`
	Kind       string `json:"kind"`                  // "local" | "remote" | "dynamic"
	BindAddr   string `json:"bind_addr,omitempty"`   // defaults to "127.0.0.1"
	BindPort   int    `json:"bind_port"`             // 0..65535 (0 = OS ephemeral port)
	TargetHost string `json:"target_host,omitempty"` // required for local/remote
	TargetPort int    `json:"target_port,omitempty"` // required for local/remote (1..65535)
}

// TunnelStatus reports live metrics and bound address for an active or stopped tunnel.
type TunnelStatus struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	BindAddr    string `json:"bind_addr"`
	BindPort    int    `json:"bind_port"`
	TargetHost  string `json:"target_host,omitempty"`
	TargetPort  int    `json:"target_port,omitempty"`
	Active      bool   `json:"active"`
	ActiveConns int64  `json:"active_conns"`
	BytesTX     int64  `json:"bytes_tx"`
	BytesRX     int64  `json:"bytes_rx"`
	Error       string `json:"error,omitempty"`
}

// ParseForwardSpec parses OpenSSH -L, -R, or -D arguments into a validated TunnelSpec.
//
// Supported forms:
//   - local / remote: "[bind_addr:]port:target_host:target_port" (supports IPv6 brackets like "[::1]:8080:[::1]:80")
//   - dynamic: "[bind_addr:]port" (supports "[::1]:1080" or "1080")
func ParseForwardSpec(kind, raw string) (TunnelSpec, error) {
	k := strings.ToLower(strings.TrimSpace(kind))
	s := strings.TrimSpace(raw)
	if s == "" {
		return TunnelSpec{}, errors.New("empty port-forward specification")
	}
	parts, err := splitForwardTokens(s)
	if err != nil {
		return TunnelSpec{}, err
	}

	switch k {
	case "local", "remote":
		var bindAddr, bindPortStr, targetHost, targetPortStr string
		switch len(parts) {
		case 3:
			bindAddr = "127.0.0.1"
			bindPortStr, targetHost, targetPortStr = parts[0], parts[1], parts[2]
		case 4:
			bindAddr, bindPortStr, targetHost, targetPortStr = parts[0], parts[1], parts[2], parts[3]
			if bindAddr == "" {
				bindAddr = "127.0.0.1"
			} else if bindAddr == "*" {
				if k == "remote" {
					bindAddr = "0.0.0.0"
				} else {
					return TunnelSpec{}, errors.New("wildcard bind address (*) is disabled for local tunnels; use 127.0.0.1")
				}
			}
		default:
			return TunnelSpec{}, fmt.Errorf("invalid %s forward %q (expected [bind_addr:]port:host:hostport)", k, raw)
		}
		bp, err := parseTunnelPort(bindPortStr, true)
		if err != nil {
			return TunnelSpec{}, fmt.Errorf("invalid bind port in %q: %w", raw, err)
		}
		tp, err := parseTunnelPort(targetPortStr, false)
		if err != nil {
			return TunnelSpec{}, fmt.Errorf("invalid target port in %q: %w", raw, err)
		}
		targetHost = strings.TrimSpace(targetHost)
		if targetHost == "" {
			return TunnelSpec{}, fmt.Errorf("missing target host in %q", raw)
		}
		spec := TunnelSpec{
			Kind:       k,
			BindAddr:   bindAddr,
			BindPort:   bp,
			TargetHost: targetHost,
			TargetPort: tp,
		}
		if err := validateTunnelSpec(&spec); err != nil {
			return TunnelSpec{}, err
		}
		return spec, nil

	case "dynamic":
		var bindAddr, bindPortStr string
		switch len(parts) {
		case 1:
			bindAddr = "127.0.0.1"
			bindPortStr = parts[0]
		case 2:
			bindAddr, bindPortStr = parts[0], parts[1]
			if bindAddr == "" {
				bindAddr = "127.0.0.1"
			}
		default:
			return TunnelSpec{}, fmt.Errorf("invalid dynamic SOCKS5 forward %q (expected [bind_addr:]port)", raw)
		}
		bp, err := parseTunnelPort(bindPortStr, true)
		if err != nil {
			return TunnelSpec{}, fmt.Errorf("invalid SOCKS5 port in %q: %w", raw, err)
		}
		spec := TunnelSpec{
			Kind:     "dynamic",
			BindAddr: bindAddr,
			BindPort: bp,
		}
		if err := validateTunnelSpec(&spec); err != nil {
			return TunnelSpec{}, err
		}
		return spec, nil

	default:
		return TunnelSpec{}, fmt.Errorf("unsupported tunnel kind %q", kind)
	}
}

func splitForwardTokens(s string) ([]string, error) {
	var out []string
	var cur strings.Builder
	inBracket := false
	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch ch {
		case '[':
			if inBracket || cur.Len() > 0 {
				return nil, fmt.Errorf("malformed bracket in %q", s)
			}
			inBracket = true
		case ']':
			if !inBracket {
				return nil, fmt.Errorf("unmatched ']' in %q", s)
			}
			inBracket = false
			if i+1 < len(s) && s[i+1] != ':' {
				return nil, fmt.Errorf("expected ':' after ']' in %q", s)
			}
		case ':':
			if inBracket {
				cur.WriteByte(ch)
			} else {
				out = append(out, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteByte(ch)
		}
	}
	if inBracket {
		return nil, fmt.Errorf("unclosed '[' in %q", s)
	}
	out = append(out, cur.String())
	return out, nil
}

func parseTunnelPort(raw string, allowZero bool) (int, error) {
	p, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return 0, fmt.Errorf("bad port %q", raw)
	}
	minPort := 1
	if allowZero {
		minPort = 0
	}
	if p < minPort || p > 65535 {
		return 0, fmt.Errorf("port %d out of range (%d..65535)", p, minPort)
	}
	return p, nil
}

func isLoopbackBindAddr(addr string) bool {
	a := strings.ToLower(strings.TrimSpace(addr))
	if a == "" || a == "localhost" {
		return true
	}
	ip := net.ParseIP(a)
	return ip != nil && ip.IsLoopback()
}

func validateTunnelSpec(spec *TunnelSpec) error {
	spec.Kind = strings.ToLower(strings.TrimSpace(spec.Kind))
	spec.BindAddr = strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(spec.BindAddr), "]"), "[")
	spec.TargetHost = strings.TrimPrefix(strings.TrimSuffix(strings.TrimSpace(spec.TargetHost), "]"), "[")
	if spec.BindAddr == "" {
		spec.BindAddr = "127.0.0.1"
	}
	if spec.BindPort < 0 || spec.BindPort > 65535 {
		return fmt.Errorf("bind port %d out of range", spec.BindPort)
	}
	switch spec.Kind {
	case "local":
		if !isLoopbackBindAddr(spec.BindAddr) {
			return fmt.Errorf("local tunnel bind address %q must be loopback (127.0.0.1 or ::1)", spec.BindAddr)
		}
		if spec.TargetHost == "" || spec.TargetPort < 1 || spec.TargetPort > 65535 {
			return errors.New("local tunnel requires valid target host and port (1..65535)")
		}
	case "dynamic":
		if !isLoopbackBindAddr(spec.BindAddr) {
			return fmt.Errorf("SOCKS5 bind address %q must be loopback (127.0.0.1 or ::1)", spec.BindAddr)
		}
		spec.TargetHost = ""
		spec.TargetPort = 0
	case "remote":
		if spec.TargetHost == "" || spec.TargetPort < 1 || spec.TargetPort > 65535 {
			return errors.New("remote tunnel requires valid local target host and port (1..65535)")
		}
	default:
		return fmt.Errorf("unsupported tunnel kind %q (expected local, remote, or dynamic)", spec.Kind)
	}
	return nil
}

type activeTunnel struct {
	spec        TunnelSpec
	boundAddr   string
	boundPort   int
	listener    net.Listener
	ctx         context.Context
	cancel      context.CancelFunc
	sem         chan struct{}
	active      atomic.Bool
	activeConns atomic.Int64
	bytesTX     atomic.Int64
	bytesRX     atomic.Int64

	stopOnce sync.Once

	errMu   sync.Mutex
	lastErr string

	connsMu sync.Mutex
	conns   map[net.Conn]struct{}
}

func (t *activeTunnel) trackConn(c net.Conn) bool {
	t.connsMu.Lock()
	defer t.connsMu.Unlock()
	if t.ctx.Err() != nil {
		return false
	}
	t.conns[c] = struct{}{}
	return true
}

func (t *activeTunnel) untrackConn(c net.Conn) {
	t.connsMu.Lock()
	delete(t.conns, c)
	t.connsMu.Unlock()
}

// stop cancels the tunnel context, immediately tears down every relayed socket,
// and closes the listener exactly once (never blocking relayed socket teardown
// behind a remote cancel-tcpip-forward reply).
func (t *activeTunnel) stop() {
	t.stopOnce.Do(func() {
		t.active.Store(false)
		t.cancel()

		t.connsMu.Lock()
		conns := make([]net.Conn, 0, len(t.conns))
		for c := range t.conns {
			conns = append(conns, c)
		}
		t.conns = make(map[net.Conn]struct{})
		t.connsMu.Unlock()
		for _, c := range conns {
			_ = c.Close()
		}

		if t.listener != nil {
			_ = t.listener.Close()
		}
	})
}

func (t *activeTunnel) status() TunnelStatus {
	t.errMu.Lock()
	errStr := t.lastErr
	t.errMu.Unlock()
	return TunnelStatus{
		ID:          t.spec.ID,
		Kind:        t.spec.Kind,
		BindAddr:    t.boundAddr,
		BindPort:    t.boundPort,
		TargetHost:  t.spec.TargetHost,
		TargetPort:  t.spec.TargetPort,
		Active:      t.active.Load(),
		ActiveConns: t.activeConns.Load(),
		BytesTX:     t.bytesTX.Load(),
		BytesRX:     t.bytesRX.Load(),
		Error:       errStr,
	}
}

// TunnelManager manages multiplexed SSH2 port forwards (-L, -R, -D) bound to a
// single live *ssh.Client lifecycle.
type TunnelManager struct {
	conn       *ssh.Client
	mu         sync.Mutex
	closed     bool
	nextSeq    uint64
	order      []string
	tunnels    map[string]*activeTunnel
	pendingIDs map[string]struct{}
}

// NewTunnelManager constructs a port-forwarding manager attached to conn.
func NewTunnelManager(conn *ssh.Client) *TunnelManager {
	return &TunnelManager{
		conn:       conn,
		tunnels:    make(map[string]*activeTunnel),
		pendingIDs: make(map[string]struct{}),
	}
}

// Start opens a Local (-L), Remote (-R), or Dynamic SOCKS5 (-D) port forward.
// Capacity and ID uniqueness are reserved atomically before calling Listen so
// concurrent starts can never exceed maxTunnelsPerSession or register duplicates.
func (m *TunnelManager) Start(spec TunnelSpec) (TunnelStatus, error) {
	if err := validateTunnelSpec(&spec); err != nil {
		return TunnelStatus{}, err
	}

	m.mu.Lock()
	if m.closed || m.conn == nil {
		m.mu.Unlock()
		return TunnelStatus{}, errors.New("sshclient: SSH session closed")
	}
	if len(m.tunnels)+len(m.pendingIDs) >= maxTunnelsPerSession {
		m.mu.Unlock()
		return TunnelStatus{}, fmt.Errorf("sshclient: maximum %d tunnels per session reached", maxTunnelsPerSession)
	}
	if spec.ID == "" {
		m.nextSeq++
		spec.ID = fmt.Sprintf("tun-%d", m.nextSeq)
	}
	if _, exists := m.tunnels[spec.ID]; exists {
		m.mu.Unlock()
		return TunnelStatus{}, fmt.Errorf("sshclient: tunnel %q is already running", spec.ID)
	}
	if _, pending := m.pendingIDs[spec.ID]; pending {
		m.mu.Unlock()
		return TunnelStatus{}, fmt.Errorf("sshclient: tunnel %q is already starting", spec.ID)
	}
	m.pendingIDs[spec.ID] = struct{}{}
	conn := m.conn
	m.mu.Unlock()

	releasePending := func() {
		m.mu.Lock()
		delete(m.pendingIDs, spec.ID)
		m.mu.Unlock()
	}

	listenAddr := net.JoinHostPort(spec.BindAddr, strconv.Itoa(spec.BindPort))
	var (
		ln  net.Listener
		err error
	)
	if spec.Kind == "remote" {
		ln, err = conn.Listen("tcp", listenAddr)
	} else {
		ln, err = net.Listen("tcp", listenAddr)
	}
	if err != nil {
		releasePending()
		return TunnelStatus{}, fmt.Errorf("sshclient: listen %s (%s): %w", listenAddr, spec.Kind, err)
	}

	boundAddr := spec.BindAddr
	boundPort := spec.BindPort
	if ta, ok := ln.Addr().(*net.TCPAddr); ok {
		if ta.IP != nil && len(ta.IP) > 0 {
			boundAddr = ta.IP.String()
		}
		if ta.Port > 0 {
			boundPort = ta.Port
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	t := &activeTunnel{
		spec:      spec,
		boundAddr: boundAddr,
		boundPort: boundPort,
		listener:  ln,
		ctx:       ctx,
		cancel:    cancel,
		sem:       make(chan struct{}, maxConnsPerTunnel),
		conns:     make(map[net.Conn]struct{}),
	}
	t.active.Store(true)

	m.mu.Lock()
	delete(m.pendingIDs, spec.ID)
	if m.closed {
		m.mu.Unlock()
		t.stop()
		return TunnelStatus{}, errors.New("sshclient: SSH session closed")
	}
	m.tunnels[spec.ID] = t
	m.order = append(m.order, spec.ID)
	m.mu.Unlock()

	go m.acceptLoop(t, conn)
	return t.status(), nil
}

// Stop terminates and removes a single tunnel by ID.
func (m *TunnelManager) Stop(id string) bool {
	m.mu.Lock()
	t, ok := m.tunnels[id]
	if ok {
		delete(m.tunnels, id)
		filtered := m.order[:0]
		for _, oid := range m.order {
			if oid != id {
				filtered = append(filtered, oid)
			}
		}
		m.order = filtered
	}
	m.mu.Unlock()

	if ok {
		t.stop()
	}
	return ok
}

// List returns live status snapshots of all tunnels in deterministic start order.
func (m *TunnelManager) List() []TunnelStatus {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]TunnelStatus, 0, len(m.order))
	for _, id := range m.order {
		if t, ok := m.tunnels[id]; ok {
			out = append(out, t.status())
		}
	}
	return out
}

// CloseAll stops every active listener and proxied socket immediately.
func (m *TunnelManager) CloseAll() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	all := make([]*activeTunnel, 0, len(m.tunnels))
	for _, t := range m.tunnels {
		all = append(all, t)
	}
	m.tunnels = make(map[string]*activeTunnel)
	m.order = nil
	m.mu.Unlock()

	for _, t := range all {
		t.stop()
	}
}

func (m *TunnelManager) acceptLoop(t *activeTunnel, sshConn *ssh.Client) {
	defer t.stop()
	for {
		c, err := t.listener.Accept()
		if err != nil {
			if t.ctx.Err() == nil {
				t.errMu.Lock()
				t.lastErr = err.Error()
				t.errMu.Unlock()
			}
			return
		}
		select {
		case t.sem <- struct{}{}:
		default:
			_ = c.Close()
			continue
		}
		if !t.trackConn(c) {
			<-t.sem
			_ = c.Close()
			return
		}
		t.activeConns.Add(1)
		go func(src net.Conn) {
			releaseSemNow := true
			defer func() {
				t.untrackConn(src)
				_ = src.Close()
				t.activeConns.Add(-1)
				if releaseSemNow {
					<-t.sem
				}
			}()
			switch t.spec.Kind {
			case "local":
				releaseSemNow = m.handleLocalConn(t, sshConn, src)
			case "remote":
				m.handleRemoteConn(t, src)
			case "dynamic":
				releaseSemNow = m.handleSocks5Conn(t, sshConn, src)
			}
		}(c)
	}
}

// dialSSHBounded dials dest over sshConn with a deadline while keeping the
// tunnel semaphore slot reserved until the underlying ssh.Client.Dial call
// actually completes (preventing unbounded goroutine accumulation if a peer
// stalls channel-open replies). Returns (conn, err, callerReleasesSem).
func dialSSHBounded(t *activeTunnel, sshConn *ssh.Client, dest string) (net.Conn, error, bool) {
	type res struct {
		c   net.Conn
		err error
	}
	ch := make(chan res, 1)
	go func() {
		c, err := sshConn.Dial("tcp", dest)
		ch <- res{c: c, err: err}
	}()

	timer := time.NewTimer(tunnelDialTimeout)
	defer timer.Stop()

	select {
	case r := <-ch:
		return r.c, r.err, true
	case <-t.ctx.Done():
		go func() {
			r := <-ch
			if r.c != nil {
				_ = r.c.Close()
			}
			<-t.sem
		}()
		return nil, t.ctx.Err(), false
	case <-timer.C:
		go func() {
			r := <-ch
			if r.c != nil {
				_ = r.c.Close()
			}
			<-t.sem
		}()
		return nil, context.DeadlineExceeded, false
	}
}

func (m *TunnelManager) handleLocalConn(t *activeTunnel, sshConn *ssh.Client, localConn net.Conn) bool {
	dest := net.JoinHostPort(t.spec.TargetHost, strconv.Itoa(t.spec.TargetPort))
	remoteConn, err, releaseNow := dialSSHBounded(t, sshConn, dest)
	if err != nil {
		return releaseNow
	}
	if !t.trackConn(remoteConn) {
		_ = remoteConn.Close()
		return true
	}
	defer func() {
		t.untrackConn(remoteConn)
		_ = remoteConn.Close()
	}()
	relayBidirectional(localConn, remoteConn, &t.bytesTX, &t.bytesRX)
	return true
}

func (m *TunnelManager) handleRemoteConn(t *activeTunnel, remoteConn net.Conn) {
	dest := net.JoinHostPort(t.spec.TargetHost, strconv.Itoa(t.spec.TargetPort))
	dialer := &net.Dialer{Timeout: tunnelDialTimeout}
	localConn, err := dialer.DialContext(t.ctx, "tcp", dest)
	if err != nil {
		return
	}
	if !t.trackConn(localConn) {
		_ = localConn.Close()
		return
	}
	defer func() {
		t.untrackConn(localConn)
		_ = localConn.Close()
	}()
	// From user's local perspective: remoteConn -> localConn is RX, localConn -> remoteConn is TX.
	relayBidirectional(localConn, remoteConn, &t.bytesTX, &t.bytesRX)
}

func (m *TunnelManager) handleSocks5Conn(t *activeTunnel, sshConn *ssh.Client, clientConn net.Conn) bool {
	_ = clientConn.SetDeadline(time.Now().Add(socksHandshakeCap))

	// 1. Greeting: VER(1) | NMETHODS(1) | METHODS(1..255)
	var hdr [2]byte
	if _, err := io.ReadFull(clientConn, hdr[:]); err != nil {
		return true
	}
	if hdr[0] != 0x05 || hdr[1] == 0 {
		return true
	}
	methods := make([]byte, hdr[1])
	if _, err := io.ReadFull(clientConn, methods); err != nil {
		return true
	}
	hasNoAuth := false
	for _, m := range methods {
		if m == 0x00 {
			hasNoAuth = true
			break
		}
	}
	if !hasNoAuth {
		_, _ = clientConn.Write([]byte{0x05, 0xFF})
		return true
	}
	if _, err := clientConn.Write([]byte{0x05, 0x00}); err != nil {
		return true
	}

	// 2. Request: VER(1) | CMD(1) | RSV(1) | ATYP(1) | DST.ADDR | DST.PORT(2)
	var req [4]byte
	if _, err := io.ReadFull(clientConn, req[:]); err != nil {
		return true
	}
	if req[0] != 0x05 {
		return true
	}
	if req[1] != 0x01 { // Only CONNECT is supported
		_ = writeSocks5Reply(clientConn, 0x07)
		return true
	}
	var host string
	switch req[3] {
	case 0x01: // IPv4
		var ip [4]byte
		if _, err := io.ReadFull(clientConn, ip[:]); err != nil {
			return true
		}
		host = net.IP(ip[:]).String()
	case 0x03: // Domain name
		var l [1]byte
		if _, err := io.ReadFull(clientConn, l[:]); err != nil || l[0] == 0 {
			_ = writeSocks5Reply(clientConn, 0x01)
			return true
		}
		dom := make([]byte, l[0])
		if _, err := io.ReadFull(clientConn, dom); err != nil {
			return true
		}
		host = string(dom)
	case 0x04: // IPv6
		var ip [16]byte
		if _, err := io.ReadFull(clientConn, ip[:]); err != nil {
			return true
		}
		host = net.IP(ip[:]).String()
	default:
		_ = writeSocks5Reply(clientConn, 0x08) // Address type not supported
		return true
	}
	var portBuf [2]byte
	if _, err := io.ReadFull(clientConn, portBuf[:]); err != nil {
		return true
	}
	port := int(binary.BigEndian.Uint16(portBuf[:]))
	if port <= 0 {
		_ = writeSocks5Reply(clientConn, 0x01)
		return true
	}

	// Clear handshake deadline before dialing & proxying.
	_ = clientConn.SetDeadline(time.Time{})

	dest := net.JoinHostPort(host, strconv.Itoa(port))
	remoteConn, err, releaseNow := dialSSHBounded(t, sshConn, dest)
	if err != nil {
		rep := byte(0x01)
		lower := strings.ToLower(err.Error())
		if strings.Contains(lower, "refused") {
			rep = 0x05
		} else if strings.Contains(lower, "unreachable") || strings.Contains(lower, "no such host") {
			rep = 0x04
		}
		_ = writeSocks5Reply(clientConn, rep)
		return releaseNow
	}
	if !t.trackConn(remoteConn) {
		_ = remoteConn.Close()
		_ = writeSocks5Reply(clientConn, 0x01)
		return true
	}
	defer func() {
		t.untrackConn(remoteConn)
		_ = remoteConn.Close()
	}()

	if err := writeSocks5Reply(clientConn, 0x00); err != nil {
		return true
	}
	relayBidirectional(clientConn, remoteConn, &t.bytesTX, &t.bytesRX)
	return true
}

func writeSocks5Reply(w io.Writer, rep byte) error {
	_, err := w.Write([]byte{0x05, rep, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
	return err
}

type countingWriter struct {
	dst   io.Writer
	count *atomic.Int64
}

func (w countingWriter) Write(p []byte) (int, error) {
	n, err := w.dst.Write(p)
	if n > 0 {
		w.count.Add(int64(n))
	}
	return n, err
}

func closeWriteHalf(c net.Conn) {
	type closeWriter interface {
		CloseWrite() error
	}
	if cw, ok := c.(closeWriter); ok {
		_ = cw.CloseWrite()
		return
	}
	_ = c.Close()
}

func relayBidirectional(localConn, remoteConn net.Conn, tx, rx *atomic.Int64) {
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(countingWriter{dst: remoteConn, count: tx}, localConn)
		closeWriteHalf(remoteConn)
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(countingWriter{dst: localConn, count: rx}, remoteConn)
		closeWriteHalf(localConn)
	}()
	wg.Wait()
}
