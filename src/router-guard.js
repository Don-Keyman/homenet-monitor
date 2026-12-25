// The sign-in guard: a small record that keeps the monitor from ever sending more than two wrong sign-ins to the router,
// across restarts and across every part of the app that signs in (P1, C6). It holds three fields and nothing else: no
// address, no user name, no secret. A record that cannot be read, or cannot be written, means stop: failing closed is
// the point, because a router that sees too many wrong sign-ins locks its admin page.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, openSync, closeSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const GUARD_FILE = 'router-guard.json';
export const GUARD_UNREADABLE = 'The monitor could not read its record of router sign-ins, so it will not try until the login is saved again.';
export const GUARD_UNSAVED = 'The monitor could not save its record of router sign-ins, so it will not try until the login is saved again.';
export const GUARD_BUSY = 'The monitor could not get at its record of router sign-ins, so it is not trying the router. Check that the data folder can be written to.';
const CANNOT_SAVE = 'The monitor could not save its record of router sign-ins, so it will still not try the router. Check that the data folder can be written to, then run netmon router-login again.';
const LOCK_FILE = 'router-guard.lock';
const LOCK_TRIES = 20;
const LOCK_WAIT_MS = 25;
const LOCK_BUSY = ['EPERM', 'EACCES', 'EBUSY'];
const LOCK_MISSES_TOLD = 3;
const LOCK_STALE_MS = 5e3; // no change holds the lock this long, so an older lock was left by a crash
const MIN_GAP = 60e3; // two tries are never closer than a minute
const STOPS = [null, 'refused', 'locked'];
const BAD = Symbol('unreadable');
const LATER = Symbol('unreadable for now'); // the file could not be opened at this moment; it may be fine a moment later
const isBad = (d) => d === BAD || d === LATER;
const UNSEEN = 'unseen'; // the record is there, but which one it is could not be looked at

const empty = () => ({ refused: 0, stopped: null, lastTryAt: null });
const isEmpty = (s) => s.refused === 0 && s.stopped === null && s.lastTryAt === null;
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
  && Object.keys(v).length === 3
  && Number.isInteger(v.refused) && v.refused >= 0
  && STOPS.includes(v.stopped)
  && (v.lastTryAt === null || (typeof v.lastTryAt === 'number' && Number.isFinite(v.lastTryAt)))
  && !(v.refused >= 2 && v.stopped === null); // two refusals always stop, so a record that says otherwise is damaged
const only = (s) => ({ refused: s.refused, stopped: s.stopped, lastTryAt: s.lastTryAt });
const same = (a, b) => a.refused === b.refused && a.stopped === b.stopped && a.lastTryAt === b.lastTryAt;
const worse = (a, b) => (STOPS.indexOf(a) >= STOPS.indexOf(b) ? a : b);
/** The stricter of two records: used when this process knows more than the disk could keep. */
const strictest = (a, b) => ({
  // The larger count, not the sum: the process holding the kept record is already closed until the login is saved again.
  // When another process counted a refusal into the record meanwhile, reopenHeld has already turned the kept one into a stop.
  refused: Math.max(a.refused, b.refused), stopped: worse(a.stopped, b.stopped),
  lastTryAt: a.lastTryAt === null ? b.lastTryAt : b.lastTryAt === null ? a.lastTryAt : Math.max(a.lastTryAt, b.lastTryAt),
});
const unsaved = () => ({ ok: false, why: 'refused', note: GUARD_UNSAVED });
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The rules in order over a readable record: locked, then refused, then too soon. */
function rules(s, t) {
  if (s.stopped === 'locked') return { ok: false, why: 'locked' };
  if (s.stopped === 'refused') return { ok: false, why: 'refused' };
  // A last try later than now means the clock went back: count it as just now, so the wait is never over a minute.
  const since = s.lastTryAt === null ? MIN_GAP : Math.max(0, t - s.lastTryAt);
  return since < MIN_GAP ? { ok: false, why: 'too-soon', waitMs: MIN_GAP - since } : { ok: true };
}
const wentBack = (s, t) => s.lastTryAt !== null && s.lastTryAt > t;

/** Runs `fn` and tries it again, after a short wait, when it fails with one of `codes`; any other error fails at once. */
export function retrying(fn, { codes, tries, waitMs }) {
  for (let i = 1; ; i += 1) {
    try { return fn(); } catch (e) {
      if (i >= tries || !codes.includes(e && e.code)) throw e;
      pause(waitMs);
    }
  }
}

/**
 * The guard's rules over a place to keep its record. `read()` returns the record or BAD; `write(record)` throws when it
 * cannot keep it; `locked(fn)` runs fn while no other process changes the record, and says whether it could. Every
 * method reads first, so two processes sharing a data folder see each other's tries.
 */
function makeGuard({ read, write, locked: held, version, now }) {
  let kept = null; // set once a write or the lock failed: what this process knows, and the sign that it must not try again
  let keptAt = null; // which record this process last saw on disk while closed, so a newer empty one can open it again
  let misses = 0; // claims in a row that could not get the lock

  function close(record) { if (!kept) keptAt = version(); kept = only(record); }
  /**
   * "Until the login is saved again": netmon router-login, in another process, leaves a new empty record, and nothing
   * else ever puts an empty record over another one. The record and its version are read while holding the lock, so
   * both are from the same write; without the lock this process stays closed. The first look, with no lock, only
   * saves taking the lock when nothing has changed.
   */
  const news = () => { const v = version(); return v === keptAt || v === 'none' || v === UNSEEN ? null : v; };
  /** The deciding look. Only for a caller that holds the lock. */
  function reopenHeld() {
    if (!kept) return;
    const disk = read(); const v = news();
    if (isBad(disk) || v === null) return;
    // A record this process could not look at when it closed is taken for the one it closed on, never for a new one.
    if (keptAt !== UNSEEN && isEmpty(disk)) { kept = null; return; }
    // This process is closed and the count it keeps has a refusal in it (one it counted itself, or one it copied from the
    // disk at its last catch-up), and another process has written a record since the one this process last saw or saved,
    // and that record also counts a refusal. The refusal kept here may or may not be in it, and taking the larger count
    // of the two could leave two refusals counted as one: so it is kept as a stop, and the catch-up saves the stop. A
    // newer record with no refusal in it (the login saved again, then a good sign-in) is not a reason to stop. The rule
    // is left this broad on purpose: narrowing it to a refusal this process never saved was tried on 2026-12-12 and let
    // a third refused sign-in out in a side-by-side run, so it stays.
    if (kept.refused > 0 && disk.refused > 0) kept = { ...kept, stopped: worse(kept.stopped, 'refused') };
    keptAt = v;
  }
  function reopen() { if (kept && news() !== null) held(reopenHeld); }
  /**
   * While closed, the disk catches up with what this process knows: the stricter of the two is saved, under the lock.
   * It only ever makes the record stricter, never opens the process, and never writes over a record that cannot be
   * read. A look without the lock, which finds the disk already as strict, saves taking the lock.
   */
  function catchUp() {
    if (!kept) return;
    const disk = read();
    if (isBad(disk) || same(strictest(disk, kept), disk)) return;
    held(() => {
      reopenHeld(); // a login saved again in between is seen first, and not written over
      if (!kept) return;
      const now = read();
      if (isBad(now)) return;
      const next = strictest(now, kept);
      if (!same(next, now)) save(next);
    });
  }
  const settle = () => { reopen(); catchUp(); };

  /** The record to answer from, and whether it is only a stand-in for one that could not be read or kept. */
  function current() {
    const disk = read();
    if (kept) return { s: isBad(disk) ? kept : strictest(disk, kept), closed: true, damaged: isBad(disk) };
    if (isBad(disk)) return { s: { ...empty(), stopped: 'refused' }, closed: true, unreadable: true, later: disk === LATER };
    return { s: disk, closed: false };
  }
  const shut = (c) => (c.unreadable ? { ok: false, why: 'refused', note: GUARD_UNREADABLE } : unsaved());
  function save(next) {
    try { write(only(next)); if (kept) { kept = only(next); keptAt = version(); } }
    catch { close(next); }
  }
  /**
   * Read, change and write while holding the lock. Without the lock, what this process knows is kept in memory. A
   * change that changes nothing writes nothing: there is nothing to lose, and no write that could pass for a new record.
   */
  function change(fn) {
    const todo = (c) => { const next = fn({ ...c.s }); return !c.closed && same(next, c.s) ? null : next; };
    const r = held(() => {
      reopenHeld(); // here and not before the lock, so a login saved again in between is seen and not written over
      const c = current();
      // A record that could not be opened just now may be fine a moment later: keep the event in memory, as a failed write does.
      // The true count is not known then, so a refusal or lock-out is kept as a stop: when in doubt the guard stops.
      // A try or a good sign-in refused nothing, so it keeps no stop.
      if (c.later) { const e = fn(empty()); close(e.refused > 0 ? { ...e, stopped: worse(e.stopped, 'refused') } : e); return; }
      // A closed process that meets such a record keeps the event in memory and writes nothing: only clear() replaces it.
      // A refusal or lock-out is kept as a stop, as above, because catch-up may later merge it into a record that was only unreadable for now.
      if (c.damaged) { const k = todo(c); if (k) close(fn(empty()).refused > 0 ? { ...k, stopped: worse(k.stopped, 'refused') } : k); return; }
      if (c.unreadable) return; // a damaged record is never rewritten from nothing, which would turn stop into go
      const next = todo(c);
      if (next) save(next);
    });
    if (r.got) return;
    const next = todo(current());
    if (next) close(next);
  }

  return {
    /** A look that records nothing, except fixing a last try that a clock gone back put in the future. */
    mayTry() {
      settle();
      const c = current();
      if (c.closed) return shut(c);
      const t = now(); const a = rules(c.s, t);
      if (a.why !== 'too-soon' || !wentBack(c.s, t)) return a;
      change((s) => ({ ...s, lastTryAt: t }));
      return kept ? unsaved() : a;
    },
    /** The look and the record of a try in one step, so two processes never both pass in the same instant. */
    claim() {
      settle();
      if (kept) return unsaved(); // closed for this process until the login is saved again: no need to wait for the lock
      const t = now();
      const r = held(() => {
        const c = current();
        if (c.closed) return shut(c);
        const a = rules(c.s, t);
        if (a.ok || (a.why === 'too-soon' && wentBack(c.s, t))) save({ ...c.s, lastTryAt: t });
        return kept ? unsaved() : a;
      });
      if (r.got) { misses = 0; return r.value; }
      // Without the lock no try is recorded, so none may be sent. Nothing is lost by that, so the guard stays open: ask
      // again shortly. A lock that stays out of reach is a folder that cannot be written, and the owner is told so.
      misses += 1;
      return { ok: false, why: 'too-soon', waitMs: LOCK_STALE_MS, ...(misses >= LOCK_MISSES_TOLD ? { note: GUARD_BUSY } : {}) };
    },
    tried() { change((s) => ({ ...s, lastTryAt: now() })); },
    refused({ known = false } = {}) {
      change((s) => {
        const refused = s.refused + 1;
        const stop = refused >= 2 || known !== true;
        return { ...s, refused, stopped: stop ? worse(s.stopped, 'refused') : s.stopped };
      });
    },
    locked() { change((s) => ({ ...s, stopped: 'locked' })); },
    // A count set back to nothing keeps a try time beside it, so the record a good sign-in leaves is never the empty one.
    signedIn() { change((s) => ({ ...s, refused: 0, lastTryAt: s.lastTryAt ?? (s.refused > 0 ? now() : null) })); },
    /** Everything back to empty, also over a damaged record. Throws a plain sentence when it cannot be kept. */
    clear() {
      let r;
      try { r = held(() => write(empty())); } catch { throw new Error(CANNOT_SAVE); }
      if (!r.got) throw new Error(CANNOT_SAVE);
      kept = null; misses = 0;
    },
    state() {
      settle();
      const { s, closed } = current();
      return closed ? { ...only(s), stopped: worse(s.stopped, 'refused') } : only(s);
    },
  };
}

/**
 * Holds `router-guard.lock` in `home` while `fn` runs. A lock left by a crash, by the real clock, is removed. That
 * removal is the one soft spot: a process that crashed inside the few milliseconds it held the lock, and two others
 * arriving in the same instant more than five seconds later, could both get in. Node has no stronger lock without add-ons.
 * `open` is there so a test can stand in for a file system that refuses for a moment.
 */
export function lockIn(home, { open = openSync } = {}) {
  const lock = join(home, LOCK_FILE);
  const stale = () => { try { return Math.abs(Date.now() - statSync(lock).mtimeMs) > LOCK_STALE_MS; } catch { return false; } };
  return (fn) => {
    try { mkdirSync(home, { recursive: true }); } catch { return { got: false }; }
    for (let i = 0; i < LOCK_TRIES; i += 1) {
      try { closeSync(open(lock, 'wx')); } catch (e) {
        const code = e && e.code;
        // Windows answers with one of these three while a lock that was just removed is still held open by another program.
        if (code !== 'EEXIST' && !LOCK_BUSY.includes(code)) return { got: false };
        if (code === 'EEXIST' && stale()) { try { rmSync(lock, { force: true }); } catch { /* tried again below */ } } else pause(LOCK_WAIT_MS);
        continue;
      }
      try { return { got: true, value: fn() }; } finally {
        try { retrying(() => rmSync(lock, { force: true }), { codes: LOCK_BUSY, tries: 3, waitMs: 30 }); } catch { /* removed as stale later */ }
      }
    }
    return { got: false };
  };
}

/** The guard kept in `router-guard.json` in the data folder. A missing record is the ordinary empty one. */
export function openGuard(home, { now = Date.now } = {}) {
  const file = join(home, GUARD_FILE);
  const read = () => {
    let text;
    try { text = retrying(() => readFileSync(file, 'utf8'), { codes: ['EPERM', 'EBUSY', 'EACCES'], tries: 3, waitMs: 30 }); } catch (e) { return e && e.code === 'ENOENT' ? empty() : LATER; }
    try { const v = JSON.parse(text); return isRecord(v) ? only(v) : BAD; } catch { return BAD; }
  };
  const write = (record) => {
    const tmp = join(home, `.${GUARD_FILE}.${process.pid}.tmp`);
    try {
      mkdirSync(home, { recursive: true });
      writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
      // On Windows another program (a virus scanner, a backup) can hold the file for a moment.
      retrying(() => renameSync(tmp, file), { codes: ['EPERM', 'EBUSY', 'EACCES'], tries: 3, waitMs: 30 });
    } catch (e) {
      try { rmSync(tmp, { force: true }); } catch { /* a folder in its place: left as it is */ }
      throw e;
    }
  };
  const version = () => {
    try { const s = statSync(file); return `${s.ino}:${s.mtimeMs}:${s.size}`; } catch (e) { return e && e.code === 'ENOENT' ? 'none' : UNSEEN; }
  };
  return makeGuard({ read, write, locked: lockIn(home), version, now });
}

/** The same guard with nothing on disk, for tests and for parts that run without a data folder. */
export function memoryGuard({ now = Date.now } = {}) {
  let record = empty();
  return makeGuard({ read: () => ({ ...record }), write: (r) => { record = { ...r }; }, locked: (fn) => ({ got: true, value: fn() }), version: () => 'none', now });
}
