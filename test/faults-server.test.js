// The bad moments of an event, on the real server with the simulated AI: a room computer that drops, every phone
// reconnecting at once, phones that stop reading, a server killed mid-talk, a data folder that can't be written.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

const PORT = 37000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${PORT}`, wsBase = `ws://127.0.0.1:${PORT}`;
const h = { authorization: 'Bearer t', 'content-type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; } return null; };
const status = async () => (await fetch(`${base}/api/status`, { headers: h })).json();
const room = async (id) => (await status()).stages.find((s) => s.id === id);
const PHONES = 500;
let srv, dataDir;
const open = new Set(); // sockets to close at the end

async function startServer(env = {}) {
  srv = spawn(process.execPath, ['src/server.js'], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', ENGINE: 'mock', DATA_DIR: dataDir, EVENT_CONFIG: 'test/fixtures/event.json', GLOSSARY: path.join(dataDir, 'glossary.json'), SCHEDULE: path.join(dataDir, 'schedule.json'), ADMIN_TOKEN: 't', INGEST_TOKEN: 't', PUBLIC_URL: '', TUNNEL: '', STAGES: '', FALLBACK: '', MUSIC_GUARD: 'off', UPDATE_CHECK: '0', ...env },
    stdio: 'ignore',
  });
  assert.ok(await until(async () => (await fetch(`${base}/healthz`)).ok, 30000), 'the server starts');
}
const kill = (signal) => new Promise((r) => { if (srv.exitCode !== null || srv.signalCode) return r(); srv.once('exit', r); srv.kill(signal); });

const loud = Buffer.alloc(3200);
for (let i = 0; i < 1600; i++) loud.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);
/** A room computer sending speech in real time. */
async function microphone(stage) {
  const ws = new WebSocket(`${wsBase}/ws/ingest?stage=${stage}&kind=test`, { headers: h });
  open.add(ws);
  ws.on('error', () => {});
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  const timer = setInterval(() => ws.readyState === 1 && ws.send(loud), 100);
  ws.once('close', () => clearInterval(timer));
  return ws;
}
/** A phone: the finished captions it got, and its last hello. */
function phone(stage) {
  const ws = new WebSocket(`${wsBase}/ws/view?stage=${stage}&langs=orig`);
  open.add(ws);
  const p = { ws, finals: [], hello: null, captionAt: 0, ready: null };
  p.ready = new Promise((r, j) => {
    ws.on('error', j);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'hello') { p.hello = m; r(p); }
      if (m.type === 'caption') { p.captionAt = Date.now(); if (m.final) p.finals.push(m); }
    });
  });
  p.ready.catch(() => {});
  return p;
}
const savedIds = (stage, talk) => new Set(fs.readFileSync(path.join(dataDir, 'transcripts', stage, talk, 'captions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id));

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-faults-'));
  fs.copyFileSync('test/fixtures/glossary.json', path.join(dataDir, 'glossary.json'));
  await startServer();
});
after(async () => {
  for (const ws of open) ws.terminate();
  await kill('SIGKILL');
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('with the server up, each in its own room', { concurrency: true }, () => {
  test('a room computer drops and returns: the same talk goes on', async (t) => {
    const mic = await microphone('main');
    const p = await phone('main').ready;
    assert.ok(await until(() => p.finals.length), 'captions flow');
    mic.terminate();
    assert.ok(await until(async () => !(await room('main')).ingest), 'the room notices');
    await sleep(1000);
    const back = Date.now();
    const again = await microphone('main');
    assert.ok(await until(() => p.captionAt > back + 50), 'captions return');
    t.diagnostic(`captions back ${p.captionAt - back} ms after the room computer`);
    assert.equal((await room('main')).talk.id, p.hello.talk);
    again.close();
  });

  test('every phone reconnects at once, and some stop reading', async (t) => {
    await microphone('room-a');
    const lag = [];
    const watch = setInterval(async () => { const s = await status().catch(() => null); if (s) lag.push(s.system); }, 500);
    let refused = 0;
    /** Like public/common.js: a refused phone tries again after a short random wait. */
    const join = async () => { for (let wait = 500; ; wait = Math.min(wait * 2, 8000)) { try { return await phone('room-a').ready; } catch { refused++; await sleep(wait * (0.5 + Math.random())); } } };
    const all = () => Promise.all(Array.from({ length: PHONES }, join));
    const first = await all();
    for (const p of first) p.ws.terminate();
    const t0 = Date.now(), before = refused;
    const phones = await all();
    const took = Date.now() - t0;
    for (const p of phones.slice(0, 100)) p.ws._socket.pause();
    const mark = Date.now();
    assert.ok(await until(() => phones.slice(100).every((p) => p.captionAt > mark)), 'the other phones keep getting captions');
    await sleep(2500);
    clearInterval(watch);
    t.diagnostic(`${PHONES} phones back in ${took} ms (${refused - before} tries refused), RSS up to ${Math.max(...lag.map((s) => s.rssMB))} MB, loop lag max ${Math.max(...lag.map((s) => s.loopLagMs.max))} ms`);
    assert.ok(took < 10_000);
    for (const p of phones) p.ws.terminate();
  });

  test('the data folder can’t be written for a while: nothing said meanwhile is missing from the transcript', async (t) => {
    await microphone('room-b');
    const p = await phone('room-b').ready;
    const talk = p.hello.talk, dir = path.join(dataDir, 'transcripts', 'room-b');
    assert.ok(await until(() => p.finals.length), 'captions flow');
    fs.renameSync(dir, `${dir}.away`); // a file in the folder's place: every write fails, whoever runs the test
    fs.writeFileSync(dir, '');
    const n = p.finals.length;
    assert.ok(await until(async () => p.finals.length >= n + 2 && (await room('room-b')).alerts.includes('not-saving'), 15000), 'captions go on, and the dashboard says they are not being saved');
    fs.rmSync(dir);
    fs.renameSync(`${dir}.away`, dir);
    assert.ok(await until(async () => !(await room('room-b')).alerts.includes('not-saving'), 15000), 'saving works again');
    const saved = savedIds('room-b', talk), lost = p.finals.filter((s) => !saved.has(s.id));
    t.diagnostic(`${lost.length} of ${p.finals.length} captions missing from the transcript`);
    assert.equal(lost.length, 0);
  });
});

test('the server is killed mid-talk and restarted: every finished caption is on disk, and the talk goes on', async (t) => {
  await microphone('room-c');
  const p = await phone('room-c').ready;
  assert.ok(await until(() => p.finals.length >= 2, 15000), 'captions flow');
  const last = { ...p.finals.at(-1) }, talk = p.hello.talk;
  await kill('SIGKILL');
  const saved = savedIds('room-c', talk), lost = p.finals.filter((s) => !saved.has(s.id));
  const t0 = Date.now();
  await startServer();
  const up = Date.now() - t0;
  await microphone('room-c');
  const q = await phone('room-c').ready;
  assert.ok(await until(() => q.captionAt), 'captions return');
  t.diagnostic(`${lost.length} of ${p.finals.length} finished captions lost; server up in ${up} ms, captions back in ${q.captionAt - t0} ms; ${q.hello.history.orig.length} earlier captions on phones, ${q.hello.talk === talk ? 'the same talk' : 'a new talk'}`);
  assert.equal(lost.length, 0);
  assert.equal(q.hello.talk, talk, 'the transcript isn’t split in two');
  assert.ok(q.hello.history.orig.some((s) => s.id === last.id), 'phones still see what was said before');
});

test('phones reaching the connection limit of the venue’s shared address don’t keep the room computers out', async () => {
  await kill('SIGKILL');
  await startServer({ RATE_LIMIT_WS: '20' });
  const got = await Promise.allSettled(Array.from({ length: 40 }, () => phone('main').ready));
  assert.ok(got.some((r) => r.status === 'rejected'), 'over the limit');
  await microphone('main');
});
