// A new device is named right from its alert on the Now screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage } from './helpers/page.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const NOON = new Date(2026, 11, 14, 12, 0, 0).getTime();

test('the alert for a new device offers "Name it" first, and other alerts do not', async () => {
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const fresh = snap.alerts.find((a) => a.kind === 'new-device');
  assert.ok(fresh, 'the sample house has a new device');
  snap.alerts.push({ id: 'made-up', severity: 'notice', kind: 'heavy-upload', ts: NOON, device: fresh.device, title: 'Made up', detail: 'Made up.' });
  const html = (await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } })).html();
  const want = `data-nameit="${fresh.device}">Name it</button><button class="btn sm" data-dev="${fresh.device}">Open the device</button>`;
  assert.equal(html.split(want).length - 1, 1, 'once, on the new device alert only');
});

// Several new devices on the same box: one note that says how many. Made-up data only.
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0); const MIN = 60e3;
const mac = (n) => '02:00:00:00:00:0' + n; const id = (n) => 'm-02000000000' + n;
const onWifi = (n) => ({ mac: mac(n), ip: '192.168.1.8' + n, band: 5, rssi: -50, txBytes: 1, rxBytes: 1 });
const PHONE = { mac: mac(9), name: 'Made Up Phone', ip: '192.168.50.21', conn: '5 GHz', rssi: -60, online: true };
function house(store = new Store()) {
  const clock = { t: T0 }; const m = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store, now: () => clock.t });
  m.learnUntil = 0; // past the learning time, so a new device is news
  const read = (gateway, router = [PHONE]) => { m.onGateway({ ports: [], wifiClients: gateway.map(onWifi) }, clock.t); m.onRouterClients(router, clock.t, 'web'); m.sample(clock.t); };
  const notes = () => m.snapshot(clock.t).alerts.filter((a) => a.kind === 'new-device');
  return { m, clock, read, notes, store };
}

test('several new devices on one box are one note that says how many; one alone reads as before', () => {
  const { m, clock, read, notes, store } = house();
  read([1, 2, 3, 4]);
  assert.deepEqual(notes().map((a) => a.title).sort(), ['4 devices you have not named joined on the gateway', 'A device you have not named joined on the router']);
  const many = notes().find((a) => a.devices); const one = notes().find((a) => !a.devices);
  assert.deepEqual(many.devices, [1, 2, 3, 4].map(id)); assert.equal(many.device, null); assert.equal(many.ts, T0); assert.equal(many.severity, 'notice'); assert.equal(many.acked, false);
  assert.equal(many.detail, 'Unnamed device on 5 GHz (4 of them). Name them if you know them.', 'devices that read the same are said once, with how many');
  assert.equal(one.id, 'new:' + id(9)); assert.equal(one.device, id(9)); assert.equal(one.detail, 'Made Up Phone on 5 GHz. It uses a private Wi-Fi address, which phones and tablets do by default. Name it if you know it.');
  // the note is steady from one look to the next, whatever the devices are doing, and is a different note once the devices on it change
  clock.t += MIN; read([4, 3, 2, 1]); assert.deepEqual(notes().find((a) => a.devices), many);
  m.rename(id(2), 'Hall Lamp');
  const three = notes().find((a) => a.devices); assert.equal(three.title, '3 devices you have not named joined on the gateway'); assert.deepEqual(three.devices, [1, 3, 4].map(id)); assert.notEqual(three.id, many.id);
  assert.equal(three.detail, 'Unnamed device on 5 GHz (3 of them). Name them if you know them.');
  // a device with a name of its own is said by it, and past three kinds of words the rest are only counted
  m.onGatewayDevices([{ mac: mac(1), name: 'Made Up Speaker' }]); read([1, 3, 4]);
  assert.equal(notes().find((a) => a.devices).detail, 'Made Up Speaker on 5 GHz, Unnamed device on 5 GHz (2 of them). Name them if you know them.');
  m.onGatewayDevices([{ mac: mac(1), name: 'Made Up Speaker' }, { mac: mac(3), name: 'Made Up Printer' }, { mac: mac(4), name: 'Made Up Camera' }]); clock.t += MIN; read([1, 3, 4, 5, 6]);
  assert.equal(notes().find((a) => a.devices).detail, 'Made Up Speaker on 5 GHz, Made Up Printer on 5 GHz, Made Up Camera on 5 GHz and 2 more. Name them if you know them.');
  // with the new-device notes switched off there is none
  m.cfg.alerts.off = { 'new-device': true }; assert.equal(notes().length, 0); m.cfg.alerts.off = {};
  store.close();
});

test('"I know these devices" on the one note ends it for each device on it, and for no other', () => {
  const { m, clock, read, notes, store } = house();
  read([1, 2, 3]);
  const seen = notes().find((a) => a.devices);
  // a press on a note that has changed since the page drew it dismisses nothing: the device that joined meanwhile was never shown
  clock.t += MIN; read([1, 2, 3, 4]); m.ack(seen.id);
  const now = notes().find((a) => a.devices); assert.equal(now.title, '4 devices you have not named joined on the gateway'); assert.equal(now.acked, false);
  m.ack(now.id);
  assert.deepEqual(notes().map((a) => a.id), ['new:' + id(9)], 'the router\'s one is still there');
  const devices = m.snapshot(clock.t).devices; for (const n of [1, 2, 3, 4]) assert.equal(devices.find((d) => d.id === id(n)).isNew, false);
  // each device was dismissed by itself, so one that joins later is a note of its own and the others do not come back, after a restart too
  clock.t += MIN; read([1, 2, 3, 4, 5]);
  assert.deepEqual(notes().map((a) => a.id).sort(), ['new:' + id(5), 'new:' + id(9)]);
  const again = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store, now: () => clock.t });
  again.onGateway({ ports: [], wifiClients: [1, 2, 3, 4, 5].map(onWifi) }, clock.t);
  assert.deepEqual(again.snapshot(clock.t).alerts.filter((a) => a.kind === 'new-device').map((a) => a.id).sort(), ['new:' + id(5), 'new:' + id(9)]);
  store.close();
});

test('a press on the note as an older page drew it dismisses no other devices, also when as many are on it and they joined in the same read', () => {
  const { m, read, notes, store } = house();
  read([1, 2, 3]); m.rename(id(3), 'Hall Lamp');
  const old = notes().find((a) => a.devices); assert.deepEqual(old.devices, [1, 2].map(id));
  m.rename(id(1), 'Desk Lamp'); m.rename(id(3), ''); // one named and one no longer named since: as many as before, and the newest joined when the newest did before
  const now = notes().find((a) => a.devices); assert.deepEqual(now.devices, [2, 3].map(id)); assert.deepEqual([now.title, now.ts], [old.title, old.ts]);
  assert.notEqual(now.id, old.id, 'the id says which devices are on the note');
  m.ack(old.id); assert.deepEqual(notes().find((a) => a.devices), now, 'device 3 was never on the note that was pressed');
  store.close();
});

test('the page draws the one note with a button for each device on it, and one press to say they are known', async () => {
  const { m, clock, read, store } = house();
  read([1, 2, 3, 4]); m.rename(id(3), 'Hall Lamp'); read([1, 2, 3, 4]); // a named device is no longer new
  m.onGatewayDevices([{ mac: mac(1), name: 'Made Up Speaker' }]); read([1, 2, 3, 4]);
  const snap = JSON.parse(JSON.stringify(m.snapshot(clock.t))); const many = snap.alerts.find((a) => a.devices);
  const page = await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap, 'api/ack': (body) => { m.ack(body.id); return { ok: true }; } } });
  const html = page.html(); const row = html.slice(html.indexOf('3 devices you have not named joined on the gateway')); const acts = row.slice(0, row.indexOf('</div></div></div>'));
  assert.equal(html.split('you have not named joined on the gateway').length - 1, 1, 'said once');
  // two with the same name are numbered, so no two buttons read alike
  assert.match(acts, new RegExp(`<button class="btn sm" data-dev="${id(1)}">Made Up Speaker</button><button class="btn sm" data-dev="${id(2)}">Unnamed device 1</button><button class="btn sm" data-dev="${id(4)}">Unnamed device 2</button>`));
  assert.doesNotMatch(acts, /Name it<|Open the device<|I know this device</);
  assert.match(acts, new RegExp(`data-ack="${many.id}">I know these devices</button>`));
  // the press reaches the monitor with the note's own id, and that ends it
  await page.click({ ack: many.id });
  assert.deepEqual(page.calls.filter((c) => c.url === 'api/ack').map((c) => c.body.id), [many.id]);
  assert.equal(m.snapshot(clock.t).alerts.some((a) => a.devices), false);
  store.close();
});
