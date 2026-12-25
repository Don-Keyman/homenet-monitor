// Task 6b: the router readers go easier. Once a minute at most, one pass at a time on one timer,
// and a longer wait after a failed or slow pass. Made-up answers only; the clock and the timer are moved by hand.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { RouterWebSource } from '../src/sources/router-http.js';
import { RouterSshSource } from '../src/sources/router-ssh.js';
import { memoryGuard } from '../src/router-guard.js';
import { startFakeRouter, tlsSkip } from './helpers/fake-router.js';

const BUNDLE = readFileSync(new URL('./fixtures/router-bundle.txt', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
/** A clock and a timer list the test moves by hand. Nothing waits on real time. */
function fakeTime(start = 1_800_000_000_000) {
  const t = { now: start, list: [] };
  t.set = (fn, ms) => { const h = { fn, at: t.now + Math.max(0, ms), ms }; t.list.push(h); return h; };
  t.clear = (h) => { t.list = t.list.filter((x) => x !== h); };
  t.advance = async (ms) => {
    const end = t.now + ms;
    for (;;) {
      t.list.sort((a, b) => a.at - b.at);
      const h = t.list[0]; if (!h || h.at > end) break;
      t.list.shift(); t.now = h.at; h.fn(); await settle();
    }
    t.now = end; await settle();
  };
  return t;
}

/** A web reader on made-up answers: the sign-in works, and each data read does what the test says. */
function webRig(over = {}, mode = {}) {
  const t = fakeTime(); const seen = { inFlight: 0, most: 0, reads: 0, logins: 0 };
  const m = { took: 0, fail: false, login: '{"asus_token":"made-up-token-1"}', ...mode };
  const requestImpl = async (o) => {
    seen.inFlight++; seen.most = Math.max(seen.most, seen.inFlight);
    try {
      if (o.path === '/login.cgi') { seen.logins++; return { status: 200, body: m.login }; }
      if (o.path === '/Logout.asp') return { status: 200, body: '' };
      seen.reads++; await Promise.resolve(); t.now += m.took;
      if (m.fail) throw new Error('The router did not answer.');
      return { status: 200, body: '{"get_clientlist":{}}' };
    } finally { seen.inFlight--; }
  };
  const now = () => t.now;
  const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', from: () => '192.168.50.20', requestImpl, now,
    guard: memoryGuard({ now }), setTimer: t.set, clearTimer: t.clear, ...over });
  const errs = []; src.onError = (e) => errs.push(e); src.onData = () => {};
  return { t, src, m, seen, errs };
}
const sshRig = (over = {}, mode = {}) => {
  const t = fakeTime(); const seen = { inFlight: 0, most: 0, runs: 0 };
  const m = { took: 0, fail: false, ...mode };
  const run = async () => {
    seen.inFlight++; seen.most = Math.max(seen.most, seen.inFlight); seen.runs++;
    try { await Promise.resolve(); t.now += m.took; if (m.fail) throw new Error('Permission denied'); return BUNDLE; } finally { seen.inFlight--; }
  };
  const src = new RouterSshSource({ host: 'x', run, now: () => t.now, setTimer: t.set, clearTimer: t.clear, ...over });
  src.onData = () => {}; src.onError = () => {};
  return { t, src, m, seen };
};

test('the router web reader reads once a minute by default, and a faster setting still reads once a minute', () => {
  const mk = (o) => new RouterWebSource({ host: '192.168.50.1', getPassword: () => null, from: () => null, ...o });
  assert.equal(mk({}).waitMs, 60000);
  for (const intervalSec of [5, 0, -3, 59, 'x', NaN, null, undefined]) assert.equal(mk({ intervalSec }).waitMs, 60000, String(intervalSec));
  assert.equal(mk({ intervalSec: 600 }).waitMs, 600000);
  assert.equal(DEFAULTS.router.web.intervalSec, 60); assert.equal(DEFAULTS.router.ssh.intervalSec, 60);
  const ssh = (o) => new RouterSshSource({ host: 'x', ...o });
  for (const intervalSec of [5, 0, 'x', NaN]) assert.equal(ssh({ intervalSec }).waitMs, 60000, `ssh ${String(intervalSec)}`);
  assert.equal(ssh({}).waitMs, 60000); assert.equal(ssh({ intervalSec: 600 }).waitMs, 600000);
});

test('one timer at a time: one is pending between passes, never a second, and never two reads together', async () => {
  const { t, src, seen } = webRig({}, { took: 100 });
  src.start(); await settle();
  assert.equal(t.list.length, 1, 'one timer after the first pass'); assert.equal(t.list[0].ms, 60000);
  src.poll(); src.poll(); await settle(); // a pass by hand beside the timer is not a second timer
  assert.equal(t.list.length, 1);
  await t.advance(10 * 60000);
  assert.equal(seen.most, 1, 'no two requests in flight together'); assert.ok(seen.reads >= 10);
  await src.stop(); assert.equal(t.list.length, 0, 'stop clears the timer');
  const n = seen.reads; await t.advance(10 * 60000); assert.equal(seen.reads, n, 'nothing after stop');
});

test('one timer at a time, on the stand-in router: a slow answer never lets a second pass start', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); r.set({ delayMs: 300 });
  const timers = [];
  const src = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => '127.0.0.1',
    setTimer: (fn, ms) => { const h = setTimeout(fn, ms); timers.push({ h, ms, cleared: false }); return h; },
    clearTimer: (h) => { clearTimeout(h); const x = timers.find((y) => y.h === h); if (x) x.cleared = true; } });
  src.onData = () => {}; src.onError = () => {};
  try {
    src.start(); await src.poll(); // the second call is turned away while the first runs
    await src.current;
    assert.equal(timers.filter((x) => !x.cleared).length, 1); assert.equal(timers[0].ms, src.waitMs);
    const reads = r.requests.filter((q) => q.path === '/appGet.cgi').length;
    assert.equal(reads, 1, 'one read, and no second while the first was held');
    assert.equal(r.loginAttempts, 1);
  } finally { await src.stop(); await r.stop(); }
});

test('a failed or slow pass doubles the wait up to five minutes, and three good passes bring it back', async () => {
  const { t, src, m } = webRig();
  await src.poll(); assert.equal(src.waitMs, 60000);
  m.fail = true; const waits = [];
  for (let i = 0; i < 4; i++) { await src.poll(); waits.push(src.waitMs); }
  assert.deepEqual(waits, [120000, 240000, 300000, 300000]);
  m.fail = false;
  await src.poll(); await src.poll(); assert.equal(src.waitMs, 300000, 'two good passes are not enough');
  await src.poll(); assert.equal(src.waitMs, 60000, 'the third brings it back');
  // a longer setting is the floor and the ceiling together
  const long = webRig({ intervalSec: 600 }); long.m.fail = true; await long.src.poll(); assert.equal(long.src.waitMs, 600000);
});

test('answers that each take six seconds are still read once a minute, with no back-off', async () => {
  const { t, src, m, seen } = webRig({}, { took: 6000 });
  src.start(); await settle();
  for (let i = 0; i < 20; i++) { assert.equal(src.waitMs, 60000, `pass ${i}`); await t.advance(60000); }
  await src.stop(); assert.ok(seen.reads >= 18, `${seen.reads} reads`);
});

test('a reader much slower than its own usual, or failing, still backs off', async () => {
  const { src, m } = webRig({}, { took: 6000 });
  for (let i = 0; i < 6; i++) await src.poll();
  assert.equal(src.waitMs, 60000);
  m.took = 19000; await src.poll(); assert.equal(src.waitMs, 120000, 'three times its usual six seconds is slow');
  m.took = 6000; m.fail = true; await src.poll(); assert.equal(src.waitMs, 240000);
});

test('the first pass that takes longer than slowMs on a reader with no history is slow only past twice slowMs', async () => {
  const a = webRig({}, { took: 9000 }); await a.src.poll(); assert.equal(a.src.waitMs, 60000);
  const b = webRig({}, { took: 11000 }); await b.src.poll(); assert.equal(b.src.waitMs, 120000);
});

test('a pass that sends nothing because a wait is running is neither good nor bad', async () => {
  // the taken seat: one bad pass, then the passes inside the five minutes
  const seat = webRig({}, { login: '{"error_status":"9"}' });
  await seat.src.poll(); assert.equal(seat.src.waitMs, 120000); assert.equal(seat.errs[0].kind, 'seat');
  for (let i = 0; i < 5; i++) { await seat.src.poll(); assert.equal(seat.src.waitMs, 120000, `idle ${i}`); }
  assert.equal(seat.src.pace.goodRun, 0); assert.equal(seat.seen.logins, 1);
  // the guard's minute between sign-ins: the first sign-in drops, the second is turned away without a word sent
  const guarded = webRig({}, {}); let first = true; const real = guarded.src.requestImpl;
  guarded.src.requestImpl = async (o) => { if (o.path === '/login.cgi' && first) { first = false; throw new Error('The link dropped.'); } return real(o); };
  await guarded.src.poll(); assert.equal(guarded.src.waitMs, 120000); assert.equal(guarded.errs.length, 1);
  await guarded.src.poll();
  assert.equal(guarded.src.waitMs, 120000, 'nothing sent, nothing counted'); assert.equal(guarded.errs.length, 1); assert.equal(guarded.seen.logins, 0);
  assert.equal(guarded.src.pace.goodRun, 0);
  // good passes before an idle one are kept
  const k = webRig(); await k.src.poll(); await k.src.poll(); k.src.pace.waitMs = 120000;
  k.src.waitUntil = k.t.now + 1e6; await k.src.poll(); await k.src.poll();
  assert.equal(k.src.pace.goodRun, 2, 'the idle passes added nothing');
});

test('stop() still waits for the pass in progress, signs out, and leaves no timer', async () => {
  const { t, src, seen } = webRig();
  let release; const held = new Promise((res) => { release = res; });
  const inner = src.requestImpl;
  src.requestImpl = async (o) => { if (o.path === '/appGet.cgi') await held; return inner(o); };
  src.start(); await settle();
  let stopped = false; const p = src.stop().then(() => { stopped = true; });
  await settle(); assert.equal(stopped, false, 'stop waits for the pass');
  release(); await p;
  assert.equal(t.list.length, 0, 'no timer is set once stopped'); assert.equal(src.token, null);
  await t.advance(10 * 60000); assert.equal(seen.reads, 1);
});

test('the SSH reader keeps the same pace and the same back-off', async () => {
  const { t, src, m, seen } = sshRig();
  src.start(); await settle();
  assert.equal(t.list.length, 1); assert.equal(t.list[0].ms, 60000);
  m.fail = true; const waits = [];
  for (let i = 0; i < 4; i++) { await src.poll(); waits.push(src.waitMs); }
  assert.deepEqual(waits, [120000, 240000, 300000, 300000]);
  m.fail = false; await src.poll(); await src.poll(); assert.equal(src.waitMs, 300000); await src.poll(); assert.equal(src.waitMs, 60000);
  await src.stop(); assert.equal(t.list.length, 0); assert.equal(seen.most, 1);
});

test('the SSH reader: steady six-second runs stay at a minute, a much slower one backs off, one run at a time', async () => {
  const { t, src, m, seen } = sshRig({}, { took: 6000 });
  src.start(); await settle();
  for (let i = 0; i < 20; i++) { assert.equal(src.waitMs, 60000); await t.advance(60000); }
  m.took = 19000; await src.poll(); assert.equal(src.waitMs, 120000);
  await src.stop(); assert.equal(seen.most, 1);
});

test('the SSH reader never runs faster than once a minute, whatever the settings say', async () => {
  for (const intervalSec of [1, 0, 'x']) {
    const { t, src, seen } = sshRig({ intervalSec });
    src.start(); await settle(); await t.advance(59000); assert.equal(seen.runs, 1, String(intervalSec));
    await t.advance(1000); assert.equal(seen.runs, 2); await src.stop();
  }
});

test('a reader that is only waiting is not shown as stopped', () => {
  const clock = { t: Date.UTC(2026, 11, 10, 18, 0, 0) };
  const m = new Monitor({ config: merge(DEFAULTS, {}), store: new Store(), now: () => clock.t });
  const t0 = clock.t;
  m.onRouterClients([], t0, 'web', 300000);
  clock.t = t0 + 200e3; m.sample(clock.t); assert.equal(m.ways.get('web').state, 'ok');
  clock.t = t0 + 329e3; m.sample(clock.t); assert.equal(m.ways.get('web').state, 'ok');
  clock.t = t0 + 331e3; m.sample(clock.t); assert.equal(m.ways.get('web').state, 'error');
  // without a wait given, the old rule holds
  const clock2 = { t: t0 }; const n = new Monitor({ config: merge(DEFAULTS, {}), store: new Store(), now: () => clock2.t });
  n.onRouterClients([], t0, 'push');
  clock2.t = t0 + 80e3; n.sample(clock2.t); assert.equal(n.ways.get('push').state, 'ok');
  clock2.t = t0 + 91e3; n.sample(clock2.t); assert.equal(n.ways.get('push').state, 'error');
  assert.deepEqual(Object.keys(n.snapshot().router.ways[0]).sort(), ['id', 'lastAt', 'note', 'state']);
});

test('rates do not change with the slower pace: the same speed is worked out from gaps of 15, 60 and 300 seconds', () => {
  for (const gap of [15, 60, 300]) {
    const clock = { t: Date.UTC(2026, 11, 10, 18, 0, 0) };
    const m = new Monitor({ config: merge(DEFAULTS, {}), store: new Store(), now: () => clock.t });
    const at = (bytes) => ({ wanRxBytes: bytes, wanTxBytes: bytes / 10, groups: { wl0: { rxBytes: bytes / 10, txBytes: bytes } } });
    m.onRouterInfo(at(1e9), clock.t);
    clock.t += gap * 1000; m.onRouterInfo(at(1e9 + gap * 1_000_000), clock.t);
    const g = m.snapshot(clock.t).router.groups.find((x) => x.id === 'wl0');
    assert.equal(g.down, 1_000_000, `gap ${gap}`); assert.equal(g.up, 100_000);
  }
});

test('the app hands each reader its own wait to the monitor', async () => {
  const { createApp } = await import('../src/app.js');
  let asked = 0;
  const web = { start() {}, stop() { return Promise.resolve(); }, get waitMs() { asked++; return 300000; } };
  const ssh = { start() {}, stop() { return Promise.resolve(); }, get waitMs() { asked++; return 120000; } };
  const cfg = (over) => ({ ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', ...over } }), home: '/nonexistent' });
  const run = async (over, sources) => { const app = createApp({ config: cfg(over), store: new Store(), sources, networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: () => 'made-up-pass', has: () => true } }); await app.start(); return app; };
  const empty = { clients: [], info: {} };
  const a = await run({ web: { enabled: true, pin: 'a'.repeat(64) } }, { routerWeb: web }); web.onData(empty); await a.stop();
  assert.equal(asked, 1, 'the web reader\'s wait was handed on');
  const b = await run({ ssh: { enabled: true } }, { routerSsh: ssh }); ssh.onData(empty); await b.stop();
  assert.equal(asked, 2, 'the SSH reader\'s wait was handed on');
});

/** An SSH reader whose run is held by the test until it lets it end, the way a real program ends after it is killed. */
function heldSsh() {
  const t = fakeTime(); const ends = []; let runs = 0; let inFlight = 0; let most = 0;
  const run = () => { runs++; inFlight++; most = Math.max(most, inFlight); return new Promise((res, rej) => ends.push({ ok: (x) => { inFlight--; res(x); }, fail: (e) => { inFlight--; rej(e); } })); };
  const src = new RouterSshSource({ host: 'x', run, now: () => t.now, setTimer: t.set, clearTimer: t.clear });
  const data = []; const errs = []; src.onData = (b) => data.push(b); src.onError = (e) => errs.push(e);
  return { t, src, ends, data, errs, runs: () => runs, most: () => most };
}

test('a session ended by stop() is no failure even when start() follows before the program has closed', async () => {
  const h = heldSsh();
  h.src.start(); await settle(); assert.equal(h.runs(), 1);
  const stopped = h.src.stop(); h.src.start(); await settle(); // restarted while the ended program is still closing
  assert.equal(h.runs(), 1, 'no second session while the first has not closed');
  h.ends.shift().fail(new Error('killed')); await settle(); await stopped;
  assert.equal(h.errs.length, 0, 'the ended session is not reported'); assert.equal(h.src.waitMs, 60000, 'and the wait is not doubled');
  assert.equal(h.t.list.length, 1, 'the restart has its one timer'); assert.equal(h.runs(), 1);
  await h.t.advance(60000); assert.equal(h.runs(), 2, 'and its next pass runs on time');
  h.ends.shift().fail(new Error('Permission denied')); await settle();
  assert.equal(h.errs.length, 1, 'a real failure of the new session is still reported'); assert.equal(h.src.waitMs, 120000, 'and still doubles the wait');
  await h.src.stop(); assert.equal(h.most(), 1);
});

test('stop() on the SSH reader settles only once the session has ended, and a clean exit after it sends nothing', async () => {
  const h = heldSsh();
  assert.equal(await h.src.stop(), undefined, 'nothing under way: it settles at once');
  h.src.start(); await settle();
  let settled = false; const stopped = h.src.stop().then(() => { settled = true; });
  await settle(); assert.equal(settled, false, 'the session has not ended yet');
  h.ends.shift().ok(BUNDLE); await settle(); await stopped;
  assert.equal(settled, true); assert.equal(h.data.length, 0, 'the output of a session ended by stop() is dropped'); assert.equal(h.errs.length, 0);
  assert.equal(h.t.list.length, 0, 'and no timer is left');
});

test('app.stop() waits for the SSH reader to end before it closes the store, and gives up after its time limit', { timeout: 20000 }, async () => {
  const { createApp } = await import('../src/app.js');
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', ssh: { enabled: true } } }), home: '/nonexistent' };
  const build = (stopWaitMs) => {
    const store = new Store(); const log = []; const close = store.close.bind(store); store.close = () => { log.push('closed'); close(); };
    let end = null; const ssh = { start() {}, waitMs: 60000, stop() { log.push('stop'); return new Promise((r) => { end = () => { log.push('ended'); r(); }; }); } };
    const app = createApp({ config: cfg, store, sources: { routerSsh: ssh }, stopWaitMs, networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: () => 'made-up-pass', has: () => true } });
    return { app, log, end: () => end() };
  };
  const a = build(60000); await a.app.start();
  const p = a.app.stop(); await settle();
  assert.deepEqual(a.log, ['stop'], 'the store stays open while the session is still ending');
  a.end(); await p; assert.deepEqual(a.log, ['stop', 'ended', 'closed']);
  const b = build(50); await b.app.start(); // a session that never ends: the app closes anyway after the limit
  await b.app.stop(); assert.deepEqual(b.log, ['stop', 'closed']);
});

test('app.stop() waits for the router web reader in full, however long its stop takes, and closes the store after it', { timeout: 20000 }, async () => {
  const { createApp } = await import('../src/app.js');
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) } } }), home: '/nonexistent' };
  const store = new Store(); const log = []; const close = store.close.bind(store); store.close = () => { log.push('closed'); close(); };
  let end = null; const web = { start() {}, waitMs: 60000, stop() { log.push('stop'); return new Promise((r) => { end = () => { log.push('signed out'); r(); }; }); } };
  const app = createApp({ config: cfg, store, sources: { routerWeb: web }, stopWaitMs: 30, networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: () => 'made-up-pass', has: () => true } });
  await app.start();
  let done = false; const p = app.stop().then(() => { done = true; });
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10)); // well past the SSH limit of 30 ms
  assert.equal(done, false, 'the web reader has not signed out, so the app is not done'); assert.deepEqual(log, ['stop']);
  end(); await p; assert.deepEqual(log, ['stop', 'signed out', 'closed']);
});
