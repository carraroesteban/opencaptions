// The pages (public/*.html) and their code. Venue Wi-Fi is slow per question, not per byte: a page names its scripts and
// styles by version (/v/<version>/common.js), so a phone keeps them for good and asks for all of them at once.
// One version covers every file: a page never runs half old, half new code. The last versions are kept in
// data/pages/, so a page opened before an update still gets its own files after it. No build step: made when the
// server starts, and again when a file in public/ changes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { config, ROOT, writeFileAtomic } from './config.js';

const PUBLIC = path.join(ROOT, 'public');
const RELEASE = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const KEEP = 5; // versions in data/pages/
const dir = path.join(config.dataDir, 'pages');
/** @type {Map<string, Record<string, string>>} version → file → its text, as served */
const versions = new Map();

const list = () => ['', 'pages/', 'fonts/'].flatMap((d) => fs.readdirSync(path.join(PUBLIC, d)).filter((f) => /\.(html|js|css)$/.test(f)).map((f) => d + f)).sort();
const stats = () => list().map((f) => ({ f, s: fs.statSync(path.join(PUBLIC, f)) }));
const signature = (all) => all.map(({ f, s }) => `${f}:${s.size}:${s.mtimeMs}`).join();

function build(all) {
  const raw = Object.fromEntries(all.map(({ f }) => [f, fs.readFileSync(path.join(PUBLIC, f), 'utf8')]));
  const version = crypto.createHash('sha256').update(JSON.stringify([RELEASE, raw])).digest('hex').slice(0, 12);
  // An @import is a question asked only once the file before it arrived: one stylesheet instead.
  const css = (f) => raw[f].replace(/@import url\('\/([^']+)'\);/g, (m, x) => (raw[x] ? css(x) : m));
  const url = (f) => `/v/${version}/${f}`;
  const link = (text) => text.replace(/(["'])\/((?:pages\/)?[\w-]+\.(?:js|css))\1/g, (m, q, f) => (raw[f] ? q + url(f) + q : m));
  // Every module a page's script imports, directly or not.
  const modules = (f, seen = new Set()) => {
    for (const [, x] of raw[f].matchAll(/^(?:import|export)\b.*?'\/([\w/-]+\.js)'/gm)) if (raw[x] && !seen.has(x)) modules(x, seen.add(x));
    return seen;
  };
  const code = {}, html = new Map();
  for (const f of Object.keys(raw)) {
    if (f.endsWith('.css')) code[f] = css(f);
    else if (f.endsWith('.js')) code[f] = link(raw[f]);
    else {
      const entry = raw[f].match(/<script type="module" src="\/([^"]+)"/)?.[1];
      const preload = entry ? [entry, ...modules(entry)].map((m) => `<link rel="modulepreload" href="${url(m)}" />`).join('') : '';
      html.set(f, link(raw[f]).replace('</head>', () => `  ${preload}\n</head>`));
    }
  }
  versions.set(version, code);
  keep(version, code);
  return { signature: signature(all), html };
}

function keep(version, code) {
  const file = path.join(dir, `${version}.json.gz`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file)) fs.utimesSync(file, new Date(), new Date()); // in use again (a downgrade): the newest
    else writeFileAtomic(file, zlib.gzipSync(JSON.stringify(code)));
    const old = fs.readdirSync(dir).filter((f) => f.endsWith('.json.gz')).map((f) => ({ f, at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const { f } of old.slice(KEEP)) fs.rmSync(path.join(dir, f), { force: true });
  } catch (e) { console.warn(`[pages] can't keep this version for pages left open across an update: ${e.message}`); }
}

let now = build(stats());
let checkedAt = Date.now();
/** A page's HTML (undefined: no such page). Files edited since are picked up once they've been still for a second, not halfway through an update. */
export function pageHtml(name) {
  if (Date.now() - checkedAt > 1000) {
    checkedAt = Date.now();
    try {
      const all = stats();
      if (signature(all) !== now.signature && all.every(({ s }) => Date.now() - s.ctimeMs > 1000)) now = build(all);
    } catch { /* files being replaced: the version in memory goes on */ }
  }
  return now.html.get(name);
}

/** A version's files: in memory, or kept from before the last updates. */
function filesOf(version) {
  if (!versions.has(version)) {
    try { versions.set(version, JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, `${version}.json.gz`))).toString())); } catch { return null; }
  }
  return versions.get(version);
}

// Compressed once, the first time someone asks: the same bytes go to every phone.
const ENCODE = { br: promisify(zlib.brotliCompress), gzip: promisify(zlib.gzip) };
/** @type {Map<string, Promise<Buffer>>} */
const bodies = new Map();

/** GET /v/<version>/<file> */
export async function serveCode(req, res, next) {
  const [, version, file] = req.path.match(/^\/v\/([0-9a-f]{12})\/((?:pages\/|fonts\/)?[\w-]+\.(?:js|css))$/) || [];
  if (!version) return next();
  const text = filesOf(version)?.[file];
  if (text === undefined) {
    // A version this server doesn't have (its data folder is new). What a page loads later on its own (the microphone's
    // worklet, the floating window's styles) is today's; a module would mix with the page's older ones.
    res.set('Cache-Control', 'no-store');
    return /\.css$|^pcm-worklet\.js$/.test(file) ? res.sendFile(path.join(PUBLIC, file), { cacheControl: false }, (e) => e && next()) : res.status(404).end();
  }
  const enc = req.acceptsEncodings('br', 'gzip', 'identity') || 'identity';
  const key = `${version}/${file}/${enc}`;
  if (!bodies.has(key)) bodies.set(key, ENCODE[enc] ? ENCODE[enc](Buffer.from(text)) : Promise.resolve(Buffer.from(text)));
  const body = await bodies.get(key);
  res.type(path.extname(file)).set({ 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding', 'Content-Length': String(body.length) });
  if (enc !== 'identity') res.set('Content-Encoding', enc);
  res.end(body);
}
