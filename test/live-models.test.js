// Google's newer Live models (src/engines/gemini.js LIVE_MODELS): their prices and setup, going back to the 3.5 model
// when one is refused, and a session Google closes because the room is quiet.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN ||= 't';
process.env.INGEST_TOKEN ||= 't';
const { GeminiEngine, LIVE_MODELS, livePrice, _setClient } = await import('../src/engines/gemini.js');
const { Stage } = await import('../src/stage.js');
const { config } = await import('../src/config.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OLD = 'gemini-3.5-transcribe-live', NEW = 'gemini-transcribe-live-1', OLD_LT = 'gemini-3.5-live-translate-preview', NEW_LT = 'gemini-4-live-translate';
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await sleep(20); };
const was = { transcribeModel: config.transcribeModel, model: config.model, engine: config.engine };
const open = [];
afterEach(() => { for (const e of open.splice(0)) e.stop(); Object.assign(config, was); });

const speech = Buffer.alloc(3200);
for (let i = 0; i < 1600; i++) speech.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);

/** A fake Live API: `refuse(model, n)` returns how a connect ends (a close event, or an Error to throw), or nothing: it works. */
function fake(connects, refuse = () => null) {
  _setClient({ live: { connect: async ({ model, config: cfg, callbacks }) => {
    const c = { model, cfg, cb: callbacks, sent: 0 };
    connects.push(c);
    const end = refuse(model, connects.length);
    if (end instanceof Error) throw end;
    if (end?.error) setTimeout(() => callbacks.onerror({ message: end.error }), 2);
    setTimeout(() => (end ? callbacks.onclose(end) : callbacks.onmessage({ setupComplete: {} })), 5);
    return { close() {}, sendRealtimeInput(x) { if (x.audio) c.sent++; } };
  } } });
}
function engine(o = {}) {
  const e = new GeminiEngine({ label: 't', target: 'es', vocabulary: ['OpenCaptions Live'], transcribeOnly: true, ...o });
  e.logs = [];
  e.on('log', (m) => e.logs.push(m));
  e.on('error', () => {});
  open.push(e);
  e.start();
  return e;
}

for (const [what, end] of [
  ['closed: unknown model', { code: 1008, reason: 'models/x is not found for API version v1beta' }],
  ['closed: setup refused', { code: 1007, reason: 'Request contains an invalid argument.' }],
  ['closed: overloaded', { code: 1011, reason: 'The service is currently unavailable.' }],
  ['handshake refused (a bare 1006)', { code: 1006, reason: '', error: 'Unexpected server response: 403' }],
  ['connect throws', new Error('404 model not found')],
]) {
  test(`a new model that is refused goes back to 3.5 at once, glossary kept, and says so (${what})`, async () => {
    config.transcribeModel = NEW;
    const connects = [];
    fake(connects, (m) => (m === NEW ? end : null));
    const e = engine();
    e.sendAudio(speech); // said meanwhile: not lost
    await until(() => connects[1]?.sent);
    assert.deepEqual(connects.map((c) => c.model), [NEW, OLD]);
    assert.deepEqual(connects[1].cfg.inputAudioTranscription.customVocabulary, ['OpenCaptions Live']);
    assert.equal(connects[1].sent, 1);
    assert.equal(e.status().state, 'live');
    assert.equal(e.status().model, OLD);
    assert.match(e.logs.join('\n'), /gemini-transcribe-live-1 refused or unavailable .*using gemini-3\.5-transcribe-live/);
  });
}

test('Live Translate falls back too; a dropped connection or a wrong key is not the model\'s fault', async () => {
  config.model = NEW_LT;
  const connects = [];
  fake(connects, (m) => (m === NEW_LT ? { code: 1008, reason: 'not supported for bidiGenerateContent' } : null));
  engine({ transcribeOnly: false });
  await sleep(40);
  assert.deepEqual(connects.map((c) => c.model), [NEW_LT, OLD_LT]);
  for (const end of [{ code: 1006, reason: '' }, { code: 1007, reason: 'API key not valid. Please pass a valid API key.' }]) {
    const tries = [];
    fake(tries, () => end);
    const e = engine({ transcribeOnly: false });
    await sleep(1300);
    e.stop();
    assert.ok(tries.length >= 2 && tries.every((c) => c.model === NEW_LT), JSON.stringify(tries.map((c) => c.model)));
    assert.equal(e.status().level, 'full');
  }
});

test('a new model that has worked gets one more try; one that hears nothing is dropped at the first stall', async () => {
  config.transcribeModel = NEW;
  const connects = [];
  fake(connects, (m, n) => (m === NEW && n > 1 ? { code: 1011, reason: 'unavailable' } : null));
  engine();
  await sleep(30);
  connects[0].cb.onmessage({ serverContent: { inputTranscription: { text: 'Hello.' } } });
  connects[0].cb.onclose({ code: 1011, reason: 'internal error' });
  await sleep(3400);
  assert.deepEqual(connects.map((c) => c.model), [NEW, NEW, NEW, OLD]);

  const silent = [];
  fake(silent);
  const e = engine();
  await sleep(30);
  e.restart('stall');
  await sleep(30);
  assert.deepEqual(silent.map((c) => c.model), [NEW, OLD]);
});

test('a quiet room\'s session closed by Google (1008): no reconnect, no error, glossary kept; the next words open a new one', async () => {
  for (const model of [OLD, NEW]) {
    config.transcribeModel = model;
    const connects = [];
    fake(connects);
    const e = engine();
    await sleep(30);
    connects[0].cb.onclose({ code: 1008, reason: 'Session closed due to client inactivity.' });
    await sleep(1300);
    assert.equal(connects.length, 1, 'nothing to caption: no new session');
    assert.equal(e.status().state, 'idle');
    assert.equal(e.status().lastError, '');
    e.sendAudio(speech);
    e.sendAudio(speech);
    await sleep(40);
    assert.deepEqual(connects.map((c) => c.model), [model, model]);
    assert.equal(connects[1].sent, 2, 'the words that woke it up are sent');
    assert.deepEqual(connects[1].cfg.inputAudioTranscription.customVocabulary, ['OpenCaptions Live']);
    assert.equal(e.status().reconnects, 0);
  }
});

test('setup of the new models: no resumption or compression for Gemini 4, no SMART for Transcribe Live 1', async () => {
  Object.assign(config, { model: NEW_LT, transcribeModel: NEW });
  const connects = [];
  fake(connects);
  engine({ transcribeOnly: false, mode: 'SMART' });
  engine({ mode: 'SMART' });
  engine({ mode: 'SMART', model: OLD });
  await sleep(20);
  const [lt, t1, t35] = connects.map((c) => c.cfg);
  assert.equal(lt.sessionResumption, undefined);
  assert.equal(lt.contextWindowCompression, undefined);
  assert.deepEqual(lt.translationConfig, { targetLanguageCode: 'es', echoTargetLanguage: false });
  assert.equal(t1.inputAudioTranscription.mode, undefined);
  assert.equal(t35.inputAudioTranscription.mode, 'SMART');
});

test('each model has its price, and a room is charged for the one it really uses', async () => {
  for (const [id, m] of Object.entries(LIVE_MODELS)) {
    const out = /transcribe/.test(id) ? 175 : 1500; // tokens per minute, as Google estimates them
    assert.ok(Math.abs((1500 * m.in + out * m.out) / 1e6 - m.min) < 0.0003, `${id}: ${m.min}`);
    assert.ok(!m.fallback || LIVE_MODELS[m.fallback], id);
  }
  assert.equal(livePrice('gemini-transcribe-live-9').min, LIVE_MODELS[OLD].min);
  Object.assign(config, { engine: 'gemini', transcribeModel: NEW });
  const run = async (refuse) => {
    fake([], refuse);
    const st = new Stage({ id: 'p', name: 'p', source: 'en', targets: ['es'], translation: 'text', vocabulary: [], title: '' }, { glossary: { apply: (t) => t, vocabulary: () => [] }, store: { openTalk() {}, append() {} } });
    st.on('log', () => {});
    st.pushAudio(speech);
    await sleep(1100);
    const ticks = st.costUsd * 60;
    st.destroy();
    return ticks;
  };
  assert.ok(Math.abs((await run()) - 0.0064) < 1e-6);
  assert.ok(Math.abs((await run((m) => (m === NEW ? { code: 1008, reason: 'not found' } : null))) - 0.009) < 1e-6);
});
