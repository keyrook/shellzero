// Package hostproto implements ShellZero's JSON message router and Chrome/Edge/Firefox
// Native Messaging framing used by shellzero-host to bridge browser extensions to
// real local PTYs and SSH2 connections.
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

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/config"
	"github.com/keyrook/shellzero/core/pkg/localpty"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

const (
	HostVersion        = "0.1.0"
	maxNativeMsgBytes  = 1024 * 1024 // Chrome Native Messaging outbound cap (1 MiB)
	outputChunkBytes   = 16 * 1024
)

// Incoming is a message sent from the browser extension to shellzero-host.
type Incoming struct {
	Type             string `json:"type"`
	ID               string `json:"id,omitempty"`
	Cols             uint16 `json:"cols,omitempty"`
	Rows             uint16 `json:"rows,omitempty"`
	Shell            string `json:"shell,omitempty"`
	Data             string `json:"data,omitempty"` // base64 bytes for "input"
	Alias            string `json:"alias,omitempty"`
	Host             string `json:"host,omitempty"`
	Port             int    `json:"port,omitempty"`
	User             string `json:"user,omitempty"`
	Password         string `json:"password,omitempty"`
	KeyPath          string `json:"key_path,omitempty"`
	KeyPassphrase    string `json:"key_passphrase,omitempty"`
	TrustFingerprint string `json:"trust_fingerprint,omitempty"`
	SaveHostKey      bool   `json:"save_host_key,omitempty"`
	ProxyJump        string `json:"proxy_jump,omitempty"`
}

// Outgoing is a message sent from shellzero-host to the browser extension.
type Outgoing struct {
	Type         string                 `json:"type"`
	ID           string                 `json:"id,omitempty"`
	Version      string                 `json:"version,omitempty"`
	DefaultShell string                 `json:"default_shell,omitempty"`
	SSHHosts     []config.SSHHostConfig `json:"ssh_hosts,omitempty"`
	Kind         string                 `json:"kind,omitempty"`
	Label        string                 `json:"label,omitempty"`
	Data         string                 `json:"data,omitempty"` // base64 bytes for "output"
	Reason       string                 `json:"reason,omitempty"`
	Message      string                 `json:"message,omitempty"`
	Host         string                 `json:"host,omitempty"`
	Fingerprint  string                 `json:"fingerprint,omitempty"`
	KeyType      string                 `json:"key_type,omitempty"`
}

// ReadNativeMessage reads one Chrome/Edge/Firefox Native Messaging frame
// (4-byte little-endian length prefix + UTF-8 JSON).
func ReadNativeMessage(r io.Reader) (Incoming, error) {
	var msg Incoming
	var length uint32
	if err := binary.Read(r, binary.LittleEndian, &length); err != nil {
		return msg, err
	}
	if length == 0 || length > maxNativeMsgBytes {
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

// Router manages live local PTY and SSH2 sessions for one extension connection.
type Router struct {
	sendFn   func(Outgoing) error
	sendMu   sync.Mutex
	mu       sync.Mutex
	sessions map[string]liveTransport
}

// NewRouter creates a session router that emits events via sendFn.
func NewRouter(sendFn func(Outgoing) error) *Router {
	return &Router{
		sendFn:   sendFn,
		sessions: make(map[string]liveTransport),
	}
}

func (r *Router) send(msg Outgoing) {
	r.sendMu.Lock()
	defer r.sendMu.Unlock()
	_ = r.sendFn(msg)
}

// Handle dispatches one incoming command from the browser extension.
func (r *Router) Handle(msg Incoming) {
	switch msg.Type {
	case "hello", "ping":
		r.handleHello()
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
	default:
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: fmt.Sprintf("unknown message type %q", msg.Type)})
	}
}

// CloseAll terminates every active session cleanly.
func (r *Router) CloseAll() {
	r.mu.Lock()
	all := make([]liveTransport, 0, len(r.sessions))
	for id, tr := range r.sessions {
		all = append(all, tr)
		delete(r.sessions, id)
	}
	r.mu.Unlock()
	for _, tr := range all {
		_ = tr.Close()
	}
}

func (r *Router) handleHello() {
	r.send(Outgoing{
		Type:         "hello_ok",
		Version:      HostVersion,
		DefaultShell: localpty.DefaultShell(),
		SSHHosts:     discoverOpenSSHHosts(),
	})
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
	r.attachSession(msg.ID, p, "local", filepath.Base(p.Shell()))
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
	sshCfg := loadUserSSHConfig()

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

	knownHostsPath := expandHome("~/.ssh/known_hosts")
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
	r.attachSession(msg.ID, client, "ssh", label)
}

func (r *Router) attachSession(id string, tr liveTransport, kind, label string) {
	r.mu.Lock()
	r.sessions[id] = tr
	r.mu.Unlock()

	r.send(Outgoing{Type: "opened", ID: id, Kind: kind, Label: label})

	go func() {
		buf := make([]byte, outputChunkBytes)
		for {
			n, err := tr.Read(buf)
			if n > 0 {
				r.send(Outgoing{
					Type: "output",
					ID:   id,
					Data: base64.StdEncoding.EncodeToString(buf[:n]),
				})
			}
			if err != nil {
				reason := "closed"
				if !errors.Is(err, io.EOF) {
					reason = err.Error()
				}
				r.mu.Lock()
				if cur, ok := r.sessions[id]; ok && cur == tr {
					delete(r.sessions, id)
				}
				r.mu.Unlock()
				_ = tr.Close()
				r.send(Outgoing{Type: "exit", ID: id, Reason: reason})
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
	r.mu.Lock()
	tr := r.sessions[msg.ID]
	r.mu.Unlock()
	if tr == nil {
		return
	}
	if _, err := tr.Write(raw); err != nil {
		r.send(Outgoing{Type: "error", ID: msg.ID, Message: err.Error()})
	}
}

func (r *Router) handleResize(msg Incoming) {
	if msg.Cols == 0 || msg.Rows == 0 {
		return
	}
	r.mu.Lock()
	tr := r.sessions[msg.ID]
	r.mu.Unlock()
	if tr == nil {
		return
	}
	_ = tr.Resize(msg.Cols, msg.Rows)
}

func (r *Router) handleClose(id string) {
	if id == "" {
		return
	}
	r.mu.Lock()
	tr, ok := r.sessions[id]
	if ok {
		delete(r.sessions, id)
	}
	r.mu.Unlock()
	if ok && tr != nil {
		_ = tr.Close()
	}
}

func expandHome(p string) string {
	if strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, p[2:])
		}
	}
	return p
}

func loadUserSSHConfig() *config.SSHConfig {
	f, err := os.Open(expandHome("~/.ssh/config"))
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

func discoverOpenSSHHosts() []config.SSHHostConfig {
	cfg := loadUserSSHConfig()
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

func loadKnownHostsCallback() ssh.HostKeyCallback {
	p := expandHome("~/.ssh/known_hosts")
	if _, err := os.Stat(p); err != nil {
		return nil
	}
	cb, err := knownhosts.New(p)
	if err != nil {
		return nil
	}
	return cb
}
