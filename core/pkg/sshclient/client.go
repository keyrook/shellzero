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

// AppendKnownHost persists a verified host key into an OpenSSH known_hosts file
// (creating parent directory 0700 and file 0600 if needed) without duplicating
// an identical existing entry.
func AppendKnownHost(knownHostsPath, hostname string, key ssh.PublicKey) error {
	if knownHostsPath == "" || hostname == "" || key == nil {
		return errors.New("sshclient: invalid known_hosts arguments")
	}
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
	addr := net.JoinHostPort(opts.Host, fmt.Sprintf("%d", port))

	var rawConn net.Conn
	if via != nil {
		rawConn, err = via.Dial("tcp", addr)
		if err != nil {
			if agentConn != nil {
				_ = agentConn.Close()
			}
			return nil, nil, fmt.Errorf("sshclient: proxy dial %s: %w", addr, err)
		}
	} else {
		dialer := &net.Dialer{Timeout: cfg.Timeout}
		rawConn, err = dialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			if agentConn != nil {
				_ = agentConn.Close()
			}
			return nil, nil, fmt.Errorf("sshclient: dial %s: %w", addr, err)
		}
	}

	c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, cfg)
	if err != nil {
		_ = rawConn.Close()
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, nil, fmt.Errorf("sshclient: handshake %s: %w", addr, err)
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

	sess, err := sshClient.NewSession()
	if err != nil {
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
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
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, fmt.Errorf("sshclient: request pty: %w", err)
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, fmt.Errorf("sshclient: stdin pipe: %w", err)
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, fmt.Errorf("sshclient: stdout pipe: %w", err)
	}

	if err := sess.Shell(); err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		if jumpClient != nil {
			_ = jumpClient.Close()
		}
		if agentConn != nil {
			_ = agentConn.Close()
		}
		return nil, fmt.Errorf("sshclient: start shell: %w", err)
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
		go cl.keepAliveLoop(opts.KeepAliveInterval)
	}

	return cl, nil
}

func (c *Client) keepAliveLoop(interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-c.stopKeep:
			return
		case <-ticker.C:
			_, _, err := c.conn.SendRequest("keepalive@openssh.com", true, nil)
			if err != nil {
				return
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

// Close shuts down the SSH session, jump connection, and agent connection cleanly.
func (c *Client) Close() error {
	c.closeMu.Lock()
	if c.closed {
		c.closeMu.Unlock()
		return nil
	}
	c.closed = true
	close(c.stopKeep)
	c.closeMu.Unlock()

	_ = c.stdin.Close()
	_ = c.session.Close()
	err := c.conn.Close()
	if c.jumpConn != nil {
		_ = c.jumpConn.Close()
	}
	if c.agentConn != nil {
		_ = c.agentConn.Close()
	}
	return err
}
