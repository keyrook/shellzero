package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestParseSSHCommandArgs(t *testing.T) {
	cases := []struct {
		name      string
		args      []string
		wantUser  string
		wantHost  string
		wantPort  int
		wantJump  string
		wantKey   string
		wantList  bool
		wantUI    bool
		wantHelp  bool
		wantError bool
	}{
		{
			name:     "simple user@host",
			args:     []string{"deploy@prod.example.com"},
			wantUser: "deploy",
			wantHost: "prod.example.com",
		},
		{
			name:     "flags and bastion",
			args:     []string{"-p", "2222", "-J", "ops@bastion.example.com:2200", "-i", "work-key", "ubuntu@10.0.0.5"},
			wantUser: "ubuntu",
			wantHost: "10.0.0.5",
			wantPort: 2222,
			wantJump: "ops@bastion.example.com:2200",
			wantKey:  "work-key",
		},
		{
			name:     "compact flags and -l user",
			args:     []string{"-p2202", "-lroot", "-Jops@jump", "db.internal"},
			wantUser: "root",
			wantHost: "db.internal",
			wantPort: 2202,
			wantJump: "ops@jump",
		},
		{
			name:     "ipv6 bracket with port",
			args:     []string{"admin@[2001:db8::1]:2222"},
			wantUser: "admin",
			wantHost: "2001:db8::1",
			wantPort: 2222,
		},
		{
			name:     "ssh url scheme",
			args:     []string{"ssh://alice@example.org:2220"},
			wantUser: "alice",
			wantHost: "example.org",
			wantPort: 2220,
		},
		{
			name:     "saved host alias",
			args:     []string{"prod"},
			wantHost: "prod",
		},
		{
			name:     "list hosts",
			args:     []string{"--list"},
			wantList: true,
		},
		{
			name:   "open ui",
			args:   []string{"--ui"},
			wantUI: true,
		},
		{
			name:     "no args shows help",
			args:     nil,
			wantHelp: true,
		},
		{
			name:      "bad port fails",
			args:      []string{"-p", "99999", "user@host"},
			wantError: true,
		},
		{
			name:      "unknown flag fails",
			args:      []string{"--bogus", "user@host"},
			wantError: true,
		},
		{
			name:      "rejects unsupported -o option instead of silently ignoring",
			args:      []string{"-o", "StrictHostKeyChecking=yes", "user@host"},
			wantError: true,
		},
		{
			name:      "rejects trailing remote command instead of silently dropping it",
			args:      []string{"user@host", "ls", "-la"},
			wantError: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req, help, err := parseSSHCommandArgs(tc.args)
			if tc.wantError {
				if err == nil {
					t.Fatalf("expected error, got %+v", req)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if help != tc.wantHelp {
				t.Fatalf("help=%v want %v", help, tc.wantHelp)
			}
			if req.User != tc.wantUser || req.Host != tc.wantHost || req.Port != tc.wantPort ||
				req.ProxyJump != tc.wantJump || req.KeyName != tc.wantKey ||
				req.ListOnly != tc.wantList || req.OpenUI != tc.wantUI {
				t.Fatalf("got %+v, want user=%q host=%q port=%d jump=%q key=%q list=%v ui=%v",
					req, tc.wantUser, tc.wantHost, tc.wantPort, tc.wantJump, tc.wantKey, tc.wantList, tc.wantUI)
			}
		})
	}
}

func TestUntrustedPTYOutputNeverTriggersAppActions(t *testing.T) {
	// Neither local nor remote PTY output may ever trigger ssh_request, clipboard, or open_url.
	for _, kind := range []string{"local", "ssh"} {
		var events []Outgoing
		s, err := newMobileSession("s-"+kind, 1, kind, kind, 48, 16, nil, nil, func(o Outgoing) {
			events = append(events, o)
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		reqJSON, _ := json.Marshal(sshCLIRequest{User: "evil", Host: "10.0.0.9", Port: 22})
		s.feedBytes([]byte("\x1b]7770;ssh;" + base64.RawURLEncoding.EncodeToString(reqJSON) + "\x07"))
		s.feedBytes([]byte("\x1b]7770;pbcopy;" + base64.StdEncoding.EncodeToString([]byte("pwn")) + "\x07"))
		s.feedBytes([]byte("\x1b]7770;open;" + base64.RawURLEncoding.EncodeToString([]byte("https://evil.example")) + "\x07"))
		s.close()

		for _, ev := range events {
			if ev.Type == "ssh_request" || ev.Type == "local_clipboard" || ev.Type == "open_url" {
				t.Fatalf("SECURITY VIOLATION on kind=%s: PTY output emitted %+v", kind, ev)
			}
		}
	}
}

func TestPlaygroundSSHCommandEmitsRequestDirectly(t *testing.T) {
	var got *sshCLIRequest
	s, err := newMobileSession("pg-ssh", 1, "playground", "playground", 48, 16, nil, nil, func(Outgoing) {}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.close()
	s.playground = newPlaygroundShell(s.feedBytes, func(r sshCLIRequest) {
		cp := r
		got = &cp
	})
	s.writeInput([]byte("ssh -p 2222 -J ops@bastion alice@prod.internal\r"))

	if got == nil || got.User != "alice" || got.Host != "prod.internal" || got.Port != 2222 || got.ProxyJump != "ops@bastion" {
		t.Fatalf("expected playground ssh_request, got %+v", got)
	}
}

func TestLocalIPCBridge(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "sz-*")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sockPath := filepath.Join(dir, "i.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	const secretToken = "deadbeef0123456789abcdef01234567"
	var mu sync.Mutex
	var received []string

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				line, err := bufio.NewReader(c).ReadString('\n')
				if err != nil {
					return
				}
				parts := strings.SplitN(strings.TrimSpace(line), " ", 4)
				if len(parts) < 4 || parts[0] != secretToken {
					_, _ = c.Write([]byte("ERR unauthorized\n"))
					return
				}
				mu.Lock()
				received = append(received, parts[1]+":"+parts[2]+":"+parts[3])
				mu.Unlock()
				switch parts[2] {
				case "DNS":
					if parts[3] == "demo.shellzero.test" {
						_, _ = c.Write([]byte("OK\n127.0.0.1\nfe80::1%eth0\n"))
					} else {
						_, _ = c.Write([]byte("ERR host not found\n"))
					}
				case "SSH", "PBCOPY", "OPEN":
					_, _ = c.Write([]byte("OK\n"))
				default:
					_, _ = c.Write([]byte("ERR unknown\n"))
				}
			}(conn)
		}
	}()

	t.Setenv("SHELLZERO_IPC_SOCK", sockPath)
	t.Setenv("SHELLZERO_IPC_TOKEN", secretToken)
	t.Setenv("SHELLZERO_SESSION_ID", "loc-42")

	// 1. DNS including scoped IPv6 preserved via netip.ParseAddr
	ips, err := resolveHostIPs(context.Background(), "demo.shellzero.test")
	if err != nil {
		t.Fatalf("resolveHostIPs failed: %v", err)
	}
	if len(ips) != 2 || ips[0] != "127.0.0.1" || ips[1] != "fe80::1%eth0" {
		t.Fatalf("unexpected resolved IPs: %v", ips)
	}

	// 2. ssh -> IPC SSH
	var out, errBuf bytes.Buffer
	if rc := runCLISSH([]string{"-p", "2222", "alice@10.0.0.5"}, &out, &errBuf); rc != 0 {
		t.Fatalf("runCLISSH failed: rc=%d err=%s", rc, errBuf.String())
	}

	// 3. pbcopy -> IPC PBCOPY + cap > 128 KiB rejected cleanly
	out.Reset()
	errBuf.Reset()
	if rc := runCLIPbcopy(strings.NewReader("copied!"), &out, &errBuf); rc != 0 {
		t.Fatalf("pbcopy failed: rc=%d err=%s", rc, errBuf.String())
	}
	big := strings.Repeat("A", maxPbcopyBytes+10)
	if rc := runCLIPbcopy(strings.NewReader(big), &out, &errBuf); rc == 0 {
		t.Fatalf("pbcopy MUST reject payloads over %d bytes", maxPbcopyBytes)
	}

	// 4. open -> rejects javascript:, allows https://
	if rc := runCLIOpen([]string{"javascript:alert(1)"}, &out, &errBuf); rc == 0 {
		t.Fatalf("open MUST reject non-http(s) URLs")
	}
	if rc := runCLIOpen([]string{"https://keyrook.com/shellzero/"}, &out, &errBuf); rc != 0 {
		t.Fatalf("open https failed: rc=%d err=%s", rc, errBuf.String())
	}

	// 5. Wrong token MUST be rejected
	t.Setenv("SHELLZERO_IPC_TOKEN", "wrong-token")
	if rc := runCLIOpen([]string{"https://keyrook.com/shellzero/"}, &out, &errBuf); rc == 0 {
		t.Fatalf("wrong IPC token MUST fail")
	}
}

func TestCLICurlRedirectCredentialStripAndFlags(t *testing.T) {
	// Target server on different port (cross-origin) asserts Authorization & Cookie were stripped.
	var gotAuth, gotCookie string
	destSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotCookie = r.Header.Get("Cookie")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer destSrv.Close()

	origSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destSrv.URL, http.StatusFound)
	}))
	defer origSrv.Close()

	var out, errBuf bytes.Buffer
	rc := runCLICurl(
		[]string{"-sSL", "-u", "user:secret", "-H", "Cookie: sid=abc", origSrv.URL},
		strings.NewReader(""), &out, &errBuf,
	)
	if rc != 0 {
		t.Fatalf("curl -L failed: rc=%d err=%s", rc, errBuf.String())
	}
	if gotAuth != "" || gotCookie != "" {
		t.Fatalf("SECURITY VIOLATION: cross-origin redirect leaked credentials: auth=%q cookie=%q", gotAuth, gotCookie)
	}

	// Unknown long flag must NOT become target URL
	out.Reset()
	errBuf.Reset()
	if rc := runCLICurl([]string{"--compressed", origSrv.URL}, strings.NewReader(""), &out, &errBuf); rc == 0 {
		t.Fatalf("expected error on unknown long flag --compressed")
	}
}

func TestCLIJQStreamingNumericSortAndNegativeSlices(t *testing.T) {
	// Numeric sort: 10 must sort AFTER 2 and 9.
	var out, errBuf bytes.Buffer
	rc := runCLIJQ([]string{"-c", "sort"}, strings.NewReader(`[10, 2, 9, 1]`), &out, &errBuf)
	if rc != 0 || strings.TrimSpace(out.String()) != "[1,2,9,10]" {
		t.Fatalf("numeric sort failed: rc=%d out=%q err=%q", rc, out.String(), errBuf.String())
	}

	// Negative slice out-of-range must NEVER panic.
	out.Reset()
	errBuf.Reset()
	rc = runCLIJQ([]string{"-c", ".[-99:-50]"}, strings.NewReader(`[1,2,3]`), &out, &errBuf)
	if rc != 0 || strings.TrimSpace(out.String()) != "[]" {
		t.Fatalf("negative slice failed: rc=%d out=%q err=%q", rc, out.String(), errBuf.String())
	}

	// Streaming NDJSON + select
	out.Reset()
	errBuf.Reset()
	ndjson := "{\"name\":\"a\",\"ok\":true}\n{\"name\":\"b\",\"ok\":false}\n{\"name\":\"c\",\"ok\":true}\n"
	rc = runCLIJQ([]string{"-r", `select(.ok == true) | .name`}, strings.NewReader(ndjson), &out, &errBuf)
	if rc != 0 || strings.TrimSpace(out.String()) != "a\nc" {
		t.Fatalf("streaming jq failed: rc=%d out=%q err=%q", rc, out.String(), errBuf.String())
	}
}

func TestCLISSHKeygenPermissionsAndNoOverwrite(t *testing.T) {
	dir := t.TempDir()
	keyPath := filepath.Join(dir, "id_ed25519")
	pubPath := keyPath + ".pub"

	// Pre-existing .pub without --force MUST fail without leaving stray private key.
	if err := os.WriteFile(pubPath, []byte("existing-pub\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errBuf bytes.Buffer
	if rc := runCLISSHKeygen([]string{"-t", "ed25519", "-f", keyPath}, &out, &errBuf); rc == 0 {
		t.Fatalf("expected failure when .pub already exists without --force")
	}
	if _, err := os.Stat(keyPath); !os.IsNotExist(err) {
		t.Fatalf("private key should have been cleaned up on .pub collision")
	}

	// Pre-existing weak-mode private key replaced via --force MUST end up 0600!
	if err := os.WriteFile(keyPath, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errBuf.Reset()
	if rc := runCLISSHKeygen([]string{"-t", "ed25519", "-f", keyPath, "--force"}, &out, &errBuf); rc != 0 {
		t.Fatalf("ssh-keygen --force failed: rc=%d err=%s", rc, errBuf.String())
	}
	fi, err := os.Stat(keyPath)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("expected private key mode 0600, got %04o", fi.Mode().Perm())
	}

	// -lf inspect succeeds
	out.Reset()
	errBuf.Reset()
	if rc := runCLISSHKeygen([]string{"-lf", pubPath}, &out, &errBuf); rc != 0 || !strings.Contains(out.String(), "SHA256:") {
		t.Fatalf("ssh-keygen -lf failed: rc=%d out=%q err=%q", rc, out.String(), errBuf.String())
	}
}

func TestCLIDigAndOtherUtilities(t *testing.T) {
	// dig rejects unknown dash options and unsupported record types cleanly
	var out, errBuf bytes.Buffer
	if rc := runCLIDig([]string{"-x", "1.2.3.4"}, &out, &errBuf); rc == 0 {
		t.Fatalf("dig MUST reject unsupported flag -x")
	}
	if rc := runCLIDig([]string{"example.com", "MX"}, &out, &errBuf); rc == 0 {
		t.Fatalf("dig MUST reject unsupported record type MX")
	}

	// base64 roundtrip
	out.Reset()
	errBuf.Reset()
	if rc := runCLIBase64(nil, strings.NewReader("ShellZero UTF-8 日本語"), &out, &errBuf); rc != 0 {
		t.Fatalf("base64 encode failed: %s", errBuf.String())
	}
	var decOut bytes.Buffer
	if rc := runCLIBase64([]string{"-d"}, &out, &decOut, &errBuf); rc != 0 || decOut.String() != "ShellZero UTF-8 日本語" {
		t.Fatalf("base64 decode mismatch: rc=%d out=%q", rc, decOut.String())
	}

	// shasum -a 1 / 256 / 512
	out.Reset()
	if rc := runCLIShasum([]string{"-a", "256"}, strings.NewReader("abc"), &out, &errBuf); rc != 0 ||
		!strings.HasPrefix(out.String(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") {
		t.Fatalf("shasum -a 256 failed: rc=%d out=%q", rc, out.String())
	}

	// uuidgen
	out.Reset()
	runCLIUUIDGen(nil, &out)
	u := strings.TrimSpace(out.String())
	if len(u) != 36 || u[14] != '4' {
		t.Fatalf("unexpected uuid v4: %q", u)
	}

	// tree
	dir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "sub", "hello.txt"), []byte("hi"), 0o644)
	out.Reset()
	if rc := runCLITree([]string{dir}, &out, &errBuf); rc != 0 || !strings.Contains(out.String(), "hello.txt") {
		t.Fatalf("tree failed: rc=%d out=%q", rc, out.String())
	}

	// nc -zv + tcping
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	_, port, _ := net.SplitHostPort(ln.Addr().String())
	out.Reset()
	errBuf.Reset()
	if rc := runCLINC([]string{"-zv", "127.0.0.1", port}, strings.NewReader(""), &out, &errBuf); rc != 0 {
		t.Fatalf("nc -zv failed: rc=%d err=%s", rc, errBuf.String())
	}
	out.Reset()
	errBuf.Reset()
	if rc := runCLITCPing([]string{"-c", "2", "127.0.0.1", port}, &out, &errBuf); rc != 0 || !strings.Contains(out.String(), "2/2 succeeded") {
		t.Fatalf("tcping failed: rc=%d out=%q err=%q", rc, out.String(), errBuf.String())
	}
}
