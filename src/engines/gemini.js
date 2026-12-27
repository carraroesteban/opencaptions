// One Gemini Live Translate session = one (stage, target language) pair. With transcribeOnly it's a
// Transcribe Live session instead (config.transcribeModel): the original speech as text, no translated voice.
// Handles: setup-config fallback, session resumption across the ~10 min connection
// lifetime (GoAway), reconnect with backoff, and audio buffering while reconnecting
// so no speech is lost; and going back to the previous model when a new one is refused (LIVE_MODELS).
import { EventEmitter } from 'node:events';
import { Modality } from '@google/genai';
import { getClient } from '../genai.js';
import { config } from '../config.js';
import { rms } from '../audio.js';

let ai = null;
const client = () => ai ?? getClient(); // tests can inject their own (_setClient)
/** Test hook: inject a fake client. */
export const _setClient = (c) => { ai = c; };

/**
 * The Live models and their paid-tier prices (pricing page, 2026-12-26): US$ per minute of streamed audio, input plus
 * output, and per million tokens. `fallback`: the model a session goes back to when this one is refused or unavailable.
 */
export const LIVE_MODELS = {
  'gemini-3.5-live-translate-preview': { min: 0.0368, in: 3.5, out: 21 },
  'gemini-4-live-translate': { min: 0.0368, in: 3.5, out: 21, fallback: 'gemini-3.5-live-translate-preview' },
  'gemini-3.5-transcribe-live': { min: 0.009, in: 3.5, out: 21 },
  'gemini-transcribe-live-1': { min: 0.0064, in: 2.5, out: 15, fallback: 'gemini-3.5-transcribe-live' },
};
/** A model's prices; one not listed costs what its kind did before. */
export const livePrice = (model) => LIVE_MODELS[model] || LIVE_MODELS[/transcribe/.test(model) ? 'gemini-3.5-transcribe-live' : 'gemini-3.5-live-translate-preview'];

const LEVELS = ['full', 'minimal', 'bare'];
const MAX_BUFFER_CHUNKS = 120; // 12 s of 100 ms chunks
const CONNECT_TIMEOUT_MS = 12000; // a connect that never completes setup is retried
const DRAIN_MS = 4000; // after a reconnect, keep accepting the old session's trailing transcriptions
// Only these close reasons mean "the model rejected our config" (→ retry with fewer optional fields).
// Network drops (1006), overload (1011/1013) or quota errors must NOT strip the glossary/language config.
const CONFIG_REJECTED = /invalid|unknown (name|field)|argument|unsupported|not supported|1007|1008/i;
// Not the model's fault: the connection dropped or never got out, or the key itself is wrong.
const NOT_THE_MODEL = /^(1001|1006)?$|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|api.?key/i;
const IDLE_MS = 100_000; // Google closes a session after 120 s without audio (1008), with no GoAway

export class GeminiEngine extends EventEmitter {
  constructor({ label, target, echo = false, vocabulary = [], languageHints = [], mode = '', transcribeOnly = false, model = '' }) {
    super();
    this.transcribeOnly = transcribeOnly;
    this.model = model || (transcribeOnly ? config.transcribeModel : config.model);
    this.fallback = model ? null : LIVE_MODELS[this.model]?.fallback; // a model asked for by name (comparing) stays
    this.modelFails = 0; // connections in a row that ended with nothing heard
    this.worked = false; // this model has transcribed something
    this.label = label;
    this.target = target;
    this.echo = echo;
    this.vocabulary = vocabulary;
    this.languageHints = languageHints;
    this.mode = mode;
    this.setupFails = 0;
    this.level = 0; // index in LEVELS; lowered automatically if the model rejects optional fields
    this.heard = ''; // what's been confirmed of the speech the provisional words are about (#unheard)
    this.state = 'idle';
    this.session = null;
    this.gen = 0;
    this.handle = null;
    this.buffer = [];
    this.backoff = 1000;
    this.stopped = true;
    this.drainGen = -1;
    this.resumeFails = 0;
    this.stateSince = Date.now();
    this.stats = { reconnects: 0, resumes: 0, errors: 0, lastError: '', connectedAt: 0, audioMs: 0, lastInputAt: 0, lastOutputAt: 0, tokens: 0 };
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.#connect();
  }

  stop() {
    this.stopped = true;
    this.gen++;
    this.drainGen = -1;
    clearTimeout(this.retryTimer);
    clearTimeout(this.connectTimer);
    try { this.session?.close(); } catch { /* ignore */ }
    this.session = null;
    this.buffer = [];
    this.handle = null;
    this.#setState('idle');
  }

  /** Force a fresh connection (used by the stall watchdog). */
  restart(reason = 'restart') {
    if (this.stopped) return;
    this.#log(`restarting (${reason})`);
    if (reason === 'stall') this.#fallBack('no words while people talk', true);
    this.#reconnect(reason, 0);
  }

  sendAudio(chunk) {
    if (this.stopped) return;
    if (this.state !== 'live' || !this.session) {
      this.buffer.push(chunk);
      if (this.buffer.length > MAX_BUFFER_CHUNKS) this.buffer.shift();
      if (this.state === 'idle') this.#connect(); // closed by Google while the room was quiet
      return;
    }
    this.#send(chunk);
  }

  endAudio() {
    if (this.state === 'live' && this.session) {
      try { this.session.sendRealtimeInput({ audioStreamEnd: true }); } catch { /* ignore */ }
    }
  }

  status() {
    return { model: this.model, target: this.target, echo: this.echo, state: this.state, stateSince: this.stateSince, level: LEVELS[this.level], ...this.stats };
  }

  #send(chunk) {
    if (!this.session) { this.buffer.push(chunk); return; }
    try {
      this.session.sendRealtimeInput({ audio: { data: chunk.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
      this.sentAt = Date.now();
      this.stats.audioMs += (chunk.length / 32000) * 1000;
      if (this.transcribeOnly) this.#endAtPause(chunk);
    } catch (e) {
      this.buffer.push(chunk);
      this.#fail(e);
    }
  }

  /**
   * Transcribe Live finishes text only after a long silence (measured: 25-48 s on talks with 0.3-0.6 s pauses).
   * Google's "hybrid VAD": tell it the speaker stopped at a short pause, and it finishes the text at once.
   * A pause is quiet next to the speaker's own level: a loud stream's pauses (room tone, reverb) stay above speechRms.
   */
  #endAtPause(chunk) {
    const lvl = rms(chunk);
    if (lvl >= Math.max(config.speechRms, 0.3 * (this.speechLvl || 0))) {
      this.speechLvl = this.speechLvl ? this.speechLvl * 0.98 + lvl * 0.02 : lvl;
      this.quietMs = 0; this.spoke = true; return;
    }
    this.quietMs = (this.quietMs || 0) + chunk.length / 32; // 16 kHz 16-bit: 32 bytes per ms
    if (this.spoke && this.quietMs >= (config.vadSilenceMs || 300)) {
      this.spoke = false;
      this.session.sendRealtimeInput({ audioStreamEnd: true });
    }
  }

  #buildConfig() {
    const level = LEVELS[this.level];
    const inputTx = {};
    if (level === 'full') {
      if (this.vocabulary.length) inputTx.customVocabulary = this.vocabulary;
      if (this.languageHints.length) inputTx.languageCodes = this.languageHints;
      // SMART on this model sends the whole session's text again at every turn: captions would repeat themselves.
      if (this.mode && !(this.mode === 'SMART' && this.model === 'gemini-transcribe-live-1')) inputTx.mode = this.mode;
    }
    // Transcribe Live: text only. Transcription carries no conversation to resume or compress, so a fresh
    // session after each ~10 min connection is enough.
    const cfg = this.transcribeOnly ? { responseModalities: [Modality.TEXT], inputAudioTranscription: inputTx } : {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: inputTx,
      outputAudioTranscription: {},
      translationConfig: { targetLanguageCode: this.target, echoTargetLanguage: this.echo },
    };
    // Gemini 4 Live Translate refreshes its connections itself: Google says neither of these is needed.
    const keep = !this.transcribeOnly && this.model !== 'gemini-4-live-translate';
    if (keep && level !== 'bare') cfg.sessionResumption = this.handle ? { handle: this.handle } : {};
    if (keep && level === 'full') cfg.contextWindowCompression = { slidingWindow: {} };
    if (level === 'full' && config.vadSilenceMs > 0) {
      cfg.realtimeInputConfig = { automaticActivityDetection: { silenceDurationMs: config.vadSilenceMs, endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH' } };
    }
    return cfg;
  }

  async #connect() {
    const gen = ++this.gen;
    const resuming = !!this.handle;
    this.connectAt = Date.now();
    this.emit('debug', `connecting to ${this.model} (${resuming ? 'resuming the last session' : 'new session'}, ${this.transcribeOnly ? 'transcription only' : `speech translated to ${this.target}`}, '${LEVELS[this.level]}' setup)`);
    this.#setState(resuming ? 'resuming' : 'connecting');
    this.setupOk = false;
    this.heardHere = false;
    this.connError = '';
    this.sentAt = Date.now();
    // A handshake that hangs (blocked network, server never sends setupComplete) must not stall the room.
    clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (gen === this.gen && !this.setupOk && !this.stopped) {
        this.stats.lastError = `connect timeout (${CONNECT_TIMEOUT_MS / 1000}s)`;
        this.#log(`no setup after ${CONNECT_TIMEOUT_MS / 1000}s → retrying`);
        this.#fallBack(this.stats.lastError);
        this.#reconnect('connect timeout');
      }
    }, CONNECT_TIMEOUT_MS);
    try {
      const session = await client().live.connect({
        model: this.model,
        config: this.#buildConfig(),
        callbacks: {
          onopen: () => {},
          onmessage: (m) => (gen === this.gen ? this.#onMessage(m) : gen === this.drainGen && this.#onDrain(m)),
          onerror: (e) => {
            if (gen !== this.gen) return;
            const err = e?.error || e;
            this.connError = err?.message || String(err); // a refused handshake closes as a plain 1006: this says why
            this.#fail(err);
          },
          onclose: (e) => gen === this.gen && this.#onClose(e, resuming),
        },
      });
      if (gen !== this.gen) { try { session.close(); } catch { /* ignore */ } return; }
      this.session = session;
      if (this.setupOk) this.#flush(); // setupComplete may arrive before connect() resolves
      // Some server versions don't send setupComplete promptly: treat as live after a grace period.
      setTimeout(() => { if (gen === this.gen && !this.setupOk && this.session) this.#onSetup(); }, 2500);
    } catch (e) {
      if (gen !== this.gen) return;
      clearTimeout(this.connectTimer);
      this.#fail(e);
      if (this.#fallBack(e?.message || String(e))) return this.#connect();
      this.#scheduleRetry();
    }
  }

  #onSetup() {
    clearTimeout(this.connectTimer);
    this.setupOk = true;
    this.setupFails = 0;
    this.resumeFails = 0;
    this.backoff = 1000;
    this.stats.connectedAt = Date.now();
    this.emit('debug', `ready in ${Date.now() - this.connectAt} ms; ${(this.buffer.length / 10).toFixed(1)} s of audio waited for it`);
    this.#setState('live');
    this.#flush();
  }

  #flush() {
    if (!this.session) return;
    const pending = this.buffer.splice(0);
    for (const c of pending) this.#send(c);
  }

  #onMessage(m) {
    if (process.env.OC_DEBUG_RAW) console.log('[raw]', JSON.stringify(m, (k, v) => (k === 'data' ? `<${v.length}b>` : v)).slice(0, 500));
    if (m.setupComplete) return this.#onSetup();
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) {
      this.handle = m.sessionResumptionUpdate.newHandle;
    }
    if (m.goAway) {
      this.#log(`goAway (timeLeft ${m.goAway.timeLeft}) → resuming`);
      this.#reconnect('goaway', 0);
      return;
    }
    if (m.usageMetadata) this.emit('usage', m.usageMetadata);
    if (m.usageMetadata?.totalTokenCount) this.stats.tokens = Math.max(this.stats.tokens, m.usageMetadata.totalTokenCount);
    const sc = m.serverContent;
    if (!sc) return;
    if (!this.setupOk) this.#onSetup();
    if (sc.interimInputTranscription?.text || sc.inputTranscription?.text) {
      this.heardHere = this.worked = true;
      this.modelFails = 0;
    }
    if (sc.interimInputTranscription?.text) {
      const t = sc.interimInputTranscription;
      this.stats.interim = (this.stats.interim || 0) + 1;
      const text = this.#unheard(t.text);
      if (text) this.emit('interim', { text, lang: normLang(t.languageCode) });
    }
    if (sc.inputTranscription) {
      this.stats.lastInputAt = Date.now();
      const t = sc.inputTranscription;
      if (this.transcribeOnly) this.heard += t.text || ''; // the only model with provisional words (#unheard)
      this.emit('input', { text: t.text || '', finished: !!t.finished, lang: normLang(t.languageCode) });
    }
    if (sc.outputTranscription) {
      this.stats.lastOutputAt = Date.now();
      const t = sc.outputTranscription;
      this.emit('output', { text: t.text || '', finished: !!t.finished, lang: this.target });
    }
    const parts = sc.modelTurn?.parts;
    if (parts) {
      for (const p of parts) {
        if (p.inlineData?.data && (p.inlineData.mimeType || '').startsWith('audio')) {
          this.emit('audio', Buffer.from(p.inlineData.data, 'base64'));
        }
      }
    }
    if (sc.turnComplete) this.emit('turn');
  }

  /** Trailing messages of the previous connection (goAway / restart): keep the words, ignore control. */
  #onDrain(m) {
    const sc = m.serverContent;
    if (!sc) return;
    if (sc.inputTranscription) this.emit('input', { text: sc.inputTranscription.text || '', finished: !!sc.inputTranscription.finished, lang: normLang(sc.inputTranscription.languageCode) });
    if (sc.outputTranscription) this.emit('output', { text: sc.outputTranscription.text || '', finished: !!sc.outputTranscription.finished, lang: this.target });
    for (const p of sc.modelTurn?.parts || []) {
      if (p.inlineData?.data && (p.inlineData.mimeType || '').startsWith('audio')) this.emit('audio', Buffer.from(p.inlineData.data, 'base64'));
    }
  }

  /**
   * Transcribe Live's provisional text can start again with words it has already confirmed ("…a simple tablet.a good",
   * right after "We gave each clinic a simple tablet."): only the rest is new, or phones show the sentence twice.
   */
  #unheard(text) {
    // Compared on letters and digits only: the two versions can differ in spaces and commas ("small,measure").
    const done = letters(this.heard);
    if (done && letters(text).startsWith(done)) {
      let i = 0;
      for (let n = 0; n < done.length; i++) if (/[\p{L}\p{N}]/u.test(text[i])) n++;
      return text.slice(i).replace(/^[\s.,;:!?…]+/u, ''); // the confirmed sentence's own full stop, and the space
    }
    this.heard = ''; // provisional words about new speech: nothing of it is confirmed yet
    return text;
  }

  /**
   * The model was refused, or keeps failing with nothing heard: go on with the one before it, with the full setup
   * (glossary included), for as long as this session lasts. At once if it never worked here; a model that did gets one
   * more try. True when it switched.
   */
  #fallBack(reason, now = false) {
    if (!this.fallback || NOT_THE_MODEL.test(reason)) return false;
    if (++this.modelFails < 2 && this.worked && !now) return false;
    this.#log(`${this.model} refused or unavailable (${reason}) → using ${this.fallback}`);
    this.model = this.fallback;
    this.fallback = null;
    this.level = 0;
    this.handle = null;
    this.setupFails = this.resumeFails = 0;
    return true;
  }

  #onClose(e, wasResuming) {
    this.session = null;
    if (this.stopped) return;
    clearTimeout(this.connectTimer);
    const code = Number(e?.code) || 0;
    const reason = `${e?.code ?? ''} ${e?.reason ?? ''}`.trim();
    this.emit('debug', `connection closed${reason ? ` (${reason})` : ''}${this.setupOk ? '' : ' before it was ready'}`);
    // Google closed a quiet session: not an error. The next audio opens a new one (sendAudio).
    if (code === 1008 && (/inactiv/i.test(reason) || (this.setupOk && Date.now() - this.sentAt > IDLE_MS))) return this.#setState('idle');
    if (!this.heardHere && (!this.setupOk || e?.reason) && this.#fallBack(this.connError || reason)) return this.#connect();
    const transient = code === 1006 || code === 1001 || code === 1011 || code === 1013 || /429|quota|RESOURCE_EXHAUSTED|unavailable|overloaded|deadline/i.test(reason);
    if (!this.setupOk) {
      if (wasResuming) {
        // A network blip while resuming shouldn't cost us the session context: retry the handle once more.
        if (!transient || ++this.resumeFails >= 2) {
          this.#log(`resume rejected (${reason}); starting fresh session`);
          this.handle = null;
          this.resumeFails = 0;
        }
      } else if (!transient && !this.fallback && this.level < LEVELS.length - 1 && (CONFIG_REJECTED.test(reason) || (reason && ++this.setupFails >= 3))) {
        this.level++;
        this.setupFails = 0;
        this.#log(`setup rejected (${reason}); retrying with '${LEVELS[this.level]}' config`);
        return this.#connect();
      }
    }
    this.stats.lastError = reason || 'connection closed';
    this.#reconnect(`closed ${reason}`);
  }

  #reconnect(reason, delay) {
    const oldGen = this.gen++;
    const old = this.session;
    this.session = null;
    clearTimeout(this.connectTimer);
    // The model runs a few seconds behind the audio: keep accepting the old socket's trailing
    // transcriptions (see #onDrain) for a moment before closing it, so no words are lost.
    if (old) {
      this.drainGen = oldGen;
      setTimeout(() => {
        if (this.drainGen === oldGen) this.drainGen = -1;
        try { old.close(); } catch { /* ignore */ }
      }, DRAIN_MS);
    }
    this.stats.reconnects++;
    if (this.handle) this.stats.resumes++;
    this.#setState('reconnecting');
    this.#scheduleRetry(delay);
  }

  #scheduleRetry(delay = this.backoff) {
    clearTimeout(this.retryTimer);
    if (this.stopped) return;
    // A 429 can say how long to wait ("retry in 37s"); at most a minute, as a quota can come back or be raised sooner.
    const asked = delay && /429|quota|RESOURCE_EXHAUSTED/i.test(this.stats.lastError) && Number(/retry(?: in|Delay"?:)\s*"?([\d.]+)\s*s/i.exec(this.stats.lastError)?.[1]);
    // Up to a quarter sooner at random, so many rooms don't retry together.
    this.retryTimer = setTimeout(() => this.#connect(), Math.max(delay * (1 - Math.random() / 4), Math.min(60, asked || 0) * 1000));
    this.backoff = Math.min(this.backoff * 2, 5000);
  }

  #fail(e) {
    const msg = e?.message || String(e);
    this.stats.errors++;
    this.stats.lastError = msg;
    this.emit('error', msg);
  }

  #setState(s) {
    if (this.state === s) return;
    this.state = s;
    this.stateSince = Date.now();
    this.emit('state', s);
  }

  #log(msg) {
    // Printed by the Stage (or check script) via the 'log' event, to avoid duplicate console lines.
    this.emit('log', msg);
  }
}

function normLang(code) {
  if (!code) return null;
  return String(code).toLowerCase().split(/[-_]/)[0];
}

/** Only the letters and digits, lowercased: the words, whatever the spacing and punctuation. */
const letters = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
