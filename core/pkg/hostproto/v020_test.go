package hostproto_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/keyrook/shellzero/core/pkg/hostproto"
	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

type testDirectTCPIP struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

type testTCPIPForward struct {
	BindAddr string
	BindPort uint32
}

type testForwardedTCPIP struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

func startHostTestSSHServer(t *testing.T, sftpDir string) (int, ssh.Signer, func()) {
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
			if c.User() == "tester" && string(pass) == "secret" {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("denied")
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
			wg.Add(1)
			go func(conn net.Conn) {
				defer wg.Done()
				defer conn.Close()
				sc, chans, reqs, err := ssh.NewServerConn(conn, cfg)
				if err != nil {
					return
				}
				defer sc.Close()

				var (
					fwdMu   sync.Mutex
					fwdList = map[string]net.Listener{}
				)
				defer func() {
					fwdMu.Lock()
					for _, l := range fwdList {
						_ = l.Close()
					}
					fwdMu.Unlock()
				}()

				go func() {
					for req := range reqs {
						switch req.Type {
						case "tcpip-forward":
							var p testTCPIPForward
							if err := ssh.Unmarshal(req.Payload, &p); err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							bind := p.BindAddr
							if bind == "" {
								bind = "127.0.0.1"
							}
							fln, err := net.Listen("tcp", net.JoinHostPort(bind, strconv.Itoa(int(p.BindPort))))
							if err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							boundPort := uint32(fln.Addr().(*net.TCPAddr).Port)
							key := fmt.Sprintf("%s:%d", bind, boundPort)
							fwdMu.Lock()
							fwdList[key] = fln
							fwdMu.Unlock()
							if req.WantReply {
								var replyPayload []byte
								if p.BindPort == 0 {
									replyPayload = ssh.Marshal(struct{ Port uint32 }{Port: boundPort})
								}
								_ = req.Reply(true, replyPayload)
							}
							go func(l net.Listener, ba string, bp uint32) {
								for {
									rc, err := l.Accept()
									if err != nil {
										return
									}
									go func(in net.Conn) {
										defer in.Close()
										oHost, oPortStr, _ := net.SplitHostPort(in.RemoteAddr().String())
										oPort, _ := strconv.Atoi(oPortStr)
										ch, creqs, err := sc.OpenChannel("forwarded-tcpip", ssh.Marshal(testForwardedTCPIP{
											DestAddr:   ba,
											DestPort:   bp,
											OriginAddr: oHost,
											OriginPort: uint32(oPort),
										}))
										if err != nil {
											return
										}
										go ssh.DiscardRequests(creqs)
										var pwg sync.WaitGroup
										pwg.Add(2)
										go func() {
											defer pwg.Done()
											_, _ = io.Copy(ch, in)
											_ = ch.CloseWrite()
										}()
										go func() {
											defer pwg.Done()
											_, _ = io.Copy(in, ch)
											if tc, ok := in.(interface{ CloseWrite() error }); ok {
												_ = tc.CloseWrite()
											}
										}()
										pwg.Wait()
										_ = ch.Close()
									}(rc)
								}
							}(fln, bind, boundPort)
						case "cancel-tcpip-forward":
							var p testTCPIPForward
							if err := ssh.Unmarshal(req.Payload, &p); err == nil {
								bind := p.BindAddr
								if bind == "" {
									bind = "127.0.0.1"
								}
								key := fmt.Sprintf("%s:%d", bind, p.BindPort)
								fwdMu.Lock()
								l := fwdList[key]
								delete(fwdList, key)
								fwdMu.Unlock()
								if l != nil {
									_ = l.Close()
								}
							}
							if req.WantReply {
								_ = req.Reply(true, nil)
							}
						default:
							if req.WantReply {
								_ = req.Reply(false, nil)
							}
						}
					}
				}()

				for ch := range chans {
					switch ch.ChannelType() {
					case "session":
						channel, creqs, err := ch.Accept()
						if err != nil {
							return
						}
						go func() {
							defer channel.Close()
							for req := range creqs {
								switch req.Type {
								case "pty-req", "shell", "env", "window-change":
									if req.WantReply {
										_ = req.Reply(true, nil)
									}
									if req.Type == "shell" {
										_, _ = channel.Write([]byte("ready$ "))
										go func() { _, _ = io.Copy(io.Discard, channel) }()
									}
								case "subsystem":
									if len(req.Payload) >= 4 && string(req.Payload[4:]) == "sftp" {
										if req.WantReply {
											_ = req.Reply(true, nil)
										}
										srv, err := sftp.NewServer(channel, sftp.WithServerWorkingDirectory(sftpDir))
										if err != nil {
											return
										}
										_ = srv.Serve()
										return
									}
									if req.WantReply {
										_ = req.Reply(false, nil)
									}
								default:
									if req.WantReply {
										_ = req.Reply(false, nil)
									}
								}
							}
						}()
					case "direct-tcpip":
						var d testDirectTCPIP
						if err := ssh.Unmarshal(ch.ExtraData(), &d); err != nil {
							_ = ch.Reject(ssh.Prohibited, "bad payload")
							continue
						}
						remote, err := net.Dial("tcp", net.JoinHostPort(d.DestAddr, strconv.Itoa(int(d.DestPort))))
						if err != nil {
							_ = ch.Reject(ssh.ConnectionFailed, err.Error())
							continue
						}
						channel, creqs, err := ch.Accept()
						if err != nil {
							_ = remote.Close()
							continue
						}
						go ssh.DiscardRequests(creqs)
						go func() {
							var pwg sync.WaitGroup
							pwg.Add(2)
							go func() {
								defer pwg.Done()
								_, _ = io.Copy(remote, channel)
								if tc, ok := remote.(interface{ CloseWrite() error }); ok {
									_ = tc.CloseWrite()
								}
							}()
							go func() {
								defer pwg.Done()
								_, _ = io.Copy(channel, remote)
								_ = channel.CloseWrite()
							}()
							pwg.Wait()
							_ = channel.Close()
							_ = remote.Close()
						}()
					default:
						_ = ch.Reject(ssh.UnknownChannelType, "unknown")
					}
				}
			}(c)
		}
	}()

	port := ln.Addr().(*net.TCPAddr).Port
	return port, signer, func() {
		_ = ln.Close()
		wg.Wait()
	}
}

func TestRouterV020_SFTP_Tunnels_KnownHosts_SSHReload(t *testing.T) {
	sftpDir := t.TempDir()
	tmpCfgDir := t.TempDir()
	knownHostsPath := filepath.Join(tmpCfgDir, "known_hosts")
	sshConfigPath := filepath.Join(tmpCfgDir, "config")

	if err := os.WriteFile(filepath.Join(sftpDir, "notes.txt"), []byte("Hello Tiếng Việt 中文\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sftpDir, "bin.dat"), []byte{0x89, 'P', 'N', 'G', 0x00, 0x01}, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sshConfigPath, []byte("Host staging\n  HostName 10.0.0.10\n  User ops\n  LocalForward 127.0.0.1:8080 127.0.0.1:80\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	// Local HTTP server reachable through SSH -L / -D tunnels.
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("HOSTPROTO_TUNNEL_OK"))
	}))
	defer httpSrv.Close()
	_, httpPortStr, _ := net.SplitHostPort(strings.TrimPrefix(httpSrv.URL, "http://"))
	httpPort, _ := strconv.Atoi(httpPortStr)

	sshPort, signer, stopSSH := startHostTestSSHServer(t, sftpDir)
	defer stopSSH()
	fp := sshclient.FingerprintSHA256(signer.PublicKey())

	events := make(chan hostproto.Outgoing, 256)
	router := hostproto.NewRouterWithOptions(func(msg hostproto.Outgoing) error {
		events <- msg
		return nil
	}, hostproto.RouterOptions{
		KnownHostsPath: knownHostsPath,
		SSHConfigPath:  sshConfigPath,
	})
	defer router.CloseAll()

	waitFor := func(pred func(hostproto.Outgoing) bool, desc string) hostproto.Outgoing {
		t.Helper()
		deadline := time.After(8 * time.Second)
		for {
			select {
			case ev := <-events:
				if pred(ev) {
					return ev
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %s", desc)
			}
		}
	}

	// 1. Hello advertises 0.2.0 capabilities + SSH config hosts with LocalForward.
	router.Handle(hostproto.Incoming{Type: "hello"})
	hello := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "hello_ok" }, "hello_ok")
	if hello.Version != "0.2.0" || len(hello.Capabilities) < 4 {
		t.Fatalf("unexpected hello_ok: %+v", hello)
	}
	if len(hello.SSHHosts) != 1 || hello.SSHHosts[0].Alias != "staging" || len(hello.SSHHosts[0].LocalForwards) != 1 {
		t.Fatalf("unexpected SSHHosts: %+v", hello.SSHHosts)
	}

	// 2. Reload ~/.ssh/config after adding a host.
	if err := os.WriteFile(sshConfigPath, []byte("Host staging\n  HostName 10.0.0.10\nHost prod\n  HostName 10.0.0.20\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	router.Handle(hostproto.Incoming{Type: "ssh_hosts_reload", ReqID: "rel1"})
	reloaded := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "ssh_hosts_data" && m.ReqID == "rel1" }, "ssh_hosts_data")
	if len(reloaded.SSHHosts) != 2 {
		t.Fatalf("expected 2 reloaded hosts, got %d", len(reloaded.SSHHosts))
	}

	// 3. Connect SSH2 with TOFU + SaveHostKey -> populates known_hosts.
	router.Handle(hostproto.Incoming{
		Type:             "open_ssh",
		ID:               "ssh1",
		Host:             "127.0.0.1",
		Port:             sshPort,
		User:             "tester",
		Password:         "secret",
		TrustFingerprint: fp,
		SaveHostKey:      true,
		Cols:             80,
		Rows:             24,
	})
	opened := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "opened" && m.ID == "ssh1" }, "opened ssh1")
	if opened.Kind != "ssh" {
		t.Fatalf("expected ssh kind, got %q", opened.Kind)
	}

	// 4. SFTP list, text preview, binary preview, mkdir, chunked upload, chunked download, rename, delete.
	router.Handle(hostproto.Incoming{Type: "sftp_list", ID: "ssh1", ReqID: "l1", Path: ""})
	listEv := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_list_ok" && m.ReqID == "l1" }, "sftp_list_ok")
	if len(listEv.Entries) != 2 {
		t.Fatalf("expected 2 sftp entries, got %+v", listEv.Entries)
	}

	router.Handle(hostproto.Incoming{Type: "sftp_preview", ID: "ssh1", ReqID: "p1", Path: path.Join(listEv.Path, "notes.txt")})
	prevEv := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_preview_ok" && m.ReqID == "p1" }, "sftp_preview_ok text")
	if prevEv.Binary == nil || *prevEv.Binary || !strings.Contains(prevEv.Content, "Tiếng Việt") {
		t.Fatalf("unexpected text preview: %+v", prevEv)
	}

	router.Handle(hostproto.Incoming{Type: "sftp_preview", ID: "ssh1", ReqID: "p2", Path: path.Join(listEv.Path, "bin.dat")})
	binEv := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_preview_ok" && m.ReqID == "p2" }, "sftp_preview_ok bin")
	if binEv.Binary == nil || !*binEv.Binary {
		t.Fatalf("expected binary=true for bin.dat: %+v", binEv)
	}

	subDir := path.Join(listEv.Path, "sub")
	router.Handle(hostproto.Incoming{Type: "sftp_mkdir", ID: "ssh1", ReqID: "m1", Path: subDir})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "m1" }, "sftp_mkdir ok")

	// Chunked atomic upload (2 chunks > 256 KiB total).
	payload := bytes.Repeat([]byte("SHELLZERO_V020_CHUNK_"), 18000) // ~378 KiB
	upPath := path.Join(subDir, "uploaded.bin")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_start", ID: "ssh1", ReqID: "u1", Path: upPath, Total: int64(len(payload))})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ready" && m.ReqID == "u1" }, "sftp_upload_ready")

	mid := len(payload) / 2
	router.Handle(hostproto.Incoming{Type: "sftp_upload_chunk", ID: "ssh1", ReqID: "u1", Seq: 0, Data: base64.StdEncoding.EncodeToString(payload[:mid])})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ack" && m.ReqID == "u1" && m.Seq == 0 }, "sftp_upload_ack 0")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_chunk", ID: "ssh1", ReqID: "u1", Seq: 1, Data: base64.StdEncoding.EncodeToString(payload[mid:])})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ack" && m.ReqID == "u1" && m.Seq == 1 }, "sftp_upload_ack 1")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_finish", ID: "ssh1", ReqID: "u1"})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "u1" && m.Op == "upload" }, "sftp_upload_finish ok")

	// Chunked download back and verify exact bytes!
	router.Handle(hostproto.Incoming{Type: "sftp_download", ID: "ssh1", ReqID: "d1", Path: upPath})
	var dlBuf bytes.Buffer
	for {
		ev := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_download_chunk" && m.ReqID == "d1" }, "sftp_download_chunk")
		if ev.Data != "" {
			raw, err := base64.StdEncoding.DecodeString(ev.Data)
			if err != nil {
				t.Fatalf("bad download chunk base64: %v", err)
			}
			dlBuf.Write(raw)
		}
		if ev.EOF {
			break
		}
	}
	if !bytes.Equal(dlBuf.Bytes(), payload) {
		t.Fatalf("downloaded bytes mismatch: got %d want %d", dlBuf.Len(), len(payload))
	}

	// Atomic upload cancel leaves existing destination untouched and cleans temp file!
	router.Handle(hostproto.Incoming{Type: "sftp_upload_start", ID: "ssh1", ReqID: "uc1", Path: upPath, Total: 100})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ready" && m.ReqID == "uc1" }, "sftp_upload_ready uc1")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_chunk", ID: "ssh1", ReqID: "uc1", Seq: 0, Data: base64.StdEncoding.EncodeToString([]byte("partial"))})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ack" && m.ReqID == "uc1" }, "sftp_upload_ack uc1")
	router.Handle(hostproto.Incoming{Type: "sftp_cancel", ID: "ssh1", ReqID: "uc1"})
	if got, err := os.ReadFile(filepath.Join(sftpDir, "sub", "uploaded.bin")); err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("cancelled upload corrupted existing file! err=%v len=%d", err, len(got))
	}

	// Upload must refuse to overwrite an existing directory (even an empty one!).
	emptyDir := path.Join(listEv.Path, "keepdir")
	router.Handle(hostproto.Incoming{Type: "sftp_mkdir", ID: "ssh1", ReqID: "mk-dir", Path: emptyDir})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "mk-dir" }, "sftp_mkdir keepdir")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_start", ID: "ssh1", ReqID: "up-dir", Path: emptyDir, Total: 4})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_err" && m.ReqID == "up-dir" }, "sftp_err overwrite dir")
	if fi, err := os.Stat(filepath.Join(sftpDir, "keepdir")); err != nil || !fi.IsDir() {
		t.Fatalf("upload over directory damaged existing dir: err=%v", err)
	}
	router.Handle(hostproto.Incoming{Type: "sftp_delete", ID: "ssh1", ReqID: "del-kd", Path: emptyDir, IsDir: true})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "del-kd" }, "sftp_delete keepdir")

	// Truncated upload (finish before declared total) must be rejected without touching existing destination.
	router.Handle(hostproto.Incoming{Type: "sftp_upload_start", ID: "ssh1", ReqID: "up-trunc", Path: upPath, Total: 500})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ready" && m.ReqID == "up-trunc" }, "sftp_upload_ready trunc")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_chunk", ID: "ssh1", ReqID: "up-trunc", Seq: 0, Data: base64.StdEncoding.EncodeToString([]byte("short"))})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_upload_ack" && m.ReqID == "up-trunc" }, "sftp_upload_ack trunc")
	router.Handle(hostproto.Incoming{Type: "sftp_upload_finish", ID: "ssh1", ReqID: "up-trunc"})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_err" && m.ReqID == "up-trunc" }, "sftp_err truncated upload")
	if got, err := os.ReadFile(filepath.Join(sftpDir, "sub", "uploaded.bin")); err != nil || !bytes.Equal(got, payload) {
		t.Fatalf("truncated upload corrupted existing file! err=%v len=%d", err, len(got))
	}

	// Rename & delete.
	renamedPath := path.Join(subDir, "renamed.bin")
	router.Handle(hostproto.Incoming{Type: "sftp_rename", ID: "ssh1", ReqID: "rn1", Path: upPath, NewPath: renamedPath})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "rn1" }, "sftp_rename ok")
	router.Handle(hostproto.Incoming{Type: "sftp_delete", ID: "ssh1", ReqID: "del1", Path: renamedPath, IsDir: false})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "del1" }, "sftp_delete file ok")
	router.Handle(hostproto.Incoming{Type: "sftp_delete", ID: "ssh1", ReqID: "del2", Path: subDir, IsDir: true})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "sftp_op_ok" && m.ReqID == "del2" }, "sftp_delete dir ok")

	// 5. SSH Port Forwarding (-L Local tunnel -> live HTTP traffic + TX/RX stats + Stop).
	router.Handle(hostproto.Incoming{
		Type:  "tunnel_start",
		ID:    "ssh1",
		ReqID: "t1",
		Tunnel: &sshclient.TunnelSpec{
			Kind:       "local",
			BindAddr:   "127.0.0.1",
			BindPort:   0,
			TargetHost: "127.0.0.1",
			TargetPort: httpPort,
		},
	})
	tList := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "tunnel_list_ok" && m.ReqID == "t1" }, "tunnel_list_ok start")
	if len(tList.Tunnels) != 1 || !tList.Tunnels[0].Active || tList.Tunnels[0].BindPort == 0 {
		t.Fatalf("unexpected tunnel status: %+v", tList.Tunnels)
	}
	tun := tList.Tunnels[0]
	resp, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/", tun.BindPort))
	if err != nil {
		t.Fatalf("GET via -L tunnel failed: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "HOSTPROTO_TUNNEL_OK" {
		t.Fatalf("unexpected tunnel HTTP body: %q", string(body))
	}

	router.Handle(hostproto.Incoming{Type: "tunnel_list", ID: "ssh1", ReqID: "t2"})
	tMetrics := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "tunnel_list_ok" && m.ReqID == "t2" }, "tunnel_list_ok metrics")
	if len(tMetrics.Tunnels) != 1 || tMetrics.Tunnels[0].BytesRX == 0 || tMetrics.Tunnels[0].BytesTX == 0 {
		t.Fatalf("expected nonzero TX/RX metrics: %+v", tMetrics.Tunnels)
	}

	router.Handle(hostproto.Incoming{Type: "tunnel_stop", ID: "ssh1", ReqID: "t3", TunnelID: tun.ID})
	tStopped := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "tunnel_list_ok" && m.ReqID == "t3" }, "tunnel_list_ok stop")
	if len(tStopped.Tunnels) != 0 {
		t.Fatalf("expected 0 active tunnels after stop, got %+v", tStopped.Tunnels)
	}

	// 6. Known Hosts list + wrong-fingerprint rejection + verified remove.
	router.Handle(hostproto.Incoming{Type: "known_hosts_list", ReqID: "kh1"})
	khList := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "known_hosts_data" && m.ReqID == "kh1" }, "known_hosts_data")
	if len(khList.KnownHosts) != 1 || khList.KnownHosts[0].Fingerprint != fp {
		t.Fatalf("unexpected known_hosts: %+v", khList.KnownHosts)
	}
	entry := khList.KnownHosts[0]

	router.Handle(hostproto.Incoming{
		Type:             "known_hosts_remove",
		ReqID:            "kh-bad",
		Line:             entry.Line,
		Host:             entry.Hosts,
		Marker:           entry.Marker,
		TrustFingerprint: "SHA256:WRONG",
	})
	waitFor(func(m hostproto.Outgoing) bool { return m.Type == "error" && m.ReqID == "kh-bad" }, "known_hosts mismatch error")

	router.Handle(hostproto.Incoming{
		Type:             "known_hosts_remove",
		ReqID:            "kh2",
		Line:             entry.Line,
		Host:             entry.Hosts,
		Marker:           entry.Marker,
		TrustFingerprint: entry.Fingerprint,
	})
	khAfter := waitFor(func(m hostproto.Outgoing) bool { return m.Type == "known_hosts_data" && m.ReqID == "kh2" }, "known_hosts_data after remove")
	if len(khAfter.KnownHosts) != 0 {
		t.Fatalf("expected 0 known_hosts after remove, got %+v", khAfter.KnownHosts)
	}

	router.Handle(hostproto.Incoming{Type: "close", ID: "ssh1"})
}
