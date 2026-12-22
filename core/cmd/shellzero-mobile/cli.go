package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/keyrook/shellzero/core/pkg/sshclient"
)

type sshCLIRequest struct {
	Target    string                 `json:"target,omitempty"`
	User      string                 `json:"user,omitempty"`
	Host      string                 `json:"host,omitempty"`
	Port      int                    `json:"port,omitempty"`
	ProxyJump string                 `json:"proxy_jump,omitempty"`
	KeyName   string                 `json:"key_name,omitempty"`
	Forwards  []sshclient.TunnelSpec `json:"forwards,omitempty"`
	ListOnly  bool                   `json:"list_only,omitempty"`
	OpenUI    bool                   `json:"open_ui,omitempty"`
}

type savedHostSummary struct {
	Label     string `json:"label"`
	User      string `json:"user"`
	Host      string `json:"host"`
	Port      int    `json:"port"`
	ProxyJump string `json:"proxy_jump,omitempty"`
	KeyName   string `json:"key_name,omitempty"`
}

// maybeRunCLI handles multi-call CLI invocations (`libshellzero_core.so --cli <cmd> ...`)
// spawned by local shell functions so Android users get a genuine macOS/Ubuntu developer
// CLI toolbox (ssh, ssh-keygen, curl, jq, dig, nslookup, nc, tcping, tree, base64,
// sha256sum, shasum, md5sum, uuidgen, pbcopy, open, hosts, tools) with zero W^X violations.
func maybeRunCLI(args []string) (bool, int) {
	if len(args) < 2 || args[1] != "--cli" {
		return false, 0
	}
	if len(args) < 3 {
		printToolsHelp(os.Stdout)
		return true, 0
	}
	cmd := args[2]
	rest := args[3:]
	switch cmd {
	case "ssh":
		return true, runCLISSH(rest, os.Stdout, os.Stderr)
	case "hosts":
		return true, runCLIHosts(os.Stdout, os.Stderr)
	case "ssh-keygen":
		return true, runCLISSHKeygen(rest, os.Stdout, os.Stderr)
	case "curl":
		return true, runCLICurl(rest, os.Stdin, os.Stdout, os.Stderr)
	case "jq":
		return true, runCLIJQ(rest, os.Stdin, os.Stdout, os.Stderr)
	case "dig":
		return true, runCLIDig(rest, os.Stdout, os.Stderr)
	case "nslookup":
		return true, runCLINslookup(rest, os.Stdout, os.Stderr)
	case "nc":
		return true, runCLINC(rest, os.Stdin, os.Stdout, os.Stderr)
	case "tcping":
		return true, runCLITCPing(rest, os.Stdout, os.Stderr)
	case "tree":
		return true, runCLITree(rest, os.Stdout, os.Stderr)
	case "base64":
		return true, runCLIBase64(rest, os.Stdin, os.Stdout, os.Stderr)
	case "sha256sum":
		return true, runCLIChecksum("sha256", rest, os.Stdin, os.Stdout, os.Stderr)
	case "shasum":
		return true, runCLIShasum(rest, os.Stdin, os.Stdout, os.Stderr)
	case "md5sum":
		return true, runCLIChecksum("md5", rest, os.Stdin, os.Stdout, os.Stderr)
	case "uuidgen":
		return true, runCLIUUIDGen(rest, os.Stdout)
	case "pbcopy":
		return true, runCLIPbcopy(os.Stdin, os.Stdout, os.Stderr)
	case "open":
		return true, runCLIOpen(rest, os.Stdout, os.Stderr)
	case "tools", "help":
		printToolsHelp(os.Stdout)
		return true, 0
	default:
		fmt.Fprintf(os.Stderr, "shellzero: unknown built-in tool: %s (run 'tools' to list)\n", cmd)
		return true, 127
	}
}

func isStdoutTTY(w io.Writer) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	fi, err := f.Stat()
	if err != nil {
		return false
	}
	return (fi.Mode() & os.ModeCharDevice) != 0
}

func printToolsHelp(w io.Writer) {
	fmt.Fprint(w, strings.Join([]string{
		"ShellZero built-in CLI tools (macOS / Ubuntu style):",
		"  ssh         Connect via native SSH2 (ssh user@host, ssh -p 2222 -J bastion -L 8080:localhost:80 host)",
		"  hosts       List saved SSH hosts and keys (or: ssh --list / ssh --ui)",
		"  ssh-keygen  Generate Ed25519 keys (-t ed25519 -C comment -f path) or inspect (-lf file)",
		"  curl        HTTP/HTTPS client (-X -H -d --json -I -i -L -s -S -v -o -u -k -m -f -w)",
		"  jq          JSON pretty-printer & query filter (.key, .arr[0], .[], keys, length, -r, -c)",
		"  dig         DNS lookup via system resolver (dig [+short] [-t A|AAAA] example.com)",
		"  nslookup    Host IP lookup (nslookup example.com)",
		"  nc          TCP connectivity check & raw stream (nc -zv host port / nc host port)",
		"  tcping      TCP latency probe with min/avg/max stats (tcping [-c 4] host [port])",
		"  tree        Unicode directory tree (tree [-a] [-d] [-L depth] [dir])",
		"  base64      Encode / decode Base64 (base64 [-d] [-w cols] [file])",
		"  sha256sum   SHA-256 checksums (also: shasum -a 1|256|512, md5sum)",
		"  uuidgen     Generate RFC 4122 v4 UUID",
		"  pbcopy      Copy piped stdin to device clipboard (e.g. cat id_ed25519.pub | pbcopy)",
		"  open        Open an http:// or https:// URL in browser",
		"",
		"Custom shell setup: create ~/.shellzerorc.local for persistent aliases, exports & functions.",
	}, "\n")+"\n")
}

// --- ssh & hosts ---

func parseSSHCommandArgs(args []string) (sshCLIRequest, bool, error) {
	var req sshCLIRequest
	if len(args) == 0 {
		return req, true, nil
	}

	var positional []string
	expectVal := func(flag string, idx int) (string, int, error) {
		if idx+1 >= len(args) {
			return "", idx, fmt.Errorf("option requires an argument -- %s", flag)
		}
		return args[idx+1], idx + 1, nil
	}

	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		switch {
		case a == "-h" || a == "--help":
			return req, true, nil
		case a == "--list" || a == "--hosts":
			req.ListOnly = true
			return req, false, nil
		case a == "--ui":
			req.OpenUI = true
			return req, false, nil
		case a == "-p":
			v, ni, err := expectVal("p", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			port, err := parsePortStrict(v)
			if err != nil {
				return req, false, err
			}
			req.Port = port
		case strings.HasPrefix(a, "-p") && len(a) > 2:
			port, err := parsePortStrict(a[2:])
			if err != nil {
				return req, false, err
			}
			req.Port = port
		case a == "-l":
			v, ni, err := expectVal("l", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			req.User = strings.TrimSpace(v)
		case strings.HasPrefix(a, "-l") && len(a) > 2:
			req.User = strings.TrimSpace(a[2:])
		case a == "-J":
			v, ni, err := expectVal("J", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			req.ProxyJump = strings.TrimSpace(v)
		case strings.HasPrefix(a, "-J") && len(a) > 2:
			req.ProxyJump = strings.TrimSpace(a[2:])
		case a == "-i":
			v, ni, err := expectVal("i", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			req.KeyName = strings.TrimSpace(v)
		case strings.HasPrefix(a, "-i") && len(a) > 2:
			req.KeyName = strings.TrimSpace(a[2:])
		case a == "-L":
			v, ni, err := expectVal("L", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			spec, err := sshclient.ParseForwardSpec("local", v)
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case strings.HasPrefix(a, "-L") && len(a) > 2:
			spec, err := sshclient.ParseForwardSpec("local", a[2:])
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case a == "-R":
			v, ni, err := expectVal("R", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			spec, err := sshclient.ParseForwardSpec("remote", v)
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case strings.HasPrefix(a, "-R") && len(a) > 2:
			spec, err := sshclient.ParseForwardSpec("remote", a[2:])
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case a == "-D":
			v, ni, err := expectVal("D", i)
			if err != nil {
				return req, false, err
			}
			i = ni
			spec, err := sshclient.ParseForwardSpec("dynamic", v)
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case strings.HasPrefix(a, "-D") && len(a) > 2:
			spec, err := sshclient.ParseForwardSpec("dynamic", a[2:])
			if err != nil {
				return req, false, err
			}
			req.Forwards = append(req.Forwards, spec)
		case strings.HasPrefix(a, "-"):
			return req, false, fmt.Errorf("unsupported option: %s (supported: -p, -l, -J, -i, -L, -R, -D, --list, --ui, --help)", a)
		default:
			positional = append(positional, a)
		}
	}

	if len(positional) == 0 {
		return req, false, errors.New("missing destination host (try 'ssh user@host' or 'ssh --list')")
	}
	if len(positional) > 1 {
		return req, false, fmt.Errorf("remote command execution (%q) is not supported; connect interactively with 'ssh [options] [user@]host'", strings.Join(positional[1:], " "))
	}

	rawTarget := strings.TrimSpace(positional[0])
	req.Target = rawTarget
	parseSSHDestination(rawTarget, &req)
	if req.Host == "" {
		return req, false, errors.New("invalid SSH destination")
	}
	return req, false, nil
}

func parsePortStrict(raw string) (int, error) {
	p, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || p < 1 || p > 65535 {
		return 0, fmt.Errorf("bad port '%s' (must be 1..65535)", raw)
	}
	return p, nil
}

func parseSSHDestination(raw string, req *sshCLIRequest) {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(strings.ToLower(s), "ssh://") {
		if u, err := url.Parse(s); err == nil && u.Hostname() != "" {
			if u.User != nil && u.User.Username() != "" && req.User == "" {
				req.User = u.User.Username()
			}
			req.Host = u.Hostname()
			if pStr := u.Port(); pStr != "" && req.Port == 0 {
				if p, err := parsePortStrict(pStr); err == nil {
					req.Port = p
				}
			}
			return
		}
	}
	if at := strings.LastIndexByte(s, '@'); at > 0 && at < len(s)-1 {
		if req.User == "" {
			req.User = strings.TrimSpace(s[:at])
		}
		s = strings.TrimSpace(s[at+1:])
	}
	if strings.HasPrefix(s, "[") {
		if closeIdx := strings.IndexByte(s, ']'); closeIdx > 1 {
			req.Host = s[1:closeIdx]
			rem := s[closeIdx+1:]
			if strings.HasPrefix(rem, ":") && req.Port == 0 {
				if p, err := parsePortStrict(rem[1:]); err == nil {
					req.Port = p
				}
			}
			return
		}
	}
	if strings.Count(s, ":") == 1 {
		if h, pStr, err := net.SplitHostPort(s); err == nil && h != "" {
			if p, err := parsePortStrict(pStr); err == nil {
				req.Host = h
				if req.Port == 0 {
					req.Port = p
				}
				return
			}
		}
	}
	req.Host = s
}

func runCLISSH(args []string, stdout, stderr io.Writer) int {
	req, showHelp, err := parseSSHCommandArgs(args)
	if showHelp {
		fmt.Fprint(stdout, strings.Join([]string{
			"usage: ssh [-p port] [-l user] [-J jump_host] [-i saved_key_name]",
			"           [-L [bind:]port:host:hostport] [-R [bind:]port:host:hostport]",
			"           [-D [bind:]port] [user@]host",
			"       ssh <saved_host_alias>",
			"       ssh --list          List saved SSH hosts",
			"       ssh --ui            Open SSH Hosts dialog",
		}, "\n")+"\n")
		return 0
	}
	if err != nil {
		fmt.Fprintf(stderr, "ssh: %v\n", err)
		return 2
	}
	if req.ListOnly {
		return runCLIHosts(stdout, stderr)
	}
	payload, err := json.Marshal(req)
	if err != nil {
		fmt.Fprintf(stderr, "ssh: %v\n", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := callLocalIPC(ctx, "SSH", encodeIPCBase64(payload)); err != nil {
		fmt.Fprintf(stderr, "ssh: %v\n", err)
		return 1
	}
	if req.OpenUI {
		fmt.Fprintln(stdout, "Opening ShellZero SSH Hosts...")
	} else {
		dest := req.Host
		if req.User != "" {
			dest = req.User + "@" + req.Host
		}
		if req.Port > 0 && req.Port != 22 {
			dest += ":" + strconv.Itoa(req.Port)
		}
		fmt.Fprintf(stdout, "Opening ShellZero SSH2 session for %s...\n", dest)
	}
	return 0
}

func runCLIHosts(stdout, stderr io.Writer) int {
	home := os.Getenv("HOME")
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	path := filepath.Join(home, ".ssh", "shellzero_hosts.json")
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			fmt.Fprintln(stdout, "No saved SSH hosts yet. Run 'ssh user@host' or 'ssh --ui' to connect and pin one.")
			return 0
		}
		fmt.Fprintf(stderr, "hosts: %v\n", err)
		return 1
	}
	var hosts []savedHostSummary
	if err := json.Unmarshal(data, &hosts); err != nil {
		fmt.Fprintf(stderr, "hosts: invalid host index: %v\n", err)
		return 1
	}
	if len(hosts) == 0 {
		fmt.Fprintln(stdout, "No saved SSH hosts yet. Run 'ssh user@host' or 'ssh --ui' to connect and pin one.")
		return 0
	}
	fmt.Fprintf(stdout, "%-18s %-28s %-6s %-14s %s\n", "ALIAS", "TARGET", "PORT", "KEY", "JUMP")
	for _, h := range hosts {
		alias := h.Label
		if alias == "" {
			alias = h.Host
		}
		target := h.Host
		if h.User != "" {
			target = h.User + "@" + h.Host
		}
		port := h.Port
		if port == 0 {
			port = 22
		}
		auth := h.KeyName
		if auth == "" {
			auth = "password"
		}
		jump := h.ProxyJump
		if jump == "" {
			jump = "-"
		}
		fmt.Fprintf(stdout, "%-18s %-28s %-6d %-14s %s\n", alias, target, port, auth, jump)
	}
	return 0
}

// --- ssh-keygen ---

func writeFileAtomicMode(path string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".sz-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func writeFileExclusiveMode(path string, data []byte, mode os.FileMode) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return err
	}
	if err := f.Chmod(mode); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(path)
		return err
	}
	return f.Close()
}

func runCLISSHKeygen(args []string, stdout, stderr io.Writer) int {
	keyType := "ed25519"
	comment := "shellzero@android"
	outFile := ""
	inspectFile := ""
	listFingerprint := false
	force := false

	for i := 0; i < len(args); i++ {
		a := args[i]
		switch a {
		case "-h", "--help":
			fmt.Fprintln(stdout, "usage: ssh-keygen [-t ed25519] [-C comment] [-f output_keyfile] [--force]")
			fmt.Fprintln(stdout, "       ssh-keygen -lf <keyfile>")
			return 0
		case "-t":
			if i+1 < len(args) {
				i++
				keyType = strings.ToLower(strings.TrimSpace(args[i]))
			}
		case "-C":
			if i+1 < len(args) {
				i++
				comment = args[i]
			}
		case "-f":
			if i+1 < len(args) {
				i++
				outFile = args[i]
			}
		case "-l":
			listFingerprint = true
		case "-lf":
			listFingerprint = true
			if i+1 < len(args) {
				i++
				inspectFile = args[i]
			}
		case "-N":
			if i+1 < len(args) {
				i++
				if args[i] != "" {
					fmt.Fprintln(stderr, "ssh-keygen: passphrase-protected CLI key creation is not yet supported; use Keys Manager or -N \"\"")
					return 2
				}
			}
		case "--force":
			force = true
		default:
			if strings.HasPrefix(a, "-") {
				fmt.Fprintf(stderr, "ssh-keygen: unsupported option: %s\n", a)
				return 2
			}
		}
	}

	if listFingerprint {
		target := inspectFile
		if target == "" {
			target = outFile
		}
		if target == "" {
			fmt.Fprintln(stderr, "ssh-keygen: missing key file path (-lf <file>)")
			return 2
		}
		raw, err := os.ReadFile(target)
		if err != nil {
			fmt.Fprintf(stderr, "ssh-keygen: %v\n", err)
			return 1
		}
		if pub, cmt, _, _, err := ssh.ParseAuthorizedKey(raw); err == nil {
			if cmt == "" {
				cmt = target
			}
			fmt.Fprintf(stdout, "%s %s (%s)\n", ssh.FingerprintSHA256(pub), cmt, pub.Type())
			return 0
		}
		info, err := sshclient.InspectPrivateKey(raw, nil)
		if err != nil {
			fmt.Fprintf(stderr, "ssh-keygen: %v\n", err)
			return 1
		}
		fmt.Fprintf(stdout, "%s %s (%s)\n", info.Fingerprint, target, info.KeyType)
		return 0
	}

	if keyType != "ed25519" {
		fmt.Fprintf(stderr, "ssh-keygen: unsupported key type '%s' (supported: ed25519)\n", keyType)
		return 2
	}
	if outFile == "" {
		home := os.Getenv("HOME")
		if home == "" {
			home, _ = os.UserHomeDir()
		}
		outFile = filepath.Join(home, ".ssh", "id_ed25519")
	}
	pubPath := outFile + ".pub"
	if err := os.MkdirAll(filepath.Dir(outFile), 0o700); err != nil {
		fmt.Fprintf(stderr, "ssh-keygen: %v\n", err)
		return 1
	}
	k, err := sshclient.GenerateEd25519Key(comment)
	if err != nil {
		fmt.Fprintf(stderr, "ssh-keygen: %v\n", err)
		return 1
	}
	privBytes := []byte(k.PrivatePEM)
	pubBytes := []byte(strings.TrimSpace(k.PublicKey) + "\n")
	if force {
		if err := writeFileAtomicMode(outFile, privBytes, 0o600); err != nil {
			fmt.Fprintf(stderr, "ssh-keygen: write private key: %v\n", err)
			return 1
		}
		if err := writeFileAtomicMode(pubPath, pubBytes, 0o644); err != nil {
			fmt.Fprintf(stderr, "ssh-keygen: write public key: %v\n", err)
			return 1
		}
	} else {
		if err := writeFileExclusiveMode(outFile, privBytes, 0o600); err != nil {
			if errors.Is(err, os.ErrExist) {
				fmt.Fprintf(stderr, "ssh-keygen: %s already exists (pass -f <new_path> or --force)\n", outFile)
				return 1
			}
			fmt.Fprintf(stderr, "ssh-keygen: write private key: %v\n", err)
			return 1
		}
		if err := writeFileExclusiveMode(pubPath, pubBytes, 0o644); err != nil {
			_ = os.Remove(outFile)
			if errors.Is(err, os.ErrExist) {
				fmt.Fprintf(stderr, "ssh-keygen: %s already exists (pass -f <new_path> or --force)\n", pubPath)
				return 1
			}
			fmt.Fprintf(stderr, "ssh-keygen: write public key: %v\n", err)
			return 1
		}
	}
	fmt.Fprintf(stdout, "Generating public/private ed25519 key pair.\n")
	fmt.Fprintf(stdout, "Your identification has been saved in %s\n", outFile)
	fmt.Fprintf(stdout, "Your public key has been saved in %s\n", pubPath)
	fmt.Fprintf(stdout, "The key fingerprint is:\n%s %s\n", k.Fingerprint, comment)
	return 0
}

// --- curl ---

func sameOrigin(a, b *url.URL) bool {
	if !strings.EqualFold(a.Scheme, b.Scheme) {
		return false
	}
	if !strings.EqualFold(a.Hostname(), b.Hostname()) {
		return false
	}
	effPort := func(u *url.URL) string {
		if p := u.Port(); p != "" {
			return p
		}
		if strings.EqualFold(u.Scheme, "https") {
			return "443"
		}
		return "80"
	}
	return effPort(a) == effPort(b)
}

func runCLICurl(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	method := ""
	var headers [][2]string
	var dataParts []string
	headOnly := false
	includeHeaders := false
	followRedirects := false
	silent := false
	showError := false
	verbose := false
	failOnError := false
	insecureTLS := false
	outFile := ""
	basicAuth := ""
	userAgent := "curl/8.0 (ShellZero)"
	maxTimeSec := 30.0
	writeOut := ""
	var targetURL string

	takeVal := func(flag string, idx int) (string, int, error) {
		if idx+1 >= len(args) {
			return "", idx, fmt.Errorf("option %s requires parameter", flag)
		}
		return args[idx+1], idx + 1, nil
	}

	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			if i+1 < len(args) {
				targetURL = args[i+1]
			}
			break
		}
		switch {
		case a == "-h" || a == "--help":
			fmt.Fprintln(stdout, "usage: curl [options] <url>")
			fmt.Fprintln(stdout, "options: -X method, -H 'K: V', -d data, --json data, -I, -i, -L, -s, -S, -v, -f, -k, -o file, -u user:pass, -A ua, -m sec, -w fmt")
			return 0
		case a == "--version" || a == "-V":
			fmt.Fprintf(stdout, "curl 8.0-shellzero (%s)\n", coreVersion)
			return 0
		case a == "-X" || a == "--request":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			method = strings.ToUpper(strings.TrimSpace(v))
		case a == "-H" || a == "--header":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			if colon := strings.IndexByte(v, ':'); colon > 0 {
				headers = append(headers, [2]string{strings.TrimSpace(v[:colon]), strings.TrimSpace(v[colon+1:])})
			}
		case a == "-d" || a == "--data" || a == "--data-raw" || a == "--data-binary":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			if a != "--data-raw" && strings.HasPrefix(v, "@") {
				src := v[1:]
				var b []byte
				if src == "-" {
					b, err = io.ReadAll(stdin)
				} else {
					b, err = os.ReadFile(src)
				}
				if err != nil {
					fmt.Fprintf(stderr, "curl: read data %s: %v\n", src, err)
					return 26
				}
				v = string(b)
			}
			dataParts = append(dataParts, v)
		case a == "--json":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			dataParts = append(dataParts, v)
			headers = append(headers, [2]string{"Content-Type", "application/json"}, [2]string{"Accept", "application/json"})
		case a == "-o" || a == "--output":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			outFile = v
		case a == "-u" || a == "--user":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			basicAuth = v
		case a == "-A" || a == "--user-agent":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			userAgent = v
		case a == "-m" || a == "--max-time" || a == "--connect-timeout":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			if sec, err := strconv.ParseFloat(v, 64); err == nil && sec > 0 {
				maxTimeSec = sec
			}
		case a == "-w" || a == "--write-out":
			v, ni, err := takeVal(a, i)
			if err != nil {
				fmt.Fprintf(stderr, "curl: %v\n", err)
				return 2
			}
			i = ni
			writeOut = v
		case a == "--head":
			headOnly = true
		case a == "--include":
			includeHeaders = true
		case a == "--location":
			followRedirects = true
		case a == "--silent":
			silent = true
		case a == "--show-error":
			showError = true
		case a == "--verbose":
			verbose = true
		case a == "--fail":
			failOnError = true
		case a == "--insecure":
			insecureTLS = true
		case strings.HasPrefix(a, "--"):
			fmt.Fprintf(stderr, "curl: unsupported option %s\n", a)
			return 2
		case strings.HasPrefix(a, "-") && len(a) > 1:
			for j := 1; j < len(a); j++ {
				switch a[j] {
				case 'I':
					headOnly = true
				case 'i':
					includeHeaders = true
				case 'L':
					followRedirects = true
				case 's':
					silent = true
				case 'S':
					showError = true
				case 'v':
					verbose = true
				case 'f':
					failOnError = true
				case 'k':
					insecureTLS = true
				default:
					fmt.Fprintf(stderr, "curl: unsupported flag -%c\n", a[j])
					return 2
				}
			}
		default:
			if targetURL == "" {
				targetURL = a
			}
		}
	}

	if targetURL == "" {
		fmt.Fprintln(stderr, "curl: no URL specified (try 'curl --help')")
		return 2
	}
	if !strings.Contains(targetURL, "://") {
		targetURL = "http://" + targetURL
	}
	if method == "" {
		switch {
		case headOnly:
			method = http.MethodHead
		case len(dataParts) > 0:
			method = http.MethodPost
		default:
			method = http.MethodGet
		}
	}

	var bodyReader io.Reader
	if len(dataParts) > 0 {
		bodyReader = strings.NewReader(strings.Join(dataParts, "&"))
	}

	timeout := time.Duration(maxTimeSec * float64(time.Second))
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, method, targetURL, bodyReader)
	if err != nil {
		if !silent || showError {
			fmt.Fprintf(stderr, "curl: %v\n", err)
		}
		return 3
	}
	req.Header.Set("User-Agent", userAgent)
	if len(dataParts) > 0 {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for _, h := range headers {
		req.Header.Set(h[0], h[1])
	}
	if basicAuth != "" {
		user, pass, _ := strings.Cut(basicAuth, ":")
		req.SetBasicAuth(user, pass)
	}

	transport := &http.Transport{
		DialContext:           dialContextWithSystemDNS,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: timeout,
		TLSClientConfig: &tls.Config{
			RootCAs:            loadSystemAndAndroidRootCAs(),
			InsecureSkipVerify: insecureTLS,
			MinVersion:         tls.VersionTLS12,
		},
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   timeout,
	}
	if !followRedirects {
		client.CheckRedirect = func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}
	} else {
		// Prevent credential leakage across scheme downgrades (HTTPS->HTTP),
		// port changes, or cross-origin / subdomain redirects.
		client.CheckRedirect = func(nextReq *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			prev := via[len(via)-1]
			if !sameOrigin(prev.URL, nextReq.URL) {
				nextReq.Header.Del("Authorization")
				nextReq.Header.Del("Proxy-Authorization")
				nextReq.Header.Del("Cookie")
			}
			return nil
		}
	}

	if verbose {
		fmt.Fprintf(stderr, "> %s %s %s\n> Host: %s\n", req.Method, req.URL.RequestURI(), req.Proto, req.URL.Host)
		for k, vals := range req.Header {
			for _, v := range vals {
				fmt.Fprintf(stderr, "> %s: %s\n", k, v)
			}
		}
		fmt.Fprintln(stderr, ">")
	}

	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		if !silent || showError {
			fmt.Fprintf(stderr, "curl: %v\n", err)
		}
		return 7
	}
	defer resp.Body.Close()

	if verbose {
		fmt.Fprintf(stderr, "< %s %s\n", resp.Proto, resp.Status)
		for k, vals := range resp.Header {
			for _, v := range vals {
				fmt.Fprintf(stderr, "< %s: %s\n", k, v)
			}
		}
		fmt.Fprintln(stderr, "<")
	}

	if failOnError && resp.StatusCode >= 400 {
		if !silent || showError {
			fmt.Fprintf(stderr, "curl: the requested URL returned error: %s\n", resp.Status)
		}
		return 22
	}

	var dest io.Writer = stdout
	if outFile != "" {
		f, err := os.Create(outFile)
		if err != nil {
			if !silent || showError {
				fmt.Fprintf(stderr, "curl: cannot write %s: %v\n", outFile, err)
			}
			return 23
		}
		defer f.Close()
		dest = f
	}

	if headOnly || includeHeaders {
		fmt.Fprintf(dest, "%s %s\r\n", resp.Proto, resp.Status)
		keys := make([]string, 0, len(resp.Header))
		for k := range resp.Header {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			for _, v := range resp.Header[k] {
				fmt.Fprintf(dest, "%s: %s\r\n", k, v)
			}
		}
		fmt.Fprint(dest, "\r\n")
	}

	var written int64
	if !headOnly {
		written, err = io.Copy(dest, resp.Body)
		if err != nil {
			if !silent || showError {
				fmt.Fprintf(stderr, "curl: read body: %v\n", err)
			}
			return 18
		}
	}

	if writeOut != "" {
		elapsed := time.Since(start).Seconds()
		out := writeOut
		out = strings.ReplaceAll(out, `\n`, "\n")
		out = strings.ReplaceAll(out, `\t`, "\t")
		out = strings.ReplaceAll(out, "%{http_code}", strconv.Itoa(resp.StatusCode))
		out = strings.ReplaceAll(out, "%{size_download}", strconv.FormatInt(written, 10))
		out = strings.ReplaceAll(out, "%{time_total}", fmt.Sprintf("%.6f", elapsed))
		fmt.Fprint(stdout, out)
	}
	return 0
}

// --- jq ---

func runCLIJQ(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	rawOut := false
	compact := false
	sortKeys := false
	exitStatus := false
	nullInput := false
	color := isStdoutTTY(stdout)

	filter := "."
	filterSet := false
	var files []string

	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			files = append(files, args[i+1:]...)
			break
		}
		if !filterSet && strings.HasPrefix(a, "-") && len(a) > 1 {
			switch a {
			case "-h", "--help":
				fmt.Fprintln(stdout, "usage: jq [-r] [-c] [-M] [-C] [-S] [-e] [-n] [filter] [file...]")
				fmt.Fprintln(stdout, "filters: ., .foo.bar, .[0], .[], keys, length, type, values, first, last, sort, reverse, unique, select(...), pipe (|)")
				return 0
			case "--version", "-V":
				fmt.Fprintf(stdout, "jq-shellzero-%s\n", coreVersion)
				return 0
			case "--raw-output":
				rawOut = true
				continue
			case "--compact-output":
				compact = true
				continue
			case "--monochrome-output":
				color = false
				continue
			case "--color-output":
				color = true
				continue
			case "--sort-keys":
				sortKeys = true
				continue
			case "--exit-status":
				exitStatus = true
				continue
			case "--null-input":
				nullInput = true
				continue
			}
			if !strings.HasPrefix(a, "--") {
				okFlags := true
				for j := 1; j < len(a); j++ {
					switch a[j] {
					case 'r':
						rawOut = true
					case 'c':
						compact = true
					case 'M':
						color = false
					case 'C':
						color = true
					case 'S':
						sortKeys = true
					case 'e':
						exitStatus = true
					case 'n':
						nullInput = true
					default:
						okFlags = false
					}
				}
				if okFlags {
					continue
				}
			}
		}
		if !filterSet {
			filter = a
			filterSet = true
		} else {
			files = append(files, a)
		}
	}

	var lastVal any
	hasOutput := false

	processValue := func(in any) int {
		results, err := evalJQPipeline(in, filter)
		if err != nil {
			fmt.Fprintf(stderr, "jq: %v\n", err)
			return 5
		}
		for _, res := range results {
			hasOutput = true
			lastVal = res
			if rawOut {
				if s, ok := res.(string); ok {
					fmt.Fprintln(stdout, s)
					continue
				}
			}
			fmt.Fprintln(stdout, formatJQValue(res, compact, sortKeys, color, 0))
		}
		return 0
	}

	processReader := func(r io.Reader) int {
		dec := json.NewDecoder(r)
		dec.UseNumber()
		for {
			var v any
			err := dec.Decode(&v)
			if errors.Is(err, io.EOF) {
				return 0
			}
			if err != nil {
				fmt.Fprintf(stderr, "jq: parse error: %v\n", err)
				return 4
			}
			if rc := processValue(v); rc != 0 {
				return rc
			}
		}
	}

	if nullInput {
		if rc := processValue(nil); rc != 0 {
			return rc
		}
	} else if len(files) == 0 {
		if rc := processReader(stdin); rc != 0 {
			return rc
		}
	} else {
		for _, f := range files {
			if f == "-" {
				if rc := processReader(stdin); rc != 0 {
					return rc
				}
				continue
			}
			fp, err := os.Open(f)
			if err != nil {
				fmt.Fprintf(stderr, "jq: %v\n", err)
				return 2
			}
			rc := processReader(fp)
			_ = fp.Close()
			if rc != 0 {
				return rc
			}
		}
	}

	if exitStatus {
		if !hasOutput || lastVal == nil || lastVal == false {
			return 1
		}
	}
	return 0
}

func splitJQPipes(expr string) []string {
	var parts []string
	var cur strings.Builder
	inQuote := false
	escaped := false
	depth := 0
	for i := 0; i < len(expr); i++ {
		ch := expr[i]
		if escaped {
			cur.WriteByte(ch)
			escaped = false
			continue
		}
		if ch == '\\' && inQuote {
			cur.WriteByte(ch)
			escaped = true
			continue
		}
		if ch == '"' {
			inQuote = !inQuote
			cur.WriteByte(ch)
			continue
		}
		if !inQuote {
			switch ch {
			case '[', '(':
				depth++
			case ']', ')':
				if depth > 0 {
					depth--
				}
			case '|':
				if depth == 0 {
					parts = append(parts, strings.TrimSpace(cur.String()))
					cur.Reset()
					continue
				}
			}
		}
		cur.WriteByte(ch)
	}
	parts = append(parts, strings.TrimSpace(cur.String()))
	return parts
}

func evalJQPipeline(val any, expr string) ([]any, error) {
	stages := splitJQPipes(strings.TrimSpace(expr))
	cur := []any{val}
	for _, st := range stages {
		if st == "" || st == "." {
			continue
		}
		var next []any
		for _, v := range cur {
			out, err := evalJQStage(v, st)
			if err != nil {
				return nil, err
			}
			next = append(next, out...)
		}
		cur = next
	}
	return cur, nil
}

func jqTypeRank(v any) int {
	switch v.(type) {
	case nil:
		return 0
	case bool:
		return 1
	case json.Number, int, float64:
		return 2
	case string:
		return 3
	case []any:
		return 4
	case map[string]any:
		return 5
	default:
		return 6
	}
}

func jqToFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case int:
		return float64(x), true
	case float64:
		return x, true
	default:
		return 0, false
	}
}

func jqCompare(a, b any) int {
	ra, rb := jqTypeRank(a), jqTypeRank(b)
	if ra != rb {
		if ra < rb {
			return -1
		}
		return 1
	}
	switch ra {
	case 0:
		return 0
	case 1:
		ba, bb := a.(bool), b.(bool)
		if ba == bb {
			return 0
		}
		if !ba {
			return -1
		}
		return 1
	case 2:
		fa, _ := jqToFloat(a)
		fb, _ := jqToFloat(b)
		if fa < fb {
			return -1
		}
		if fa > fb {
			return 1
		}
		return 0
	case 3:
		sa, sb := a.(string), b.(string)
		if sa < sb {
			return -1
		}
		if sa > sb {
			return 1
		}
		return 0
	default:
		sa := formatJQValue(a, true, true, false, 0)
		sb := formatJQValue(b, true, true, false, 0)
		if sa < sb {
			return -1
		}
		if sa > sb {
			return 1
		}
		return 0
	}
}

func evalJQStage(val any, stage string) ([]any, error) {
	switch stage {
	case "empty":
		return nil, nil
	case "type":
		return []any{jqTypeName(val)}, nil
	case "length":
		switch x := val.(type) {
		case nil:
			return []any{0}, nil
		case string:
			return []any{len([]rune(x))}, nil
		case []any:
			return []any{len(x)}, nil
		case map[string]any:
			return []any{len(x)}, nil
		default:
			return nil, fmt.Errorf("cannot get length of %s", jqTypeName(val))
		}
	case "keys", "keys_unsorted":
		switch x := val.(type) {
		case map[string]any:
			ks := make([]string, 0, len(x))
			for k := range x {
				ks = append(ks, k)
			}
			sort.Strings(ks)
			out := make([]any, len(ks))
			for i, k := range ks {
				out[i] = k
			}
			return []any{out}, nil
		case []any:
			out := make([]any, len(x))
			for i := range x {
				out[i] = i
			}
			return []any{out}, nil
		default:
			return nil, fmt.Errorf("%s has no keys", jqTypeName(val))
		}
	case "values":
		if val == nil {
			return nil, nil
		}
		return []any{val}, nil
	case "not":
		return []any{val == nil || val == false}, nil
	case "first":
		if arr, ok := val.([]any); ok && len(arr) > 0 {
			return []any{arr[0]}, nil
		}
		return []any{nil}, nil
	case "last":
		if arr, ok := val.([]any); ok && len(arr) > 0 {
			return []any{arr[len(arr)-1]}, nil
		}
		return []any{nil}, nil
	case "reverse":
		arr, ok := val.([]any)
		if !ok {
			return nil, fmt.Errorf("cannot reverse %s", jqTypeName(val))
		}
		cp := make([]any, len(arr))
		for i := range arr {
			cp[len(arr)-1-i] = arr[i]
		}
		return []any{cp}, nil
	case "sort":
		arr, ok := val.([]any)
		if !ok {
			return nil, fmt.Errorf("cannot sort %s", jqTypeName(val))
		}
		cp := append([]any(nil), arr...)
		sort.SliceStable(cp, func(i, j int) bool {
			return jqCompare(cp[i], cp[j]) < 0
		})
		return []any{cp}, nil
	case "unique":
		arr, ok := val.([]any)
		if !ok {
			return nil, fmt.Errorf("cannot unique %s", jqTypeName(val))
		}
		seen := make(map[string]struct{}, len(arr))
		var out []any
		for _, item := range arr {
			k := formatJQValue(item, true, true, false, 0)
			if _, ok := seen[k]; !ok {
				seen[k] = struct{}{}
				out = append(out, item)
			}
		}
		return []any{out}, nil
	case "tostring":
		if s, ok := val.(string); ok {
			return []any{s}, nil
		}
		return []any{formatJQValue(val, true, true, false, 0)}, nil
	case "tonumber":
		switch x := val.(type) {
		case json.Number:
			return []any{x}, nil
		case string:
			if _, err := strconv.ParseFloat(x, 64); err == nil {
				return []any{json.Number(x)}, nil
			}
			return nil, fmt.Errorf("cannot convert %q to number", x)
		default:
			return nil, fmt.Errorf("cannot convert %s to number", jqTypeName(val))
		}
	}

	if strings.HasPrefix(stage, "select(") && strings.HasSuffix(stage, ")") {
		cond := strings.TrimSpace(stage[len("select(") : len(stage)-1])
		match, err := evalJQCondition(val, cond)
		if err != nil {
			return nil, err
		}
		if match {
			return []any{val}, nil
		}
		return nil, nil
	}

	if strings.HasPrefix(stage, ".") {
		return evalJQPath(val, stage)
	}
	return nil, fmt.Errorf("unsupported filter %q", stage)
}

func evalJQCondition(val any, cond string) (bool, error) {
	for _, op := range []string{"==", "!="} {
		if idx := strings.Index(cond, op); idx >= 0 {
			lhsExpr := strings.TrimSpace(cond[:idx])
			rhsExpr := strings.TrimSpace(cond[idx+len(op):])
			lhsVals, err := evalJQPipeline(val, lhsExpr)
			if err != nil || len(lhsVals) == 0 {
				return false, err
			}
			var rhsVal any
			if strings.HasPrefix(rhsExpr, ".") {
				rv, err := evalJQPipeline(val, rhsExpr)
				if err != nil || len(rv) == 0 {
					return false, err
				}
				rhsVal = rv[0]
			} else {
				dec := json.NewDecoder(strings.NewReader(rhsExpr))
				dec.UseNumber()
				if err := dec.Decode(&rhsVal); err != nil {
					return false, fmt.Errorf("invalid literal in select(): %s", rhsExpr)
				}
			}
			eq := formatJQValue(lhsVals[0], true, true, false, 0) == formatJQValue(rhsVal, true, true, false, 0)
			if op == "==" {
				return eq, nil
			}
			return !eq, nil
		}
	}
	res, err := evalJQPipeline(val, cond)
	if err != nil || len(res) == 0 {
		return false, err
	}
	return res[0] != nil && res[0] != false, nil
}

func evalJQPath(val any, path string) ([]any, error) {
	cur := []any{val}
	i := 0
	for i < len(path) {
		if path[i] == '.' {
			i++
			if i >= len(path) {
				break
			}
			if path[i] == '[' {
				continue
			}
			var key string
			if path[i] == '"' {
				end := i + 1
				for end < len(path) {
					if path[end] == '\\' && end+1 < len(path) {
						end += 2
						continue
					}
					if path[end] == '"' {
						break
					}
					end++
				}
				if end >= len(path) {
					return nil, errors.New("unterminated quoted key")
				}
				if err := json.Unmarshal([]byte(path[i:end+1]), &key); err != nil {
					return nil, err
				}
				i = end + 1
			} else {
				start := i
				for i < len(path) && path[i] != '.' && path[i] != '[' && path[i] != '?' {
					i++
				}
				key = path[start:i]
			}
			optional := false
			if i < len(path) && path[i] == '?' {
				optional = true
				i++
			}
			var next []any
			for _, v := range cur {
				switch m := v.(type) {
				case map[string]any:
					next = append(next, m[key])
				case nil:
					next = append(next, nil)
				default:
					if !optional {
						return nil, fmt.Errorf("cannot index %s with string %q", jqTypeName(v), key)
					}
				}
			}
			cur = next
			continue
		}
		if path[i] == '[' {
			end := strings.IndexByte(path[i:], ']')
			if end < 0 {
				return nil, errors.New("unclosed '['")
			}
			inner := strings.TrimSpace(path[i+1 : i+end])
			i += end + 1
			optional := false
			if i < len(path) && path[i] == '?' {
				optional = true
				i++
			}
			var next []any
			if inner == "" {
				for _, v := range cur {
					switch x := v.(type) {
					case []any:
						next = append(next, x...)
					case map[string]any:
						ks := make([]string, 0, len(x))
						for k := range x {
							ks = append(ks, k)
						}
						sort.Strings(ks)
						for _, k := range ks {
							next = append(next, x[k])
						}
					default:
						if !optional {
							return nil, fmt.Errorf("cannot iterate over %s", jqTypeName(v))
						}
					}
				}
			} else if strings.HasPrefix(inner, `"`) && strings.HasSuffix(inner, `"`) {
				var key string
				if err := json.Unmarshal([]byte(inner), &key); err != nil {
					return nil, err
				}
				for _, v := range cur {
					if m, ok := v.(map[string]any); ok {
						next = append(next, m[key])
					} else if v == nil {
						next = append(next, nil)
					} else if !optional {
						return nil, fmt.Errorf("cannot index %s with %q", jqTypeName(v), key)
					}
				}
			} else if strings.Contains(inner, ":") {
				parts := strings.SplitN(inner, ":", 2)
				loStr := strings.TrimSpace(parts[0])
				hiStr := strings.TrimSpace(parts[1])
				var loVal, hiVal int
				var hasLo, hasHi bool
				if loStr != "" {
					v, err := strconv.Atoi(loStr)
					if err != nil {
						return nil, fmt.Errorf("invalid slice start %q", loStr)
					}
					loVal, hasLo = v, true
				}
				if hiStr != "" {
					v, err := strconv.Atoi(hiStr)
					if err != nil {
						return nil, fmt.Errorf("invalid slice end %q", hiStr)
					}
					hiVal, hasHi = v, true
				}
				for _, v := range cur {
					arr, ok := v.([]any)
					if !ok {
						if !optional {
							return nil, fmt.Errorf("cannot slice %s", jqTypeName(v))
						}
						continue
					}
					lo, hi := 0, len(arr)
					if hasLo {
						lo = loVal
						if lo < 0 {
							lo += len(arr)
						}
					}
					if hasHi {
						hi = hiVal
						if hi < 0 {
							hi += len(arr)
						}
					}
					if lo < 0 {
						lo = 0
					}
					if lo > len(arr) {
						lo = len(arr)
					}
					if hi < 0 {
						hi = 0
					}
					if hi > len(arr) {
						hi = len(arr)
					}
					if lo > hi {
						lo = hi
					}
					next = append(next, arr[lo:hi])
				}
			} else {
				idx, err := strconv.Atoi(inner)
				if err != nil {
					return nil, fmt.Errorf("invalid index %q", inner)
				}
				for _, v := range cur {
					switch x := v.(type) {
					case []any:
						pos := idx
						if pos < 0 {
							pos += len(x)
						}
						if pos >= 0 && pos < len(x) {
							next = append(next, x[pos])
						} else {
							next = append(next, nil)
						}
					case nil:
						next = append(next, nil)
					default:
						if !optional {
							return nil, fmt.Errorf("cannot index %s with number", jqTypeName(v))
						}
					}
				}
			}
			cur = next
			continue
		}
		return nil, fmt.Errorf("unexpected token %q in path %q", path[i:], path)
	}
	return cur, nil
}

func jqTypeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case bool:
		return "boolean"
	case json.Number, int, float64:
		return "number"
	case string:
		return "string"
	case []any:
		return "array"
	case map[string]any:
		return "object"
	default:
		return "unknown"
	}
}

func formatJQValue(v any, compact, sortKeys, color bool, indent int) string {
	wrap := func(code, s string) string {
		if !color {
			return s
		}
		return "\x1b[" + code + "m" + s + "\x1b[0m"
	}
	switch x := v.(type) {
	case nil:
		return wrap("1;30", "null")
	case bool:
		if x {
			return wrap("0;33", "true")
		}
		return wrap("0;33", "false")
	case json.Number:
		return wrap("0;36", x.String())
	case int:
		return wrap("0;36", strconv.Itoa(x))
	case float64:
		return wrap("0;36", strconv.FormatFloat(x, 'f', -1, 64))
	case string:
		b, _ := json.Marshal(x)
		return wrap("0;32", string(b))
	case []any:
		if len(x) == 0 {
			return "[]"
		}
		var b strings.Builder
		b.WriteByte('[')
		for i, item := range x {
			if i > 0 {
				b.WriteByte(',')
			}
			if !compact {
				b.WriteByte('\n')
				b.WriteString(strings.Repeat("  ", indent+1))
			}
			b.WriteString(formatJQValue(item, compact, sortKeys, color, indent+1))
		}
		if !compact {
			b.WriteByte('\n')
			b.WriteString(strings.Repeat("  ", indent))
		}
		b.WriteByte(']')
		return b.String()
	case map[string]any:
		if len(x) == 0 {
			return "{}"
		}
		ks := make([]string, 0, len(x))
		for k := range x {
			ks = append(ks, k)
		}
		sort.Strings(ks)
		var b strings.Builder
		b.WriteByte('{')
		for i, k := range ks {
			if i > 0 {
				b.WriteByte(',')
			}
			if !compact {
				b.WriteByte('\n')
				b.WriteString(strings.Repeat("  ", indent+1))
			}
			kb, _ := json.Marshal(k)
			b.WriteString(wrap("1;34", string(kb)))
			if compact {
				b.WriteByte(':')
			} else {
				b.WriteString(": ")
			}
			b.WriteString(formatJQValue(x[k], compact, sortKeys, color, indent+1))
		}
		if !compact {
			b.WriteByte('\n')
			b.WriteString(strings.Repeat("  ", indent))
		}
		b.WriteByte('}')
		return b.String()
	default:
		b, _ := json.Marshal(v)
		return string(b)
	}
}

// --- dig & nslookup ---

func runCLIDig(args []string, stdout, stderr io.Writer) int {
	short := false
	host := ""
	recType := "A/AAAA"
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "-h" || a == "--help":
			fmt.Fprintln(stdout, "usage: dig [+short] [-t A|AAAA] <hostname> [A|AAAA]")
			return 0
		case a == "+short":
			short = true
		case a == "-t":
			if i+1 >= len(args) {
				fmt.Fprintln(stderr, "dig: -t requires a record type (A or AAAA)")
				return 2
			}
			i++
			recType = strings.ToUpper(strings.TrimSpace(args[i]))
		case strings.HasPrefix(a, "-"):
			fmt.Fprintf(stderr, "dig: unsupported option %s (supported: +short, -t A|AAAA)\n", a)
			return 2
		case strings.HasPrefix(a, "@") || strings.HasPrefix(a, "+"):
			continue
		case host == "":
			host = a
		default:
			recType = strings.ToUpper(strings.TrimSpace(a))
		}
	}
	if recType != "A/AAAA" && recType != "A" && recType != "AAAA" {
		fmt.Fprintf(stderr, "dig: unsupported record type %q via system resolver (supported: A, AAAA)\n", recType)
		return 2
	}
	if host == "" {
		fmt.Fprintln(stderr, "dig: missing hostname (try 'dig example.com')")
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	start := time.Now()
	ips, err := resolveHostIPs(ctx, host)
	elapsed := time.Since(start)
	if err != nil {
		fmt.Fprintf(stderr, "dig: %v\n", err)
		return 1
	}
	var filtered []string
	for _, ipStr := range ips {
		addr, err := netip.ParseAddr(ipStr)
		if err != nil {
			continue
		}
		isV4 := addr.Is4()
		if recType == "A" && !isV4 {
			continue
		}
		if recType == "AAAA" && isV4 {
			continue
		}
		filtered = append(filtered, addr.String())
	}
	if short {
		for _, ipStr := range filtered {
			fmt.Fprintln(stdout, ipStr)
		}
		return 0
	}
	fmt.Fprintf(stdout, "; <<>> ShellZero dig %s <<>> %s %s\n", coreVersion, host, recType)
	fmt.Fprintln(stdout, ";; ANSWER SECTION:")
	for _, ipStr := range filtered {
		rt := "AAAA"
		if addr, err := netip.ParseAddr(ipStr); err == nil && addr.Is4() {
			rt = "A"
		}
		fmt.Fprintf(stdout, "%s.\t0\tIN\t%s\t%s\n", strings.TrimSuffix(host, "."), rt, ipStr)
	}
	fmt.Fprintf(stdout, "\n;; Query time: %d msec\n", elapsed.Milliseconds())
	return 0
}

func runCLINslookup(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(stdout, "usage: nslookup <hostname>")
		return 0
	}
	host := args[0]
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	ips, err := resolveHostIPs(ctx, host)
	if err != nil {
		fmt.Fprintf(stderr, "nslookup: can't resolve '%s': %v\n", host, err)
		return 1
	}
	fmt.Fprintf(stdout, "Name:\t%s\n", host)
	for _, ip := range ips {
		fmt.Fprintf(stdout, "Address: %s\n", ip)
	}
	return 0
}

// --- nc & tcping ---

func runCLINC(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	zeroIO := false
	verbose := false
	timeoutSec := 5
	var pos []string

	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "-h" || a == "--help":
			fmt.Fprintln(stdout, "usage: nc [-z] [-v] [-w timeout] <host> <port>")
			return 0
		case a == "-w" && i+1 < len(args):
			i++
			if v, err := strconv.Atoi(args[i]); err == nil && v > 0 {
				timeoutSec = v
			}
		case strings.HasPrefix(a, "-") && len(a) > 1:
			for j := 1; j < len(a); j++ {
				switch a[j] {
				case 'z':
					zeroIO = true
				case 'v':
					verbose = true
				default:
					fmt.Fprintf(stderr, "nc: unsupported flag -%c\n", a[j])
					return 2
				}
			}
		default:
			pos = append(pos, a)
		}
	}
	if len(pos) < 2 {
		fmt.Fprintln(stderr, "usage: nc [-z] [-v] [-w timeout] <host> <port>")
		return 2
	}
	host := pos[0]
	port, err := parsePortStrict(pos[1])
	if err != nil {
		fmt.Fprintf(stderr, "nc: %v\n", err)
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutSec)*time.Second)
	defer cancel()
	start := time.Now()
	conn, err := dialContextWithSystemDNS(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		fmt.Fprintf(stderr, "nc: connect to %s port %d (tcp) failed: %v\n", host, port, err)
		return 1
	}
	defer conn.Close()
	if zeroIO {
		if verbose {
			fmt.Fprintf(stderr, "Connection to %s (%s) %d port [tcp/*] succeeded! (%.1fms)\n",
				host, conn.RemoteAddr().String(), port, float64(time.Since(start).Microseconds())/1000.0)
		}
		return 0
	}
	if verbose {
		fmt.Fprintf(stderr, "Connected to %s (%s)\n", host, conn.RemoteAddr().String())
	}
	go func() {
		_, _ = io.Copy(conn, stdin)
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
	}()
	_, _ = io.Copy(stdout, conn)
	return 0
}

func runCLITCPing(args []string, stdout, stderr io.Writer) int {
	count := 4
	timeoutSec := 3
	var pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "-h" || a == "--help":
			fmt.Fprintln(stdout, "usage: tcping [-c count] [-w timeout_sec] <host[:port]> [port]")
			return 0
		case a == "-c" && i+1 < len(args):
			i++
			if v, err := strconv.Atoi(args[i]); err == nil && v > 0 && v <= 100 {
				count = v
			}
		case a == "-w" && i+1 < len(args):
			i++
			if v, err := strconv.Atoi(args[i]); err == nil && v > 0 && v <= 60 {
				timeoutSec = v
			}
		default:
			pos = append(pos, a)
		}
	}
	if len(pos) == 0 {
		fmt.Fprintln(stderr, "usage: tcping [-c count] [-w timeout_sec] <host[:port]> [port]")
		return 2
	}
	host := pos[0]
	port := 443
	if len(pos) >= 2 {
		p, err := parsePortStrict(pos[1])
		if err != nil {
			fmt.Fprintf(stderr, "tcping: %v\n", err)
			return 2
		}
		port = p
	} else if h, pStr, err := net.SplitHostPort(host); err == nil {
		if p, err := parsePortStrict(pStr); err == nil {
			host = h
			port = p
		}
	}

	var rtts []float64
	for seq := 1; seq <= count; seq++ {
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutSec)*time.Second)
		start := time.Now()
		conn, err := dialContextWithSystemDNS(ctx, "tcp", net.JoinHostPort(host, strconv.Itoa(port)))
		elapsedMs := float64(time.Since(start).Microseconds()) / 1000.0
		cancel()
		if err != nil {
			fmt.Fprintf(stdout, "seq=%d %s:%d failed: %v\n", seq, host, port, err)
		} else {
			remote := conn.RemoteAddr().String()
			_ = conn.Close()
			rtts = append(rtts, elapsedMs)
			fmt.Fprintf(stdout, "seq=%d connected to %s (%s) time=%.2f ms\n", seq, host, remote, elapsedMs)
		}
		if seq < count {
			time.Sleep(400 * time.Millisecond)
		}
	}
	if len(rtts) == 0 {
		fmt.Fprintf(stdout, "--- %s:%d: %d probes, 0 succeeded ---\n", host, port, count)
		return 1
	}
	minV, maxV, sum := rtts[0], rtts[0], 0.0
	for _, v := range rtts {
		if v < minV {
			minV = v
		}
		if v > maxV {
			maxV = v
		}
		sum += v
	}
	fmt.Fprintf(stdout, "--- %s:%d: %d/%d succeeded, rtt min/avg/max = %.2f/%.2f/%.2f ms ---\n",
		host, port, len(rtts), count, minV, sum/float64(len(rtts)), maxV)
	return 0
}

// --- tree ---

func runCLITree(args []string, stdout, stderr io.Writer) int {
	showAll := false
	dirsOnly := false
	maxDepth := 6
	root := "."
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "-h" || a == "--help":
			fmt.Fprintln(stdout, "usage: tree [-a] [-d] [-L max_depth] [dir]")
			return 0
		case a == "-a":
			showAll = true
		case a == "-d":
			dirsOnly = true
		case a == "-L" && i+1 < len(args):
			i++
			if v, err := strconv.Atoi(args[i]); err == nil && v >= 1 {
				maxDepth = v
			}
		default:
			if !strings.HasPrefix(a, "-") {
				root = a
			}
		}
	}
	fi, err := os.Stat(root)
	if err != nil {
		fmt.Fprintf(stderr, "tree: %v\n", err)
		return 1
	}
	fmt.Fprintln(stdout, root)
	if !fi.IsDir() {
		return 0
	}
	dirs, files := 0, 0
	var walk func(dir, prefix string, depth int)
	walk = func(dir, prefix string, depth int) {
		if depth > maxDepth {
			return
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		var visible []os.DirEntry
		for _, e := range entries {
			if !showAll && strings.HasPrefix(e.Name(), ".") {
				continue
			}
			if dirsOnly && !e.IsDir() {
				continue
			}
			visible = append(visible, e)
		}
		sort.Slice(visible, func(i, j int) bool { return visible[i].Name() < visible[j].Name() })
		for idx, e := range visible {
			isLast := idx == len(visible)-1
			branch := "├── "
			nextPrefix := prefix + "│   "
			if isLast {
				branch = "└── "
				nextPrefix = prefix + "    "
			}
			name := e.Name()
			if e.IsDir() {
				dirs++
				fmt.Fprintf(stdout, "%s%s%s/\n", prefix, branch, name)
				walk(filepath.Join(dir, name), nextPrefix, depth+1)
			} else {
				files++
				fmt.Fprintf(stdout, "%s%s%s\n", prefix, branch, name)
			}
		}
	}
	walk(root, "", 1)
	fmt.Fprintf(stdout, "\n%d directories, %d files\n", dirs, files)
	return 0
}

// --- base64, sha256sum, shasum, md5sum, uuidgen ---

func runCLIBase64(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	decode := false
	wrap := 76
	file := ""
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch a {
		case "-h", "--help":
			fmt.Fprintln(stdout, "usage: base64 [-d|--decode] [-w cols] [file]")
			return 0
		case "-d", "-D", "--decode":
			decode = true
		case "-w", "--wrap":
			if i+1 < len(args) {
				i++
				if v, err := strconv.Atoi(args[i]); err == nil && v >= 0 {
					wrap = v
				}
			}
		default:
			if !strings.HasPrefix(a, "-") || a == "-" {
				file = a
			}
		}
	}
	var data []byte
	var err error
	if file == "" || file == "-" {
		data, err = io.ReadAll(stdin)
	} else {
		data, err = os.ReadFile(file)
	}
	if err != nil {
		fmt.Fprintf(stderr, "base64: %v\n", err)
		return 1
	}
	if decode {
		cleaned := bytes.Map(func(r rune) rune {
			if r == '\r' || r == '\n' || r == ' ' || r == '\t' {
				return -1
			}
			return r
		}, data)
		out, err := base64.StdEncoding.DecodeString(string(cleaned))
		if err != nil {
			out, err = base64.RawStdEncoding.DecodeString(string(cleaned))
			if err != nil {
				fmt.Fprintf(stderr, "base64: invalid input: %v\n", err)
				return 1
			}
		}
		_, _ = stdout.Write(out)
		return 0
	}
	enc := base64.StdEncoding.EncodeToString(data)
	if wrap == 0 || len(enc) <= wrap {
		fmt.Fprintln(stdout, enc)
		return 0
	}
	for off := 0; off < len(enc); off += wrap {
		end := off + wrap
		if end > len(enc) {
			end = len(enc)
		}
		fmt.Fprintln(stdout, enc[off:end])
	}
	return 0
}

func runCLIShasum(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	algo := "sha1"
	var files []string
	for i := 0; i < len(args); i++ {
		if args[i] == "-a" && i+1 < len(args) {
			i++
			switch strings.TrimSpace(args[i]) {
			case "1":
				algo = "sha1"
			case "256":
				algo = "sha256"
			case "512":
				algo = "sha512"
			default:
				fmt.Fprintf(stderr, "shasum: unsupported algorithm -a %s (supported: 1, 256, 512)\n", args[i])
				return 2
			}
			continue
		}
		if args[i] == "-h" || args[i] == "--help" {
			fmt.Fprintln(stdout, "usage: shasum [-a 1|256|512] [file...]")
			return 0
		}
		files = append(files, args[i])
	}
	return runCLIChecksum(algo, files, stdin, stdout, stderr)
}

func runCLIChecksum(algo string, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	newHash := func() hash.Hash {
		switch algo {
		case "md5":
			return md5.New()
		case "sha1":
			return sha1.New()
		case "sha512":
			return sha512.New()
		default:
			return sha256.New()
		}
	}
	if len(args) == 0 {
		h := newHash()
		if _, err := io.Copy(h, stdin); err != nil {
			fmt.Fprintf(stderr, "%ssum: %v\n", algo, err)
			return 1
		}
		fmt.Fprintf(stdout, "%s  -\n", hex.EncodeToString(h.Sum(nil)))
		return 0
	}
	rc := 0
	for _, p := range args {
		if p == "-h" || p == "--help" {
			fmt.Fprintf(stdout, "usage: %ssum [file...]\n", algo)
			return 0
		}
		h := newHash()
		var err error
		if p == "-" {
			_, err = io.Copy(h, stdin)
		} else {
			var f *os.File
			f, err = os.Open(p)
			if err == nil {
				_, err = io.Copy(h, f)
				_ = f.Close()
			}
		}
		if err != nil {
			fmt.Fprintf(stderr, "%ssum: %s: %v\n", algo, p, err)
			rc = 1
			continue
		}
		fmt.Fprintf(stdout, "%s  %s\n", hex.EncodeToString(h.Sum(nil)), p)
	}
	return rc
}

func runCLIUUIDGen(args []string, stdout io.Writer) int {
	upper := false
	for _, a := range args {
		if a == "-u" || a == "--upper" {
			upper = true
		}
	}
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // RFC 4122 variant
	s := fmt.Sprintf("%08x-%04x-%04x-%04x-%012x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
	if upper {
		s = strings.ToUpper(s)
	}
	fmt.Fprintln(stdout, s)
	return 0
}

// --- pbcopy & open ---

func runCLIPbcopy(stdin io.Reader, stdout, stderr io.Writer) int {
	data, err := io.ReadAll(io.LimitReader(stdin, maxPbcopyBytes+1))
	if err != nil {
		fmt.Fprintf(stderr, "pbcopy: %v\n", err)
		return 1
	}
	if len(data) > maxPbcopyBytes {
		fmt.Fprintf(stderr, "pbcopy: input exceeds %d KiB clipboard limit\n", maxPbcopyBytes/1024)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := callLocalIPC(ctx, "PBCOPY", encodeIPCBase64(data)); err != nil {
		fmt.Fprintf(stderr, "pbcopy: %v\n", err)
		return 1
	}
	return 0
}

func runCLIOpen(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprintln(stdout, "usage: open <https://... | http://...>")
		return 0
	}
	raw := strings.TrimSpace(args[0])
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		fmt.Fprintf(stderr, "open: only http:// and https:// URLs are supported (%q)\n", raw)
		return 2
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := callLocalIPC(ctx, "OPEN", encodeIPCBase64([]byte(raw))); err != nil {
		fmt.Fprintf(stderr, "open: %v\n", err)
		return 1
	}
	return 0
}
