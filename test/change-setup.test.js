// The "Change setup" button on the monitor's page: what opens the setup screens, who the server takes the press from, and what the
// page draws. No program is started and no port is tried here: the opener is handed stand-ins for both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupOpener, windowVars } from '../src/setup-open.js';
import { homeMark } from '../src/home-flag.js';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';
import { createAuth, hashPasscode } from '../src/auth.js';
import { loadPage } from './helpers/page.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';

const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const DONE = { style: 'plain', partsSeen: 'yes' };
const WIN = { script: 'C:\\app & more\\bin\\netmon.js', cwd: 'C:\\app & more', node: 'C:\\Program Files\\nodejs\\node.exe', platform: 'win32' };
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function withServer(opts, fn) {
  const web = createServer(createDemoApp(), { port: 0, ...opts });
  const port = await web.listen();
  try { await fn(`http://127.0.0.1:${port}`); } finally { await web.close(); }
}

test('change setup: the window is opened once, with nothing of a folder\'s name in the command and without the keeper\'s token', async () => {
  assert.equal(setupOpener({ ...WIN, platform: 'linux' }), null); // setup as screens opens its window on Windows only
  const runs = []; let t = 1e6; let up = false;
  const open = setupOpener({ ...WIN, args: ['--bind', '127.0.0.1', '--port', '9000'], run: async (o) => { runs.push(o); }, answers: async (p) => { assert.equal(p, 8791); return up; }, now: () => t });
  assert.deepEqual(await open(), { url: 'http://localhost:8791', already: false });
  assert.deepEqual(runs, [{ cwd: WIN.cwd, node: WIN.node, script: WIN.script, args: ['--bind', '127.0.0.1', '--port', '9000'] }]);
  // The command is the same words every time. The folders are in the environment, where an ampersand or a space is only a letter.
  const from = { SystemRoot: 'C:\\Windows', NETMON_HOME: 'D:\\made up\\data', Netmon_Kept: 'a'.repeat(32), PATH: 'C:\\x' };
  const e = windowVars(from, runs[0]);
  assert.equal(e.NETMON_DIR, WIN.cwd); assert.equal(e.NETMON_NODE, WIN.node); assert.equal(e.NETMON_SCRIPT, WIN.script); assert.match(e.NETMON_CMD, /cmd\.exe$/);
  assert.equal(e.NETMON_ARGS, '/d /k title Home network monitor setup & "%NETMON_NODE%" "%NETMON_SCRIPT%" setup screens --bind 127.0.0.1 --port 9000 & echo. & echo Setup has ended. You can close this window.');
  assert.equal(e.NETMON_HOME, from.NETMON_HOME); assert.equal(e.PATH, 'C:\\x'); // setup works on the monitor's own data folder
  assert.equal(e.NETMON_SAY_HOME, '1'); // and the commands that window prints name that folder
  assert.match(e.NETMON_CTRL_C, /^\[DllImport\("kernel32\.dll"\)\] public static extern bool SetConsoleCtrlHandler\(/); // what switches Ctrl+C back on for the window
  assert.ok(!Object.keys(e).some((k) => /^netmon_kept$/i.test(k)), 'the keeper\'s token went along'); // or the window, and every command typed there, would count as a monitor the keeper started
  assert.equal(from.Netmon_Kept, 'a'.repeat(32)); // the monitor keeps its own
  assert.equal(windowVars({}, { ...runs[0], args: [] }).NETMON_ARGS, '/d /k title Home network monitor setup & "%NETMON_NODE%" "%NETMON_SCRIPT%" setup screens & echo. & echo Setup has ended. You can close this window.');

  // A second press while setup is on its way opens no second window, and once setup answers a press only says where it is.
  t += 5e3; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: false }); assert.equal(runs.length, 1);
  up = true; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: true }); assert.equal(runs.length, 1); // it answers now, so that is said, also this soon
  t += 20e3; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: true }); assert.equal(runs.length, 1);
  up = false; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: false }); assert.equal(runs.length, 2); // closed since: it opens again
});

test('change setup: two presses at the same moment open one window', async () => {
  let n = 0; let free;
  const open = setupOpener({ ...WIN, run: async () => { n++; }, answers: () => new Promise((r) => { free = () => r(false); }) }); // a port that is slow to say no
  const both = [open(), open()]; await new Promise((r) => { setImmediate(r); }); free();
  assert.deepEqual(await Promise.all(both), [{ url: 'http://localhost:8791', already: false }, { url: 'http://localhost:8791', already: false }]);
  assert.equal(n, 1);
});

test('change setup: a window that could not be opened is said in plain words, and the next press tries again', async () => {
  let fail = true; let n = 0;
  const open = setupOpener({ ...WIN, run: async () => { n++; if (fail) throw new Error('Command failed: powershell.exe\nstack'); }, answers: async () => false });
  await assert.rejects(open(), { message: 'The setup window could not be opened. To open setup yourself, type on this computer: netmon setup screens' });
  fail = false; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: false }); assert.equal(n, 2);
  // Only plain words are passed on to setup: nothing that the command window would read as more than a word.
  for (const bad of ['a b', '&', '"x"', '%PATH%', '']) assert.throws(() => setupOpener({ ...WIN, args: ['--bind', bad] }), /plain words/, bad);
});

test('change setup: setup that answers for another data folder is not taken for this monitor\'s, and no window is opened over it', async () => {
  // The mark tells two folders apart and holds nothing of their names. On Windows the same folder is the same in any case and with either slash.
  const mine = homeMark('C:\\Users\\made-up\\AppData\\Local\\homenet-monitor', 'win32');
  assert.match(mine, /^[0-9a-f]{16}$/); assert.equal(homeMark('c:/users/MADE-UP/appdata/local/homenet-monitor/', 'win32'), mine);
  assert.notEqual(homeMark('C:\\Users\\made-up\\AppData\\Local\\homenet-monitor-trial', 'win32'), mine); assert.notEqual(homeMark('/made-up/Data', 'linux'), homeMark('/made-up/data', 'linux'));
  let theirs = mine; const runs = []; const asked = [];
  const open = setupOpener({ ...WIN, home: mine, run: async (o) => { runs.push(o); }, answers: async () => true, whose: async (p) => { asked.push(p); return theirs; } });
  assert.deepEqual(await open(), { url: 'http://localhost:8791', already: true }); assert.deepEqual(asked, [8791]);
  theirs = null; assert.deepEqual(await open(), { url: 'http://localhost:8791', already: true }); // no answer in time says nothing either way: a busy setup is still this one's
  const taken = { message: 'Something else is open where setup opens (http://localhost:8791): setup for another copy of the monitor, or setup left open from before an update. Close it, then press this again.' };
  for (const other of [homeMark('D:\\made-up\\trial', 'win32'), '']) { theirs = other; await assert.rejects(open(), taken); } // another copy's setup, or something that is not setup at all
  assert.deepEqual(runs, [], 'a window was opened over it'); assert.ok(taken.message.length <= 200);
  // where nothing answers the window is opened as before, and nobody is asked whose it is
  asked.length = 0; const fresh = setupOpener({ ...WIN, home: mine, run: async (o) => { runs.push(o); }, answers: async () => false, whose: async (p) => { asked.push(p); return ''; } });
  assert.deepEqual(await fresh(), { url: 'http://localhost:8791', already: false }); assert.deepEqual([runs.length, asked.length], [1, 0]);

  // The real question, put to a real setup server on this computer, to the monitor's own page, and to a port where nothing answers any more.
  const setup = createServer({}, { port: 0, setup: { state: async () => ({}), save: async () => ({}), home: mine } }); const port = await setup.listen();
  const ask = (home, at = port) => setupOpener({ ...WIN, home, port: at, run: async () => { throw new Error('made-up: nothing is to be opened here'); }, answers: async () => true })();
  try {
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${port}/api/setup-home`)).json(), { home: mine });
    assert.deepEqual(await ask(mine), { url: `http://localhost:${port}`, already: true });
    await assert.rejects(ask(homeMark('D:\\made-up\\trial', 'win32')), /^Error: Something else is open where setup opens/);
    const away = createServer({}, { port: 0, setup: { state: async () => ({}), save: async () => ({}) }, isHere: () => false }); const far = await away.listen();
    try { assert.equal((await fetch(`http://127.0.0.1:${far}/api/setup-home`)).status, 403); } finally { await away.close(); } // setup says it to this computer only, like everything else it says
  } finally { await setup.close(); }
  assert.deepEqual(await ask(mine), { url: `http://localhost:${port}`, already: true }); // gone again between the two looks: as before, the press says where setup was
  await withServer({}, async (base) => { // the monitor's page, or the sample: not setup
    assert.equal((await fetch(`${base}/api/setup-home`)).status, 404);
    await assert.rejects(ask(mine, Number(new URL(base).port)), /^Error: Something else is open where setup opens/);
  });
});

test('change setup: the server takes the press only from the computer the monitor runs on, and only where it is offered', async () => {
  let opened = 0; let fails = false;
  const setupOpen = async () => { opened++; if (fails) throw new Error('The setup window could not be opened. To open setup yourself, type on this computer: netmon setup screens\nstack'); return { url: 'http://localhost:8791', already: false }; };
  await withServer({}, async (base) => { // not offered: the sample, or not Windows
    assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { here: true, signedIn: true, passcodeSet: false });
    assert.equal((await post(`${base}/api/setup-open`, {})).status, 404);
  });
  await withServer({ setupOpen, words: (s) => s.replace('netmon ', 'node bin\\netmon.js ') }, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/session`)).json(), { here: true, signedIn: true, passcodeSet: false, setup: true });
    assert.equal((await fetch(`${base}/api/setup-open`)).status, 404); // a press, never a link
    assert.equal((await post(`${base}/api/setup-open`, {}, { origin: 'http://elsewhere.example' })).status, 403); // another site in a browser
    assert.equal((await fetch(`${base}/api/setup-open`, { method: 'POST', body: '{}' })).status, 415); // nor a plain web form
    assert.equal(opened, 0);
    const ok = await post(`${base}/api/setup-open`, {}); assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { url: 'http://localhost:8791', already: false }); assert.equal(opened, 1);
    fails = true; const failed = await post(`${base}/api/setup-open`, {}); assert.equal(failed.status, 409);
    assert.deepEqual(await failed.json(), { error: 'The setup window could not be opened. To open setup yourself, type on this computer: node bin\\netmon.js setup screens' }); // the command as this copy is typed
  });
  // A phone that has signed in is shown no button and cannot press one.
  opened = 0; fails = false;
  const auth = createAuth({ record: hashPasscode('made-up-code-1') });
  await withServer({ setupOpen, auth, isHere: () => false }, async (base) => {
    assert.equal((await post(`${base}/api/setup-open`, {})).status, 401);
    const cookie = (await post(`${base}/api/login`, { passcode: 'made-up-code-1' })).headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await (await fetch(`${base}/api/session`, { headers: { cookie } })).json(), { here: false, signedIn: true, passcodeSet: true });
    const r = await post(`${base}/api/setup-open`, {}, { cookie }); assert.equal(r.status, 403); assert.match((await r.json()).error, /on the computer the monitor runs on/);
    assert.equal(opened, 0);
  });
});

test('change setup: the Look screen offers the button where the monitor can open setup, and says what the press did', async () => {
  const at = new Date(2026, 11, 14, 12, 0, 0).getTime();
  const snap = createDemo({ start: at }).snapshot(at); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const here = { here: true, signedIn: true, passcodeSet: false };
  const look = (session, more = {}) => loadPage(PAGE, { hash: '#look', prefs: DONE, answers: { 'api/session': session, 'api/snapshot': snap, ...more } });
  // Not offered by the monitor (not Windows, the sample server), or another device: no card at all.
  for (const session of [here, { here: false, signedIn: true, passcodeSet: true }]) assert.ok(!(await look(session)).html().includes('Change setup'), JSON.stringify(session));

  let answer = { url: 'http://localhost:8791', already: false };
  const page = await look({ ...here, setup: true }, { 'api/setup-open': () => answer });
  assert.match(page.html(), /<h2>Setup<\/h2><div class="set"><span class="lab">The first-time questions, again<small>[^<]*Nothing changes until you save there, and most answers then count from the monitor(&#39;|')s next start\.<\/small><\/span><button class="btn" data-setupopen="1">Change setup<\/button>/);
  assert.ok(!page.html().includes('#setup'), 'the monitor\'s own page holds no setup screens');
  assert.ok(!page.calls.some((c) => c.url === 'api/setup-open'), 'setup was opened without a press');
  await page.click({ setupopen: '1' });
  assert.deepEqual(page.calls.filter((c) => c.url === 'api/setup-open').map((c) => [c.method, c.body]), [['POST', {}]]);
  assert.match(page.html(), /<p class="sub" role="status">Setup is opening in a new tab, and a small window opens with it\. Leave that window open until you are done\. If no tab opens: <a class="linkish" href="http:\/\/localhost:8791" target="_blank" rel="noopener">http:\/\/localhost:8791<\/a><\/p>/);
  answer = { url: 'http://localhost:8791', already: true }; await page.click({ setupopen: '1' });
  assert.match(page.html(), /role="status">Setup is already open on this computer: <a class="linkish" href="http:\/\/localhost:8791"/);
  // A refusal is shown in the monitor's own words, which say how to open setup by hand. No answer at all is said too.
  answer = { status: 409, body: { error: 'The setup window could not be opened. To open setup yourself, type on this computer: node bin\\netmon.js setup screens' } }; await page.click({ setupopen: '1' });
  assert.match(page.html(), /<p class="sub" role="alert">The setup window could not be opened\. To open setup yourself, type on this computer: node bin\\netmon\.js setup screens<\/p>/);
  assert.ok(!page.html().includes('role="status"'));
  answer = { status: 500, body: {} }; await page.click({ setupopen: '1' });
  assert.match(page.html(), /role="alert">That did not work\. Nothing was opened\.<\/p>/);
  // A refusal stays until the next press, because it says what to type. What a press did is said for two minutes: after that setup may be closed again.
  await page.advance(10 * 60e3); assert.match(page.html(), /role="alert">That did not work/);
  answer = { url: 'http://localhost:8791', already: false }; await page.click({ setupopen: '1' });
  await page.advance(119e3); assert.match(page.html(), /Setup is opening in a new tab/);
  await page.advance(2e3); assert.ok(!page.html().includes('role="status"') && !page.html().includes('localhost:8791'), 'the sentence about an old press is still there');
  assert.match(page.html(), /<button class="btn" data-setupopen="1">Change setup<\/button>/);
});

test('change setup: a press that is still under way is not sent twice, and a monitor that does not answer is said', async () => {
  const at = new Date(2026, 11, 14, 12, 0, 0).getTime();
  const snap = createDemo({ start: at }).snapshot(at); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  let free; let drop; let fails = false;
  const page = await loadPage(PAGE, { hash: '#look', prefs: DONE, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false, setup: true }, 'api/snapshot': snap,
    'api/setup-open': () => { if (fails) throw new Error('made-up: the monitor is gone'); return new Promise((r, no) => { free = () => r({ url: 'http://localhost:8791', already: false }); drop = () => no(new Error('made-up: the monitor went away meanwhile')); }); } } });
  const sent = () => page.calls.filter((c) => c.url === 'api/setup-open').length;
  await page.click({ setupopen: '1' }); await page.click({ setupopen: '1' }); assert.equal(sent(), 1);
  // The button is not greyed out meanwhile: a greyed-out button drops the keyboard's place on the page.
  assert.match(page.html(), /<button class="btn" data-setupopen="1">Change setup<\/button>/); assert.ok(!page.html().includes('role="status"'));
  free(); await page.settle(); assert.match(page.html(), /Setup is opening in a new tab/);
  fails = true; await page.click({ setupopen: '1' }); assert.equal(sent(), 2);
  assert.match(page.html(), /role="alert">That did not work\. Nothing was opened\.<\/p>/);
  // The answer to a press draws the Look screen only. On another screen nothing is drawn again, so a box being typed in there keeps its words.
  const view = page.el('view'); let html = view.innerHTML; let drawn = 0; Object.defineProperty(view, 'innerHTML', { get: () => html, set: (v) => { drawn++; html = v; } });
  for (const [end, said] of [[() => free(), /Setup is opening in a new tab/], [() => drop(), /role="alert">That did not work\. Nothing was opened\.<\/p>/]]) {
    fails = false; await page.go('#look'); const n = sent(); await page.click({ setupopen: '1' }); assert.equal(sent(), n + 1);
    await page.go('#devices'); const before = drawn; end(); await page.settle(); assert.equal(drawn, before, 'another screen was drawn again');
    await page.go('#look'); assert.match(page.html(), said); // and what the press did is there when the Look screen is next opened
  }
});

// The real command, the way the window of the button runs it: its data folder comes unseen, and so do the --bind and --port of the monitor.
test('change setup: the window\'s lines name the data folder, and an answer changed there beats the address that was handed on', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const walk = async (more) => {
    // APPDATA is this test's own folder: setup looks for the start-at-sign-in shortcut there, never in the real one.
    const child = spawn(process.execPath, [NETMON, 'setup', 'screens', '--screens-port', '0', '--no-open', '--bind', '127.0.0.1', '--port', '59876'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home, NETMON_SAY_HOME: '', ...more } }); t.after(() => child.kill());
    let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    const ended = new Promise((resolve) => { child.on('exit', resolve); });
    while (!/http:\/\/localhost:\d+/.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); }
    const at = `http://127.0.0.1:${/http:\/\/localhost:(\d+)/.exec(out)[1]}`;
    const post = (path, body) => fetch(`${at}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { out: () => out, at, post, end: async () => { await post('/api/stop', {}); assert.equal(await ended, 0, out); return out; } };
  };
  // Typed by a person who set NETMON_HOME in their own window: the lines stay as they always were.
  const typed = await walk({}); assert.doesNotMatch(await typed.end(), /--home/);
  const w = await walk({ NETMON_SAY_HOME: '1' });
  const state = await (await fetch(`${w.at}/api/setup`)).json(); assert.equal(state.answers.who, 'here');
  assert.deepEqual(await (await fetch(`${w.at}/api/setup-home`)).json(), { home: homeMark(home) }); // the mark of the data folder it was handed, which is what the monitor's button asks for
  const before = await (await w.post('/api/setup', { off: true })).json();
  assert.ok(before.notes.some((n) => / start --background --bind 127\.0\.0\.1 --port 59876$/.test(n)), before.notes.join(' | ')); // as the monitor was started
  const saved = await (await w.post('/api/setup', { was: state.answers, answers: { ...state.answers, who: 'house', passcode: 'made-up words' }, off: true })).json();
  assert.equal(saved.error, undefined); assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).bind, '0.0.0.0');
  assert.ok(saved.notes.some((n) => / start --background --port 59876$/.test(n)), saved.notes.join(' | ')); // who can open the page was answered here, so the old --bind no longer counts
  assert.ok(!saved.notes.some((n) => n.includes('--bind')), saved.notes.join(' | '));
  const out = await w.end();
  assert.match(out, /netmon\.js --home "[^"]+" setup screens, or /); // "Change any of this later", for whichever window it is typed in
  assert.match(out, /To start it later: \S+ \S+ --home "[^"]+" start --background --port 59876/);
});

test('change setup: on the sample page the same button opens the sample of setup, and asks nobody anything', async () => {
  const page = await loadPage(SAMPLE, { hash: '#look', prefs: DONE });
  assert.match(page.html(), /<h2>Setup<\/h2><div class="set"><span class="lab">The first-time questions, again<small>A sample of first-time setup that you click through\. Nothing is saved, and no box is asked anything\.<\/small><\/span><a class="btn" href="#setup">Change setup<\/a>/);
  assert.ok(!page.html().includes('data-setupopen'));
  assert.deepEqual(page.calls, []);
});
