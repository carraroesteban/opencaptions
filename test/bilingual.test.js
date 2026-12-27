// Two people, two languages, one room: a conversation through the real Stage, with an engine that names no language (as
// Transcribe Live) and a slow fake translator, in pieces of 1 to 20 words. What each caption track ends up saying is
// compared word by word with what it should. `node test/bilingual.test.js --table` prints the numbers.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_TOKEN ||= 't';
process.env.INGEST_TOKEN ||= 't';
const { SpokenLang } = await import('../src/langid.js');
const { Stage } = await import('../src/stage.js');
const translate = await import('../src/translate.js');
const { _setClient } = await import('../src/engines/gemini.js');
const { config } = await import('../src/config.js');

const TALKS = {
  'es/en interview': { langs: ['es', 'en'], turns: [
    ['es', 'Bueno, muchas gracias por venir a la charla de hoy, vamos a hablar de bases de datos.'], ['en', 'Thank you, I am really happy to be here with all of you this afternoon.'],
    ['es', 'Contanos cómo empezaste con todo esto y qué fue lo más difícil.'], ['en', 'Well, it started when we had a big outage and nobody knew how to fix it.'],
    ['es', 'Claro, eso le pasa a mucha gente cuando recién empieza.'], ['en', 'Exactly. So we decided to build our own tools for monitoring.'],
    ['es', '¿Y hoy cuántos servidores tienen?'], ['en', 'Around three hundred servers in four regions.'],
    ['es', 'Impresionante. ¿Alguna pregunta del público?'], ['en', 'Yes, how do you handle failover between regions?']] },
  'es/en rapid turns': { langs: ['es', 'en'], turns: [
    ['en', 'Do you use it at home?'], ['es', 'Claro.'], ['en', 'And does your family like it?'], ['es', 'Sí, a mis hijos les encanta.'],
    ['en', 'Really?'], ['es', 'De verdad, lo usan todos los días.'], ['en', 'Yes, mine too.'], ['es', '¿Y cuánto tiempo les llevó aprender?'],
    ['en', 'About two weeks.'], ['es', 'Nosotros tardamos un poco más.'], ['en', 'That is normal, I think.'], ['es', 'Seguro que sí.']] },
  'es/pt interview': { langs: ['es', 'pt'], turns: [
    ['es', 'Bienvenidos a todos, hoy tenemos una invitada que viene de muy lejos.'], ['pt', 'Obrigada, eu estou muito feliz de estar aqui com vocês.'],
    ['es', '¿Cómo nació la idea de crear una escuela de música en el barrio?'], ['pt', 'Foi uma ideia da minha mãe, ela sempre quis ensinar as crianças.'],
    ['es', 'Y ahora son más de doscientos alumnos, ¿no es así?'], ['pt', 'Isso, e no próximo ano nós vamos abrir uma segunda escola.'],
    ['es', 'Me parece increíble lo que hicieron con tan poco dinero.'], ['pt', 'Não foi fácil, mas a comunidade ajudou muito.']] },
};
const LOANS = { langs: ['es', 'en'], turns: [
  ['es', 'Hoy vamos a hablar de machine learning y de cómo lo usamos en el smartphone.'], ['es', 'La película The Lord of the Rings cambió mi forma de ver el software.'],
  ['es', 'Hicimos un workshop de open source con John Smith y el equipo de San Francisco.'], ['es', 'Steve Jobs decía stay hungry, stay foolish, y a mí me quedó grabado.'],
  ['es', 'El feedback del cloud computing y del big data nos ayudó mucho.']] };

const LOUD = Buffer.alloc(3200);
for (let i = 0; i < 1600; i++) LOUD.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2);
const plain = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}~]/gu, '');

/** @param {{ langs: string[], turns: string[][] }} talk */
async function play({ langs, turns }, size, { targets = langs, spoken = [], report = false, finished = true, mtMs = 700 } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1.7e12 });
  const was = { engine: config.engine, transcribeModel: config.transcribeModel, musicGuard: config.musicGuard };
  Object.assign(config, { engine: 'gemini', transcribeModel: 'gemini-3.5-transcribe-live', musicGuard: false });
  _setClient({ live: { connect: async () => ({ close() {}, sendRealtimeInput() {} }) } });
  const from = [];
  const translated = async ({ contents, config: { systemInstruction: s } }) => {
    const text = contents.split('Translate:\n').pop();
    from.push([/from (\S+)/.exec(s)?.[1], text]);
    await new Promise((r) => { setTimeout(r, mtMs); });
    return text.split(/\s+/).map((w) => `~${w}`).join(' ');
  };
  translate._setClient({ models: { generateContent: async (r) => ({ text: await translated(r) }), generateContentStream: async (r) => (async function* () { yield { text: await translated(r) }; })() } });
  const st = new Stage({ id: 'bi', name: 'bi', source: 'auto', targets, spoken, translation: 'text', vocabulary: [], title: '' }, { glossary: { apply: (t) => t, vocabulary: (v) => v }, store: { append() {}, openTalk() {} } });
  let now = '', switches = 0, falseSwitches = 0;
  const shown = Object.fromEntries(['orig', ...targets].map((t) => [t, new Map()]));
  st.on('caption', (s) => shown[s.channel].set(s.id, s));
  st.on('log', (l) => { const m = /switched language: \S+ → (\S+)/.exec(l.msg); if (m) { switches++; if (m[1] !== now) falseSwitches++; } });
  const wait = async (ms) => { for (let i = 0; i < ms; i += 100) { if (i % 500 === 0) st.pushAudio(LOUD); mock.timers.tick(100); for (let k = 0; k < 40; k++) await null; } };
  await wait(200);
  const eng = [...st.engines.values()][0];
  for (const [lang, text] of turns) {
    now = lang;
    const words = text.split(' ');
    for (let i = 0; i < words.length; i += size) {
      const piece = words.slice(i, i + size);
      for (let k = 1; k <= piece.length; k++) { await wait(300); if (k < piece.length) eng.emit('interim', { text: piece.slice(0, k).join(' '), lang: null }); }
      eng.emit('input', { text: piece.join(' '), finished: finished && i + size >= words.length, lang: report ? lang : null });
    }
    await wait(300);
  }
  await wait(9000);
  st.destroy();
  mock.timers.reset();
  Object.assign(config, was);
  const said = turns.flatMap(([lang, t]) => t.split(' ').map((w) => ({ lang, w: plain(w) })));
  const r = { wrong: 0, lost: 0, extra: 0, switches, falseSwitches, needed: turns.filter(([l], i) => i && l !== turns[i - 1][0]).length, from };
  let chars = 0, wrong = 0;
  for (const t of targets) {
    const got = [...shown[t].values()].flatMap((s) => s.text.split(/\s+/).map(plain).filter(Boolean));
    const left = got.slice();
    for (const { lang, w } of said) { // each word said, once, as spoken in its own language's track and translated in the others
      chars += w.length;
      const want = lang === t ? w : `~${w}`, other = lang === t ? `~${w}` : w;
      const i = left.indexOf(want), j = i < 0 ? left.indexOf(other) : i;
      if (j < 0) r.lost++; else { left.splice(j, 1); if (i < 0) wrong += w.length; }
    }
    r.extra += left.length;
  }
  r.wrong = Math.round(wrong / chars * 1000) / 10;
  return r;
}

const SIZES = [1, 2, 3, 4, 6, 10, 20];
if (process.argv.includes('--table') || process.env.BILINGUAL_TABLE) {
  for (const [name, talk] of Object.entries({ ...TALKS, loanwords: LOANS })) for (const finished of [true, false]) for (const mtMs of [700, 3000]) for (const size of SIZES) {
    const r = { ...await play(talk, size, { finished, mtMs }), from: undefined };
    console.log(`${name} · turn end ${finished ? 'marked' : 'unmarked'} · translation ${mtMs} ms · ${size} words: ${JSON.stringify(r)}`);
  }
} else {
  for (const [name, talk] of Object.entries(TALKS)) for (const finished of [true, false]) {
    test(`${name}, 1 to 20 words at a time, turn ends ${finished ? 'marked' : 'not marked'}: each track in its own language, nothing lost`, async () => {
      for (const size of SIZES) for (const mtMs of [200, 3000]) { // a slow translation comes back after the speaker switched again
        const r = await play(talk, size, { finished, mtMs });
        const at = `${size} words, translation ${mtMs} ms: ${JSON.stringify({ ...r, from: undefined })}`;
        assert.equal(r.lost, 0, at);
        assert.equal(r.extra, 0, at);
        assert.equal(r.falseSwitches, 0, at);
        assert.ok(r.wrong <= 6, at);
        assert.ok(r.switches >= r.needed - 2, at);
      }
    });
  }

  test('loanwords, names, titles and quotes don\'t flip a Spanish talk, with or without a spoken list', async () => {
    for (const size of SIZES) for (const spoken of [[], ['es', 'en']]) {
      const { from, ...r } = await play(LOANS, size, { spoken });
      assert.deepEqual(r, { wrong: 0, lost: 0, extra: 0, switches: 0, falseSwitches: 0, needed: 0 }, `${size} words`);
      assert.ok(from.every(([l]) => l === 'Spanish'), 'never taken for Portuguese, Italian or Catalan');
    }
  });

  test('a third caption language: each sentence is translated from the language it was said in', async () => {
    for (const size of [1, 3, 10]) {
      const { from } = await play(TALKS['es/en interview'], size, { targets: ['es', 'en', 'fr'] });
      const en = TALKS['es/en interview'].turns.filter(([l]) => l === 'en').map(([, t]) => t).join(' ');
      for (const [l, text] of from) assert.equal(l, en.includes(text) ? 'English' : 'Spanish', `${size} words: ${text}`);
    }
  });

  test('an engine that names the language (Live Translate, local) still decides, and loses nothing', async () => {
    for (const size of [1, 3, 10]) for (const mtMs of [200, 3000]) {
      const r = await play(TALKS['es/en interview'], size, { report: true, mtMs });
      assert.deepEqual({ ...r, from: 0 }, { wrong: 0, lost: 0, extra: 0, switches: 9, falseSwitches: 0, needed: 9, from: 0 }, `${size} words`);
    }
  });
}

test('words still in doubt show as they come, and stay in the talk that ends', () => {
  const was = config.engine;
  config.engine = 'mock';
  const st = new Stage({ id: 'bh', name: 'bh', source: 'auto', targets: ['es', 'en'], translation: 'text', vocabulary: [], title: '' }, { glossary: { apply: (t) => t, vocabulary: (v) => v }, store: { append(_, talk, s) { if (s.channel === 'es') saved.push([talk, s.text]); }, openTalk() {} } });
  const saved = [], live = [];
  st.on('log', () => {});
  st.on('caption', (s) => { if (s.channel === 'es' && !s.final) live.push(s.text); });
  st.pushAudio(LOUD);
  const eng = [...st.engines.values()][0], talk = st.talk.id;
  eng.emit('input', { text: 'Hoy vamos a empezar con algo nuevo.', finished: true, lang: null });
  eng.emit('input', { text: 'Kubernetes', finished: false, lang: null });
  eng.emit('interim', { text: 'Docker', lang: null });
  assert.equal(live.at(-1), 'Kubernetes Docker', 'held back, but on screen');
  st.newTalk('Next');
  st.destroy();
  config.engine = was;
  assert.deepEqual(saved, [[talk, 'Hoy vamos a empezar con algo nuevo.'], [talk, 'Kubernetes']]);
});

/** Pieces of text through SpokenLang → what it says each block's language is. */
function follow(pieces, langs, open = true) {
  const s = new SpokenLang();
  return pieces.flatMap((p) => s.feed(...(typeof p === 'string' ? [p, { langs, open }] : [p.text, { langs, open, ...p }]))).concat(s.settle(langs)).map((p) => [p.lang, p.text.trim()]);
}

test('words that say nothing neither confirm a switch nor cancel it', () => {
  const s = new SpokenLang();
  s.feed('Hoy vamos a empezar.', { langs: ['es', 'en'] });
  s.feed(' The', { langs: ['es', 'en'] });
  s.feed(' Kubernetes', { langs: ['es', 'en'] });
  assert.equal(s.cur, 'es', 'one word and a name: not yet');
  assert.deepEqual(s.feed(' is', { langs: ['es', 'en'] }), [{ text: ' The Kubernetes is', lang: 'en' }], 'the whole block, from its first word');
});

test('both speakers in one piece: it is cut where the language changes', () => {
  assert.deepEqual(follow(['¿Cuántos servidores tienen? Around three hundred servers. Impresionante, eso es mucho.'], ['es', 'en']), [
    ['es', '¿Cuántos servidores tienen?'], ['en', 'Around three hundred servers.'], ['es', 'Impresionante, eso es mucho.']]);
});

test('a language that isn\'t the room\'s needs plenty of proof, and one no list has is never mistaken for the room\'s', () => {
  const es = follow(['Una de las cosas que más me gusta es la colaboración,', ' no importa si viene de Italia o de Brasil.'], ['es', 'en']);
  assert.ok(es.every(([l]) => l === 'es'), JSON.stringify(es));
  const pt = follow(['Hoje quero contar como uma pequena equipe transformou uma ideia simples em uma comunidade global.', ' Não foi fácil, mas nós aprendemos muito com vocês.'], ['es', 'en']);
  assert.equal(pt.at(-1)[0], 'pt');
  const pl = follow(['Nauczyliśmy się, że uważne słuchanie to najszybszy sposób,', ' by stworzyć coś, co ludzie pokochają.'], ['pl', 'en']);
  assert.ok(pl.every(([l]) => l === null), JSON.stringify(pl));
});

test('a language the engine names: one short foreign word doesn\'t switch, 15 characters do', () => {
  const at = (text, lang, finished = false) => ({ text, lang, finished });
  assert.deepEqual(follow([at('Compré un', 'es'), at(' smartphone', 'en'), at(' nuevo.', 'es')], ['es', 'en']).map(([l]) => l).filter((l) => l !== 'es'), []);
  assert.deepEqual(follow([at('Hola a todos.', 'es'), at(' Thank you', 'en'), at(' very much', 'en')], ['es', 'en']), [['es', 'Hola a todos.'], ['en', 'Thank you very much']]);
});

test('one language named for two people’s sentences: each sentence still goes to its own', () => {
  const langs = ['es', 'en'], heard = (text, lang) => new SpokenLang().feed(text, { lang, finished: true, langs }).map((p) => [p.lang, p.text.trim()]);
  assert.deepEqual(heard('Well, it started when we had a big outage. Claro, eso le pasa a mucha gente cuando recién empieza.', 'en'),
    [['en', 'Well, it started when we had a big outage.'], ['es', 'Claro, eso le pasa a mucha gente cuando recién empieza.']]);
  assert.deepEqual(heard('Usamos machine learning en todo. Hicimos un workshop de open source con el equipo.', 'es').map(([l]) => l), ['es']);
  assert.deepEqual(heard('Steve Jobs said it best.', 'es').map(([l]) => l), ['es'], 'a single sentence: the engine heard the voice');
});

test('Transcribe Live naming a language nobody in the room speaks: the words decide', () => {
  Object.assign(config, { engine: 'gemini', transcribeModel: 'gemini-transcribe-live-1' });
  _setClient({ live: { connect: async () => ({ close() {}, sendRealtimeInput() {} }) } });
  const st = new Stage({ id: 'odd', name: 'odd', source: 'auto', targets: ['es', 'en'], spoken: [], translation: 'text', vocabulary: [], title: '' }, { glossary: { apply: (t) => t, vocabulary: (v) => v }, store: { append() {}, openTalk() {} } });
  try {
    st.pushAudio(LOUD);
    const eng = [...st.engines.values()][0];
    eng.emit('input', { text: 'We are going to talk about the network.', lang: 'en', finished: true });
    eng.emit('input', { text: ' And this is what we have been doing.', lang: 'mt', finished: true });
    assert.equal(st.speech.cur, 'en');
  } finally { st.destroy(); }
});
