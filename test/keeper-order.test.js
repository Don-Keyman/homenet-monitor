// A stop that was asked for stays stopped, in every order. Real runs in child processes with stand-ins; nothing here reaches a router or a gateway:
// every monitor a test starts has its readers off in a temporary config.json, listens on a free port and is ended before the test ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeToken, writeLicence, recordExists, removeLicence, removeLicenceIf, launchKeeper, watchLicence, KEEPER_RECORD } from '../src/keeper-files.js';

const SRC = (f) => pathToFileURL(fileURLToPath(new URL('../src/' + f, import.meta.url))).href;
const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const KIDS = new WeakMap();
const kids = (t) => { if (!KIDS.has(t)) KIDS.set(t, []); return KIDS.get(t); };
/** Ends every child of the test that is still running, and waits for each to be gone. */
const endKids = async (t) => { for (const k of kids(t)) if (k.child.exitCode === null && k.child.signalCode === null) { k.child.kill(); await k.raw; } };
const bounded = (promise, message, ms = 20000) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer)); };
const folder = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-order-')); t.after(async () => { await endKids(t); rmSync(d, { recursive: true, force: true }); }); return d; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 15000) => { for (let i = 0; i < ms / 20 && !fn(); i++) await sleep(20); return fn(); };
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const quietHome = (t) => { const d = folder(t); writeFileSync(join(d, 'config.json'), JSON.stringify({ pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false } })); return d; };
const heldBy = (home) => { try { return JSON.parse(readFileSync(join(home, KEEPER_RECORD), 'utf8')).token; } catch { return null; } };
const pageStop = (port) => fetch('http://127.0.0.1:' + port + '/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) });
const run = (home, ...args) => spawnSync(process.execPath, [NETMON, ...args], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 30000 });

/**
 * A child process to be ended at the end of the test if it is still there. The folder's clean-up (see folder above) ends every child first and
 * only then removes the folder, whatever order the clean-ups were registered in, so nothing has the folder open when it is removed (Windows).
 * `ended` gives up after 20 seconds with a plain message, so a child that never ends fails its test instead of hanging the run.
 */
function track(t, child) {
  let out = ''; child.stdout?.on('data', (c) => { out += c; }); child.stderr?.on('data', (c) => { out += c; });
  const raw = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  kids(t).push({ child, raw });
  return { child, ended: bounded(raw, 'a process did not end within 20 seconds'), out: () => out };
}

/** A stand-in keeper script: waits `delayMs` (the held-back window), then runs the real keeper over a stand-in monitor that counts its starts. */
function standInKeeper(home, delayMs) {
  const count = join(home, 'count-held.txt');
  const monitor = join(home, 'monitor-held.cjs');
  writeFileSync(monitor, 'require("node:fs").appendFileSync(' + JSON.stringify(count) + ', "x"); process.exit(1);');
  const runner = join(home, 'runner-held.mjs');
  writeFileSync(runner, 'import { runKeep } from ' + JSON.stringify(SRC('keep-run.js')) + ';\n'
    + 'await new Promise((r) => setTimeout(r, ' + delayMs + '));\n'
    + 'const r = await runKeep({ home: ' + JSON.stringify(home) + ', host: "127.0.0.1", port: 1, script: ' + JSON.stringify(monitor) + ', stdio: "ignore", portBusy: async () => false, scaleWait: () => 4000, pollMs: 100 });\n'
    + 'console.log(r);');
  return { runner, count, started: () => existsSync(count) };
}

test('start --background then stop at once: the licence is there before the keeper has started, a stop finds it, the monitor never starts', async (t) => {
  const home = quietHome(t); const s = standInKeeper(home, 3500);
  const out = openSync(join(home, 'keeper-out.txt'), 'a'); const err = openSync(join(home, 'netmon.err.log'), 'a');
  const child = launchKeeper({ home, script: s.runner, cwd: home, stdio: ['ignore', out, err] });
  closeSync(out); closeSync(err);
  child.ref(); // launchKeeper lets go of it, as the real command does; the test waits for it
  const raw = new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  kids(t).push({ child, raw });
  const ended = bounded(raw, 'the keeper did not end within 20 seconds');
  assert.ok(recordExists(home), 'the licence was written before the keeper ran');
  assert.equal(process.env.NETMON_KEPT, undefined, 'and the caller\'s own environment is as it was');
  const port = String(await freePort());
  // In the held-back window everything that must not run while a keeper is about to start the monitor refuses.
  const refusal = /set to be kept running hidden and could start during this\. Run node \S*netmon\.js stop first\./;
  for (const args of [['start', '--port', port], ['router-check', '--sign-in'], ['router-capture']]) {
    const r = run(home, ...args);
    assert.equal(r.status, 1, args.join(' ')); assert.match(r.stderr, refusal, args.join(' '));
  }
  assert.ok(recordExists(home), 'the refusals left the licence alone');
  const stopped = run(home, 'stop', '--port', port);
  assert.match(stopped.stdout, /The page did not answer\. The monitor was set to be kept running and that has been called off/);
  assert.equal(recordExists(home), false);
  assert.equal(await ended, 0);
  assert.equal(s.started(), false, 'the monitor never started');
  assert.match(readFileSync(join(home, 'keeper-out.txt'), 'utf8'), /told-to-stop/);
  assert.match(readFileSync(join(home, 'netmon.err.log'), 'utf8'), /it was told to stop/);
  assert.equal(recordExists(home), false, 'and the keeper wrote nothing');
});

test('a keeper started with a token that is not in the file (or with no file) starts nothing and writes nothing', async (t) => {
  for (const setup of [() => {}, (home) => writeLicence(home, makeToken())]) {
    const home = quietHome(t); setup(home); const before = heldBy(home);
    const s = standInKeeper(home, 100);
    const k = track(t, spawn(process.execPath, [s.runner], { env: { ...process.env, NETMON_KEPT: makeToken() }, stdio: ['ignore', 'pipe', 'pipe'] }));
    assert.equal(await k.ended, 0);
    assert.equal(s.started(), false);
    assert.match(k.out(), /told-to-stop|replaced/);
    assert.equal(heldBy(home), before, 'the file is as it was');
  }
});

test('launchKeeper: a licence that cannot be written starts nothing; a keeper that cannot be started gives the licence back', (t) => {
  const home = folder(t);
  assert.throws(() => launchKeeper({ home, script: 'x.js', stdio: 'ignore', write: () => false }), /could not be written in the data folder, so nothing was started/);
  assert.equal(recordExists(home), false);
  assert.throws(() => launchKeeper({ home, script: 'x.js', cwd: join(home, 'no-such-folder'), stdio: 'ignore' }), /keeper could not be started/);
  assert.equal(recordExists(home), false, 'the licence was removed again');
  assert.equal(process.env.NETMON_KEPT, undefined);
});

test('start --background with a data folder it cannot write to says so in one sentence, exits 1 and starts nothing', async (t) => {
  const home = folder(t); const port = await freePort();
  mkdirSync(join(home, KEEPER_RECORD)); writeFileSync(join(home, KEEPER_RECORD, 'x'), 'x'); // a folder where the file should go: the rename cannot work
  const r = run(home, 'start', '--background', '--port', String(port));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /could not be written in the data folder, so nothing was started/);
  assert.equal(r.stdout, '');
});

test('removeLicenceIf leaves a file it cannot read; removeLicence says whether the file is gone and tries again first', (t) => {
  const home = folder(t); const mine = makeToken();
  mkdirSync(join(home, KEEPER_RECORD)); writeFileSync(join(home, KEEPER_RECORD, 'x'), 'x'); // a read of this fails
  removeLicenceIf(home, mine, { rm: () => { assert.fail('it must not try to remove what it could not read'); }, pause: () => {} });
  assert.ok(existsSync(join(home, KEEPER_RECORD)));
  rmSync(join(home, KEEPER_RECORD), { recursive: true });
  writeLicence(home, mine);
  let tries = 0; const pauses = [];
  assert.equal(removeLicence(home, { rm: (f, o) => { if (++tries < 3) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); rmSync(f, o); }, pause: (ms) => pauses.push(ms) }), true);
  assert.equal(tries, 3); assert.deepEqual(pauses, [50, 50]);
  writeLicence(home, mine); tries = 0;
  assert.equal(removeLicence(home, { rm: () => { tries++; throw new Error('busy'); }, pause: () => {} }), false);
  assert.equal(tries, 40); assert.ok(recordExists(home));
});

test('stop with a file that cannot be removed says so in one plain sentence, names the folder and exits 1', async (t) => {
  const home = folder(t);
  mkdirSync(join(home, KEEPER_RECORD)); writeFileSync(join(home, KEEPER_RECORD, 'x'), 'x');
  const r = run(home, 'stop', '--port', String(await freePort()));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^The page did not answer and keeper\.json could not be removed, so a monitor may still be running or be started again\. It is in /);
  assert.doesNotMatch(r.stdout, /told to stop|called off/);
  assert.ok(r.stdout.includes(home));
});

test('stop when the page answered but the file cannot be removed says Stopped, then that the file stays, names the folder and exits 1', async (t) => {
  const home = quietHome(t); const port = await freePort(); const tok = makeToken();
  mkdirSync(join(home, KEEPER_RECORD)); writeFileSync(join(home, KEEPER_RECORD, 'x'), 'x'); // read fails, so the monitor counts it as held
  const m = track(t, spawn(process.execPath, [NETMON, 'start', '--port', String(port)], { env: { ...process.env, NETMON_HOME: home, NETMON_KEPT: tok }, stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.ok(await until(() => /is running/.test(m.out())), 'it started: ' + m.out());
  const r = run(home, 'stop', '--port', String(port));
  assert.equal(r.status, 1);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], 'Stopped.');
  assert.match(lines[1], /^keeper\.json could not be removed, so the monitor may be started again\. It is in /);
  assert.ok(r.stdout.includes(home));
  assert.equal(await m.ended, 0);
});

test('watchLicence: calls once when the file is gone or holds another token, never for a file it cannot read, and its timer does not keep the process alive', (t) => {
  const home = folder(t); const mine = makeToken(); writeLicence(home, mine);
  let tick = null; let cleared = 0; let lost = 0; let unrefed = false;
  const setTimer = (fn) => { tick = fn; return { unref: () => { unrefed = true; } }; };
  watchLicence(home, mine, () => { lost++; }, { everyMs: 60000, setTimer, clearTimer: () => { cleared++; } });
  assert.ok(unrefed); tick(); assert.equal(lost, 0);
  rmSync(join(home, KEEPER_RECORD)); mkdirSync(join(home, KEEPER_RECORD)); writeFileSync(join(home, KEEPER_RECORD, 'x'), 'x'); tick(); assert.equal(lost, 0, 'unreadable counts as held');
  rmSync(join(home, KEEPER_RECORD), { recursive: true }); tick(); assert.equal(lost, 1); assert.equal(cleared, 1);
  writeLicence(home, mine); watchLicence(home, mine, () => { lost++; }, { setTimer, clearTimer: () => {} }); writeLicence(home, makeToken()); tick(); assert.equal(lost, 2);
});

/** A kept monitor in a child of its own: the same wiring as `netmon start` under a keeper (src/kept.js), with a short look. */
function keptMonitor(t, home, port, token, lookMs) {
  const runner = join(home, 'kept-' + port + '.mjs');
  writeFileSync(runner, 'import { loadConfig } from ' + JSON.stringify(SRC('config.js')) + ';\n'
    + 'import { createApp } from ' + JSON.stringify(SRC('app.js')) + ';\n'
    + 'import { createServer } from ' + JSON.stringify(SRC('server.js')) + ';\n'
    + 'import { keptRun } from ' + JSON.stringify(SRC('kept.js')) + ';\n'
    + 'const cfg = loadConfig(); const app = createApp({ config: cfg });\n'
    + 'const k = keptRun({ app, home: cfg.home, token: ' + JSON.stringify(token) + ', lookMs: ' + lookMs + ', buildWeb: (onStop) => createServer(app, { port: ' + port + ', bind: "127.0.0.1", onStop }) });\n'
    + 'const bound = await k.run(); if (bound !== null) console.log("is running");');
  return track(t, spawn(process.execPath, [runner], { env: { ...process.env, NETMON_HOME: home, NETMON_KEPT: token }, stdio: ['ignore', 'pipe', 'pipe'] }));
}
/** Keeper B over a stand-in monitor that ends with the given codes, one per run (the last repeats). */
function keeperB(t, home, endsWith, waitMs) {
  const count = join(home, 'count-b.txt'); const monitor = join(home, 'monitor-b.cjs');
  writeFileSync(monitor, 'const fs = require("node:fs"); fs.appendFileSync(' + JSON.stringify(count) + ', "x"); const n = fs.readFileSync(' + JSON.stringify(count) + ', "utf8").length;\n'
    + 'process.exit(Number(' + JSON.stringify(endsWith) + '[Math.min(n, ' + endsWith.length + ') - 1]));');
  const runner = join(home, 'runner-b.mjs');
  writeFileSync(runner, 'import { runKeep } from ' + JSON.stringify(SRC('keep-run.js')) + ';\n'
    + 'console.log(await runKeep({ home: ' + JSON.stringify(home) + ', host: "127.0.0.1", port: 1, script: ' + JSON.stringify(monitor) + ', stdio: "ignore", portBusy: async () => false, scaleWait: () => ' + waitMs + ', pollMs: 100 }));');
  const k = track(t, spawn(process.execPath, [runner], { env: { ...process.env, NETMON_KEPT: '' }, stdio: ['ignore', 'pipe', 'pipe'] }));
  return { ...k, runs: () => (existsSync(count) ? readFileSync(count, 'utf8').length : 0) };
}
/** Keeper A's monitor is running; keeper B then takes the licence over it and its own monitor keeps failing. */
async function twoKeepers(t, { lookMs, endsWith = ['1'], waitMs = 4000 }) {
  const home = quietHome(t); const port = await freePort(); const tokA = makeToken();
  writeLicence(home, tokA);
  const a = keptMonitor(t, home, port, tokA, lookMs);
  assert.ok(await until(() => /is running/.test(a.out())), 'A is running: ' + a.out());
  const b = keeperB(t, home, endsWith, waitMs);
  assert.ok(await until(() => b.runs() === 1), 'B tried once');
  assert.notEqual(heldBy(home), tokA, 'B holds the licence');
  return { home, port, tokA, a, b };
}

test('two hidden starts: the page\'s stop on A\'s monitor removes the file though B holds it, A ends 0, B ends told-to-stop and nothing starts again', async (t) => {
  const { home, port, a, b } = await twoKeepers(t, { lookMs: 600000 });
  assert.equal((await pageStop(port)).status, 200);
  assert.equal(await a.ended, 0);
  assert.equal(await b.ended, 0);
  assert.equal(b.out().trim(), 'told-to-stop');
  assert.equal(b.runs(), 1, 'B started nothing more');
  assert.equal(recordExists(home), false);
});

test('two hidden starts, no stop: A\'s monitor ends itself 0 at its look, B\'s file stays, and B\'s next try starts its monitor', async (t) => {
  const { home, tokA, a, b } = await twoKeepers(t, { lookMs: 300, endsWith: ['1', '0'] });
  assert.equal(await a.ended, 0);
  assert.ok(recordExists(home), 'the file is not removed');
  assert.notEqual(heldBy(home), tokA);
  assert.equal(await b.ended, 0);
  assert.equal(b.runs(), 2, 'B started its monitor on its next try');
  assert.equal(b.out().trim(), 'stopped');
});

test('a kept monitor whose file is removed by hand stops itself at its next look, 0, and the file is not written again', async (t) => {
  const home = quietHome(t); const tok = makeToken(); writeLicence(home, tok);
  const a = keptMonitor(t, home, await freePort(), tok, 300);
  assert.ok(await until(() => /is running/.test(a.out())), a.out());
  removeLicence(home);
  assert.equal(await a.ended, 0);
  assert.equal(recordExists(home), false);
});

test('a monitor a keeper started keeps running when its output cannot be written; a plain one exits 0 as before', async (t) => {
  const start = (home, port, env) => { const m = track(t, spawn(process.execPath, [NETMON, 'start', '--port', String(port)], { env: { ...process.env, NETMON_HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })); m.child.stdout.destroy(); return m; };
  { // kept
    const home = quietHome(t); const port = await freePort(); const tok = makeToken(); writeLicence(home, tok);
    const m = start(home, port, { NETMON_KEPT: tok });
    const answers = async () => { try { await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(2000) }); return true; } catch { return false; } };
    let up = false; for (let i = 0; i < 300 && !up; i++) { up = await answers(); if (!up) await sleep(50); }
    assert.ok(up, 'it is up');
    await sleep(700);
    assert.equal(m.child.exitCode, null, 'it kept running');
    assert.equal((await pageStop(port)).status, 200);
    assert.equal(await m.ended, 0);
  }
  { // plain
    const home = quietHome(t); const m = start(home, await freePort(), {});
    assert.equal(await m.ended, 0);
  }
});
