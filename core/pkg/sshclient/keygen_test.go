package sshclient

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func TestGenerateEd25519KeyRejectsControlChars(t *testing.T) {
	bad := []string{
		"user@host\nssh-ed25519 AAAA injected",
		"user@host\rinjected",
		"bad\x00comment",
		"bad\x7fcomment",
	}
	for _, c := range bad {
		if _, err := GenerateEd25519Key(c); err == nil {
			t.Fatalf("expected error for control-char comment %q", c)
		}
	}

	k, err := GenerateEd25519Key("  prod@shellzero  ")
	if err != nil {
		t.Fatalf("GenerateEd25519Key: %v", err)
	}
	if !strings.HasSuffix(k.PublicKey, " prod@shellzero") {
		t.Fatalf("unexpected public key format: %q", k.PublicKey)
	}
	if strings.ContainsAny(k.PublicKey, "\r\n") {
		t.Fatalf("public key contains newline: %q", k.PublicKey)
	}
	if _, err := ssh.ParsePrivateKey([]byte(k.PrivatePEM)); err != nil {
		t.Fatalf("generated private PEM invalid: %v", err)
	}
}

func TestReplaceKnownHostReplacesConflictingPinOnly(t *testing.T) {
	dir := t.TempDir()
	khPath := filepath.Join(dir, "known_hosts")

	makePub := func(t *testing.T) ssh.PublicKey {
		t.Helper()
		pub, _, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		sp, err := ssh.NewPublicKey(pub)
		if err != nil {
			t.Fatal(err)
		}
		return sp
	}

	oldKey := makePub(t)
	newKey := makePub(t)
	otherKey := makePub(t)

	if err := AppendKnownHost(khPath, "target.example:2222", oldKey); err != nil {
		t.Fatal(err)
	}
	if err := AppendKnownHost(khPath, "other.example:22", otherKey); err != nil {
		t.Fatal(err)
	}
	// Replace target.example:2222 with newKey
	if err := ReplaceKnownHost(khPath, "target.example:2222", newKey); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(khPath)
	if err != nil {
		t.Fatal(err)
	}
	content := string(raw)
	if strings.Contains(content, strings.TrimSpace(string(ssh.MarshalAuthorizedKey(oldKey)))) {
		t.Fatalf("old key still present after ReplaceKnownHost:\n%s", content)
	}
	if !strings.Contains(content, strings.TrimSpace(string(ssh.MarshalAuthorizedKey(newKey)))) {
		t.Fatalf("new key missing after ReplaceKnownHost:\n%s", content)
	}
	if !strings.Contains(content, strings.TrimSpace(string(ssh.MarshalAuthorizedKey(otherKey)))) {
		t.Fatalf("unrelated host key was dropped:\n%s", content)
	}

	cb, err := knownhosts.New(khPath)
	if err != nil {
		t.Fatalf("knownhosts.New after replace: %v", err)
	}
	dummyAddr := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 2222}
	if err := cb("target.example:2222", dummyAddr, newKey); err != nil {
		t.Fatalf("new key should verify cleanly: %v", err)
	}
	if err := cb("target.example:2222", dummyAddr, oldKey); err == nil {
		t.Fatalf("old key should no longer verify")
	}
}

func TestInspectPrivateKeyHandlesPlainEncryptedAndInvalid(t *testing.T) {
	k, err := GenerateEd25519Key("inspect@shellzero")
	if err != nil {
		t.Fatal(err)
	}
	plainInfo, err := InspectPrivateKey([]byte(k.PrivatePEM), nil)
	if err != nil {
		t.Fatalf("InspectPrivateKey plain: %v", err)
	}
	if plainInfo.Encrypted || plainInfo.Fingerprint != k.Fingerprint || plainInfo.KeyType != "ssh-ed25519" {
		t.Fatalf("unexpected plain key info: %+v", plainInfo)
	}

	// Build a passphrase-encrypted OpenSSH private key
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	encBlock, err := ssh.MarshalPrivateKeyWithPassphrase(priv, "enc@shellzero", []byte("hunter2"))
	if err != nil {
		t.Fatal(err)
	}
	encPEM := pem.EncodeToMemory(encBlock)

	encInfo, err := InspectPrivateKey(encPEM, nil)
	if err != nil {
		t.Fatalf("InspectPrivateKey encrypted without passphrase: %v", err)
	}
	if !encInfo.Encrypted {
		t.Fatalf("expected Encrypted=true, got %+v", encInfo)
	}

	unlockedInfo, err := InspectPrivateKey(encPEM, []byte("hunter2"))
	if err != nil {
		t.Fatalf("InspectPrivateKey encrypted with passphrase: %v", err)
	}
	if !unlockedInfo.Encrypted || unlockedInfo.Fingerprint == "" || unlockedInfo.KeyType != "ssh-ed25519" {
		t.Fatalf("unexpected unlocked info: %+v", unlockedInfo)
	}

	// Unencrypted key when user accidentally entered a passphrase still succeeds with Encrypted=false.
	plainWithUnusedPass, err := InspectPrivateKey([]byte(k.PrivatePEM), []byte("unused-passphrase"))
	if err != nil {
		t.Fatalf("InspectPrivateKey plain with unused passphrase: %v", err)
	}
	if plainWithUnusedPass.Encrypted || plainWithUnusedPass.Fingerprint != k.Fingerprint {
		t.Fatalf("unexpected plain+pass info: %+v", plainWithUnusedPass)
	}

	if _, err := InspectPrivateKey([]byte("-----BEGIN PRIVATE KEY-----\ngarbage\n-----END PRIVATE KEY-----"), nil); err == nil {
		t.Fatalf("expected error for malformed PEM")
	}
}

func TestIsStaticPasswordPromptExcludesOtpChallenges(t *testing.T) {
	if !IsStaticPasswordPrompt("Password: ") || !IsStaticPasswordPrompt("alice@prod's password:") {
		t.Fatalf("expected standard PAM password prompts to match")
	}
	for _, otp := range []string{
		"One-time password (OATH) for 'alice': ",
		"OTP password:",
		"Verification code: ",
		"Duo passcode or option (1-3): ",
		"TOTP token: ",
	} {
		if IsStaticPasswordPrompt(otp) {
			t.Fatalf("must NOT auto-fill static password into OTP challenge %q", otp)
		}
	}
}
