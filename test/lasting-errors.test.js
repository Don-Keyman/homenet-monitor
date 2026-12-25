// errors on things the monitor keeps open for long must be handled every time, not only the first.
// Made-up sockets, servers and programs only. Nothing waits for real: the clocks and the pauses are stand-ins.
// Anything that really listens is on 127.0.0.1 with a port the system picks.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { makeErrorLog } from '../src/error-line.js';
import { createServer } from '../src/server.js';
import { createIngestServer } from '../src/ingest-server.js';
import { SyslogSource } from '../src/sources/syslog-udp.js';
import { PcSource } from '../src/sources/pc.js';
import { runSsh } from '../src/sources/router-ssh.js';
import { fetchFingerprint } from '../src/sources/router-http.js';
import { canConnect } from '../src/net-probe.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';

const LOOP = '127.0.0.1';
const T0 = Date.UTC(2026, 11, 12, 18, 0, 0);
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const oops = (code = 'EMFILE', text = 'accept failed for 192.0.2.7 and 02:00:00:00:00:01 in C:\\Users\\Made Up\\x') => Object.assign(new Error(text), { code });
const lines = () => { const got = []; return { got, log: (l) => got.push(l) }; };
const SECRET = /192\.0\.2|02:00:00|Made Up|Users/;

test('the error line: one a minute, a safe code only, and a count of what was held back', () => {
  const clock = { t: T0 }; const l = lines();
  const say = makeErrorLog({ log: l.log, now: () => clock.t });
  assert.equal(say('The thing', oops()), true);
  for (let i = 0; i < 50; i++) { clock.t += 1000; assert.equal(say('The thing', oops()), false); }
  assert.equal(l.got.length, 1); assert.match(l.got[0], /^\[netmon\] The thing had an error \(EMFILE\)\.$/); assert.doesNotMatch(l.got[0], SECRET);
  clock.t = T0 + 61e3; assert.equal(say('The thing', oops('not a code at all')), true);
  assert.equal(l.got.length, 2); assert.match(l.got[1], /50 more like it/); assert.doesNotMatch(l.got[1], /\(/); // an odd code is left out
  clock.t = T0; assert.equal(say('The thing', null), true); // a clock that went back does not silence it
});

/** The page server on a port the system picks, with a stand-in for the timer that waits before it binds again. */
async function pageRig() {
  const clock = { t: T0 }; const l = lines(); const timers = [];
  const web = createServer({ mode: 'demo', snapshot: async () => ({}) }, { port: 0, bind: LOOP, log: l.log, now: () => clock.t,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false, unref() {} }; timers.push(t); return t; }, clearTimer: (t) => { t.cleared = true; } });
  const port = await web.listen();
  const session = async () => (await fetch(`http://${LOOP}:${port}/api/session`)).status;
  return { web, port, clock, l, timers, session };
}

test('the page server: error after error after start-up is logged once, never thrown, and the page goes on', async () => {
  const r = await pageRig();
  try {
    for (let i = 0; i < 6; i++) r.web.server.emit('error', oops()); // a plain EventEmitter would throw on an unhandled one
    assert.equal(r.l.got.length, 1); assert.match(r.l.got[0], /The page server had an error \(EMFILE\)\. It is still listening\./); assert.doesNotMatch(r.l.got[0], SECRET);
    assert.equal(r.timers.length, 0); // it still listens, so nothing is bound again
    assert.equal(await r.session(), 200);
    r.clock.t += 61e3; r.web.server.emit('error', oops('ECONNRESET'));
    assert.equal(r.l.got.length, 2); assert.match(r.l.got[1], /5 more like it/);
  } finally { await r.web.close(); }
});

test('the page server: when it stops listening it binds again to the same address and port after a pause that grows, and only one try waits at a time', async () => {
  const r = await pageRig(); let blocker = null;
  try {
    r.web.server.close(); // it no longer listens
    assert.equal(r.web.server.listening, false);
    r.web.server.emit('error', oops()); r.web.server.emit('error', oops());
    assert.equal(r.timers.length, 1); assert.equal(r.timers[0].ms, 60e3);
    assert.match(r.l.got[0], /not listening now and will try again after a pause/);
    // the port is taken meanwhile: the try fails, is said once more a minute on, and the next pause is longer
    blocker = net.createServer(); await new Promise((res) => blocker.listen(r.port, LOOP, res));
    r.clock.t += 61e3; r.timers[0].fn(); await settle();
    assert.equal(r.timers.length, 2); assert.equal(r.timers[1].ms, 120e3);
    assert.equal(r.l.got.length, 2); assert.doesNotMatch(r.l.got.join('\n'), SECRET);
    await new Promise((res) => blocker.close(res)); blocker = null;
    r.timers[1].fn(); await settle();
    assert.equal(r.web.server.listening, true); assert.equal(r.web.server.address().port, r.port); assert.equal(r.web.server.address().address, LOOP);
    assert.equal(await r.session(), 200);
    // after a good bind the pause starts again at a minute
    r.web.server.close(); r.web.server.emit('error', oops()); assert.equal(r.timers.at(-1).ms, 60e3);
  } finally { if (blocker) blocker.close(); await r.web.close(); }
});

test('the page server: closing it ends a waiting try, and a failed bind at start-up still rejects as before', async () => {
  const r = await pageRig();
  r.web.server.close(); r.web.server.emit('error', oops());
  const waiting = r.timers.at(-1);
  await r.web.close(); assert.equal(waiting.cleared, true);
  const l = lines(); const blocker = net.createServer(); await new Promise((res) => blocker.listen(0, LOOP, res));
  const web = createServer({ mode: 'demo' }, { port: blocker.address().port, bind: LOOP, log: l.log });
  await assert.rejects(web.listen(), (e) => e.code === 'EADDRINUSE');
  assert.deepEqual(l.got, []); // the caller reports a start-up failure itself
  await new Promise((res) => blocker.close(res));
});

test('the router feed listener: later errors are counted, logged once, and never thrown', async () => {
  const made = []; const realCreate = http.createServer;
  http.createServer = (...a) => { const s = realCreate(...a); made.push(s); return s; };
  const l = lines(); const clock = { t: T0 };
  let feed;
  try {
    feed = createIngestServer({ ingestRouter: () => ({ ok: true }) }, { getKey: () => null, from: LOOP, port: 0, bind: LOOP, state: { read: () => 0, write() {} }, now: () => clock.t, houseAddress: () => true, senderAddress: (a) => a === LOOP, log: l.log });
  } finally { http.createServer = realCreate; }
  await feed.listen();
  try {
    for (let i = 0; i < 5; i++) made[0].emit('error', oops());
    assert.equal(feed.errors, 5); assert.equal(l.got.length, 1); assert.doesNotMatch(l.got[0], SECRET);
    assert.match(l.got[0], /The router feed listener had an error \(EMFILE\)\./);
  } finally { await feed.close(); }
});

/** A made-up datagram socket. With no listener for 'error' it throws on one, as a real one does. */
function fakeSocket({ bindOk = true } = {}) {
  const s = new EventEmitter(); s.closed = 0;
  s.bind = (port, addr, cb) => { s.bound = { port, addr }; if (bindOk) setImmediate(cb); };
  s.address = () => ({ address: s.bound.addr, port: s.bound.port || 5514 });
  s.close = () => { s.closed++; };
  return s;
}

test('the live log listener: error after error is logged once, passed on each time, and never thrown', async () => {
  const sock = fakeSocket(); const l = lines(); const heard = [];
  const src = new SyslogSource({ allowFrom: '203.0.113.9', bind: '192.168.50.20', port: 5514, houseAddress: () => true, makeSocket: () => sock, log: l.log, now: () => T0 });
  src.onError = (e) => heard.push(e);
  await src.start();
  for (let i = 0; i < 4; i++) sock.emit('error', oops());
  assert.equal(heard.length, 4); assert.equal(l.got.length, 1);
  assert.match(l.got[0], /The live router log listener had an error \(EMFILE\)\. It stopped listening\./); assert.doesNotMatch(l.got[0], SECRET);
  assert.equal(sock.bound.addr, '192.168.50.20');
  src.stop(); assert.equal(sock.closed, 1);
  sock.emit('error', oops()); // after stop: no throw, and nobody is told
  assert.equal(heard.length, 4);
  src.stop(); // a second stop is harmless
});

test('the live log listener: an error before it is bound is still a failed start', async () => {
  const sock = fakeSocket({ bindOk: false }); const heard = [];
  const src = new SyslogSource({ allowFrom: '203.0.113.9', bind: '192.168.50.20', houseAddress: () => true, makeSocket: () => sock, log: () => {} });
  src.onError = (e) => heard.push(e);
  const started = src.start(); sock.emit('error', oops('EADDRNOTAVAIL'));
  await assert.rejects(started, (e) => e.code === 'EADDRNOTAVAIL'); assert.equal(heard.length, 1);
  sock.emit('error', oops('EADDRNOTAVAIL')); // a second one is still handled
});

// The app: the live log's way after a socket error, and the listen-again step.
const CABLE = { name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }; const WIFI = { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' };
function logRig(start = () => Promise.resolve()) {
  const state = { nets: [CABLE, WIFI], t: T0 }; const opened = []; const stops = [];
  const syslogListener = (o) => { const s = { o, n: opened.length, start: () => start(s), stop() { stops.push(s.n); }, refusedFrom: 0, lastAccepted: null }; opened.push(s); return s; };
  const config = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false }, router: { host: '192.168.50.1', syslog: { enabled: true } } }), home: '/nonexistent' };
  const app = createApp({ config, store: new Store(), now: () => state.t, networks: () => state.nets, secrets: { read: () => null, has: () => false }, syslogListener });
  return { app, state, opened, stops, way: () => app.monitor.ways.get('syslog'), tick: async () => { mock.timers.tick(60000); await settle(); } };
}

test('after a socket error the way says it stopped and why, and the monitor listens again on the address it would choose, however many errors come', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const r = logRig();
  try {
    await r.app.start(); await r.tick();
    assert.equal(r.opened.length, 1); assert.equal(r.opened[0].o.bind, '192.168.50.20'); assert.equal(r.way().note, 'Listening for the router log');
    r.opened[0].onError(oops('EIO', 'send failed to 192.0.2.7'));
    assert.equal(r.way().state, 'error'); assert.match(r.way().note, /^The router log stopped: .*not listening now.*try to listen again after a pause/); assert.doesNotMatch(r.way().note, SECRET);
    assert.deepEqual(r.stops, [0]); assert.equal(r.opened.length, 1); // closed at once, and not opened again until the pause is over
    r.opened[0].onError(oops('EIO')); r.opened[0].onError(oops('EIO')); // more from the closed one change nothing
    assert.deepEqual(r.stops, [0]);
    await r.tick();
    assert.equal(r.opened.length, 2); assert.equal(r.opened[1].o.bind, '192.168.50.20'); assert.equal(r.opened[1].o.allowFrom, '192.168.50.1');
    assert.equal(r.way().note, 'Listening for the router log');
    // and again: a second and third error on the new one
    r.opened[1].onError(oops()); await r.tick(); assert.equal(r.opened.length, 3);
    r.opened[2].onError(oops()); r.opened[2].onError(oops());
    assert.match(r.way().note, /^The router log stopped: /);
    // the address changes while it waits: it listens on the address chosen now, never on another, and never on all
    r.state.nets = [CABLE, { ...WIFI, address: '192.168.50.31' }]; await r.tick();
    assert.equal(r.opened.length, 4); assert.equal(r.opened[3].o.bind, '192.168.50.31');
    // the address goes away after an error: it waits for one, and opens nothing
    r.opened[3].onError(oops()); r.state.nets = [CABLE]; await r.tick(); await r.tick();
    assert.equal(r.opened.length, 4); assert.equal(r.way().state, 'waiting'); assert.match(r.way().note, /no address on the router's network/);
    for (const o of r.opened) assert.ok(['192.168.50.20', '192.168.50.31'].includes(o.o.bind));
  } finally { await r.app.stop(); mock.timers.reset(); }
});

test('a listen-again that fails keeps trying once a minute, one at a time, and a late error on the old listener does not touch the new one', async () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  let failing = false;
  const r = logRig((s) => (failing && s.n > 0 ? Promise.reject(oops('EADDRNOTAVAIL')) : Promise.resolve()));
  try {
    await r.app.start(); await r.tick(); assert.equal(r.opened.length, 1);
    failing = true; r.opened[0].onError(oops()); await r.tick();
    assert.equal(r.opened.length, 2); assert.equal(r.way().state, 'error'); assert.match(r.way().note, /^Could not listen for the router log: /);
    for (let i = 0; i < 3; i++) await r.tick();
    assert.ok(r.opened.length <= 5); // never faster than a try a minute
    failing = false; await r.tick(); await r.tick();
    assert.equal(r.way().note, 'Listening for the router log');
    const open = r.opened.length; r.opened[0].onError(oops()); assert.equal(r.way().note, 'Listening for the router log'); await r.tick(); assert.equal(r.opened.length, open);
  } finally { await r.app.stop(); mock.timers.reset(); }
});

/** A made-up program: pipes that can be written to, and nothing started. */
const fakeChild = () => { const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough(); c.kill = () => {}; return c; };

test('the PC probe: error after error on the program and its pipes is logged once, told to the monitor plainly, and never thrown', () => {
  const l = lines(); const heard = [];
  const src = new PcSource({ log: l.log, now: () => T0 }); src.onError = (e) => heard.push(e.message);
  const child = fakeChild(); src.child = child; src.watch(child);
  child.emit('error', oops('ENOENT')); child.emit('error', oops('EPERM'));
  child.stdout.emit('error', oops('EPIPE')); child.stderr.emit('error', oops('EPIPE'));
  assert.ok(heard.length >= 4); assert.ok(heard.every((m) => m === 'The PC probe had a problem.')); // the line reader passes a pipe error on as well, so one may be told twice
  assert.equal(l.got.length, 1); assert.match(l.got[0], /^\[netmon\] The PC probe had an error \(ENOENT\)\./); assert.doesNotMatch(l.got[0], SECRET);
  child.emit('exit', 1); assert.equal(src.child, null); assert.match(heard.at(-1), /stopped \(code 1\)/);
});

test('the PC probe: one that stops by itself is started again after a minute, then two; an answer brings the wait back to a minute; one stopped on purpose stays stopped', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const src = new PcSource({ log: () => {} }); const kids = [];
    src.start = () => { const c = fakeChild(); kids.push(c); src.child = c; src.watch(c); }; // no real program is started
    src.start(); kids[0].emit('exit', 1);
    mock.timers.tick(59_999); assert.equal(kids.length, 1); mock.timers.tick(1); assert.equal(kids.length, 2);
    kids[1].emit('exit', 1); mock.timers.tick(60_000); assert.equal(kids.length, 2); mock.timers.tick(60_000); assert.equal(kids.length, 3); // it had not answered, so two minutes
    for (let i = 3; i < 9; i++) { kids.at(-1).emit('exit', 1); mock.timers.tick(15 * 60_000 - 1); assert.ok(kids.length <= i + 1); mock.timers.tick(1); assert.equal(kids.length, i + 1); } // never longer than fifteen minutes
    kids.at(-1).stdout.write('{"ts":1}\n'); await new Promise((r) => setImmediate(r)); // an answer
    kids.at(-1).emit('exit', 1); mock.timers.tick(60_000); assert.equal(kids.length, 10);
    const last = kids.at(-1); src.stop(); last.emit('exit', null); mock.timers.tick(60 * 60_000); assert.equal(kids.length, 10); // stopped on purpose
    src.start(); kids.at(-1).emit('exit', 1); src.stop(); mock.timers.tick(60 * 60_000); assert.equal(kids.length, 11); // a stop while it waits to start again
  } finally { mock.timers.reset(); }
});

test('the SSH reader: a second error on the program, and errors on its pipes, are logged and never thrown', async () => {
  const l = lines(); const child = fakeChild();
  const done = runSsh({ host: '192.168.50.1', bindAddress: '192.168.50.20' }, 'true', { spawnProgram: () => child, platform: 'linux', log: l.log });
  child.emit('error', oops('ENOENT')); // the run fails with this one
  await assert.rejects(done, (e) => e.code === 'ENOENT');
  child.emit('error', oops('EPERM')); child.stdin.emit('error', oops('EPIPE')); child.stdout.emit('error', oops('EIO')); child.stderr.emit('error', oops('EIO'));
  assert.ok(l.got.length >= 1 && l.got.length <= 2); assert.doesNotMatch(l.got.join('\n'), SECRET);
  assert.match(l.got.join('\n'), /SSH reader/);
});

test('a connection to the router: an error after it is made is logged, not thrown', async () => {
  const sock = new EventEmitter(); sock.destroy = () => {}; sock.getPeerCertificate = () => ({ fingerprint256: 'AA:BB' });
  const realConnect = tls.connect; tls.connect = () => { setImmediate(() => sock.emit('secureConnect')); return sock; };
  const seen = []; const realErr = console.error; console.error = (x) => seen.push(String(x));
  try {
    assert.equal(await fetchFingerprint({ host: '192.168.50.1', port: 8443, localAddress: '192.168.50.20' }), 'AA:BB');
    sock.emit('error', oops('ECONNRESET')); sock.emit('error', oops('ECONNRESET'));
    assert.equal(seen.length, 1); assert.match(seen[0], /A connection to the router had an error \(ECONNRESET\)/); assert.doesNotMatch(seen[0], SECRET);
  } finally { tls.connect = realConnect; console.error = realErr; }
});

test('the connection check: a second error after the first is not thrown', async () => {
  const realConnect = net.connect; const sock = new EventEmitter(); sock.destroy = () => {};
  net.connect = () => sock;
  try {
    const p = canConnect(LOOP, 1); sock.emit('error', oops('ECONNREFUSED'));
    assert.equal(await p, false); sock.emit('error', oops('ECONNRESET'));
  } finally { net.connect = realConnect; }
});

test('the monitor\'s other sources go on while a long-lived thing errors again and again', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const r = logRig(); const events = [];
  try {
    await r.app.start(); await r.tick();
    r.opened[0].onEvents([{ ts: T0, kind: 'wifi-join', severity: 'info', title: 'a device joined' }]);
    for (let i = 0; i < 5; i++) r.opened[0].onError(oops());
    r.app.monitor.addEvents([{ ts: T0, kind: 'wifi-join', severity: 'info', title: 'another joined' }], 'syslog');
    assert.ok(r.app.snapshot().events.length >= 2, String(events.length)); // the monitor still takes events and gives snapshots
  } finally { await r.app.stop(); mock.timers.reset(); }
});
