// The live log's limits and the unverified mark. Made-up addresses only (documentation ranges and the sample house).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { hashId } from '../src/util.js';
import { cleanText, normMac } from '../src/util.js';
import { DEFAULTS, merge, loadConfig } from '../src/config.js';
import { SyslogSource } from '../src/sources/syslog-udp.js';
import { createApp } from '../src/app.js';
import { runTool } from '../src/tools.js';
import { parseLog, collapse } from '../src/sources/router-log.js';

const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const T0 = Date.UTC(2026, 11, 12, 15, 0, 0);
const NETS = () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }];
const mac = (n) => `02:00:00:00:${(n >> 8).toString(16).padStart(2, '0')}:${(n & 255).toString(16).padStart(2, '0')}`;
const join1 = (m) => `<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc ${m}, status: Successful (0), rssi:-52`;
const monitorAt = (clock) => { const store = new Store(); return { store, mon: new Monitor({ config: cfg(), store, now: () => clock.t }) }; };

test('live-log lines are stamped on arrival, whatever date they claim', () => {
  let t = T0;
  const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => t });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle(join1(mac(1)).replace('Dec 10', 'Dec 14'), '203.0.113.9'); // dated days ahead
  s.flush();
  assert.equal(got.length, 1); assert.equal(got[0].ts, T0); assert.equal(got[0].unverified, true);
});

test('the live log keeps 20 lines a second and 20,000 a day, and says how many it dropped', () => {
  let t = T0;
  const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => t });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  let n = 0;
  for (let sec = 0; sec < 3; sec++) { for (let i = 0; i < 200; i++) s.handle(join1(mac(n++)), '203.0.113.9'); t += 1000; }
  s.flush(); assert.equal(got.length, 60);

  const clock = { t: T0 }; const { store, mon } = monitorAt(clock);
  const day = Array.from({ length: 25000 }, (_, i) => ({ ts: T0, kind: 'wifi-join', severity: 'info', title: `a device (${mac(i)}) joined` }));
  mon.addEvents(day, 'syslog');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM events').get().c, 20000);
  assert.equal(mon.liveLogDropped, 5000);
  // a restart on the same day does not give a fresh allowance
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  again.addEvents([{ ts: T0, kind: 'wifi-join', title: 'one more' }], 'syslog');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM events').get().c, 20000); assert.equal(again.liveLogDropped, 5001);
  // the next local day starts again
  clock.t += 36 * 3600e3;
  again.addEvents([{ ts: clock.t, kind: 'wifi-join', title: 'next day' }], 'syslog');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM events').get().c, 20001); assert.equal(again.liveLogDropped, 0);
});

test('a forged outside sign-in line cannot raise a red alert, and a forged "restored" line cannot close a real outage', () => {
  const clock = { t: T0 }; const { mon } = monitorAt(clock);
  mon.addEvents([{ ts: T0, kind: 'login-fail', severity: 'alert', title: 'A sign-in to the router failed from outside' }], 'syslog');
  let snap = mon.snapshot(T0);
  assert.equal(snap.alerts.find((a) => a.kind === 'login-fail').severity, 'warn');
  assert.equal(snap.events[0].unverified, true); assert.equal(snap.events[0].severity, 'notice');
  // a real outage, then a forged "restored" line that is newer
  mon.onRouterClients([], T0, 'web'); mon.onRouterInfo({ wan: 'down' }, T0); // a real reading comes with a read of the router, which is what the alert rests on
  clock.t = T0 + 5000;
  mon.addEvents([{ ts: clock.t, kind: 'wan-up', severity: 'info', title: 'The internet link is back' }], 'syslog');
  snap = mon.snapshot(clock.t);
  assert.equal(snap.alerts.find((a) => a.kind === 'wan-down').severity, 'alert');
  // an outage that came from another source is not closed either
  const two = monitorAt({ t: T0 }).mon;
  two.addEvents([{ ts: T0, kind: 'wan-down', severity: 'alert', title: 'The internet link dropped' }], 'router');
  two.addEvents([{ ts: T0 + 5000, kind: 'wan-up', title: 'The internet link is back' }], 'syslog');
  assert.equal(two.snapshot(T0 + 6000).alerts.some((a) => a.kind === 'wan-down'), true);
  // a real "restored" line still closes it
  two.addEvents([{ ts: T0 + 9000, kind: 'wan-up', title: 'The internet link is back again' }], 'router');
  assert.equal(two.snapshot(T0 + 10000).alerts.some((a) => a.kind === 'wan-down'), false);
  // a forged "down" line alone is never red
  const three = monitorAt({ t: T0 }).mon;
  three.addEvents([{ ts: T0, kind: 'wan-down', severity: 'alert', title: 'The internet link dropped' }], 'syslog');
  assert.notEqual(three.snapshot(T0).alerts.find((a) => a.kind === 'wan-down').severity, 'alert');
});

test('the same lines read from a saved log keep their own time and their level', () => {
  const { mon } = monitorAt({ t: T0 });
  for (const source of ['log', 'router']) {
    const ts = T0 - 7 * 86400e3 + (source === 'log' ? 0 : 1000);
    mon.addEvents([{ ts, kind: 'login-fail', severity: 'alert', title: `Failed sign-in ${source}` }], source);
    const ev = mon.events.find((e) => e.title === `Failed sign-in ${source}`);
    assert.equal(ev.ts, ts); assert.equal(ev.severity, 'alert'); assert.equal('unverified' in ev, false);
  }
});

test('the live log takes lines from an outside sender, drops and counts the rest, and keeps no address', () => {
  const s = new SyslogSource({ allowFrom: '203.0.113.9', bind: '127.0.0.1', houseAddress: () => true, now: () => T0 });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle(join1(mac(1)), '203.0.113.9'); s.flush(); assert.equal(got.length, 1);
  s.handle(join1(mac(2)), '198.51.100.4'); s.handle(join1(mac(3)), '198.51.100.4'); s.flush();
  assert.equal(got.length, 1); assert.equal(s.refusedFrom, 2);
  const keep = (o) => JSON.stringify(Object.entries(o).filter(([, v]) => typeof v !== 'function'));
  assert.equal(keep(s).includes('198.51.100.4'), false);
});

test('the live log will not start on every address, on an outside address, or without a sender', async () => {
  for (const bind of ['0.0.0.0', '', null, '203.0.113.9']) await assert.rejects(new SyslogSource({ allowFrom: '192.168.50.1', bind }).start(), /one address/);
  for (const allowFrom of [null, 'router.example', '127.0.0.1', '2001:db8::9']) await assert.rejects(new SyslogSource({ allowFrom, bind: '192.168.1.20' }).start(), /sends from/);
});

test('the quiet-feed note shows a count and a time and no address, for the live log and for push', async () => {
  let t = T0;
  const push = { bind: '192.168.50.20', close() {}, refusedFrom: 4, lastAccepted: null };
  const log = { start() { return Promise.resolve(); }, stop() {}, refusedFrom: 4, lastAccepted: null };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', sendsFrom: '203.0.113.9', listenOn: '192.168.50.20', push: { enabled: true }, syslog: { enabled: true } } }),
    store: new Store(), now: () => t, networks: NETS, pushListener: async () => push, sources: { syslog: log }, secrets: { read: () => 'k'.repeat(40), has: () => true } });
  try {
    await app.start();
    const ways = () => Object.fromEntries(app.snapshot().router.ways.map((w) => [w.id, w]));
    assert.doesNotMatch(ways().push.note, /another address/); assert.doesNotMatch(ways().syslog.note, /another address/);
    t += 31 * 60e3;
    for (const id of ['push', 'syslog']) {
      assert.match(ways()[id].note, /4 messages from another address/, id); assert.match(ways()[id].note, /Nothing has arrived/, id);
      assert.doesNotMatch(ways()[id].note, /\d+\.\d+\.\d+\.\d+/, id); assert.match(ways()[id].note, /netmon router-sender/, id);
    }
    // something got through: the note goes away
    log.lastAccepted = t; push.lastAccepted = t;
    assert.doesNotMatch(ways().push.note, /Nothing has arrived/); assert.doesNotMatch(ways().syslog.note, /Nothing has arrived/);
  } finally { await app.stop(); }
});

test("the router's outside address never reaches the page, the store or a name look-up", async () => {
  const OUT = '203.0.113.9';
  const asked = []; const namer = { name(ip) { asked.push(ip); return null; }, pump: async () => 0 };
  const store = new Store();
  const mon = new Monitor({ config: cfg(), store, now: () => T0, namer });
  mon.hideAddress(OUT);
  mon.onPc({ ts: T0, nic: { name: 'Ethernet', ip: '192.168.50.20', errors: 0, discards: 0 }, downBps: 1, upBps: 1, host: 'DESKTOP-PC', programs: [{
    name: 'app.exe', desc: null, conns: 3, outside: 3, inside: 0, listening: [],
    remotes: [{ host: OUT, ip: OUT, port: 443, what: 'https', conns: 2, inside: false }, { host: '198.51.100.20', ip: '198.51.100.20', port: 443, what: 'https', conns: 1, inside: false }] }] });
  mon.addEvents([{ ts: T0, kind: 'note', title: `Sign-in from ${OUT} failed`, detail: `from ${OUT}:443 and 203.0.113.19` }], 'syslog');
  const snap = mon.snapshot(T0);
  assert.equal(JSON.stringify(snap).includes(OUT), false);
  const p = snap.programs[0]; const r = p.remotes[0];
  assert.equal(r.host, "the router's outside address"); assert.equal('ip' in r, false); assert.equal(r.inside, true);
  assert.equal(p.inside, 2); assert.equal(p.outside, 1);
  assert.equal(asked.includes(OUT), false); assert.ok(asked.includes('198.51.100.20'));
  assert.ok(snap.events[0].detail.includes('203.0.113.19')); // a different address is left alone
  for (const row of store.db.prepare('SELECT body FROM events').all()) assert.equal(row.body.includes(OUT), false);
});

test("the app hides the router's outside address from the start, and not an inside one", async () => {
  const OUT = '203.0.113.9';
  const run = async (sendsFrom) => {
    const pc = { start() {}, stop() {} };
    const app = createApp({ config: cfg({ pc: { enabled: true }, gateway: { enabled: false }, router: { host: '192.168.50.1', sendsFrom } }), store: new Store(), networks: NETS, sources: { pc }, secrets: { read: () => null, has: () => false } });
    try {
      await app.start();
      pc.onSample({ ts: T0, nic: null, programs: [{ name: 'a.exe', conns: 1, outside: 1, inside: 0, listening: [], remotes: [{ host: sendsFrom, ip: sendsFrom, port: 443, what: 'https', conns: 1, inside: false }] }] });
      return JSON.stringify(app.snapshot().programs);
    } finally { await app.stop(); }
  };
  assert.equal((await run(OUT)).includes(OUT), false);
  assert.equal((await run('192.168.50.7')).includes('192.168.50.7'), true);
});

test('the live log listens on what listenAddressFor gives, and a saved router.syslog.bind changes nothing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-sys-'));
  try {
    const make = (router) => { writeFileSync(join(home, 'config.json'), JSON.stringify({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', ...router, syslog: { enabled: true, bind: '0.0.0.0' } } })); return loadConfig({ home }); };
    const run = async (config, nets = NETS) => {
      const seen = []; const app = createApp({ config, store: new Store(), networks: nets, sources: { syslog: (o) => { seen.push(o); return { start() { return Promise.resolve(); }, stop() {} }; } }, secrets: { read: () => null, has: () => false } });
      try { await app.start(); return { seen, way: app.snapshot().router.ways.find((w) => w.id === 'syslog') }; } finally { await app.stop(); }
    };
    const two = () => [...NETS(), { name: 'Ethernet', address: '192.168.50.21', netmask: '255.255.255.0' }];
    let r = await run(make({ listenOn: '192.168.50.21' }), two);
    assert.equal(r.seen.length, 1); assert.equal(r.seen[0].bind, '192.168.50.21'); assert.equal(r.seen[0].allowFrom, '192.168.50.1'); assert.match(r.way.note, /no longer used/);
    r = await run(make({})); assert.equal(r.seen[0].bind, '192.168.50.20');
    // no address on the router's network: nothing is started, and the words say so
    r = await run(make({}), () => []); assert.equal(r.seen.length, 0); assert.equal(r.way.state, 'error');
    // an unusable sender: the owner is asked, nothing is started
    r = await run(make({ sendsFrom: '127.0.0.1' })); assert.equal(r.seen.length, 0); assert.equal(r.way.state, 'needs-owner');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a live-log "link back" closes a live-log "link down", and only that', () => {
  const both = monitorAt({ t: T0 }).mon;
  both.addEvents([{ ts: T0, kind: 'wan-down', severity: 'alert', title: 'The internet link dropped' }], 'syslog');
  assert.equal(both.snapshot(T0).alerts.some((a) => a.kind === 'wan-down'), true);
  both.addEvents([{ ts: T0 + 5000, kind: 'wan-up', title: 'The internet link is back' }], 'syslog');
  assert.equal(both.snapshot(T0 + 6000).alerts.some((a) => a.kind === 'wan-down'), false);
  // a believed outage stays open through a live-log down and back after it
  const real = monitorAt({ t: T0 }).mon;
  real.addEvents([{ ts: T0, kind: 'wan-down', severity: 'alert', title: 'The internet link dropped' }], 'router');
  real.addEvents([{ ts: T0 + 1000, kind: 'wan-down', title: 'The internet link dropped, says the live log' }, { ts: T0 + 2000, kind: 'wan-up', title: 'The internet link is back' }], 'syslog');
  assert.equal(real.snapshot(T0 + 3000).alerts.find((a) => a.kind === 'wan-down').severity, 'alert');
  // the router's own reading stays open too
  const rd = monitorAt({ t: T0 }).mon; rd.onRouterClients([], T0, 'web'); rd.onRouterInfo({ wan: 'down' }, T0);
  rd.addEvents([{ ts: T0 + 1000, kind: 'wan-down', title: 'down, live log' }, { ts: T0 + 2000, kind: 'wan-up', title: 'back, live log' }], 'syslog');
  assert.equal(rd.snapshot(T0 + 3000).alerts.find((a) => a.kind === 'wan-down').severity, 'alert');
});

test('a flood of forged live-log lines cannot push real events or real red cards out, even across a restart', () => {
  const clock = { t: T0 }; const { store, mon } = monitorAt(clock);
  mon.addEvents([{ ts: T0 - 3600e3, kind: 'login-fail', severity: 'alert', title: 'A sign-in to the router failed from outside' }], 'router');
  mon.addEvents([{ ts: T0 - 1800e3, kind: 'wan-down', severity: 'alert', title: 'The internet link dropped' }], 'router');
  mon.addEvents([{ ts: T0 - 900e3, kind: 'router-note', severity: 'info', title: 'A real router note' }], 'router');
  const forged = Array.from({ length: 400 }, (_, i) => ({ ts: T0 + i * 10, kind: 'wifi-join', title: `a device (${mac(i)}) joined` }));
  for (let i = 0; i < 400; i += 50) mon.addEvents(forged.slice(i, i + 50), 'syslog');
  const check = (m, label) => {
    const snap = m.snapshot(T0 + 5000);
    assert.equal(snap.alerts.find((a) => a.kind === 'login-fail').severity, 'alert', label);
    assert.equal(snap.alerts.find((a) => a.kind === 'wan-down').severity, 'alert', label);
    assert.ok(snap.events.some((e) => e.title === 'A real router note'), label);
    assert.ok(snap.events.some((e) => e.unverified === true), label); // the newest forged ones still show
    assert.ok(m.events.length <= 400, label); assert.ok(m.events.filter((e) => e.unverified).length <= 200, label); // never more than half of the 400 kept
  };
  check(mon, 'running');
  check(new Monitor({ config: cfg(), store, now: () => clock.t }), 'after a restart');
});

test("the router's outside address does not reach the page or a name look-up through a device's talking-to list", () => {
  const OUT = '203.0.113.9'; const asked = []; const namer = { name(ip) { asked.push(ip); return null; }, pump: async () => 0 };
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0, namer });
  mon.hideAddress(OUT);
  mon.onRouterClients([{ mac: '02:00:00:00:00:a1', name: 'Den TV', ip: '192.168.50.21', online: true, talking: [{ host: OUT, what: 'https' }, { host: '198.51.100.20', what: 'https' }] }], T0);
  const snap = mon.snapshot(T0);
  assert.equal(JSON.stringify(snap).includes(OUT), false);
  const tv = snap.devices.find((d) => d.name === 'Den TV');
  assert.deepEqual(tv.talking.find((t) => t.host === "the router's outside address"), { host: "the router's outside address", what: 'https' });
  assert.equal(asked.includes(OUT), false); assert.ok(asked.includes('198.51.100.20'));
});

test('get_events passes the unverified mark to the assistant', async () => {
  const { mon } = monitorAt({ t: T0 });
  mon.addEvents([{ ts: T0, kind: 'wifi-join', title: 'live one' }], 'syslog'); mon.addEvents([{ ts: T0 - 1000, kind: 'wifi-join', title: 'real one' }], 'router');
  const out = JSON.parse(await runTool('get_events', {}, { snapshot: () => mon.snapshot(T0) }));
  assert.equal(out.find((e) => e.title === 'live one').unverified, true); assert.equal(out.find((e) => e.title === 'real one').unverified, undefined);
});

test('the quiet-feed note counts refusals since the last accepted line, not a running total', async () => {
  let t = T0;
  const log = { start() { return Promise.resolve(); }, stop() {}, refusedFrom: 1, lastAccepted: null };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', syslog: { enabled: true } } }),
    store: new Store(), now: () => t, networks: NETS, sources: { syslog: log }, secrets: { read: () => null, has: () => false } });
  try {
    await app.start();
    const note = () => app.snapshot().router.ways.find((w) => w.id === 'syslog').note;
    log.lastAccepted = t; log.refusedFrom = 1; app.snapshot(); // a line got through; one stray message was turned away before it
    t += 40 * 60e3; assert.doesNotMatch(note(), /another address/); // quiet for 40 minutes, but nothing refused since
    log.refusedFrom = 3; assert.match(note(), /2 messages from another address/);
  } finally { await app.stop(); }
});

test('a stand-in listener goes through the same listen-address step as the real one', async () => {
  let started = false;
  const log = { start() { started = true; return Promise.resolve(); }, stop() {} };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', syslog: { enabled: true } } }),
    store: new Store(), networks: () => [], sources: { syslog: log }, secrets: { read: () => null, has: () => false } });
  try { await app.start(); assert.equal(started, false); assert.equal(app.snapshot().router.ways.find((w) => w.id === 'syslog').state, 'error'); } finally { await app.stop(); }
});

test('after a big saved-log import the live log still shows, and nothing believed is dropped to make room', () => {
  const clock = { t: T0 }; const { mon } = monitorAt(clock);
  mon.addEvents(Array.from({ length: 500 }, (_, i) => ({ ts: T0 - 86400e3 + i * 1000, kind: 'wifi-join', title: `imported ${i}` })), 'log');
  const live = Array.from({ length: 30 }, (_, i) => ({ ts: T0 + i, kind: 'wifi-join', title: `a device (${mac(i)}) joined live` }));
  mon.addEvents(live, 'syslog');
  const snap = mon.snapshot(T0 + 100);
  assert.equal(snap.events.filter((e) => e.unverified).length, 30); // live ones show, as many as there are
  assert.equal(mon.events.filter((e) => !e.unverified).length, 400); assert.ok(mon.events.filter((e) => e.unverified).length <= 200);
  // more live lines never take a believed place
  mon.addEvents(Array.from({ length: 300 }, (_, i) => ({ ts: T0 + 1000 + i, kind: 'wifi-join', title: `later live ${i}` })), 'syslog');
  assert.equal(mon.events.filter((e) => !e.unverified).length, 400); assert.equal(mon.events.filter((e) => e.unverified).length, 200);
});

test('a down line and a back line in one datagram: the later line is the newer event and no card is left', () => {
  const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => T0 });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle('<13>Dec 10 14:02:11 WAN Connection: Ethernet link down.\n<13>Dec 10 14:02:11 WAN Connection: WAN was restored.', '203.0.113.9'); s.flush();
  assert.deepEqual(got.map((e) => e.kind), ['wan-down', 'wan-up']); assert.ok(got[1].ts > got[0].ts);
  const { mon } = monitorAt({ t: T0 }); mon.addEvents(got, 'syslog');
  assert.equal(mon.snapshot(T0 + 100).alerts.some((a) => a.kind === 'wan-down'), false);
});

// ---- five more small points about the live log's limits ----

const DOWN = '<13>Dec 10 14:02:11 WAN Connection: Ethernet link down.';
const BACK = '<13>Dec 10 14:02:11 WAN Connection: WAN was restored.';
const wanOpen = (mon, at) => mon.snapshot(at).alerts.some((a) => a.kind === 'wan-down');

test('71.1 down, back, down leaves the yellow card up: in one datagram, and in three inside the flush window', () => {
  for (const split of [false, true]) {
    let t = T0;
    const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => t });
    const got = []; s.onEvents = (ev) => got.push(...ev);
    if (split) for (const l of [DOWN, BACK, DOWN]) { s.handle(l, '203.0.113.9'); t += 100; } else s.handle([DOWN, BACK, DOWN].join('\n'), '203.0.113.9');
    s.flush();
    assert.deepEqual(got.map((e) => e.kind), ['wan-down', 'wan-up', 'wan-down']);
    const { mon } = monitorAt({ t: T0 }); mon.addEvents(got, 'syslog');
    assert.equal(wanOpen(mon, T0 + 1000), true, split ? 'three datagrams' : 'one datagram');
  }
  // bursts of the same thing still fold when nothing opposite comes between them
  const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => T0 });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle([DOWN, DOWN, DOWN].join('\n'), '203.0.113.9'); s.flush();
  assert.equal(got.length, 1); assert.equal(got[0].count, 3);
});

test('71.2 a clock set back does not leave the line stamps ahead', () => {
  let t = T0;
  const s = new SyslogSource({ allowFrom: '203.0.113.9', now: () => t });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle(join1(mac(1)), '203.0.113.9'); s.handle(join1(mac(2)), '203.0.113.9'); // same millisecond: one apart
  t = T0 - 3600e3; // the computer's clock is set back an hour
  s.handle(join1(mac(3)), '203.0.113.9');
  s.flush();
  assert.deepEqual(got.map((e) => e.ts), [T0, T0 + 1, T0 - 3600e3]);
});

test('71.3 a restart reloads as many events as memory holds: 400 believed and 200 unverified', () => {
  const clock = { t: T0 }; const { store, mon } = monitorAt(clock);
  mon.addEvents(Array.from({ length: 400 }, (_, i) => ({ ts: T0 - 1e6 + i, kind: 'wifi-join', title: `believed ${i}` })), 'log');
  mon.addEvents(Array.from({ length: 200 }, (_, i) => ({ ts: T0 - 1e6 + i, kind: 'wifi-join', title: `live ${i}` })), 'syslog');
  const count = (m) => [m.events.filter((e) => !e.unverified).length, m.events.filter((e) => e.unverified).length];
  assert.deepEqual(count(mon), [400, 200]);
  assert.deepEqual(count(new Monitor({ config: cfg(), store, now: () => clock.t })), [400, 200]);
});

test('71.4 a live log that could not start is tried again once a minute, one listener at a time, and stop() ends it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((ok) => setImmediate(ok)); };
  let nets = []; const made = []; let open = 0;
  const make = () => { const l = { started: false, stopped: false, start() { this.started = true; open++; return Promise.resolve(); }, stop() { if (this.started && !this.stopped) open--; this.stopped = true; } }; made.push(l); return l; };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', syslog: { enabled: true } } }),
    store: new Store(), networks: () => nets, sources: { syslog: make }, secrets: { read: () => null, has: () => false } });
  const way = () => app.snapshot().router.ways.find((w) => w.id === 'syslog');
  try {
    await app.start();
    assert.equal(made.length, 0); assert.equal(way().state, 'error');
    mock.timers.tick(30e3); await flush(); assert.equal(made.length, 0); // not before a minute
    nets = NETS();
    mock.timers.tick(30e3); await flush();
    assert.equal(made.length, 1); assert.equal(open, 1); assert.equal(way().state, 'waiting');
    mock.timers.tick(10 * 60e3); await flush(); assert.equal(made.length, 1); assert.equal(open, 1); // listening: no more tries
  } finally { await app.stop(); mock.timers.reset(); }

  // a try that fails is closed before the next one, so two listeners are never open; stop() ends the trying
  mock.timers.enable({ apis: ['setTimeout'] });
  made.length = 0; open = 0; let fail = true; nets = NETS();
  const flaky = () => { const l = make(); const start = l.start.bind(l); l.start = () => { if (fail) { l.started = true; open++; return Promise.reject(new Error('busy')); } return start(); }; return l; };
  const app2 = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', syslog: { enabled: true } } }),
    store: new Store(), networks: () => nets, sources: { syslog: flaky }, secrets: { read: () => null, has: () => false } });
  try {
    await app2.start(); assert.equal(made.length, 1); assert.equal(open, 0);
    mock.timers.tick(60e3); await flush(); assert.equal(made.length, 2); assert.equal(open, 0);
    fail = false; mock.timers.tick(60e3); await flush(); assert.equal(made.length, 3); assert.equal(open, 1);
  } finally { await app2.stop(); }
  assert.equal(open, 0);
  fail = true; const before = made.length; mock.timers.tick(10 * 60e3); await flush(); assert.equal(made.length, before); // no try after stop()
  mock.timers.reset();
});

// ---- the saved-log import. ----

const NOW = new Date(2026, 11, 10, 12, 0, 0);
const MA = '02:00:00:00:00:01';
const clockAt = (i) => `21:${String(30 + Math.floor(i / 600)).padStart(2, '0')}:${String(Math.floor(i / 10) % 60).padStart(2, '0')}`;
const logDown = (hms) => `Dec  9 ${hms} WAN Connection: Ethernet link down.`;
const logBack = (hms) => `Dec  9 ${hms} WAN Connection: WAN was restored.`;
const importInto = (mon, text) => { const r = parseLog(text, { now: NOW }); mon.addEvents(r.events, 'log'); return r; };

test('71.A a device that keeps joining and leaving, and one address switching ports, fold as before; the outage card stays', () => {
  const lines = [logDown('21:29:00'), `Dec  9 21:29:05 dnsmasq-dhcp[1]: DHCPACK(br0) 192.168.50.30 ${MA} made-up-phone`];
  for (let i = 0; i < 1500; i++) {
    lines.push(`Dec  9 ${clockAt(i)} wlceventd: wlceventd_proc_event(722): eth6: Assoc ${MA}, status: Successful (0), rssi:-52`);
    lines.push(`Dec  9 ${clockAt(i)} wlceventd: wlceventd_proc_event(645): eth6: Deauth_ind ${MA}, status: 0, reason: Disassociated due to inactivity (4), rssi:-71`);
  }
  const { mon } = monitorAt({ t: T0 });
  const r = importInto(mon, lines.join('\n'));
  assert.equal(r.events.length, 4); assert.equal(r.cutEvents, 0);
  assert.equal(mon.snapshot(T0).alerts.find((a) => a.kind === 'wan-down')?.severity, 'alert');
  const drops = [];
  for (let i = 0; i < 3000; i++) drops.push(`Dec  9 ${clockAt(i)} kernel: DROP IN=eth0 OUT= MAC=02:00:00:00:00:02:02:00:00:00:00:03:08:00 SRC=198.51.100.9 DST=192.0.2.10 LEN=40 PROTO=TCP SPT=51234 DPT=${i % 2 ? 3389 : 23} WINDOW=1024`);
  assert.equal(parseLog(drops.join('\n'), { now: NOW }).events.length, 2);
});

test('71.A the live log: down, back, down still stays three events with the yellow card up', () => {
  const got = collapse([{ kind: 'wan-down', title: 'd', ts: 1 }, { kind: 'wan-up', title: 'u', ts: 2 }, { kind: 'wan-down', title: 'd', ts: 3 }]);
  assert.deepEqual(got.map((e) => e.kind), ['wan-down', 'wan-up', 'wan-down']);
  const cable = [{ kind: 'port-down', title: 'd', port: 2, iface: 'eth1', ts: 1 }, { kind: 'port-up', title: 'u', port: 2, iface: 'eth1', ts: 2 }, { kind: 'port-down', title: 'd', port: 2, iface: 'eth1', ts: 3 }];
  assert.equal(collapse(cable).length, 3);
  assert.equal(collapse([cable[0], { ...cable[1], port: 3 }, cable[2]]).length, 2); // another cable's "up" is not the opposite
});

test('71.B a saved log with down, back, down in one second (or back, down, back) gives the right card, after a restart too, and a second import adds nothing', () => {
  for (const [seq, open] of [[[logDown, logBack, logDown], true], [[logBack, logDown, logBack], false]]) {
    const clock = { t: T0 }; const { store, mon } = monitorAt(clock);
    const text = seq.map((f) => f('21:40:00')).join('\n');
    const r = importInto(mon, text);
    assert.equal(r.events.length, 3);
    assert.equal(mon.events.length, 3);
    assert.equal(wanOpen(mon, T0 + 1000), open);
    assert.equal(wanOpen(new Monitor({ config: cfg(), store, now: () => clock.t }), T0 + 1000), open);
    assert.equal(mon.addEvents(parseLog(text, { now: NOW }).events, 'log'), 0); // the same file again
  }
});


// ---- ids stay what they were. ----

const ids = (mon) => mon.events.map((e) => e.id).sort();
const MIXED = [
  `Dec  9 21:50:00 wlceventd: wlceventd_proc_event(722): eth6: Assoc ${MA}, status: Successful (0), rssi:-52`,
  `Dec  9 21:50:00 dnsmasq-dhcp[1]: DHCPACK(br0) 192.168.50.30 ${MA} made-up-phone`,
  'Dec  9 21:50:00 wlceventd: wlceventd_proc_event(645): eth6: Deauth_ind 02:00:00:00:00:02, status: 0, reason: Disassociated due to inactivity (4), rssi:-71',
  `Dec  9 21:50:00 wlceventd: wlceventd_proc_event(722): eth6: Assoc ${MA}, status: Successful (0), rssi:-52`,
  logDown('21:50:00'), logBack('21:50:00'),
  'Dec  9 21:50:01 HTTP login: Detect abnormal logins at 2 times. The newest one was from 203.0.113.77.',
  'Dec  9 21:50:01 HTTP login: Detect abnormal logins at 2 times. The newest one was from 203.0.113.77.',
].join('\n');

test('71.ids the fixture log and a log with many events in one second get the same ids as before, and the page never sees idTs', () => {
  const fixture = readFileSync(new URL('./fixtures/router-syslog-sample.txt', import.meta.url), 'utf8');
  // Main's formula, worked out here so the test does not depend on the computer's time zone (a saved log's times have no zone):
  // "e-" + hashId of "whole-second time|kind|cleaned title|mac or empty"; "#k" after the time for the k-th repeat in that second.
  for (const [name, text] of [['fixture', fixture], ['mixed', MIXED]]) {
    const { store, mon } = monitorAt({ t: T0 });
    const seen = new Map();
    const expected = importInto(mon, text).events.map((e) => {
      const whole = Math.floor(e.ts.getTime() / 1000) * 1000;
      const same = whole + '|' + e.kind + '|' + e.title + '|' + (e.mac || ''); const k = seen.get(same) || 0; seen.set(same, k + 1);
      const title = mon.scrubHidden(cleanText(e.idTitle ?? e.title, 240)); // a title reworded since keeps the id of its old words
      return 'e-' + hashId(whole + (k ? '#' + k : '') + '|' + e.kind + '|' + title + '|' + (e.mac ? normMac(e.mac) : ''));
    }).sort();
    assert.equal(expected.length >= 6, true, name);
    assert.deepEqual(ids(mon), expected, name);
    for (const list of [mon.events, mon.snapshot(T0).events, store.recentEvents(50)]) assert.doesNotMatch(JSON.stringify(list), /idTs|idTitle/);
    assert.equal(mon.addEvents(parseLog(text, { now: NOW }).events, 'log'), 0); // the same log again adds nothing
  }
});

test('71.ids down, back, down in one second is still three events with three ids and the right card', () => {
  const clock = { t: T0 }; const { store, mon } = monitorAt(clock);
  importInto(mon, [logDown, logBack, logDown].map((f) => f('21:40:00')).join('\n'));
  assert.equal(new Set(ids(mon)).size, 3); assert.equal(mon.events.length, 3);
  assert.equal(wanOpen(mon, T0 + 1000), true);
  assert.equal(wanOpen(new Monitor({ config: cfg(), store, now: () => clock.t }), T0 + 1000), true);
});

