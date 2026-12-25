// The guard that keeps the monitor from sending more than two wrong sign-ins to the router, across restarts.
// Every test uses its own clock; nothing here waits for real time or touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, rmSync, readdirSync, utimesSync, openSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openGuard, memoryGuard, retrying, lockIn, GUARD_UNREADABLE, GUARD_UNSAVED, GUARD_BUSY } from '../src/router-guard.js';

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
/** A temporary data folder, removed when the test ends. */
const freshHome = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const FILE = 'router-guard.json';
const LOCK = 'router-guard.lock';

test('two refusals stop every later try, also from a fresh process', (t) => {
  let clock = T0;
  const home = freshHome(t); let g = openGuard(home, { now: () => clock });
  g.tried(); g.refused({ known: true }); clock += 61e3; assert.equal(g.mayTry().ok, true);
  g.tried(); g.refused({ known: true });
  g = openGuard(home, { now: () => clock + 3600e3 }); // "restart"
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused' });
  g.clear(); assert.equal(openGuard(home).mayTry().ok, true);
});

test('an answer the reader does not recognise stops after one', (t) => {
  let clock = T0;
  for (const g of [openGuard(freshHome(t), { now: () => clock }), memoryGuard({ now: () => clock })]) {
    g.tried(); g.refused({ known: false }); clock += 3600e3;
    assert.deepEqual(g.mayTry(), { ok: false, why: 'refused' });
    assert.deepEqual(g.state(), { refused: 1, stopped: 'refused', lastTryAt: clock - 3600e3 });
  }
});

test('a lock-out stops at once; a good sign-in resets the count; two tries are never closer than a minute', (t) => {
  for (const make of [(now) => openGuard(freshHome(t), { now }), (now) => memoryGuard({ now })]) {
    let clock = T0; const g = make(() => clock);
    assert.deepEqual(g.mayTry(), { ok: true });
    g.tried(); clock += 10e3;
    assert.deepEqual(g.mayTry(), { ok: false, why: 'too-soon', waitMs: 50e3 });
    clock += 50e3; assert.deepEqual(g.mayTry(), { ok: true });
    // One refusal, then a good sign-in: the count goes back to nothing, so two more refusals are needed to stop.
    g.tried(); g.refused({ known: true }); assert.equal(g.state().refused, 1);
    clock += 61e3; g.tried(); g.signedIn(); assert.equal(g.state().refused, 0);
    clock += 61e3; g.tried(); g.refused({ known: true }); clock += 61e3;
    assert.deepEqual(g.mayTry(), { ok: true });
    // A lock-out stops at once, with no refusal counted.
    g.tried(); g.locked(); clock += 3600e3;
    assert.deepEqual(g.mayTry(), { ok: false, why: 'locked' });
    assert.equal(g.state().stopped, 'locked');
  }
});

test('a damaged guard file means stop, not go', (t) => {
  const home = freshHome(t); writeFileSync(join(home, FILE), '{oops');
  const g = openGuard(home, { now: () => T0 });
  assert.equal(g.mayTry().ok, false);
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNREADABLE });
  assert.deepEqual(g.state(), { refused: 0, stopped: 'refused', lastTryAt: null });
  assert.equal(GUARD_UNREADABLE, 'The monitor could not read its record of router sign-ins, so it will not try until the login is saved again.');
});

test('every kind of unreadable record counts as stopped; a missing record is the ordinary empty one', (t) => {
  const bad = ['', 'null', '[]', '"text"', '3', '{}',
    '{"refused":-1,"stopped":null,"lastTryAt":null}', '{"refused":1.5,"stopped":null,"lastTryAt":null}',
    '{"refused":"0","stopped":null,"lastTryAt":null}', '{"refused":0,"stopped":"maybe","lastTryAt":null}',
    '{"refused":0,"stopped":null,"lastTryAt":"yesterday"}', '{"refused":0,"lastTryAt":null}',
    '{"refused":0,"stopped":null}'];
  for (const text of bad) {
    const home = freshHome(t); writeFileSync(join(home, FILE), text);
    assert.deepEqual(openGuard(home, { now: () => T0 }).mayTry(), { ok: false, why: 'refused', note: GUARD_UNREADABLE }, text);
  }
  // A record that exists but cannot be opened (here a folder in its place).
  const home = freshHome(t); mkdirSync(join(home, FILE));
  assert.deepEqual(openGuard(home, { now: () => T0 }).mayTry(), { ok: false, why: 'refused', note: GUARD_UNREADABLE });
  // No record at all, even no folder yet: go.
  const none = join(freshHome(t), 'not-made-yet');
  const g = openGuard(none, { now: () => T0 });
  assert.deepEqual(g.mayTry(), { ok: true });
  assert.deepEqual(g.state(), { refused: 0, stopped: null, lastTryAt: null });
  // A well-formed record is read as written, and holds only the three fields.
  g.tried(); g.refused({ known: true });
  assert.deepEqual(JSON.parse(readFileSync(join(none, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: T0 });
});

test('telling an unreadable record about a try does not turn it back into go', (t) => {
  let clock = T0;
  const home = freshHome(t); writeFileSync(join(home, FILE), '{oops');
  const g = openGuard(home, { now: () => clock });
  g.tried(); g.refused({ known: true }); g.signedIn(); clock += 3600e3;
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNREADABLE });
  assert.equal(readFileSync(join(home, FILE), 'utf8'), '{oops');
});

test('a record that cannot be written stops this process and throws nothing into the caller', (t) => {
  let clock = T0;
  const home = freshHome(t);
  // A folder where the guard's temporary file would go makes the write fail, even for the root user.
  mkdirSync(join(home, `.${FILE}.${process.pid}.tmp`));
  const g = openGuard(home, { now: () => clock });
  assert.deepEqual(g.mayTry(), { ok: true });
  assert.doesNotThrow(() => g.tried());
  clock += 3600e3;
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  // What happened is kept in memory for this process.
  assert.doesNotThrow(() => g.refused({ known: true }));
  assert.deepEqual(g.state(), { refused: 1, stopped: 'refused', lastTryAt: T0 });
  assert.equal(existsSync(join(home, FILE)), false);
  // Clearing cannot write either, so the owner is told in a plain sentence.
  assert.throws(() => g.clear(), (e) => /could not save its record of router sign-ins/.test(e.message) && !/auth/i.test(e.message));
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
});

test('clearing works on a damaged record too', (t) => {
  const home = freshHome(t); writeFileSync(join(home, FILE), 'not json at all');
  openGuard(home, { now: () => T0 }).clear();
  assert.deepEqual(openGuard(home, { now: () => T0 }).mayTry(), { ok: true });
  const dir = freshHome(t); mkdirSync(join(dir, FILE)); // a folder in its place cannot be replaced by a file
  assert.throws(() => openGuard(dir).clear(), /could not save its record of router sign-ins/);
});

test('two guards on one data folder see each other at once', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  monitor.tried(); clock += 5e3;
  assert.deepEqual(command.mayTry(), { ok: false, why: 'too-soon', waitMs: 55e3 });
  monitor.refused({ known: true }); clock += 61e3;
  command.tried(); command.refused({ known: true });
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused' });
  assert.deepEqual(monitor.state(), { refused: 2, stopped: 'refused', lastTryAt: clock });
  command.clear();
  assert.deepEqual(monitor.mayTry(), { ok: true });
  monitor.locked();
  assert.deepEqual(command.mayTry(), { ok: false, why: 'locked' });
});

test('a clock that went back counts the last try as just now, never as a longer wait', (tc) => {
  for (const make of [(now) => openGuard(freshHome(tc), { now }), (now) => memoryGuard({ now })]) {
    let t = T0 + 3600e3; const g = make(() => t);
    g.tried(); t = T0;
    assert.deepEqual(g.mayTry(), { ok: false, why: 'too-soon', waitMs: 60e3 });
    t += 60e3; assert.deepEqual(g.mayTry(), { ok: true });
  }
});

test('answers come in order: locked, then refused, then too soon; only too soon carries a wait', (tc) => {
  for (const make of [(now) => openGuard(freshHome(tc), { now }), (now) => memoryGuard({ now })]) {
    let t = T0; const g = make(() => t);
    g.tried(); g.refused({ known: false }); g.locked();
    assert.deepEqual(g.mayTry(), { ok: false, why: 'locked' });
    const h = make(() => t);
    h.tried(); h.refused({ known: false });
    assert.deepEqual(h.mayTry(), { ok: false, why: 'refused' });
    assert.equal('waitMs' in h.mayTry(), false);
    t += 10e3; assert.equal(h.mayTry().why, 'refused');
  }
});

test('the record holds only the three fields, and the memory guard works with no argument', (t) => {
  const home = freshHome(t); const g = openGuard(home, { now: () => T0 });
  g.tried(); g.refused({ known: true }); g.signedIn(); g.locked(); g.clear();
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, FILE), 'utf8'))).sort(), ['lastTryAt', 'refused', 'stopped']);
  const m = memoryGuard();
  assert.deepEqual(m.mayTry(), { ok: true });
  m.tried(); assert.equal(typeof m.state().lastTryAt, 'number');
  m.clear(); assert.deepEqual(m.state(), { refused: 0, stopped: null, lastTryAt: null });
});

test('a record with a field it does not know, or that contradicts itself, is unreadable', (t) => {
  for (const text of ['{"refused":0,"stopped":null,"lastTryAt":null,"extra":"x"}', '{"refused":7,"stopped":null,"lastTryAt":null}',
    '{"refused":2,"stopped":null,"lastTryAt":null}']) {
    const home = freshHome(t); writeFileSync(join(home, FILE), text);
    const answer = openGuard(home, { now: () => T0 }).mayTry();
    assert.equal(answer.ok, false, text);
    assert.deepEqual(answer, { ok: false, why: 'refused', note: GUARD_UNREADABLE }, text);
  }
  const home = freshHome(t); writeFileSync(join(home, FILE), '{"refused":2,"stopped":"refused","lastTryAt":null}');
  assert.deepEqual(openGuard(home, { now: () => T0 }).mayTry(), { ok: false, why: 'refused' });
  assert.equal(GUARD_UNSAVED, 'The monitor could not save its record of router sign-ins, so it will not try until the login is saved again.');
});

test('a refusal with no word on what kind stops at one', () => {
  const g = memoryGuard({ now: () => T0 });
  g.refused();
  assert.deepEqual(g.state(), { refused: 1, stopped: 'refused', lastTryAt: null });
});

test('claim checks and records in one step, so a second guard on the same folder waits', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const a = openGuard(home, { now: () => clock }); const b = openGuard(home, { now: () => clock });
  assert.deepEqual(a.claim(), { ok: true });
  clock += 2;
  const second = b.claim();
  assert.equal(second.ok, false); assert.equal(second.why, 'too-soon');
  assert.ok(second.waitMs <= 60e3 && second.waitMs > 59e3, String(second.waitMs));
  assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).lastTryAt, T0);
  // A clock that went back is counted as just now, and the record is fixed.
  clock = T0 - 3600e3;
  assert.deepEqual(b.claim(), { ok: false, why: 'too-soon', waitMs: 60e3 });
  assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).lastTryAt, clock);
  clock += 60e3; assert.deepEqual(a.claim(), { ok: true });
});

test('claim says no and records nothing when the guard is stopped', (t) => {
  for (const stop of ['refused', 'locked']) {
    for (const make of [(now) => openGuard(freshHome(t), { now }), (now) => memoryGuard({ now })]) {
      let clock = T0; const g = make(() => clock);
      assert.deepEqual(g.claim(), { ok: true });
      if (stop === 'refused') g.refused(); else g.locked();
      clock += 3600e3;
      assert.deepEqual(g.claim(), { ok: false, why: stop });
      assert.equal(g.state().lastTryAt, T0);
    }
  }
});

test('the memory guard claims like the guard on disk', () => {
  let clock = T0; const g = memoryGuard({ now: () => clock });
  assert.deepEqual(g.claim(), { ok: true });
  clock += 10e3; assert.deepEqual(g.claim(), { ok: false, why: 'too-soon', waitMs: 50e3 });
  assert.equal(g.state().lastTryAt, T0);
  clock += 50e3; assert.deepEqual(g.claim(), { ok: true });
  assert.equal(g.state().lastTryAt, clock);
});

test('a lock held by another process closes this one without throwing', (t) => {
  const home = freshHome(t);
  writeFileSync(join(home, LOCK), ''); // fresh: its time is now
  const g = openGuard(home, { now: () => T0 });
  assert.doesNotThrow(() => g.refused({ known: true })); // waits about half a second for the lock, once
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.deepEqual(g.claim(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.equal(g.state().refused, 1);
  assert.equal(existsSync(join(home, FILE)), false);
  // Once the lock is gone and the login is saved again, it opens.
  rmSync(join(home, LOCK));
  g.clear(); assert.deepEqual(g.mayTry(), { ok: true });
});

test('a lock left over from a crash is removed, and the guard works', (t) => {
  for (const offset of [-10e3, 10e3]) {
    const home = freshHome(t);
    const lock = join(home, LOCK); writeFileSync(lock, '');
    const when = new Date(Date.now() + offset); utimesSync(lock, when, when);
    const g = openGuard(home, { now: () => T0 });
    g.refused({ known: true });
    assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: null });
    assert.deepEqual(g.mayTry(), { ok: true });
    assert.equal(existsSync(lock), false);
  }
});

test('no lock file and no temporary file is left behind', (t) => {
  let clock = T0;
  const home = freshHome(t); const g = openGuard(home, { now: () => clock });
  const left = () => readdirSync(home).filter((n) => n === LOCK || n.endsWith('.tmp'));
  g.mayTry(); g.claim(); g.tried(); g.refused({ known: true }); g.signedIn(); g.locked(); g.state();
  clock -= 3600e3; g.clear(); g.claim(); g.mayTry(); clock = T0 - 7200e3; g.mayTry();
  assert.deepEqual(left(), []);
});

test('changes from two guards in turn all count', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const a = openGuard(home, { now: () => clock }); const b = openGuard(home, { now: () => clock });
  a.refused({ known: true }); b.refused({ known: true });
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 2, stopped: 'refused', lastTryAt: null });
  assert.deepEqual(a.mayTry(), { ok: false, why: 'refused' });
  b.clear(); a.signedIn(); b.locked(); a.tried();
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 0, stopped: 'locked', lastTryAt: T0 });
});

test('a rename that fails for a moment is tried again, only for the codes given', () => {
  const failing = (code, times) => { let n = 0; return () => { n += 1; if (n <= times) throw Object.assign(new Error('made up'), { code }); return n; }; };
  const opts = { codes: ['EPERM', 'EBUSY', 'EACCES'], tries: 3, waitMs: 1 };
  assert.equal(retrying(failing('EBUSY', 2), opts), 3);
  assert.throws(() => retrying(failing('EBUSY', 3), opts), { code: 'EBUSY' });
  let calls = 0;
  assert.throws(() => retrying(() => { calls += 1; throw Object.assign(new Error('made up'), { code: 'ENOSPC' }); }, opts), { code: 'ENOSPC' });
  assert.equal(calls, 1);
});

test('a claim that cannot get the lock sends nothing and closes nothing: it is asked again a little later', (t) => {
  let clock = T0;
  const home = freshHome(t); const g = openGuard(home, { now: () => clock });
  writeFileSync(join(home, LOCK), ''); // held by "someone else", just now
  assert.deepEqual(g.claim(), { ok: false, why: 'too-soon', waitMs: 5000 });
  assert.equal(existsSync(join(home, 'router-guard.json')), false); // no try was recorded, because none may be sent
  // A lock that stays out of reach is no longer "a moment": from the third miss in a row the owner is told why.
  assert.deepEqual(g.claim(), { ok: false, why: 'too-soon', waitMs: 5000 });
  assert.deepEqual(g.claim(), { ok: false, why: 'too-soon', waitMs: 5000, note: GUARD_BUSY });
  assert.deepEqual(g.mayTry(), { ok: true }); // a look still agrees that nothing is stopped
  rmSync(join(home, LOCK));
  assert.deepEqual(g.claim(), { ok: true }); // not closed for this process
  assert.equal(g.state().lastTryAt, clock);
});

test('a process closed by a failed save opens again once the login is saved again, and not before', (t) => {
  let clock = T0;
  const home = freshHome(t); const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.clear(); // an empty record is already there before anything goes wrong
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); // the monitor's next write fails
  monitor.refused({ known: true });
  rmSync(inTheWay, { recursive: true });
  const closed = { ok: false, why: 'refused', note: GUARD_UNSAVED };
  assert.deepEqual(monitor.mayTry(), closed); // the old empty record does not open it
  assert.deepEqual(monitor.claim(), closed);
  command.tried(); clock += 3600e3;
  assert.deepEqual(monitor.mayTry(), closed); // nor does another process writing something else
  command.clear(); // netmon router-login, in another process
  assert.deepEqual(monitor.mayTry(), { ok: true });
  assert.deepEqual(monitor.state(), { refused: 0, stopped: null, lastTryAt: null });
  assert.deepEqual(monitor.claim(), { ok: true });
});

test('a lock that Windows refuses for a moment is asked for again; any other refusal is not', (t) => {
  const home = freshHome(t);
  const failing = (code, times) => { let n = 0; return (...a) => { n += 1; if (n <= times) throw Object.assign(new Error('made-up'), { code }); return openSync(...a); }; };
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const r = lockIn(home, { open: failing(code, 2) })(() => 'ran');
    assert.deepEqual(r, { got: true, value: 'ran' }, code);
    assert.equal(existsSync(join(home, LOCK)), false);
  }
  let ran = false;
  assert.deepEqual(lockIn(home, { open: failing('ENOSPC', 1) })(() => { ran = true; }), { got: false });
  assert.equal(ran, false);
});

test('a closed process opens again only on a record it read while holding the lock', (t) => {
  let clock = T0;
  const home = freshHome(t); const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.tried(); clock += 3600e3;
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); monitor.refused({ known: false }); rmSync(inTheWay, { recursive: true });
  command.clear(); // the login is saved again
  // While another process holds the lock, the record and its version could come from two different writes: stay closed.
  writeFileSync(join(home, LOCK), '');
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  rmSync(join(home, LOCK));
  assert.deepEqual(monitor.mayTry(), { ok: true });
});

test('a good sign-in on a record with no try writes nothing, so it cannot pass for the login being saved again', (t) => {
  let clock = T0;
  const home = freshHome(t); const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.signedIn();
  assert.equal(existsSync(join(home, FILE)), false);
  command.clear(); // an empty record is there
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); monitor.refused({ known: false }); rmSync(inTheWay, { recursive: true });
  const before = readFileSync(join(home, FILE), 'utf8');
  command.signedIn(); memoryGuard().signedIn();
  assert.equal(readFileSync(join(home, FILE), 'utf8'), before);
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.deepEqual(monitor.state(), { refused: 1, stopped: 'refused', lastTryAt: null });
});

test('a good sign-in never puts an empty record over another one: only saving the login again does', (t) => {
  let clock = T0;
  const home = freshHome(t); const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.refused({ known: true }); // a refusal on record with no try time beside it
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); monitor.refused({ known: false }); rmSync(inTheWay, { recursive: true });
  clock += 5e3;
  command.signedIn();
  assert.deepEqual(command.state(), { refused: 0, stopped: null, lastTryAt: clock });
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  command.clear();
  assert.deepEqual(monitor.mayTry(), { ok: true });
});

/** Puts `make(real)` in place of one node:fs function, also for modules that already imported it, until the test ends. */
function standIn(t, name, make) {
  const real = fs[name];
  fs[name] = make(real); syncBuiltinESMExports();
  t.after(() => { fs[name] = real; syncBuiltinESMExports(); });
}

test('saving the login again is not undone by a closed process that was just about to write', (t) => {
  let clock = T0; let justBeforeTheLock = null;
  const home = freshHome(t);
  standIn(t, 'openSync', (real) => (...a) => {
    if (justBeforeTheLock && String(a[0]).endsWith(LOCK)) { const run = justBeforeTheLock; justBeforeTheLock = null; run(); }
    return real(...a);
  });
  const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.tried(); clock += 3600e3;
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); monitor.refused({ known: true }); rmSync(inTheWay, { recursive: true });
  // A refusal that was on its way arrives; the login is saved again after the monitor looked and before it has the lock.
  justBeforeTheLock = () => command.clear();
  monitor.refused({ known: true });
  assert.deepEqual(openGuard(home, { now: () => clock }).state(), { refused: 1, stopped: null, lastTryAt: null });
  assert.deepEqual(monitor.mayTry(), { ok: true });
});

test('a record that could not be looked at when the process closed never passes for a new one', (t) => {
  let clock = T0; let refuseOnce = false;
  const home = freshHome(t);
  standIn(t, 'statSync', (real) => (...a) => {
    if (refuseOnce && String(a[0]).endsWith(FILE)) { refuseOnce = false; throw Object.assign(new Error('held by another program'), { code: 'EPERM' }); }
    return real(...a);
  });
  const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  command.clear(); // an empty record is there
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); refuseOnce = true;
  assert.deepEqual(monitor.claim(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  rmSync(inTheWay, { recursive: true });
  assert.equal(refuseOnce, false);
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED }); // the same old empty record
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  command.clear();
  assert.deepEqual(monitor.mayTry(), { ok: true });
});

test('a read that fails for a moment during a refusal does not lose the refusal', (t) => {
  let clock = T0; let failReads = 0;
  const home = freshHome(t);
  standIn(t, 'readFileSync', (real) => (...a) => {
    if (failReads > 0 && String(a[0]).endsWith(FILE)) { failReads -= 1; throw Object.assign(new Error('out of handles'), { code: 'EMFILE' }); }
    return real(...a);
  });
  const g = openGuard(home, { now: () => clock });
  g.tried();
  failReads = 1; // fails once, and EMFILE is not one of the codes that are tried again at once
  g.refused({ known: true });
  assert.equal(failReads, 0);
  // The disk is readable again, but the process stays closed and the count is not lost.
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.equal(g.state().refused, 1);
  assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).refused, 1);
  assert.equal(openGuard(home, { now: () => clock }).state().refused, 1);
  // A short-lived code is tried again inside the read, so nothing is lost and nothing closes.
  const h2 = freshHome(t); const g2 = openGuard(h2, { now: () => clock });
  g2.tried();
  standIn(t, 'readFileSync', (real) => (...a) => {
    if (failReads > 0 && String(a[0]).endsWith(FILE)) { failReads -= 1; throw Object.assign(new Error('held'), { code: 'EBUSY' }); }
    return real(...a);
  });
  failReads = 1; g2.refused({ known: true });
  assert.equal(JSON.parse(readFileSync(join(h2, FILE), 'utf8')).refused, 1);
  assert.deepEqual(g2.mayTry(), { ok: false, why: 'too-soon', waitMs: 60e3 });
});

test('a lock-out that could not be read for a moment still closes the guard, on disk too', (t) => {
  let failReads = 0;
  const home = freshHome(t);
  standIn(t, 'readFileSync', (real) => (...a) => {
    if (failReads > 0 && String(a[0]).endsWith(FILE)) { failReads -= 1; throw Object.assign(new Error('out of handles'), { code: 'ENFILE' }); }
    return real(...a);
  });
  const g = openGuard(home, { now: () => T0 });
  failReads = 1; g.locked();
  assert.equal(g.state().stopped, 'locked');
  assert.equal(openGuard(home, { now: () => T0 }).state().stopped, 'locked');
});

test('a record that could not be saved is saved on a later call, so a restart is stopped too', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay); // the write fails
  const g = openGuard(home, { now: () => clock });
  g.locked();
  assert.equal(existsSync(join(home, FILE)), false);
  rmSync(inTheWay, { recursive: true }); // the folder can be written again
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).stopped, 'locked');
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'locked' });
  // Saving the login again still opens the closed process, and the catch-up does not undo it.
  openGuard(home, { now: () => clock }).clear();
  assert.deepEqual(g.mayTry(), { ok: true });
  assert.deepEqual(openGuard(home, { now: () => clock }).state(), { refused: 0, stopped: null, lastTryAt: null });
});

test('a record that is still unsaved is not turned into a write over a damaged record', (t) => {
  const home = freshHome(t);
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay);
  const g = openGuard(home, { now: () => T0 });
  g.locked(); rmSync(inTheWay, { recursive: true });
  writeFileSync(join(home, FILE), '{oops');
  assert.equal(g.claim().ok, false); g.state(); g.mayTry();
  assert.equal(readFileSync(join(home, FILE), 'utf8'), '{oops');
});

test('a refusal that meets an unreadable record is kept as a stop, so the count it could not add to cannot let a third try through', (t) => {
  let failReads = 0;
  const home = freshHome(t);
  standIn(t, 'readFileSync', (real) => (...a) => {
    if (failReads > 0 && String(a[0]).endsWith(FILE)) { failReads -= 1; throw Object.assign(new Error('out of handles'), { code: 'EMFILE' }); }
    return real(...a);
  });
  const g = openGuard(home, { now: () => T0 });
  g.refused({ known: true }); // the disk holds one refusal and no stop
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: null });
  failReads = 1; g.refused({ known: true });
  assert.equal(failReads, 0);
  g.state(); // the next call saves what was kept
  assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).stopped, 'refused');
  assert.deepEqual(openGuard(home, { now: () => T0 + 3600e3 }).claim(), { ok: false, why: 'refused' });
});

test('a try or a good sign-in that meets an unreadable record leaves no stop on disk', (t) => {
  let failReads = 0;
  for (const event of ['tried', 'signedIn']) {
    const home = freshHome(t);
    standIn(t, 'readFileSync', (real) => (...a) => {
      if (failReads > 0 && String(a[0]).endsWith(FILE)) { failReads -= 1; throw Object.assign(new Error('out of handles'), { code: 'EMFILE' }); }
      return real(...a);
    });
    const g = openGuard(home, { now: () => T0 });
    g.refused({ known: true });
    failReads = 1; g[event]();
    assert.equal(failReads, 0, event);
    g.state(); g.mayTry();
    assert.equal(JSON.parse(readFileSync(join(home, FILE), 'utf8')).stopped, null, event);
    assert.equal(openGuard(home, { now: () => T0 + 3600e3 }).mayTry().ok, true, event);
  }
});

test('a closed process never writes its kept record over a damaged one; only clear() does', (t) => {
  const home = freshHome(t);
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay);
  const g = openGuard(home, { now: () => T0 });
  g.tried(); // the write fails: closed, holding a record with no stop
  assert.deepEqual(g.state(), { refused: 0, stopped: 'refused', lastTryAt: T0 });
  rmSync(inTheWay, { recursive: true });
  writeFileSync(join(home, FILE), '{oops');
  g.refused({ known: true }); g.tried(); g.signedIn();
  assert.equal(readFileSync(join(home, FILE), 'utf8'), '{oops');
  assert.deepEqual(openGuard(home, { now: () => T0 + 3600e3 }).mayTry(), { ok: false, why: 'refused', note: GUARD_UNREADABLE });
  assert.equal(g.claim().ok, false);
  assert.equal(readFileSync(join(home, FILE), 'utf8'), '{oops');
  g.clear();
  assert.deepEqual(g.mayTry(), { ok: true });
  assert.deepEqual(openGuard(home, { now: () => T0 + 3600e3 }).mayTry(), { ok: true });
});

test('a closed process keeps a refusal as a stop when the record cannot be read for the moment, so catch-up saves the stop', (t) => {
  let failReads = false;
  const home = freshHome(t);
  standIn(t, 'readFileSync', (real) => (...a) => {
    if (failReads && String(a[0]).endsWith(FILE)) throw Object.assign(new Error('out of handles'), { code: 'EMFILE' });
    return real(...a);
  });
  const inTheWay = join(home, `.${FILE}.${process.pid}.tmp`);
  mkdirSync(inTheWay);
  const g = openGuard(home, { now: () => T0 });
  g.tried(); // the write fails: closed, holding no stop
  rmSync(inTheWay, { recursive: true });
  writeFileSync(join(home, FILE), JSON.stringify({ refused: 1, stopped: null, lastTryAt: null })); // another process's record
  failReads = true; g.refused({ known: true }); failReads = false;
  g.state(); // the next call catches the disk up
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: 'refused', lastTryAt: T0 });
  assert.deepEqual(openGuard(home, { now: () => T0 + 3600e3 }).claim(), { ok: false, why: 'refused' });
});

/** Makes statSync, readFileSync or openSync on the named file fail for the calls numbered from..from+len-1 after arm(). */
function failingFileCalls(t, name, code, from, len, ends = FILE) {
  let armed = false; let n = 0;
  standIn(t, name, (real) => (...a) => {
    if (armed && String(a[0]).endsWith(ends)) { n += 1; if (n >= from && n < from + len) throw Object.assign(new Error('made-up'), { code }); }
    return real(...a);
  });
  return { arm: () => { n = 0; armed = true; }, disarm: () => { armed = false; } };
}
const tmpInTheWay = (home) => join(home, '.' + FILE + '.' + process.pid + '.tmp');

test('two processes that each count a refusal, one of them without the lock, leave the record stopped, not open', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const a = openGuard(home, { now: () => clock }); const b = openGuard(home, { now: () => clock });
  a.tried(); clock += 3600e3;
  writeFileSync(join(home, LOCK), ''); // out of reach for a moment: a keeps its refusal in memory
  a.refused({ known: true });
  rmSync(join(home, LOCK));
  b.refused({ known: true }); // saved over the same record
  assert.deepEqual(a.state(), { refused: 1, stopped: 'refused', lastTryAt: T0 }); // a catches up
  // Two refusals were sent, so nothing may go: not b, not a new process.
  clock += 61e3;
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: 'refused', lastTryAt: T0 });
  assert.deepEqual(b.mayTry(), { ok: false, why: 'refused' });
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'refused' });
  assert.deepEqual(b.claim(), { ok: false, why: 'refused' });
  // Saving the login again still opens everything.
  openGuard(home, { now: () => clock }).clear();
  assert.deepEqual(a.mayTry(), { ok: true });
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: true });
});

test('a closed process that kept only a try, when another process writes, does not invent a stop', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const a = openGuard(home, { now: () => clock }); const b = openGuard(home, { now: () => clock });
  b.tried();
  clock += 1e3; mkdirSync(tmpInTheWay(home)); a.tried(); rmSync(tmpInTheWay(home), { recursive: true }); // a keeps a try it could not save
  clock += 4e3; b.tried(); b.refused({ known: true }); // a different size, so the change is seen on any file system
  a.state();
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: T0 + 5e3 });
});

// Kept on purpose: the stop is saved even though only one refusal was sent and it was saved. Narrowing the
// rule to a refusal this process never saved was tried and let a third refused sign-in out, so the broad rule stays.
test('a refusal that was saved, then another process\'s later record with a refusal, still leaves a stop (kept on purpose)', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const a = openGuard(home, { now: () => clock }); const b = openGuard(home, { now: () => clock });
  a.refused({ known: true }); // one wrong password, saved
  mkdirSync(tmpInTheWay(home)); clock += 1e3; a.tried(); rmSync(tmpInTheWay(home), { recursive: true }); // a closes on a try it could not save
  clock += 4e3; b.tried(); // another process writes a newer record that still counts the one refusal
  a.state(); // a looks and catches up
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: 'refused', lastTryAt: T0 + 5e3 });
  clock += 61e3;
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'refused' });
});

test('the login saved again and then a good sign-in leaves no stop behind for a process that kept a refusal', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const monitor = openGuard(home, { now: () => clock }); const command = openGuard(home, { now: () => clock });
  mkdirSync(tmpInTheWay(home)); monitor.refused({ known: true }); rmSync(tmpInTheWay(home), { recursive: true }); // closed, holding one refusal
  command.clear(); // netmon router-login
  command.tried(); command.signedIn(); // netmon router-check --sign-in, signed in correctly before the monitor looks
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 0, stopped: null, lastTryAt: T0 });
  assert.deepEqual(monitor.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED }); // this process stays closed
  // The shut process carries its refusal into the new login's record, and puts no stop on it for the others.
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: T0 });
  clock += 61e3;
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: true });
});

test('a stop that could only be kept in memory is saved by a later look, also when the lock is out of reach for a moment', (t) => {
  let clock = T0; let busy = 0;
  const home = freshHome(t);
  standIn(t, 'openSync', (real) => (...a) => {
    if (busy > 0 && String(a[0]).endsWith(LOCK)) { busy -= 1; throw Object.assign(new Error('made-up'), { code: 'EEXIST' }); }
    return real(...a);
  });
  const g0 = openGuard(home, { now: () => clock });
  g0.refused({ known: true }); // saved: one refusal
  mkdirSync(tmpInTheWay(home)); g0.refused({ known: true }); rmSync(tmpInTheWay(home), { recursive: true }); // the stop is only in memory
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: null });
  busy = 5; // the lock is held by someone else for about 150 ms
  assert.equal(g0.state().stopped, 'refused');
  assert.equal(busy, 0); // the look waited for it, and did not give up at once
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 2, stopped: 'refused', lastTryAt: null });
  clock += 3600e3;
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'refused' });
});

test('a stop that could only be kept in memory is saved by a look that cannot read the record\'s details', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const failing = failingFileCalls(t, 'statSync', 'EPERM', 1, 99);
  const g0 = openGuard(home, { now: () => clock });
  mkdirSync(tmpInTheWay(home)); g0.refused({ known: false }); rmSync(tmpInTheWay(home), { recursive: true }); // a stop, only in memory
  assert.equal(existsSync(join(home, FILE)), false);
  failing.arm(); assert.equal(g0.state().stopped, 'refused'); failing.disarm();
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: 'refused', lastTryAt: null });
  clock += 3600e3;
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'refused' });
});

test('a look whose read fails keeps what it holds and saves it on a later look', (t) => {
  let clock = T0;
  const home = freshHome(t);
  const g0 = openGuard(home, { now: () => clock });
  mkdirSync(tmpInTheWay(home)); g0.refused({ known: false }); rmSync(tmpInTheWay(home), { recursive: true });
  const failing = failingFileCalls(t, 'readFileSync', 'EMFILE', 1, 6);
  failing.arm(); assert.equal(g0.state().stopped, 'refused'); failing.disarm();
  assert.equal(g0.mayTry().ok, false); // still closed, and now the read works: the stop is saved
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: 'refused', lastTryAt: null });
  clock += 3600e3;
  assert.deepEqual(openGuard(home, { now: () => clock }).mayTry(), { ok: false, why: 'refused' });
});

test('today\'s behaviour, kept on purpose (case 2): a look that cannot read the record\'s details twice writes the old stop over a login saved again', (t) => {
  // This undoes the saved login, and it cannot be fixed without risk: when the details cannot be read, a record that is empty
  // may be the new login or the old empty record the unsaved stop was never written over, and only the second must be stopped.
  // The owner saves the login again once more. Writing nothing instead could let a third wrong password go.
  const home = freshHome(t);
  const failing = failingFileCalls(t, 'statSync', 'EPERM', 1, 2);
  const g = openGuard(home, { now: () => T0 });
  g.refused({ known: true });
  mkdirSync(tmpInTheWay(home)); g.refused({ known: true }); rmSync(tmpInTheWay(home), { recursive: true }); // closed, keeps two refusals
  openGuard(home).clear();
  failing.arm();
  assert.equal(g.mayTry().ok, false);
  failing.disarm();
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 2, stopped: 'refused', lastTryAt: null });
  openGuard(home).clear(); // saved once more: now it opens
  assert.deepEqual(g.mayTry(), { ok: true });
});

test('today\'s behaviour, kept on purpose (case 3): a look waits for the lock while it holds what the record lacks, and answers stop', (t) => {
  // A look that gives up at once could leave a stop or a refusal unsaved, and then another process or a restart can go.
  let asks = 0;
  const home = freshHome(t);
  standIn(t, 'openSync', (real) => (...a) => { if (String(a[0]).endsWith(LOCK)) asks += 1; return real(...a); });
  const g = openGuard(home, { now: () => T0 });
  mkdirSync(tmpInTheWay(home)); g.refused({ known: true }); rmSync(tmpInTheWay(home), { recursive: true });
  writeFileSync(join(home, LOCK), ''); // out of reach
  asks = 0;
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.ok(asks > 1, 'asked ' + asks + ' times');
  assert.equal(g.state().refused, 1);
  assert.equal(existsSync(join(home, FILE)), false); // nothing is written without the lock
});

test('a look that finds a stale lock removes it and goes on', (t) => {
  const home = freshHome(t);
  const g = openGuard(home, { now: () => T0 });
  mkdirSync(tmpInTheWay(home)); g.refused({ known: true }); rmSync(tmpInTheWay(home), { recursive: true });
  const lock = join(home, LOCK); writeFileSync(lock, '');
  const old = new Date(Date.now() - 60e3); utimesSync(lock, old, old);
  assert.deepEqual(g.mayTry(), { ok: false, why: 'refused', note: GUARD_UNSAVED });
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), 'utf8')), { refused: 1, stopped: null, lastTryAt: null });
  assert.equal(existsSync(lock), false);
});
