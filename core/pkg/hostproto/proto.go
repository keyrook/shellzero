// Package hostproto implements ShellZero's JSON message router and Chrome/Edge/Firefox
// Native Messaging framing used by shellzero-host to bridge browser extensions to
// real local PTYs, native SSH2 connections, SFTP file operations, SSH port
// forwarding (-L/-R/-D), and ~/.ssh/known_hosts management.
package hostproto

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
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/config"
	"github.com/keyrook/shellzero/core/pkg/localpty"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

const (
	HostVersion        = "0.2.0"
	maxNativeMsgBytes  = 1024 * 1024     // Chrome Native Messaging outbound cap (1 MiB)
	maxNativeSafeBytes = 960 * 1024      // Safe bounded payload ceiling for inventory replies
	maxInboundMsgBytes = 2 * 1024 * 1024 // Bounded inbound frame cap (2 MiB)
	outputChunkBytes   = 16 * 1024
)

var hostCapabilities = []string{"sftp", "tunnels", "known_hosts", "ssh_reload"}

// RouterOptions configures optional path overrides (primarily for testing).
// Untrusted extension messages can never override these paths.
type RouterOptions struct {
	KnownHostsPath string
	SSHConfigPath  string
}

// SFTPEntry describes a file or directory on the remote SFTP server.
type SFTPEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	IsDir     bool   `json:"is_dir"`
	IsSymlink bool   `json:"is_symlink"`
	Mode      string `json:"mode"`
	ModTime   int64  `json:"mod_time"`
}

// Incoming is a message sent from the browser extension to shellzero-host.
type Incoming struct {
	Type             string                 `json:"type"`
	ID               string                 `json:"id,omitempty"`
	ReqID            string                 `json:"req_id,omitempty"`
	Cols             uint16                 `json:"cols,omitempty"`
	Rows             uint16                 `json:"rows,omitempty"`
	Shell            string                 `json:"shell,omitempty"`
	Data             string                 `json:"data,omitempty"` // base64 bytes for "input" / "sftp_upload_chunk"
	Alias            string                 `json:"alias,omitempty"`
	Host             string                 `json:"host,omitempty"`
	Port             int                    `json:"port,omitempty"`
	User             string                 `json:"user,omitempty"`
	Password         string                 `json:"password,omitempty"`
	KeyPath          string                 `json:"key_path,omitempty"`
	KeyPassphrase    string                 `json:"key_passphrase,omitempty"`
	TrustFingerprint string                 `json:"trust_fingerprint,omitempty"`
	SaveHostKey      bool                   `json:"save_host_key,omitempty"`
	ProxyJump        string                 `json:"proxy_jump,omitempty"`
	Tunnels          []sshclient.TunnelSpec `json:"tunnels,omitempty"`

	// SFTP fields
	Path     string `json:"path,omitempty"`
	NewPath  string `json:"new_path,omitempty"`
	IsDir    bool   `json:"is_dir,omitempty"`
	MaxBytes int    `json:"max_bytes,omitempty"`
	Seq      int    `json:"seq,omitempty"`
	Total    int64  `json:"total,omitempty"`

	// Tunnel fields
	Tunnel   *sshclient.TunnelSpec `json:"tunnel,omitempty"`
	TunnelID string                `json:"tunnel_id,omitempty"`

	// Known Hosts fields
	Line   int    `json:"line,omitempty"`
	Marker string `json:"marker,omitempty"`
}

// Outgoing is a message sent from shellzero-host to the browser extension.
type Outgoing struct {
	Type         string                   `json:"type"`
	ID           string                   `json:"id,omitempty"`
	ReqID        string                   `json:"req_id,omitempty"`
	Version      string                   `json:"version,omitempty"`
	Capabilities []string                 `json:"capabilities,omitempty"`
	DefaultShell string                   `json:"default_shell,omitempty"`
	SSHHosts     []config.SSHHostConfig   `json:"ssh_hosts,omitempty"`
	Kind         string                   `json:"kind,omitempty"`
	Label        string                   `json:"label,omitempty"`
	Data         string                   `json:"data,omitempty"` // base64 bytes for "output" / "sftp_download_chunk"
	Reason       string                   `json:"reason,omitempty"`
	Message      string                   `json:"message,omitempty"`
	Host         string                   `json:"host,omitempty"`
	Fingerprint  string                   `json:"fingerprint,omitempty"`
	KeyType      string                   `json:"key_type,omitempty"`

	// SFTP response fields
	Path      string      `json:"path,omitempty"`
	Name      string      `json:"name,omitempty"`
	Op        string      `json:"op,omitempty"`
	Entries   []SFTPEntry `json:"entries,omitempty"`
	Content   string      `json:"content,omitempty"`
	Truncated *bool       `json:"truncated,omitempty"`
	Binary    *bool       `json:"binary,omitempty"`
	Size      int64       `json:"size,omitempty"`
	Seq       int         `json:"seq,omitempty"`
	Offset    int64       `json:"offset,omitempty"`
	Total     int64       `json:"total,omitempty"`
	EOF       bool        `json:"eof,omitempty"`

	// Tunnel & Known Hosts response fields
	Tunnels    []sshclient.TunnelStatus   `json:"tunnels,omitempty"`
	Tunnel     *sshclient.TunnelStatus    `json:"tunnel,omitempty"`
	KnownHosts []sshclient.KnownHostEntry `json:"known_hosts,omitempty"`
}

// ReadNativeMessage reads one Chrome/Edge/Firefox Native Messaging frame
// (4-byte little-endian length prefix + UTF-8 JSON).
func ReadNativeMessage(r io.Reader) (Incoming, error) {
	var msg Incoming
	var length uint32
	if err := binary.Read(r, binary.LittleEndian, &length); err != nil {
		return msg, err
	}
	if length == 0 || length > maxInboundMsgBytes {
		return msg, fmt.Errorf("hostproto: invalid message length %d", length)
	}
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil {
		return msg, err
	}
	if err := json.Unmarshal(buf, &msg); err != nil {
		return msg, fmt.Errorf("hostproto: decode json: %w", err)
	}
	return msg, nil
}

// WriteNativeMessage writes one Native Messaging frame (4-byte little-endian length + JSON).
func WriteNativeMessage(w io.Writer, msg Outgoing) error {
	payload, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	if len(payload) > maxNativeMsgBytes {
		return fmt.Errorf("hostproto: outgoing message exceeds 1 MiB limit (%d)", len(payload))
	}
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	_, err = w.Write(payload)
	return err
}

type liveTransport interface {
	io.ReadWriteCloser
	Resize(cols, rows uint16) error
}

type hostSession struct {
	id        string
	kind      string
	tr        liveTransport
	sshClient *sshclient.Client
	tunnels   *sshclient.TunnelManager
	ctx       context.Context
	cancel    context.CancelFunc
	sftpMu    sync.Mutex
	sftpCli   *sftp.Client
	closeOnce sync.Once
}

func newHostSession(id, kind string, tr liveTransport, sshCli *sshclient.Client) *hostSession {
	ctx, cancel := context.WithCancel(context.Background())
	s := &hostSession{
		id:        id,
		kind:      kind,
		tr:        tr,
		sshClient: sshCli,
		ctx:       ctx,
		cancel:    cancel,
	}
	if sshCli != nil && sshCli.SSHClient() != nil {
		s.tunnels = sshclient.NewTunnelManager(sshCli.SSHClient())
	}
	return s
}

// close terminates transport FIRST so any in-flight remote (-R) listener or SFTP
// channel unblocks immediately before tunnels and SFTP client teardown.
func (s *hostSession) close() {
	s.closeOnce.Do(func() {
		s.cancel()
		if s.tr != nil {
			_ = s.tr.Close()
		}
		if s.tunnels != nil {
			s.tunnels.CloseAll()
		}
		s.sftpMu.Lock()
		sc := s.sftpCli
		s.sftpCli = nil
		s.sftpMu.Unlock()
		if sc != nil {
			_ = sc.Close()
		}
	})
}

// Router manages live local PTY and SSH2 sessions for one extension connection.
type Router struct {
	sendFn      func(Outgoing) error
	opts        RouterOptions
	sendMu      sync.Mutex
	mu          sync.Mutex
	sessions    map[string]*hostSession
	sftpCancels map[string]context.CancelFunc
	uploads     map[string]*sftpUploadState
}

// NewRouter creates a session router that emits events via sendFn.
func NewRouter(sendFn func(Outgoing) error) *Router {
	return NewRouterWithOptions(sendFn, RouterOptions{})
}

// NewRouterWithOptions creates a router with optional path overrides for testing.
func NewRouterWithOptions(sendFn func(Outgoing) error, opts RouterOptions) *Router {
	return &Router{
		sendFn:      sendFn,
		opts:        opts,
		sessions:    make(map[string]*hostSession),
		sftpCancels: make(map[string]context.CancelFunc),
		uploads:     make(map[string]*sftpUploadState),
	}
}

func (r *Router) send(msg Outgoing) {
	r.sendMu.Lock()
	err := r.sendFn(msg)
	if err != nil && msg.Type != "error" && msg.ReqID != "" {
		_ = r.sendFn(Outgoing{
			Type:    "error",
			ID:      msg.ID,
			ReqID:   msg.ReqID,
			Message: err.Error(),
		})
	}
	r.sendMu.Unlock()
}

func (r *Router) getSession(id string) *hostSession {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sessions[id]
}

func (r *Router) knownHostsPath() string {
	if r.opts.KnownHostsPath != "" {
		return r.opts.KnownHostsPath
	}
	return expandHome("~/.ssh/known_hosts")
}

func (r *Router) sshConfigPath() string {
	if r.opts.SSHConfigPath != "" {
		return r.opts.SSHConfigPath
	}
	return expandHome("~/.ssh/config")
}

// Handle dispatches one incoming command from the browser extension.
func (r *Router) Handle(msg Incoming) {
	switch msg.Type {
	case "hello", "ping":
		r.handleHello()
	case "ssh_hosts_reload":
		r.handleSSHHostsReload(msg)
	case "open_local":
		r.handleOpenLocal(msg)
	case "open_ssh":
		go r.handleOpenSSH(msg)
	case "input":
		r.handleInput(msg)
	case "resize":
		r.handleResize(msg)
	case "close":
		r.handleClose(msg.ID)

	// SFTP commands (multiplexed over active SSH2 session)
	case "sftp_list":
		r.handleSFTPList(msg)
	case "sftp_preview":
		r.handleSFTPPreview(msg)
	case "sftp_download":
		r.handleSFTPDownload(msg)
	case "sftp_upload_start":
		r.handleSFTPUploadStart(msg)
	case "sftp_upload_chunk":
		r.handleSFTPUploadChunk(msg)
	case "sftp_upload_finish":
		r.handleSFTPUploadFinish(msg)
	case "sftp_cancel":
		r.cancelSFTP(msg.ID, msg.ReqID)
	case "sftp_mkdir":
		r.handleSFTPMkdir(msg)
	case "sftp_rename":
		r.handleSFTPRename(msg)
	case "sftp_delete":
		r.handleSFTPDelete(msg)

	// SSH Port Forwarding (-L / -R / -D)
	case "tunnel_start":
		r.handleTunnelStart(msg)
	case "tunnel_stop":
		r.handleTunnelStop(msg)
	case "tunnel_list":
		r.handleTunnelList(msg)

	// Trusted SSH Hosts (~/.ssh/known_hosts)
	case "known_hosts_list":
		r.handleKnownHostsList(msg)
	case "known_hosts_remove":
		r.handleKnownHostsRemove(msg)

	default:
		r.send(Outgoing{Type: "error", ID: msg.ID, ReqID: msg.ReqID, Message: fmt.Sprintf("unknown message type %q", msg.Type)})
	}
}

// CloseAll terminates every active session, SFTP transfer, and tunnel cleanly.
func (r *Router) CloseAll() {
	r.mu.Lock()
	all := make([]*hostSession, 0, len(r.sessions))
	for id, s := range r.sessions {
		all = append(all, s)
		delete(r.sessions, id)
	}
	cancels := make([]context.CancelFunc, 0, len(r.sftpCancels))
	for id, fn := range r.sftpCancels {
		cancels = append(cancels, fn)
		delete(r.sftpCancels, id)
	}
	ups := make([]*sftpUploadState, 0, len(r.uploads))
	for id, u := range r.uploads {
		ups = append(ups, u)
		delete(r.uploads, id)
	}
	r.mu.Unlock()

	for _, fn := range cancels {
		if fn != nil {
			fn()
		}
	}
	// Close transports FIRST so any blocked SFTP writes/tunnel listeners unblock immediately.
	for _, s := range all {
		s.close()
	}
	for _, u := range ups {
		u.abort(false)
	}
}

func (r *Router) handleHello() {
	hosts := r.discoverOpenSSHHosts()
	truncated := false
	for {
		out := Outgoing{
			Type:         "hello_ok",
			Version:      HostVersion,
			Capabilities: append([]string(nil), hostCapabilities...),
			DefaultShell: localpty.DefaultShell(),
			SSHHosts:     hosts,
			Truncated:    boolPtrIf(truncated),
		}
		if raw, err := json.Marshal(out); err == nil && len(raw) <= maxNativeSafeBytes {
			r.send(out)
			return
		}
		if len(hosts) == 0 {
			r.send(Outgoing{
				Type:         "hello_ok",
				Version:      HostVersion,
				Capabilities: append([]string(nil), hostCapabilities...),
				DefaultShell: localpty.DefaultShell(),
			})
			return
		}
		truncated = true
		hosts = hosts[:len(hosts)/2]
	}
}

func boolPtrIf(v bool) *bool {
	if !v {
		return nil
	}
	b := true
	return &b
}

func (r *Router) handleOpenLocal(msg Incoming) {
	if msg.ID == "" {
		r.send(Outgoing{Type: "error", Message: "open_local requires session id"})
		return
	}
	r.handleClose(msg.ID)

	p, err := localpty.Start(localpty.Options{
		Shell: msg.Shell,
		Cols:  msg.Cols,
		Rows:  msg.Rows,
	})
	if err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}
	s := newHostSession(msg.ID, "local", p, nil)
	r.attachSession(s, filepath.Base(p.Shell()))
}

type hostKeyPromptErr struct {
	host        string
	fingerprint string
	keyType     string
}

func (e *hostKeyPromptErr) Error() string {
	return fmt.Sprintf("verify host key %s (%s)", e.fingerprint, e.keyType)
}

func (r *Router) handleOpenSSH(msg Incoming) {
	if msg.ID == "" {
		r.send(Outgoing{Type: "error", Message: "open_ssh requires session id"})
		return
	}
	r.handleClose(msg.ID)

	host := strings.TrimSpace(msg.Host)
	port := msg.Port
	user := strings.TrimSpace(msg.User)
	keyPath := strings.TrimSpace(msg.KeyPath)
	proxyJump := strings.TrimSpace(msg.ProxyJump)
	keepAlive := 30
	sshCfg := r.loadUserSSHConfig()

	if msg.Alias != "" && sshCfg != nil {
		resolved := sshCfg.Resolve(msg.Alias)
		if host == "" {
			host = resolved.HostName
		}
		if port <= 0 {
			port = resolved.Port
		}
		if user == "" {
			user = resolved.User
		}
		if keyPath == "" && len(resolved.IdentityFiles) > 0 {
			keyPath = resolved.IdentityFiles[0]
		}
		if proxyJump == "" && resolved.ProxyJump != "" {
			proxyJump = resolved.ProxyJump
		}
		if resolved.ServerAliveInterval > 0 {
			keepAlive = resolved.ServerAliveInterval
		}
	}
	if port <= 0 {
		port = 22
	}
	if user == "" {
		user = os.Getenv("USER")
	}

	var keyPEM []byte
	if keyPath != "" {
		expanded := expandHome(keyPath)
		raw, err := os.ReadFile(expanded)
		if err != nil {
			r.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("read identity file %s: %v", keyPath, err)})
			return
		}
		keyPEM = raw
	} else if msg.Password == "" {
		// Try standard OpenSSH default private keys when no password or explicit key was provided.
		for _, candidate := range []string{"~/.ssh/id_ed25519", "~/.ssh/id_ecdsa", "~/.ssh/id_rsa"} {
			if raw, err := os.ReadFile(expandHome(candidate)); err == nil {
				keyPEM = raw
				break
			}
		}
	}

	knownHostsPath := r.knownHostsPath()
	knownHostsCB, khErr := sshclient.LoadKnownHosts(knownHostsPath)
	if khErr != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("known_hosts is unreadable or malformed (%s): %v", knownHostsPath, khErr)})
		return
	}
	hostKeyCB := func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		fp := sshclient.FingerprintSHA256(key)
		if knownHostsCB != nil {
			err := knownHostsCB(hostname, remote, key)
			if err == nil {
				return nil
			}
			var revokedErr *knownhosts.RevokedError
			if errors.As(err, &revokedErr) {
				return fmt.Errorf("host key for %s (%s) is REVOKED in known_hosts; refusing connection", hostname, fp)
			}
			var keyErr *knownhosts.KeyError
			if errors.As(err, &keyErr) && len(keyErr.Want) > 0 {
				return fmt.Errorf("WARNING: host key for %s has CHANGED (got %s %s); remove the old entry from %s if this change was expected", hostname, key.Type(), fp, knownHostsPath)
			}
			if !errors.As(err, &keyErr) {
				return fmt.Errorf("host key verification failed for %s: %w", hostname, err)
			}
		}
		if msg.TrustFingerprint != "" && fp == msg.TrustFingerprint {
			if msg.SaveHostKey {
				if err := sshclient.AppendKnownHost(knownHostsPath, hostname, key); err != nil {
					return fmt.Errorf("failed to save known_hosts: %w", err)
				}
			}
			return nil
		}
		return &hostKeyPromptErr{
			host:        hostname,
			fingerprint: fp,
			keyType:     key.Type(),
		}
	}

	var jumpOpts *sshclient.Options
	if proxyJump != "" && !strings.EqualFold(proxyJump, "none") {
		jHost, jUser, jPort, jKey := resolveJumpSpec(proxyJump, sshCfg, user)
		var jPEM []byte
		if jKey != "" {
			jPEM, _ = os.ReadFile(expandHome(jKey))
		}
		if len(jPEM) == 0 {
			jPEM = keyPEM
		}
		jumpOpts = &sshclient.Options{
			Host:            jHost,
			Port:            jPort,
			User:            jUser,
			PrivateKeyPEM:   jPEM,
			UseSSHAgent:     true,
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
		PrivateKeyPEM:     keyPEM,
		KeyPassphrase:     []byte(msg.KeyPassphrase),
		UseSSHAgent:       true,
		ProxyJump:         jumpOpts,
		HostKeyCallback:   hostKeyCB,
		Cols:              msg.Cols,
		Rows:              msg.Rows,
		KeepAliveInterval: time.Duration(keepAlive) * time.Second,
	})
	if err != nil {
		var promptErr *hostKeyPromptErr
		if errors.As(err, &promptErr) {
			r.send(Outgoing{
				Type:        "hostkey_prompt",
				ID:          msg.ID,
				Host:        promptErr.host,
				Fingerprint: promptErr.fingerprint,
				KeyType:     promptErr.keyType,
			})
			return
		}
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
		return
	}

	label := fmt.Sprintf("%s@%s", user, host)
	if msg.Alias != "" {
		label = msg.Alias
	}
	sid := msg.ID
	s := newHostSession(sid, "ssh", client, client)
	r.attachSession(s, label)

	// Start any auto-start port forwards requested with this SSH session asynchronously.
	if len(msg.Tunnels) > 0 && s.tunnels != nil {
		specs := append([]sshclient.TunnelSpec(nil), msg.Tunnels...)
		go func() {
			startedAny := false
			for _, spec := range specs {
				if s.ctx.Err() != nil {
					return
				}
				if _, terr := s.tunnels.Start(spec); terr != nil {
					r.send(Outgoing{
						Type:    "tunnel_err",
						ID:      sid,
						Message: terr.Error(),
					})
				} else {
					startedAny = true
				}
			}
			if startedAny && s.ctx.Err() == nil {
				r.send(Outgoing{
					Type:    "tunnel_list_ok",
					ID:      sid,
					Tunnels: s.tunnels.List(),
				})
			}
		}()
	}
}

func (r *Router) attachSession(s *hostSession, label string) {
	r.mu.Lock()
	r.sessions[s.id] = s
	r.mu.Unlock()

	r.send(Outgoing{Type: "opened", ID: s.id, Kind: s.kind, Label: label})

	go func() {
		buf := make([]byte, outputChunkBytes)
		for {
			n, err := s.tr.Read(buf)
			if n > 0 {
				r.send(Outgoing{
					Type: "output",
					ID:   s.id,
					Data: base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				reason := "closed"
				if !errors.Is(err, io.EOF) {
					reason = err.Error()
				}
				r.mu.Lock()
				if cur, ok := r.sessions[s.id]; ok && cur == s {
					delete(r.sessions, s.id)
				}
				r.mu.Unlock()
				// Close SSH transport FIRST so blocked SFTP/tunnel calls unblock immediately.
				s.close()
				r.abortSessionUploads(s.id)
				r.send(Outgoing{Type: "exit", ID: s.id, Reason: reason})
				return
			}
		}
	}()
}

func (r *Router) handleInput(msg Incoming) {
	raw, err := base64.StdEncoding.DecodeString(msg.Data)
	if err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: "invalid base64 input"})
		return
	}
	s := r.getSession(msg.ID)
	if s == nil {
		return
	}
	if _, err := s.tr.Write(raw); err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
	}
}

func (r *Router) handleResize(msg Incoming) {
	if msg.Cols == 0 || msg.Rows == 0 {
		return
	}
	s := r.getSession(msg.ID)
	if s == nil {
		return
	}
	_ = s.tr.Resize(msg.Cols, msg.Rows)
}

func (r *Router) handleClose(id string) {
	if id == "" {
		return
	}
	r.mu.Lock()
	s, ok := r.sessions[id]
	if ok {
		delete(r.sessions, id)
	}
	r.mu.Unlock()
	// Close transport FIRST so any in-flight upload write or -R listener unblocks immediately.
	if ok && s != nil {
		s.close()
	}
	r.abortSessionUploads(id)
}

func expandHome(p string) string {
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[2:])
		}
	}
	return p
}

func (r *Router) loadUserSSHConfig() *config.SSHConfig {
	f, err := os.Open(r.sshConfigPath())
	if err != nil {
		return nil
	}
	defer f.Close()
	cfg, err := config.ParseSSHConfig(f)
	if err != nil {
		return nil
	}
	return cfg
}

func (r *Router) discoverOpenSSHHosts() []config.SSHHostConfig {
	cfg := r.loadUserSSHConfig()
	if cfg == nil {
		return nil
	}
	aliases := cfg.HostAliases()
	out := make([]config.SSHHostConfig, 0, len(aliases))
	for _, a := range aliases {
		out = append(out, cfg.Resolve(a))
	}
	return out
}

func resolveJumpSpec(spec string, sshCfg *config.SSHConfig, defaultUser string) (host, user string, port int, keyPath string) {
	user = defaultUser
	port = 22
	target := strings.TrimSpace(spec)
	if u, rest, ok := strings.Cut(target, "@"); ok {
		user = u
		target = rest
	}
	if h, pStr, err := net.SplitHostPort(target); err == nil {
		target = h
		_, _ = fmt.Sscanf(pStr, "%d", &port)
	}
	host = target
	if sshCfg != nil {
		r := sshCfg.Resolve(target)
		if r.HostName != "" {
			host = r.HostName
		}
		if r.User != "" && !strings.Contains(spec, "@") {
			user = r.User
		}
		if r.Port > 0 && !strings.Contains(spec, ":") {
			port = r.Port
		}
		if len(r.IdentityFiles) > 0 {
			keyPath = r.IdentityFiles[0]
		}
	}
	return host, user, port, keyPath
}
