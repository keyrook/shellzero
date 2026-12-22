package sshclient

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/crypto/ssh"
)

// KnownHostEntry describes a parsed entry in an OpenSSH known_hosts file.
type KnownHostEntry struct {
	Line        int    `json:"line"`
	Hosts       string `json:"hosts"`
	Hashed      bool   `json:"hashed"`
	Marker      string `json:"marker,omitempty"`
	KeyType     string `json:"key_type"`
	Fingerprint string `json:"fingerprint"`
}

// ListKnownHosts parses every valid host key line in knownHostsPath without
// modifying the file. Missing files return an empty slice and nil error.
func ListKnownHosts(knownHostsPath string) ([]KnownHostEntry, error) {
	if knownHostsPath == "" {
		return nil, nil
	}
	knownHostsMu.Lock()
	defer knownHostsMu.Unlock()

	raw, err := os.ReadFile(knownHostsPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []KnownHostEntry{}, nil
		}
		return nil, fmt.Errorf("sshclient: read known_hosts: %w", err)
	}

	lines := strings.Split(string(raw), "\n")
	entries := make([]KnownHostEntry, 0, len(lines))
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		marker, hosts, pubKey, _, _, err := ssh.ParseKnownHosts([]byte(trimmed + "\n"))
		if err != nil || pubKey == nil || len(hosts) == 0 {
			continue
		}
		hashed := false
		for _, h := range hosts {
			if strings.HasPrefix(h, "|1|") {
				hashed = true
				break
			}
		}
		entries = append(entries, KnownHostEntry{
			Line:        i + 1,
			Hosts:       strings.Join(hosts, ", "),
			Hashed:      hashed,
			Marker:      marker,
			KeyType:     pubKey.Type(),
			Fingerprint: FingerprintSHA256(pubKey),
		})
	}
	return entries, nil
}

// RemoveKnownHost atomically removes the 1-based lineNum entry from knownHostsPath
// after verifying its full identity (hosts, marker, and SHA-256 fingerprint) so
// stale UI clicks or shifted lines sharing a host key can never remove the wrong entry.
func RemoveKnownHost(knownHostsPath string, lineNum int, expectedHosts, expectedMarker, expectedFingerprint string) error {
	if knownHostsPath == "" || lineNum < 1 {
		return errors.New("sshclient: invalid known_hosts removal parameters")
	}
	knownHostsMu.Lock()
	defer knownHostsMu.Unlock()

	raw, err := os.ReadFile(knownHostsPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return errors.New("sshclient: known_hosts file not found")
		}
		return fmt.Errorf("sshclient: read known_hosts: %w", err)
	}

	rawStr := strings.TrimSuffix(string(raw), "\n")
	if rawStr == "" {
		return errors.New("sshclient: known_hosts entry not found")
	}
	lines := strings.Split(rawStr, "\n")
	idx := lineNum - 1
	if idx < 0 || idx >= len(lines) {
		return errors.New("sshclient: known_hosts entry out of range")
	}

	target := strings.TrimSpace(lines[idx])
	marker, hosts, pubKey, _, _, parseErr := ssh.ParseKnownHosts([]byte(target + "\n"))
	if parseErr != nil || pubKey == nil || len(hosts) == 0 {
		return errors.New("sshclient: target line is not a valid host key entry")
	}
	joinedHosts := strings.Join(hosts, ", ")
	if expectedFingerprint != "" && FingerprintSHA256(pubKey) != expectedFingerprint {
		return errors.New("sshclient: known_hosts entry changed; refresh list and try again")
	}
	if expectedHosts != "" && joinedHosts != expectedHosts {
		return errors.New("sshclient: known_hosts entry changed; refresh list and try again")
	}
	if expectedMarker != marker {
		return errors.New("sshclient: known_hosts entry marker changed; refresh list and try again")
	}

	kept := make([]string, 0, len(lines)-1)
	for i, l := range lines {
		if i == idx {
			continue
		}
		kept = append(kept, l)
	}

	dir := filepath.Dir(knownHostsPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("sshclient: create ssh dir: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".known_hosts.tmp.*")
	if err != nil {
		return fmt.Errorf("sshclient: create temp known_hosts: %w", err)
	}
	tmpName := tmp.Name()
	content := ""
	if len(kept) > 0 {
		content = strings.Join(kept, "\n") + "\n"
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: chmod known_hosts: %w", err)
	}
	if _, err := tmp.WriteString(content); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: write known_hosts: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: sync known_hosts: %w", err)
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: close known_hosts: %w", err)
	}
	if err := os.Rename(tmpName, knownHostsPath); err != nil {
		_ = os.Remove(tmpName)
		return fmt.Errorf("sshclient: rename known_hosts: %w", err)
	}
	return nil
}
