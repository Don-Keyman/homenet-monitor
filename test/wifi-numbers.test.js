// Which band is each Wi-Fi number? The router's number for each device is kept and shown, and the log's joins give an unverified hint.
// Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { readAppGet } from '../src/sources/router-http.js';
import { runTool } from '../src/tools.js';
import { parseLine } from '../src/sources/router-log.js';
import { loadPage } from './helpers/page.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const mac = (n) => '02:00:00:00:00:0' + n;
const idOf = (n) => 'm-02000000000' + '0' + n;
const join = (n, band, extra = {}) => ({ ts: T0 - n * 1000 - 5000, kind: 'wifi-join', severity: 'info', mac: mac(n), title: 'Made-up device joined ' + band + ' Wi-Fi', band, ...extra });

function house(extra = []) {
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  const clients = [[1, 2, 'Made Up TV'], [2, 2, 'Made Up Phone'], [3, 2, 'Made Up Desk'], [4, 1, 'Made Up Tablet'], [5, 0, 'Made Up Cable']]
    .map(([n, wl, name]) => ({ mac: mac(n), name, ip: '192.168.50.1' + n, conn: wl ? 'Wi-Fi' : 'Wired', online: true, ...(wl ? { wifiNumber: wl } : {}) }));
  mon.onRouterClients([...clients, ...extra], T0);
  mon.onRouterInfo({ wifiNumbers: [{ number: 1, devices: 1, band: null }, { number: 2, devices: 3, band: null }], bands: { wl0: '5 GHz', wl1: '6 GHz', wl2: '6 GHz', wl3: '2.4 GHz' } }, T0);
  return mon;
}
const numbers = (mon) => mon.snapshot(T0).router.wifiNumbers;

test('a device\'s Wi-Fi number reaches the snapshot, and a cabled device has none', () => {
  const snap = house().snapshot(T0);
  const by = (n) => snap.devices.find((d) => d.mac === mac(n));
  assert.equal(by(1).wifiNumber, 2); assert.equal(by(4).wifiNumber, 1); assert.equal(by(5).wifiNumber, null);
  assert.equal(by(1).conn, 'Wi-Fi');
});

test('the reader keeps the number and the monitor keeps it end to end', () => {
  const out = readAppGet({ get_clientlist: { a: { mac: mac(1), isWL: '3', isOnline: '1', rssi: '-60' } } });
  assert.equal(out.clients[0].wifiNumber, 3);
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  mon.onRouterClients(out.clients, T0);
  assert.equal(mon.snapshot(T0).devices[0].wifiNumber, 3);
});

test('a device whose number has a band set shows the band', () => {
  const out = readAppGet({ get_clientlist: { a: { mac: mac(1), isWL: '3', isOnline: '1', rssi: '-60' } } }, { wlBands: { 3: '5 GHz' } });
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  mon.onRouterClients(out.clients, T0);
  const d = mon.snapshot(T0).devices[0];
  assert.equal(d.conn, '5 GHz'); assert.equal(d.wifiNumber, 3);
});

test('the hint counts a number\'s devices by band, and is not a count of join lines', () => {
  const mon = house();
  mon.addEvents([join(1, '5 GHz'), join(1, '5 GHz', { ts: T0 - 99000 }), join(2, '5 GHz'), join(4, '2.4 GHz')], 'syslog');
  const n = numbers(mon);
  assert.deepEqual(n.find((w) => w.number === 2).seen, [{ band: '5 GHz', devices: 2 }]);
  assert.deepEqual(n.find((w) => w.number === 1).seen, [{ band: '2.4 GHz', devices: 1 }]);
});

test('a number whose devices were seen on more than one band shows each count', () => {
  const mon = house();
  mon.addEvents([join(1, '5 GHz'), join(2, '6 GHz'), join(3, '6 GHz')], 'syslog');
  assert.deepEqual(numbers(mon).find((w) => w.number === 2).seen, [{ band: '5 GHz', devices: 1 }, { band: '6 GHz', devices: 2 }]);
});

test('the hint changes no device\'s band, and a forged join sets nothing', () => {
  const mon = house();
  const before = JSON.stringify(mon.snapshot(T0).devices.map((d) => [d.id, d.conn]));
  const bandsBefore = JSON.stringify(mon.bands());
  mon.addEvents([join(1, '6 GHz'), join(2, '6 GHz'), join(4, '5 GHz')], 'syslog');
  const snap = mon.snapshot(T0);
  assert.equal(JSON.stringify(snap.devices.map((d) => [d.id, d.conn])), before);
  assert.equal(JSON.stringify(mon.bands()), bandsBefore);
  assert.ok(snap.router.wifiNumbers.every((w) => w.band === null)); // no number got a band from the log
  // Things a forger might try: a title that names a band, a made-up band, a band on another kind of event, a device the router does not list, a cabled device.
  const quiet = house();
  quiet.addEvents([
    { ts: T0 - 1000, kind: 'wifi-join', mac: mac(1), title: 'Made-up device joined 5 GHz Wi-Fi' },
    { ts: T0 - 2000, kind: 'wifi-join', mac: mac(2), title: 'x', band: '9 GHz' },
    { ts: T0 - 3000, kind: 'wifi-leave', mac: mac(3), title: 'y', band: '5 GHz' },
    { ts: T0 - 4000, kind: 'wifi-join', mac: '02:00:00:00:00:99', title: 'z', band: '5 GHz' },
    { ts: T0 - 5000, kind: 'wifi-join', mac: mac(5), title: 'w', band: '5 GHz' },
  ], 'syslog');
  for (const w of numbers(quiet)) assert.equal(w.seen, undefined, 'number ' + w.number);
});

test('the log reader keeps the band a join named, from the radio, and none when the radio is unknown', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const line = (i) => 'Dec 10 12:00:00 wlceventd: wlceventd_proc_event(722): ' + i + ': Assoc 02:00:00:00:00:01, status: Successful (0), rssi:-52';
  assert.equal(parseLine(line('eth6'), { now, bands: { eth6: '5 GHz' } }).band, '5 GHz');
  assert.equal(parseLine(line('eth6.1'), { now, bands: { eth6: '6 GHz' } }).band, '6 GHz');
  assert.equal(parseLine(line('eth9'), { now, bands: { eth6: '5 GHz' } }).band, undefined);
});

async function routerPage(mon) {
  const snap = JSON.parse(JSON.stringify(mon.snapshot(T0)));
  return (await loadPage(PAGE, { hash: '#network/router', answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
}

test('the Wi-Fi numbers card lists each number\'s devices, escaped, with the hint and the word unverified', async () => {
  const mon = house([{ mac: mac(6), name: '<b>Made Up Evil</b>', conn: 'Wi-Fi', online: true, wifiNumber: 1 }]);
  mon.addEvents([join(1, '5 GHz'), join(2, '5 GHz'), join(4, '2.4 GHz'), join(3, '6 GHz')], 'syslog');
  const html = await routerPage(mon);
  const at = html.indexOf('Which band is each Wi-Fi number?');
  assert.ok(at >= 0);
  const card = html.slice(at, html.indexOf('</section>', at));
  assert.match(card, /Wi-Fi number 1<\/b>: 2 devices/); // the count of the names listed under it
  assert.match(card, /Made Up Tablet/); assert.match(card, /Made Up TV, Made Up Phone, Made Up Desk|Made Up Desk/);
  assert.match(card, /&lt;b&gt;Made Up Evil&lt;\/b&gt;/); assert.doesNotMatch(card, /<b>Made Up Evil/);
  assert.match(card, /Number 1 \(from the router's log, not checked against the router itself\): 1 of its devices was seen joining 2\.4 GHz\./);
  assert.match(card, /Number 2 \(from the router's log, not checked against the router itself\): its devices were seen joining 5 GHz \(2 devices\) and 6 GHz \(1 device\), so this number cannot be told from the log yet\./);
  assert.match(card, /The router has more than one 6 GHz radio; the log cannot say which one\./);
  assert.doesNotMatch(card, /disagrees/);
  assert.match(card, /"2": "5 GHz"/);
});

test('with no join seen there is no hint, and the sheet says the band is not set', async () => {
  const mon = house();
  const html = await routerPage(mon);
  assert.doesNotMatch(html, /seen joining/);
  const snap = JSON.parse(JSON.stringify(mon.snapshot(T0)));
  const page = await loadPage(PAGE, { hash: '#now', answers: { 'api/snapshot': snap, 'api/session': HERE, 'api/device': { id: idOf(1), hours: 24, bucketSec: 60, unit: 'bytes per second', points: [], days: [], events: [] } } });
  await page.click({ dev: snap.devices.find((d) => d.mac === mac(1)).id });
  assert.match(page.el('sheet').innerHTML, /Wi-Fi number 2\. Which band that is has not been set\./);
});

test('once a band is set the sheet shows the band and not the number sentence', async () => {
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  mon.onRouterClients(readAppGet({ get_clientlist: { a: { mac: mac(1), isWL: '2', isOnline: '1', rssi: '-60' } } }, { wlBands: { 2: '5 GHz' } }).clients, T0);
  const snap = JSON.parse(JSON.stringify(mon.snapshot(T0)));
  const page = await loadPage(PAGE, { hash: '#now', answers: { 'api/snapshot': snap, 'api/session': HERE, 'api/device': { id: snap.devices[0].id, hours: 24, bucketSec: 60, unit: 'bytes per second', points: [], days: [], events: [] } } });
  await page.click({ dev: snap.devices[0].id });
  const sheet = page.el('sheet').innerHTML;
  assert.match(sheet, /5 GHz Wi-Fi/); assert.doesNotMatch(sheet, /has not been set/);
});

test('get_overview does not pass the log hint to the AI helper, even with a forged join', async () => {
  const mon = house();
  mon.addEvents([join(1, '6 GHz')], 'syslog'); // one forged line for a real device
  assert.ok(numbers(mon).find((w) => w.number === 2).seen, 'the page still has the hint');
  const out = JSON.parse(await runTool('get_overview', {}, { snapshot: () => mon.snapshot(T0) }));
  assert.deepEqual(out.router.wifiNumbers.map((w) => w.number), [1, 2]); // the numbers and counts stay
  assert.doesNotMatch(JSON.stringify(out), /seen|6 GHz.{0,20}devices/);
});

test('a device the admin page stops listing, is offline, is cabled or is another reader\'s is not listed or counted under its number', async () => {
  const mon = house();
  mon.addEvents([join(1, '5 GHz'), join(2, '5 GHz'), join(3, '5 GHz')], 'syslog');
  assert.equal(numbers(mon).find((w) => w.number === 2).seen[0].devices, 3);
  mon.onRouterClients([1, 2].map((n) => ({ mac: mac(n), conn: 'Wi-Fi', online: true, wifiNumber: 2 })), T0); // device 3 is no longer listed
  assert.equal(mon.snapshot(T0).devices.find((d) => d.mac === mac(3)).wifiNumber, null);
  assert.equal(numbers(mon).find((w) => w.number === 2).seen[0].devices, 2);
  mon.onRouterClients([{ mac: mac(1), conn: 'Wi-Fi', online: false, wifiNumber: 2 }, { mac: mac(2), conn: 'Wired', online: true }], T0); // 1 offline, 2 now cabled
  assert.equal(numbers(mon).find((w) => w.number === 2).seen, undefined);
  const html = await routerPage(mon);
  assert.doesNotMatch(html.slice(html.indexOf('Which band is each Wi-Fi number?')), /Made Up Phone|Made Up TV/);
});

test('a number lists at most 12 names and says how many more', async () => {
  const mon = house(Array.from({ length: 14 }, (_, i) => ({ mac: '02:00:00:00:01:' + String(i).padStart(2, '0'), name: 'Made Up Box ' + i, conn: 'Wi-Fi', online: true, wifiNumber: 1 })));
  const html = await routerPage(mon);
  const card = html.slice(html.indexOf('Which band is each Wi-Fi number?'));
  assert.match(card, /Wi-Fi number 1<\/b>: 15 devices/); assert.match(card, /and 3 more/);
  assert.equal((card.match(/Made Up Box/g) || []).length, 12);
});
