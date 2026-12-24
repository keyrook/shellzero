// Standalone local mock SSH2 server for online Android Emulator E2E verification.
// Defaults to loopback-only (127.0.0.1:2222, reachable from the Android Emulator
// at 10.0.2.2:2222), accepts user "shellzero" / password "ci-test-password", and supports:
//   - Interactive shell with multilingual UTF-8 banner + echo
//   - Jailed SFTP subsystem confined strictly to a seeded temp workspace
//   - Loopback-only direct-tcpip forwarding (-L / -D) + tcpip-forward (-R)
//   - Built-in loopback HTTP echo endpoint (127.0.0.1:18080 -> "SHELLZERO-TUNNEL-OK")
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type directTCPIPData struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

type tcpipForwardReq struct {
	BindAddr string
	BindPort uint32
}

type forwardedTCPIPData struct {
	DestAddr   string
	DestPort   uint32
	OriginAddr string
	OriginPort uint32
}

func isLoopbackTarget(host string) bool {
	h := strings.TrimPrefix(strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), "]"), "[")
	if h == "" || h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// jailedSFTP confines every SFTP request strictly under root so the mock server
// can never read or write outside its temp fixture directory.
type jailedSFTP struct {
	root string
}

func (j *jailedSFTP) resolve(reqPath string) (string, error) {
	clean := path.Clean("/" + reqPath)
	rel := strings.TrimPrefix(clean, "/")
	full := filepath.Join(j.root, filepath.FromSlash(rel))
	r, err := filepath.Rel(j.root, full)
	if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
		return "", os.ErrPermission
	}
	return full, nil
}

func (j *jailedSFTP) Fileread(r *sftp.Request) (io.ReaderAt, error) {
	p, err := j.resolve(r.Filepath)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

func (j *jailedSFTP) Filewrite(r *sftp.Request) (io.WriterAt, error) {
	p, err := j.resolve(r.Filepath)
	if err != nil {
		return nil, err
	}
	flags := os.O_WRONLY | os.O_CREATE
	if r.Pflags().Trunc {
		flags |= os.O_TRUNC
	}
	if r.Pflags().Excl {
		flags |= os.O_EXCL
	}
	return os.OpenFile(p, flags, 0o644)
}

func (j *jailedSFTP) Filecmd(r *sftp.Request) error {
	p, err := j.resolve(r.Filepath)
	if err != nil {
		return err
	}
	switch r.Method {
	case "Setstat":
		return nil
	case "Rename":
		t, err := j.resolve(r.Target)
		if err != nil {
			return err
		}
		return os.Rename(p, t)
	case "Rmdir":
		if p == j.root {
			return os.ErrPermission
		}
		return os.Remove(p)
	case "Remove":
		if p == j.root {
			return os.ErrPermission
		}
		return os.Remove(p)
	case "Mkdir":
		return os.Mkdir(p, 0o755)
	default:
		return errors.New("unsupported sftp command")
	}
}

type listerAt []os.FileInfo

func (l listerAt) ListAt(ls []os.FileInfo, offset int64) (int, error) {
	if offset >= int64(len(l)) {
		return 0, io.EOF
	}
	n := copy(ls, l[offset:])
	if n < len(ls) {
		return n, io.EOF
	}
	return n, nil
}

func (j *jailedSFTP) Filelist(r *sftp.Request) (sftp.ListerAt, error) {
	p, err := j.resolve(r.Filepath)
	if err != nil {
		return nil, err
	}
	switch r.Method {
	case "List":
		entries, err := os.ReadDir(p)
		if err != nil {
			return nil, err
		}
		out := make([]os.FileInfo, 0, len(entries))
		for _, e := range entries {
			if fi, err := e.Info(); err == nil {
				out = append(out, fi)
			}
		}
		return listerAt(out), nil
	case "Stat", "Lstat":
		fi, err := os.Stat(p)
		if err != nil {
			return nil, err
		}
		return listerAt([]os.FileInfo{fi}), nil
	default:
		return nil, errors.New("unsupported list method")
	}
}

func main() {
	addr := "127.0.0.1:2222"
	if len(os.Args) > 1 {
		addr = os.Args[1]
	}

	sftpRoot, err := os.MkdirTemp("", "shellzero-mock-sftp-*")
	if err != nil {
		log.Fatal(err)
	}
	_ = os.MkdirAll(filepath.Join(sftpRoot, "deploy"), 0o755)
	_ = os.MkdirAll(filepath.Join(sftpRoot, "logs"), 0o755)
	_ = os.WriteFile(filepath.Join(sftpRoot, "README.txt"), []byte("ShellZero SFTP OK · Tiếng Việt · 中文\n"), 0o644)
	_ = os.WriteFile(filepath.Join(sftpRoot, "docker-compose.yml"), []byte("services:\n  api:\n    image: ghcr.io/keyrook/api:0.2.0\n    ports:\n      - \"127.0.0.1:8080:8080\"\n"), 0o644)
	_ = os.WriteFile(filepath.Join(sftpRoot, "nginx.conf"), []byte("server {\n  listen 443 ssl http2;\n  server_name prod-eu-01.internal;\n}\n"), 0o644)
	_ = os.WriteFile(filepath.Join(sftpRoot, "deploy", "release.sh"), []byte("#!/usr/bin/env bash\ndocker compose up -d --wait\n"), 0o755)
	_ = os.WriteFile(filepath.Join(sftpRoot, "logs", "app.log"), []byte("2026-01-01 INFO server ready\n"), 0o644)
	log.Printf("mock-ssh jailed sftp root: %s", sftpRoot)

	// Built-in loopback HTTP echo server for end-to-end tunnel verification (-L / -D).
	go func() {
		mux := http.NewServeMux()
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("SHELLZERO-TUNNEL-OK\n"))
		})
		if err := http.ListenAndServe("127.0.0.1:18080", mux); err != nil {
			log.Printf("mock http target warning: %v", err)
		}
	}()

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		log.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		log.Fatal(err)
	}
	cfg := &ssh.ServerConfig{
		PasswordCallback: func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if c.User() == "shellzero" && string(pass) == "ci-test-password" {
				return &ssh.Permissions{}, nil
			}
			return nil, fmt.Errorf("unauthorized")
		},
	}
	cfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("mock-ssh listening on %s", ln.Addr().String())
	for {
		conn, err := ln.Accept()
		if err != nil {
			log.Printf("accept: %v", err)
			continue
		}
		go handleConn(conn, cfg, sftpRoot)
	}
}

func handleConn(c net.Conn, cfg *ssh.ServerConfig, sftpRoot string) {
	defer c.Close()
	sc, chans, reqs, err := ssh.NewServerConn(c, cfg)
	if err != nil {
		return
	}
	defer sc.Close()

	var (
		fwdMu   sync.Mutex
		fwdList = make(map[string]net.Listener)
	)
	defer func() {
		fwdMu.Lock()
		for _, l := range fwdList {
			_ = l.Close()
		}
		fwdMu.Unlock()
	}()

	go handleGlobalRequests(sc, reqs, &fwdMu, fwdList)

	for ch := range chans {
		switch ch.ChannelType() {
		case "session":
			channel, requests, err := ch.Accept()
			if err != nil {
				return
			}
			go handleSessionChannel(channel, requests, sftpRoot)

		case "direct-tcpip":
			var d directTCPIPData
			if err := ssh.Unmarshal(ch.ExtraData(), &d); err != nil {
				_ = ch.Reject(ssh.Prohibited, "bad direct-tcpip payload")
				continue
			}
			if !isLoopbackTarget(d.DestAddr) {
				_ = ch.Reject(ssh.Prohibited, "mock-ssh only permits loopback forwarding")
				continue
			}
			target := net.JoinHostPort(d.DestAddr, strconv.Itoa(int(d.DestPort)))
			remote, err := net.Dial("tcp", target)
			if err != nil {
				_ = ch.Reject(ssh.ConnectionFailed, err.Error())
				continue
			}
			channel, requests, err := ch.Accept()
			if err != nil {
				_ = remote.Close()
				continue
			}
			go ssh.DiscardRequests(requests)
			go proxyBidirectional(channel, remote)

		default:
			_ = ch.Reject(ssh.UnknownChannelType, "unknown")
		}
	}
}

func handleGlobalRequests(sc *ssh.ServerConn, reqs <-chan *ssh.Request, mu *sync.Mutex, listeners map[string]net.Listener) {
	for req := range reqs {
		switch req.Type {
		case "keepalive@openssh.com":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "tcpip-forward":
			var p tcpipForwardReq
			if err := ssh.Unmarshal(req.Payload, &p); err != nil {
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
				continue
			}
			bindAddr := p.BindAddr
			if bindAddr == "" {
				bindAddr = "127.0.0.1"
			}
			if !isLoopbackTarget(bindAddr) {
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
				continue
			}
			ln, err := net.Listen("tcp", net.JoinHostPort(bindAddr, strconv.Itoa(int(p.BindPort))))
			if err != nil {
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
				continue
			}
			actualPort := uint32(ln.Addr().(*net.TCPAddr).Port)
			key := fmt.Sprintf("%s:%d", p.BindAddr, actualPort)
			mu.Lock()
			listeners[key] = ln
			mu.Unlock()
			if req.WantReply {
				if p.BindPort == 0 {
					_ = req.Reply(true, ssh.Marshal(struct{ Port uint32 }{Port: actualPort}))
				} else {
					_ = req.Reply(true, nil)
				}
			}
			go func(listenAddr string, port uint32, l net.Listener) {
				defer l.Close()
				for {
					conn, err := l.Accept()
					if err != nil {
						return
					}
					origAddr, origPortStr, _ := net.SplitHostPort(conn.RemoteAddr().String())
					origPort, _ := strconv.Atoi(origPortStr)
					payload := ssh.Marshal(forwardedTCPIPData{
						DestAddr:   listenAddr,
						DestPort:   port,
						OriginAddr: origAddr,
						OriginPort: uint32(origPort),
					})
					ch, reqs, err := sc.OpenChannel("forwarded-tcpip", payload)
					if err != nil {
						_ = conn.Close()
						continue
					}
					go ssh.DiscardRequests(reqs)
					go proxyBidirectional(ch, conn)
				}
			}(p.BindAddr, actualPort, ln)
		case "cancel-tcpip-forward":
			var p tcpipForwardReq
			if err := ssh.Unmarshal(req.Payload, &p); err == nil {
				key := fmt.Sprintf("%s:%d", p.BindAddr, p.BindPort)
				mu.Lock()
				if l, ok := listeners[key]; ok {
					_ = l.Close()
					delete(listeners, key)
				}
				mu.Unlock()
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
}

func handleSessionChannel(channel ssh.Channel, requests <-chan *ssh.Request, sftpRoot string) {
	defer channel.Close()
	for req := range requests {
		switch req.Type {
		case "pty-req", "env", "window-change":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "subsystem":
			if len(req.Payload) >= 4 && string(req.Payload[4:]) == "sftp" {
				if req.WantReply {
					_ = req.Reply(true, nil)
				}
				jail := &jailedSFTP{root: sftpRoot}
				srv := sftp.NewRequestServer(channel, sftp.Handlers{
					FileGet:  jail,
					FilePut:  jail,
					FileCmd:  jail,
					FileList: jail,
				})
				_ = srv.Serve()
				return
			}
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		case "shell":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			_, _ = channel.Write([]byte("SSH-OK Tiếng Việt 中文 🇻🇳\r\n$ "))
			buf := make([]byte, 1024)
			for {
				n, rerr := channel.Read(buf)
				if n > 0 {
					_, _ = channel.Write(buf[:n])
				}
				if rerr != nil {
					return
				}
			}
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

func proxyBidirectional(a io.ReadWriteCloser, b io.ReadWriteCloser) {
	defer a.Close()
	defer b.Close()
	type closeWriter interface {
		CloseWrite() error
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(a, b)
		if cw, ok := a.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(b, a)
		if cw, ok := b.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()
	wg.Wait()
}
