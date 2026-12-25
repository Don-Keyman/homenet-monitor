// held connections and stop. Made-up servers, sockets and clocks: every timer here is a stand-in that is fired by hand,
// and anything that really listens is on 127.0.0.1 with a port the system picks. The loopback address 127.0.0.2
// stands for another device where the machine has one; the test says which sockets count as "this computer" with a switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createServer, SEATS } from '../src/server.js';
import { createLifecycle } from '../src/lifecycle.js';

const LOOP = '127.0.0.1';
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const fakeApp = () => ({ mode: 'demo', snapshot: async () => ({ events: [] }) });
const timers = () => { const list = []; return { list, setTimer: (fn, ms) => { const t = { fn, ms, off: false, unref() {} }; list.push(t); return t; }, clearTimer: (t) => { if (t) t.off = true; }, fire: (ms) => { for (const t of list.filter((x) => x.ms === ms && !x.off)) { t.off = true; t.fn(); } } }; };
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const connect = (port, from = LOOP) => new Promise((ok, no) => { const s = net.connect({ host: LOOP, port, localAddress: from }, () => ok(s)); s.on('error', () => {}); s.once('error', no); });
// Asks for the page's small session answer. Gives 'answered' when the server took the connection and 'closed' when it shut it at once.
const ask = (s) => new Promise((ok) => { s.once('data', () => ok('answered')); s.once('close', () => ok('closed')); s.write(`GET /api/session HTTP/1.1\r\nHost: localhost\r\n\r\n`); });
const closed = (s) => (s.destroyed ? Promise.resolve(true) : new Promise((ok) => s.once('close', () => ok(true))));

// A second loopback address stands for another device. Linux and Windows answer on 127.0.0.2; a Mac does not unless it is set up.
// One try to listen on it decides, and when it cannot be used the one test that needs it is skipped with that reason.
const SECOND = '127.0.0.2';
const secondLoopback = await new Promise((ok) => { const s = net.createServer(); s.once('error', () => ok(false)); s.listen(0, SECOND, () => s.close(() => ok(true))); });

test('one device cannot take every seat, and this computer always has its own', { skip: secondLoopback ? false : 'this computer has no second loopback address (127.0.0.2) to stand for another device' }, async () => {
  const mode = { here: false };
  const web = createServer(fakeApp(), { port: 0, bind: LOOP, isHere: () => mode.here, seats: { perAddress: 3, others: 4, here: 2 } });
  const port = await web.listen(); const all = [];
  const open = async (from) => { const s = await connect(port, from); all.push(s); return s; };
  try {
    const a = []; for (let i = 0; i < 3; i++) a.push(await open('127.0.0.1'));
    assert.deepEqual(await Promise.all(a.map(ask)), ['answered', 'answered', 'answered']);
    assert.equal(await ask(await open('127.0.0.1')), 'closed', 'a fourth from the same address is turned away');
    assert.equal(await ask(await open(SECOND)), 'answered', 'another address still gets in');
    assert.equal(await ask(await open(SECOND)), 'closed', 'all the other devices together are held to their total');
    a[0].destroy(); await closed(a[0]); await settle();
    assert.equal(await ask(await open('127.0.0.1')), 'answered', 'a seat given up can be used again');
    mode.here = true; // this computer, while every seat of the others is taken
    const h = [await open('127.0.0.1'), await open('127.0.0.1')];
    assert.deepEqual(await Promise.all(h.map(ask)), ['answered', 'answered']);
    assert.equal(await ask(await open('127.0.0.1')), 'closed', 'this computer has its own limit too');
  } finally { for (const s of all) s.destroy(); await web.close(); }
});

test('the seats are 20 for one address, 150 for the others and 50 for this computer, which add up to the 200 the server allows', async () => {
  const web = createServer(fakeApp(), { port: 0, bind: LOOP });
  assert.deepEqual(SEATS, { perAddress: 20, others: 150, here: 50 });
  assert.equal(SEATS.others + SEATS.here, web.server.maxConnections);
});

test('a half-sent request held open does not stop the sign-out and the history save, and stop finishes at the grace', async () => {
  const clock = timers(); const order = [];
  const app = { ...fakeApp(), start: async () => { order.push('start'); }, stop: async () => { order.push('sign-out'); order.push('flush'); } };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer, hardMs: 20000 });
  const port = await life.run();
  const held = await connect(port); held.write('GET /api/session HTTP/1.1\r\nHost: loc'); await settle(); // headers never finish
  let done = false; const stopping = life.stop().then(() => { done = true; });
  await settle();
  assert.equal(done, false, 'the held connection is still there, so the page has not finished closing');
  const grace = clock.list.find((t) => t.ms < 20000 && !t.off); assert.ok(grace && grace.ms <= 5000, 'the grace is a few seconds');
  assert.deepEqual(order, ['start'], 'nothing is signed out before the page has closed');
  clock.fire(grace.ms); await stopping;
  assert.equal(await closed(held), true, 'the held connection was cut');
  assert.deepEqual(order, ['start', 'sign-out', 'flush']);
  assert.deepEqual(exits, [0]);
  assert.equal(clock.list.some((t) => t.ms >= 30000), false, 'no 30-second wait is set anywhere');
});

test('a second stop while the first is still running signs out once and exits once', async () => {
  const clock = timers(); const gate = deferred(); let signOuts = 0;
  const app = { ...fakeApp(), start: async () => {}, stop: async () => { signOuts++; await gate.promise; } };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer });
  await life.run();
  const first = life.stop(); await settle();
  const second = life.stop(); const third = life.stop(1); await settle();
  assert.equal(signOuts, 1); assert.deepEqual(exits, []);
  gate.resolve(); await Promise.all([first, second, third]);
  assert.equal(signOuts, 1); assert.deepEqual(exits, [0]);
  await life.stop(); assert.equal(signOuts, 1); assert.deepEqual(exits, [0]);
});

test('if the app takes too long to stop the process still exits at the hard limit, once', async () => {
  const clock = timers(); const gate = deferred(); const exits = [];
  const app = { ...fakeApp(), start: async () => {}, stop: () => gate.promise };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer, hardMs: 20000 });
  await life.run(); const stopping = life.stop(); await settle();
  clock.fire(20000); assert.deepEqual(exits, [0]);
  gate.resolve(); await stopping; assert.deepEqual(exits, [0]);
});

test('a taken page port ends the start before anything that signs in to the router has begun', async () => {
  const taken = net.createServer(); await new Promise((ok) => taken.listen(0, LOOP, ok));
  const calls = []; const app = { ...fakeApp(), start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); } };
  const web = createServer(app, { port: taken.address().port, bind: LOOP });
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c) });
  try {
    await assert.rejects(life.run(), (e) => e.code === 'EADDRINUSE');
    assert.deepEqual(calls, [], 'the app was not started, so nothing signed in and there is nothing to sign out of');
    assert.deepEqual(exits, []);
  } finally { await new Promise((ok) => taken.close(ok)); }
});

test('the page is listening before the app starts', async () => {
  let listening = null; const app = { ...fakeApp(), stop: async () => {} };
  const web = createServer(app, { port: 0, bind: LOOP }); app.start = async () => { listening = web.server.listening; };
  const life = createLifecycle(web, app, { exit: () => {} });
  try { await life.run(); assert.equal(listening, true); } finally { await life.stop(); }
});

test('a stop asked while the app is still starting waits for the start, then signs out once', async () => {
  const clock = timers(); const gate = deferred(); const calls = [];
  const app = { ...fakeApp(), start: () => { calls.push('start'); return gate.promise; }, stop: async () => { calls.push('stop'); } };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer });
  const running = life.run(); await settle();
  const stopping = life.stop(); await settle();
  assert.deepEqual(calls, ['start'], 'the sign-out waits for the sign-in that is in flight');
  gate.resolve(); await running; await stopping;
  assert.deepEqual(calls, ['start', 'stop']); assert.deepEqual(exits, [0]);
});

test('an app that fails to start is stopped once, which signs out of anything it began, and the failure is passed on', async () => {
  const calls = []; const app = { ...fakeApp(), start: async () => { calls.push('start'); throw new Error('start failed'); }, stop: async () => { calls.push('stop'); } };
  const web = createServer(app, { port: 0, bind: LOOP });
  const life = createLifecycle(web, app, { exit: () => {} });
  await assert.rejects(life.run(), /start failed/);
  assert.deepEqual(calls, ['start', 'stop']);
});

test('a stop signal while the app is still starting asks for the app\'s stop once, after the start has settled', async () => {
  const clock = timers(); const gate = deferred(); const calls = [];
  const app = { ...fakeApp(), start: () => { calls.push('start'); return gate.promise; }, stop: async () => { calls.push('stop'); } };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer });
  const running = life.run(); await settle();
  const first = life.stop(); const second = life.stop(); await settle(); // Ctrl+C, then Ctrl+C again
  assert.deepEqual(calls, ['start']); assert.deepEqual(exits, []);
  gate.resolve(); await running; await Promise.all([first, second]);
  assert.deepEqual(calls, ['start', 'stop']); assert.deepEqual(exits, [0]);
});

test('a stop signal while the page port is still being bound means the app is never started', async () => {
  const calls = []; const app = { ...fakeApp(), start: async () => { calls.push('start'); }, stop: async () => { calls.push('stop'); } };
  const gate = deferred(); const web = { listen: () => gate.promise, close: async () => { calls.push('close'); } }; // a bind that has not finished
  const exits = []; const life = createLifecycle(web, app, { exit: (c) => exits.push(c) });
  const running = life.run(); const stopping = life.stop(); await settle();
  gate.resolve(8787); assert.equal(await running, null); await stopping;
  assert.deepEqual(calls, ['close', 'stop']); assert.deepEqual(exits, [0]);
});

test('a failed start whose stop never ends still exits at the hard timer, with 1, once, and the failure is still thrown', async () => {
  const clock = timers(); const exits = [];
  const app = { ...fakeApp(), start: async () => { throw new Error('start failed'); }, stop: () => new Promise(() => {}) };
  const web = createServer(app, { port: 0, bind: LOOP, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  const life = createLifecycle(web, app, { exit: (c) => exits.push(c), setTimer: clock.setTimer, hardMs: 20000 });
  let thrown = null; const running = life.run().catch((e) => { thrown = e; }); await settle();
  assert.equal(thrown, null, 'the stop is still running, so the failure is not thrown yet');
  assert.ok(clock.list.some((t) => t.ms === 20000 && !t.off), 'the hard timer is running');
  clock.fire(20000); assert.deepEqual(exits, [1]);
  clock.fire(20000); assert.deepEqual(exits, [1]);
  void running;
});
