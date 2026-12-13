// Package sshclient implements ShellZero's native SSH2 transport on top of
// golang.org/x/crypto/ssh with UTF-8 PTY defaults, strict host-key verification,
// key/password authentication, window resizing, and mobile-friendly keepalives.
package sshclient

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

// Options configures an SSH2 terminal connection.
type Options struct {
	Host              string
	Port              int
	User              string
	Password          string
	PrivateKeyPEM     []byte
	KeyPassphrase     []byte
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
	conn     *ssh.Client
	session  *ssh.Session
	stdin    io.WriteCloser
	stdout   io.Reader
	stopKeep chan struct{}
	closeMu  sync.Mutex
	closed   bool
}

// FingerprintSHA256 returns the standard OpenSSH SHA256:<base64> host key fingerprint.
func FingerprintSHA256(pub ssh.PublicKey) string {
	sum := sha256.Sum256(pub.Marshal())
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

// Connect establishes an SSH2 connection, allocates a UTF-8 PTY, and starts
// the remote interactive login shell.
func Connect(ctx context.Context, opts Options) (*Client, error) {
	if opts.Host == "" {
		return nil, errors.New("sshclient: host is required")
	}
	if opts.User == "" {
		return nil, errors.New("sshclient: user is required")
	}
	if opts.HostKeyCallback == nil {
		return nil, errors.New("sshclient: HostKeyCallback is required (refusing unverified host key)")
	}
	if opts.Port <= 0 {
		opts.Port = 22
	}
	if opts.Term == "" {
		opts.Term = "xterm-256color"
	}
	if opts.Cols == 0 {
		opts.Cols = 80
	}
	if opts.Rows == 0 {
		opts.Rows = 24
	}
	if opts.DialTimeout <= 0 {
		opts.DialTimeout = 15 * time.Second
	}

	var authMethods []ssh.AuthMethod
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
			return nil, fmt.Errorf("sshclient: parse private key: %w", err)
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))
	}
	if opts.Password != "" {
		authMethods = append(authMethods, ssh.Password(opts.Password))
	}
	if len(authMethods) == 0 {
		return nil, errors.New("sshclient: at least one auth method (key or password) is required")
	}

	sshCfg := &ssh.ClientConfig{
		User:            opts.User,
		Auth:            authMethods,
		HostKeyCallback: opts.HostKeyCallback,
		Timeout:         opts.DialTimeout,
		ClientVersion:   "SSH-2.0-ShellZero",
	}

	addr := net.JoinHostPort(opts.Host, fmt.Sprintf("%d", opts.Port))
	dialer := &net.Dialer{Timeout: opts.DialTimeout}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("sshclient: dial %s: %w", addr, err)
	}

	c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, sshCfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("sshclient: handshake %s: %w", addr, err)
	}
	sshClient := ssh.NewClient(c, chans, reqs)

	sess, err := sshClient.NewSession()
	if err != nil {
		_ = sshClient.Close()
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
		return nil, fmt.Errorf("sshclient: request pty: %w", err)
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		return nil, fmt.Errorf("sshclient: stdin pipe: %w", err)
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		return nil, fmt.Errorf("sshclient: stdout pipe: %w", err)
	}

	if err := sess.Shell(); err != nil {
		_ = sess.Close()
		_ = sshClient.Close()
		return nil, fmt.Errorf("sshclient: start shell: %w", err)
	}

	cl := &Client{
		conn:     sshClient,
		session:  sess,
		stdin:    stdin,
		stdout:   stdout,
		stopKeep: make(chan struct{}),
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

// Close shuts down the SSH session and underlying TCP connection cleanly.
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
	return c.conn.Close()
}
