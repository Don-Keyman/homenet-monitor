// The keeper's files in the data folder, the real "start and wait for the end" against a tiny made-up script, and the stop words.
// Every temporary folder is removed after the test, with nothing in it still open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runKeeper } from '../src/keeper.js';
import { makeToken, writeLicence, licenceState, recordExists, startedWith, launchKeeper, removeLicence, removeLicenceIf, keeperRefusal, logLine, carryArgs, runChild, waitUnlessAsked, KEEPER_RECORD } from '../src/keeper-files.js';

const folder = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-keeper-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const script = (dir, name, body) => { const f = join(dir, name); writeFileSync(f, body); return f; };

const NOW = 1_700_000_000_000; const YEAR = 365 * 24 * 3600e3; // the test's own clock, far from any real time

test('the licence holds a random token and a time for a reader, and nothing else; writing replaces what is there', (t) => {
  const d = folder(t); const tok = makeToken(); const other = makeToken();
  assert.match(tok, /^[0-9a-f]{32}$/); assert.notEqual(tok, other);
  assert.equal(recordExists(d), false); assert.equal(licenceState(d, tok), 'gone');
  assert.equal(writeLicence(d, tok, () => NOW), true);
  const rec = JSON.parse(readFileSync(join(d, KEEPER_RECORD), 'utf8'));
  assert.deepEqual(Object.keys(rec).sort(), ['startedAt', 'token']);
  assert.equal(rec.token, tok); assert.equal(rec.startedAt, new Date(NOW).toISOString());
  assert.deepEqual(readdirSync(d), [KEEPER_RECORD], 'no temporary file left');
  assert.equal(licenceState(d, tok), 'mine'); assert.equal(licenceState(d, other), 'other');
  assert.equal(writeLicence(d, other, () => NOW), true);
  assert.equal(licenceState(d, tok), 'other', 'a newer keeper took over'); assert.equal(licenceState(d, other), 'mine');
});

test('a record left behind, with any token and any time, is simply written over', (t) => {
  const d = folder(t);
  for (const text of [JSON.stringify({ token: makeToken(), startedAt: new Date(NOW - 5 * YEAR).toISOString() }), JSON.stringify({ token: makeToken(), startedAt: new Date(NOW + 5 * YEAR).toISOString() }), '', 'not json', '[]', 'null', '{"pid":7}']) {
    writeFileSync(join(d, KEEPER_RECORD), text);
    const tok = makeToken();
    assert.equal(writeLicence(d, tok), true, text);
    assert.equal(licenceState(d, tok), 'mine', text);
  }
});

test('the time in the record decides nothing: a year ahead or a year back, the licence stands', (t) => {
  const d = folder(t); const tok = makeToken();
  for (const when of [NOW - YEAR, NOW + YEAR, NOW]) { writeLicence(d, tok, () => when); assert.equal(licenceState(d, tok), 'mine'); }
});

test('a damaged record is held by another; a record that cannot be written to counts as not written', (t) => {
  const d = folder(t); const tok = makeToken();
  for (const text of ['', 'not json', '[]', 'null', '{"token":7}']) { writeFileSync(join(d, KEEPER_RECORD), text); assert.equal(licenceState(d, tok), 'other', text); }
  const file = join(d, 'a-file'); writeFileSync(file, 'x');
  assert.equal(writeLicence(join(file, 'inside'), tok), false);
});

test('writing the licence: a rename that fails three times with EPERM and then works is retried', (t) => {
  const d = folder(t); const tok = makeToken(); const other = makeToken();
  writeLicence(d, other);
  let fails = 3; const pauses = []; let calls = 0;
  const rename = (from, to) => { calls++; if (fails-- > 0) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } renameSync(from, to); };
  assert.equal(writeLicence(d, tok, Date.now, { rename, pause: (ms) => pauses.push(ms) }), true);
  assert.equal(calls, 4); assert.deepEqual(pauses, [50, 50, 50]);
  assert.equal(licenceState(d, tok), 'mine');
  assert.deepEqual(readdirSync(d), [KEEPER_RECORD], 'the temporary file is gone');
});

test('writing the licence: a rename that always fails gives up at the limit, leaves the old file, and removes the temporary one', (t) => {
  const d = folder(t); const tok = makeToken(); const old = makeToken();
  writeLicence(d, old);
  let calls = 0; const pauses = [];
  const rename = () => { calls++; throw Object.assign(new Error('busy'), { code: 'EPERM' }); };
  assert.equal(writeLicence(d, tok, Date.now, { rename, pause: (ms) => pauses.push(ms) }), false);
  assert.equal(calls, 40); assert.equal(pauses.length, 39, 'no pause after the last try');
  assert.ok(pauses.every((ms) => ms === 50), 'about two seconds in all');
  assert.equal(licenceState(d, old), 'mine', 'the old file is untouched');
  assert.deepEqual(readdirSync(d), [KEEPER_RECORD]);
});

test('removing: stop takes the licence away whoever holds it; a keeper removes only its own', (t) => {
  const d = folder(t); const mine = makeToken(); const theirs = makeToken();
  writeLicence(d, theirs); removeLicenceIf(d, mine); assert.equal(recordExists(d), true, 'not mine, left');
  removeLicenceIf(d, theirs); assert.equal(recordExists(d), false);
  writeLicence(d, theirs); removeLicence(d); assert.equal(recordExists(d), false);
  removeLicence(d); removeLicenceIf(d, mine); // nothing there is fine
});

test('the refusal says to run netmon stop first, and logLine leaves one dated line', (t) => {
  const d = folder(t);
  assert.equal(keeperRefusal('It is kept.'), 'It is kept. Run netmon stop first.');
  logLine(d, 'a line', () => NOW);
  assert.equal(readFileSync(join(d, 'netmon.err.log'), 'utf8'), new Date(NOW).toISOString() + ' a line\n');
  assert.doesNotThrow(() => logLine(join(d, 'netmon.err.log', 'inside'), 'x'));
});

test('carryArgs accepts what a plain start accepts, and refuses what cannot be an address or a port', () => {
  assert.deepEqual(carryArgs({}), []);
  assert.deepEqual(carryArgs({ bind: 'localhost', port: '8800' }), ['--bind', 'localhost', '--port', '8800']);
  assert.deepEqual(carryArgs({ bind: '0.0.0.0' }), ['--bind', '0.0.0.0']);
  assert.deepEqual(carryArgs({ bind: '::1' }), ['--bind', '::1']);
  for (const bind of ['', 'a b', '-x', 'a;b', '192.168.50.4&calc', '$(x)']) assert.throws(() => carryArgs({ bind }), /not an address/, bind);
  for (const port of ['0', '65536', 'abc', '80.5', '', '-1']) assert.throws(() => carryArgs({ port }), /not a port/, port);
});

test('runChild: a made-up script that ends with code 0 and one that ends with code 1 give those codes, and the child is gone', async (t) => {
  const d = folder(t);
  assert.deepEqual(await runChild({ script: script(d, 'ok.js', 'process.exit(0);'), stdio: 'ignore' }), { code: 0, signal: null });
  assert.deepEqual(await runChild({ script: script(d, 'bad.js', 'process.exit(1);'), stdio: 'ignore' }), { code: 1, signal: null });
});

test('runChild: a program that cannot be started rejects', async (t) => {
  const d = folder(t);
  await assert.rejects(runChild({ script: join(d, 'nothing.js'), cwd: join(d, 'no-such-folder'), stdio: 'ignore' }));
});

test('the keeper with the real start: code 0 ends it, and code 1 leads to a wait and then a second start', async (t) => {
  const d = folder(t);
  const lines = []; const sleeps = [];
  const ok = script(d, 'ok.js', 'process.exit(0);');
  assert.equal(await runKeeper({ startMonitor: () => runChild({ script: ok, stdio: 'ignore' }), portBusy: async () => false, log: (l) => lines.push(l), sleep: async (ms) => { sleeps.push(ms); } }), 'stopped');
  assert.deepEqual(sleeps, []); assert.deepEqual(lines, []);
  // The first run leaves a mark and ends with 1; the second finds the mark and ends with 0.
  const mark = join(d, 'mark');
  const cjs = join(d, "twice.cjs");
  writeFileSync(cjs, `const fs = require("node:fs"); if (fs.existsSync(${JSON.stringify(mark)})) process.exit(0); fs.writeFileSync(${JSON.stringify(mark)}, "x"); process.exit(1);`);
  assert.equal(await runKeeper({ startMonitor: () => runChild({ script: cjs, stdio: 'ignore' }), portBusy: async () => false, log: (l) => lines.push(l), sleep: async (ms) => { sleeps.push(ms); } }), 'stopped');
  assert.deepEqual(sleeps, [5 * 60e3]);
  assert.equal(lines.length, 1); assert.match(lines[0], /ended with exit code 1\. Starting it again in 5 minutes/);
});

test('the keeper with the real start: the licence taken away during the wait ends it with no second start', async (t) => {
  const d = folder(t);
  const counter = join(d, 'count.txt'); const cjs = join(d, 'count.cjs'); const home = join(d, 'home');
  writeFileSync(cjs, 'require("node:fs").appendFileSync(' + JSON.stringify(counter) + ', "x"); process.exit(1);');
  const tok = makeToken(); writeLicence(home, tok);
  const lines = [];
  const r = await runKeeper({
    startMonitor: () => runChild({ script: cjs, stdio: 'ignore' }), portBusy: async () => false, lost: () => { const s = licenceState(home, tok); return s === 'mine' ? null : s; },
    log: (l) => lines.push(l), sleep: async () => { removeLicence(home); },
  });
  assert.equal(r, 'told-to-stop');
  assert.equal(readFileSync(counter, 'utf8'), 'x', 'started once');
  assert.match(lines[lines.length - 1], /told to stop/);
});

test('waitUnlessAsked: ends at its time, or at the first look that finds the stop asked', async () => {
  const timers = []; const setTimer = (fn, ms) => { timers.push({ fn, ms }); return null; };
  let asked = false; let done = false;
  const p = waitUnlessAsked(12000, { asked: () => asked, pollMs: 5000, setTimer }).then(() => { done = true; });
  await Promise.resolve();
  assert.deepEqual(timers.map((x) => x.ms), [5000]); assert.equal(done, false);
  timers.shift().fn(); assert.deepEqual(timers.map((x) => x.ms), [5000]); asked = true; timers.shift().fn(); await p;
  assert.equal(done, true); assert.equal(timers.length, 0, 'no further timer after the stop was found');
  const t2 = []; const set2 = (fn, ms) => { t2.push({ fn, ms }); return null; };
  const q = waitUnlessAsked(7000, { asked: () => false, pollMs: 5000, setTimer: set2 });
  t2.shift().fn(); assert.equal(t2[0].ms, 2000); t2.shift().fn(); await q;
  assert.equal(t2.length, 0);
});

test('the licence says what the hidden start was given, for the router walk to start it again the same way, and nothing a start would refuse is read back', (t) => {
  const d = folder(t); const tok = makeToken();
  assert.equal(startedWith(d), null); writeLicence(d, tok); assert.equal(startedWith(d), null, 'a licence from before it was kept');
  writeLicence(d, tok, Date.now, { started: { bind: null, port: null } }); assert.deepEqual(startedWith(d), { bind: null, port: null }, 'started with neither is not the same as not known');
  writeLicence(d, tok, Date.now, { started: { bind: '192.168.50.20', port: '9000' } }); assert.deepEqual(startedWith(d), { bind: '192.168.50.20', port: '9000' }); assert.equal(licenceState(d, tok), 'mine');
  for (const bad of ['{"bind":"--home","port":null}', '{"bind":null,"port":"9000 --x"}', '{"bind":null,"port":99999}', 'null', 'x']) { writeFileSync(join(d, KEEPER_RECORD), bad); assert.equal(startedWith(d), null, bad); }
  let given; assert.throws(() => launchKeeper({ home: d, script: 'x.js', stdio: 'ignore', started: { bind: null, port: '9000' }, write: (...a) => { given = a[3]; return false; } })); assert.deepEqual(given, { started: { bind: null, port: '9000' } });
});
