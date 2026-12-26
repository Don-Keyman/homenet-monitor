// The keeper run for real, in child processes of its own, with stand-ins for the monitor. Nothing here reaches a router or a gateway:
// a monitor started here has every reader off. Every process a test starts has exited before the test ends, and every temporary folder
// is removed afterwards with nothing in it open.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeToken, writeLicence, licenceState, recordExists, removeLicence, KEEPER_RECORD } from '../src/keeper-files.js';

const SRC = (f) => pathToFileURL(fileURLToPath(new URL('../src/' + f, import.meta.url))).href;
const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const KIDS = new WeakMap();
const kids = (t) => { if (!KIDS.has(t)) KIDS.set(t, []); return KIDS.get(t); };
/** Ends every child of the test that is still running, and waits for each to be gone. */
const endKids = async (t) => { for (const k of kids(t)) if (k.child.exitCode === null && k.child.signalCode === null) { k.child.kill(); await k.raw; } };
const bounded = (promise, message, ms = 20000) => { let timer; return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer)); };
const folder = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-keep-')); t.after(async () => { await endKids(t); rmSync(d, { recursive: true, force: true }); }); return d; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 15000) => { for (let i = 0; i < ms / 20 && !fn(); i++) await sleep(20); return fn(); };
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const YEAR = 365 * 24 * 3600e3;
/** A made-up time from the test's own clock, far from any real one. */
const BASE = 1_700_000_000_000;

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

test('the real wait, run on its own for a second and a half with the real timer, finishes, prints and exits 0', () => {
  const code = 'import { waitUnlessAsked } from ' + JSON.stringify(SRC('keeper-files.js')) + ';\n'
    + 'const t = Date.now(); await waitUnlessAsked(1500, { asked: () => false, pollMs: 500 }); console.log("done " + (Date.now() - t >= 1400));';
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), 'done true');
});

/**
 * The real keeper run (runKeep) in a child of its own, over a stand-in monitor that ends with the codes it is given, one per run (the last one repeats).
 * \`name\` lets two keepers share one data folder; \`waitMs\` is the made-up wait (a test-only option of runKeep).
 */
function keeperRig(t, { home = folder(t), name = 'a', endsWith = ['1', '0'], waitMs = 1500 } = {}) {
  const count = join(home, 'count-' + name + '.txt');
  const monitor = join(home, 'monitor-' + name + '.cjs');
  writeFileSync(monitor, 'const fs = require("node:fs"); fs.appendFileSync(' + JSON.stringify(count) + ', "x"); const n = fs.readFileSync(' + JSON.stringify(count) + ', "utf8").length;\n'
    + 'process.exit(Number(' + JSON.stringify(endsWith) + '[Math.min(n, ' + endsWith.length + ') - 1]));');
  const runner = join(home, 'runner-' + name + '.mjs');
  writeFileSync(runner, 'import { runKeep } from ' + JSON.stringify(SRC('keep-run.js')) + ';\n'
    + 'const r = await runKeep({ home: ' + JSON.stringify(home) + ', host: "127.0.0.1", port: 1, script: ' + JSON.stringify(monitor) + ', stdio: "ignore", portBusy: async () => false, scaleWait: () => ' + waitMs + ', pollMs: 100 });\n'
    + 'console.log(r);');
  const k = track(t, spawn(process.execPath, [runner], { stdio: ['ignore', 'pipe', 'pipe'] }));
  const runs = () => (existsSync(count) ? readFileSync(count, 'utf8').length : 0);
  const errLog = () => (existsSync(join(home, 'netmon.err.log')) ? readFileSync(join(home, 'netmon.err.log'), 'utf8') : '');
  return { home, ...k, runs, errLog };
}

test('the real keep: the first monitor ends with 1, the keeper stays alive through its wait with its record, then starts a second, which ends with 0 and ends the keeper', async (t) => {
  const k = keeperRig(t);
  assert.ok(await until(() => k.runs() === 1), 'the first monitor ran');
  await sleep(300); // well inside the wait of 1.5 seconds
  assert.equal(k.child.exitCode, null, 'the keeper is still alive during its wait');
  assert.equal(k.runs(), 1);
  assert.ok(recordExists(k.home), 'its record is there');
  assert.match(k.errLog(), /Home network monitor ended with exit code 1\. Starting it again in 5 minutes/);
  assert.equal(await k.ended, 0);
  assert.equal(k.runs(), 2, 'the second monitor was started');
  assert.equal(k.out().trim(), 'stopped');
  assert.equal(recordExists(k.home), false, 'the record is removed when the keeper ends');
});

test('a record left behind (any token, any time, also from years ago) does not stop a hidden start: the new keeper replaces it', async (t) => {
  for (const left of [{ token: makeToken(), startedAt: new Date(BASE - 8 * YEAR).toISOString() }, { token: makeToken(), startedAt: new Date(BASE + 8 * YEAR).toISOString() }, 'junk']) {
    const home = folder(t);
    writeFileSync(join(home, KEEPER_RECORD), typeof left === 'string' ? left : JSON.stringify(left));
    const k = keeperRig(t, { home, endsWith: ['0'] });
    assert.equal(await k.ended, 0);
    assert.equal(k.runs(), 1, 'the monitor was started');
    assert.equal(k.out().trim(), 'stopped');
    assert.equal(recordExists(home), false);
  }
});

test('two keepers: the first is waiting, the second starts, the first ends at its next look with the newer-keeper line and starts nothing, and the second keeps its record', async (t) => {
  const home = folder(t);
  const first = keeperRig(t, { home, name: 'one', endsWith: ['1'], waitMs: 8000 });
  assert.ok(await until(() => first.runs() === 1)); await sleep(300);
  assert.equal(first.child.exitCode, null);
  const second = keeperRig(t, { home, name: 'two', endsWith: ['1'], waitMs: 8000 });
  assert.ok(await until(() => second.runs() === 1));
  assert.equal(await first.ended, 0);
  assert.equal(first.out().trim(), 'replaced');
  assert.equal(first.runs(), 1, 'the first started nothing more');
  assert.match(first.errLog(), /a newer keeper took over, so this one ends and starts nothing/);
  assert.equal(second.child.exitCode, null, 'the second is still waiting');
  assert.ok(recordExists(home), "the second keeper's record is still there");
  removeLicence(home); // netmon stop: now the second ends too
  assert.equal(await second.ended, 0); assert.equal(second.out().trim(), 'told-to-stop');
  assert.equal(second.runs(), 1);
});

test('stop during a wait: the record is gone, the keeper ends with the told-to-stop line, and no second start follows', async (t) => {
  const k = keeperRig(t, { endsWith: ['1'], waitMs: 8000 });
  assert.ok(await until(() => k.runs() === 1)); await sleep(200);
  const r = spawnSync(process.execPath, [NETMON, 'stop', '--port', String(await freePort())], { env: { ...process.env, NETMON_HOME: k.home }, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.stdout.trim(), 'The page did not answer. The monitor was set to be kept running and that has been called off; a monitor that is still running stops by itself within a minute.');
  assert.equal(await k.ended, 0);
  assert.equal(k.runs(), 1); assert.equal(k.out().trim(), 'told-to-stop');
  assert.match(k.errLog(), /it was told to stop/);
  assert.equal(recordExists(k.home), false, 'and it was not written again');
});

test('stop when nothing runs and no record is there says so', async (t) => {
  const home = folder(t);
  const r = spawnSync(process.execPath, [NETMON, 'stop', '--port', String(await freePort())], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.stdout.trim(), 'The monitor is not running.');
});

test('the real keep: a monitor that ends with 0 ends the keeper at once and starts nothing more', async (t) => {
  const k = keeperRig(t, { endsWith: ['0'] });
  assert.equal(await k.ended, 0);
  assert.equal(k.runs(), 1); assert.equal(k.out().trim(), 'stopped');
  assert.equal(recordExists(k.home), false);
});

/** A home with every reader off, so that a real monitor started in it reaches nothing outside this computer. */
function quietHome(t) {
  const home = folder(t);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false } }));
  return home;
}
const monitorIn = (t, home, port, env = {}) => track(t, spawn(process.execPath, [NETMON, 'start', '--port', String(port)], { env: { ...process.env, NETMON_HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }));
const pageStop = (port) => fetch('http://127.0.0.1:' + port + '/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) });

test('a monitor started by a keeper whose record is missing, or holds another token, exits 0 after binding and starts nothing', async (t) => {
  for (const setup of [(home) => {}, (home) => writeLicence(home, makeToken())]) {
    const home = quietHome(t); setup(home);
    const m = monitorIn(t, home, await freePort(), { NETMON_KEPT: makeToken() });
    assert.equal(await m.ended, 0, m.out());
    assert.doesNotMatch(m.out(), /is running/);
    assert.deepEqual(readdirSync(home).filter((n) => /guard/.test(n)), [], 'no sign-in record was made');
  }
});

test('a monitor started with its own token in the record starts; asked to stop (the page\'s stop) it gives up the record and exits 0', async (t) => {
  const home = quietHome(t); const port = await freePort(); const tok = makeToken();
  writeLicence(home, tok);
  const m = monitorIn(t, home, port, { NETMON_KEPT: tok });
  assert.ok(await until(() => /is running/.test(m.out())), 'it started: ' + m.out());
  assert.equal(licenceState(home, tok), 'mine');
  assert.equal((await pageStop(port)).status, 200);
  assert.equal(await m.ended, 0);
  assert.equal(recordExists(home), false, 'the record is gone');
});

test('a plain start with no record starts, and with a record refuses and says to run netmon stop; after netmon stop it starts', async (t) => {
  const home = quietHome(t); const port = await freePort();
  writeLicence(home, makeToken());
  const refused = spawnSync(process.execPath, [NETMON, 'start', '--port', String(port)], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000 });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /set to be kept running hidden and could start during this\. Run node \S*netmon\.js stop first\./);
  assert.ok(recordExists(home), 'it left the record alone');
  const stopped = spawnSync(process.execPath, [NETMON, 'stop', '--port', String(port)], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000 });
  assert.match(stopped.stdout, /called off/);
  const m = monitorIn(t, home, port);
  assert.ok(await until(() => /is running/.test(m.out())), 'it started: ' + m.out());
  assert.equal((await pageStop(port)).status, 200);
  assert.equal(await m.ended, 0);
});

test('router-check --sign-in and router-capture refuse while a record exists, touch nothing, and no longer refuse after netmon stop', async (t) => {
  for (const args of [['router-check', '--sign-in'], ['router-capture']]) {
    const home = quietHome(t); const port = String(await freePort());
    writeLicence(home, makeToken());
    const env = { ...process.env, NETMON_HOME: home };
    const before = readdirSync(home).sort();
    const r = spawnSync(process.execPath, [NETMON, ...args], { env, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /set to be kept running hidden and could start during this\. Run node \S*netmon\.js stop first\./);
    assert.deepEqual(readdirSync(home).sort(), before, 'nothing written');
    spawnSync(process.execPath, [NETMON, 'stop', '--port', port], { env, encoding: 'utf8', timeout: 20000 });
    const after = spawnSync(process.execPath, [NETMON, ...args, '--port', port], { env, encoding: 'utf8', timeout: 20000 });
    assert.doesNotMatch(after.stderr, /kept running hidden/, args.join(' '));
  }
});
