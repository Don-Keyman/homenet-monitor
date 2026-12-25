// one event for one join or leave, and an honest Router line when only the live log is on. Made-up lines only.
// The several lines the router writes for one join or leave are dropped before anything is kept or counted (dropRepeats in router-log.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { SyslogSource } from '../src/sources/syslog-udp.js';
import { parseLog, dropRepeats, CARRY_MAX } from '../src/sources/router-log.js';

const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0);
const M = '02:00:00:00:00:01'; const M2 = '02:00:00:00:00:02';
const BANDS = { eth6: '5 GHz', eth7: '2.4 GHz', 'wl0': '2.4 GHz' };
const stamp = (s) => `Dec 12 ${String(14 + Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const at = (sec) => stamp(sec);
const L = {
  leaveThin: (m = M, s = '14:02:11', i = 'eth6') => `<13>Dec 12 ${s} hostapd: ${i}: STA ${m} IEEE 802.11: disassociated`,
  leaveFull: (m = M, s = '14:02:11', i = 'eth6') => `<13>Dec 12 ${s} wlceventd: wlceventd_proc_event(685): ${i}: Deauth_ind ${m}, status: 0, reason: Station is leaving (3), rssi:0`,
  joinThin: (m = M, s = '14:02:14', i = 'eth6') => `<13>Dec 12 ${s} hostapd: ${i}: STA ${m} IEEE 802.11: associated`,
  joinFull: (m = M, s = '14:02:14', i = 'eth6') => `<13>Dec 12 ${s} wlceventd: wlceventd_proc_event(685): ${i}: ReAssoc ${m}, status: Successful (0), rssi:-48`,
  dhcp: (m = M, s = '14:02:15') => `<13>Dec 12 ${s} dnsmasq-dhcp[900]: DHCPACK(br0) 192.168.50.31 ${m} *`,
};
const NOW = new Date(2026, 11, 13);
const read = (lines) => parseLog(lines.join('\n'), { now: NOW, bands: BANDS });
const parse = (lines) => read(lines).events;
const rig = () => { const clock = { t: T0 }; const store = new Store(); return { clock, store, mon: new Monitor({ config: cfg(), store, now: () => clock.t }) }; };
const restart = (store) => new Monitor({ config: cfg(), store, now: () => T0 });
const rows = (store) => store.recentEvents(5000);
const sum = (events, kind) => events.filter((e) => e.kind === kind).reduce((n, e) => n + (e.count || 1), 0);
const titles = (events) => events.map((e) => e.title);

test('the five-event case from the house is three: one leave, one join, one address', () => {
  const ev = parse([L.leaveThin(), L.leaveFull(), L.joinThin(), L.joinFull(), L.dhcp()]);
  assert.equal(ev.length, 3);
  assert.match(ev.find((e) => e.kind === 'wifi-leave').title, /left on its own \(5 GHz Wi-Fi\)/); assert.equal(ev.find((e) => e.kind === 'wifi-leave').detail, 'Station is leaving (3)');
  assert.match(ev.find((e) => e.kind === 'wifi-join').title, /joined 5 GHz Wi-Fi, strong signal/);
  assert.ok(ev.some((e) => e.kind === 'dhcp'));
});

test('the full line is kept exactly as it was read, with the id it has without the change', () => {
  const full = parse([L.leaveFull()])[0];
  for (const order of [[L.leaveThin(), L.leaveFull()], [L.leaveFull(), L.leaveThin()]]) {
    const [kept] = parse(order); assert.equal(kept.title, full.title); assert.equal(kept.detail, full.detail); assert.equal(kept.idTs, full.idTs); assert.equal(kept.raw, full.raw); // the time differs by the millisecond that orders lines of one second, as on main
  }
  // in a store the same ids as before: a log imported before the change and again after it adds nothing
  const { mon } = rig(); mon.addEvents(parse([L.leaveFull()]), 'log');
  assert.equal(mon.addEvents(parse([L.leaveThin(), L.leaveFull()]), 'log'), 0);
});

test('either order, and three lines for one moment, are one event; the fuller words win', () => {
  for (const order of [[L.leaveThin(), L.leaveFull()], [L.leaveFull(), L.leaveThin()], [L.leaveThin(), L.leaveThin(), L.leaveFull()], [L.leaveFull(), L.leaveThin(), L.leaveFull()]]) {
    const ev = parse(order); assert.equal(ev.length, 1); assert.equal(ev[0].detail, 'Station is leaving (3)'); assert.equal(ev[0].count, 1);
  }
  for (const order of [[L.joinThin(), L.joinFull()], [L.joinFull(), L.joinThin()]]) { const ev = parse(order); assert.equal(ev.length, 1); assert.match(ev[0].title, /strong signal/); }
  const two = parse([L.leaveThin(), L.leaveThin()]); assert.equal(two.length, 1); // two thin lines: the first stands
});

test('the reviewer\'s case: 2 leaves and 2 joins, and reading it again and again changes nothing', () => {
  const lines = [L.leaveFull(M, '14:02:39'), L.leaveThin(M, '14:02:40'), L.joinThin(M, '14:02:41'), L.leaveThin(M, '14:02:43'), L.joinFull(M, '14:02:46')];
  const ev = parse(lines); assert.equal(sum(ev, 'wifi-leave'), 2); assert.equal(sum(ev, 'wifi-join'), 2);
  const store = new Store();
  restart(store).addEvents(ev, 'log'); const first = JSON.stringify(rows(store));
  for (let i = 0; i < 3; i++) { assert.equal(restart(store).addEvents(parse(lines), 'log'), 0); assert.equal(JSON.stringify(rows(store)), first); }
  assert.equal(sum(rows(store), 'wifi-leave'), 2); assert.equal(sum(rows(store), 'wifi-join'), 2);
});

test('a second real leave or join a minute later is kept; a flap inside 5 seconds keeps all three', () => {
  const ev = parse([L.leaveThin(), L.leaveFull(), L.joinFull(), L.leaveThin(M, '14:03:30'), L.leaveFull(M, '14:03:30')]);
  assert.equal(sum(ev, 'wifi-leave'), 2);
  const flap = parse([L.leaveFull(M, '14:02:11'), L.joinFull(M, '14:02:13'), L.leaveFull(M, '14:02:15')]); // the reader's own ten-minute rule shows the two leaves as one line with a count
  assert.equal(sum(flap, 'wifi-leave'), 2); assert.equal(sum(flap, 'wifi-join'), 1);
  assert.equal(sum(parse([L.leaveFull(M, '14:02:11'), L.leaveFull(M, '14:02:17')]), 'wifi-leave'), 2); // just over 5 seconds from the last line
  assert.equal(sum(parse([L.leaveFull(M, '14:02:11'), L.leaveFull(M, '14:02:16')]), 'wifi-leave'), 1); // exactly 5 seconds is still the same moment
  assert.equal(sum(parse([L.leaveThin(M, '14:02:11'), L.leaveThin(M, '14:02:15'), L.leaveThin(M, '14:02:19')]), 'wifi-leave'), 1); // each line is measured from the last line seen
});

test('other devices and other radios are untouched; a guest network folds with its parent radio', () => {
  assert.equal(parse([L.leaveFull(M), L.leaveFull(M2), L.leaveFull(M, '14:02:11', 'eth7')]).length, 3);
  assert.equal(parse([L.leaveThin(M, '14:02:11', 'eth6'), L.leaveFull(M, '14:02:12', 'eth6.1')]).length, 1);
  assert.equal(parse([L.leaveThin(M, '14:02:11', 'eth6'), L.leaveFull(M, '14:02:12', 'eth7.1')]).length, 2);
});

test('a log line that is not a join or leave of a device passes through untouched', () => {
  const ev = parse([L.dhcp(), L.dhcp(), L.joinFull()]);
  assert.equal(ev.filter((e) => e.kind === 'dhcp').reduce((n, e) => n + e.count, 0), 2);
  const keep = [{ kind: 'dhcp', mac: M, ts: T0 }, { kind: 'wifi-join', ts: T0 }, { kind: 'wifi-join', mac: M, ts: T0 }, null];
  assert.equal(dropRepeats(keep.slice(0, 3)).length, 3);
});

test('the import report: a dropped repeat was read, so the totals still add up', () => {
  const r = read([L.leaveThin(), L.leaveFull(), L.joinFull(), 'not a log line', L.dhcp()]);
  assert.equal(r.report.repeats, 1); assert.equal(r.report.read, 4); assert.equal(r.report.noise, 1);
  assert.equal(r.report.read + r.report.noise + r.report.unmatched, r.report.lines);
  assert.equal(r.events.length, 3);
});

// ---- the live log: a carry-over between batches ----
const live = (clock) => { const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => clock.t, bands: BANDS }); const got = []; s.onEvents = (ev) => got.push(...ev); return { s, got }; };
const feed = (s, clock, line, ms) => { clock.t = ms; s.handle(line, '203.0.113.9'); };

test('live log: a pair split across two seconds and across two flushes is one event; a leave a minute later still shows', () => {
  const clock = { t: T0 }; const { s, got } = live(clock);
  feed(s, clock, L.leaveFull(), T0 + 900); s.flush();
  feed(s, clock, L.leaveThin(), T0 + 1100); s.flush();
  assert.equal(got.length, 1); assert.equal(got[0].unverified, true); assert.equal(got[0].detail, 'Station is leaving (3)');
  feed(s, clock, L.leaveFull(), T0 + 61e3); s.flush(); assert.equal(got.length, 2);
});

test('live log: a thin line first and its full repeat in the next flush leaves the thin one standing; in one flush the full one wins', () => {
  const clock = { t: T0 }; const a = live(clock);
  feed(a.s, clock, L.leaveThin(), T0); a.s.flush(); feed(a.s, clock, L.leaveFull(), T0 + 1000); a.s.flush();
  assert.equal(a.got.length, 1); assert.equal(a.got[0].detail, null); assert.doesNotMatch(a.got[0].title, /on its own/);
  const b = live(clock);
  feed(b.s, clock, L.leaveThin(), T0); feed(b.s, clock, L.leaveFull(), T0 + 1000); b.s.flush();
  assert.equal(b.got.length, 1); assert.match(b.got[0].title, /on its own/);
});

test('live log: the carry-over is small and keeps only what is inside the window', () => {
  const mk = (n, kind, ts) => ({ kind, mac: `02:00:00:00:${(n >> 8).toString(16).padStart(2, '0')}:${(n & 255).toString(16).padStart(2, '0')}`, iface: 'eth6', ts, detail: 'x', rssi: -50 });
  const carry = new Map();
  const out = dropRepeats(Array.from({ length: CARRY_MAX + 300 }, (_, i) => mk(i, 'wifi-leave', T0 + i)), carry);
  assert.equal(out.length, CARRY_MAX + 300); assert.equal(carry.size, CARRY_MAX); // the oldest 300 went out
  assert.equal(dropRepeats([mk(CARRY_MAX + 299, 'wifi-leave', T0 + 2000)], carry).length, 0, 'a recent one is still remembered');
  assert.equal(dropRepeats([mk(0, 'wifi-leave', T0 + 2000)], carry).length, 1, 'the oldest was let go');
  dropRepeats([mk(1, 'wifi-join', T0 + 60e3)], carry); assert.ok(carry.size <= 1, 'entries outside the window are gone');
  // the live log keeps one in its own object, and it stays inside the limit
  const clock = { t: T0 }; const { s } = live(clock);
  for (let i = 0; i < 40; i++) { feed(s, clock, L.leaveFull(M, '14:02:11'), T0 + i * 1000); s.flush(); }
  assert.ok(s.carry.size <= CARRY_MAX);
});

// ---- brute force: the counted leaves and joins must equal the truth ----
const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function sequence(rand) {
  const lines = []; const truth = { 'wifi-leave': 0, 'wifi-join': 0 };
  const devices = [[M, 'eth6'], [M2, 'eth6'], [M, 'eth7']];
  for (const [mac, iface] of devices) {
    let sec = 1 + Math.floor(rand() * 5); let lastKind = null;
    const moments = 1 + Math.floor(rand() * 6);
    for (let k = 0; k < moments; k++) {
      const kind = rand() < 0.5 ? 'wifi-leave' : 'wifi-join';
      sec += kind === lastKind ? 6 + Math.floor(rand() * 90) : 1 + Math.floor(rand() * 4); // the same kind again needs more than 5 seconds from the last line
      const n = 1 + Math.floor(rand() * 3); let t = sec;
      for (let l = 0; l < n; l++) {
        const full = rand() < 0.5; const f = kind === 'wifi-leave' ? (full ? L.leaveFull : L.leaveThin) : (full ? L.joinFull : L.joinThin);
        lines.push({ sec: t, text: f(mac, at(t).slice(7), iface), kind }); t += Math.floor(rand() * 3);
      }
      sec = t; lastKind = kind; truth[kind]++;
    }
  }
  // the router writes in time order; lines of different devices that share a second keep a fixed order
  lines.sort((a, b) => a.sec - b.sec);
  return { lines, truth };
}

test('brute force with a fixed seed: counted leaves and joins equal the truth, in one batch and in random flushes', () => {
  const rand = rng(1282026);
  for (let n = 0; n < 400; n++) {
    const { lines, truth } = sequence(rand);
    const ev = parse(lines.map((l) => l.text));
    assert.equal(sum(ev, 'wifi-leave'), truth['wifi-leave'], `sequence ${n} leaves`); assert.equal(sum(ev, 'wifi-join'), truth['wifi-join'], `sequence ${n} joins`);
    // the live log, cut into random flushes
    const clock = { t: T0 }; const { s, got } = live(clock);
    for (const l of lines) { feed(s, clock, l.text, T0 + l.sec * 1000); if (rand() < 0.4) s.flush(); }
    s.flush();
    assert.equal(sum(got, 'wifi-leave'), truth['wifi-leave'], `live ${n} leaves`); assert.equal(sum(got, 'wifi-join'), truth['wifi-join'], `live ${n} joins`);
  }
});

test('20,000 join and leave lines are read in one pass, and a second import costs the same', () => {
  const mac = (n) => `02:00:00:00:${(n >> 8).toString(16).padStart(2, '0')}:${(n & 255).toString(16).padStart(2, '0')}`;
  const lines = Array.from({ length: 20000 }, (_, i) => (i % 2 ? L.joinFull : L.leaveThin)(mac(i % 500), stamp(Math.floor(i / 8)).slice(7))).join('\n');
  const took = [0, 1].map(() => { const t = performance.now(); parseLog(lines, { now: NOW }); return performance.now() - t; });
  console.log('20,000 lines:', took.map(Math.round).join(' ms, '), 'ms');
  assert.ok(Math.max(...took) < 3000, `took ${took}`);
});

test('Router status: the live log alone says so and is not ok; with another way on it is that way\'s word', () => {
  const { mon } = rig(); const router = () => mon.sources.get('router');
  assert.equal(router().status, 'off'); assert.equal(router().note, 'Not set up yet');
  mon.way('syslog', 'ok', '3 events from the live log');
  assert.equal(router().status, 'off'); assert.equal(router().note, 'Live log only: events as they happen, not checked. The router itself is not being read.');
  assert.equal(mon.snapshot(T0).sources.find((s) => s.id === 'router').status, 'off');
  mon.way('syslog', 'waiting', 'Listening for the router log'); assert.equal(router().note, WAITING_NOTE);
  mon.way('syslog', 'ok', 'again'); mon.way('web', 'ok', 'Read the router just now'); assert.equal(router().status, 'ok'); assert.equal(router().note, 'Read the router just now');
  mon.way('web', 'off', 'Not switched on'); mon.way('ssh', 'waiting', 'Connecting over SSH'); assert.equal(router().status, 'waiting'); assert.equal(router().note, 'Connecting over SSH');
  mon.way('ssh', 'off', 'Not switched on'); mon.way('web', 'error', 'refused'); assert.equal(router().status, 'error'); assert.equal(router().note, 'refused');
  assert.ok(mon.snapshot(T0).alerts.some((a) => a.id === 'source:router'));
});

const WAITING_NOTE = "Live log only: listening for the router's log. The router itself is not being read.";
const EVENTS_NOTE = 'Live log only: events as they happen, not checked. The router itself is not being read.';

test('Router status, live log only: listening with no line yet says it is listening, and stays off', () => {
  const { mon } = rig(); const router = () => mon.sources.get('router');
  mon.way('syslog', 'waiting', 'Listening for the router log');
  assert.equal(router().status, 'off'); assert.equal(router().note, WAITING_NOTE);
  const snap = mon.snapshot(T0); const src = snap.sources.find((s) => s.id === 'router');
  assert.equal(src.status, 'off'); assert.equal(src.note, WAITING_NOTE);
  assert.equal(snap.alerts.some((a) => a.id === 'source:router'), false);
});

test('Router status, live log only: a batch, then falling back to waiting, then the quiet-feed words', () => {
  const { mon } = rig(); const router = () => mon.sources.get('router');
  mon.way('syslog', 'waiting', 'Listening for the router log'); assert.equal(router().note, WAITING_NOTE);
  mon.way('syslog', 'ok', '3 events from the live log at 3:00 PM'); assert.equal(router().status, 'off'); assert.equal(router().note, EVENTS_NOTE);
  // nothing for a while: the way steps back to waiting by itself
  mon.sample(T0 + 10 * 60e3);
  assert.equal(mon.ways.get('syslog').state, 'waiting'); assert.equal(router().status, 'off'); assert.equal(router().note, WAITING_NOTE);
  mon.way('syslog', 'waiting', "Nothing has arrived from the router's saved address since 3:00 PM. 2 messages from another address were not taken.");
  assert.equal(router().status, 'off'); assert.equal(router().note, WAITING_NOTE);
  mon.way('syslog', 'ok', '1 event from the live log'); assert.equal(router().note, EVENTS_NOTE);
});

test('Router status, live log only: error, shut for want of an address, and off keep what they showed', () => {
  const { mon } = rig(); const router = () => mon.sources.get('router');
  mon.way('syslog', 'error', 'Could not listen for the router log: made-up refusal');
  assert.equal(router().status, 'error'); assert.equal(router().note, 'Could not listen for the router log: made-up refusal');
  mon.way('syslog', 'waiting', 'There is no address on the router network right now', true);
  assert.equal(router().status, 'off'); assert.equal(router().note, 'Not set up yet');
  mon.way('syslog', 'waiting', 'Listening for the router log'); assert.equal(router().note, WAITING_NOTE);
  mon.way('syslog', 'off', 'No saved log read yet'); assert.equal(router().note, 'Not set up yet');
  mon.way('syslog', 'needs-owner', 'Set the router address'); assert.equal(router().note, 'Set the router address');
});

test('Router status, live log only: with another way on, the note is that way\'s, as before', () => {
  const { mon } = rig(); const router = () => mon.sources.get('router');
  mon.way('syslog', 'waiting', 'Listening for the router log'); mon.way('ssh', 'waiting', 'Connecting over SSH');
  assert.equal(router().status, 'waiting'); assert.equal(router().note, 'Connecting over SSH');
  mon.way('ssh', 'off', 'Not switched on'); mon.way('push', 'waiting', 'Waiting for the router to send its numbers');
  assert.equal(router().status, 'waiting'); assert.equal(router().note, 'Waiting for the router to send its numbers');
  mon.way('push', 'off', 'Not switched on'); mon.way('web', 'needs-owner', 'Sign in needed');
  assert.equal(router().status, 'off'); assert.equal(router().note, 'Sign in needed');
});

test('Router status, live log only: the brief and the line at the top never say the router is read', () => {
  const { mon } = rig(); mon.way('syslog', 'waiting', 'Listening for the router log');
  const snap = mon.snapshot(T0);
  assert.equal(snap.sources.filter((s) => s.status === 'ok').length, 0);
  assert.doesNotMatch(JSON.stringify(snap.brief), /router (is|was) (being )?read|read from the router/i);
});

test('Router status: live log alone raises no alert, and nothing on stays off', () => {
  const { mon } = rig();
  mon.way('syslog', 'ok', 'x'); assert.equal(mon.snapshot(T0).alerts.some((a) => a.id === 'source:router'), false);
  mon.way('syslog', 'off', 'x'); assert.equal(mon.sources.get('router').note, 'Not set up yet');
});

