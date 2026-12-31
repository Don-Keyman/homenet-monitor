// The keeper's one small file in the data folder, `keeper.json`, and the real "start the monitor and wait for it to end".
// The file is the keeper's licence: it holds a random token, the time it was made (for a person reading it; nothing decides by it), and the
// --bind and --port it was started with, so that the router walk can look for that monitor and start it again the same way.
// A keeper runs while the file is there and holds its token. `netmon stop` removes the file, and a newer keeper writes its own token over it.
// No process number, no clock and no uptime is used to decide anything, so a file left behind by a shutdown or a crash blocks nothing.
// `start --background` makes the token and writes the file itself before it starts the keeper, so a stop typed at once is not lost.
// A stop that was asked for removes the file whatever token it holds. A monitor a keeper started looks at the file once a minute and
// stops itself when it no longer holds it, so whatever the order of two hidden starts, within about a minute one keeper and its monitor are left.
import { writeFileSync, readFileSync, renameSync, rmSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

export const KEEPER_RECORD = 'keeper.json';
const TOKEN = /^[0-9a-f]{32}$/;

export const makeToken = () => randomBytes(16).toString('hex');
export const isToken = (v) => typeof v === 'string' && TOKEN.test(v);

const RENAME_TRIES = 40; const RENAME_WAIT_MS = 50; // about two seconds in all
const pauseFor = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Writes the licence over whatever is there: to a temporary file in the same folder, then renamed over, so nobody reads half a file.
 * On Windows the rename fails now and then while another process is reading the file, so it is tried again, about two seconds at most.
 * @param {{started?: {bind?: string|null, port?: string|null}, rename?: Function, pause?: (ms: number) => void}} [o]  started: what the hidden start was given; the others are for tests
 */
export function writeLicence(home, token, now = Date.now, { started = null, rename = renameSync, pause = pauseFor } = {}) {
  const tmp = join(home, `.${KEEPER_RECORD}.${process.pid}.tmp`);
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(tmp, JSON.stringify({ token, startedAt: new Date(now()).toISOString(), ...(started ? { bind: started.bind ?? null, port: started.port ?? null } : {}) }), { mode: 0o600 });
    for (let i = 1; ; i++) {
      try { rename(tmp, join(home, KEEPER_RECORD)); return true; } catch (e) { if (i >= RENAME_TRIES) throw e; pause(RENAME_WAIT_MS); }
    }
  } catch { try { rmSync(tmp, { force: true }); } catch { /* left as it is */ } return false; }
}

/**
 * Where a keeper (or a monitor it started) stands: 'mine' when the file holds its token, 'gone' when there is no file, 'other' when the
 * file holds another token or cannot be understood. A file that cannot be read at this moment (another program has it) counts as 'mine':
 * it is looked at again at the next look.
 */
export function licenceState(home, token) {
  let text;
  try { text = readFileSync(join(home, KEEPER_RECORD), 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? 'gone' : 'mine'; }
  try { const r = JSON.parse(text); return r && r.token === token ? 'mine' : 'other'; } catch { return 'other'; }
}
/** The --bind and --port the hidden monitor was started with, each null when it was given none. Null when the licence does not say (one from before it did, or no licence) or says what a start would refuse. */
export function startedWith(home) {
  try { const { bind, port } = JSON.parse(readFileSync(join(home, KEEPER_RECORD), 'utf8')); if (bind === undefined || port === undefined) return null; carryArgs({ bind, port }); return { bind, port }; } catch { return null; }
}
/** The token the file holds, or null. Sent along with a stop, so that a monitor this file is not about is left running. */
export function tokenIn(home) { try { const { token } = JSON.parse(readFileSync(join(home, KEEPER_RECORD), 'utf8')); return isToken(token) ? token : null; } catch { return null; } }
/** True when the file is there, whoever holds it. */
export const recordExists = (home) => existsSync(join(home, KEEPER_RECORD));
/**
 * The licence is taken away, whoever holds it (netmon stop, and a stop asked for in a monitor a keeper started). Tried again for about two
 * seconds like the rename. Returns true when the file is gone afterwards.
 * @param {{rm?: Function, pause?: (ms: number) => void}} [o]  for tests
 */
export function removeLicence(home, { rm = rmSync, pause = pauseFor } = {}) {
  for (let i = 1; ; i++) {
    try { rm(join(home, KEEPER_RECORD), { force: true }); } catch { /* looked at below */ }
    if (!recordExists(home)) return true;
    if (i >= RENAME_TRIES) return false;
    pause(RENAME_WAIT_MS);
  }
}
/** Removes the file only after a read that worked and showed this token. A file that cannot be read is left as it is. */
export function removeLicenceIf(home, token, o) {
  let r;
  try { r = JSON.parse(readFileSync(join(home, KEEPER_RECORD), 'utf8')); } catch { return; }
  if (r && r.token === token) removeLicence(home, o);
}

/**
 * Starts the hidden keeper for `start --background`: makes the token, writes the licence, then starts the keeper with the token in NETMON_KEPT.
 * Throws one plain sentence when the licence cannot be written (nothing is started) or the keeper cannot be started (the licence is removed again).
 * @param {{home: string, script: string, args?: string[], started?: {bind?: string|null, port?: string|null}, cwd?: string, stdio: any, write?: Function}} o  started is kept in the licence (write is for tests)
 */
export function launchKeeper({ home, script, args = [], started, cwd, stdio, write = writeLicence }) {
  const token = makeToken();
  if (!write(home, token, Date.now, { started })) throw new Error('The record that keeps the monitor running could not be written in the data folder, so nothing was started.');
  const failed = () => { removeLicenceIf(home, token); return new Error('The keeper could not be started, so nothing is kept running.'); };
  let child;
  const before = process.env.NETMON_KEPT; process.env.NETMON_KEPT = token; // the keeper inherits it; put back as soon as it is started
  try { child = spawn(process.execPath, [script, ...args], { detached: true, windowsHide: true, stdio, cwd }); } catch { throw failed(); } finally { if (before === undefined) delete process.env.NETMON_KEPT; else process.env.NETMON_KEPT = before; }
  child.once('error', () => { failed(); }); // a start that fails later than this call gives the licence back too
  if (!child.pid) throw failed();
  child.unref();
  return child;
}

/**
 * Looks at the licence every `everyMs` (a timer that does not keep the process alive) and calls `onLost` once when the file is gone or holds
 * another token. A file that cannot be read at that moment counts as held. Returns a function that ends the look.
 */
export function watchLicence(home, token, onLost, { everyMs = 60e3, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  const t = setTimer(() => { if (licenceState(home, token) !== 'mine') { clearTimer(t); onLost(); } }, everyMs);
  if (t && t.unref) t.unref();
  return () => clearTimer(t);
}

/** One plain refusal. `first` says why, in the words of the command that refuses; `netmon stop` removes the file, so the advice works; if it cannot, stop says so and exits 1. */
export const keeperRefusal = (first) => `${first} Run netmon stop first.`;
/** One dated line in the error log. Never throws. */
export function logLine(home, text, now = Date.now) { try { mkdirSync(home, { recursive: true }); appendFileSync(join(home, 'netmon.err.log'), `${new Date(now()).toISOString()} ${text}\n`); } catch { /* no line */ } }

/** The address and port a hidden start passes on to the keeper and the monitor: what a plain start accepts, as plain words with no room for anything else. */
export function carryArgs({ bind = null, port = null } = {}) {
  const a = [];
  if (bind != null) {
    if (!/^[0-9A-Za-z:][0-9A-Za-z:.-]{0,252}$/.test(String(bind))) throw new Error('That is not an address this computer can listen on.');
    a.push('--bind', String(bind));
  }
  if (port != null) {
    const n = Number(port);
    if (!/^\d{1,5}$/.test(String(port)) || n < 1 || n > 65535) throw new Error('That is not a port number.');
    a.push('--port', String(n));
  }
  return a;
}

/** Runs a node script as a hidden child with no console of its own, and resolves with how it ended. Rejects when it could not be started. */
export function runChild({ script, args = [], cwd, stdio = ['ignore', 'inherit', 'inherit'] }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(process.execPath, [script, ...args], { windowsHide: true, detached: true, stdio, cwd });
    child.once('error', (e) => { if (!settled) { settled = true; reject(e); } });
    child.once('exit', (code, signal) => { if (!settled) { settled = true; resolve({ code, signal }); } });
  });
}

/** A wait that ends at `ms`, or sooner (looking every `pollMs`) when `asked()` turns true. */
export function waitUnlessAsked(ms, { asked, pollMs = 5000, setTimer = setTimeout }) {
  return new Promise((resolve) => {
    let left = ms;
    const step = () => {
      let a = false; try { a = Boolean(asked()); } catch { /* looked at again next time */ }
      if (a || left <= 0) { resolve(); return; }
      const n = Math.min(pollMs, left); left -= n;
      setTimer(step, n); // not unref'd: while the keeper waits this timer is the only thing keeping it alive
    };
    step();
  });
}
