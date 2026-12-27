// Which language a sentence is in, from its text alone. Transcribe Live never says (docs/latency.md), and without
// it an "auto" room can't tell that the speaker uses one of its caption languages: that track would be machine
// translated into its own language (later, choppier, reworded) instead of showing the words as spoken.
// Latin-script languages by their most frequent short words, the others by their script. null when unsure.
// shortcut: Latin-script languages missing from WORDS are never detected (their rooms translate as before); add
// a line of words to cover one.
const WORDS = Object.fromEntries(Object.entries({
  en: 'the and is are was were you that this with for have has not what they we be will can my your there about just from our i it to of had he she his her let how who why when',
  es: 'el los las y es son está están muy hay pero porque cuando yo ustedes también más esto eso qué cómo hoy sus del al para por como todos una con gracias entonces ahora así nuestro nuestra hace años tiene puede mucho muchas muchos',
  pt: 'o os não um uma é são está estão com para por como muito também isso esse essa eu nós vocês você dos das ao pelo pela todos obrigado agora então nosso nossa anos pode tem aqui foi',
  fr: 'le les des et est une un pour pas avec vous nous je sur dans qui ce mais au du sont très aussi cette il elle merci avons notre ans maintenant alors oui comme',
  it: 'il gli di che è non un una per con sono ma anche come più questo questa della nel alla io noi siamo molto grazie ora anni nostro nostra oggi abbiamo questi perché',
  de: 'der die das und ist nicht ein eine ich wir sie mit auf für den dem zu auch sich wie aber noch wird sind haben danke heute jetzt unser unsere jahre also war hat kann einen',
  ca: 'els les i és amb per però també molt aquest aquesta això jo nosaltres som dels més perquè quan gràcies',
  nl: 'het een van niet ik we dat op met voor zijn maar ook wij hebben dit er je naar wat bedankt',
}).map(([lang, w]) => [lang, new Set(w.split(' '))]));

/** @type {[RegExp, string[]][]} */
const SCRIPTS = [ // kana before Han: Japanese mixes both
  [/[぀-ヿ]/, ['ja']], [/[가-힯]/, ['ko']], [/[一-鿿]/, ['zh', 'ja']],
  [/[Ѐ-ӿ]/, ['ru', 'uk', 'bg', 'sr', 'mk', 'be', 'kk']], [/[؀-ۿ]/, ['ar', 'fa', 'ur']],
  [/[֐-׿]/, ['he', 'yi']], [/[Ͱ-Ͽ]/, ['el']], [/[ऀ-ॿ]/, ['hi', 'mr', 'ne']], [/[฀-๿]/, ['th']],
];

/**
 * @param {string} text  a sentence (or more)
 * @param {string[]} langs  the room's caption languages: decide between scripts' languages (Russian or Ukrainian?)
 * @returns {string | null}
 */
export function guessLang(text, langs) {
  for (const [re, group] of SCRIPTS) {
    if (!re.test(text)) continue;
    const ours = group.filter((l) => langs.includes(l));
    return ours.length === 1 ? ours[0] : ours.length ? null : group[0]; // none of ours: still not one of the room's
  }
  const tokens = text.toLowerCase().match(/\p{L}+/gu) || [];
  const [best, next] = Object.entries(WORDS).map(([lang, set]) => ({ lang, n: tokens.filter((t) => set.has(t)).length })).sort((a, b) => b.n - a.n);
  return best.n >= 2 && best.n >= 2 * next.n ? best.lang : null;
}

// Between two languages only (two helpers listening, src/engines/apple.js), more words count: short ones several
// Latin languages share, and letters only one of the two writes. Too loose for guessLang's open question.
const MORE = {
  en: 'a an in on at by as or if so do does did me us him them our out up all one some any no yes very really here now then than but because been being would could should did didn see know think thank thanks well okay hello hi good great right sure exactly course maybe want need going get got make more most many much some every each other another only even still well first last next new people time years day today question questions one two three four five six seven eight nine ten hundred thousand where which after before between into over through again always never something anything nothing everyone tell say said work works start started too also mine yours his',
  es: 'con me te se lo la le de en que a un mi tu su sin o ni ya muy esta este estos estas aquí allí llamo quiero vamos señoras señores bienvenidos bueno buenos buenas claro exacto verdad nos les fue ser era eran estaba estamos estás soy somos eres hay había han has he hemos haber ha hacer hace hizo ver decir dice dijo ir va van voy desde hasta entre sobre donde dónde quién cuál cuánto cuántos cuántas cada otro otra otros otras algo alguien alguna alguno nada nadie nunca siempre después antes mejor mismo misma ese esa esos esas eso nosotros ellos ellas ella él usted pero solo sólo tan tanto toda todo unos unas tenemos tienen tengo podemos pueden puedo quiere queremos creo sé gente día días año parte primera primero pregunta preguntas dos tres cuatro cinco seis siete ocho nueve diez cien mil hola sí si le nuestros nuestras contanos cuando casi aunque mientras',
  pt: 'me te se lo a de em que um meu seu sem ou já muito esta este aqui chamo quero vamos bem-vindos bom boa claro exato verdade nos ser era eram estava estamos estou sou somos és há havia foram fazer faz fez ver dizer diz disse ir vai vão vou desde até entre sobre onde quem qual quanto quantos quantas cada outro outra outros outras algo alguém alguma algum nada ninguém nunca sempre depois antes melhor mesmo mesma esses essas aquele aquela eles elas ela ele só tão tanto toda todo todas uns umas temos têm tenho podemos podem posso quer queremos acho sei gente dia dias ano parte primeira primeiro pergunta perguntas dois três quatro cinco seis sete oito nove dez cem mil olá oi sim se lhe nossos nossas quando quase embora enquanto na no nas nos num numa pra né aí bem obrigada mais mas porque pois ainda então',
  fr: 'je me te se de en que un mon ton son sans ou très cette ici appelle veux allons bienvenue bon a y on si tout tous toute toutes par ces votre vos notre nos leur leurs elles ils tu lui été être avoir fait faire dire peut peux pouvez voulez veut quand où quoi quel quelle comment autre autres même encore toujours jamais rien après avant entre chez deux trois quatre cinq dix cent mille bien oui non voilà donc ça cela là',
  it: 'mi ti si lo la le di in che un mio tuo suo senza o già molto qui chiamo voglio andiamo benvenuti buono a e o i se tutti tutto tutta tutte cosa quello quella quelli nostri nostre vostro vostra loro lui lei voi essere stato stata fare fatto dire detto può posso possiamo potete vuole quando dove chi quanto altro altri altra altre stesso ancora sempre mai niente dopo prima tra fra due tre quattro cinque dieci cento mille bene sì no ci vi ne dei degli delle dalla dal dai sul sulla nella nei c quindi allora però',
  de: 'ich mich mir du er es in im an am um von vom bei aus nach sehr hier heiße will gehen willkommen gut was wenn alle alles dass oder mein meine dein uns euch ihr ihnen ihre diese dieser dieses mehr viel viele immer nie nichts etwas wer wo warum können kann muss müssen möchte machen gemacht sagen ja nein doch nur schon hat hatte waren wurde werden zwei drei vier fünf zehn hundert tausend einer einem eines im zum zur bei über unter durch dann denn',
};
const LETTERS = { es: /[ñáéíóú¿¡]/, pt: /[ãõçâêô]/, fr: /[èêëçàùœ]/, it: /[àèìòù]/, de: /[äöüß]/, ca: /[àèòç·]/ };
const MORE_SETS = Object.fromEntries(Object.entries(MORE).map(([l, w]) => [l, new Set(w.split(' '))]));

/**
 * Which of two languages a sentence leans to, or null when it doesn't clearly: the room's two candidates, when a
 * garbled sentence from the wrong model has to be told apart from the right one.
 * @returns {string | null}
 */
export function leans(text, a, b) {
  const [sa, sb] = langScores(text, a, b);
  return sa >= 2 && sa > 2 * sb ? a : sb >= 2 && sb > 2 * sa ? b : null;
}

/** How many of a sentence's words point to each of two languages: [a's, b's]. */
export function langScores(text, a, b) {
  const tokens = String(text).toLowerCase().match(/[\p{L}¿¡]+/gu) || [];
  const score = (l) => tokens.filter((t) => WORDS[l]?.has(t) || MORE_SETS[l]?.has(t) || LETTERS[l]?.test(t)).length;
  return [score(a), score(b)];
}

// ---------- following the speaker, word by word ----------
// English by its contractions too, and Portuguese shares Spanish's accents: they say nothing between the two.
const MARKS = { ...LETTERS, en: /\p{L}n?['’](?:s|t|re|ve|ll|m|d)$/u, pt: /[ãõçâêôáéíóú]/ };
const LATIN = Object.keys(WORDS);
const NONE_OF_THEM = /[ąćęłńśźżğışőűěščřžțșđ]/; // Polish, Turkish, Czech…: written by no language in the lists

/** Every language a word points to: [] when it says nothing (a name, a number, a word no list has). */
function pointsTo(word, langs) {
  for (const [re, group] of SCRIPTS) {
    if (!re.test(word)) continue;
    const ours = group.filter((l) => langs.includes(l));
    return ours.length ? (ours.length === 1 ? ours : []) : [group[0]];
  }
  const w = word.replace(/^[^\p{L}¿¡]+|[^\p{L}]+$/gu, ''), low = w.toLowerCase();
  if (NONE_OF_THEM.test(low)) return ['other'];
  const parts = [low, ...low.split(/[^\p{L}]+/u)];
  const listed = LATIN.filter((l) => parts.some((t) => (WORDS[l].has(t) || MORE_SETS[l]?.has(t)) && !(l === 'en' && w === 'i'))); // "i" alone in lowercase is Catalan or Polish
  return listed.length ? listed : [...new Set([...langs, 'pt'])].filter((l) => (langs.includes(l) ? MARKS[l] : /[ãõ]/)?.test(low)); // the accents of a language that isn't the room's say too little (Turkish has German's)
}

const NEW_SENTENCE = 2; // words that tell a switch where a sentence or a turn starts
const MID_SENTENCE = 4; // …and in the middle of one, where a title or a quote is likelier than a new speaker
const NOT_OURS = 5; // …and for a language that isn't one of the room's
const REPORTED = 15; // characters, when the engine itself names the language
const MAX_HELD = 80; // characters: past this, words in doubt show in the current language
const MAX_SHARED = 40; // …and words that say nothing either way

/**
 * The language being spoken, from words that arrive in pieces of any size. Evidence adds up across pieces: a word only
 * the other language has counts for it, one only the current language has counts against it, and any other changes
 * nothing. The words in doubt are held back, so a switch starts where the other language did.
 */
export class SpokenLang {
  constructor() {
    /** @type {string | null} */
    this.cur = null;
    this.held = '';
    this.fresh = true; // the evidence starts with a sentence (or a turn)
    this.start = true; // no word of this sentence has told yet
    /** @type {Record<string, number>} */
    this.score = {};
    this.unknown = 0; // held words no list has: too many, and it's a language we can't tell (Polish has "to" and "do" too)
  }

  /**
   * @param {string} text
   * @param {{ lang?: string | null, finished?: boolean, langs: string[], open?: boolean }} o  the language the engine
   *   names, if it does; the room's languages ([] = don't read the words); open: others can be spoken too
   * @returns {{ text: string, lang: string | null }[]}  what can be shown now, each piece in its language
   */
  feed(text, { lang = null, finished = false, langs, open = false }) {
    const out = [];
    if (lang && mixed(text, lang, langs)) lang = null; // one name for two people's sentences: read the words
    if (lang) {
      if (!this.cur || lang === this.cur) { this.#release(out); this.cur = lang; this.score = {}; this.#add(out, text); } else {
        if (!this.score[lang]) { this.#release(out); this.score = {}; }
        this.held += text;
        this.score[lang] = (this.score[lang] || 0) + text.trim().length / REPORTED * NEW_SENTENCE;
        this.fresh = true;
        if (this.score[lang] >= NEW_SENTENCE) this.#switch(out, lang);
      }
      this.start = ENDS.test(text);
    } else if (!langs.length) {
      if (this.held) this.held += text; else this.#add(out, text);
    } else for (const w of text.match(/\s*\S+\s*$|\s*\S+/g) || (text ? [text] : [])) this.#word(out, w, langs, open);
    if (finished && lang) { this.#release(out); this.start = true; } // a short foreign word ends the turn: no switch
    else if (finished) this.settle(langs, out);
    return out;
  }

  #word(out, w, langs, open) {
    const to = pointsTo(w.trim(), langs), ours = to.filter((l) => langs.includes(l));
    const was = this.#best(langs);
    for (const l of new Set([...langs, ...Object.keys(this.score), ...(open && !ours.length ? to : [])])) {
      if (l === this.cur || l === 'other') continue;
      const mine = langs.includes(l) ? to.includes(l) : to.includes(l) && !ours.length;
      const against = to[0] === 'other' || (this.cur ? to.includes(this.cur) : ours.length > 0 && !langs.includes(l));
      if (mine && !against) this.score[l] = (this.score[l] || 0) + 1;
      else if (against && !to.includes(l)) this.score[l] = Math.max(0, (this.score[l] || 0) - 1);
    }
    const best = this.#best(langs);
    if (!was.n && best.n) this.fresh = this.start;
    if (to.includes(this.cur) && ours.length < 2) this.start = false;
    if (to[0] === 'other' || (!to.length && /\p{L}/u.test(w))) this.unknown++;
    this.held += w;
    const need = !langs.includes(best.lang) ? NOT_OURS : this.fresh ? NEW_SENTENCE : MID_SENTENCE;
    if (best.n >= need && best.n - best.next >= (this.cur ? 1 : 2) && best.n * 3 >= this.unknown) this.#switch(out, best.lang);
    else if (best.n ? this.held.length > MAX_HELD : !this.start || was.n || this.held.length > MAX_SHARED) { this.#release(out); this.score = {}; }
    if (ENDS.test(w)) this.#endSentence(out, langs);
  }

  #best(langs) {
    const [a, b] = Object.entries(this.score).filter(([l]) => l !== this.cur).sort((x, y) => y[1] - x[1] || +langs.includes(y[0]) - +langs.includes(x[0]));
    return { lang: a?.[0], n: a?.[1] || 0, next: b?.[1] || 0 };
  }

  /** A short answer ("Yes.") is in its own language when most of its words say so; a longer sentence, when none says otherwise. */
  #endSentence(out, langs) {
    const best = this.#best(langs), words = this.held.trim().split(/\s+/).length;
    if (this.held.trim() && best.n > best.next && best.n * 4 >= this.unknown && (!this.cur || (this.fresh && (best.n > words / 2 || words >= 5))) && (!langs.length || langs.includes(best.lang))) this.#switch(out, best.lang);
    this.start = true;
  }

  /** The speaker paused, or the turn ended: nothing stays held back. */
  settle(langs = [], out = []) {
    this.#endSentence(out, langs);
    this.#release(out);
    return out;
  }

  #switch(out, lang) {
    this.cur = lang;
    this.score = {};
    this.start = false;
    this.#release(out);
  }

  #release(out) {
    if (this.held) this.#add(out, this.held);
    this.held = '';
    this.unknown = 0;
  }

  #add(out, text) {
    const last = out.at(-1);
    if (last && last.lang === this.cur) last.text += text; else out.push({ text, lang: this.cur });
  }

  /** Whose words these provisional ones are (with those held back): a room's language, or null when they don't tell. */
  lean(text, langs) {
    const words = `${this.held} ${text}`.split(/\s+/).filter(Boolean), n = {};
    for (const w of words) for (const l of pointsTo(w, langs)) n[l] = (n[l] || 0) + 1;
    const [a, b] = langs.map((l) => ({ l, n: n[l] || 0 })).sort((x, y) => y.n - x.n);
    const lead = (a?.n || 0) - (b?.n || 0);
    return lead >= 2 || (lead > 0 && lead > words.length / 2) ? a.l : null;
  }
}
/** Several sentences under one language (Transcribe Live 1, when people talk over each other), and one is plainly in
 * another of the room's. A single sentence is left to the engine: it heard the voice. */
function mixed(text, lang, langs) {
  const sentences = text.trim().split(/(?<=[.?!…])\s+/);
  return sentences.length > 1 && langs.includes(lang) && sentences.some((s) => langs.some((l) => {
    if (l === lang) return false;
    const [theirs, named] = langScores(s, l, lang);
    return theirs > 2 * named && (theirs >= 2 || theirs > s.split(/\s+/).length / 2);
  }));
}
const ENDS = /[.?!…。？！।؟]["'”’»)\]]*\s*$/;
