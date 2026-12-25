import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wifiDrops, KEEPS } from '../src/wifi-drops.js';

const T = Date.UTC(2026, 0, 10, 12); const MIN = 60e3; const range = { from: T - 7 * 86400e3, to: T };
const leave = (min, device = 'd-a', count = 1) => ({ ts: T - min * MIN, kind: 'wifi-leave', device, count });
const join = (min, device = 'd-a', band) => ({ ts: T - min * MIN, kind: 'wifi-join', device, ...(band ? { band } : {}) });

test('nothing heard gives no report; joins and leaves with no repeat offender give an empty list', () => {
  assert.equal(wifiDrops([], range), null);
  assert.equal(wifiDrops([{ ts: T, kind: 'dhcp', device: 'd-a' }, leave(9e5)], range), null); // other kinds, and events outside the stretch
  assert.deepEqual(wifiDrops([leave(60), join(59)], range).devices, []);
});

test('a device that left and came back three times is listed, newest time first', () => {
  const r = wifiDrops([leave(300), join(299), leave(200), join(198), leave(100), join(99)], range);
  assert.equal(KEEPS, 3);
  assert.deepEqual(r.devices, [{ id: 'd-a', drops: 3, last: T - 100 * MIN, times: [T - 100 * MIN, T - 200 * MIN, T - 300 * MIN] }]);
});

test('going away is not a drop-off: a leave with no join inside five minutes does not count', () => {
  const r = wifiDrops([leave(300), join(200), leave(190), join(100), leave(90), join(1), leave(0.5)], range);
  assert.deepEqual(r.devices, []);
});

test('a device that chose to leave, like a phone going to sleep, is not counted', () => {
  const own = (min) => ({ ...leave(min), detail: 'Disassociated because sending station is leaving (or has left) BSS (8)' });
  assert.deepEqual(wifiDrops([own(300), join(299), own(200), join(198), own(100), join(99)], range).devices, []);
  const lost = (min) => ({ ...leave(min), detail: 'Disassociated due to inactivity (4)' });
  assert.equal(wifiDrops([lost(300), join(299), lost(200), join(198), own(150), join(149), lost(100), join(99)], range).devices[0].drops, 3);
});

test('a burst kept as one event with a count is counted in full', () => {
  const r = wifiDrops([leave(60, 'd-a', 4), join(48)], range); // four leaves in ten minutes, back after the last
  assert.equal(r.devices[0].drops, 4);
  assert.equal(wifiDrops([leave(60, 'd-a', 4)], range).devices[0].drops, 3); // never came back after the last one
});

test('a change of band is not a drop-off, in either order the router writes it', () => {
  const after = [1, 2, 3].flatMap((k) => [join(k * 100, 'd-a', '5 GHz'), leave(k * 100 - 50), join(k * 100 - 50 - 0.05, 'd-a', '6 GHz')]);
  assert.deepEqual(wifiDrops(after, range).devices, []);
  const before = [1, 2, 3].flatMap((k) => [join(k * 100, 'd-a', '6 GHz'), leave(k * 100 - 0.05)]);
  assert.deepEqual(wifiDrops(before, range).devices, []);
});

test('the device with the most drop-offs comes first', () => {
  const three = (d, base) => [0, 1, 2].flatMap((k) => [leave(base + k * 20, d), join(base + k * 20 - 1, d)]);
  const r = wifiDrops([...three('d-a', 100), ...three('d-b', 500), leave(900, 'd-b'), join(899, 'd-b')], range);
  assert.deepEqual(r.devices.map((d) => [d.id, d.drops]), [['d-b', 4], ['d-a', 3]]);
});

test('the page draws the list on Activity: five rows, the rest behind a button, and nothing without a report', async () => {
  const { fileURLToPath } = await import('node:url');
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const { loadPage } = await import('./helpers/page.js');
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime();
  const open = async (wifiDrops) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
    if (wifiDrops) snap.wifiDrops = wifiDrops; else delete snap.wifiDrops;
    return loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  };
  assert.ok(!(await open(null)).html().includes('class="card drops"'));
  const stretch = { from: NOON - 7 * 86400e3, to: NOON };
  assert.match((await open({ ...stretch, devices: [] })).html(), /Dropping off Wi-Fi, last 7 days<\/span><\/h2><p class="muted" style="margin:0">No device kept dropping off\.<\/p>/);
  const ids = ['d-speaker', 'd-bell', 'd-plug', 'd-tv', 'd-ipad', 'd-iphone', 'd-gone'];
  const page = await open({ ...stretch, devices: ids.map((id, i) => ({ id, drops: 20 - i, last: NOON - 3600e3, times: [1, 2, 26, 50].map((h) => NOON - h * 3600e3) })) });
  const card = () => page.html().match(/<section class="card drops">.*?<\/section>/)[0];
  assert.equal(card().split('data-dev=').length - 1, 5);
  assert.match(card(), /<b>Bedroom speaker<\/b><small>Last: Today, 11:00\s?AM<\/small><\/span><span class="num">20 times<\/span>/);
  assert.match(card(), /Show all 7/); assert.match(card(), /live log, which is not checked/);
  page.click({ tbl: 'alldrops' });
  assert.equal(card().split('data-dev=').length - 1, 6); assert.match(card(), /A device no longer listed/); assert.match(card(), /Show fewer/);
});

test('the app puts the list on a reading from the events already saved, and leaves it off when there are none', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join: path } = await import('node:path');
  const { createApp } = await import('../src/app.js'); const { Store } = await import('../src/store.js'); const { DEFAULTS } = await import('../src/config.js');
  const build = (events) => {
    const home = mkdtempSync(path(tmpdir(), 'netmon-drops-')); const store = new Store();
    events.forEach((e, i) => store.putEvent({ id: `e-${i}`, source: 'syslog', unverified: true, severity: 'info', title: 'x', ...e }));
    const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false } });
    return { home, app: createApp({ config, store, now: () => T, sources: {}, secrets: { read: () => null, has: () => false } }) };
  };
  const none = build([{ ts: T - MIN, kind: 'dhcp', device: 'd-a' }]);
  try { await none.app.start(); assert.equal('wifiDrops' in none.app.snapshot(), false); } finally { await none.app.stop(); rmSync(none.home, { recursive: true, force: true }); }
  const some = build([leave(300), join(299), leave(200), join(198), leave(100), join(99), leave(9e5)]);
  try { await some.app.start(); assert.deepEqual(some.app.snapshot().wifiDrops.devices.map((d) => [d.id, d.drops]), [['d-a', 3]]); } finally { await some.app.stop(); rmSync(some.home, { recursive: true, force: true }); }
});
