// The internet figure is honest about what it does not know yet.
// A pending pass's chart steps follow its settlement; a pass without a split waits for one instead of falling back to the sum of the ports at once;
// the sum of the ports is known only when every part is known; and a link whose reader has gone quiet is not known. All made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { loadPage } from './helpers/page.js';
import { stripTags } from './helpers/tags.js';
import { createApp } from '../src/app.js';
import { deviceBuckets } from '../src/tools.js';
import { BROADBAND_STOPPED, BROADBAND_SLOW_STOPPED } from '../src/sources/gateway.js';
import { runTool } from '../src/tools.js';
import { answer, makeBrief } from '../src/analyst.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const NOW = Date.UTC(2026, 11, 10, 18, 31, 0);
const STEP = 10e3; const MBPS = 125000;
const BAD = /Invalid Date|undefined|NaN|\bnull\b/;
const text = (html) => stripTags(html, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').replace(/&amp;/g, '&');
const SERIES = ['internet', 'pc', 'router', 'gwwifi', 'inside'];

const opened = [];
function cleanup() { while (opened.length) { const { store, folder } = opened.pop(); try { store.close(); } catch { /* already closed */ } rmSync(folder, { recursive: true, force: true }); } }
const cfg = (on = true) => ({ ...merge(DEFAULTS, { gateway: { pcPort: 'Port 1', routerPort: 'Port 2', broadband: { enabled: on } } }), home: '/nonexistent' });
const port = (name, mbps, tx, rx) => ({ name, up: true, linkBps: mbps * 1e6, txBytes: tx, rxBytes: rx });

/**
 * A house whose gateway counters grow by the rates (in Mbps) given to pass(). Port 1 is the PC's, Port 2 the router's.
 * One pass is one gateway read and the six history steps that follow it, a minute in all. The PC's own probe answers at every step.
 */
function rig({ on = true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'honest-')); const file = join(folder, 'history.db');
  const store = new Store(file); opened.push({ store, folder });
  const clock = { t: NOW };
  const m = new Monitor({ config: cfg(on), store, now: () => clock.t });
  const c = { s: [1e9, 1e9], a: [1e9, 1e9], rx: 5e11, tx: 1520 };
  let lastRead = NOW - 60e3; const slots = [];
  const probe = (r, ts) => m.onPc({ ts, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: r.pc[0] * MBPS, upBps: r.pc[1] * MBPS, programs: [], listeners: [] });
  const api = {
    m, c, clock, store, folder, file, slots,
    /** extra: nothing for a good page, an object to replace it, or a function given the good page. gateway: false when the gateway does not answer this pass. probeOn: false when the PC's probe is silent. */
    pass(r, extra, { gateway = true, probeOn = true } = {}) {
      c.s[0] += r.pc[0] * MBPS * 60; c.s[1] += r.pc[1] * MBPS * 60; c.a[0] += r.router[0] * MBPS * 60; c.a[1] += r.router[1] * MBPS * 60; c.rx += (r.bbDown || 0) * MBPS * 60;
      const readAt = lastRead + 60e3; lastRead = readAt; const mine = [];
      for (let k = 0; k < 6; k++) {
        const t = readAt + k * STEP; clock.t = t;
        if (probeOn) probe(r, t);
        if (k === 0 && gateway) {
          const good = { usable: true, rxBytes: c.rx, txBytes: c.tx };
          const bb = extra === undefined ? good : typeof extra === 'function' ? extra(good) : extra;
          m.onGateway({ ports: [port('Port 1', 1000, c.s[0], c.s[1]), port('Port 2', 1000, c.a[0], c.a[1])], wifiClients: [], ...(on ? { broadband: bb } : {}) }, t, 60000, 500);
        }
        m.sample(t); mine.push(Math.floor(t / STEP) * STEP);
      }
      slots.push(...mine);
      return mine;
    },
    snap: () => JSON.parse(JSON.stringify(m.snapshot(clock.t))),
  };
  return api;
}
const net = (s) => s.links.find((l) => l.id === 'internet');
const link = (s, id) => s.links.find((l) => l.id === id);
const QUIET = { pc: [0.2, 0.3], router: [0.3, 0.2], bbDown: 0.5 };
const BURST = { pc: [0.2, 300.3], router: [300.3, 0.2], bbDown: 0.5 }; // this computer sends about 300 Mbps to a device on the router: inside the house, 0.5 Mbps really from the internet
const idx = (h, slot) => h.series.internet.down.length - 1 - (h.end - slot) / STEP; // the place of a step in the history sent to the page
const totalsOf = (m) => { const t = m.snapshot(m.clock()).totals; const raw = m.totals; return { down: Math.round(raw.todayDown), up: Math.round(raw.todayUp), inside: Math.round(raw.todayInside), measuredSec: raw.measuredSec, portsSec: raw.portsSec, peak: Math.round(raw.peakDown), shown: [t.todayDown, t.todayUp, t.todayInside] }; };
const lengthsEqual = (h) => { const n = h.series.internet.down.length; for (const l of SERIES) { assert.equal(h.series[l].down.length, n, l + ' down'); assert.equal(h.series[l].up.length, n, l + ' up'); } };

function warmUp(h) { h.pass(QUIET); h.pass(QUIET); h.pass(QUIET); } // the first pass has no rates yet; then the split is measured

// ---- part 1: the chart follows the settlement of a pending pass ----

test('the real morning: a burst to the router cable is drawn as going out while pending, then moved to the inside line when the next pass confirms it', () => {
  try {
    const h = rig(); warmUp(h);
    assert.equal(h.snap().internet.measured, true);
    const base = totalsOf(h.m); // the first pass of the warm-up has no split, and what it adds is not what is looked at here
    const first = h.pass(BURST); // pending: over the margin once
    let hist = h.m.snapshot(h.clock.t).history;
    for (const slot of first) assert.ok(hist.series.internet.up[idx(hist, slot)] > 250 * MBPS, 'pending: the chart holds the burst as going out, as before');
    assert.equal(h.snap().internet.inside.pending, true);
    const second = h.pass(BURST); // confirms it
    const third = h.pass(BURST); h.pass(QUIET); h.pass(QUIET);
    hist = h.m.snapshot(h.clock.t).history;
    // the same readings give the same totals as before this change
    const end = totalsOf(h.m);
    assert.deepEqual({ down: end.down - base.down, up: end.up - base.up, inside: end.inside - base.inside, measuredSec: end.measuredSec - base.measuredSec, portsSec: end.portsSec - base.portsSec, peak: end.peak }, TOTALS_BURST, 'totals');
    for (const slot of first) {
      const i = idx(hist, slot);
      assert.ok(hist.series.internet.up[i] < 5 * MBPS, 'memory: almost nothing going out for the settled pass, got ' + hist.series.internet.up[i]);
      assert.ok(Math.abs(hist.series.inside.down[i] - 300 * MBPS) < 5 * MBPS, 'memory: the inside line holds the burst');
      assert.ok(hist.series.internet.down[i] < 2 * MBPS, 'coming in is not touched');
      const row = h.store.samples('internet', slot, slot); assert.equal(row.length, 1); assert.ok(row[0].up < 5 * MBPS, 'store: going out'); assert.ok(row[0].down < 2 * MBPS);
      const ins = h.store.samples('inside', slot, slot); assert.equal(ins.length, 1); assert.ok(Math.abs(ins[0].down - 300 * MBPS) < 5 * MBPS, 'store: inside');
    }
    for (const slot of [...second, ...third]) assert.ok(hist.series.inside.down[idx(hist, slot)] > 250 * MBPS, 'the later passes were stated at once');
    lengthsEqual(hist);
    // a fresh snapshot (the page's next fetch) and a restart from the store read the same
    const fresh = h.m.snapshot(h.clock.t + 1).history; assert.ok(fresh.series.internet.up[idx(fresh, first[0])] < 5 * MBPS);
    const again = new Monitor({ config: cfg(), store: h.store, now: () => h.clock.t });
    const back = again.snapshot(h.clock.t).history;
    for (const slot of first) {
      const i = idx(back, slot);
      assert.ok(back.series.internet.up[i] < 5 * MBPS, 'after a restart: going out'); assert.ok(Math.abs(back.series.inside.down[i] - 300 * MBPS) < 5 * MBPS, 'after a restart: inside');
    }
  } finally { cleanup(); }
});

test('a pending pass that is not confirmed keeps its steps as they were', () => {
  try {
    const h = rig(); warmUp(h);
    const first = h.pass(BURST); h.pass(QUIET); h.pass(QUIET);
    const hist = h.m.snapshot(h.clock.t).history;
    for (const slot of first) {
      const i = idx(hist, slot);
      assert.ok(hist.series.internet.up[i] > 250 * MBPS, 'going out stays'); assert.equal(hist.series.inside.down[i], 0, 'the inside line stays at its zero');
      const row = h.store.samples('internet', slot, slot); assert.ok(row[0].up > 250 * MBPS);
      assert.equal(h.store.samples('inside', slot, slot).length, 0);
    }
    lengthsEqual(hist);
    assert.ok(h.snap().totals.todayInside === 0);
  } finally { cleanup(); }
});

// ---- part 2: a pass without a split waits ----

test('a late broadband answer in the middle of a burst: its steps are not known for the internet, nothing is added, and the next good pass is measured again', () => {
  try {
    const h = rig(); warmUp(h);
    h.pass(BURST); // pending
    const before = totalsOf(h.m); const upBefore = h.m.totals.todayUp;
    const late = h.pass(BURST, (b) => ({ ...b, at: h.clock.t + 9000, took: 900 })); // answered long after the counters page
    const hist = h.m.snapshot(h.clock.t).history;
    for (const slot of late) {
      const i = idx(hist, slot);
      assert.equal(hist.series.internet.down[i], null); assert.equal(hist.series.internet.up[i], null);
      assert.equal(h.store.samples('internet', slot, slot).length, 0, 'nothing is saved for it');
    }
    const s = h.snap();
    const after = totalsOf(h.m);
    for (const k of ['down', 'inside', 'measuredSec', 'portsSec', 'peak']) assert.equal(after[k], before[k], k + ' is not touched by the pass with no split');
    const settled = h.m.totals.todayUp - upBefore; assert.ok(settled > 280 * MBPS * 60 && settled < 320 * MBPS * 60, 'only the held pass was settled, as not confirmed: ' + settled);
    assert.equal(net(s).known, false); assert.equal(s.internet.measured, false);
    assert.match(s.sources.find((x) => x.id === 'gateway').note, /waits for the next reading/);
    lengthsEqual(hist);
    // the next pass has a split again
    h.pass(BURST); assert.equal(net(h.snap()).known, true); assert.equal(h.snap().internet.measured, true);
  } finally { cleanup(); }
});

test('four passes in a row without a split: three wait, the fourth falls back to the sum of the ports with its note; a split ends the wait at once', () => {
  try {
    const h = rig(); warmUp(h);
    const late = (b) => ({ ...b, at: h.clock.t + 9000, took: 900 });
    const seen = []; const notes = [];
    for (let i = 0; i < 5; i++) { h.pass(QUIET, late); const s = h.snap(); seen.push([net(s).known, s.internet.measured]); notes.push(/sum of the gateway's ports/.test(s.sources.find((x) => x.id === 'gateway').note) ? 'sum' : /waits for the next reading/.test(s.sources.find((x) => x.id === 'gateway').note) ? 'waits' : 'other'); }
    assert.deepEqual(seen, [[false, false], [false, false], [false, false], [true, false], [true, false]], 'passes 1 to 3 wait, passes 4 and 5 are the sum of the ports');
    assert.deepEqual(notes, ['waits', 'waits', 'waits', 'sum', 'sum'], 'each pass says what is true');
    const s = h.snap();
    assert.ok(net(s).down > 0 && net(s).down < 2 * MBPS); assert.match(s.sources.find((x) => x.id === 'gateway').note, /sum of the gateway's ports/);
    assert.equal(h.m.totals.portsSec, 120, 'two passes of six steps');
    h.pass(QUIET); assert.equal(net(h.snap()).measured, true, 'a split ends the wait');
    h.pass(QUIET, late); assert.equal(net(h.snap()).known, false, 'and the next lapse waits again');
  } finally { cleanup(); }
});

test('at a start with the count on: nothing is shown as internet until the first split or the fourth pass; with the count off the sum of the ports is shown as soon as every part is known', () => {
  try {
    const on = rig(); const off = rig({ on: false });
    const wait = []; const sum = [];
    for (let i = 0; i < 4; i++) { on.pass(QUIET, { problem: 'made-up problem' }); wait.push(net(on.snap()).known); off.pass(QUIET); sum.push(net(off.snap()).known); }
    assert.deepEqual(wait, [false, false, false, true]);
    assert.deepEqual(sum, [false, true, true, true], 'the first pass has no rate for the router cable yet');
    const h = rig(); h.pass(QUIET); h.pass(QUIET); assert.equal(net(h.snap()).measured, true, 'the first split ends the wait'); assert.equal(net(h.snap()).known, true);
    assert.equal(on.m.totals.portsSec > 0, true); assert.equal(off.m.totals.measuredSec, 0);
    const first = rig(); first.pass(QUIET, { problem: 'made-up problem' }); const nothing = first.snap();
    assert.equal(net(nothing).known, false); assert.deepEqual(first.m.totals && [first.m.totals.todayDown, first.m.totals.todayUp, first.m.totals.measuredSec, first.m.totals.portsSec, first.m.totals.peakDown], [0, 0, 0, 0, 0]);
  } finally { cleanup(); }
});

test('a gateway read that says it will wait longer is still one pass', () => {
  try {
    const h = rig(); warmUp(h);
    for (let i = 0; i < 3; i++) { h.m.onGateway({ ports: [port('Port 1', 1000, 1e9, 1e9), port('Port 2', 1000, 1e9, 1e9)], wifiClients: [], broadband: { problem: 'made-up problem' } }, h.clock.t, 300000, 500); }
    assert.equal(h.m.noSplitRun, 3);
    h.m.sample(h.clock.t + 10e3); assert.equal(net(h.snap()).known, false);
  } finally { cleanup(); }
});

// ---- part 3: a part that is not known keeps the sum from being known; a quiet reader is not known ----

test('the sum of the ports waits only for the parts that have a reader: this computer alone, the gateway with no router port found, the usual house, and the count on with the gateway reader off', () => {
  try {
    const nic = { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 };
    const probe = (m, ts, down) => m.onPc({ ts, host: 'MADE-UP', nic, downBps: down, upBps: 0, programs: [], listeners: [] });
    // only this computer's probe is on: its link is the figure from its first rate, as before
    const a = rig({ on: false }); probe(a.m, NOW, 5 * MBPS); a.m.sample(NOW + 1000);
    assert.equal(net(a.snap()).known, true); assert.equal(net(a.snap()).down, 5 * MBPS); assert.equal(a.m.totals.portsSec, 10);
    // the count on in the settings but the gateway reader off: nothing waits
    const b = rig({ on: true }); probe(b.m, NOW, 5 * MBPS); b.m.sample(NOW + 1000);
    assert.equal(net(b.snap()).known, true, 'no waiting for a split when the gateway reader is off');
    // the gateway reader on, the router's port never identified: known once this computer and the gateway Wi-Fi are
    const c = rig({ on: false }); c.m.source('gateway', 'waiting', 'Starting'); c.m.source('pc', 'waiting', 'Starting');
    c.m.sample(NOW + 1000); assert.equal(net(c.snap()).known, false, 'nothing is known yet');
    const noRouter = (t) => ({ ports: [port('Port 7', 1000, 1e9, 1e9)], wifiClients: [] }); // no port is the router's
    c.m.onGateway(noRouter(), NOW + 2000, 60000, 500); c.m.sample(NOW + 3000); assert.equal(net(c.snap()).known, false, 'this computer is not known yet');
    probe(c.m, NOW + 4000, 3 * MBPS); c.m.sample(NOW + 5000);
    assert.equal(net(c.snap()).known, true); assert.equal(link(c.snap(), 'router').known, false); assert.equal(net(c.snap()).down, 3 * MBPS);
    // the gateway reader on, the probe off, a gateway that names the router's port but not this computer's: known once the router's cable and the gateway Wi-Fi are
    const e = rig({ on: false }); e.m.source('gateway', 'waiting', 'Starting');
    const noPc = (tx) => ({ ports: [port('Port 2', 1000, 1e9 + tx, 1e9), port('Port 7', 1000, 1e9, 1e9)], wifiClients: [] });
    e.m.onGateway(noPc(0), NOW, 60000, 500); e.m.sample(NOW + 1000); assert.equal(net(e.snap()).known, false, 'the router cable has no rate yet');
    e.m.onGateway(noPc(6e6), NOW + 60e3, 60000, 500); e.m.sample(NOW + 61e3);
    assert.equal(link(e.snap(), 'pc').known, false); assert.equal(net(e.snap()).known, true); assert.equal(net(e.snap()).down, 100000);
    // the usual house: the router's port is identified, so the figure waits for its rate too
    const d = rig({ on: false }); d.m.source('gateway', 'waiting', 'Starting');
    probe(d.m, NOW, 0); d.m.onGateway({ ports: [port('Port 1', 1000, 1e9, 1e9), port('Port 2', 1000, 1e9, 1e9)], wifiClients: [] }, NOW, 60000, 500); d.m.sample(NOW + 1000);
    assert.equal(net(d.snap()).known, false, 'the router cable has no rate yet');
    d.m.onGateway({ ports: [port('Port 1', 1000, 1e9, 1e9), port('Port 2', 1000, 1e9 + 6e6, 1e9)], wifiClients: [] }, NOW + 60e3, 60000, 500); probe(d.m, NOW + 60e3, 0); d.m.sample(NOW + 61e3);
    assert.equal(net(d.snap()).known, true);
  } finally { cleanup(); }
});

test('the gateway stops answering: the router cable and the gateway Wi-Fi are not known after the wait and its slack, and known again at the next read', async () => {
  try {
    const h = rig(); warmUp(h); h.pass(BURST); h.pass(BURST);
    assert.equal(link(h.snap(), 'router').known, true);
    const lastRead = h.clock.t - 50e3; // the read of the last pass; the wait is 60 s plus 30 s of slack
    const rows = () => ['router', 'gwwifi', 'internet'].map((l) => h.store.samples(l, 0, h.clock.t + 1e6).length);
    let totals = null; let rowsThen = null; let briefThen = null;
    for (let k = 1; k <= 18; k++) {
      const t = h.clock.t + STEP; h.clock.t = t; h.m.onPc({ ts: t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
      h.m.sample(t);
      const s = h.snap();
      if (t - lastRead <= 90e3) { assert.equal(link(s, 'router').known, true, 'still known at ' + (t - lastRead) / 1e3 + ' s'); }
      else {
        for (const id of ['router', 'gwwifi']) assert.equal(link(s, id).known, false, id + ' at ' + (t - lastRead) / 1e3 + ' s');
        assert.equal(net(s).known, false);
        if (!totals) { totals = JSON.stringify(totalsOf(h.m)); rowsThen = rows(); briefThen = s.brief.lines.join(' '); }
      }
    }
    assert.equal(JSON.stringify(totalsOf(h.m)), totals, 'nothing is added after that'); assert.deepEqual(rows(), rowsThen, 'nothing is written after that');
    assert.doesNotMatch(briefThen, /inside the house/, 'no inside-the-house sentence from a link that is not known');
    const hist = h.m.snapshot(h.clock.t).history; lengthsEqual(hist);
    assert.equal(hist.series.router.down.at(-1), null); assert.equal(hist.series.internet.down.at(-1), null);
    // the pages say so, with no stray words
    const snap = h.snap(); snap.devices = [];
    for (const hash of ['#now', '#devices', '#network/gateway', '#network/router', '#network/pc', '#activity']) {
      const p = await loadPage(PAGE, { hash, prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } });
      assert.doesNotMatch(text(p.html()), BAD, hash);
    }
    // the next read makes them known again
    h.pass(QUIET); const s = h.snap();
    assert.equal(link(s, 'router').known, true); assert.equal(link(s, 'gwwifi').known, true);
  } finally { cleanup(); }
});

test('this computer probe stops: its link is not known, not zero, and the heavy-upload card and the history stop with it', () => {
  try {
    const h = rig({ on: false }); const R = { pc: [0, 30], router: [0.3, 0.2] };
    for (let i = 0; i < 8; i++) h.pass(R); // 30 Mbps going out for 8 minutes
    let s = h.snap();
    assert.equal(link(s, 'pc').known, true); assert.ok(s.alerts.some((a) => a.kind === 'heavy-upload' && a.device === 'd-pc'), 'the card is there while the probe answers');
    const rowsBefore = h.store.samples('pc', 0, h.clock.t + 1e6).length;
    for (let i = 0; i < 2; i++) h.pass(R, undefined, { probeOn: false });
    s = h.snap();
    assert.equal(link(s, 'pc').known, false); assert.equal(link(s, 'pc').down, 0);
    const row = s.devices.find((d) => d.id === 'd-pc'); assert.equal(row.hasRate, false);
    assert.equal(s.alerts.some((a) => a.kind === 'heavy-upload'), false, 'no card from a link that is not known');
    const rowsAfter = h.store.samples('pc', 0, h.clock.t + 1e6).length;
    assert.ok(rowsAfter - rowsBefore <= 9, 'only the steps inside the wait were written, not all 12: ' + (rowsAfter - rowsBefore));
    const hist = h.m.snapshot(h.clock.t).history; lengthsEqual(hist); assert.equal(hist.series.pc.down.at(-1), null);
    assert.equal(net(s).known, false, 'the sum of the ports needs this computer too');
    h.pass(R); assert.equal(link(h.snap(), 'pc').known, true, 'known again at its next reading');
  } finally { cleanup(); }
});

test('the router cable fed by the router own numbers goes quiet by that source wait', () => {
  try {
    const folder = mkdtempSync(join(tmpdir(), 'honest-')); const store = new Store(join(folder, 'h.db')); opened.push({ store, folder });
    const clock = { t: NOW };
    const config = { ...merge(DEFAULTS, { gateway: { enabled: false } }), home: '/nonexistent' };
    const m = new Monitor({ config, store, now: () => clock.t });
    m.onRouterInfo({ wanRxBytes: 1000, wanTxBytes: 1000 }, NOW); clock.t = NOW + 60e3; m.onRouterInfo({ wanRxBytes: 61000, wanTxBytes: 61000 }, clock.t);
    m.sample(clock.t); assert.equal(m.snapshot(clock.t).links.find((l) => l.id === 'router').known, true);
    m.sample(clock.t + 80e3); assert.equal(m.snapshot(clock.t + 80e3).links.find((l) => l.id === 'router').known, true);
    m.sample(clock.t + 100e3); assert.equal(m.snapshot(clock.t + 100e3).links.find((l) => l.id === 'router').known, false);
  } finally { cleanup(); }
});

test('the screens drawn from a snapshot with a gap in the internet figure show no stray words', async () => {
  try {
    const h = rig(); warmUp(h); h.pass(BURST);
    h.pass(BURST, (b) => ({ ...b, at: h.clock.t + 9000, took: 900 }));
    const snap = h.snap(); snap.devices = [];
    assert.equal(net(snap).known, false);
    for (const style of ['plain', 'house']) for (const hash of ['#now', '#network/gateway', '#activity']) {
      const p = await loadPage(PAGE, { hash, prefs: { style }, answers: { 'api/snapshot': snap, 'api/session': HERE } });
      assert.doesNotMatch(text(p.html()), BAD, style + ' ' + hash);
    }
  } finally { cleanup(); }
});

const TOTALS_BURST = { down: 18750000, up: 18750000, inside: 6750000000, measuredSec: 300, portsSec: 0, peak: 62500 }; // what main gives for the same readings, from the first burst pass on

// ---- the router's own numbers feed the cable only once an answer has had WAN counts ----

function routerOnly() {
  const folder = mkdtempSync(join(tmpdir(), 'honest-')); const store = new Store(join(folder, 'h.db')); opened.push({ store, folder });
  const clock = { t: NOW };
  const config = { ...merge(DEFAULTS, { gateway: { enabled: false } }), home: '/nonexistent' };
  const m = new Monitor({ config, store, now: () => clock.t });
  const probe = () => m.onPc({ ts: clock.t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 4 * MBPS, upBps: 0, programs: [], listeners: [] });
  m.source('pc', 'waiting', 'Starting');
  return { m, clock, probe, step(secs = 10) { clock.t += secs * 1000; probe(); m.sample(clock.t); return m.snapshot(clock.t); } };
}

test('the router alone: a way that is waiting, or an answer with no WAN counts, does not keep this computer off the figure', () => {
  try {
    const r = routerOnly();
    r.m.way('web', 'waiting', 'Waiting for a sign-in'); r.probe(); r.m.sample(r.clock.t);
    assert.equal(net(r.m.snapshot(r.clock.t)).known, true, 'a way waiting for a sign-in'); assert.equal(net(r.m.snapshot(r.clock.t)).down, 4 * MBPS);
    r.m.way('web', 'error', 'Could not sign in'); assert.equal(net(r.step()).known, true, 'a way in error');
    r.m.way('web', 'ok', 'Read'); r.m.onRouterInfo({ cpuPct: 5, memPct: 40 }, r.clock.t); // an answer with no WAN counts
    const s = r.step(); assert.equal(net(s).known, true, 'an answer with no WAN counts'); assert.equal(net(s).down, 4 * MBPS);
  } finally { cleanup(); }
});

test('the router alone: once an answer has had WAN counts the cable is waited for; quiet, it is not known after the wait; known again at the next answer', () => {
  try {
    const r = routerOnly(); r.m.way('web', 'ok', 'Read');
    r.m.onRouterInfo({ wanRxBytes: 1000, wanTxBytes: 1000 }, r.clock.t);
    assert.equal(net(r.step()).known, false, 'WAN counts seen, but no rate for the cable yet');
    r.clock.t += 50e3; r.m.onRouterInfo({ wanRxBytes: 1000 + 50e3 * 1000, wanTxBytes: 1000 + 50e3 * 100 }, r.clock.t);
    let s = r.step(); assert.equal(net(s).known, true); assert.equal(link(s, 'router').known, true); assert.ok(net(s).down > 4 * MBPS + 100000, 'this computer and the cable: ' + net(s).down);
    for (let i = 0; i < 12; i++) s = r.step(); // 120 s with nothing from the router
    assert.equal(link(s, 'router').known, false); assert.equal(net(s).known, false, 'waited for, and not known');
    assert.equal(link(s, 'router').quiet, true);
    r.clock.t += 10e3; r.m.onRouterInfo({ wanRxBytes: 1000 + 200e3 * 1000, wanTxBytes: 1000 + 200e3 * 100 }, r.clock.t); s = r.step();
    assert.equal(link(s, 'router').known, true); assert.equal(net(s).known, true);
  } finally { cleanup(); }
});

// ---- the devices' charts do not need the internet figure ----

test('a device chart draws every minute when the internet figure was not known for some of them, as on main', () => {
  try {
    const folder = mkdtempSync(join(tmpdir(), 'honest-')); const store = new Store(join(folder, 'h.db')); opened.push({ store, folder });
    const clock = { t: NOW };
    const app = createApp({ config: { ...cfg(true), pc: { ...cfg(true).pc, enabled: false }, gateway: { ...cfg(true).gateway, enabled: false } }, store, now: () => clock.t });
    const m = app.monitor; m.source('gateway', 'waiting', 'Starting'); m.source('pc', 'waiting', 'Starting');
    const mac = '02:5e:10:00:00:d4'; const c = { s: 1e9, a: 1e9, rx: 5e11 };
    for (let min = 0; min < 8; min++) {
      c.s += 0.3 * MBPS * 60; c.a += 0.3 * MBPS * 60; c.rx += 0.5 * MBPS * 60;
      for (let k = 0; k < 6; k++) {
        const t = NOW + min * 60e3 + k * STEP; clock.t = t;
        m.onPc({ ts: t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0.2 * MBPS, upBps: 0.1 * MBPS, programs: [], listeners: [] });
        if (k === 0) m.onGateway({ ports: [port('Port 1', 1000, c.s, c.s), port('Port 2', 1000, c.a, c.a)], wifiClients: [{ mac, ip: '192.168.50.90', band: '5', rssi: -60, txBytes: 1000, rxBytes: 1000 }], broadband: min === 3 || min === 4 ? { usable: true, rxBytes: c.rx, txBytes: 1520, at: t + 9000, took: 900 } : { usable: true, rxBytes: c.rx, txBytes: 1520 } }, t, 60000, 500);
        m.sample(t);
      }
    }
    const id = m.snapshot(clock.t).devices.find((d) => d.mac === mac).id;
    assert.equal(net(m.snapshot(clock.t)).known, true, 'the end of the run is measured');
    assert.ok(store.samples('internet', NOW, clock.t).length < store.samples('pc', NOW, clock.t).length, 'some steps have no internet row, which is the case looked at');
    const pts = app.device(id, 1).points;
    assert.ok(pts.length >= 8, 'a point for every minute: ' + pts.length);
    for (let i = 1; i < pts.length; i++) assert.equal(new Date(pts[i].at) - new Date(pts[i - 1].at), 60e3, 'no minute is missing');
    assert.ok(pts.every((p) => p.in_avg === 0 && p.out_avg === 0), 'the averages are the same as with every step known: a zero for an idle device');
    store.close();
  } finally { cleanup(); }
});

// ---- this computer's link falls back to the gateway's count while its probe is quiet ----

test('the probe goes quiet: the gateway count for this computer is used until the probe answers again', () => {
  try {
    const h = rig(); const R = { pc: [0, 30], router: [0.3, 0.2], bbDown: 0.5 };
    warmUp(h); assert.equal(h.m.link.pc.src, 'pc');
    const passes = []; for (let i = 0; i < 8; i++) passes.push(h.pass(R, undefined, { probeOn: false })); // the probe is quiet for eight passes in a row
    const hist = h.m.snapshot(h.clock.t).history;
    for (const slots of passes.slice(2)) for (const slot of slots) { // from the first hand-over to the gateway's count, the link is known at every step, with the gateway's figure and never a made-up zero
      const i = idx(hist, slot); assert.ok(hist.series.pc.up[i] > 29 * MBPS && hist.series.pc.up[i] < 31 * MBPS, 'step ' + slot + ': ' + hist.series.pc.up[i]);
      const row = h.store.samples('pc', slot, slot); assert.equal(row.length, 1, 'a saved row for every step'); assert.ok(row[0].up > 29 * MBPS);
    }
    lengthsEqual(hist);
    const s = h.snap();
    assert.equal(link(s, 'pc').known, true, 'known again, from the gateway'); assert.equal(h.m.link.pc.src, 'gateway');
    assert.ok(Math.abs(link(s, 'pc').up - 30 * MBPS) < 1 * MBPS, 'the gateway count of its port: ' + link(s, 'pc').up);
    h.pass({ pc: [0, 10], router: [0.3, 0.2], bbDown: 0.5 }); // the probe answers again
    assert.equal(h.m.link.pc.src, 'pc'); assert.ok(Math.abs(link(h.snap(), 'pc').up - 10 * MBPS) < 1, 'the probe is used again');
  } finally { cleanup(); }
});

// ---- the answers and the words ----

function quietSnapshot() {
  const h = rig(); warmUp(h); h.pass(BURST);
  for (let k = 1; k <= 12; k++) { h.clock.t += STEP; h.m.onPc({ ts: h.clock.t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] }); h.m.sample(h.clock.t); }
  return h;
}

test('the Ask overview says "not known" for a link that is not known, never a zero', async () => {
  try {
    const h = quietSnapshot(); const snap = h.snap(); assert.equal(net(snap).known, false);
    const o = JSON.parse(await runTool('get_overview', {}, { snapshot: () => snap }));
    for (const l of o.links.filter((x) => ['internet', 'router', 'gwwifi'].includes(x.id))) { assert.equal(l.in_now, 'not known', l.id); assert.equal(l.out_now, 'not known', l.id); assert.equal(l.reading, 'no reading right now', l.id); }
    const st = o.links.find((x) => x.id === 'pc'); assert.notEqual(st.in_now, 'not known');
    assert.doesNotMatch(JSON.stringify(o), /NaN|undefined/);
  } finally { cleanup(); }
});

test('a link that was read and has gone quiet says "no reading right now"; one never read says "not measured yet"; page, brief and answers agree', async () => {
  try {
    const h = quietSnapshot(); const snap = h.snap(); snap.devices = [];
    for (const id of ['internet', 'router', 'gwwifi']) assert.equal(link(snap, id).quiet, true, id);
    assert.equal(link(snap, 'pc').quiet, undefined);
    const fresh = rig(); fresh.m.sample(NOW + 1000); const never = fresh.snap();
    for (const id of ['internet', 'router', 'gwwifi', 'pc']) { assert.equal(link(never, id).known, false); assert.equal(link(never, id).quiet, undefined, id + ' never read'); }
    assert.match(makeBrief(snap).lines.join(' '), /no reading right now/); assert.doesNotMatch(makeBrief(snap).lines.join(' '), /not measured yet/);
    assert.match(makeBrief(never).lines.join(' '), /not measured yet/);
    assert.match(answer('how is the router doing', snap).text, /no reading right now/); assert.match(answer('how is the internet doing', snap).text, /no reading right now/);
    assert.match(answer('how is the router doing', never).text, /not measured yet/);
    for (const hash of ['#now', '#network/gateway', '#network/router']) {
      const t = text((await loadPage(PAGE, { hash, prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html());
      assert.doesNotMatch(t, BAD, hash); assert.match(t, /no reading right now/, hash); assert.doesNotMatch(t, /not measured yet/, hash);
      const u = text((await loadPage(PAGE, { hash, prefs: { style: 'plain' }, answers: { 'api/snapshot': never, 'api/session': HERE } })).html());
      assert.match(u, /not measured yet/, hash); assert.doesNotMatch(u, /no reading right now/, hash);
    }
  } finally { cleanup(); }
});

test('the notes say what is true: the router cable, and the internet figure waiting for the gateway reader', () => {
  try {
    const h = quietSnapshot(); const quiet = h.snap();
    assert.match(link(quiet, 'router').note, /gateway has not answered lately/); assert.doesNotMatch(link(quiet, 'router').note, /find the router port/);
    assert.match(link(quiet, 'internet').note, /gone quiet/);
    // the gateway reader is on and has never answered: the figure is not known, and the note names the gateway reader
    const w = rig(); w.m.source('gateway', 'waiting', 'Starting'); w.m.source('pc', 'waiting', 'Starting'); w.m.onPc({ ts: NOW, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 4 * MBPS, upBps: 0, programs: [], listeners: [] }); w.m.sample(NOW + 1000);
    const s = w.snap(); assert.equal(net(s).known, false); assert.match(net(s).note, /gateway reader/); assert.match(link(s, 'router').note, /Waiting for the gateway reader to find the router port/);
    // no gateway reader at all
    const o = routerOnly(); o.probe(); o.m.sample(o.clock.t); const t = o.m.snapshot(o.clock.t);
    assert.match(link(t, 'router').note, /gateway is not being read/);
    o.m.way('web', 'waiting', 'Waiting'); assert.match(link(o.m.snapshot(o.clock.t), 'router').note, /not given its internet counts/); assert.doesNotMatch(link(o.m.snapshot(o.clock.t), 'router').note, /Waiting/);
  } finally { cleanup(); }
});

// ---- the second look ----

test('a day counted from the router stays the house\'s after a restart, before the router has answered again; one counted here alone stays this computer\'s', () => {
  try {
    const again = (r) => { r.m.sample(r.clock.t); return new Monitor({ config: r.m.cfg, store: r.m.store, now: () => r.clock.t }).snapshot(r.clock.t).totals.counted; };
    const alone = routerOnly(); alone.step(); alone.step(); assert.equal(alone.m.snapshot(alone.clock.t).totals.counted, 'pc'); assert.equal(again(alone), 'pc');
    const r = routerOnly(); r.m.way('web', 'ok', 'Read'); r.m.onRouterInfo({ wanRxBytes: 1000, wanTxBytes: 1000 }, r.clock.t);
    r.clock.t += 50e3; r.m.onRouterInfo({ wanRxBytes: 1000 + 50e6, wanTxBytes: 1000 + 5e6 }, r.clock.t);
    assert.equal(r.step().totals.counted, 'ports'); assert.equal(again(r), 'ports');
  } finally { cleanup(); }
});

test('the router alone gave WAN counts once, then answers without them: the figure is not known and says so; known again when the counts come back', () => {
  try {
    const r = routerOnly(); r.m.way('web', 'ok', 'Read');
    r.m.onRouterInfo({ wanRxBytes: 1000, wanTxBytes: 1000 }, r.clock.t);
    r.clock.t += 50e3; r.m.onRouterInfo({ wanRxBytes: 1000 + 50e6, wanTxBytes: 1000 + 5e6 }, r.clock.t);
    let s = r.step(); assert.equal(net(s).known, true);
    for (let i = 0; i < 12; i++) { r.m.onRouterInfo({ cpuPct: 5, memPct: 40 }, r.clock.t); s = r.step(); } // answers with no WAN counts, for longer than the wait
    assert.equal(link(s, 'router').known, false); assert.equal(net(s).known, false, 'not this computer alone, shown as the whole');
    assert.equal(net(s).quiet, true); assert.match(makeBrief(s).lines.join(' '), /no reading right now/);
    r.clock.t += 10e3; r.m.onRouterInfo({ wanRxBytes: 1000 + 200e6, wanTxBytes: 1000 + 20e6 }, r.clock.t); s = r.step();
    assert.equal(net(s).known, true);
  } finally { cleanup(); }
});

test('while the gateway feeds this computer link its note says so; the router cable note says why it has no reading when the gateway answers but its port is not live', () => {
  try {
    const h = rig(); warmUp(h);
    assert.match(link(h.snap(), 'pc').note, /the PC's own adapter/);
    for (let i = 0; i < 4; i++) h.pass(QUIET, undefined, { probeOn: false });
    assert.equal(h.m.link.pc.src, 'gateway'); assert.match(link(h.snap(), 'pc').note, /gateway's port for the PC/);
    // the gateway keeps answering, but the router's port is not live any more
    for (let k = 1; k <= 12; k++) {
      h.clock.t += STEP; h.m.onPc({ ts: h.clock.t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
      if (k % 6 === 1) h.m.onGateway({ ports: [port('Port 1', 1000, 2e9 + k, 2e9), { name: 'Port 2', up: false, linkBps: 0, txBytes: 0, rxBytes: 0 }], wifiClients: [] }, h.clock.t, 60000, 500);
      h.m.sample(h.clock.t);
    }
    const s = h.snap(); assert.equal(link(s, 'router').known, false);
    assert.match(link(s, 'router').note, /answering, but the port the router is plugged into is not live/); assert.doesNotMatch(link(s, 'router').note, /has not answered lately/);
  } finally { cleanup(); }
});

test('a given-up broadband page inside the wait ends the wait: the figure is the sum of the ports at once, with the sentence that says so', () => {
  try {
    for (const [problem, said] of [[BROADBAND_STOPPED, /not asked for again/], [BROADBAND_SLOW_STOPPED, /no longer being read/]]) {
      const h = rig(); warmUp(h);
      h.pass(QUIET, { problem }); const s = h.snap();
      assert.equal(net(s).known, true, 'no waiting for a page that will not be asked for'); assert.equal(net(s).measured, false);
      assert.match(s.sources.find((x) => x.id === 'gateway').note, said); assert.doesNotMatch(s.sources.find((x) => x.id === 'gateway').note, /waits for the next reading/);
      assert.ok(h.m.totals.portsSec > 0);
    }
  } finally { cleanup(); }
});

test('this computer row is never offline while the page is up: in the gap before the gateway takes over it has no reading right now', async () => {
  try {
    const h = rig(); warmUp(h);
    for (let k = 1; k <= 10; k++) { h.clock.t += STEP; h.m.sample(h.clock.t); } // the probe and the gateway both quiet for 100 s
    const snap = h.snap(); const row = snap.devices.find((d) => d.id === 'd-pc');
    assert.equal(row.online, true); assert.equal(row.hasRate, false); assert.equal(row.quiet, true);
    assert.match(answer('tell me about ' + row.name, snap).text, /no reading right now/); assert.doesNotMatch(answer('tell me about ' + row.name, snap).text, /not measured yet|offline/);
    const fresh = rig(); fresh.m.onPc({ ts: NOW, host: 'MADE-UP', nic: null, downBps: null, upBps: null, programs: [], listeners: [] }); fresh.m.sample(NOW + 1000);
    const f = fresh.snap().devices.find((d) => d.id === 'd-pc'); assert.equal(f.quiet, undefined, 'a row never read is not quiet');
    snap.devices = snap.devices.filter((d) => d.id === 'd-pc');
    for (const hash of ['#devices', '#network/pc']) {
      const t = text((await loadPage(PAGE, { hash, prefs: { style: 'plain' }, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html());
      assert.doesNotMatch(t, BAD, hash); assert.doesNotMatch(t, /Offline [1-9]/, hash); assert.match(t, /no reading right now/, hash);
    }
  } finally { cleanup(); }
});

test('the one query for the minutes the monitor ran gives the device chart the same points as reading every link', () => {
  try {
    const folder = mkdtempSync(join(tmpdir(), 'honest-')); const store = new Store(join(folder, 'h.db')); opened.push({ store, folder });
    const from = NOW; const to = NOW + 3 * 3600e3;
    for (let t = from; t <= to; t += STEP) { // each link has gaps of its own; the dev rows are every few minutes
      const n = (t - from) / STEP;
      if (n % 7 !== 0 && n % 50 < 40) store.putSample(t, 'internet', 100, 10);
      if (n % 11 !== 0) store.putSample(t, 'pc', 5, 5);
      if (n % 13 === 0 && n % 400 < 300) store.putSample(t, 'router', 1, 1);
      if (n % 17 === 0) store.putSample(t, 'gwwifi', 1, 1);
      if (n % 30 === 0) store.putSample(t, 'dev:m-02000000d400', 50 + n, 5);
    }
    const old = ['internet', 'pc', 'router', 'gwwifi'].flatMap((l) => store.samples(l, from, to));
    const rows = store.samples('dev:m-02000000d400', from, to);
    for (const [a, b] of [[from, from + 3600e3], [from, to], [from + 1800e3, to]]) {
      const want = deviceBuckets(rows, ['internet', 'pc', 'router', 'gwwifi'].flatMap((l) => store.samples(l, a, b)), a, b);
      const got = deviceBuckets(rows, store.ranMinutes(a, b), a, b);
      assert.deepEqual(got, want);
    }
    assert.ok(old.length > store.ranMinutes(from, to).length, 'one row for each minute, not for each step');
    store.close();
  } finally { cleanup(); }
});

test('probe off, the gateway feeds this computer link and then goes quiet: the row stays, with no reading right now, and has its rate again at the next reading', () => {
  try {
    const h = rig(); const row = () => h.snap().devices.find((d) => d.id === 'd-pc');
    assert.equal(row(), undefined, 'nothing has ever read this computer: no row');
    for (let i = 0; i < 3; i++) h.pass(QUIET, undefined, { probeOn: false });
    assert.equal(row().hasRate, true); assert.equal(row().online, true); assert.equal(h.m.pc, null);
    for (let k = 1; k <= 12; k++) { h.clock.t += STEP; h.m.sample(h.clock.t); } // the gateway is quiet for two minutes
    const r = row(); assert.ok(r, 'the row is still listed');
    assert.equal(r.online, true); assert.equal(r.quiet, true); assert.equal(r.hasRate, false);
    h.pass(QUIET, undefined, { probeOn: false });
    assert.equal(row().hasRate, true); assert.equal(row().quiet, undefined);
  } finally { cleanup(); }
});
