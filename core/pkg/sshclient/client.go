// Package sshclient implements ShellGo/ShellZero's native SSH2 transport on top
// of golang.org/x/crypto/ssh with UTF-8 PTY defaults, strict host-key
// verification, known_hosts persistence, SSH Agent (SSH_AUTH_SOCK), ProxyJump
// bastion tunneling, window resizing, and mobile-friendly keepalives.
package sshclient

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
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
	"golang.org/x/crypto/ssh/agent"
	"golang.org/x/crypto/ssh/knownhosts"
)

// Options configures an SSH2 terminal connection.
type Options struct {
	Host              string
	DialHost          string // Optional pre-resolved IP/host for TCP dialing (preserves Host for known_hosts)
	Port              int
	User              string
	Password          string
	PrivateKeyPEM     []byte
	KeyPassphrase     []byte
	UseSSHAgent       bool                // Try SSH_AUTH_SOCK agent keys when available
	ProxyJump         *Options            // Optional bastion/jump SSH host
	HostKeyCallback   ssh.HostKeyCallback // Required; never defaults to insecure ignore
	Term              string              // Defaults to "xterm-256color"
	Cols              uint16
	Rows              uint16
	DialTimeout       time.Duration
	KeepAliveInterval time.Duration
	KeepAliveTimeout  time.Duration // Per-probe deadline; defaults to 10s
	KeepAliveMaxMissed int          // Consecutive timeouts before closing transport; defaults to 2
	KeyboardInteractive ssh.KeyboardInteractiveChallenge
	Env               map[string]string
}

// Client is an active interactive SSH2 PTY session implementing io.ReadWriteCloser
// and Resize(cols, rows) for ShellZero's session layer.
type Client struct {
	jumpConn  *ssh.Client
	agentConn net.Conn
	conn      *ssh.Client
	session   *ssh.Session
	stdin     io.WriteCloser
	stdout    io.Reader
	stopKeep  chan struct{}
	closeMu   sync.Mutex
	closed    bool
}

// FingerprintSHA256 returns the standard OpenSSH SHA256:<base64> host key fingerprint.
func FingerprintSHA256(pub ssh.PublicKey) string {
	sum := sha256.Sum256(pub.Marshal())
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

// knownHostsMu serializes known_hosts reads and atomic replacements across
// concurrent SSH connection attempts in the same process.
var knownHostsMu sync.Mutex

// LoadKnownHosts parses knownHostsPath under knownHostsMu. If the file does
// not exist, it returns (nil, nil). Any parse or read error is surfaced.
func LoadKnownHosts(knownHostsPath string) (ssh.HostKeyCallback, error) {
	if knownHostsPath == "" {
		return nil, nil
	}
	knownHostsMu.Lock()
	defer knownHostsMu.Unlock()
	if _, err := os.Stat(knownHostsPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	return knownhosts.New(knownHostsPath)
}

// AppendKnownHost persists a verified host key into an OpenSSH known_hosts file
// (creating parent directory 0700 and file 0600 if needed) without duplicating
// an identical existing entry.
func AppendKnownHost(knownHostsPath, hostname string, key ssh.PublicKey) error {
	if knownHostsPath == "" || hostname == "" || key == nil {
		return errors.New("sshclient: invalid known_hosts arguments")
	}
	knownHostsMu.Lock()
	defer knownHostsMu.Unlock()

	dir := filepath.Dir(knownHostsPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("sshclient: create ssh dir: %w", err)
	}
	line := knownhosts.Line([]string{knownhosts.Normalize(hostname)}, key)
	if existing, err := os.ReadFile(knownHostsPath); err == nil {
		for _, l := range strings.Split(string(existing), "\n") {
			if strings.TrimSpace(l) == line {
				return nil
			}
		}
	}
	f, err := os.OpenFile(knownHostsPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("sshclient: open known_hosts: %w", err)
	}
	defer f.Close()
	_, err = fmt.Fprintln(f, line)
	return err
}

func lineMatchesHost(rawLine, hostname string, probeKey ssh.PublicKey) bool {
	tmp, err := os.CreateTemp("", ".kh-match-*")
	if err != nil {
		return false
	}
	name := tmp.Name()
	defer os.Remove(name)
	_, _ = tmp.WriteString(rawLine + "\n")
	_ = tmp.Close()
	cb, err := knownhosts.New(name)
	if err != nil {
		return false
	}
	dummyAddr := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 22}
	err = cb(hostname, dummyAddr, probeKey)
	if err == nil {
		return true
	}
	var ke *knownhosts.KeyError
	return errors.As(err, &ke) && len(ke.Want) > 0
}

// ReplaceKnownHost atomically replaces any existing entries matching hostname
// (including plain, hashed |1|, and wildcard patterns) in knownHostsPath with
// key, preserving all other hosts and @revoked markers.
func ReplaceKnownHost(knownHostsPath, hostname string, key ssh.PublicKey) error {
	if knownHostsPath == "" || hostname == "" || key == nil {
		return errors.New("sshclient: invalid known_hosts arguments")
	}
	knownHostsMu.Lock()
	defer knownHostsMu.Unlock()

	dir := filepath.Dir(knownHostsPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("sshclient: create ssh dir: %w", err)
	}
	norm := knownhosts.Normalize(hostname)
	newLine := knownhosts.Line([]string{norm}, key)

	var kept []string
	if existing, err := os.ReadFile(knownHostsPath); err == nil {
		for _, rawLine := range strings.Split(string(existing), "\n") {
			trimmed := strings.TrimSpace(rawLine)
			if trimmed == "" {
				continue
			}
			// Keep comments and markers (e.g. @revoked) untouched.
			if strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "@") {
				kept = append(kept, rawLine)
				continue
			}
			fields := strings.Fields(trimmed)
			if len(fields) < 3 {
				kept = append(kept, rawLine)
				continue
			}
			hostsField := fields[0]
			var remHosts []string
			for _, h := range strings.Split(hostsField, ",") {
				if knownhosts.Normalize(h) == norm {
					continue
				}
				remHosts = append(remHosts, h)
			}
			if len(remHosts) == 0 {
				continue
			}
			candidate := rawLine
			if len(remHosts) != len(strings.Split(hostsField, ",")) {
				candidate = strings.Join(remHosts, ",") + " " + strings.Join(fields[1:], " ")
			}
			// Also strip hashed (|1|...) or wildcard entries that match this hostname.
			if lineMatchesHost(candidate, hostname, key) {
				continue
			}
			kept = append(kept, candidate)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("sshclient: read known_hosts: %w", err)
	}
	kept = append(kept, newLine)

	tmp, err := os.CreateTemp(dir, ".known_hosts.tmp.*")
	if err != nil {
		return fmt.Errorf("sshclient: create temp known_hosts: %w", err)
	}
	tmpName := tmp.Name()
	content := strings.Join(kept, "\n") + "\n"
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: chmod known_hosts: %w", err)
	}
	if _, err := tmp.WriteString(content); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: write known_hosts: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: sync known_hosts: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: close known_hosts: %w", err)
	}
	if err := os.Rename(tmpName, knownHostsPath); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: rename known_hosts: %w", err)
	}
	return nil
}

func buildClientConfig(opts Options) (*ssh.ClientConfig, net.Conn, error) {
	if opts.Host == "" {
		return nil, nil, errors.New("sshclient: host is required")
	}
	if opts.User == "" {
		return nil, nil, errors.New("sshclient: user is required")
	}
	if opts.HostKeyCallback == nil {
		return nil, nil, errors.New("sshclient: HostKeyCallback is required (refusing unverified host key)")
	}
	timeout := opts.DialTimeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}

	var (
		authMethods []ssh.AuthMethod
		agentConn   net.Conn
	)

	if opts.UseSSHAgent {
		if sock := os.Getenv("SSH_AUTH_SOCK"); sock != "" {
			if conn, err := net.DialTimeout("unix", sock, 2*time.Second); err == nil {
				ag := agent.NewClient(conn)
				authMethods = append(authMethods, ssh.PublicKeysCallback(ag.Signers))
				agentConn = conn
			}
		}
	}

	if len(opts.PrivateKeyPEM) > 0 {
		var (
			signer ssh.Signer
			err    error
		)
		if len(opts.KeyPassphrase) > 0 {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(opts.PrivateKeyPEM, opts.KeyPassphrase)
		} else {
			signer, err = ssh.ParsePrivateKey(opts.PrivateKeyPEM)
		}
		if err != nil {
			if agentConn != nil {
				_ = agentConn.Close()
			}
			return nil, nil, fmt.Errorf("sshclient: parse private key: %w", err)
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))
	}

	if opts.Password != "" {
		authMethods = append(authMethods, ssh.Password(opts.Password))
	}

	if opts.KeyboardInteractive != nil {
		authMethods = append(authMethods, ssh.KeyboardInteractive(opts.KeyboardInteractive))
	} else if opts.Password != "" {
		pw := opts.Password
		used := false
		authMethods = append(authMethods, ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
			answers := make([]string, len(questions))
			if !used && len(questions) == 1 && !echos[0] && IsStaticPasswordPrompt(questions[0]) {
				used = true
				answers[0] = pw
			}
			return answers, nil
		}))
	}

	if len(authMethods) == 0 {
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, nil, errors.New("sshclient: at least one auth method (agent, key, or password) is required")
	}

	return &ssh.ClientConfig{
		User:            opts.User,
		Auth:            authMethods,
		HostKeyCallback: opts.HostKeyCallback,
		Timeout:         timeout,
		ClientVersion:   "SSH-2.0-ShellZero",
	}, agentConn, nil
}

func dialSSHClient(ctx context.Context, opts Options, via *ssh.Client) (*ssh.Client, net.Conn, error) {
	cfg, agentConn, err := buildClientConfig(opts)
	if err != nil {
		return nil, nil, err
	}
	port := opts.Port
	if port <= 0 {
		port = 22
	}
	logicalAddr := net.JoinHostPort(opts.Host, fmt.Sprintf("%d", port))
	dialTarget := logicalAddr
	if via == nil && strings.TrimSpace(opts.DialHost) != "" {
		dialTarget = net.JoinHostPort(strings.TrimSpace(opts.DialHost), fmt.Sprintf("%d", port))
	}

	var rawConn net.Conn
	if via != nil {
		rawConn, err = via.DialContext(ctx, "tcp", logicalAddr)
		if err != nil {
			if agentConn != nil {
				_ = agentConn.Close()
			}
			return nil, nil, fmt.Errorf("sshclient: proxy dial %s: %w", logicalAddr, err)
		}
	} else {
		dialer := &net.Dialer{Timeout: cfg.Timeout}
		rawConn, err = dialer.DialContext(ctx, "tcp", dialTarget)
		if err != nil {
			if agentConn != nil {
				_ = agentConn.Close()
			}
			return nil, nil, fmt.Errorf("sshclient: dial %s: %w", logicalAddr, err)
		}
	}

	// Enforce context cancellation across the entire SSH handshake, not only TCP dial.
	stopCancel := context.AfterFunc(ctx, func() {
		_ = rawConn.Close()
	})
	c, chans, reqs, err := ssh.NewClientConn(rawConn, logicalAddr, cfg)
	if !stopCancel() {
		// Context already fired while handshake was completing.
		if c != nil {
			_ = c.Close()
		}
		_ = rawConn.Close()
		if agentConn != nil {
			_ = agentConn.Close()
		}
		if ctx.Err() != nil {
			return nil, nil, fmt.Errorf("sshclient: handshake %s: %w", logicalAddr, ctx.Err())
		}
	}
	if err != nil {
		_ = rawConn.Close()
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, nil, fmt.Errorf("sshclient: handshake %s: %w", logicalAddr, err)
	}
	return ssh.NewClient(c, chans, reqs), agentConn, nil
}

// Connect establishes an SSH2 connection (optionally via ProxyJump), allocates
// a UTF-8 PTY, and starts the remote interactive login shell.
func Connect(ctx context.Context, opts Options) (*Client, error) {
	if opts.Term == "" {
		opts.Term = "xterm-256color"
	}
	if opts.Cols == 0 {
		opts.Cols = 80
	}
	if opts.Rows == 0 {
		opts.Rows = 24
	}

	var (
		jumpClient *ssh.Client
		jumpAgent  net.Conn
		err        error
	)
	if opts.ProxyJump != nil {
		jumpClient, jumpAgent, err = dialSSHClient(ctx, *opts.ProxyJump, nil)
		if err != nil {
			return nil, fmt.Errorf("sshclient: jump host: %w", err)
		}
		if jumpAgent != nil {
			_ = jumpAgent.Close()
		}
	}

	sshClient, agentConn, err := dialSSHClient(ctx, opts, jumpClient)
	if err != nil {
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		return nil, err
	}

	// Enforce context cancellation across session / PTY / shell setup as well.
	stopSetupCancel := context.AfterFunc(ctx, func() {
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
	})
	cleanupAll := func() {
		stopSetupCancel()
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
	}

	sess, err := sshClient.NewSession()
	if err != nil {
		cleanupAll()
		return nil, fmt.Errorf("sshclient: new session: %w", err)
	}

	// Best-effort UTF-8 locale setup; servers without AcceptEnv simply decline.
	_ = sess.Setenv("LANG", "en_US.UTF-8")
	_ = sess.Setenv("LC_CTYPE", "en_US.UTF-8")
	for k, v := range opts.Env {
		_ = sess.Setenv(k, v)
	}

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
		ssh.IUTF8:         1, // Enable UTF-8 erase semantics in remote TTY line discipline
	}
	if err := sess.RequestPty(opts.Term, int(opts.Rows), int(opts.Cols), modes); err != nil {
		_ = sess.Close()
		cleanupAll()
		return nil, fmt.Errorf("sshclient: request pty: %w", err)
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		cleanupAll()
		return nil, fmt.Errorf("sshclient: stdin pipe: %w", err)
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		cleanupAll()
		return nil, fmt.Errorf("sshclient: stdout pipe: %w", err)
	}

	if err := sess.Shell(); err != nil {
		_ = sess.Close()
		cleanupAll()
		return nil, fmt.Errorf("sshclient: start shell: %w", err)
	}
	if !stopSetupCancel() {
		_ = sess.Close()
		cleanupAll()
		return nil, fmt.Errorf("sshclient: setup cancelled: %w", ctx.Err())
	}

	cl := &Client{
		jumpConn:  jumpClient,
		agentConn: agentConn,
		conn:      sshClient,
		session:   sess,
		stdin:     stdin,
		stdout:    stdout,
		stopKeep:  make(chan struct{}),
	}

	if opts.KeepAliveInterval > 0 {
		kaTimeout := opts.KeepAliveTimeout
		if kaTimeout <= 0 {
			kaTimeout = 10 * time.Second
		}
		maxMissed := opts.KeepAliveMaxMissed
		if maxMissed <= 0 {
			maxMissed = 2
		}
		go cl.keepAliveLoop(opts.KeepAliveInterval, kaTimeout, maxMissed)
	}

	return cl, nil
}

// IsStaticPasswordPrompt returns true only for standard PAM static-password prompts
// and strictly excludes OTP / OATH / 2FA / verification code challenges.
func IsStaticPasswordPrompt(question string) bool {
	p := strings.ToLower(strings.TrimSpace(question))
	if !strings.Contains(p, "password") {
		return false
	}
	for _, blocked := range []string{"one-time", "onetime", "otp", "oath", "verification", "token", "code", "passcode", "totp", "duo", "mfa", "2fa"} {
		if strings.Contains(p, blocked) {
			return false
		}
	}
	return true
}

func (c *Client) keepAliveLoop(interval, probeTimeout time.Duration, maxMissed int) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	// Keep at most ONE global keepalive request in flight at a time because Go's
	// x/crypto/ssh serializes wantReply global requests behind a single mutex.
	var (
		probeCh      chan error
		probeStarted time.Time
		totalBudget  = time.Duration(maxMissed) * probeTimeout
	)
	if totalBudget < probeTimeout {
		totalBudget = probeTimeout
	}

	for {
		select {
		case <-c.stopKeep:
			return
		case err := <-probeCh:
			probeCh = nil
			if err != nil {
				_ = c.Close()
				return
			}
		case <-ticker.C:
			if probeCh != nil {
				if time.Since(probeStarted) >= totalBudget {
					_ = c.Close()
					return
				}
				continue
			}
			ch := make(chan error, 1)
			probeCh = ch
			probeStarted = time.Now()
			go func(out chan<- error) {
				_, _, err := c.conn.SendRequest("keepalive@openssh.com", true, nil)
				out <- err
			}(ch)
			timer := time.NewTimer(probeTimeout)
			select {
			case <-c.stopKeep:
				timer.Stop()
				return
			case err := <-ch:
				timer.Stop()
				probeCh = nil
				if err != nil {
					_ = c.Close()
					return
				}
			case <-timer.C:
				if maxMissed <= 1 {
					_ = c.Close()
					return
				}
				// Leave the single in-flight probe running and keep observing it until totalBudget.
			}
		}
	}
}

// Read reads remote PTY output bytes.
func (c *Client) Read(p []byte) (int, error) {
	return c.stdout.Read(p)
}

// Write sends input bytes to the remote PTY.
func (c *Client) Write(p []byte) (int, error) {
	return c.stdin.Write(p)
}

// Resize notifies the remote PTY of a new terminal grid size.
func (c *Client) Resize(cols, rows uint16) error {
	c.closeMu.Lock()
	closed := c.closed
	c.closeMu.Unlock()
	if closed {
		return errors.New("sshclient: session closed")
	}
	return c.session.WindowChange(int(rows), int(cols))
}

// SSHClient returns the underlying *ssh.Client while the session is open,
// or nil once closed. Callers may open SFTP subsystems or TCP port forwards
// multiplexed on this same authenticated SSH2 transport.
func (c *Client) SSHClient() *ssh.Client {
	c.closeMu.Lock()
	defer c.closeMu.Unlock()
	if c.closed {
		return nil
	}
	return c.conn
}

// Close shuts down the SSH session, jump connection, and agent connection cleanly.
// Closing the underlying SSH transport first immediately unblocks any stalled
// Write/Read without waiting on SSH EOF/channel-close round trips or racing on
// channel sentEOF state.
func (c *Client) Close() error {
	c.closeMu.Lock()
	if c.closed {
		c.closeMu.Unlock()
		return nil
	}
	c.closed = true
	close(c.stopKeep)
	c.closeMu.Unlock()

	err := c.conn.Close()
	if c.jumpConn != nil {
		_ = c.jumpConn.Close()
	}
	if c.agentConn != nil {
		_ = c.agentConn.Close()
	}
	_ = c.session.Close()
	return err
}
