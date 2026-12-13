# ShellZero Privacy Policy

_Last updated: December 13, 2026_

**ShellZero** (`SSH Terminal - ShellZero`) is an open-source terminal and SSH client published by **Keyrook** (BRICK IT ALL LLC).

## Summary

- **Zero data collection:** ShellZero does not collect, track, log, sell, or transmit your terminal input, terminal output, commands, SSH hostnames, SSH keys, passwords, browsing history, or analytics to Keyrook or any third party.
- **No account required:** You never need a Keyrook account or any third-party login to use ShellZero.
- **Passwords are never stored:** If you type an SSH password into the Quick SSH Connect form, it is sent once to your local `shellzero-host` bridge for that session and immediately cleared from memory. It is never written to browser storage or disk.

## What Stays Locally on Your Device

ShellZero uses `chrome.storage.local` (or `browser.storage.local`) solely on your own machine to remember your preferences:

- Selected UI language (52 languages), color theme, accent color, font family, font size, line height, padding, cursor style, input mode (IME/RAW), and floating window layout.
- Saved Snippets & Macros that you create.
- Pinned & recent SSH host labels/hostnames/ports/usernames/key paths (never passwords or private key contents).

An ephemeral random nonce is stored in `chrome.storage.session` solely to prevent unauthorized websites from framing ShellZero's internal terminal page.

## Optional Local Host Bridge (`shellzero-host`)

Browsers sandbox local processes and raw TCP sockets. If you optionally install the open-source `shellzero-host` binary on your own computer:

- ShellZero communicates exclusively with `shellzero-host` on your own machine via browser Native Messaging (`com.keyrook.shellzero.host`) or a loopback-only WebSocket (`127.0.0.1` with a per-launch random token).
- SSH connections go directly from your machine to the SSH servers you choose, using your own `~/.ssh/config`, SSH Agent, and `~/.ssh/known_hosts`. Keyrook never sits in the middle of your connections.

## Optional Floating Bubble Permission

If you opt in to the Floating Bubble feature, ShellZero requests optional `http://*/*` and `https://*/*` host permission solely to render the draggable floating terminal overlay inside a closed Shadow DOM on web pages you visit. ShellZero does not read, inspect, modify, or transmit any webpage DOM content, form inputs, cookies, or URLs.

## Open Source & Contact

ShellZero is MIT open-source software — you can inspect every line of code yourself.

Questions or security reports: <https://keyrook.com/contact/>
