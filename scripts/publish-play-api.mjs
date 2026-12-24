#!/usr/bin/env node
/**
 * Google Play Android Publisher API v3 automation for ShellZero (com.keyrook.shellzero).
 *
 * Reads the `keyrook-play` service account JSON (base64) directly from the macOS
 * Login Keychain (account `keyrook`, service `keyrook-play`) into memory — never
 * prints secrets or writes them to disk.
 *
 * Usage:
 *   # Inspect current tracks, listings, and API access (read-only):
 *   node scripts/publish-play-api.mjs --check
 *
 *   # Validate syncing all 13 listings, contact details, icon, feature graphic, and screenshots (dry run):
 *   node scripts/publish-play-api.mjs --sync-listing
 *
 *   # Actually commit store listing + graphics changes:
 *   node scripts/publish-play-api.mjs --sync-listing --commit
 *
 *   # Upload signed AAB + R8 mapping.txt to a track (dry run unless --commit is passed):
 *   node scripts/publish-play-api.mjs \
 *     --upload-aab .tmp/play-release-0.1.0/bundle/release/app-release.aab \
 *     --mapping .tmp/play-release-0.1.0/mapping/release/mapping.txt \
 *     --sha256 <expected-aab-sha256> \
 *     --track internal --status draft --commit
 *
 * Note: Google Play's androidpublisher/v3 API cannot create a brand-new app from
 * scratch (returns HTTP 404 Package not found). Create `com.keyrook.shellzero`
 * once in Play Console under BRICK IT ALL LLC and upload the initial AAB first,
 * then use this script for all listing syncs, graphics, mapping files, and updates.
 */

import { execFileSync } from 'node:child_process';
import { createHash, createSign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = 'com.keyrook.shellzero';
const KEYCHAIN_ACCOUNT = 'keyrook';
const KEYCHAIN_SERVICE = 'keyrook-play';
const CONTACT_EMAIL = 'hello@keyrook.com';
const CONTACT_WEBSITE = 'https://keyrook.com/shellzero/';
const DEFAULT_LANGUAGE = 'en-US';
const VALID_TRACKS = new Set(['internal', 'alpha', 'beta', 'production']);
const VALID_STATUSES = new Set(['draft', 'completed', 'halted', 'inProgress']);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const PLAY_DIR = resolve(ROOT, 'store-assets/play');
const LISTINGS_DIR = resolve(PLAY_DIR, 'listings');
const SCREENSHOTS_DIR = resolve(PLAY_DIR, 'screenshots');
const ICON_PATH = resolve(PLAY_DIR, 'icon-512.png');
const FEATURE_PATH = resolve(PLAY_DIR, 'feature-graphic-1024x500.png');

function parseArgs(argv) {
  const flags = {
    check: false,
    syncListing: false,
    videoUrl: null,
    uploadAab: null,
    mapping: null,
    sha256: null,
    track: 'internal',
    status: 'draft',
    releaseName: null,
    notes: null,
    notesFile: null,
    commit: false,
    changesNotSentForReview: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '--check': flags.check = true; break;
      case '--sync-listing': flags.syncListing = true; break;
      case '--video-url': flags.videoUrl = next().trim(); break;
      case '--upload-aab': flags.uploadAab = resolve(next()); break;
      case '--mapping': flags.mapping = resolve(next()); break;
      case '--sha256': flags.sha256 = next().trim().toLowerCase(); break;
      case '--track': flags.track = next().trim(); break;
      case '--status': flags.status = next().trim(); break;
      case '--release-name': flags.releaseName = next().trim(); break;
      case '--notes': flags.notes = next(); break;
      case '--notes-file': flags.notesFile = resolve(next()); break;
      case '--commit': flags.commit = true; break;
      case '--changes-not-sent-for-review': flags.changesNotSentForReview = true; break;
      case '-h':
      case '--help': flags.help = true; break;
      default: throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!VALID_TRACKS.has(flags.track)) {
    throw new Error(`Invalid --track "${flags.track}" (expected: ${[...VALID_TRACKS].join(', ')})`);
  }
  if (!VALID_STATUSES.has(flags.status)) {
    throw new Error(`Invalid --status "${flags.status}" (expected: ${[...VALID_STATUSES].join(', ')})`);
  }
  if (!flags.check && !flags.syncListing && !flags.videoUrl && !flags.uploadAab) {
    flags.check = true;
  }
  return flags;
}

function readDefaultVersionName() {
  const gradlePath = resolve(ROOT, 'android/app/build.gradle.kts');
  if (!existsSync(gradlePath)) return '0.1.0';
  const match = readFileSync(gradlePath, 'utf8').match(/versionName\s*=\s*"([^"]+)"/);
  return match ? match[1] : '0.1.0';
}

function loadListings() {
  const files = readdirSync(LISTINGS_DIR).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) throw new Error(`No listing JSON files found in ${LISTINGS_DIR}`);
  const listings = [];
  for (const file of files) {
    const language = file.replace(/\.json$/, '');
    const data = JSON.parse(readFileSync(resolve(LISTINGS_DIR, file), 'utf8'));
    const title = String(data.title ?? '').trim();
    const shortDescription = String(data.shortDescription ?? '').trim();
    const fullDescription = String(data.fullDescription ?? '').trim();
    if (!title || [...title].length > 30) {
      throw new Error(`${file}: title length ${[...title].length} (must be 1..30)`);
    }
    if (!shortDescription || [...shortDescription].length > 80) {
      throw new Error(`${file}: shortDescription length ${[...shortDescription].length} (must be 1..80)`);
    }
    if (!fullDescription || [...fullDescription].length > 4000) {
      throw new Error(`${file}: fullDescription length ${[...fullDescription].length} (must be 1..4000)`);
    }
    listings.push({ language, title, shortDescription, fullDescription });
  }
  if (!listings.some((l) => l.language === DEFAULT_LANGUAGE)) {
    throw new Error(`Missing required default listing ${DEFAULT_LANGUAGE}.json`);
  }
  return listings;
}

function loadScreenshots() {
  const files = readdirSync(SCREENSHOTS_DIR).filter((f) => f.endsWith('.png')).sort();
  if (files.length < 2) throw new Error(`Expected at least 2 screenshots in ${SCREENSHOTS_DIR}`);
  return files.map((f) => ({ name: f, path: resolve(SCREENSHOTS_DIR, f) }));
}

function readKeychainSecret(account, service) {
  return execFileSync(
    'security',
    ['find-generic-password', '-a', account, '-s', service, '-w'],
    { encoding: 'utf8' },
  ).trim();
}

const b64url = (value) => Buffer.from(value).toString('base64url');

async function getAccessToken() {
  const raw = readKeychainSecret(KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE);
  const jsonText = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const key = JSON.parse(jsonText);
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 600,
  }));
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(key.private_key, 'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${payload}.${signature}`,
    }),
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed: HTTP ${res.status}`);
  }
  const body = await res.json();
  return { accessToken: body.access_token, clientEmail: key.client_email };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log([
      'Usage: node scripts/publish-play-api.mjs [options]',
      '  --check                          Read current Play tracks, listings, and details (default)',
      '  --sync-listing                   Sync 13 locale listings, contact info, icon, feature graphic, and screenshots',
      '  --upload-aab <path>              Upload signed Android App Bundle (.aab) and assign to --track',
      '  --mapping <path>                 Attach R8/ProGuard mapping.txt to uploaded bundle versionCode',
      '  --sha256 <hex>                   Verify exact SHA-256 of --upload-aab before uploading',
      '  --track <internal|alpha|beta|production>  Target track for --upload-aab (default: internal)',
      '  --status <draft|completed>       Release status on track (default: draft)',
      '  --release-name <name>            Release name (default: versionName from build.gradle.kts)',
      '  --notes <text>                   en-US release notes for --upload-aab',
      '  --notes-file <json>              Localized release notes map { "en-US": "...", ... } (<= 500 chars each)',
      '  --commit                         Commit the validated edit (omit for dry-run validation)',
      '  --changes-not-sent-for-review    Pass changesNotSentForReview=true on commit',
    ].join('\n'));
    return;
  }

  let aabBytes = null;
  let mappingBytes = null;
  if (flags.uploadAab) {
    if (!existsSync(flags.uploadAab)) throw new Error(`AAB not found: ${flags.uploadAab}`);
    aabBytes = readFileSync(flags.uploadAab);
    const actualSha = createHash('sha256').update(aabBytes).digest('hex');
    console.log(`AAB: ${flags.uploadAab} (${aabBytes.length} bytes, sha256=${actualSha})`);
    if (flags.sha256 && actualSha !== flags.sha256) {
      throw new Error(`AAB SHA-256 mismatch: got ${actualSha}, expected ${flags.sha256}`);
    }
    if (flags.mapping) {
      if (!existsSync(flags.mapping)) throw new Error(`Mapping file not found: ${flags.mapping}`);
      mappingBytes = readFileSync(flags.mapping);
      console.log(`Mapping: ${flags.mapping} (${mappingBytes.length} bytes)`);
    }
  }

  const listings = flags.syncListing ? loadListings() : null;
  const screenshots = flags.syncListing ? loadScreenshots() : null;
  if (flags.syncListing) {
    for (const reqFile of [ICON_PATH, FEATURE_PATH]) {
      if (!existsSync(reqFile)) throw new Error(`Missing required asset: ${reqFile}`);
    }
    console.log(`Validated ${listings.length} Play listings, icon-512.png, feature-graphic-1024x500.png, and ${screenshots.length} screenshots.`);
  }

  const { accessToken, clientEmail } = await getAccessToken();
  const BASE = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
  const UPLOAD_BASE = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE}`;

  async function api(path, init = {}, base = BASE) {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(init.headers ?? {}),
      },
    });
    const text = await res.text();
    let json = {};
    if (text) {
      try { json = JSON.parse(text); } catch { json = { raw: text }; }
    }
    if (!res.ok) {
      const err = new Error(`${init.method ?? 'GET'} ${path} -> HTTP ${res.status}: ${text}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json;
  }

  let edit;
  try {
    edit = await api('/edits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  } catch (err) {
    if (err.status === 404) {
      console.error([
        `Package "${PACKAGE}" is not registered on Google Play yet (HTTP 404).`,
        'Google Play API v3 cannot create a brand-new app from scratch.',
        'One-time Play Console setup required under BRICK IT ALL LLC:',
        '  1. Click "Create app" -> ShellZero - SSH2 Terminal (en-US, App, Free).',
        '  2. Upload the initial signed app-release.aab once to register com.keyrook.shellzero.',
        `  3. Ensure ${clientEmail} has access under Users and permissions.`,
        'Then re-run this script to sync all 13 listings, graphics, mapping.txt, and releases via API.',
      ].join('\n'));
      process.exit(2);
    }
    throw err;
  }

  console.log(`Opened edit ${edit.id} for ${PACKAGE} (service account: ${clientEmail})`);
  let committed = false;

  try {
    if (flags.check) {
      const [details, tracksResp, listingsResp] = await Promise.all([
        api(`/edits/${edit.id}/details`),
        api(`/edits/${edit.id}/tracks`),
        api(`/edits/${edit.id}/listings`),
      ]);
      console.log('Details:', JSON.stringify(details));
      console.log('Tracks:');
      for (const track of tracksResp.tracks ?? []) {
        for (const rel of track.releases ?? []) {
          console.log(`  - ${track.track}: name=${rel.name ?? '(none)'} status=${rel.status} versionCodes=${(rel.versionCodes ?? []).join(',')}`);
        }
      }
      const langs = (listingsResp.listings ?? []).map((l) => l.language).sort();
      console.log(`Listings (${langs.length}): ${langs.join(', ') || '(none)'}`);
    }

    if (flags.syncListing) {
      await api(`/edits/${edit.id}/details`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          defaultLanguage: DEFAULT_LANGUAGE,
          contactEmail: CONTACT_EMAIL,
          contactWebsite: CONTACT_WEBSITE,
        }),
      });
      console.log(`Updated app details (${DEFAULT_LANGUAGE}, ${CONTACT_EMAIL}, ${CONTACT_WEBSITE})`);

      const existingListingsResp = await api(`/edits/${edit.id}/listings`).catch(() => ({ listings: [] }));
      const existingVideoByLang = new Map(
        (existingListingsResp.listings ?? []).map((l) => [l.language, l.video]).filter(([, v]) => Boolean(v)),
      );

      for (const item of listings) {
        const video = flags.videoUrl || existingVideoByLang.get(item.language) || '';
        const body = video ? { ...item, video } : item;
        await api(`/edits/${edit.id}/listings/${encodeURIComponent(item.language)}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        console.log(`  Synced listing: ${item.language}${video ? ' (+video)' : ''}`);
      }

      await api(
        `/edits/${edit.id}/listings/${DEFAULT_LANGUAGE}/icon?uploadType=media`,
        { method: 'POST', headers: { 'content-type': 'image/png' }, body: readFileSync(ICON_PATH) },
        UPLOAD_BASE,
      );
      console.log('  Uploaded icon-512.png');

      await api(
        `/edits/${edit.id}/listings/${DEFAULT_LANGUAGE}/featureGraphic?uploadType=media`,
        { method: 'POST', headers: { 'content-type': 'image/png' }, body: readFileSync(FEATURE_PATH) },
        UPLOAD_BASE,
      );
      console.log('  Uploaded feature-graphic-1024x500.png');

      await api(`/edits/${edit.id}/listings/${DEFAULT_LANGUAGE}/phoneScreenshots`, { method: 'DELETE' }).catch((err) => {
        if (err.status !== 404) throw err;
      });
      for (const shot of screenshots) {
        await api(
          `/edits/${edit.id}/listings/${DEFAULT_LANGUAGE}/phoneScreenshots?uploadType=media`,
          { method: 'POST', headers: { 'content-type': 'image/png' }, body: readFileSync(shot.path) },
          UPLOAD_BASE,
        );
        console.log(`  Uploaded screenshot: ${shot.name}`);
      }
    }

    if (flags.uploadAab) {
      const bundle = await api(
        `/edits/${edit.id}/bundles?uploadType=media`,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: aabBytes },
        UPLOAD_BASE,
      );
      console.log(`Uploaded bundle: versionCode=${bundle.versionCode} sha256=${bundle.sha256}`);

      if (mappingBytes) {
        await api(
          `/edits/${edit.id}/apks/${bundle.versionCode}/deobfuscationFiles/proguard?uploadType=media`,
          { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: mappingBytes },
          UPLOAD_BASE,
        );
        console.log(`Uploaded R8 ProGuard mapping.txt for versionCode=${bundle.versionCode}`);
      }

      const releaseName = flags.releaseName || readDefaultVersionName();
      const release = {
        name: releaseName,
        versionCodes: [String(bundle.versionCode)],
        status: flags.status,
      };
      if (flags.notesFile) {
        if (!existsSync(flags.notesFile)) throw new Error(`Notes file not found: ${flags.notesFile}`);
        const notesMap = JSON.parse(readFileSync(flags.notesFile, 'utf8'));
        const list = [];
        for (const [lang, rawText] of Object.entries(notesMap)) {
          const text = String(rawText ?? '').trim();
          if (!text) continue;
          if ([...text].length > 500) {
            throw new Error(`Release notes for ${lang} exceed 500 chars (${[...text].length})`);
          }
          list.push({ language: lang, text });
        }
        if (list.length > 0) release.releaseNotes = list;
      } else if (flags.notes) {
        if ([...flags.notes].length > 500) {
          throw new Error(`--notes exceeds 500 chars (${[...flags.notes].length})`);
        }
        release.releaseNotes = [{ language: DEFAULT_LANGUAGE, text: flags.notes }];
      }
      const trackResp = await api(`/edits/${edit.id}/tracks/${flags.track}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ track: flags.track, releases: [release] }),
      });
      console.log(`Assigned track "${flags.track}":`, JSON.stringify(trackResp.releases));
    }

    if (flags.videoUrl && !flags.syncListing) {
      const listingsResp = await api(`/edits/${edit.id}/listings`);
      for (const item of listingsResp.listings ?? []) {
        await api(`/edits/${edit.id}/listings/${encodeURIComponent(item.language)}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ video: flags.videoUrl }),
        });
        console.log(`  Attached promo video to listing: ${item.language}`);
      }
    }

    const mutating = flags.syncListing || Boolean(flags.videoUrl) || Boolean(flags.uploadAab);
    if (mutating) {
      await api(`/edits/${edit.id}:validate`, { method: 'POST' });
      console.log('Validated edit successfully.');
      if (flags.commit) {
        const suffix = flags.changesNotSentForReview ? '?changesNotSentForReview=true' : '';
        const done = await api(`/edits/${edit.id}:commit${suffix}`, { method: 'POST' });
        committed = true;
        console.log(`Committed edit ${done.id}`);
      } else {
        console.log('Dry run (pass --commit to apply changes).');
      }
    }
  } finally {
    if (!committed) {
      await api(`/edits/${edit.id}`, { method: 'DELETE' }).catch((err) => {
        console.error(`Warning: failed to delete edit ${edit.id}:`, err.message);
      });
      console.log(`Cleaned up uncommitted edit ${edit.id}`);
    }
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
