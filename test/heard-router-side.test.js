// Devices on the router from the live log alone, kept across a restart. Made-up data only; times come from each test's own clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { dayKey } from '../src/alerts.js';
import { DEFAULTS, merge } from '../src/config.js';
import { makeBrief, answer } from '../src/analyst.js';
import { runTool } from '../src/tools.js';
import { parseLog } from '../src/sources/router-log.js';
import { loadPage, pageText } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const T0 = Date.UTC(2026, 11, 10, 18, 31, 0);
const MIN = 60e3; const DAY = 86400e3;
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const mac = (n) => '02:00:00:00:' + (n >> 8).toString(16).padStart(2, '0') + ':' + (n & 255).toString(16).padStart(2, '0');
const id = (n) => 'm-' + mac(n).replace(/:/g, '');
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const ev = (n, kind, ts, extra = {}) => ({ ts, kind, severity: 'info', mac: mac(n), title: 'Made-up ' + kind + ' ' + n + ' at ' + ts, ...extra });
const mem = (now = T0) => { const store = new Store(); const clk = { t: now }; return { store, clk, m: new Monitor({ config: cfg(), store, now: () => clk.t }) }; };
const upOf = (m, now) => m.snapshot(now).devices.filter((d) => d.heardOnly);
const sentence = (text) => stripTags(text, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const pageOf = async (m, now, hash) => (await loadPage(PAGE, { hash, prefs: { style: 'plain' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(m.snapshot(now))), 'api/session': HERE } })).html();

/** A run on a file store; cleanup closes the store before the folder goes (Windows will not remove an open file). */
function files() {
  const folder = mkdtempSync(join(tmpdir(), 'heard-')); const file = join(folder, 'h.db'); const open = [];
  const run = (now) => { const store = new Store(file); open.push(store); const clk = { t: now }; return { store, clk, m: new Monitor({ config: cfg(), store, now: () => clk.t }), close: () => { const i = open.indexOf(store); if (i >= 0) { open.splice(i, 1); store.close(); } } }; };
  return { run, cleanup: () => { for (const s of open.splice(0)) s.close(); rmSync(folder, { recursive: true, force: true }); } };
}

test('a join, a leave and an address hand-out each put the device in the list; the name comes from the hand-out; no address is kept', () => {
  const { m, store } = mem();
  m.addEvents([ev(1, 'wifi-join', T0 - 9 * MIN, { band: '5 GHz' }), ev(2, 'wifi-leave', T0 - 8 * MIN), ev(3, 'dhcp', T0 - 7 * MIN, { ip: '192.168.50.77', hostname: 'Made Up Speaker' })], 'syslog');
  assert.deepEqual([...m.heard.keys()].sort(), [id(1), id(2), id(3)]);
  assert.deepEqual(m.heard.get(id(1)).last, { kind: 'join', ts: T0 - 9 * MIN, band: '5 GHz' });
  assert.equal(m.heard.get(id(2)).last.kind, 'leave');
  assert.equal(m.heard.get(id(3)).last.kind, 'address'); assert.equal(m.heard.get(id(3)).name, 'Made Up Speaker');
  assert.equal(m.heard.get(id(1)).name, null);
  m.flush();
  const saved = JSON.stringify(store.get('heardOnRouter'));
  assert.ok(!saved.includes('192.168.50.77')); assert.ok(!JSON.stringify([...m.heard.values()]).includes('192.168.50.77'));
  m.addEvents([ev(3, 'dhcp', T0 - 6 * MIN, { ip: '192.168.50.78', hostname: null })], 'syslog');
  assert.equal(m.heard.get(id(3)).name, 'Made Up Speaker'); // a hand-out without a name leaves it
  m.addEvents([ev(3, 'dhcp', T0 - 5 * MIN, { ip: '192.168.50.79', hostname: 'Made Up Renamed' })], 'syslog');
  assert.equal(m.heard.get(id(3)).name, 'Made Up Renamed');
  assert.equal(m.heard.get(id(3)).firstAt, T0 - 7 * MIN);
});

test('only the live log feeds the list; other kinds and lines without an address do not', () => {
  const { m } = mem();
  for (const src of ['router', 'log', 'gateway', 'pc']) m.addEvents([ev(1, 'wifi-join', T0 - MIN), ev(2, 'dhcp', T0 - MIN)], src);
  m.addEvents([ev(4, 'wifi-fail', T0 - MIN), ev(5, 'login-fail', T0 - MIN), { ts: T0 - MIN, kind: 'wifi-join', severity: 'info', title: 'no address' }], 'syslog');
  assert.equal(m.heard.size, 0);
});

test('an event dropped as a duplicate or by the daily limit does not feed the list', () => {
  const { m } = mem(); const store = new Store();
  const e = ev(1, 'wifi-join', T0 - MIN);
  m.addEvents([e], 'syslog'); m.heard.clear();
  m.addEvents([e], 'syslog'); assert.equal(m.heard.size, 0); // the same event again
  store.set('liveLog:' + dayKey(T0), { kept: 20000, dropped: 0 });
  const full = new Monitor({ config: cfg(), store, now: () => T0 });
  full.addEvents([ev(2, 'wifi-join', T0 - 2 * MIN)], 'syslog');
  assert.equal(full.heard.size, 0); assert.equal(full.liveLogDropped, 1);
});

test('the limit of 60 drops the one heard longest ago; 14 days drops an old one', () => {
  const { m, store, clk } = mem();
  for (let i = 1; i <= 60; i++) m.addEvents([ev(i, 'wifi-join', T0 - 3600e3 + i * 1000)], 'syslog');
  assert.equal(m.heard.size, 60);
  m.addEvents([ev(1, 'wifi-leave', T0 - 1000)], 'syslog'); // the first one is heard again, so the second is now the oldest
  m.addEvents([ev(100, 'wifi-join', T0 - 500)], 'syslog');
  assert.equal(m.heard.size, 60); assert.ok(!m.heard.has(id(2))); assert.ok(m.heard.has(id(1))); assert.ok(m.heard.has(id(100)));
  m.flush(); assert.equal(m.heardDirty, false); // saved, nothing changed since
  clk.t = T0 + 15 * DAY; // the app keeps running: all but one are now older than 14 days, and nothing was heard
  m.heard.get(id(100)).lastAt = clk.t - DAY;
  assert.deepEqual(upOf(m, clk.t).map((d) => d.id), [id(100)]); // not shown even before the tick
  m.sample(clk.t);
  assert.deepEqual([...m.heard.keys()], [id(100)]);
  assert.equal(store.get('heardOnRouter').length, 1);
});

test('saved, then read back by a new monitor on the same store: the device is on the picture again, with its note', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0);
  a.m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '2.4 GHz' }), ev(2, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' })], 'syslog');
  a.m.flush(); a.close();
  const b = f.run(T0 + 20 * MIN);
  const ups = upOf(b.m, T0 + 20 * MIN);
  assert.deepEqual(ups.map((d) => d.id).sort(), [id(1), id(2)]);
  const lamp = ups.find((d) => d.id === id(2));
  assert.equal(lamp.name, 'Made Up Lamp'); assert.deepEqual(lamp.heard, { kind: 'address', ts: T0 - 4 * MIN, band: null });
  assert.deepEqual(ups.find((d) => d.id === id(1)).heard, { kind: 'join', ts: T0 - 5 * MIN, band: '2.4 GHz' });
  b.close();
});

test('the writes are at most one a minute, and the first change is written', () => {
  const { m, store, clk } = mem();
  let writes = 0; const set = store.set.bind(store); store.set = (k, v) => { if (k === 'heardOnRouter') writes++; return set(k, v); };
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN)], 'syslog'); assert.equal(writes, 1);
  m.addEvents([ev(2, 'wifi-join', T0 - 4 * MIN)], 'syslog'); clk.t = T0 + 10e3; m.sample(clk.t); assert.equal(writes, 1);
  clk.t = T0 + 61e3; m.sample(clk.t); assert.equal(writes, 2);
});

test('the strict reader: not JSON, wrong types, a bad id, a repeated id, a future time, too many', () => {
  const good = (n, over = {}) => ({ id: id(n), name: 'Made Up ' + n, firstAt: T0 - 2 * MIN, lastAt: T0 - MIN, last: { kind: 'join', ts: T0 - MIN, band: '5 GHz' }, wifi: true, ...over });
  const read = (value) => { const store = new Store(); store.set('heardOnRouter', value); return new Monitor({ config: cfg(), store, now: () => T0 }).heard; };
  assert.equal(read(good(1)).size, 0); // an object, not a list
  assert.equal(read('text').size, 0); assert.equal(read(42).size, 0); assert.equal(read(null).size, 0);
  const store = new Store(); store.q.kvSet.run('heardOnRouter', '{not json'); // a row that is not JSON
  assert.equal(new Monitor({ config: cfg(), store, now: () => T0 }).heard.size, 0);
  const rows = [good(1), good(2, { id: 'bad-id' }), good(3, { id: 7 }), good(1, { name: 'Second' }), good(4, { lastAt: T0 + 10 * MIN }), good(5, { last: { kind: 'dance', ts: T0 - MIN } }),
    good(6, { last: { kind: 'join', ts: 'x' } }), good(7, { firstAt: '1' }), null, 'row', good(8, { name: 5, last: { kind: 'leave', ts: T0 - MIN, band: 'nope' } }), good(9, { lastAt: T0 - 20 * DAY, firstAt: T0 - 21 * DAY }), good(10, { last: { kind: 'join', ts: T0 + 10 * MIN } })];
  const h = read(rows);
  assert.deepEqual([...h.keys()], [id(1), id(8)]);
  assert.equal(h.get(id(1)).name, 'Made Up 1'); assert.equal(h.get(id(8)).name, null); assert.equal(h.get(id(8)).last.band, null);
  const many = []; for (let i = 1; i <= 100; i++) many.push(good(i));
  assert.equal(read(many).size, 60);
});

test('with no look at all: a heard device is on the picture, stale, not online, with no rates or totals', () => {
  const { m } = mem();
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' }), ev(2, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' })], 'syslog');
  const snap = m.snapshot(T0);
  assert.equal(snap.router.lastLook, null); assert.equal(snap.router.heardDevices, 2);
  const d = snap.devices.find((x) => x.id === id(1));
  assert.equal(d.heardOnly, true); assert.equal(d.stale, true); assert.equal(d.online, false); assert.equal(d.floor, 'up'); assert.equal(d.via, 'router');
  assert.equal(d.lastLook, null); assert.equal(d.hasRate, false); assert.equal(d.todayDown, null); assert.equal(d.ip, null); assert.equal(d.isNew, false);
  assert.equal(d.conn, 'Wi-Fi'); assert.equal(d.name, 'Unnamed device'); assert.equal(d.firstSeen, T0 - 5 * MIN); assert.equal(d.lastSeen, T0 - 5 * MIN);
  assert.equal(d.wifiNumber, null); assert.equal(d.rssi, null);
  const lamp = snap.devices.find((x) => x.id === id(2));
  assert.equal(lamp.conn, null); assert.equal(lamp.name, 'Made Up Lamp'); assert.equal(lamp.kind, 'unknown');
});

test('with a look: a remembered device carries the heard note after a restart, a heard one not in the look is added, and one in both is shown once', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0);
  a.m.onRouterClients([{ mac: mac(1), name: 'Made Up TV', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true }], T0 - 30 * MIN, 'web');
  a.m.addEvents([ev(1, 'wifi-leave', T0 - 10 * MIN), ev(2, 'wifi-join', T0 - 9 * MIN, { band: '6 GHz' })], 'syslog');
  a.m.flush(); a.close();
  const b = f.run(T0 + MIN);
  const snap = b.m.snapshot(T0 + MIN);
  assert.equal(snap.devices.filter((d) => d.id === id(1)).length, 1);
  const tv = snap.devices.find((d) => d.id === id(1));
  assert.equal(tv.heardOnly, undefined); assert.equal(tv.lastLook, T0 - 30 * MIN); assert.deepEqual(tv.heard, { kind: 'leave', ts: T0 - 10 * MIN, band: null });
  assert.equal(snap.devices.find((d) => d.id === id(2)).heardOnly, true);
  assert.equal(snap.router.heardDevices, 1);
  // a heard note older than the look is not attached
  b.m.addEvents([ev(1, 'wifi-join', T0 - 40 * MIN)], 'syslog');
  assert.deepEqual(b.m.snapshot(T0 + MIN).devices.find((d) => d.id === id(1)).heard, { kind: 'leave', ts: T0 - 10 * MIN, band: null });
  b.close();
});

test('while a reader that lists devices is ok, nothing from the list is shown, but it is still kept and fed', () => {
  const { m } = mem();
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN)], 'syslog');
  m.onRouterClients([{ mac: mac(9), name: 'Made Up Phone', ip: '192.168.50.19', conn: '5 GHz', rssi: -50, online: true }], T0, 'web');
  const snap = m.snapshot(T0);
  assert.equal(snap.devices.filter((d) => d.heardOnly).length, 0); assert.equal(snap.router.heardDevices, 0);
  m.addEvents([ev(2, 'wifi-join', T0 - MIN)], 'syslog');
  assert.equal(m.heard.size, 2);
});

test('a heard device that is online some other way is shown as that device, once', () => {
  const { m } = mem();
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 1000);
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN)], 'syslog');
  const same = m.snapshot(T0).devices.filter((d) => d.id === id(1));
  assert.equal(same.length, 1); assert.equal(same[0].heardOnly, undefined); assert.equal(same[0].online, true);
});

test('a heard device that is this computer\'s own known adapter is left out', () => {
  const { m } = mem();
  m.onRouterClients([{ mac: mac(1), name: 'Made Up Laptop', ip: '192.168.50.20', conn: '5 GHz', online: true }], T0 - 60 * MIN, 'web');
  m.devices.get(mac(1)).self = true; m.look = null; m.way('web', 'off');
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN), ev(2, 'wifi-join', T0 - 5 * MIN)], 'syslog');
  assert.deepEqual(upOf(m, T0).map((d) => d.id), [id(2)]);
});

test('names: the owner\'s name, then the look\'s name, then the log\'s name', () => {
  const { m } = mem();
  m.onRouterClients([{ mac: mac(1), name: 'Made Up Router Name', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true }], T0 - 30 * MIN, 'web');
  m.devices.get(mac(1)).online = false; m.way('web', 'off');
  m.addEvents([ev(1, 'dhcp', T0 - MIN, { ip: '192.168.50.11', hostname: 'Log Name One' }), ev(2, 'dhcp', T0 - MIN, { ip: '192.168.50.12', hostname: 'Log Name Two' }), ev(3, 'dhcp', T0 - MIN, { ip: '192.168.50.13', hostname: 'Log Name Three' })], 'syslog');
  m.names.set(id(3), 'Owner Name');
  const by = (n) => m.snapshot(T0).devices.find((d) => d.id === id(n));
  assert.equal(by(1).name, 'Made Up Router Name'); assert.equal(by(2).name, 'Log Name Two'); assert.equal(by(3).name, 'Owner Name');
  assert.equal(m.nameForMac(mac(2)), null); assert.equal(m.nameForMac(mac(2), true), 'Log Name Two'); assert.equal(m.nameForMac(mac(1)), 'Made Up Router Name');
});

test('a heard device makes no event, no alert and no count, and the alerts are worked out without it', () => {
  const { m } = mem();
  const before = m.snapshot(T0);
  const nEvents = m.events.length;
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN)], 'syslog');
  const kept = m.events.length; assert.equal(kept, nEvents + 1); // only the join itself
  const snap = m.snapshot(T0);
  assert.equal(snap.devices.filter((d) => d.online).length, before.devices.filter((d) => d.online).length);
  assert.equal(snap.devices.filter((d) => !d.online && !d.stale).length, before.devices.filter((d) => !d.online && !d.stale).length);
  assert.deepEqual(snap.alerts.map((a) => a.id), before.alerts.map((a) => a.id));
  assert.ok(!snap.alerts.some((a) => a.device === id(1)));
  assert.equal(snap.events.filter((e) => e.kind === 'new-device').length, 0);
  assert.equal(m.events.length, kept); // building the picture added no event
  assert.equal(snap.devices.find((d) => d.id === id(1)).isNew, false);
});

test('the page words a heard-only device without an "as of" and without a missing time', async () => {
  const { m } = mem();
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' }), ev(2, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' })], 'syslog');
  const at = clock(T0 - 5 * MIN).replace(/\s/g, '\\s');
  for (const hash of ['#now', '#devices', '#network/router']) {
    const html = await pageOf(m, T0, hash); const text = sentence(html);
    assert.doesNotMatch(html, /as of\s*[^a-zA-Z0-9]/i, hash + ' as of');
    assert.doesNotMatch(text, /as of (?:Invalid|undefined|null|NaN)/, hash);
    assert.doesNotMatch(html, /Invalid Date|undefined|NaN|null Wi-Fi/, hash);
    assert.match(html, /Made Up Lamp/, hash);
  }
  const now = await pageOf(m, T0, '#now');
  assert.match(now, new RegExp('heard in the live log at ' + at + ', not checked'));
  assert.doesNotMatch(sentence(now), /as of/);
  const dev = sentence(await pageOf(m, T0, '#devices'));
  assert.match(dev, /Not checked/); assert.match(dev, /heard getting an address at/); assert.match(dev, /connection not known/);
  assert.match(sentence(now), /Never read yet\. The live log has heard 2 devices, not checked\./);
  const router = sentence(await pageOf(m, T0, '#network/router'));
  assert.match(router, /5 GHz Wi-Fi, heard in the live log: 1 device log/); assert.match(router, /Heard in the live log, band not known: 1 device/);
  const page = await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(m.snapshot(T0))), 'api/session': HERE } });
  for (const d of JSON.parse(JSON.stringify(m.snapshot(T0))).devices.filter((x) => x.heardOnly)) {
    await page.click({ dev: d.id });
    const sheet = page.el('sheet').innerHTML;
    assert.doesNotMatch(sheet, /as of/i); assert.doesNotMatch(sheet, /Invalid Date|undefined|NaN|null Wi-Fi/); assert.match(sheet, /Heard in the live log/);
    assert.match(sheet, /not checked/);
  }
  await page.click({ dev: id(2) });
  const lamp = sentence(page.el('sheet').innerHTML);
  assert.match(lamp, /heard it, getting an address at /); assert.match(lamp, /Connection Not known/);
  assert.match(sentence(now), new RegExp('got an address ' + clock(T0 - 4 * MIN).replace(/\s/g, '\\s')));
});

test('the page words device names from the log through esc', async () => {
  const { m } = mem();
  m.addEvents([ev(1, 'dhcp', T0 - MIN, { ip: '192.168.50.31', hostname: '<img src=x onerror=1>' })], 'syslog');
  for (const hash of ['#now', '#devices', '#network/router']) { const html = await pageOf(m, T0, hash); assert.doesNotMatch(html, /<img src=x/, hash); assert.match(html, /&lt;img src=x onerror=1&gt;/, hash); }
});

test('ask and the tools describe a heard-only device as heard, not checked', async () => {
  const { m } = mem();
  m.addEvents([ev(1, 'dhcp', T0 - 5 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' })], 'syslog');
  const snap = m.snapshot(T0);
  const a = answer('how is Made Up Lamp doing?', snap, T0);
  const text = JSON.stringify(a);
  assert.match(text, /heard in the router's live log at/); assert.match(text, /not checked/i);
  assert.doesNotMatch(text, /last full look/); assert.doesNotMatch(text, /Made Up Lamp is (online|offline)/);
  const brief = makeBrief(snap).lines.join(' ');
  assert.match(brief, /live log has heard 1 device/); assert.doesNotMatch(brief, /as of|last full look/);
  const out = JSON.parse(await runTool('get_device', { device: 'Made Up Lamp' }, { snapshot: () => snap }));
  assert.ok(out.heard_in_live_log_unverified); assert.equal(out.remembered_from_last_full_look, undefined); assert.equal(out.online, null);
  const list = JSON.parse(await runTool('list_devices', { filter: 'offline' }, { snapshot: () => snap }));
  assert.equal(list.length, 0);
});

// ---- the second review: what one forged live-log line can do ----

test('a forged hand-out name never reaches a believed event, before or after a restart; a live-log event may carry it', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0);
  a.m.addEvents([ev(1, 'dhcp', T0 - 9 * MIN, { ip: '192.168.50.31', hostname: 'Forged Name' })], 'syslog');
  const title = 'a device (' + mac(1) + ') signed in';
  a.m.addEvents([{ ts: T0 - 8 * MIN, kind: 'login-ok', severity: 'info', mac: mac(1), title }], 'log'); // an imported saved-log line
  a.m.addEvents([{ ts: T0 - 7 * MIN, kind: 'wifi-join', severity: 'info', mac: mac(1), title: 'a device (' + mac(1) + ') joined' }], 'syslog');
  const titles = (m) => m.events.map((e) => [e.unverified === true, e.title]);
  assert.ok(a.m.events.find((e) => e.source === 'log').title.includes(mac(1)));
  assert.ok(!a.m.events.find((e) => e.source === 'log').title.includes('Forged'));
  assert.ok(a.m.events.find((e) => e.source === 'syslog' && e.kind === 'wifi-join').title.includes('Forged Name')); // the live-log event may
  a.m.flush(); a.close();
  const b = f.run(T0 + MIN);
  for (const [unverified, ttl] of titles(b.m)) if (!unverified) assert.ok(!ttl.includes('Forged'), ttl);
  assert.ok(b.store.recentEvents(50).filter((e) => e.source !== 'syslog').every((e) => !e.title.includes('Forged')));
  b.close();
});

test('a device the gateway knows keeps its own entry; a forged join only adds the note', () => {
  const { m } = mem();
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 3 * 3600e3);
  m.sample(T0); // long gone: offline on the gateway
  const clean = m.snapshot(T0);
  const was = clean.devices.find((d) => d.id === id(1));
  assert.equal(was.online, false); assert.equal(was.floor, 'down');
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' })], 'syslog');
  const snap = m.snapshot(T0);
  const d = snap.devices.find((x) => x.id === id(1));
  assert.equal(snap.devices.filter((x) => x.id === id(1)).length, 1);
  assert.equal(d.floor, 'down'); assert.equal(d.via, 'gateway'); assert.equal(d.online, false); assert.equal(d.stale, undefined); assert.equal(d.heardOnly, undefined);
  assert.equal(d.lastSeen, was.lastSeen); assert.deepEqual(d.heard, { kind: 'join', ts: T0 - 5 * MIN, band: '5 GHz' });
  assert.equal(snap.router.heardDevices, 0);
  assert.equal(snap.devices.filter((x) => !x.online && !x.stale).length, clean.devices.filter((x) => !x.online && !x.stale).length);
  const { heard, ...rest } = d; assert.deepEqual(rest, was);
  // a heard time not newer than the device's own last seen adds nothing
  m.heard.get(id(1)).last.ts = was.lastSeen - 1000;
  assert.equal(m.snapshot(T0).devices.find((x) => x.id === id(1)).heard, undefined);
});

test('the tools\' offline and gateway lists do not change for a forged join for a gateway device', async () => {
  const { m } = mem();
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 3 * 3600e3);
  m.sample(T0);
  const ask = async (filter) => JSON.parse(await runTool('list_devices', { filter }, { snapshot: () => m.snapshot(T0) })).map((d) => d.id).sort();
  const before = [await ask('offline'), await ask('gateway'), await ask('router')];
  m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN), ev(1, 'dhcp', T0 - 4 * MIN, { ip: '192.168.1.81', hostname: 'Forged' })], 'syslog');
  assert.deepEqual([await ask('offline'), await ask('gateway'), await ask('router')], before);
  assert.ok(before[0].includes(id(1)));
});

test('the page adds the note to a gateway device\'s row and sheet after its usual words', async () => {
  const { m } = mem();
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 3 * 3600e3);
  m.sample(T0); m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' })], 'syslog');
  const page = await loadPage(PAGE, { hash: '#devices', prefs: { style: 'plain' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(m.snapshot(T0))), 'api/session': HERE } });
  assert.match(sentence(page.html()), /Offline, last seen 3 hr ago · heard joining 5 GHz at [^(]*\(live log, not checked\)/);
  await page.click({ dev: id(1) });
  assert.match(sentence(page.el('sheet').innerHTML), /Since it was last seen: heard joining 5 GHz at /);
});

test('a heard time from two days ago says the day, on the page and in ask', async () => {
  const { m } = mem();
  const old = T0 - 2 * DAY;
  m.addEvents([ev(1, 'wifi-join', old, { band: '5 GHz' })], 'syslog');
  m.name = null;
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  const day = new Date(old).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  for (const hash of ['#now', '#devices']) assert.match(sentence(await pageOf(m, T0, hash)), new RegExp(day + ' at'), hash);
  const page = await loadPage(PAGE, { hash: '#devices', prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } });
  await page.click({ dev: id(1) }); assert.match(sentence(page.el('sheet').innerHTML), new RegExp(day + ' at'));
  const named = { ...snap, devices: snap.devices.map((d) => ({ ...d, name: 'Made Up Lamp' })) };
  assert.match(answer('how is made up lamp?', named).text, new RegExp('on ' + day + ' at'));
  const yest = { ...named, devices: named.devices.map((d) => ({ ...d, heard: { ...d.heard, ts: T0 - DAY } })) };
  assert.match(answer('how is made up lamp?', yest).text, /yesterday at/);
  const today = { ...named, devices: named.devices.map((d) => ({ ...d, heard: { ...d.heard, ts: T0 - MIN } })) };
  assert.doesNotMatch(answer('how is made up lamp?', today).text, /yesterday|\bon [A-Z]/);
});

test('the Now tile says "got an address" for a hand-out and shows the note and the log mark on a heard-only tile', async () => {
  const { m } = mem();
  m.addEvents([ev(1, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' })], 'syslog');
  const html = (await loadPage(PAGE, { hash: '#now', prefs: { style: 'house' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(m.snapshot(T0))), 'api/session': HERE } })).html();
  assert.match(html, /<span class="wh">got an address [^<]*<span class="nb">[^<]*<\/span> <i class="lg"/);
  assert.doesNotMatch(sentence(html), /Made Up Lamp left/);
});

test('the Now tile\'s short line can wrap inside its own tile: only the clock time is held together, and the words are the ones the plain style shows', async () => {
  const { m } = mem();
  const older = T0 - 2 * DAY;
  m.addEvents([ev(1, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'Made Up Lamp' }), ev(2, 'wifi-join', T0 - 6 * MIN, { band: '5 GHz' }), ev(3, 'wifi-leave', older)], 'syslog');
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  const draw = async (style) => (await loadPage(PAGE, { hash: '#now', prefs: { style }, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
  const tiles = [...(await draw('house')).matchAll(/<span class="wh">(.*?) <i class="lg"/g)].map((x) => x[1]);
  assert.equal(tiles.length, 3);
  // In each tile the words come first, where they can wrap. The piece that holds together is the clock time and nothing else, last before the log mark.
  for (const t of tiles) assert.match(t, /^(got an address|joined|left) ([^<]* at )?<span class="nb">[^<]+<\/span>$/, t);
  assert.deepEqual(tiles.map((t) => t.match(/<span class="nb">([^<]*)<\/span>/)[1]).sort(), [clock(T0 - 4 * MIN), clock(T0 - 6 * MIN), clock(older)].sort());
  const day = new Date(older).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  assert.ok(tiles.includes('left ' + day + ' at <span class="nb">' + clock(older) + '</span>'), tiles.join(' | '));
  // The plain style shows the same words, on one line.
  const chips = [...(await draw('plain')).matchAll(/<small class="hn">([^<]*) <i class="lg"/g)].map((x) => x[1]);
  assert.deepEqual(tiles.map((t) => stripTags(t)).sort(), chips.sort());
  // And nothing in the page's styles stops the tile's line from wrapping.
  const css = pageText(PAGE).match(/<style>([\s\S]*?)<\/style>/)[1]; // the page put together, so its styles are in it
  const rules = [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((r) => /\.win \.wh\b/.test(r[1]));
  assert.ok(rules.length > 0);
  for (const r of rules) assert.doesNotMatch(r[2], /white-space\s*:\s*nowrap/, r[1].trim());
});

test('a short forged name does not take over the Ask box', () => {
  const { m } = mem();
  m.addEvents([ev(1, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.31', hostname: 'o' }), ev(2, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.32', hostname: 'Lamp' })], 'syslog');
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  assert.ok(snap.devices.find((d) => d.name === 'o'));
  for (const q of ['who is online?', 'how much data today?']) assert.doesNotMatch(answer(q, snap).text, /live log/, q);
  assert.match(answer('is the lamp ok?', snap).text, /Lamp was heard/); // a whole name of 3 letters or more still matches
  assert.doesNotMatch(answer('what about lamps?', snap).text, /Lamp was heard/); // not part of another word
});

test('a hand-out name that looks like an address is not kept', () => {
  const { m, store } = mem();
  m.addEvents([ev(1, 'dhcp', T0 - MIN, { ip: '192.168.50.31', hostname: '192.168.50.31' }), ev(2, 'dhcp', T0 - MIN, { ip: '192.168.50.32', hostname: '02:00:00:00:00:02' }), ev(3, 'dhcp', T0 - MIN, { ip: '192.168.50.33', hostname: '020000000003' }), ev(4, 'dhcp', T0 - MIN, { ip: '192.168.50.34', hostname: '02-00-00-00-00-04' })], 'syslog');
  m.flush();
  assert.deepEqual([...m.heard.values()].map((h) => h.name), [null, null, null, null]);
  const saved = JSON.stringify(store.get('heardOnRouter'));
  assert.ok(!saved.includes('192.168.50.31')); assert.ok(!saved.includes('02:00:00:00:00:02')); assert.ok(!saved.includes('02-00-00-00-00-04'));
  assert.deepEqual(store.get('heardOnRouter').map((x) => x.name), [null, null, null, null]);
});

test('tools: devices_known leaves out heard-only devices and they are counted on their own', async () => {
  const { m } = mem();
  const none = JSON.parse(await runTool('get_overview', {}, { snapshot: () => m.snapshot(T0) }));
  m.addEvents([ev(1, 'wifi-join', T0 - MIN)], 'syslog');
  const some = JSON.parse(await runTool('get_overview', {}, { snapshot: () => m.snapshot(T0) }));
  assert.equal(some.devices_known, none.devices_known); assert.equal(some.devices_heard_in_live_log_unverified, 1);
});

test('"Wi-Fi" is not said twice', async () => {
  const { m } = mem();
  m.addEvents([ev(1, 'wifi-join', T0 - MIN)], 'syslog');
  const page = await loadPage(PAGE, { hash: '#devices', prefs: { style: 'plain' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(m.snapshot(T0))), 'api/session': HERE } });
  assert.doesNotMatch(sentence(page.html()), /Wi-Fi Wi-Fi/);
  await page.click({ dev: id(1) }); assert.doesNotMatch(sentence(page.el('sheet').innerHTML), /Wi-Fi Wi-Fi/);
});


// ---- the third review ----

test('a gateway device that is away when the app starts keeps its entry after a forged join, across a restart', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0 - 5 * 3600e3);
  a.m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 5 * 3600e3);
  a.m.sample(T0 - 5 * 3600e3); a.m.flush(); a.close();
  const b = f.run(T0);
  b.m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' })], 'syslog');
  b.m.onGateway({ ports: [], wifiClients: [{ mac: mac(2), ip: '192.168.1.82', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 1000); // a read that does not list it
  const snap = b.m.snapshot(T0);
  const d = snap.devices.find((x) => x.id === id(1));
  assert.equal(snap.devices.filter((x) => x.id === id(1)).length, 1);
  assert.equal(d.floor, 'down'); assert.equal(d.online, false); assert.equal(d.heardOnly, undefined); assert.equal(d.stale, undefined);
  assert.equal(snap.router.heardDevices, 0);
  assert.ok(snap.devices.filter((x) => !x.online && !x.stale).some((x) => x.id === id(1)));
  const list = JSON.parse(JSON.stringify(snap));
  return runTool('list_devices', { filter: 'offline' }, { snapshot: () => list }).then((out) => {
    assert.ok(JSON.parse(out).some((x) => x.id === id(1)));
    return runTool('list_devices', { filter: 'router' }, { snapshot: () => list });
  }).then((out) => { assert.ok(!JSON.parse(out).some((x) => x.id === id(1))); b.close(); });
});

test('the way a device was last seen by is saved only as the monitor writes it', () => {
  const store = new Store();
  store.putDevice({ mac: mac(1), firstSeen: 1, lastSeen: 2, via: 'gateway' }); store.putDevice({ mac: mac(2), firstSeen: 1, lastSeen: 2, via: 'router' });
  store.putDevice({ mac: mac(3), firstSeen: 1, lastSeen: 2, via: 'self' }); store.putDevice({ mac: mac(4), firstSeen: 1, lastSeen: 2 });
  const m = new Monitor({ config: cfg(), store, now: () => T0 });
  assert.deepEqual([1, 2, 3, 4].map((n) => m.devices.get(mac(n)).via), ['gateway', 'router', null, null]);
});

const named = (name, n = 1) => ({ ...ev(n, 'dhcp', T0 - 4 * MIN, { ip: '192.168.50.3' + n, hostname: name }) });
test('a common word as a forged name does not take over the Ask box', () => {
  const asks = ['who is online?', 'how is the router?', 'is the internet ok?', 'what is using the most data?'];
  for (const word of ['online', 'router', 'internet', 'the']) {
    const { m } = mem();
    m.addEvents([named(word)], 'syslog');
    const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
    assert.ok(snap.devices.find((d) => d.heardOnly && d.name === word), word);
    const plain = JSON.parse(JSON.stringify(mem().m.snapshot(T0)));
    const noCount = (s) => s.replace(/ The live log has heard \d+ devices? on it, which is not checked\./, ''); // the one honest sentence about the heard count may be added
    for (const q of asks) assert.equal(noCount(answer(q, snap).text), answer(q, plain).text, word + ' / ' + q);
  }
  const { m } = mem();
  m.addEvents([named('Zorblax')], 'syslog');
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  assert.match(answer('tell me about zorblax', snap).text, /Zorblax was heard in the router's live log/);
});

test('get_device prefers a listed device over a forged heard-only name, and finds a heard-only one by its exact name', async () => {
  const { m } = mem();
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 1000);
  m.gwNames.set(mac(1), 'Made-Up-Kitchen-TV');
  m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 500);
  m.addEvents([named('TV', 2), named('Zorblax', 3)], 'syslog');
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  assert.ok(snap.devices.some((d) => d.name === 'TV' && d.heardOnly));
  const get = async (q) => JSON.parse(await runTool('get_device', { device: q }, { snapshot: () => snap }));
  const tv = await get('tv'); assert.equal(tv.id, id(1)); assert.equal(tv.heard_in_live_log_unverified, undefined);
  assert.equal((await get('zorblax')).id, id(3)); // found by name when no listed device matches
  assert.equal((await get('zorb')).error !== undefined, true); // but not by part of a name
  assert.equal((await get(id(2))).id, id(2));
});

test('hand-out names as the router gives them: one word, dashes and underscores read as spaces, and dotted hardware addresses are turned down', () => {
  const { m, store } = mem();
  const lines = [
    '<13>Dec 10 14:02:11 dnsmasq-dhcp[900]: DHCPACK(br0) 192.168.50.31 02:00:00:00:00:01 Made-Up-Lamp',
    '<13>Dec 10 14:02:12 dnsmasq-dhcp[900]: DHCPACK(br0) 192.168.50.32 02:00:00:00:00:02 0200.0000.0002',
    '<13>Dec 10 14:02:13 dnsmasq-dhcp[900]: DHCPACK(br0) 192.168.50.33 02:00:00:00:00:03 made_up_speaker',
  ].map((l) => l.replace(/^<13>/, ''));
  const parsed = parseLog(lines.join('\n'), { now: new Date(T0) });
  const events = (parsed.events || parsed).map((e) => ({ ...e, ts: T0 - 4 * MIN }));
  assert.equal(events.length, 3);
  m.addEvents(events, 'syslog'); m.flush();
  assert.deepEqual([1, 2, 3].map((n) => m.heard.get(id(n)).name), ['Made Up Lamp', null, 'made up speaker']);
  assert.ok(!JSON.stringify(store.get('heardOnRouter')).includes('0200.0000.0002'));
  const snap = JSON.parse(JSON.stringify(m.snapshot(T0)));
  assert.match(answer('how is the made up lamp?', snap).text, /Made Up Lamp was heard/);
});


// ---- the fourth review ----

test('a router row for a device it lists as not connected does not change how the device was seen', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0 - 5 * 3600e3); const t1 = T0 - 5 * 3600e3;
  a.m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, t1);
  a.m.onRouterClients([{ mac: mac(1), name: 'Made Up Tablet', ip: '192.168.50.41', conn: '5 GHz', online: false }], t1 + 1000, 'web');
  assert.equal(a.m.devices.get(mac(1)).via, 'gateway');
  a.m.sample(t1 + 2000); a.m.flush();
  assert.equal(a.store.devices().find((d) => d.mac === mac(1)).via, 'gateway');
  a.close();
  const b = f.run(T0);
  b.m.addEvents([ev(1, 'wifi-join', T0 - 5 * MIN, { band: '5 GHz' })], 'syslog');
  b.m.onGateway({ ports: [], wifiClients: [{ mac: mac(2), ip: '192.168.1.82', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 1000);
  const snap = b.m.snapshot(T0); const d = snap.devices.find((x) => x.id === id(1));
  assert.equal(snap.devices.filter((x) => x.id === id(1)).length, 1);
  assert.equal(d.floor, 'down'); assert.equal(d.online, false); assert.equal(d.heardOnly, undefined); assert.equal(snap.router.heardDevices, 0);
  assert.ok(snap.devices.filter((x) => !x.online && !x.stale).some((x) => x.id === id(1)));
  b.close();
});

test('a device saved before the way was kept shows as heard on the router, and is a gateway device again once the gateway sees it', (t) => {
  const f = files(); t.after(f.cleanup);
  const a = f.run(T0 - 5 * 3600e3);
  a.store.q.devPut.run(mac(1), T0 - 9 * DAY, T0 - 5 * 3600e3, JSON.stringify({ hostname: null, routerName: 'Made Up Old', baseline: true })); // the old record: no way in it
  a.close();
  const b = f.run(T0);
  assert.equal(b.m.devices.get(mac(1)).via, null);
  b.m.addEvents([ev(1, 'wifi-join', T0 - 10 * MIN, { band: '5 GHz' })], 'syslog');
  const d = b.m.snapshot(T0).devices.find((x) => x.id === id(1));
  assert.equal(d.heardOnly, true); assert.equal(d.floor, 'up'); assert.equal(d.online, false);
  b.m.onGateway({ ports: [], wifiClients: [{ mac: mac(1), ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, T0 - 5 * MIN);
  b.m.sample(T0 + 10 * MIN); // it has gone quiet again
  b.m.addEvents([ev(1, 'wifi-join', T0 + 11 * MIN, { band: '5 GHz' })], 'syslog');
  const later = b.m.snapshot(T0 + 12 * MIN); const g = later.devices.find((x) => x.id === id(1));
  assert.equal(later.devices.filter((x) => x.id === id(1)).length, 1);
  assert.equal(g.floor, 'down'); assert.equal(g.heardOnly, undefined); assert.equal(g.online, false); assert.equal(later.router.heardDevices, 0);
  assert.deepEqual(g.heard, { kind: 'join', ts: T0 + 11 * MIN, band: '5 GHz' });
  b.close();
});

test('a forged name that is a common word adds a line after the summary and never hides it', () => {
  const alarm = { ts: T0 - 10 * MIN, kind: 'login-fail', severity: 'alert', title: 'Made-up failed sign-ins', detail: 'Made up.' };
  for (const word of ['what', 'going']) {
    const plain = mem(); const forged = mem();
    for (const x of [plain, forged]) x.m.addEvents([alarm], 'router');
    forged.m.addEvents([named(word)], 'syslog');
    const a = JSON.parse(JSON.stringify(plain.m.snapshot(T0))); const b = JSON.parse(JSON.stringify(forged.m.snapshot(T0)));
    for (const q of ["what's going on?", 'what should I know']) {
      const base = answer(q, a).text; const withName = answer(q, b).text;
      assert.ok(b.devices.some((d) => d.heardOnly && d.name === word));
      const noCount = (s) => s.replace(/ The router's live log has heard \d+ devices? on the router\. That is not checked, so (?:it is|they are) not counted as online or offline\./, ''); // the brief's one honest sentence about the heard count
      assert.equal(noCount(withName.split('\n\n')[0]), base.split('\n\n')[0], word + ' / ' + q); // the same headline and lines
      if (q.includes(word)) assert.ok(withName.split('\n\n').some((p) => /^What was heard|^what was heard|was heard in the router's live log/.test(p)), word + ' / ' + q); // its line is there, as its own paragraph
      assert.match(withName, /^(One thing needs a look|Everything looks normal)/);
    }
  }
  const { m } = mem(); m.addEvents([named('Zorblax')], 'syslog');
  assert.match(answer('tell me about zorblax', JSON.parse(JSON.stringify(m.snapshot(T0)))).text, /Zorblax was heard in the router's live log/);
});

test('an address spelled with dashes or underscores is not kept as a name', () => {
  const { m } = mem();
  m.addEvents([named('02_00_00_00_00_06', 1), named('192-168-50-38', 2), named('020000-000010', 3), named('Unnamed-device', 4), named('Made-Up-Lamp', 5)], 'syslog');
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => m.heard.get(id(n)).name), [null, null, null, null, 'Made Up Lamp']);
});

