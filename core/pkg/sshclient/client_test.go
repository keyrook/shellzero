package sshclient_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"

	"github.com/keyrook/shellzero/core/pkg/session"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
)

type testSSHServer struct {
	addr       string
	hostPub    ssh.PublicKey
	clientPEM  []byte
	listener   net.Listener
	mu         sync.Mutex
	lastCols   uint32
	lastRows   uint32
	receivedIn strings.Builder
	envLang    string
}

func startTestSSHServer(t *testing.T) *testSSHServer {
	t.Helper()

	_, hostPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	hostSigner, err := ssh.NewSignerFromKey(hostPriv)
	if err != nil {
		t.Fatal(err)
	}

	clientPub, clientPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sshClientPub, err := ssh.NewPublicKey(clientPub)
	if err != nil {
		t.Fatal(err)
	}
	pemBlock, err := ssh.MarshalPrivateKey(clientPriv, "")
	if err != nil {
		t.Fatal(err)
	}
	clientPEM := pem.EncodeToMemory(pemBlock)

	cfg := &ssh.ServerConfig{
		PublicKeyCallback: func(conn ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if string(key.Marshal()) == string(sshClientPub.Marshal()) {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized key")
		},
	}
	cfg.AddHostKey(hostSigner)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}

	srv := &testSSHServer{
		addr:      ln.Addr().String(),
		hostPub:   hostSigner.PublicKey(),
		clientPEM: clientPEM,
		listener:  ln,
	}

	go func() {
		for {
			raw, err := ln.Accept()
			if err != nil {
				return
			}
			go srv.handleConn(raw, cfg)
		}
	}()

	t.Cleanup(func() { _ = ln.Close() })
	return srv
}

func (s *testSSHServer) handleConn(raw net.Conn, cfg *ssh.ServerConfig) {
	defer raw.Close()
	sConn, chans, reqs, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		return
	}
	defer sConn.Close()
	go ssh.DiscardRequests(reqs)

	for newChan := range chans {
		if newChan.ChannelType() != "session" {
			_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
			continue
		}
		ch, requests, err := newChan.Accept()
		if err != nil {
			return
		}
		go func() {
			defer ch.Close()
			for req := range requests {
				switch req.Type {
				case "env":
					if len(req.Payload) >= 4 {
						kLen := binary.BigEndian.Uint32(req.Payload[:4])
						if int(4+kLen+4) <= len(req.Payload) {
							k := string(req.Payload[4 : 4+kLen])
							vLen := binary.BigEndian.Uint32(req.Payload[4+kLen : 8+kLen])
							if int(8+kLen+vLen) <= len(req.Payload) && k == "LANG" {
								s.mu.Lock()
								s.envLang = string(req.Payload[8+kLen : 8+kLen+vLen])
								s.mu.Unlock()
							}
						}
					}
					_ = req.Reply(true, nil)
				case "pty-req":
					_ = req.Reply(true, nil)
				case "window-change":
					if len(req.Payload) >= 8 {
						s.mu.Lock()
						s.lastCols = binary.BigEndian.Uint32(req.Payload[0:4])
						s.lastRows = binary.BigEndian.Uint32(req.Payload[4:8])
						s.mu.Unlock()
					}
					_ = req.Reply(true, nil)
				case "shell":
					_ = req.Reply(true, nil)
					// Echo input back with ANSI TrueColor styling and UTF-8 prompt.
					go func() {
						_, _ = ch.Write([]byte("\x1b[38;2;80;250;123mshellzero$\x1b[0m "))
						buf := make([]byte, 4096)
						for {
							n, err := ch.Read(buf)
							if n > 0 {
								s.mu.Lock()
								s.receivedIn.Write(buf[:n])
								s.mu.Unlock()
								_, _ = ch.Write(buf[:n])
							}
							if err != nil {
								if err != io.EOF {
									return
								}
								return
							}
						}
					}()
				default:
					_ = req.Reply(false, nil)
				}
			}
		}()
	}
}

func TestLiveSSHSessionMultilingualEndToEnd(t *testing.T) {
	srv := startTestSSHServer(t)
	host, portStr, err := net.SplitHostPort(srv.addr)
	if err != nil {
		t.Fatal(err)
	}
	var port int
	_, _ = fmt.Sscanf(portStr, "%d", &port)

	// 1. Refuse connection when HostKeyCallback is nil.
	if _, err := sshclient.Connect(context.Background(), sshclient.Options{
		Host:          host,
		Port:          port,
		User:          "tester",
		PrivateKeyPEM: srv.clientPEM,
	}); err == nil {
		t.Fatal("expected error when HostKeyCallback is nil")
	}

	// 2. Connect with strict pinned host key + Ed25519 client key.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	dirtyCh := make(chan struct{}, 32)
	client, err := sshclient.Connect(ctx, sshclient.Options{
		Host:              host,
		Port:              port,
		User:              "tester",
		PrivateKeyPEM:     srv.clientPEM,
		HostKeyCallback:   ssh.FixedHostKey(srv.hostPub),
		Cols:              80,
		Rows:              24,
		KeepAliveInterval: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("sshclient.Connect: %v", err)
	}

	sess, err := session.New(80, 24, client, session.Callbacks{
		OnDirty: func() {
			select {
			case dirtyCh <- struct{}{}:
			default:
			}
		},
	})
	if err != nil {
		_ = client.Close()
		t.Fatalf("session.New: %v", err)
	}
	defer sess.Close()

	// 3. Commit Vietnamese NFD + CJK + Emoji via IMEController -> must arrive as NFC over SSH.
	inputNFD := sgunicode.NormalizeNFD("Xin chào Phượng 中文 🇻🇳")
	wantNFC := sgunicode.NormalizeNFC(inputNFD)
	if err := sess.CommitText(inputNFD); err != nil {
		t.Fatalf("CommitText: %v", err)
	}

	// 4. Resize live SSH PTY.
	if err := sess.Resize(100, 30, 10, 20); err != nil {
		t.Fatalf("Resize: %v", err)
	}

	// Wait briefly for echoed output through real TCP/SSH + libghostty-vt.
	deadline := time.After(3 * time.Second)
	for {
		plain, err := sess.PlainText(true, true)
		if err == nil && strings.Contains(plain, wantNFC) {
			break
		}
		select {
		case <-dirtyCh:
		case <-deadline:
			plain, _ := sess.PlainText(true, true)
			t.Fatalf("timed out waiting for SSH echo %q; screen has %q", wantNFC, plain)
		}
	}

	// Verify server received canonical UTF-8 NFC, LANG=en_US.UTF-8, and window-change 100x30.
	srv.mu.Lock()
	gotIn := srv.receivedIn.String()
	gotLang := srv.envLang
	gotCols, gotRows := srv.lastCols, srv.lastRows
	srv.mu.Unlock()

	if gotIn != wantNFC {
		t.Fatalf("server received %q (%x), want NFC %q (%x)", gotIn, []byte(gotIn), wantNFC, []byte(wantNFC))
	}
	if gotLang != "en_US.UTF-8" {
		t.Fatalf("expected LANG=en_US.UTF-8 on SSH session, got %q", gotLang)
	}
	if gotCols != 100 || gotRows != 30 {
		t.Fatalf("expected SSH window-change 100x30, got %dx%d", gotCols, gotRows)
	}
	if fp := sshclient.FingerprintSHA256(srv.hostPub); !strings.HasPrefix(fp, "SHA256:") {
		t.Fatalf("unexpected fingerprint format: %q", fp)
	}
}

func TestAppendKnownHostDeduplicatesAndVerifies(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}

	khPath := filepath.Join(t.TempDir(), ".ssh", "known_hosts")
	if err := sshclient.AppendKnownHost(khPath, "100.92.112.41:22", signer.PublicKey()); err != nil {
		t.Fatalf("AppendKnownHost #1: %v", err)
	}
	// Second append should deduplicate cleanly.
	if err := sshclient.AppendKnownHost(khPath, "100.92.112.41:22", signer.PublicKey()); err != nil {
		t.Fatalf("AppendKnownHost #2: %v", err)
	}

	cb, err := knownhosts.New(khPath)
	if err != nil {
		t.Fatalf("knownhosts.New: %v", err)
	}
	addr := &net.TCPAddr{IP: net.ParseIP("100.92.112.41"), Port: 22}
	if err := cb("100.92.112.41:22", addr, signer.PublicKey()); err != nil {
		t.Fatalf("expected persisted host key to verify cleanly: %v", err)
	}
}
