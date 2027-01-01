// What the setup screens keep about the router steps from one window to the next, in one small file in the data folder: when the monitor
// was stopped for them, when the router was last asked, whether that monitor is still to be started again, and whether a test sign-in or
// a stop of the monitor is under way. Without it, setup closed or cut off and opened again would ask the router twice within a minute, start the monitor without
// its rest, never start it again, or not know of a refusal. A start or a stop by hand (netmon start, netmon stop) ends the "to be started again".
// It holds times, two marks that are yes or no, the --bind and --port the monitor was started with, and which window wrote last. No secret, name or code.
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { retrying } from './router-guard.js';

export const REST_FILE = 'setup-rest.json';
const BUSY = { codes: ['EPERM', 'EBUSY', 'EACCES'], tries: 10, waitMs: 50 }; // on Windows another program can hold the file for a moment
const time = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/** @param {string|null} home  null keeps it in memory only, for tests  @param {{now?: () => number}} [o] */
export function openRest(home = null, { now = Date.now } = {}) {
  const me = randomBytes(8).toString('hex'); const file = home && join(home, REST_FILE); let last = {};
  let unsaved = false; let seen = null; // unsaved: the last write failed, so the file is behind what this window knows  seen: the file as this window last read or wrote it
  const read = () => {
    if (file) {
      try {
        const text = retrying(() => readFileSync(file, 'utf8'), BUSY); const kept = JSON.parse(text) || {};
        // While the file is behind, it counts only once somebody else has written it since: a stop or a start typed in another window is then followed
        // here too. The two times never go back for that, so no wait gets shorter.
        if (!unsaved) last = kept;
        else if (text !== seen) last = { ...kept, stoppedAt: Math.max(time(kept.stoppedAt), time(last.stoppedAt)), askedAt: Math.max(time(kept.askedAt), time(last.askedAt)) };
        seen = text;
      } catch { /* none yet, or not readable now: what this window knows counts */ }
    }
    return { stoppedAt: time(last.stoppedAt), askedAt: time(last.askedAt), again: last.again === true, started: last.started || null, trying: last.trying || null, stopping: last.stopping === true, by: last.by }; // stopping: a stop of the monitor was under way and has not been seen to end
  };
  const set = (patch) => {
    const was = read(); if (!was.by && !Object.values(patch).some(Boolean)) return; // nothing was kept and nothing is to be: no file is made for that
    last = { ...was, ...patch, by: me }; if (!file) return;
    const tmp = join(home, `.${REST_FILE}.${process.pid}.tmp`);
    const text = JSON.stringify(last);
    try { writeFileSync(tmp, text, { mode: 0o600 }); retrying(() => renameSync(tmp, file), BUSY); unsaved = false; seen = text; } catch { unsaved = true; try { rmSync(tmp, { force: true }); } catch { /* left as it is */ } } // kept in memory then, so this window still keeps to it
  };
  return {
    get() {
      const r = read(); const t = now(); if (r.stoppedAt <= t && r.askedAt <= t) return r;
      // A time later than now means the clock went back: counted as just now, once, so no wait is ever longer than it should be.
      set({ stoppedAt: Math.min(r.stoppedAt, t), askedAt: Math.min(r.askedAt, t) }); return read();
    },
    set,
    /** False once another setup window has taken this over. */
    mine: () => { const { by } = read(); return !by || by === me; },
  };
}

/** The monitor was started or stopped by hand, so no setup window has to start it any more. True when one was going to. A start also ends the wait after the stop. */
export function byHand(home, { started = false } = {}) { const rest = openRest(home); const { again } = rest.get(); rest.set({ again: false, ...(started ? { stoppedAt: 0 } : {}) }); return again; }
