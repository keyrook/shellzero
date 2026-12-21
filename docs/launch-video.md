# ShellZero for Android — Launch Film Publishing Kit (YouTube & Google Play)

> **Trạng thái:** Đã xuất bản **Public** trên kênh YouTube `@keyrook-com` ngày 21/12/2026 và đã gắn vào **13/13 ngôn ngữ trên Google Play** (edit `08302837287815764990`, 22/12/2026):
> - **Google Play Store (LIVE):** `https://play.google.com/store/apps/details?id=com.keyrook.shellzero`
> - **YouTube URL:** `https://www.youtube.com/watch?v=QxUe--BQDZg` (`https://youtu.be/QxUe--BQDZg`)
> - **Self-hosted trên website:** `https://keyrook.com/shellzero/#android` (`https://keyrook.com/shellzero/shellzero-android.mp4`)

## Files in `.tmp/launch-film/publish/`

| File | Mục đích |
| --- | --- |
| `shellzero-android.mp4` | Bản master `1920×1080` · `60fps` · H.264 High + AAC 48kHz (`-14 LUFS`, `~51s`) — tải lên YouTube `@keyrook-com` và self-host trên `keyrook.com/shellzero/` |
| `thumbnail-1280x720.png` | Ảnh thu nhỏ YouTube & Google Play (`1280×720`) |
| `shellzero-android-poster.png` | Ảnh bìa khung `1920×1080` cho trình phát `<video>` trên `keyrook.com/shellzero/` |
| `captions/shellzero-android.{en,vi,ja,ko,de,es,fr}.srt` | Phụ đề khớp thời gian để tải lên YouTube Studio (7 ngôn ngữ) |
| `captions/shellzero-android.{en,vi,ja,ko,de,es,fr}.vtt` | Phụ đề WebVTT cho `<video>` trên `keyrook.com/shellzero/` |

---

## 1. YouTube Studio (`https://www.youtube.com/@keyrook-com` · Chrome `Profile 12`)

### Title
```
ShellZero for Android — A real SSH2 terminal, built in Go
```

### Description
```
ShellZero brings a real, native SSH2 terminal to Android — built on a compiled Go core with zero WebView lag.

Connect straight from your phone to any Linux or BSD server with Ed25519 keys, ProxyJump, and hands-on TOFU host-key verification. Switch to any other app without dropping your live SSH2 socket, and end active sessions in one tap from the notification shade.

• Native SSH2 client (Ed25519, RSA, ECDSA, ProxyJump & 2FA prompts)
• Fast native terminal rendering — crisp ANSI color, full Unicode & global IME
• Live background session continuity with one-tap Disconnect All
• 10 curated themes (Keyrook Night, Paper, OLED Black, Tokyo Night, Dracula, Catppuccin & more)
• Custom accents, pinch-to-zoom, session log export & RAW mode for vim, neovim and tmux
• No accounts. No cloud relay. No tracking. MIT open source and free forever.

Google Play: https://play.google.com/store/apps/details?id=com.keyrook.shellzero
Website: https://keyrook.com/shellzero/
Source code: https://github.com/keyrook/shellzero
Privacy policy: https://keyrook.com/shellzero/privacy/

ShellZero, by Keyrook.
```

### Tags
```
ssh client android, android terminal, ssh2 terminal, mobile devops, open source ssh, linux terminal android, ed25519 ssh, proxyjump, keyrook, shellzero
```

### YouTube Settings Checklist (bắt buộc cho Google Play)
- **Thumbnail:** Upload `thumbnail-1280x720.png`
- **Audience:** No, it's not made for kids
- **Altered content:** No (real captured ShellZero screens, standard ElevenLabs stock voice, original instrumental)
- **Category:** Science & Technology
- **License:** Standard YouTube License · **Allow embedding: ON** (Google Play yêu cầu bật)
- **Monetization:** **Off** (Google Play không cho phép video quảng cáo)
- **Subtitles:** Upload `captions/shellzero-android.en.srt` (With timing) + thêm `vi`, `ja`, `ko`, `de`, `es`, `fr`
- **Visibility:** **Public** (hoặc **Unlisted** nếu muốn test link trước)

---

## 2. Google Play Console (`com.keyrook.shellzero`)

Sau khi app được duyệt & có link YouTube dạng `https://www.youtube.com/watch?v=...`:
- Vào **Grow users → Store presence → Main store listing → Graphics → Video**
- Dán đúng URL `https://www.youtube.com/watch?v=...` (không dùng `youtu.be`, không thêm tham số `&t=`).

---

## 3. Website `keyrook.com/shellzero/`

Khi chuẩn bị publish lên live `keyrook.com`:
1. Tạo no-Worker Cloudflare route `keyrook.com/shellzero/shellzero-android.mp4` trên Zone `267ac86a93ead530462d268eafd1129b` (để A2 Hosting trả về HTTP `206` byte-range chuẩn cho Safari).
2. Upload `public/shellzero/shellzero-android.mp4` lên A2 Hosting `~/keyrook.com/shellzero/shellzero-android.mp4`.
3. Chạy `npm run build && npm test && npm run check`, đẩy `master` + `master:live`, và xác minh `npm run check:live`.
