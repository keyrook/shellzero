// Package config loads and saves ShellZero's open plain-text configuration
// (config.toml) and parses standard OpenSSH ~/.ssh/config files.
package config

import (
	"bufio"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// Config holds ShellZero's user-editable, open-format settings.
type Config struct {
	FontFamily       string
	FontSize         float64
	Theme            string
	ScrollbackLines  int
	DefaultInputMode string // "compose" or "raw"
	NormalizeNFC     bool
	EnableBiDi       bool
	KeepAliveSeconds int
	ExtraKeys        []string
}

// Default returns ShellZero's sensible, fast, multilingual-safe defaults.
func Default() Config {
	return Config{
		FontFamily:       "JetBrains Mono",
		FontSize:         13.0,
		Theme:            "shellzero-dark",
		ScrollbackLines:  5000,
		DefaultInputMode: "compose",
		NormalizeNFC:     true,
		EnableBiDi:       true,
		KeepAliveSeconds: 30,
		ExtraKeys:        []string{"Esc", "Tab", "Ctrl", "Alt", "Up", "Down", "Left", "Right", "|", "/", "~", "-"},
	}
}

// ParseTOML reads a flat ShellZero config.toml stream, overlaying values onto Default().
func ParseTOML(r io.Reader) (Config, error) {
	cfg := Default()
	sc := bufio.NewScanner(r)
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(stripInlineComment(sc.Text()))
		if line == "" || strings.HasPrefix(line, "[") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			return cfg, fmt.Errorf("config.toml:%d: expected key = value", lineNo)
		}
		key := strings.TrimSpace(k)
		val := strings.TrimSpace(v)
		switch key {
		case "font_family":
			cfg.FontFamily = unquote(val)
		case "font_size":
			f, err := strconv.ParseFloat(val, 64)
			if err != nil || f <= 0 {
				return cfg, fmt.Errorf("config.toml:%d: invalid font_size %q", lineNo, val)
			}
			cfg.FontSize = f
		case "theme":
			cfg.Theme = unquote(val)
		case "scrollback_lines":
			n, err := strconv.Atoi(val)
			if err != nil || n < 0 {
				return cfg, fmt.Errorf("config.toml:%d: invalid scrollback_lines %q", lineNo, val)
			}
			cfg.ScrollbackLines = n
		case "default_input_mode":
			m := strings.ToLower(unquote(val))
			if m != "compose" && m != "raw" {
				return cfg, fmt.Errorf("config.toml:%d: default_input_mode must be compose or raw", lineNo)
			}
			cfg.DefaultInputMode = m
		case "normalize_nfc":
			b, err := strconv.ParseBool(val)
			if err != nil {
				return cfg, fmt.Errorf("config.toml:%d: invalid normalize_nfc %q", lineNo, val)
			}
			cfg.NormalizeNFC = b
		case "enable_bidi":
			b, err := strconv.ParseBool(val)
			if err != nil {
				return cfg, fmt.Errorf("config.toml:%d: invalid enable_bidi %q", lineNo, val)
			}
			cfg.EnableBiDi = b
		case "keepalive_seconds":
			n, err := strconv.Atoi(val)
			if err != nil || n < 0 {
				return cfg, fmt.Errorf("config.toml:%d: invalid keepalive_seconds %q", lineNo, val)
			}
			cfg.KeepAliveSeconds = n
		case "extra_keys":
			keys, err := parseStringArray(val)
			if err != nil {
				return cfg, fmt.Errorf("config.toml:%d: %w", lineNo, err)
			}
			cfg.ExtraKeys = keys
		}
	}
	if err := sc.Err(); err != nil {
		return cfg, err
	}
	return cfg, nil
}

// MarshalTOML renders Config as clean, human-editable TOML.
func (c Config) MarshalTOML() string {
	var b strings.Builder
	b.WriteString("# ShellZero configuration (open plain-text format)\n")
	fmt.Fprintf(&b, "font_family = %q\n", c.FontFamily)
	fmt.Fprintf(&b, "font_size = %.1f\n", c.FontSize)
	fmt.Fprintf(&b, "theme = %q\n", c.Theme)
	fmt.Fprintf(&b, "scrollback_lines = %d\n", c.ScrollbackLines)
	fmt.Fprintf(&b, "default_input_mode = %q\n", c.DefaultInputMode)
	fmt.Fprintf(&b, "normalize_nfc = %t\n", c.NormalizeNFC)
	fmt.Fprintf(&b, "enable_bidi = %t\n", c.EnableBiDi)
	fmt.Fprintf(&b, "keepalive_seconds = %d\n", c.KeepAliveSeconds)
	b.WriteString("extra_keys = [")
	for i, k := range c.ExtraKeys {
		if i > 0 {
			b.WriteString(", ")
		}
		fmt.Fprintf(&b, "%q", k)
	}
	b.WriteString("]\n")
	return b.String()
}

func stripInlineComment(line string) string {
	inQuotes := false
	escaped := false
	for i, r := range line {
		if escaped {
			escaped = false
			continue
		}
		if r == '\\' && inQuotes {
			escaped = true
			continue
		}
		if r == '"' {
			inQuotes = !inQuotes
			continue
		}
		if r == '#' && !inQuotes {
			return line[:i]
		}
	}
	return line
}

func unquote(s string) string {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		if u, err := strconv.Unquote(s); err == nil {
			return u
		}
	}
	if len(s) >= 2 && s[0] == '\'' && s[len(s)-1] == '\'' {
		return s[1 : len(s)-1]
	}
	return s
}

func parseStringArray(s string) ([]string, error) {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "[") || !strings.HasSuffix(s, "]") {
		return nil, fmt.Errorf("expected array [...]")
	}
	inner := strings.TrimSpace(s[1 : len(s)-1])
	if inner == "" {
		return nil, nil
	}
	parts := strings.Split(inner, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		item := unquote(strings.TrimSpace(p))
		if item != "" {
			out = append(out, item)
		}
	}
	return out, nil
}
