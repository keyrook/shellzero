package session_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/keyrook/shellzero/core/pkg/session"
	sgunicode "github.com/keyrook/shellzero/core/pkg/unicode"
	"github.com/keyrook/shellzero/core/pkg/vt"
)

type corpusFile struct {
	Version int          `json:"version"`
	Cases   []corpusCase `json:"cases"`
}

type corpusCase struct {
	ID            string `json:"id"`
	Script        string `json:"script"`
	Text          string `json:"text"`
	ExpectedWidth int    `json:"expected_width"`
	ExpectRTL     bool   `json:"expect_rtl"`
}

func loadMultilingualCorpus(t *testing.T) corpusFile {
	t.Helper()
	p := filepath.Join("..", "..", "..", "tests", "multilingual", "corpus.json")
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read corpus %s: %v", p, err)
	}
	var c corpusFile
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatalf("unmarshal corpus: %v", err)
	}
	return c
}

func TestMultilingualGoldenCorpusInGhosttyVT(t *testing.T) {
	corpus := loadMultilingualCorpus(t)
	if len(corpus.Cases) == 0 {
		t.Fatal("empty multilingual corpus")
	}

	for _, tc := range corpus.Cases {
		t.Run(tc.ID, func(t *testing.T) {
			// 1. Check Ghostty Mode 2027 width matches golden expectation.
			if gotW := vt.StringWidth(tc.Text); gotW != tc.ExpectedWidth {
				t.Errorf("[%s] vt.StringWidth(%q) = %d, want %d", tc.Script, tc.Text, gotW, tc.ExpectedWidth)
			}

			// 2. Check BiDi detection matches expectation.
			if bi := sgunicode.AnalyzeBiDi(tc.Text); bi.HasRTL != tc.ExpectRTL {
				t.Errorf("[%s] AnalyzeBiDi.HasRTL = %v, want %v", tc.Script, bi.HasRTL, tc.ExpectRTL)
			}

			// 3. Feed into live libghostty-vt terminal and verify cursor advances
			//    by the exact expected column count (zero cursor drift!).
			sess, err := session.New(80, 24, nil, session.Callbacks{})
			if err != nil {
				t.Fatalf("session.New: %v", err)
			}
			defer sess.Close()

			if err := sess.Feed([]byte(tc.Text)); err != nil {
				t.Fatalf("Feed: %v", err)
			}

			cx, cy, _, err := sess.Terminal().Cursor()
			if err != nil {
				t.Fatalf("Cursor: %v", err)
			}
			if int(cx) != tc.ExpectedWidth || cy != 0 {
				t.Errorf("[%s] cursor after Feed = (%d,%d), want (%d,0)", tc.Script, cx, cy, tc.ExpectedWidth)
			}

			// 4. Verify PlainText preserves the exact UTF-8 content without corruption.
			plain, err := sess.PlainText(true, true)
			if err != nil {
				t.Fatalf("PlainText: %v", err)
			}
			if plain != tc.Text {
				t.Errorf("[%s] PlainText mismatch:\ngot:  %q (%x)\nwant: %q (%x)", tc.Script, plain, []byte(plain), tc.Text, []byte(tc.Text))
			}

			// 5. Verify byte-by-byte streaming (simulating worst-case mobile 4G
			//    TCP fragmentation splitting UTF-8 codepoints mid-sequence).
			sessFrag, err := session.New(80, 24, nil, session.Callbacks{})
			if err != nil {
				t.Fatalf("session.New frag: %v", err)
			}
			defer sessFrag.Close()

			raw := []byte(tc.Text)
			for i := 0; i < len(raw); i++ {
				if err := sessFrag.Feed(raw[i : i+1]); err != nil {
					t.Fatalf("frag Feed byte %d: %v", i, err)
				}
			}
			plainFrag, err := sessFrag.PlainText(true, true)
			if err != nil {
				t.Fatalf("frag PlainText: %v", err)
			}
			if plainFrag != tc.Text {
				t.Errorf("[%s] fragmented UTF-8 stream corrupted output:\ngot:  %q\nwant: %q", tc.Script, plainFrag, tc.Text)
			}
		})
	}
}

func TestVietnameseNFCAndNFDCellByCellParity(t *testing.T) {
	nfc := "Nguyễn Thị Mỹ Phượng — ệ ữ ắ ộ ự"
	nfd := sgunicode.NormalizeNFD(nfc)

	sNFC, err := session.New(60, 10, nil, session.Callbacks{})
	if err != nil {
		t.Fatal(err)
	}
	defer sNFC.Close()

	sNFD, err := session.New(60, 10, nil, session.Callbacks{})
	if err != nil {
		t.Fatal(err)
	}
	defer sNFD.Close()

	_ = sNFC.Feed([]byte(nfc))
	_ = sNFD.Feed([]byte(nfd))

	snapNFC, err := sNFC.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	snapNFD, err := sNFD.Snapshot()
	if err != nil {
		t.Fatal(err)
	}

	if snapNFC.Cursor.X != snapNFD.Cursor.X {
		t.Fatalf("cursor drift between NFC(%d) and NFD(%d)", snapNFC.Cursor.X, snapNFD.Cursor.X)
	}

	rowNFC := snapNFC.Grid[0].Cells
	rowNFD := snapNFD.Grid[0].Cells
	for col := 0; col < int(snapNFC.Cursor.X); col++ {
		if rowNFC[col].Wide != rowNFD[col].Wide {
			t.Fatalf("col %d wide mismatch: NFC=%d NFD=%d", col, rowNFC[col].Wide, rowNFD[col].Wide)
		}
		if sgunicode.NormalizeNFC(rowNFD[col].Grapheme) != rowNFC[col].Grapheme {
			t.Fatalf("col %d grapheme mismatch: NFC=%q NFD=%q", col, rowNFC[col].Grapheme, rowNFD[col].Grapheme)
		}
	}
}

func TestAlignedMultilingualTUITableAndTrueColor(t *testing.T) {
	sess, err := session.New(40, 10, nil, session.Callbacks{})
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()

	// All 4 content rows must align their closing '│' at exact column 21.
	// Inner width = 20 cells.
	table := strings.Join([]string{
		"┌────────────────────┐",
		"│\x1b[1;38;2;255;128;64mTiếng Việt: ệ ữ ắ ộ \x1b[0m│",
		"│中文 日本語 한국어  │",
		"│Emoji: 👨‍👩‍👧‍👦 🇻🇳 👍🏽     │",
		"└────────────────────┘",
	}, "\r\n")

	if err := sess.Feed([]byte(table)); err != nil {
		t.Fatal(err)
	}

	snap, err := sess.Snapshot()
	if err != nil {
		t.Fatal(err)
	}

	for r := 0; r < 5; r++ {
		rightBorderCol := 21
		cell := snap.Grid[r].Cells[rightBorderCol]
		want := "│"
		if r == 0 {
			want = "┐"
		} else if r == 4 {
			want = "┘"
		}
		if cell.Grapheme != want {
			t.Errorf("row %d misaligned right border at col %d: got %q, want %q", r, rightBorderCol, cell.Grapheme, want)
		}
	}

	// Verify TrueColor RGB + Bold on Vietnamese row cell 1 ('T').
	styledCell := snap.Grid[1].Cells[1]
	if !styledCell.Style.Bold || !styledCell.Style.HasFG || styledCell.Style.FG != (vt.RGB{R: 255, G: 128, B: 64}) {
		t.Errorf("expected bold RGB(255,128,64), got %+v", styledCell.Style)
	}
}

func TestDesktopFeaturesAltScreenTitleModesAndReflow(t *testing.T) {
	var titles []string
	sess, err := session.New(40, 12, nil, session.Callbacks{
		OnTitle: func(title string) {
			titles = append(titles, title)
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()

	// 1. Primary text + OSC 2 title
	_ = sess.Feed([]byte("\x1b]2;ShellZero — Tiếng Việt\x07Xin chào ShellZero từ điện thoại với tiếng Việt đầy đủ dấu!"))
	if len(titles) == 0 || titles[len(titles)-1] != "ShellZero — Tiếng Việt" {
		t.Fatalf("OSC title callback missed: %v", titles)
	}

	// 2. Alternate screen (vim/btop/tmux) preserves primary screen
	_ = sess.Feed([]byte("\x1b[?1049hALT SCREEN CONTENT"))
	scr, err := sess.Terminal().ActiveScreen()
	if err != nil || scr != vt.ScreenAlternate {
		t.Fatalf("expected ScreenAlternate, got %v (err=%v)", scr, err)
	}
	_ = sess.Feed([]byte("\x1b[?1049l"))
	scr, _ = sess.Terminal().ActiveScreen()
	if scr != vt.ScreenPrimary {
		t.Fatalf("expected return to ScreenPrimary, got %v", scr)
	}

	// 3. Synchronized output (Mode 2026) and Bracketed paste (Mode 2004)
	_ = sess.Feed([]byte("\x1b[?2004h\x1b[?2026h"))
	if bp, err := sess.Terminal().Mode(vt.ModeBracketedPaste, false); err != nil || !bp {
		t.Fatalf("expected bracketed paste ON, got %v (err=%v)", bp, err)
	}
	if syncOut, err := sess.Terminal().Mode(vt.ModeSynchronizedOut, false); err != nil || !syncOut {
		t.Fatalf("expected synchronized output ON, got %v (err=%v)", syncOut, err)
	}

	// 4. Rotate phone portrait (40 cols) -> landscape (80 cols) -> reflows wrapped Vietnamese line into 1 line.
	if err := sess.Resize(80, 12, 10, 20); err != nil {
		t.Fatalf("Resize: %v", err)
	}
	plain, err := sess.PlainText(false, true)
	if err != nil {
		t.Fatalf("PlainText after resize: %v", err)
	}
	wantLine := "Xin chào ShellZero từ điện thoại với tiếng Việt đầy đủ dấu!"
	if strings.TrimSpace(plain) != wantLine {
		t.Fatalf("reflow after portrait->landscape resize failed:\ngot:  %q\nwant: %q", plain, wantLine)
	}
}
