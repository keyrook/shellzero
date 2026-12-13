//go:build windows

// Package localpty spawns a real Windows ConPTY (Pseudo Console) running
// PowerShell (pwsh.exe / powershell.exe) or cmd.exe with full VT/UTF-8 support.
package localpty

import (
	"fmt"
	"os"
	"os/exec"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	extStartupInfoPresent     = 0x00080000
	procThreadAttrPseudoCon   = 0x00020016
	createUnicodeEnvironment  = 0x00000400
)

var (
	kernel32                 = windows.NewLazySystemDLL("kernel32.dll")
	procCreatePseudoConsole  = kernel32.NewProc("CreatePseudoConsole")
	procResizePseudoConsole  = kernel32.NewProc("ResizePseudoConsole")
	procClosePseudoConsole   = kernel32.NewProc("ClosePseudoConsole")
	procInitProcThreadAttr   = kernel32.NewProc("InitializeProcThreadAttributeList")
	procUpdateProcThreadAttr = kernel32.NewProc("UpdateProcThreadAttribute")
	procDelProcThreadAttr    = kernel32.NewProc("DeleteProcThreadAttributeList")
)

// Options configures a local Windows ConPTY shell process.
type Options struct {
	Shell string
	Args  []string
	Dir   string
	Cols  uint16
	Rows  uint16
	Env   []string
}

// DefaultShell returns pwsh.exe, powershell.exe, or cmd.exe.
func DefaultShell() string {
	for _, candidate := range []string{"pwsh.exe", "powershell.exe", "cmd.exe"} {
		if p, err := exec.LookPath(candidate); err == nil {
			return p
		}
	}
	return "powershell.exe"
}

// PTY wraps an active Windows ConPTY pseudo-console process.
type PTY struct {
	hpc      windows.Handle
	inWrite  *os.File
	outRead  *os.File
	proc     windows.Handle
	thread   windows.Handle
	shell    string
	mu       sync.Mutex
	closed   bool
}

type startupInfoEx struct {
	StartupInfo   windows.StartupInfo
	AttributeList unsafe.Pointer
}

func packCoord(cols, rows uint16) uintptr {
	return uintptr(uint32(cols) | (uint32(rows) << 16))
}

// Start spawns PowerShell/cmd attached to a Windows ConPTY pseudo-console.
func Start(opts Options) (*PTY, error) {
	if err := procCreatePseudoConsole.Find(); err != nil {
		return nil, fmt.Errorf("localpty: Windows ConPTY requires Windows 10 1809+: %w", err)
	}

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

	var inRead, inWrite, outRead, outWrite windows.Handle
	if err := windows.CreatePipe(&inRead, &inWrite, nil, 0); err != nil {
		return nil, fmt.Errorf("localpty: create input pipe: %w", err)
	}
	if err := windows.CreatePipe(&outRead, &outWrite, nil, 0); err != nil {
		_ = windows.CloseHandle(inRead)
		_ = windows.CloseHandle(inWrite)
		return nil, fmt.Errorf("localpty: create output pipe: %w", err)
	}

	var hpc windows.Handle
	hr, _, _ := procCreatePseudoConsole.Call(
		packCoord(cols, rows),
		uintptr(inRead),
		uintptr(outWrite),
		0,
		uintptr(unsafe.Pointer(&hpc)),
	)
	if hr != 0 {
		_ = windows.CloseHandle(inRead)
		_ = windows.CloseHandle(inWrite)
		_ = windows.CloseHandle(outRead)
		_ = windows.CloseHandle(outWrite)
		return nil, fmt.Errorf("localpty: CreatePseudoConsole HRESULT 0x%x", hr)
	}

	// Child uses the ConPTY handle; close our duplicate ends.
	_ = windows.CloseHandle(inRead)
	_ = windows.CloseHandle(outWrite)

	var attrSize uintptr
	_, _, _ = procInitProcThreadAttr.Call(0, 1, 0, uintptr(unsafe.Pointer(&attrSize)))
	attrBuf := make([]byte, attrSize)
	attrPtr := unsafe.Pointer(&attrBuf[0])
	if r, _, err := procInitProcThreadAttr.Call(uintptr(attrPtr), 1, 0, uintptr(unsafe.Pointer(&attrSize))); r == 0 {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hpc))
		_ = windows.CloseHandle(inWrite)
		_ = windows.CloseHandle(outRead)
		return nil, fmt.Errorf("localpty: InitializeProcThreadAttributeList: %w", err)
	}
	defer procDelProcThreadAttr.Call(uintptr(attrPtr))

	if r, _, err := procUpdateProcThreadAttr.Call(
		uintptr(attrPtr),
		0,
		procThreadAttrPseudoCon,
		uintptr(hpc),
		unsafe.Sizeof(hpc),
		0,
		0,
	); r == 0 {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hpc))
		_ = windows.CloseHandle(inWrite)
		_ = windows.CloseHandle(outRead)
		return nil, fmt.Errorf("localpty: UpdateProcThreadAttribute: %w", err)
	}

	cmdLine := shell
	if len(opts.Args) > 0 {
		for _, a := range opts.Args {
			cmdLine += " " + windows.EscapeArg(a)
		}
	}
	cmdUTF16, err := windows.UTF16PtrFromString(cmdLine)
	if err != nil {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hpc))
		_ = windows.CloseHandle(inWrite)
		_ = windows.CloseHandle(outRead)
		return nil, err
	}

	var dirUTF16 *uint16
	dir := opts.Dir
	if dir == "" {
		dir, _ = os.UserHomeDir()
	}
	if dir != "" {
		dirUTF16, _ = windows.UTF16PtrFromString(dir)
	}

	var si startupInfoEx
	si.StartupInfo.Cb = uint32(unsafe.Sizeof(si))
	si.AttributeList = attrPtr

	var pi windows.ProcessInformation
	err = windows.CreateProcess(
		nil,
		cmdUTF16,
		nil,
		nil,
		false,
		extStartupInfoPresent|createUnicodeEnvironment,
		nil,
		dirUTF16,
		&si.StartupInfo,
		&pi,
	)
	if err != nil {
		_, _, _ = procClosePseudoConsole.Call(uintptr(hpc))
		_ = windows.CloseHandle(inWrite)
		_ = windows.CloseHandle(outRead)
		return nil, fmt.Errorf("localpty: CreateProcess %q: %w", cmdLine, err)
	}

	return &PTY{
		hpc:     hpc,
		inWrite: os.NewFile(uintptr(inWrite), "conpty-in"),
		outRead: os.NewFile(uintptr(outRead), "conpty-out"),
		proc:    pi.Process,
		thread:  pi.Thread,
		shell:   shell,
	}, nil
}

// Shell returns the resolved Windows shell executable path.
func (p *PTY) Shell() string {
	return p.shell
}

// Read reads VT/UTF-8 output bytes from ConPTY.
func (p *PTY) Read(b []byte) (int, error) {
	return p.outRead.Read(b)
}

// Write writes input bytes to ConPTY.
func (p *PTY) Write(b []byte) (int, error) {
	return p.inWrite.Write(b)
}

// Resize updates the ConPTY dimensions.
func (p *PTY) Resize(cols, rows uint16) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return fmt.Errorf("localpty: closed")
	}
	hr, _, _ := procResizePseudoConsole.Call(uintptr(p.hpc), packCoord(cols, rows))
	if hr != 0 {
		return fmt.Errorf("localpty: ResizePseudoConsole HRESULT 0x%x", hr)
	}
	return nil
}

// Close closes the ConPTY handle, pipes, and terminates the child shell.
func (p *PTY) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	p.mu.Unlock()

	_, _, _ = procClosePseudoConsole.Call(uintptr(p.hpc))
	_ = windows.TerminateProcess(p.proc, 0)
	_ = windows.CloseHandle(p.thread)
	_ = windows.CloseHandle(p.proc)
	_ = p.inWrite.Close()
	return p.outRead.Close()
}
