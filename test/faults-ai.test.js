// The AI failing in the middle of a talk: how many words are lost and how long until captions come back. A fake Gemini
// hears the number written in each piece of audio and says it back as a word, so a lost word is one missing from the
// transcript. The clock is simulated: a minute of talk takes well under a second.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN ||= 't';
process.env.INGEST_TOKEN ||= 't';
const { _setClient } = await import('../src/engines/gemini.js');
const { Stage } = await import('../src/stage.js');
const { config } = await import('../src/config.js');

const WORD = 4; // chunks (of 100 ms) per word: 2.5 words a second
const DELAY = 700; // ms from hearing a word to its text

/** Talk for `seconds`; `faults`: { second: (ai) => … }, where ai.refuse = the error new connections get, ai.drop(code, reason). */
async function talk(seconds, faults) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_800_000_000_000 });
  const was = { engine: config.engine, musicGuard: config.musicGuard };
  Object.assign(config, { engine: 'gemini', musicGuard: false });
  const ai = {
    refuse: null, live: null, connects: 0,
    drop(code, reason = '') { const s = ai.live; ai.live = null; s?.end({ code, reason }); },
  };
  _setClient({ live: { connect: async ({ callbacks }) => {
    ai.connects++;
    if (ai.refuse) throw new Error(ai.refuse);
    let open = true;
    const s = {
      close() { open = false; },
      end(e) { open = false; callbacks.onclose(e); },
      sendRealtimeInput({ audio }) {
        if (!audio) return;
        const n = Buffer.from(audio.data, 'base64').readInt16LE(0);
        if (n) setTimeout(() => open && callbacks.onmessage({ serverContent: { inputTranscription: { text: ` w${n}${n % 12 ? '' : '.'}`, languageCode: 'en' } } }), DELAY);
      },
    };
    ai.live = s;
    setTimeout(() => open && callbacks.onmessage({ setupComplete: {} }), 200);
    return s;
  } } });
  const saved = new Set(), at = new Map();
  const store = { openTalk() {}, append(_s, _t, seg) { if (seg.channel === 'orig') for (const w of seg.text.match(/w\d+/g) || []) saved.add(w); } };
  const st = new Stage({ id: 'f', name: 'f', source: 'en', targets: ['es'], translation: 'live', vocabulary: [], title: '' }, { store, glossary: { apply: (t) => t, vocabulary: () => [] } });
  st.on('caption', (s) => { if (s.channel === 'orig') for (const w of s.text.match(/w\d+/g) || []) if (!at.has(w)) at.set(w, Date.now()); });
  const t0 = Date.now(), alerts = new Set();
  let said = 0;
  const step = async () => { mock.timers.tick(100); await new Promise((r) => setImmediate(r)); for (const a of st.alerts) alerts.add(a); };
  try {
    for (let i = 0; i < seconds * 10; i++) {
      faults[i / 10]?.(ai);
      const chunk = Buffer.alloc(3200);
      for (let k = 1; k < 1600; k++) chunk.writeInt16LE(Math.round(8000 * Math.sin(k / 5)), k * 2);
      if (i % WORD === 0) chunk.writeInt16LE(++said, 0);
      st.pushAudio(chunk);
      await step();
    }
    for (let i = 0; i < 50; i++) await step();
  } finally {
    st.destroy();
    _setClient(null);
    Object.assign(config, was);
    mock.timers.reset();
  }
  const words = Array.from({ length: said }, (_, i) => `w${i + 1}`);
  return {
    said, connects: ai.connects, alerts: [...alerts], lost: words.filter((w) => !saved.has(w)),
    /** Seconds from second `s` of the talk to the next word on screens. */
    backAfter: (s) => { const t = Math.min(...[...at.values()].filter((x) => x > t0 + s * 1000)); return (t - t0) / 1000 - s; },
  };
}

test('the AI connection drops mid-sentence', async (t) => {
  const r = await talk(20, { 8: (ai) => ai.drop(1006) });
  const back = r.backAfter(8);
  t.diagnostic(`${r.lost.length} of ${r.said} words lost, captions back in ${back.toFixed(1)} s`);
  assert.ok(r.lost.length <= 2, `only what the AI had heard and not answered yet: ${r.lost}`);
  assert.ok(back < 3);
});

test('the AI refuses connections for 30 s, then returns', async (t) => {
  const r = await talk(70, { 8: (ai) => { ai.refuse = 'unavailable'; ai.drop(1011, 'overloaded'); }, 38: (ai) => { ai.refuse = null; } });
  const back = r.backAfter(38);
  t.diagnostic(`${r.lost.length} of ${r.said} words lost, captions back ${back.toFixed(1)} s after the AI, ${r.connects} connections`);
  assert.ok(r.alerts.includes('reconnecting'), 'the dashboard says so meanwhile');
  assert.ok(back <= 6.5, `captions back ${back} s after the AI`);
});

test('bursts of 429 (too many requests)', async (t) => {
  const quota = '429 RESOURCE_EXHAUSTED';
  const hit = (ai) => { ai.refuse = quota; ai.drop(1011, quota); };
  const r = await talk(40, { 8: hit, 11: (ai) => { ai.refuse = null; }, 20: hit, 22: (ai) => { ai.refuse = null; } });
  t.diagnostic(`${r.lost.length} of ${r.said} words lost, captions back ${r.backAfter(11).toFixed(1)} s and ${r.backAfter(22).toFixed(1)} s after the AI, ${r.connects} connections`);
  assert.ok(r.alerts.includes('ai-quota'));
  assert.ok(r.lost.length <= 4, `only what the AI had heard and not answered yet: ${r.lost}`);
});

test('a 429 that says how long to wait is obeyed', async () => {
  const r = await talk(35, { 5: (ai) => { ai.refuse = '429 RESOURCE_EXHAUSTED. Please retry in 20.5s.'; ai.drop(1011, 'overloaded'); } });
  assert.ok(r.connects <= 4, `${r.connects} connections in 30 s: the first, one after the drop, one after the wait`);
});
