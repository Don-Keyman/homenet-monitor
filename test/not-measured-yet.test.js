// A link that has not been measured yet in this run is not a zero: nothing is saved for it, the charts leave it as a gap,
// the page and the answers say "not measured yet", and an old reading of the router's internet link does not read as now. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { answer, makeBrief } from '../src/analyst.js';
import { buildAlerts, dayKey } from '../src/alerts.js';
import { runTool } from '../src/tools.js';
import { loadPage } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const NOW = Date.UTC(2026, 11, 10, 18, 31, 0);
const STEP = 10e3; const T = Math.floor(NOW / STEP) * STEP;
const MIN = 60e3; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const LINKS = ['internet', 'pc', 'router', 'gwwifi'];
const THIS_PC = (down = 0, up = 0) => ({ ts: NOW, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: down, upBps: up, programs: [], listeners: [] });
const text = (html) => stripTags(html, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').replace(/&amp;/g, '&');
const BAD = /Invalid Date|undefined|NaN|\bnull\b/;

const opened = [];
function cleanup() { while (opened.length) { const { store, folder } = opened.pop(); try { store.close(); } catch { /* already closed */ } rmSync(folder, { recursive: true, force: true }); } }
const fresh = () => { const folder = mkdtempSync(join(tmpdir(), 'not-measured-')); return { folder, file: join(folder, 'history.db') }; };
function open(folder, file, now = NOW) {
  const store = new Store(file); opened.push({ store, folder });
  let t = now; const m = new Monitor({ config: cfg(), store, now: () => t }); m.at = (x) => { t = x; };
  return m;
}
const series = (m, ts) => m.snapshot(ts).history.series;

// ---- part 1: nothing is saved for a link not measured yet ----

test('a restart inside the saved step: the saved reading stays in memory and on disk, and nothing is written for a link not known', () => {
  try {
    const { folder, file } = fresh(); const s1 = new Store(file);
    const saved = { internet: [4242, 77], pc: [3000, 30], gwwifi: [2000, 20] }; // nothing saved for the router's cable
    for (const [l, [d, u]] of Object.entries(saved)) s1.putSample(T, l, d, u);
    s1.putSample(T, 'inside', 9000, 0); s1.close();
    const m = open(folder, file);
    m.sample(NOW + 1000); // before any reader has answered
    const s = series(m, NOW + 1000);
    assert.equal(s.inside.down.at(-1), 9000, 'the saved inside figure stays too, while no gateway count is measured');
    for (const [l, [d, u]] of Object.entries(saved)) {
      assert.equal(s[l].down.at(-1), d, l + ' in memory'); assert.equal(s[l].up.at(-1), u, l + ' in memory');
      const rows = m.store.samples(l, T, T); assert.equal(rows.length, 1, l + ' on disk'); assert.equal(rows[0].down, d); assert.equal(rows[0].up, u);
    }
    assert.equal(s.router.down.at(-1), null, 'a step never measured stays null'); assert.equal(m.store.samples('router', T, T).length, 0, 'and nothing is saved for it');
    m.sample(NOW + 9000); // the same step again
    assert.equal(series(m, NOW + 9000).internet.down.at(-1), 4242);
    for (const l of LINKS) assert.equal(m.store.samples(l, T + STEP, T + 2 * STEP).length, 0, l + ': nothing for a later step');
  } finally { cleanup(); }
});

test('a fresh start: null, not zero, until a reader answers; then the next step holds its number; every series stays the same length through 50 steps', () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file);
    const t0 = NOW + 500;
    for (let i = 0; i < 50; i++) {
      const t = t0 + i * STEP;
      m.at(t); // each reader answers every step once it has started, as a reading older than its wait is not known any more
      if (i >= 5) m.onPc(THIS_PC(0, 0)); // the PC and so the internet figure become known
      if (i >= 20) m.onGateway({ ports: [], wifiClients: [] }, t); // the gateway's Wi-Fi becomes known (no devices on it)
      m.sample(t);
      const s = series(m, t); const len = s.internet.down.length;
      for (const l of [...LINKS, 'inside']) { assert.equal(s[l].down.length, len, l + ' down length at step ' + i); assert.equal(s[l].up.length, len, l + ' up length at step ' + i); }
      const last = (l) => s[l].down.at(-1);
      assert.equal(last('pc'), i >= 5 ? 0 : null, 'pc at step ' + i);
      assert.equal(last('internet'), i >= 5 ? 0 : null, 'internet at step ' + i);
      assert.equal(last('gwwifi'), i >= 20 ? 0 : null, 'gwwifi at step ' + i);
      assert.equal(last('router'), null, 'router never answered');
      assert.equal(last('inside'), null, 'the inside line is null too until the gateway count is measured');
    }
    const end = t0 + 49 * STEP;
    assert.equal(m.store.samples('pc', T, end).length, 45); assert.equal(m.store.samples('internet', T, end).length, 45);
    assert.equal(m.store.samples('gwwifi', T, end).length, 30); assert.equal(m.store.samples('router', T, end).length, 0);
  } finally { cleanup(); }
});

test('a link that becomes known after nulls holds its number, and a late timer leaves nulls for the steps it skipped', () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file);
    m.sample(NOW + 500);
    assert.ok(LINKS.every((l) => series(m, NOW + 500)[l].down.at(-1) === null));
    m.onPc(THIS_PC(0, 0)); m.sample(NOW + 4 * STEP + 500);
    const s = series(m, NOW + 4 * STEP + 500);
    assert.equal(s.pc.down.at(-1), 0); assert.ok([2, 3, 4].every((k) => s.pc.down.at(-k) === null));
    assert.equal(s.router.down.at(-1), null); assert.equal(s.router.down.length, s.pc.down.length);
  } finally { cleanup(); }
});

test('totals, usage and the peak are the same as before for the same readings', () => {
  try {
    const { folder, file } = fresh(); const store = new Store(file); opened.push({ store, folder });
    let t = NOW; const config = { ...merge(DEFAULTS, { gateway: { routerPort: 'LAN2', pcPort: 'LAN1' } }), home: '/nonexistent' };
    const m = new Monitor({ config, store, now: () => t });
    const port = (tx, rx) => ({ ports: [{ name: 'LAN2', up: true, linkBps: 1e9, txBytes: tx, rxBytes: rx }], wifiClients: [] });
    m.onPc(THIS_PC(0, 0)); // the gateway reader is on, so this computer's link is waited for too
    m.onGateway(port(0, 0), NOW); m.sample(NOW + 500); // the router's cable has no rate yet: it adds nothing
    let tot = m.snapshot(NOW + 500).totals; assert.equal(tot.todayDown, 0); assert.equal(tot.todayUp, 0); assert.equal(tot.peakDown, 0);
    m.onGateway(port(50000, 10000), NOW + 10e3); m.sample(NOW + 10e3 + 500);
    const l = m.snapshot(NOW + 10500).links.find((x) => x.id === 'router'); assert.equal(l.known, true);
    tot = m.snapshot(NOW + 10500).totals;
    assert.equal(tot.todayDown, l.down * 10); assert.equal(tot.todayUp, l.up * 10); assert.equal(tot.peakDown, l.down); assert.ok(l.down > 0);
  } finally { cleanup(); }
});

// ---- part 2: the page ----

async function render(snap, hash, style = 'plain') { return loadPage(PAGE, { hash, prefs: { style }, answers: { 'api/snapshot': snap, 'api/session': HERE } }); }
function snapshotOf(known, { pc = false } = {}) {
  const { folder, file } = fresh(); const m = open(folder, file);
  m.onPc(THIS_PC(0, 0)); m.sample(NOW + 500);
  const snap = JSON.parse(JSON.stringify(m.snapshot(NOW + 500)));
  snap.devices = []; // the rows of devices are not what is looked at here
  for (const l of snap.links) {
    if (['router', 'gwwifi'].includes(l.id) || (pc && ['pc', 'internet'].includes(l.id))) { l.known = known; l.down = 0; l.up = 0; }
  }
  snap.brief = makeBrief(snap); // the lines at the top are worded again from the changed links
  return snap;
}
const SCREENS = ['#now', '#devices', '#network/gateway', '#network/router', '#network/pc', '#activity'];
const NM = 'not measured yet';

test('the page: a link not measured yet shows a dash and "not measured yet", never 0 bps; a measured zero still shows 0 bps', async () => {
  try {
    const none = snapshotOf(false, { pc: true }); const zero = snapshotOf(true, { pc: true });
    for (const style of ['plain', 'house']) {
      for (const hash of SCREENS) {
        const a = text((await render(none, hash, style)).html()); const b = text((await render(zero, hash, style)).html());
        const t = a.replace(/Peak in today, all ports 0 bps/, ''); // the day's peak is not a link's own rate
        assert.doesNotMatch(a, BAD, style + ' ' + hash); assert.doesNotMatch(b, BAD, style + ' ' + hash + ' (zero)');
        assert.doesNotMatch(t, /\b0 bps|\b0 B\/s/, style + ' ' + hash + ': ' + t.slice(0, 600));
        if (hash === '#now') {
          assert.match(t, /Coming in now \(all ports\) – not measured yet Going out now \(all ports\) – not measured yet/, style);
          assert.match(t, /Gateway Wi-Fi 0 devices – not measured yet/, style);
          assert.match(t, style === 'house' ? /On the router – not measured yet/ : /Wi-Fi router Not being read right now\. Never read yet\. – not measured yet/, style);
          assert.match(t, /Through the gateway, last 30 minutes[^]*Coming in – not measured yet Going out – not measured yet/, 'the legend');
          assert.match(b, /Coming in now \(all ports\) 0 bps Going out now \(all ports\) 0 bps/, style + ' zero'); assert.match(b, /Gateway Wi-Fi 0 devices in 0 bps out 0 bps/, style + ' zero');
        }
        if (hash === '#network/router') { assert.match(t, /Coming in – not measured yet Going out – not measured yet/); assert.match(b, /Coming in 0 bps Going out 0 bps/); }
        if (hash === '#network/gateway') { assert.match(t, /Coming in, all ports – not measured yet Going out, all ports – not measured yet/); assert.match(b, /Coming in, all ports 0 bps/); }
        if (hash === '#network/pc') { assert.match(t, /Coming in – not measured yet Going out – not measured yet/); assert.match(b, /Coming in 0 bps Going out 0 bps/); }
      }
    }
    // The the PC line of the house picture, with the PC's own link not known.
    const house = text((await render(none, '#now', 'house')).html()); assert.match(house, /Cable at 1 Gbps – not measured yet/);
    assert.match(text((await render(zero, '#now', 'house')).html()), /Cable at 1 Gbps in 0 bps out 0 bps/);
    // The chart's latest values beside its legend, for the router and the gateway's Wi-Fi.
    for (const series of ['router', 'gwwifi']) {
      const p = await render(none, '#now'); await p.click({ series });
      assert.match(text(p.html()), /Coming in – not measured yet Going out – not measured yet/, series);
      const q = await render(zero, '#now'); await q.click({ series }); assert.match(text(q.html()), /Coming in 0 bps Going out 0 bps/, series + ' zero');
    }
  } finally { cleanup(); }
});

test('the page: a link not measured yet says so on hover and for a screen reader, with the words and not only a dash', async () => {
  try {
    const html = (await render(snapshotOf(false, { pc: true }), '#now', 'house')).html();
    assert.ok((html.match(/title="not measured yet"/g) || []).length >= 4, 'the hover words');
    assert.ok((html.match(/<span class="vh"> not measured yet<\/span>/g) || []).length >= 4, 'the words for a screen reader');
    assert.doesNotMatch(html, BAD);
  } finally { cleanup(); }
});

// ---- part 2: the sentences ----

test('the sentences: a link not known says it is not measured yet in place of a rate', () => {
  try {
    const snap = snapshotOf(false, { pc: true });
    const brief = makeBrief(snap).lines.join(' '); assert.match(brief, /not measured yet/); assert.doesNotMatch(brief, /0 bps/);
    const net = answer('how is the internet doing', snap).text; assert.match(net, /not measured yet/); assert.doesNotMatch(net, /\b0 bps/);
    const router = answer('how is the router doing', snap).text; assert.match(router, /not measured yet/); assert.doesNotMatch(router, /\b0 bps|linked at/); // no rate, and no cable speed when it is not known
    assert.doesNotMatch(router, /  |\s$/, 'no double space and none at the end');
    snap.router.cpuPct = 5; snap.router.memPct = 40; const busy = answer('how is the router doing', snap).text; assert.match(busy, /\. Processor 5% busy/); assert.doesNotMatch(busy, /  |\s$/);
    const zero = snapshotOf(true, { pc: true });
    assert.match(makeBrief(zero).lines.join(' '), /0 bps coming in and 0 bps going out/);
    assert.match(answer('how is the internet doing', zero).text, /0 bps in and 0 bps out/);
    assert.match(answer('how is the router doing', zero).text, /passing 0 bps in and 0 bps out/);
  } finally { cleanup(); }
});

test('the day-total answer has one space before "Biggest users" and none at the end', () => {
  try {
    const snap = snapshotOf(true, { pc: true });
    for (const inside of [0, 5e6]) {
      snap.totals.todayInside = inside; snap.totals.counted = 'internet';
      snap.devices = [];
      const none = answer('how much today', snap).text; assert.doesNotMatch(none, /\s$/, 'no space at the end'); assert.doesNotMatch(none, /  /);
      snap.devices = [{ id: 'd-1', name: 'Made Up TV', floor: 'down', online: true, todayDown: 1e6, todayUp: 0, down: 0, up: 0 }];
      const some = answer('how much today', snap).text; assert.doesNotMatch(some, /\s$/); assert.doesNotMatch(some, /  /); assert.match(some, /[a-z.] Biggest users: Made Up TV/);
    }
  } finally { cleanup(); }
});

// ---- part 3: an old reading of the router's internet link ----

const CARD_CFG = merge(DEFAULTS, {});
const cardsFor = (now, router, events = []) => buildAlerts({ now, devices: [], events, pc: null, router, sources: [], cfg: CARD_CFG, heavySince: new Map(), expected: {} }).filter((a) => a.kind === 'wan-down');

test('a dated "down" reading is a yellow card with an id from the time of the reading; one read now is as it was', () => {
  const midnight = new Date(NOW); midnight.setHours(24, 0, 0, 0); const next = midnight.getTime(); // the next local midnight, whatever the zone
  const now1 = next - 30 * MIN; const now2 = next + 30 * MIN; const at = now1 - 2 * HOUR;
  const [a] = cardsFor(now1, { wan: 'down', wanAt: at, wanDated: true }); const [b] = cardsFor(now2, { wan: 'down', wanAt: at, wanDated: true });
  assert.equal(a.title, "The router's internet link was down when it was last read"); assert.equal(a.severity, 'warn');
  assert.equal(a.id, 'wan:router:' + dayKey(at)); assert.match(a.detail, /last reading/);
  assert.notEqual(new Date(now1).toDateString(), new Date(now2).toDateString(), 'the next calendar day');
  assert.ok(now2 - at < DAY, 'still under 24 hours old'); assert.equal(b.id, a.id, 'the same card, so a dismissed one does not come back at midnight'); assert.equal(b.severity, 'warn');
  const [live] = cardsFor(now1, { wan: 'down', wanAt: null });
  assert.equal(live.title, 'The router has lost its internet link'); assert.equal(live.severity, 'alert'); assert.equal(live.id, 'wan:router:' + dayKey(now1));
  const ev = { ts: now1 - 5 * MIN, kind: 'wan-down', severity: 'alert', title: 'A made-up title', detail: 'A made-up detail' };
  const [e] = cardsFor(now1, { wan: 'down', wanAt: at, wanDated: true }, [ev]);
  assert.equal(e.title, 'The router has lost its internet link'); assert.equal(e.severity, 'alert'); assert.equal(e.id, 'wan:event:' + ev.ts); assert.equal(e.detail, 'A made-up detail');
});

// ---- the review round: a reader that blips, the PC's own row, and the chart words ----

function routerWorld(at) {
  const { folder, file } = fresh(); const m = open(folder, file, at);
  m.way('web', 'ok', 'Reading'); m.onRouterClients([{ mac: '02:00:00:00:00:01', name: 'Made Up TV', ip: '192.168.50.11', conn: '5 GHz', rssi: -52, online: true }], at, 'web'); m.onRouterInfo({ wan: 'down' }, at);
  return m;
}
const wanCard = (m, ts) => m.snapshot(ts).alerts.find((a) => a.kind === 'wan-down');

test('a reader that fails once, or signs in again, does not turn a red card yellow or bring a dismissed one back', () => {
  try {
    const m = routerWorld(NOW);
    const red = wanCard(m, NOW + 1000);
    assert.equal(red.severity, 'alert'); assert.equal(red.title, 'The router has lost its internet link'); assert.equal(red.id, 'wan:router:' + dayKey(NOW + 1000));
    m.ack(red.id);
    for (const [state, ts] of [['error', NOW + 40e3], ['waiting', NOW + 45e3], ['ok', NOW + 50e3]]) {
      m.way('web', state, 'A made-up note'); m.at(ts);
      const c = wanCard(m, ts);
      assert.equal(c.severity, 'alert', state); assert.equal(c.title, red.title, state);
      if (state !== 'ok') assert.match(c.detail, /^The router's last reading, .+, said its internet side was down\.$/, state); assert.equal(c.id, red.id, state); assert.equal(c.acked, true, 'still dismissed: ' + state);
    }
  } finally { cleanup(); }
});

test('a look 9 minutes old reads as it did; one 11 minutes old is yellow and dated, keeps the id of its day and stays dismissed', () => {
  try {
    const m = routerWorld(NOW); const red = wanCard(m, NOW + 1000); m.ack(red.id); m.way('web', 'error', 'A made-up note');
    const nine = wanCard(m, NOW + 9 * MIN); assert.equal(nine.severity, 'alert'); assert.equal(nine.title, 'The router has lost its internet link'); assert.equal(nine.id, 'wan:router:' + dayKey(NOW + 9 * MIN));
    assert.match(nine.detail, /^The router's last reading, .+, said its internet side was down\.$/); assert.ok(nine.detail.includes(new Date(NOW).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })), 'the time of the reading: ' + nine.detail);
    const eleven = wanCard(m, NOW + 11 * MIN);
    assert.equal(eleven.severity, 'warn'); assert.equal(eleven.title, "The router's internet link was down when it was last read");
    assert.equal(eleven.id, 'wan:router:' + dayKey(NOW)); assert.equal(eleven.id, red.id, 'one id for one outage'); assert.equal(eleven.acked, true);
    assert.match(eleven.detail, /last reading/);
  } finally { cleanup(); }
});

test('the yellow card keeps its id after midnight while the reading is under a day old', () => {
  try {
    const mid = new Date(NOW); mid.setHours(24, 0, 0, 0); const midnight = mid.getTime(); const at = midnight - 2 * HOUR;
    const m = routerWorld(at); m.way('web', 'error', 'A made-up note');
    const before = wanCard(m, midnight - 30 * MIN); const after = wanCard(m, midnight + 30 * MIN);
    assert.equal(before.severity, 'warn'); assert.equal(after.severity, 'warn');
    assert.notEqual(dayKey(midnight - 30 * MIN), dayKey(midnight + 30 * MIN)); assert.ok(midnight + 30 * MIN - at < DAY);
    assert.equal(after.id, before.id); assert.equal(after.id, 'wan:router:' + dayKey(at));
  } finally { cleanup(); }
});

test("The PC's own row has no speed until it is measured, on the Now list, the Devices list and the sheet", async () => {
  try {
    const { folder, file } = fresh(); const m = open(folder, file);
    m.onPc({ ts: NOW, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, programs: [], listeners: [] }); // the first answer has no rate
    m.sources.get('pc').status = 'ok'; // the probe is answering, so the row is online
    const snap = JSON.parse(JSON.stringify(m.snapshot(NOW + 500)));
    const row = snap.devices.find((d) => d.id === 'd-pc'); assert.equal(row.hasRate, false); assert.equal(snap.links.find((l) => l.id === 'pc').known, false);
    for (const hash of ['#now', '#devices']) {
      const html = (await render(snap, hash)).html();
      if (hash === '#now') { const busiest = html.match(/Busiest right now[^]*?<\/section>/); assert.ok(busiest, 'the list is there'); assert.doesNotMatch(busiest[0], /d-pc|MADE-UP/, 'the Busiest list leaves the row out'); }
      const mine = [...html.matchAll(/<button class="li"[^]*?<\/button>/g)].map((x) => x[0]).filter((x) => /MADE-UP/.test(x)); if (hash === '#devices') assert.ok(mine.length > 0, hash); // the Busiest list leaves out a row with no rate
      for (const x of mine) { assert.doesNotMatch(text(x), /\bbps\b/, hash + ': ' + text(x)); assert.match(text(x), /not measured/); }
    }
    const p = await render(snap, '#devices'); await p.click({ dev: 'd-pc' });
    const sheet = text(p.el('sheet').innerHTML); assert.doesNotMatch(sheet, /\bbps\b/); assert.match(sheet, /Speed is not measured yet for this device/);
    assert.doesNotMatch(sheet, /router keeps no count/, 'this computer is on the gateway, not cabled into the router'); assert.match(sheet, /Traffic, last/, 'its history shows whatever its speed says');
    const said = answer('what about MADE-UP', snap).text; assert.match(said, /not measured yet/); assert.doesNotMatch(said, /router keeps no count/);
    const hist = JSON.parse(await runTool('get_device_history', { device: 'MADE-UP' }, { snapshot: () => snap, device: async () => ({ hours: 24, bucketSec: 60, unit: 'bps', points: [], days: [], events: [] }) }));
    assert.equal(hist.error, undefined, 'history that exists is given'); assert.equal(hist.device, 'MADE-UP');
    m.onPc(THIS_PC(1200, 300));
    assert.equal(m.snapshot(NOW + 1000).devices.find((d) => d.id === 'd-pc').hasRate, true, 'and a number once it is measured');
  } finally { cleanup(); }
});

test('the table\'s Now row says "not measured" when the latest step was not measured', async () => {
  try {
    const { folder, file } = fresh(); const s1 = new Store(file); s1.putSample(T - 5 * MIN, 'internet', 4242, 77); s1.close();
    const m = open(folder, file); const snap = JSON.parse(JSON.stringify(m.snapshot(NOW)));
    const p = await loadPage(PAGE, { hash: '#network/gateway', charts: ['internet'], answers: { 'api/snapshot': snap, 'api/session': HERE } });
    await p.click({ tbl: 'internet' });
    const html = p.chartEls[0].innerHTML; const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td><td class="num">([^<]*)<\/td><td class="num">([^<]*)<\/td>/g)];
    assert.equal(rows[0][1], 'Now'); assert.equal(rows[0][2], '– not measured'); assert.equal(rows[0][3], '– not measured');
    assert.doesNotMatch(html, BAD);
  } finally { cleanup(); }
});

test('a live-log "down" over a router reading of "up" keeps the time of that reading, at 5 minutes and at 2 hours', () => {
  try {
    for (const ago of [5 * MIN, 2 * HOUR]) {
      const m = routerWorld(NOW); m.onRouterInfo({ wan: 'up' }, NOW); m.way('web', 'error', 'A made-up note');
      m.addEvents([{ ts: NOW + ago - MIN, kind: 'wan-down', severity: 'notice', title: 'A made-up title', detail: 'A made-up detail' }], 'syslog');
      const c = wanCard(m, NOW + ago); assert.equal(c.severity, 'warn'); assert.match(c.detail, /own reading, .+, said the link was up/, c.detail);
    }
  } finally { cleanup(); }
});

// ---- one outage, one id, around midnight ----

test('one outage has one id around midnight, red or yellow, and a dismissal holds', () => {
  try {
    const mid = new Date(NOW); mid.setHours(24, 0, 0, 0); const midnight = mid.getTime(); const at = midnight - 3 * MIN; // the router read "down" at 23:57
    const run = (ackAt) => {
      const m = routerWorld(at); m.way('web', 'error', 'A made-up note'); // the reader failed at 23:58
      const times = [midnight - 2 * MIN, midnight - 1 * MIN, midnight, midnight + 3 * MIN, midnight + 8 * MIN];
      const first = wanCard(m, times[0]); m.ack(wanCard(m, ackAt).id);
      const cards = times.map((t) => wanCard(m, t));
      for (const c of cards) { assert.equal(c.id, first.id, 'one id throughout'); assert.equal(c.id, 'wan:router:' + dayKey(at)); }
      return cards;
    };
    const a = run(midnight + 3 * MIN); assert.equal(a[3].severity, 'alert'); assert.equal(a[4].severity, 'warn', 'eleven minutes old at 00:08');
    assert.ok(a[3].acked && a[4].acked, 'dismissed at 00:03, still dismissed at 00:08');
    const b = run(midnight - 2 * MIN); assert.ok(b.every((c) => c.acked), 'dismissed at 23:58, still dismissed at 00:00 and 00:08');
    assert.notEqual(dayKey(midnight - 1), dayKey(midnight + 8 * MIN));
  } finally { cleanup(); }
});
