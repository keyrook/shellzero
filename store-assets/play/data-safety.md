# Google Play Data Safety — ShellZero (`com.keyrook.shellzero`)

Verified against source code (`android/app/`, `core/cmd/shellzero-mobile/`, `core/pkg/sshclient/`).

## Overview Answers

1. **Does your app collect or share any of the required user data types?**
   - **No**
2. **Are all of the user data types collected by your app encrypted in transit?**
   - Not applicable (no data collected or transmitted to Keyrook or any third-party SDK). All user-initiated SSH connections use SSH2 transport encryption directly between the user's device and the user's own remote servers.
3. **Do you provide a way for users to request that their data is deleted?**
   - Not applicable (no user account or server-side user data exists). All local settings, host profiles, `known_hosts`, snippets, and Android Keystore encrypted SSH private keys can be deleted in-app or by clearing app storage / uninstalling.

## Technical Verification Checklist

- **Third-party analytics / crash / ad SDKs:** None. Only `androidx.core:core-ktx`, `androidx.appcompat:appcompat`, `androidx.activity:activity-ktx`, and `androidx.biometric:biometric`.
- **Network calls:** Zero calls to Keyrook servers or any third-party endpoint. `INTERNET` is used solely to connect directly to user-entered SSH2 hosts.
- **Passwords / passphrases / 2FA codes:** Held strictly in volatile RAM during the active SSH handshake and cleared immediately on connect, error, cancel, or close. Never written to `SharedPreferences`, disk, or logs.
- **SSH private keys:** Encrypted at rest in local `SharedPreferences` via Android Keystore `AES-256-GCM` (optional `BIOMETRIC_STRONG` hardware binding), excluded from Android cloud backup and device-to-device transfer (`allowBackup="false"`, `data_extraction_rules.xml`, `backup_rules.xml`).
- **Logs / clipboard:** Release stderr logging is disabled (`FLAG_DEBUGGABLE` gated); OSC 52 remote clipboard writes are disabled by default and strictly opt-in; session log export writes only to app-private cache on explicit user action and shares via `FileProvider`.
