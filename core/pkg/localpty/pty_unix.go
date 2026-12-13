//go:build darwin || linux

// Package localpty spawns a real local POSIX pseudo-terminal (PTY) with UTF-8
// environment defaults and window-resize support for shellzero-host and Android.
package localpty

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"sync"

	"github.com/creack/pty"
)

// Options configures a local PTY shell process.
type Options struct {
	Shell string   // Defaults to $SHELL, /bin/zsh (macOS), or /bin/sh
	Args  []string // Optional shell arguments (defaults to interactive login)
	Dir   string   // Working directory (defaults to user home)
	Cols  uint16
	Rows  uint16
	Env   []string
}

// DefaultShell returns the preferred local shell path on this machine.
func DefaultShell() string {
	if sh := os.Getenv("SHELL"); sh != "" {
		if _, err := os.Stat(sh); err == nil {
			return sh
		}
	}
	if runtime.GOOS == "darwin" {
		if _, err := os.Stat("/bin/zsh"); err == nil {
			return "/bin/zsh"
		}
	}
	if _, err := os.Stat("/bin/bash"); err == nil {
		return "/bin/bash"
	}
	if _, err := os.Stat("/system/bin/sh"); err == nil {
		return "/system/bin/sh"
	}
	return "/bin/sh"
}

// PTY wraps an active local pseudo-terminal process.
type PTY struct {
	cmd    *exec.Cmd
	ptmx   *os.File
	shell  string
	mu     sync.Mutex
	closed bool
}

// Start spawns a local shell attached to a real UTF-8 PTY.
func Start(opts Options) (*PTY, error) {
	shell := opts.Shell
	if shell == "" {
		shell = DefaultShell()
	}
	cols := opts.Cols
	rows := opts.Rows
	if cols == 0 {
		cols = 80
	}
	if rows == 0 {
		rows = 24
	}

	args := opts.Args
	if len(args) == 0 && (shell == "/bin/zsh" || shell == "/bin/bash" || shell == "/usr/bin/zsh" || shell == "/usr/bin/bash") {
		args = []string{"-l"}
	}

	cmd := exec.Command(shell, args...)
	if opts.Dir != "" {
		cmd.Dir = opts.Dir
	} else if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}

	env := append([]string{}, os.Environ()...)
	env = append(env,
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"LANG=en_US.UTF-8",
		"LC_CTYPE=UTF-8",
		"SHELLZERO=1",
	)
	env = append(env, opts.Env...)
	cmd.Env = env

	ptmx, err := pty.StartWithSize(cmd, &pty.Winsize{
		Cols: cols,
		Rows: rows,
	})
	if err != nil {
		return nil, fmt.Errorf("localpty: start %s: %w", shell, err)
	}

	return &PTY{
		cmd:   cmd,
		ptmx:  ptmx,
		shell: shell,
	}, nil
}

// Shell returns the resolved shell executable path.
func (p *PTY) Shell() string {
	return p.shell
}

// Read reads raw VT/UTF-8 bytes from the PTY master.
func (p *PTY) Read(b []byte) (int, error) {
	return p.ptmx.Read(b)
}

// Write sends input bytes into the PTY master.
func (p *PTY) Write(b []byte) (int, error) {
	return p.ptmx.Write(b)
}

// Resize sends TIOCSWINSZ to the running shell.
func (p *PTY) Resize(cols, rows uint16) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return fmt.Errorf("localpty: closed")
	}
	return pty.Setsize(p.ptmx, &pty.Winsize{Cols: cols, Rows: rows})
}

// Close closes the PTY master and terminates the child shell process cleanly.
func (p *PTY) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	p.mu.Unlock()

	err := p.ptmx.Close()
	if p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
		_, _ = p.cmd.Process.Wait()
	}
	return err
}
