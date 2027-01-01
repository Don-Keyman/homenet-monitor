// Where setup stands: the list netmon setup ends with, and netmon setup --status prints by itself. It is worked out from
// what is saved on this computer only. Made-up settings; nothing here reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, merge } from '../src/config.js';
import { setupSteps, renderSteps, routerWalk, bareAddress, routerAddressProblem } from '../src/setup-steps.js';

const cfg = (over = {}) => merge(DEFAULTS, over);
const step = (steps, id) => steps.find((s) => s.id === id);
const ROUTER = '192.0.2.1'; // a documentation address

test('a fresh install: the page is on this computer, the gateway reader is on, and every router way is off', () => {
  const steps = setupSteps(cfg(), {});
  assert.deepEqual(steps.map((s) => s.id), ['house', 'names', 'page', 'autostart', 'gateway', 'router', 'live-log', 'push', 'claude', 'claude-usage']);
  assert.equal(step(steps, 'page').line, 'This computer only.');
  assert.equal(step(steps, 'gateway').state, 'on');
  for (const id of ['router', 'live-log', 'push', 'claude']) assert.equal(step(steps, id).state, 'off', id);
  assert.match(renderSteps(steps).at(-1), /^Nothing is half done\.$/);
});

test('the router step names the one thing that is missing, in the order the README does them', () => {
  const next = (router, facts = {}) => step(setupSteps(cfg({ router }), facts), 'router');
  assert.match(next({}).next, /^netmon setup router /);
  assert.match(next({ web: { enabled: true } }).next, /router\.host/);
  assert.equal(next({ host: ROUTER }).state, 'part'); assert.match(next({ host: ROUTER }).next, /^netmon setup screens, or netmon setup router /); // the setup screens save the address first. The README's undo leaves this too
  assert.equal(next({ host: ROUTER, web: { enabled: true } }).next, 'netmon router-login');
  assert.equal(next({ host: ROUTER, web: { enabled: true } }, { routerLogin: true }).next, 'netmon router-pin --trust');
  const done = next({ host: ROUTER, web: { enabled: true, pin: 'ab'.repeat(32) } }, { routerLogin: true });
  assert.equal(done.state, 'done'); assert.equal(done.next, null);
  // two refused sign-ins stop the monitor's tries, so it is not called done, and the walk asks for the login again
  const refused = { routerLogin: true, routerStopped: true }; const all = { host: ROUTER, web: { enabled: true, pin: 'ab'.repeat(32) } };
  assert.equal(next(all, refused).state, 'part'); assert.match(next(all, refused).next, /^sign in to the router's own page in a browser .* then netmon router-login$/);
  assert.deepEqual(routerWalk(cfg({ router: all }), refused).map((s) => s.id), ['login', 'check']);
  // every router step is the owner's own choice, and the list says so
  for (const s of setupSteps(cfg(), {}).filter((x) => ['router', 'live-log', 'push'].includes(x.id))) assert.equal(s.yes, true, s.id);
});

// The list never asks the gateway anything, so it calls the reading done only where what Windows already holds says the first box
// is an AT&T gateway. Otherwise it is "on", or it is the one thing to put right: left to find the gateway by itself behind a router,
// the reader would ask the router.
test('reading the gateway is "done" only when the first box looks like one, and is the next thing when it would ask the wrong box', () => {
  const gw = (over, firstBox) => step(setupSteps(cfg(over), { firstBox }), 'gateway');
  const BOX = '192.0.2.1';
  assert.equal(gw({}, { ip: '192.168.1.254', kind: 'att' }).state, 'done');
  assert.match(gw({}, { ip: '192.168.1.254', kind: 'att' }).line, /looks like an AT&T gateway/);
  const behind = gw({}, { ip: BOX, kind: 'asus' });
  assert.equal(behind.state, 'part');
  assert.match(behind.line, /^On, but it would ask the wrong box\..*looks like an ASUS router\.$/); assert.ok(behind.line.includes(BOX));
  assert.match(behind.next, /^netmon setup \(it asks where the gateway is\), or switch the reading off: netmon parts off gateway$/);
  assert.match(gw({}, { ip: BOX, kind: null }).line, /does not look like an AT&T gateway/);
  assert.match(renderSteps(setupSteps(cfg(), { firstBox: { ip: BOX, kind: 'asus' } })).at(-1), /^One thing is half done: reading the gateway\. Next: netmon setup /);
  // not known (no Windows, no way out), or an address the owner gave: on, and the page is where it shows
  for (const s of [gw({}, null), gw({}, undefined), gw({ gateway: { host: '192.168.1.254' } }, { ip: BOX, kind: 'asus' })]) { assert.equal(s.state, 'on'); assert.match(s.line, /The gateway line on the page says whether it answers\.$/); assert.equal(s.next, null); }
  assert.match(gw({ gateway: { host: '192.168.1.254' } }, null).line, /^On\. It asks 192\.168\.1\.254 once a minute/);
  // a house whose one box is the gateway by the owner's own word: the first box is the right one to ask, whatever it looks like
  assert.equal(gw({ layout: { boxes: 1, box: 'att' } }, { ip: BOX, kind: null }).state, 'on');
  assert.equal(gw({ gateway: { enabled: false } }, { ip: BOX, kind: 'asus' }).state, 'off');
  // a second computer that passes the router's readings on never asks the gateway, and the list says so
  const second = gw({ router: { relayTo: 'http://192.168.1.20:8788' } }, { ip: BOX, kind: 'asus' });
  assert.equal(second.state, 'off'); assert.match(second.line, /^Not read from this computer/);
  assert.match(renderSteps(setupSteps(cfg(), {})).join('\n'), /\n {2}\[ on \] Reading the gateway\n/);
});

// The setup screens save the router's address first and switch the reading on last, after a test sign-in that worked. Stopped anywhere
// in between, their last screen says the router is half done, so the list in the window says the same.
test('a router address that is saved while the reading is not on is half done, as the last setup screen says', (t) => {
  const pin = 'ab'.repeat(32);
  for (const [router, facts] of [[{ host: ROUTER }, {}], [{ host: ROUTER }, { routerLogin: true }], [{ host: ROUTER, web: { pin } }, { routerLogin: true }]]) {
    const steps = setupSteps(cfg({ router }), facts);
    assert.equal(step(steps, 'router').state, 'part'); assert.equal(step(steps, 'router').line, "The router's address is saved, and the reading is not switched on.");
    assert.match(renderSteps(steps).at(-1), /^One thing is half done: reading the Wi-Fi router's device list\. Next: netmon setup screens, or netmon setup router /);
    const short = renderSteps(steps, { short: true });
    assert.ok(short.includes("  [next] Reading the Wi-Fi router's device list")); assert.ok(!short.some((l) => l.startsWith('If your router is an ASUS')), 'no hint to begin what is begun');
  }
  // a house whose router list comes another way (fed by another computer here) has switched this off by choice: off as before, nothing half done
  const fed = setupSteps(cfg({ router: { host: ROUTER, push: { enabled: true } } }), { pushKey: true });
  assert.equal(step(fed, 'router').state, 'off'); assert.equal(renderSteps(fed).at(-1), 'Nothing is half done.');
  // what the address screen saves, read by the command. The gateway's address is named, as the screens save it behind a router: left to be
  // found, the gateway step would be the half-done one on a Windows computer whose first box is not a gateway, and the list would end with that
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.match(renderSteps(setupSteps(cfg({ gateway: { host: '192.168.1.254' }, router: { host: ROUTER } }), { firstBox: { ip: ROUTER, kind: 'asus' } })).at(-1), /^One thing is half done: reading the Wi-Fi router's device list\. /);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ gateway: { host: '192.168.1.254' }, router: { host: '192.168.50.1', web: { pin: null, enabled: false } } }));
  assert.match(run(home, 'setup', '--status').stdout, /\[next\] Reading the Wi-Fi router's device list\n[\s\S]*\nOne thing is half done: reading the Wi-Fi router's device list\. Next: /);
});

test('the list setup ends with is short: done is one line, half done is said in full, and what is off is counted', () => {
  const full = renderSteps(setupSteps(cfg(), {}));
  const short = renderSteps(setupSteps(cfg(), {}), { short: true });
  assert.ok(short.length < full.length / 2, `${short.length} lines against ${full.length}`);
  assert.deepEqual(short.slice(0, 4), ['Where setup stands', '  [done] This house', '  [done] Names', '  [done] Who can open the page']);
  assert.ok(short.includes('  [ off] 6 more things are off.'));
  assert.ok(!short.some((l) => /Live router events|Claude/.test(l)), 'nothing that is off is listed');
  assert.equal(short.at(-1), 'The whole list, with what each step needs: netmon setup --status');
  assert.ok(short.includes('If your router is an ASUS, the monitor can also list every device on it: netmon setup router'));
  // what is half done keeps its words and its next step, and the router hint waits for it
  const half = renderSteps(setupSteps(cfg({ bind: '0.0.0.0' }), { passcode: false }), { short: true });
  assert.ok(half.includes('  [next] Who can open the page') && half.includes('         Next: netmon passcode'));
  assert.ok(half.includes('One thing is half done: who can open the page. Next: netmon passcode'));
  assert.ok(!half.some((l) => l.startsWith('If your router is an ASUS')));
  const one = renderSteps([{ id: 'x', title: 'X', state: 'off', line: 'Off.', next: null, yes: false }], { short: true });
  assert.ok(one.includes('  [ off] 1 more thing is off.'));
  assert.deepEqual(renderSteps(setupSteps(cfg(), {}), {}), full, 'without short it is the whole list');
});

test('a page set to the house with no passcode is half done, and the list ends with that', () => {
  const steps = setupSteps(cfg({ bind: '0.0.0.0' }), { passcode: false });
  assert.equal(step(steps, 'page').state, 'part');
  assert.match(renderSteps(steps).at(-1), /^One thing is half done: who can open the page\. Next: netmon passcode$/);
  assert.equal(step(setupSteps(cfg({ bind: '0.0.0.0' }), { passcode: true }), 'page').state, 'done');
});

test('the list uses the names of the house, and holds no address, login or key', () => {
  const steps = setupSteps(cfg({ house: { pc: 'Den PC', gateway: 'Fiber box', router: 'Mesh hub' }, router: { host: ROUTER, web: { enabled: true, pin: 'ab'.repeat(32) }, push: { enabled: true } } }), { routerLogin: true, pushKey: true });
  const text = renderSteps(steps).join('\n');
  assert.match(text, /Reading the Fiber box/); assert.match(text, /Reading the Mesh hub's device list/);
  assert.ok(!text.includes(ROUTER) && !text.includes('abab'), 'no address and no fingerprint');
  assert.ok(!/[Tt]he PC\b|Wi-Fi router/.test(text));
});

// ---- the command itself, in a temporary data folder -------------------------
const SCRIPT = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
// APPDATA points at the temporary folder too: on Windows `setup --autostart off` would otherwise delete the real start-at-sign-in shortcut of whoever runs the tests.
const run = (home, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, NETMON_HOME: home, APPDATA: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });

test('netmon setup --status prints the list and writes nothing', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', '--status');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Where setup stands\n/);
  assert.match(r.stdout, /\[done\] Who can open the page\n\s+This computer only\./);
  assert.match(r.stdout, /\[ off\] Live router events\n/, 'the whole list, with what is off');
  assert.equal(existsSync(join(home, 'config.json')), false, 'no settings file is made by looking');
});

test('netmon setup takes the names by flag, saves them, and leaves the rest as it was', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', '--pc-name', 'Den PC', '--router-name', 'Mesh hub', '--page', 'this', '--autostart', 'off', '--start', 'no');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Names: Den PC, Gateway, Mesh hub\./);
  assert.match(r.stdout, /Where setup stands\n {2}\[done\] This house\n {2}\[done\] Names\n/, 'the short list');
  assert.doesNotMatch(r.stdout, /Live router events/); assert.match(r.stdout, /more things are off/);
  assert.match(r.stdout, /The whole list, with what each step needs: node \S*netmon\.js setup --status\n/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { pageSwitches: true, look: 'plain', pc: { expectedLinkMbps: 0 }, house: { pc: 'Den PC', gateway: 'gateway', router: 'Mesh hub' } });
  // with no names given and nobody to ask, only the first setup's own marks are saved: the page's switches, and the plain look first
  const home2 = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home2, { recursive: true, force: true }));
  assert.equal(run(home2, 'setup', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home2, 'config.json'), 'utf8')), { pageSwitches: true, look: 'plain', pc: { expectedLinkMbps: 0 } });
  // setup that ends before the boxes are answered saves nothing, so the next one asks from the beginning
  const home3 = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home3, { recursive: true, force: true }));
  assert.notEqual(run(home3, 'setup', '--boxes', 'three', '--start', 'no').status, 0); assert.equal(existsSync(join(home3, 'config.json')), false);
});

test('a one-box house: setup lists only what that house has', () => {
  const ids = (layout, over = {}) => setupSteps(cfg({ layout, ...over }), {});
  const other = ids({ boxes: 1, box: 'other' });
  assert.match(step(other, 'house').line, /^One box, of a make the monitor cannot read yet\./);
  assert.equal(step(other, 'names').line, 'This computer is "PC" and the router is "Wi-Fi router".');
  assert.equal(step(other, 'gateway').state, 'part'); assert.equal(step(other, 'router').next, null);
  assert.equal(step(other, 'live-log'), undefined); assert.equal(step(other, 'push'), undefined);
  assert.equal(step(ids({ boxes: 1, box: 'other' }, { gateway: { enabled: false } }), 'gateway').state, 'off');
  const att = ids({ boxes: 1, box: 'att' });
  assert.equal(step(att, 'gateway').state, 'on'); assert.match(step(att, 'router').line, /its one box is the gateway/); assert.ok(!/router is/.test(step(att, 'names').line));
  const asus = ids({ boxes: 1, box: 'asus' });
  assert.match(step(asus, 'router').next, /netmon setup router/); assert.ok(step(asus, 'live-log'));
  assert.equal(step(ids({ boxes: 3, box: 'x' }), 'house').line, step(setupSteps(cfg(), {}), 'house').line, 'anything odd is read as two boxes');
});

test('netmon setup takes the kind of house by flag and asks no name for a box that house lacks', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', '--boxes', 'one', '--box', 'other', '--page', 'this', '--autostart', 'off', '--start', 'no');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /House: one box, of a make the monitor cannot read yet\./); assert.match(r.stdout, /Names: PC, Wi-Fi router\./);
  assert.match(r.stdout, /The gateway reader is switched off/); assert.match(run(home, 'setup', '--status').stdout, /\[ off\] Reading a gateway/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { pageSwitches: true, look: 'plain', pc: { expectedLinkMbps: 0 }, layout: { boxes: 1, box: 'other' }, gateway: { enabled: false } });
  // the same answer again leaves a reader the owner switched back on by hand alone
  writeFileSync(join(home, 'config.json'), JSON.stringify({ layout: { boxes: 1, box: 'other' }, gateway: { enabled: true } }));
  assert.equal(run(home, 'setup', '--boxes', 'one', '--box', 'other', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).gateway.enabled, true);
  assert.notEqual(run(home, 'setup', '--boxes', 'three', '--start', 'no').status, 0);
  assert.equal(run(home, 'setup', '--boxes', 'two', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { layout: { boxes: 2, box: null }, gateway: { enabled: true } });
});

test('setup that is broken off leaves no settings file, so the double-click file runs it again', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(run(home, 'setup', '--boxes', 'three', '--start', 'no').status, 1); assert.equal(existsSync(join(home, 'config.json')), false);
  const cmd = readFileSync(new URL('../Home network monitor.cmd', import.meta.url), 'utf8');
  assert.ok(!/[^\r]\n/.test(cmd), 'every line ends the way Windows needs it to');
  assert.match(cmd, /if not exist "%NM_HOME%\\config\.json" goto first\r\n/); assert.match(cmd, /\r\n:first\r\n(rem [^\r]*\r\n)?node bin\\netmon\.js setup screens\r\n/, 'the first double-click opens the screens');
  // setup that was closed before anything was saved: it says that, and does not go on to the words for a monitor that is set up and not running
  assert.match(cmd, /setup screens\r\n(rem [^\r]*\r\n)?if not exist "%NM_HOME%\\config\.json" goto unsaved\r\n/);
  assert.match(cmd, /\r\n:unsaved\r\necho Nothing was saved[^\r]* To run setup, double-click this file again\.\r\npause\r\nexit \/b 1\r\n:down\r\n/);
});

test('setup screens closed before anything was saved says so in the window, and lists no steps as if setup were done', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const child = spawn(process.execPath, [SCRIPT, 'setup', 'screens', '--screens-port', '0', '--no-open', '--port', '59868'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home } }); t.after(() => child.kill());
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const ended = new Promise((resolve) => { child.on('exit', resolve); });
  while (!/http:\/\/localhost:\d+/.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); }
  await fetch(`http://127.0.0.1:${/http:\/\/localhost:(\d+)/.exec(out)[1]}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); // the screens' own Close setup
  assert.equal(await ended, 0, out); assert.equal(existsSync(join(home, 'config.json')), false);
  assert.match(out, /Setup is closed\.\nNothing was saved, so setup is still to be done\. To open it again: node \S*netmon\.js setup screens\n$/);
  assert.doesNotMatch(out, /Where setup stands|Nothing is half done|Change any of this later/);
});

// Asking for help is only ever a question: typed after a command it must not run that command.
test('--help after a command prints the short help and changes nothing', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const args of [['setup', '--help'], ['setup', '-h'], ['setup', '--page', 'this', '--help'], ['parts', 'off', 'ask', '--help']]) {
    const r = run(home, ...args);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^Home network monitor: one page/); assert.equal(r.stderr, '');
    assert.doesNotMatch(r.stdout, /Home network monitor setup|Where setup stands|The Ask tab: off/, args.join(' '));
    assert.equal(existsSync(join(home, 'config.json')), false, `${args.join(' ')} saved nothing`);
  }
});

test('setup beside a running monitor says when what was changed takes effect, and only when something was', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); const monitor = net.createServer((s) => s.end()); await new Promise((r) => { monitor.listen(0, '127.0.0.1', r); });
  t.after(() => { monitor.close(); rmSync(home, { recursive: true, force: true }); });
  const said = (port, name) => new Promise((done) => { // not spawnSync: the stand-in has to answer meanwhile
    const p = spawn(process.execPath, [SCRIPT, 'setup', '--port', String(port), '--pc-name', name, '--page', 'this', '--autostart', 'off', '--start', 'no'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('close', () => done(/keeps the settings it started with/.test(out)));
  });
  const port = monitor.address().port;
  assert.equal(await said(port, 'Den PC'), true); assert.equal(await said(port, 'Den PC'), false); assert.equal(await said(1, 'Attic PC'), false);
  writeFileSync(join(home, 'keeper.json'), JSON.stringify({ token: 'a'.repeat(32) })); assert.equal(await said(1, 'Loft PC'), false); // left behind by a shutdown: nothing is running
});

test('an address is taken the way a browser shows it, and the gateway\'s own is not taken for the router\'s', () => {
  for (const s of ['192.168.50.1', ' 192.168.50.1 ', 'http://192.168.50.1/', 'https://192.168.50.1:8443', 'HTTPS://192.168.50.1/Main_Login.asp', '"http://192.168.50.1"', '192.168.50.1:80']) assert.equal(bareAddress(s), '192.168.50.1', s);
  assert.equal(bareAddress('  '), ''); assert.equal(bareAddress('router.example'), 'router.example');
  const GW = '192.168.1.254'; const att = { ip: GW, kind: 'att' };
  assert.equal(routerAddressProblem('192.168.50.1', cfg(), att), null); assert.match(routerAddressProblem('router.example', cfg(), att), /not an address inside a house/);
  assert.match(routerAddressProblem(GW, cfg(), att), /gateway's address/); assert.match(routerAddressProblem(GW, cfg({ gateway: { host: GW } }), null), /gateway's address/);
  assert.equal(routerAddressProblem(GW, cfg(), { ip: GW, kind: 'asus' }), null); assert.equal(routerAddressProblem(GW, cfg({ layout: { boxes: 1, box: 'asus' } }), att), null); // the owner's own word on what the one box is
  assert.equal(routerAddressProblem(GW, cfg({ gateway: { host: '192.168.50.1' } }), att), null); // the settings name another box as the gateway, so .254 is a guess no longer
});

test('a slip in the settings file is named with its file, and does not keep the monitor from being stopped', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), '{ "pingLog": { "file": "C:\\Users\\me\\log.txt" } }'); writeFileSync(join(home, 'keeper.json'), JSON.stringify({ token: 'a'.repeat(32) }));
  const r = run(home, 'stop', '--port', '1');
  assert.equal(r.status, 0, r.stderr); assert.ok(r.stderr.includes('config.json could not be read:') && r.stderr.includes(join(home, 'config.json')) && r.stderr.includes('forward slashes'));
  assert.equal(existsSync(join(home, 'keeper.json')), false, 'a hidden monitor is called off');
});

test('the router walk: only the steps still missing, in order, always ending with a look, and none of them a sign-in', () => {
  const ids = (router, facts) => routerWalk(cfg({ router }), facts).map((s) => s.id);
  assert.deepEqual(ids({}, {}), ['address', 'switch', 'login', 'trust', 'check']);
  assert.deepEqual(ids({ host: ROUTER, web: { enabled: true } }, { routerLogin: true }), ['trust', 'check']);
  assert.deepEqual(ids({ host: ROUTER, web: { enabled: true, pin: 'ab'.repeat(32) } }, { routerLogin: true }), ['check']);
  const all = routerWalk(cfg(), {});
  assert.deepEqual(all.filter((s) => s.live).map((s) => s.id), ['trust', 'check'], 'the steps that connect to the router say so');
  assert.deepEqual(all.map((s) => s.command), [null, null, 'router-login', 'router-pin --trust', 'router-check']);
  assert.ok(all.every((s) => !/sign-in/.test(s.command || '')), 'no step is a sign-in');
});

test('netmon setup router needs a terminal: without one it stops and changes nothing', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', 'router');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs a terminal window\. Nothing was changed\./);
  assert.equal(existsSync(join(home, 'config.json')), false);
});

test('netmon parts: the list, one step to switch a part off, and no shortcut to switch a router way on', async (t) => {
  const { PARTS, partPatch, partIsOn, renderParts } = await import('../src/setup-steps.js');
  for (const p of PARTS) { assert.equal(typeof partIsOn(cfg(), p), 'boolean', p.id); assert.equal(partIsOn(cfg(partPatch(p, false)), p), false, p.id); assert.equal(partIsOn(cfg(partPatch(p, true)), p), true, p.id); }
  assert.deepEqual(partPatch(PARTS.find((p) => p.id === 'broadband'), true), { gateway: { broadband: { enabled: true } } });
  assert.match(renderParts(cfg()).join('\n'), /\[ on\] ask +The Ask tab/);
  const home = mkdtempSync(join(tmpdir(), 'netmon-parts-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.match(run(home, 'parts').stdout, /^What is switched on\n/); assert.equal(existsSync(join(home, 'config.json')), false, 'looking writes nothing');
  assert.match(run(home, 'parts', 'off', 'ask').stdout, /The Ask tab: off\./);
  assert.match(run(home, 'parts', 'off', 'gateway').stdout, /Reading the gateway: off\./);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { look: 'plain', pc: { expectedLinkMbps: 0 }, pageSwitches: true, features: { ask: false }, gateway: { enabled: false } }); // a settings file made by any command is a new install's
  assert.match(run(home, 'parts', 'off', 'ask').stdout, /already off/);
  const on = run(home, 'parts', 'on', 'router-list'); assert.match(on.stdout, /not switched on\. It needs a login/);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).router, undefined, 'a router way is never switched on from here');
  assert.notEqual(run(home, 'parts', 'off', 'nothing').status, 0);
});

test('every test that runs setup or autostart keeps the real Startup folder out of it', () => {
  // Both commands write or delete the start-at-sign-in shortcut under APPDATA. Run with the real one, a test run on a Windows PC rewrites that PC's own shortcut.
  const dir = fileURLToPath(new URL('.', import.meta.url)); const bad = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.test.js'))) {
    const lines = readFileSync(join(dir, name), 'utf8').split('\n');
    if (!lines.some((l) => /\b\w+\(\s*\w+\s*,\s*'(setup|autostart)'|\[\s*[A-Z]+\s*,\s*'(setup|autostart)'/.test(l))) continue;
    lines.forEach((l, i) => { if (/\.\.\.process\.env, NETMON_HOME/.test(l) && !/APPDATA/.test(l)) bad.push(`${name}:${i + 1}`); });
  }
  assert.deepEqual(bad, []);
});
