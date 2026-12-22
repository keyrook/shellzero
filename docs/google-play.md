# Google Play Release Guide — ShellZero (`com.keyrook.shellzero`)

This guide documents how **ShellZero** (`com.keyrook.shellzero`) meets Google Play's policies, how signed Release `.aab` bundles are built and verified online on GitHub Actions, and the exact answers for every Play Console form under **BRICK IT ALL LLC** (Organisation account).

> **Live on Google Play:** Published under **BRICK IT ALL LLC** (`developerId: 7116158950650136655`, App ID `4975763609595918812`) at **`https://play.google.com/store/apps/details?id=com.keyrook.shellzero`**.
> - **`0.2.0` (`versionCode = 200`):** Submitted to **Production** (`status: completed`) on **2026-12-22** via Android Publisher API (edit `15120120109588893633`, signed AAB SHA-256 `c9fb5fcbb89350f285adb4936c8347d07333e5705549b04fec2d4f7ea930a66f`, GitHub Actions run `50959473109`, R8 `mapping.txt` attached, localized release notes across all 13 listings). Adds native SFTP file browser/transfers (SAF, zero storage permissions), SSH port forwarding (`-L`/`-R`/`-D` SOCKS5 + CLI flags), one-tap Reconnect banner, Known Hosts manager, SSH host search, `~/.ssh/config` import, and Keep Screen Awake.
> - **`0.1.0` (`versionCode = 100`):** Initial Production release approved and live on **2026-12-22** (178 countries/regions, 13 localized listings, promo video `https://www.youtube.com/watch?v=QxUe--BQDZg` attached to all 13 listings via API, live privacy policy at `https://keyrook.com/shellzero/privacy/`).

## Policy & Technical Compliance Summary

| Requirement | Status | Verification |
| --- | --- | --- |
| **Target API (Android 16 / API 36)** | `compileSdk = 36`, `targetSdk = 36`, `minSdk = 26` | Verified by `scripts/verify-android-release.sh` |
| **App Bundle (`.aab`) + Play App Signing** | Signed with RSA-4096 PKCS12 upload key (`CN=BRICK IT ALL LLC`), SHA-256 pinned in `android/upload-certificate.sha256` | Built & verified online via `.github/workflows/android-release.yml` |
| **64-bit & 16 KB ELF Page Alignment** | Go `libshellzero_core.so` (`arm64-v8a`, `x86_64`) built with `-R 65536` / `-R 16384`, `useLegacyPackaging = true` | Verified per-segment `PT_LOAD` alignment in `scripts/build-android.sh` |
| **Foreground Service (`specialUse`)** | Promoted **ONLY while an active SSH2 session (`kind == "ssh"`) is open**; never on cold launch for local/playground tabs; immediate demotion on last SSH close; runtime `POST_NOTIFICATIONS` requested on API 33+ | Verified on Android 15 Pixel 6 Emulator |
| **Backup & Device-to-Device Exclusion** | `allowBackup="false"` + `res/xml/data_extraction_rules.xml` + `res/xml/backup_rules.xml` excluding `shellzero_vault_v1.xml` and `home/.ssh/known_hosts` | Checked in `AndroidManifest.xml` |
| **Permissions** | `INTERNET`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE`, `POST_NOTIFICATIONS` (+ AndroidX `USE_BIOMETRIC`/`USE_FINGERPRINT`). No `AD_ID`, no `ACCESS_NETWORK_STATE`, no storage/camera/location | Hard-gated in `scripts/verify-android-release.sh` |
| **Languages** | 13 complete 100%-translated Tier-1 global locales (`en`, `ar`, `de`, `es`, `fr`, `hi`, `ja`, `ko`, `pt-rBR`, `ru`, `vi`, `zh-rCN`, `zh-rTW`) pinned via `androidResources.localeFilters` | Verified 100% key & format parity + APK locale check |
| **Testing requirement** | Organisation account (**BRICK IT ALL LLC**) — exempt from the 12-tester personal-account closed-test gate | Play Console Organisation account |

## Building a Signed Release AAB Online

Never build release bundles on a dirty workstation. Run the signed release workflow online:

1. Bump `versionCode` and `versionName` in `android/app/build.gradle.kts` when releasing an update (initial Play release uses `versionCode = 100`, `versionName = "0.1.0"`).
2. Trigger **Actions → Android Play Release AAB** (`workflow_dispatch`) or push a tag `android-v0.1.0`.
3. Download the `shellzero-android-play-release` artifact (`app-release.aab`, `mapping.txt`, `SHA256SUMS.txt`).
4. Upload `app-release.aab` (and `mapping.txt` for deobfuscation) in Google Play Console.

### Upload Key

- Generated RSA-4096 PKCS12 (`CN=BRICK IT ALL LLC`, alias `upload`, validity 10,000 days).
- Public certificate SHA-256 pinned in `android/upload-certificate.sha256` (`0E:4F:59:4C:FB:96:17:45:9C:31:C2:FB:1E:00:C6:66:6F:68:65:2B:68:E1:1C:60:9C:07:61:1F:74:3E:4C:BE`).
- Keystore passwords stored in macOS Login Keychain (`account: keyrook`, `service: shellzero-play-upload-keystore`) and GitHub Actions encrypted secrets (`SHELLZERO_ANDROID_KEYSTORE_*`); keystore backup at `~/.keyrook/shellzero-upload.p12` (`0600`). Never commit to git or copy to ExFAT external drives.

## Play Console Form Answers

### Create App
- **App name:** `ShellZero - SSH2 Terminal`
- **Default language:** English (United States) – `en-US`
- **App or game:** App
- **Free or paid:** **Free** (no ads, no in-app purchases, MIT open source)

### App Content
| Section | Answer |
| --- | --- |
| **Privacy policy** | `https://keyrook.com/shellzero/privacy/` |
| **App access** | **All functionality is available without special access** (no login or account required; local shell, offline multilingual playground, SSH keygen, and SSH2 client work immediately). |
| **Ads** | **No, my app does not contain ads** |
| **Content rating (IARC)** | Category: **Utility, Productivity, Communication, or Other** (`All other app types`); all questions **No** → Expected: **Everyone / PEGI 3 / USK 0**. |
| **Target audience** | **13–15, 16–17, 18 and over**; Appeals to children: **No** |
| **News / Government / Financial / Health** | **No** |
| **Advertising ID** | **No** (no `AD_ID` permission, no ad/analytics SDKs) |
| **Data safety** | See `store-assets/play/data-safety.md` (**No user data collected or shared**) |
| **Foreground service permissions (`specialUse`)** | See declaration below |

### Foreground Service (`specialUse`) Declaration Text

Use this exact explanation in Play Console → **App content → Foreground service permissions**:

- **Selected type:** `specialUse`
- **Why this permission is required:**
  > ShellZero is an interactive SSH2 terminal client for software developers and system administrators. While a user has one or more active remote SSH2 connections open (`kind == "ssh"`), ShellZero runs a `specialUse` foreground service with a persistent notification (showing the live SSH session count and a one-tap "Disconnect All" button) so Android does not kill the TCP/SSH2 socket when the user briefly switches to a browser, documentation, authenticator, or code review app. Standard `WorkManager` / `JobScheduler` cannot hold a live interactive bidirectional PTY socket open. The foreground service is **never** started on cold launch or for local/offline tabs, and stops immediately when the user closes or disconnects the last SSH2 session.
- **Reviewer demo video (live, public, zero-login):** `https://keyrook.com/shellzero/fgs-demo.mp4` (recorded on Android 15 Pixel 6 emulator via `.github/workflows/android-fgs-demo.yml` + `scripts/record-fgs-demo.sh`, demonstrating: cold launch with no FGS notification → user-initiated SSH2 connection + runtime notification prompt + TOFU verification → ongoing `"ShellZero SSH — 1 active SSH session"` notification with **Disconnect All** → backgrounding to Home screen and returning with live SSH session intact → tapping **Disconnect All** and immediate notification removal).

### Store Listing & Assets
- **Category:** Tools
- **Contact email:** `hello@keyrook.com`
- **Website:** `https://keyrook.com/shellzero/`
- **App icon (512×512 PNG):** `store-assets/play/icon-512.png`
- **Feature graphic (1024×500 PNG):** `store-assets/play/feature-graphic-1024x500.png`
- **Phone screenshots:** `store-assets/play/screenshots/` (`01-terminal.png`, `02-ssh-hosts.png`, `03-themes-settings.png`, `04-fast-launch.png`)
- **Localized listings (13 global Tier-1 languages):** `store-assets/play/listings/` (`en-US`, `ar`, `de-DE`, `es-ES`, `fr-FR`, `hi-IN`, `ja-JP`, `ko-KR`, `pt-BR`, `ru-RU`, `vi`, `zh-CN`, `zh-TW`)

## Automating Store Listing & Releases via Google Play API (`scripts/publish-play-api.mjs`)

Google Play's `androidpublisher/v3` API cannot create a brand-new app from scratch (`HTTP 404 Package not found`). Complete the one-time **Create app** step + initial `.aab` upload in Play Console first (and verify `play-publish@keyrook-publish.iam.gserviceaccount.com` has access to `com.keyrook.shellzero` under **Users and permissions**).

Once registered, run `scripts/publish-play-api.mjs` (reads `keyrook-play` directly from macOS Login Keychain, dry-run by default):

```bash
# 1. Verify API access and read current tracks/listings
node scripts/publish-play-api.mjs --check

# 2. Validate syncing all 13 listings, contact info, icon, feature graphic, and 4 screenshots
node scripts/publish-play-api.mjs --sync-listing

# 3. Commit listings + graphics
node scripts/publish-play-api.mjs --sync-listing --commit

# 4. Upload a signed release AAB + R8 mapping.txt (pass --commit to apply)
node scripts/publish-play-api.mjs \
  --upload-aab .tmp/play-release-0.1.0/bundle/release/app-release.aab \
  --mapping .tmp/play-release-0.1.0/mapping/release/mapping.txt \
  --sha256 <aab-sha256> \
  --track production --status completed --commit
```
