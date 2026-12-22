# ShellZero Privacy Policy

_Last updated: December 22, 2026_

**ShellZero** (`SSH Terminal - ShellZero` browser extension and `ShellZero` native Android app, `com.keyrook.shellzero`) is an open-source terminal and SSH client published by **Keyrook** (BRICK IT ALL LLC).

## Summary

- **Zero data collection:** ShellZero does not collect, track, log, sell, or transmit your terminal input, terminal output, commands, SSH hostnames, SSH keys, passwords, passphrases, 2FA codes, device identifiers, crash telemetry, or analytics to Keyrook or any third party.
- **No account required:** You never need a Keyrook account or any third-party login to use ShellZero.
- **Passwords, passphrases, and 2FA codes are never stored:** If you enter an SSH password, private key passphrase, jump-host password, or keyboard-interactive verification code, it is held in memory only for that connection attempt and cleared immediately afterward. It is never written to storage or disk.
- **Direct connections only:** SSH connections go directly from your device to the SSH servers you choose. Keyrook never relays, proxies, or inspects your terminal traffic.

## Native Android App (`com.keyrook.shellzero`)

### What stays locally on your device

ShellZero for Android stores its configuration strictly in private app-scoped storage on your device (`SharedPreferences` and app-private files), excluded from Android cloud backups and device-to-device transfers (`allowBackup="false"`, `dataExtractionRules`, `fullBackupContent`):

- **SSH private keys:** Generated Ed25519 keys or imported OpenSSH/PEM private keys are encrypted at rest using **Android Keystore AES-256-GCM**. If you enable Biometric Key Lock, keys are bound to `BIOMETRIC_STRONG` hardware authentication via Android's `BiometricPrompt`.
- **Saved SSH host profiles:** Labels, hostnames, ports, usernames, optional ProxyJump specs, optional port-forwarding rules (`-L`/`-R`/`-D`), key references, and accent colors — never passwords or passphrases.
- **Trusted host fingerprints (`known_hosts`):** Saved locally in app-private storage (`home/.ssh/known_hosts`) for TOFU verification, host-key-change (MITM) warnings, and in-app fingerprint management.
- **Preferences & snippets:** Selected theme, accent color, font size, cursor style, input mode (IME/RAW), privacy screen setting (`FLAG_SECURE`), keep-screen-awake setting (`FLAG_KEEP_SCREEN_ON`), OSC 52 opt-in, and your saved command snippets.

### Android permissions & system features

- **Internet (`INTERNET`):** Used exclusively to establish direct SSH2 connections to the hosts you enter. ShellZero makes zero background calls to Keyrook or third-party servers.
- **Foreground Service (`FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`) & Notifications (`POST_NOTIFICATIONS`):** Started **only while you have an active SSH2 connection** so Android keeps your live remote shell running when you switch apps, with an ongoing notification and one-tap **Disconnect All** control. Not used for local/offline tabs.
- **Biometrics (Android `BiometricPrompt`):** Used locally only when you enable Biometric Key Lock to seal or unlock encrypted SSH private keys. ShellZero never sees or stores biometric data.
- **File import, SFTP transfers & session log export:** Key file import, `~/.ssh/config` import, and SFTP upload/download use Android's Storage Access Framework (`ACTION_OPEN_DOCUMENT` / `ACTION_CREATE_DOCUMENT`) with zero broad storage permissions — ShellZero accesses only the specific files you choose. Active SFTP transfers and exported logs stage temporarily inside app-private cache (`cache/sftp_stage/`, `cache/exports/`) and are deleted automatically after completion or cancellation.
- **SSH Port Forwarding (`-L` / `-R` / `-D`):** Local and dynamic SOCKS5 tunnels bind strictly to device loopback (`127.0.0.1` / `::1`) so they are never exposed to external Wi-Fi or LAN networks. As with standard OpenSSH on desktop and Android, other local apps running on your same device can connect to active loopback tunnel ports until you stop the tunnel or close the SSH session.

### Deleting your data on Android

Because all data lives exclusively on your device, you can delete individual SSH hosts, SSH keys, or snippets inside the app at any time, or remove all local data permanently by clearing app storage in Android Settings or uninstalling ShellZero.

## Browser Extension (`SSH Terminal - ShellZero`)

### What stays locally on your computer

ShellZero uses `chrome.storage.local` (or `browser.storage.local`) solely on your own machine to remember your preferences:

- Selected UI language (52 languages), color theme, accent color, font family, font size, line height, padding, cursor style, input mode (IME/RAW), and floating window layout.
- Saved Snippets & Macros that you create.
- Pinned & recent SSH host labels/hostnames/ports/usernames/key paths (never passwords or private key contents).

An ephemeral random nonce is stored in `chrome.storage.session` solely to prevent unauthorized websites from framing ShellZero's internal terminal page.

### Optional local host bridge (`shellzero-host`)

Browsers sandbox local processes and raw TCP sockets. If you optionally install the open-source `shellzero-host` binary on your own computer:

- ShellZero communicates exclusively with `shellzero-host` on your own machine via browser Native Messaging (`com.keyrook.shellzero.host`) or a loopback-only WebSocket (`127.0.0.1` with a per-launch random token).
- SSH connections go directly from your machine to the SSH servers you choose, using your own `~/.ssh/config`, SSH Agent, and `~/.ssh/known_hosts`. Keyrook never sits in the middle of your connections.

### Optional Floating Bubble permission

If you opt in to the Floating Bubble feature, ShellZero requests optional `http://*/*` and `https://*/*` host permission solely to render the draggable floating terminal overlay inside a closed Shadow DOM on web pages you visit. ShellZero does not read, inspect, modify, or transmit any webpage DOM content, form inputs, cookies, or URLs.

## Open Source & Contact

ShellZero is MIT open-source software — you can inspect every line of code at <https://github.com/keyrook/shellzero>.

Questions or security reports: <mailto:hello@keyrook.com> or <https://keyrook.com/contact/>
