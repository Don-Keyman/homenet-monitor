// Where setup stands: the list netmon setup ends with, and netmon setup --status prints by itself. It is worked out from
// what is saved on this computer only. Made-up settings; nothing here reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, merge } from '../src/config.js';
import { setupSteps, renderSteps, routerWalk } from '../src/setup-steps.js';

const cfg = (over = {}) => merge(DEFAULTS, over);
const step = (steps, id) => steps.find((s) => s.id === id);
const ROUTER = '192.0.2.1'; // a documentation address

test('a fresh install: the page is on this computer, the gateway is read, and every router way is off', () => {
  const steps = setupSteps(cfg(), {});
  assert.deepEqual(steps.map((s) => s.id), ['house', 'names', 'page', 'autostart', 'gateway', 'router', 'live-log', 'push', 'claude', 'claude-usage']);
  assert.equal(step(steps, 'page').line, 'This computer only.');
  assert.equal(step(steps, 'gateway').state, 'done');
  for (const id of ['router', 'live-log', 'push', 'claude']) assert.equal(step(steps, id).state, 'off', id);
  assert.match(renderSteps(steps).at(-1), /^Nothing is half done\.$/);
});

test('the router step names the one thing that is missing, in the order the README does them', () => {
  const next = (router, facts = {}) => step(setupSteps(cfg({ router }), facts), 'router');
  assert.match(next({}).next, /^netmon setup router /);
  assert.match(next({ web: { enabled: true } }).next, /router\.host/);
  assert.match(next({ host: ROUTER }).next, /router\.web\.enabled/);
  assert.equal(next({ host: ROUTER, web: { enabled: true } }).next, 'netmon router-login');
  assert.equal(next({ host: ROUTER, web: { enabled: true } }, { routerLogin: true }).next, 'netmon router-pin --trust');
  const done = next({ host: ROUTER, web: { enabled: true, pin: 'ab'.repeat(32) } }, { routerLogin: true });
  assert.equal(done.state, 'done'); assert.equal(done.next, null);
  // every router step is the owner's own choice, and the list says so
  for (const s of setupSteps(cfg(), {}).filter((x) => ['router', 'live-log', 'push'].includes(x.id))) assert.equal(s.yes, true, s.id);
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
  assert.equal(existsSync(join(home, 'config.json')), false, 'no settings file is made by looking');
});

test('netmon setup takes the names by flag, saves them, and leaves the rest as it was', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', '--pc-name', 'Den PC', '--router-name', 'Mesh hub', '--page', 'this', '--autostart', 'off', '--start', 'no');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Names: Den PC, Gateway, Mesh hub\./);
  assert.match(r.stdout, /Where setup stands/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { pageSwitches: true, house: { pc: 'Den PC', gateway: 'gateway', router: 'Mesh hub' } });
  // with no names given and nobody to ask, only the first setup's own mark is saved
  const home2 = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home2, { recursive: true, force: true }));
  assert.equal(run(home2, 'setup', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home2, 'config.json'), 'utf8')), { pageSwitches: true });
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
  assert.equal(step(att, 'gateway').state, 'done'); assert.match(step(att, 'router').line, /its one box is the gateway/); assert.ok(!/router is/.test(step(att, 'names').line));
  const asus = ids({ boxes: 1, box: 'asus' });
  assert.match(step(asus, 'router').next, /netmon setup router/); assert.ok(step(asus, 'live-log'));
  assert.equal(step(ids({ boxes: 3, box: 'x' }), 'house').line, step(setupSteps(cfg(), {}), 'house').line, 'anything odd is read as two boxes');
});

test('netmon setup takes the kind of house by flag and asks no name for a box that house lacks', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-setup-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = run(home, 'setup', '--boxes', 'one', '--box', 'other', '--page', 'this', '--autostart', 'off', '--start', 'no');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /House: one box, of a make the monitor cannot read yet\./); assert.match(r.stdout, /Names: PC, Wi-Fi router\./);
  assert.match(r.stdout, /The gateway reader is switched off/); assert.match(r.stdout, /\[ off\] Reading a gateway/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { pageSwitches: true, layout: { boxes: 1, box: 'other' }, gateway: { enabled: false } });
  // the same answer again leaves a reader the owner switched back on by hand alone
  writeFileSync(join(home, 'config.json'), JSON.stringify({ layout: { boxes: 1, box: 'other' }, gateway: { enabled: true } }));
  assert.equal(run(home, 'setup', '--boxes', 'one', '--box', 'other', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).gateway.enabled, true);
  assert.notEqual(run(home, 'setup', '--boxes', 'three', '--start', 'no').status, 0);
  assert.equal(run(home, 'setup', '--boxes', 'two', '--page', 'this', '--autostart', 'off', '--start', 'no').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { layout: { boxes: 2, box: null }, gateway: { enabled: true } });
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
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), { features: { ask: false }, gateway: { enabled: false } });
  assert.match(run(home, 'parts', 'off', 'ask').stdout, /already off/);
  const on = run(home, 'parts', 'on', 'router-list'); assert.match(on.stdout, /not switched on\. It needs a login/);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).router, undefined, 'a router way is never switched on from here');
  assert.notEqual(run(home, 'parts', 'off', 'nothing').status, 0);
});
