// The basic setup as screens for real (netmon setup screens): what the screens start from, what their answers change in the settings,
// and who may ask. Made-up settings in a folder of their own, a made-up monitor, and nothing here reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, readdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, merge, loadConfig, saveConfig } from '../src/config.js';
import { loadPasscode, savePasscode } from '../src/auth.js';
import { createServer } from '../src/server.js';
import { answersNow, patchFor, createSetup } from '../src/setup-page.js';
import { openRest, byHand, REST_FILE } from '../src/setup-rest.js';
import { loadPage } from './helpers/page.js';
import { house, screens, PAGE, ASUS, ATT, OTHER } from './helpers/setup.js';

const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const cfg = (over = {}) => merge(DEFAULTS, over);

test('answers that are left as they were change nothing in the settings, whatever is saved', () => {
  const configs = [{}, { layout: { boxes: 1, box: 'att' } }, { layout: { boxes: 1, box: 'att' }, gateway: { enabled: false } }, { layout: { boxes: 1, box: 'asus' }, gateway: { enabled: false } },
    { layout: { boxes: 1, box: 'other' }, gateway: { enabled: false } }, { gateway: { enabled: false } }, { gateway: { host: '192.168.1.1' } }, { gateway: { host: 'gateway.home.arpa' } }, { gateway: { host: '192.168.1.1', enabled: false } },
    { house: { pc: 'Office PC', gateway: 'gateway', router: 'Hall router' } }, { bind: '0.0.0.0' }, { bind: '192.168.1.67' }, { bind: 'localhost' }];
  for (const c of configs) {
    for (const first of [ASUS, ATT, OTHER, null]) {
      const now = cfg(c); const a = answersNow(now, first); const { patch, problem } = patchFor(now, a, first);
      // the one house where leaving everything does change something: the reader is on and would ask a box that is not the gateway, and the typed setup switches it off there too
      const wrongBox = !(c.layout && c.layout.boxes === 1) && now.gateway.enabled && now.gateway.host === 'auto' && first && first.kind !== 'att';
      assert.equal(problem, undefined); assert.deepEqual(patch, wrongBox ? { gateway: { enabled: false } } : {}, `${JSON.stringify(c)} behind ${JSON.stringify(first)}`);
    }
  }
});

test('each answer changes its own setting and no other', () => {
  const change = (c, first, over) => patchFor(cfg(c), { ...answersNow(cfg(c), first), ...over }, first);
  assert.deepEqual(change({}, ATT, { boxes: 'one', box: 'asus' }), { patch: { layout: { boxes: 1, box: 'asus' }, gateway: { enabled: false } } });
  assert.deepEqual(change({ layout: { boxes: 1, box: 'other' }, gateway: { enabled: false } }, ATT, { box: 'att' }), { patch: { layout: { boxes: 1, box: 'att' }, gateway: { enabled: true } } });
  assert.deepEqual(change({}, ASUS, { att: 'yes' }), { patch: { gateway: { host: '192.168.1.254' } } });
  assert.deepEqual(change({}, ASUS, { att: 'yes', gw: ' http://192.168.1.1/ ' }), { patch: { gateway: { host: '192.168.1.1' } } });
  assert.deepEqual(change({}, ATT, { att: 'no' }), { patch: { gateway: { enabled: false } } });
  assert.deepEqual(change({}, ATT, { who: 'house' }), { patch: { bind: '0.0.0.0' } });
  assert.deepEqual(change({ bind: '192.168.1.67' }, ATT, { who: 'here' }), { patch: { bind: '127.0.0.1' } });
  assert.deepEqual(change({}, ATT, { names: { pc: ' Office\u0007 PC ', gateway: '', router: 'Wi-Fi router' } }).patch.house, { pc: 'Office PC', gateway: 'gateway', router: 'Wi-Fi router' });
  assert.deepEqual(change({}, null, { boxes: 'one', box: 'att', names: { pc: 'PC', gateway: 'Gateway', router: 'not asked about' } }).patch, { layout: { boxes: 1, box: 'att' } });
  // an address that cannot be the gateway's is not taken: outside a house, or the router's own
  for (const gw of ['8.8.8.8', 'gateway', '192.168.1', ASUS.ip]) assert.match(change({}, ASUS, { att: 'yes', gw }).problem, gw === ASUS.ip ? /the router's address/ : /not an address inside a house/);
  assert.match(change({ router: { host: '192.168.50.9' } }, ASUS, { att: 'yes', gw: '192.168.50.9' }).problem, /the router's address/);
});

test('the screens and the typed setup save the same settings for the same answers', async (t) => {
  const cases = [
    [['--boxes', 'one', '--box', 'asus'], { boxes: 'one', box: 'asus' }], [['--boxes', 'one', '--box', 'att'], { boxes: 'one', box: 'att' }],
    [['--boxes', 'one', '--box', 'other', '--pc-name', 'Office PC'], { boxes: 'one', box: 'other', names: { pc: 'Office PC', gateway: 'Gateway', router: 'Wi-Fi router' } }],
    [['--boxes', 'two', '--gateway-name', 'Hall box', '--router-name', 'Den router'], { att: 'yes', names: { pc: 'PC', gateway: 'Hall box', router: 'Den router' } }],
  ];
  for (const [flags, change] of cases) {
    const typed = mkdtempSync(join(tmpdir(), 'netmon-typed-')); t.after(() => rmSync(typed, { recursive: true, force: true }));
    const r = spawnSync(process.execPath, [NETMON, 'setup', ...flags, '--page', 'this', '--autostart', 'off', '--start', 'no', '--port', '59871'], { env: { ...process.env, NETMON_HOME: typed, APPDATA: typed }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], input: '' });
    assert.equal(r.status, 0, r.stderr);
    const h = house(t, { first: null }); const saved = await h.save(change);
    assert.equal(saved.error, undefined);
    const plain = ({ home, file, ...rest }) => rest;
    assert.deepEqual(plain(h.config()), plain(loadConfig({ home: typed })), flags.join(' '));
  }
});

test('the page is never opened to the house without a passcode, and a refused one saves nothing at all', async (t) => {
  const h = house(t);
  for (const passcode of [undefined, '', 'short', 'aaaaaaaa']) {
    const r = await h.save({ who: 'house', passcode }, true);
    assert.equal(r.at, 'page'); assert.match(r.error, /Nothing was saved, and the page stays on this computer/);
  }
  assert.deepEqual(h.did, []); assert.equal(existsSync(join(h.home, 'config.json')), false);
  const ok = await h.save({ who: 'house', passcode: 'made-up words', auto: 'on' }, true);
  assert.deepEqual(h.did, ['passcode', 'write', 'autostart true', 'start']);
  assert.equal(h.config().bind, '0.0.0.0'); assert.ok(loadPasscode(h.home)); assert.equal(ok.running, true);
  assert.ok(ok.notes.some((n) => /Windows Firewall/.test(n)) && ok.notes.some((n) => /choose Cancel/.test(n)) && ok.notes.includes('On a phone: http://192.168.1.67:8787 (asks for the passcode)'));
  assert.doesNotMatch(JSON.stringify([ok, await h.setup.state()]), /made-up words/);
  // the passcode chosen before still counts, and is not written again
  const again = house(t, { passcode: 'made-up words' });
  assert.equal((await again.setup.state()).passcode, true);
  assert.equal((await again.save({ who: 'house' })).error, undefined);
  assert.ok(!again.did.includes('passcode'));
});

test('answers setup does not know are refused before anything is saved', async (t) => {
  const h = house(t); const good = await h.read();
  for (const answers of [null, [], 'x', {}, { ...good, boxes: 'three' }, { ...good, who: undefined }, { ...good, names: { pc: 1 } }, { ...good, gw: {} }, { ...good, passcode: 123456 }]) {
    assert.match((await h.setup.save({ answers, start: true })).error, /does not know one of those answers/);
  }
  assert.equal((await h.save({ att: 'yes', gw: ASUS.ip }, true)).at, 'box');
  assert.deepEqual(h.did, []);
});

test('saving says what is left to do: a monitor that does not start is said, a shortcut that failed is said, answers that could not be kept are said', async (t) => {
  const later = house(t); let r = await later.save(); assert.deepEqual([r.running, r.notes], [false, ['To start it later: netmon start --background']]);
  r = await later.setup.save({ start: true }); assert.deepEqual([r.running, r.own], [true, true]); assert.equal(later.did.filter((d) => d === 'write').length, 1, 'starting it later saves nothing again');
  const monitor = { running: async () => false, start: async () => {}, url: () => 'x', phones: () => [] };
  assert.match((await house(t, { over: { monitor } }).save({}, true)).notes.join(' '), /does not answer yet/);
  assert.match((await house(t, { over: { monitor: { ...monitor, start: async () => { throw new Error('No keeper.'); } } } }).save({}, true)).notes.join(' '), /could not be started: No keeper\./);
  const noLink = house(t, { over: { autostart: { status: () => ({ supported: true, on: false }), apply: () => { throw new Error('Command failed: powershell'); } } } });
  assert.match((await noLink.save({ auto: 'on' })).notes[0], /^The start-at-sign-in shortcut could not be made\. The rest of setup is saved\./);
  const full = house(t, { over: { write: () => { throw Object.assign(new Error('ENOSPC: no space left, write C:/somewhere'), { code: 'ENOSPC' }); } } });
  assert.match((await full.save({}, true)).error, /could not be saved on this computer \(ENOSPC\)/); assert.ok(!full.did.includes('start'));
});

test('a passcode that was kept before the settings could not be written is said to be the one that counts now', async (t) => {
  const write = () => { throw new Error('made up'); };
  // the passcode goes first, so the house is never let in without one: it has changed by the time the settings cannot be written
  for (const before of [null, 'made-up words']) {
    const h = house(t, { passcode: before, over: { write } }); const was = JSON.stringify(loadPasscode(h.home)); const r = await h.save({ who: 'house', passcode: 'other words' });
    assert.match(r.error, /^The answers could not be saved on this computer\. The window setup was started from says why\. The passcode was saved, though: the one typed here is the one that counts now\.$/);
    assert.ok(loadPasscode(h.home)); assert.notEqual(JSON.stringify(loadPasscode(h.home)), was, 'the passcode has changed');
  }
  // no passcode was kept: nothing is said about one
  assert.doesNotMatch((await house(t, { passcode: 'made-up words', over: { write } }).save({ who: 'house' })).error, /passcode/);
  const none = house(t, { over: { write, passcode: { has: () => false, keep: () => { throw new Error('made up'); } } } });
  assert.doesNotMatch((await none.save({ who: 'house', passcode: 'other words' })).error, /passcode/);
});

test('a monitor that was already running keeps its old settings, and that is said until it has been stopped', async (t) => {
  const OLD = /keeps the settings it started with/; let up = true;
  const monitor = { running: async () => up, start: async () => { up = true; }, url: () => 'http://localhost:8787', phones: () => [] };
  const h = house(t, { config: { bind: '0.0.0.0' }, passcode: 'made-up words', first: ATT, over: { monitor } });
  assert.deepEqual((await h.save()).notes.filter((n) => OLD.test(n)), [], 'the same answers again change nothing, so there is nothing to say');
  let r = await h.save({ who: 'here' }); assert.equal(r.own, false); assert.match(r.notes.join(' '), OLD);
  r = await h.save(); assert.match(r.notes.join(' '), OLD, 'a second save that changes nothing does not take it back');
  assert.match((await h.setup.state()).notes.join(' '), OLD, 'nor does loading the page again');
  up = false; assert.deepEqual((await h.setup.state()).notes, []);
  // another passcode counts at once, but a device that was let in before stays in until the restart
  const other = house(t, { config: { bind: '0.0.0.0' }, passcode: 'made-up words', up: true });
  assert.match((await other.save({ passcode: 'other words' })).notes.join(' '), /Devices that were signed in stay signed in until the monitor restarts/);
});

test('settings changed in another window are never put back by screens that were left open', async (t) => {
  const h = house(t, { config: {}, first: ATT }); const was = await h.read();
  saveConfig(h.home, { gateway: { enabled: false } });
  assert.match((await h.save({ names: { ...was.names, pc: 'Office PC' } }, true, was)).error, /changed in another window .* nothing was saved\. Load this page again/);
  assert.deepEqual(h.did, []); assert.equal(h.config().gateway.enabled, false);
  assert.equal((await h.save({ names: { ...was.names, pc: 'Office PC' } })).error, undefined); assert.equal(h.config().gateway.enabled, false); assert.equal(h.config().house.pc, 'Office PC');
});

test('a gateway named in the settings in a way nobody types is left as it is', () => {
  for (const host of ['[fd00::1]', 'gw.lan:8080', '192.168.1.254:8080']) { const c = cfg({ gateway: { host } }); assert.deepEqual(patchFor(c, answersNow(c, ASUS), ASUS), { patch: {} }, host); }
});

test('what is said about the boxes is what the settings hold: a reader switched off, a router that is read already, an answer that differs', async (t) => {
  const off = await house(t, { config: { layout: { boxes: 1, box: 'att' }, gateway: { enabled: false } }, first: ATT }).setup.state(); assert.match(off.readerOff, /switched off.*netmon parts on gateway/); assert.equal(off.moves, false);
  assert.equal((await house(t, { config: {} }).setup.state()).moves, true, 'the reader is on and would ask the router: the answer already chosen would switch it off');
  assert.equal((await house(t).setup.state()).moves, false, 'nothing is saved yet, so nothing differs from it');
  const router = async (r, facts = {}) => (await house(t, { config: { router: r }, over: { routerFacts: () => facts } }).setup.state()).router;
  const all = { host: '192.168.50.1', web: { enabled: true, pin: 'ab'.repeat(32) } };
  assert.deepEqual([await router({}), await router(all), await router(all, { routerLogin: true }), await router(all, { routerLogin: true, routerStopped: true }), await router({ push: { enabled: true } })], ['off', 'part', 'asks', 'part', 'fed']);
});

test('a box that Windows did not show at first is looked for again when the page is loaded again', async (t) => {
  let box = null; const asked = []; const h = house(t, { over: { firstBox: (again) => { asked.push(Boolean(again)); return box; } } });
  assert.match((await h.setup.state()).found, /shows no box/); box = ATT; assert.match((await h.setup.state()).found, /AT&T gateway/); assert.equal(asked.filter(Boolean).length, 2);
});

test('two presses at once save once', async (t) => {
  const h = house(t); const answers = await h.read(); const body = { answers, was: answers, start: true };
  const [a, b] = await Promise.all([h.setup.save(body), h.setup.save(body)]);
  assert.equal(a.error, undefined); assert.match(b.error, /still busy/); assert.equal(h.did.filter((d) => d === 'start').length, 1);
});

async function serving(t, opts = {}) {
  const h = house(t); let stopped = 0;
  const web = createServer({}, { port: 0, setup: h.setup, look: 'dusk', onStop: () => { stopped += 1; }, ...opts }); const port = await web.listen(); t.after(() => web.close());
  const ask = (path, o = {}) => fetch(`http://127.0.0.1:${port}${path}`, o);
  const post = (path, body, headers = {}) => ask(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { h, ask, post, port, stopped: () => stopped };
}

test('the setup server holds the screens and nothing of the monitor, and only this computer and its own page may ask', async (t) => {
  const s = await serving(t);
  const page = await (await s.ask('/')).text(); assert.match(page, /<html lang="en" data-look="dusk" data-app="setup"/);
  assert.equal((await (await s.ask('/api/setup')).json()).answers.boxes, 'two');
  for (const path of ['/api/snapshot', '/api/session', '/api/health', '/api/history', '/api/parts', '/api/autostart', '/nothing']) assert.equal((await s.ask(path)).status, 404, path);
  for (const path of ['/api/login', '/api/ask', '/api/settings', '/api/name', '/api/router/pause', '/api/import-log']) assert.equal((await s.post(path, {})).status, 404, path);
  const answers = await s.h.read(); const was = answers;
  assert.equal((await s.post('/api/setup', { answers, start: true }, { origin: 'http://elsewhere.example' })).status, 403);
  assert.equal((await s.post('/api/setup', { answers, start: true }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await s.ask('/api/setup', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ answers }) })).status, 415);
  assert.deepEqual(s.h.did, []);
  assert.equal((await s.post('/api/setup', { answers: { ...answers, boxes: 'x' } })).status, 400);
  assert.equal((await s.post('/api/setup', { answers, was, start: false })).status, 200); assert.ok(s.h.did.includes('write'));
  assert.equal((await s.post('/api/stop', {})).status, 200); await new Promise((r) => { setTimeout(r, 80); }); assert.equal(s.stopped(), 1);
  // another device, even one that reached the port, gets nothing
  const away = await serving(t, { isHere: () => false });
  for (const path of ['/', '/api/setup']) assert.equal((await away.ask(path)).status, 403);
  assert.equal((await away.post('/api/setup', { answers })).status, 403); assert.deepEqual(away.h.did, []);
});

test('the monitor\'s own server has no setup route', async (t) => {
  const web = createServer({ mode: 'demo' }, { port: 0 }); const port = await web.listen(); t.after(() => web.close());
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/setup`)).status, 404);
  assert.doesNotMatch(await (await fetch(`http://127.0.0.1:${port}/`)).text(), /<html[^>]*data-app/);
});

test('netmon setup screens opens on this computer, saves nothing by itself, and ends when it is told to', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const child = spawn(process.execPath, [NETMON, 'setup', 'screens', '--screens-port', '0', '--no-open', '--port', '59872'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home } }); t.after(() => child.kill());
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const ended = new Promise((resolve) => { child.on('exit', resolve); });
  while (!/http:\/\/localhost:\d+/.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); }
  const at = `http://127.0.0.1:${/http:\/\/localhost:(\d+)/.exec(out)[1]}`;
  const state = await (await fetch(`${at}/api/setup`)).json();
  assert.equal(state.saved, false); assert.equal(state.running, false); assert.equal(state.url, 'http://localhost:59872'); assert.match(state.steps.unlock, /netmon\.js.* router-login$/);
  await fetch(`${at}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(await ended, 0); assert.match(out, /Setup is closed/); assert.equal(existsSync(join(home, 'config.json')), false);
});

test('Ctrl+C is the same way out, and a monitor that an earlier window stopped is this one\'s to start', { skip: process.platform === 'win32' && 'Windows has no Ctrl+C to send from here' }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true })); const file = join(home, REST_FILE);
  writeFileSync(file, JSON.stringify({ again: true, stoppedAt: Date.now() - 10e3, started: { bind: null, port: '59874' }, by: 'an earlier window' }));
  const child = spawn(process.execPath, [NETMON, 'setup', 'screens', '--screens-port', '0', '--no-open', '--port', '59873'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home } }); t.after(() => child.kill('SIGKILL'));
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); const says = async (re) => { while (!re.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); } };
  await says(/stopped for the router steps the last time.*start --background --port 59874/); const { by } = JSON.parse(readFileSync(file, 'utf8')); assert.notEqual(by, 'an earlier window');
  child.kill('SIGINT'); await says(/Setup is closed[\s\S]*The monitor starts again in about 5 minutes/); assert.equal(JSON.parse(readFileSync(file, 'utf8')).again, true, 'a wait that is cut off leaves word');
  const stop = spawnSync(process.execPath, [NETMON, 'stop', '--port', '59874'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home }, encoding: 'utf8' }); assert.match(stop.stdout, /not running\. Setup was going to start it again, and that has been called off/); assert.equal(JSON.parse(readFileSync(file, 'utf8')).again, false);
});

test('a setup window whose last note could not be saved still follows a stop typed in another window, and no wait gets shorter for it', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-rest-')); t.after(() => rmSync(home, { recursive: true, force: true })); let now = 1e12;
  const rest = openRest(home, { now: () => now }); rest.set({ again: true, stoppedAt: now }); // the monitor was stopped for the router steps, and the file says so
  const tmp = join(home, `.${REST_FILE}.${process.pid}.tmp`); mkdirSync(tmp); // no file can be written in its place
  now += 30e3; rest.set({ askedAt: now }); rmSync(tmp, { recursive: true });
  assert.deepEqual([rest.get().again, rest.get().askedAt, rest.mine()], [true, now, true], 'nobody else wrote, so what only this window knows counts');
  assert.equal(byHand(home), true); // netmon stop, typed in another window
  assert.deepEqual([rest.get().again, rest.mine()], [false, false], 'the stop wins, so this window starts nothing');
  assert.deepEqual([rest.get().askedAt, rest.get().stoppedAt], [now, now - 30e3], 'the router is still not asked twice within the minute');
  byHand(home, { started: true }); assert.equal(rest.get().again, false); assert.equal(rest.get().askedAt, now);
  rest.set({ again: true }); assert.deepEqual([openRest(home).get().again, openRest(home).get().askedAt], [true, now], 'the next note reaches the file, with what was missing from it');
  assert.equal(byHand(home), true); assert.equal(rest.get().again, false, 'and the file is read as before');
});

test('the password press names the variable that is read off Windows, and no router password is left waiting', { skip: process.platform === 'win32' && 'on Windows the press opens the real password box' }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true })); const env = { ...process.env, NETMON_HOME: home, APPDATA: home };
  const secrets = () => readdirSync(home).filter((f) => f.endsWith('.secret')); const left = join(home, 'router-login-new.secret'); const long = new Date(Date.now() - 5 * 60e3);
  saveConfig(home, { router: { host: '192.168.50.1' } }); writeFileSync(left, 'left by a prompt that was cut off'); utimesSync(left, long, long);
  const child = spawn(process.execPath, [NETMON, 'setup', 'screens', '--screens-port', '0', '--no-open', '--port', '59883'], { env }); t.after(() => child.kill());
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); const ended = new Promise((resolve) => { child.on('exit', resolve); });
  while (!/http:\/\/localhost:\d+/.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); }
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${/http:\/\/localhost:(\d+)/.exec(out)[1]}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  assert.equal((await post('/api/setup', { router: { do: 'begin' } })).error, undefined);
  assert.equal((await post('/api/setup', { router: { do: 'login', user: 'admin' } })).error, 'On this system set the NETMON_ROUTER_LOGIN environment variable instead.');
  assert.deepEqual(secrets(), [], 'what the cut-off prompt left is cleared by the next one'); await post('/api/stop', {}); assert.equal(await ended, 0);
  for (const name of ['router-login', 'router-login-new', 'router-login-new-made-up']) writeFileSync(join(home, `${name}.secret`), 'made up');
  assert.match(spawnSync(process.execPath, [NETMON, 'forget-router-login'], { env, encoding: 'utf8' }).stdout, /Removed/); assert.deepEqual(secrets(), []);
});

// ---- the page of it ----
test('the real screens: from the first question to a running monitor, with every answer saved', async (t) => {
  const h = house(t); const s = await screens(h);
  assert.match(s.page.html(), /through a box at 192\.168\.50\.1\. It looks like an ASUS router\./); assert.equal(s.page.el('mode').textContent, 'Setup');
  assert.doesNotMatch(s.page.html(), /Leave setup|Sample/);
  await s.press('next', 'pick:att=yes'); await s.page.type('su-gw', ASUS.ip); await s.press('next');
  assert.match(s.said(), /router(&#39;|')s address/); assert.match(s.title(), /AT&amp;T/);
  await s.page.type('su-gw', '192.168.1.1'); await s.press('next'); await s.page.type('su-n-pc', 'Office PC'); await s.press('next', 'pick:who=house');
  await s.page.type('su-p1', 'made-up words'); await s.page.type('su-p2', 'made-up words'); assert.doesNotMatch(s.page.html(), /Sample/); await s.press('next');
  assert.match(s.page.html(), /Read at 192\.168\.1\.1, once a minute at most/); assert.deepEqual(h.did, [], 'nothing is saved before the button at the bottom');
  await s.press('pick:auto=on', 'start');
  assert.deepEqual(h.did, ['passcode', 'write', 'autostart true', 'start']);
  const c = h.config(); assert.deepEqual([c.gateway.host, c.gateway.enabled, c.house.pc, c.bind], ['192.168.1.1', true, 'Office PC', '0.0.0.0']);
  assert.equal(s.title(), 'The basic setup is done'); assert.match(s.page.html(), /Windows Firewall/);
  assert.match(s.page.html(), /data-su="begin">Connect my router/); assert.doesNotMatch(s.page.html(), /data-su="go:addr"/, 'the router steps begin with the press that stops the monitor');
  assert.doesNotMatch(s.helper(), /made-up words|192\.168|Office PC/);
  await s.page.go('#setup/login'); assert.equal(s.title(), 'The basic setup is done');
  assert.match(s.page.html(), /the gateway is asked once a minute at most/); assert.match(s.page.html(), /that window then lists what is left to do/);
  await s.press('open'); assert.equal(s.page.peek('location.href'), 'http://localhost:8787'); assert.ok(s.page.calls.some((c2) => c2.url === 'api/stop'));
  assert.ok(!s.page.calls.some((c2) => c2.url === 'api/snapshot'), 'the setup page never asks for the monitor\'s readings');
});

test('the real screens: a passcode chosen before still counts, and choosing another can be taken back', async (t) => {
  const h = house(t, { config: { bind: '0.0.0.0' }, passcode: 'made-up words', first: ATT }); const s = await screens(h);
  await s.press('next', 'next', 'next'); assert.match(s.page.html(), /The passcode chosen before still counts/);
  await s.press('repass'); assert.match(s.page.html(), /id="su-p1"/); await s.press('next'); assert.match(s.said(), /at least 6 characters\. Nothing was saved, and the passcode chosen before still counts\./);
  assert.match(s.page.html(), /can open it now/); assert.doesNotMatch(s.page.html(), /The safe choice is already picked/);
  await s.page.go('#setup/check'); assert.match(s.page.html(), /in the house too, with the passcode/, 'leaving it unfinished keeps the old one'); await s.page.go('#setup/page'); await s.press('repass');
  await s.press('back'); assert.match(s.page.html(), /The passcode chosen before still counts/);
  await s.press('next', 'save'); assert.deepEqual(h.did, ['autostart false'], 'the same answers again write nothing'); assert.equal(s.main(), 'Start the monitor');
});

test('the real screens: a reload starts at the beginning and says so, and a server that is gone is said in words', async (t) => {
  const s = await screens(house(t), '#setup/check'); assert.match(s.title(), /How does the internet/); assert.match(s.said(), /Setup starts at the beginning.*Nothing was saved yet/);
  const gone = await loadPage(PAGE, { app: 'setup', answers: { 'api/setup': () => { throw new TypeError('Failed to fetch'); } } });
  assert.match(gone.html(), /Setup is not answering/); assert.match(gone.html(), /data-retry/);
  const h = house(t); const lost = await screens(h); h.setup.save = async () => { throw new TypeError('Failed to fetch'); };
  await lost.press('skip', 'start'); assert.match(lost.said(), /Setup is not answering/); assert.equal(lost.main(), 'Save and start the monitor');
});

test('the real screens: a held Enter is one press, "Save the changes" starts nothing, and closing setup says so', async (t) => {
  const h = house(t, { config: {}, up: true, first: ATT }); const s = await screens(h);
  assert.match(s.page.html(), /Now running<\/b>the monitor, with the settings it started with/);
  await s.press('skip'); assert.equal(s.main(), 'Save the changes'); h.stop(); await s.press('start');
  assert.ok(!h.did.includes('start')); assert.equal(s.main(), 'Start the monitor'); await s.press('end'); assert.match(s.page.html(), /Setup is closed/);
  const held = await screens(house(t)); assert.equal(await held.page.key('su-go', 'Enter', { repeat: true }), true);
});

// The router's list can come another way (another computer feeds it) while the router's address is still saved here from before.
test('the real screens: a router whose list comes another way is on, and not called half done, with its address still saved', async (t) => {
  const s = await screens(house(t, { config: { router: { host: '192.168.50.1', push: { enabled: true } } }, first: ATT, up: true })); await s.press('skip', 'start'); await s.page.go('#setup/done'); await s.page.settle();
  assert.equal(s.title(), 'Where setup stands');
  assert.match(s.page.html(), /Reading the router<small>[^<]*<\/small><\/span><span class="tag st ok">On<\/span>/);
  assert.match(s.page.html(), /Nothing is half done\./); assert.doesNotMatch(s.page.html(), /half done: reading the router|Half done/);
});

test('the real screens: the review says which boxes a start would read', async (t) => {
  const review = async (o) => { const s = await screens(house(t, o)); await s.press('skip'); return s.page.html(); };
  assert.match(await review({}), /Starting reads this computer only, not a gateway or a router/);
  assert.match(await review({ first: ATT }), /Starting also starts reading the gateway once a minute at most/);
  const router = { host: '192.168.50.1', web: { enabled: true, pin: 'ab'.repeat(32) } }; const over = { routerFacts: () => ({ routerLogin: true }) };
  assert.match(await review({ config: { router, gateway: { enabled: false } }, over }), /Starting also starts reading the router once a minute at most/);
  assert.match(await review({ config: { router }, first: ATT, over }), /Starting also starts reading the gateway and the router, each once a minute at most/);
  assert.match(await review({ config: { layout: { boxes: 1, box: 'att' }, gateway: { enabled: false } }, first: ATT }), /Reading the gateway is switched off in the settings/);
  assert.match(await review({ config: {} }), /One answer is not what is saved/);
});
