package config_test

import (
	"strings"
	"testing"

	"github.com/keyrook/shellzero/core/pkg/config"
)

func TestTOMLRoundTrip(t *testing.T) {
	orig := config.Default()
	orig.FontFamily = "Commit Mono"
	orig.FontSize = 14.5
	orig.Theme = "tokyo-night"
	orig.ScrollbackLines = 10000
	orig.DefaultInputMode = "raw"
	orig.NormalizeNFC = true
	orig.EnableBiDi = false
	orig.KeepAliveSeconds = 45
	orig.ExtraKeys = []string{"Esc", "Tab", "Ctrl", "|"}

	raw := orig.MarshalTOML()
	parsed, err := config.ParseTOML(strings.NewReader(raw))
	if err != nil {
		t.Fatalf("ParseTOML failed: %v", err)
	}
	if parsed.FontFamily != orig.FontFamily ||
		parsed.FontSize != orig.FontSize ||
		parsed.Theme != orig.Theme ||
		parsed.ScrollbackLines != orig.ScrollbackLines ||
		parsed.DefaultInputMode != orig.DefaultInputMode ||
		parsed.NormalizeNFC != orig.NormalizeNFC ||
		parsed.EnableBiDi != orig.EnableBiDi ||
		parsed.KeepAliveSeconds != orig.KeepAliveSeconds ||
		len(parsed.ExtraKeys) != len(orig.ExtraKeys) {
		t.Fatalf("round-trip mismatch:\ngot:  %+v\nwant: %+v", parsed, orig)
	}
}

func TestOpenSSHConfigFirstMatchWins(t *testing.T) {
	sshCfgText := `
# Personal & work servers
Host mac-home
    HostName 192.168.1.10
    User phuong
    Port 2222
    IdentityFile ~/.ssh/id_ed25519_home
    ForwardAgent yes

Host *.prod.internal !bastion.prod.internal
    User deploy
    ProxyJump bastion.prod.internal
    IdentityFile ~/.ssh/id_prod

Host bastion.prod.internal
    HostName 203.0.113.5
    User ops
    Port 2200

Host *
    User fallback
    Port 22
    ServerAliveInterval 30
    IdentityFile ~/.ssh/id_default
`
	cfg, err := config.ParseSSHConfig(strings.NewReader(sshCfgText))
	if err != nil {
		t.Fatalf("ParseSSHConfig failed: %v", err)
	}

	mac := cfg.Resolve("mac-home")
	if mac.HostName != "192.168.1.10" || mac.User != "phuong" || mac.Port != 2222 || !mac.ForwardAgent || mac.ServerAliveInterval != 30 {
		t.Fatalf("unexpected mac-home resolution: %+v", mac)
	}
	if len(mac.IdentityFiles) != 2 || mac.IdentityFiles[0] != "~/.ssh/id_ed25519_home" {
		t.Fatalf("unexpected mac-home identity files: %v", mac.IdentityFiles)
	}

	api := cfg.Resolve("api.prod.internal")
	if api.User != "deploy" || api.ProxyJump != "bastion.prod.internal" || api.Port != 22 {
		t.Fatalf("unexpected api.prod.internal resolution: %+v", api)
	}

	bastion := cfg.Resolve("bastion.prod.internal")
	if bastion.User != "ops" || bastion.HostName != "203.0.113.5" || bastion.Port != 2200 || bastion.ProxyJump != "" {
		t.Fatalf("negated pattern failed for bastion: %+v", bastion)
	}

	aliases := cfg.HostAliases()
	if len(aliases) != 2 || aliases[0] != "mac-home" || aliases[1] != "bastion.prod.internal" {
		t.Fatalf("unexpected aliases: %v", aliases)
	}
}

func TestOpenSSHConfigForwardsAndProxyJumpNone(t *testing.T) {
	sshCfgText := `
Host direct-db
    HostName 10.10.0.5
    User db
    ProxyJump none
    LocalForward 127.0.0.1:15432 127.0.0.1:5432
    RemoteForward 127.0.0.1:9000 127.0.0.1:3000
    DynamicForward 127.0.0.1:1080

Host *
    ProxyJump jump.internal
`
	cfg, err := config.ParseSSHConfig(strings.NewReader(sshCfgText))
	if err != nil {
		t.Fatalf("ParseSSHConfig failed: %v", err)
	}
	db := cfg.Resolve("direct-db")
	if db.ProxyJump != "" {
		t.Fatalf("expected ProxyJump none to override wildcard, got %q", db.ProxyJump)
	}
	if len(db.LocalForwards) != 1 || db.LocalForwards[0] != "127.0.0.1:15432:127.0.0.1:5432" {
		t.Fatalf("unexpected LocalForwards: %v", db.LocalForwards)
	}
	if len(db.RemoteForwards) != 1 || db.RemoteForwards[0] != "127.0.0.1:9000:127.0.0.1:3000" {
		t.Fatalf("unexpected RemoteForwards: %v", db.RemoteForwards)
	}
	if len(db.DynamicForwards) != 1 || db.DynamicForwards[0] != "127.0.0.1:1080" {
		t.Fatalf("unexpected DynamicForwards: %v", db.DynamicForwards)
	}
}
