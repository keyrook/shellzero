package unicode

import (
	"unicode"

	"golang.org/x/text/unicode/bidi"
	"golang.org/x/text/unicode/norm"
)

// GraphemeStepFn matches vt.GraphemeWidth: given a rune slice, returns how many
// runes form the first grapheme cluster and its terminal column width (0..2).
type GraphemeStepFn func(runes []rune) (consumed int, width uint8)

// GraphemeCluster represents one indivisible user-perceived character with its
// byte range in the source string and its terminal column offset & width.
type GraphemeCluster struct {
	Text      string
	ByteStart int
	ByteEnd   int
	ColStart  int
	Width     uint8
}

// NormalizeNFC converts decomposed Unicode (such as macOS NFD Vietnamese text)
// into canonical composed UTF-8 (NFC).
func NormalizeNFC(s string) string {
	return norm.NFC.String(s)
}

// NormalizeNFD converts Unicode into decomposed form (useful in tests to verify
// rendering parity between macOS NFD and Linux NFC output).
func NormalizeNFD(s string) string {
	return norm.NFD.String(s)
}

// SplitGraphemes partitions s into indivisible grapheme clusters using stepFn
// (pass vt.GraphemeWidth for exact DEC Mode 2027 parity). Native mobile
// selection/copy uses these boundaries so users never slice a Vietnamese
// diacritic or Emoji ZWJ sequence in half.
func SplitGraphemes(s string, stepFn GraphemeStepFn) []GraphemeCluster {
	if s == "" {
		return nil
	}
	runes := []rune(s)
	// Map rune index -> byte offset in s.
	byteOffsets := make([]int, len(runes)+1)
	b := 0
	for i, r := range runes {
		byteOffsets[i] = b
		b += len(string(r))
	}
	byteOffsets[len(runes)] = len(s)

	if stepFn == nil {
		stepFn = func(rs []rune) (int, uint8) {
			if len(rs) == 0 {
				return 0, 0
			}
			return 1, 1
		}
	}

	var out []GraphemeCluster
	col := 0
	for i := 0; i < len(runes); {
		n, w := stepFn(runes[i:])
		if n <= 0 {
			n = 1
			w = 1
		}
		if i+n > len(runes) {
			n = len(runes) - i
		}
		bs := byteOffsets[i]
		be := byteOffsets[i+n]
		out = append(out, GraphemeCluster{
			Text:      s[bs:be],
			ByteStart: bs,
			ByteEnd:   be,
			ColStart:  col,
			Width:     w,
		})
		col += int(w)
		i += n
	}
	return out
}

// IsBoxDrawingOrPowerline reports whether r should be drawn geometrically by
// the native GPU renderer rather than via font glyphs, guaranteeing pixel-tight
// tmux/vim/btop borders at every zoom level.
func IsBoxDrawingOrPowerline(r rune) bool {
	switch {
	case r >= 0x2500 && r <= 0x257F: // Box Drawing
		return true
	case r >= 0x2580 && r <= 0x259F: // Block Elements
		return true
	case r >= 0x2800 && r <= 0x28FF: // Braille Patterns
		return true
	case r >= 0xE0B0 && r <= 0xE0D7: // Powerline & Powerline Extra
		return true
	default:
		return false
	}
}

// BiDiRun is a contiguous directional run on a single terminal line.
type BiDiRun struct {
	Text string
	RTL  bool
}

// BiDiLine holds the UAX #9 visual-order runs for a single line of text.
type BiDiLine struct {
	HasRTL    bool
	Visual    string
	VisualRun []BiDiRun
}

// AnalyzeBiDi runs Unicode UAX #9 (golang.org/x/text/unicode/bidi) on a single
// text segment (e.g., text between TUI box-drawing borders) so Arabic and Hebrew
// render legibly without scrambling surrounding box frames.
func AnalyzeBiDi(line string) BiDiLine {
	if line == "" {
		return BiDiLine{}
	}
	hasRTL := false
	for _, r := range line {
		if unicode.In(r, unicode.Arabic, unicode.Hebrew, unicode.Syriac, unicode.Thaana) {
			hasRTL = true
			break
		}
	}
	if !hasRTL {
		return BiDiLine{
			HasRTL:    false,
			Visual:    line,
			VisualRun: []BiDiRun{{Text: line, RTL: false}},
		}
	}

	var p bidi.Paragraph
	if _, err := p.SetString(line, bidi.DefaultDirection(bidi.LeftToRight)); err != nil {
		return BiDiLine{HasRTL: true, Visual: line, VisualRun: []BiDiRun{{Text: line, RTL: false}}}
	}
	ord, err := p.Order()
	if err != nil {
		return BiDiLine{HasRTL: true, Visual: line, VisualRun: []BiDiRun{{Text: line, RTL: false}}}
	}

	n := ord.NumRuns()
	runs := make([]BiDiRun, 0, n)
	var visual string
	for i := 0; i < n; i++ {
		r := ord.Run(i)
		txt := r.String()
		rtl := r.Direction() == bidi.RightToLeft
		if rtl {
			txt = reverseRunes(txt)
		}
		runs = append(runs, BiDiRun{Text: txt, RTL: rtl})
		visual += txt
	}
	return BiDiLine{
		HasRTL:    true,
		Visual:    visual,
		VisualRun: runs,
	}
}

func reverseRunes(s string) string {
	rs := []rune(s)
	for i, j := 0, len(rs)-1; i < j; i, j = i+1, j-1 {
		rs[i], rs[j] = rs[j], rs[i]
	}
	return string(rs)
}
