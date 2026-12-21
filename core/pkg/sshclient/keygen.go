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

// InspectedKey describes a validated user-imported OpenSSH/PEM private key.
type InspectedKey struct {
	KeyType     string `json:"key_type"`
	Fingerprint string `json:"fingerprint"`
	PublicKey   string `json:"public_key"`
	Encrypted   bool   `json:"encrypted"`
}

// InspectPrivateKey validates PEM bytes (optionally unlocking with passphrase)
// and returns key type, SHA-256 fingerprint, public key, and whether the key is
// passphrase-protected.
func InspectPrivateKey(pemBytes, passphrase []byte) (*InspectedKey, error) {
	trimmed := strings.TrimSpace(string(pemBytes))
	if trimmed == "" {
		return nil, errors.New("sshclient: private key is empty")
	}
	raw := []byte(trimmed)
	defer clear(raw)

	var (
		signer ssh.Signer
		err    error
	)
	if len(passphrase) > 0 {
		signer, err = ssh.ParsePrivateKeyWithPassphrase(raw, passphrase)
		if err != nil {
			// If the user supplied a passphrase for an unencrypted key, fall back
			// gracefully to parsing without passphrase rather than rejecting a valid key.
			if plainSigner, plainErr := ssh.ParsePrivateKey(raw); plainErr == nil {
				pub := plainSigner.PublicKey()
				return &InspectedKey{
					KeyType:     pub.Type(),
					Fingerprint: FingerprintSHA256(pub),
					PublicKey:   strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
					Encrypted:   false,
				}, nil
			}
			return nil, fmt.Errorf("sshclient: unlock private key: %w", err)
		}
		pub := signer.PublicKey()
		return &InspectedKey{
			KeyType:     pub.Type(),
			Fingerprint: FingerprintSHA256(pub),
			PublicKey:   strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
			Encrypted:   true,
		}, nil
	}

	signer, err = ssh.ParsePrivateKey(raw)
	if err != nil {
		var pm *ssh.PassphraseMissingError
		if errors.As(err, &pm) {
			info := &InspectedKey{
				KeyType:   "encrypted-key",
				Encrypted: true,
			}
			if pm.PublicKey != nil {
				info.KeyType = pm.PublicKey.Type()
				info.Fingerprint = FingerprintSHA256(pm.PublicKey)
				info.PublicKey = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pm.PublicKey)))
			}
			return info, nil
		}
		return nil, fmt.Errorf("sshclient: invalid private key: %w", err)
	}
	pub := signer.PublicKey()
	return &InspectedKey{
		KeyType:     pub.Type(),
		Fingerprint: FingerprintSHA256(pub),
		PublicKey:   strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
		Encrypted:   false,
	}, nil
}
