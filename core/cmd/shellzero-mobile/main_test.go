package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

func startMockSSHServer(t *testing.T, hostKey ssh.Signer, password string) (addr string, closeFn func()) {
	t.Helper()
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == password {
				return &ssh.Permissions{}, nil
			}
			return nil, os.ErrPermission
		},
	}
	cfg.AddHostKey(hostKey)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			nConn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				sc, chans, reqs, err := ssh.NewServerConn(c, cfg)
				if err != nil {
					return
				}
				defer sc.Close()
				go ssh.DiscardRequests(reqs)
				for ch := range chans {
					if ch.ChannelType() != "session" {
						_ = ch.Reject(ssh.UnknownChannelType, "unknown")
						continue
					}
					channel, requests, err := ch.Accept()
					if err != nil {
						return
					}
					go func() {
						defer channel.Close()
						for req := range requests {
							switch req.Type {
							case "pty-req", "env", "window-change":
								if req.WantReply {
									_ = req.Reply(true, nil)
								}
							case "shell":
								if req.WantReply {
									_ = req.Reply(true, nil)
								}
								_, _ = channel.Write([]byte("mock-ssh-ready\r\n"))
								buf := make([]byte, 256)
								_, _ = channel.Read(buf)
								return
							default:
								if req.WantReply {
									_ = req.Reply(false, nil)
								}
							}
						}
					}()
				}
			}(nConn)
		}
	}()
	return ln.Addr().String(), func() {
		_ = ln.Close()
		wg.Wait()
	}
}

func makeHostSigner(t *testing.T) ssh.Signer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	s, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSearchIndexZeroAlwaysSerialized(t *testing.T) {
	zero := 0
	raw, err := json.Marshal(Outgoing{
		Type:        "search_result",
		ID:          "s1",
		SearchTotal: 3,
		SearchIndex: &zero,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"search_index":0`) {
		t.Fatalf("expected search_index:0 in JSON, got %s", string(raw))
	}
}

func TestStrictTOFUChangedAndRevokedHostKeysAndDialHost(t *testing.T) {
	dir := t.TempDir()
	khPath := filepath.Join(dir, "known_hosts")

	signer1 := makeHostSigner(t)
	signer2 := makeHostSigner(t)

	addr1, stop1 := startMockSSHServer(t, signer1, "secret")
	defer stop1()
	_, portStr, _ := net.SplitHostPort(addr1)
	var port int
	for _, ch := range portStr {
		port = port*10 + int(ch-'0')
	}

	var (
		mu   sync.Mutex
		msgs []Outgoing
		ch   = make(chan Outgoing, 32)
	)
	d := newDaemon()

	// Redirect os.Stdout safely to a pipe; close daemon BEFORE restoring os.Stdout
	// so no background goroutine races with the global restore.
	origStdout := os.Stdout
	rPipe, wPipe, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = wPipe
	defer func() {
		d.closeAll()
		d.writeMu.Lock()
		os.Stdout = origStdout
		d.writeMu.Unlock()
		_ = wPipe.Close()
		_ = rPipe.Close()
	}()

	go func() {
		for {
			var n uint32
			var hdr [4]byte
			if _, err := rPipe.Read(hdr[:]); err != nil {
				return
			}
			n = uint32(hdr[0]) | uint32(hdr[1])<<8 | uint32(hdr[2])<<16 | uint32(hdr[3])<<24
			buf := make([]byte, n)
			off := 0
			for off < int(n) {
				k, err := rPipe.Read(buf[off:])
				if err != nil {
					return
				}
				off += k
			}
			var out Outgoing
			if json.Unmarshal(buf, &out) == nil {
				mu.Lock()
				msgs = append(msgs, out)
				mu.Unlock()
				ch <- out
			}
		}
	}()

	waitFor := func(wantType string) Outgoing {
		t.Helper()
		deadline := time.After(5 * time.Second)
		for {
			select {
			case m := <-ch:
				if m.Type == wantType {
					return m
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %q", wantType)
			}
		}
	}

	// 1. ProxyJump with password-only target MUST be refused (never leak password to bastion).
	d.handle(Incoming{
		Type:      "open_ssh",
		ID:        "jump-refuse",
		Host:      "target.internal",
		Port:      22,
		User:      "alice",
		Password:  "top-secret",
		ProxyJump: "bastion.example.com",
	})
	errMsg := waitFor("error")
	if !strings.Contains(errMsg.Message, "ProxyJump") {
		t.Fatalf("expected ProxyJump credential isolation error, got %q", errMsg.Message)
	}

	// 2. First connect using logical hostname + pre-resolved DialHost=127.0.0.1 -> TOFU unknown prompt.
	d.handle(Incoming{
		Type:           "open_ssh",
		ID:             "ssh1",
		Host:           "prod.example.test",
		DialHost:       "127.0.0.1",
		Port:           port,
		User:           "alice",
		Password:       "secret",
		KnownHostsPath: khPath,
		SaveHostKey:    true,
	})
	prompt := waitFor("hostkey_prompt")
	if prompt.HostKeyStatus != "unknown" {
		t.Fatalf("expected hostkey_status=unknown, got %q", prompt.HostKeyStatus)
	}
	if prompt.Fingerprint != sshclient.FingerprintSHA256(signer1.PublicKey()) {
		t.Fatalf("unexpected fingerprint: %q", prompt.Fingerprint)
	}

	// 3. Approve TOFU -> opens cleanly and saves known_hosts.
	d.handle(Incoming{
		Type:             "open_ssh",
		ID:               "ssh1",
		Host:             "prod.example.test",
		DialHost:         "127.0.0.1",
		Port:             port,
		User:             "alice",
		Password:         "secret",
		KnownHostsPath:   khPath,
		TrustHost:        prompt.Host,
		TrustFingerprint: prompt.Fingerprint,
		SaveHostKey:      true,
	})
	opened := waitFor("opened")
	if opened.Kind != "ssh" {
		t.Fatalf("expected opened kind=ssh, got %+v", opened)
	}
	d.closeSession("ssh1")

	// 4. Start a second server with a DIFFERENT host key on a new port, and pre-pin signer1 for that logical host:port.
	addr2, stop2 := startMockSSHServer(t, signer2, "secret")
	defer stop2()
	_, port2Str, _ := net.SplitHostPort(addr2)
	var port2 int
	for _, ch := range port2Str {
		port2 = port2*10 + int(ch-'0')
	}
	logical2 := net.JoinHostPort("changed.example.test", port2Str)
	if err := sshclient.AppendKnownHost(khPath, logical2, signer1.PublicKey()); err != nil {
		t.Fatal(err)
	}

	// Connecting without ReplaceHostKey MUST surface hostkey_status="changed" (MITM warning), even if TrustFingerprint is supplied!
	d.handle(Incoming{
		Type:             "open_ssh",
		ID:               "ssh2",
		Host:             "changed.example.test",
		DialHost:         "127.0.0.1",
		Port:             port2,
		User:             "alice",
		Password:         "secret",
		KnownHostsPath:   khPath,
		TrustHost:        logical2,
		TrustFingerprint: sshclient.FingerprintSHA256(signer2.PublicKey()),
		ReplaceHostKey:   false,
		SaveHostKey:      true,
	})
	mismatch := waitFor("hostkey_prompt")
	if mismatch.HostKeyStatus != "changed" {
		t.Fatalf("expected hostkey_status=changed on MITM/rotation, got %q", mismatch.HostKeyStatus)
	}
	if mismatch.ExpectedKey == "" {
		t.Fatalf("expected ExpectedKey to be populated on mismatch")
	}

	// 5. Explicit ReplaceHostKey=true succeeds and replaces old pin cleanly.
	d.handle(Incoming{
		Type:             "open_ssh",
		ID:               "ssh2",
		Host:             "changed.example.test",
		DialHost:         "127.0.0.1",
		Port:             port2,
		User:             "alice",
		Password:         "secret",
		KnownHostsPath:   khPath,
		TrustHost:        mismatch.Host,
		TrustFingerprint: mismatch.Fingerprint,
		ReplaceHostKey:   true,
		SaveHostKey:      true,
	})
	_ = waitFor("opened")
	d.closeSession("ssh2")

	// 6. Revoked host key MUST be refused with an error (never prompted).
	revokedPath := filepath.Join(dir, "known_hosts_revoked")
	revLine := "@revoked " + knownhosts.Line([]string{knownhosts.Normalize(logical2)}, signer2.PublicKey()) + "\n"
	if err := os.WriteFile(revokedPath, []byte(revLine), 0o600); err != nil {
		t.Fatal(err)
	}
	d.handle(Incoming{
		Type:             "open_ssh",
		ID:               "ssh3",
		Host:             "changed.example.test",
		DialHost:         "127.0.0.1",
		Port:             port2,
		User:             "alice",
		Password:         "secret",
		KnownHostsPath:   revokedPath,
		TrustHost:        logical2,
		TrustFingerprint: sshclient.FingerprintSHA256(signer2.PublicKey()),
		ReplaceHostKey:   true,
	})
	revErr := waitFor("error")
	if !strings.Contains(strings.ToUpper(revErr.Message), "REVOKED") {
		t.Fatalf("expected REVOKED error, got %q", revErr.Message)
	}

	// 7. Export log to file path works cleanly.
	d.handle(Incoming{Type: "open_playground", ID: "pg1", Cols: 48, Rows: 16})
	_ = waitFor("opened")
	exportFile := filepath.Join(dir, "exports", "session.txt")
	d.handle(Incoming{Type: "export_log", ID: "pg1", ExportPath: exportFile})
	exp := waitFor("log_exported")
	if exp.ExportPath != exportFile || exp.ExportBytes == 0 {
		t.Fatalf("unexpected export result: %+v", exp)
	}
	if data, err := os.ReadFile(exportFile); err != nil || !strings.Contains(string(data), "ShellZero") {
		t.Fatalf("exported file invalid: err=%v len=%d", err, len(data))
	}

	// 8. Input delivery ack returns ok=true on live session and ok=false on missing session.
	d.handle(Incoming{Type: "input", ID: "pg1", Text: "help\r", Seq: 41})
	ackOk := waitFor("input_ack")
	if ackOk.Seq != 41 || ackOk.OK == nil || !*ackOk.OK {
		t.Fatalf("expected input_ack seq=41 ok=true, got %+v", ackOk)
	}
	d.handle(Incoming{Type: "input", ID: "missing-session", Text: "ls\r", Seq: 42})
	ackFail := waitFor("input_ack")
	if ackFail.Seq != 42 || ackFail.OK == nil || *ackFail.OK {
		t.Fatalf("expected input_ack seq=42 ok=false, got %+v", ackFail)
	}
}
