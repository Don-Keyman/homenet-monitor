// The router steps of the setup screens (netmon setup screens), against the stand-in router on this computer. What they must hold to:
// the monitor is stopped meanwhile and never makes the first sign-in, the router is asked once a minute at most, one refusal stops
// everything until the password is entered again, a second one locks and stays locked, and the password never reaches the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openGuard } from '../src/router-guard.js';
import { askInBox } from '../src/secrets.js';
import { saveConfig } from '../src/config.js';
import { openRest, byHand, REST_FILE } from '../src/setup-rest.js';
import { makeToken, writeLicence } from '../src/keeper-files.js';
import { startFakeRouter, tlsSkip, LOOPBACK_NET } from './helpers/fake-router.js';
import { house, screens, ASUS, ATT, OTHER } from './helpers/setup.js';

const skip = tlsSkip(); const PASS = 'made-up-pass-1'; const MIN = 60e3;
/** A house whose router is the stand-in one, with a clock the test moves and a start the test lets go. */
async function withRouter(t, { router = {}, config = {}, up = true, home = null, fake = null, ...more } = {}) {
  const r = fake || await startFakeRouter(router); if (!fake) t.after(() => r.stop());
  const clock = { t: Date.now() }; const timers = [];
  const h = house(t, { up, home, config: home ? null : { router: { host: r.host, web: { port: r.port } }, gateway: { enabled: false }, ...config }, now: () => clock.t, ...more,
    router: { networks: () => [LOOPBACK_NET], houseAddress: () => true, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => { timers.pop(); }, ...more.router } });
  const counts = () => [r.connections, r.loginAttempts, r.signOuts];
  return { ...h, r, clock, timers, counts, later: (ms = MIN) => { clock.t += ms; }, code: r.fingerprint256 };
}
/** As far as the test sign-in: the login typed and the code compared. */
async function ready(h, word = PASS) { await h.press('begin'); h.login.next = word; await h.press('login', { user: 'admin' }); const c = await h.press('compare', { code: h.code }); assert.equal(c.error, undefined); h.later(); return h; }

test('the router steps, all the way: one look at the code, one sign-in, one sign-out, and only then is reading switched on', { skip }, async (t) => {
  const h = await withRouter(t); const s = async () => (await h.setup.state()).steps;
  let r = await h.press('begin'); assert.deepEqual([r.error, r.running, r.steps.held], [undefined, false, 'again']); assert.deepEqual(h.did, ['stop']);
  assert.match((await h.press('compare', { code: h.code })).error, /comes later/); assert.match((await h.press('signin')).error, /comes later/); assert.deepEqual(h.counts(), [0, 0, 0]);
  assert.match((await h.press('login', { user: 'admin' })).error, /The box was closed/); assert.equal((await s()).login, false);
  h.login.next = PASS; r = await h.press('login', { user: ' admin ' }); assert.equal(r.received, PASS.length); assert.ok(!JSON.stringify(r).includes(PASS), 'the page is told how long it is, and no more');
  assert.match((await h.press('compare', { code: `${h.code}:AA` })).error, /64/); assert.deepEqual(h.counts(), [0, 0, 0], 'a code that is not whole asks the router nothing');
  r = await h.press('compare', { code: h.code.replace(/^../, (p) => (p === '00' ? '11' : '00')) }); assert.match(r.error, /did not match what the router showed, so nothing was saved/); assert.ok(!r.error.includes(h.code)); assert.equal((await s()).code, false);
  assert.match((await h.press('compare', { code: h.code })).error, /once a minute at most, so nothing was sent yet. Press again in 60 seconds/); assert.deepEqual(h.counts(), [1, 0, 0]);
  h.later(); r = await h.press('compare', { code: h.code.toLowerCase().replace(/:/g, ' ') }); assert.equal(r.steps.code, true); assert.equal(h.config().router.web.pin, h.code.replace(/:/g, ''));
  assert.match((await h.press('signin')).error, /Press again in 60 seconds/); assert.deepEqual(h.counts(), [2, 0, 0]); assert.equal(h.config().router.web.enabled, false, 'a monitor that starts now does not sign in');
  h.later(); r = await h.press('signin'); assert.deepEqual([r.error, r.steps.on, r.steps.devices, r.steps.signs, r.steps.looks, r.router], [undefined, true, 3, 1, 3, 'asks']);
  assert.deepEqual([h.r.loginAttempts, h.r.signOuts], [1, 1]); assert.equal(h.config().router.web.enabled, true); assert.equal(openGuard(h.home).state().refused, 0);
  // the monitor starts again at the end, five minutes after it was stopped at the soonest and a minute after the router was last asked
  r = await h.press('finish'); assert.ok(!h.did.includes('start')); assert.equal(h.timers[0].ms, 5 * MIN - 2 * MIN); assert.equal(r.steps.startsIn, 180);
  await h.timers[0].fn(); r = await h.setup.state(); assert.deepEqual([r.running, r.own, r.steps.held], [true, true, '']); assert.equal(await h.setup.leave(), null);
});

for (const [what, code] of [['a wrong password', null], ['a refusal it gives no reason for', '99']]) {
  test(`one refusal stops everything until the password is entered again, and a second one locks: ${what}`, { skip }, async (t) => {
    const h = await withRouter(t); await ready(h, code ? PASS : 'not-the-password'); if (code) h.r.set({ code });
    let r = await h.press('signin'); assert.deepEqual([r.error, r.steps.stop, r.steps.lock, r.steps.refused, r.steps.on], [undefined, true, '', 1, false]);
    const sent = h.counts(); h.later(); // nothing that is pressed sends anything now
    for (const [step, more] of [['signin'], ['compare', { code: h.code }]]) assert.equal((await h.press(step, more)).at, 'login');
    // setup opened afresh knows it too: the refusal is on disk
    const again = await withRouter(t, { home: h.home, fake: h.r, up: false }); again.login.word = 'not-the-password'; again.clock.t = h.clock.t; await again.press('begin');
    assert.equal((await again.press('signin')).at, 'login'); assert.deepEqual(h.counts(), sent);
    again.login.next = 'also-not-it'; r = await again.press('login', { user: 'admin' }); assert.deepEqual([r.steps.stop, r.steps.refused], [false, 1]);
    assert.match((await again.press('signin')).error, /Press again in 60 seconds/, 'never within a minute of the refusal');
    again.later(); if (code) h.r.set({ code }); r = await again.press('signin'); assert.deepEqual([r.steps.stop, r.steps.lock], [true, 'setup']); assert.equal(h.r.loginAttempts, 2);
    again.later(10 * MIN); again.did.length = 0; again.login.next = PASS;
    for (const step of ['login', 'compare', 'signin', 'begin']) await again.press(step, { user: 'admin', code: h.code });
    assert.deepEqual(again.did, [], 'no box is opened any more'); assert.equal(h.r.loginAttempts, 2); assert.equal(h.config().router.web.enabled, false);
    const third = await withRouter(t, { home: h.home, fake: h.r, up: false }); assert.equal((await third.setup.state()).steps.lock, 'setup');
    // the typed command is the way out, and it is the one place that starts the count again
    openGuard(h.home).clear(); assert.equal((await third.setup.state()).steps.lock, '');
  });
}

test('a good sign-in after one refusal starts the count again, and a router that locked itself is said as that', { skip }, async (t) => {
  const h = await withRouter(t); await ready(h, 'not-the-password'); await h.press('signin'); h.login.next = PASS; await h.press('login', { user: 'admin' }); h.later();
  const r = await h.press('signin'); assert.deepEqual([r.error, r.steps.on, r.steps.refused, r.steps.signs], [undefined, true, 0, 2]);
  const l = await withRouter(t); await ready(l); l.r.set({ code: '7' }); assert.equal((await l.press('signin')).steps.lock, 'router');
});

test('a sign-in that failed for another reason than a refusal is said in words, counts as no refusal, and switches nothing on', { skip }, async (t) => {
  const h = await withRouter(t); await ready(h); h.r.set({ seat: 'taken' });
  let r = await h.press('signin'); assert.match(r.error, /Someone is signed in to the router's admin page/); assert.equal((await h.setup.state()).steps.stop, false);
  h.r.set({ seat: 'free', data: 'garbage' }); h.later(); r = await h.press('signin'); assert.match(r.error, /accepted the sign-in, but its device list could not be read/); assert.equal(h.r.signOuts, 1);
  h.r.set({ data: 'ok' }); await h.r.swapCertificate(); h.later(); const tries = h.r.loginAttempts; r = await h.press('signin'); assert.match(r.error, /not the one you trusted, so no sign-in was tried/); assert.equal(r.at, 'code'); assert.equal(h.r.loginAttempts, tries);
  await h.r.down(); h.later(); r = await h.press('signin'); assert.match(r.error, /did not answer/); await h.r.up();
  assert.equal(h.config().router.web.enabled, false);
});

test('the router\'s address: inside the house, not the gateway\'s, on this computer\'s network, and another one is another box', async (t) => {
  const config = { gateway: { host: '192.168.50.254' }, router: { host: '192.168.50.7', web: { enabled: true, pin: 'ab'.repeat(32) } } };
  const h = house(t, { config, first: ASUS }); await h.press('begin'); const at = (host) => h.press('address', { host });
  for (const [host, words] of [['8.8.8.8', /not an address inside a house/], ['', /not an address inside a house/], ['192.168.50.254', /the gateway's address/], ['192.168.1.1', /not on the network of 192\.168\.1\.1/]]) assert.match((await at(host)).error, words);
  assert.deepEqual(h.config().router.host, '192.168.50.7'); assert.equal((await at('192.168.50.7')).steps.code, true, 'the same address keeps its code');
  const r = await at('http://192.168.50.1/'); assert.deepEqual([r.steps.host, r.steps.code, r.steps.on], ['192.168.50.1', false, false]); assert.equal(h.config().router.web.enabled, false);
  // the first box is offered only where it can be the router
  const offer = async (o) => (await house(t, { config: {}, ...o }).setup.state()).steps.offer;
  assert.deepEqual([await offer({ first: ASUS }), await offer({ first: ATT }), await offer({ first: OTHER }), await offer({ first: null }), await offer({ first: OTHER, config: { layout: { boxes: 1, box: 'asus' } } })], [ASUS.ip, '', '', '', OTHER.ip]);
});

test('the router steps begin only where they can, and never while a monitor runs', async (t) => {
  const refused = async (o, words) => { const h = house(t, o); assert.match((await h.press('begin')).error, words); assert.deepEqual(h.did, [], 'nothing was stopped'); };
  await refused({}, /Save the basic setup first/); await refused({ config: { layout: { boxes: 1, box: 'att' }, gateway: { enabled: true } }, up: true }, /no router that the monitor can read/);
  await refused({ config: { router: { push: { enabled: true } } }, up: true }, /set up already/); await refused({ config: {}, up: true, kept: false }, /started in a window of its own.*Nothing was changed/);
  const h = house(t, { config: {} }); assert.match((await h.press('address', { host: ASUS.ip })).error, /Press "Connect my router"/); assert.equal(h.config().router.host, null);
  await h.press('begin'); assert.deepEqual(h.did, []); await h.setup.save({ start: true }); h.did.length = 0; // nothing ran, so nothing is stopped or started again by itself
  const again = house(t, { config: {}, up: true }); await again.press('begin'); saveConfig(again.home, {}); assert.equal((await again.press('nonsense')).error, 'Setup does not know that press.');
  assert.equal((await house(t, { config: {}, up: true, over: { monitor: { running: async () => true, kept: () => true, stop: async () => 'It could not be stopped.', start: async () => {}, url: () => '', phones: () => [], line: () => '' } } }).press('begin')).error, 'It could not be stopped.');
});

test('a monitor that was stopped for the router steps is started again, also when setup is closed halfway', async (t) => {
  let now = 1e12; const timers = []; const opts = { config: {}, up: true, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => { timers.length = 0; } } };
  const h = house(t, opts); await h.press('begin'); now += MIN; assert.equal(await h.setup.leave(), 4 * MIN); assert.match((await h.press('begin')).error, /Setup is closing/); await h.setup.start(); assert.equal(await h.setup.leave(), null);
  const pressed = house(t, opts); await pressed.press('begin'); const r = await pressed.setup.save({ start: true }); assert.deepEqual([r.running, r.steps.startsIn], [false, 300]); assert.ok(!pressed.did.includes('start'), 'a start that is pressed waits as well');
  await pressed.press('begin'); assert.equal(timers.length, 0, 'going back to the steps calls it off'); assert.equal((await pressed.setup.state()).steps.startsIn, null);
  await pressed.press('finish'); await timers[0].fn(); assert.equal(pressed.did.filter((d) => d === 'start').length, 1);
  const idle = house(t, { ...opts, up: false }); await idle.press('begin'); await idle.press('finish'); assert.equal((await idle.setup.state()).steps.startsIn, null); assert.equal(await idle.setup.leave(), null);
});

test('setup closed and opened again keeps the router\'s minute and the monitor\'s five, and the new window starts the monitor', { skip }, async (t) => {
  const h = await withRouter(t); const opened = async () => { const g = await withRouter(t, { home: h.home, fake: h.r, up: false }); g.login.word = PASS; g.clock.t = h.clock.t; return g; };
  await h.press('begin'); h.login.next = PASS; await h.press('login', { user: 'admin' }); await h.press('compare', { code: h.code }); h.later(5e3); assert.equal(await h.setup.leave(), 5 * MIN - 5e3); assert.equal(h.setup.mine(), true);
  let g = await opened(); assert.equal(await g.setup.open(), true); assert.equal(h.setup.mine(), false, 'the window that waits leaves the start to this one'); assert.equal(g.timers[0].ms, 5 * MIN - 5e3);
  await g.press('begin'); assert.equal(g.timers.length, 0, 'not in the middle of the steps'); assert.match((await g.press('compare', { code: h.code })).error, /Press again in 55 seconds/); assert.match((await g.press('signin')).error, /Press again in 55 seconds/); assert.deepEqual(h.counts(), [1, 0, 0]);
  g.later(); h.r.set({ seat: 'taken' }); assert.match((await g.press('signin')).error, /Someone is signed in/); const tries = h.r.loginAttempts;
  h.clock.t = g.clock.t + 10e3; g = await opened(); await g.setup.open(); g.login.next = PASS; await g.press('login', { user: 'admin' }); assert.match((await g.press('signin')).error, /Press again in 50 seconds/, 'also after the password was entered again'); assert.equal(h.r.loginAttempts, tries);
  const r = await g.setup.save({ start: true }); assert.deepEqual([r.running, r.steps.startsIn], [false, 225]); assert.ok(!g.did.includes('start')); await g.timers[0].fn(); assert.ok(g.did.includes('start'));
  // a window that was cut off, however long ago, leaves the start to the next one, also while the monitor is still ending. One that was started or stopped by hand since leaves nothing to start
  const old = async (more, ms, between = () => {}) => { openRest(h.home).set({ again: true, stoppedAt: h.clock.t }); between(); const o = await withRouter(t, { home: h.home, fake: h.r, up: false, ...more }); o.clock.t = h.clock.t + ms; return [await o.setup.open(), await o.setup.leave()]; };
  assert.deepEqual(await old({}, 30 * 3600e3), [true, 0]); assert.deepEqual(await old({ up: true, kept: false }, 10e3), [true, 5 * MIN - 10e3]); assert.deepEqual(await old({ up: true }, 10e3), [false, null]);
  assert.deepEqual(await old({}, 10e3, () => assert.equal(byHand(h.home), true)), [false, null]); assert.equal(byHand(h.home), false);
});

test('closing setup waits for the press that is still under way, so the monitor never starts in the middle of it', { skip }, async (t) => {
  const h = await withRouter(t); await ready(h); h.later(10 * MIN); h.r.set({ delayMs: 40 }); const pressed = h.press('signin'); await new Promise((r) => { setTimeout(r, 30); });
  assert.equal(h.r.signOuts, 0); assert.equal(await h.setup.leave(), MIN); assert.equal(h.r.signOuts, 1); assert.equal((await pressed).steps.on, true); assert.match((await h.press('compare', { code: h.code })).error, /Setup is closing/);
});

test('a refusal the monitor meets later stops the steps too, and a login that was never tried is not taken for one that worked', { skip }, async (t) => {
  const h = await withRouter(t); await ready(h); await h.press('signin'); await h.press('finish'); h.later(5 * MIN); await h.timers[0].fn(); const mon = openGuard(h.home, { now: () => h.clock.t }); mon.tried(); mon.refused(); h.later();
  let r = await h.setup.state(); assert.deepEqual([r.steps.stop, r.steps.refused, r.router], [true, 1, 'part']); await h.press('begin'); const sent = h.counts(); assert.equal((await h.press('signin')).at, 'login'); assert.equal((await h.press('compare', { code: h.code })).at, 'login'); assert.deepEqual(h.counts(), sent);
  // the typed setup, stopped before its certificate step: reading on, a login saved, no code
  const typed = await withRouter(t, { first: ASUS, config: { router: { web: { enabled: true } } } }); saveConfig(typed.home, { router: { host: typed.r.host, web: { port: typed.r.port } } }); typed.login.word = 'never-tried';
  const s = await screens(typed); await s.press('skip', 'start', 'begin'); await s.page.type('su-code', typed.code); await s.press('compare'); assert.equal(typed.config().router.web.enabled, false); await s.press('next'); assert.match(s.page.html(), /data-su="signin"/);
});

test('the start: comes back after a hidden monitor that did not answer yet, waits when it was asked for, and not at all when the person said so', async (t) => {
  let now = 1e12; const timers = []; const o = (more) => ({ config: {}, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => { timers.length = 0; } }, ...more }); const steps = async (h) => (await h.setup.state()).steps;
  let kept = true; const quiet = house(t, o({ over: { monitor: { running: async () => false, kept: () => kept, stop: async () => { kept = false; return null; }, start: async () => {}, url: () => '', phones: () => [], line: () => '' } } }));
  await quiet.press('begin'); assert.equal((await steps(quiet)).held, 'again'); assert.equal(await quiet.setup.leave(), 5 * MIN);
  const asked = house(t, o()); await asked.press('begin'); openRest(asked.home).set({ askedAt: now }); now += 20e3; assert.equal((await asked.setup.save({ start: true })).steps.startsIn, 40); await asked.press('begin'); assert.equal(await asked.setup.leave(), 40e3, 'a start that was asked for is not lost by going back to the steps');
  const off = house(t, o({ up: true })); await off.press('begin'); let r = await off.save({}, false); assert.deepEqual([r.notes, r.steps.held], [[], 'again'], 'saving a change in a second tab calls nothing off'); r = await off.save({}, false, undefined, true); assert.match(r.notes.join(), /To start it later/); assert.equal(r.steps.held, 'idle'); assert.equal(await off.setup.leave(), null);
  // stopped again within a minute of a start: it is not said to be on its way
  timers.length = 0; const twice = house(t, o({ up: true })); await twice.press('begin'); now += 5 * MIN; await twice.press('finish'); await timers[0].fn(); assert.equal((await steps(twice)).startsIn, 0); now += 20e3; await twice.press('begin'); assert.equal((await steps(twice)).startsIn, null);
  // the clock set back an hour: the waits start again from now, and get no longer
  timers.length = 0; openRest(twice.home).set({ askedAt: now }); now -= 60 * MIN; assert.equal(await (async () => { await twice.press('finish'); return timers[0].ms; })(), 5 * MIN); now += 5 * MIN; await twice.press('begin'); assert.equal(await twice.setup.leave(), 0);
});

test('setup that is cut off in the middle of a test sign-in counts it as refused, and one that was never sent as nothing', { skip }, async (t) => {
  const h = await withRouter(t); await ready(h, 'not-the-password'); h.r.set({ delayMs: 40 }); const pressed = h.press('signin'); await new Promise((r) => { setTimeout(r, 30); });
  assert.equal(openRest(h.home).get().trying.refusals, 1); await pressed; assert.equal(openRest(h.home).get().trying, null); assert.equal(openGuard(h.home).state().refused, 1);
  const cut = async (sent, refusals) => { const g = house(t, { config: {} }); const guard = openGuard(g.home); for (let i = 1; i < refusals; i++) guard.refused({ known: true }); openRest(g.home).set({ trying: { refusals, since: guard.state().lastTryAt } }); if (sent) guard.tried(); await g.setup.open(); await g.setup.open(); return (await g.setup.state()).steps; };
  let s = await cut(true, 1); assert.deepEqual([s.refused, s.stop, s.lock, s.cut], [1, true, '', true]); s = await cut(true, 2); assert.equal(s.lock, 'setup'); s = await cut(false, 1); assert.deepEqual([s.refused, s.stop], [0, false]);
  // the page says that nobody knows, not that the router refused
  const g = await withRouter(t, { first: ASUS }); await ready(g); openRest(g.home).set({ trying: { refusals: 1, since: null } }); openGuard(g.home).tried(); await g.setup.open(); const p = await screens(g); await p.press('skip', 'start', 'begin');
  assert.match(p.title(), /was cut off/); assert.match(p.page.html(), /how that ended is not known/); assert.doesNotMatch(p.page.html(), /The router refused/);
});

test('a start on its way: a stop by hand calls it off here too, a step pressed while it goes out is not sent, and begin then stops it again', async (t) => {
  let now = 1e12; const timers = []; let up = true; let go = null; let stops = 0; const wait = () => new Promise((r) => { go = r; });
  const monitor = { running: async () => up, kept: () => up, stop: async () => { stops++; up = false; return null; }, start: async () => { await wait(); up = true; }, url: () => '', phones: () => [], line: () => '' };
  const h = house(t, { config: {}, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => {} }, over: { monitor } }); const steps = async () => (await h.setup.state()).steps;
  await h.press('begin'); await h.press('finish'); assert.equal((await steps()).startsIn, 300); byHand(h.home); assert.equal((await steps()).startsIn, null, 'the page stops counting at once');
  assert.equal((await h.setup.save({ start: true })).steps.startsIn, 300, 'and a start that is pressed after that counts'); now += 5 * MIN; const out = timers.at(-1).fn(); await new Promise((r) => { setTimeout(r, 5); });
  assert.match((await h.press('address', { host: ASUS.ip })).error, /The monitor is running/); assert.equal(h.config().router.host, null);
  const again = h.press('begin'); await new Promise((r) => { setTimeout(r, 5); }); assert.equal(stops, 1); go(); await out; assert.equal((await again).steps.held, 'again'); assert.deepEqual([stops, up], [2, false]);
});

test('a start that fails is not forgotten, a second press gets the one on its way, and waits that cannot be saved still count', async (t) => {
  let now = 1e12; let fail = true; let starts = 0; const timers = []; let up = true; let go; const gate = new Promise((r) => { go = r; });
  const monitor = { running: async () => up, kept: () => up, stop: async () => { up = false; return null; }, start: async () => { starts++; if (fail) throw new Error('made up'); await gate; up = true; }, url: () => '', phones: () => [], line: () => '' };
  const h = house(t, { config: {}, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => {} }, over: { monitor } }); const steps = async () => (await h.setup.state()).steps;
  await h.press('begin'); now += 5 * MIN; await h.press('finish'); await timers[0].fn(); assert.deepEqual([(await steps()).held, (await steps()).startsIn], ['again', null]); assert.equal(await steps().then(() => openRest(h.home).get().again), true);
  fail = false; const both = [h.setup.start(), h.setup.start()]; assert.equal((await steps()).held, ''); go(); await Promise.all(both); assert.equal(starts, 2); assert.equal(await h.setup.leave(), null);
  const rest = openRest(h.home, { now: () => now }); rest.set({ askedAt: now - 10 * MIN }); const tmp = join(h.home, `.${REST_FILE}.${process.pid}.tmp`); mkdirSync(tmp); // no file can be written in its place
  rest.set({ askedAt: now, again: true }); assert.deepEqual([rest.get().askedAt, rest.get().again], [now, true]); rmSync(tmp, { recursive: true }); rest.set({ stoppedAt: now }); assert.equal(openRest(h.home, { now: () => now }).get().askedAt, now);
});

test('a start that comes back with nothing started is not forgotten, and one that finds a hidden monitor running already is done', async (t) => {
  let now = 1e12; const timers = []; let up = true; let kept = true; let taken = true; let starts = 0;
  // start, as the real one: while something else answers on the monitor's port it starts nothing, and says so in its window only
  const monitor = { running: async () => up, kept: () => kept, stop: async () => { up = false; kept = false; return null; }, start: async () => { starts++; if (!taken) { up = true; kept = true; } }, url: () => '', phones: () => [], line: () => '' };
  const h = house(t, { config: {}, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => {} }, over: { monitor } }); const steps = async () => (await h.setup.state()).steps;
  await h.press('begin'); now += 5 * MIN; await h.press('finish'); await timers[0].fn();
  assert.deepEqual([starts, (await steps()).held, (await steps()).startsIn, openRest(h.home).get().again], [1, 'again', null, true]); assert.equal(await h.setup.leave(), 0, 'the end of setup tries once more');
  taken = false; await h.setup.start(); assert.deepEqual([starts, openRest(h.home).get().again, await h.setup.leave()], [2, false, null]);
  // a start that was asked for where none was stopped, and another window has started the hidden monitor meanwhile: nothing more is to be started
  up = false; kept = false; taken = true; const asked = house(t, { config: {}, now: () => now, router: { setTimer: (fn, ms) => { timers.push({ fn, ms }); return 1; }, clearTimer: () => {} }, over: { monitor } });
  await asked.press('begin'); openRest(asked.home).set({ askedAt: now }); await asked.setup.save({ start: true }); kept = true; await timers.at(-1).fn(); assert.deepEqual([starts, openRest(asked.home).get().again], [3, false]);
});

test('setup cut off while the monitor is stopping: its rest counts from when setup is next opened, and a stop that did not work from its end', async (t) => {
  let now = 1e12; const waits = []; let end; let kept = true; const o = (more) => ({ now: () => now, router: { setTimer: (fn, ms) => { waits.push(ms); return 1; }, clearTimer: () => {} }, ...more });
  const monitor = { running: async () => true, kept: () => kept, stop: () => { kept = false; return new Promise((r) => { end = r; }); }, start: async () => {}, url: () => '', phones: () => [], line: () => '' };
  const h = house(t, o({ config: {}, over: { monitor } })); const pressed = h.press('begin'); await new Promise((r) => { setTimeout(r, 5); });
  now += 50e3; // that window is cut off here, with the monitor still ending
  assert.equal(await house(t, o({ home: h.home })).setup.open(), true); assert.deepEqual(waits, [5 * MIN], 'not 50 seconds short');
  now += 10e3; await house(t, o({ home: h.home })).setup.open(); assert.equal(waits.at(-1), 5 * MIN - 10e3, 'counted once: the next window does not move it again');
  end(null); await pressed;
  const slow = { ...monitor, stop: async () => { kept = false; now += 30e3; return 'It could not be stopped.'; } }; kept = true; waits.length = 0;
  assert.equal((await house(t, o({ config: {}, over: { monitor: slow } })).press('begin')).error, 'It could not be stopped.'); assert.deepEqual(waits, [5 * MIN]);
});

// ---- the real command (netmon setup screens), with a stand-in for the monitor ----
const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
/** Something that answers where a monitor would, on this computer only, and ends at a stop the way a monitor does. stops: what each stop carried. */
async function standIn(t, host = '127.0.0.1') {
  const stops = []; const web = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { if (req.url === '/api/stop') { stops.push(JSON.parse(b)); web.close(); } res.setHeader('connection', 'close'); res.end('{"ok":true}'); }); });
  await new Promise((r) => { web.listen(0, host, r); }); const { port } = web.address(); const end = () => new Promise((r) => { web.close(r); web.closeAllConnections(); }); t.after(end);
  return { port, stops, end };
}
/** Setup in a data folder of the test's own. The test ends it by force, so it never comes to start a monitor. */
async function realSetup(t, home) {
  const child = spawn(process.execPath, [NETMON, 'setup', 'screens', '--screens-port', '0', '--no-open'], { env: { ...process.env, NETMON_HOME: home, APPDATA: home } }); t.after(() => child.kill('SIGKILL'));
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  while (!/http:\/\/localhost:\d+/.test(out)) { assert.equal(child.exitCode, null, out); await new Promise((r) => { setTimeout(r, 30); }); }
  const at = `http://127.0.0.1:${/http:\/\/localhost:(\d+)/.exec(out)[1]}/api/setup`;
  return { state: async () => (await fetch(at)).json(), press: async (what, more = {}) => (await fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ router: { do: what, ...more } }) })).json() };
}

test('a monitor in a window of its own is still seen after the port in the settings was changed while setup is open', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const mon = await standIn(t); const spare = await standIn(t); await spare.end(); // spare: a port where nothing answers
  saveConfig(home, { port: mon.port }); const s = await realSetup(t, home); const seen = async () => { const r = await s.state(); return [r.running, r.url]; };
  assert.deepEqual(await seen(), [true, `http://localhost:${mon.port}`]); saveConfig(home, { port: spare.port });
  assert.deepEqual(await seen(), [true, `http://localhost:${mon.port}`], 'it still answers where it was started, so a start from here would be a second monitor');
});

// 127.0.0.2 is loopback on Linux and Windows; macOS has no such address by default. Here it stands in for the computer's house address.
test('the stop goes to where the monitor was found answering, so the start that is planned is not called off by the next press', { skip: process.platform === 'darwin' && 'needs a second loopback address' }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const mon = await standIn(t, '127.0.0.2'); saveConfig(home, { bind: '127.0.0.2', port: mon.port });
  const token = makeToken(); writeLicence(home, token, Date.now, { started: { bind: null, port: null } }); // a hidden monitor that listens on that one address, as the settings said when it was started
  const s = await realSetup(t, home); assert.equal((await s.state()).running, true);
  saveConfig(home, { bind: '127.0.0.1' }); // "this computer only", saved while the monitor still answers on the other address
  const r = await s.press('begin'); assert.deepEqual([r.error, r.running, r.steps.held], [undefined, false, 'again']); assert.deepEqual(mon.stops, [{ kept: token }]);
  assert.match((await s.press('address', { host: '8.8.8.8' })).error, /not an address inside a house/); assert.equal(JSON.parse(readFileSync(join(home, REST_FILE), 'utf8')).again, true);
});

test('the screens for real: another code that is not taken is never said to match, a typed name stays, and a monitor that is back is said', { skip }, async (t) => {
  const h = await withRouter(t, { first: ASUS }); const s = await screens(h); const p = s.page; await s.press('skip', 'start', 'begin');
  const n = await screens(house(t, { config: {}, up: true })); await n.press('skip', 'start', 'begin', 'next'); await n.page.type('su-user', 'someone'); await n.press('back', 'next'); assert.match(n.main(), /Enter the password for .*someone/, 'a name typed before the address was looked at again stays');
  h.login.next = PASS; await p.type('su-user', 'admin'); await s.press('pw', 'next'); await p.type('su-code', h.code); await s.press('compare'); assert.match(p.html(), /matches what the router showed/);
  await s.press('recode'); assert.match(p.html(), /the router login, the router's code/, 'the code from before is still saved'); await p.type('su-code', h.code.replace(/^../, (x) => (x === '00' ? '11' : '00'))); h.later(); await s.press('compare');
  assert.match(s.said(), /did not match/); assert.doesNotMatch(p.html(), /matches what the router showed/); assert.match(p.html(), /data-su="compare"/); assert.match(p.html(), /id="su-code"[^>]*>[0-9A-F]{2}:/, 'what was pasted is still there');
  await s.press('later'); await p.go('#setup/code'); assert.match(p.html(), /A code that matched before is saved/); assert.doesNotMatch(p.html(), /su-codev|matches what the router showed/, 'only a code that matched is drawn as the one that did');
  // a changed certificate: the green line does not stand beside the words that the code is not the trusted one
  await s.press('next'); await h.r.swapCertificate(); h.later(); await s.press('signin'); assert.match(s.said(), /not the one you trusted/); assert.doesNotMatch(p.html(), /matches what the router showed/);
  // a monitor started by somebody else meanwhile: the answer to the next press says so, and so does the button
  await s.press('later'); await h.setup.start(); await p.go('#setup/try'); await s.press('signin'); assert.match(s.said(), /The monitor is running/); assert.equal(s.main(), 'Open the page'); assert.equal(h.r.loginAttempts, 0);
});

test('the screens for real: a new address after a refusal, a changed code, and nothing promised about a monitor that does not run', { skip }, async (t) => {
  const h = await withRouter(t, { first: ASUS, up: false, router: {} }); const s = await screens(h); const p = s.page; await s.press('skip', 'save'); assert.match(p.html(), /Connect my router/); assert.doesNotMatch(p.html(), /The monitor stops/);
  await s.press('begin'); h.login.next = 'not-the-password'; await s.press('pw'); await s.press('relogin'); assert.match(p.html(), /your answers, the router login/); h.login.next = null; await s.press('pw'); assert.match(s.said(), /box was closed/); assert.match(p.html(), /A password is saved/);
  await s.press('next'); await p.type('su-code', h.code); await s.press('compare', 'next'); h.later(); await s.press('signin'); assert.match(s.title(), /refused the sign-in/);
  await p.go('#setup/addr'); await p.go('#setup/login'); assert.match(s.title(), /The name you sign in/); assert.match(p.html(), /data-su="pw"/); assert.doesNotMatch(p.html(), /A password is saved/);
  h.login.next = PASS; await s.press('pw', 'next'); await h.r.swapCertificate(); h.later(); await s.press('signin'); assert.match(s.title(), /code from your browser/); assert.match(s.said(), /not the one you trusted/); await s.press('recode'); assert.match(p.html(), /id="su-code"/);
  await p.type('su-code', h.r.fingerprint256); h.later(); await s.press('compare', 'next'); h.later(); await s.press('signin'); assert.match(p.html(), /3 devices read/);
});

test('the screens for real: a router connected, with no password, address or code in anything that is copied', { skip }, async (t) => {
  const h = await withRouter(t, { first: ASUS }); const s = await screens(h); const p = s.page;
  await s.press('skip', 'start'); assert.match(p.html(), /Half done: connecting your router/); await s.press('begin'); assert.match(s.title(), /The name you sign in to the router with/);
  assert.match(p.html(), /The monitor<\/b>stopped for the router steps, and starts again at the end/); assert.doesNotMatch(p.html(), /Sample|sample|made-up/);
  await s.press('pw'); assert.match(s.said(), /The box was closed, so nothing was saved/);
  h.login.next = PASS; await p.type('su-user', 'admin'); await s.press('pw'); assert.match(p.html(), new RegExp(`Received ${PASS.length} characters`)); await s.press('next');
  assert.match(s.title(), /code from your browser/); assert.ok(p.html().includes(`https://${h.r.host}:${h.r.port}`)); assert.doesNotMatch(p.html(), /data-su="sample"/);
  await p.type('su-code', h.code.slice(3)); await s.press('compare'); assert.equal(h.r.connections, 0);
  await p.type('su-code', h.code.replace(/^../, (x) => (x === '00' ? '11' : '00'))); await s.press('compare'); assert.match(s.said(), /did not match/); assert.match(p.html(), /to the router, 1 look at its code and no sign-in/); h.later(); await p.type('su-code', h.code); await s.press('compare'); assert.match(p.html(), /matches what the router showed/); assert.ok(p.html().includes(h.code));
  assert.ok(!s.helper().includes(h.code.slice(0, 20)) && !/\d+\.\d+\.\d+\.\d+/.test(s.helper())); await s.press('next'); assert.match(s.title(), /One test sign-in, as/); assert.doesNotMatch(p.html(), /Refuses/);
  await s.press('signin'); assert.match(s.said(), /Press again in/); assert.equal(h.r.loginAttempts, 0); h.later(); await s.press('signin'); assert.match(p.html(), /3 devices read/);
  await s.press('next'); assert.match(p.html(), /Reading the router<small>3 devices at the first sign-in/); assert.match(p.html(), /starts again in about 3 minutes/); assert.match(s.main(), /The monitor starts in about 3 minutes/); assert.match(p.html(), /data-su="end"/);
  assert.ok(!JSON.stringify(p.calls).includes(PASS) && !p.html().includes(PASS));
});

test('the screens for real: a refusal, the way back to the password, and the lock with the command that ends it', { skip }, async (t) => {
  const h = await withRouter(t, { first: ASUS }); await ready(h, 'not-the-password'); const s = await screens(h); const p = s.page;
  await s.press('skip', 'start', 'begin'); assert.match(s.title(), /One test sign-in/); await s.press('signin'); assert.match(s.title(), /The router refused the sign-in/); assert.match(s.helper(), /has refused 1 test sign-in/);
  h.login.next = 'also-not-it'; await s.press('relogin', 'pw', 'next'); assert.match(p.html(), /The router has refused once already/); h.later(); await s.press('signin');
  assert.match(s.title(), /The router refused twice/); assert.match(p.html(), /<code>netmon router-login<\/code>/); assert.doesNotMatch(p.html(), /data-su="(relogin|signin|pw)"/);
  await p.go('#setup/login'); assert.match(s.title(), /The router refused twice/); await s.press('later'); assert.match(p.html(), /Locked/); assert.match(p.html(), /starts again in/); assert.equal(h.r.loginAttempts, 2);
});

test('the password box: Windows draws it, the name goes in beside the command, and each way it can end is said', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-box-')); t.after(() => rmSync(home, { recursive: true, force: true })); const seen = [];
  const box = (code, out = '', file = 'encrypted') => askInBox(home, 'router-login-new', "a'$(x)", { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: (exe, args, o) => {
    seen.push({ exe, args, o }); const c = new EventEmitter(); c.stdout = new EventEmitter(); setImmediate(() => { if (code === 0 && file) writeFileSync(o.env.NETMON_SECRET_FILE, file); c.stdout.emit('data', out); c.emit('close', code); }); return c; } });
  assert.equal(await box(0, '  Received 14 characters. They are not shown.\n'), 14);
  await assert.rejects(box(5), /The box was closed/); await assert.rejects(box(3), /Nothing was typed/); await assert.rejects(box(4), /no accented letters/); await assert.rejects(box(1), /could not store/); await assert.rejects(box(0, 'Received 3 characters', ''), /could not store/);
  assert.ok(seen.every((c) => !c.args.join(' ').includes('$(x)') && c.o.env.NETMON_ROUTER_USER === "a'$(x)" && c.o.windowsHide === undefined && /UseSystemPasswordChar = \$true/.test(c.args.at(-1))));
  await assert.rejects(askInBox(home, 'router-login', 'admin', { platform: 'linux', env: {} }), /NETMON_ROUTER_LOGIN/);
});
