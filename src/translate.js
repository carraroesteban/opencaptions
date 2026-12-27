// Caption translation with a fast text model (Gemini Flash-Lite).
//
// Strategy: translate WHOLE sentences for quality, and while a sentence is still being spoken show a
// provisional translation of what we have so far (re-translated every ~1.5 s, only when there is quota
// headroom). The final translation replaces the provisional one. Captions therefore stay within
// ≈ transcription latency + one short request of the speaker, and never drift behind.
//
// Rate limits: a process-wide limiter (MT_RPM, 0 = unlimited) plus adaptive back-off on 429/quota errors.
// Partial (provisional) requests are the first thing sacrificed; final sentences are retried and never
// replaced by text in the wrong language.
import { getClient } from './genai.js';
import { config } from './config.js';
import { chat as localChat, cleanTranslation, llmBusy, llmInfo } from './local/llm.js';
import { appleTranslate, macLanguage } from './local/apple.js';
import { guessLang } from './langid.js';
import { endsSentence } from './captions.js';
import { promptLanguage } from './languages.js';
import { textApiOn, textChat } from './textapi.js';
import { spend, overBudget, BudgetError } from './budget.js';

let ai = null;
const client = () => ai ?? getClient(); // tests can inject their own (_setClient)
/** Test hook: inject a fake client. */
export const _setClient = (c) => { ai = c; };

const langName = (c) => promptLanguage(c); // "gn" → "Guarani": a bare code can be ambiguous
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- process-wide rate limiter ----------
const limiter = {
  times: [],
  cooldownUntil: 0,
  used() {
    const now = Date.now();
    while (this.times.length && now - this.times[0] > 60000) this.times.shift();
    return this.times.length;
  },
  /** true if a request may be sent now; `share` = fraction of the budget this kind of request may use. */
  allow(share = 1) {
    if (Date.now() < this.cooldownUntil) return false;
    if (!config.mtRpm) return true;
    return this.used() < config.mtRpm * share;
  },
  take() { this.times.push(Date.now()); },
  backoff(ms) { this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + ms); },
};

let thinkingSupported = true;
function withTimeout(promise, ms) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}

const EMA = (prev, v) => (prev == null ? v : Math.round(prev * 0.7 + v * 0.3));
const isQuota = (e) => e?.status === 429 || /429|RESOURCE_EXHAUSTED|quota|rate/i.test(e?.message || '');

// Gemini 3.5 Flash-Lite paid tier (Sept 2026 pricing page): $0.30 / 1M input tokens, $2.50 / 1M output tokens.
const USD_IN = 0.30 / 1e6, USD_OUT = 2.5 / 1e6;

/**
 * @param {object} o
 * @param {string} o.text
 * @param {string | null} o.from
 * @param {string} o.to
 * @param {string[]} [o.context]     previous sentences, for context only
 * @param {{ text: string, out: string }[]} [o.prior]  previous sentences with their translations (local models)
 * @param {string[]} [o.vocabulary]
 * @param {boolean} [o.partial]      the sentence is still being spoken
 * @param {{ usd?: number, firstChunkMs?: number | null } | null} [o.stats]  cost and timing counters to update
 * @param {(soFar: string) => void} [o.onChunk]  streaming: called with the translation so far as it arrives (Gemini only)
 * @param {number} [o.priority]  local model's queue: below 2 waits for the live rooms' sentences (a recording uses 1)
 * @returns {Promise<string>}
 */
export async function translateText({ text, from, to, context = [], prior = [], vocabulary = [], partial = false, stats = null, onChunk = null, priority }) {
  if (config.engine === 'mock') return `(${to}) ${text}`;
  if (config.engine === 'local') return translateLocal({ text, from, to, prior, vocabulary, partial, priority });
  const sys = [
    `You translate live conference captions from ${from ? langName(from) : 'the speaker\'s language'} to ${langName(to)}.`,
    partial
      ? 'The sentence is still being spoken and may be cut off: translate exactly what is there, do not complete it.'
      : 'Translate the sentence naturally and faithfully, as a professional subtitler would.',
    'Keep people\'s names, brand and product names, acronyms and specialist terms the way people in the speaker\'s field usually write them; do not translate names.',
    'Output only the translation — no quotes, notes or explanations.',
    vocabulary.length ? `Glossary / proper nouns: ${vocabulary.slice(0, 80).join(', ')}.` : '',
  ].filter(Boolean).join('\n');
  const ctx = context.length ? `Previous sentences (context only, do not translate):\n${context.join(' ')}\n\n` : '';
  const call = async (thinking) => {
    limiter.take();
    // Another AI service (Settings → AI): no streaming, and its cost isn't counted.
    if (textApiOn()) return (await textChat({ system: sys, user: `${ctx}Translate:\n${text}`, maxTokens: 512, temperature: 0.1, timeoutMs: config.mtTimeoutMs })).replace(/^["“]|["”]$/g, '');
    if (overBudget()) throw new BudgetError();
    const cfg = { systemInstruction: sys, temperature: 0.1, maxOutputTokens: 512, abortSignal: AbortSignal.timeout(config.mtTimeoutMs) };
    if (thinking) cfg.thinkingConfig = { thinkingLevel: 'MINIMAL' }; // captions need speed, not reasoning
    const req = { model: config.textModel, contents: `${ctx}Translate:\n${text}`, config: cfg };
    let out = '', u = {};
    if (onChunk) {
      // Streaming: show the translation as the model writes it (the words appear a few hundred ms sooner).
      const t0 = Date.now();
      const stream = await withTimeout(client().models.generateContentStream(req), config.mtTimeoutMs + 500);
      for await (const chunk of stream) {
        if (chunk.usageMetadata) u = chunk.usageMetadata;
        if (!chunk.text) continue;
        if (!out && stats) stats.firstChunkMs = EMA(stats.firstChunkMs, Date.now() - t0);
        out += chunk.text;
        onChunk(out.trimStart().replace(/^["“]/, ''));
      }
    } else {
      const res = await withTimeout(client().models.generateContent(req), config.mtTimeoutMs + 500);
      out = res.text || '';
      u = res.usageMetadata || {};
    }
    const usd = (u.promptTokenCount || 0) * USD_IN + ((u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0)) * USD_OUT;
    spend(usd);
    if (stats) stats.usd = (stats.usd || 0) + usd;
    return out.trim().replace(/^["“]|["”]$/g, '');
  };
  try {
    return await call(thinkingSupported);
  } catch (e) {
    // Model doesn't accept thinkingConfig → remember and retry once without it.
    if (thinkingSupported && /think/i.test(e.message || '') && !isQuota(e)) {
      thinkingSupported = false;
      console.log(`[translate] ${config.textModel} rejected thinkingConfig; continuing without it`);
      return call(false);
    }
    throw e;
  }
}

/**
 * Same job on a model running on this machine (ENGINE=local). Small models need a blunter prompt, and their
 * answer is cleaned of the labels and notes they like to add. No quota, no cost: the limit is the machine.
 */
// TranslateGemma (Google, 2026: Gemma 3 fine-tuned for translation) is trained on exactly this prompt, with plain
// language names and codes; extra instructions (glossary, context) would be translated along with the text.
export function translateGemmaPrompt({ text, from, to }) {
  const name = (c) => promptLanguage(c, { styled: false }).replace(/ \(.*\)$/, '');
  const src = name(from), dst = name(to);
  return `You are a professional ${src} (${from}) to ${dst} (${to}) translator. Your goal is to accurately convey the meaning and nuances of the original ${src} text while adhering to ${dst} grammar, vocabulary, and cultural sensitivities.\n`
    + `Produce only the ${dst} translation, without any additional explanations or commentary. Please translate the following ${src} text into ${dst}:\n\n\n${text}`;
}

async function translateLocal({ text, from, to, prior, vocabulary, partial, priority }) {
  // Apple's speech on a Mac: Apple's translation too (no Ollama needed). A language pair it can't do goes to Ollama.
  if (config.localAsrApi === 'apple') {
    // Apple needs the source language; an "auto" room's first sentences may not have one yet: guess, don't drop them.
    const src = from || guessLang(text, Object.keys(config.event.languages)) || macLanguage();
    if (src === to) return text;
    try { return await appleTranslate(text, src, to, config.mtTimeoutMs); } catch (e) { if (config.localLlmOff) throw e; }
  }
  const model = llmInfo().mtModel;
  const request = { model, maxTokens: Math.min(400, 32 + Math.ceil(text.length / 2)), temperature: 0.1, timeoutMs: config.mtTimeoutMs, priority: priority ?? (partial ? 0 : 2) };
  // Its prompt needs the source language; until Whisper has detected one, the generic prompt below is used.
  if (/translategemma/i.test(model) && from) return guardLength(text, cleanTranslation((await localChat({ ...request, user: translateGemmaPrompt({ text, from, to }) })).text));
  const system = [
    `You are a professional live-caption translator. Translate each of the user's messages from ${from ? langName(from) : 'the speaker\'s language'} into ${langName(to)}.`,
    partial ? 'The sentence is still being spoken and may be cut off: translate only what is there, do not complete it.' : '',
    'Keep people\'s names, brand and product names, acronyms and specialist terms the way people in the speaker\'s field write them; do not translate names.',
    vocabulary.length ? `Names and terms to keep as written: ${vocabulary.slice(0, 40).join(', ')}.` : '',
    `Reply with the ${langName(to)} translation of the last message only: no quotes, no notes, no explanations, no original text.`,
  ].filter(Boolean).join('\n');
  // The previous sentences go in as earlier turns of the conversation, with their translations. Written into the
  // message instead ("previous sentences, for context only: …"), small models translated them again, or copied
  // the instruction itself into the caption.
  const ask = (t) => `Translate into ${langName(to)}:\n${t}`;
  const history = prior.flatMap((p) => [{ role: /** @type {const} */ ('user'), content: ask(p.text) }, { role: /** @type {const} */ ('assistant'), content: p.out }]);
  let out = stripEcho(cleanTranslation((await localChat({ ...request, system, history, user: ask(text) })).text), prior);
  // Nothing left but a repeat of the previous captions: ask again without them.
  if (!out && prior.length) out = cleanTranslation((await localChat({ ...request, system, user: ask(text) })).text);
  return guardLength(text, out);
}

const norm = (w) => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Small models sometimes start with the previous captions again ("We are a nonprofit… And we're a global…" for
 * "activists and researchers"). Drop every previous translation the answer starts with; a prefix of one that
 * stops short (the answer was cut off) counts too. Returns '' when the answer was nothing but repeats.
 */
export function stripEcho(out, prior = []) {
  let w = String(out || '').split(/\s+/).filter(Boolean);
  const outs = prior.map((p) => String(p.out || '').split(/\s+/).filter(Boolean).map(norm).filter(Boolean)).filter((x) => x.length >= 3);
  for (let changed = true; changed && w.length;) {
    changed = false;
    for (const prev of outs) {
      // Compare word by word, ignoring punctuation and case: "lucro," = "lucro".
      let i = 0, j = 0;
      while (i < w.length && j < prev.length) {
        const a = norm(w[i]);
        if (!a) { i++; continue; }
        if (a !== prev[j]) break;
        i++; j++;
      }
      const whole = j === prev.length;
      const cutShort = i === w.length && j >= 3; // the answer ends inside the repeat
      if (whole || cutShort) { w = w.slice(i); changed = true; break; }
    }
  }
  return w.join(' ').replace(/^[…\s]+$/, '').trim();
}

/** A small model stuck in a loop: a translation is never several times longer than its source. */
function guardLength(source, result) {
  const limit = Math.round(source.length * 2.5) + 40;
  return result.length > limit ? `${result.slice(0, limit).replace(/\s+\S*$/, '')}…` : result;
}

const SENTENCE_END = /[.?!…]["')\]»]?(?=\s|$)|[。？！।؟]["')\]»」』]?/g; // 。？！ need no space after them
// The local engine ends a caption at every pause, often mid-sentence ("And we're" … "a global community"), and its
// words arrive a few seconds apart. Translated alone, those pieces come out wrong ("as muchas preguntas"), so its
// unfinished sentences wait this long for the rest. Meanwhile the provisional translation is on screen.
const LOCAL_SENTENCE_WAIT_MS = 6000;

/** Sentence-level translator for one (room, target language). */
export class SentenceTranslator {
  /**
   * @param {object} o
   * @param {string | null} o.from  the talk's language, or null when it's detected
   * @param {string} o.to  caption language
   * @param {string[]} [o.vocabulary]  glossary and agenda terms
   * @param {(text: string, id?: number) => void} o.onPartial  provisional translation of the sentence in progress
   * @param {(text: string, id?: number) => void} o.onFinal  final translation of a sentence
   * @param {(message: string) => void} [o.onError]
   * @param {() => boolean} [o.canFallback] true when a Live session already produces this language, so on
   *   quota errors we hand over to it instead of retrying (see Stage#onOutput).
   * @param {() => boolean} [o.wantPartial]  false when nobody is reading this language: no provisional translations
   * @param {() => void} [o.onSkip]  a provisional translation was skipped for that reason
   * @param {(on: boolean) => void} [o.onDegraded]  the Live fallback starts or stops covering this language
   */
  constructor({ from, to, vocabulary = [], onPartial, onFinal, onError = () => {}, canFallback = () => false, wantPartial = () => true, onSkip = () => {}, onDegraded }) {
    this.from = from;
    this.to = to;
    this.vocabulary = vocabulary;
    this.onPartial = onPartial;
    this.onFinal = onFinal;
    this.onError = onError;
    this.canFallback = canFallback;
    this.wantPartial = wantPartial;
    this.onSkip = onSkip;
    this.onDegraded = onDegraded;
    /** @type {{ before: number, caption: object | null, at: number }[]} captions parked by Stage at each switch to this language, for the sentences before that id */
    this.parked = [];
    this.part = 0; // sentences on two sides of a flush (a language switch) are never translated as one
    this.degradedUntil = 0;
    /** @type {number | undefined} when the sentence began, kept by Stage while nobody reads this language */
    this.startAt = undefined;
    this.buf = '';
    this.spoken = from;
    this.openId = 1; // id of the sentence currently being spoken
    this.finals = []; // queue of { id, text }
    this.busyFinal = false;
    this.partialInFlight = false;
    this.lastPartialAt = 0;
    this.context = []; // the last sentences and their translations, so a translation follows from them
    this.stats = { requests: 0, errors: 0, quotaErrors: 0, avgMs: null, firstChunkMs: null, dropped: 0, usd: 0 };
    this.shown = { id: 0, len: 0 }; // the provisional translation on screen: sentence id and length
  }

  /** Rate-limited and a Live fallback exists → the Stage shows Live Translate's own captions meanwhile. */
  degraded() { return Date.now() < this.degradedUntil; }

  #degrade(ms) {
    if (!this.canFallback()) return false;
    const was = this.degraded();
    this.degradedUntil = Math.max(this.degradedUntil, Date.now() + ms);
    if (!was) this.onDegraded?.(true);
    clearTimeout(this.recoverTimer);
    this.recoverTimer = setTimeout(() => this.onDegraded?.(false), this.degradedUntil - Date.now() + 50);
    return true;
  }

  /**
   * @param {string} text  newly transcribed words
   * @param {{ finished?: boolean, spoken?: string | null }} [opts]  end of the speaker's turn; the language heard
   */
  feed(text, { finished = false, spoken = null } = {}) {
    if (spoken) this.spoken = spoken;
    if (this.degraded()) { this.buf = ''; clearTimeout(this.idle); return; } // Live fallback is covering this language
    this.buf += text;
    clearTimeout(this.idle);
    // Cut complete sentences off the buffer.
    let cut = -1;
    SENTENCE_END.lastIndex = 0;
    let m;
    while ((m = SENTENCE_END.exec(this.buf))) if (m.index >= 8) cut = m.index + m[0].length;
    if (cut > 0) this.#finalize(this.buf.slice(0, cut));
    if (this.buf.length > 220) {
      const i = Math.max(this.buf.lastIndexOf(', ', 200), this.buf.lastIndexOf(' ', 200));
      this.#finalize(this.buf.slice(0, i > 60 ? i + 1 : 200));
    }
    const local = config.engine === 'local';
    if (finished && (!local || endsSentence(this.buf.trim()))) return this.#finalize(this.buf);
    // Speaker paused (Gemini fragments can be ~2 s apart; the local engine's, more).
    this.idle = setTimeout(() => this.#finalize(this.buf), local ? LOCAL_SENTENCE_WAIT_MS : 3000);
    this.#maybePartial();
  }

  flush() { clearTimeout(this.idle); this.#finalize(this.buf); this.part++; }

  /** A final translation is still coming for text already fed (its track must not be flushed meanwhile). */
  pending() { return this.busyFinal || this.finals.length > 0 || this.buf.trim().length > 0; }

  #finalize(text) {
    this.buf = this.buf.slice(text.length);
    text = text.trim();
    if (!text) return;
    this.finals.push({ id: this.openId++, text, from: this.spoken, part: this.part });
    this.#pumpFinals();
  }

  /** The queued sentences of one part, taken off the queue. */
  #nextFinals(part) {
    const i = this.finals.findIndex((f) => f.part !== part);
    return this.finals.splice(0, i < 0 ? this.finals.length : i);
  }

  async #pumpFinals() {
    if (this.busyFinal || !this.finals.length) return;
    this.busyFinal = true;
    // Fell behind? Merge the backlog into one request so latency stays bounded.
    const batch = this.#nextFinals(this.finals[0].part);
    const item = { id: batch[batch.length - 1].id, text: batch.map((b) => b.text).join(' '), from: batch[0].from };
    let out = null;
    let quotaHits = 0;
    for (let attempt = 0; attempt < 4 && out == null; attempt++) {
      while (!limiter.allow(1)) await sleep(250);
      const t0 = Date.now();
      try {
        this.stats.requests++;
        // Stream the sentence into its caption, but only once it has caught up with the provisional translation
        // already on screen: a caption must never shrink and grow again.
        const shown = this.shown.id === item.id ? this.shown.len : 0;
        const onChunk = config.mtStream ? (soFar) => { if (soFar.length >= shown) { this.shown = { id: item.id, len: soFar.length }; this.onPartial(soFar, item.id); } } : null;
        out = await translateText({ text: item.text, from: item.from, to: this.to, context: this.context.map((c) => c.text), prior: this.context, vocabulary: this.vocabulary, stats: this.stats, onChunk });
        this.stats.avgMs = this.stats.avgMs == null ? Date.now() - t0 : Math.round(this.stats.avgMs * 0.7 + (Date.now() - t0) * 0.3);
      } catch (e) {
        this.stats.errors++;
        const wait = isQuota(e) ? 2000 * 2 ** quotaHits++ : 500;
        if (isQuota(e)) { this.stats.quotaErrors++; limiter.backoff(wait); } else this.stats.failedAt = Date.now(); // the room's 'ai-errors' alert
        if (isQuota(e) && this.#degrade(45000)) {
          this.onError?.(`rate limited → using Live Translate captions for ${this.to} for 45 s`);
          this.finals = [];
          break;
        }
        this.onError?.(`${isQuota(e) ? 'rate limited' : 'error'} (attempt ${attempt + 1}/4): ${(e.message || String(e)).slice(0, 160)}`);
        await sleep(wait);
        // New sentences finished meanwhile? fold them in so we don't fall further behind.
        const more = this.#nextFinals(batch[0].part);
        if (more.length) { item.id = more[more.length - 1].id; item.text += ' ' + more.map((b) => b.text).join(' '); }
      }
    }
    if (out) {
      this.context.push({ text: item.text, out });
      if (this.context.length > 2) this.context.shift();
      this.onFinal(out, item.id);
    } else if (this.degraded()) {
      this.stats.dropped++;
    } else {
      this.stats.dropped++;
      this.onError?.(`dropped a sentence after 4 attempts: "${item.text.slice(0, 60)}…"`);
    }
    this.busyFinal = false;
    this.#pumpFinals();
  }

  async #maybePartial() {
    const text = this.buf.trim();
    if (this.partialInFlight || this.busyFinal || this.finals.length || this.degraded()) return; // finals first
    if (text.length < 18 || Date.now() - this.lastPartialAt < config.mtPartialMs) return;
    if (!this.wantPartial()) return this.onSkip();
    if (!limiter.allow(0.6)) return; // keep 40% of the budget for final sentences
    if (config.engine === 'local' && llmBusy()) return; // a local model is already busy: final sentences first
    this.partialInFlight = true;
    this.lastPartialAt = Date.now();
    const id = this.openId;
    try {
      this.stats.requests++;
      const out = await translateText({ text, from: this.spoken, to: this.to, context: this.context.map((c) => c.text), prior: this.context, vocabulary: this.vocabulary, partial: true, stats: this.stats });
      if (out && id === this.openId && this.buf.trim().startsWith(text.slice(0, 10))) { this.shown = { id, len: out.length }; this.onPartial(out, id); }
    } catch (e) {
      this.stats.errors++;
      // No 'ai-errors' alert for a provisional translation: the sentence's final translation still comes (or alerts).
      if (isQuota(e)) { this.stats.quotaErrors++; limiter.backoff(10000); this.#degrade(45000); }
    } finally {
      this.partialInFlight = false;
    }
  }
}
