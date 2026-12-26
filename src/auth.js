// The page's passcode, and who is signed in.
// The passcode itself is never stored: only a salted scrypt hash, in passcode.json in the data folder.
// Sessions live in memory, so everyone signs in again after a restart.
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const MIN_PASSCODE = 6;
export const MAX_PASSCODE = 200;
const FILE = 'passcode.json';
const COST = { N: 16384, r: 8, p: 1 };

const norm = (p) => String(p).normalize('NFKC');
const letters = new Intl.Segmenter('en'); // splits text into what a person sees as one character: an emoji is one, however many pieces it is stored as

/** Says what is wrong with a passcode, or null when it will do. */
export function passcodeProblem(passcode) {
  const p = typeof passcode === 'string' ? norm(passcode) : '';
  if (p.length > MAX_PASSCODE) return 'That is too long.';
  const chars = Array.from(letters.segment(p), (c) => c.segment);
  if (chars.length < MIN_PASSCODE) return `Use at least ${MIN_PASSCODE} characters.`;
  if (new Set(chars).size === 1) return 'Use more than one repeated character.';
  return null;
}

export function hashPasscode(passcode, salt = randomBytes(16)) {
  const hash = scryptSync(norm(passcode), salt, 32, COST);
  return { v: 1, ...COST, salt: salt.toString('base64'), hash: hash.toString('base64') };
}

export function checkPasscode(passcode, rec) {
  if (!rec || rec.v !== 1 || typeof passcode !== 'string' || !passcode || passcode.length > MAX_PASSCODE * 4) return false;
  try {
    const want = Buffer.from(rec.hash, 'base64');
    const got = scryptSync(norm(passcode), Buffer.from(rec.salt, 'base64'), want.length, { N: rec.N, r: rec.r, p: rec.p });
    return want.length === got.length && timingSafeEqual(want, got);
  } catch { return false; }
}

export function loadPasscode(home) {
  const f = join(home, FILE);
  if (!existsSync(f)) return null;
  try { const rec = JSON.parse(readFileSync(f, 'utf8')); return rec && rec.v === 1 && rec.hash && rec.salt ? rec : null; } catch { return null; }
}
export function savePasscode(home, passcode) {
  const problem = passcodeProblem(passcode);
  if (problem) throw new Error(problem);
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, FILE), JSON.stringify(hashPasscode(passcode)), { mode: 0o600 });
}
export function removePasscode(home) { rmSync(join(home, FILE), { force: true }); }

/** Signed-in browsers. Only a hash of each session's secret is kept. */
export class Sessions {
  constructor({ ttlMs = 30 * 86400e3, max = 40, now = Date.now } = {}) { Object.assign(this, { ttlMs, max, now }); this.map = new Map(); }
  key(id) { return createHash('sha256').update(String(id)).digest('hex'); }
  create() {
    const id = randomBytes(32).toString('base64url');
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); // the oldest sign-in makes room
    this.map.set(this.key(id), this.now() + this.ttlMs);
    return id;
  }
  has(id) {
    if (!id || typeof id !== 'string' || id.length > 100) return false;
    const k = this.key(id); const until = this.map.get(k);
    if (!until) return false;
    if (until < this.now()) { this.map.delete(k); return false; }
    return true;
  }
  drop(id) { if (id) this.map.delete(this.key(id)); }
  clear() { this.map.clear(); }
}

/**
 * Counts wrong tries per caller and across everyone, so a passcode cannot be guessed by trying them all.
 * Everyone together gets maxAll wrong tries in the window, and no more than that, ever. Strangers are turned away a little sooner
 * (at maxStrangers), which leaves room for an address that has signed in before: it keeps its own max tries until maxAll is reached.
 * So one device trying many addresses cannot shut the family out, and the most guesses anyone can make is the same as before.
 * Addresses that signed in are kept in memory only, at most `knownMax` of them for as long as a sign-in lasts; a restart forgets them.
 * This computer is counted like any other address. One device rotating addresses can still keep a NEW phone out for a while; that is as it was before and is not solved here.
 */
export class Tries {
  constructor({ max = 5, maxAll = 30, maxStrangers = 20, windowMs = 10 * 60e3, knownMax = 40, knownMs = 30 * 86400e3, now = Date.now } = {}) {
    Object.assign(this, { max, maxAll, strangerCap: Math.min(maxStrangers, maxAll), windowMs, knownMax, knownMs, now }); this.by = new Map(); this.all = []; this.known = new Map(); this.episode = null; this.lastTripped = 0;
  }
  fresh(list) { const cut = this.now() - this.windowMs; return list.filter((t) => t > cut); }
  isKnown(who) { const until = this.known.get(who); if (until === undefined) return false; if (until < this.now()) { this.known.delete(who); return false; } return true; }
  /** Notes when strangers are being turned away. One stretch of that, with gaps shorter than a window, is one episode with one start time. */
  watch() {
    this.all = this.fresh(this.all);
    if (this.all.length < this.strangerCap) return;
    const t = this.now();
    if (this.episode === null || t - this.lastTripped >= this.windowMs) this.episode = this.all[this.all.length - this.strangerCap];
    this.lastTripped = t;
  }
  /** Seconds the caller still has to wait, or 0. */
  wait(who) {
    const mine = this.fresh(this.by.get(who) || []); this.watch();
    if (mine.length) this.by.set(who, mine); else this.by.delete(who);
    const cap = this.isKnown(who) ? this.maxAll : this.strangerCap;
    const oldest = mine.length >= this.max ? mine[0] : this.all.length >= cap ? this.all[this.all.length - cap] : null;
    return oldest == null ? 0 : Math.max(1, Math.ceil((oldest + this.windowMs - this.now()) / 1000));
  }
  /** Set while strangers are being turned away: when this episode began (the same until the limit has been clear for a whole window), and how long it lasts. Null otherwise. */
  tripped() {
    this.watch();
    if (this.all.length < this.strangerCap) return null;
    return { since: this.episode, wait: Math.max(1, Math.ceil((this.all[this.all.length - this.strangerCap] + this.windowMs - this.now()) / 1000)) };
  }
  fail(who) {
    const t = this.now(); this.all.push(t); this.watch();
    if (this.by.size > 500 && !this.by.has(who)) this.by.delete(this.by.keys().next().value);
    this.by.set(who, [...(this.by.get(who) || []), t]);
  }
  ok(who) {
    this.by.delete(who);
    this.known.delete(who); this.known.set(who, this.now() + this.knownMs);
    if (this.known.size > this.knownMax) this.known.delete(this.known.keys().next().value);
  }
}

/** A simple "no more than n in this long" counter, for the question box and the router feed. */
export class Limiter {
  constructor({ max, windowMs, now = Date.now }) { Object.assign(this, { max, windowMs, now }); this.hits = []; }
  /** Takes one turn if there is one. */
  take() {
    const cut = this.now() - this.windowMs; this.hits = this.hits.filter((t) => t > cut);
    if (this.hits.length >= this.max) return false;
    this.hits.push(this.now()); return true;
  }
}

/**
 * Everything the web server needs to know about signing in.
 * @param {{home?: string|null, record?: object|null, now?: () => number}} o  `record` is for tests; otherwise the hash is read from `home`.
 */
export function createAuth({ home = null, record = null, now = Date.now } = {}) {
  let rec = record; let readAt = 0;
  const current = () => {
    if (home && now() - readAt > 5000) { rec = loadPasscode(home); readAt = now(); } // picks up a passcode set while running
    return rec;
  };
  const sessions = new Sessions({ now }); const tries = new Tries({ now });
  return {
    sessions, tries,
    isSet: () => Boolean(current()),
    /** @returns {{ok: true, session: string}|{ok: false, wait?: number, unset?: boolean}} */
    login(passcode, who) {
      const r = current();
      if (!r) return { ok: false, unset: true };
      const wait = tries.wait(who);
      if (wait) return { ok: false, wait };
      if (!checkPasscode(passcode, r)) { tries.fail(who); return { ok: false, wait: tries.wait(who) }; }
      tries.ok(who);
      return { ok: true, session: sessions.create() };
    },
  };
}
