package sshclient

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"fmt"
	"strings"

	"golang.org/x/crypto/ssh"
)

// GeneratedKey holds a freshly generated OpenSSH Ed25519 key pair.
type GeneratedKey struct {
	PrivatePEM  string `json:"private_pem"`
	PublicKey   string `json:"public_key"`
	Fingerprint string `json:"fingerprint"`
	KeyType     string `json:"key_type"`
}

// GenerateEd25519Key creates a new Ed25519 OpenSSH private key (unencrypted PEM
// intended to be stored inside iOS Keychain / Android Keystore) and its
// corresponding authorized_keys public key line plus SHA-256 fingerprint.
func GenerateEd25519Key(comment string) (*GeneratedKey, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("sshclient: generate ed25519 key: %w", err)
	}
	block, err := ssh.MarshalPrivateKey(priv, strings.TrimSpace(comment))
	if err != nil {
		return nil, fmt.Errorf("sshclient: marshal private key: %w", err)
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		return nil, fmt.Errorf("sshclient: derive public key: %w", err)
	}
	pubLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub)))
	if c := strings.TrimSpace(comment); c != "" {
		pubLine = pubLine + " " + c
	}
	return &GeneratedKey{
		PrivatePEM:  string(pem.EncodeToMemory(block)),
		PublicKey:   pubLine,
		Fingerprint: FingerprintSHA256(sshPub),
		KeyType:     sshPub.Type(),
	}, nil
}
