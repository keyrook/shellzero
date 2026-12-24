package config

import (
	"bufio"
	"io"
	"path/filepath"
	"strconv"
	"strings"
)

// SSHHostConfig represents the resolved OpenSSH parameters for a host alias.
type SSHHostConfig struct {
	Alias               string
	HostName            string
	User                string
	Port                int
	IdentityFiles       []string
	ProxyJump           string
	ForwardAgent        bool
	ServerAliveInterval int
	LocalForwards       []string
	RemoteForwards      []string
	DynamicForwards     []string
}

type sshHostBlock struct {
	patterns            []string
	hostName            string
	user                string
	port                int
	identityFiles       []string
	proxyJump           string
	proxyJumpSet        bool
	forwardAgent        *bool
	serverAliveInterval int
	localForwards       []string
	remoteForwards      []string
	dynamicForwards     []string
}

// SSHConfig holds parsed Host blocks from an OpenSSH ~/.ssh/config file.
type SSHConfig struct {
	blocks []sshHostBlock
}

// ParseSSHConfig parses a standard OpenSSH client config stream.
func ParseSSHConfig(r io.Reader) (*SSHConfig, error) {
	cfg := &SSHConfig{}
	var current *sshHostBlock
	skipMatch := false

	sc := bufio.NewScanner(r)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, val := splitSSHDirective(line)
		if key == "" {
			continue
		}
		lkey := strings.ToLower(key)

		if lkey == "match" {
			current = nil
			skipMatch = true
			continue
		}
		if lkey == "host" {
			skipMatch = false
			cfg.blocks = append(cfg.blocks, sshHostBlock{
				patterns: splitSSHFields(val),
			})
			current = &cfg.blocks[len(cfg.blocks)-1]
			continue
		}
		if skipMatch {
			continue
		}
		if current == nil {
			// Global directives before the first Host block apply to all hosts.
			cfg.blocks = append(cfg.blocks, sshHostBlock{patterns: []string{"*"}})
			current = &cfg.blocks[len(cfg.blocks)-1]
		}

		val = unquote(val)
		switch lkey {
		case "hostname":
			if current.hostName == "" {
				current.hostName = val
			}
		case "user":
			if current.user == "" {
				current.user = val
			}
		case "port":
			if current.port == 0 {
				if p, err := strconv.Atoi(val); err == nil && p > 0 && p <= 65535 {
					current.port = p
				}
			}
		case "identityfile":
			current.identityFiles = append(current.identityFiles, val)
		case "proxyjump":
			if !current.proxyJumpSet {
				current.proxyJumpSet = true
				if !strings.EqualFold(val, "none") {
					current.proxyJump = val
				}
			}
		case "forwardagent":
			if current.forwardAgent == nil {
				b := strings.EqualFold(val, "yes") || strings.EqualFold(val, "true")
				current.forwardAgent = &b
			}
		case "serveraliveinterval":
			if current.serverAliveInterval == 0 {
				if n, err := strconv.Atoi(val); err == nil && n >= 0 {
					current.serverAliveInterval = n
				}
			}
		case "localforward":
			if f := normalizeConfigForwardPair(val); f != "" {
				current.localForwards = append(current.localForwards, f)
			}
		case "remoteforward":
			if f := normalizeConfigForwardPair(val); f != "" {
				current.remoteForwards = append(current.remoteForwards, f)
			}
		case "dynamicforward":
			if f := strings.TrimSpace(val); f != "" {
				current.dynamicForwards = append(current.dynamicForwards, f)
			}
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return cfg, nil
}

// normalizeConfigForwardPair converts OpenSSH `LocalForward [bind:]port host:port`
// syntax (whitespace separated) into canonical `[bind:]port:host:port` form.
func normalizeConfigForwardPair(val string) string {
	fields := splitSSHFields(val)
	if len(fields) != 2 {
		return ""
	}
	return fields[0] + ":" + fields[1]
}

// Resolve applies OpenSSH's first-match-wins resolution across matching Host
// blocks (including wildcards and negated !patterns).
func (c *SSHConfig) Resolve(alias string) SSHHostConfig {
	res := SSHHostConfig{
		Alias:    alias,
		HostName: alias,
		Port:     22,
	}
	if c == nil {
		return res
	}
	setHostName := false
	setPort := false
	setProxyJump := false
	setForward := false
	setKeepAlive := false

	for _, b := range c.blocks {
		if !matchHostPatterns(alias, b.patterns) {
			continue
		}
		if !setHostName && b.hostName != "" {
			res.HostName = strings.ReplaceAll(b.hostName, "%h", alias)
			setHostName = true
		}
		if res.User == "" && b.user != "" {
			res.User = b.user
		}
		if !setPort && b.port > 0 {
			res.Port = b.port
			setPort = true
		}
		if len(b.identityFiles) > 0 {
			res.IdentityFiles = append(res.IdentityFiles, b.identityFiles...)
		}
		if !setProxyJump && b.proxyJumpSet {
			res.ProxyJump = b.proxyJump
			setProxyJump = true
		}
		if !setForward && b.forwardAgent != nil {
			res.ForwardAgent = *b.forwardAgent
			setForward = true
		}
		if !setKeepAlive && b.serverAliveInterval > 0 {
			res.ServerAliveInterval = b.serverAliveInterval
			setKeepAlive = true
		}
		if len(b.localForwards) > 0 {
			res.LocalForwards = append(res.LocalForwards, b.localForwards...)
		}
		if len(b.remoteForwards) > 0 {
			res.RemoteForwards = append(res.RemoteForwards, b.remoteForwards...)
		}
		if len(b.dynamicForwards) > 0 {
			res.DynamicForwards = append(res.DynamicForwards, b.dynamicForwards...)
		}
	}
	return res
}

// HostAliases returns explicit non-wildcard host aliases in definition order
// for populating the mobile connection picker.
func (c *SSHConfig) HostAliases() []string {
	if c == nil {
		return nil
	}
	seen := make(map[string]struct{})
	var aliases []string
	for _, b := range c.blocks {
		for _, p := range b.patterns {
			if strings.HasPrefix(p, "!") || strings.ContainsAny(p, "*?") {
				continue
			}
			if _, ok := seen[p]; !ok {
				seen[p] = struct{}{}
				aliases = append(aliases, p)
			}
		}
	}
	return aliases
}

func matchHostPatterns(alias string, patterns []string) bool {
	matched := false
	for _, pat := range patterns {
		if strings.HasPrefix(pat, "!") {
			if ok, _ := filepath.Match(pat[1:], alias); ok {
				return false
			}
			continue
		}
		if ok, _ := filepath.Match(pat, alias); ok {
			matched = true
		}
	}
	return matched
}

func splitSSHDirective(line string) (string, string) {
	for i, r := range line {
		if r == ' ' || r == '\t' || r == '=' {
			key := strings.TrimSpace(line[:i])
			rest := strings.TrimSpace(line[i+1:])
			rest = strings.TrimLeft(rest, "= \t")
			return key, rest
		}
	}
	return line, ""
}

func splitSSHFields(s string) []string {
	var fields []string
	var cur strings.Builder
	inQuotes := false
	for _, r := range s {
		switch {
		case r == '"':
			inQuotes = !inQuotes
		case (r == ' ' || r == '\t') && !inQuotes:
			if cur.Len() > 0 {
				fields = append(fields, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteRune(r)
		}
	}
	if cur.Len() > 0 {
		fields = append(fields, cur.String())
	}
	return fields
}
