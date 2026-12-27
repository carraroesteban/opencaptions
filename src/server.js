// OpenCaptions server: HTTP API + static UIs + WebSockets for ingest, viewers and the production dashboard.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { openCallApps } from './call-apps.js';
import express from 'express';
import compression from 'compression';
import { WebSocketServer } from 'ws';
import './preflight.js'; // first: a data folder it can't write to ends here, with the fix
import { config, normalizeStage, ROOM_COLORS, ROOT, langName, setEngine, writeFileAtomic, fileStages, SHIPPED_STAGES } from './config.js';
import { Failover } from './failover.js';
import { LocalMode } from './local/mode.js';
import { checkKey, saveKey, keyInfo, looksLikeKey, readSecret, saveSecret } from './aikey.js';
import { textApiOn, textApiInfo, checkTextApi, saveTextApi, looksLikeUrl } from './textapi.js';
import { startChecks, checkNow, updateInfo, installUpdate, RESTART, BUILD, buildLabel } from './updates.js';
import { Tunnel, tunnelOrigin } from './tunnel.js';
import * as tty from './tty.js';
import { Alerts, publicConfig, mergeChannels } from './alerts.js';
import { identify, allows, sameOrigin, isSessionActive, actor, roleFor, claimState, claimAdmin, startupSignIn, spendStartupCode, createSession, clearCookie, cookieValue, listSessions, endSessions, changePassword, passwordFromEnv, twoFactorOn, twoFactorSecret, checkCode, startTwoFactor, confirmTwoFactor, disableTwoFactor, cleanDevice } from './auth.js';
import { oidc, oidcEnabled, roleForEmail, startFlow, finishFlow, redirectFor } from './oidc.js';
import { resetClient } from './genai.js';
import { Glossary } from './glossary.js';
import { Stage } from './stage.js';
import { Store, toSRT, toVTT, toTXT } from './store.js';
import { Zip, ZipTooLarge, safeName } from './zip.js';
import { Recordings, mountRecordings } from './recording.js';
import { Integrations } from './integrations.js';
import { Switchers } from './switcher.js';
import { fromSessionize, fromIcs, fromWall, zoneOffset } from './agenda-import.js';
import { PullSource, ffmpegBin } from './pull.js';
import { muLaw } from './audio.js';
import { systemStats } from './system.js';
import { summarize, ask, explain, askEvent, highlights, audienceAiEnabled, assistStats } from './assist.js';
import { budgetInfo } from './budget.js';
import { Schedule, parseSchedule } from './schedule.js';
import { History } from './history.js';
import { slideForViewer } from './slides.js';
import { pageHtml, serveCode } from './pages.js';
import { asrInfo, asrReachable } from './local/asr.js';
import { appleSupported } from './local/apple.js';
import { llmInfo, llmHealth, chat as localChat } from './local/llm.js';
import { authMode, tokens, noteAuthFailure, securityHeaders, apiRateLimit, originAllowed, wsAllowed, checkPullUrl, clientIp, setTrustProxy } from './security.js';

const qrcode = async () => (await import('qrcode')).default; // loaded at the first QR code
const MAX_STAGES = Number(process.env.MAX_STAGES || 60);
const MAX_VIEWERS = Number(process.env.MAX_VIEWERS || 5000);
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

const glossary = new Glossary();
const schedule = new Schedule();
const store = new Store(config.dataDir, { enabled: config.storeTranscripts, retentionDays: config.retentionDays });
const stages = new Map();
const pulls = new Map();
const admins = new Set();
const STAGES_FILE = path.join(config.dataDir, 'stages.json');

// ---------------- stages ----------------
function persistStages() {
  const defs = [...stages.values()].map((s) => s.def);
  writeFileAtomic(STAGES_FILE, JSON.stringify(defs, null, 2));
  if (setup.roomsKey !== roomsKey) saveSetup({ roomsKey }); // what event.json's rooms were: see where the rooms load
}

/** Reject malformed room definitions coming from the API (ids end up in URLs, file names and metrics). */
function validateStage(def) {
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(def.id) || def.id === 'undefined') throw new Error('id: 1-40 chars, a-z 0-9 _ -');
  if (String(def.name).length > 80 || String(def.title).length > 200) throw new Error('name/title too long');
  if (def.source !== 'auto' && !LANG_RE.test(def.source)) throw new Error(`invalid source language ${def.source}`);
  if (!Array.isArray(def.spoken) || def.spoken.length > 8 || !def.spoken.every((l) => LANG_RE.test(l))) throw new Error('spoken: up to 8 language codes');
  if (!def.targets.length || def.targets.length > 8 || !def.targets.every((t) => LANG_RE.test(t))) throw new Error('targets: 1-8 language codes');
  if (def.translation && !['text', 'live', 'hybrid'].includes(def.translation)) throw new Error('translation must be text|live|hybrid');
  if (!Array.isArray(def.vocabulary) || def.vocabulary.length > 500) throw new Error('vocabulary: up to 500 terms');
  if (def.color !== undefined && !ROOM_COLORS.includes(def.color)) throw new Error(`color: one of ${ROOM_COLORS.join(', ')}`);
  if (def.tag !== undefined && def.tag.length > 24) throw new Error('tag: up to 24 characters');
  if (def.roomSoundMax !== undefined && !(Number.isInteger(def.roomSoundMax) && def.roomSoundMax >= 1 && def.roomSoundMax <= 5000)) throw new Error('roomSoundMax: 1-5000 listeners');
}

// resume: the server is starting, so the room goes on with the talk it was on.
function addStage(def, { resume = false } = {}) {
  def = normalizeStage(def);
  validateStage(def);
  if (stages.has(def.id)) throw new Error(`stage ${def.id} exists`);
  if (stages.size >= MAX_STAGES) throw new Error(`MAX_STAGES (${MAX_STAGES}) reached`);
  const st = new Stage(def, { glossary, store, schedule, resume });
  // The dashboard's log covers the rooms it lists: the personal room's log has its talk titles and corrected captions.
  // (No dashboard is connected yet while the saved rooms load.)
  st.on('log', (entry) => { if (admins.size && visibleStages().includes(st)) broadcastAdmin({ type: 'log', ...entry }); });
  st.on('sound', (chunk) => sendSound(st, chunk));
  // Apple speech on "auto": the language it found is where the room's next session starts, after a restart too.
  st.heardLang = setup.heard?.[def.id] || '';
  st.on('heard', (lang) => { if (setup.heard?.[def.id] !== lang) saveSetup({ heard: { ...setup.heard, [def.id]: lang } }); });
  stages.set(def.id, st);
  if (def.pull) startPull(st, def.pull, def.loop);
  integrations?.attachAll(); // a restored room gets its Zoom/YouTube/Teams/webhook connectors back
  return st;
}

/** @param {string} [why]  'room removed', or 'server restarting' when the server stops (room computers reconnect) */
function removeStage(id, why) {
  const st = stages.get(id);
  if (!st) return;
  stopPull(id);
  st.destroy(why);
  stages.delete(id);
  integrations?.attachAll();
}

function startPull(st, url, loop, opts = {}) {
  stopPull(st.id);
  const pull = new PullSource(st, url, {
    loop,
    ...opts,
    // A file without loop plays once. Then the room has no audio source: the file comes off the room's settings, so
    // neither a restart nor a room computer leaving (onIngest) plays it again from the top.
    onFinish: () => {
      if (pulls.get(st.id) === pull) pulls.delete(st.id);
      if (stages.get(st.id) === st && st.def.pull === url) { st.def = { ...st.def, pull: '' }; persistStages(); }
    },
  });
  pulls.set(st.id, pull);
}

/** Put the rooms in this order (the dashboard's drag and drop); rooms it doesn't name keep their order, after it. */
function orderStages(ids) {
  const named = ids.filter((id, i) => stages.has(id) && ids.indexOf(id) === i);
  const entries = [...named, ...[...stages.keys()].filter((id) => !named.includes(id))].map((id) => [id, stages.get(id)]);
  stages.clear();
  for (const [id, st] of entries) stages.set(id, st);
}

function stopPull(id) {
  pulls.get(id)?.stop();
  pulls.delete(id);
}

fs.mkdirSync(config.dataDir, { recursive: true });
// First-run setup (the dashboard's welcome wizard): what the organizer chose is kept in data/setup.json.
const SETUP_FILE = path.join(config.dataDir, 'setup.json');
const setup = (() => { try { return JSON.parse(fs.readFileSync(SETUP_FILE, 'utf8')); } catch { return { done: false }; } })();
config.aiOff = !!setup.aiOff; // captions turned off from the dashboard stay off after a restart
let initial = config.event.stages;
// The rooms made in the dashboard (data/stages.json) win, unless the rooms written in event.json changed since the
// dashboard last saved (someone edited them by hand): their fingerprint is saved with every change. So copying, re-creating
// or touching event.json, or editing anything else in it, never hides the dashboard's rooms. Saved before fingerprints:
// the newer file wins, but never event.json's untouched shipped room.
const eventFile = path.resolve(ROOT, process.env.EVENT_CONFIG || 'config/event.json');
const roomsKey = crypto.createHash('sha256').update(JSON.stringify(fileStages)).digest('base64url').slice(0, 16);
if (!process.env.STAGES && fs.existsSync(STAGES_FILE)) {
  const newer = fs.statSync(STAGES_FILE).mtimeMs > (fs.statSync(eventFile, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  const shipped = JSON.stringify(fileStages) === JSON.stringify(SHIPPED_STAGES);
  if (setup.roomsKey ? setup.roomsKey === roomsKey : shipped || newer) {
    try { initial = JSON.parse(fs.readFileSync(STAGES_FILE, 'utf8')); } catch { /* use config */ }
  } else {
    fs.renameSync(STAGES_FILE, `${STAGES_FILE}.bak`); // the next change would overwrite them
    console.log(`  Rooms: the ones in ${path.relative(ROOT, eventFile)} changed, so they're used; the dashboard's are kept in ${STAGES_FILE}.bak`);
  }
}
// The speech model for Gemini rooms, chosen in Settings (TRANSCRIBE_MODEL in .env fixes it, even empty or off):
// Transcribe Live for text-mode rooms (the default, cheaper, no translated voice), or Live Translate. Read before the
// rooms are made.
const TRANSCRIBE_LIVE = config.transcribeModel || 'gemini-transcribe-live-1';
const transcribeFixed = process.env.TRANSCRIBE_MODEL !== undefined;
if (!transcribeFixed && typeof setup.transcribeModel === 'string') config.transcribeModel = setup.transcribeModel && TRANSCRIBE_LIVE; // saved by name: an older default means today's
const speechModel = () => (config.transcribeModel ? 'transcribe' : 'translate');
let integrations = null; // created once the rooms exist (below)
let switchers = null; // vMix / OBS break scenes (src/switcher.js)
for (const def of initial) addStage(def, { resume: true });
switchers = new Switchers({ stages });
const linkBase = () => config.publicUrl || lanUrl() || `http://localhost:${config.port}`;
integrations = new Integrations({
  stages,
  talkUrl: (stage, talk) => `${linkBase()}/talk.html?stage=${encodeURIComponent(stage)}&talk=${encodeURIComponent(talk)}`,
  exportUrl: (stage, talk, lang, fmt) => `${linkBase()}/api/stages/${encodeURIComponent(stage)}/export.${fmt}?talk=${encodeURIComponent(talk)}&lang=${encodeURIComponent(lang)}`,
});

if (setup.name) Object.assign(config.event, { name: setup.name, named: true });
// The languages rooms can choose: event.json's, minus the ones removed from the dashboard, plus the ones added there
// (so French doesn't mean editing JSON, and an event without Portuguese doesn't offer it).
const baseLanguages = { ...config.event.languages };
const offeredLanguages = (added = {}, removed = []) => ({ ...Object.fromEntries(Object.entries(baseLanguages).filter(([c]) => !removed.includes(c))), ...added });
config.event.languages = offeredLanguages(setup.languages, setup.removedLanguages);
// The event's time zone: what the agenda's times mean. Chosen in Settings → Event (or by the wizard from the organizer's
// browser), it wins over TZ and event.json's timezone, which are often just a container's UTC.
const tzFixed = !!process.env.TZ;
if (setup.timezone) process.env.TZ = setup.timezone;
const eventZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
// A zone's name as Node spells it (browsers say Asia/Kolkata, Node Asia/Calcutta), or null if it isn't one.
const zoneName = (z) => { try { return z && z.length <= 64 ? new Intl.DateTimeFormat('en', { timeZone: z }).resolvedOptions().timeZone : null; } catch { return null; } };
// When a room moves on to the agenda's next talk with no pause (Settings → Event): minutes after its start, 0 = never.
const agendaForceFixed = process.env.AGENDA_FORCE_MIN != null && process.env.AGENDA_FORCE_MIN !== '';
if (!agendaForceFixed && Number.isFinite(setup.agendaForceMin)) config.agendaForceMin = setup.agendaForceMin;
// When the audience pages open and close (Settings → Event): "2026-11-12T09:00" in the event's time zone, or ''.
const WALL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const wallMs = (w) => (w ? Date.parse(w) : null); // no offset: local, i.e. the event's time zone
function saveSetup(patch) {
  Object.assign(setup, patch, { updatedAt: new Date().toISOString() });
  writeFileAtomic(SETUP_FILE, JSON.stringify(setup, null, 2));
}

// Every setup change is recorded with what it replaced, so it can be undone (src/history.js).
const history = new History(path.join(config.dataDir, 'history.jsonl'));
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const recordChange = (c) => { const e = history.record({ ...c, by: actor.getStore()?.label }); // `by`: who, from src/auth.js
  console.log(`[change] ${e.summary}${e.by ? ` (${e.by})` : ''}`);
  broadcastAdmin({ type: 'history', change: { ...e, before: undefined, after: undefined } }); return e; };

// ---------------- http ----------------
const app = express();
app.disable('x-powered-by');
// Behind a tunnel / reverse proxy on this machine, trust its X-Forwarded-* headers (for req.secure / req.ip).
// A hop count must be a number: Express reads the string "1" (fly.toml, render.yaml) as an address and trusts nothing.
const trustProxy = process.env.TRUST_PROXY || 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
setTrustProxy(app.get('trust proxy fn')); // the WebSocket and rate limits judge addresses the same way
app.use(securityHeaders);
app.use(compression()); // pages, scripts and API answers go out about 70% smaller (phones on a crowded venue Wi-Fi)
// Which data folder this server runs on (a fresh start, FRESH=1, makes a new one every time). Pages compare it with
// the one this browser remembered things for, and forget them when it changed (public/common.js). Asked for with
// GET /api/instance, not set in a cookie: caption pages set no cookies.
const DATA_ID = (() => {
  const f = path.join(config.dataDir, 'instance.json');
  try { return String(JSON.parse(fs.readFileSync(f, 'utf8')).id); } catch { /* a new data folder */ }
  const id = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(f, JSON.stringify({ id, createdAt: new Date().toISOString() }, null, 2));
  return id;
})();
app.use('/api', apiRateLimit);
// inflate: false refuses compressed bodies (415), keeping clients away from zlib's Brotli decoder (CVE-2026-111497)
app.use(express.json({ limit: '256kb', inflate: false }));

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const reqUrl = (req) => new URL(req.originalUrl, 'http://x');
// Who may do what (src/auth.js): `crew` = the live controls and reading; `admin` = everything, including the setup.
const need = (role) => (req, res, next) => {
  const who = identify(req, reqUrl(req));
  if (!allows(who, role)) {
    if (who) return res.status(403).json({ error: 'this needs the admin password: the crew password only runs the live controls', role: who.role });
    if (!noteAuthFailure(req)) return res.set('Retry-After', '600').status(429).json({ error: 'too many failed attempts' });
    return res.status(401).json({ error: 'sign-in required', ...(twoFactorOn() ? { twoFactor: true } : {}) });
  }
  if (!sameOrigin(req, who)) return res.status(403).json({ error: 'refused: this request came from another website' });
  req.who = who;
  actor.run(who, next);
};
const admin = need('admin');
const crew = need('crew');
const getStage = (req, res, next) => {
  req.stage = stages.get(req.params.id);
  return req.stage ? next() : res.status(404).json({ error: 'unknown stage' });
};
// This computer's address on the venue network (not in Docker, where it would be the container's own).
const lanUrl = () => {
  if (process.env.OC_DOCKER || !['0.0.0.0', '::'].includes(config.host)) return '';
  const ip = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  return ip ? `${tls ? 'https' : 'http'}://${ip}:${config.port}` : '';
};
// The address QR codes and shared links use: PUBLIC_URL / the public tunnel, else the address the page was opened
// with, except "localhost", which no phone can open: then this computer's address on the Wi-Fi.
const publicUrl = (req) => {
  if (config.publicUrl) return config.publicUrl;
  const host = req.get('host') || '';
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) { const lan = lanUrl(); if (lan) return lan; }
  return `${req.protocol}://${host}`;
};
// Event mode: while the event is live, the setup (rooms, agenda, glossary, event name, undo) is locked on the
// server, whatever the page sends. Live operations (next talk, restart a room, the AI switch) keep working.
const LOCKED = { error: 'Event mode is on: the setup is locked. Turn it off in Settings to change it.', locked: true };
const unlocked = (req, res, next) => (setup.locked ? res.status(423).json(LOCKED) : next());

app.get('/healthz', (req, res) => {
  const sys = systemStats();
  res.json({ ok: true, stages: stages.size, engine: config.engine, cpuPct: sys.cpuPct, rssMB: sys.rssMB, loopLagP99Ms: sys.loopLagMs.p99 });
});

/** A room and what it captions now: for the audience homepage and AI assistants (MCP). */
const roomSummary = (s) => ({
  id: s.id,
  name: s.def.name,
  hue: hueOf(s),
  title: s.talk.title,
  speaker: s.talk.speaker || '',
  next: s.nextTalk || null,
  talk: s.talk.id,
  source: s.source || 'auto',
  detectedLang: s.detectedLang || null,
  languages: s.languages,
  live: s.engines.size > 0 && !s.gated,
});
app.get('/api/instance', (req, res) => res.set('Cache-Control', 'no-store').json({ id: DATA_ID }));
const eventInfo = (req) => ({
  name: eventName(),
  personal: personal(),
  accent: config.event.accent,
  publicUrl: publicUrl(req),
  languages: config.event.languages,
  audienceAi: audienceAiEnabled,
  timezone: eventZone(),
  // Before opensAt and after closesAt the audience pages show the organizers' message instead of the rooms.
  opensAt: wallMs(setup.opensAt), closesAt: wallMs(setup.closesAt), beforeText: setup.beforeText || '', afterText: setup.afterText || '',
  publicTranscripts: PUBLIC_TRANSCRIPTS,
  credit: setup.credit !== false, // "Live captions by OpenCaptions" on the audience pages (Settings → Event)
  logo: brandUrl('logo'),
  icon: brandUrl('icon'),
  cover: brandUrl('cover'),
  stages: visibleStages().map(roomSummary),
});
app.get('/api/event', (req, res) => res.json(eventInfo(req)));

// ---------------- the event's own pictures (Settings › Event) ----------------
// logo: on the audience pages instead of OpenCaptions'; icon: the browser tab's, on every page; cover: the picture on
// the audience's home page. PNG, JPEG or WebP only, told apart by the file's first bytes, never by what the browser
// claims: an SVG served from this origin could run script. One file each, data/branding/<kind>.<ext>; its mtime goes
// in the URL, so a new one shows at once while phones still cache the old.
const LOGO_DIR = path.join(config.dataDir, 'branding');
const LOGO_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const BRAND = { logo: 'Event logo', icon: 'Tab icon', cover: 'Audience home picture' };
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const sniffLogo = (b) => (b.subarray(0, 8).equals(PNG_SIG) ? 'png'
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'jpg'
    : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : null);
const findBrand = (kind) => {
  for (const ext of Object.keys(LOGO_TYPES)) {
    try { return { ext, v: Math.floor(fs.statSync(path.join(LOGO_DIR, `${kind}.${ext}`)).mtimeMs) }; } catch { /* not this one */ }
  }
  return null;
};
const brand = Object.fromEntries(Object.keys(BRAND).map((k) => [k, findBrand(k)]));
const brandUrl = (kind) => (brand[kind] ? `/branding/${kind}?v=${brand[kind].v}` : null);
const dropBrand = (kind, keep) => { for (const ext of Object.keys(LOGO_TYPES)) if (ext !== keep) fs.rmSync(path.join(LOGO_DIR, `${kind}.${ext}`), { force: true }); };
for (const kind of Object.keys(BRAND)) {
  // The body is read only once the admin is known (no buffering 2 MB for strangers).
  app.post(`/api/event/${kind}`, admin, unlocked, express.raw({ type: Object.values(LOGO_TYPES), limit: '2mb', inflate: false }), (req, res) => {
    const ext = Buffer.isBuffer(req.body) ? sniffLogo(req.body) : null;
    if (!ext) return res.status(415).json({ error: `the ${BRAND[kind].toLowerCase()} must be a PNG, JPEG or WebP image` });
    fs.mkdirSync(LOGO_DIR, { recursive: true });
    writeFileAtomic(path.join(LOGO_DIR, `${kind}.${ext}`), req.body);
    dropBrand(kind, ext);
    const had = !!brand[kind];
    brand[kind] = findBrand(kind);
    const change = recordChange({ kind: `event.${kind}`, summary: `${BRAND[kind]} ${had ? 'replaced' : 'added'}`, before: had, after: true });
    res.json({ ok: true, [kind]: brandUrl(kind), change: change.id });
  });
  app.delete(`/api/event/${kind}`, admin, unlocked, (req, res) => {
    if (brand[kind]) {
      dropBrand(kind, null);
      brand[kind] = null;
      recordChange({ kind: `event.${kind}`, summary: `${BRAND[kind]} removed`, before: true, after: false });
    }
    res.json({ ok: true, [kind]: null });
  });
  app.get(`/branding/${kind}`, (req, res) => {
    if (!brand[kind]) return res.status(404).end();
    res.set({ 'Content-Type': LOGO_TYPES[brand[kind].ext], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=86400' });
    res.sendFile(path.join(LOGO_DIR, `${kind}.${brand[kind].ext}`));
  });
}
// The tab icon also where browsers look by themselves (a transcript download, an old bookmark): /favicon.ico.
app.get('/favicon.ico', (req, res, next) => {
  if (!brand.icon) return next();
  res.set({ 'Content-Type': LOGO_TYPES[brand.icon.ext], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
  res.sendFile(path.join(LOGO_DIR, `icon.${brand.icon.ext}`));
});
/** A page with the event's tab icon in place of OpenCaptions' (every page links the same three). */
const withIcon = (html) => (brand.icon
  ? html.replace(/<link rel="icon" href="\/favicon\.ico" sizes="32x32" \/>\s*<link rel="icon" href="\/brand\/icon\.svg" type="image\/svg\+xml" \/>/, () => `<link rel="icon" href="${brandUrl('icon')}" />`)
    .replace('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />', () => `<link rel="apple-touch-icon" href="${brandUrl('icon')}" />`)
  : html);

app.get('/api/status', crew, (req, res) => res.json(req.who.role === 'admin' ? snapshot() : forCrew(snapshot())));

// The rooms' order everywhere: the dashboard, the audience's list of rooms, the QR kit.
app.put('/api/stages/order', admin, unlocked, (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length > MAX_STAGES || !ids.every((id) => typeof id === 'string')) return res.status(400).json({ error: 'ids: the rooms\' ids, in their new order' });
  const before = [...stages.keys()];
  orderStages(ids);
  const after = [...stages.keys()];
  if (before.join() === after.join()) return res.json({ ok: true, change: null });
  persistStages();
  res.json({ ok: true, change: recordChange({ kind: 'rooms.order', summary: 'Rooms reordered', before, after }).id });
});

app.post('/api/stages', admin, unlocked, async (req, res) => {
  try {
    if (req.body?.pull) await checkPullUrl(req.body.pull);
    const st = addStage(req.body || {});
    persistStages();
    const change = recordChange({ kind: 'room.create', target: st.id, summary: `Room "${st.def.name}" created`, after: clone(st.def) });
    res.json({ ...st.status(), change: change.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

/** Put a changed room setup to work (a PATCH, or its undo): only a real change touches audio, viewers or the pull. */
function applyRoomDef(st, def, old) {
  const langsChanged = def.source !== old.source || def.spoken.join() !== (old.spoken || []).join() || def.targets.join() !== old.targets.join() || def.translation !== old.translation;
  if (langsChanged) st.reconfigure(def);
  else {
    st.def = def;
    if (!!def.roomSound !== !!old.roomSound) st.emit('config'); // phones show or hide Listen on Original; listeners stop
  }
  if ((def.pull || '') !== (old.pull || '') || !!def.loop !== !!old.loop) {
    if (def.pull) startPull(st, def.pull, def.loop); else stopPull(st.id);
  }
}

app.patch('/api/stages/:id', crew, getStage, async (req, res) => {
  const st = req.stage;
  const b = req.body || {};
  // Who may change what comes first: the crew must not even get a pull URL resolved.
  const setupKeys = Object.keys(b).filter((k) => k !== 'title');
  if (setupKeys.length && req.who.role !== 'admin') return res.status(403).json({ error: 'the crew can rename the current talk, not change the room', role: req.who.role });
  if (setup.locked && setupKeys.length) return res.status(423).json(LOCKED);
  let def;
  try {
    def = normalizeStage({ ...st.def, ...b, id: st.id });
    validateStage(def);
    if (b.pull) await checkPullUrl(b.pull);
  } catch (e) { return res.status(400).json({ error: e.message }); }
  const old = st.def;
  // Only a real change touches the room: saving the dialog must not restart audio or clear viewers' screens.
  if ('title' in b && (b.title || '') !== (st.talk.title || '')) st.setTitle(b.title || '');
  applyRoomDef(st, def, old);
  persistStages();
  // Just for me's language picker isn't the event's setup: no History entry per switch.
  const change = setupKeys.length && st.id !== PERSONAL_ROOM && JSON.stringify(old) !== JSON.stringify(st.def) ? recordChange({ kind: 'room.update', target: st.id, summary: `Room "${st.def.name}" changed`, before: clone(old), after: clone(st.def) }) : null;
  res.json({ ...st.status(), change: change?.id ?? null });
});

/** Delete a room: its setup goes to the trash (history), its transcripts stay on disk. */
function deleteRoom(st, extra = {}) {
  const def = clone(st.def);
  removeStage(st.id);
  persistStages();
  return recordChange({ kind: 'room.delete', target: def.id, summary: `Room "${def.name}" deleted`, before: def, ...extra });
}
app.delete('/api/stages/:id', admin, unlocked, getStage, (req, res) => {
  res.json({ ok: true, change: deleteRoom(req.stage).id });
});

app.post('/api/stages/:id/talk', crew, getStage, (req, res) => {
  req.stage.newTalk(String(req.body?.title || '').slice(0, 200), String(req.body?.speaker || '').slice(0, 120));
  res.json(req.stage.status());
});

// Demo / testing: the server pulls a YouTube video's audio in real time from `start` seconds, while the
// demo page plays the same video in the browser — so you can compare speech and captions side by side.
app.post('/api/stages/:id/youtube', admin, getStage, async (req, res) => {
  const url = String(req.body?.url || '');
  const start = Math.max(0, Number(req.body?.start || 0));
  try { await checkPullUrl(url, { httpOnly: true }); } catch (e) { return res.status(400).json({ error: e.message }); }
  try {
    startPull(req.stage, url, false, { via: 'ytdlp', start, realtime: true, once: true, label: `YouTube ${url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)} @${start}s` });
    // Answer only once audio is actually flowing, so the demo page starts the video in sync.
    const pull = pulls.get(req.stage.id);
    await Promise.race([pull.firstData, new Promise((_, rej) => setTimeout(() => rej(new Error('no audio after 25 s (yt-dlp too slow or blocked?)')), 25000))]);
    res.json({ ok: true, start });
  } catch (e) {
    stopPull(req.stage.id);
    req.stage.log('error', `youtube: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/stages/:id/pull', crew, getStage, (req, res) => {
  stopPull(req.stage.id);
  res.json({ ok: true });
});
app.post('/api/stages/:id/pull/stop', crew, getStage, (req, res) => { // sendBeacon-friendly
  stopPull(req.stage.id);
  res.json({ ok: true });
});

// Break: captions pause, screens and phones show "Break · next talk at…" (the crew, from the dashboard or the room's
// audio page). Live control: allowed in Event mode. Starting the next talk also ends it.
app.post('/api/stages/:id/break', crew, getStage, (req, res) => {
  req.stage.setBreak(!!req.body?.on, { by: 'crew', title: String(req.body?.title || '').slice(0, 120) });
  res.json({ ok: true, ...req.stage.pauseInfo() });
});
// "It isn't music": the room plays a talk with a soundtrack, a video with narration… Caption anyway until the next talk.
app.post('/api/stages/:id/music', crew, getStage, (req, res) => {
  req.stage.captionMusic(req.body?.caption !== false);
  res.json({ ok: true, ...req.stage.pauseInfo() });
});

app.post('/api/stages/:id/restart', crew, getStage, (req, res) => {
  req.stage.restartEngines();
  res.json({ ok: true });
});

// Transcripts: PUBLIC_TRANSCRIPTS=current (default) lets the audience read/download the talk in progress;
// listing and past talks need the admin token. 'all' makes every talk public (typical for public
// conferences that publish their videos anyway), 'none' makes all admin-only. Set from the dashboard's Settings
// (data/setup.json) unless the environment fixes it.
const TRANSCRIPT_MODES = ['current', 'all', 'none'];
const transcriptsFixed = !!process.env.PUBLIC_TRANSCRIPTS;
let PUBLIC_TRANSCRIPTS = (process.env.PUBLIC_TRANSCRIPTS || setup.publicTranscripts || config.event.publicTranscripts || 'current').toLowerCase();
// Personal mode ("just for me"): the captions are someone's own calls and conversations. Nothing is public: reading
// them needs this computer or a sign-in, even for other devices on the same Wi-Fi.
const personal = () => setup.mode === 'personal';
const PERSONAL_ROOM = 'me'; // the room me.html captions into
// The rooms people see: in personal mode only the personal one, never the event's rooms (their transcripts included);
// in event mode never the personal one. Its captions are someone's own calls: private in both modes.
const visibleStages = () => [...stages.values()].filter((st) => personal() === (st.id === PERSONAL_ROOM));
// The colour a room shows everywhere (dashboard, phones, transcripts): the one chosen in its settings, or one from
// its place in the list, so every room has a colour and it's the same on every page.
const hueOf = (st) => st.def.color || ROOM_COLORS[Math.max(0, [...stages.keys()].indexOf(st.id)) % ROOM_COLORS.length];
const isPrivate = (stageId) => personal() || stageId === PERSONAL_ROOM;
// The room's sound on phones (assistive listening for hearing aids and earbuds): only where the room's setting allows
// it, and never in Just for me or its room (someone's own calls). Anyone with the room's link can listen.
const soundAllowed = (st) => !!st.def.roomSound && !isPrivate(st.id);
const SOUND_FORMAT = { format: 'mulaw', rate: 16000 }; // 100 ms = 1600 bytes, 128 kbit/s
// A phone this far behind (~2 s) misses audio instead of falling further behind: the room is live, not a recording.
const SOUND_BACKLOG = 32 * 1024;
/** 100 ms of the room's audio to every phone playing it, encoded once. */
function sendSound(st, chunk) {
  if (!soundAllowed(st)) { for (const l of st.soundListeners) l.stop('off'); return; }
  const frame = muLaw(chunk);
  for (const { ws } of st.soundListeners) if (ws.readyState === 1 && ws.bufferedAmount < SOUND_BACKLOG) ws.send(frame, { binary: true });
}
// Just for me has no event: no event name on its pages (the one from an earlier event stays saved for going back).
const eventName = () => (personal() ? 'OpenCaptions' : config.event.name || 'OpenCaptions');
const isCurrent = (st, talkId) => !talkId || talkId === st.talk.id;
const canReadTalk = (req, st, talkId) => (!isPrivate(st.id) && (PUBLIC_TRANSCRIPTS === 'all' || (PUBLIC_TRANSCRIPTS === 'current' && isCurrent(st, talkId)))) || allows(identify(req, reqUrl(req)), 'crew');
// The talk the handler reads: /talks/:talk, else ?talk= (checking ?talk= on /talks/:talk let one talk unlock another).
const talkAccess = (req, res, next) => (canReadTalk(req, req.stage, req.params.talk ?? req.query.talk) ? next() : crew(req, res, next));
const listAccess = (req, res, next) => (PUBLIC_TRANSCRIPTS === 'all' && !isPrivate(req.params.id) ? next() : crew(req, res, next));

/** All final segments of a talk: from disk, or from memory when STORE_TRANSCRIPTS=false (current talk only). */
function talkSegs(st, talkId) {
  const id = talkId || st.talk.id;
  if (store.enabled) return store.readTalk(st.id, id);
  if (id !== st.talk.id) return [];
  return Object.keys(st.tracks).flatMap((ch) => st.history(ch, 5000)).sort((a, b) => a.start - b.start);
}
/** @param {any} [saved] the talk's entry from store.listTalks, when the caller already has it */
function talkInfo(st, talkId, saved) {
  const id = talkId || st.talk.id;
  const live = id === st.talk.id;
  const base = (meta, sum) => ({ stage: st.id, stageName: st.def.name, id, title: meta.title || '', speaker: meta.speaker || '', startedAt: meta.startedAt, languages: meta.languages || st.languages, channels: sum.channels, segments: sum.segments, durationMs: sum.durationMs, live: live && st.engines.size > 0 && !st.gated, current: live });
  if (!live) { // a saved talk: its summary is cached by the store
    const m = saved || store.listTalks(st.id).find((t) => t.id === id);
    return m ? base(m, { channels: m.channels, segments: m.origSegments, durationMs: m.durationMs }) : null;
  }
  const segs = talkSegs(st, id);
  return base({ ...st.talk, languages: st.languages }, {
    channels: [...new Set(segs.map((x) => x.channel))],
    segments: segs.filter((x) => x.channel === 'orig').length,
    durationMs: segs.reduce((m, x) => Math.max(m, x.end || 0), 0),
  });
}

app.get('/api/stages/:id/talks', getStage, listAccess, (req, res) => res.json(store.listTalks(req.params.id)));

// Public library of talks (what the audience may read): used by /talks.html.
app.get('/api/talks', (req, res) => {
  const signedIn = allows(identify(req, reqUrl(req)), 'crew');
  const all = (PUBLIC_TRANSCRIPTS === 'all' && !personal()) || signedIn;
  if ((PUBLIC_TRANSCRIPTS === 'none' || personal()) && !signedIn) return res.status(401).json({ error: 'admin token required' });
  // Every open library page asks every 30 s, and the talk in progress is re-read from disk whenever a caption
  // landed: one answer per few seconds serves them all. shortcut: up to 3 s stale, fine for a list of talks.
  const key = `${setup.mode}/${all}`; // the mode too: "just for me" talks must never answer for the event, nor the reverse
  let hit = talksMemo.get(key);
  if (!hit || Date.now() - hit.at > 3000) talksMemo.set(key, (hit = { at: Date.now(), talks: talkList(visibleStages(), all) }));
  res.json({ publicTranscripts: PUBLIC_TRANSCRIPTS, talks: hit.talks });
});
const talksMemo = new Map();
/** The talks with captions in these rooms, newest first: the one in progress, and the saved ones when `all`. */
function talkList(rooms, all) {
  const out = [];
  for (const st of rooms) {
    const saved = all ? store.listTalks(st.id) : [];
    for (const info of [talkInfo(st, st.talk.id), ...saved.filter((t) => t.id !== st.talk.id).map((t) => talkInfo(st, t.id, t))]) {
      if (info && info.segments > 0) out.push(info);
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

// Delete a transcript for good (someone's private call in personal mode, a talk that mustn't be kept). The talk in
// progress is closed first, so its next words start a new one.
// Corrections (a misheard name, a wrong number). Live: the crew fixes a caption of the talk in progress and every
// screen and phone replaces it. After the event: an admin cleans up any saved transcript. Exports use the fix.
const cleanText = (t) => String(t ?? '').replace(/[\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 1000);
app.get('/api/stages/:id/captions', crew, getStage, (req, res) => {
  const channel = req.stage.channelFor(String(req.query.channel || 'orig'));
  res.json({ channel, talk: req.stage.talk.id, captions: req.stage.history(channel, Math.min(50, Number(req.query.n) || 10)) });
});
app.patch('/api/stages/:id/captions/:seg', crew, getStage, (req, res) => {
  const text = cleanText(req.body?.text);
  if (!text) return res.status(400).json({ error: 'text required' });
  const seg = req.stage.correct(req.stage.channelFor(String(req.body?.channel || 'orig')), req.params.seg, text);
  return seg ? res.json(seg) : res.status(404).json({ error: 'that caption is no longer in the talk in progress' });
});
app.patch('/api/stages/:id/talks/:talk/captions/:seg', admin, getStage, (req, res) => {
  const st = req.stage, text = cleanText(req.body?.text);
  if (!text) return res.status(400).json({ error: 'text required' });
  const channel = st.channelFor(String(req.body?.channel || 'orig'));
  const seg = (req.params.talk === st.talk.id && st.correct(channel, req.params.seg, text)) || (store.enabled && store.correct(st.id, req.params.talk, req.params.seg, text));
  return seg ? res.json(seg) : res.status(404).json({ error: 'unknown caption' });
});
// "Always write it this way": one glossary correction from a fixed caption. Adding is allowed in Event mode (it
// can't break anything already set up), and it can be undone from the History like any glossary change.
app.post('/api/glossary/replacements', admin, (req, res) => {
  const from = String(req.body?.from || '').trim(), to = String(req.body?.to || '').trim();
  if (!from || !to || from === to) return res.status(400).json({ error: 'from and to required' });
  try {
    const before = clone(glossary.data);
    const reps = [...glossary.data.replacements.filter((r) => r.from.toLowerCase() !== from.toLowerCase() || r.lang), { from, to }];
    glossary.set({ vocabulary: [...new Set([...glossary.data.vocabulary, to])], replacements: reps });
    const change = recordChange({ kind: 'glossary.set', summary: `Glossary: always “${to}” (instead of “${from}”)`, before, after: clone(glossary.data) });
    res.json({ ok: true, change: change.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Rename a transcript, the one in progress or a saved one: the crew too (the agenda isn't always right, or there was none).
app.patch('/api/stages/:id/talks/:talk', crew, getStage, (req, res) => {
  const st = req.stage, id = req.params.talk;
  const title = String(req.body?.title ?? '').trim().slice(0, 200), speaker = String(req.body?.speaker ?? '').trim().slice(0, 120);
  const before = talkInfo(st, id);
  if (!before) return res.status(404).json({ error: 'unknown talk' });
  if (id === st.talk.id) st.setTitle(title, speaker);
  else store.retitle(st.id, id, { title, speaker });
  recordChange({ kind: 'talk.rename', target: st.id, summary: `Transcript "${before.title || id}" renamed "${title || id}"` });
  res.json(talkInfo(st, id));
});

app.delete('/api/stages/:id/talks/:talk', admin, getStage, (req, res) => {
  const st = req.stage, id = req.params.talk;
  if (!store.hasTalk(st.id, id)) return res.status(404).json({ error: 'unknown talk' });
  const info = talkInfo(st, id);
  if (id === st.talk.id) st.newTalk('', '');
  store.removeTalk(st.id, id);
  recordChange({ kind: 'talk.delete', target: st.id, summary: `Transcript "${info?.title || id}" deleted` });
  res.json({ ok: true });
});

app.get('/api/stages/:id/talks/:talk', getStage, talkAccess, (req, res) => {
  const info = talkInfo(req.stage, req.params.talk === 'current' ? null : req.params.talk);
  return info ? res.json(info) : res.status(404).json({ error: 'unknown talk' });
});

app.get('/api/stages/:id/export.:fmt', getStage, talkAccess, (req, res) => {
  const st = req.stage;
  const talkId = req.query.talk || st.talk.id;
  if (!isCurrent(st, talkId) && !talkInfo(st, talkId)) return res.status(404).json({ error: 'unknown talk' });
  const all = talkSegs(st, talkId);
  const channel = channelIn(st, all, req.query.lang);
  const segs = all.filter((s) => s.channel === channel);
  const fmt = req.params.fmt;
  const name = `${st.id}-${talkId}-${req.query.lang || 'orig'}.${fmt}`.replace(/[^\w.-]/g, '_'); // query values: never raw in a header
  res.set('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${name}"`);
  if (fmt === 'srt') return res.type('application/x-subrip').send(toSRT(segs));
  if (fmt === 'vtt') return res.type('text/vtt').send(toVTT(segs));
  if (fmt === 'txt') return res.type('text/plain').send(toTXT(segs));
  if (fmt === 'json') return res.json(all);
  res.status(400).json({ error: 'fmt must be srt|vtt|txt|json' });
});

// A language the talk has, even one the room doesn't caption (now): a recording's own languages, a removed one.
const channelIn = (st, segs, lang) => (segs.some((s) => s.channel === lang) ? String(lang) : st.channelFor(lang));

// ---- event report: every talk with its length, words, audience and cost, for sponsors or the boss ----
const dayOf = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** A room's talks: the saved ones, and the talk in progress, whose counters live in memory (saved every minute). */
function roomTalks(st) {
  const metas = new Map(store.listTalks(st.id).map((m) => [m.id, m]));
  if (st.talkSegments > 0) metas.set(st.talk.id, { ...metas.get(st.talk.id), ...st.talk });
  return [...metas.values()];
}
function eventReport(day = '') {
  const rooms = [];
  const days = new Set();
  for (const st of visibleStages()) { // the event's rooms; in Just for me, only the personal one
    const talks = [];
    for (const m of roomTalks(st)) {
      const segs = talkSegs(st, m.id).filter((x) => x.channel === 'orig');
      if (!segs.length) continue;
      days.add(dayOf(m.startedAt));
      if (day && dayOf(m.startedAt) !== day) continue;
      talks.push({
        id: m.id, title: m.title || '', speaker: m.speaker || '', startedAt: m.startedAt,
        durationMs: segs.reduce((a, x) => Math.max(a, x.end || 0), 0),
        words: segs.reduce((a, x) => a + String(x.text).split(/\s+/).filter(Boolean).length, 0),
        languages: (m.languages || st.languages).filter((l) => l !== 'orig'),
        speakers: [...new Set(segs.map((x) => x.spk).filter(Boolean))],
        peakViewers: m.peakViewers || 0,
        viewerMinutes: Math.round((m.viewerMs || 0) / 60000),
        costUsd: +(m.costUsd || 0).toFixed(2),
        current: m.id === st.talk.id,
      });
    }
    talks.sort((a, b) => a.startedAt - b.startedAt);
    const sum = (k) => talks.reduce((a, x) => a + x[k], 0);
    rooms.push({ id: st.id, name: st.def.name, talks, totals: { talks: talks.length, durationMs: sum('durationMs'), words: sum('words'), peakViewers: Math.max(0, ...talks.map((x) => x.peakViewers)), viewerMinutes: sum('viewerMinutes'), costUsd: +sum('costUsd').toFixed(2) } });
  }
  const all = rooms.flatMap((r) => r.talks);
  const sum = (k) => all.reduce((a, x) => a + x[k], 0);
  return {
    event: config.event.named ? config.event.name : '', generatedAt: Date.now(), day, days: [...days].sort(),
    languages: [...new Set(all.flatMap((x) => x.languages))],
    totals: { rooms: rooms.filter((r) => r.talks.length).length, talks: all.length, durationMs: sum('durationMs'), words: sum('words'), peakViewers: Math.max(0, ...all.map((x) => x.peakViewers)), viewerMinutes: sum('viewerMinutes'), costUsd: +sum('costUsd').toFixed(2) },
    rooms,
  };
}
const dayParam = (q) => (/^\d{4}-\d{2}-\d{2}$/.test(String(q || '')) ? String(q) : '');
app.get('/api/report', crew, (req, res) => res.json(eventReport(dayParam(req.query.day))));
app.get('/api/report.csv', crew, (req, res) => {
  const r = eventReport(dayParam(req.query.day));
  const cell = (v) => { const x = String(v ?? ''); return /[",\n\r]/.test(x) || /^[=+\-@\t\r]/.test(x) ? `"${x.replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"` : x; }; // spreadsheet-safe: no formulas
  const rows = [['room', 'talk', 'speaker', 'date', 'start', 'minutes', 'words', 'caption_languages', 'peak_viewers', 'viewer_minutes', 'cost_usd']];
  for (const room of r.rooms) for (const t of room.talks) {
    const d = new Date(t.startedAt);
    rows.push([room.name, t.title, t.speakers.length ? t.speakers.join('; ') : t.speaker, dayOf(t.startedAt), d.toTimeString().slice(0, 5), (t.durationMs / 60000).toFixed(1), t.words, t.languages.join(' '), t.peakViewers, t.viewerMinutes, t.costUsd.toFixed(2)]);
  }
  res.set('Content-Disposition', `attachment; filename="opencaptions-report${r.day ? `-${r.day}` : ''}.csv"`);
  res.type('text/csv').send('\ufeff' + rows.map((x) => x.map(cell).join(',')).join('\r\n') + '\r\n'); // BOM: Excel reads the accents
});

// ---- MCP (Model Context Protocol): AI assistants (Claude, ChatGPT, Cursor) read the rooms, talks, transcripts and the
// report with the crew password, like the REST calls above. Read-only: no tool changes anything yet.
// shortcut: plain JSON-RPC on POST (Streamable HTTP with JSON replies, no sessions or server streams); move to
// @modelcontextprotocol/sdk when a tool needs progress updates or to message the assistant first.
const mcpRoom = (id) => {
  const st = visibleStages().find((s) => s.id === id);
  if (!st) throw new Error(`unknown room "${id}"; list_rooms has the ids`);
  return st;
};
const roomsArg = (room) => (room ? [mcpRoom(room)] : visibleStages());
const clock = (ms) => new Date(ms).toISOString().slice(11, 19); // a moment in the talk, 00:12:05
/** @type {{ name: string, description: string, inputSchema: object, run: (args: any) => any }[]} */
const MCP_TOOLS = [
  { name: 'list_rooms', description: 'The event\'s rooms: what each captions now, its languages, and whether it is live.',
    inputSchema: { type: 'object', properties: {} },
    run: () => ({ event: eventName(), rooms: visibleStages().map(roomSummary) }) },
  { name: 'list_talks', description: 'Talks with captions, newest first, optionally for one day (YYYY-MM-DD) or room.',
    inputSchema: { type: 'object', properties: { day: { type: 'string', description: 'YYYY-MM-DD' }, room: { type: 'string', description: 'room id' } } },
    run: ({ day, room }) => talkList(roomsArg(room), true).filter((t) => !day || dayOf(t.startedAt) === day) },
  { name: 'get_transcript', description: 'A talk\'s transcript as text, in the language spoken ("orig") or a translation. Without a talk id, the talk in progress.',
    inputSchema: { type: 'object', properties: { room: { type: 'string' }, talk: { type: 'string', description: 'talk id from list_talks' }, lang: { type: 'string', description: 'orig, en, es…' } }, required: ['room'] },
    run: ({ room, talk, lang }) => {
      const st = mcpRoom(room);
      if (!isCurrent(st, talk) && !talkInfo(st, talk)) throw new Error('unknown talk; list_talks has the ids');
      const all = talkSegs(st, talk);
      const channel = channelIn(st, all, lang);
      return toTXT(all.filter((s) => s.channel === channel)) || '(no captions in this language yet)';
    } },
  { name: 'search_transcripts', description: 'Find a word or phrase in every transcript of the event (any language). Returns the room, talk, time and quote.',
    inputSchema: { type: 'object', properties: { phrase: { type: 'string' }, room: { type: 'string' }, day: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['phrase'] },
    run: ({ phrase, room, day }) => {
      const q = String(phrase || '').trim().toLowerCase();
      if (!q) throw new Error('phrase required');
      const hits = [];
      for (const st of roomsArg(room)) for (const m of roomTalks(st)) {
        if (day && dayOf(m.startedAt) !== day) continue;
        for (const x of talkSegs(st, m.id)) {
          if (hits.length >= 50) return { phrase, hits, more: true };
          if (String(x.text).toLowerCase().includes(q)) {
            hits.push({ room: st.def.name, roomId: st.id, talk: m.title || '', talkId: m.id, lang: x.channel, at: clock(x.start || 0), time: m.startedAt ? new Date(m.startedAt + (x.start || 0)).toISOString() : '', speaker: x.spk || '', quote: x.text });
          }
        }
      }
      return { phrase, hits };
    } },
  { name: 'ask_event', description: 'Ask a question about the whole event (every room and talk) and get a short answer with the talks, rooms and moments it comes from. Answers only from what was said.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' }, lang: { type: 'string', description: 'language of the answer: en, es…' } }, required: ['question'] },
    run: ({ question, lang }) => askEvent({
      docs: () => visibleStages().flatMap((st) => roomTalks(st).map((m) => ({ ref: { roomId: st.id, room: st.def.name, talkId: m.id, talk: m.title || '' }, segs: talkSegs(st, m.id) }))),
      lang: LANG_OK(lang) ? lang : 'en', question, clientKey: 'mcp',
    }) },
  { name: 'event_report', description: 'The event report: every talk with its length, words, languages, audience and cost; optionally one day (YYYY-MM-DD).',
    inputSchema: { type: 'object', properties: { day: { type: 'string', description: 'YYYY-MM-DD' } } },
    run: ({ day }) => eventReport(dayParam(day)) },
];
const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
app.post('/mcp', apiRateLimit, crew, async (req, res) => {
  const msg = req.body || {};
  const reply = (body) => res.json({ jsonrpc: '2.0', id: msg.id ?? null, ...body });
  if (Array.isArray(msg)) return reply({ error: { code: -32600, message: 'one message per request' } });
  if (msg.id === undefined) return res.status(202).end(); // a notification (initialized, cancelled): nothing to answer
  const p = msg.params || {};
  if (msg.method === 'initialize') {
    return reply({ result: { protocolVersion: MCP_VERSIONS.includes(p.protocolVersion) ? p.protocolVersion : MCP_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'opencaptions', version: VERSION } } });
  }
  if (msg.method === 'ping') return reply({ result: {} });
  if (msg.method === 'tools/list') return reply({ result: { tools: MCP_TOOLS.map(({ run, ...t }) => t) } }); // eslint-disable-line no-unused-vars
  if (msg.method !== 'tools/call') return reply({ error: { code: -32601, message: `unknown method ${msg.method}` } });
  const tool = MCP_TOOLS.find((t) => t.name === p.name);
  if (!tool) return reply({ error: { code: -32602, message: `unknown tool ${p.name}` } });
  try {
    const out = await tool.run(p.arguments || {});
    reply({ result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] } });
  } catch (e) { reply({ result: { content: [{ type: 'text', text: e.message }], isError: true } }); }
});
app.all('/mcp', (req, res) => res.set('Allow', 'POST').status(405).json({ error: 'POST only: this server sends no streams' }));

// ---- every transcript in one .zip, for the organizers' archive: a folder per room, one per talk ("2026-10-08 10.30
// Opening keynote"), and SRT, VTT and TXT in each of its languages (original.* is what was spoken). The same talks
// as the report and the same files as the single-talk export. Admin only; in Just for me, only the personal room. ----
const ZIP_MAX_MB = 100; // built in memory: a whole multi-day event in many languages may need ?day= or ?room=
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`; };
app.get('/api/transcripts.zip', admin, async (req, res) => {
  const day = dayParam(req.query.day), room = String(req.query.room || '');
  const rooms = visibleStages().filter((st) => !room || st.id === room);
  if (room && !rooms.length) return res.status(404).json({ error: 'unknown room' });
  const zip = new Zip({ maxBytes: ZIP_MAX_MB * 1024 * 1024 });
  const taken = new Set(); // Windows and macOS ignore case: "Room A" and "room a" would be one folder
  const unique = (dir, name) => {
    let n = name;
    for (let i = 2; taken.has(`${dir}/${n}`.toLowerCase()); i++) n = `${name} (${i})`;
    taken.add(`${dir}/${n}`.toLowerCase());
    return n;
  };
  try {
    for (const st of rooms) {
      let roomDir = '';
      for (const m of roomTalks(st).sort((a, b) => a.startedAt - b.startedAt)) {
        if (day && dayOf(m.startedAt) !== day) continue;
        const all = talkSegs(st, m.id);
        if (!all.some((x) => x.channel === 'orig')) continue; // like the report: talks with captions
        roomDir ||= unique('', safeName(st.def.name, safeName(st.id)));
        const talkDir = unique(roomDir, safeName(`${dayOf(m.startedAt)} ${hhmm(m.startedAt)} ${m.title || ''}`, safeName(m.id), 100));
        const mtime = new Date(m.startedAt + all.reduce((a, x) => Math.max(a, x.end || 0), 0)); // when the talk ended
        const channels = [...new Set(all.map((x) => x.channel))].sort((a, b) => (a === 'orig' ? -1 : b === 'orig' ? 1 : a.localeCompare(b)));
        for (const ch of channels) {
          const segs = all.filter((x) => x.channel === ch);
          const file = `${roomDir}/${talkDir}/${ch === 'orig' ? 'original' : safeName(ch)}`;
          zip.add(`${file}.srt`, toSRT(segs), mtime);
          zip.add(`${file}.vtt`, toVTT(segs), mtime);
          zip.add(`${file}.txt`, toTXT(segs), mtime);
        }
        await new Promise((r) => setImmediate(r)); // a big archive doesn't hold up the live captions
      }
    }
  } catch (e) {
    if (!(e instanceof ZipTooLarge)) throw e;
    return res.status(413).json({ error: `Too many transcripts for one download (over ${ZIP_MAX_MB} MB): download one day (?day=YYYY-MM-DD) or one room (?room=) at a time.`, maxMB: ZIP_MAX_MB });
  }
  if (!zip.count) return res.status(404).json({ error: day ? `no transcripts on ${day}` : 'no transcripts yet' });
  const name = `opencaptions-transcripts${day ? `-${day}` : ''}${room ? `-${room}` : ''}.zip`.replace(/[^\w.-]/g, '_');
  res.set('Content-Disposition', `attachment; filename="${name}"`);
  res.type('application/zip').send(zip.toBuffer());
});

// ---- caption a recording: a file from anyone's computer becomes a transcript of a room, much faster than real time,
// without going through the live room (src/recording.js). Admin only; the file is deleted once it's captioned. ----
const recordings = new Recordings({
  store, glossary,
  room: (id) => visibleStages().find((st) => st.id === id)?.def || null,
  busy: () => [...stages.values()].some((st) => st.engines.size > 0 && !st.gated),
});
mountRecordings(app, { admin, recordings });

// ---- audience AI: "what did I miss?" summaries and questions about the talk (see src/assist.js) ----
const LANG_OK = (l) => LANG_RE.test(l || '');
// The picture of a slide the room's computer shared (src/slides.js): as public as the room's live captions.
app.get('/api/stages/:id/slides/:slide', getStage, (req, res, next) => (isPrivate(req.params.id) ? crew(req, res, next) : next()), (req, res) => {
  const slide = req.stage.slides.get(req.params.slide);
  if (!slide) return res.status(404).json({ error: 'unknown slide' });
  res.set('Cache-Control', 'private, max-age=3600'); // a slide's id never points at another picture
  res.type('image/jpeg').send(slide.jpeg);
});

// A talk's page: chapters and key quotes in the reader's language (src/assist.js highlights).
app.get('/api/stages/:id/highlights', getStage, talkAccess, async (req, res) => {
  const st = req.stage;
  const talkId = String(req.query.talk || st.talk.id);
  const info = talkInfo(st, talkId);
  if (!info) return res.status(404).json({ error: 'unknown talk' });
  const lang = LANG_OK(req.query.lang) ? req.query.lang : 'en';
  res.json(await highlights({ segs: talkSegs(st, talkId), key: `${st.id}/${talkId}`, lang, live: isCurrent(st, talkId), title: info.title }));
});

app.get('/api/stages/:id/summary', getStage, talkAccess, async (req, res) => {
  const st = req.stage;
  const talkId = req.query.talk || st.talk.id;
  const lang = LANG_OK(req.query.lang) ? req.query.lang : (st.source || 'en');
  const scope = req.query.scope === 'recent' ? 'recent' : 'full';
  const info = talkInfo(st, talkId);
  if (!info) return res.status(404).json({ error: 'unknown talk' });
  const out = await summarize({ segs: talkSegs(st, talkId), key: `${st.id}/${talkId}`, lang, scope, live: info.current, title: info.title });
  res.set('Cache-Control', 'no-store').json(out);
});

// A question to the whole event, across every room and talk this person may read (src/assist.js askEvent).
app.post('/api/ask-event', async (req, res) => {
  const lang = LANG_OK(req.body?.lang) ? req.body.lang : 'en';
  // Every transcript is read only once the asker is within the limits (askEvent calls this).
  const docs = () => visibleStages().flatMap((st) => roomTalks(st).filter((m) => canReadTalk(req, st, m.id))
    .map((m) => ({ ref: { roomId: st.id, room: st.def.name, talkId: m.id, talk: m.title || '' }, segs: talkSegs(st, m.id) })));
  try {
    const ip = clientIp(req), browser = String(req.body?.client || '');
    res.json(await askEvent({ docs, lang, question: req.body?.question, ip, clientKey: /^[\w-]{8,40}$/.test(browser) ? `${ip}|${browser}` : ip }));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.status ? e.message : 'internal error' });
  }
});

// A word tapped in the captions: what it means, in plain words in the reader's language (src/assist.js explain).
app.post('/api/stages/:id/explain', getStage, async (req, res) => {
  const st = req.stage;
  const talkId = req.body?.talk || st.talk.id;
  if (!canReadTalk(req, st, talkId)) return res.status(401).json({ error: 'admin token required' });
  const lang = LANG_OK(req.body?.lang) ? req.body.lang : 'en';
  const info = talkInfo(st, talkId);
  if (!info) return res.status(404).json({ error: 'unknown talk' });
  try {
    const ip = clientIp(req), browser = String(req.body?.client || '');
    res.json(await explain({ segs: talkSegs(st, talkId), key: `${st.id}/${talkId}`, lang, term: req.body?.term, ip, clientKey: /^[\w-]{8,40}$/.test(browser) ? `${ip}|${browser}` : ip, title: info.title }));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.status ? e.message : 'internal error' });
  }
});

app.post('/api/stages/:id/ask', getStage, async (req, res) => {
  const st = req.stage;
  const talkId = req.body?.talk || st.talk.id;
  if (!canReadTalk(req, st, talkId)) return res.status(401).json({ error: 'admin token required' });
  const lang = LANG_OK(req.body?.lang) ? req.body.lang : 'en';
  const info = talkInfo(st, talkId);
  if (!info) return res.status(404).json({ error: 'unknown talk' });
  try {
    const ip = clientIp(req), browser = String(req.body?.client || '');
    res.json(await ask({ segs: talkSegs(st, talkId), key: `${st.id}/${talkId}`, lang, question: req.body?.question, ip, clientKey: /^[\w-]{8,40}$/.test(browser) ? `${ip}|${browser}` : ip, title: info.title }));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.status ? e.message : 'internal error' });
  }
});

// Agenda: names talks automatically (see src/schedule.js). Public read = the event's program.
// Room computers in a browser get a one-minute, single-use ticket for the audio socket (the password goes in this
// request's header, never in the WebSocket URL, where proxies log it). The native agent sends its header directly.
const tickets = new Map(); // ticket → { until, stage } (stage: the one room a room link's browser may send to)
setInterval(() => { for (const [k, v] of tickets) if (v.until < Date.now()) tickets.delete(k); }, 60_000).unref();
app.post('/api/ingest/ticket', need('ingest'), (req, res) => {
  const ticket = crypto.randomBytes(24).toString('base64url');
  tickets.set(ticket, { until: Date.now() + 60_000, stage: roomOf(req.who) });
  res.json({ ticket, expiresIn: 60 });
});
const useTicket = (t, stage) => { const v = t && tickets.get(t); tickets.delete(t); return !!v && v.until > Date.now() && (!v.stage || v.stage === stage); };
/** The room a room link signed this browser in for (it sends audio there and nowhere else); undefined: any room. */
const roomOf = (who) => (who?.role === 'ingest' ? who.session?.stage : undefined);
// A room link (a room's Sound section, the setup wizard): /ingest.html?stage=…&link=<code>. Opening it signs that one browser
// in to send audio and nothing else (an 'ingest' session, listed in Settings → Security), so nobody has to find the
// room-computer password. The code works once, for 30 minutes, and only its hash is kept. A browser that can already
// send audio (the server computer, a signed-in dashboard) doesn't use it up.
const LINK_MINUTES = 30;
const roomLinks = new Map(); // sha256(code) → { stage, expires }
const linkHash = (c) => crypto.createHash('sha256').update(String(c)).digest('hex');
setInterval(() => { for (const [k, v] of roomLinks) if (v.expires < Date.now()) roomLinks.delete(k); }, 60_000).unref();
app.post('/api/ingest/link', admin, (req, res) => {
  const st = stages.get(String(req.body?.stage || ''));
  if (!st) return res.status(404).json({ error: 'unknown stage' });
  const code = crypto.randomBytes(18).toString('base64url');
  roomLinks.set(linkHash(code), { stage: st.id, expires: Date.now() + LINK_MINUTES * 60_000 });
  recordChange({ kind: 'auth.link', target: st.id, after: st.def.name, summary: `Link made for a room computer (${st.def.name})` });
  res.json({ url: `${publicUrl(req)}/ingest.html?stage=${encodeURIComponent(st.id)}&link=${code}`, expiresIn: LINK_MINUTES * 60 });
});
app.post('/api/ingest/link/use', (req, res) => {
  if (!originAllowed(req)) return res.status(403).json({ error: 'refused: this request came from another website' });
  const who = identify(req, reqUrl(req));
  const h = linkHash(req.body?.link || ''), l = roomLinks.get(h);
  if (allows(who, 'ingest') && (!roomOf(who) || roomOf(who) === l?.stage)) return res.json({ ok: true, already: true });
  roomLinks.delete(h);
  if (!l || l.expires < Date.now()) {
    if (!noteAuthFailure(req)) return res.set('Retry-After', '600').status(429).json({ error: 'too many failed attempts: wait 10 minutes' });
    return res.status(401).json({ error: 'This link was already used or is more than 30 minutes old. Make a new one in the dashboard: the room → Sound.' });
  }
  const name = stages.get(l.stage)?.def.name || l.stage;
  const { cookie } = createSession({ role: 'ingest', device: `Room computer · ${name}`, via: 'link', stage: l.stage }, req);
  console.log(`[sign-in] the room computer of “${name}” (a sound link) from ${clientIp(req)}`);
  res.set('Set-Cookie', cookie).json({ ok: true, stage: l.stage });
});

// Alerts on the organizer's phone (src/alerts.js): the server checks every 5 s and messages ntfy, Telegram, Slack,
// Discord or a webhook when a room loses its sound, the AI keeps failing, a talk runs over or the internet drops.
const alerts = new Alerts({ log: (m) => console.warn(`  ${m}`) });
/** Is this room supposed to be on air? No agenda for it: always. Otherwise during a talk, or 30 min before one. */
function onAir(id, now = Date.now()) {
  if (!schedule.entries.some((e) => e.stage === id)) return true;
  const { current, nextTalk } = schedule.slot(id, now);
  return (!!current && !current.break) || (!!nextTalk && nextTalk.start - now < 30 * 60_000);
}
setInterval(() => {
  alerts.observe({
    stages: [...stages.values()].map((st) => ({ id: st.id, name: st.def.name, ingest: !!st.ingest, had: !!st.hadIngest, alerts: [...st.alerts], dueTalk: st.dueTalk, expected: onAir(st.id) })),
    failover: failover?.status() || null,
    tunnel: tunnel.status(),
  });
}, Number(process.env.ALERTS_TICK_MS || 5000)).unref();
// Connectors (src/integrations.js): captions into Zoom, YouTube Live and Teams, and webhooks. Allowed in Event mode:
// a Zoom caption link only exists once the meeting has started.
app.get('/api/integrations', admin, (req, res) => res.json({ connectors: integrations.list() }));
app.post('/api/integrations', admin, async (req, res) => {
  try {
    const c = await integrations.add(req.body || {});
    recordChange({ kind: 'integration.add', summary: `${c.type} connected to room "${stages.get(c.stage)?.def.name || c.stage}"` });
    res.json(c);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/integrations/:id', admin, (req, res) => {
  if (!integrations.remove(req.params.id)) return res.status(404).json({ error: 'unknown connector' });
  recordChange({ kind: 'integration.remove', summary: 'Connector removed' });
  res.json({ ok: true });
});
// Vision mixers (src/switcher.js): vMix or OBS switching to a break scene pauses that room's captions.
app.get('/api/switchers', admin, (req, res) => res.json({ switchers: switchers.list() }));
app.post('/api/switchers', admin, (req, res) => {
  try { res.json(switchers.add(req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete('/api/switchers/:id', admin, (req, res) => (switchers.remove(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'unknown vision mixer' })));

app.post('/api/integrations/:id/test', admin, (req, res) => (integrations.test(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'unknown connector' })));

app.get('/api/alerts', admin, (req, res) => res.json(publicConfig(alerts.cfg)));
app.put('/api/alerts', admin, async (req, res) => {
  try {
    const channels = mergeChannels(req.body?.channels, alerts.cfg.channels);
    for (const c of channels) for (const u of [c.url, c.server]) if (u) await checkPullUrl(u, { httpOnly: true, lan: true }); // same SSRF check as webhooks
    const lang = req.body?.lang === 'es' ? 'es' : 'en';
    alerts.configure({ channels, lang });
    recordChange({ kind: 'alerts', summary: channels.length ? `Alerts go to ${channels.map((c) => c.type).join(', ')}` : 'Alerts turned off' });
    res.json(publicConfig(alerts.cfg));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/alerts/test', admin, async (req, res) => {
  const type = String(req.body?.type || '');
  if (!alerts.cfg.channels.some((c) => !type || c.type === type)) return res.status(400).json({ error: type ? `${type} isn't set up` : 'add where alerts should go first' });
  res.json({ results: await alerts.test(type) });
});
// Pause them (a rehearsal, the end of the day): crew too, it's their phone that buzzes.
app.post('/api/alerts/snooze', crew, (req, res) => {
  const minutes = Math.max(0, Math.min(24 * 60, Number(req.body?.minutes) || 0));
  alerts.configure({ snoozeUntil: minutes ? Date.now() + minutes * 60_000 : 0 });
  recordChange({ kind: 'alerts', summary: minutes ? `Alerts paused for ${minutes >= 60 ? `${Math.round(minutes / 60)} h` : `${minutes} min`}` : 'Alerts resumed' });
  res.json(publicConfig(alerts.cfg));
});

// ---------------- sign-in (src/auth.js, src/oidc.js) ----------------
// What the sign-in screen offers. Public: it reveals nothing but which ways in exist.
app.get('/api/auth/config', (req, res) => res.json({ password: !oidc.only, sso: oidcEnabled ? oidc.label : null, claim: oidc.only ? 'no' : claimState(!!setup.done) }));
// First run (src/auth.js claimState): the person who installed it chooses the admin password and is signed in.
app.post('/api/auth/claim', (req, res) => {
  if (!originAllowed(req)) return res.status(403).json({ error: 'refused: this request came from another website' });
  const password = String(req.body?.password || '');
  if (password.length < 10 || password.length > 200) return res.status(400).json({ error: 'the password needs at least 10 characters' });
  if (oidc.only || !claimAdmin(password, !!setup.done)) return res.status(409).json({ error: 'this install already has an admin password' });
  const { session, cookie } = createSession({ role: 'admin', device: String(req.body?.device || ''), via: 'password' }, req);
  recordChange({ kind: 'event', summary: 'Admin password chosen (first run)' });
  res.set('Set-Cookie', cookie).json({ ok: true, role: 'admin', device: session.device, crew: tokens.crew });
});
/** Who this browser is signed in as ({ role: null } when it isn't), and whether the setup is finished: the dashboard needs both first. */
const meInfo = (who) => (!who || who.role === 'ingest' ? { role: null, sso: oidcEnabled ? oidc.label : null }
  : { role: who.role, via: who.via, label: who.label, session: who.session?.pid || null, expiresAt: who.session?.expiresAt || null, twoFactor: twoFactorOn(), sso: oidcEnabled ? oidc.label : null, setup: { done: !!setup.done, mode: setup.mode === 'personal' ? 'personal' : 'event', locked: !!setup.locked } });
app.get('/api/auth/me', (req, res) => {
  const who = identify(req, reqUrl(req));
  if (allows(who, 'admin')) learnAddress(req);
  res.json(meInfo(who));
});
app.post('/api/auth/login', (req, res) => {
  if (!originAllowed(req)) return res.status(403).json({ error: 'refused: this request came from another website' });
  if (oidc.only) return res.status(403).json({ error: `sign in with ${oidc.label}` });
  const b = req.body || {};
  const role = roleFor(String(b.password || ''));
  const failed = (body) => (noteAuthFailure(req) ? res.status(401).json(body) : res.set('Retry-After', '600').status(429).json({ error: 'too many failed attempts: wait 10 minutes' }));
  if (!role) { console.log(`[sign-in] wrong password from ${clientIp(req)}`); return failed({ error: 'wrong password' }); }
  if (role === 'admin' && twoFactorOn()) {
    if (!b.code) return res.status(401).json({ need: 'code' });
    const ok = checkCode(twoFactorSecret(), b.code);
    if (ok === 'used') return res.status(401).json({ need: 'code', error: 'that code was just used: wait for the next one' }); // not a guess: no counted failure
    if (!ok) return failed({ need: 'code', error: 'wrong code' });
  }
  spendStartupCode(String(b.password));
  const { session, cookie } = createSession({ role, device: String(b.device || ''), via: 'password' }, req);
  console.log(`[sign-in] ${role}${session.device ? ` (${session.device})` : ''} from ${clientIp(req)}`);
  res.set('Set-Cookie', cookie).json({ ok: true, role, device: session.device });
});
app.post('/api/auth/logout', (req, res) => {
  const who = identify(req, reqUrl(req));
  if (who?.session) endSessions((s) => s === who.session);
  res.set('Set-Cookie', clearCookie(req)).json({ ok: true });
});
// Signed-in devices: see them, sign one out, or every other one (a lost laptop, a volunteer who left).
app.get('/api/auth/sessions', admin, (req, res) => res.json(listSessions(req.who.session)));
app.delete('/api/auth/sessions/:id', admin, (req, res) => {
  const gone = listSessions().find((s) => s.id === req.params.id);
  if (!gone || !endSessions((s) => s.pid === req.params.id)) return res.status(404).json({ error: 'not signed in' });
  recordChange({ kind: 'auth.signout', summary: `Signed out "${gone.device}"` });
  res.json({ ok: true });
});
app.post('/api/auth/sessions/sign-out-others', admin, (req, res) => {
  const n = endSessions((s) => s !== req.who.session);
  if (n) recordChange({ kind: 'auth.signout', summary: `Signed out ${n} other device${n === 1 ? '' : 's'}` });
  res.json({ ok: true, signedOut: n });
});
// Passwords: which exist and whether .env sets them (never their values); change a generated one.
app.get('/api/auth/passwords', admin, (req, res) => res.json(['admin', 'crew', 'ingest'].map((which) => ({ which, fromEnv: passwordFromEnv(which) }))));
app.post('/api/auth/passwords/:which', admin, (req, res) => {
  const which = req.params.which;
  if (!['admin', 'crew', 'ingest'].includes(which)) return res.status(404).json({ error: 'unknown password' });
  try {
    const r = changePassword(/** @type {'admin' | 'crew' | 'ingest'} */ (which), req.who.session || null);
    recordChange({ kind: 'auth.password', summary: `${which[0].toUpperCase()}${which.slice(1)} password changed${r.signedOut ? ` (${r.signedOut} device${r.signedOut === 1 ? '' : 's'} signed out)` : ''}` });
    res.json({ ok: true, password: r.value, signedOut: r.signedOut });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// Two-factor sign-in for the admin password: start (QR code for the app), confirm with a code, turn off.
app.post('/api/auth/2fa/start', admin, async (req, res) => {
  const t = startTwoFactor();
  res.json({ ...t, qr: await (await qrcode()).toString(t.uri, { type: 'svg', margin: 1 }) });
});
app.post('/api/auth/2fa/confirm', admin, (req, res) => {
  try { confirmTwoFactor(req.body?.code); } catch (e) { return res.status(400).json({ error: e.message }); }
  recordChange({ kind: 'auth.2fa', summary: 'Two-factor sign-in turned on' });
  res.json({ ok: true, twoFactor: true });
});
app.post('/api/auth/2fa/disable', admin, (req, res) => {
  // On the server computer itself no code is needed: someone who lost the phone can turn it off there.
  try { disableTwoFactor(req.body?.code, { force: req.who.via === 'local' }); } catch (e) { return res.status(400).json({ error: e.message }); }
  recordChange({ kind: 'auth.2fa', summary: 'Two-factor sign-in turned off' });
  res.json({ ok: true, twoFactor: false });
});
// Company sign-in: off to the provider, and back.
app.get('/auth/oidc/start', async (req, res) => {
  if (!oidcEnabled) return res.status(404).send('Company sign-in is not set up (OIDC_ISSUER, OIDC_CLIENT_ID).');
  try {
    const { url, binding } = await startFlow(redirectFor(req), cleanDevice(String(req.query.device || '')));
    res.set('Set-Cookie', `oc_oidc=${binding}; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600${req.secure ? '; Secure' : ''}`).redirect(url);
  } catch (e) { res.redirect(`/admin.html?signin=${encodeURIComponent(e.message)}`); }
});
app.get('/auth/oidc/callback', async (req, res) => {
  const back = (msg) => res.append('Set-Cookie', 'oc_oidc=; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0').redirect(`/admin.html${msg ? `?signin=${encodeURIComponent(msg)}` : ''}`);
  if (req.query.error) return back(String(req.query.error_description || req.query.error));
  try {
    const u = await finishFlow({ state: req.query.state, code: req.query.code, binding: cookieValue(req, 'oc_oidc') });
    const role = roleForEmail(u.email);
    if (!role) { noteAuthFailure(req); return back(`${u.email} isn't allowed to open this dashboard: ask an admin to add it to OIDC_ADMINS or OIDC_CREW`); }
    const { cookie } = createSession({ role, device: `${u.email}${u.device && u.device !== 'A browser' ? ` · ${u.device}` : ''}`, via: 'sso' }, req);
    res.append('Set-Cookie', cookie);
    actor.run({ role, via: 'session', label: u.email }, () => recordChange({ kind: 'auth.signin', summary: `${u.email} signed in with ${oidc.label}` }));
    back('');
  } catch (e) { back(e.message); }
});

// Just for me: call apps open on this computer, so the personal page can suggest capturing the call.
app.get('/api/me/calls', admin, async (req, res) => {
  if (!personal()) return res.json({ apps: [] }); // an event's server doesn't look at what runs on it (and the page needn't fail loudly)
  res.json({ apps: await openCallApps(), platform: process.platform });
});

app.get('/api/setup', crew, (req, res) => {
  if (allows(req.who, 'admin')) learnAddress(req);
  res.json({
    done: !!setup.done,
    locked: !!setup.locked,
    name: config.event.name,
    named: config.event.named,
    timezone: eventZone(), // what the agenda's HH:MM times mean
    timezoneFixed: tzFixed,
    agendaForceMin: config.agendaForceMin,
    agendaForceFixed,
    opensAt: setup.opensAt || '', closesAt: setup.closesAt || '', beforeText: setup.beforeText || '', afterText: setup.afterText || '',
    languages: config.event.languages,
    mode: setup.mode === 'personal' ? 'personal' : 'event',
    eventDone: !!setup.eventDone,
    addedLanguages: setup.languages || {},
    builtInLanguages: Object.keys(baseLanguages),
    removedLanguages: setup.removedLanguages || [],
    publicTranscripts: PUBLIC_TRANSCRIPTS,
    publicTranscriptsFixed: transcriptsFixed,
    credit: setup.credit !== false,
    speechModel: speechModel(),
    speechModelFixed: transcribeFixed,
    defaultTargets: config.event.defaultTargets.filter((c) => c in config.event.languages),
    stages: [...stages.values()].map((s) => ({ id: s.id, name: s.def.name, source: s.def.source, spoken: s.def.spoken || [], targets: s.def.targets, pull: allows(req.who, 'admin') ? s.def.pull || '' : redactUrl(s.def.pull || '') })),
    ffmpeg: !!ffmpegBin(), // OBS / vMix can stream a room's sound in only through ffmpeg
    engine: config.engine,
    primaryEngine: config.primaryEngine,
    failover: failoverStatus(),
    ai: keyInfo(),
    aiNow: aiNow(),
    textApi: textApiInfo(),
    updateCheck: updatesOn(),
    updateCheckFixed: !updateCheckEnv,
    tunnel: tunnel.status(),
    tunnelTokenSaved: !!readSecret('tunnelToken'),
    tunnelMoved, // the free address is not the one the QR codes were printed with
    ...addressInfo(),
    lanUrl: lanUrl(),
    port: config.port,
    publicUrl: publicUrl(req),
  });
});
app.put('/api/setup', admin, (req, res) => {
  const b = req.body || {};
  const patch = {};
  // Check everything before changing anything: a bad time zone must not leave a half-applied rename.
  const name = String(b.name || '').trim().slice(0, 80);
  if ('name' in b && !name) return res.status(400).json({ error: 'name required' });
  const zone = 'timezone' in b ? zoneName(String(b.timezone || '')) : null;
  if ('timezone' in b && !zone) return res.status(400).json({ error: 'unknown time zone' });
  for (const k of ['opensAt', 'closesAt']) if (k in b && b[k] !== '' && !(WALL_RE.test(String(b[k])) && Number.isFinite(Date.parse(b[k])))) return res.status(400).json({ error: `${k}: YYYY-MM-DDTHH:MM, or empty` });
  const opens = 'opensAt' in b ? b.opensAt : setup.opensAt, closes = 'closesAt' in b ? b.closesAt : setup.closesAt;
  if (opens && closes && Date.parse(closes) <= Date.parse(opens)) return res.status(400).json({ error: 'the audience pages must close after they open' });
  for (const k of ['beforeText', 'afterText']) if (k in b && (typeof b[k] !== 'string' || b[k].length > 500)) return res.status(400).json({ error: `${k}: up to 500 characters` });
  if ('publicTranscripts' in b && !TRANSCRIPT_MODES.includes(b.publicTranscripts)) return res.status(400).json({ error: 'publicTranscripts: current, all or none' });
  if ('publicTranscripts' in b && transcriptsFixed) return res.status(409).json({ error: 'PUBLIC_TRANSCRIPTS is set in .env: change it there and restart' });
  if ('agendaForceMin' in b && !(Number.isInteger(b.agendaForceMin) && b.agendaForceMin >= 0 && b.agendaForceMin <= 60)) return res.status(400).json({ error: 'agendaForceMin: whole minutes, 0 to 60 (0 = never)' });
  if ('agendaForceMin' in b && agendaForceFixed) return res.status(409).json({ error: 'AGENDA_FORCE_MIN is set in .env: change it there and restart' });
  if ('speechModel' in b && !['translate', 'transcribe'].includes(b.speechModel)) return res.status(400).json({ error: 'speechModel: translate or transcribe' });
  if ('speechModel' in b && transcribeFixed) return res.status(409).json({ error: 'TRANSCRIBE_MODEL is set in .env: change it there and restart' });
  if ('updateCheck' in b && !updateCheckEnv) return res.status(409).json({ error: 'UPDATE_CHECK=0 is set in .env: change it there and restart' });
  let added = null;
  if ('languages' in b) {
    const l = b.languages && typeof b.languages === 'object' ? Object.entries(b.languages) : null;
    if (!l || l.length > 40 || !l.every(([c, n]) => LANG_RE.test(c) && c !== 'orig' && typeof n === 'string' && n.trim() && n.length <= 40)) {
      return res.status(400).json({ error: 'languages: up to 40 { code: name } pairs, e.g. { "fr": "Français" }' });
    }
    added = Object.fromEntries(l.map(([c, n]) => [c, n.trim()]));
  }
  let removed = null;
  if ('removedLanguages' in b) {
    removed = Array.isArray(b.removedLanguages) ? [...new Set(b.removedLanguages.map(String))] : null;
    if (!removed || !removed.every((c) => c in baseLanguages)) return res.status(400).json({ error: `removedLanguages: codes of event.json's languages (${Object.keys(baseLanguages).join(', ')})` });
  }
  if (added || removed) {
    const next = offeredLanguages(added ?? setup.languages, removed ?? setup.removedLanguages);
    if (!Object.keys(next).length) return res.status(400).json({ error: 'keep at least one language' });
    // A language a room still uses can't go: say which room, so it's quick to fix.
    const gone = Object.keys(config.event.languages).filter((c) => !(c in next));
    const rooms = [...stages.values()].filter((st) => [st.def.source, ...st.def.targets].some((c) => gone.includes(c)));
    if (rooms.length) {
      const langs = gone.filter((c) => rooms.some((st) => [st.def.source, ...st.def.targets].includes(c))).map((c) => config.event.languages[c] || c);
      const names = rooms.map((st) => st.def.name);
      return res.status(409).json({ code: 'language-in-use', rooms: names, languages: langs, error: `${names.join(', ')} still ${rooms.length > 1 ? 'use' : 'uses'} ${langs.join(', ')}: change ${rooms.length > 1 ? 'those rooms' : 'that room'} first` });
    }
  }
  // Event mode protects the event: no setup changes, and no switching to Just for me (it takes the event offline).
  if (setup.locked && ('name' in b || 'timezone' in b || 'languages' in b || 'removedLanguages' in b || 'publicTranscripts' in b || 'speechModel' in b || b.mode === 'personal')) return res.status(423).json(LOCKED);
  if ('name' in b) {
    if (name !== config.event.name) patch.change = recordChange({ kind: 'event.rename', summary: `Event renamed to "${name}"`, before: config.event.name, after: name }).id;
    patch.name = config.event.name = name;
    config.event.named = true;
  }
  if ('done' in b) patch.done = !!b.done;
  if ('updateCheck' in b) {
    patch.updateCheck = !!b.updateCheck;
    if (b.updateCheck) checkNow();
  }
  if ('mode' in b) patch.mode = b.mode === 'personal' ? 'personal' : 'event'; // "just for me" or an event
  if (b.done && b.mode === 'event') patch.eventDone = true; // the wizard was finished for an event at least once
  if (zone && zone !== eventZone()) {
    const before = eventZone();
    patch.timezone = process.env.TZ = zone; // Node reads TZ again on the next date
    recordChange({ kind: 'event.timezone', summary: `Event time zone: ${zone}`, before, after: zone });
    reanchorAgenda(before, zone);
  }
  for (const k of ['opensAt', 'closesAt', 'beforeText', 'afterText']) if (k in b) patch[k] = String(b[k]).trim();
  if ('agendaForceMin' in b && b.agendaForceMin !== config.agendaForceMin) {
    const before = config.agendaForceMin;
    patch.agendaForceMin = config.agendaForceMin = b.agendaForceMin;
    patch.change = recordChange({ kind: 'event.agendaForce', summary: b.agendaForceMin ? `Rooms move on to the next talk at most ${b.agendaForceMin} min after its start` : 'Rooms never move on to the next talk without a pause', before, after: b.agendaForceMin }).id;
  }
  if (added) patch.languages = added;
  if (removed) patch.removedLanguages = removed;
  if (added || removed) config.event.languages = offeredLanguages(added ?? setup.languages, removed ?? setup.removedLanguages);
  if ('credit' in b && !!b.credit !== (setup.credit !== false)) {
    patch.change = recordChange({ kind: 'event.credit', summary: b.credit ? 'Audience pages say the captions come from OpenCaptions' : 'Audience pages no longer name OpenCaptions', before: !b.credit, after: !!b.credit }).id;
    patch.credit = !!b.credit;
  }
  if ('publicTranscripts' in b && b.publicTranscripts !== PUBLIC_TRANSCRIPTS) {
    patch.change = recordChange({ kind: 'transcripts.access', summary: `Transcripts: ${b.publicTranscripts}`, before: PUBLIC_TRANSCRIPTS, after: b.publicTranscripts }).id;
    PUBLIC_TRANSCRIPTS = patch.publicTranscripts = b.publicTranscripts;
  }
  if ('speechModel' in b && b.speechModel !== speechModel()) {
    const before = speechModel();
    useSpeechModel(b.speechModel);
    patch.change = recordChange({ kind: 'ai.speech', summary: speechSummary(b.speechModel), before, after: b.speechModel }).id;
  }
  const change = patch.change ?? null;
  delete patch.change;
  const modeChanged = 'mode' in patch && patch.mode !== (setup.mode === 'personal' ? 'personal' : 'event');
  if (patch.done && !setup.done) console.log(`[setup] finished: ${patch.mode === 'personal' ? 'Just for me' : `an event, ${stages.size} room${stages.size === 1 ? '' : 's'}`}`);
  saveSetup(patch);
  // Just for me never plays a room's sound: phones listening stop now, and Listen comes back with the event.
  if (modeChanged) for (const st of stages.values()) if (st.def.roomSound) st.emit('config');
  res.json({ ok: true, done: !!setup.done, name: config.event.name, change });
});

// Event mode on/off. Turning it off is deliberate (the dashboard asks first) and both are recorded.
app.post('/api/lock', admin, (req, res) => {
  const locked = !!req.body?.locked;
  if (locked !== !!setup.locked) {
    saveSetup({ locked });
    recordChange({ kind: 'event.lock', summary: locked ? 'Event mode on: setup locked' : 'Event mode off: setup unlocked', before: !locked, after: locked });
  }
  res.json({ locked: !!setup.locked });
});

app.get('/api/history', crew, (req, res) => {
  const crewOnly = req.who.role !== 'admin';
  const changes = history.recent({ limit: Math.min(500, Number(req.query.limit) || 200) });
  const trash = history.trash((id) => stages.has(id));
  res.json({
    locked: !!setup.locked,
    changes: crewOnly ? changes.map((c) => ({ ...c, before: redactDef(c.before), after: redactDef(c.after) })) : changes,
    trash: crewOnly ? trash.map((x) => ({ ...x, room: redactDef(x.room) })) : trash,
  });
});

// Undo one change: put back what it replaced. The undo is recorded too (and can itself be undone).
app.post('/api/history/:id/undo', admin, unlocked, async (req, res) => {
  const c = history.get(Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'unknown change' });
  if (history.undone.has(c.id)) return res.status(409).json({ error: 'already undone' });
  const undo = { undoes: c.id };
  try {
    if (c.kind === 'room.create') {
      const st = stages.get(c.target);
      if (!st) throw new Error('that room no longer exists');
      deleteRoom(st, { ...undo, summary: `Undo: room "${st.def.name}" removed again` });
    } else if (c.kind === 'room.delete') {
      if (stages.has(c.target)) throw new Error(`a room with the id "${c.target}" already exists`);
      const st = addStage(c.before);
      persistStages();
      recordChange({ kind: 'room.create', target: st.id, summary: `Room "${st.def.name}" restored`, after: clone(st.def), ...undo });
    } else if (c.kind === 'room.update') {
      const st = stages.get(c.target);
      if (!st) throw new Error('that room no longer exists');
      const old = clone(st.def);
      const def = normalizeStage({ ...c.before, id: st.id });
      validateStage(def);
      applyRoomDef(st, def, old);
      persistStages();
      recordChange({ kind: 'room.update', target: st.id, summary: `Room "${def.name}" put back as before`, before: old, after: clone(def), ...undo });
    } else if (c.kind === 'rooms.order') {
      const before = [...stages.keys()];
      orderStages(c.before);
      persistStages();
      recordChange({ kind: 'rooms.order', summary: 'Rooms put back in their order', before, after: [...stages.keys()], ...undo });
    } else if (c.kind === 'agenda.set') {
      const before = schedule.entries.map((e) => ({ ...e }));
      schedule.set(c.before || []);
      recordChange({ kind: 'agenda.set', summary: `Agenda put back (${(c.before || []).length} talks)`, before, after: clone(c.before), ...undo });
    } else if (c.kind === 'glossary.set') {
      const before = clone(glossary.data);
      glossary.set(c.before);
      recordChange({ kind: 'glossary.set', summary: 'Glossary put back', before, after: clone(glossary.data), ...undo });
    } else if (c.kind === 'event.rename') {
      const before = config.event.name;
      saveSetup({ name: (config.event.name = c.before) });
      recordChange({ kind: 'event.rename', summary: `Event renamed back to "${c.before}"`, before, after: c.before, ...undo });
    } else if (c.kind === 'ai.speech') {
      if (transcribeFixed) throw new Error('TRANSCRIBE_MODEL is set in .env: change it there and restart');
      const before = speechModel();
      useSpeechModel(c.before);
      recordChange({ kind: 'ai.speech', summary: `Undo: ${speechSummary(c.before)}`, before, after: c.before, ...undo });
    } else if (c.kind === 'engine.mode') {
      if (!failover) throw new Error('the offline backup is not available');
      failover.setMode(c.before);
      recordChange({ kind: 'engine.mode', summary: `AI mode back to ${c.before}`, before: c.after, after: c.before, ...undo });
    } else {
      throw new Error('this change cannot be undone');
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  res.json({ ok: true });
});

// "Run it on this computer" (src/local/mode.js): no key, or a free key out of quota → Whisper and Ollama on this
// machine, prepared while the server runs. Captions only at first; translations once Ollama has its model.
// Also the offline backup ('auto', standby): the same preparation, but only recorded in config for the failover.
const localMode = new LocalMode({
  apply: ({ speech, text, standby }) => {
    if (speech) Object.assign(config, { localAsrUrl: speech.url, localAsrApi: speech.api || '', localAsrLabel: speech.label, localAsrModel: speech.model || '', localLlmOff: true });
    else Object.assign(config, { localLlmOff: false, localLlmUrl: text.url, localLlmModel: text.model, localMtModel: text.mtModel || '' });
    checkLocal().catch(() => {});
    if (standby) { failover?.check().catch(() => {}); return; } // captions stay on Gemini; the failover now has its backup
    if (speech) {
      setEngine('local');
      if (!setup.localMode) saveSetup({ localMode: true }); // and again after a restart
    }
    for (const st of stages.values()) {
      st.log('info', speech ? 'captions now run on this computer (no translations yet)' : 'translations now run on this computer');
      st.reconfigure(st.def);
    }
    recordChange({ kind: 'ai.local', summary: speech ? 'AI: this computer (captions)' : 'AI: this computer (captions + translations)' });
  },
});
/** Back from "this computer" to Gemini (or simulated captions without a key). The local servers keep running. */
function leaveLocal() {
  localMode.reset();
  saveSetup({ localMode: false });
  setEngine(config.geminiApiKey || config.vertex ? 'gemini' : 'mock');
  for (const st of stages.values()) { st.log('info', `captions now come from ${config.engine === 'gemini' ? 'Gemini' : 'nowhere: simulated'}`); st.reconfigure(st.def); }
}
// apple: an Apple-chip Mac on macOS 26+, where "this computer" uses Apple's built-in speech (no big download).
const localStatus = () => ({ ...localMode.status(), engine: config.engine, hasKey: !!(config.geminiApiKey || config.vertex), apple: appleSupported() && process.arch === 'arm64', canLocal: !process.env.OC_DOCKER });
const NO_LOCAL = { error: 'no local AI on a server in Docker or the cloud: use Gemini', code: 'no-local-here' };
app.get('/api/local', admin, (req, res) => res.json(localStatus()));
app.post('/api/local/start', admin, (req, res) => {
  if (process.env.OC_DOCKER) return res.status(400).json(NO_LOCAL);
  saveSetup({ ai: 'local' });
  if (failover && failover.mode !== 'cloud') failover.setMode('cloud');
  localMode.start();
  res.json(localStatus());
});
app.post('/api/local/retry', admin, (req, res) => { localMode.retryText(); res.json(localStatus()); });
app.post('/api/local/stop', admin, (req, res) => {
  saveSetup({ ai: 'cloud' });
  if (localMode.status().state === 'ready') { leaveLocal(); recordChange({ kind: 'ai.local', summary: `AI: ${config.engine}` }); }
  res.json(localStatus());
});
// At start: this computer when that was the choice. A "Run it on this computer" from before choices were saved
// (setup.ai) was the way to captions without a key: with a key now, Gemini it is (Settings → AI switches back).
if (setup.localMode && !setup.ai && (config.geminiApiKey || config.vertex)) {
  saveSetup({ localMode: false });
  console.log('  AI: Gemini (a key is set). To caption on this computer instead: Dashboard → Settings → AI.');
} else if (setup.localMode && config.engine !== 'local') localMode.start();

// Offline backup: which engine the rooms use (auto | cloud | local). Only with Gemini as the main engine.
app.post('/api/engine', crew, (req, res) => {
  if (!failover) return res.status(400).json({ error: 'the offline backup needs Gemini as the main engine (see docs/local.md)' });
  const before = failover.mode;
  try { failover.setMode(String(req.body?.mode || '')); } catch (e) { return res.status(400).json({ error: e.message }); }
  const change = failover.mode !== before ? recordChange({ kind: 'engine.mode', summary: `AI mode: ${failover.mode}`, before, after: failover.mode }) : null;
  res.json({ ...failover.status(), change: change?.id ?? null });
});

// Gemini API key from the dashboard (src/aikey.js): check it with Google, save it, remove it. The key itself is
// never sent back. Saving works in Event mode too (a key out of quota mid-event must be replaceable).
app.post('/api/ai/key/check', admin, async (req, res) => {
  const key = String(req.body?.key || '').trim();
  if (!looksLikeKey(key)) return res.status(400).json({ ok: false, code: 'format' });
  res.json(await checkKey(key));
});
app.put('/api/ai/key', admin, async (req, res) => {
  const key = String(req.body?.key || '').trim();
  if (!looksLikeKey(key)) return res.status(400).json({ ok: false, code: 'format', error: 'That doesn\'t look like a Gemini API key (copy the whole key: it starts with "AQ.", or "AIza" if it\'s older)' });
  const check = req.body?.force ? { ok: true, code: 'unchecked' } : await checkKey(key);
  if (!check.ok) return res.status(400).json({ ...check, error: `Google didn't accept the key (${check.code})` });
  saveKey(key);
  Object.assign(config, { geminiApiKey: key, keySource: 'dashboard' });
  useKeyChange(`Gemini API key saved (…${key.slice(-4)})`);
  res.json({ ok: true, check: check.code, engine: config.engine, key: keyInfo() });
});
app.delete('/api/ai/key', admin, unlocked, (req, res) => {
  saveKey(null);
  const envKey = process.env.GEMINI_API_KEY || '';
  Object.assign(config, { geminiApiKey: envKey, keySource: envKey ? 'env' : '' });
  useKeyChange(envKey ? 'Saved Gemini API key removed: using the one in .env' : 'Gemini API key removed: simulated captions');
  res.json({ ok: true, engine: config.engine, key: keyInfo() });
});
// Another AI service for translations, summaries and questions (src/textapi.js): checked with one tiny request, then
// saved. An empty key keeps the saved one. The key is never sent back.
app.put('/api/ai/text', admin, async (req, res) => {
  const url = String(req.body?.url || '').trim(), model = String(req.body?.model || '').trim();
  const key = String(req.body?.key || '').trim() || (config.textApi.source === 'dashboard' ? config.textApi.key : '');
  if (!looksLikeUrl(url) || url.length > 500) return res.status(400).json({ ok: false, code: 'url', error: 'the address must be a web address, e.g. https://api.openai.com/v1' });
  if (!model || model.length > 200) return res.status(400).json({ ok: false, code: 'model', error: 'the model name is missing' });
  try { await checkPullUrl(url, { httpOnly: true, lan: true }); } catch (e) { return res.status(400).json({ ok: false, code: 'url', error: e.message }); }
  const check = await checkTextApi({ url, key, model });
  if (!check.ok) return res.status(400).json({ ...check, error: `the service didn't accept it (${check.code})` });
  saveTextApi({ url, key, model });
  recordChange({ kind: 'ai.text', summary: `Translations, summaries and questions: ${model} (${new URL(url).host})` });
  res.json({ ok: true, check: check.code, textApi: textApiInfo() });
});
// Which AI makes the captions (aiNow, below): one switch, the badge's and Settings → AI's: saved, so a restart keeps it.
app.post('/api/ai/use', admin, (req, res) => {
  const use = String(req.body?.use || '');
  if (!['cloud', 'local', 'auto', 'off', 'on'].includes(use)) return res.status(400).json({ error: 'use must be cloud|local|auto|off|on' });
  // Off: no AI sessions in any room until they're turned back on, or an AI is chosen (a hosted server left running
  // overnight). Rooms close theirs within a second (Stage#housekeeping); the server, the rooms' computers and the phones
  // stay connected. On: as before.
  if (use === 'off' || use === 'on') {
    if ((use === 'off') !== config.aiOff) {
      config.aiOff = use === 'off';
      saveSetup({ aiOff: config.aiOff });
      recordChange({ kind: 'ai.use', summary: config.aiOff ? 'Captions off: no AI until they are turned back on' : 'Captions back on' });
    }
    return res.json(aiNow());
  }
  const hasKey = !!(config.geminiApiKey || config.vertex);
  if (use === 'local' && process.env.OC_DOCKER) return res.status(400).json(NO_LOCAL);
  if (use !== 'local' && !hasKey) return res.status(400).json({ error: 'connect a Gemini key first (Settings → AI)', code: 'no-key' });
  if (use === 'auto' && !failover) return res.status(400).json({ error: 'the offline backup needs Gemini as the main AI when OpenCaptions starts', code: 'no-backup' });
  if (use === 'auto' && process.env.OC_DOCKER) return res.status(400).json({ error: 'no offline backup on a server in Docker or the cloud: if the venue loses internet, phones lose this server too', code: 'no-backup-here' });
  const was = aiNow().use;
  if (config.aiOff) config.aiOff = false; // back on: rooms start their sessions at the next words
  saveSetup({ ai: use, aiOff: false });
  if (use === 'local') {
    if (failover?.mode !== 'cloud') failover?.setMode('cloud'); // no switching back and forth by itself
    localMode.start(); // a backup already prepared becomes the main engine
  } else {
    const lm = localMode.status();
    if (lm.standby) localMode.reset(); // the backup's servers keep running: a later 'auto' is quick
    else if (setup.localMode || lm.state !== 'idle') leaveLocal();
    failover?.setMode(use === 'auto' ? 'auto' : 'cloud');
    if (use === 'auto') prepareBackup();
  }
  if (was !== use) recordChange({ kind: 'ai.use', summary: `AI: ${{ cloud: 'Gemini (cloud)', local: 'this computer', auto: 'Gemini, with this computer as backup' }[use]}` });
  res.json(aiNow());
});

app.delete('/api/ai/text', admin, (req, res) => {
  saveTextApi(null);
  recordChange({ kind: 'ai.text', summary: config.textApi.url ? 'Translations: back to the service in .env' : 'Translations, summaries and questions: back to Gemini' });
  res.json({ ok: true, textApi: textApiInfo() });
});

// "A new version is available" (src/updates.js): off with UPDATE_CHECK=0, or in Settings → System.
const updateCheckEnv = !/^(0|false|no|off)$/i.test(process.env.UPDATE_CHECK || '');
const updatesOn = () => updateCheckEnv && setup.updateCheck !== false;
startChecks(updatesOn);
// "Update now": the new files go over this copy, then the server stops with RESTART and scripts/start.js starts the
// new version. Phones, screens and room computers reconnect by themselves. Not in Event mode.
let updating = false;
// The Mac app's and the Windows launcher's "Check for Updates…" (and the dashboard's): asks GitHub now, even with the
// daily check off, since someone asked. Admin only: from this computer that's automatic (AUTH=auto).
app.post('/api/updates/check', admin, async (req, res) => {
  await checkNow();
  res.json({ current: VERSION, update: updateInfo(), live: visibleStages().map((s) => s.status()).filter((s) => s.engines.length && !s.gated).length });
});
app.post('/api/update', admin, unlocked, async (req, res) => {
  const up = updateInfo();
  if (!up?.canUpdate) return res.status(409).json({ error: 'this installation can\'t update itself: download the new version' });
  if (updating) return res.status(409).json({ error: 'already updating' });
  updating = true;
  try {
    await installUpdate();
  } catch (e) {
    updating = false;
    console.error('✗ update:', e.message);
    return res.status(502).json({ error: `The update didn't finish: ${e.stderr?.trim() || e.message}` });
  }
  recordChange({ kind: 'app.update', summary: `OpenCaptions updated to ${up.version}: restarting` });
  console.log(`\n${tty.sym.ok} OpenCaptions ${up.version} is in place. Restarting…`);
  res.json({ ok: true, version: up.version });
  setTimeout(() => shutdown(RESTART), 300); // the answer goes out first
});
const speechSummary = (m) => (m === 'transcribe' ? 'Speech model: captions only (Transcribe Live)' : 'Speech model: captions + translated voice (Live Translate)');
/** Switch the speech model (Settings): saved, and text-mode Gemini rooms reconnect with it like useKeyChange does. */
function useSpeechModel(m) {
  config.transcribeModel = m === 'transcribe' ? TRANSCRIBE_LIVE : '';
  saveSetup({ transcribeModel: config.transcribeModel });
  if (config.engine !== 'gemini') return; // simulated or local captions: used once Gemini is
  for (const st of stages.values()) {
    if (st.mode !== 'text') continue; // live / hybrid rooms always use Live Translate
    st.log('info', speechSummary(m));
    st.reconfigure(st.def);
  }
}
/** Apply a new (or no) key: fresh client, and rooms move between simulated captions and Gemini. */
function useKeyChange(summary) {
  resetClient();
  const want = config.geminiApiKey || config.vertex ? 'gemini' : 'mock';
  // A local engine (npm run local, or the offline backup right now) keeps running; the key is used when Gemini is.
  // Running on this computer from the dashboard's button: a new key means Gemini again.
  if (want === 'gemini' && localMode.status().state === 'ready') leaveLocal();
  const switching = config.engine !== 'local' && config.engine !== want;
  if (switching) { setEngine(want); config.primaryEngine = want; }
  for (const st of stages.values()) {
    if (config.engine !== 'gemini' && !switching) continue;
    st.log('info', switching ? (want === 'gemini' ? 'API key saved: captions now come from Gemini' : 'No API key: captions are simulated') : 'New API key in use');
    st.reconfigure(st.def);
  }
  recordChange({ kind: 'ai.key', summary });

}

// Public HTTPS address through Cloudflare Tunnel (src/tunnel.js). While it's on, its address is the public URL
// (QR codes, links, allowed origins); turning it off goes back to PUBLIC_URL. Locked in Event mode: stopping it
// would cut every phone off.
// Typed: checked first by asking that address for a one-time code only this server knows, so a typo, or a tunnel
// that points somewhere else, isn't printed on the QR codes. Some networks can't reach their own address from inside:
// then { force: true } saves it anyway.
const probes = new Set();
app.get('/api/address/probe', (req, res) => res.json({ mine: probes.has(String(req.query.n || '')) }));
app.post('/api/address', admin, unlocked, async (req, res) => {
  if (configuredPublicUrl) return res.status(409).json({ error: 'PUBLIC_URL is set in .env: change it there and restart', code: 'fixed' });
  let u;
  try { u = new URL(String(req.body?.url || '').trim().replace(/^(?!https?:\/\/)/i, 'https://')); } catch { /* below */ }
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname) || !u.hostname.includes('.') && !net.isIP(u.hostname.replace(/^\[|\]$/g, ''))) {
    return res.status(400).json({ error: 'type the address phones open, e.g. https://captions.example.com', code: 'format' });
  }
  let url = u.origin;
  if (!req.body?.force) {
    const n = crypto.randomBytes(12).toString('base64url');
    probes.add(n);
    // Where it answered, after redirects: an http:// address that the proxy sends to https:// is saved as https://.
    const at = await fetch(`${url}/api/address/probe?n=${n}`, { signal: AbortSignal.timeout(8000) })
      .then(async (r) => (/** @type {any} */ (await r.json())?.mine === true ? new URL(r.url).origin : '')).catch(() => '');
    probes.delete(n);
    if (!at) return res.status(400).json({ error: `OpenCaptions doesn't answer at ${url} from this server`, code: 'unreachable', url });
    url = at;
  }
  saveSetup({ ownUrl: url, ownTyped: true });
  if (tunnel.status().state === 'off') config.publicUrl = url;
  recordChange({ kind: 'address', summary: `Public address: ${url}`, after: url });
  res.json(addressInfo());
});
app.delete('/api/address', admin, unlocked, (req, res) => {
  if (setup.ownUrl) {
    saveSetup({ ownUrl: '', ownTyped: false });
    if (tunnel.status().state === 'off') config.publicUrl = configuredPublicUrl;
    recordChange({ kind: 'address', summary: 'Own public address no longer used', after: '' });
  }
  res.json(addressInfo());
});
app.post('/api/tunnel', admin, unlocked, (req, res) => {
  const mode = String(req.body?.mode || '');
  if (!['quick', 'token', 'off'].includes(mode)) return res.status(400).json({ error: 'mode must be quick|token|off' });
  let host = '';
  if (mode === 'token') {
    const token = String(req.body?.token || '').trim();
    if (token) saveSecret('tunnelToken', token);
    host = String(req.body?.host || setup.tunnel?.host || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!readSecret('tunnelToken')) return res.status(400).json({ error: 'paste the tunnel token from the Cloudflare dashboard' });
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return res.status(400).json({ error: 'type the tunnel\'s public hostname, e.g. captions.example.com' });
  }
  saveSetup({ tunnel: mode === 'off' ? null : { mode, host } });
  startTunnel(mode, host);
  recordChange({ kind: 'tunnel', summary: mode === 'off' ? 'Public address turned off' : mode === 'quick' ? 'Quick public address turned on' : `Public address ${host} turned on` });
  res.json(tunnel.status());
});

app.get('/api/schedule', (req, res) => res.json(schedule.entries.map((e) => ({ ...e, startIso: new Date(e.start).toISOString() }))));
/** Save (or with dryRun just preview) an agenda: pasted CSV, entries, or rows from an import. */
function saveAgenda(input, { dryRun = false, byName = false, summary = 'Agenda saved' } = {}) {
  // Pasted text and imports are matched to the rooms that exist (by id or name); rows for other rooms are skipped.
  const rooms = byName ? [...stages.values()].map((s) => ({ id: s.id, name: s.def.name })) : undefined;
  const before = schedule.entries.map((e) => ({ ...e }));
  const entries = /** @type {any} */ (dryRun ? parseSchedule(input, new Date(), { rooms }) : schedule.set(input, { rooms }));
  const unknown = [...new Set(entries.map((e) => e.stage))].filter((id) => id !== '*' && !stages.has(id)); // '*': a break in every room
  const skipped = entries.skipped || [];
  const change = dryRun ? null : recordChange({ kind: 'agenda.set', summary: `${summary} (${before.length} → ${entries.length} talks)`, before, after: entries.map((e) => ({ ...e })) });
  return { ok: true, change: change?.id ?? null, count: entries.length, unknownRooms: unknown, skipped: { count: skipped.length, rooms: [...new Set(skipped.map((x) => x.room))].slice(0, 20) },
    ...(dryRun ? { entries: entries.map((e) => ({ ...e, startIso: new Date(e.start).toISOString() })) } : {}) };
}
app.put('/api/schedule', admin, unlocked, (req, res) => {
  try {
    const csv = typeof req.body?.csv === 'string' ? req.body.csv : null;
    res.json(saveAgenda(csv ?? req.body?.entries ?? req.body, { dryRun: !!req.query.dryRun, byName: csv != null }));
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Import from Sessionize or a calendar link (src/agenda-import.js). The source is remembered for "Import again"; it's
// kept with the secrets because a calendar's private address (Google's "secret address in iCal format") is one.
app.get('/api/schedule/source', admin, (req, res) => {
  const src = agendaSource();
  res.json(src ? { source: src.source, label: src.source === 'sessionize' ? src.ref : (() => { try { return new URL(src.ref.replace(/^webcal:/i, 'https:')).host; } catch { return ''; } })(),
    auto: !!setup.agendaAuto, ...agendaAuto } : null);
});
const agendaSource = () => { try { return JSON.parse(readSecret('agendaSource') || 'null'); } catch { return null; } };
const fetchAgenda = (src) => (src.source === 'sessionize' ? fromSessionize(src.ref) : fromIcs(src.ref));
const agendaKey = (list) => JSON.stringify(list.map((e) => [e.stage, e.start, e.title, e.speaker || '', !!e.break]));
// Auto-update (the Agenda's switch): every 10 minutes the saved Sessionize or calendar link is read again, and saved
// only when a talk moved, changed or appeared. A failed read keeps the agenda as it is and says why on the dashboard.
const agendaAuto = { checkedAt: 0, error: '' };
async function refreshAgenda(why = 'Agenda updated from') {
  const src = agendaSource();
  if (!src) return null;
  try {
    const rows = await fetchAgenda(src);
    if (!rows.length) throw new Error('no talks with a start time were found there');
    const rooms = [...stages.values()].map((x) => ({ id: x.id, name: x.def.name }));
    const changed = agendaKey(parseSchedule(rows, new Date(), { rooms })) !== agendaKey(schedule.entries);
    if (changed) saveAgenda(rows, { byName: true, summary: `${why} ${src.source === 'sessionize' ? 'Sessionize' : 'the calendar'}` });
    Object.assign(agendaAuto, { checkedAt: Date.now(), error: '' });
    return changed;
  } catch (e) {
    Object.assign(agendaAuto, { checkedAt: Date.now(), error: e.message });
    console.warn(`[agenda] couldn't read ${src.source} again: ${e.message}`);
    return null;
  }
}
setInterval(() => { if (setup.agendaAuto) refreshAgenda(); }, Number(process.env.AGENDA_REFRESH_MS || 600_000)).unref();
// A new time zone keeps each talk at the clock time it had: read the imported agenda again (its times may carry their
// own zone), or move every pasted talk to the same hour in the new zone.
function reanchorAgenda(from, to) {
  if (!schedule.entries.length) return;
  if (agendaSource()) { refreshAgenda('Agenda read again in the new time zone from'); return; }
  try {
    saveAgenda(schedule.entries.map((e) => ({ ...e, start: fromWall(e.start + zoneOffset(e.start, from), to) })), { summary: `Agenda moved to ${to}` });
  } catch (e) { console.warn('[agenda] not moved to the new time zone:', e.message); }
}
app.put('/api/schedule/auto', admin, async (req, res) => {
  if (!agendaSource()) return res.status(409).json({ error: 'import the agenda from Sessionize or a calendar first' });
  saveSetup({ agendaAuto: !!req.body?.on });
  const changed = setup.agendaAuto ? await refreshAgenda() : null; // turned on: check now, not in 10 minutes
  res.json({ ok: true, auto: !!setup.agendaAuto, changed, ...agendaAuto });
});
app.post('/api/schedule/import', admin, unlocked, async (req, res) => {
  try {
    let { source, ref } = req.body || {};
    if (req.body?.again) ({ source, ref } = agendaSource() || {});
    if (!['sessionize', 'ics'].includes(source)) return res.status(400).json({ error: 'source: sessionize or ics' });
    const rows = await fetchAgenda({ source, ref });
    if (!rows.length) return res.status(400).json({ error: 'no talks with a start time were found there' });
    const out = saveAgenda(rows, { dryRun: !!req.query.dryRun, byName: true });
    if (!req.query.dryRun) saveSecret('agendaSource', JSON.stringify({ source, ref: String(ref) }));
    res.json(out);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/glossary', crew, (req, res) => res.json(glossary.data));
app.put('/api/glossary', admin, unlocked, (req, res) => {
  try {
    const before = clone(glossary.data);
    glossary.set(req.body);
    const change = recordChange({ kind: 'glossary.set', summary: `Glossary saved (${glossary.data.vocabulary.length} terms, ${glossary.data.replacements.length} corrections)`, before, after: clone(glossary.data) });
    res.json({ ...glossary.data, change: change.id });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/qr.svg', async (req, res) => {
  const text = String(req.query.text || publicUrl(req)).slice(0, 500);
  const svg = await (await qrcode()).toString(text, { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
});

app.get('/metrics', crew, (req, res) => { // Prometheus: send `Authorization: Bearer <ADMIN_TOKEN>`
  const lines = [];
  for (const s of stages.values()) {
    const st = s.status();
    const l = `stage="${st.id}"`;
    lines.push(`opencaptions_viewers{${l}} ${st.viewers}`);
    lines.push(`opencaptions_room_sound_listeners{${l}} ${st.roomSoundListeners}`);
    lines.push(`opencaptions_audio_level{${l}} ${st.level.toFixed(4)}`);
    lines.push(`opencaptions_ingest_connected{${l}} ${st.ingest ? 1 : 0}`);
    lines.push(`opencaptions_cost_usd_total{${l}} ${st.costUsd}`);
    if (st.latency.asr != null) lines.push(`opencaptions_latency_ms{${l},lang="orig"} ${st.latency.asr}`);
    for (const [k, v] of Object.entries(st.latency.tr)) lines.push(`opencaptions_latency_ms{${l},lang="${k}"} ${v}`);
    for (const e of st.engines) {
      lines.push(`opencaptions_session_live{${l},lang="${e.target}"} ${e.state === 'live' ? 1 : 0}`);
      lines.push(`opencaptions_session_reconnects_total{${l},lang="${e.target}"} ${e.reconnects}`);
    }
  }
  const sys = systemStats();
  lines.push(`opencaptions_process_cpu_percent ${sys.cpuPct}`, `opencaptions_process_rss_bytes ${sys.rssMB * 1048576}`, `opencaptions_event_loop_lag_p99_ms ${sys.loopLagMs.p99}`, `opencaptions_host_memory_used_percent ${sys.sysMemPct}`, `opencaptions_host_load1 ${sys.load1}`);
  res.type('text/plain').send(lines.join('\n') + '\n');
});

// Installable web app: "Add to home screen" on phones, its own window on desktops.
app.get('/manifest.webmanifest', (req, res) => {
  const name = eventName();
  res.type('application/manifest+json').send(JSON.stringify({
    name: `${name} · Live captions`,
    short_name: name.length <= 12 ? name : 'Captions',
    description: 'Live captions and translation for every room.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#FAF8F3',
    theme_color: '#111014',
    icons: [
      { src: '/brand/icon.svg', sizes: 'any', type: 'image/svg+xml' },
      { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/brand/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }));
});

// Just for me: the event's pages (room list, audience, stage screen, overlay, kit, report) don't exist; its home is
// the personal page. Transcripts (talks.html, talk.html) stay: they list only the personal room's.
app.get(['/', '/index', '/index.html', '/watch', '/watch.html', '/screen', '/screen.html', '/overlay', '/overlay.html', '/kit', '/kit.html',
  '/report', '/report.html', '/demo', '/demo.html', '/ingest', '/ingest.html', '/s/:id'], (req, res, next) => (personal() ? res.redirect('/me.html') : next()));

// The pages (src/pages.js), with what each asks first already in it, instead of one more round trip: the event
// (public/common.js getEvent) and, on the organizers' pages, who is signed in (public/signin.js whoAmI).
const htmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const INDEX_TALKS = /^(1|on|true|yes)$/i.test(process.env.INDEX_TALKS || ''); // talk pages in search engines: the organizer's choice
const AUDIENCE = ['index.html', 'watch.html', 'talk.html', 'talks.html', 'screen.html', 'overlay.html'];
app.get(['/', '/s/:id', /^\/[a-z]+(\.html)?$/], (req, res, next) => {
  const name = req.path === '/' ? 'index.html' : req.params.id ? 'watch.html' : req.path.slice(1).replace(/(\.html)?$/, '.html');
  let html = pageHtml(name);
  if (!html) return next();
  // A shared talk page previews as that talk (WhatsApp, Slack, LinkedIn), when its transcript is public.
  const st = name === 'talk.html' && stages.get(String(req.query.stage || ''));
  const info = st && req.query.talk && canReadTalk(req, st, String(req.query.talk)) ? talkInfo(st, String(req.query.talk)) : null;
  if (info?.title) {
    // Functions, not strings: a title with "$&" or "$'" must not splice the page into the preview.
    html = html.replace(/<meta property="og:title" content="[^"]*"/, () => `<meta property="og:title" content="${htmlEsc(`${info.title}${info.speaker ? ` · ${info.speaker}` : ''}`)}"`)
      .replace(/<meta property="og:description" content="[^"]*"/, () => `<meta property="og:description" content="${htmlEsc(`${info.stageName} · %EVENT% · ${info.languages?.length > 1 ? 'Transcript in every language / Transcripción en cada idioma' : 'Transcript / Transcripción'}`)}"`);
  }
  if (name === 'talk.html' && !INDEX_TALKS) html = html.replace('<head>', '<head>\n  <meta name="robots" content="noindex" />');
  if (name === 'index.html' && brand.cover) html = html.replace('<canvas class="ix-art lines" aria-hidden="true"></canvas>', () => `<img class="ix-art" src="${brandUrl('cover')}" alt="" />`); // the event's own picture instead of the lines
  html = withIcon(html).replaceAll('%EVENT%', () => htmlEsc(eventName()));
  // Not a password in the link (?token=): the page changes that one for a session (public/signin.js).
  const who = AUDIENCE.includes(name) ? null : identify(req, new URL('/', 'http://x'));
  if (allows(who, 'admin')) learnAddress(req);
  // Link previews need an absolute image address. An odd Host header: nothing made from it in the page.
  const origin = publicUrl(req);
  if (/^https?:\/\/[a-z0-9.\-:[\]]+$/i.test(origin)) {
    const embed = (key, value) => `  <meta name="oc-${key}" content="${htmlEsc(JSON.stringify(value))}" />\n`;
    html = html.replaceAll('content="/brand/', `content="${origin}/brand/`)
      .replace('</head>', () => `${embed('event', eventInfo(req))}${allows(who, 'crew') ? embed('me', meInfo(who)) : ''}</head>`);
  }
  res.type('html').set('Cache-Control', who ? 'private, no-cache' : 'no-cache').send(html);
});
app.get('/v/*file', serveCode);
app.use(express.static(path.join(ROOT, 'public'), {
  extensions: ['html'],
  // Fonts and pictures don't change between releases: phones keep them a day. Code asked for without its version
  // (the pages name it with one, above) is no-cache (asked for every load, a 304 when unchanged). Not max-age=0: Cloudflare's
  // default 4-hour browser cache rewrites that one, and phones kept the old version for hours after an update.
  setHeaders: (res, file) => res.setHeader('Cache-Control', /[\\/]public[\\/](fonts|brand)[\\/]/.test(file) ? 'public, max-age=86400' : 'no-cache'),
}));
// Only the bundled test talks (the room page's "test talk"): recordings organizers copy into samples/ to pull stay private.
for (const f of ['talk-en.wav', 'talk-es.wav']) app.get(`/samples/${f}`, (req, res) => res.sendFile(path.join(ROOT, 'samples', f)));
app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
// Never leak stack traces or internals to clients.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('✗', req.method, req.path, err.message);
  res.status(status).json({ error: status >= 500 ? 'internal error' : err.message });
});

// Local engine: keep an eye on the speech server and the text model (shown on the dashboard).
const localHealth = { asr: null, llm: null, modelInstalled: null, missing: [], checkedAt: 0 };
const localModels = () => [...new Set([llmInfo().model, config.localMtModel].filter(Boolean))].join(' + ');
const engineLabel = () => (config.engine === 'gemini' ? config.model + (config.transcribeModel ? ` · ${config.transcribeModel} (text mode)` : '') + (textApiOn() ? ` · ${config.textApi.model} (translations)` : '') : config.engine === 'local' ? (config.localLlmOff ? asrInfo().label : `${asrInfo().label} + ${localModels()}`) : 'mock');
async function checkLocal() {
  const [asr, llm] = /** @type {[boolean, any]} */ (await Promise.all([asrReachable(), config.localLlmOff ? { ok: false, hasModel: false, models: [], off: true } : llmHealth()]));
  Object.assign(localHealth, { asr, llm: llm.ok, modelInstalled: llm.hasModel, missing: llm.missing || [], checkedAt: Date.now() });
  return { asr, llm };
}
setInterval(() => { if (config.engine === 'local') checkLocal().catch(() => {}); }, 15_000).unref();


// Offline backup (FALLBACK=local, or a manual switch from the dashboard): Gemini normally, the local engine
// when the internet goes down. Switching restarts each room's AI session; captions resume in a few seconds.
const failover = config.primaryEngine === 'gemini' ? new Failover({
  mode: config.fallback === 'local' ? 'auto' : 'cloud',
  localReady: async () => {
    const { asr, llm } = await checkLocal();
    return !!asr && (llm.ok || !!llm.off);
  },
  apply: (engine, reason) => {
    setEngine(engine);
    for (const st of stages.values()) {
      st.log('warn', engine === 'local' ? `${reason}: captions now run on this computer` : `${reason}: back to Gemini`);
      // One room failing to switch must not leave the others on the dead engine, nor go unnoticed.
      try { st.reconfigure(st.def); } catch (e) { st.log('error', `couldn't switch to ${engine}: ${e.message}`); }
    }
    console.log(`  ${engine === 'local' ? '⚠' : '✓'} ${reason} → engine: ${engine}`);
  },
}) : null;
// backup: started with the offline backup (npm run local -- --fallback), so "this computer" can be picked
function failoverStatus() { return failover ? { ...failover.status(), backup: config.fallback === 'local' } : null; }
if (failover) {
  failover.on('change', () => broadcastAdmin({ type: 'failover', ...failoverStatus() }));
  failover.start().catch((e) => console.warn(`  failover check: ${e.message}`));
  if (setup.ai === 'auto' && !setup.localMode) { failover.setMode('auto'); prepareBackup(); }
}
/** 'auto' chosen in a page: get this computer ready as the backup (unless `npm run local -- --fallback` already did). */
function prepareBackup() { if (config.fallback !== 'local' && !process.env.OC_DOCKER) localMode.start({ standby: true }); }

/**
 * Which AI makes the captions, the same answer for every page (the dashboard's badge, Settings → AI, Just for me).
 * use: the organizer's choice — 'cloud' (Gemini), 'local' (this computer: Apple's speech on a Mac, else Whisper) or
 * 'auto' (Gemini, and this computer while the internet is down), 'off' (no AI in any room until one is chosen again);
 * 'none' without a key and no choice yet.
 * now: what makes them at this moment — 'cloud', 'local', 'simulated' or 'off'.
 */
function aiNow() {
  const hasKey = !!(config.geminiApiKey || config.vertex);
  const fo = failoverStatus();
  const lm = localMode.status();
  const use = config.aiOff ? 'off' : setup.localMode || (lm.state !== 'idle' && !lm.standby) ? 'local' : fo?.mode === 'auto' ? 'auto' : hasKey ? 'cloud' : 'none';
  const now = config.aiOff ? 'off' : config.engine === 'gemini' ? 'cloud' : config.engine === 'local' ? 'local' : 'simulated';
  const asr = asrInfo();
  return {
    use, now,
    name: now === 'cloud' ? 'Gemini' : now === 'local' ? (asr.api === 'apple' ? 'Apple' : 'Whisper') : '',
    detail: now === 'cloud' ? (speechModel() === 'transcribe' ? 'Transcribe Live' : 'Live Translate') : now === 'local' ? asr.label : '',
    preparing: use === 'local' && now !== 'local' ? lm.state : '', // this computer chosen, still getting ready
    backup: fo && fo.mode === 'auto' ? (fo.active === 'local' ? 'on' : 'ready') : '', // 'on': offline, this computer covers
    hasKey,
    forced: config.primaryEngine === 'mock' && hasKey, // started in test mode (--mock): the key waits
    canLocal: !process.env.OC_DOCKER,
    canBackup: !!failover && !process.env.OC_DOCKER, // in Docker / on a cloud server there's no local engine to fall back on
    backupPreparing: lm.standby && lm.state !== 'ready' ? lm.state : '', // 'working' | 'error': this computer getting ready as the backup
    apple: appleSupported() && process.arch === 'arm64',
  };
}

// The crew password goes to volunteers: audio addresses can hold a stream key or an SRT passphrase
// (rtmp://…/live2/<key>, srt://…?passphrase=…), so the crew sees the scheme and host only.
function redactUrl(u) {
  const v = String(u || '');
  try {
    const x = new URL(v);
    return x.username || x.password || x.search || (x.pathname && x.pathname !== '/') ? `${x.protocol}//${x.host}/…` : v;
  } catch { return v.includes('/') ? `…/${path.basename(v)}` : v; } // a local file: its name is enough
}
const forCrew = (snap) => ({ ...snap, stages: snap.stages.map((st) => ({ ...st, pull: redactUrl(st.pull), ingest: st.ingest?.kind === 'pull' ? { ...st.ingest, label: redactUrl(st.ingest.label) } : st.ingest })) });
const redactDef = (d) => (d && typeof d === 'object' && 'pull' in d ? { ...d, pull: redactUrl(d.pull) } : d);
function snapshot() {
  const list = visibleStages().map((s) => ({ ...s.status(), hue: hueOf(s) })); // the personal room isn't one of the event's rooms
  return {
    engine: config.engine,
    model: engineLabel(),
    speechModel: speechModel(),
    failover: failoverStatus(),
    tunnel: tunnel.status(),
    ai: keyInfo(),
    aiNow: aiNow(),
    budget: budgetInfo(), // hosted test instances: this week's AI spend and its cap (BUDGET_USD_WEEK)
    build: BUILD, // version, commit and date of what's running (not on /healthz: that one is public)
    update: updatesOn() ? updateInfo() : null,
    publicUrl: config.publicUrl, // '' = none: QR codes use the address the page was opened with
    setupDone: !!setup.done,
    locked: !!setup.locked,
    local: config.engine === 'local' ? { asrUrl: asrInfo().url, llmUrl: llmInfo().url, llmModel: llmInfo().model, mtModel: llmInfo().mtModel, llmOff: config.localLlmOff, apple: asrInfo().api === 'apple', ...localHealth } : undefined,
    event: config.event.name,
    uptimeSec: Math.round(process.uptime()),
    system: systemStats(),
    totals: {
      stages: list.length,
      live: list.filter((s) => s.engines.length && !s.gated).length,
      sessions: list.reduce((a, s) => a + s.engines.length, 0),
      viewers: list.reduce((a, s) => a + s.viewers, 0),
      costUsd: +(list.reduce((a, s) => a + s.costUsd, 0) + assistStats.usd).toFixed(2),
      assist: { requests: assistStats.requests, cacheHits: assistStats.cacheHits, errors: assistStats.errors, usd: +assistStats.usd.toFixed(3) },
    },
    stages: list,
  };
}

// ---------------- websockets ----------------
// HTTPS is required for microphone capture from other machines (browsers only allow getUserMedia on
// localhost or https). Set HTTPS_CERT / HTTPS_KEY (e.g. from `mkcert`) or put a TLS proxy in front.
const tls = process.env.HTTPS_CERT && process.env.HTTPS_KEY
  ? { cert: fs.readFileSync(process.env.HTTPS_CERT), key: fs.readFileSync(process.env.HTTPS_KEY) }
  : null;
const server = tls ? https.createServer(tls, app) : http.createServer(app);

// Public address (see /api/tunnel). PUBLIC_URL / publicUrl in event.json is what we go back to when it's off.
const configuredPublicUrl = config.publicUrl;
const tunnel = new Tunnel({ origin: tunnelOrigin(config.port, !!tls) });
// The organizer's own address (their tunnel or reverse proxy, running outside OpenCaptions: no token here): typed in
// Settings → Public address, or learned from the dashboard (learnAddress). Below PUBLIC_URL and a tunnel from Settings.
if (!configuredPublicUrl && setup.ownUrl) config.publicUrl = setup.ownUrl;
/**
 * The address an admin opened the dashboard at over HTTPS, on a domain: the organizer's own tunnel or reverse proxy
 * (e.g. a Cloudflare Tunnel to this container). With no PUBLIC_URL, no tunnel from Settings and no address typed
 * there, phones reach the server there too, so it's the public address: QR codes, links, the next start. The latest
 * one wins.
 */
function learnAddress(req) {
  if (configuredPublicUrl || setup.ownTyped || tunnel.status().state !== 'off' || !req.secure) return;
  const host = String(req.host || '').toLowerCase();
  const name = host.replace(/:\d+$/, '');
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host) || !name.includes('.') || net.isIP(name) || /\.(local|localhost|internal|lan|home\.arpa)$/.test(name)) return;
  const url = `https://${host}`;
  config.publicUrl = url;
  if (setup.ownUrl === url) return;
  saveSetup({ ownUrl: url });
  console.log(`[address] phones and QR codes use ${url}, the address the dashboard was opened at`);
}
/** Where the public address comes from, for Settings → Public address: PUBLIC_URL, a tunnel from Settings, the own one, or none. */
function addressInfo() {
  return {
    publicUrlSource: configuredPublicUrl ? 'config' : tunnel.status().state === 'on' ? 'tunnel' : setup.ownUrl ? 'own' : 'auto',
    ownTyped: !!setup.ownTyped,
    publicUrl: config.publicUrl,
  };
}
let lastTunnelLine = '';
// The free address changes on every start. Remember the last one (data/setup.json) so a restart that moved it is
// reported: on the dashboard, and by the phone alerts, which otherwise only compare within one run.
let tunnelMoved = false;
alerts.lastUrl = setup.tunnelUrl || '';
tunnel.on('change', (st) => {
  if (st.mode === 'quick' && st.state === 'on' && st.url && st.url !== setup.tunnelUrl) {
    tunnelMoved = !!setup.tunnelUrl;
    saveSetup({ tunnelUrl: st.url });
  }
  config.publicUrl = st.state === 'on' && st.url ? st.url : configuredPublicUrl || setup.ownUrl || '';
  broadcastAdmin({ type: 'tunnel', ...st });
  const line = st.state === 'on' && st.url ? `${tty.sym.ok} Public address: ${tty.c.bold(st.url)}` : st.state === 'error' ? `${tty.sym.warn} Public address: ${st.error}` : '';
  if (line && line !== lastTunnelLine) console.log(line);
  lastTunnelLine = line;
});
function startTunnel(mode, host) {
  if (mode === 'off') return tunnel.stop();
  tunnel.start({ mode, host, token: mode === 'token' ? readSecret('tunnelToken') : '' }).catch((e) => console.error('✗ tunnel:', e.message));
}
// 256 KB is ~8 s of audio per message; clients send 100 ms (3.2 KB) chunks and tiny JSON.
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 });
const reject = (socket, code, msg) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
// Why a connection was refused, in the server's log: once a minute per reason (a page retrying can't flood it).
const WHO = { ingest: 'a room computer', view: 'a phone', admin: 'a dashboard' };
const refusedAt = new Map();
const refused = (kind, why) => {
  const now = Date.now();
  if (now - (refusedAt.get(kind + why) || 0) < 60_000) return;
  // `why` has what the client sent (its Origin): made-up ones must fill neither the memory nor the log.
  if (refusedAt.size >= 100) for (const [k, t] of refusedAt) if (now - t >= 60_000) refusedAt.delete(k);
  if (refusedAt.size >= 100) return;
  refusedAt.set(kind + why, now);
  console.log(`[connections] refused ${WHO[kind]}: ${why}`);
};
let viewerCount = 0;
let stopping = false; // Ctrl+C: the rooms are gone, so a quick reconnect must not be told its room doesn't exist (4004)

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch { return socket.destroy(); }
  socket.on('error', () => {}); // aborted handshakes must never become uncaught exceptions
  const kind = { '/ws/ingest': 'ingest', '/ws/view': 'view', '/ws/admin': 'admin' }[url.pathname];
  if (!kind) return socket.destroy();
  if (stopping) return reject(socket, 503, 'Service Unavailable');
  if (!wsAllowed(req, kind)) { refused(kind, `too many connections from ${clientIp(req)}`); return reject(socket, 429, 'Too Many Requests'); }
  if (kind !== 'view' && !originAllowed(req)) {
    refused(kind, `its page is on ${String(req.headers.origin).slice(0, 120)}, this server answers as ${String(req.headers['x-forwarded-host'] || req.headers.host).slice(0, 120)} (set PUBLIC_URL or ALLOWED_ORIGINS to the address people open)`);
    return reject(socket, 403, 'Forbidden');
  }
  if (kind === 'view' && viewerCount >= MAX_VIEWERS) return reject(socket, 503, 'Service Unavailable');
  if (kind === 'view' && isPrivate(url.searchParams.get('stage')) && !allows(identify(req, url), 'crew')) return reject(socket, 401, 'Unauthorized');
  // Sockets don't take a password in the URL (proxies log URLs): ingest uses a header or a ticket, the dashboard its
  // session cookie.
  const noQuery = new URL(url);
  noQuery.searchParams.delete('token');
  const who = kind === 'view' ? null : identify(req, noQuery);
  const stage = url.searchParams.get('stage') || '';
  const ok = kind === 'ingest' ? useTicket(url.searchParams.get('ticket'), stage) || (allows(who, 'ingest') && (!roomOf(who) || roomOf(who) === stage))
    : kind === 'admin' ? allows(who, 'crew') : true;
  if (!ok) refused(kind, kind === 'admin' ? 'not signed in (signed out, or the session expired)' : 'no valid room password or sound link');
  if (!ok && !noteAuthFailure(req)) return reject(socket, 429, 'Too Many Requests');
  wss.handleUpgrade(req, socket, head, (ws) => {
    // Protocol violations (oversized frame, invalid UTF-8…) emit 'error' on the socket: log, never crash.
    ws.on('error', (e) => console.warn(`[ws:${kind}] ${e.code || ''} ${e.message}`.trim()));
    try {
      if (!ok) return ws.close(4001, `bad ${kind} token`);
      if (kind === 'ingest') onIngest(ws, url);
      else if (kind === 'view') onView(ws, url);
      else onAdmin(ws, who);
    } catch (e) {
      ws.close(1011, e.message);
    }
  });
});

const sendJson = (ws, obj) => ws.readyState === 1 && ws.send(JSON.stringify(obj));
// A caption goes to every phone in the room: serialized once, not once per phone (a segment never changes once sent).
const captionJsons = new WeakMap();
const captionJson = (seg) => {
  let j = captionJsons.get(seg);
  if (!j) captionJsons.set(seg, (j = JSON.stringify({ type: 'caption', ...seg })));
  return j;
};

function onIngest(ws, url) {
  const st = stages.get(url.searchParams.get('stage'));
  if (!st) return ws.close(4004, 'unknown stage');
  // role=backup: a second source on standby, captioned only when the main one fails (Stage#failover).
  const role = url.searchParams.get('role') === 'backup' ? 'backup' : 'primary';
  if (role === 'primary') stopPull(st.id); // a live ingest takes precedence over a configured pull
  const token = Symbol('ingest');
  st.attachIngest({
    kind: String(url.searchParams.get('kind') || 'browser').slice(0, 20),
    label: String(url.searchParams.get('label') || '').slice(0, 120),
    role,
    token,
    // 4000 only when another source took the room: the client stops. When the room is removed or the server stops,
    // 1012: the client reconnects (after a restart the room is back; after a delete it gets 4004).
    detach: (why) => {
      if (st.destroyed) return ws.close(1012, why);
      sendJson(ws, { type: 'replaced', why });
      ws.close(4000, why);
    },
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary && data.length <= 64 * 1024) return st.pushAudio(Buffer.isBuffer(data) ? data : Buffer.from(data), token);
    // The room's computer can call a break for its own room (the B key on the audio page), say "it's a talk" when music
    // paused it, and send the slide on its screen when it changes (src/slides.js; base64 JPEG, under the socket's
    // 256 KB frame limit).
    if (!isBinary && data.length < 250_000) {
      try {
        const m = JSON.parse(data.toString());
        if (m.type === 'break') st.setBreak(!!m.on, { by: 'room' });
        else if (m.type === 'music') st.captionMusic(m.caption !== false);
        else if (m.type === 'slide' && typeof m.jpeg === 'string') st.addSlide(Buffer.from(m.jpeg, 'base64'));
      } catch { /* not JSON: ignore */ }
    }
  });
  const timer = setInterval(() => {
    const s = st.status();
    sendJson(ws, { type: 'status', role, active: st.active === role, level: s.level, gated: s.gated, brk: s.brk, music: s.music, sound: s.sound, engines: s.engines.map((e) => ({ target: e.target, state: e.state })), preview: s.preview, alerts: s.alerts, latency: s.latency });
  }, 500);
  ws.on('close', () => {
    clearInterval(timer);
    st.detachIngest({ token });
    // A browser/agent ingest was covering for the room's configured stream: hand back to the stream.
    if (!st.destroyed && !st.ingest && st.def.pull && !pulls.has(st.id)) {
      st.log('info', 'ingest left → resuming the configured audio pull');
      startPull(st, st.def.pull, st.def.loop);
    }
  });
}

function onView(ws, url) {
  const st = stages.get(url.searchParams.get('stage'));
  if (!st) return ws.close(4004, 'unknown stage');
  let subs = [];
  let audioCh = null;
  // This phone playing the room's own sound (audio=orig), in st.soundListeners while it does. Once refused or stopped,
  // it has to ask again (Listen): a place freeing up or the setting coming back doesn't start sound nobody asked for.
  const sound = {
    ws,
    stop: (why) => { st.soundListeners.delete(sound); url.searchParams.set('audio', '0'); sendJson(ws, { type: 'listen', channel: 'orig', ok: false, why }); },
  };
  const setup = () => {
    const langs = (url.searchParams.get('langs') || url.searchParams.get('lang') || 'orig').split(',').filter(Boolean);
    const map = Object.fromEntries(langs.map((l) => [l, st.channelFor(l)]));
    subs = [...new Set(Object.values(map))];
    st.readers.set(ws, subs);
    const a = url.searchParams.get('audio');
    audioCh = a && a !== '0' && a !== 'orig' ? st.channelFor(a) : null;
    if (!st.audioLangs.includes(audioCh)) audioCh = null; // only languages with a Live voice session
    // What the phone will hear: the room's sound (if the room allows it and isn't full) or a translated voice.
    let listen = null;
    if (a === 'orig') {
      const why = !soundAllowed(st) ? 'off' : !st.soundListeners.has(sound) && st.soundListeners.size >= st.soundMax() ? 'full' : null;
      if (why) { st.soundListeners.delete(sound); url.searchParams.set('audio', '0'); } else st.soundListeners.add(sound);
      listen = why ? { channel: 'orig', ok: false, why } : { channel: 'orig', ok: true, ...SOUND_FORMAT };
    } else {
      st.soundListeners.delete(sound);
      if (a && a !== '0') listen = audioCh ? { channel: audioCh, ok: true, format: 'pcm16', rate: 24000 } : { channel: st.channelFor(a), ok: false, why: 'none' };
    }
    sendJson(ws, {
      type: 'hello',
      stage: { id: st.id, name: st.def.name, title: st.talk.title, speaker: st.talk.speaker || '', next: st.nextTalk || null, languages: st.languages, source: st.source || 'auto', audioLangs: st.audioLangs, roomSound: soundAllowed(st), mode: st.mode },
      languages: Object.fromEntries(st.languages.map((l) => [l, l === 'orig' ? 'Original' : langName(l)])),
      map,
      talk: st.talk.id,
      history: Object.fromEntries(subs.map((ch) => [ch, st.history(ch, 40)])),
      partial: Object.fromEntries(subs.map((ch) => [ch, st.partial(ch)])),
      pause: st.pauseInfo(), // a break, or music playing: screens and phones say so
      listen,
      slide: slideForViewer(st.slides.current, subs),
    });
  };
  setup();
  st.viewers++;
  viewerCount++;
  // Slow or dead clients must not pile up memory: drop them (they reconnect and get history).
  const onCaption = (seg) => {
    if (!subs.includes(seg.channel)) return;
    if (ws.bufferedAmount > 1 << 20) return ws.terminate();
    if (ws.readyState === 1) ws.send(captionJson(seg));
  };
  const onAudio = (target, buf) => {
    if (audioCh && target === audioCh && ws.readyState === 1 && ws.bufferedAmount < 512 * 1024) ws.send(buf, { binary: true });
  };
  const onTalk = () => sendJson(ws, { type: 'talk', talk: st.talk.id, title: st.talk.title, speaker: st.talk.speaker || '' });
  const onTitle = () => sendJson(ws, { type: 'title', talk: st.talk.id, title: st.talk.title, speaker: st.talk.speaker || '' });
  const onRemoved = (why = 'room removed') => ws.close(1012, why); // clients reconnect; a re-created room works again
  const onConfig = () => setup();
  const onPause = () => sendJson(ws, { type: 'pause', ...st.pauseInfo() });
  const onSlide = (slide) => sendJson(ws, { type: 'slide', slide: slideForViewer(slide, subs) });
  st.on('caption', onCaption);
  st.on('slide', onSlide);
  st.on('audio', onAudio);
  st.on('talk', onTalk);
  st.on('title', onTitle);
  st.on('config', onConfig);
  st.on('pause', onPause);
  st.once('removed', onRemoved);
  ws.on('message', (data, isBinary) => {
    if (isBinary || data.length > 4096) return;
    try {
      const m = JSON.parse(data.toString());
      if (m.type === 'subscribe') {
        if (m.langs) url.searchParams.set('langs', m.langs.join(','));
        url.searchParams.set('audio', m.audio || '0');
        setup();
      }
    } catch { /* ignore */ }
  });
  // Heartbeat: a phone that vanished (Wi-Fi roam, sleep) without closing is dropped after ~50 s.
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    if (ws.readyState === 1) ws.ping();
  }, 25000);
  ws.on('close', () => {
    clearInterval(ping);
    st.soundListeners.delete(sound);
    st.viewers--;
    st.readers.delete(ws);
    viewerCount--;
    st.off('caption', onCaption);
    st.off('audio', onAudio);
    st.off('talk', onTalk);
    st.off('title', onTitle);
    st.off('config', onConfig);
    st.off('pause', onPause);
    st.off('slide', onSlide);
    st.off('removed', onRemoved);
  });
}

function onAdmin(ws, who) {
  ws.session = who?.session || null; // signed in with a cookie: dropped once that device is signed out
  ws.crew = who?.role !== 'admin'; // gets audio addresses without their keys
  admins.add(ws);
  sendJson(ws, { type: 'logs', logs: visibleStages().flatMap((s) => s.logs).sort((a, b) => a.t - b.t).slice(-150) });
  sendJson(ws, { type: 'status', ...(ws.crew ? forCrew(snapshot()) : snapshot()) }); // now, not at the next second's
  // Heartbeat, like the viewers': a laptop that slept or lost the Wi-Fi without closing is dropped after ~50 s.
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    if (ws.readyState === 1) ws.ping();
  }, 25000);
  ws.on('close', () => { clearInterval(ping); admins.delete(ws); });
}

function broadcastAdmin(obj) {
  if (!admins.size) return;
  const msg = JSON.stringify(obj);
  let crewMsg = null; // built once, only if a crew dashboard is connected
  for (const ws of admins) {
    if (ws.session && !isSessionActive(ws.session)) { ws.close(4001, 'signed out'); continue; }
    if (ws.readyState !== 1) continue;
    if (ws.crew && obj.type === 'status') ws.send(crewMsg ??= JSON.stringify(forCrew(obj)));
    else ws.send(msg);
  }
}

setInterval(() => admins.size && broadcastAdmin({ type: 'status', ...snapshot() }), 1000); // no dashboard open: don't build it

server.on('error', (/** @type {NodeJS.ErrnoException} */ e) => {
  if (e.code === 'EADDRINUSE') console.error(`✗ Port ${config.port} is already in use — stop the other process or set PORT=…`);
  else if (e.code === 'EACCES') console.error(`✗ No permission to listen on port ${config.port} — use a port above 1024 or a reverse proxy`);
  else console.error('✗', e.message);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  // Public address turned on from the dashboard (or TUNNEL=quick): bring it back after a restart.
  const savedTunnel = process.env.TUNNEL ? { mode: process.env.TUNNEL, host: process.env.TUNNEL_HOST || '' } : setup.tunnel;
  if (savedTunnel && ['quick', 'token'].includes(savedTunnel.mode)) startTunnel(savedTunnel.mode, savedTunnel.host || '');
  const local = `${tls ? 'https' : 'http'}://localhost:${config.port}`;
  const shared = config.publicUrl || lanUrl() || local;
  console.log(`\n${tty.title(config.event.named ? config.event.name : '')} ${tty.c.gray(buildLabel())}\n`);
  tty.ok(`Ready on ${tty.c.bold(local)}`);
  console.log('');
  const ai = config.engine === 'gemini' ? `Gemini ${tty.c.gray(`· ${config.model}${config.transcribeModel ? ` · ${config.transcribeModel} (text mode)` : ''}`)}`
    : config.engine === 'local' ? `This computer ${tty.c.gray(`· ${engineLabel()} · nothing leaves it`)}`
    : `${tty.c.yellow('Simulated captions')} ${tty.c.gray('· paste a Gemini API key in Dashboard → Settings')}`;
  tty.table([
    ['Dashboard', `${local}/admin.html`],
    ['Audience', `${shared}/`],
    ['Rooms', `${[...stages.values()].map((x) => x.def.name).join(', ')} ${tty.c.gray(`(${stages.size})`)}`],
    ['AI', ai],
  ]);
  if (config.fresh) tty.info(`Fresh start ${tty.c.gray('· nothing from earlier runs, in a temporary folder deleted when you stop · data/ is untouched')}`);
  if (config.logDebug) tty.info(`Debug log on ${tty.c.gray('· each room: its sound, the music detector, every AI connection and caption, a summary every 30 s')}`);
  if (config.engine === 'local') {
    tty.table([['  speech', tty.c.gray(asrInfo().api === 'apple' ? asrInfo().label : asrInfo().url)], ['  text', tty.c.gray(config.localLlmOff ? (asrInfo().api === 'apple' ? 'Apple translation' : 'off') : `${llmInfo().url} · ${localModels()}`)]]);
    checkLocal().then(async ({ asr, llm }) => {
      if (!asr) tty.warn(`speech server not reachable at ${asrInfo().url} — start everything with: npm run local`);
      if (llm.off) tty.info(asrInfo().api === 'apple' ? 'translations by Apple, on this Mac; no AI summaries (LOCAL_LLM=off)' : 'transcription only (LOCAL_LLM=off): no translations or AI summaries');
      else if (!llm.ok) tty.warn(`text model not reachable at ${llmInfo().url} — translations and summaries won't work (npm run local starts Ollama)`);
      else if (!llm.hasModel) {
        for (const m of llm.missing) tty.warn(llmInfo().api === 'ollama' ? `model "${m}" is not installed — run: ollama pull ${m}` : `the text model server doesn't list "${m}" (it has: ${llm.models.slice(0, 5).join(', ')}) — check LOCAL_LLM_MODEL / LOCAL_MT_MODEL`);
      } else {
        // Load the models now, not at the first caption.
        for (const model of new Set([llmInfo().model, llmInfo().mtModel])) localChat({ model, user: 'Reply with OK.', maxTokens: 4, priority: 0 }).catch(() => {});
      }
    }).catch(() => {});
  }
  console.log('');
  if (authMode === 'off') {
    tty.warn(tty.c.yellow('AUTH=off — anyone who can reach this server can run the dashboard and send audio. Lab use only.'));
  } else if (tty.isTTY) {
    console.log(`  ${tty.c.bold('Passwords')} ${tty.c.gray(authMode === 'auto' ? '· this computer needs none; other devices do' : '· required on every device, this one too')}`);
    tty.table([
      ['Admin token', `${tokens.admin}  ${tty.c.gray(`dashboard, everything${twoFactorOn() ? ' · plus a two-factor code' : ''}${tokens.adminGenerated ? ` · generated, kept in ${config.fresh ? 'the temporary folder' : 'data/secrets.json'}` : ''}`)}`],
      ['Crew token', `${tokens.crew}  ${tty.c.gray('dashboard, live controls only: for the crew')}`],
      ['Ingest token', `${tokens.ingest}  ${tty.c.gray('room computers sending audio · easier: a one-time link from Dashboard → the room → Sound')}`],
    ]);
  } else {
    // A log (Docker, a cloud platform): no passwords in it. The browser there counts as another device, so hand over
    // a link that signs in once; the passwords are in Dashboard → Settings → Security and in data/secrets.json.
    const base = config.publicUrl || `http://localhost:${config.port}`;
    // In a container with no address yet, localhost may not even be published: the tunnel's address works too.
    const or = process.env.OC_DOCKER && !config.publicUrl ? tty.c.gray(' (or the same page at your tunnel\'s or proxy\'s address)') : '';
    if (claimState(!!setup.done) === 'open') console.log(`${tty.sym.arrow} Open ${base}/admin.html${or} and choose the admin password (within the next hour)`);
    else console.log(`${tty.sym.arrow} Open the dashboard (this link signs in once, within 30 minutes; restart for a new one): ${base}/admin.html?token=${startupSignIn()}${or}`);
  }
  if (!tls && !config.publicUrl && config.host !== '127.0.0.1' && config.host !== 'localhost') {
    console.log(`\n  ${tty.c.gray(process.env.OC_DOCKER
      ? 'Plain HTTP. Behind your own tunnel or HTTPS proxy, open the dashboard there once: that address becomes the public one. Otherwise: Dashboard → Settings → Public address.'
      : 'Plain HTTP: fine on the venue Wi-Fi. For phones on any network, turn on Dashboard → Settings → Public address.')}`);
  }
  console.log(`  ${tty.c.gray('Press Ctrl+C to stop.')}\n`);
  // --open (the double-click starter): show the dashboard. On this computer it needs no password.
  if (process.argv.includes('--open') && !process.env.OC_DOCKER) {
    const url = `${tls ? 'https' : 'http'}://localhost:${config.port}/${personal() ? 'me.html' : 'admin.html'}`; // "just for me" opens straight to it
    const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : ['xdg-open', [url]];
    try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref(); } catch { /* the address is printed above */ }
  }
});

// Event-day safety net: one bad input must never take every room down. Log loudly and keep serving.
process.on('unhandledRejection', (/** @type {any} */ e) => console.error('✗ unhandled rejection:', e?.stack || e));
process.on('uncaughtException', (e) => console.error('✗ uncaught exception (server kept running):', e?.stack || e));

// SIGHUP: the terminal window was closed (on Windows, the console window), so a fresh start's folder goes too.
// Every socket hears 1012 "server restarting", never 4000 ("another source took your room"), so room computers and
// phones reconnect by themselves once the server is back. The close frames get up to a second to go out; a second
// Ctrl+C quits at once.
function shutdown(code = 0) {
  if (stopping) process.exit(code);
  stopping = true;
  tunnel.stop();
  switchers?.stop();
  for (const id of [...stages.keys()]) removeStage(id, 'server restarting');
  store.flush(); // a last try, if the disk was failing
  let open = wss.clients.size;
  if (!open) process.exit(code);
  for (const ws of wss.clients) {
    ws.once('close', () => { if (--open === 0) process.exit(code); });
    ws.close(1012, 'server restarting'); // the dashboards (the rooms' sockets are closing already)
  }
  setTimeout(() => process.exit(code), 1000);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown());
// A program that started the server with an IPC channel can stop it the same way with child.send('shutdown'). On
// Windows that's the only way: child.kill() there ends the process at once, whatever the signal, and nothing above runs.
if (process.send) process.on('message', (m) => { if (m === 'shutdown') shutdown(); });
