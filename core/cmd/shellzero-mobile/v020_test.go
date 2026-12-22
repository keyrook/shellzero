package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

func TestParseSSHCommandArgsPortForwards(t *testing.T) {
	req, help, err := parseSSHCommandArgs([]string{
		"-p", "2222",
		"-L", "8080:localhost:80",
		"-L127.0.0.1:5432:db.internal:5432",
		"-R", "9000:127.0.0.1:3000",
		"-D", "1080",
		"ops@prod.example.com",
	})
	if err != nil || help {
		t.Fatalf("unexpected error=%v help=%v", err, help)
	}
	if req.User != "ops" || req.Host != "prod.example.com" || req.Port != 2222 {
		t.Fatalf("unexpected target: %+v", req)
	}
	if len(req.Forwards) != 4 {
		t.Fatalf("expected 4 forwards, got %d: %+v", len(req.Forwards), req.Forwards)
	}
	if req.Forwards[0].Kind != "local" || req.Forwards[0].BindPort != 8080 || req.Forwards[0].TargetPort != 80 {
		t.Fatalf("bad forward[0]: %+v", req.Forwards[0])
	}
	if req.Forwards[2].Kind != "remote" || req.Forwards[2].BindPort != 9000 {
		t.Fatalf("bad forward[2]: %+v", req.Forwards[2])
	}
	if req.Forwards[3].Kind != "dynamic" || req.Forwards[3].BindPort != 1080 {
		t.Fatalf("bad forward[3]: %+v", req.Forwards[3])
	}

	// Non-loopback -L must be rejected at CLI parse time too.
	if _, _, err := parseSSHCommandArgs([]string{"-L", "0.0.0.0:8080:localhost:80", "ops@prod"}); err == nil {
		t.Fatal("expected non-loopback -L bind to fail")
	}
}

func TestValidateLocalStagePathSecurity(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)

	okPath := filepath.Join(tmp, "sftp_stage", "file-1.bin")
	resolved, err := validateLocalStagePath(okPath, false)
	if err != nil {
		t.Fatalf("expected valid stage path, got %v", err)
	}
	if !strings.HasSuffix(resolved, "file-1.bin") {
		t.Fatalf("unexpected resolved path: %s", resolved)
	}

	// Reject paths inside TMPDIR but outside sftp_stage, relative paths, outside-cache, and traversal.
	if _, err := validateLocalStagePath(filepath.Join(tmp, "other_dir", "file.bin"), false); err == nil {
		t.Fatal("expected non-sftp_stage path rejection")
	}
	if _, err := validateLocalStagePath("relative/file.txt", false); err == nil {
		t.Fatal("expected relative path rejection")
	}
	if _, err := validateLocalStagePath("/etc/passwd", false); err == nil {
		t.Fatal("expected outside-cache path rejection")
	}
	if _, err := validateLocalStagePath(filepath.Join(tmp, "sftp_stage", "..", "escape.txt"), false); err == nil {
		t.Fatal("expected traversal rejection")
	}
	// Reject symlinks inside sftp_stage.
	symPath := filepath.Join(tmp, "sftp_stage", "link.bin")
	_ = os.Symlink("/etc/hosts", symPath)
	if _, err := validateLocalStagePath(symPath, false); err == nil {
		t.Fatal("expected symlink staging path rejection")
	}
}

func startDaemonTestSFTPServer(t *testing.T, sftpDir string) (int, ssh.Signer, func()) {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == "pw" {
				return &ssh.Permissions{}, nil
			}
			return nil, os.ErrPermission
		},
	}
	cfg.AddHostKey(signer)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				sc, chans, reqs, err := ssh.NewServerConn(conn, cfg)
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
								_ = req.Reply(true, nil)
							case "shell":
								_ = req.Reply(true, nil)
								_, _ = channel.Write([]byte("ready\r\n"))
								_, _ = io.Copy(io.Discard, channel)
								return
							case "subsystem":
								if len(req.Payload) >= 4 && string(req.Payload[4:]) == "sftp" {
									_ = req.Reply(true, nil)
									srv, err := sftp.NewServer(channel, sftp.WithServerWorkingDirectory(sftpDir))
									if err == nil {
										_ = srv.Serve()
									}
									return
								}
								_ = req.Reply(false, nil)
							default:
								if req.WantReply {
									_ = req.Reply(false, nil)
								}
							}
						}
					}()
				}
			}(c)
		}
	}()
	_, portStr, _ := net.SplitHostPort(ln.Addr().String())
	p, _ := strconv.Atoi(portStr)
	return p, signer, func() {
		_ = ln.Close()
		wg.Wait()
	}
}

func TestDaemonSFTPAndKnownHostsEndToEnd(t *testing.T) {
	sftpDir := t.TempDir()
	stageDir := t.TempDir()
	t.Setenv("TMPDIR", stageDir)
	khPath := filepath.Join(t.TempDir(), "known_hosts")

	if err := os.WriteFile(filepath.Join(sftpDir, "notes.txt"), []byte("Line 1 Tiếng Việt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sftpDir, "bin.dat"), []byte{0x89, 'P', 'N', 'G', 0x00, 0x01}, 0o644); err != nil {
		t.Fatal(err)
	}

	port, signer, stopSrv := startDaemonTestSFTPServer(t, sftpDir)
	defer stopSrv()

	ch := make(chan Outgoing, 64)
	d := newDaemon()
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
			var hdr [4]byte
			if _, err := io.ReadFull(rPipe, hdr[:]); err != nil {
				return
			}
			n := uint32(hdr[0]) | uint32(hdr[1])<<8 | uint32(hdr[2])<<16 | uint32(hdr[3])<<24
			buf := make([]byte, n)
			if _, err := io.ReadFull(rPipe, buf); err != nil {
				return
			}
			var out Outgoing
			if json.Unmarshal(buf, &out) == nil {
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

	fp := sshclient.FingerprintSHA256(signer.PublicKey())
	d.handle(Incoming{
		Type:             "open_ssh",
		ID:               "s1",
		Host:             "127.0.0.1",
		Port:             port,
		User:             "dev",
		Password:         "pw",
		KnownHostsPath:   khPath,
		TrustHost:        "127.0.0.1:" + strconv.Itoa(port),
		TrustFingerprint: fp,
		SaveHostKey:      true,
	})
	waitFor("opened")

	// 1. Known Hosts list + remove round trip
	d.handle(Incoming{Type: "known_hosts_list", ReqID: "kh1", KnownHostsPath: khPath})
	khEv := waitFor("known_hosts_data")
	if len(khEv.KnownHosts) != 1 || khEv.KnownHosts[0].Fingerprint != fp {
		t.Fatalf("unexpected known_hosts_data: %+v", khEv.KnownHosts)
	}
	d.handle(Incoming{
		Type:             "known_hosts_remove",
		ReqID:            "kh2",
		KnownHostsPath:   khPath,
		Line:             khEv.KnownHosts[0].Line,
		Host:             khEv.KnownHosts[0].Hosts,
		Marker:           khEv.KnownHosts[0].Marker,
		TrustFingerprint: fp,
	})
	khAfter := waitFor("known_hosts_data")
	if len(khAfter.KnownHosts) != 0 {
		t.Fatalf("expected 0 known hosts after removal, got %d", len(khAfter.KnownHosts))
	}

	// 2. SFTP list
	d.handle(Incoming{Type: "sftp_list", ID: "s1", ReqID: "l1", Path: ""})
	listEv := waitFor("sftp_list_ok")
	if len(listEv.Entries) != 2 {
		t.Fatalf("expected 2 entries in %s, got %+v", listEv.Path, listEv.Entries)
	}

	// 3. SFTP text preview + binary detection
	d.handle(Incoming{Type: "sftp_preview", ID: "s1", ReqID: "p1", Path: filepath.Join(listEv.Path, "notes.txt")})
	prevEv := waitFor("sftp_preview_ok")
	if prevEv.Binary == nil || *prevEv.Binary || !strings.Contains(prevEv.Text, "Tiếng Việt") {
		t.Fatalf("unexpected text preview: %+v", prevEv)
	}
	d.handle(Incoming{Type: "sftp_preview", ID: "s1", ReqID: "p2", Path: filepath.Join(listEv.Path, "bin.dat")})
	binEv := waitFor("sftp_preview_ok")
	if binEv.Binary == nil || !*binEv.Binary {
		t.Fatalf("expected binary=true for bin.dat, got %+v", binEv)
	}

	// 4. SFTP mkdir, upload, download, rename, delete
	subDir := filepath.Join(listEv.Path, "deploy")
	d.handle(Incoming{Type: "sftp_mkdir", ID: "s1", ReqID: "m1", Path: subDir})
	waitFor("sftp_op_ok")

	upStage := filepath.Join(stageDir, "sftp_stage", "upload.txt")
	_ = os.MkdirAll(filepath.Dir(upStage), 0o700)
	_ = os.WriteFile(upStage, []byte("uploaded-payload-v020"), 0o600)
	remoteUploaded := filepath.Join(subDir, "config.yaml")
	d.handle(Incoming{Type: "sftp_upload", ID: "s1", ReqID: "u1", Path: remoteUploaded, LocalPath: upStage})
	upEv := waitFor("sftp_transfer_ok")
	if upEv.Op != "upload" || upEv.BytesDone != 21 {
		t.Fatalf("unexpected upload result: %+v", upEv)
	}

	dlStage := filepath.Join(stageDir, "sftp_stage", "download.txt")
	d.handle(Incoming{Type: "sftp_download", ID: "s1", ReqID: "d1", Path: remoteUploaded, LocalPath: dlStage})
	dlEv := waitFor("sftp_transfer_ok")
	if dlEv.Op != "download" {
		t.Fatalf("unexpected download result: %+v", dlEv)
	}
	gotBytes, err := os.ReadFile(dlStage)
	if err != nil || string(gotBytes) != "uploaded-payload-v020" {
		t.Fatalf("downloaded bytes mismatch: %q err=%v", string(gotBytes), err)
	}

	renamed := filepath.Join(subDir, "config.prod.yaml")
	d.handle(Incoming{Type: "sftp_rename", ID: "s1", ReqID: "r1", Path: remoteUploaded, NewPath: renamed})
	waitFor("sftp_op_ok")

	d.handle(Incoming{Type: "sftp_delete", ID: "s1", ReqID: "x1", Path: renamed, IsDir: false})
	waitFor("sftp_op_ok")
	d.handle(Incoming{Type: "sftp_delete", ID: "s1", ReqID: "x2", Path: subDir, IsDir: true})
	waitFor("sftp_op_ok")
}
