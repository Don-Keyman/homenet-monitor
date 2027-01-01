// The last full look at the router's devices: kept across a restart, shown as remembered (not online, not offline),
// and worded honestly on the page. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { makeBrief, answer } from '../src/analyst.js';
import { runTool } from '../src/tools.js';
import { loadPage } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const T0 = Date.UTC(2026, 11, 10, 18, 31, 0);
const MIN = 60e3;
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const mac = (n) => '02:00:00:00:00:0' + n;
const id = (n) => 'm-02000000000' + n;
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const LIST = [
  { mac: mac(1), name: 'Made Up TV', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true, wifiNumber: 2, linkDownMbps: 866, linkUpMbps: 700 },
  { mac: mac(2), name: 'Made Up Phone', ip: '192.168.50.12', conn: '2.4 GHz', rssi: -70, online: true, wifiNumber: 1, linkDownMbps: 72, linkUpMbps: 72 },
  { mac: mac(3), name: 'Made Up Console', ip: '192.168.50.13', conn: 'Wired', online: true },
  { mac: mac(4), name: 'Made Up Gone', ip: '192.168.50.14', conn: '5 GHz', rssi: -60, online: false },
];
const dir = () => mkdtempSync(join(tmpdir(), 'last-look-'));
const gatewayDown = (mon, ts) => mon.onGateway({ ports: [], wifiClients: [{ mac: '02:00:00:00:0b:01', ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, ts);

/** A run that made one good read at T0, then stopped; a second run starts `later` ms after. */
function restarted(later = 10 * MIN, list = LIST) {
  const folder = dir(); const file = join(folder, 'history.db');
  const s1 = new Store(file); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 });
  m1.onRouterClients(list, T0, 'web'); m1.sample(T0 + 10e3); s1.close();
  const s2 = new Store(file); let t = T0 + later;
  const m2 = new Monitor({ config: cfg(), store: s2, now: () => t });
  m2.at = (x) => { t = x; };
  m2.cleanup = () => { s2.close(); rmSync(folder, { recursive: true, force: true }); };
  return m2;
}
const ups = (snap) => snap.devices.filter((d) => d.floor === 'up' || d.stale);

test('a good read, a restart, and the snapshot holds the remembered devices with the time of the look', (t) => {
  const m = restarted(); t.after(m.cleanup);
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.equal(snap.router.lastLook, T0); assert.equal(snap.router.listing, false);
  const st = snap.devices.filter((d) => d.stale);
  assert.deepEqual(st.map((d) => d.name).sort(), ['Made Up Console', 'Made Up Phone', 'Made Up TV']); // the one the router listed as offline is not kept
  for (const d of st) { assert.equal(d.online, false); assert.equal(d.lastLook, T0); assert.equal(d.via, 'router'); assert.equal(d.floor, 'up'); assert.equal(d.ip, null); assert.equal(d.isNew, false); }
  const tv = st.find((d) => d.id === id(1));
  assert.equal(tv.conn, '5 GHz'); assert.equal(tv.rssi, -52); assert.equal(tv.signal, 'strong'); assert.equal(tv.kind, 'tv');
  assert.equal(tv.wifiNumber, 2); assert.equal(tv.linkDownMbps, 866); assert.equal(tv.linkUpMbps, 700);
  assert.equal(st.find((d) => d.id === id(3)).conn, 'Wired');
  assert.equal(snap.devices.filter((d) => d.id === id(1)).length, 1); // the copy the history table brought back is replaced, not doubled
});

test('what is saved is small and holds no address of the router\'s devices', (t) => {
  const m = restarted(); t.after(m.cleanup);
  const raw = JSON.stringify(m.store.get('lastLook'));
  assert.doesNotMatch(raw, /192\.168/); assert.doesNotMatch(raw, /"ip"/);
  assert.deepEqual(Object.keys(m.store.get('lastLook')).sort(), ['at', 'devices', 'listed', 'names', 'way']);
  assert.deepEqual(m.store.get('lastLook').names, [{ id: id(4), name: 'Made Up Gone' }]); // the one listed as not connected: id and name only
  assert.deepEqual(Object.keys(m.store.get('lastLook').devices[0]).sort(), ['conn', 'id', 'kind', 'linkDownMbps', 'linkUpMbps', 'name', 'rssi', 'wifiNumber']);
  assert.equal(m.store.get('lastLook').devices.length, 3);
});

test('the look is rewritten no more than once a minute, and the newest one is written when the minute is up', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(LIST.slice(0, 1), T0, 'web');
  assert.equal(store.get('lastLook').devices.length, 1);
  m.onRouterClients(LIST.slice(0, 2), T0 + 20e3, 'web'); m.sample(T0 + 30e3);
  assert.equal(store.get('lastLook').at, T0); assert.equal(store.get('lastLook').devices.length, 1); // too soon
  m.sample(T0 + 61e3);
  assert.equal(store.get('lastLook').at, T0 + 20e3); assert.equal(store.get('lastLook').devices.length, 2);
  const writes = []; const set = store.set.bind(store); store.set = (k, v) => { if (k === 'lastLook') writes.push(k); set(k, v); };
  m.sample(T0 + 70e3); m.sample(T0 + 80e3); assert.equal(writes.length, 0); // nothing new, nothing written
});

test('each read replaces the last look, and a read that lists nobody is a look at nobody', () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients(LIST, T0, 'web'); m.onRouterClients([], T0 + 2 * MIN, 'web');
  assert.equal(m.store.get('lastLook').devices.length, 0); assert.equal(m.store.get('lastLook').at, T0 + 2 * MIN);
});

test('before any look the snapshot says so and carries nothing remembered', () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  const snap = m.snapshot(T0);
  assert.equal(snap.router.lastLook, null); assert.equal(snap.router.listing, false); assert.equal(snap.devices.filter((d) => d.stale).length, 0);
});

test('when a reader that lists devices is ok again, the picture is as it was before: no remembered devices', (t) => {
  const m = restarted(); t.after(m.cleanup);
  m.at(T0 + 11 * MIN); m.onRouterClients(LIST, T0 + 11 * MIN, 'web');
  const snap = m.snapshot(T0 + 11 * MIN);
  assert.equal(snap.router.listing, true); assert.equal(snap.devices.filter((d) => d.stale).length, 0);
  assert.equal(snap.devices.filter((d) => d.online && d.via === 'router').length, 3);
  assert.equal(snap.brief.headline, 'Everything looks normal. 3 devices online.');
});

test('a reader that stops mid-run gives the same remembered picture, and the live log or a saved log does not count as a reader', () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients(LIST, T0, 'web');
  assert.equal(m.snapshot(T0).router.listing, true);
  m.way('web', 'error', 'Nothing new'); m.way('syslog', 'ok', '3 events'); m.way('log', 'ok', '3 events read');
  m.sample(T0 + 10 * MIN);
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.equal(snap.router.listing, false);
  assert.equal(snap.devices.filter((d) => d.stale).length, 3); assert.equal(snap.devices.length, 3); // no doubles
  assert.equal(snap.devices.filter((d) => d.id === id(1)).length, 1);
});

test('a remembered device that is seen online some other way is shown as online, not remembered', (t) => {
  const m = restarted(); t.after(m.cleanup);
  m.touch(mac(1), T0 + 10 * MIN, { via: 'gateway', conn: '5 GHz' });
  const snap = m.snapshot(T0 + 10 * MIN);
  const tv = snap.devices.filter((d) => d.id === id(1)); assert.equal(tv.length, 1); assert.equal(tv[0].online, true); assert.equal(tv[0].stale, undefined);
});

test('a name a person gave, and an icon, still apply to a remembered device; the router name is the fallback', (t) => {
  const m = restarted(); t.after(m.cleanup);
  m.rename(id(1), 'Den screen'); m.setKind(id(2), 'tablet');
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.equal(snap.devices.find((d) => d.id === id(1)).name, 'Den screen'); assert.equal(snap.devices.find((d) => d.id === id(2)).kind, 'tablet');
  m.rename(id(1), ''); assert.equal(m.snapshot(T0 + 10 * MIN).devices.find((d) => d.id === id(1)).name, 'Made Up TV');
});

test('remembered devices raise no alert and are not counted as news', (t) => {
  const m = restarted(); t.after(m.cleanup);
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.equal(snap.alerts.filter((a) => a.kind === 'new-device' && snap.devices.some((d) => d.stale && d.id === a.device)).length, 0);
});

test('a saved history from main opens, and one written here opens in main\'s code', (t) => {
  const m = restarted(); t.after(m.cleanup);
  // Same tables as before; the look is one more row in the key-value table, which nothing older reads.
  const rows = m.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(rows, ['devices', 'events', 'kv', 'names', 'samples', 'usage']);
  assert.ok(m.store.get('lastLook'));
  // A history with no look in it (as main writes it) opens and shows no remembered devices.
  const folder = dir(); const opened = [];
  t.after(() => { for (const h of opened) { try { h.close(); } catch { /* already closed */ } } rmSync(folder, { recursive: true, force: true }); }); // every file closed before the folder goes
  const old = new DatabaseSync(join(folder, 'old.db')); opened.push(old);
  old.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE TABLE devices (mac TEXT PRIMARY KEY, first_seen INTEGER, last_seen INTEGER, info TEXT); INSERT INTO devices VALUES ('" + mac(1) + "', 1, 2, '{\"hostname\":null,\"routerName\":\"Made Up TV\",\"baseline\":true}')");
  old.close();
  const s = new Store(join(folder, 'old.db')); opened.push(s); const m2 = new Monitor({ config: cfg(), store: s, now: () => T0 });
  const snap = m2.snapshot(T0); assert.equal(snap.devices.length, 1); assert.equal(snap.devices[0].stale, undefined); assert.equal(snap.router.lastLook, null); s.close();
});

test('a damaged look in the history is ignored, and bad devices in it are dropped', () => {
  for (const bad of [null, 'x', 5, [], { at: 'x', devices: [] }, { at: T0, devices: 'x' }, { at: T0, devices: [null, 4, { id: 'nope', name: 'x' }, { id: id(9), name: '' }] }]) {
    const store = new Store(); if (bad !== null) store.set('lastLook', bad);
    const snap = new Monitor({ config: cfg(), store, now: () => T0 }).snapshot(T0);
    assert.equal(snap.devices.filter((d) => d.stale).length, 0, JSON.stringify(bad));
  }
  const store = new Store();
  store.set('lastLook', { at: T0, devices: [{ id: id(1), name: 'Okay', kind: 'weird', conn: 'x'.repeat(99), rssi: 'loud', linkDownMbps: -4, wifiNumber: 99 }] });
  const d = new Monitor({ config: cfg(), store, now: () => T0 }).snapshot(T0).devices.find((x) => x.stale);
  assert.equal(d.name, 'Okay'); assert.equal(d.kind, 'unknown'); assert.equal(d.conn, 'Wi-Fi'); assert.equal(d.rssi, null); assert.equal(d.linkDownMbps, null); assert.equal(d.wifiNumber, null);
});

const startWith = (row) => { const store = new Store(); if (typeof row === 'string') store.db.prepare("INSERT INTO kv (k, v) VALUES ('lastLook', ?)").run(row); else store.set('lastLook', row); return new Monitor({ config: cfg(), store, now: () => T0 }); };
const okDev = { id: id(1), name: 'Okay', kind: 'tv', conn: '5 GHz', rssi: -50 };

test('a damaged saved look of any kind does not stop start-up and shows no look', () => {
  const rows = [
    'this is not json{', '"just text"', '12', 'null', '[1,2]',
    { at: T0, devices: [{ id: id(1), name: { toString: 1 } }] }, { at: T0, devices: [{ id: id(1), name: 5 }] }, { at: T0, devices: [{ id: id(1), name: ['a'] }] },
    { at: T0, devices: [{ id: id(1), name: 'x', conn: { toString: 1 } }] }, { at: T0, devices: [{ id: { toString: 1 }, name: 'x' }] },
    { at: T0, devices: [{ id: id(1), name: 'x', rssi: '-5', linkDownMbps: '9', wifiNumber: '1', kind: {} }] },
  ];
  for (const row of rows) {
    const m = startWith(row); const snap = m.snapshot(T0);
    // a row that parses but holds one bad device may still show the good fields; what matters is it starts and nothing wrong is shown
    for (const d of snap.devices.filter((x) => x.stale)) { assert.equal(typeof d.name, 'string'); assert.equal(d.rssi, null); assert.equal(d.linkDownMbps, null); assert.equal(d.wifiNumber, null); assert.equal(d.kind, 'unknown'); }
  }
  for (const row of ['this is not json{', '"just text"', '12', 'null', '[1,2]', { at: T0, devices: [{ id: id(1), name: { toString: 1 } }] }, { at: T0, devices: [{ id: id(1), name: 5 }] }, { at: T0, devices: [{ id: id(1), name: 'x', conn: { toString: 1 } }] }]) {
    const snap = startWith(row).snapshot(T0);
    assert.equal(snap.devices.filter((x) => x.stale).length, row && row.devices && typeof row.devices[0].name === 'string' ? 1 : 0, JSON.stringify(row));
  }
  assert.equal(startWith({ at: T0, devices: [{ id: id(1), name: 'x', conn: { toString: 1 } }] }).snapshot(T0).devices.find((d) => d.stale).conn, 'Wi-Fi');
});

test('a connection word the monitor does not write becomes Wi-Fi, and a repeated id keeps the first', () => {
  const snap = startWith({ at: T0, devices: [{ ...okDev, conn: 'Ethernet' }, { ...okDev, name: 'Second', conn: 'Wired' }, { ...okDev, id: id(2), name: 'Other', conn: 'Wired' }] }).snapshot(T0);
  const st = snap.devices.filter((d) => d.stale);
  assert.equal(st.length, 2); assert.equal(st.find((d) => d.id === id(1)).name, 'Okay'); assert.equal(st.find((d) => d.id === id(1)).conn, 'Wi-Fi'); assert.equal(st.find((d) => d.id === id(2)).conn, 'Wired');
});

test('a look time must be after zero and at most five minutes ahead; otherwise there is no look, and nothing throws', async () => {
  for (const at of [9e15, 1e300, 0, -5, NaN, '2026', null, T0 + 6 * MIN]) {
    const m = startWith({ at, devices: [okDev] }); const snap = m.snapshot(T0);
    assert.equal(snap.router.lastLook, null, String(at)); assert.equal(snap.devices.filter((d) => d.stale).length, 0, String(at));
    assert.doesNotMatch([snap.brief.headline, ...snap.brief.lines].join(' '), /Invalid/);
    for (const [name, input] of [['list_devices', {}], ['get_device', { device: 'Okay' }], ['get_overview', {}]]) await runTool(name, input, { snapshot: () => snap });
  }
  const near = startWith({ at: T0 + 4 * MIN, devices: [okDev] }).snapshot(T0);
  assert.equal(near.router.lastLook, T0 + 4 * MIN); assert.equal(near.devices.filter((d) => d.stale).length, 1);
  const out = JSON.parse(await runTool('list_devices', {}, { snapshot: () => near }));
  assert.match(out[0].remembered_from_last_full_look, /^\d{4}-\d\d-\d\dT/);
  const bad = JSON.parse(JSON.stringify(near)); bad.devices.find((d) => d.stale).lastLook = 9e15; // even a snapshot with a bad time does not break the helper's tools
  await runTool('list_devices', {}, { snapshot: () => bad }); await runTool('get_device', { device: 'Okay' }, { snapshot: () => bad });
});

test('for the minutes after a reader stops, devices on the router still count as online, and the words say only what is true', (t) => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients(LIST, T0, 'web'); gatewayDown(m, T0 + 60e3);
  m.way('web', 'error', 'Nothing new'); m.sample(T0 + 60e3);
  const snap = m.snapshot(T0 + 60e3);
  assert.equal(snap.router.listing, false); assert.equal(snap.devices.filter((d) => d.online && d.floor === 'up').length, 3); assert.equal(snap.devices.filter((d) => d.stale).length, 0);
  const who = answer('who is online?', snap).text;
  assert.match(who, /^4 devices online\./); assert.doesNotMatch(who, /not counted/); assert.match(who, /On the router \(3\)/);
  assert.match(who, new RegExp('The router is not being read right now; devices on the router were last read at ' + clock(T0).replace(/\s/g, '\\s')));
  assert.equal(snap.brief.headline, 'Everything looks normal. 4 devices online.'); // the router side is counted here, so the headline does not say on the gateway
  assert.equal(snap.brief.lines[0], 'Devices on the router were last read at ' + clock(T0) + '.');
  // a few minutes on, they stop counting and the sentence changes with them
  m.sample(T0 + 10 * MIN); gatewayDown(m, T0 + 10 * MIN);
  const later = m.snapshot(T0 + 10 * MIN);
  assert.match(answer('who is online', later).text, /were last read at .*, so they are not counted/); assert.equal(later.brief.headline, 'Everything looks normal. 1 device online on the gateway.');
});

test('the Devices tile in that window does not call counted devices on the router remembered or offline', async () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients(LIST, T0, 'web'); gatewayDown(m, T0 + 60e3); m.way('web', 'error', 'Nothing new'); m.sample(T0 + 60e3);
  const text = sentence(await pageOf(m, T0 + 60e3, '#now', { style: 'plain' }));
  assert.match(text, /Devices online 4 0 offline(?! ·)/);
});

test('a router that listed more than the look keeps says both numbers', async (t) => {
  const many = Array.from({ length: 500 }, (_, i) => ({ mac: '02:00:00:00:' + String(i >> 8).padStart(2, '0') + ':' + (i & 255).toString(16).padStart(2, '0'), name: 'Made Up ' + i, conn: '5 GHz', online: true }));
  const folder = dir();
  const s1 = new Store(join(folder, 'h.db')); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 }); m1.onRouterClients(many, T0, 'web'); s1.close();
  const s2 = new Store(join(folder, 'h.db'));
  t.after(() => { s2.close(); rmSync(folder, { recursive: true, force: true }); }); // the file is closed before its folder goes: Windows will not remove an open one
  const m2 = new Monitor({ config: cfg(), store: s2, now: () => T0 + 10 * MIN });
  const snap = m2.snapshot(T0 + 10 * MIN);
  assert.equal(snap.router.lastLookDevices, 500); assert.equal(snap.router.lastLookShown, 200); assert.equal(snap.devices.filter((d) => d.stale).length, 200);
  for (const style of ['plain', 'house']) assert.match(sentence(await pageOf(m2, T0 + 10 * MIN, '#now', { style })), /Last full look [^:]*:[^:]*: 500 devices, 200 shown\./, style);
  assert.match(sentence(await pageOf(m2, T0 + 10 * MIN, '#network/router', { style: 'plain' })), /Last full look [^:]*:[^:]*: 500 devices, 200 shown/);
  assert.match(answer('tell me about the router', snap).text, /it had 500 devices on it/);
  const small = restarted(); t.after(small.cleanup);
  assert.equal(small.snapshot(T0 + 10 * MIN).router.lastLookDevices, 3); assert.equal(small.snapshot(T0 + 10 * MIN).router.lastLookShown, 3);
  assert.match(sentence(await pageOf(small, T0 + 10 * MIN, '#now', { style: 'plain' })), /: 3 devices\./);
});

test('the plain house card says how many remembered devices it does not show', async (t) => {
  const twenty = Array.from({ length: 20 }, (_, i) => ({ mac: mac(0) .slice(0, 15) + (10 + i), name: 'Made Up ' + i, conn: '5 GHz', online: true }));
  const m = restarted(10 * MIN, twenty); t.after(m.cleanup);
  assert.match(sentence(await pageOf(m, T0 + 10 * MIN, '#now', { style: 'plain' })), /\+8 more/);
  const twelve = restarted(10 * MIN, twenty.slice(0, 12)); t.after(twelve.cleanup);
  assert.doesNotMatch(sentence(await pageOf(twelve, T0 + 10 * MIN, '#now', { style: 'plain' })), /\+\d+ more/);
});

test('as the plain Now screen first opens, the remembered devices wait behind one chip that says how many, and the router line is short', async (t) => {
  const m = restarted(); t.after(m.cleanup);
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0 + 10 * MIN)));
  const page = await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, open: [], answers: { 'api/snapshot': snap, 'api/session': HERE } });
  const shut = page.html();
  assert.match(shut, /data-tbl="gone" aria-expanded="false">3 from the last look<\/button>/);
  assert.match(sentence(shut), /Not being read right now\. /); assert.doesNotMatch(sentence(shut), /Last full look/);
  assert.equal(shut.split('class="dchip stale" data-dev=').length - 1, 0, 'none of them is drawn yet');
  assert.match(shut, /data-tbl="brief" aria-expanded="false">More</); assert.doesNotMatch(shut, /See what happened/);
  await page.click({ tbl: 'gone' }); await page.click({ tbl: 'brief' });
  const open = page.html();
  assert.equal(open.split('class="dchip stale" data-dev=').length - 1, 3); assert.match(sentence(open), /Last full look .*: 3 devices\./);
  assert.match(open, /See what happened/); assert.match(open, /aria-expanded="true">Less</);
});

test('no more than 200 devices are kept in a look', () => {
  const many = Array.from({ length: 260 }, (_, i) => ({ mac: '02:00:00:00:' + String(i >> 8).padStart(2, '0') + ':' + (i & 255).toString(16).padStart(2, '0'), name: 'Made Up ' + i, conn: '5 GHz', online: true }));
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients(many, T0, 'web');
  assert.equal(m.store.get('lastLook').devices.length, 200);
});

// ---- words ----

test('the brief: never read, remembered, and a reader ok again', (t) => {
  const never = new Monitor({ config: cfg(), store: new Store(), now: () => T0 }); gatewayDown(never, T0);
  assert.equal(never.snapshot(T0).brief.headline, 'Everything looks normal. 1 device online.'); // nothing was ever read on the router, so nothing changes
  const m = restarted(); t.after(m.cleanup); gatewayDown(m, T0 + 10 * MIN);
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.equal(snap.brief.headline, 'Everything looks normal. 1 device online on the gateway.');
  assert.equal(snap.brief.lines[0], 'Devices on the router were last read at ' + clock(T0) + '.'); // first of the lines, so the headline stays short
  assert.doesNotMatch([snap.brief.headline, ...snap.brief.lines].join(' '), /offline/);
  m.at(T0 + 11 * MIN); m.onRouterClients(LIST, T0 + 11 * MIN, 'web');
  assert.equal(m.snapshot(T0 + 11 * MIN).brief.headline, 'Everything looks normal. 4 devices online.');
});

test('with a thing needing a look, the headline is unchanged and a line says what the router side is', (t) => {
  const m = restarted(); t.after(m.cleanup);
  const snap = m.snapshot(T0 + 10 * MIN);
  const b = makeBrief({ ...snap, alerts: [{ id: 'x', severity: 'warn', title: 'Something odd', acked: false }] });
  assert.match(b.headline, /^One thing needs a look/);
  assert.equal(b.lines[0], 'Devices on the router were last read at ' + clock(T0) + '.');
});

// ---- the page ----

async function pageOf(mon, now, hash, prefs) {
  const snap = JSON.parse(JSON.stringify(mon.snapshot(now)));
  return (await loadPage(PAGE, { hash, prefs, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
}
const sentence = (text) => stripTags(text, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('the house picture says what it knows about the router in each state, in both looks', async (t) => {
  const m = restarted(); t.after(m.cleanup); gatewayDown(m, T0 + 10 * MIN);
  for (const style of ['plain', 'house']) {
    const html = await pageOf(m, T0 + 10 * MIN, '#now', { style });
    assert.match(sentence(html), new RegExp('Not being read right now\\. Last full look ' + clock(T0).replace(/\s/g, '\\s') + ': 3 devices\\.'), style);
    assert.doesNotMatch(html, /0 devices on it/, style);
    assert.doesNotMatch(html, /3 devices on it/, style);
    assert.match(sentence(html), /Made Up TV/); // the remembered devices are shown
    assert.match(html, /as of /); // in the tile's title and aria text
    assert.doesNotMatch(sentence(html), /Made Up \w+ as of /, style); // not written under each tile
    assert.doesNotMatch(html.match(/class="[^"]*\bstale\b[^"]*"[^>]*>[\s\S]{0,400}/g).join(''), />offline</); // not worded as offline
  }
  const never = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  for (const style of ['plain', 'house']) {
    const html = sentence(await pageOf(never, T0, '#now', { style }));
    assert.match(html, /Not being read right now\. Never read yet\./, style); assert.doesNotMatch(html, /0 devices on it/, style);
  }
  m.at(T0 + 11 * MIN); m.onRouterClients(LIST, T0 + 11 * MIN, 'web');
  const ok = sentence(await pageOf(m, T0 + 11 * MIN, '#now', { style: 'plain' }));
  assert.match(ok, /3 devices on it/); assert.doesNotMatch(ok, /Not being read right now/); assert.doesNotMatch(ok, /as of /);
});

test('the Devices tile and the Devices view do not call remembered devices offline', async (t) => {
  const m = restarted(); t.after(m.cleanup); gatewayDown(m, T0 + 10 * MIN);
  const now = sentence(await pageOf(m, T0 + 10 * MIN, '#now', { style: 'plain' }));
  assert.match(now, /Devices online 1 0 offline/); assert.match(now, new RegExp('3 on the router as of ' + clock(T0).replace(/\s/g, '\\s')));
  const view = await pageOf(m, T0 + 10 * MIN, '#devices', { style: 'plain' });
  const text = sentence(view);
  assert.match(sentence(await pageOf(m, T0 + 10 * MIN, '#devices', { style: 'house' })), /1 of 1 online, 3 not read now/);
  assert.match(text, /Made Up TV Last seen at the last full look/);
  assert.match(text, new RegExp('Last seen at the last full look, ' + clock(T0).replace(/\s/g, '\\s')));
  assert.doesNotMatch(text, /Offline, last seen/);
  assert.match(text, /Offline 0/); // the Offline filter counts only devices that are offline
});

test('the router page, the sheet and the source badge', async (t) => {
  const m = restarted(); t.after(m.cleanup);
  const text = sentence(await pageOf(m, T0 + 10 * MIN, '#network/router', { style: 'plain' }));
  assert.match(text, /Devices on it – Last full look /); assert.doesNotMatch(text, /Devices on it 0/);
});

test('a name from the router reaches the page escaped, in every place it is shown', async (t) => {
  const list = [{ mac: mac(1), name: '<img src=x onerror=alert(1)>', conn: '5 GHz', rssi: -50, online: true }];
  const m = restarted(10 * MIN, list); t.after(m.cleanup);
  for (const hash of ['#now', '#devices', '#network/router']) for (const style of ['plain', 'house']) {
    const html = await pageOf(m, T0 + 10 * MIN, hash, { style });
    assert.doesNotMatch(html, /<img src=x/, hash + style); assert.match(html, /&lt;img src=x/, hash + style);
  }
});

// ---- the badge ----

const source = (m, ts) => m.snapshot(ts).sources.find((s) => s.id === 'router');
test('the live log alone gives the router source the mode live-log, and its status stays off', () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  assert.equal(source(m, T0).mode, undefined);
  m.way('syslog', 'waiting', 'Listening on port 5514'); m.sample(T0);
  assert.equal(source(m, T0).status, 'off'); assert.equal(source(m, T0).mode, 'live-log'); assert.match(source(m, T0).note, /^Live log only: listening/);
  m.way('syslog', 'ok', '2 events'); m.sample(T0);
  assert.equal(source(m, T0).status, 'off'); assert.equal(source(m, T0).mode, 'live-log'); assert.match(source(m, T0).note, /^Live log only: events as they happen/);
  m.onRouterClients(LIST, T0, 'web');
  assert.equal(source(m, T0).status, 'ok'); assert.equal(source(m, T0).mode, undefined);
  const closed = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  closed.way('syslog', 'waiting', 'Closed for want of an address', true);
  assert.equal(source(closed, T0).mode, undefined);
});

test('the page labels a live-log-only source "Live log", quietly like "Waiting", and counts no live source for it', async () => {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.way('syslog', 'waiting', 'Listening on port 5514'); m.sample(T0);
  const html = await pageOf(m, T0, '#network/router', { style: 'plain' });
  assert.match(html, /<span class="tag st waiting">Live log<\/span>/); assert.doesNotMatch(html, /Not set up/);
  assert.doesNotMatch(sentence(html), /1 of \d+ sources? live/);
  const other = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  assert.match(await pageOf(other, T0, '#network/router', { style: 'plain' }), /<span class="tag st off">Not set up<\/span>/);
});

// ---- what the live log has heard since the look ----

const heard = (n, kind, ts, extra = {}) => ({ ts, kind, severity: 'info', mac: mac(n), title: 'Made-up ' + kind + ' ' + n, ...extra });
test('a join or leave heard in the live log after the look shows on the remembered device, as not checked, and changes nothing else', async (t) => {
  const m = restarted(); t.after(m.cleanup); gatewayDown(m, T0 + 10 * MIN);
  const before = JSON.parse(JSON.stringify(m.snapshot(T0 + 10 * MIN)));
  m.addEvents([heard(1, 'wifi-join', T0 + 5 * MIN, { band: '5 GHz' }), heard(1, 'wifi-leave', T0 + 2 * MIN), heard(2, 'wifi-leave', T0 + 6 * MIN), heard(3, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' })], 'syslog');
  const snap = m.snapshot(T0 + 10 * MIN);
  const by = (n) => snap.devices.find((d) => d.id === id(n));
  assert.deepEqual(by(1).heard, { kind: 'join', ts: T0 + 5 * MIN, band: '5 GHz' }); // the newest of its two
  assert.deepEqual(by(2).heard, { kind: 'leave', ts: T0 + 6 * MIN, band: null });
  assert.equal(by(3).heard, undefined); // older than the look
  // nothing else moved: online state, band, counts, alerts, headline
  const strip = (s) => ({ devices: s.devices.map(({ heard: h, ...d }) => d), brief: s.brief, alerts: s.alerts.filter((a) => a.kind !== 'login-fail').map((a) => a.id) });
  const b2 = strip(before); const a2 = strip(snap);
  assert.deepEqual(a2.devices, b2.devices); assert.deepEqual(a2.brief, b2.brief); assert.deepEqual(a2.alerts, b2.alerts);
  assert.equal(by(1).conn, '5 GHz'); assert.equal(by(2).online, false);
  // the page words it with the label
  const text = sentence(await pageOf(m, T0 + 10 * MIN, '#devices', { style: 'plain' }));
  assert.match(text, new RegExp('heard joining 5 GHz at ' + clock(T0 + 5 * MIN).replace(/\s/g, '\\s') + ' \\(live log, not checked\\)'));
  assert.match(text, new RegExp('heard leaving at ' + clock(T0 + 6 * MIN).replace(/\s/g, '\\s') + ' \\(live log, not checked\\)'));
  const home = sentence(await pageOf(m, T0 + 10 * MIN, '#now', { style: 'plain' }));
  assert.match(home, new RegExp('Made Up TV joined ' + clock(T0 + 5 * MIN).replace(/\s/g, '\\s') + ' log'));
  assert.match(home, new RegExp('Made Up Phone left ' + clock(T0 + 6 * MIN).replace(/\s/g, '\\s') + ' log'));
  assert.doesNotMatch(home, /heard joining/); // the long sentence is not under a narrow tile
  for (const style of ['plain', 'house']) {
    const html = await pageOf(m, T0 + 10 * MIN, '#now', { style });
    assert.match(html, /title="Made Up TV, as of [^"]*, heard joining 5 GHz at [^"]*\(live log, not checked\)"/, style); // on hover
  }
  assert.match(await pageOf(m, T0 + 10 * MIN, '#now', { style: 'house' }), /aria-label="Made Up TV, as of [^"]*, heard joining 5 GHz at [^"]*\(live log, not checked\)"/);
});

test('only live-log lines are used, a join for a device that is not remembered is shown only as heard, and a reader that is ok hides it all', (t) => {
  const m = restarted(); t.after(m.cleanup);
  m.addEvents([heard(1, 'wifi-join', T0 + 5 * MIN, { band: '5 GHz' })], 'log'); // an imported log is not the live log
  m.addEvents([heard(7, 'wifi-join', T0 + 5 * MIN, { band: '5 GHz' }), heard(2, 'dhcp', T0 + 6 * MIN), heard(2, 'wifi-fail', T0 + 6 * MIN)], 'syslog');
  const snap = m.snapshot(T0 + 10 * MIN);
  assert.deepEqual(snap.devices.filter((d) => d.heard).map((d) => d.id).sort(), [id(2), id(7)]); // an address hand-out counts as heard; the failed join and the imported log do not
  assert.equal(snap.devices.find((d) => d.id === id(1)).heard, undefined);
  assert.equal(snap.devices.find((d) => d.id === id(7)).heardOnly, true);
  m.addEvents([heard(1, 'wifi-join', T0 + 7 * MIN, { band: '6 GHz' })], 'syslog');
  m.onRouterClients(LIST, T0 + 11 * MIN, 'web');
  assert.equal(m.snapshot(T0 + 11 * MIN).devices.filter((d) => d.heard).length, 0);
});
