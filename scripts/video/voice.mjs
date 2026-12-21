#!/usr/bin/env node
/**
 * ElevenLabs voiceover (with exact word/character timestamps) and bespoke minimalist
 * instrumental score generator for ShellZero's keynote film.
 *
 * Reads key from ELEVENLABS_API_KEY, .tmp/elevenlabs.key, or sibling passhold/.tmp/elevenlabs.key.
 * Never prints the key. Caches each scene by content hash so re-runs spend zero credits.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const WORK = resolve(ROOT, '.tmp/keynote');
const VOICE_DIR = resolve(WORK, 'voice');
const API = 'https://api.elevenlabs.io';

function readKey() {
  const candidates = [
    process.env.ELEVENLABS_API_KEY,
    resolve(ROOT, '.tmp/elevenlabs.key'),
    resolve(ROOT, '../passhold/.tmp/elevenlabs.key'),
    resolve(ROOT, '../authenticator-x/.tmp/elevenlabs.key'),
  ];
  for (const c of candidates) {
    if (!c) continue;
    if (c === process.env.ELEVENLABS_API_KEY) return c.trim();
    if (existsSync(c)) return readFileSync(c, 'utf8').trim();
  }
  throw new Error('No ElevenLabs API key found.');
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'xi-api-key': readKey(), ...(init.headers || {}) },
  });
  if (!res.ok) {
    throw new Error(`${init.method || 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 400)}`);
  }
  return res;
}

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

async function generateVoice(script) {
  mkdirSync(VOICE_DIR, { recursive: true });
  const stampOf = (scene) =>
    hash(JSON.stringify([script.voiceId, script.model, script.format, script.seed, script.settings, scene.text]));

  for (let i = 0; i < script.scenes.length; i++) {
    const scene = script.scenes[i];
    const mp3Path = resolve(VOICE_DIR, `${scene.id}.mp3`);
    const metaPath = resolve(VOICE_DIR, `${scene.id}.json`);
    const stamp = stampOf(scene);
    if (existsSync(mp3Path) && existsSync(metaPath) && JSON.parse(readFileSync(metaPath, 'utf8')).stamp === stamp) {
      console.log(`  [cached] ${scene.id}  ${scene.text}`);
      continue;
    }
    const body = {
      text: scene.text,
      model_id: script.model,
      voice_settings: script.settings,
      seed: script.seed,
      previous_text: script.scenes[i - 1]?.text,
      next_text: script.scenes[i + 1]?.text,
    };
    const res = await (
      await api(`/v1/text-to-speech/${script.voiceId}/with-timestamps?output_format=${script.format}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json();
    writeFileSync(mp3Path, Buffer.from(res.audio_base64, 'base64'));
    writeFileSync(
      metaPath,
      JSON.stringify({ stamp, voiceId: script.voiceId, text: scene.text, alignment: res.alignment }, null, 2),
    );
    const dur = res.alignment?.character_end_times_seconds?.at(-1) ?? 0;
    console.log(`  [fresh]  ${scene.id}  ${dur.toFixed(2)}s  ${scene.text}`);
  }
}

async function generateMusic(script, seconds) {
  mkdirSync(WORK, { recursive: true });
  const mp3Path = resolve(WORK, 'music.mp3');
  const metaPath = resolve(WORK, 'music.json');
  const stamp = hash(JSON.stringify([script.music, Math.round(seconds)]));
  if (existsSync(mp3Path) && existsSync(metaPath) && JSON.parse(readFileSync(metaPath, 'utf8')).stamp === stamp) {
    console.log(`  [cached] music.mp3 (${seconds}s)`);
    return;
  }
  const res = await api('/v1/music?output_format=mp3_44100_128', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt: script.music,
      music_length_ms: Math.round(seconds * 1000),
      model_id: 'music_v1',
      force_instrumental: true,
    }),
  });
  writeFileSync(mp3Path, Buffer.from(await res.arrayBuffer()));
  writeFileSync(metaPath, JSON.stringify({ stamp, seconds, prompt: script.music }, null, 2));
  console.log(`  [fresh]  music.mp3 (${seconds}s)`);
}

const script = JSON.parse(readFileSync(resolve(__dirname, 'script.en.json'), 'utf8'));
const cmd = process.argv[2] || 'all';
if (cmd === 'voice' || cmd === 'all') {
  console.log('Generating ElevenLabs voiceover (Brian) with word timestamps...');
  await generateVoice(script);
}
if (cmd === 'music' || cmd === 'all') {
  const secs = Number(process.argv[3] || 50);
  console.log(`Generating bespoke minimalist Apple-keynote instrumental (${secs}s)...`);
  await generateMusic(script, secs);
}
const sub = await (await api('/v1/user/subscription')).json();
console.log(`Quota remaining: ${sub.character_limit - sub.character_count} / ${sub.character_limit}`);
