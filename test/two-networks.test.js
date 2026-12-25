// Task 18: The PC on two networks. The cable to the gateway and the router's own Wi-Fi can both be up, either can go,
// and the monitor has to stay right through each change. Made-up adapter lists only: nothing here reads the real adapters.
// No program is started, nothing is dialled but this computer's own loopback, and the timers are moved by hand.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { createApp } from '../src/app.js';
import { DEFAULTS, merge, pickGateway, parseRouteList, routerSide, routerSideProblem, dialFrom, NO_ROUTER_SIDE, TWO_ROUTER_SIDES } from '../src/config.js';
import { parseProbe, pickPrimary, PcSource } from '../src/sources/pc.js';
import { RouterWebSource, request, fetchFingerprint } from '../src/sources/router-http.js';
import { readFileSync } from 'node:fs';
import { sshArgs, runSsh, RouterSshSource } from '../src/sources/router-ssh.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { memoryGuard, GUARD_FILE } from '../src/router-guard.js';
import { trustRouter } from '../src/router-trust.js';
import { captureRouter } from '../src/router-capture.js';
import { routerCheck } from '../src/router-check.js';
import { startFakeRouter, tlsSkip } from './helpers/fake-router.js';

const CABLE = { name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }; const WIFI = { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' };
const ADAPTERS = [
  { name: 'Ethernet', up: true, virtual: false, ip: '192.168.1.20', gateway: '192.168.1.254', metric: 25, rxBytes: 1e6 },
  { name: 'Wi-Fi', up: true, virtual: false, ip: '192.168.50.20', gateway: '192.168.50.1', metric: 45, rxBytes: 9e9 },
];
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const T0 = Date.UTC(2026, 11, 12, 18, 0, 0);
const KEY = 'k'.repeat(40);
const dirs = [];
const home = () => { const d = mkdtempSync(join(tmpdir(), 'two-nets-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const cfg = (over = {}, h = '/nonexistent') => ({ ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false }, ...over }), home: h });

// A made-up probe line: two real adapters, and a tunnel that is not hardware and has the best rank.
const probe = (extra = {}) => ({
  ts: T0, host: 'MADE-UP-PC',
  adapters: [
    { Name: 'Ethernet', InterfaceDescription: 'Made Up Cable Adapter', Status: 'Up', LinkSpeed: '1 Gbps', HardwareInterface: true },
    { Name: 'Wi-Fi', InterfaceDescription: 'Made Up Wireless Adapter', Status: 'Up', LinkSpeed: '866.7 Mbps', HardwareInterface: true },
    { Name: 'Made Up Tunnel', InterfaceDescription: 'Made Up Tunnel Adapter', Status: 'Up', LinkSpeed: '100 Mbps', HardwareInterface: false },
  ],
  stats: [{ Name: 'Ethernet', ReceivedBytes: 1e6, SentBytes: 1e5 }, { Name: 'Wi-Fi', ReceivedBytes: 9e9, SentBytes: 1e8 }, { Name: 'Made Up Tunnel', ReceivedBytes: 5e10, SentBytes: 1e9 }],
  addrs: [{ InterfaceAlias: 'Ethernet', IPAddress: '192.168.1.20' }, { InterfaceAlias: 'Wi-Fi', IPAddress: '192.168.50.20' }, { InterfaceAlias: 'Made Up Tunnel', IPAddress: '192.168.1.2' }],
  routes: [
    { InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 0, InterfaceMetric: 25 },
    { InterfaceAlias: 'Wi-Fi', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: 45 },
    { InterfaceAlias: 'Made Up Tunnel', NextHop: '192.168.1.1', RouteMetric: 0, InterfaceMetric: 5 },
  ],
  tcp: [], listen: [], dns: [], procs: [],
  ...extra,
});

test('The PC\'s main adapter is the one Windows ranks first, not the busiest', () => {
  assert.equal(pickPrimary(ADAPTERS).name, 'Ethernet');
  assert.equal(pickPrimary(ADAPTERS, 'Wi-Fi').name, 'Wi-Fi');
  assert.equal(pickPrimary(ADAPTERS.map((a) => ({ ...a, metric: null }))).name, 'Wi-Fi'); // no ranks at all: the busiest, as before
  assert.equal(pickPrimary([{ ...ADAPTERS[0], metric: null }, ADAPTERS[1]]).name, 'Wi-Fi'); // an adapter with no default route comes after one that has one
  // A tunnel that is not hardware never takes the place, whatever its rank; with no word on hardware, it can.
  const tunnel = { name: 'Made Up Tunnel', up: true, virtual: false, metric: 5, rxBytes: 1, hardware: false };
  assert.equal(pickPrimary([tunnel, ...ADAPTERS.map((a) => ({ ...a, hardware: true }))]).name, 'Ethernet');
  assert.equal(pickPrimary([tunnel, ...ADAPTERS]).name, 'Made Up Tunnel');
  // Two with the same rank: the one that has received the most.
  assert.equal(pickPrimary(ADAPTERS.map((a) => ({ ...a, metric: 10 }))).name, 'Wi-Fi');
});

test('the probe\'s route ranks reach each adapter', () => {
  const s = parseProbe(probe());
  const by = Object.fromEntries(s.adapters.map((a) => [a.name, a]));
  assert.equal(by.Ethernet.metric, 25); assert.equal(by['Wi-Fi'].metric, 45); assert.equal(by['Made Up Tunnel'].metric, 5);
  assert.equal(by.Ethernet.hardware, true); assert.equal(by['Made Up Tunnel'].hardware, false);
  // An older captured sample has neither field: nothing is invented.
  const old = parseProbe({ ...probe(), adapters: probe().adapters.map(({ HardwareInterface, ...a }) => a), routes: probe().routes.map(({ RouteMetric, InterfaceMetric, ...r }) => r) });
  for (const a of old.adapters) { assert.equal(a.metric, null, a.name); assert.equal(a.hardware, null, a.name); }
  // A part that is not a number gives no rank; an adapter with no default route has none either.
  const odd = parseProbe({ ...probe(), routes: [{ InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 'x', InterfaceMetric: 25 }, { InterfaceAlias: 'Wi-Fi', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: null }] });
  for (const a of odd.adapters) assert.equal(a.metric, null, a.name);
  // The lowest rank of an adapter's routes counts.
  const two = parseProbe({ ...probe(), routes: [{ InterfaceAlias: 'Ethernet', NextHop: '0.0.0.0', RouteMetric: 256, InterfaceMetric: 25 }, { InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 0, InterfaceMetric: 25 }] });
  assert.equal(two.adapters.find((a) => a.name === 'Ethernet').metric, 25);
});

test('the gateway finder skips the router and takes the next ranked route', () => {
  const routes = [{ nextHop: '192.168.50.1', metric: 10 }, { nextHop: '192.168.1.254', metric: 25 }];
  assert.equal(pickGateway(routes, { routerHost: '192.168.50.1' }), '192.168.1.254');
  assert.equal(pickGateway(routes), null); // no router address yet and two next hops that qualify: no guess (X2)
  assert.equal(pickGateway([{ nextHop: '203.0.113.1', metric: 5 }], {}), null);
  // Not an address inside the house: on-link, unset and IPv6 next hops are out, and the next one is taken.
  const odd = [{ nextHop: '0.0.0.0', metric: 1 }, { nextHop: 'fe80::1', metric: 2 }, { nextHop: '192.168.1.254', metric: 25 }];
  assert.equal(pickGateway(odd), '192.168.1.254');
  assert.equal(pickGateway(odd, { routerHost: '192.168.50.1' }), '192.168.1.254');
  // The lowest rank wins when several qualify and the router's address is known; the same next hop twice is one candidate.
  assert.equal(pickGateway([{ nextHop: '192.168.1.254', metric: 30 }, { nextHop: '192.168.1.253', metric: 20 }], { routerHost: '192.168.50.1' }), '192.168.1.253');
  assert.equal(pickGateway([{ nextHop: '192.168.1.254', metric: 30 }, { nextHop: '192.168.1.254', metric: 20 }]), '192.168.1.254');
  assert.equal(pickGateway([{ nextHop: '192.168.50.1', metric: 5 }], { routerHost: '192.168.50.1' }), null);
  assert.equal(pickGateway([]), null);
});

/** An app with a spy gateway and a real the PC reader that is fed made-up probe lines by hand. */
async function gatewayRig({ routerHost, adapter = null }) {
  const gateway = { host: null, calls: [], setHost(ip) { this.host = ip; this.calls.push(ip); }, start() {}, stop() {} };
  const pc = new PcSource({ adapter }); pc.start = () => {}; pc.stop = () => {};
  const app = createApp({ config: cfg({ pc: { enabled: true, adapter }, gateway: { enabled: true, host: 'auto' }, router: { host: routerHost } }), store: new Store(), sources: { pc, gateway } });
  await app.start();
  return { app, pc, gateway, note: () => app.snapshot().sources.find((s) => s.id === 'gateway') };
}

test('the gateway reader never takes the router as the gateway', async () => {
  const real = globalThis.fetch; const asked = [];
  globalThis.fetch = async (u) => { asked.push(String(u)); throw new Error('no network in this test'); };
  const apps = [];
  try {
    // The Wi-Fi is named as the main adapter; the cable's route is still the one that leads to the gateway.
    const a = await gatewayRig({ routerHost: '192.168.50.1', adapter: 'Wi-Fi' }); apps.push(a.app);
    let seen = null; const was = a.pc.onSample; a.pc.onSample = (x) => { seen = x; was(x); };
    a.pc.ingest(probe());
    assert.equal(seen.nic.name, 'Wi-Fi');
    assert.deepEqual(a.gateway.calls, ['192.168.1.254']);
    a.pc.ingest(probe({ ts: T0 + 5000 }));
    assert.deepEqual(a.gateway.calls, ['192.168.1.254']); // once, and never the router
    // No adapter named: the tunnel has the best rank but is not hardware, so it is neither the main adapter nor a way to the gateway.
    const b = await gatewayRig({ routerHost: '192.168.50.1' }); apps.push(b.app);
    let seenB = null; const wasB = b.pc.onSample; b.pc.onSample = (x) => { seenB = x; wasB(x); };
    b.pc.ingest(probe());
    assert.equal(seenB.nic.name, 'Ethernet');
    assert.deepEqual(b.gateway.calls, ['192.168.1.254']);
    // On-link and IPv6 default routes are never handed over.
    const c = await gatewayRig({ routerHost: '192.168.50.1' }); apps.push(c.app);
    c.pc.ingest(probe({ routes: [{ InterfaceAlias: 'Ethernet', NextHop: '0.0.0.0', RouteMetric: 0, InterfaceMetric: 1 }, { InterfaceAlias: 'Ethernet', NextHop: '::', RouteMetric: 0, InterfaceMetric: 1 }, { InterfaceAlias: 'Wi-Fi', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: 45 }, { InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 256, InterfaceMetric: 25 }] }));
    assert.deepEqual(c.gateway.calls, ['192.168.1.254']);
    // The router's address is not set yet and two connections each have a way out: nothing is guessed, and nothing is read.
    const d = await gatewayRig({ routerHost: null, adapter: 'Wi-Fi' }); apps.push(d.app);
    d.pc.ingest(probe());
    assert.deepEqual(d.gateway.calls, []);
    assert.equal(d.note().note, "This computer has two connections and the router's address is not set yet, so the monitor is not guessing which one leads to the gateway. Set gateway.host, or set the router's address with netmon setup.");
    assert.match(d.note().note, /two connections/);
    // Only one connection with a way out: that one, with no router address.
    const e = await gatewayRig({ routerHost: null }); apps.push(e.app);
    e.pc.ingest(probe({ routes: [probe().routes[0]] }));
    assert.deepEqual(e.gateway.calls, ['192.168.1.254']);
    assert.deepEqual(asked, []);
  } finally { globalThis.fetch = real; for (const app of apps) await app.stop(); }
});

/** What the tests below share: an app with the router's address in the settings, a network list the test changes, and the timer moved by hand. */
function linkRig(over = {}, { networks: first = [CABLE], factories = {}, secrets = { read: (n) => (n === 'router-login' ? 'made-up-pass' : KEY), has: () => true } } = {}) {
  const h = home(); const state = { nets: first, t: T0 };
  const app = createApp({
    config: cfg({ router: { host: '192.168.50.1', ...over } }, h), store: new Store(), now: () => state.t, networks: () => state.nets, secrets, ...factories,
  });
  const tick = async (ms = 60000) => { mock.timers.tick(ms); await settle(); };
  return { app, state, h, tick, way: (id) => app.monitor.ways.get(id) };
}

test('the web reader waits while this computer has no address on the router\'s network and carries on, as the same reader, when it is back', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const built = []; const readers = []; let stops = 0;
  const webReader = (o) => { built.push(o); const w = { start() {}, stop() { stops++; return Promise.resolve(); }, pause() { return Promise.resolve(); }, resume() {} }; readers.push(w); return w; };
  const r = linkRig({ web: { enabled: true, pin: 'a'.repeat(64) } }, { factories: { webReader } });
  try {
    await r.app.start();
    assert.equal(built.length, 1);
    const from = built[0].from; assert.equal(typeof from, 'function');
    assert.equal(from(), null);
    await r.tick();
    assert.equal(r.way('web').state, 'waiting'); assert.match(r.way('web').note, /no address on the router's network/);
    assert.equal(existsSync(join(r.h, GUARD_FILE)), false);
    r.state.nets = [CABLE, WIFI];
    assert.equal(from(), '192.168.50.20');
    await r.tick();
    assert.doesNotMatch(r.way('web').note, /no address on the router's network/); // the reader's own state shows again
    r.state.nets = [CABLE, { ...WIFI, address: '192.168.50.31' }];
    assert.equal(from(), '192.168.50.31'); // with no tick in between (X7)
    r.state.nets = [CABLE];
    await r.tick();
    assert.equal(r.way('web').state, 'waiting'); assert.match(r.way('web').note, /no address on the router's network/);
    assert.equal(stops, 0); assert.equal(built.length, 1);
    assert.equal(existsSync(join(r.h, GUARD_FILE)), false); // X6: a gap in the link never touches the sign-in record
    // The reader's own errors and data still show: the tick only speaks while there is no address.
    r.state.nets = [CABLE, WIFI]; await r.tick();
    readers[0].onData({ clients: [], info: {} }); assert.equal(r.way('web').state, 'ok');
  } finally { await r.app.stop(); mock.timers.reset(); }
});

test('two connections on the router\'s network are not chosen between, and the words say so; with one gone the reader carries on', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const web = [{ ...WIFI }, { ...WIFI, name: 'Wi-Fi 2', address: '192.168.50.21' }];
  const c = cfg({ router: { host: '192.168.50.1', web: { enabled: true } } });
  assert.equal(routerSide(c, { networks: () => [CABLE, ...web] }), null);
  assert.equal(routerSideProblem(c, { networks: () => [CABLE, ...web] }), TWO_ROUTER_SIDES);
  assert.equal(dialFrom(c, { networks: () => [CABLE, ...web] }).stop, TWO_ROUTER_SIDES);
  assert.equal(routerSideProblem(c, { networks: () => [CABLE] }), NO_ROUTER_SIDE);
  assert.equal(routerSideProblem(c, { networks: () => [CABLE, WIFI] }), null);
  assert.equal(routerSideProblem(cfg({ router: { host: '203.0.113.9' } }), { networks: () => [CABLE, ...web] }), NO_ROUTER_SIDE);
  // A narrower mask on one of them breaks the tie, as before.
  assert.equal(routerSide(c, { networks: () => [CABLE, WIFI, { ...web[1], netmask: '255.255.255.128' }] }), '192.168.50.21');
  const built = [];
  const r = linkRig({ web: { enabled: true, pin: 'a'.repeat(64) } }, { networks: [CABLE, ...web], factories: { webReader: (o) => { built.push(o); return { start() {}, stop() { return Promise.resolve(); } }; } } });
  try {
    await r.app.start(); await r.tick();
    assert.equal(r.way('web').state, 'waiting'); assert.match(r.way('web').note, /two connections/);
    assert.equal(built[0].from(), null);
    r.state.nets = [CABLE, web[1]];
    assert.equal(built[0].from(), '192.168.50.21');
  } finally { await r.app.stop(); mock.timers.reset(); }
});

test('a pause to free the router\'s admin seat outlasts a dropped link', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  const clock = { t: 1_800_000_000_000 }; const now = () => clock.t;
  let current = '127.0.0.1'; const guard = memoryGuard({ now });
  const src = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => current, now, guard });
  src.onError = () => {};
  try {
    assert.ok(await src.poll()); assert.equal(r.loginAttempts, 1);
    await src.pause(15 * 60e3);
    current = null; clock.t += 60e3; assert.equal(await src.poll(), null);
    current = '127.0.0.1';
    const n = r.requests.length;
    for (let i = 0; i < 13; i++) { clock.t += 60e3; assert.equal(await src.poll(), null); }
    assert.equal(r.requests.length, n); // no connection for the whole pause
    clock.t += 61e3; assert.ok(await src.poll());
    assert.equal(r.loginAttempts, 2); // one sign-in after the pause
    assert.equal(guard.state().refused, 0); assert.equal(src.stopped, null);
  } finally { await src.stop(); await r.stop(); }
});

const listenerRig = (over = {}, extra = {}) => {
  const log = { opened: [], stops: 0 }; const push = { opened: [], closes: 0 };
  const syslogListener = (o) => { log.opened.push(o); return { start() { return Promise.resolve(); }, stop() { log.stops++; }, refusedFrom: 0, lastAccepted: null }; };
  const pushListener = async (app, o) => { push.opened.push(o); return { bind: o.bind, close: async () => { push.closes++; }, refusedFrom: 0, lastAccepted: null }; };
  const r = linkRig({ syslog: { enabled: true }, push: { enabled: true }, ...over }, { factories: { syslogListener, pushListener }, ...extra });
  return { ...r, log, push };
};

test('the listeners follow the link, the push listener included', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const r = listenerRig();
  try {
    await r.app.start();
    assert.equal(r.log.opened.length, 0); assert.equal(r.push.opened.length, 0);
    // At the start the old words show (an error, tried again each minute); the link timer takes the listeners over and they wait.
    for (const id of ['syslog', 'push']) assert.match(r.way(id).note, /no address on the router's network/, id);
    await r.tick(); assert.equal(r.log.opened.length, 0);
    for (const id of ['syslog', 'push']) { assert.equal(r.way(id).state, 'waiting', id); assert.match(r.way(id).note, /no address on the router's network/, id); }
    r.state.nets = [CABLE, WIFI]; await r.tick();
    assert.equal(r.log.opened.length, 1); assert.equal(r.push.opened.length, 1);
    assert.equal(r.log.opened[0].bind, '192.168.50.20'); assert.equal(r.log.opened[0].allowFrom, '192.168.50.1');
    assert.equal(r.push.opened[0].bind, '192.168.50.20'); assert.equal(r.push.opened[0].from, '192.168.50.1');
    await r.tick(); await r.tick(); assert.equal(r.log.opened.length, 1); assert.equal(r.push.opened.length, 1); // nothing changed: nothing restarted
    r.state.nets = [CABLE, { ...WIFI, address: '192.168.50.31' }]; await r.tick();
    assert.equal(r.log.stops, 1); assert.equal(r.push.closes, 1);
    assert.equal(r.log.opened.length, 2); assert.equal(r.push.opened.length, 2);
    assert.equal(r.log.opened[1].bind, '192.168.50.31'); assert.equal(r.push.opened[1].bind, '192.168.50.31');
    r.state.nets = [CABLE]; await r.tick();
    assert.equal(r.log.stops, 2); assert.equal(r.push.closes, 2);
    for (const id of ['syslog', 'push']) { assert.equal(r.way(id).state, 'waiting', id); assert.match(r.way(id).note, /no address on the router's network/, id); assert.doesNotMatch(r.way(id).note, /may still be sending/, id); }
    r.state.t += 11 * 60e3; await r.tick();
    for (const id of ['syslog', 'push']) assert.match(r.way(id).note, /may still be sending to the address this computer had on its network.*clear the router's remote log field and stop the push script/, id);
    assert.equal(r.log.opened.length, 2); assert.equal(r.push.opened.length, 2);
    // Back again: they open again, and the long-closed words go.
    r.state.nets = [CABLE, WIFI]; await r.tick();
    assert.equal(r.log.opened.length, 3); assert.equal(r.push.opened.length, 3);
    for (const id of ['syslog', 'push']) assert.doesNotMatch(r.way(id).note, /may still be sending/, id);
    await r.app.stop();
    assert.equal(r.log.stops, 3); assert.equal(r.push.closes, 3);
  } finally { mock.timers.reset(); }
});

test('with a separate sender set as well as the router\'s address, the notes say how to clear it', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const r = listenerRig({ sendsFrom: '203.0.113.9', listenOn: '192.168.50.20' }, { networks: [CABLE, WIFI] });
  try {
    await r.app.start(); await r.tick();
    assert.match(r.way('syslog').note, /router-sender --clear/);
    assert.match(r.way('push').note, /router-sender --clear/);
  } finally { await r.app.stop(); mock.timers.reset(); }
});

test('every connection to the router is made from the address it was given, and none is retried without one', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  const realTls = tls.connect; const seen = [];
  tls.connect = (...a) => { seen.push(a[0]); return realTls.apply(tls, a); };
  try {
    const res = await request({ host: r.host, port: r.port, pin: r.fingerprint256, path: '/', localAddress: '127.0.0.1' });
    assert.ok(res.status > 0);
    assert.ok(await fetchFingerprint({ host: r.host, port: r.port, localAddress: '127.0.0.1' }));
    assert.ok(seen.length >= 2); for (const o of seen) assert.equal(o.localAddress, '127.0.0.1');
    seen.length = 0;
    // A documentation address that no machine holds. (Every 127.x address can be bound on Linux, so one of those would prove nothing.)
    await assert.rejects(request({ host: r.host, port: r.port, pin: r.fingerprint256, path: '/', localAddress: '192.0.2.9', timeoutMs: 3000 }));
    assert.equal(seen.length, 1); assert.equal(seen[0].localAddress, '192.0.2.9');
  } finally { tls.connect = realTls; await r.stop(); }
});

test('ssh is bound to the address on the router\'s network, and only an address is accepted there', () => {
  assert.throws(() => sshArgs({ host: '192.168.50.1' }), /not an address/); // required (X5)
  const a = sshArgs({ host: '192.168.50.1', bindAddress: '192.168.50.20', knownHosts: 'C:\\Users\\Made Up\\AppData\\Local\\homenet-monitor\\known_hosts' });
  assert.equal(a[a.indexOf('-b') + 1], '192.168.50.20');
  assert.ok(a.indexOf('-b') < a.indexOf('--')); assert.equal(a.filter((x) => x === '--').length, 1);
  assert.equal(a.at(-2), 'admin@192.168.50.1');
  assert.throws(() => sshArgs({ host: '192.168.50.1', bindAddress: '192.168.50.20 -oProxyCommand=calc' }), /not an address/);
  for (const bad of ['', null, 'router.example', '192.168.50', '::1', '-oProxyCommand=x', '192.168.50.20\n']) assert.throws(() => sshArgs({ host: '192.168.50.1', bindAddress: bad }), /^Error: The address to connect from is not an address\.$/, String(bad));
});

test('with a public address or a name for the router, the ssh way is an error and nothing is started', async () => {
  for (const host of ['203.0.113.9', 'router.example']) {
    const calls = []; const run = async () => { calls.push('run'); return ''; };
    const source = new RouterSshSource({ host, run });
    const r = linkRig({ host, ssh: { enabled: true } }, { networks: [CABLE, WIFI], factories: { sources: { routerSsh: source } } });
    try {
      await r.app.start();
      assert.equal(r.way('ssh').state, 'error', host);
      assert.equal(r.way('ssh').note, "The router's address in the settings is not a house address, so the monitor will not connect to it over SSH.");
      assert.deepEqual(calls, []); assert.equal(source.running, false);
    } finally { await r.app.stop(); }
  }
});

test('the SSH reader hands its bound address to ssh', async () => {
  const seen = [];
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough(); child.kill = () => {};
  const spawnProgram = (exe, args) => { seen.push(args); setImmediate(() => { child.stdout.end('x'); child.emit('close', 0); }); return child; };
  await runSsh({ host: '192.168.50.1', bindAddress: '192.168.50.20' }, 'true', { spawnProgram, platform: 'linux' });
  assert.equal(seen[0][seen[0].indexOf('-b') + 1], '192.168.50.20');
  assert.throws(() => new RouterSshSource({ host: '192.168.50.1' }).opts && sshArgs(new RouterSshSource({ host: '192.168.50.1' }).opts), /not an address/);
});

test('trust, check and capture stop with the same words when there is no address on the router\'s network, and with the plain-port words when that is set', async () => {
  const cable = () => [CABLE]; const lines = [];
  const config = cfg({ router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) } } });
  let dialled = 0; const realTls = tls.connect; tls.connect = (...a) => { dialled++; return realTls.apply(tls, a); };
  try {
    const wrote = [];
    const t = await trustRouter({ config, print: (l) => lines.push(l), ask: async () => 'x', save: (p) => wrote.push(p), networks: cable });
    assert.deepEqual(t, { saved: false, why: 'stopped' }); assert.deepEqual(lines, [NO_ROUTER_SIDE]);
    const cap = []; const c = await captureRouter({ config, getPassword: () => 'made-up-pass', guard: memoryGuard(), networks: cable, print: (l) => cap.push(l), write: (x) => wrote.push(x) });
    assert.deepEqual(c, { saved: false, why: 'stopped' }); assert.deepEqual(cap, [NO_ROUTER_SIDE]);
    const check = await routerCheck({ config, hasLogin: true, guard: memoryGuard(), networks: cable, upTo: 1 });
    assert.ok(check.lines.some((l) => String(l.note || l.text || JSON.stringify(l)).includes(NO_ROUTER_SIDE)));
    assert.equal(dialled, 0); assert.deepEqual(wrote, []);
    for (const text of [...lines, ...cap, JSON.stringify(check)]) assert.doesNotMatch(text, /192\.168\.1\.20/);
    // Two connections on the router's network: the other sentence, in all three.
    const two = () => [CABLE, WIFI, { ...WIFI, address: '192.168.50.21' }]; const l2 = [];
    await trustRouter({ config, print: (l) => l2.push(l), ask: async () => 'x', save: () => {}, networks: two });
    await captureRouter({ config, getPassword: () => 'made-up-pass', guard: memoryGuard(), networks: two, print: (l) => l2.push(l), write: () => {} });
    assert.deepEqual(l2, [TWO_ROUTER_SIDES, TWO_ROUTER_SIDES]);
    const check2 = await routerCheck({ config, hasLogin: true, guard: memoryGuard(), networks: two, upTo: 1 });
    assert.ok(JSON.stringify(check2).includes('two connections'));
    // The settings are said first, link or no link.
    for (const web of [{ https: false }, { port: 80 }]) {
      const bad = cfg({ router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64), ...web } } });
      const said = []; const want = dialFrom(bad, { networks: cable }).stop;
      await captureRouter({ config: bad, getPassword: () => 'made-up-pass', guard: memoryGuard(), networks: cable, print: (l) => said.push(l), write: () => {} });
      assert.deepEqual(said, [want]); assert.notEqual(want, NO_ROUTER_SIDE);
    }
    assert.equal(dialled, 0);
  } finally { tls.connect = realTls; }
});

test('the route list PowerShell prints is read as none, one object, a list, or nothing usable', () => {
  assert.deepEqual(parseRouteList(''), []); assert.deepEqual(parseRouteList('\r\n'), []); assert.deepEqual(parseRouteList(undefined), []);
  assert.deepEqual(parseRouteList('{"nextHop":"192.168.1.254","metric":25}'), [{ nextHop: '192.168.1.254', metric: 25 }]);
  assert.deepEqual(parseRouteList('[{"nextHop":"192.168.1.254","metric":25},{"nextHop":"192.168.50.1","metric":"x"}]\r\n'), [{ nextHop: '192.168.1.254', metric: 25 }, { nextHop: '192.168.50.1', metric: null }]);
  for (const bad of ['not json', '{"nextHop":', 'null', '3', '"a"', '[1,null,[]]']) assert.deepEqual(parseRouteList(bad), [], bad);
});

test('a disconnected adapter that still has a default route is neither the main adapter nor a way to the gateway', () => {
  const raw = probe();
  raw.adapters = raw.adapters.map((a) => (a.Name === 'Wi-Fi' ? { ...a, Status: 'Disconnected' } : a));
  raw.routes = raw.routes.map((r) => (r.InterfaceAlias === 'Wi-Fi' ? { ...r, InterfaceMetric: 1 } : r)); // the best rank of all
  const s = new PcSource(); let seen = null; s.onSample = (x) => { seen = x; };
  s.ingest(raw);
  assert.equal(seen.nic.name, 'Ethernet');
  assert.deepEqual(seen.routes.map((r) => r.nextHop), ['192.168.1.254']);
  assert.equal(pickPrimary(parseProbe(raw).adapters).name, 'Ethernet');
});

// ---- One SSH reader for the life of the app (the review of the first version): it asks for the address before each connection. ----
const BUNDLE = readFileSync(new URL('./fixtures/router-bundle.txt', import.meta.url), 'utf8');
/** A stand-in for the program: each connection stays busy until the test lets it end. */
const busyRun = () => { const calls = []; return { calls, run: (script, { bindAddress }) => new Promise((resolve, reject) => { calls.push({ bindAddress, resolve, reject }); }) }; };
const fakeChild = () => { const c = new EventEmitter(); c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough(); c.killed = 0; c.kill = () => { c.killed++; }; return c; };

test('a change of address while an SSH session runs starts no second session, and the next one leaves from the new address', async () => {
  let addr = '192.168.50.20'; const { run, calls } = busyRun();
  const src = new RouterSshSource({ host: '192.168.50.1', from: () => addr, run }); src.onError = () => {};
  const first = src.poll();
  assert.equal(calls.length, 1); assert.equal(calls[0].bindAddress, '192.168.50.20');
  addr = '192.168.50.31';
  assert.equal(await src.poll(), null); assert.equal(calls.length, 1); // one at a time, whatever the address does
  calls[0].resolve(BUNDLE); assert.ok(await first);
  const second = src.poll(); assert.equal(calls.length, 2); assert.equal(calls[1].bindAddress, '192.168.50.31');
  calls[1].resolve(BUNDLE); await second;
});

test('the wait after failures is kept across a change of address', async () => {
  let addr = '192.168.50.20';
  const src = new RouterSshSource({ host: '192.168.50.1', from: () => addr, run: async () => { throw new Error('made-up failure'); } }); src.onError = () => {};
  await src.poll(); assert.equal(src.waitMs, 120000);
  await src.poll(); assert.equal(src.waitMs, 240000);
  addr = '192.168.50.31'; assert.equal(src.waitMs, 240000);
  await src.poll(); assert.ok(src.waitMs >= 240000);
  addr = null; await src.poll(); assert.ok(src.waitMs >= 240000); // a pass with no address is neither good nor bad
});

test('with no address nothing is started, the way waits with the right sentence, and the next pass connects from the new address', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let nets = [CABLE]; const { run, calls } = busyRun();
  const config = cfg({ router: { host: '192.168.50.1', ssh: { enabled: true } } });
  const src = new RouterSshSource({ host: '192.168.50.1', from: () => routerSide(config, { networks: () => nets }), run });
  const app = createApp({ config, store: new Store(), networks: () => nets, sources: { routerSsh: src } });
  const way = () => app.monitor.ways.get('ssh');
  try {
    await app.start();
    assert.equal(calls.length, 0); assert.equal(way().state, 'waiting'); assert.equal(way().note, NO_ROUTER_SIDE);
    nets = [CABLE, WIFI, { ...WIFI, name: 'Wi-Fi 2', address: '192.168.50.21' }];
    await src.poll(); assert.equal(calls.length, 0); assert.equal(way().note, TWO_ROUTER_SIDES);
    nets = [CABLE, WIFI];
    const p = src.poll(); assert.equal(calls.length, 1); assert.equal(calls[0].bindAddress, '192.168.50.20');
    // The link timer neither stops nor rebuilds the reader, and no second session opens.
    nets = [CABLE, { ...WIFI, address: '192.168.50.31' }];
    mock.timers.tick(60000); await settle(); mock.timers.tick(60000); await settle();
    assert.equal(calls.length, 1); assert.equal(src.running, true);
    calls[0].resolve(BUNDLE); await p;
  } finally { await app.stop(); mock.timers.reset(); }
});

test('ssh gets the address given for that connection, and stopping ends a session that is under way', async () => {
  const seen = []; const kids = [];
  const spawnProgram = (exe, args) => { seen.push(args); const c = fakeChild(); kids.push(c); return c; };
  let addr = '192.168.50.20';
  const src = new RouterSshSource({ host: '192.168.50.1', from: () => addr, spawnProgram }); src.onError = () => {};
  const finish = (c) => { c.stdout.end(); c.emit('close', 1); };
  let p = src.poll(); finish(kids[0]); await p;
  addr = '192.168.50.31';
  p = src.poll(); finish(kids[1]); await p;
  assert.deepEqual(seen.map((a) => a[a.indexOf('-b') + 1]), ['192.168.50.20', '192.168.50.31']);
  // A session that is still running when the app stops is ended, so no ssh program is left behind.
  p = src.poll(); assert.equal(kids[2].killed, 0);
  src.stop(); assert.equal(kids[2].killed, 1);
  finish(kids[2]); assert.equal(await p, null);
});

test('with the address of the router unset, two connections and then one again: the gateway is not read while it is unclear', async () => {
  const wifiOnly = (extra = {}) => { const p = probe(extra); p.adapters = p.adapters.map((x) => (x.Name === 'Ethernet' ? { ...x, Status: 'Disconnected' } : x)); return p; };
  const a = await gatewayRig({ routerHost: null });
  try {
    a.pc.ingest(wifiOnly()); // only the Wi-Fi is up: its next hop is the only candidate
    assert.deepEqual(a.gateway.calls, ['192.168.50.1']);
    a.pc.ingest(probe({ ts: T0 + 5000 })); // both up, and nothing says which leads to the gateway
    assert.deepEqual(a.gateway.calls, ['192.168.50.1', null]); assert.equal(a.gateway.host, null);
    assert.match(a.note().note, /two connections/);
    a.pc.ingest(wifiOnly({ ts: T0 + 10000 })); // clear again: it carries on
    assert.deepEqual(a.gateway.calls, ['192.168.50.1', null, '192.168.50.1']);
  } finally { await a.app.stop(); }
});

test('a link gap during a router pause leaves the pause note alone, before and after', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  let paused = false;
  const webReader = () => ({ start() {}, stop() { return Promise.resolve(); }, pause() { paused = true; return Promise.resolve(); }, resume() { paused = false; }, held() { return paused; } });
  const r = linkRig({ web: { enabled: true, pin: 'a'.repeat(64) } }, { networks: [CABLE, WIFI], factories: { webReader } });
  try {
    await r.app.start();
    await r.app.pauseRouter(15);
    const note = r.way('web').note; assert.match(note, /^Paused until/);
    r.state.nets = [CABLE]; await r.tick();
    assert.equal(r.way('web').note, note);
    r.state.nets = [CABLE, WIFI]; await r.tick();
    assert.equal(r.way('web').note, note);
    await r.app.pauseRouter(0); r.state.nets = [CABLE]; await r.tick();
    assert.match(r.way('web').note, /no address on the router's network/); // not paused any more: the gap shows
  } finally { await r.app.stop(); mock.timers.reset(); }
});

test('stopping the app stops the link timer: it is cleared, and no more look at the addresses', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const made = []; const cleared = [];
  const realSet = globalThis.setInterval; const realClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms, ...rest) => { const h = realSet(fn, ms, ...rest); made.push({ h, ms }); return h; };
  globalThis.clearInterval = (h) => { cleared.push(h); return realClear(h); };
  let looks = 0; const webReader = () => ({ start() {}, stop() { return Promise.resolve(); } });
  const r = linkRig({ web: { enabled: true, pin: 'a'.repeat(64) } }, { factories: { webReader } });
  const app = createApp({ config: cfg({ router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) } } }, r.h), store: new Store(), networks: () => { looks++; return [CABLE, WIFI]; }, linkEveryMs: 12345, secrets: { read: () => 'made-up-pass', has: () => true }, webReader });
  try {
    await app.start(); mock.timers.tick(12345); await settle();
    assert.ok(looks > 0);
    const mine = made.filter((m) => m.ms === 12345); assert.equal(mine.length, 1);
    await app.stop();
    assert.ok(cleared.includes(mine[0].h)); // the timer itself is cleared, not only ignored
    const after = looks; mock.timers.tick(600000); await settle();
    assert.equal(looks, after);
  } finally { globalThis.setInterval = realSet; globalThis.clearInterval = realClear; await r.app.stop(); mock.timers.reset(); }
});

test('a route with no next hop does not show as the adapter\'s gateway when it has another', () => {
  const raw = probe({ routes: [{ InterfaceAlias: 'Ethernet', NextHop: '0.0.0.0', RouteMetric: 0, InterfaceMetric: 1 }, { InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 256, InterfaceMetric: 25 }, { InterfaceAlias: 'Wi-Fi', NextHop: '0.0.0.0', RouteMetric: 0, InterfaceMetric: 45 }] });
  const by = Object.fromEntries(parseProbe(raw).adapters.map((x) => [x.name, x]));
  assert.equal(by.Ethernet.gateway, '192.168.1.254');
  assert.equal(by['Wi-Fi'].gateway, '0.0.0.0'); // the only route it has
});
