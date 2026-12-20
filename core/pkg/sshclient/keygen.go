package sshclient

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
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

func sanitizeKeyComment(comment string) (string, error) {
	c := strings.TrimSpace(comment)
	for _, r := range c {
		if r < 0x20 || r == 0x7f {
			return "", errors.New("sshclient: key comment must not contain control characters or newlines")
		}
	}
	return c, nil
}

// GenerateEd25519Key creates a new Ed25519 OpenSSH private key (unencrypted PEM
// intended to be stored inside iOS Keychain / Android Keystore) and its
// corresponding authorized_keys public key line plus SHA-256 fingerprint.
func GenerateEd25519Key(comment string) (*GeneratedKey, error) {
	cleanComment, err := sanitizeKeyComment(comment)
	if err != nil {
		return nil, err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("sshclient: generate ed25519 key: %w", err)
	}
	defer clear(priv)

	block, err := ssh.MarshalPrivateKey(priv, cleanComment)
	if err != nil {
		return nil, fmt.Errorf("sshclient: marshal private key: %w", err)
	}
	defer clear(block.Bytes)

	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		return nil, fmt.Errorf("sshclient: derive public key: %w", err)
	}
	pubLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub)))
	if cleanComment != "" {
		pubLine = pubLine + " " + cleanComment
	}
	pemBytes := pem.EncodeToMemory(block)
	pemStr := string(pemBytes)
	clear(pemBytes)

	return &GeneratedKey{
		PrivatePEM:  pemStr,
		PublicKey:   pubLine,
		Fingerprint: FingerprintSHA256(sshPub),
		KeyType:     sshPub.Type(),
	}, nil
}
