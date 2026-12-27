// Change history: every change to the event's setup (rooms, agenda, glossary, event name, AI mode) is recorded
// with what it replaced, so the dashboard can undo any of them and bring deleted rooms back from the trash.
// One JSON object per line in data/history.jsonl; an undo is itself a new line that points at the change it
// reverted (`undoes`), so the file is only ever appended to.
import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {{ id: number, at: number, kind: string, target?: string, summary: string, before?: any, after?: any, undoes?: number, undone?: boolean, by?: string }} Change
 */

const BIG = new Set(['agenda.set', 'glossary.set']);

export class History {
  /**
   * @param {string} file
   * @param {{ max?: number }} [o]  how many changes to keep in memory (and to serve)
   */
  constructor(file, { max = 2000 } = {}) {
    this.file = file;
    this.max = max;
    /** @type {Change[]} */
    this.list = [];
    this.undone = new Set();
    /** @type {Map<number, [number, number]>} where the big snapshots are in the file: change id → [position, length] */
    this.big = new Map();
    let buf = Buffer.alloc(0);
    try { buf = fs.readFileSync(file); } catch { /* no history yet */ }
    for (let pos = 0, end; pos < buf.length; pos = end + 1) {
      end = buf.indexOf(10, pos);
      if (end < 0) end = buf.length;
      try { this.#add(JSON.parse(buf.toString('utf8', pos, end)), pos, end - pos); } catch { /* skip a damaged line */ }
    }
    this.torn = buf.length > 0 && buf.at(-1) !== 10; // the server died halfway through a line
    this.seq = this.list.reduce((m, c) => Math.max(m, c.id), 0);
  }

  /** Whole agendas and glossaries stay in the file (`pos`, `len`), and only their size in memory. */
  #add(c, pos, len) {
    if (BIG.has(c.kind)) {
      this.big.set(c.id, [pos, len]);
      c = { ...c, before: summarize(c.before), after: summarize(c.after) };
    }
    this.list.push(c);
    if (c.undoes) this.undone.add(c.undoes);
    if (this.list.length > this.max) this.big.delete(this.list.shift().id);
  }

  /**
   * Record a change. `before` is what an undo puts back.
   * @param {{ kind: string, target?: string, summary: string, before?: any, after?: any, undoes?: number, by?: string }} c
   * @returns {Change}
   */
  record(c) {
    const entry = { id: ++this.seq, at: Date.now(), ...c };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const line = Buffer.from(JSON.stringify(entry)), lead = this.torn ? '\n' : '';
    this.torn = true; // until this line is whole
    const pos = (fs.statSync(this.file, { throwIfNoEntry: false })?.size || 0) + lead.length;
    fs.appendFileSync(this.file, Buffer.concat([Buffer.from(lead), line, Buffer.from('\n')]));
    this.torn = false;
    this.#add(entry, pos, line.length);
    return entry;
  }

  /** A change with all it replaced. @param {number} id */
  get(id) {
    const at = this.big.get(id);
    if (!at) return this.list.find((c) => c.id === id) || null;
    try {
      const fd = fs.openSync(this.file, 'r');
      try {
        const buf = Buffer.alloc(at[1]);
        fs.readSync(fd, buf, 0, at[1], at[0]);
        const c = JSON.parse(buf.toString('utf8'));
        return c.id === id ? c : null;
      } finally { fs.closeSync(fd); }
    } catch { return null; } // the file was changed by hand: nothing to undo with
  }

  /**
   * Newest first, with `undone` filled in. Large snapshots are left out: get() has them.
   * @param {{ limit?: number }} [o]
   */
  recent({ limit = 200 } = {}) {
    return this.list.slice(-limit).reverse().map((c) => ({ ...c, undone: this.undone.has(c.id) }));
  }

  /**
   * Rooms deleted and not restored since (the trash), newest first.
   * @param {(id: string) => boolean} exists  is a room with this id there now?
   */
  trash(exists) {
    const seen = new Set();
    const out = [];
    for (const c of [...this.list].reverse()) {
      if (c.kind !== 'room.delete' || this.undone.has(c.id) || seen.has(c.target) || exists(c.target)) continue;
      seen.add(c.target);
      out.push({ id: c.id, at: c.at, room: c.before });
    }
    return out;
  }
}

/** Short description of a big snapshot for the list view (the full one is only needed to undo). */
function summarize(v) {
  if (Array.isArray(v)) return { count: v.length };
  if (v && typeof v === 'object' && Array.isArray(v.vocabulary)) return { terms: v.vocabulary.length, corrections: (v.replacements || []).length };
  return v;
}
