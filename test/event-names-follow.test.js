// an event's words use the name the device has on the page now. Made-up data only.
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
const mac = (n) => '02:00:00:00:00:' + n.toString(16).padStart(2, '0');
const id = (n) => 'm-' + mac(n).replace(/:/g, '');
const dhcp = (m, host) => parseLine(`<30>Dec 12 15:01:00 dnsmasq-dhcp[1]: DHCPACK(br0) 192.168.50.21 ${m}${host ? ' ' + host : ''}`, { now: new Date(2026, 11, 13), names: new Map(), bands: {} });

function rig(t) {
  const dir = mkdtempSync(join(tmpdir(), 'event-names-')); const file = join(dir, 'history.db'); const opened = [];
  const open = () => { const s = new Store(file); opened.push(s); return s; };
  let at = T0;
  const clock = () => at;
  const make = () => new Monitor({ config: cfg(), store: open(), now: clock });
  t.after(() => { for (const s of opened) { try { s.close(); } catch { /* already closed */ } } rmSync(dir, { recursive: true, force: true }); });
  return { make, open, set: (v) => { at = v; } };
}
const list = (n, name) => [{ mac: mac(n), name, ip: '192.168.50.21', conn: '5 GHz', rssi: -50, online: true }];
const saved = (m, n) => m.store.eventsForDevice(id(n), 0, 20, 20);

test('a hand-out heard under one name reads by the router\'s name later; saved title and id stay', (t) => {
  const r = rig(t); const m = r.make();
  const e = dhcp(mac(1), 'ChipMakerHost'); assert.equal(e.as, 'ChipMakerHost');
  m.addEvents([{ ...e, ts: T0 + MIN }], 'syslog');
  r.set(T0 + 5 * MIN);
  const before = m.snapshot(T0 + 5 * MIN).events[0];
  assert.match(before.title, /^ChipMakerHost was given/);
  m.onRouterClients(list(1, 'Made Up Phone'), T0 + 6 * MIN, 'web'); m.sample(T0 + 6 * MIN + 10e3);
  const after = m.snapshot(T0 + 7 * MIN).events.find((x) => x.id === before.id);
  assert.match(after.title, /^Made Up Phone was given the address 192\.168\.50\.21$/);
  assert.equal(after.id, before.id);
  const raw = saved(m, 1)[0]; assert.match(raw.title, /^ChipMakerHost was given/); assert.equal(raw.id, before.id);
  assert.match(m.view(raw).title, /^Made Up Phone was given/);
  assert.equal(m.view(raw).id, raw.id);
});

test('a rename shows at once, and clearing it goes back to the page\'s name', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(1, 'Made Up Phone'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ...dhcp(mac(1), 'OldHost'), ts: T0 + MIN }], 'syslog');
  const title = () => m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'dhcp').title;
  assert.match(title(), /^Made Up Phone was given/);
  m.rename(id(1), 'Own Name'); assert.match(title(), /^Own Name was given/);
  m.rename(id(1), ''); assert.match(title(), /^Made Up Phone was given/);
});

test('"joined for the first time" follows the same rule', (t) => {
  const r = rig(t); const m = r.make();
  r.set(T0 + 60 * MIN);
  m.onRouterClients(list(2, 'First Name'), T0 + 60 * MIN, 'web');
  const ev = () => m.snapshot(T0 + 61 * MIN).events.find((x) => x.kind === 'new-device');
  assert.equal(ev().title, 'First Name joined for the first time');
  m.rename(id(2), 'Later Name'); assert.equal(ev().title, 'Later Name joined for the first time');
  assert.equal(saved(m, 2)[0].title, 'First Name joined for the first time');
  m.rename(id(2), ''); assert.equal(ev().title, 'First Name joined for the first time');
});

test('neutral words still get a name when one is known at the time, as before; no "as" is kept', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(3, 'Made Up TV'), T0, 'web'); m.sample(T0 + 10e3);
  const e = dhcp(mac(3), null); assert.equal(e.as, undefined); assert.match(e.title, /^a device \(/);
  m.addEvents([{ ...e, ts: T0 + MIN }], 'syslog');
  const got = m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'dhcp');
  assert.match(got.title, /^Made Up TV was given/); assert.equal(got.as, undefined);
});

test('a name only the live log gave never reaches a believed event, before or after a restart', (t) => {
  const r = rig(t); const m = r.make();
  m.addEvents([{ ...dhcp(mac(4), 'HeardName'), ts: T0 + MIN }], 'syslog');
  const base = { kind: 'wifi-join', severity: 'info', mac: mac(4), as: 'Old Name', title: 'Old Name joined 5 GHz Wi-Fi' };
  m.addEvents([{ ...base, ts: T0 + 2 * MIN }], 'log');
  m.addEvents([{ ...base, ts: T0 + 3 * MIN, title: 'Old Name joined 5 GHz Wi-Fi, strong signal' }], 'syslog');
  m.saveHeard(T0 + 4 * MIN, true); m.store.close();
  const check = (mm) => {
    const evs = mm.snapshot(T0 + 5 * MIN).events.filter((x) => x.kind === 'wifi-join');
    assert.equal(evs.length, 2);
    for (const x of evs) assert.equal(x.title.startsWith(x.unverified ? 'HeardName joined' : 'Old Name joined'), true, x.title);
  };
  r.set(T0 + 5 * MIN);
  const m1 = r.make(); check(m1);
  r.set(T0 + 10 * MIN);
  const m2 = r.make(); assert.ok(m2.heard.size > 0);
  check(m2);
});

test('another kind of event saved without "as" reads unchanged', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(5, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(5), title: 'a device (' + mac(5) + ') joined 5 GHz Wi-Fi' }], 'log');
  m.addEvents([{ ts: T0 + 2 * MIN, kind: 'wifi-join', severity: 'info', mac: mac(5), title: 'Saved Name joined 5 GHz Wi-Fi' }], 'log');
  const got = m.snapshot(T0 + 5 * MIN).events.filter((x) => x.kind === 'wifi-join').map((x) => x.title);
  assert.ok(got.includes('Saved Name joined 5 GHz Wi-Fi'));
});

test('events saved before "as" existed, in the two known shapes, read by the present name; saved words and id stay', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(8, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'new-device', severity: 'notice', mac: mac(8), title: 'Old Name joined for the first time' }], 'router');
  m.addEvents([{ ts: T0 + 2 * MIN, kind: 'dhcp', severity: 'info', mac: mac(8), title: 'OldHost was given the address 192.168.50.21' }], 'router');
  const shown = m.snapshot(T0 + 5 * MIN).events;
  const a = shown.find((x) => x.kind === 'new-device'); const b = shown.find((x) => x.kind === 'dhcp');
  assert.equal(a.title, 'Page Name joined for the first time');
  assert.equal(b.title, 'Page Name was given the address 192.168.50.21');
  const raw = saved(m, 8);
  assert.ok(raw.some((x) => x.title === 'Old Name joined for the first time' && x.id === a.id));
  assert.ok(raw.some((x) => x.title === 'OldHost was given the address 192.168.50.21' && x.id === b.id));
  assert.ok(raw.every((x) => x.as === undefined));
  m.rename(id(8), 'Own Name'); assert.match(m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'dhcp').title, /^Own Name was given/);
});

test('"A device with no name joined for the first time" reads by a real name once the device has one', (t) => {
  const r = rig(t); const m = r.make();
  const words = 'A device with no name joined for the first time';
  m.addEvents([{ ts: T0 + MIN, kind: 'new-device', severity: 'notice', mac: mac(9), title: words }], 'router');
  const shown = () => m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'new-device');
  const id0 = shown().id;
  assert.equal(shown().title, words); // no name yet: unchanged
  m.onRouterClients(list(9, 'Page Name'), T0 + 2 * MIN, 'web'); m.sample(T0 + 2 * MIN + 10e3);
  assert.equal(shown().title, 'Page Name joined for the first time');
  assert.equal(m.view(saved(m, 9)[0]).title, 'Page Name joined for the first time'); // the device's own events
  m.rename(id(9), 'Own Name'); assert.equal(shown().title, 'Own Name joined for the first time');
  m.rename(id(9), ''); assert.equal(shown().title, 'Page Name joined for the first time');
  assert.equal(saved(m, 9)[0].title, words); assert.equal(saved(m, 9)[0].id, id0); assert.equal(shown().id, id0);
  assert.equal(saved(m, 9)[0].as, undefined);
});

test('a name only the live log gave does not change a believed "A device with no name" event', (t) => {
  const r = rig(t); const m = r.make();
  const words = 'A device with no name joined for the first time';
  m.addEvents([{ ...dhcp(mac(16), 'HeardName'), ts: T0 + MIN }], 'syslog');
  m.addEvents([{ ts: T0 + 2 * MIN, kind: 'new-device', severity: 'notice', mac: mac(16), title: words }], 'router');
  assert.equal(m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'new-device').title, words);
});

test('a saved event without "as" gets a live-log-only name only when it is unverified', (t) => {
  const r = rig(t); const m = r.make();
  m.addEvents([{ ...dhcp(mac(10), 'HeardName'), ts: T0 + MIN }], 'syslog');
  const t0 = { kind: 'dhcp', severity: 'info', mac: mac(10), title: 'OldHost was given the address 192.168.50.22' };
  m.addEvents([{ ...t0, ts: T0 + 2 * MIN }], 'router');
  m.addEvents([{ ...t0, ts: T0 + 3 * MIN, title: 'OtherHost was given the address 192.168.50.22' }], 'syslog');
  const evs = m.snapshot(T0 + 5 * MIN).events;
  assert.equal(evs.find((x) => !x.unverified && x.title.includes('192.168.50.22')).title, 'OldHost was given the address 192.168.50.22');
  assert.equal(evs.find((x) => x.unverified && x.title.includes('192.168.50.22')).title, 'HeardName was given the address 192.168.50.22');
});

test('only the first place the old name stands is replaced', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(6, 'New'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(6), as: 'Old', title: 'Old joined, Older signal' }], 'log');
  assert.equal(m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'wifi-join').title, 'New joined, Older signal');
});

test('the present name is cleaned like any name shown (the owner\'s own rename)', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(7, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(7), as: 'Old', title: 'Old joined' }], 'log');
  m.rename(id(7), 'Own\u202eName\u0007');
  const title = m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'wifi-join').title;
  assert.doesNotMatch(title, /[\u202e\u0007]/); assert.match(title, /^Own.*Name joined$/);
});

test('the router\'s outside address in the present name is scrubbed', (t) => {
  const r = rig(t); const m = r.make(); m.hideAddress('203.0.113.5');
  m.onRouterClients(list(12, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(12), as: 'Old', title: 'Old joined' }], 'log');
  m.rename(id(12), 'Host 203.0.113.5');
  const title = m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'wifi-join').title;
  assert.doesNotMatch(title, /203\.0\.113\.5/); assert.match(title, /outside address/);
});

test('a saved title that only looks like a known shape, under another kind, reads unchanged', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(13, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(13), title: 'Old Name joined for the first time' }], 'log');
  m.addEvents([{ ts: T0 + 2 * MIN, kind: 'wifi-leave', severity: 'info', mac: mac(13), title: 'OldHost was given the address 192.168.50.21' }], 'log');
  const evs = m.snapshot(T0 + 5 * MIN).events;
  assert.equal(evs.find((x) => x.kind === 'wifi-join').title, 'Old Name joined for the first time');
  assert.equal(evs.find((x) => x.kind === 'wifi-leave').title, 'OldHost was given the address 192.168.50.21');
});

test('a saved hand-out with the neutral words and no "as" keeps them, even when the device is named later', (t) => {
  const r = rig(t); const m = r.make();
  const neutral = 'a device (' + mac(14) + ') was given the address 192.168.50.21';
  m.addEvents([{ ts: T0 + MIN, kind: 'dhcp', severity: 'info', mac: mac(14), title: neutral }], 'router');
  m.onRouterClients(list(14, 'Page Name'), T0 + 2 * MIN, 'web'); m.sample(T0 + 2 * MIN + 10e3);
  assert.equal(m.view(saved(m, 14)[0]).title, neutral);
});

test('the nudge event keeps its saved words, whatever the old name was', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(11, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  const line = `<30>Dec 12 15:01:00 roamast: [EXAMPLE] ${mac(11)} weak signal, disconnect`;
  for (const [i, old] of ['router', 'e', 'The'].entries()) {
    const e = parseLine(line, { now: new Date(2026, 11, 13), names: new Map([[mac(11), old]]), bands: {} });
    assert.match(e.title, /^The router nudged /);
    m.addEvents([{ ...e, ts: T0 + (i + 1) * MIN, title: e.title + ' ' + i }], 'log');
  }
  m.rename(id(11), 'Den Lamp');
  const got = m.snapshot(T0 + 5 * MIN).events.filter((x) => x.kind === 'wifi-steer');
  assert.equal(got.length, 3);
  const raw = saved(m, 11);
  for (const x of got) assert.equal(x.title, raw.find((y) => y.id === x.id).title);
  for (const x of got) assert.doesNotMatch(x.title, /Den Lamp/);
});

test('an event whose "as" is not at the start of its title reads unchanged', (t) => {
  const r = rig(t); const m = r.make();
  m.onRouterClients(list(15, 'Page Name'), T0, 'web'); m.sample(T0 + 10e3);
  m.addEvents([{ ts: T0 + MIN, kind: 'wifi-join', severity: 'info', mac: mac(15), as: 'Old', title: 'Hello Old joined' }], 'log');
  assert.equal(saved(m, 15)[0].as, undefined);
  assert.equal(m.snapshot(T0 + 5 * MIN).events.find((x) => x.kind === 'wifi-join').title, 'Hello Old joined');
  const raw = { id: 'x', kind: 'wifi-join', device: id(15), as: 'Old', title: 'Hello Old joined', ts: T0 };
  assert.equal(m.view(raw), raw);
});
