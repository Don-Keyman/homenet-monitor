// Activity reads right. Made-up data only (documentation addresses, hardware addresses starting 02:00:00).
// 1. a live-log event for a remembered device uses its name; 2. the monitor's own admin-page sign-in is called that;
// 3. this computer's own Wi-Fi adapter is not one of the house's devices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { parseLine } from '../src/sources/router-log.js';
import { RouterWebSource } from '../src/sources/router-http.js';

const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0);
const MIN = 60e3;
const mac = (n) => '02:00:00:00:00:0' + n;
const id = (n) => 'm-02000000000' + n;
const OWN = '192.0.2.9';
const BANDS = { eth6: '5 GHz', eth7: '2.4 GHz' };
const LIST = [
  { mac: mac(1), name: 'Made Up Phone', ip: '192.0.2.21', conn: '2.4 GHz', rssi: -70, online: true },
  { mac: mac(2), name: 'Made Up TV', ip: '192.0.2.22', conn: '5 GHz', rssi: -52, online: true },
];
const leaveLine = (m) => `<13>Dec 12 14:02:11 wlceventd: wlceventd_proc_event(685): eth7: Deauth_ind ${m}, status: 0, reason: Inactivity (4), rssi:0`;
const live = (line) => { const e = parseLine(line, { now: new Date(2026, 11, 13), names: new Map(), bands: BANDS }); return { ...e, ts: T0 + MIN }; };
const signIn = (ts, ip = OWN, extra = {}) => ({ ts, kind: 'login-ok', severity: 'notice', title: `Someone signed in to the router's admin page from ${ip}`, ip, ...extra });
const OWN_WORDS = "The monitor signed in to the router's admin page";
const folder = () => mkdtempSync(join(tmpdir(), 'activity-'));
/** A run that read the router's list once, then stopped; the second run starts later on the same history file. */
function restarted(list = LIST) {
  const dir = folder(); const file = join(dir, 'history.db'); const opened = [];
  const open = () => { const st = new Store(file); opened.push(st); return st; };
  const s1 = open(); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 });
  m1.onRouterClients(list, T0, 'web'); m1.sample(T0 + 10e3); s1.close();
  const s2 = open(); const m2 = new Monitor({ config: cfg(), store: s2, now: () => T0 + 10 * MIN });
  const reopen = () => { s2.close(); return new Monitor({ config: cfg(), store: open(), now: () => T0 + 20 * MIN }); };
  // One clean-up for every Store opened here: all are closed (each on its own) before the folder is removed, whatever order the test ran in.
  const clean = () => { for (const st of opened) { try { st.close(); } catch { /* already closed */ } } rmSync(dir, { recursive: true, force: true }); };
  return { m2, s2, file, reopen, clean };
}
const eventTitles = (m) => m.snapshot(T0 + 11 * MIN).events.map((e) => e.title);

test('1. a live-log event for a remembered device reads by its name, with its device, and keeps its mark', (t) => {
  const { m2, reopen, clean } = restarted(); t.after(clean);
  assert.equal(m2.listing(), false);
  m2.addEvents([live(leaveLine(mac(1)))].map((e) => ({ ...e, title: e.title.replace('Made Up Phone', 'a device (' + mac(1) + ')') })), 'syslog');
  const e = m2.snapshot(T0 + 11 * MIN).events[0];
  assert.match(e.title, /^Made Up Phone went quiet and was dropped \(2\.4 GHz Wi-Fi\)$/);
  assert.equal(e.device, id(1)); assert.equal(e.unverified, true); assert.equal(e.severity, 'info');
  // after another restart it reads the same
  m2.sample(T0 + 12 * MIN);
  const m3 = reopen();
  assert.ok(m3.snapshot(T0 + 20 * MIN).events.some((x) => /^Made Up Phone went quiet/.test(x.title) && x.unverified === true));
});

test('1. an old event kept in the history file with a hardware address in it reads by the name after a restart', (t) => {
  const { m2, s2, reopen, clean } = restarted(); t.after(clean);
  s2.putEvent({ id: 'e-old', ts: T0 + 5 * MIN, source: 'syslog', kind: 'wifi-leave', severity: 'info', title: `a device (${mac(1)}) went quiet and was dropped (2.4 GHz Wi-Fi)`, detail: null, device: id(1), count: 1, unverified: true });
  m2.sample(T0 + 12 * MIN);
  const m3 = reopen();
  assert.match(m3.snapshot(T0 + 20 * MIN).events.find((e) => e.id === 'e-old').title, /^Made Up Phone went quiet/);
});

test('1. a look that is only remembered (no live entry) names the event too, and a person\'s own name wins', () => {
  const store = new Store();
  store.set('lastLook', { at: T0, listed: 1, devices: [{ id: id(3), name: 'Made Up Speaker', kind: 'speaker', conn: '5 GHz', rssi: -60, linkDownMbps: null, linkUpMbps: null, wifiNumber: null }] });
  const m = new Monitor({ config: cfg(), store, now: () => T0 + 10 * MIN });
  m.addEvents([{ ...live(leaveLine(mac(3))), title: `a device (${mac(3)}) went quiet`, mac: mac(3) }], 'syslog');
  assert.equal(eventTitles(m)[0], 'Made Up Speaker went quiet');
  m.rename(id(3), 'Kitchen Speaker');
  m.addEvents([{ ...live(leaveLine(mac(3))), ts: T0 + 3 * MIN, title: `a device (${mac(3)}) joined`, mac: mac(3) }], 'syslog');
  assert.ok(eventTitles(m).includes('Kitchen Speaker joined'));
  store.close();
});

test('1. a device the look does not know keeps the hardware address', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.addEvents([{ ...live(leaveLine(mac(5))), title: `a device (${mac(5)}) went quiet`, mac: mac(5) }], 'syslog');
  assert.equal(eventTitles(m)[0], `a device (${mac(5)}) went quiet`);
  store.close();
});

// ---------- 2 ----------
const rigSign = () => { const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 + 10 * MIN }); m.readerSignedIn({ at: T0, address: OWN }); return { store, m }; };
const titlesOf = (m, kind) => m.snapshot(T0 + 10 * MIN).events.filter((e) => e.kind === kind);

test('2. the parser words the sign-in the way the monitor looks for it', () => {
  assert.equal(parseLine('<13>Dec 12 14:00:05 httpd: login success from ' + OWN, { now: new Date(2026, 11, 13) }).title, `Someone signed in to the router's admin page from ${OWN}`);
});

test('2. a live-log line for this computer within 2 minutes of the reader\'s sign-in reads as the monitor, still a note and unverified', () => {
  const { store, m } = rigSign();
  m.addEvents([signIn(T0 + 90e3)], 'syslog');
  const [e] = titlesOf(m, 'login-ok');
  assert.equal(e.title, OWN_WORDS); assert.equal(e.severity, 'notice'); assert.equal(e.unverified, true); assert.equal(e.kind, 'login-ok');
  assert.equal(m.snapshot(T0 + 10 * MIN).alerts.filter((a) => a.kind === 'login-fail').length, 0);
  store.close();
});

test('2. a saved log line is recognised too, and importing it twice adds nothing', () => {
  const { store, m } = rigSign();
  assert.equal(m.addEvents([signIn(T0 - 30e3)], 'log'), 1);
  assert.equal(m.addEvents([signIn(T0 - 30e3)], 'log'), 0);
  const all = titlesOf(m, 'login-ok'); assert.equal(all.length, 1); assert.equal(all[0].title, OWN_WORDS); assert.notEqual(all[0].unverified, true);
  store.close();
});

test('2. not recognised: another address, more than 2 minutes away, a believed reader, a failed sign-in, a second line, or no sign-in made', () => {
  const { store, m } = rigSign();
  m.addEvents([signIn(T0 + 30e3, '192.0.2.77')], 'syslog'); // another address
  m.addEvents([signIn(T0 + 2 * MIN + 1)], 'syslog'); // just over 2 minutes
  m.addEvents([signIn(T0 - 2 * MIN - 1)], 'log'); // just over, the other way
  m.addEvents([signIn(T0 + 20e3, OWN, { title: `Someone signed in to the router over SSH from ${OWN}` })], 'syslog'); // not the admin page
  m.addEvents([signIn(T0 + 25e3)], 'router'); // a believed reader, not a log
  m.addEvents([{ ts: T0 + 40e3, kind: 'login-fail', severity: 'warn', title: `Failed sign-in to the router's admin page from inside the house (${OWN})`, ip: OWN }], 'syslog');
  const ok = titlesOf(m, 'login-ok');
  assert.equal(ok.length, 5);
  for (const e of ok) assert.doesNotMatch(e.title, /The monitor signed in/);
  assert.equal(titlesOf(m, 'login-fail')[0].title.startsWith('Failed sign-in'), true);
  // the one real sign-in is still there to be used: a line within the window now reads as the monitor
  m.addEvents([signIn(T0 + 50e3)], 'syslog');
  assert.equal(titlesOf(m, 'login-ok').filter((e) => e.title === OWN_WORDS).length, 1);
  // and only one: a second line for the same sign-in stays as it was
  m.addEvents([signIn(T0 + 55e3)], 'syslog');
  assert.equal(titlesOf(m, 'login-ok').filter((e) => e.title === OWN_WORDS).length, 1);
  assert.equal(titlesOf(m, 'login-ok').filter((e) => e.title === `Someone signed in to the router's admin page from ${OWN}`).length, 4);
  store.close();
});

test('2. with no sign-in made by the reader, nothing is relabelled', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.addEvents([signIn(T0)], 'syslog');
  assert.equal(titlesOf(m, 'login-ok')[0].title, `Someone signed in to the router's admin page from ${OWN}`);
  m.readerSignedIn({ at: NaN, address: OWN }); m.readerSignedIn({ at: T0, address: 'not an address' });
  m.addEvents([signIn(T0 + 1000)], 'syslog');
  assert.equal(titlesOf(m, 'login-ok').length, 2);
  assert.ok(titlesOf(m, 'login-ok').every((e) => e.title !== OWN_WORDS));
  store.close();
});

test('2. a sign-in from a device known by a name says the name and keeps the address', () => {
  const store = new Store(); let t = T0; const m = new Monitor({ config: cfg(), store, now: () => t });
  const from = (ip) => `Someone signed in to the router's admin page from ${ip}`;
  m.onRouterClients(LIST, T0, 'web'); t = T0 + 10 * MIN;
  const last = (ev, source) => { m.addEvents([ev], source); return m.snapshot(t).events.find((e) => e.ts === ev.ts); };
  // the live log: the name is said, and the line is still a note from a log nobody can check
  const heard = last(signIn(T0 + MIN, '192.0.2.21'), 'syslog');
  assert.equal(heard.title, from('Made Up Phone (192.0.2.21)')); assert.equal(heard.unverified, true); assert.equal(heard.kind, 'login-ok'); assert.equal(heard.severity, 'notice');
  // a saved log too, and the line is the same line whatever the device is called: reading it again after a rename adds nothing
  assert.equal(last(signIn(T0 + 2 * MIN, '192.0.2.22'), 'log').title, from('Made Up TV (192.0.2.22)'));
  m.rename(id(2), 'Den TV'); assert.equal(m.addEvents([signIn(T0 + 2 * MIN, '192.0.2.22')], 'log'), 0);
  assert.equal(last(signIn(T0 + 3 * MIN, '192.0.2.22'), 'log').title, from('Den TV (192.0.2.22)'), 'the name the owner gave it');
  // the monitor's own sign-in is still called that, whatever is known at its address
  m.readerSignedIn({ at: T0 + 4 * MIN, address: '192.0.2.21' });
  assert.equal(last(signIn(T0 + 4 * MIN + 5e3, '192.0.2.21'), 'syslog').title, OWN_WORDS);
  // left as the log gave it: an address no device has, a device first seen after the sign-in, and a sign-in over SSH
  assert.equal(last(signIn(T0 + 5 * MIN, '192.0.2.77'), 'log').title, from('192.0.2.77'));
  assert.equal(last(signIn(T0 - MIN, '192.0.2.21'), 'log').title, from('192.0.2.21'));
  assert.equal(last(signIn(T0 + 6 * MIN, '192.0.2.21', { title: 'Someone signed in to the router over SSH from 192.0.2.21' }), 'log').title, 'Someone signed in to the router over SSH from 192.0.2.21');
  // and a device with no name, and an address two connected devices have
  const more = (console6) => [...LIST, { mac: mac(3), ip: '192.0.2.23', conn: '5 GHz', online: true },
    { mac: mac(5), name: 'Made Up Laptop', ip: '192.0.2.25', conn: '5 GHz', online: true }, { mac: mac(6), name: 'Made Up Console', ip: '192.0.2.25', conn: 'Wired', online: console6 }];
  m.onRouterClients(more(true), t, 'web');
  for (const [n, ip] of [[7, '192.0.2.23'], [8, '192.0.2.25']]) assert.equal(last(signIn(t + n, ip), 'log').title, from(ip));
  // of two devices that have had an address, the one connected now is the one meant
  m.onRouterClients(more(false), t, 'web'); assert.equal(last(signIn(t + 9, '192.0.2.25'), 'log').title, from('Made Up Laptop (192.0.2.25)'));
  // a sign-in is often the first thing heard after a quiet spell, when every device has gone quiet: the name is still said
  t += 10 * MIN; m.sample(t); assert.equal(m.snapshot(t).devices.find((d) => d.id === id(1)).online, false);
  assert.equal(last(signIn(t, '192.0.2.21'), 'syslog').title, from('Made Up Phone (192.0.2.21)'));
  // a device that has moved to another address is named only on sign-ins from after it was read there: before that another device may have had the address
  m.onRouterClients(LIST.map((c) => (c.mac === mac(1) ? { ...c, ip: '192.0.2.29' } : c)), t, 'web');
  assert.equal(last(signIn(t - MIN, '192.0.2.29'), 'log').title, from('192.0.2.29'));
  assert.equal(last(signIn(t + 1, '192.0.2.29'), 'log').title, from('Made Up Phone (192.0.2.29)'));
  assert.equal(last(signIn(t + 2, '192.0.2.21'), 'log').title, from('192.0.2.21'), 'and no longer at the address it left');
  store.close();
});

test('2. a sign-in from this computer\'s own adapter is not given the adapter\'s name', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 + 10 * MIN });
  m.onRouterClients(EIGHT, T0, 'web', 0, OWN);
  m.addEvents([signIn(T0 + MIN), signIn(T0 + 2 * MIN, '192.0.2.30')], 'log');
  assert.deepEqual(titlesOf(m, 'login-ok').map((e) => e.title), [`Someone signed in to the router's admin page from Made Up Device 1 (192.0.2.30)`, `Someone signed in to the router's admin page from ${OWN}`]);
  store.close();
});

test('2. the sign-in cards are the same as before for everything not recognised', () => {
  const cards = (events, source, believed) => {
    const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 + 10 * MIN });
    m.readerSignedIn({ at: T0, address: OWN });
    m.addEvents(events, source);
    const out = m.snapshot(T0 + 10 * MIN).alerts.filter((a) => a.kind === 'login-fail').map((a) => [a.id.replace(/:\d{4}-\d\d-\d\d$/, ''), a.severity, a.title, a.detail]);
    store.close(); return out;
  };
  const fail = (ip) => ({ ts: T0 + 30e3, kind: 'login-fail', severity: 'warn', title: `Failed sign-in to the router's admin page from inside the house (${ip})`, ip });
  const out = { ts: T0 + 30e3, kind: 'login-fail', severity: 'alert', title: "Failed sign-in to the router's admin page from an outside address (203.0.113.5)", ip: '203.0.113.5' };
  // a recognised sign-in beside failures changes none of the cards
  for (const [events, source] of [[[fail('192.0.2.50')], 'syslog'], [[fail('192.0.2.50')], 'log'], [[out], 'log'], [[fail(OWN)], 'syslog']]) {
    assert.deepEqual(cards([signIn(T0 + 20e3), ...events], source), cards(events, source));
  }
  assert.deepEqual(cards([signIn(T0 + 20e3)], 'syslog'), []);
  assert.deepEqual(cards([signIn(T0 + 20e3)], 'log'), []);
  assert.equal(cards([fail('192.0.2.50')], 'syslog')[0][0], 'login:unverified'); assert.equal(cards([fail('192.0.2.50')], 'log')[0][0], 'login:inside'); assert.equal(cards([out], 'log')[0][0], 'login:outside');
});

test('2. the admin-page reader tells the monitor when and from where it signed in, and only on a good sign-in', async () => {
  let t = T0; const calls = []; let good = true;
  const requestImpl = async (o) => { calls.push(o.localAddress); return { status: 200, body: good ? JSON.stringify({ asus_token: 'madeuptoken1234' }) : JSON.stringify({ error_status: '3' }) }; };
  const r = new RouterWebSource({ host: '192.0.2.1', getPassword: () => 'made-up', from: () => OWN, requestImpl, now: () => t });
  const seen = []; r.onSignIn = (x) => seen.push(x);
  assert.equal(await r.login(), true);
  assert.deepEqual(seen, [{ at: T0, address: OWN }]);
  assert.equal(r.lastFrom, OWN);
  good = false; t += 5 * MIN; r.token = null;
  await assert.rejects(() => r.login());
  assert.equal(seen.length, 1);
});

// ---------- 3 ----------
const EIGHT = [...Array.from({ length: 7 }, (_, i) => ({ mac: mac(i + 1), name: 'Made Up Device ' + (i + 1), ip: '192.0.2.' + (30 + i), conn: '5 GHz', rssi: -50, online: true })),
  { mac: '02:00:00:00:00:0a', name: 'Made Up Desktop', ip: OWN, conn: '5 GHz', rssi: -80, online: true }];

test('3. this computer\'s own adapter is marked, shown, and left out of the last look and its count', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(EIGHT, T0, 'web', 0, OWN);
  const snap = m.snapshot(T0 + 1000);
  const mine = snap.devices.filter((d) => d.self);
  assert.deepEqual(mine.map((d) => d.name), ['Made Up Desktop']); assert.equal(mine[0].online, true); assert.equal(mine[0].conn, '5 GHz'); assert.equal(mine[0].signal, 'weak');
  assert.equal(snap.devices.length, 8);
  assert.equal(snap.router.lastLookDevices, 7); assert.equal(snap.router.lastLookShown, 7);
  assert.equal(m.look.devices.some((d) => d.id === 'm-02000000000a'), false);
  assert.equal(JSON.stringify(store.get('lastLook')).includes(OWN), false);
  store.close();
});

test('3. without the reader\'s address, or for another way into the router, nothing is marked and the look is as before', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(EIGHT, T0, 'web');
  assert.equal(m.snapshot(T0 + 1000).devices.filter((d) => d.self).length, 0); assert.equal(m.snapshot(T0 + 1000).router.lastLookDevices, 8);
  m.onRouterClients(EIGHT, T0 + 60e3, 'ssh', 0, OWN);
  assert.equal(m.snapshot(T0 + 61e3).devices.filter((d) => d.self).length, 0);
  store.close();
});

test('3. the mark follows the address: a device that is no longer at the reader\'s address loses it', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(EIGHT, T0, 'web', 0, OWN);
  m.onRouterClients(EIGHT.map((c) => (c.ip === OWN ? { ...c, ip: '192.0.2.99' } : c)), T0 + 60e3, 'web', 0, OWN);
  assert.equal(m.snapshot(T0 + 61e3).devices.filter((d) => d.self).length, 0);
  store.close();
});

const own = (list, ownAddress, way = 'web') => { const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 }); m.onRouterClients(list, T0, way, 0, ownAddress); const snap = m.snapshot(T0 + 1000); store.close(); return snap; };

test('3. nothing is marked when the reader\'s address is not known, or no listed device has it', () => {
  assert.equal(own(EIGHT, null).devices.filter((d) => d.self).length, 0); assert.equal(own(EIGHT, null).router.lastLookDevices, 8);
  assert.equal(own(EIGHT, '192.0.2.200').devices.filter((d) => d.self).length, 0);
});

test('3. two listed devices at the reader\'s address mark none, and the look keeps both', () => {
  const two = EIGHT.map((c) => (c.mac === mac(1) ? { ...c, ip: OWN } : c));
  const snap = own(two, OWN);
  assert.equal(snap.devices.filter((d) => d.self).length, 0); assert.equal(snap.router.lastLookDevices, 8);
});

test('3. a cabled device at the reader\'s address is not marked', () => {
  const snap = own(EIGHT.map((c) => (c.ip === OWN ? { ...c, conn: 'Wired', rssi: undefined } : c)), OWN);
  assert.equal(snap.devices.filter((d) => d.self).length, 0); assert.equal(snap.router.lastLookDevices, 8);
});

test('3. a device listed as offline at the reader\'s address is not marked', () => {
  assert.equal(own(EIGHT.map((c) => (c.ip === OWN ? { ...c, online: false } : c)), OWN).devices.filter((d) => d.self).length, 0);
});

test('3. the mark belongs to the admin-page read: another reader\'s list clears it and never marks', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(EIGHT, T0, 'web', 0, OWN);
  assert.equal(m.snapshot(T0 + 1000).devices.filter((d) => d.self).length, 1);
  m.onRouterClients(EIGHT, T0 + 60e3, 'ssh', 0, OWN);
  const snap = m.snapshot(T0 + 61e3);
  assert.equal(snap.devices.filter((d) => d.self).length, 0); assert.equal(snap.router.lastLookDevices, 8); // the ssh list is the whole house, this computer included
  m.onRouterClients(EIGHT, T0 + 120e3, 'web', 0, OWN);
  m.onRouterClients(EIGHT, T0 + 180e3, 'push');
  assert.equal(m.snapshot(T0 + 181e3).devices.filter((d) => d.self).length, 0);
  store.close();
});

test('3. the mark follows the address: a device that is no longer at the reader\'s address loses it', () => {
  const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
  m.onRouterClients(EIGHT, T0, 'web', 0, OWN);
  m.onRouterClients(EIGHT.map((c) => (c.ip === OWN ? { ...c, ip: '192.0.2.99' } : c)), T0 + 60e3, 'web', 0, OWN);
  assert.equal(m.snapshot(T0 + 61e3).devices.filter((d) => d.self).length, 0);
  store.close();
});

// ---------- the id of an event never depends on the last look ----------
test('1. the id of a line about a device known only from the last look is the one it had without the look', async () => {
  const { createApp } = await import('../src/app.js');
  const line = `<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth7: Deauth_ind ${mac(3)}, status: 0, reason: Inactivity (4), rssi:0`;
  const through = (look) => {
    const store = new Store(); if (look) store.set('lastLook', { at: T0, listed: 1, devices: [{ id: id(3), name: 'Made Up Speaker', kind: 'speaker', conn: '5 GHz', rssi: -60, linkDownMbps: null, linkUpMbps: null, wifiNumber: null }] });
    const app = createApp({ config: { ...cfg(), pc: { ...cfg().pc, enabled: false }, gateway: { ...cfg().gateway, enabled: false } }, store, now: () => T0 + 10 * MIN, secrets: { read: () => null, has: () => false } });
    app.importLog(line);
    const ev = app.monitor.events.find((e) => e.kind === 'wifi-leave'); store.close(); return ev;
  };
  const without = through(false); const withLook = through(true);
  assert.ok(without && withLook);
  assert.equal(withLook.id, without.id);
  assert.match(without.title, /^a device \(02:00:00:00:00:03\)/); assert.match(withLook.title, /^Made Up Speaker went quiet/);
});
