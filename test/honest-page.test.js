// An honest page when the router is rarely or never read: every time from an old look carries its day, moment-in-time figures leave
// after a day, a remembered or heard-only device never shows a speed of zero, every screen reads right with no look at all, and the
// 30-minute charts carry on after a restart with the unsaved steps left as gaps. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { answer } from '../src/analyst.js';
import { dayKey } from '../src/alerts.js';
import { runTool } from '../src/tools.js';
import { loadPage } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const NOW = Date.UTC(2026, 11, 10, 18, 31, 0);
const MIN = 60e3; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const MODEL = 'Made Up Router 9';
const cfg = () => ({ ...merge(DEFAULTS, { router: { model: MODEL } }), home: '/nonexistent' });
const mac = (n) => '02:00:00:00:00:0' + n;
const id = (n) => 'm-02000000000' + n;
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dayWord = (ts) => new Date(ts).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); // the same call the page makes, so the time zone does not matter
const FACTS = { cpuPct: 6, memPct: 41, uptimeDays: 12, wan: 'up', firmware: '3.0.0.6.102_made_up', bands: { wl0: '2.4 GHz', wl1: '5 GHz' } };
const LIST = [
  { mac: mac(1), name: 'Made Up TV', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true },
  { mac: mac(2), name: 'Made Up Phone', ip: '192.168.50.12', conn: '2.4 GHz', rssi: -70, online: true },
  { mac: mac(3), name: 'Made Up Console', ip: '192.168.50.13', conn: 'Wired', online: true },
];
const gatewayOn = (mon, ts) => mon.onGateway({ ports: [], wifiClients: [{ mac: '02:00:00:00:0b:01', ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, ts);

const opened = [];
function cleanup() { while (opened.length) { const { store, folder } = opened.pop(); try { store.close(); } catch { /* already closed */ } rmSync(folder, { recursive: true, force: true }); } }
const fresh = () => { const folder = mkdtempSync(join(tmpdir(), 'honest-page-')); return { folder, file: join(folder, 'history.db') }; };
function open(folder, file, now) {
  const store = new Store(file); opened.push({ store, folder });
  let t = now; const m = new Monitor({ config: cfg(), store, now: () => t }); m.at = (x) => { t = x; };
  return m;
}
/**
 * A house where the router was read once, `lookAgo` before NOW (null: never), and the monitor started again at NOW with the live log and the gateway on.
 * `heard` is a list of [device number, how long before NOW the live log heard it joining]. The first run's store is closed before the second opens.
 */
function world({ lookAgo = null, facts = FACTS, list = LIST, heard = [], usage = [] } = {}) {
  const { folder, file } = fresh();
  opened.push({ store: { close() {} }, folder }); // so the folder is removed even when no store was opened on it
  if (lookAgo != null) {
    const s1 = new Store(file); const m1 = new Monitor({ config: cfg(), store: s1, now: () => NOW - lookAgo });
    m1.onRouterClients(list, NOW - lookAgo, 'web'); if (facts) m1.onRouterInfo(facts, NOW - lookAgo);
    m1.sample(NOW - lookAgo + 10e3); m1.flush();
    for (const [n, down, up] of usage) s1.putUsage(dayKey(NOW), id(n), down, up); // what a device was measured at today, before the router stopped being read
    s1.close();
  }
  const m = open(folder, file, NOW);
  m.way('syslog', 'ok', 'Listening for the router log'); gatewayOn(m, NOW);
  for (const [n, ago] of heard) m.hear('wifi-join', mac(n), NOW - ago, { band: '5 GHz' });
  return m;
}
const snapOf = (mon) => JSON.parse(JSON.stringify(mon.snapshot(NOW)));
async function page(mon, hash, prefs = { style: 'plain' }) {
  return loadPage(PAGE, { hash, prefs, answers: { 'api/snapshot': snapOf(mon), 'api/session': HERE } });
}
const text = (html) => stripTags(html, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').replace(/&amp;/g, '&');
const SCREENS = ['#now', '#devices', '#network/gateway', '#network/router', '#network/pc', '#activity'];
const BAD = /Invalid Date|undefined|NaN|\bnull\b/;
// The words the page gives a look time: the clock for today, "yesterday at" or the day name and "at" for another day. Worked out by the calendar, in whatever zone the test runs in.
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const lookWords = (ts, now = NOW) => (sameDay(ts, now) ? '' : sameDay(ts, new Date(new Date(now).setDate(new Date(now).getDate() - 1))) ? 'yesterday at ' : dayWord(ts) + ' at ') + clock(ts);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- C1: every look time carries its day ----

test('a look from two days ago: every worded look time on each screen carries the day', async () => {
  try {
    const lookAt = NOW - 2 * DAY; const m = world({ lookAgo: 2 * DAY, heard: [[9, 5 * MIN]] });
    const want = dayWord(lookAt) + ' at ' + clock(lookAt);
    for (const hash of SCREENS) {
      const t = text((await page(m, hash)).html());
      for (const x of t.matchAll(/(?:as of|last full look|last read|Last seen at the last full look,)\s+(\S+(?:\s+\S+){0,4})/gi)) {
        assert.ok(!/^\d{1,2}:\d\d\s?[AP]M/i.test(x[1]), hash + ': a bare clock after a look word: ' + x[0]);
      }
    }
    const router = text((await page(m, '#network/router')).html());
    assert.ok(router.includes('Last full look ' + want + '.'), 'the line under the tabs');
    assert.ok(router.includes('Last full look ' + want + ': 3 devices'), 'the Devices on it tile');
    assert.ok(router.includes('As of the last full look, ' + want), 'the radios card');
    const now = text((await page(m, '#now')).html());
    assert.ok(now.includes('as of ' + want), 'chips and tiles of remembered devices');
    const p = await page(m, '#devices');
    assert.ok(text(p.html()).includes('Last seen at the last full look, ' + want), 'the Devices list rows');
    await p.click({ dev: id(1) });
    const sheet = text(p.el('sheet').innerHTML);
    assert.ok(sheet.includes('As of ' + want), 'the sheet tag'); assert.ok(sheet.includes('at the last full look, ' + want), 'the sheet sentence');
    const snap = snapOf(m);
    assert.ok(snap.brief.lines.join(' ').includes('were last read on ' + want), snap.brief.lines.join(' '));
    const a = answer('what is on the router', snap).text; assert.ok(a.includes('At the last full look, on ' + want), a);
    assert.ok(answer('who is online', snap).text.includes('last read on ' + want));
    assert.ok(answer('what about Made Up TV', snap).text.includes('at the last full look, on ' + want));
  } finally { cleanup(); }
});

test('a look from 30 hours ago says yesterday or the day name, and a look from today reads as it did', async () => {
  try {
    const lookAt = NOW - 30 * HOUR; const m = world({ lookAgo: 30 * HOUR });
    const day = new Date(lookAt).toDateString() === new Date(NOW - DAY).toDateString() ? 'yesterday' : dayWord(lookAt);
    const t = text((await page(m, '#network/router')).html());
    assert.ok(t.includes('Last full look ' + day + ' at ' + clock(lookAt)), t.slice(0, 400));
    const td = world({ lookAgo: 10 * MIN });
    const t2 = text((await page(td, '#network/router')).html());
    assert.ok(t2.includes('Last full look ' + lookWords(NOW - 10 * MIN) + '.'), 'a look from today reads as the clock alone, from another day with its day');
    if (sameDay(NOW - 10 * MIN, NOW)) assert.doesNotMatch(t2, /yesterday/);
  } finally { cleanup(); }
});

// ---- C2: moment-in-time figures leave after a day ----

const FOUR = /Processor|Running for|Its internet link|Memory in use/;

test('a look 25 hours old: the four moment figures are gone from the picture, the page, the answers and the tools; model and firmware stay with the day', async () => {
  try {
    const m = world({ lookAgo: 25 * HOUR }); const lookAt = NOW - 25 * HOUR; const snap = snapOf(m);
    assert.deepEqual(snap.router.lastFacts, { firmware: FACTS.firmware });
    const t = text((await page(m, '#network/router')).html());
    assert.doesNotMatch(t, FOUR); assert.doesNotMatch(t, /12 days|41%/);
    const when = '(?:yesterday|' + esc(dayWord(lookAt)) + ') at ' + esc(clock(lookAt));
    assert.match(t, new RegExp('Model ' + esc(MODEL) + ' Firmware'), 'the model is the settings\' name, not dated');
    assert.match(t, new RegExp('Firmware ' + esc(FACTS.firmware) + ' ' + when), 'firmware marked with the day');
    assert.match(t, new RegExp('Radio bands 2\\.4 GHz, 5 GHz ' + when), 'bands marked with the day');
    const a = answer('what is on the router', snap).text; assert.doesNotMatch(a, /Processor|memory/i);
    const o = await runTool('get_overview', {}, { snapshot: () => snap }); const ro = JSON.parse(o).router; assert.equal(ro.lastFacts, undefined); for (const k of ['cpuPct', 'memPct', 'uptimeDays', 'wan']) assert.equal(ro[k] ?? null, null, k);
  } finally { cleanup(); }
});

test('a look 2 hours old: the four figures show, each marked with the time of the look', async () => {
  try {
    const m = world({ lookAgo: 2 * HOUR }); const snap = snapOf(m);
    assert.deepEqual(snap.router.lastFacts, { cpuPct: 6, memPct: 41, uptimeDays: 12, wan: 'up', firmware: FACTS.firmware });
    const t = text((await page(m, '#network/router')).html()); const c = (sameDay(NOW - 2 * HOUR, NOW) ? 'at ' : '') + lookWords(NOW - 2 * HOUR);
    assert.ok(t.includes('Running for 12 days ' + c), t); assert.ok(t.includes('Its internet link Up ' + c));
    assert.ok(t.includes('Memory in use 41% ' + c)); assert.ok(t.includes('Processor 6 % ' + c), t);
    assert.ok(snapOf(world({ lookAgo: 24 * HOUR - 1 })).router.lastFacts.cpuPct === 6, 'just under a day still shows');
  } finally { cleanup(); }
});

test('with no look at all there is no lastFacts, and the four figures are not on the page', async () => {
  try {
    const m = world({}); assert.equal(snapOf(m).router.lastFacts, undefined);
    assert.doesNotMatch(text((await page(m, '#network/router')).html()), FOUR);
  } finally { cleanup(); }
});

test('while a reader that lists devices is ok, the router page is as it was', async () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file, NOW);
    m.onRouterClients(LIST, NOW, 'web'); m.onRouterInfo(FACTS, NOW); m.way('web', 'ok', 'Reading');
    const snap = snapOf(m); assert.equal(snap.router.listing, true); assert.equal(snap.router.lastFacts, undefined);
    const t = text((await page(m, '#network/router')).html());
    assert.ok(t.includes('Running for 12 days') && t.includes('Memory in use 41%') && t.includes('Processor'), t);
    assert.doesNotMatch(t, /12 days (?:at|yesterday)/);
  } finally { cleanup(); }
});

// ---- C3: no speed for a remembered or heard-only device ----

test('a remembered and a heard-only device have no speed, no zero total, and say so; the tools give null', async () => {
  try {
    const m = world({ lookAgo: 3 * HOUR, heard: [[9, 5 * MIN]] }); const snap = snapOf(m);
    const rem = snap.devices.find((d) => d.id === id(1)); const ho = snap.devices.find((d) => d.heardOnly);
    assert.ok(rem.stale && ho);
    for (const hash of ['#now', '#devices', '#network/router']) {
      const html = (await page(m, hash)).html(); let seen = 0;
      for (const x of html.matchAll(/<button class="(?:dchip stale|win l0 stale|li)"[^]*?<\/button>/g)) {
        if (!/stale|Made Up|Not checked/.test(x[0])) continue;
        seen++; assert.doesNotMatch(text(x[0]), /\bbps\b|kbps|Mbps|B\/s/, hash + ': ' + text(x[0]));
      }
      assert.ok(seen > 0, hash + ': the remembered devices are drawn');
    }
    const p = await page(m, '#devices');
    for (const d of [rem, ho]) {
      await p.click({ dev: d.id });
      const sheet = text(p.el('sheet').innerHTML);
      assert.doesNotMatch(sheet, /\bbps\b|kbps|Mbps/); assert.doesNotMatch(sheet, /Traffic, last|Coming in|Show numbers/);
      assert.equal(sheet.split('Speed for this device is not known while the router is not being read.').length - 1, 1, 'said once: ' + sheet);
      assert.match(sheet, /In today\s+–\s+Out today\s+–/);
    }
    const list = JSON.parse(await runTool('list_devices', {}, { snapshot: () => snap }));
    const mine = list.filter((x) => x.id === rem.id || x.id === ho.id); assert.equal(mine.length, 2);
    for (const d of mine) { assert.equal(d.in_now, null); assert.equal(d.out_now, null); assert.equal(d.rate_measured, false); assert.equal(d.in_today, null); assert.equal(d.out_today, null); }
    const one = JSON.parse(await runTool('get_device', { device: 'Made Up TV' }, { snapshot: () => snap }));
    assert.equal(one.in_now, null); assert.equal(one.out_now, null); assert.equal(one.rate_measured, false);
    assert.doesNotMatch(JSON.stringify(mine), /0 bps|0 B/);
    assert.doesNotMatch(answer('what is Made Up TV doing', snap).text, /bps|pulled|sent 0/);
    for (const q of ['who is using the most', 'who is sending the most upload']) assert.doesNotMatch(answer(q, snap).text, /Made Up|0 bps/, q);
    assert.doesNotMatch(answer('how much today', snap).text, /Made Up \w+ \((?:0 B|–)\)/);
  } finally { cleanup(); }
});

// ---- A3: no router read ever made ----

const forbidden = (t, where) => {
  assert.doesNotMatch(t, BAD, where); assert.doesNotMatch(t, /as of\s*(?:[.,;:·]|$)/i, where + ': an "as of" with no time');
  assert.doesNotMatch(t, /last (?:full look|read),?\s*[.;:·]/i, where);
};

test('no look and nothing heard: every screen and answer reads right', async () => {
  try {
    const m = world({}); const snap = snapOf(m);
    for (const hash of SCREENS) forbidden(text((await page(m, hash)).html()), hash);
    const router = text((await page(m, '#network/router')).html());
    assert.ok(router.includes('Never read'), router); assert.doesNotMatch(router, /Last full look|\d+ devices? on it/);
    assert.doesNotMatch(router, FOUR); assert.match(router, /Firmware Not read yet/); assert.match(router, /Radio bands Not read yet/);
    const a = answer('what is on the router', snap).text; forbidden(a, 'router answer');
    assert.match(a, /has never been read, so I cannot say what is on it/); assert.doesNotMatch(a, /\d+ devices? on it/);
    const w = answer('who is online', snap).text; forbidden(w, 'who'); assert.doesNotMatch(w, /last read/);
    forbidden(answer('what is Made Up TV doing', snap).text, 'one device'); forbidden(snap.brief.headline + ' ' + snap.brief.lines.join(' '), 'brief');
    assert.doesNotMatch(text((await page(m, '#devices')).html()), /not read now/);
  } finally { cleanup(); }
});

test('no look and two devices heard in the live log: they are said to be heard, never counted', async () => {
  try {
    const m = world({ heard: [[8, 4 * MIN], [9, 2 * MIN]] }); const snap = snapOf(m);
    assert.equal(snap.router.heardDevices, 2);
    for (const hash of SCREENS) forbidden(text((await page(m, hash)).html()), hash);
    const router = text((await page(m, '#network/router')).html());
    assert.match(router, /Heard in the live log, not checked against the router/);
    assert.doesNotMatch(router, /\d+ devices? on it|Last full look/); assert.doesNotMatch(router, FOUR);
    const now = text((await page(m, '#now')).html()); assert.match(now, /heard in the live log/); assert.doesNotMatch(now, /as of/i);
    assert.match(now, /The live log has heard 2 devices, not checked\./); assert.match(now, /Never read yet/);
    const devs = text((await page(m, '#devices')).html()); assert.match(devs, /Not checked/); assert.doesNotMatch(devs, /Last seen at the last full look/);
    const a = answer('what is on the router', snap).text; forbidden(a, 'router answer');
    assert.match(a, /never been read/); assert.match(a, /heard 2 devices on it, which is not checked/); assert.doesNotMatch(a, /At the last full look/);
    const w = answer('who is online', snap).text; forbidden(w, 'who'); assert.doesNotMatch(w, /Made Up|last read/);
    const heardName = snap.devices.find((d) => d.heardOnly).name; forbidden(answer('what about ' + heardName, snap).text, 'one device');
  } finally { cleanup(); }
});

test('a look from three days ago and one device heard since: the look is dated, the heard device is not counted', async () => {
  try {
    const m = world({ lookAgo: 3 * DAY, heard: [[9, 5 * MIN]] }); const snap = snapOf(m); const want = dayWord(NOW - 3 * DAY) + ' at ' + clock(NOW - 3 * DAY);
    for (const hash of SCREENS) forbidden(text((await page(m, hash)).html()), hash);
    const router = text((await page(m, '#network/router')).html());
    assert.ok(router.includes('Last full look ' + want + ': 3 devices'), router); assert.ok(text((await page(m, '#now')).html()).includes('The live log has heard 1 device, not checked.'));
    assert.doesNotMatch(router, FOUR);
    const a = answer('what is on the router', snap).text; forbidden(a, 'router');
    assert.ok(a.includes('At the last full look, on ' + want + ', it had 3 devices on it.'), a); assert.match(a, /heard 1 device on it, which is not checked/);
    const w = answer('who is online', snap).text; forbidden(w, 'who'); assert.ok(w.includes('last read on ' + want), w);
    const now = text((await page(m, '#now')).html()); assert.ok(now.includes('as of ' + want)); assert.match(now, /heard in the live log/);
  } finally { cleanup(); }
});

// ---- D5: the 30-minute charts carry on after a restart ----

/** Saved steps for the last 10 minutes, except a 5 minute hole from 3 to 8 minutes before NOW; 'inside' on every second step. */
function savedHouse(link = ['internet']) {
  const { folder, file } = fresh(); const step = 10e3; const T = Math.floor(NOW / step) * step;
  const s1 = new Store(file); opened.push({ store: s1, folder });
  for (let k = 0; k <= 60; k++) {
    const ago = k * step; if (ago >= 3 * MIN && ago < 8 * MIN) continue;
    for (const l of link) s1.putSample(T - ago, l, 1000 + k, 200 + k);
    if (k % 2 === 0) s1.putSample(T - ago, 'inside', 7000, 0);
  }
  s1.close();
  return { folder, file, step, T };
}

test('after a restart the history holds the saved steps, the unsaved ones are null, and the table shows a dash for them', async () => {
  try {
    const { folder, file, step, T } = savedHouse();
    const s2 = new Store(file); opened.push({ store: s2, folder }); const reads = []; const real = s2.samples.bind(s2); s2.samples = (...a) => { reads.push(a[0]); return real(...a); };
    const m = new Monitor({ config: cfg(), store: s2, now: () => NOW });
    assert.deepEqual(reads.sort(), ['gwwifi', 'inside', 'internet', 'pc', 'router'], 'one query for each series, no more');
    const h = m.snapshot(NOW).history; const N = h.series.internet.down.length; assert.equal(N, 180);
    const at = (ago) => N - 1 - ago / step; const val = (ago) => h.series.internet.down[at(ago)];
    assert.equal(val(0), 1000); assert.equal(h.series.internet.up[at(0)], 200);
    assert.equal(val(2 * MIN), 1000 + 12); assert.equal(val(8 * MIN + step), 1000 + 49);
    for (let ago = 3 * MIN; ago < 8 * MIN; ago += step) assert.equal(val(ago), null, 'hole at ' + ago);
    for (let ago = 10 * MIN + step; ago < 30 * MIN; ago += step) assert.equal(val(ago), null, 'before the first saved step');
    assert.equal(h.series.inside.down[at(0)], 7000); assert.equal(h.series.inside.down[at(step)], null, 'inside is saved only while measured');
    assert.ok(h.series.router.down.every((v) => v === null), 'nothing saved for a link: unknown, not zero');
    assert.equal(h.end, T);
    const link = m.snapshot(NOW).links.find((l) => l.id === 'internet'); assert.equal(link.spark.length, 30); assert.equal(link.spark[29], 1000);
    const snap = JSON.parse(JSON.stringify(m.snapshot(NOW)));
    const p = await loadPage(PAGE, { hash: '#network/gateway', charts: ['internet'], answers: { 'api/snapshot': snap, 'api/session': HERE } });
    await p.click({ tbl: 'internet' });
    const html = p.chartEls[0].innerHTML;
    const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td><td class="num">([^<]*)<\/td><td class="num">([^<]*)<\/td>/g)];
    assert.equal(rows.length, 10); assert.equal(rows[0][1], 'Now');
    assert.ok(rows.filter((r) => r[2] === '–' && r[3] === '–').length >= 5, 'dashes for the unknown steps: ' + html);
    assert.ok(rows.some((r) => /bps/.test(r[2])), 'and the saved ones show');
    assert.doesNotMatch(html, BAD);
  } finally { cleanup(); }
});

test('the 30-minute chart is drawn with a gap where steps are unknown, and so are the sparklines', async () => {
  try {
    const { folder, file } = savedHouse();
    const m = open(folder, file, NOW); const snap = JSON.parse(JSON.stringify(m.snapshot(NOW)));
    const p = await loadPage(PAGE, { hash: '#network/gateway', charts: ['internet'], answers: { 'api/snapshot': snap, 'api/session': HERE } });
    const svg = p.chartEls[0].innerHTML;
    assert.ok(svg.includes('<svg') && !BAD.test(svg), svg.slice(0, 300));
    assert.ok((svg.match(/M[\d.]+ [\d.]+L/g) || []).length >= 1, 'a drawn line: ' + svg.slice(0, 300));
    const pathOf = (s) => (s.match(/d="(M[^"]*)"/g) || []).filter((d) => !/Z/.test(d));
    assert.ok(pathOf(svg).some((d) => (d.match(/M/g) || []).length >= 2), 'the line starts again after the hole');
    // the sparklines on the Now screen carry the same gap
    const now = (await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
    const sparks = [...now.matchAll(/<svg class="spark2?"[^>]*>[^]*?<\/svg>/g)].map((x) => x[0]); assert.ok(sparks.length > 0);
    assert.ok(sparks.some((x) => /d="M(?:[2-9]\d)\./.test(x)), 'the sparkline starts late: the unknown steps are not drawn');
    assert.ok(sparks.every((x) => !/d=""/.test(x)), 'no empty line is drawn for a series with nothing known');
    for (const x of sparks) assert.doesNotMatch(x, /NaN|undefined/);
  } finally { cleanup(); }
});

// ---- the second round of review ----

test('a restored history keeps its values at their saved steps when the first sample comes, in the same step or the next', () => {
  try {
    for (const later of [1000, 9000, 12000]) {
      const { folder, file } = fresh(); const step = 10e3; const T = Math.floor(NOW / step) * step; const savedAt = T - 5 * MIN;
      const s1 = new Store(file); s1.putSample(savedAt, 'internet', 4242, 77); s1.putSample(savedAt, 'inside', 9000, 0); s1.close();
      const m = open(folder, file, NOW);
      m.sample(NOW + later);
      const h = m.snapshot(NOW + later).history; const N = h.series.internet.down.length;
      const idx = N - 1 - (h.end - savedAt) / step;
      assert.equal(h.series.internet.down[idx], 4242, 'internet at +' + later); assert.equal(h.series.internet.up[idx], 77);
      assert.equal(h.series.inside.down[idx], 9000, 'inside at +' + later);
      assert.equal(h.end, later < 10e3 ? T : T + 10e3);
      if (later === 9000) { m.sample(NOW + 9500); assert.equal(m.snapshot(NOW + 9500).history.series.internet.down[idx], 4242, 'a second sample in the same step'); }
    }
  } finally { cleanup(); }
});

test('steps never measured are null, not zero: between the start and the first sample, and after a late timer', () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file, NOW); const step = 10e3;
    // The PC is read, so its link and the internet figure are known; the router's cable and the gateway's Wi-Fi are not (nothing has answered for them), and a link not measured yet is null, not zero.
    m.onPc({ ts: NOW, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
    m.sample(NOW + 35e3);
    let h = m.snapshot(NOW + 35e3).history; let N = h.series.internet.down.length;
    for (const l of ['internet', 'pc']) {
      const d = h.series[l].down; assert.equal(typeof d[N - 1], 'number', l + ' the measured step'); assert.ok(d.slice(0, N - 1).every((v) => v === null), l + ': the steps before it are not known');
    }
    for (const l of ['router', 'gwwifi', 'inside']) assert.ok(h.series[l].down.every((v) => v === null), l + ': not measured yet (inside: no gateway count yet), so never a number');
    m.at(NOW + 36e3 + 6 * step); m.onPc({ ts: NOW, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] }); // read again: a reading older than its wait is not known any more
    m.sample(NOW + 36e3 + 6 * step); // a timer that came late: the steps skipped are not known
    h = m.snapshot(NOW + 96e3).history; N = h.series.internet.down.length;
    assert.equal(typeof h.series.internet.down[N - 1], 'number');
    // The first sample was at NOW + 30 s and this one is at NOW + 90 s: steps 2 to 6 back from this one were skipped, and step 7 back is the first sample.
    for (let k = 2; k <= 6; k++) assert.equal(h.series.internet.down[N - k], null, 'skipped step ' + k);
    assert.equal(typeof h.series.internet.down[N - 7], 'number', 'the first sample is step 7 back');
    for (const l of ['router', 'gwwifi', 'inside']) assert.ok(h.series[l].down.every((v) => v === null), l + ' is still null after the late timer');
    assert.equal(m.snapshot(NOW + 96e3).totals.todayDown, 0); // nothing read the nulls as a total
  } finally { cleanup(); }
});

test('an old router reading raises no alert and gives no sentence: 30 hours, nothing; 2 hours, with its time', () => {
  try {
    const liveDown = { ts: NOW - MIN, kind: 'wan-down', severity: 'notice', title: 'A made-up title', detail: 'A made-up detail' };
    for (const wan of ['down', 'up']) {
      const old = world({ lookAgo: 30 * HOUR, facts: { ...FACTS, wan } }); const s = snapOf(old);
      assert.equal(s.alerts.filter((a) => a.kind === 'wan-down').length, 0, 'no alert from a 30-hour-old reading (' + wan + ')');
      assert.doesNotMatch(s.brief.headline, /needs a look/);
      old.addEvents([liveDown], 'syslog');
      const card = snapOf(old).alerts.find((a) => a.kind === 'wan-down');
      assert.ok(card && card.severity === 'warn', 'the live log alone is a yellow card'); assert.doesNotMatch(card.detail, /own reading/); assert.match(card.detail, /Nothing else has reported it/);
      cleanup();
    }
    const young = world({ lookAgo: 2 * HOUR, facts: { ...FACTS, wan: 'down' } }); const a = snapOf(young).alerts.find((x) => x.kind === 'wan-down');
    assert.equal(a.title, "The router's internet link was down when it was last read"); assert.equal(a.severity, 'warn', 'a reading from 2 hours ago is not news about now');
    assert.equal(a.id, 'wan:router:' + dayKey(NOW - 2 * HOUR), 'the day of the reading'); assert.match(snapOf(young).brief.headline, /^One thing needs a look: the router's internet link was down when it was last read\.$/);
    assert.ok(a.detail.includes(clock(NOW - 2 * HOUR)), a.detail); assert.match(a.detail, /last reading/);
    const up = world({ lookAgo: 2 * HOUR, facts: { ...FACTS, wan: 'up' } }); up.addEvents([liveDown], 'syslog');
    const c = snapOf(up).alerts.find((x) => x.kind === 'wan-down'); assert.match(c.detail, /own reading/); assert.ok(c.detail.includes(clock(NOW - 2 * HOUR)), c.detail);
    // a reading from another day says the day too
    const day = world({ lookAgo: 20 * HOUR, facts: { ...FACTS, wan: 'down' } }); const d = snapOf(day).alerts.find((x) => x.kind === 'wan-down');
    assert.match(d.detail, sameDay(NOW - 20 * HOUR, NOW) ? new RegExp('at ' + esc(clock(NOW - 20 * HOUR))) : /(?:yesterday|on [A-Z][a-z]{2}, [A-Z][a-z]{2} \d+) at /, d.detail);
  } finally { cleanup(); }
});

test('"who used the most today": no empty list, and a device measured today and now only remembered keeps its total (its speed stays unknown)', async () => {
  try {
    const m = world({ lookAgo: 3 * HOUR }); const snap = snapOf(m);
    const only = { ...snap, devices: snap.devices.filter((d) => d.stale) };
    const a = answer('how much data today', only).text; assert.doesNotMatch(a, /Biggest users/); assert.doesNotMatch(a, /: \.|\( *\)/); assert.match(a, /^So far today: /);
    const w = world({ lookAgo: 3 * HOUR, usage: [[1, 5e6, 1e6]] }); const s = snapOf(w); const tv = s.devices.find((d) => d.id === id(1));
    assert.equal(tv.stale, true); assert.equal(tv.todayDown, 5e6); assert.equal(tv.todayUp, 1e6); assert.equal(tv.hasRate, false); assert.equal(tv.down, 0);
    assert.equal(s.devices.find((d) => d.id === id(2)).todayDown, null, 'a remembered device with no measured total stays null');
    assert.match(answer('how much data today', s).text, /Biggest users: .*Made Up TV \(5\.0 MB\)/);
    assert.doesNotMatch(answer('how much data today', s).text, /Made Up Phone/);
    const one = JSON.parse(await runTool('get_device', { device: 'Made Up TV' }, { snapshot: () => s }));
    assert.equal(one.in_today, '5.0 MB'); assert.equal(one.in_now, null); assert.equal(one.rate_measured, false);
    const p = await page(w, '#devices'); await p.click({ dev: id(1) });
    const sheet = text(p.el('sheet').innerHTML); assert.match(sheet, /In today 5\.0 MB Out today 1\.0 MB/); assert.doesNotMatch(sheet, /bps/);
  } finally { cleanup(); }
});

test('yesterday is the calendar day, also around a daylight-saving change (New York, just after midnight following the spring change)', async () => {
  const was = process.env.TZ; process.env.TZ = 'America/New_York';
  try {
    assert.equal(new Date(Date.UTC(2026, 6, 1, 12)).getHours(), 8, 'this machine knows the New York zone');
    const now = Date.UTC(2026, 2, 9, 4, 30); // 12:30 AM on 9 March, EDT; the day before had 23 hours
    const look = Date.UTC(2026, 2, 8, 16, 0); // noon on 8 March
    assert.equal(new Date(now).getDate(), 9); assert.equal(new Date(look).getDate(), 8);
    const m = world({ lookAgo: 3 * HOUR }); const snap = snapOf(m);
    snap.ts = now; snap.router.lastLook = look; for (const d of snap.devices) if (d.stale) d.lastLook = look; snap.brief = { headline: 'x', lines: [], by: 'built-in' };
    const p = await loadPage(PAGE, { hash: '#network/router', prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } });
    const t = text(p.html()); assert.ok(t.includes('Last full look yesterday at 12:00 PM'), t.slice(0, 300));
    assert.ok(answer('what is on the router', snap).text.includes('yesterday at 12:00 PM'), answer('what is on the router', snap).text);
  } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; cleanup(); }
});

test('with no look at all the tools give the look counts as null, not 0', async () => {
  try {
    const m = world({}); const s = snapOf(m); assert.equal(s.router.lastLook, null); assert.equal(s.router.lastLookDevices, null); assert.equal(s.router.lastLookShown, null);
    const o = JSON.parse(await runTool('get_overview', {}, { snapshot: () => s })).router; assert.equal(o.lastLook, null); assert.equal(o.lastLookDevices, null); assert.equal(o.lastLookShown, null);
    const w = world({ lookAgo: 3 * HOUR }); assert.equal(snapOf(w).router.lastLookDevices, 3);
  } finally { cleanup(); }
});
