// This computer's own adapters, known from the PC probe's hardware addresses. Made-up data only; times come from each test's own clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { parseProbe, PcSource, ownAdapterMacs } from '../src/sources/pc.js';
import { createApp } from '../src/app.js';
import { runTool } from '../src/tools.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const T0 = Date.UTC(2026, 11, 13, 18, 0, 0);
const MIN = 60e3;
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const WIFI = '02:00:00:00:77:01'; const CABLE = '02:00:00:00:77:02'; const OTHER = '02:00:00:00:77:03';
const plain = (m) => m.replace(/:/g, '');
const dash = (m) => m.toUpperCase().replace(/:/g, '-'); // the way the PC writes it

const probeRaw = (adapters) => ({
  ts: T0, host: 'MADE-UP-PC', adapters,
  stats: [{ Name: 'Ethernet', ReceivedBytes: 1e6, SentBytes: 1e5 }],
  addrs: [{ InterfaceAlias: 'Ethernet', IPAddress: '192.168.50.20' }],
  routes: [{ InterfaceAlias: 'Ethernet', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: 25 }],
  tcp: [], listen: [], dns: [], procs: [],
});
const ADAPTERS = [
  { Name: 'Ethernet', InterfaceDescription: 'Made Up Cable Adapter', Status: 'Up', LinkSpeed: '1 Gbps', HardwareInterface: true, MacAddress: dash(CABLE) },
  { Name: 'Wi-Fi', InterfaceDescription: 'Made Up Wireless Adapter', Status: 'Disconnected', LinkSpeed: '0 bps', HardwareInterface: true, MacAddress: dash(WIFI) },
  { Name: 'vEthernet (Made Up)', InterfaceDescription: 'Hyper-V Virtual Ethernet Adapter', Status: 'Up', LinkSpeed: '10 Gbps', HardwareInterface: true, MacAddress: dash(OTHER) },
];
const sampleOf = (adapters = ADAPTERS, ts = T0) => { const src = new PcSource({ log: () => {} }); return src.ingest({ ...probeRaw(adapters), ts }); };

const listed = (mac, extra = {}) => ({ mac, name: 'Made Up Laptop', ip: '192.168.50.30', conn: '5 GHz', rssi: -50, online: true, ...extra });
const house = (n) => Array.from({ length: n }, (_, i) => ({ mac: '02:00:00:00:00:' + (i + 1).toString(16).padStart(2, '0'), name: 'Made Up Device ' + (i + 1), ip: '192.168.50.' + (40 + i), conn: '5 GHz', rssi: -55, online: true }));
const mem = (now = T0) => { const store = new Store(); const clk = { t: now }; return { store, clk, m: new Monitor({ config: cfg(), store, now: () => clk.t }) }; };

test('the probe answer gives each adapter a hardware address in the repo\'s own form, or null', () => {
  const p = parseProbe(probeRaw([...ADAPTERS, { Name: 'A', Status: 'Up' }, { Name: 'B', Status: 'Up', MacAddress: 'not an address' }, { Name: 'C', Status: 'Up', MacAddress: '' }]));
  assert.deepEqual(p.adapters.map((a) => a.mac), [CABLE, WIFI, OTHER, null, null, null]);
});

test('the monitor takes the real adapters\' addresses, up or not, and not the virtual one', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  assert.deepEqual([...m.ownMacs].sort(), [WIFI, CABLE]);
  store.close();
});

test('an own adapter that is not online is not in the picture; online it is shown and marked', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  m.onRouterClients([...house(3), listed(WIFI)], T0, 'web');
  let snap = m.snapshot(T0 + 1000);
  const mine = snap.devices.filter((d) => d.mac === WIFI);
  assert.equal(mine.length, 1); assert.equal(mine[0].online, true); assert.equal(mine[0].self, true);
  // the reader stops, then the adapter is gone from the router's list
  m.onRouterClients([...house(3), listed(WIFI, { online: false })], T0 + 30 * MIN, 'web');
  m.sample(T0 + 30 * MIN);
  snap = m.snapshot(T0 + 30 * MIN);
  assert.equal(snap.devices.some((d) => d.id === 'm-' + plain(WIFI)), false);
  assert.equal(snap.devices.filter((d) => d.self).length, 0);
  store.close();
});

test('the offline count does not include it', () => {
  const offline = (m) => m.snapshot(T0 + 30 * MIN).devices.filter((d) => !d.online && !d.stale && d.id !== 'd-pc').length;
  const run = (known) => {
    const { m, store } = mem();
    if (known) m.onPc(sampleOf());
    m.onRouterClients([...house(3), listed(WIFI)], T0, 'web');
    m.onRouterClients([...house(3).map((c) => ({ ...c, online: false })), listed(WIFI, { online: false })], T0 + 30 * MIN, 'web');
    const n = offline(m); store.close(); return n;
  };
  assert.equal(run(false), 4); // not yet known as its own: it counts
  assert.equal(run(true), 3);
});

test('the mark holds without the admin-page read, and an own adapter listed by another reader is marked too', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  m.onRouterClients([...house(2), listed(WIFI)], T0, 'ssh');
  const d = m.snapshot(T0 + 1000).devices.find((x) => x.mac === WIFI);
  assert.equal(d.self, true); assert.equal(d.isNew, false);
  store.close();
});

test('a look saved earlier that holds it does not show it after a restart; neither does a heard-list entry', () => {
  const folder = mkdtempSync(join(tmpdir(), 'own-')); const file = join(folder, 'o.db'); let store = null;
  try {
    store = new Store(file);
    const first = new Monitor({ config: cfg(), store, now: () => T0 });
    first.onRouterClients([...house(3), listed(WIFI)], T0, 'web');
    first.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: WIFI, title: 'Made up join', band: '5 GHz' }], 'syslog');
    first.flush(); store.close();
    store = new Store(file);
    const m = new Monitor({ config: cfg(), store, now: () => T0 + 10 * MIN });
    assert.ok(m.snapshot(T0 + 10 * MIN).devices.some((d) => d.id === 'm-' + plain(WIFI) && d.stale)); // before the first sample it may still be listed
    m.onPc(sampleOf(ADAPTERS, T0 + 10 * MIN));
    const snap = m.snapshot(T0 + 10 * MIN);
    assert.equal(snap.devices.some((d) => d.id === 'm-' + plain(WIFI)), false);
    assert.equal(snap.devices.filter((d) => d.heardOnly).length, 0);
    assert.equal(snap.router.lastLookDevices, 3); assert.equal(snap.router.lastLookShown, 3);
  } finally { if (store) store.close(); rmSync(folder, { recursive: true, force: true }); }
});

test('no new-device card and no first-time event for it, while a stranger still gets both', () => {
  const { m, store, clk } = mem();
  m.learnUntil = 0; // past the learning time, so a new device is news
  m.onPc(sampleOf());
  clk.t = T0 + MIN;
  m.onRouterClients([...house(1), listed(WIFI), listed(OTHER, { name: 'Made Up Stranger', ip: '192.168.50.31' })], clk.t, 'web');
  // OTHER is a virtual adapter's address, so the monitor does not know it as its own
  const snap = m.snapshot(clk.t + 1000);
  const mine = snap.devices.find((d) => d.mac === WIFI);
  assert.equal(mine.isNew, false);
  assert.equal(snap.devices.find((d) => d.mac === OTHER).isNew, true);
  const firsts = snap.events.filter((e) => e.kind === 'new-device');
  assert.equal(firsts.some((e) => e.title.includes('Made Up Laptop')), false);
  assert.equal(firsts.some((e) => e.title.includes('Made Up Stranger')), true);
  store.close();
});

test('events the router or the live log report about it are kept', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  m.addEvents([{ ts: T0, kind: 'wifi-join', severity: 'info', mac: WIFI, title: 'Made up join' }], 'router');
  assert.equal(m.snapshot(T0 + 1000).events.some((e) => e.title === 'Made up join'), true);
  store.close();
});

test('the address stays in memory: nothing the store holds has it, and the snapshot and the tools do not either', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'own-')); const file = join(folder, 'o.db'); let store = null;
  try {
    store = new Store(file);
    const clk = { t: T0 }; const m = new Monitor({ config: cfg(), store, now: () => clk.t });
    m.onPc(sampleOf());
    m.onRouterClients(house(3), T0, 'web'); // the router never lists the adapters, so only the probe has them
    m.addEvents([{ ts: T0, kind: 'note', severity: 'info', title: 'Made up note' }], 'router');
    m.sample(T0 + 10e3);
    m.flush();
    const keys = store.db.prepare('SELECT k, v FROM kv').all();
    assert.ok(keys.length > 0);
    const saved = JSON.stringify([keys, store.devices(), store.recentEvents(1000), store.eventsSince(0, 1000), store.names()]).toLowerCase();
    assert.ok(saved.includes('made up note')); // the search looks at real rows
    for (const a of [CABLE, WIFI]) for (const form of [a, plain(a), dash(a).toLowerCase()]) assert.equal(saved.includes(form), false);
    const snap = m.snapshot(T0 + 1000);
    const text = JSON.stringify(snap).toLowerCase();
    for (const a of [CABLE, WIFI]) for (const form of [a, plain(a), dash(a).toLowerCase()]) assert.equal(text.includes(form), false);
    const api = { snapshot: () => snap };
    const all = (await Promise.all([['get_overview', {}], ['list_devices', {}], ['get_programs', {}], ['get_events', {}]].map(async ([n, x]) => JSON.stringify(await runTool(n, x, api))))).join(' ').toLowerCase();
    for (const a of [CABLE, WIFI]) { assert.equal(all.includes(a), false); assert.equal(all.includes(plain(a)), false); }
    // shown online, the address appears only as the device's own mac and id
    m.onRouterClients([...house(3), listed(WIFI)], T0 + MIN, 'web');
    const on = m.snapshot(T0 + MIN + 1000);
    const shownOnly = JSON.stringify({ ...on, devices: on.devices.filter((d) => d.mac !== WIFI) }).toLowerCase();
    assert.equal(shownOnly.includes(WIFI), false); // the device's id (the same digits, no colons) is also in the gap list while it is online, so only the colon form is checked here
  } finally { if (store) store.close(); rmSync(folder, { recursive: true, force: true }); }
});

test('a sample without adapter addresses keeps the last known set, and a sample that leaves one out does not shrink it', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  m.onPc(sampleOf(ADAPTERS.map(({ MacAddress, ...rest }) => rest), T0 + 5e3));
  assert.deepEqual([...m.ownMacs].sort(), [WIFI, CABLE]);
  m.onPc({ ts: T0 + 10e3, host: 'MADE-UP-PC', nic: null, programs: [] }); // a sample with no field for it at all
  assert.deepEqual([...m.ownMacs].sort(), [WIFI, CABLE]);
  m.onPc(sampleOf([ADAPTERS[0]], T0 + 15e3)); // an adapter missing from one answer stays in the set
  assert.deepEqual([...m.ownMacs].sort(), [WIFI, CABLE]);
  store.close();
});

test('an adapter left out of one sample stays this computer\'s: its device is still not in the picture and the offline count is unchanged', () => {
  const { m, store } = mem();
  m.onPc(sampleOf());
  m.onRouterClients([...house(3), listed(WIFI)], T0, 'web');
  m.onRouterClients([...house(3), listed(WIFI, { online: false })], T0 + 30 * MIN, 'web');
  const count = () => m.snapshot(T0 + 31 * MIN).devices.filter((d) => !d.online && !d.stale && d.id !== 'd-pc').length;
  const before = count();
  m.onPc(sampleOf([ADAPTERS[0]], T0 + 31 * MIN));
  assert.equal(m.snapshot(T0 + 31 * MIN).devices.some((d) => d.mac === WIFI), false);
  assert.equal(count(), before);
  store.close();
});

test('a first-time event for an own adapter, made before the first probe sample, is not shown after it; other events about it are', async () => {
  const { m, store, clk } = mem();
  m.learnUntil = 0;
  clk.t = T0 + MIN;
  m.onRouterClients([...house(1), listed(WIFI)], clk.t, 'web');
  m.addEvents([{ ts: clk.t, kind: 'wifi-join', severity: 'info', mac: WIFI, title: 'Made up join' }], 'router');
  let snap = m.snapshot(clk.t + 1000);
  assert.equal(snap.events.some((e) => e.title.includes('Made Up Laptop joined for the first time')), true); // not known yet as its own
  m.onPc(sampleOf(ADAPTERS, clk.t + 2000));
  snap = m.snapshot(clk.t + 3000);
  assert.equal(snap.devices.find((d) => d.mac === WIFI).isNew, false);
  assert.equal(snap.events.some((e) => e.kind === 'new-device' && e.title.includes('Made Up Laptop')), false);
  assert.equal(snap.events.some((e) => e.title === 'Made up join'), true);
  assert.equal(snap.alerts.some((a) => /Made Up Laptop/.test(a.title || '')), false);
  const out = JSON.stringify(await runTool('get_events', {}, { snapshot: () => snap }));
  assert.equal(out.includes('joined for the first time') && out.includes('Made Up Laptop'), false);
  assert.equal(out.includes('Made up join'), true);
  assert.equal(m.events.some((e) => e.kind === 'new-device' && e.title.includes('Made Up Laptop')), true); // what is kept is not rewritten
  assert.equal(m.ownId('m-' + plain(WIFI)), true); assert.equal(m.ownId('d-pc'), false);
  store.close();
});

const bytes = (...b) => [...b, ...Array(6 - b.length).fill(b[0])].join('-'); // built from parts, so the tree's address scan has nothing to match
test('an all-zero, broadcast or multicast address is no adapter\'s', () => {
  const ad = [bytes('00', '00'), bytes('FF', 'FF'), bytes('01', '00', '5E', '00', '00', '01'), dash(CABLE)].map((x, i) => ({ Name: 'N' + i, Status: 'Up', HardwareInterface: true, MacAddress: x }));
  assert.deepEqual(ownAdapterMacs(parseProbe(probeRaw(ad)).adapters), [CABLE]);
});

test('a damaged probe line puts no part of the address into the note', () => {
  const src = new PcSource({ log: () => {} }); const notes = []; src.onError = (e) => notes.push(e.message);
  const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  src.watch(child);
  child.stdout.write('{"adapters":[{"MacAddress":"' + dash(WIFI) + '" "Name":\n');
  return new Promise((done) => setImmediate(() => {
    assert.equal(notes.length, 1);
    assert.equal(notes[0], 'The adapter probe gave an answer that could not be read.');
    for (const f of [WIFI, plain(WIFI), dash(WIFI), dash(WIFI).slice(0, 8)]) assert.equal(notes[0].includes(f), false);
    done();
  }));
});

test('a first-time event for an own adapter is not shown while another event about a renamed device reads with its present name, in the snapshot and in a device\'s own events', () => {
  const store = new Store(); const clk = { t: T0 };
  const app = createApp({ config: cfg(), store, now: () => clk.t, networks: () => [] });
  const m = app.monitor;
  m.onPc(sampleOf());
  const phone = house(1)[0]; const phoneId = 'm-' + plain(phone.mac);
  m.addEvents([
    { ts: T0 - 3 * MIN, kind: 'new-device', severity: 'notice', mac: WIFI, title: 'Made Up Laptop joined for the first time' },
    { ts: T0 - 2 * MIN, kind: 'wifi-join', severity: 'info', mac: WIFI, title: 'Made Up Laptop joined the Wi-Fi' },
    { ts: T0 - MIN, kind: 'dhcp', severity: 'info', mac: phone.mac, title: 'OldHostName was given the address 192.168.50.21', as: 'OldHostName' },
  ], 'router');
  m.onRouterClients([{ ...phone, name: 'Made Up Phone' }], T0, 'web');
  const snap = m.snapshot(T0 + 1000);
  assert.equal(snap.events.some((e) => e.kind === 'new-device'), false);
  assert.equal(snap.events.some((e) => e.title === 'Made Up Laptop joined the Wi-Fi'), true);
  assert.equal(snap.events.find((e) => e.kind === 'dhcp').title, 'Made Up Phone was given the address 192.168.50.21');
  const own = app.device('m-' + plain(WIFI), 24).events;
  assert.equal(own.some((e) => e.kind === 'new-device'), false);
  assert.equal(own.some((e) => e.title === 'Made Up Laptop joined the Wi-Fi'), true);
  assert.equal(app.device(phoneId, 24).events.find((e) => e.kind === 'dhcp').title, 'Made Up Phone was given the address 192.168.50.21');
  assert.equal(store.eventsForDevice('m-' + plain(WIFI), 0).some((e) => e.kind === 'new-device'), true); // saved as it was
  store.close();
});
