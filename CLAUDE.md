# Working rules for ShellZero

ShellZero is a standalone, open-source (MIT) mobile terminal for iOS and Android,
published publicly under Keyrook (BRICK IT ALL LLC) with zero Keyrook account
or ecosystem lock-in.

## Stay inside the project

- Keep all source, scripts, downloaded vendor archives, and temporary outputs
  inside `shellzero/`. Put temporary files in `.tmp/` (gitignored).
- Keep local dev footprint lightweight (target macOS dev machine has 16 GB RAM
  and limited free SSD space): avoid unnecessary toolchains, emulators, or
  multi-gigabyte local build caches; offload multi-arch mobile release builds
  to GitHub Actions CI.

## Core engineering invariants

- **No WebView for terminal rendering.** Terminal emulation uses `libghostty-vt`
  (MIT, stable C ABI); networking/sessions use Go; UI/IME/text shaping stay
  native Swift (iOS) and Kotlin (Android).
- **Multilingual correctness is non-negotiable.** Every change touching VT,
  Unicode width, IME pre-edit, or session I/O must pass `tests/multilingual/`.
- **Honest about platform limits.** Document Android (W^X / 16 KB page size /
  Play Store vs F-Droid) and iOS (App Store sandbox / WASI local shell) cleanly
  with zero hype.

## Working with the owner

- Reply in Vietnamese unless writing code/docs/commits.
- Never claim tests pass without running them.
- Get explicit owner confirmation before any public release, store upload,
  or git push to a remote.
