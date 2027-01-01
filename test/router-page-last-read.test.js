// The router page after a restart, in the day-to-day state (live log and gateway on, the admin-page reader off):
// the router's own facts kept with the last look, the "last heard from" times, the radios counted by connection,
// and the words that say what is known. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { makeBrief, answer, routerGap } from '../src/analyst.js';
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
const at = (ts) => clock(ts).replace(/\s/g, '\\s');
const FACTS = { cpuPct: 6, memPct: 41, uptimeDays: 12, wan: 'up', firmware: '3.0.0.6.102_made_up' };
const LIST = [
  { mac: mac(1), name: 'Made Up TV', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true },
  { mac: mac(2), name: 'Made Up Phone', ip: '192.168.50.12', conn: '2.4 GHz', rssi: -70, online: true },
  { mac: mac(3), name: 'Made Up Console', ip: '192.168.50.13', conn: 'Wired', online: true },
  ...[4, 5, 6, 7].map((n) => ({ mac: mac(n), name: 'Made Up Five ' + n, ip: '192.168.50.2' + n, conn: '5 GHz', rssi: -60, online: true })),
];
const gatewayOn = (mon, ts) => mon.onGateway({ ports: [], wifiClients: [{ mac: '02:00:00:00:0b:01', ip: '192.168.1.80', band: 5, rssi: -50, txBytes: 1, rxBytes: 1 }] }, ts);

const opened = []; // every folder and Store made here, closed and removed once per test
function cleanup() { while (opened.length) { const { store, folder } = opened.pop(); store.close(); rmSync(folder, { recursive: true, force: true }); } }
function fresh() { const folder = mkdtempSync(join(tmpdir(), 'router-page-')); const file = join(folder, 'history.db'); return { folder, file }; }
function open(folder, file, now) {
  const store = new Store(file); opened.push({ store, folder });
  let t = now; const m = new Monitor({ config: cfg(), store, now: () => t }); m.at = (x) => { t = x; };
  return m;
}
/**
 * One run reads the router at T0 (facts as given), one minute passes, and it stops. A second run starts `later` after T0, with the live log
 * listening and the gateway being read, as in the house day to day. A Store cannot be removed while open, so the first run's is closed first.
 */
function restarted({ later = 10 * MIN, list = LIST, facts = FACTS, events = [] } = {}) {
  const { folder, file } = fresh();
  const s1 = new Store(file); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 });
  m1.onRouterClients(list, T0, 'web'); if (facts) m1.onRouterInfo(facts, T0);
  if (events.length) m1.addEvents(events, 'syslog');
  m1.sample(T0 + 61e3); s1.close();
  const m2 = open(folder, file, T0 + later);
  m2.way('syslog', 'ok', 'Listening for the router log'); gatewayOn(m2, T0 + later);
  return m2;
}
const live = (n, ts) => ({ ts, kind: 'wifi-join', title: 'A made-up device joined Wi-Fi ' + n, mac: mac(n % 9) });

test('the facts of a good read are kept in the saved look, and read back after a restart', () => {
  try {
    const m = restarted();
    assert.deepEqual(m.store.get('lastLook').facts, FACTS);
    assert.deepEqual(Object.keys(m.store.get('lastLook').facts).sort(), ['cpuPct', 'firmware', 'memPct', 'uptimeDays', 'wan']); // nothing else
    assert.doesNotMatch(JSON.stringify(m.store.get('lastLook')), /192\.168|"ip"/);
    const snap = m.snapshot(T0 + 10 * MIN);
    assert.deepEqual(snap.router.lastFacts, FACTS);
    assert.equal(snap.router.lastLook, T0);
  } finally { cleanup(); }
});

test('a read that gives only some facts keeps only those, and a later read without facts keeps none of the old ones', () => {
  try {
    const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
    m.onRouterClients(LIST, T0, 'web'); m.onRouterInfo({ memPct: 30, wan: 'down', model: 'Made Up Model' }, T0); m.sample(T0 + 61e3);
    assert.deepEqual(store.get('lastLook').facts, { memPct: 30, wan: 'down' });
    m.onRouterClients(LIST, T0 + 2 * MIN, 'web'); m.sample(T0 + 3 * MIN); // a read with no router facts at all
    assert.equal('facts' in store.get('lastLook'), false);
    store.close();
  } finally { cleanup(); }
});

test('each damaged or out-of-range fact is dropped on its own, and nothing throws', () => {
  const bad = {
    cpuPct: [101, -1, '6', null, true, {}, [6]], memPct: [120, -0.5, '41', null, NaN], uptimeDays: [36501, -1, '12', null, Infinity, [1]],
    wan: ['sideways', 'UP', 1, null, true, ''], firmware: [7, null, '', '\u0007\u0008', ['x'], {}],
  };
  const good = { cpuPct: 6, memPct: 41, uptimeDays: 12, wan: 'up', firmware: '3.0.0.6.102_made_up' };
  for (const [key, values] of Object.entries(bad)) {
    for (const v of values) {
      const { folder, file } = fresh(); const s = new Store(file); opened.push({ store: s, folder });
      s.set('lastLook', { at: T0, devices: [], listed: 0, names: [], facts: { ...good, [key]: v } });
      const m = new Monitor({ config: cfg(), store: s, now: () => T0 + MIN });
      const f = m.snapshot(T0 + MIN).router.lastFacts;
      const { [key]: _gone, ...rest } = good;
      assert.deepEqual(f, rest, key + ' = ' + JSON.stringify(v));
    }
  }
  try {
    const edge = { cpuPct: 0, memPct: 100, uptimeDays: 36500, wan: 'down', firmware: 'x'.repeat(200) };
    const { folder, file } = fresh(); const s = new Store(file); opened.push({ store: s, folder });
    s.set('lastLook', { at: T0, devices: [], listed: 0, names: [], facts: edge });
    const f = new Monitor({ config: cfg(), store: s, now: () => T0 + MIN }).snapshot(T0 + MIN).router.lastFacts;
    assert.deepEqual({ ...f, firmware: f.firmware.length }, { ...edge, firmware: 60 }); // the limits themselves are allowed; firmware is cut to 60
    for (const junk of ['text', 5, [], null, [1, 2], { nothing: 'here', ip: '192.168.50.9' }]) {
      s.set('lastLook', { at: T0, devices: [], listed: 0, names: [], facts: junk });
      const m = new Monitor({ config: cfg(), store: s, now: () => T0 + MIN });
      const r = m.snapshot(T0 + MIN).router; assert.equal('lastFacts' in r, false); assert.equal(r.lastLook, T0); // the look itself still opens
    }
  } finally { cleanup(); }
});

test('a row saved by main has no facts and reads as before; a row saved here keeps main\'s own fields', () => {
  try {
    const { folder, file } = fresh(); const s = new Store(file); opened.push({ store: s, folder });
    const main = { at: T0, devices: [{ id: id(1), name: 'Made Up TV', kind: 'tv', conn: '5 GHz', rssi: -52, linkDownMbps: null, linkUpMbps: null, wifiNumber: null }], listed: 1, names: [] };
    s.set('lastLook', main);
    const r = new Monitor({ config: cfg(), store: s, now: () => T0 + MIN }).snapshot(T0 + MIN).router;
    assert.equal(r.listing, false); assert.equal(r.lastLook, T0); assert.equal(r.lastLookDevices, 1); assert.equal('lastFacts' in r, false);
    const m = restarted(); // written here: the same fields as main's row, plus facts
    const row = m.store.get('lastLook');
    assert.deepEqual(Object.keys(row).sort(), ['at', 'devices', 'facts', 'listed', 'names', 'way']);
    const { facts, ...rest } = row; assert.ok(facts); assert.equal(rest.at, T0); assert.equal(rest.devices.length, 7);
  } finally { cleanup(); }
});

test('while the router is read the facts are live and there is no lastFacts; once it is not, the live fields are empty and lastFacts has them', () => {
  try {
    const store = new Store(); const m = new Monitor({ config: cfg(), store, now: () => T0 });
    m.onRouterClients(LIST, T0, 'web'); m.onRouterInfo(FACTS, T0);
    let r = m.snapshot(T0 + 5e3).router;
    assert.equal(r.listing, true); assert.equal(r.cpuPct, 6); assert.equal(r.memPct, 41); assert.equal(r.uptimeDays, 12); assert.equal(r.wan, 'up'); assert.equal(r.firmware, FACTS.firmware);
    assert.equal('lastFacts' in r, false);
    m.way('web', 'off', 'Not switched on'); // the reader stops
    r = m.snapshot(T0 + 10 * MIN).router;
    assert.equal(r.listing, false);
    assert.equal(r.cpuPct, null); assert.equal(r.memPct, null); assert.equal(r.uptimeDays, null); assert.equal(r.wan, null); assert.equal(r.firmware, undefined);
    assert.deepEqual(r.lastFacts, FACTS);
    m.onRouterClients(LIST, T0 + 11 * MIN, 'web'); m.onRouterInfo({ ...FACTS, cpuPct: 9 }, T0 + 11 * MIN);
    r = m.snapshot(T0 + 11 * MIN + 5e3).router; assert.equal(r.cpuPct, 9); assert.equal('lastFacts' in r, false);
    store.close();
  } finally { cleanup(); }
});

test('the tools and the built-in answers do not give a remembered figure as current', async () => {
  try {
    const m = restarted(); const snap = m.snapshot(T0 + 10 * MIN);
    const overview = JSON.parse(await runTool('get_overview', {}, { snapshot: async () => snap }));
    assert.equal('lastFacts' in overview.router, false); assert.equal(overview.router.cpuPct, null);
    assert.doesNotMatch(JSON.stringify(overview), /made_up|"memPct":41/);
    const said = answer('how is the router', snap).text;
    assert.doesNotMatch(said, /Processor|memory|41|3\.0\.0\.6/);
  } finally { cleanup(); }
});

test('after a restart the sign-in way is last heard at the last look, and stays "Not switched on" when off', () => {
  try {
    const m = restarted();
    const w = m.snapshot(T0 + 10 * MIN).router.ways.find((x) => x.id === 'web');
    assert.equal(w.lastAt, T0); assert.equal(w.state, 'off'); assert.equal(w.note, 'Not switched on');
    assert.equal(m.ways.get('web').lastAt, null); // only the snapshot's copy is filled; the way itself is untouched
    for (const other of ['log', 'push', 'ssh']) assert.equal(m.snapshot(T0 + 10 * MIN).router.ways.find((x) => x.id === other).lastAt, null);
    m.way('web', 'ok', 'Reading'); // heard in this run: its own time wins
    m.at(T0 + 12 * MIN); m.way('web', 'ok', 'Reading');
    assert.equal(m.snapshot(T0 + 12 * MIN).router.ways.find((x) => x.id === 'web').lastAt, T0 + 12 * MIN);
  } finally { cleanup(); }
});

test('after a restart the live log is last heard at its newest saved live-log event; other sources and future times do not count', () => {
  try {
    const events = [live(1, T0 + 2 * MIN), live(2, T0 + 5 * MIN)];
    const m = restarted({ events });
    const heard = () => m.snapshot(T0 + 10 * MIN).router.ways.find((x) => x.id === 'syslog');
    m.ways.get('syslog').lastAt = null; // the process has not heard a line yet
    assert.equal(heard().lastAt, T0 + 5 * MIN);
    m.addEvents([{ ts: T0 + 8 * MIN, kind: 'wifi-join', title: 'A saved-log event', mac: mac(3) }], 'log'); // not the live log
    m.addEvents([{ ts: T0 + 9 * MIN, kind: 'wifi-join', title: 'A router event', mac: mac(3) }], 'router');
    assert.equal(heard().lastAt, T0 + 5 * MIN);
    m.addEvents([live(3, T0 + 20 * MIN)], 'syslog'); // from the future: ignored, the newest earlier one is used
    assert.equal(heard().lastAt, T0 + 5 * MIN);
    m.ways.get('syslog').lastAt = T0 + 30 * MIN; // a future time the process itself holds is ignored too
    assert.equal(heard().lastAt, T0 + 5 * MIN);
    m.ways.get('syslog').lastAt = T0 + 9 * MIN; assert.equal(heard().lastAt, T0 + 9 * MIN); // heard in this run: that time wins
  } finally { cleanup(); }
});

test('no look and no saved live-log event: nothing is made up', () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file, T0);
    for (const w of m.snapshot(T0).router.ways) assert.equal(w.lastAt, null, w.id);
    const { folder: f2, file: file2 } = fresh(); const s = new Store(file2); opened.push({ store: s, folder: f2 });
    s.set('lastLook', { at: T0 + 3 * MIN, devices: [], listed: 0, names: [] }); // a look a little ahead is kept, but is not "heard"
    const m2 = new Monitor({ config: cfg(), store: s, now: () => T0 });
    assert.equal(m2.snapshot(T0).router.ways.find((x) => x.id === 'web').lastAt, null);
  } finally { cleanup(); }
});

// ---- the page ----

async function pageOf(mon, now, hash = '#network/router', prefs = { style: 'plain' }) {
  const snap = JSON.parse(JSON.stringify(mon.snapshot(now)));
  return (await loadPage(PAGE, { hash, prefs, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
}
const sentence = (text) => stripTags(text, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('the line under the tabs is true in each state', async () => {
  try {
    const none = open(...Object.values(fresh()), T0);
    assert.match(sentence(await pageOf(none, T0)), /The Wi-Fi router\. Not being read yet, so most of this page is empty\./);
    const liveOnly = open(...Object.values(fresh()), T0); liveOnly.way('syslog', 'ok', 'Listening');
    const t1 = sentence(await pageOf(liveOnly, T0));
    assert.match(t1, /Only the live log is on: joins, leaves and sign-ins as they happen\./); assert.doesNotMatch(t1, /Not being read yet/);
    const day = restarted(); // the live log is on and a look is remembered
    const t2 = sentence(await pageOf(day, T0 + 10 * MIN));
    assert.match(t2, new RegExp('Not being read right now\\. Last full look ' + at(T0) + '\\. The live log is listening\\.'));
    assert.doesNotMatch(t2, /Not being read yet|Read from the router itself/);
    day.way('syslog', 'off', 'Not switched on');
    const t3 = sentence(await pageOf(day, T0 + 10 * MIN));
    assert.match(t3, new RegExp('Not being read right now\\. Last full look ' + at(T0) + '\\.'));
    assert.doesNotMatch(t3, /live log is listening/);
    const old = restarted({ later: 26 * 60 * MIN }); // the look was yesterday
    assert.match(sentence(await pageOf(old, T0 + 26 * 60 * MIN)), new RegExp('Last full look yesterday at ' + at(T0) + '\\.'));
    day.at(T0 + 11 * MIN); day.onRouterClients(LIST, T0 + 11 * MIN, 'web'); day.onRouterInfo(FACTS, T0 + 11 * MIN); // read again: as on main
    const t4 = sentence(await pageOf(day, T0 + 11 * MIN));
    assert.match(t4, /Read from the router itself\./); assert.doesNotMatch(t4, /Last full look|The live log is listening/);
  } finally { cleanup(); }
});

test('the router\'s own facts show with the look\'s time while it is not read, and plain while it is', async () => {
  try {
    const m = restarted(); const t = at(T0);
    for (const style of ['plain', 'house']) {
      const html = await pageOf(m, T0 + 10 * MIN, '#network/router', { style }); const text = sentence(html);
      assert.match(text, new RegExp('Firmware 3\\.0\\.0\\.6\\.102_made_up at ' + t.replace(/\\\\s/g, '\\s') + ' Running'), style); // firmware is marked with when it was read
      assert.match(text, new RegExp('Running for 12 days at ' + t + ' Its internet link Up at ' + t + ' Memory in use 41% at ' + t), style);
      assert.match(html, new RegExp('Processor</div><div class="v">6<small>%</small></div><div class="s">' + 'at ' + clock(T0).replace(/\s/g, '\\s')), style);
      assert.match(html, /class="card tile rem"/, style); assert.match(html, /<span class="rem">12 days at /, style);
      assert.doesNotMatch(text, /Firmware Not read yet|Running for Not read yet|link Not read yet|Memory in use Not read yet|Processor – Not read yet/, style);
    }
    const old = restarted({ later: 26 * 60 * MIN });
    const oldText = sentence(await pageOf(old, T0 + 26 * 60 * MIN)); // a look over a day old: the moment figures are gone, firmware stays with its day
    assert.doesNotMatch(oldText, /Running for|Its internet link|Memory in use|Processor/); assert.match(oldText, new RegExp('Firmware 3\\.0\\.0\\.6\\.102_made_up yesterday at ' + t));
    const live = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
    live.onRouterClients(LIST, T0, 'web'); live.onRouterInfo(FACTS, T0);
    const ok = sentence(await pageOf(live, T0 + 5e3));
    assert.match(ok, /Running for 12 days Its internet link Up Memory in use 41%/); assert.match(ok, /Processor 6 % busy/);
    assert.doesNotMatch(ok, new RegExp(' ' + t + ' '));
    const bare = restarted({ facts: null }); // a look with no facts: as it was
    const b = sentence(await pageOf(bare, T0 + 10 * MIN)); assert.match(b, /Firmware Not read yet/); assert.match(b, /Memory in use Not read yet/); assert.match(b, /Processor – Not read yet/);
  } finally { cleanup(); }
});

test('router text reaches the page cleaned and escaped', async () => {
  try {
    const m = restarted({ facts: { ...FACTS, firmware: '3.0.<b>x</b><script>alert(1)</script>&"' } });
    const html = await pageOf(m, T0 + 10 * MIN);
    assert.doesNotMatch(html, /<script>alert|<b>x<\/b>/);
  } finally { cleanup(); }
});

test('the ways card says when each way was last heard, after a restart', async () => {
  try {
    const m = restarted({ events: [live(1, T0 + 2 * MIN)] });
    m.ways.get('syslog').lastAt = null;
    const text = sentence(await pageOf(m, T0 + 10 * MIN));
    assert.match(text, /Router sign-in Not switched on Last heard from: 10 min ago/);
    assert.match(text, /Live log [^.]*Last heard from: 8 min ago/);
    assert.match(text, /SSH Not switched on Not heard from yet/);
  } finally { cleanup(); }
});

test('radios and cabled ports: remembered devices counted by connection, dimmed, with the look\'s time; no speeds', async () => {
  try {
    const m = restarted();
    for (const style of ['plain', 'house']) {
      const html = await pageOf(m, T0 + 10 * MIN, '#network/router', { style });
      const card = html.slice(html.indexOf('Radios and cabled ports')); const text = sentence(card.slice(0, card.indexOf('Devices on the router')));
      assert.match(text, new RegExp('As of the last full look, ' + at(T0)), style);
      assert.match(text, /2\.4 GHz Wi-Fi: 1 device\b(?!s)/, style); assert.match(text, /5 GHz Wi-Fi: 5 devices/, style); assert.match(text, /Cable: 1 device\b(?!s)/, style);
      assert.doesNotMatch(text, /6 GHz|band not known|Mbps|Kbps|Gbps/, style);
      assert.match(card, /class="li rem"/, style);
    }
    const none = open(...Object.values(fresh()), T0); // nothing remembered: the text stays as it was
    const t = sentence(await pageOf(none, T0)); assert.doesNotMatch(t, /As of the last full look/); assert.match(t, /Speeds for each radio show once the monitor reads the router/);
    const live = new Monitor({ config: cfg(), store: new Store(), now: () => T0 }); live.onRouterClients(LIST, T0, 'web');
    assert.doesNotMatch(sentence(await pageOf(live, T0 + 5e3)), /As of the last full look/); // read now: as on main
  } finally { cleanup(); }
});

// ---- the built-in sentence about the router side ----

const gapSnap = (router, devices = []) => ({ ts: T0, floors: { up: 'upstairs', down: 'downstairs' }, links: [{ id: 'internet', down: 10e6, up: 1e5 }, { id: 'router', down: 8e6, up: 1e5 }], devices, alerts: [], programs: [], router });

test('the router gap sentence says only what is true when the router is not read at all', () => {
  const quiet = gapSnap({ listing: false, lastLook: T0 });
  const g = routerGap(quiet); assert.equal(g.unread, true);
  const brief = makeBrief({ ...quiet, routerGap: g }).lines.join(' ');
  assert.match(brief, /Mbps is going to devices upstairs through the gateway's ports\. The router is not being read right now, so it is not known which devices are using it\./);
  assert.doesNotMatch(brief, /cabled/);
  const top = answer('who is using the most bandwidth', { ...quiet, routerGap: g }).text;
  assert.match(top, /is going to devices upstairs through the gateway's ports\. The router is not being read right now, so it is not known which devices are using it\./); assert.doesNotMatch(top, /cabled/);
  const never = gapSnap({ listing: false, lastLook: null });
  assert.doesNotMatch(makeBrief(never).lines.join(' '), /cabled/);
  const blind = [{ id: id(3), name: 'Made Up Console', via: 'router', online: true, hasRate: false, floor: 'up', down: 0, up: 0 }, { id: id(1), name: 'Made Up TV', via: 'router', online: true, hasRate: true, floor: 'up', down: 1e6, up: 0 }];
  const reading = gapSnap({ listing: true, lastLook: T0 }, blind);
  assert.equal(routerGap(reading).unread, false);
  const kept = makeBrief(reading).lines.join(' ');
  assert.match(kept, /of what is coming in is for devices cabled into the router, which are not measured one by one: Made Up Console\./);
  assert.doesNotMatch(kept, /not being read right now/);
});

test('the same holds in a real snapshot after a restart', () => {
  try {
    const m = restarted(); const snap = m.snapshot(T0 + 10 * MIN);
    assert.equal(snap.router.listing, false); assert.equal(snap.routerGap.unread, true);
    assert.doesNotMatch(snap.brief.lines.join(' '), /cabled into the router/);
  } finally { cleanup(); }
});

// ---- which reader made the look ----

const heardAt = (snap, way) => snap.router.ways.find((x) => x.id === way).lastAt;
/** A run reads at T0 through `way`, is stopped cleanly, and a second run starts 10 minutes later. */
function lookBy(way) {
  const { folder, file } = fresh();
  const s1 = new Store(file); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 });
  m1.onRouterClients(LIST, T0, way); m1.flush(); s1.close();
  return open(folder, file, T0 + 10 * MIN);
}

test('after a restart only the way that made the look gets its time', () => {
  try {
    for (const way of ['web', 'ssh', 'push']) {
      const m = lookBy(way); const snap = m.snapshot(T0 + 10 * MIN);
      assert.equal(m.look.way, way);
      for (const w of ['web', 'ssh', 'push', 'log', 'syslog']) assert.equal(heardAt(snap, w), w === way ? T0 : null, way + ' look, ' + w);
    }
  } finally { cleanup(); }
});

test('during a run, ssh reading gives the sign-in way nothing; push beside a waiting sign-in way gives it nothing', () => {
  try {
    const m = open(...Object.values(fresh()), T0);
    m.onRouterClients(LIST, T0, 'ssh');
    let snap = m.snapshot(T0 + 5e3);
    assert.equal(heardAt(snap, 'web'), null); assert.equal(snap.router.ways.find((x) => x.id === 'web').state, 'off'); assert.equal(heardAt(snap, 'ssh'), T0);
    const p = open(...Object.values(fresh()), T0);
    p.way('web', 'waiting', 'Waiting for the router login to be typed on the PC');
    p.onRouterClients(LIST, T0, 'push'); snap = p.snapshot(T0 + 5e3);
    assert.equal(heardAt(snap, 'web'), null); assert.equal(heardAt(snap, 'push'), T0);
  } finally { cleanup(); }
});

test('a look with no way, or with a name that is not a reader, gives no way a time; a row from main has none', () => {
  try {
    for (const extra of [{}, { way: 'telepathy' }, { way: 5 }, { way: null }, { way: 'syslog' }, { way: 'log' }, { way: ['web'] }]) {
      const { folder, file } = fresh(); const s = new Store(file); opened.push({ store: s, folder });
      s.set('lastLook', { at: T0, devices: [], listed: 0, names: [], ...extra });
      const m = new Monitor({ config: cfg(), store: s, now: () => T0 + MIN });
      assert.equal('way' in m.look, false, JSON.stringify(extra));
      for (const w of m.snapshot(T0 + MIN).router.ways) assert.equal(w.lastAt, null, JSON.stringify(extra) + ' ' + w.id);
    }
  } finally { cleanup(); }
});

// ---- a stop inside the minute ----

test('a read with facts and a clean stop inside the same minute: the facts are there on the next start', () => {
  try {
    const { folder, file } = fresh();
    const s1 = new Store(file); const m1 = new Monitor({ config: cfg(), store: s1, now: () => T0 + 20e3 });
    m1.onRouterClients(LIST, T0, 'web'); m1.onRouterInfo(FACTS, T0);
    assert.equal('facts' in (s1.get('lastLook') || {}), false); // while running, still at most one write a minute
    const writes = []; const set = s1.set.bind(s1); s1.set = (k, v) => { if (k === 'lastLook') writes.push(k); set(k, v); };
    m1.sample(T0 + 30e3); assert.equal(writes.length, 0);
    m1.flush(); assert.equal(writes.length, 1); m1.flush(); assert.equal(writes.length, 1); // the stop writes once, and not again with nothing new
    s1.close();
    const m2 = open(folder, file, T0 + 5 * MIN);
    assert.deepEqual(m2.snapshot(T0 + 5 * MIN).router.lastFacts, FACTS); assert.equal(m2.look.way, 'web');
  } finally { cleanup(); }
});

// ---- the radios list never has a heading with nothing under it ----

test('radios and cabled ports: in the minutes after a read stops, and for a look of nobody, the heading always has rows', async () => {
  try {
    const m = open(...Object.values(fresh()), T0); m.onRouterClients(LIST, T0, 'web'); m.way('web', 'off', 'Not switched on');
    const card = async (mon, now) => { const html = await pageOf(mon, now); const c = html.slice(html.indexOf('Radios and cabled ports')); return sentence(c.slice(0, c.indexOf('Devices on the router'))); };
    const snap = m.snapshot(T0 + 60e3); assert.equal(snap.router.listing, false);
    assert.ok(snap.devices.some((d) => d.online && d.via === 'router' && !d.stale)); // still counted online, not yet remembered
    const during = await card(m, T0 + 60e3);
    assert.doesNotMatch(during, /As of the last full look/); // the live groups (or the plain text) stay until the rows are ready
    m.sample(T0 + 10 * MIN); // time passes; the devices stop counting as online
    const later = await card(m, T0 + 10 * MIN);
    assert.match(later, /As of the last full look/); assert.match(later, /5 GHz Wi-Fi: 5 devices/);
    const nobody = open(...Object.values(fresh()), T0); nobody.onRouterClients([], T0, 'web'); nobody.way('web', 'off', 'Not switched on');
    const empty = await card(nobody, T0 + 10 * MIN);
    assert.match(empty, /As of the last full look[^]*No devices were listed/);
  } finally { cleanup(); }
});


test('radios and cabled ports: no remembered speed under "not being read", at any moment after the read stops', async () => {
  try {
    const m = open(...Object.values(fresh()), T0 - 10e3);
    const groups = (n) => ({ wl1: { txBytes: 1e6 + n * 2.5e6, rxBytes: 1e5 + n * 2.5e5 }, wired: { txBytes: 5e5 + n * 1e5, rxBytes: 5e4 + n * 1e4 } });
    m.onRouterClients(LIST, T0 - 10e3, 'web'); m.onRouterInfo({ groups: groups(0) }, T0 - 10e3);
    m.at(T0); m.onRouterClients(LIST, T0, 'web'); m.onRouterInfo({ groups: groups(1) }, T0);
    const live = await pageOf(m, T0 + 5e3); assert.match(live.slice(live.indexOf('Radios and cabled ports')), /Mbps|kbps|bps/); // read now: the groups show, as on main
    m.way('web', 'off', 'Not switched on');
    const card = async (now) => { m.at(now); m.sample(now); const html = await pageOf(m, now); const c = html.slice(html.indexOf('Radios and cabled ports')); return sentence(c.slice(0, c.indexOf('Devices on the router'))); };
    for (const after of [60e3, 150e3, 179e3]) {
      const s = m.snapshot(T0 + after); assert.equal(s.router.listing, false); assert.ok(s.devices.some((d) => d.online && !d.stale), 'still counted online at ' + after);
      const text = await card(T0 + after);
      assert.doesNotMatch(text, /bps|As of the last full look|Radio \d/, 'at ' + after);
      assert.match(text, /Speeds for each radio show once the monitor reads the router/, 'at ' + after);
    }
    const later = await card(T0 + 240e3);
    assert.match(later, /As of the last full look[^]*5 GHz Wi-Fi: 5 devices/); assert.doesNotMatch(later, /bps|Radio \d/);
  } finally { cleanup(); }
});

test('radios and cabled ports: a read that gives no speed leaves none, so an older speed is never shown as this read\'s', async () => {
  try {
    const m = open(...Object.values(fresh()), T0);
    // whole: both counts for each group. Not whole: each group has lost one of its two counts, so none of them is a count.
    const groups = (n, whole = true) => ({ wl1: { txBytes: n * 2.5e6, ...(whole ? { rxBytes: n * 2.5e5 } : {}) }, wired: { rxBytes: n * 1e4, ...(whole ? { txBytes: n * 1e5 } : {}) } });
    let t = T0; const read = (g) => { t += MIN; m.at(t); m.onRouterClients(LIST, t, 'web'); m.onRouterInfo({ groups: g }, t); return m.snapshot(t).router.groups; };
    const card = async () => { const html = await pageOf(m, t); const c = html.slice(html.indexOf('Radios and cabled ports')); return sentence(c.slice(0, c.indexOf('Devices on the router'))); };
    const BLANK = /The router has not given speeds for each radio yet/;
    assert.equal((read(groups(1)) || []).length, 0, 'the first read after a start has nothing to work a speed out from');
    assert.match(await card(), BLANK); assert.doesNotMatch(await card(), /bps/);
    assert.deepEqual(read(groups(2)).map((g) => g.id), ['wl1', 'wired']); assert.match(await card(), /Radio 2[^]*kbps[^]*Cabled ports, all together[^]*kbps/);
    assert.deepEqual(read(groups(3, false)), [], 'every group came as half a count: the speeds of the read before are gone');
    assert.match(await card(), BLANK); assert.doesNotMatch(await card(), /bps|Radio 2|Cabled ports, all together/);
    const back = read(groups(4)); assert.deepEqual(back.map((g) => g.id), ['wl1', 'wired']);
    assert.equal(back[0].down, 2.5e6 / 60, 'the next whole read is the average since the last whole one'); assert.match(await card(), /Radio 2[^]*kbps/);
    // the router started again, so its counts began again from nothing: no speed can be worked out from this one read
    assert.deepEqual(read(groups(0.5)), []); assert.match(await card(), BLANK); assert.doesNotMatch(await card(), /bps/);
    assert.equal(read(groups(1.5)).length, 2);
    // a read that names no groups at all says nothing about them either way
    t += MIN; m.at(t); m.onRouterInfo({ cpuPct: 5 }, t); assert.equal(m.snapshot(t).router.groups.length, 2);
  } finally { cleanup(); }
});

test('"No devices were listed" is said only for a look that listed nobody', async () => {
  try {
    const card = async (mon, now) => { const html = await pageOf(mon, now); const c = html.slice(html.indexOf('Radios and cabled ports')); return sentence(c.slice(0, c.indexOf('Devices on the router'))); };
    const nobody = open(...Object.values(fresh()), T0); nobody.onRouterClients([], T0, 'web'); nobody.way('web', 'off', 'Not switched on');
    assert.equal(nobody.snapshot(T0 + 10 * MIN).router.lastLookDevices, 0);
    assert.match(await card(nobody, T0 + 10 * MIN), /As of the last full look[^]*No devices were listed/);
    // a look that listed 3 devices but kept none shown: the row holds none, though the router listed some
    const { folder, file } = fresh(); const s = new Store(file); opened.push({ store: s, folder });
    s.set('lastLook', { at: T0, devices: [], listed: 3, names: [], way: 'web' });
    const m = new Monitor({ config: cfg(), store: s, now: () => T0 + 10 * MIN });
    const snap = m.snapshot(T0 + 10 * MIN); assert.equal(snap.router.lastLookDevices, 3); assert.equal(snap.router.lastLookShown, 0);
    const text = await card(m, T0 + 10 * MIN);
    assert.doesNotMatch(text, /No devices were listed|As of the last full look/);
    assert.match(text, /Speeds for each radio show once the monitor reads the router/);
  } finally { cleanup(); }
});

