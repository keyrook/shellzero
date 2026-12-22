package sshclient

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"fmt"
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
)

func TestParseForwardSpecAndLoopbackGuard(t *testing.T) {
	spec, err := ParseForwardSpec("local", "8080:127.0.0.1:80")
	if err != nil {
		t.Fatal(err)
	}
	if spec.BindAddr != "127.0.0.1" || spec.BindPort != 8080 || spec.TargetHost != "127.0.0.1" || spec.TargetPort != 80 {
		t.Fatalf("unexpected local spec: %+v", spec)
	}

	spec6, err := ParseForwardSpec("local", "[::1]:9090:[::1]:443")
	if err != nil {
		t.Fatal(err)
	}
	if spec6.BindAddr != "::1" || spec6.BindPort != 9090 || spec6.TargetHost != "::1" || spec6.TargetPort != 443 {
		t.Fatalf("unexpected IPv6 local spec: %+v", spec6)
	}

	if _, err := ParseForwardSpec("local", "0.0.0.0:8080:localhost:80"); err == nil {
		t.Fatal("expected non-loopback local bind address to be rejected")
	}
	if _, err := ParseForwardSpec("local", "*:8080:localhost:80"); err == nil {
		t.Fatal("expected wildcard local bind address to be rejected")
	}
	if _, err := ParseForwardSpec("dynamic", "0.0.0.0:1080"); err == nil {
		t.Fatal("expected non-loopback SOCKS5 bind address to be rejected")
	}

	dyn, err := ParseForwardSpec("dynamic", "1080")
	if err != nil {
		t.Fatal(err)
	}
	if dyn.BindAddr != "127.0.0.1" || dyn.BindPort != 1080 || dyn.Kind != "dynamic" {
		t.Fatalf("unexpected dynamic spec: %+v", dyn)
	}

	rem, err := ParseForwardSpec("remote", "*:9000:127.0.0.1:3000")
	if err != nil {
		t.Fatal(err)
	}
	if rem.BindAddr != "0.0.0.0" || rem.BindPort != 9000 || rem.TargetPort != 3000 {
		t.Fatalf("unexpected remote spec: %+v", rem)
	}
}

func TestKnownHostsListAndRemove(t *testing.T) {
	dir := t.TempDir()
	kh := filepath.Join(dir, "known_hosts")

	_, priv1, _ := ed25519.GenerateKey(rand.Reader)
	_, priv2, _ := ed25519.GenerateKey(rand.Reader)
	s1, _ := ssh.NewSignerFromKey(priv1)
	s2, _ := ssh.NewSignerFromKey(priv2)

	if err := AppendKnownHost(kh, "prod.example.com:22", s1.PublicKey()); err != nil {
		t.Fatal(err)
	}
	if err := AppendKnownHost(kh, "staging.example.com:2222", s2.PublicKey()); err != nil {
		t.Fatal(err)
	}

	entries, err := ListKnownHosts(kh)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 known_hosts entries, got %d", len(entries))
	}
	if entries[0].Fingerprint != FingerprintSHA256(s1.PublicKey()) {
		t.Fatalf("unexpected fp[0]: %s", entries[0].Fingerprint)
	}

	// Wrong fingerprint or wrong host identity must fail closed (even when key matches!).
	if err := RemoveKnownHost(kh, entries[0].Line, entries[0].Hosts, entries[0].Marker, "SHA256:wrong"); err == nil {
		t.Fatal("expected mismatch fingerprint removal to fail")
	}
	if err := RemoveKnownHost(kh, entries[0].Line, "other.example.com", entries[0].Marker, entries[0].Fingerprint); err == nil {
		t.Fatal("expected mismatch host identity removal to fail")
	}

	// Matching full identity removes only entry 1.
	if err := RemoveKnownHost(kh, entries[0].Line, entries[0].Hosts, entries[0].Marker, entries[0].Fingerprint); err != nil {
		t.Fatal(err)
	}
	after, err := ListKnownHosts(kh)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != 1 || after[0].Fingerprint != FingerprintSHA256(s2.PublicKey()) {
		t.Fatalf("unexpected entries after remove: %+v", after)
	}
}

type testForwardPayload struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

type testRemoteBindReq struct {
	BindAddr string
	BindPort uint32
}

func startFullFeatureMockSSH(t *testing.T, sftpDir string) (host string, port int, hostKey ssh.PublicKey, closeFn func()) {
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

				var rMu sync.Mutex
				rListeners := make(map[string]net.Listener)
				defer func() {
					rMu.Lock()
					for _, l := range rListeners {
						_ = l.Close()
					}
					rMu.Unlock()
				}()

				go func() {
					for req := range reqs {
						switch req.Type {
						case "tcpip-forward":
							var p testRemoteBindReq
							if err := ssh.Unmarshal(req.Payload, &p); err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							rln, err := net.Listen("tcp", net.JoinHostPort(p.BindAddr, strconv.Itoa(int(p.BindPort))))
							if err != nil {
								_ = req.Reply(false, nil)
								continue
							}
							actual := uint32(rln.Addr().(*net.TCPAddr).Port)
							rMu.Lock()
							rListeners[fmt.Sprintf("%s:%d", p.BindAddr, actual)] = rln
							rMu.Unlock()
							if p.BindPort == 0 {
								_ = req.Reply(true, ssh.Marshal(struct{ Port uint32 }{Port: actual}))
							} else {
								_ = req.Reply(true, nil)
							}
							go func(addr string, pnum uint32, l net.Listener) {
								defer l.Close()
								for {
									rc, err := l.Accept()
									if err != nil {
										return
									}
									oa, opStr, _ := net.SplitHostPort(rc.RemoteAddr().String())
									op, _ := strconv.Atoi(opStr)
									ch, chReqs, err := sc.OpenChannel("forwarded-tcpip", ssh.Marshal(testForwardPayload{
										DestAddr: addr, DestPort: pnum, OriginAddr: oa, OriginPort: uint32(op),
									}))
									if err != nil {
										_ = rc.Close()
										continue
									}
									go ssh.DiscardRequests(chReqs)
									go func() {
										defer ch.Close()
										defer rc.Close()
										var pwg sync.WaitGroup
										pwg.Add(2)
										go func() {
											defer pwg.Done()
											_, _ = io.Copy(ch, rc)
											_ = ch.CloseWrite()
										}()
										go func() {
											defer pwg.Done()
											_, _ = io.Copy(rc, ch)
											if cw, ok := rc.(interface{ CloseWrite() error }); ok {
												_ = cw.CloseWrite()
											}
										}()
										pwg.Wait()
									}()
								}
							}(p.BindAddr, actual, rln)
						case "cancel-tcpip-forward":
							var p testRemoteBindReq
							if ssh.Unmarshal(req.Payload, &p) == nil {
								rMu.Lock()
								if l, ok := rListeners[fmt.Sprintf("%s:%d", p.BindAddr, p.BindPort)]; ok {
									_ = l.Close()
									delete(rListeners, fmt.Sprintf("%s:%d", p.BindAddr, p.BindPort))
								}
								rMu.Unlock()
							}
							_ = req.Reply(true, nil)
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
					case "direct-tcpip":
						var p testForwardPayload
						if err := ssh.Unmarshal(ch.ExtraData(), &p); err != nil {
							_ = ch.Reject(ssh.Prohibited, "bad")
							continue
						}
						dst, err := net.Dial("tcp", net.JoinHostPort(p.DestAddr, strconv.Itoa(int(p.DestPort))))
						if err != nil {
							_ = ch.Reject(ssh.ConnectionFailed, err.Error())
							continue
						}
						channel, requests, err := ch.Accept()
						if err != nil {
							_ = dst.Close()
							continue
						}
						go ssh.DiscardRequests(requests)
						go func() {
							defer channel.Close()
							defer dst.Close()
							var pwg sync.WaitGroup
							pwg.Add(2)
							go func() {
								defer pwg.Done()
								_, _ = io.Copy(channel, dst)
								_ = channel.CloseWrite()
							}()
							go func() {
								defer pwg.Done()
								_, _ = io.Copy(dst, channel)
								if cw, ok := dst.(interface{ CloseWrite() error }); ok {
									_ = cw.CloseWrite()
								}
							}()
							pwg.Wait()
						}()
					default:
						_ = ch.Reject(ssh.UnknownChannelType, "unknown")
					}
				}
			}(c)
		}
	}()

	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	pNum, _ := strconv.Atoi(pStr)
	return h, pNum, signer.PublicKey(), func() {
		_ = ln.Close()
		wg.Wait()
	}
}

func startEchoTCP(t *testing.T, prefix string) (host string, port int, closeFn func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				buf := make([]byte, 256)
				n, _ := conn.Read(buf)
				_, _ = conn.Write([]byte(prefix + string(buf[:n])))
			}(c)
		}
	}()
	h, pStr, _ := net.SplitHostPort(ln.Addr().String())
	pNum, _ := strconv.Atoi(pStr)
	return h, pNum, func() { _ = ln.Close() }
}

func TestSFTPAndTunnelsLocalRemoteDynamic(t *testing.T) {
	sftpDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(sftpDir, "hello.txt"), []byte("hello-sftp"), 0o644); err != nil {
		t.Fatal(err)
	}

	sshHost, sshPort, pub, stopSSH := startFullFeatureMockSSH(t, sftpDir)
	defer stopSSH()

	echoHost, echoPort, stopEcho := startEchoTCP(t, "ECHO:")
	defer stopEcho()

	cl, err := Connect(context.Background(), Options{
		Host:            sshHost,
		Port:            sshPort,
		User:            "dev",
		Password:        "pw",
		HostKeyCallback: ssh.FixedHostKey(pub),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer cl.Close()

	// 1. SFTP multiplexed over the live SSH2 session
	sc, err := cl.OpenSFTP()
	if err != nil {
		t.Fatal(err)
	}
	defer sc.Close()
	wd, err := sc.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	rf, err := sc.Open(filepath.Join(wd, "hello.txt"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(rf)
	_ = rf.Close()
	if err != nil || string(got) != "hello-sftp" {
		t.Fatalf("sftp read mismatch: %q err=%v", string(got), err)
	}

	tm := NewTunnelManager(cl.SSHClient())
	defer tm.CloseAll()

	// 2. Local (-L) tunnel
	localSt, err := tm.Start(TunnelSpec{
		ID:         "loc-1",
		Kind:       "local",
		BindAddr:   "127.0.0.1",
		BindPort:   0,
		TargetHost: echoHost,
		TargetPort: echoPort,
	})
	if err != nil {
		t.Fatal(err)
	}
	c, err := net.DialTimeout("tcp", net.JoinHostPort(localSt.BindAddr, strconv.Itoa(localSt.BindPort)), 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = c.Write([]byte("ping-L"))
	resp, err := io.ReadAll(c)
	_ = c.Close()
	if err != nil || string(resp) != "ECHO:ping-L" {
		t.Fatalf("local tunnel mismatch: %q err=%v", string(resp), err)
	}

	// 3. Dynamic SOCKS5 (-D) tunnel (IPv4 + Domain)
	dynSt, err := tm.Start(TunnelSpec{
		ID:       "dyn-1",
		Kind:     "dynamic",
		BindAddr: "127.0.0.1",
		BindPort: 0,
	})
	if err != nil {
		t.Fatal(err)
	}
	scConn, err := net.DialTimeout("tcp", net.JoinHostPort(dynSt.BindAddr, strconv.Itoa(dynSt.BindPort)), 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = scConn.Write([]byte{0x05, 0x01, 0x00})
	var authRep [2]byte
	if _, err := io.ReadFull(scConn, authRep[:]); err != nil || authRep != [2]byte{0x05, 0x00} {
		t.Fatalf("socks5 auth reply: %v err=%v", authRep, err)
	}
	req := []byte{0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1, 0, 0}
	binary.BigEndian.PutUint16(req[8:10], uint16(echoPort))
	_, _ = scConn.Write(req)
	var connRep [10]byte
	if _, err := io.ReadFull(scConn, connRep[:]); err != nil || connRep[1] != 0x00 {
		t.Fatalf("socks5 connect reply: %v err=%v", connRep, err)
	}
	_, _ = scConn.Write([]byte("ping-D"))
	dResp, err := io.ReadAll(scConn)
	_ = scConn.Close()
	if err != nil || string(dResp) != "ECHO:ping-D" {
		t.Fatalf("socks5 tunnel mismatch: %q err=%v", string(dResp), err)
	}

	// 4. Remote (-R) tunnel
	remSt, err := tm.Start(TunnelSpec{
		ID:         "rem-1",
		Kind:       "remote",
		BindAddr:   "127.0.0.1",
		BindPort:   0,
		TargetHost: echoHost,
		TargetPort: echoPort,
	})
	if err != nil {
		t.Fatal(err)
	}
	rc, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(remSt.BindPort)), 3*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = rc.Write([]byte("ping-R"))
	rResp, err := io.ReadAll(rc)
	_ = rc.Close()
	if err != nil || string(rResp) != "ECHO:ping-R" {
		t.Fatalf("remote tunnel mismatch: %q err=%v", string(rResp), err)
	}

	// Verify TX/RX counters updated and Stop removes tunnel cleanly.
	statuses := tm.List()
	if len(statuses) != 3 {
		t.Fatalf("expected 3 active tunnels, got %d", len(statuses))
	}
	if statuses[0].BytesTX == 0 || statuses[0].BytesRX == 0 {
		t.Fatalf("expected non-zero TX/RX counters on loc-1: %+v", statuses[0])
	}
	if !tm.Stop("loc-1") || len(tm.List()) != 2 {
		t.Fatalf("expected loc-1 stop to leave 2 tunnels")
	}
	if _, err := net.DialTimeout("tcp", net.JoinHostPort(localSt.BindAddr, strconv.Itoa(localSt.BindPort)), 500*time.Millisecond); err == nil {
		t.Fatal("expected stopped local tunnel listener to refuse connections")
	}
	if !strings.HasPrefix(FingerprintSHA256(pub), "SHA256:") {
		t.Fatal("invalid fingerprint prefix")
	}
}
