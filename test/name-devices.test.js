// Naming devices: which ones need a name from the owner, and how devices that share a name are told apart until they have one. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { labelDevices, makerOnly } from '../src/device-names.js';
import { createDemo } from '../src/sources/demo.js';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { answer } from '../src/analyst.js';
import { loadPage } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0);
const MIN = 60e3;
const mac = (n) => '02:00:00:00:00:' + n.toString(16).padStart(2, '0');
const id = (n) => 'm-' + mac(n).replace(/:/g, '');
const dev = (over) => ({ firstSeen: 100, named: false, ...over });

test('a name that is only a maker\'s is told from a real one', () => {
  for (const n of ['Samsung', 'apple', 'Espressif Inc', 'Espressif Inc.', 'Made Up Gadgets Co., Ltd.', 'LG Electronics']) assert.equal(makerOnly(n), true, n);
  for (const n of ['Made Up Tablet', 'Kitchen TV', 'iPad', 'Unnamed device', '', null]) assert.equal(makerOnly(n), false, String(n));
  assert.equal(makerOnly('Made Up Works', 'made up works'), true); // what the router said made it
});

test('twins are numbered by first seen, then id, and a lone name is left alone', () => {
  const list = [
    dev({ id: 'c', name: 'Made Up Tablet', listed: 'Made Up Tablet', firstSeen: 300 }),
    dev({ id: 'b', name: 'Made Up Tablet', listed: 'Made Up Tablet', firstSeen: 200 }),
    dev({ id: 'a', name: 'made up tablet', listed: 'made up tablet', firstSeen: 300 }),
    dev({ id: 'd', name: 'Made Up TV', listed: 'Made Up TV' }),
  ];
  const labels = labelDevices(list);
  assert.deepEqual(list.map((d) => d.name), ['Made Up Tablet 3', 'Made Up Tablet 1', 'made up tablet 2', 'Made Up TV']);
  assert.deepEqual(list.map((d) => d.needsName === true), [true, true, true, false]);
  assert.deepEqual(labels.get('b'), { from: 'Made Up Tablet', to: 'Made Up Tablet 1' });
  assert.equal(labels.has('d'), false);
  for (const d of list) { assert.equal('listed' in d, false); assert.equal('named' in d, false); }
  // the same list in another order gives the same numbers
  const again = [dev({ id: 'a', name: 'x', listed: 'Made Up Tablet', firstSeen: 300 }), dev({ id: 'c', name: 'x', listed: 'Made Up Tablet', firstSeen: 300 }), dev({ id: 'b', name: 'x', listed: 'Made Up Tablet', firstSeen: 200 })];
  labelDevices(again);
  assert.deepEqual(again.map((d) => d.name), ['Made Up Tablet 2', 'Made Up Tablet 3', 'Made Up Tablet 1']);
});

test('only unnamed twins are counted: the numbers close up, and one left on its own shows its plain name', () => {
  const list = [
    dev({ id: 'a', name: 'Made Up Tablet', listed: 'Made Up Tablet', firstSeen: 1 }),
    dev({ id: 'b', name: 'Den tablet', listed: 'Made Up Tablet', firstSeen: 2, named: true }),
    dev({ id: 'c', name: 'Made Up Tablet', listed: 'Made Up Tablet', firstSeen: 3 }),
  ];
  labelDevices(list);
  assert.deepEqual(list.map((d) => d.name), ['Made Up Tablet 1', 'Den tablet', 'Made Up Tablet 2']);
  assert.deepEqual(list.map((d) => [d.named === true, d.needsName === true]), [[false, true], [true, false], [false, true]]);
  const two = [dev({ id: 'a', name: 'Den tablet', listed: 'Made Up Tablet', firstSeen: 1, named: true }), dev({ id: 'b', name: 'Made Up Tablet', listed: 'Made Up Tablet', firstSeen: 2 })];
  const labels = labelDevices(two);
  assert.equal(two[1].name, 'Made Up Tablet'); assert.equal(two[1].needsName, true); assert.equal(labels.size, 0); // still asks for a name
});

test('a maker\'s name and "Unnamed device" need a name; this computer never does; "Unnamed device" gets no number', () => {
  const list = [
    dev({ id: 'a', name: 'Samsung', listed: 'Samsung' }),
    dev({ id: 'b', name: 'Unnamed device', listed: 'Unnamed device' }),
    dev({ id: 'c', name: 'Unnamed device', listed: 'Unnamed device' }),
    dev({ id: 'e', name: 'Made Up Works', listed: 'Made Up Works', maker: 'Made Up Works' }),
    dev({ id: 'f', name: 'Den lamp', listed: 'Samsung', named: true }),
    dev({ id: 'd-pc', name: 'Made Up Desk' }),
    dev({ id: 'g', name: 'Made Up Desk', listed: 'Made Up Desk', self: true }),
    dev({ id: 'h', name: 'Made Up Desk', listed: 'Made Up Desk' }),
  ];
  const labels = labelDevices(list);
  assert.deepEqual(list.map((d) => d.name), ['Samsung', 'Unnamed device', 'Unnamed device', 'Made Up Works', 'Den lamp', 'Made Up Desk', 'Made Up Desk', 'Made Up Desk']);
  assert.deepEqual(list.map((d) => d.needsName === true), [true, true, true, true, false, false, false, false]);
  assert.equal(labels.size, 0);
});

function house() {
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  m.onRouterClients([
    { mac: mac(1), name: 'Made Up Tablet', ip: '192.168.50.21', conn: '5 GHz', rssi: -50, online: true },
    { mac: mac(2), name: 'Made Up TV', ip: '192.168.50.22', conn: '5 GHz', rssi: -52, online: true },
  ], T0, 'web');
  m.onRouterClients([
    { mac: mac(1), name: 'Made Up Tablet', ip: '192.168.50.21', conn: '5 GHz', rssi: -50, online: true },
    { mac: mac(2), name: 'Made Up TV', ip: '192.168.50.22', conn: '5 GHz', rssi: -52, online: true },
    { mac: mac(3), name: 'Made Up Tablet', ip: '192.168.50.23', conn: '2.4 GHz', rssi: -70, online: true },
    { mac: mac(4), name: 'Samsung', ip: '192.168.50.24', conn: '2.4 GHz', rssi: -66, online: true },
    { mac: mac(5), ip: '192.168.50.25', conn: 'Wired', online: true },
  ], T0 + MIN, 'web');
  m.sample(T0 + MIN + 10e3);
  // one event each for the twins, worded with the name they share, as the monitor words a join
  for (const n of [1, 3]) m.addEvents([{ ts: T0 + MIN + n * 1000, kind: 'wifi-join', severity: 'info', mac: mac(n), title: 'Made Up Tablet joined 5 GHz Wi-Fi', as: 'Made Up Tablet' }], 'router');
  return m;
}
const byId = (snap) => Object.fromEntries(snap.devices.map((d) => [d.id, d]));

test('the monitor numbers twins in the snapshot and marks who needs a name', () => {
  const m = house(); const snap = m.snapshot(T0 + 2 * MIN); const d = byId(snap);
  assert.equal(d[id(1)].name, 'Made Up Tablet 1'); assert.equal(d[id(3)].name, 'Made Up Tablet 2'); // first seen first
  assert.equal(d[id(2)].name, 'Made Up TV'); assert.equal(d[id(4)].name, 'Samsung'); assert.equal(d[id(5)].name, 'Unnamed device');
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => d[id(n)].needsName === true), [true, false, true, true, true]);
  for (const x of snap.devices) { assert.equal('listed' in x, false); assert.equal('named' in x, false); }
  // the helper and the events read with the same names
  const who = answer('who is online?', snap).text;
  assert.match(who, /Made Up Tablet 1/); assert.match(who, /Made Up Tablet 2/);
  assert.ok(snap.events.some((e) => e.device === id(3) && e.title.startsWith('Made Up Tablet 2 ')), 'an event about a twin says which twin');
  assert.equal(answer('what is made up tablet 2 doing?', snap).refs[0], id(3));
});

test('a name the owner gives wins everywhere, and the twin left over shows its plain name', () => {
  const m = house();
  m.rename(id(1), 'Den tablet'); m.rename(id(4), 'Hall lamp');
  const snap = m.snapshot(T0 + 2 * MIN); const d = byId(snap);
  assert.equal(d[id(1)].name, 'Den tablet'); assert.equal(d[id(1)].named, true); assert.equal(d[id(1)].needsName, undefined);
  assert.equal(d[id(3)].name, 'Made Up Tablet'); assert.equal(d[id(3)].needsName, true);
  assert.equal(d[id(4)].name, 'Hall lamp'); assert.equal(d[id(4)].needsName, undefined);
  assert.ok(snap.events.some((e) => e.device === id(1) && e.title.startsWith('Den tablet ')), 'the event reads with the given name');
  assert.ok(!snap.events.some((e) => e.device === id(1) && /Made Up Tablet/.test(e.title)));
  assert.match(answer('who is online?', snap).text, /Den tablet/);
  const text = JSON.stringify({ alerts: snap.alerts, brief: snap.brief, gap: snap.routerGap });
  assert.doesNotMatch(text, /Samsung/); // nothing worded from the devices still uses the old name
  // taking the name away puts the number back
  m.rename(id(1), '');
  assert.equal(byId(m.snapshot(T0 + 2 * MIN))[id(1)].name, 'Made Up Tablet 1');
});

test('the twins keep their numbers when the router is no longer being read', () => {
  const m = house();
  m.way('web', 'error', 'Nothing new'); m.sample(T0 + 10 * MIN);
  const snap = m.snapshot(T0 + 10 * MIN); const d = byId(snap);
  assert.equal(snap.router.listing, false); assert.equal(d[id(1)].stale, true);
  assert.equal(d[id(1)].name, 'Made Up Tablet 1'); assert.equal(d[id(3)].name, 'Made Up Tablet 2');
  assert.equal(d[id(1)].needsName, true); assert.equal(d[id(2)].needsName, undefined);
  for (const x of snap.devices) { assert.equal('listed' in x, false); assert.equal('named' in x, false); }
  m.rename(id(1), 'Den tablet');
  const after = byId(m.snapshot(T0 + 10 * MIN));
  assert.equal(after[id(1)].name, 'Den tablet'); assert.equal(after[id(1)].named, true); assert.equal(after[id(3)].name, 'Made Up Tablet'); assert.equal(after[id(3)].needsName, true);
});

test('the sample house has twins and a maker\'s name, and behaves the same', () => {
  const start = Date.UTC(2026, 11, 12, 15, 0, 0);
  const h = createDemo({ start }); let snap = h.snapshot(start + MIN); let d = byId(snap);
  assert.equal(d['d-ipad'].name, 'iPad 1'); assert.equal(d['d-ipad2'].name, 'iPad 2');
  assert.deepEqual(snap.devices.filter((x) => x.needsName).map((x) => x.id).sort(), ['d-ipad', 'd-ipad2', 'd-new', 'd-plug']);
  assert.equal(d['d-pc'].needsName, undefined);
  assert.ok(snap.events.some((e) => e.device === 'd-ipad' && e.title.startsWith('iPad 1 joined')));
  h.rename('d-ipad', 'Den tablet'); h.rename('d-plug', 'Hall lamp');
  snap = h.snapshot(start + MIN); d = byId(snap);
  assert.equal(d['d-ipad'].name, 'Den tablet'); assert.equal(d['d-ipad'].named, true); assert.equal(d['d-ipad2'].name, 'iPad');
  assert.deepEqual(snap.devices.filter((x) => x.needsName).map((x) => x.id).sort(), ['d-ipad2', 'd-new']);
  assert.ok(snap.events.some((e) => e.device === 'd-ipad' && e.title.startsWith('Den tablet joined')));
});

// The Devices screen with the "Unnamed" filter pressed, when there is one to press.
async function devicesPage(snap) {
  const page = await loadPage(PAGE, { hash: '#devices', answers: { 'api/snapshot': JSON.parse(JSON.stringify(snap)), 'api/session': HERE } });
  const first = page.html(); if (first.includes('data-devf="need"')) await page.click({ devf: 'need' });
  return { first, html: page.html() };
}
const cardOf = (html) => { const at = html.indexOf('<div class="need">'); return at < 0 ? null : html.slice(at); };

test('the Devices screen lists who needs a name, with hints, and each row opens the name box', async () => {
  const m = house(); m.rename(id(2), '<i>Made Up Evil</i>');
  const { first, html } = await devicesPage(m.snapshot(T0 + 2 * MIN)); const card = cardOf(html);
  assert.equal(cardOf(first), null, 'not on the screen until "Unnamed" is pressed');
  assert.match(first, /data-devf="all" aria-pressed="true">All <span class="c">5<\/span><\/button><button class="fchip" data-devf="need" aria-pressed="false">Unnamed <span class="c">4<\/span>/, 'second in the row');
  assert.match(first, /&lt;i&gt;Made Up Evil&lt;\/i&gt;/); assert.doesNotMatch(first, /<i>Made Up Evil/);
  assert.ok(card, 'the list is drawn');
  for (const n of [1, 3, 4, 5]) assert.ok(card.includes(`data-nameit="${id(n)}"`));
  assert.ok(!card.includes(`data-nameit="${id(2)}"`));
  assert.ok(card.indexOf('Made Up Tablet 1') < card.indexOf('Made Up Tablet 2'));
  assert.match(card, /online now · On the Wi-Fi router · 5 GHz Wi-Fi, strong signal · first seen/);
  assert.match(card, /2\.4 GHz Wi-Fi/); assert.match(card, /· cable ·/);
});

test('the Unnamed filter goes away once nothing needs a name', async () => {
  const m = house(); for (const [n, name] of [[1, 'Den tablet'], [3, 'Hall tablet'], [4, 'Hall lamp'], [5, 'Desk box']]) m.rename(id(n), name);
  const { html } = await devicesPage(m.snapshot(T0 + 2 * MIN));
  assert.equal(cardOf(html), null); assert.doesNotMatch(html, /data-devf="need"/); assert.match(html, /Hall tablet/);
});

test('pressing a row opens that device with the name box picked, and saving a number untouched saves no name', async () => {
  const m = house(); const snap = JSON.parse(JSON.stringify(m.snapshot(T0 + 2 * MIN)));
  const page = await loadPage(PAGE, { hash: '#devices', answers: { 'api/snapshot': snap, 'api/session': HERE, 'api/name': { ok: true } } });
  const box = page.el('devname'); let focused = 0; let picked = 0; box.focus = () => { focused++; }; box.select = () => { picked++; };
  await page.click({ nameit: id(3) });
  const sheet = page.el('sheet').innerHTML;
  assert.match(sheet, /id="devname" value="Made Up Tablet 2"/); assert.match(sheet, /no name of its own yet/);
  assert.equal(focused, 1); assert.equal(picked, 1);
  const sent = () => page.calls.filter((c) => JSON.stringify(c).includes('api/name')).length;
  box.value = 'Made Up Tablet 2'; await page.click({ savename: id(3) });
  assert.equal(sent(), 0, 'the number the page added is not saved as a name');
  box.value = 'Hall tablet'; await page.click({ savename: id(3) });
  assert.equal(sent(), 1);
  // opened the usual way, the name box is not picked
  await page.click({ dev: id(2) });
  assert.equal(focused, 1); assert.doesNotMatch(page.el('sheet').innerHTML, /no name of its own yet/);
});

test('a device only the live log has heard can be named: in the snapshot, in events about it, and after a restart', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'name-heard-')); const file = join(folder, 'h.db'); const open = [];
  t.after(() => { for (const s of open.splice(0)) { try { s.close(); } catch { /* already closed */ } } rmSync(folder, { recursive: true, force: true }); }); // stores closed before the folder goes
  const run = (now) => { const store = new Store(file); open.push(store); return { store, m: new Monitor({ config: cfg(), store, now: () => now }) }; };
  const heardAt = T0 - 5 * MIN;
  const a = run(T0);
  a.m.addEvents([{ ts: heardAt, kind: 'dhcp', severity: 'info', mac: mac(9), hostname: 'Made Up Speaker', title: 'Made Up Speaker was given its address', as: 'Made Up Speaker' }], 'syslog');
  const before = a.m.snapshot(T0).devices.find((d) => d.id === id(9));
  assert.equal(before.heardOnly, true); assert.equal(before.name, 'Made Up Speaker');
  assert.equal(a.m.knows(id(9)), true, 'a heard-only device can be named');
  assert.equal(a.m.knows(id(8)), false); assert.equal(a.m.knows('d-never-seen'), false); assert.equal(a.m.knows('d-pc'), true);
  a.m.rename(id(9), 'Porch speaker');
  const check = (m, why) => {
    const snap = m.snapshot(T0); const d = snap.devices.find((x) => x.id === id(9));
    assert.equal(d.name, 'Porch speaker', why); assert.equal(d.named, true, why); assert.equal(d.heardOnly, true, why); assert.equal(d.needsName, undefined, why);
    const mine = snap.events.filter((e) => e.device === id(9));
    assert.ok(mine.length > 0, why); for (const e of mine) assert.match(e.title, /^Porch speaker /, why);
  };
  check(a.m, 'right away');
  a.store.close(); open.splice(open.indexOf(a.store), 1);
  const b = run(T0);
  assert.equal(b.m.knows(id(9)), true); check(b.m, 'after a restart');
});

test('the name request is taken for a heard-only device and still refused for one never seen', async () => {
  const app = createApp({ config: { ...cfg(), pc: { ...cfg().pc, enabled: false }, gateway: { ...cfg().gateway, enabled: false } }, store: new Store(), now: () => T0 });
  try {
    app.monitor.addEvents([{ ts: T0 - 5 * MIN, kind: 'wifi-join', severity: 'info', mac: mac(9), title: 'Made-up join' }], 'syslog');
    const server = createServer(app, { port: 0, bind: '127.0.0.1' }); const port = await server.listen();
    try {
      const base = 'http://127.0.0.1:' + port;
      const post = (body) => fetch(base + '/api/name', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await post({ id: id(9), name: 'Porch speaker' })).status, 200);
      assert.equal((await post({ id: id(8), name: 'Ghost' })).status, 404);
      assert.equal(app.snapshot().devices.find((d) => d.id === id(9)).name, 'Porch speaker');
    } finally { await server.close(); }
  } finally { await app.stop(); }
});

test('the device list starts with five and offers the rest; a search shows every match', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const snap = createDemo({ start: T0 }).snapshot(T0); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const page = await loadPage(PAGE, { hash: '#devices', answers: { 'api/snapshot': snap, 'api/session': HERE } });
  const rows = () => page.html().split('class="li" data-dev=').length - 1;
  assert.equal(rows(), 5); assert.match(page.html(), new RegExp(`data-tbl="alldev" aria-expanded="false">Show all ${snap.devices.length}<`));
  await page.click({ tbl: 'alldev' }); assert.equal(rows(), snap.devices.length); assert.match(page.html(), /Show fewer/);
  await page.click({ tbl: 'alldev' }); assert.equal(rows(), 5);
});

test('every section of a Network page folds from its heading, and the page remembers it; programs start with five', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const snap = createDemo({ start: T0 }).snapshot(T0); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  snap.programs = Array.from({ length: 7 }, (_, i) => ({ name: 'madeup' + i, label: 'Made Up ' + i, desc: i ? 'Made Up ' + i : 'A made-up helper', conns: i + 1, remotes: i ? [{ host: 'example.com', what: 'secure web', conns: 1 }] : [] })).reverse();
  const page = await loadPage(PAGE, { hash: '#network/pc', prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } });
  const html = page.html();
  assert.equal(html.split('class="li" data-prog=').length - 1, 5); assert.match(html, /data-tbl="allprog" aria-expanded="false">Show all 7</);
  assert.equal(html.split('<small>Made Up').length - 1, 0, 'a name is not said twice');
  await page.click({ tbl: 'allprog' });
  const all = page.html();
  assert.match(all, /A made-up helper/); assert.match(all, />1<small>connection<\/small>/); assert.match(all, />1 place</); assert.match(all, />0 places</); assert.doesNotMatch(all, />1<small>connections/);
  const folds = all.split('data-fold="pc:').length - 1; assert.ok(folds >= 4, 'each section has a fold');
  await page.click({ fold: 'pc:l0' });
  const shut = page.html();
  assert.match(shut, /Programs talking right now<span class="n">\d+<\/span><button class="btn sm fold" data-fold="pc:l0" aria-expanded="false">Show<\/button><\/h2><\/section>/);
  assert.equal(shut.split('data-prog=').length - 1, 0); assert.equal(page.peek('localStorage.getItem("netmon.folds")'), '{"pc:l0":true}');
  await page.click({ fold: 'pc:l0' }); assert.equal(page.html().split('data-prog=').length - 1, 7); assert.equal(page.peek('localStorage.getItem("netmon.folds")'), '{}');
});

test('the one-box sample house measures only this computer, and never shows a gateway figure as zero', async () => {
  const { createDemo } = await import('../src/sources/demo.js');
  const now = Date.now(); const h = createDemo({ start: now }); const s = h.snapshot(now + 60e3, 1);
  assert.equal(s.boxes, 1); assert.deepEqual(s.devices.map((d) => d.id), ['d-pc']);
  assert.deepEqual(s.sources.map((x) => x.id), ['pc', 'router']); assert.equal(s.gatewayPorts.length, 0);
  for (const id of ['internet', 'router']) assert.equal(s.links.find((l) => l.id === id).known, false);
  assert.ok(s.events.every((e) => e.source === 'pc')); assert.ok(!/gateway/i.test(JSON.stringify(s.brief)));
  assert.equal(h.snapshot(now + 60e3).boxes, undefined); // the usual sample house is as it was
});

test('the monitor tells the page which boxes this house has and reads, and a day with nothing counted is not a zero', async () => {
  const { partsOf, Monitor } = await import('../src/monitor.js'); const { DEFAULTS, merge } = await import('../src/config.js'); const { Store } = await import('../src/store.js');
  const cfg = (over) => merge(DEFAULTS, over);
  assert.deepEqual(partsOf(cfg({})), { pc: 'on', gateway: 'on', router: 'on' });
  assert.deepEqual(partsOf(cfg({ pc: { enabled: false }, gateway: { enabled: false } })), { pc: 'off', gateway: 'off', router: 'on' });
  assert.deepEqual(partsOf(cfg({ layout: { boxes: 1, box: 'other' } })), { pc: 'on', gateway: 'none', router: 'unread' });
  assert.deepEqual(partsOf(cfg({ layout: { boxes: 1, box: 'att' } })), { pc: 'on', gateway: 'on', router: 'none' });
  const m = new Monitor({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false } }), store: new Store(':memory:'), now: () => Date.now() });
  const s = m.snapshot();
  assert.equal(s.brief.headline, 'Nothing is being read right now.'); assert.equal(s.totals.counted, 'none');
  assert.deepEqual(s.sources.filter((x) => x.chosen).map((x) => x.id), ['pc', 'gateway']);
});

test('a one-box house whose one computer is read: its own figures, and no word of a gateway that is not there', async () => {
  const { Monitor } = await import('../src/monitor.js'); const { DEFAULTS, merge } = await import('../src/config.js'); const { Store } = await import('../src/store.js'); const { answer } = await import('../src/analyst.js');
  let t = Date.now();
  const m = new Monitor({ config: merge(DEFAULTS, { layout: { boxes: 1, box: 'other' }, gateway: { enabled: false } }), store: new Store(), now: () => t });
  for (let i = 0; i < 4; i++) { t += 5000; m.onPc({ ts: t, host: 'den-pc', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 575e3, upBps: 30e3, programs: [], listeners: [] }); m.sample(t); }
  const s = m.snapshot(t);
  assert.equal(s.totals.counted, 'pc'); assert.ok(s.totals.todayDown > 0);
  assert.equal(s.sources.find((x) => x.id === 'router').note, 'A make the monitor cannot read yet');
  assert.match(s.brief.lines.join(' '), /4\.6 Mbps coming in and 240 kbps going out on this computer\./);
  for (const q of ['what is using the most', 'how is the internet', 'how much today']) assert.doesNotMatch(answer(q, s).text, /gateway/i, q);
  assert.doesNotMatch(JSON.stringify(s.brief), /gateway/i);
  const answers = { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': s };
  for (const hash of ['#now', '#devices', '#network/pc', '#network/router', '#alerts']) {
    const html = (await loadPage(PAGE, { hash, answers, prefs: { style: 'plain' } })).html();
    assert.doesNotMatch(html.replace(/<h2>What's new[\s\S]*$/, ''), /through the gateway|on the gateway|all ports|gateway wi-fi|not set up/i, hash);
  }
  assert.match((await loadPage(PAGE, { hash: '#now', answers, prefs: { style: 'plain' } })).html(), /The PC only/);
  // a phone remembered from before the gateway's reading was switched off is not this computer
  const phone = { ...s.devices[0], id: 'aa', self: false, name: 'Den phone', via: 'gateway', conn: 'Wi-Fi' };
  const page = await loadPage(PAGE, { hash: '#devices', answers: { ...answers, 'api/snapshot': { ...s, devices: [...s.devices, phone] } }, prefs: { style: 'plain' } });
  await page.click({ dev: 'aa' }); assert.match(page.el('sheet').innerHTML, /Through the gateway/);
  await page.click({ dev: 'd-pc' }); assert.match(page.el('sheet').innerHTML, /The computer the monitor runs on/);
});

test('a house with one ASUS router: this computer is behind it, so the house figure is what the router counts and holds this computer once', async () => {
  const { Monitor } = await import('../src/monitor.js'); const { DEFAULTS, merge } = await import('../src/config.js'); const { Store } = await import('../src/store.js'); const { answer } = await import('../src/analyst.js');
  let t = Date.now() - 60e3; const M = 125000; let rx = 1000; let tx = 1000;
  const m = new Monitor({ config: merge(DEFAULTS, { layout: { boxes: 1, box: 'asus' }, gateway: { enabled: false }, router: { host: '192.168.50.1' } }), store: new Store(), now: () => t });
  m.way('web', 'ok', 'Read'); m.source('router', 'ok', 'Read');
  // the router's list holds this computer too, under its adapter's address
  const step = (router = true) => { t += 10e3; rx += 50 * M * 10; tx += 3 * M * 10; if (router) { m.onRouterClients([{ mac: '02:00:00:00:00:01', ip: '192.168.50.21', name: 'Made Up TV', online: true, wired: true }, { mac: '02:00:00:00:00:09', ip: '192.168.50.20', name: 'DEN-PC', online: true, wired: true }], t); m.onRouterInfo({ wanRxBytes: rx, wanTxBytes: tx }, t); }
    m.onPc({ ts: t, host: 'den-pc', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 40 * M, upBps: M, programs: [], listeners: [], adapterMacs: ['02:00:00:00:00:09'] }); m.sample(t); return m.snapshot(t); };
  step(); let s = step(); for (let i = 0; i < 4; i++) s = step(); // 50 in for the whole house, of which this computer takes 40
  const net = s.links.find((l) => l.id === 'internet'); assert.equal(net.down, 50 * M); assert.equal(net.up, 3 * M); assert.equal(net.label, 'Internet');
  assert.equal(s.totals.todayDown, 50 * M * 50); assert.equal(s.totals.counted, 'internet'); assert.deepEqual(s.internet.inside, { known: false });
  assert.deepEqual([s.routerGap.down, s.routerGap.up], [10 * M, 2 * M]);
  assert.match(answer('who is online', s).text, /2 devices online\. On the router \(2\): [^.]*\.$/);
  for (const q of ['what is using the most', 'how is the internet', 'how much today', 'how is the router']) assert.doesNotMatch(answer(q, s).text, /gateway/i, q);
  assert.doesNotMatch(JSON.stringify([s.brief, net.note]), /gateway/i);
  const answers = { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': s };
  for (const style of ['plain', 'house']) {
    for (const hash of ['#now', '#devices', '#network/pc', '#network/router']) {
      const html = (await loadPage(PAGE, { hash, answers, prefs: { style } })).html();
      assert.doesNotMatch(html.replace(/<h2>What's new[\s\S]*$/, ''), /through the gateway|on the gateway|between the gateway|all ports|gateway wi-fi/i, `${style} ${hash}`);
    }
    const now = stripTags((await loadPage(PAGE, { hash: '#now', answers, prefs: { style } })).html(), '|').replace(/\|+/g, '|');
    assert.match(now, /Everything else\|1 device\|[^|]*\|?10\.0\|/, style);
  }
  for (let i = 0; i < 14; i++) s = step(false); // the router goes quiet: not known, never this computer alone shown as the house
  assert.equal(s.links.find((l) => l.id === 'internet').known, false); assert.doesNotMatch(JSON.stringify(s.brief), /gateway/i);
});

test('a house with one ASUS router: a laptop on its Wi-Fi, a restart, and what moves inside the house', async () => {
  const { Monitor } = await import('../src/monitor.js'); const { DEFAULTS, merge } = await import('../src/config.js'); const { Store } = await import('../src/store.js');
  const { answer, overnightLine } = await import('../src/analyst.js'); const { runTool } = await import('../src/tools.js');
  let t = new Date(2026, 5, 10, 9, 0, 0).getTime(); const M = 125000; let rx = 1000; let tx = 1000; let k = 0; let m; const store = new Store();
  const config = merge(DEFAULTS, { layout: { boxes: 1, box: 'asus' }, gateway: { enabled: false }, router: { host: '192.168.50.1' } });
  const boot = () => { m = new Monitor({ config, store, now: () => t }); m.source('pc', 'waiting', 'Starting'); m.way('web', 'waiting', 'Signing in'); k = 1; };
  // the router is read once a minute, this computer every ten seconds; the router gives no speed for each device
  const step = (pc, wan, router = true) => { t += 10e3; rx += wan[0] * M * 10; tx += wan[1] * M * 10;
    m.onPc({ ts: t, host: 'den-laptop', nic: { name: 'Wi-Fi', linkBps: 866e6, errors: 0, discards: 0, ip: '192.168.50.20' }, downBps: pc[0] * M, upBps: pc[1] * M, programs: [], listeners: [], adapterMacs: ['02:00:00:00:00:09'] });
    if (router && k % 6 === 0) { m.onRouterClients([{ mac: '02:00:00:00:00:02', ip: '192.168.50.22', name: 'Made Up Phone', online: true, conn: '5 GHz', rssi: -50, wifiNumber: 2 }, { mac: '02:00:00:00:00:09', ip: '192.168.50.20', name: 'DEN-LAPTOP', online: true, conn: '5 GHz', rssi: -81, wifiNumber: 2 }], t); m.onRouterInfo({ wanRxBytes: rx, wanTxBytes: tx }, t); m.way('web', 'ok', 'Read'); }
    k++; m.sample(t); return m.snapshot(t); };
  const net = (s) => s.links.find((l) => l.id === 'internet'); const run = (n, ...a) => { let s; for (let i = 0; i < n; i++) s = step(...a); return s; };
  const tool = async (s) => JSON.parse(await runTool('get_overview', {}, { snapshot: () => s }));

  boot(); let s = run(4, [40, 1], [50, 3]); // before the router's first answer this computer alone is not counted as the house
  assert.equal(net(s).known, false); assert.equal(s.totals.counted, 'none'); assert.match(answer('how much today', s).text, /nothing has been counted for the whole house\./); assert.equal((await tool(s)).links[0].label, 'Internet');
  s = run(14, [40, 1], [50, 3]); assert.equal(net(s).down, 50 * M); assert.equal(s.totals.counted, 'internet');
  const pc = s.devices.find((d) => d.id === 'd-pc'); assert.deepEqual([pc.conn, pc.rssi, pc.signal, pc.wifiNumber], ['5 GHz', -81, 'weak', 2]);
  assert.match(answer('den laptop', { ...s, devices: s.devices.map((d) => (d.id === 'd-pc' ? { ...d, name: 'Den laptop' } : d)) }).text, /on 5 GHz Wi-Fi with a weak signal/);
  assert.match(answer('what is using the most', s).text, /10\.0 Mbps of what is coming in is for devices on the router\. Speeds for each device there are not being read yet\./, 'a phone on Wi-Fi is not called cabled');
  assert.match(s.brief.lines.join(' '), /den-laptop is the busiest right now/); assert.doesNotMatch(s.brief.lines.join(' '), /of the incoming traffic/);
  const night = { bucketSec: 300, points: Array.from({ length: 84 }, (_, i) => ({ at: new Date(2026, 5, 9, 23, i * 5).toISOString(), in_avg: 1e6 })) };
  assert.match(overnightLine(s, night, { always: true }).text, /came in between 11 PM/);
  const answers = (x) => ({ 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': x });
  const now = async (x, style) => stripTags((await loadPage(PAGE, { hash: '#now', answers: answers(x), prefs: { style } })).html(), '|').replace(/\|+/g, '|');
  for (const style of ['plain', 'house']) assert.match(await now(s, style), /den-laptop\|5 GHz Wi-Fi at/, style);

  s = run(48, [100, 60], [20, 2]); // a copy to and from another computer at home, while the phone takes 20 from the internet
  assert.equal((await tool(s)).internet.inside_the_house, 'not known');
  assert.ok(!s.alerts.some((a) => a.kind === 'heavy-upload'), 'what stays in the house is not an upload to the internet');
  for (const style of ['plain', 'house']) assert.match(await now(s, style), /Everything else\|1 device\|–\| not known: this computer moves more/, style);
  s = run(48, [1, 60], [3, 62]); assert.match(s.alerts.find((a) => a.kind === 'heavy-upload').detail, /about 60\.0 Mbps/, 'a real one is still shown');

  boot(); s = run(4, [40, 1], [50, 3]); s = run(14, [40, 1], [50, 3]); assert.equal(s.totals.counted, 'internet', 'a restart does not make it a day counted in parts');
  boot(); s = run(24, [40, 1], [50, 3], false); assert.equal(net(s).down, 40 * M); assert.equal(s.totals.counted, 'part'); // the router never answers: after a few minutes, this computer alone, and said so
  assert.match(net(s).note, /Only this computer is measured/);
});

test('a saved router log is listed once: what the monitor kept of it is not added a second time', async () => {
  const { createDemo } = await import('../src/sources/demo.js');
  const now = Date.now(); const snap = createDemo({ start: now }).snapshot(now);
  const old = { ts: now - 9e6, source: 'log', kind: 'reboot', severity: 'notice', title: 'The router restarted (made up)', detail: '', count: 1 };
  const older = { ...old, ts: now - 99e6, title: 'An event the monitor no longer lists (made up)' };
  snap.events = [{ ...old, id: 'e-1' }, ...snap.events];
  let events = [], future = 0;
  const page = await loadPage(PAGE, { hash: '#activity', answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap, 'api/import-log': () => ({ lines: 2, recognised: 2, events, future }) } });
  await page.pickLog('a letter'); assert.match(page.html(), /No router events were found in that file/);
  future = 2; await page.pickLog('a log from a clock that runs ahead'); assert.match(page.html(), /dated later than now/); future = 0;
  events = [{ ...old, id: 'e-1' }, { ...older, id: 'e-2' }]; await page.pickLog('a log'); assert.doesNotMatch(page.html(), /No router events were found/);
  assert.equal(page.html().split(old.title).length - 1, 1); assert.equal(page.html().split(older.title).length - 1, 1);
  events = [{ ...old, id: 'e-3', title: 'Another one in that same second (made up)' }]; await page.pickLog('a log with two alike'); assert.match(page.html(), /Another one in that same second/);
  events = [{ ...old, id: 'e-1', title: 'It went on for longer (made up)', count: 5 }]; await page.pickLog('a newer log'); assert.match(page.html(), /It went on for longer/); // more than the monitor's own line says
  events = [{ ...old, id: 'e-1' }, { ...older, id: 'e-2' }]; await page.pickLog('a log'); assert.match(page.html(), /They are kept with the monitor's history\./); assert.doesNotMatch(page.html(), /data-clearimp/);
});

test('the switches for parts of the monitor are on the sample page only: on the settings screen, and asked once on the Now screen', async () => {
  const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
  const sample = await (await loadPage(SAMPLE, { hash: '#look', prefs: { style: 'plain' } })).html();
  assert.match(await (await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'plain' } })).html(), /Welcome\. Choose what this monitor does[\s\S]*data-pref="partsSeen"/);
  assert.doesNotMatch(await (await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'plain', partsSeen: 'yes' } })).html(), /Choose what this monitor does/, 'asked once');
  assert.match(sample, /Parts of the monitor/);
  assert.match(sample, /data-partsw="ask" checked>/);
  assert.doesNotMatch(sample, /data-partsw="pc"/, 'the readers sit behind "Show all"');
  const snap = createDemo().snapshot(Date.parse('2026-03-03T12:00:00Z'));
  const real = await (await loadPage(PAGE, { hash: '#look', prefs: { style: 'plain' }, answers: { 'api/snapshot': JSON.parse(JSON.stringify(snap)), 'api/session': { signedIn: true, here: true } } })).html();
  assert.doesNotMatch(real, /Parts of the monitor/, 'the real page changes no setting of the monitor from here');
});

test('a house with one ASUS router: what is left for the others is not told when it cannot be, and a missing sent count is not a zero', async () => {
  const { Monitor } = await import('../src/monitor.js'); const { DEFAULTS, merge } = await import('../src/config.js'); const { Store } = await import('../src/store.js'); const { answer } = await import('../src/analyst.js');
  const M = 125000; let t = Date.now() - 120e3; let rx = 1000; let tx = 1000; const store = new Store();
  const m = new Monitor({ config: merge(DEFAULTS, { layout: { boxes: 1, box: 'asus' }, gateway: { enabled: false }, router: { host: '192.168.50.1' } }), store, now: () => t });
  m.way('web', 'ok', 'Read'); m.source('router', 'ok', 'Read'); m.source('pc', 'ok', 'Read');
  const step = (pc, wan, sent = true) => { t += 10e3; rx += wan[0] * M * 10; tx += wan[1] * M * 10;
    m.onRouterClients([{ mac: '02:00:00:00:00:01', ip: '192.168.50.21', name: 'Made Up TV', online: true, wired: true }], t); m.onRouterInfo({ wanRxBytes: rx, wanTxBytes: sent ? tx : null, groups: { internet: { rxBytes: rx, ...(sent ? { txBytes: tx } : {}) }, wired: { rxBytes: tx, txBytes: rx } } }, t);
    if (pc) m.onPc({ ts: t, host: 'den-pc', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: pc[0] * M, upBps: pc[1] * M, programs: [], listeners: [], adapterMacs: ['02:00:00:00:00:09'] });
    m.sample(t); return m.snapshot(t); };
  const run = (n, ...a) => { let s; for (let i = 0; i < n; i++) s = step(...a); return s; }; const gap = (s) => [s.routerGap.down / M, s.routerGap.up / M];
  const card = async (s) => stripTags((await loadPage(PAGE, { hash: '#now', answers: { 'api/session': HERE, 'api/snapshot': s } })).html(), '|').replace(/\|+/g, '|');
  assert.deepEqual(gap(run(4, [40, 1], [50, 3])), [10, 2]);
  // a copy to a box at home: this computer sends 60 and the router counts 3 going out, so the 10 coming in may not be all of it either
  let s = run(3, [40, 60], [50, 3]); assert.deepEqual(gap(s), [0, 0]);
  assert.doesNotMatch(answer('what is using the most', s).text, /devices on the router\.|cabled/i); assert.doesNotMatch(await card(s), /not split by device yet|Cabled into the router/);
  assert.match(await card(s), /Everything else\|1 device\|–\| not known: this computer moves more than the router counts/);
  // this computer's own reading stops: what the router counts holds its share, so none of it is put down to the others
  s = run(4, [40, 1], [50, 3]); for (let i = 0; i < 40 && s.links.find((l) => l.id === 'pc').known !== false; i++) s = step(null, [50, 3]);
  assert.equal(s.links.find((l) => l.id === 'pc').known, false); assert.equal(s.links.find((l) => l.id === 'internet').down, 50 * M); assert.deepEqual(gap(s), [0, 0]);
  assert.match(await card(s), /Everything else\|[^|]*\|–\| not known: this computer is part of what the router counts/);
  assert.match(await card(s), /Busiest right now \|All devices\|No device has a speed to show right now\./);
  assert.match(answer('what is using the most', s).text, /^50\.0 Mbps is coming in and 3\.0 Mbps is going out, but which device that is for is not known right now\./, 'never "the network is quiet"');
  // a router answer with no sent count: the last whole reading stands until it is too old, and no zero is shown or saved
  s = run(4, [40, 1], [50, 3]); const from = t; s = run(3, [40, 1], [50, 3], false); assert.equal(s.links.find((l) => l.id === 'internet').up, 3 * M); assert.deepEqual(s.router.groups.map((g) => g.id), ['wired'], 'the internet port is left out, not shown as sending nothing');
  s = run(1, [40, 1], [50, 3]); assert.ok(s.router.groups.every((g) => g.up > 0 && g.down > 0), 'nor at the first whole answer after it');
  s = run(30, [40, 1], [50, 3], false); assert.equal(s.links.find((l) => l.id === 'internet').known, false); assert.ok(store.samples('internet', from + 1, t).every((r) => r.up > 0));
});
