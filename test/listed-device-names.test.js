// the name of a device the router listed as known but not connected still words its events. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { parseLine } from '../src/sources/router-log.js';

const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0);
const MIN = 60e3;
const mac = (n) => '02:00:00:00:' + String(Math.floor(n / 256)).padStart(2, '0') + ':' + (n % 256).toString(16).padStart(2, '0');
const id = (n) => 'm-' + mac(n).replace(/:/g, '');
const BANDS = { eth6: '5 GHz', eth7: '2.4 GHz' };
const LIST = [
  { mac: mac(1), name: 'Made Up Phone', ip: '192.0.2.21', conn: '2.4 GHz', rssi: -70, online: true },
  { mac: mac(2), name: 'Made Up TV', ip: '192.0.2.22', conn: '5 GHz', rssi: -52, online: true },
  { mac: mac(3), name: 'Made Up Away', ip: '192.0.2.23', conn: '5 GHz', online: false },
];
const line = (kind, m) => (kind === 'leave'
  ? `<13>Dec 12 14:02:11 wlceventd: wlceventd_proc_event(685): eth7: Deauth_ind ${m}, status: 0, reason: Inactivity (4), rssi:0`
  : `<13>Dec 12 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc ${m}, status: Successful (0), rssi:-52`);
const bare = (kind, m) => { const e = parseLine(line(kind, m), { now: new Date(2026, 11, 13), names: new Map(), bands: BANDS }); return { ...e, ts: T0 + MIN, title: e.title.split(/a device \([^)]*\)|Unnamed device/).join(`a device (${m})`) }; };
function run(list = LIST) {
  const dir = mkdtempSync(join(tmpdir(), 'listed-names-')); const file = join(dir, 'history.db'); const opened = [];
  const open = () => { const s = new Store(file); opened.push(s); return s; };
  const s1 = open(); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 });
  m1.onRouterClients(list, T0, 'web'); m1.sample(T0 + 10e3); s1.close();
  const reopen = (at = 20 * MIN) => new Monitor({ config: cfg(), store: open(), now: () => T0 + at });
  const clean = () => { for (const s of opened) { try { s.close(); } catch { /* already closed */ } } rmSync(dir, { recursive: true, force: true }); };
  return { m: reopen(10 * MIN), reopen, clean, file, open };
}

test('a device listed as not connected: its leave reads by its name, before and after a restart, and keeps its mark', (t) => {
  const { m, reopen, clean } = run(); t.after(clean);
  assert.equal(m.listing(), false);
  m.addEvents([bare('leave', mac(3))], 'syslog');
  const e = m.snapshot(T0 + 11 * MIN).events[0];
  assert.match(e.title, /^Made Up Away went quiet and was dropped \(2\.4 GHz Wi-Fi\)$/);
  assert.equal(e.device, id(3)); assert.equal(e.unverified, true);
  m.sample(T0 + 12 * MIN);
  const m3 = reopen();
  assert.ok(m3.snapshot(T0 + 20 * MIN).events.some((x) => /^Made Up Away went quiet/.test(x.title) && x.unverified === true));
});

test('a join heard for it reads by its name too, and the event id does not depend on the name', (t) => {
  const { m, clean } = run(); t.after(clean);
  const j = bare('join', mac(3)); assert.equal(j.kind, 'wifi-join');
  m.addEvents([j], 'syslog');
  const e = m.snapshot(T0 + 11 * MIN).events[0];
  assert.match(e.title, /^Made Up Away /); assert.equal(e.unverified, true);
  const other = run(LIST.slice(0, 2)); t.after(other.clean);
  other.m.addEvents([j], 'syslog');
  assert.equal(other.m.snapshot(T0 + 11 * MIN).events[0].id, e.id);
  assert.match(other.m.snapshot(T0 + 11 * MIN).events[0].title, /^a device \(/);
});

test('a person\'s own name wins, then a remembered connected device', (t) => {
  const { m, clean } = run(); t.after(clean);
  m.names.set(id(3), 'Own Name');
  assert.equal(m.nameForMac(mac(3)), 'Own Name');
  assert.equal(m.nameForMac(mac(1)), 'Made Up Phone');
  m.names.delete(id(3));
  assert.equal(m.nameForMac(mac(3)), 'Made Up Away');
  assert.equal(m.nameForMac(mac(9)), null);
});

test('such a device is not in the snapshot, not counted, and lastLookDevices is unchanged', (t) => {
  const { m, clean } = run(); t.after(clean);
  const snap = m.snapshot(T0 + 11 * MIN);
  assert.ok(!snap.devices.some((d) => d.id === id(3)));
  assert.equal(snap.router.lastLookDevices, 2); assert.equal(snap.router.lastLookShown, 2);
  assert.deepEqual(m.look.names, [{ id: id(3), name: 'Made Up Away' }]);
  const plain = run(LIST.slice(0, 2)); t.after(plain.clean);
  assert.equal(plain.m.snapshot(T0 + 11 * MIN).router.lastLookDevices, 2);
  assert.deepEqual(plain.m.snapshot(T0 + 11 * MIN).devices.map((d) => d.id).sort(), snap.devices.map((d) => d.id).sort());
});

test('400 not-connected devices keep 300 names, and only id and name are saved', (t) => {
  const many = Array.from({ length: 400 }, (_, i) => ({ mac: mac(100 + i), name: 'Made Up Away ' + i, ip: '192.0.2.99', conn: '5 GHz', online: false }));
  const { m, clean } = run([LIST[0], ...many]); t.after(clean);
  assert.equal(m.look.names.length, 300);
  assert.deepEqual(Object.keys(m.look.names[0]).sort(), ['id', 'name']);
  assert.equal(m.look.listed, 1); assert.equal(m.look.devices.length, 1);
  assert.equal(m.nameForMac(mac(100)), 'Made Up Away 0'); assert.equal(m.nameForMac(mac(400)), null);
});

test('damaged names entries are dropped without throwing, repeats keep the first, text is cleaned', (t) => {
  const { m, open, clean } = run(); t.after(clean);
  const s = open();
  const row = s.get('lastLook', null);
  const bad = [null, 5, 'x', [], {}, { id: 7, name: 'A' }, { id: 'm-zz', name: 'A' }, { id: id(5) }, { id: id(5), name: 7 }, { id: id(5), name: '   ' },
    { id: id(6), name: 'First \u0007Name' }, { id: id(6), name: 'Second' }, { id: id(7), name: 'Fine' }];
  s.set('lastLook', { ...row, names: bad });
  const m2 = new Monitor({ config: cfg(), store: s, now: () => T0 + 20 * MIN });
  assert.equal(m2.look.names.length, 2);
  assert.equal(m2.look.names.find((x) => x.id === id(6)).name, 'First Name');
  assert.equal(m2.nameForMac(mac(7)), 'Fine'); assert.equal(m2.nameForMac(mac(5)), null);
  for (const junk of ['text', 5, {}, null, [null]]) {
    s.set('lastLook', { ...row, names: junk });
    const m3 = new Monitor({ config: cfg(), store: s, now: () => T0 + 20 * MIN });
    assert.deepEqual(m3.look.names, []); assert.equal(m3.look.devices.length, 2);
  }
});

test('a row saved by main (no names) reads as before', (t) => {
  const { open, clean } = run(); t.after(clean);
  const s = open(); const { names, way, ...old } = s.get('lastLook', null); assert.ok(Array.isArray(names));
  s.set('lastLook', old);
  const m = new Monitor({ config: cfg(), store: s, now: () => T0 + 20 * MIN });
  assert.deepEqual(m.look.names, []); assert.equal(m.look.devices.length, 2); assert.equal(m.look.listed, 2);
  assert.equal(m.nameForMac(mac(3)), null);
  assert.deepEqual(Object.keys(s.get('lastLook', null)).sort(), ['at', 'devices', 'listed', 'names'].filter((k) => k !== 'names'));
});

const away = (n, extra) => ({ mac: mac(n), ip: '192.0.2.5', conn: '5 GHz', online: false, ...extra });

test('a not-connected device with only a hostname gets an entry, and its leave reads by that name, before and after a restart', (t) => {
  const { m, reopen, clean } = run([LIST[0], away(10, { hostname: 'made-up_laptop' })]); t.after(clean);
  assert.deepEqual(m.look.names, [{ id: id(10), name: 'made up laptop' }]);
  m.addEvents([bare('leave', mac(10))], 'syslog');
  assert.match(m.snapshot(T0 + 11 * MIN).events[0].title, /^made up laptop went quiet/);
  m.sample(T0 + 12 * MIN);
  assert.ok(reopen().snapshot(T0 + 20 * MIN).events.some((x) => /^made up laptop went quiet/.test(x.title) && x.unverified === true));
});

test('with both a nickname and a hostname the nickname is used; with neither there is no entry', (t) => {
  const { m, clean } = run([LIST[0], away(11, { name: 'Made Up Nick', hostname: 'made-up-host' }), away(12, {}), away(13, { hostname: '*' }), away(14, { name: '   ', hostname: ' ' })]); t.after(clean);
  assert.deepEqual(m.look.names, [{ id: id(11), name: 'Made Up Nick' }]);
});

test('a placeholder, an address or a hardware address is never kept as a name', (t) => {
  const { m, clean } = run([LIST[0], away(15, { name: 'Unnamed device' }), away(16, { hostname: '192.0.2.77' }), away(17, { name: mac(17) }), away(18, { hostname: '0200000000ff' })]); t.after(clean);
  assert.deepEqual(m.look.names, []);
});

test('a hostname of only control characters is dropped, and markup comes through as plain text with control characters removed', (t) => {
  const { m, clean } = run([LIST[0], away(19, { hostname: '\u0000\u0007\u200b\n' }), away(20, { hostname: '<b>Made\u0007Up</b>' })]); t.after(clean);
  assert.deepEqual(m.look.names, [{ id: id(20), name: '<b>Made Up</b>' }]);
});
