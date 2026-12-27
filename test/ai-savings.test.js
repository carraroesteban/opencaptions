// Requests not worth paying for: provisional translations nobody reads, and the same question asked again.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

process.env.ADMIN_TOKEN ||= 't';
process.env.INGEST_TOKEN ||= 't';
const { Stage } = await import('../src/stage.js');
const { config } = await import('../src/config.js');
const translate = await import('../src/translate.js');
const live = await import('../src/engines/gemini.js');
const assist = await import('../src/assist.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const speech = Buffer.alloc(3200);
for (let i = 0; i < 1600; i++) speech.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);

let current = null;
afterEach(() => { current?.destroy(); current = null; Object.assign(config, { engine: 'mock', mtPartialMs: 1500 }); });
async function room(source = 'en') {
  Object.assign(config, { engine: 'gemini', mtPartialMs: 0 });
  live._setClient({ live: { connect: async () => ({ close() {}, sendRealtimeInput() {} }) } });
  const reqs = [];
  const answer = async (r) => { // 'es partial', 'pt final'…
    const sys = r.config.systemInstruction;
    reqs.push(`${/ to (Portuguese)/.test(sys) ? 'pt' : / to (English)/.test(sys) ? 'en' : 'es'} ${/still being spoken/.test(sys) ? 'partial' : 'final'}`);
    await sleep(30);
    return { text: `T:${r.contents.split('Translate:\n').pop()}` };
  };
  translate._setClient({ models: { generateContent: answer, generateContentStream: async (r) => { const a = await answer(r); return (async function* () { yield a; })(); } } });
  const st = new Stage({ id: 's', name: 's', source, targets: ['es', source === 'en' ? 'pt' : 'en'], translation: 'text', vocabulary: [], title: '' }, { glossary: { apply: (t) => t, vocabulary: () => [] }, store: { openTalk() {}, append() {} } });
  current = st;
  st.on('log', () => {});
  st.pushAudio(speech);
  await sleep(20);
  return { st, reqs, say: (text, o = {}) => [...st.engines.values()][0].emit('input', { text, finished: false, lang: 'en', ...o }) };
}

test('provisional translations only for the languages someone reads; every sentence is still translated and saved', async () => {
  const { st, reqs, say } = await room();
  const screen = {};
  st.readers.set(screen, ['orig', 'es']);
  say('This sentence goes on for a while');
  await sleep(80);
  assert.deepEqual(reqs, ['es partial']);
  st.readers.set(screen, ['pt']); // the reader changes language: provisional words from the next ones on
  say(' and then some more words come');
  await sleep(80);
  assert.deepEqual(reqs, ['es partial', 'pt partial']);
  st.readers.delete(screen);
  say(' before it ends.', { finished: true });
  await sleep(120);
  assert.deepEqual(reqs.slice(2).sort(), ['es final', 'pt final']);
  for (const l of ['es', 'pt']) assert.deepEqual(st.history(l).map((s) => s.text), ['T:This sentence goes on for a while and then some more words come before it ends.']);
});

test('a sentence nobody read keeps its start time in the transcript, not the time it ended', async () => {
  const { st, say } = await room();
  say('This sentence goes on for a while');
  const began = st.tracks.orig.clock();
  await sleep(1500);
  say(' before it ends.', { finished: true });
  await sleep(100);
  const [seg] = st.history('es');
  assert.ok(seg.start - began < 900, `starts ${seg.start - began} ms after its first words`);
});

test('the speaker switches language before anyone saw the translation: it gets its own caption', async () => {
  const { st, say } = await room('auto');
  say('And that is all I wanted to say about this', { lang: 'en' });
  await sleep(20);
  say('Ahora seguimos en español con las preguntas', { lang: 'es' });
  await sleep(20);
  say(' del público presente.', { lang: 'es', finished: true });
  await sleep(150);
  assert.deepEqual(st.history('es').map((s) => s.text).sort(), ['Ahora seguimos en español con las preguntas del público presente.', 'T:And that is all I wanted to say about this']);
});

test('the same question about the same talk is answered once for a while; other talks, languages and failures are not shared', async () => {
  config.engine = 'gemini';
  let calls = 0, fail = false;
  assist._setClient({ models: { generateContent: async () => { calls++; await sleep(10); if (fail) throw new Error('503'); return { text: '{"found":true,"answer":"A tablet","cite":[1]}' }; } } });
  const segs = [{ channel: 'orig', text: 'We give each clinic a tablet.', start: 5000, end: 7000 }];
  let n = 0;
  const ask = (question, o = {}) => assist.ask({ segs, key: 'main/t1', lang: 'en', question, clientKey: `q${n++}`, ip: `ip${n}`, ...o });
  const [a, b] = await Promise.all([ask('What does each clinic get?'), ask(' what does  each clinic get')]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  await ask('What does each clinic get?', { lang: 'es' });
  await ask('What does each clinic get?', { key: 'main/t2' });
  await ask('What is C?');
  await ask('What is C++?');
  assert.equal(calls, 5);
  const now = Date.now;
  Date.now = () => now() + 46_000;
  try { await ask('What does each clinic get?'); } finally { Date.now = now; }
  assert.equal(calls, 6, 'asked again after 45 s');
  fail = true;
  assert.equal((await ask('Anything about tablets?')).ai, false);
  fail = false;
  assert.equal((await ask('Anything about tablets?')).ai, true);

  // The whole event: shared only between people who may read the same talks.
  calls = 0;
  const doc = (talkId) => ({ ref: { roomId: 'main', room: 'Main', talkId, talk: talkId }, segs });
  const event = (ids) => assist.askEvent({ docs: () => ids.map(doc), lang: 'en', question: 'Which clinic got a tablet?', clientKey: `q${n++}`, ip: `ip${n}` });
  await event(['t1']); await event(['t1']); await event(['t1', 'private']);
  assert.equal(calls, 2);
  assist._setClient(null);
});

test('a screen or phone connected to the server counts as a reader: it gets provisional translations', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-readers-')), port = 23000 + Math.floor(Math.random() * 2000);
  const srv = spawn(process.execPath, ['src/server.js', '--mock'], { env: { ...process.env, PORT: String(port), TRANSLATION_MODE: 'text', MT_PARTIAL_MS: '0', MUSIC_GUARD: 'off', DATA_DIR: dataDir, ADMIN_TOKEN: 't', INGEST_TOKEN: 't' }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break; } catch { /* starting */ } await sleep(100); }
    const view = new WebSocket(`ws://127.0.0.1:${port}/ws/view?stage=main&langs=es,en,orig`); // as the projector does
    let partial = 0;
    view.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'caption' && !m.final && /^\((es|en)\) /.test(m.text)) partial++; });
    await new Promise((r) => view.once('open', r));
    const mic = new WebSocket(`ws://127.0.0.1:${port}/ws/ingest?stage=main&kind=cli`, { headers: { authorization: 'Bearer t' } });
    await new Promise((r) => mic.once('open', r));
    for (let i = 0; i < 150 && !partial; i++) { mic.send(speech); await sleep(100); }
    mic.close(); view.close();
    assert.ok(partial > 0);
  } finally { srv.kill(); await new Promise((r) => srv.once('exit', r)); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
