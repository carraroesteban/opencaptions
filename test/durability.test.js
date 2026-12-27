// What's kept on disk and in memory during a long event: the talk being saved, read and gone on with, the change
// history, and refused connections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

process.env.ADMIN_TOKEN ||= 't';
process.env.INGEST_TOKEN ||= 't';
const { Store } = await import('../src/store.js');
const { History } = await import('../src/history.js');
const { Stage } = await import('../src/stage.js');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-durability-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const seg = (i, text = `Sentence ${i}.`) => ({ id: `orig-${i}`, channel: 'orig', lang: 'en', text, start: i * 1000, end: i * 1000 + 900, final: true });
const glossary = { data: { vocabulary: ['Kubernetes'], replacements: [] }, apply: (t) => t, vocabulary: (x) => ['Kubernetes', ...x] };

test('a talk read while it grows: only the new lines are parsed, and the result is that of reading it whole', (t) => {
  const dir = tmp(t), s = new Store(dir);
  s.openTalk('r', { id: 't', startedAt: 1 }, ['orig']);
  for (let i = 0; i < 50; i++) s.append('r', 't', seg(i));
  const before = s.readTalk('r', 't');
  const f = path.join(dir, 'transcripts', 'r', 't', 'captions.jsonl');
  let parsed = 0;
  const parse = JSON.parse;
  t.mock.method(JSON, 'parse', (...a) => { parsed++; return parse(...a); });
  s.append('r', 't', seg(50, 'Ñandú 🎤'));
  s.append('r', 't', { ...seg(3, 'Corrected.'), edited: true });
  const now = s.readTalk('r', 't');
  assert.equal(parsed, 2);
  assert.equal(before.length, 50, 'an array already handed out does not change');
  assert.equal(before[3].text, 'Sentence 3.');
  assert.deepEqual(now, new Store(dir).readTalk('r', 't'));
  assert.equal(now[3].text, 'Corrected.');
  // Edited by hand, and longer: read whole.
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('Sentence 1.', 'A longer first sentence.'));
  assert.equal(s.readTalk('r', 't')[1].text, 'A longer first sentence.');
});

test('a deleted talk stays deleted when a late translation arrives', (t) => {
  const dir = tmp(t), s = new Store(dir);
  s.openTalk('r', { id: 't', startedAt: 1 }, ['orig']);
  s.append('r', 't', seg(1));
  s.removeTalk('r', 't');
  s.append('r', 't', seg(2));
  assert.equal(s.saveError, '');
  assert.equal(s.hasTalk('r', 't'), false);
});

test('a restarted room goes on with its talk, unless it ended long ago; a line cut by the crash costs only itself', (t) => {
  const dir = tmp(t), s = new Store(dir), now = Date.now();
  s.openTalk('r', { id: '2026-01-01', title: 'Keynote', speaker: 'Ana', startedAt: now - 60_000, costUsd: 0.5, peakViewers: 9 }, ['orig']);
  s.append('r', '2026-01-01', seg(1));
  const f = path.join(dir, 'transcripts', 'r', '2026-01-01', 'captions.jsonl');
  fs.appendFileSync(f, '{"id":"orig-2","chan');
  s.openTalk('r', { id: '2026-01-02', source: 'recording', startedAt: now }, ['orig']); // a recording captioned meanwhile isn't the live talk
  s.append('r', '2026-01-02', seg(7));
  const def = { id: 'r', name: 'r', source: 'en', targets: ['es'], translation: 'live', vocabulary: [], title: '' };
  const slot = { title: 'Keynote', start: now - 120_000 };
  const schedule = { slot: () => ({ current: slot, next: null, nextTalk: null }) };
  const st = new Stage(def, { glossary, store: s, schedule, resume: true });
  t.after(() => st.destroy());
  assert.equal(st.talk.id, '2026-01-01');
  assert.deepEqual(st.history('orig').map((x) => x.id), ['orig-1']);
  assert.equal(st.scheduleKey, `${slot.start}|Keynote`, 'the agenda doesn’t start its talk a second time');
  s.append('r', '2026-01-01', seg(3));
  assert.deepEqual(new Store(dir).readTalk('r', '2026-01-01').map((x) => x.id), ['orig-1', 'orig-3']);
  const old = new Date(now - 3600_000);
  fs.utimesSync(f, old, old);
  const later = new Stage(def, { glossary, store: s, resume: true });
  t.after(() => later.destroy());
  assert.notEqual(later.talk.id, '2026-01-01');
});

test('the vocabulary follows the agenda and the glossary, and is built only when they change', (t) => {
  let built = 0;
  const g = { ...glossary, vocabulary: (x) => { built++; return [...g.data.vocabulary, ...x]; } };
  const st = new Stage({ id: 'v', name: 'v', source: 'en', targets: ['es'], translation: 'live', vocabulary: [], title: 'One' }, { glossary: g, store: { openTalk() {}, append() {} } });
  t.after(() => st.destroy());
  const loud = Buffer.alloc(3200, 60);
  st.pushAudio(loud);
  const hear = (text) => st.engines.get('es').emit('input', { text, finished: false, lang: 'en' });
  hear(' one'); hear(' two');
  const n = built;
  hear(' three');
  assert.equal(built, n);
  g.data = { vocabulary: ['Grafana'], replacements: [] };
  hear(' four');
  assert.equal(built, n + 1);
  assert.ok(st.vocab.terms.includes('Grafana'));
});

test('whole agendas stay in the history file, not in memory, and can still be undone', (t) => {
  const f = path.join(tmp(t), 'history.jsonl');
  const agenda = (v) => Array.from({ length: 50 }, (_, i) => ({ room: 'main', title: `Charla ñ ${i} ${v}` }));
  const h = new History(f, { max: 3 });
  h.record({ kind: 'event.rename', summary: 'x', before: 'A', after: 'B' });
  for (let v = 1; v <= 3; v++) h.record({ kind: 'agenda.set', summary: `v${v}`, before: agenda(v - 1), after: agenda(v) });
  fs.appendFileSync(f, '{"id":5,"ki'); // the server died halfway through a line
  const again = new History(f, { max: 3 });
  const undoable = again.record({ kind: 'agenda.set', summary: 'v4', before: agenda(3), after: agenda(4) });
  for (const x of [again, new History(f, { max: 3 })]) {
    assert.ok(JSON.stringify(x.list).length < 1000, 'only sizes in memory');
    assert.deepEqual(x.recent()[0].before, { count: 50 });
    assert.deepEqual(x.get(undoable.id).before, agenda(3));
    assert.deepEqual(x.get(3).after, agenda(2));
    assert.equal(x.get(2), null, 'past the limit');
    assert.equal(x.big.size, 3);
  }
});

test('made-up origins don’t fill the log', async (t) => {
  const dir = tmp(t), port = 39000 + Math.floor(Math.random() * 900);
  const srv = spawn(process.execPath, ['src/server.js'], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ENGINE: 'mock', DATA_DIR: dir, EVENT_CONFIG: 'test/fixtures/event.json', GLOSSARY: path.join(dir, 'glossary.json'), ADMIN_TOKEN: 't', INGEST_TOKEN: 't', PUBLIC_URL: '', TUNNEL: '', UPDATE_CHECK: '0' }, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  srv.stdout.on('data', (b) => { out += b; });
  t.after(() => new Promise((r) => { srv.once('exit', r); srv.kill('SIGKILL'); }));
  for (let i = 0; i < 300 && !(await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => null))?.ok; i++) await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 150; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/admin`, { origin: `http://site-${i}.example` });
    await new Promise((r) => ws.once('error', r));
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(out.match(/refused a dashboard/g).length, 100);
});
