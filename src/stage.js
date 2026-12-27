// A Stage = one room/escenario. Receives audio from exactly one ingest at a time,
// fans it out to one model session per target language, turns transcriptions into
// caption tracks, and keeps operational metrics (level, latency, cost, health).
import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { Chunker, rms } from './audio.js';
import { CaptionTrack, continueText, lowerWords, namesIn } from './captions.js';
import { GeminiEngine, livePrice } from './engines/gemini.js';
import { MockEngine } from './engines/mock.js';
import { LocalEngine } from './engines/local.js';
import { AppleEngine } from './engines/apple.js';
import { appleVoice } from './local/apple.js';
import { SentenceTranslator, translateText } from './translate.js';
import { SpokenLang } from './langid.js';
import { VoiceDetector, MUSIC_BELOW, VOICE_ABOVE, SWING_BELOW, FLUX_BELOW } from './voice.js';
import { spend, overBudget } from './budget.js';
import { SlideDeck, readSlide, slidesEnabled } from './slides.js';

const PREROLL_CHUNKS = 6; // 600 ms kept while gated, so the first words aren't clipped
const PREROLL_MUSIC = 40; // after music: telling a voice from music takes a few seconds, so keep 4 s and send them
const EMA = (prev, v, a = 0.3) => (prev == null ? v : prev * (1 - a) + v * a);
const dbfs = (r) => (r > 0 ? `${(20 * Math.log10(r)).toFixed(0)} dBFS` : 'no signal');
/** What the music detector measured over the last 2 s (src/voice.js), next to the limits it judges by. */
const heard = (f) => (f ? `brightness spread ${f.spread.toFixed(2)} (music < ${MUSIC_BELOW}, voice > ${VOICE_ABOVE}), loudness swing ${f.swing.toFixed(2)} (music < ${SWING_BELOW}), flux ${f.flux.toFixed(2)} (music < ${FLUX_BELOW}), ${dbfs(Math.sqrt(f.energy))}` : 'not measured yet');

/** "Ana Pérez, Ben Cho y Eva" → ['Ana Pérez', 'Ben Cho', 'Eva'] (agenda speaker fields list several people). */
export const speakersOf = (s) => String(s || '').split(/\s*(?:[,;&/]|\s+(?:y|and|e)\s+)\s*/).map((n) => n.trim()).filter((n) => n.length > 1 && n.length <= 60);

export class Stage extends EventEmitter {
  constructor(def, { glossary, store, schedule = null, resume = false }) {
    super();
    this.setMaxListeners(0);
    this.glossary = glossary;
    this.store = store;
    this.schedule = schedule;
    this.ticks = 0;
    this.applyDef(def);
    this.engines = new Map();
    this.slides = new SlideDeck(); // the room's computer sharing its screen (src/slides.js)
    this.voices = {}; // per language, in local mode on a Mac: Apple reads the translations aloud (🎧)
    // Audio sources: the room's computer and, optionally, a backup on another output of the sound desk (another
    // computer, or the same one with a second interface). Only the active one is captioned; the backup takes over
    // by itself when the main one fails (see #failover). Each: { kind, label, since, role, token, detach, lastAudioAt, loudAt, okSince, level }.
    this.sources = { primary: null, backup: null };
    this.active = 'primary';
    this.level = 0;
    this.peak = 0;
    this.lastAudioAt = 0;
    this.lastSpeechAt = 0;
    this.gated = true;
    this.preroll = [];
    this.lat = { asr: null, tr: {} };
    this.onset = null;
    this.speechMsNoInput = 0;
    this.speechMsNoOutput = {};
    this.lowLevelSince = 0;
    this.audioMsIn = 0;
    this.costUsd = 0;
    this.mtUsdDone = 0; // spend of translators already replaced, so the room's cost never goes down
    this.viewers = 0;
    this.readers = new Map(); // each screen or phone connected → the caption channels it shows (src/server.js onView)
    // Phones playing the room's own sound (assistive listening, src/server.js): the room's audio as it comes in.
    this.soundListeners = new Set();
    this.logs = [];
    this.alerts = new Set();
    // Breaks: captions paused on purpose (the crew, the agenda or the vision mixer said so). Music: paused because
    // the room is playing music (src/voice.js). Either way no audio goes to the AI: nothing to caption, no cost.
    this.brk = null; // { by: 'crew'|'agenda'|'switcher', since, title, until }
    this.music = false;
    this.musicOverride = false; // the crew said "it's not music" (until the next talk)
    this.voiceInBreakMs = 0;
    this.voice = new VoiceDetector({ onChange: (s) => { this.#debug(`sound: ${s} · ${heard(this.voice.last)}`); this.#onVoice(s); } });
    this.chunker = new Chunker((c) => this.#onChunk(c));
    // The server restarted in the middle of a talk: it goes on, with its name, its times and what was said. After the
    // silence that ends a talk anyway (idleCloseSec), it's a new one.
    const saved = resume ? store.lastTalk(def.id, config.idleCloseSec * 1000) : null;
    this.resumedAt = saved ? Date.now() : 0;
    this.#newTalk(saved?.title ?? def.title ?? '', false, saved?.speaker, saved);
    this.tick = setInterval(() => this.#housekeeping(), 1000);
  }

  applyDef(def) {
    this.def = def;
    this.id = def.id;
    const src = def.source && def.source !== 'auto' ? def.source : null;
    this.source = src;
    this.spoken = src ? [] : def.spoken || []; // "auto" between these only: the AI is told, and hears no other language
    const targets = [...new Set(def.targets)];
    // Caption translation mode:
    //  text   → 1 Live session (transcription + translated voice for the first language); captions for every
    //           language via fast text translation of each clause. Lowest latency & cost, any number of languages.
    //  live   → captions straight from each Live session's speech translation (1 session per language).
    //  hybrid → text captions + 1 Live session per language (translated voice 🎧 in every language).
    // Local engine: Whisper only transcribes, so every caption language comes from the text translator.
    this.mode = config.engine === 'local' ? 'text' : def.translation || (config.engine === 'mock' && !process.env.TRANSLATION_MODE ? 'live' : config.translationMode);
    const foreign = src ? targets.filter((t) => t !== src) : targets;
    // Every caption language is its own track, including the talk's own language: it's a passthrough of the
    // transcription while the speaker uses it, and a translation when they switch (bilingual hosts, Q&A).
    this.transTargets = src ? [src, ...foreign] : foreign;
    const liveTargets = foreign.length ? foreign : [src || 'es'];
    this.sessionTargets = this.mode === 'text' ? liveTargets.slice(0, 1) : liveTargets;
    // Text mode can transcribe with Transcribe Live instead (cheaper): no translated voice, no Live caption fallback.
    this.transcribeOnly = this.mode === 'text' && config.engine === 'gemini' && !!config.transcribeModel;
    // 🎧 needs Live Translate's voice, or, in local mode on a Mac, Apple's: it reads each translated sentence aloud.
    this.audioLangs = this.#macVoice() ? foreign
      : config.engine === 'local' || this.transcribeOnly ? [] : this.sessionTargets.filter((t) => this.transTargets.includes(t));
    // Languages a viewer can pick. 'orig' = whatever is being spoken.
    this.aliases = {};
    this.languages = ['orig', ...this.transTargets];
    this.route = {}; // per caption language: 'pass' (speaker talks it) or 'mt' (translated)
    if (this.tracks) this.#buildTracks(true);
  }

  /** Change languages / source at runtime (from the dashboard). */
  reconfigure(def) {
    const running = this.engines.size > 0;
    const had = new Set(Object.keys(this.tracks || {}));
    this.#stopEngines('reconfigure');
    this.applyDef(def);
    this.#retireTranslators();
    if (running) this.#ensureEngines();
    this.emit('config');
    for (const ch of this.transTargets) if (!had.has(ch)) this.#backfill(ch);
  }

  /** A caption language added mid-talk starts with the last sentences already said, translated: not a blank screen. */
  async #backfill(ch) {
    const track = this.tracks[ch], recent = this.tracks.orig.history(3);
    if (!recent.length) return;
    const out = await Promise.all(recent.map((s) => (s.lang === ch ? s.text
      : translateText({ text: s.text, from: s.lang === 'orig' ? this.source : s.lang, to: ch, vocabulary: this.#vocabulary() }).catch(() => ''))));
    if (this.tracks[ch] !== track) return; // reconfigured again, or a new talk, meanwhile
    recent.forEach((s, i) => track.addFinal({ id: `${ch}-${s.id}`, text: out[i], start: s.start, end: s.end, lang: ch }));
  }

  /** How many phones may play the room's sound at once. */
  soundMax() { return this.def.roomSoundMax ?? config.roomSoundMax; }

  channelFor(lang) {
    if (!lang || lang === 'orig') return 'orig';
    return this.aliases[lang] || (this.tracks[lang] ? lang : 'orig');
  }

  // ---------- audio in ----------
  /** The source being captioned now (the main one, or the backup while it covers), or null. */
  get ingest() { return this.sources[this.active] || this.sources[this.active === 'primary' ? 'backup' : 'primary'] || null; }

  attachIngest(info) {
    const role = info.role === 'backup' ? 'backup' : 'primary';
    this.sources[role]?.detach?.('replaced by a new ingest');
    this.sources[role] = { ...info, role, since: Date.now(), lastAudioAt: 0, loudAt: 0, okSince: 0, level: 0 };
    if (!this.sources[this.active]) this.active = role;
    this.hadIngest = true; // for alerts: a room that never had a source isn't "disconnected"
    this.log('info', `${role === 'backup' ? 'backup audio' : 'ingest'} connected: ${info.kind} ${info.label || ''}`.trim());
    this.emit('ingest');
  }

  detachIngest(info) {
    const role = Object.keys(this.sources).find((r) => this.sources[r]?.token === info.token);
    if (!role) return;
    this.log('warn', `${role === 'backup' ? 'backup audio' : 'ingest'} disconnected: ${this.sources[role].kind}`);
    this.sources[role] = null;
    if (role === this.active) {
      const other = role === 'primary' ? 'backup' : 'primary';
      if (this.sources[other]) this.#switchSource(other, `${role === 'primary' ? 'the main audio' : 'the backup'} disconnected`);
      else {
        this.level = 0;
        this.#gate('ingest disconnected');
      }
    }
    this.emit('ingest');
  }

  /** Audio from a source (its token); only the active source's audio is captioned, the other one is just measured. */
  pushAudio(buf, token = null) {
    if (this.destroyed) return;
    const src = token ? Object.values(this.sources).find((x) => x?.token === token) : this.sources[this.active];
    if (src) {
      const now = Date.now();
      src.level = rms(buf);
      src.lastAudioAt = now;
      if (src.level >= config.speechRms) { src.loudAt = now; src.okSince ||= now; } else if (now - src.loudAt > 20000) src.okSince = 0;
      if (token && src.role !== this.active) return;
    }
    this.chunker.push(buf);
  }

  #switchSource(role, why) {
    if (this.active === role) return;
    this.active = role;
    this.log('warn', role === 'backup' ? `switched to the backup audio: ${why}` : `back to the main audio: ${why}`);
    this.emit('ingest');
  }

  /**
   * The backup takes over when the main audio stops (no sound at all for 3 s) or goes silent while the backup
   * hears people (a fader pulled down, a cable out of the desk). The main one takes back over after 10 s healthy.
   */
  #failover(now) {
    const p = this.sources.primary, b = this.sources.backup;
    if (!p || !b) return;
    const dead = (x) => now - x.lastAudioAt > 3000;
    if (dead(p)) p.okSince = 0;
    if (this.active === 'primary' && !dead(b)) {
      if (dead(p)) this.#switchSource('backup', 'no audio from the main source');
      else if (now - p.loudAt > 20000 && now - b.loudAt < 2000) this.#switchSource('backup', 'the main source has been silent for 20 s while the backup hears sound');
    } else if (this.active === 'backup' && !dead(p) && p.okSince && now - p.okSince > 10000 && now - p.loudAt < 2000) {
      this.#switchSource('primary', 'it has been sending sound for 10 s');
    }
  }

  #onChunk(chunk) {
    const now = Date.now();
    const lvl = rms(chunk);
    this.level = lvl;
    this.peak = Math.max(this.peak * 0.95, lvl);
    this.lastAudioAt = now;
    this.audioMsIn += 100;
    // The room's sound, for phones that play it: everything the room hears, breaks and music included.
    if (this.soundListeners.size) this.emit('sound', chunk);
    if (config.musicGuard) this.voice.push(chunk);
    // Just for me hears a tab or a call its person chose, often played low: anything audible is worth captioning.
    const loud = lvl >= (this.id === 'me' ? 0.003 : config.speechRms);
    // On a break, during music or with captions turned off (the dashboard's AI switch), sound isn't speech to caption:
    // it doesn't wake the AI up.
    const speech = loud && !this.brk && !this.music && !config.aiOff;
    if (this.brk && loud && this.voice.state === 'voice') this.voiceInBreakMs += 100;

    if (speech) {
      if (now - this.lastSpeechAt > 800) this.onset = { at: now, asr: true, tr: new Set(this.transTargets) };
      // Transcript timestamps start at the first words of the talk, not when the room/talk was created.
      if (!this.talkSpoken && this.talkSegments === 0) {
        this.talkSpoken = true;
        this.talk.startedAt = now;
        this.store.openTalk(this.id, this.#talkMeta(), this.languages);
      }
      this.lastSpeechAt = now;
      this.lowLevelSince = 0;
      if (this.gated) this.#ungate();
    } else if (lvl < 0.0003) { // -70 dB: a muted or unplugged microphone, not a quiet room (its noise sits above)
      this.lowLevelSince ||= now;
    } else this.lowLevelSince = 0;

    if (this.gated) {
      this.preroll.push(chunk);
      if (this.preroll.length > (this.musicWas ? PREROLL_MUSIC : PREROLL_CHUNKS)) this.preroll.shift();
      return;
    }
    for (const e of this.engines.values()) e.sendAudio(chunk);
    if (speech) {
      this.speechMsNoInput += 100;
      for (const t of this.sessionTargets) this.speechMsNoOutput[t] = (this.speechMsNoOutput[t] || 0) + 100;
    }
    if (now - this.lastSpeechAt > config.silenceGateSec * 1000) this.#gate('silence');
  }

  #ungate() {
    this.#ensureEngines();
    this.gated = false;
    this.musicWas = false;
    const pre = this.preroll.splice(0);
    this.#debug(`speech at ${dbfs(this.level)} (threshold ${dbfs(config.speechRms)}) → audio to the AI again, ${(pre.length / 10).toFixed(1)} s held back sent first`);
    for (const c of pre) for (const e of this.engines.values()) e.sendAudio(c);
  }

  #gate(reason) {
    if (this.gated) return;
    this.gated = true;
    for (const e of this.engines.values()) e.endAudio();
    setTimeout(() => this.#flushTracks(), 2500);
    this.log('info', `audio paused to the model (${reason}) — no cost while silent`);
  }

  // ---------- breaks and music ----------
  /**
   * A break: captions pause and screens show "Break · back at 11:30 · next talk". Set by the crew (dashboard or the
   * room's audio page), by the agenda (its breaks), or by the vision mixer (vMix/OBS switching to a break scene).
   */
  setBreak(on, { by = 'crew', title = '', until = null } = {}) {
    // Someone (the crew, the room's computer, the vision mixer) starting or ending a break during the agenda's break
    // wins for that slot, as a manual New talk does: the agenda won't pause the room again at the next quiet moment.
    if (by !== 'agenda') {
      const cur = this.schedule?.slot(this.id).current;
      if (cur?.break) this.scheduleKey = this.#slotKey(cur);
    }
    if (on) {
      if (this.brk?.by === by && this.brk.title === title) return;
      this.brk = { by, since: Date.now(), title: String(title || '').slice(0, 120), until: Number(until) || null };
      this.voiceInBreakMs = 0;
      this.#gate('break');
      this.log('info', `break started (${by})${title ? `: ${title}` : ''}`);
    } else {
      if (!this.brk) return;
      this.log('info', `break ended (${this.brk.by})`);
      this.brk = null;
    }
    this.emit('pause');
  }

  /** The crew says the room isn't playing music (a talk with a soundtrack): caption anyway, until the next talk. */
  captionMusic(on = true) {
    this.musicOverride = !!on;
    if (on && this.music) { this.music = false; this.log('info', 'music: captioning anyway (crew)'); this.emit('pause'); }
  }

  #onVoice(state) {
    // Just for me captions whatever its person chose to play, songs and voices over music included: never paused for music.
    const music = state === 'music' && this.def.musicGuard !== false && !this.musicOverride && this.id !== 'me';
    if (music === this.music) return;
    this.music = music;
    if (music) {
      this.musicWas = true;
      this.#gate('music');
      this.log('info', 'music in the room → captions paused (no cost)');
    } else this.log('info', 'voice again → captions resume');
    this.emit('pause');
  }

  /** What viewers need to know about a pause: { brk, music }. */
  pauseInfo() {
    return {
      brk: this.brk ? { ...this.brk, next: this.nextTalk || null } : null,
      music: this.music,
    };
  }

  // ---------- engines ----------
  #ensureEngines() {
    if (this.engines.size || this.destroyed || config.aiOff) return;
    if (config.engine === 'gemini' && overBudget()) return; // the 'budget' alert says why
    if (this.resumedAt && Date.now() - this.resumedAt > config.idleCloseSec * 1000) this.idleClosed = true; // nobody spoke since the restart
    if (this.idleClosed && this.talkSegments > 0) this.#newTalk('', true);
    this.idleClosed = false;
    this.resumedAt = 0;
    const glossaryVocab = this.#vocabulary();
    const spoken = this.spoken.length ? this.spoken : null;
    this.sessionTargets.forEach((target, i) => {
      const primary = i === 0;
      const opts = {
        label: this.id,
        target,
        source: this.source || 'auto',
        // Keep echo on: in tests, sessions with echo off + auto-detected language barely transcribed.
        // When the speaker already talks the target language we ignore the parroted output and pass the
        // transcription through instead.
        echo: true,
        vocabulary: glossaryVocab,
        languageHints: this.source ? [this.source] : this.spoken,
        mode: config.transcriptionMode,
        transcribeOnly: this.transcribeOnly,
      };
      const e = config.engine === 'gemini' ? new GeminiEngine(opts)
        : this.#macVoice() ? new AppleEngine({ ...opts, languages: spoken || [...new Set([...this.transTargets, ...Object.keys(config.event.languages)])], heard: spoken && !spoken.includes(this.heardLang) ? spoken[0] : this.heardLang })
        : config.engine === 'local' ? new LocalEngine({ ...opts, languages: spoken || [...new Set([...this.transTargets, this.source, ...Object.keys(config.event.languages)])] })
          : new MockEngine(opts);
      e.on('input', (t) => primary && this.#onInput(t));
      e.on('interim', (t) => primary && config.useInterim && this.#onInterim(t));
      e.on('output', (t) => this.#onOutput(target, t));
      e.on('audio', (buf) => this.emit('audio', target, buf));
      e.on('turn', () => {
        if (primary) this.tracks.orig.flush();
        // Only flush a translation track that Live feeds directly; in text mode it belongs to the text
        // translator, and flushing would commit a half-sentence provisional translation (duplicates).
        const direct = this.mode === 'live' || this.route[target] === 'pass' || this.mtQ?.[target]?.degraded();
        if (direct) this.tracks[target]?.flush();
      });
      e.on('state', (s) => { this.log(s === 'live' ? 'info' : 'debug', `${target}: ${s}`); this.emit('engine'); });
      e.on('log', (m) => this.log('warn', `${target}: ${m}`));
      e.on('debug', (m) => this.#debug(`${target}: ${m}`));
      e.on('heard', (l) => { this.heardLang = l; this.emit('heard', l); }); // Apple on "auto": the next session starts there
      e.on('error', (m) => this.log('error', `${target}: ${m}`));
      this.engines.set(target, e);
      e.start();
    });
    this.log('info', `started ${this.engines.size} ${config.engine} session(s): ${this.sessionTargets.join(', ')}`);
  }

  /** Local mode with Apple's speech (a Mac): translations are read aloud by the Mac (src/local/apple.js appleVoice). */
  #macVoice() { return config.engine === 'local' && config.localAsrApi === 'apple'; }

  #stopEngines(reason) {
    for (const v of Object.values(this.voices)) v.stop();
    this.voices = {};
    if (!this.engines.size) return;
    for (const e of this.engines.values()) { e.stop(); e.removeAllListeners(); }
    this.engines.clear();
    this.#flushTracks();
    this.gated = true;
    this.log('info', `sessions closed (${reason})`);
    this.emit('engine');
  }

  restartEngines() {
    for (const e of this.engines.values()) e.restart('manual');
  }

  #onInput({ text, finished, lang }) {
    // Glued sentences and pause capitals ("we also Think") fixed once here, for every engine and every caption track.
    // Live Translate's words come mid-sentence, its capitals are names: only engines that end a sentence at each
    // pause (Transcribe Live, the Mac's, the local one) get theirs lowered.
    const pauses = config.engine !== 'gemini' || this.transcribeOnly;
    this.#vocabulary();
    const names = /** @type {any} */ ({ has: (w) => this.heardNames.has(w) || this.vocab.words.has(w) });
    text = continueText(this.said, text, { names, common: pauses ? this.heardWords : undefined, lang: lang || this.speech.cur || this.source });
    for (const n of namesIn(text)) if (this.heardNames.size < 2000) this.heardNames.add(n);
    for (const w of lowerWords(text)) if (this.heardWords.size < 5000) this.heardWords.add(w);
    this.said = (this.said + text).slice(-200);
    // None of the room's: read the words. Transcribe Live 1 names Chinese or Maltese for a few English words.
    if ((this.spoken.length || this.transcribeOnly) && !this.#roomLangs().includes(lang)) lang = undefined;
    const now = Date.now();
    this.speechMsNoInput = 0;
    if (this.onset?.asr && text.trim()) {
      this.lat.asr = EMA(this.lat.asr, now - this.onset.at);
      this.onset.asr = false;
    }
    // Transcribe Live names no language: in an "auto" room, tell it from the words, so the speaker's own language
    // is shown as spoken rather than translated into itself (src/langid.js).
    const was = this.speech.cur;
    const parts = this.speech.feed(text, { lang, finished, langs: this.source ? [] : this.#roomLangs(), open: !this.spoken.length });
    this.tracks.orig.push(text, { finished, lang: lang || this.speech.cur || this.source });
    this.#routeParts(parts, finished, was);
    clearTimeout(this.pendingTimer);
    if (this.speech.held) this.pendingTimer = setTimeout(() => this.#settleSpeech(), 1500); // speaker paused
  }

  #settleSpeech() {
    clearTimeout(this.pendingTimer);
    const was = this.speech?.cur;
    if (this.speech?.held) this.#routeParts(this.speech.settle(this.#roomLangs()), false, was);
  }

  /** The languages a room without a fixed one can hear: its spoken list, or its captions'. */
  #roomLangs() { return this.spoken.length ? this.spoken : this.transTargets; }

  /**
   * Text goes to the caption tracks in blocks of one language (src/langid.js SpokenLang): a foreign word inside a
   * sentence doesn't flip them, and words in doubt wait (the original track already has them) so none lands in the
   * wrong language on either side of a switch.
   */
  #routeParts(parts, finished, was) {
    const now = this.speech.cur;
    if (was && now !== was) this.log('info', `speaker switched language: ${was} → ${now}`);
    if (!parts.length && finished) parts = [{ text: '', lang: now }]; // the end of a turn, with no words of its own
    parts.forEach((p, i) => this.#route(p.text, finished && i === parts.length - 1, p.lang || this.source));
  }

  #route(text, finished, spoken) {
    const switched = spoken && this.routed && spoken !== this.routed;
    if (spoken) this.detectedLang = this.routed = spoken;
    for (const t of this.transTargets) {
      const want = spoken && t === spoken ? 'pass' : 'mt';
      if (this.route[t] && this.route[t] !== want) this.#switchRoute(t, want);
      else if (switched && want === 'mt') this.mtQ?.[t]?.flush(); // each language is translated on its own
      this.route[t] = want;
      // Same language as the speaker → the caption is the transcription itself.
      if (want === 'pass') this.#deliver(t, text, finished);
    }
    if (this.mode !== 'live') this.#mtFeed(text, finished, spoken);
  }

  /** The speaker changed language: a caption track goes from passthrough to translation or back. */
  #switchRoute(t, want) {
    const track = this.tracks[t];
    const q = this.mtQ?.[t];
    if (want === 'mt') {
      track?.flush(); // commit the passthrough text as spoken
      return;
    }
    // mt → pass: the translation of the last sentence is still on its way. Park its caption so the
    // passthrough text starts a new one, and let the translation finish into the parked caption.
    if (q && !q.degraded()) {
      q.flush();
      if (q.pending()) {
        q.parked.push({ before: q.openId, caption: track?.detach(), at: track?.clock() });
        return;
      }
    }
    track?.flush();
  }

  // ---------- text translation (sentence by sentence, with provisional partials) ----------
  #mtFeed(text, finished, spoken) {
    // Transcription only (npm run local -- --no-llm), unless Apple translates (src/local/apple.js).
    if (config.engine === 'local' && config.localLlmOff && !this.#macVoice()) return;
    this.mtQ ??= {};
    // Bind translators to the tracks of the current talk: a translation that returns after a talk
    // rollover must land in the talk it belongs to, not in the next one.
    const tracks = this.tracks;
    for (const t of this.transTargets) {
      if (spoken && t === spoken) continue;
      if (this.mtQ[t]) { this.mtQ[t].feed(text, { finished, spoken }); continue; }
      const q = (this.mtQ[t] = new SentenceTranslator({
        from: this.source,
        to: t,
        vocabulary: this.#vocabulary(),
        onPartial: (out, id) => {
          if (q.parked.some((p) => id < p.before)) return; // the speaker switched to this language meanwhile
          this.#markLatency(t, out);
          tracks[t]?.replace(out, { lang: t, start: q.startAt });
        },
        // Overlay, projector, embeds and phones all connect as readers; connectors and exports only use finished sentences.
        wantPartial: () => [...this.readers.values()].some((chs) => chs.includes(t)),
        // Nobody is reading: the sentence still starts when its first provisional translation would have shown.
        onSkip: () => {
          const wait = q.stats.avgMs ?? 600; // no request timed yet: a usual one (docs/latency.md)
          this.#markLatency(t, q.buf, wait);
          q.startAt ??= tracks[t]?.clock() + wait;
        },
        onFinal: (out, id) => {
          this.#markLatency(t, out);
          const start = q.startAt;
          q.startAt = undefined;
          if (this.#macVoice() && this.audioLangs.includes(t)) {
            (this.voices[t] ??= appleVoice(t, (pcm) => this.emit('audio', t, pcm), (m) => this.log('warn', `voice ${t}: ${m}`))).say(out);
          }
          // Said before a switch to this language: it finishes the caption parked then, or gets its own, but never
          // replaces the speaker's words on screen now.
          q.parked = q.parked.filter((p) => id < p.before);
          const late = q.parked[0];
          if (late) {
            if (late.caption) tracks[t]?.finishDetached(late.caption, out, t);
            else tracks[t]?.addFinal({ id: `${t}-${Date.now().toString(36)}-late${id}`, text: out, start: Math.min(start ?? late.at, late.at), end: late.at, lang: t });
            late.caption = null;
            return;
          }
          tracks[t]?.replace(out, { final: true, lang: t, start });
        },
        onError: (m) => this.log('warn', `translate → ${t}: ${m}`),
        // The primary Live session already translates into this language: use it while text MT is throttled.
        canFallback: () => config.engine !== 'local' && !this.transcribeOnly && t === this.sessionTargets[0] && this.engines.get(t)?.state === 'live',
        onDegraded: (on) => {
          tracks[t]?.flush(); // don't mix a half MT sentence with Live output
          this.log(on ? 'warn' : 'info', on ? `${t}: text translation throttled → Live Translate captions` : `${t}: back to text translation`);
        },
      }));
      q.feed(text, { finished, spoken });
    }
  }

  #markLatency(target, text, ahead = 0) {
    if (this.onset?.tr.has(target) && text.trim()) {
      this.lat.tr[target] = EMA(this.lat.tr[target], Date.now() + ahead - this.onset.at);
      this.onset.tr.delete(target);
    }
  }

  #deliver(target, text, finished) {
    this.#markLatency(target, text);
    this.tracks[target]?.push(text, { finished, lang: target });
  }

  #onInterim({ text, lang }) {
    this.speechMsNoInput = 0;
    if (this.onset?.asr && text.trim()) {
      this.lat.asr = EMA(this.lat.asr, Date.now() - this.onset.at);
      this.onset.asr = false;
    }
    this.tracks.orig.interim(text, { lang: lang || this.source });
    // The speaker's own language gets the words as they come too, as smooth as the original, after those still held
    // back. A switch shows here first, in the new language's track, unless a translation is still being written there.
    const { cur, held } = this.speech;
    const room = this.#roomLangs();
    const said = lang || (this.source || (cur && !room.includes(cur)) ? null : this.speech.lean(text, room));
    const spoken = said || cur || this.source;
    if (!spoken || (this.route[spoken] === 'mt' && (this.mtQ?.[spoken]?.pending() || this.tracks[spoken]?.cur?.raw))) return;
    this.#markLatency(spoken, text);
    this.tracks[spoken]?.interim(`${held} ${text}`.trim(), { lang: spoken });
  }

  #onOutput(target, { text, finished }) {
    this.speechMsNoOutput[target] = 0;
    if (!this.transTargets.includes(target)) return;
    // text/hybrid: Live output only feeds 🎧 audio — unless text translation is throttled (automatic fallback).
    if (this.mode !== 'live' && !this.mtQ?.[target]?.degraded()) return;
    if (this.route[target] === 'pass') return; // passthrough handles same-language speech
    this.#deliver(target, text, finished);
  }

  // ---------- captions ----------
  /** @param {boolean} [keep]  same talk, new languages: what was already said stays on screens and in history */
  #buildTracks(keep = false) {
    this.#flushTracks(false);
    const old = keep ? this.tracks || {} : {};
    this.tracks = {};
    const talk = this.talk;
    // Cue times = when the words were spoken, not when the model returned them: subtract the measured delay.
    const lag = (ch) => Math.min(8000, (ch === 'orig' ? this.lat.asr : this.lat.tr[ch] ?? this.lat.asr) ?? 0);
    for (const ch of ['orig', ...this.transTargets]) {
      const clock = () => Math.max(0, Date.now() - talk.startedAt - lag(ch));
      const tr = new CaptionTrack({ channel: ch, glossary: this.glossary, clock });
      tr.on('caption', (seg) => {
        if (this.speaker) seg.spk = this.speaker; // who's speaking, for labels and exports (from the agenda)
        if (seg.final) this.store.append(this.id, talk.id, seg);
        if (talk !== this.talk) return; // late translation of the previous talk: stored there, not shown
        if (seg.final) { this.talkSegments++; this.#debug(`${ch === 'orig' ? `heard${seg.lang !== 'orig' ? ` (${seg.lang})` : ''}` : `→ ${ch}`}: ${seg.text}`); }
        this.lastCaptionAt = Date.now();
        this.emit('caption', seg);
      });
      if (old[ch]) tr.finals = old[ch].finals;
      this.tracks[ch] = tr;
    }
  }

  #flushTracks(translators = true) {
    if (translators) this.#settleSpeech(); // words still in doubt belong to what ends here
    const mt = this.mtQ || {};
    if (translators) for (const q of Object.values(mt)) q.flush();
    for (const [ch, t] of Object.entries(this.tracks || {})) {
      // Its final translation is on the way and will replace the provisional one (same caption id);
      // flushing now would store the provisional text as a second, duplicate final.
      if (mt[ch]?.pending() && !mt[ch].degraded()) continue;
      t.flush();
    }
  }

  /** Operator action from the dashboard: also tells the agenda not to rename this slot's talk. */
  newTalk(title = '', speaker = '') {
    if (this.brk) this.setBreak(false);
    this.musicOverride = false;
    this.#newTalk(title, true, speaker);
    this.talkSpoken = true; // an operator started it now: timestamps count from this moment (e.g. video subtitling)
    this.#markScheduleHandled();
  }

  /** Spend so far: the Live sessions plus every translator's text requests. */
  /**
   * A new slide from the room's computer (a JPEG, sent only when the picture changed). Phones get it at once, then
   * again with its text in their language once the model has read it.
   */
  addSlide(jpeg) {
    if (!slidesEnabled || this.destroyed) return null;
    const slide = this.slides.add(jpeg);
    if (!slide) return null;
    this.emit('slide', slide);
    readSlide(jpeg, this.transTargets).then(({ text, usd }) => {
      this.costUsd += usd;
      slide.text = text;
    }, (e) => this.log('warn', `slide: ${e.message}`)).finally(() => {
      slide.reading = false;
      if (this.slides.get(slide.id)) this.emit('slide', slide);
    });
    return slide;
  }

  totalCost() { return this.costUsd + this.mtUsdDone + Object.values(this.mtQ || {}).reduce((a, q) => a + (q.stats.usd || 0), 0); }
  #retireTranslators() { this.mtUsdDone += Object.values(this.mtQ || {}).reduce((a, q) => a + (q.stats.usd || 0), 0); this.mtQ = {}; }

  /**
   * Per-talk numbers for the event report (GET /api/report): peak audience, viewer-minutes and cost. Kept on the
   * talk itself, so store.openTalk saves them in its meta.json (every minute, and when the talk ends).
   */
  #countTalk(now) {
    const t = this.talk;
    if (!t) return;
    const dt = Math.min(5000, now - (t._at || now));
    t._at = now;
    t.peakViewers = Math.max(t.peakViewers || 0, this.viewers);
    t.viewerMs = (t.viewerMs || 0) + this.viewers * dt;
    t.costUsd = +Math.max(0, this.totalCost() - (t._costAt0 ?? this.totalCost())).toFixed(4);
    if (now - (t._savedAt || 0) > 60_000 && this.talkSegments > 0) { t._savedAt = now; this.store.openTalk(this.id, this.#talkMeta(), this.languages); }
  }
  /** The talk as saved: without the counters' internal bookkeeping. */
  #talkMeta() {
    const { _at, _costAt0, _savedAt, ...meta } = this.talk;
    return meta;
  }

  /** @param {any} [saved]  the talk to go on with (store.lastTalk) */
  #newTalk(title, announce, speaker = '', saved = null) {
    if (this.talk && this.talkSegments > 0) { this.#countTalk(Date.now()); this.store.openTalk(this.id, this.#talkMeta(), this.languages); } // final numbers of the talk that ends
    this.#flushTracks();
    this.talk = { id: new Date().toISOString().replace(/[:.]/g, '-'), title, speaker, startedAt: Date.now(), ...saved };
    this.speaker = speakersOf(speaker)[0] || ''; // the agenda's first speaker
    this.talkSegments = 0;
    this.talkSpoken = false;
    this.#buildTracks();
    this.slides?.clear(); // a new talk, new slides (the constructor's first talk comes before the deck)
    this.#retireTranslators(); // new translators bind to the new tracks; old ones finish into the old talk
    this.talk._costAt0 = this.totalCost() - (saved?.costUsd || 0); // after the translators reset: this talk's cost starts here
    this.route = {};
    this.speech = new SpokenLang(); // the next talk may be in another language
    this.routed = null;
    this.said = ''; // a new talk starts a new sentence
    this.heardNames = new Set(); // capitalized words heard mid-sentence: names to keep (src/captions.js continueText)
    this.heardWords = new Set(); // words heard in lowercase: only these lose a capital the AI put after a pause
    clearTimeout(this.pendingTimer);
    if (saved) {
      for (const seg of this.store.readTalk(this.id, this.talk.id)) {
        this.talkSegments++;
        this.tracks[seg.channel]?.finals.push(seg);
      }
      this.talkSpoken = this.talkSegments > 0;
      // The agenda already named it, or someone did during this slot: it isn't the slot's next talk.
      const { current } = this.schedule?.slot(this.id) || {};
      if (current && title && (title === current.title || this.talk.startedAt >= current.start)) this.#markScheduleHandled();
    }
    this.store.openTalk(this.id, this.#talkMeta(), this.languages);
    if (announce) {
      this.log('info', `new talk started ${title ? `"${title}"` : ''}`.trim());
      this.emit('talk');
      this.#refreshVocabulary();
    }
  }

  setTitle(title, speaker, { manual = true } = {}) {
    this.talk.title = title;
    if (speaker !== undefined && speaker !== this.talk.speaker) {
      this.talk.speaker = speaker;
      this.speaker = speakersOf(speaker)[0] || '';
    }
    this.store.openTalk(this.id, this.#talkMeta(), this.languages);
    this.emit('title'); // same talk, new name: viewers keep their captions
    this.#refreshVocabulary();
    if (manual) this.#markScheduleHandled();
  }

  /**
   * Glossary + room vocabulary + names from the agenda: the current and next talk's title and speakers.
   * The host introduces the next speaker before their slot, so their name is included too. Helps the
   * recognizer spell names and keeps the translator from translating them.
   */
  #vocabulary() {
    // Asked for at every few words heard: built again only when something in it changed.
    const from = [this.glossary.data, this.def.vocabulary, this.talk?.title, this.talk?.speaker, this.nextTalk?.title, this.nextTalk?.speaker];
    if (this.vocab && from.every((x, i) => x === this.vocab.from[i])) return this.vocab.terms;
    const terms = [];
    for (const t of [this.talk, this.nextTalk]) {
      if (!t) continue;
      if (t.title) terms.push(t.title.slice(0, 100));
      for (const n of String(t.speaker || '').split(/\s*(?:[,;&/]|\s+(?:y|and|e)\s+)\s*/)) if (n.length > 1 && n.length <= 60) terms.push(n);
    }
    this.vocab = { from, terms: this.glossary.vocabulary([...(this.def.vocabulary || []), ...terms]) };
    this.vocab.words = new Set(this.vocab.terms.flatMap((v) => v.toLowerCase().split(/[^\p{L}\p{N}'’&-]+/u)));
    return this.vocab.terms;
  }
  #refreshVocabulary() {
    const v = this.#vocabulary();
    for (const q of Object.values(this.mtQ || {})) q.vocabulary = v; // live sessions pick it up at their next (re)connect
  }

  // ---------- agenda (src/schedule.js) ----------
  #slotKey(e) { return e ? `${e.start}|${e.title}` : null; }
  #markScheduleHandled() { this.scheduleKey = this.#slotKey(this.schedule?.slot(this.id).current); this.dueTalk = null; }

  /**
   * Name talks from the agenda. The first words of a slot get its title; when a new slot starts while the
   * previous talk is still running, the room switches at the first short pause (agendaPauseSec), or at the latest
   * agendaForceMin minutes after the slot's start (0 = never force: the crew presses "New talk").
   */
  #applySchedule(now) {
    if (!this.schedule) return;
    const { current, next, nextTalk } = this.schedule.slot(this.id, now);
    this.nextTalk = nextTalk ? { title: nextTalk.title, speaker: nextTalk.speaker, start: nextTalk.start } : null;
    const key = this.#slotKey(current);
    // A break in the agenda (coffee, lunch…): pause captions and show it, once the room is quiet (a talk running
    // over is never cut). It ends when the next talk's slot starts, or when someone speaks for a while.
    if (current?.break) {
      this.dueTalk = null;
      if (key !== this.scheduleKey && !this.brk && (this.gated || !this.engines.size || this.talkSegments === 0)) {
        this.scheduleKey = key;
        this.setBreak(true, { by: 'agenda', title: current.title, until: next?.start || null });
      }
      return;
    }
    if (this.brk?.by === 'agenda') this.setBreak(false, { by: 'agenda' });
    // The agenda says a new talk has started but the room hasn't switched yet (the speaker is running over):
    // the dashboard shows it and offers to start it with one click.
    this.dueTalk = current && key !== this.scheduleKey && this.talkSegments > 0 && this.talk.title ? { title: current.title, speaker: current.speaker, start: current.start } : null;
    if (!current || key === this.scheduleKey) return;
    if (this.talkSegments === 0 || !this.talk.title) {
      // Nothing said yet, or an unnamed talk in progress: just name it.
      this.setTitle(current.title, current.speaker, { manual: false });
      this.scheduleKey = key;
      this.log('info', `agenda: talk is "${current.title}"`);
    } else {
      // The previous talk is still on when the next one's slot starts. Speakers and hosts often hand over with no
      // silence at all, so we don't wait for the room to go quiet: we switch at the first short pause, and when the
      // pauses never come (a host talking straight through), at the agenda's deadline anyway.
      const late = now - current.start;
      const quiet = this.gated || !this.engines.size ? Infinity : now - this.lastSpeechAt;
      const forceMs = config.agendaForceMin > 0 ? config.agendaForceMin * 60_000 : Infinity;
      let why = null;
      if (quiet >= config.agendaPauseSec * 1000 && (late < 45 * 60_000 || late >= forceMs)) why = 'at a pause';
      else if (late >= forceMs && (quiet >= 700 || late >= forceMs + 30_000)) why = `${config.agendaForceMin} min after its start time`;
      if (!why) return;
      this.#newTalk(current.title, true, current.speaker);
      this.scheduleKey = key;
      this.dueTalk = null;
      this.log('info', `agenda: new talk "${current.title}" (${why})`);
    }
  }

  /**
   * A person fixes a caption of the talk in progress (a misheard name, a wrong number): every screen and phone
   * replaces it in place (same id), and the transcript keeps the corrected text.
   */
  correct(channel, id, text) {
    const tr = this.tracks[channel];
    const i = tr ? tr.finals.findIndex((x) => x.id === id) : -1;
    if (i < 0) return null;
    const seg = { ...tr.finals[i], text, edited: true };
    tr.finals[i] = seg;
    this.store.append(this.id, this.talk.id, seg);
    this.log('info', `caption corrected (${channel}): "${text.slice(0, 60)}"`);
    this.emit('caption', seg);
    return seg;
  }

  history(channel, n = 30) {
    return this.tracks[channel]?.history(n) || [];
  }

  partial(channel) {
    const c = this.tracks[channel]?.cur;
    return c ? { id: c.id, channel, text: this.glossary.apply(c.raw.trim(), channel, c.lang || channel), final: false } : null;
  }

  // ---------- health ----------
  #housekeeping() {
    const now = Date.now();
    this.#failover(now);
    // Every 15 s, or every second while a talk is due: a short pause between speakers is enough to switch.
    if (this.ticks++ % 15 === 0 || this.dueTalk) this.#applySchedule(now);
    this.#countTalk(now);
    // Cost: every open Gemini session is billed for streamed audio (input + generated output); simulated captions are free.
    if (this.engines.size && !this.gated && config.engine === 'gemini') {
      const usd = [...this.engines.values()].reduce((a, e) => a + livePrice(e.model).min / 60, 0); // the model in use, after a fallback too
      this.costUsd += usd;
      spend(usd);
    }
    if (this.engines.size && config.engine === 'gemini' && overBudget()) this.#stopEngines('the weekly AI budget is used up');
    if (this.engines.size && config.aiOff) this.#stopEngines('captions turned off');

    if (config.logDebug && this.ticks % 30 === 0 && (this.ingest || this.engines.size)) {
      const ago = (t) => (t ? `${Math.round((now - t) / 1000)} s ago` : 'never');
      const engines = [...this.engines].map(([t, e]) => `${t} ${e.state}, ${Math.round(e.stats.audioMs / 1000)} s of audio sent, last words ${ago(e.stats.lastInputAt || e.stats.lastOutputAt)}, ${e.stats.reconnects} reconnects, ${e.stats.errors} errors${e.stats.lastError ? ` (last: ${e.stats.lastError})` : ''}`);
      const sending = this.brk ? 'paused (break)' : this.music ? 'paused (music)' : this.gated ? 'paused (quiet)' : 'sending';
      this.#debug(`level ${dbfs(this.level)}, sound ${this.voice.state} · ${heard(this.voice.last)}; audio to the AI: ${sending}`
        + `${this.lat.asr != null ? `, words ${(this.lat.asr / 1000).toFixed(1)} s behind` : ''}; ${engines.join('; ') || 'no AI sessions open'}`);
    }

    // Stall watchdog: people are talking but a session produced nothing for a while → reconnect it.
    const primary = this.engines.get(this.sessionTargets[0]);
    if (primary?.state === 'live' && this.speechMsNoInput > 20000) {
      this.log('warn', 'no transcription for 20s of speech → restarting session');
      this.speechMsNoInput = 0;
      primary.restart('stall');
    }
    for (const [t, e] of this.engines) {
      if (this.mode !== 'live' || !this.transTargets.includes(t) || this.route[t] === 'pass') continue;
      if (e.state === 'live' && (this.speechMsNoOutput[t] || 0) > 30000) {
        this.log('warn', `no ${t} translation for 30s of speech → restarting session`);
        this.speechMsNoOutput[t] = 0;
        e.restart('stall');
      }
    }

    // Close sessions entirely after a long idle (break between talks / end of day): zero cost, zero operator.
    if (this.engines.size && now - Math.max(this.lastSpeechAt, this.ingest?.since || 0) > config.idleCloseSec * 1000) {
      this.#stopEngines(`idle ${config.idleCloseSec}s`);
      this.idleClosed = true;
    }

    // The room's "pause for music" was just turned off: let the music be captioned now.
    if (this.music && this.def.musicGuard === false) { this.music = false; this.emit('pause'); }

    // Someone has been speaking during an agenda break (the host, a talk starting early): captions come back.
    // A break the crew or the vision mixer set stays, but the dashboard asks.
    if (this.brk?.by === 'agenda' && this.voiceInBreakMs > 8000) {
      this.log('info', 'people speaking during the break → captions resume');
      this.setBreak(false, { by: 'agenda' });
    }

    // Alerts for the production team.
    const alerts = new Set();
    if (this.brk && this.voiceInBreakMs > 20000) alerts.add('voice-in-break');
    if (this.active === 'backup' && this.sources.backup) alerts.add('on-backup');
    if (!this.ingest) alerts.add('no-ingest');
    else if (now - this.lastAudioAt > 3000) alerts.add('no-audio');
    else if (this.lowLevelSince && now - this.lowLevelSince > 60000) alerts.add('muted?');
    for (const e of this.engines.values()) {
      if (e.state === 'reconnecting' || ((e.state === 'connecting' || e.state === 'resuming') && now - (e.stateSince || now) > 10000)) alerts.add('reconnecting');
      // Gemini refuses the key's requests (a free key's daily limit): the dashboard offers this computer instead.
      if (e.state !== 'live' && /429|quota|RESOURCE_EXHAUSTED/i.test(e.stats?.lastError || '')) alerts.add('ai-quota');
    }
    if (config.engine === 'gemini' && overBudget()) alerts.add('budget');
    if (this.lat.asr > 6000) alerts.add('high-latency');
    if (this.store.saveError) alerts.add('not-saving');
    if (Object.values(this.mtQ || {}).some((q) => q.degraded() || q.stats.quotaErrors > (q._qe ?? 0))) alerts.add('mt-throttled');
    for (const q of Object.values(this.mtQ || {})) q._qe = q.stats.quotaErrors;
    // The AI answers with errors other than its quota (a wrong key or model, a broken local server): words or
    // translations are being lost while the room still looks live.
    if ([...this.engines.values(), ...Object.values(this.mtQ || {})].some((x) => now - (x.stats?.failedAt || 0) < 30000)) alerts.add('ai-errors');
    this.alerts = alerts;
  }

  log(level, msg) {
    const entry = { t: Date.now(), stage: this.id, level, msg };
    // The server's own log (docker logs, the terminal) tells what happens too, not only the dashboard's; the personal
    // room's everyday lines stay out of it (its talk titles and corrected captions are someone's own).
    if (level === 'warn' || level === 'error') console.log(`[${this.id}] ${level}: ${msg}`);
    else if (level === 'info' && this.id !== 'me') console.log(`[${this.id}] ${msg}`);
    else if (level === 'debug' && config.logDebug && this.id !== 'me') console.log(`[${this.id}] debug: ${msg}`);
    if (level !== 'debug') {
      this.logs.push(entry);
      if (this.logs.length > 100) this.logs.shift();
    }
    this.emit('log', entry);
  }

  /** LOG_LEVEL=debug only: what the room hears and sends, and what the AI answers, line by line. */
  #debug(msg) { if (config.logDebug) this.log('debug', msg); }

  status() {
    return {
      id: this.id,
      name: this.def.name,
      source: this.source || 'auto',
      spoken: this.spoken,
      detectedLang: this.detectedLang || null,
      targets: this.def.targets,
      languages: this.languages,
      mode: this.mode,
      translationDef: this.def.translation || '',
      audioLangs: this.audioLangs,
      mt: Object.fromEntries(Object.entries(this.mtQ || {}).map(([k, q]) => [k, q.stats])),
      pull: this.def.pull || '',
      vocabulary: this.def.vocabulary || [],
      loop: !!this.def.loop,
      musicGuard: this.def.musicGuard !== false,
      roomSound: !!this.def.roomSound,
      color: this.def.color || '',
      tag: this.def.tag || '',
      roomSoundMax: this.soundMax(),
      roomSoundListeners: this.soundListeners.size,
      talk: this.talk,
      nextTalk: this.nextTalk || null,
      dueTalk: this.dueTalk || null,
      speaker: this.speaker || '',
      ingest: this.ingest ? { kind: this.ingest.kind, label: this.ingest.label, since: this.ingest.since, role: this.ingest.role } : null,
      backup: this.sources.backup ? { kind: this.sources.backup.kind, label: this.sources.backup.label, since: this.sources.backup.since, active: this.active === 'backup', level: this.sources.backup.level } : null,
      level: this.level,
      peak: this.peak,
      gated: this.gated,
      brk: this.brk,
      music: this.music,
      musicOverride: this.musicOverride,
      sound: this.voice.state, // what the room sounds like: voice, music, quiet
      lastSpeechAt: this.lastSpeechAt,
      lastCaptionAt: this.lastCaptionAt || 0,
      latency: { asr: round(this.lat.asr), tr: Object.fromEntries(Object.entries(this.lat.tr).map(([k, v]) => [k, round(v)])) },
      engines: [...this.engines.values()].map((e) => e.status()),
      viewers: this.viewers,
      audioMinIn: +(this.audioMsIn / 60000).toFixed(1),
      costUsd: +this.totalCost().toFixed(3),
      costLiveUsd: +this.costUsd.toFixed(3),
      alerts: [...this.alerts],
      preview: Object.fromEntries(Object.keys(this.tracks).map((ch) => [ch, (this.partial(ch) || this.history(ch, 1)[0] || {}).text || ''])),
      // What's being said, for the dashboard's card: the last two sentences and the one in progress.
      said: [...this.history('orig', 2), this.partial('orig')].filter(Boolean).map((x) => x.text).join(' ').slice(-400),
    };
  }

  /** @param {string} [why]  told to the sources: 'room removed', or 'server restarting' when the server stops */
  destroy(why = 'room removed') {
    this.destroyed = true;
    clearTimeout(this.pendingTimer);
    this.emit('removed', why);
    clearInterval(this.tick);
    this.#stopEngines('removed');
    for (const src of Object.values(this.sources)) src?.detach?.(why);
  }
}

const round = (v) => (v == null ? null : Math.round(v));
