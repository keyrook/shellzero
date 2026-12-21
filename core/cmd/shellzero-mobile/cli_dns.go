package main

import (
	"bufio"
	"context"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxPbcopyBytes = 128 * 1024 // Safely under Android's shared Binder transaction limit.
)

// callLocalIPC sends an authenticated same-UID request to Android's CoreEngine
// LocalServerSocket (`SHELLZERO_IPC_SOCK` + `SHELLZERO_IPC_TOKEN`).
// Protocol (single line): "<token> <session_id> <action> <payload>\n"
// Response: "OK\n" (followed by optional lines) or "ERR <message>\n".
func callLocalIPC(ctx context.Context, action, payload string) ([]string, error) {
	sockName := strings.TrimSpace(os.Getenv("SHELLZERO_IPC_SOCK"))
	token := strings.TrimSpace(os.Getenv("SHELLZERO_IPC_TOKEN"))
	sessionID := strings.TrimSpace(os.Getenv("SHELLZERO_SESSION_ID"))
	if sockName == "" || token == "" {
		return nil, errors.New("local IPC bridge unavailable")
	}
	if strings.ContainsAny(action, " \r\n\x00") || strings.ContainsAny(payload, "\r\n\x00") {
		return nil, errors.New("invalid IPC request")
	}
	if sessionID == "" {
		sessionID = "-"
	}

	addr := sockName
	if !strings.HasPrefix(addr, "/") && !strings.HasPrefix(addr, "@") && !strings.HasPrefix(addr, "\x00") {
		addr = "@" + addr
	}
	d := net.Dialer{Timeout: 5 * time.Second}
	conn, err := d.DialContext(ctx, "unix", addr)
	if err != nil {
		return nil, fmt.Errorf("local IPC bridge unavailable: %w", err)
	}
	defer conn.Close()

	deadline := time.Now().Add(8 * time.Second)
	if dl, ok := ctx.Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}
	_ = conn.SetDeadline(deadline)

	reqLine := fmt.Sprintf("%s %s %s %s\n", token, sessionID, action, payload)
	if _, err := io.WriteString(conn, reqLine); err != nil {
		return nil, err
	}
	if uc, ok := conn.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}

	var lines []string
	sc := bufio.NewScanner(conn)
	sc.Buffer(make([]byte, 4096), 64*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "ERR ") {
			return nil, errors.New(strings.TrimPrefix(line, "ERR "))
		}
		if line == "OK" && len(lines) == 0 {
			continue
		}
		lines = append(lines, line)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return lines, nil
}

// resolveHostIPs resolves host using Android's native system DNS via our
// authenticated same-UID IPC socket when SHELLZERO_IPC_SOCK is set (since
// CGO_ENABLED=0 Linux binaries on Android lack /etc/resolv.conf), falling back
// to Go's standard resolver on macOS/Linux.
func resolveHostIPs(ctx context.Context, host string) ([]string, error) {
	h := strings.TrimSpace(host)
	h = strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	if h == "" {
		return nil, errors.New("empty hostname")
	}
	if addr, err := netip.ParseAddr(h); err == nil {
		return []string{addr.String()}, nil
	}
	if strings.TrimSpace(os.Getenv("SHELLZERO_IPC_SOCK")) != "" {
		lines, err := callLocalIPC(ctx, "DNS", h)
		if err != nil {
			return nil, err
		}
		ips := make([]string, 0, len(lines))
		seen := make(map[string]struct{}, len(lines))
		for _, line := range lines {
			if addr, err := netip.ParseAddr(line); err == nil {
				s := addr.String()
				if _, ok := seen[s]; !ok {
					seen[s] = struct{}{}
					ips = append(ips, s)
				}
			}
		}
		if len(ips) == 0 {
			return nil, fmt.Errorf("no addresses found for %s", h)
		}
		return ips, nil
	}

	addrs, err := net.DefaultResolver.LookupIPAddr(ctx, h)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(addrs))
	seen := make(map[string]struct{}, len(addrs))
	for _, a := range addrs {
		s := a.String()
		if _, ok := seen[s]; !ok {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no addresses found for %s", h)
	}
	return out, nil
}

// dialContextWithSystemDNS dials host:port using resolveHostIPs with Happy-Eyeballs
// style staggered fallback so an unreachable IPv6 address never starves a reachable IPv4.
func dialContextWithSystemDNS(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	ips, err := resolveHostIPs(ctx, host)
	if err != nil {
		return nil, err
	}
	// Interleave IPv4 and IPv6 so dual-stack hosts probe both families quickly.
	var v4, v6 []string
	for _, ipStr := range ips {
		if addr, err := netip.ParseAddr(ipStr); err == nil && addr.Is4() {
			v4 = append(v4, ipStr)
		} else {
			v6 = append(v6, ipStr)
		}
	}
	ordered := make([]string, 0, len(ips))
	for i := 0; i < len(v4) || i < len(v6); i++ {
		if i < len(v4) {
			ordered = append(ordered, v4[i])
		}
		if i < len(v6) {
			ordered = append(ordered, v6[i])
		}
	}

	if len(ordered) == 1 {
		d := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
		return d.DialContext(ctx, network, net.JoinHostPort(ordered[0], port))
	}

	// Race candidates with a 250ms stagger (RFC 8305 Happy Eyeballs).
	dialCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	type dialRes struct {
		conn net.Conn
		err  error
	}
	resCh := make(chan dialRes, len(ordered))
	go func() {
		var wg sync.WaitGroup
		for i, ip := range ordered {
			if i > 0 {
				t := time.NewTimer(250 * time.Millisecond)
				select {
				case <-dialCtx.Done():
					t.Stop()
					wg.Wait()
					close(resCh)
					return
				case <-t.C:
				}
			}
			wg.Add(1)
			go func(targetIP string) {
				defer wg.Done()
				d := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
				c, e := d.DialContext(dialCtx, network, net.JoinHostPort(targetIP, port))
				select {
				case resCh <- dialRes{conn: c, err: e}:
				case <-dialCtx.Done():
					if c != nil {
						_ = c.Close()
					}
				}
			}(ip)
		}
		wg.Wait()
		close(resCh)
	}()

	var lastErr error
	for res := range resCh {
		if res.err == nil && res.conn != nil {
			cancel()
			return res.conn, nil
		}
		if res.err != nil {
			lastErr = res.err
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("dial %s: no reachable address", address)
	}
	return nil, lastErr
}

// loadSystemAndAndroidRootCAs returns a verified x509.CertPool containing the
// host OS roots PLUS Android's official read-only system CA directories
// (/apex/com.android.conscrypt/cacerts on Android 14+, /system/etc/security/cacerts
// on Android 8-13), which Go's GOOS=linux stdlib does not inspect automatically.
var (
	rootCAsOnce sync.Once
	rootCAsPool *x509.CertPool
)

func loadSystemAndAndroidRootCAs() *x509.CertPool {
	rootCAsOnce.Do(func() {
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		androidCertDirs := []string{
			"/apex/com.android.conscrypt/cacerts",
			"/system/etc/security/cacerts",
		}
		loadedAndroid := false
		for _, dir := range androidCertDirs {
			entries, err := os.ReadDir(dir)
			if err != nil || len(entries) == 0 {
				continue
			}
			for _, e := range entries {
				if e.IsDir() {
					continue
				}
				data, err := os.ReadFile(filepath.Join(dir, e.Name()))
				if err != nil || len(data) == 0 {
					continue
				}
				if pool.AppendCertsFromPEM(data) {
					loadedAndroid = true
					continue
				}
				if cert, err := x509.ParseCertificate(data); err == nil {
					pool.AddCert(cert)
					loadedAndroid = true
				}
			}
			if loadedAndroid {
				// Prefer the active APEX Conscrypt trust store on Android 14+ without double-loading.
				break
			}
		}
		rootCAsPool = pool
	})
	return rootCAsPool
}

// encodeIPCBase64 encodes payload cleanly for single-line IPC transmission.
func encodeIPCBase64(b []byte) string {
	return base64.RawURLEncoding.EncodeToString(b)
}
