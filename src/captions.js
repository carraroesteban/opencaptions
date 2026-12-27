// Turns a stream of transcription fragments into readable caption segments
// (partial → final), with timestamps for SRT/VTT export.
import { EventEmitter } from 'node:events';

const SENTENCE_END = /[.?!…。？！।؟](["')\]»]?)(\s|$)/g;

export class CaptionTrack extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.channel   'orig' | target language code
   * @param {import('./glossary.js').Glossary} o.glossary
   * @param {() => number} o.clock  ms since talk start
   * @param {number} [o.minChars]  don't end a caption on a pause before it has this many characters
   * @param {number} [o.maxChars]  split long unpunctuated speech at about this length
   * @param {number} [o.idleMs]    commit the caption after this long without new words
   */
  constructor({ channel, glossary, clock, minChars = 24, maxChars = 150, idleMs = 1300 }) {
    super();
    this.channel = channel;
    this.glossary = glossary;
    this.clock = clock;
    this.minChars = minChars;
    this.maxChars = maxChars;
    this.idleMs = idleMs;
    this.seq = 0;
    this.finals = [];
    this.cur = null; // { id, raw, start, end, lang }
    this.timer = null;
  }

  /** Low-latency provisional text (replaced when the confirmed transcription arrives). */
  interim(text, { lang = null } = {}) {
    if (!text) return;
    const prev = this.interimText || '';
    // Cumulative (usual) or delta-style updates.
    this.interimText = !prev || text.startsWith(prev) || !/^\s/.test(text) ? text : prev + text;
    const now = this.clock();
    if (!this.cur) this.cur = { id: `${this.channel}-${Date.now().toString(36)}-${++this.seq}`, raw: '', start: now, end: now, lang };
    this.#emit(false);
    this.#arm();
  }

  /** Replace the whole current segment (provisional sentence translation), or commit it with final=true. `start`: when it began, if before now. */
  replace(text, { final = false, lang = null, start = null } = {}) {
    clearTimeout(this.timer);
    this.timer = null;
    this.interimText = ''; // provisional words shown before the language was known: the translation takes over
    text = (text || '').trim();
    if (!text) return;
    const now = this.clock();
    if (!this.cur) this.cur = { id: `${this.channel}-${Date.now().toString(36)}-${++this.seq}`, raw: '', start: start ?? now, end: now, lang };
    this.cur.raw = text;
    this.cur.end = now;
    if (lang) this.cur.lang = lang;
    this.#emit(final);
    if (final) this.cur = null;
  }

  /** Take the caption in progress out of the track (it will be finished later with finishDetached). */
  detach() {
    clearTimeout(this.timer);
    this.timer = null;
    const c = this.cur;
    this.cur = null;
    return c;
  }

  /** Finalize a detached caption (same id, so viewers replace the provisional text in place). */
  finishDetached(c, text, lang = null) {
    text = (text || '').trim();
    if (!c || !text) return;
    const saved = this.cur;
    this.cur = { ...c, raw: text, end: Math.max(c.end, this.clock()), lang: lang || c.lang };
    this.#emit(true);
    this.cur = saved;
  }

  /** A finished caption made elsewhere (a translation of something already said), with its own times. */
  addFinal({ id, text, start, end, lang }) {
    const saved = this.cur;
    this.cur = { id, raw: String(text || '').trim(), start, end, lang };
    if (this.cur.raw) this.#emit(true);
    this.cur = saved;
  }

  push(text, { finished = false, lang = null } = {}) {
    if (text) this.interimText = '';
    if (text) {
      const now = this.clock();
      if (!this.cur) this.cur = { id: `${this.channel}-${Date.now().toString(36)}-${++this.seq}`, raw: '', start: now, end: now, lang };
      const c = this.cur;
      // Accept both delta-style and cumulative-style fragments.
      if (c.raw && text.length > c.raw.length && text.startsWith(c.raw)) c.raw = text;
      else c.raw = joinText(c.raw, text);
      c.end = now;
      if (lang) c.lang = lang;
      this.#split();
      if (this.cur) this.#emit(false);
    }
    if (finished) this.flush('finished');
    else this.#arm();
  }

  /** @param {string} [_reason] why (for debugging): 'idle', 'finished', 'reset'… */
  flush(_reason) {
    clearTimeout(this.timer);
    this.timer = null;
    this.interimText = '';
    if (!this.cur) return;
    // Only provisional words were shown under this id: keep it, so the confirmed text replaces them in place.
    if (!this.cur.raw.trim()) return;
    this.#emit(true);
    this.cur = null;
  }

  history(n = 30) {
    return this.finals.slice(-n);
  }

  #arm() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush('idle'), this.idleMs);
  }

  #split() {
    const c = this.cur;
    // 1) Too long → cut at the best boundary.
    while (c.raw.length > this.maxChars) {
      const cut = bestCut(c.raw, this.minChars, this.maxChars);
      const head = c.raw.slice(0, cut);
      const tail = c.raw.slice(cut).replace(/^\s+/, '');
      c.raw = head;
      this.#emit(true);
      this.cur = { id: `${this.channel}-${Date.now().toString(36)}-${++this.seq}`, raw: tail, start: c.end, end: c.end, lang: c.lang };
      return this.#split();
    }
    // 2) Ends a sentence and is long enough → finalize.
    const t = c.raw.trimEnd();
    if (t.length >= this.minChars && endsSentence(t)) {
      this.#emit(true);
      this.cur = null;
    }
  }

  #emit(final) {
    const c = this.cur;
    const lang = c.lang || this.channel;
    const rawText = (final ? c.raw.trim() : joinText(c.raw, this.interimText ? ' ' + this.interimText.trim() : '').trim()).replace(GLUED, '$1 ');
    const text = this.glossary ? this.glossary.apply(rawText, this.channel, lang) : rawText;
    const seg = { id: c.id, channel: this.channel, lang, text, start: c.start, end: Math.max(c.end, c.start + 1200), final };
    if (final) {
      if (!text) return;
      this.finals.push(seg);
      if (this.finals.length > 5000) this.finals.splice(0, 1000);
    }
    this.emit('caption', seg);
  }
}

// Two sentences the AI glued inside one piece of text ("dibujamos.Y recién", "¿Llegamos?¡Sí!"): a word's end, then a
// capital. Not acronyms ("EE.UU.", "S.A."), whose letter before the dot is a capital or stands alone.
const GLUED = /(\p{Ll}{2}[.?!…])(?=[¿¡"“«]?\p{Lu})/gu;

// Scripts written without spaces (Chinese, Japanese, Thai, Lao, Khmer, Burmese), as in public/smooth.js.
const NO_SPACES = /[぀-ヿ㐀-鿿豈-﫿฀-๿຀-໿ក-៿က-႟]/;
export const endsSentence = (t) => /[.?!…。？！।؟]["'”’»)\]」』]*\s*$/.test(String(t || '')); // also used by store, translate, recording

/**
 * The speaker's next words, as they should follow `prev` (what they said just before). Every engine sends whole
 * words, but the AI glues sentences at its pauses ("Summit.My name") and starts each with a capital, even mid-sentence
 * ("we also Think a lot", "Amigo, Unas personas"). Only a word the speaker already said in lowercase (`common`) loses
 * that capital, so a name never does ("Facebook"); nor does one in `names`. Both lowercased.
 */
export function continueText(prev, text, { names = new Set(), common = new Set(), lang = null } = {}) {
  if (!prev || !text) return text;
  const a = prev.slice(-1), b = text[0];
  if (!/\s/.test(a) && !/^[\s,.;:!?)\]}»…、。，？！%'’]/.test(text) && !NO_SPACES.test(a) && !NO_SPACES.test(b)) text = ` ${text}`;
  if (lang === 'de' || endsSentence(prev)) return text; // German capitalizes every noun
  // Only "Word": not "I", "CIA", "WikiLeaks" or "AT&T", nor a name the speaker uses.
  return text.replace(/^(\s*)(\p{Lu})(\p{Ll}+)(?![\p{L}\p{N}&])/u, (m, sp, c, rest) => {
    const w = (c + rest).toLowerCase();
    return common.has(w) && !names.has(w) ? sp + c.toLowerCase() + rest : m;
  });
}

/** Words written all in lowercase in `text`. */
export const lowerWords = (text) => String(text).match(/(?<![\p{L}\p{N}])\p{Ll}[\p{Ll}'’-]*(?![\p{L}\p{N}])/gu) || [];

/** Words written with a capital in the middle of `text` (names: "in Syria", "the NSA"), lowercased. */
export function namesIn(text) {
  return [...String(text).matchAll(/(?<=[\p{L}\p{N},;:] +)\p{Lu}[\p{L}\p{N}'’&-]*/gu)].map((m) => m[0].toLowerCase());
}

function joinText(a, b) {
  if (!a) return b.replace(/^\s+/, '');
  if (/\s$/.test(a) || /^\s/.test(b) || /^[,.;:!?)\]}»…]/.test(b)) return a + b;
  // CJK / no-space scripts: plain concat. Latin fragments without spaces are usually sub-word tokens.
  return a + b;
}

function bestCut(s, min, max) {
  const win = s.slice(0, max);
  let cut = -1;
  SENTENCE_END.lastIndex = 0;
  let m;
  while ((m = SENTENCE_END.exec(win))) if (m.index + 1 >= min) cut = m.index + 1 + m[1].length;
  if (cut > 0) return cut;
  const comma = Math.max(win.lastIndexOf(', '), win.lastIndexOf('; '), win.lastIndexOf(': '));
  if (comma >= min) return comma + 1;
  const sp = win.lastIndexOf(' ');
  return sp >= min ? sp : max;
}
