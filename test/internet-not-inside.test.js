// Internet traffic is not traffic inside the house.
// The gateway's broadband page gives a real count of what came in from the internet. With it, traffic that only goes from one device in the house to another
// through the gateway is told apart from internet use. All made-up data: documentation addresses, 02:00:00 hardware addresses, no real house.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { dayKey } from '../src/alerts.js';
import { answer, makeBrief } from '../src/analyst.js';
import { runTool } from '../src/tools.js';
import { createDemo } from '../src/sources/demo.js';
import { parseBroadband, fetchBroadband, BROADBAND_NOTES, BROADBAND_STOPPED, BROADBAND_SLOW_STOPPED, GatewaySource, MAX_PAGE } from '../src/sources/gateway.js';
import { loadPage } from './helpers/page.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const HERE = { here: true, signedIn: true, passcodeSet: false };
const lanHtml = readFileSync(new URL('./fixtures/gateway-lanstatistics.html', import.meta.url), 'utf8');
const devicesHtml = readFileSync(new URL('./fixtures/gateway-devices.html', import.meta.url), 'utf8');
const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const MBPS = 125000; // bytes a second in 1 Mbps

// ---------- a made-up broadband page, built from the table and row names the real one uses ----------
const ADDRESSES = ['192.0.2.77', '192.0.2.1', '02:00:00:7f:7f:7f', '198.51.100.53', '198.51.100.54', '2001:db8::1234', '2001:db8:0:1::'];
const table = (summary, rows) => '<h2>' + summary + '</h2><table class="table100" summary="' + summary + '">' + rows.map(([a, b]) => '<tr><td class="col1" scope="row">' + a + '</td><td class="col2">' + b + '</td></tr>').join('') + '</table>';
function bbPage({ rx = 123456789, tx = 1520, rxOnly = false, state = 'Up', speed = '1000' } = {}) {
  return '<html><body>' +
    table('Summary of the most important WAN information', [['Broadband Connection Source', 'Ethernet'], ['Broadband Connection', state], ['Broadband Network Type', 'Dynamic'], ['Broadband IPv4 Address', '192.0.2.77'], ['Gateway IPv4 Address', '192.0.2.1'], ['MAC Address', '02:00:00:7f:7f:7f'], ['Primary DNS', '198.51.100.53'], ['Secondary DNS', '198.51.100.54'], ['MTU', '1500']]) +
    table('Ethernet Statistics Table', [['Line State', state], ['Current Speed (Mbps)', speed], ['Current Duplex', 'Full']]) +
    table('IPv6 Table', [['IPv6 Address', '2001:db8::1234'], ['IPv6 Prefix', '2001:db8:0:1::']]) +
    '<h2>IPv4 Statistics</h2>' +
    table('Ethernet IPv4 Statistics Table', [['Receive Packets', 9000], ['Transmit Packets', 8000], ['Receive Bytes', rx], ...(rxOnly ? [] : [['Transmit Bytes', tx]]), ['Receive Unicast', 8900], ['Transmit Unicast', 7900], ['Receive Multicast', 5], ['Transmit Multicast', 6], ['Receive Drops', 2], ['Transmit Drops', 1], ['Receive Errors', 3], ['Transmit Errors', 0], ['Collisions', 0]]) +
    table('IPv6 Statistics Table', [['Transmit Packets', 12], ['Transmit Errors', 0], ['Transmit Discards', 0]]) +
    table('GPON Status Table', [['ONU State', 'O5']]) + '</body></html>';
}
const leaks = (text) => ADDRESSES.filter((a) => String(text).toLowerCase().includes(a.toLowerCase()));

// ---------- the parser ----------
test('the parser keeps only the wanted rows, and nothing else comes back', () => {
  const b = parseBroadband(bbPage({ rx: 5000000, tx: 1520 }));
  assert.deepEqual(b, { usable: true, rxBytes: 5000000, txBytes: 1520, rxPackets: 9000, txPackets: 8000, rxErrors: 3, rxDrops: 2, connection: 'up', line: 'up', speedMbps: 1000, looksRight: true });
  assert.deepEqual(leaks(JSON.stringify(b)), []);
  assert.deepEqual(Object.keys(b).sort(), ['connection', 'line', 'looksRight', 'rxBytes', 'rxDrops', 'rxErrors', 'rxPackets', 'speedMbps', 'txBytes', 'txPackets', 'usable']);
});

test('broadband and line states are up, down or unknown, and a speed that is not a number is dropped', () => {
  assert.equal(parseBroadband(bbPage({ state: 'Down' })).connection, 'down');
  assert.equal(parseBroadband(bbPage({ state: 'Down' })).line, 'down');
  assert.equal(parseBroadband(bbPage({ state: 'Negotiating' })).connection, 'unknown');
  assert.equal(parseBroadband(bbPage({ speed: 'fast' })).speedMbps, null);
  assert.equal(parseBroadband(bbPage({ speed: '2500' })).speedMbps, 2500);
});

test('counts that are not whole numbers inside the safe range are dropped, not guessed', () => {
  const rx = (v) => parseBroadband(bbPage({ rx: v })).rxBytes;
  assert.equal(rx('9007199254740991'), 9007199254740991);
  assert.equal(rx('9007199254740993'), null); // past Number.MAX_SAFE_INTEGER
  assert.equal(rx('99999999999999999999999'), null);
  assert.equal(rx('-5'), null); assert.equal(rx('1,234'), null); assert.equal(rx('12.5'), null); assert.equal(rx('abc'), null); assert.equal(rx(''), null);
  assert.equal(parseBroadband(bbPage({ rx: '12', tx: 'junk' })).txBytes, null);
  assert.equal(parseBroadband(bbPage({ rx: 'junk' })).usable, false);
});

test('a page with the receive row missing, a damaged page, and a page of nothing give no usable count and no error', () => {
  assert.equal(parseBroadband(bbPage({ rxOnly: true, rx: '' })).usable, false);
  const cut = '<table summary="Ethernet IPv4 Statistics Table"><tr><td>Receive Bytes</td><td>12';
  assert.equal(parseBroadband(cut).usable, false);
  assert.equal(parseBroadband('<table summary="Ethernet IPv4 Statistics Table"><tr><td>Receive Bytes</td></tr></table>').usable, false);
  for (const junk of ['', '<<<>>>', '<table><tr><td>', '\u0000\u0001', 'Receive Bytes 5']) assert.equal(parseBroadband(junk).usable, false);
});

test('a table is found by its rows when its title is not the one expected, but the IPv6 table is never taken for the IPv4 one', () => {
  const odd = '<table summary="Statistics"><tr><td>Receive Bytes</td><td>77</td></tr></table>';
  assert.equal(parseBroadband(odd).rxBytes, 77);
  const six = '<table summary="IPv6 Statistics Table"><tr><td>Receive Bytes</td><td>77</td></tr></table>';
  assert.equal(parseBroadband(six).usable, false);
});

// ---------- the one read of the page ----------
const ok = (body) => ({ ok: true, text: async () => body });
test('a sign-in page, a missing page and a page with no count each say so in a fixed sentence with no address in it', async () => {
  const signIn = '<html><body><form action="/cgi-bin/login.ha"><input type="password" name="pw"/></form> 192.0.2.1 </body></html>';
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ok(signIn) }), (e) => e.kind === 'missing' && e.message === BROADBAND_NOTES.missing);
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ({ ok: false, status: 404, text: async () => 'no' }) }), (e) => e.kind === 'missing');
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ok(bbPage({ rxOnly: true, rx: '' })) }), (e) => e.kind === 'unusable' && e.message === BROADBAND_NOTES.unusable && leaks(e.message).length === 0);
  const redirect = Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') });
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => { throw redirect; } }), (e) => e.kind === 'missing');
  const refused = Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED 192.0.2.1:80') });
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => { throw refused; } }), (e) => e.kind === 'failed' && leaks(e.message).length === 0);
  // a 5xx and a page that breaks off partway are the gateway struggling, not "not there"; only a clean 401, 403 or 404 is "not there"
  for (const status of [500, 502, 503]) await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ({ ok: false, status, text: async () => '' }) }), (e) => e.kind === 'failed');
  for (const status of [401, 403, 404]) await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ({ ok: false, status, text: async () => '' }) }), (e) => e.kind === 'missing');
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ({ ok: true, text: async () => { throw new Error('reset'); } }) }), (e) => e.kind === 'failed');
});

test('a page ten times the size cap is refused, whether it is read whole or as a stream', async () => {
  const big = bbPage() + '<!--' + 'x'.repeat(10 * MAX_PAGE) + '-->';
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => ok(big) }), (e) => e.kind === 'failed' && !e.strain);
  await assert.rejects(fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => new Response(big, { status: 200 }) }), (e) => e.kind === 'failed');
  const good = await fetchBroadband({ host: '192.168.50.1', fetchImpl: async () => new Response(bbPage({ rx: 42 }), { status: 200 }) });
  assert.equal(good.rxBytes, 42);
});

// ---------- the requests made to the gateway ----------
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
function recorder(over = {}) {
  const asked = [];
  const fetchImpl = async (url, init) => {
    const name = url.split('/').pop(); asked.push({ url, name, keys: Object.keys(init || {}).sort(), redirect: init && init.redirect, hasSignal: Boolean(init && init.signal) });
    if (over[name]) return over[name]();
    return ok(name === 'lanstatistics.ha' ? lanHtml : name === 'devices.ha' ? devicesHtml : bbPage());
  };
  return { asked, fetchImpl };
}

test('with the setting off the requests to the gateway are exactly the two pages they always were, in the same order', async () => {
  assert.equal(DEFAULTS.gateway.broadband.enabled, false);
  const ex = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  assert.equal(ex.gateway.broadband.enabled, false);
  const rec = recorder();
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl: rec.fetchImpl }); // namesEvery is 5
  g.onData = (d) => { assert.equal('broadband' in d, false); };
  for (let i = 0; i < 6; i++) await g.poll();
  const L = 'http://192.168.50.1/cgi-bin/lanstatistics.ha'; const D = 'http://192.168.50.1/cgi-bin/devices.ha';
  assert.deepEqual(rec.asked.map((r) => r.url), [L, D, L, L, L, L, L, D]);
  for (const r of rec.asked) { assert.deepEqual(r.keys, ['redirect', 'signal']); assert.equal(r.redirect, 'error'); assert.equal(r.hasSignal, true); }
});

test('with the setting on there is one more request in each pass, straight after the counters, and nothing more', async () => {
  const rec = recorder();
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl: rec.fetchImpl, broadband: true });
  const seen = []; g.onData = (d) => seen.push(d.broadband);
  for (let i = 0; i < 6; i++) await g.poll();
  const LB = ['lanstatistics.ha', 'broadbandstatistics.ha'];
  assert.deepEqual(rec.asked.map((r) => r.name), [...LB, 'devices.ha', ...LB, ...LB, ...LB, ...LB, ...LB, 'devices.ha']);
  for (const r of rec.asked) { assert.deepEqual(r.keys, ['redirect', 'signal']); assert.equal(r.redirect, 'error'); assert.equal(r.url.startsWith('http://192.168.50.1/cgi-bin/'), true); }
  assert.equal(seen.length, 6); assert.equal(seen.every((b) => b.usable === true), true);
  assert.equal(g.waitMs, 60000);
});

test('a missing broadband page is asked for once in a pass, never again in it, and does not slow the counters', async () => {
  const rec = recorder({ 'broadbandstatistics.ha': () => ({ ok: false, status: 404, text: async () => 'gone' }) });
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl: rec.fetchImpl, broadband: true, namesEvery: 0 });
  const got = []; g.onData = (d) => got.push(d);
  for (let i = 0; i < 3; i++) await g.poll();
  assert.equal(rec.asked.filter((r) => r.name === 'broadbandstatistics.ha').length, 3); // one a pass, no retry
  assert.equal(g.waitMs, 60000);
  assert.deepEqual(got.map((d) => d.broadband), [{ problem: BROADBAND_NOTES.missing }, { problem: BROADBAND_NOTES.missing }, { problem: BROADBAND_STOPPED }]); // the third pass in a row is the last
  assert.equal(got[0].ports.length, 4);
});

test('a broadband page that times out makes the next wait longer, and a slow counters read leaves the broadband page out', async () => {
  const gone = recorder({ 'broadbandstatistics.ha': () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } });
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl: gone.fetchImpl, broadband: true, namesEvery: 0 });
  const got = []; g.onData = (d) => got.push(d.broadband);
  await g.poll(); assert.equal(g.waitMs, 120000); assert.equal(gone.asked.filter((r) => r.name === 'broadbandstatistics.ha').length, 1);
  assert.deepEqual(got, [{ problem: BROADBAND_NOTES.failed }]);
  const clock = { now: 0 };
  const slow = recorder({ 'lanstatistics.ha': () => { clock.now += 60000; return ok(lanHtml); } });
  const s = new GatewaySource({ host: '192.168.50.1', fetchImpl: slow.fetchImpl, broadband: true, namesEvery: 0, now: () => clock.now });
  const got2 = []; s.onData = (d) => got2.push(d.broadband);
  await s.poll();
  assert.deepEqual(slow.asked.map((r) => r.name), ['lanstatistics.ha']);
  assert.deepEqual(got2, [{ problem: null }]); assert.equal(s.waitMs, 120000);
});

test('two passes started together are one request series, not two', async () => {
  const rec = recorder();
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl: rec.fetchImpl, broadband: true, namesEvery: 0 });
  g.onData = () => {};
  await Promise.all([g.poll(), g.poll(), g.poll()]);
  assert.deepEqual(rec.asked.map((r) => r.name), ['lanstatistics.ha', 'broadbandstatistics.ha']);
});

// ---------- the split ----------
const cfg = (on = true) => ({ ...merge(DEFAULTS, { gateway: { pcPort: 'Port 1', routerPort: 'Port 2', broadband: { enabled: on } } }), home: '/nonexistent' });
const port = (name, mbps, tx, rx) => ({ name, up: true, linkBps: mbps * 1e6, txBytes: tx, rxBytes: rx });

/** A house whose gateway counters grow by the rates (in Mbps) given to step(). Port 1 is the PC's, Port 2 the router's. */
function house({ on = true, store = new Store() } = {}) {
  const clock = { t: T0 };
  const m = new Monitor({ config: cfg(on), store, now: () => clock.t });
  const c = { s: [1e9, 1e9], a: [1e9, 1e9], rx: 5e11, tx: 1520 };
  const add = (sec, r) => {
    c.s[0] += r.pc[0] * MBPS * sec; c.s[1] += r.pc[1] * MBPS * sec; c.a[0] += r.router[0] * MBPS * sec; c.a[1] += r.router[1] * MBPS * sec;
    c.rx += (r.bbDown || 0) * MBPS * sec; if (r.bbUp) c.tx += r.bbUp * MBPS * sec;
  };
  // extra: nothing for a good page, an object to replace it, or a function that is given the good page and returns the one to use
  const data = (extra) => { const good = { usable: true, rxBytes: c.rx, txBytes: c.tx }; return { ports: [port('Port 1', 2500, c.s[0], c.s[1]), port('Port 2', 5000, c.a[0], c.a[1])], wifiClients: [], ...(on ? { broadband: extra === undefined ? good : typeof extra === 'function' ? extra(good) : extra } : {}) }; };
  const api = {
    m, clock, c,
    first: (extra) => { m.onGateway(data(extra), clock.t, 60000, 500); return api; },
    steady: (sec, r, extra) => { api.step(sec, r, extra); return api.step(sec, r, extra); }, // two passes: inside traffic is only stated when it is over the margin twice in a row
    step: (sec, r, extra) => { clock.t += sec * 1000; add(sec, r); m.onGateway(data(extra), clock.t, 60000, 500); m.sample(clock.t); return api; },
    idle: (sec, r) => { clock.t += sec * 1000; add(sec, r); m.sample(clock.t); return api; },
    snap: () => JSON.parse(JSON.stringify(m.snapshot(clock.t))),
  };
  return api;
}
const net = (snap) => snap.links.find((l) => l.id === 'internet');
const near = (a, b) => assert.ok(Math.abs(a - b) <= 1, a + ' is not ' + b);
const STREAM = { pc: [0.5, 58], router: [56, 0], bbDown: 0.5 };

test('a first reading and a house with the setting off keep the internet figure as the sum of the ports, and say it is not measured', () => {
  const h = house().first(); h.m.sample(T0);
  assert.equal(h.snap().internet.measured, false);
  const off = house({ on: false }).first().steady(60, STREAM);
  const s = off.snap();
  assert.equal(s.internet.measured, false); assert.deepEqual(s.internet.inside, { known: false });
  near(net(s).down, 56.5 * MBPS); near(net(s).up, 58 * MBPS); assert.equal(net(s).measured, false);
  assert.equal(net(s).label, 'Through the gateway');
});

test('stream only: 58 up from the PC, 56 down to the router, 0.5 from the internet', () => {
  const s = house().first().steady(60, STREAM).snap();
  assert.equal(s.internet.measured, true); assert.equal(s.internet.upWorkedOut, true);
  near(net(s).down, 0.5 * MBPS); near(net(s).up, 2 * MBPS); // what the stream did not take: 58 - 56
  assert.equal(net(s).measured, true); assert.equal(net(s).label, 'Internet');
  near(s.internet.inside.rate, 56 * MBPS); assert.equal(s.internet.inside.known, true);
  assert.equal(s.internet.inside.from, 'pc'); assert.equal(s.internet.inside.to, 'router');
  const pc = s.links.find((l) => l.id === 'pc'); near(pc.up, 58 * MBPS); // the link for the PC is left as it was
});

test('a download only: it is all internet, nothing is inside', () => {
  const s = house().first().steady(60, { pc: [0, 0], router: [20, 0.4], bbDown: 20 }).snap();
  near(net(s).down, 20 * MBPS); near(net(s).up, 0.4 * MBPS);
  assert.deepEqual(s.internet.inside, { known: false, small: true }); assert.equal(s.internet.upApprox, true);
});

test('a video call on one port: it comes in and goes out on the internet, and nothing is inside', () => {
  const s = house().first().steady(60, { pc: [3, 3], router: [0, 0], bbDown: 3 }).snap();
  near(net(s).down, 3 * MBPS); near(net(s).up, 3 * MBPS); assert.deepEqual(s.internet.inside, { known: false, small: true });
});

test('a stream plus an upload from the same computer plus a download on the router', () => {
  const s = house().first().steady(60, { pc: [0.3, 55], router: [70, 0.5], bbDown: 20 }).snap();
  near(net(s).down, 20 * MBPS); near(s.internet.inside.rate, 50.3 * MBPS); near(net(s).up, 5.2 * MBPS);
  assert.equal(s.internet.inside.from, 'pc'); assert.equal(s.internet.inside.to, 'router');
});

test('The PC is counted by the gateway own count for its port, not by its own adapter, which is on another clock', () => {
  const h = house();
  h.m.onPc({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, downBps: 9e6, upBps: 9e6, programs: [], listeners: [] });
  h.first().steady(60, STREAM);
  h.m.onPc({ ts: h.clock.t, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, downBps: 9e6, upBps: 9e6, programs: [], listeners: [] });
  const s = h.snap();
  near(net(s).up, 2 * MBPS); near(s.internet.inside.rate, 56 * MBPS);
  assert.equal(s.links.find((l) => l.id === 'pc').up, 9e6); // the the PC link still shows what the adapter says
});

test('the ends are named only when two different ports each carry most of the inside figure', () => {
  // Two streams, each from a different port to the other: no single pair, so no names.
  const s = house().first().steady(60, { pc: [30, 30], router: [30, 30], bbDown: 0 }).snap();
  assert.equal(s.internet.inside.rate, 60 * MBPS); assert.equal('from' in s.internet.inside, false);
});

test('a counter that goes backwards gives no split for that read, and the next good read does', () => {
  const h = house().first().steady(60, STREAM);
  h.c.rx = 100; // the gateway restarted
  const s1 = h.step(60, STREAM).snap();
  assert.equal(s1.internet.measured, false); assert.equal(net(s1).known, false); assert.equal(net(s1).down, 0); assert.equal(net(s1).up, 0); // the pass waits for its split: not the sum of the ports
  const s2 = h.step(60, STREAM).snap();
  assert.equal(s2.internet.measured, true); assert.equal(s2.internet.inside.known, false); // measured, but inside is not stated until two passes in a row
  const s3 = h.step(60, STREAM).snap();
  assert.equal(s3.internet.inside.known, true); near(net(s3).up, 2 * MBPS);
});

test('a missed read: the split is not held past its time, and the read after it is the same average over the longer stretch', () => {
  const h = house().first().steady(60, STREAM);
  assert.equal(h.snap().internet.measured, true);
  const s1 = h.idle(600, STREAM).snap();
  assert.equal(s1.internet.measured, false);
  const s2 = h.step(60, STREAM).snap(); // the counters and the broadband count both span the whole 11 minutes
  assert.equal(s2.internet.measured, true); near(net(s2).down, 0.5 * MBPS); near(s2.internet.inside.rate, 56 * MBPS);
});

test('the gateway send count is used only when it moves; when it does, inside is worked out from both sides', () => {
  const alive = house().first().steady(60, { pc: [0.5, 61], router: [56, 0], bbDown: 0.5, bbUp: 5 }).snap();
  assert.equal(alive.internet.upWorkedOut, false); near(net(alive).up, 5 * MBPS); near(alive.internet.inside.rate, 56 * MBPS);
  // The two sides disagree by a little: the middle is taken.
  const split = house().first().steady(60, { pc: [0.5, 60], router: [56, 0], bbDown: 0.5, bbUp: 5 }).snap();
  near(net(split).up, 5 * MBPS); near(split.internet.inside.rate, 55.5 * MBPS);
  // A count that only ticks over by a few bytes is not trusted while the ports carry a lot.
  const s = house().first().steady(60, { ...STREAM, bbUp: 0.000001 }).snap();
  assert.equal(s.internet.upWorkedOut, true);
});

test('timing noise: a small negative result is clamped to zero, and inside is never more than the ports took in', () => {
  const s = house().first().steady(60, { pc: [0, 2], router: [19.9, 0], bbDown: 20 }).snap(); // the page counted a little more than the ports
  assert.deepEqual(s.internet.inside, { known: false, small: true }); near(net(s).down, 20 * MBPS); near(net(s).up, 2 * MBPS); // the receive count; the upload is the ports' own
  const t = house().first().steady(60, { pc: [0, 1], router: [50, 0], bbDown: 0 }).snap(); // more came out of the router port than went in: capped at what went in
  assert.equal(t.internet.inside.known, false); near(net(t).down, 0); near(net(t).up, 1 * MBPS); // 1 Mbps is under the margin of 10 % of 50
});

test('a broadband page that failed, then came back, is measured again only after a second good reading', () => {
  const h = house().first().steady(60, STREAM);
  const bad = h.step(60, STREAM, { problem: BROADBAND_NOTES.missing }).snap();
  assert.equal(bad.internet.measured, false);
  const note = bad.sources.find((x) => x.id === 'gateway').note;
  assert.equal(note.includes(BROADBAND_NOTES.missing), false, 'the figure is waiting for its split, so the sentence that says it is the sum of the ports is not said');
  assert.equal(note.split('so the internet figure waits for the next reading').length - 1, 1, 'the true sentence is said once in the note');
  assert.equal(h.step(60, STREAM).snap().internet.measured, false); // a first reading again: it has nothing to be compared with
  assert.equal(h.step(60, STREAM).snap().internet.measured, true);
  assert.equal(h.snap().sources.find((x) => x.id === 'gateway').note.includes(BROADBAND_NOTES.missing), false);
});

test('when the two gateway ports are not both known, the internet figure stays the sum and the note says why', () => {
  const clock = { t: T0 };
  const m = new Monitor({ config: { ...merge(DEFAULTS, { gateway: { broadband: { enabled: true } } }), home: '/nonexistent' }, store: new Store(), now: () => clock.t });
  const d = (n) => ({ ports: [port('Port 1', 2500, n, n), port('Port 2', 5000, n, n)], wifiClients: [], broadband: { usable: true, rxBytes: n, txBytes: 1520 } });
  const note = () => m.snapshot(clock.t).sources.find((x) => x.id === 'gateway').note;
  m.onGateway(d(1e9), clock.t, 60000, 500); clock.t += 60000; m.onGateway(d(2e9), clock.t, 60000, 500); m.sample(clock.t);
  assert.equal(m.snapshot(clock.t).internet.measured, false);
  assert.match(note(), /waits for the next reading/); assert.doesNotMatch(note(), /sum of the gateway's ports/); // passes 1 to 3 wait
  clock.t += 60000; m.onGateway(d(3e9), clock.t, 60000, 500); assert.match(note(), /waits for the next reading/);
  clock.t += 60000; m.onGateway(d(4e9), clock.t, 60000, 500); m.sample(clock.t); // the fourth pass in a row without a split falls back
  assert.match(note(), /sum of the gateway's ports/); assert.doesNotMatch(note(), /waits for the next reading/);
});

// ---------- today's totals ----------
test("today's totals count the measured figure, add what stayed inside, and say how they were counted", () => {
  const h = house().first().steady(60, STREAM);
  const t = h.snap().totals;
  assert.equal(t.counted, 'internet');
  // two passes of 30 s each: the first was not confirmed yet, so its 58 going out and 56 inside were held; the second confirmed it, so the first's 56 moved to inside
  // and only the 2 left over went out, and the second's own 56 and 2 are counted as they are
  near(t.todayDown, 0.5 * MBPS * 60); near(t.todayUp, (2 + 2) * MBPS * 30); near(t.todayInside, (56 + 56) * MBPS * 30);
  near(t.peakDown, 0.5 * MBPS);
});

test('totals survive a restart, a day saved by main opens here, and a new day starts over', () => {
  const store = new Store();
  const h = house({ store }).first().steady(60, STREAM);
  const saved = store.get('totals:' + dayKey(T0));
  assert.ok(saved.todayInside > 0);
  for (const k of ['todayDown', 'todayUp', 'peakDown', 'peakAt']) assert.ok(k in saved, 'the four fields main reads are still there: ' + k);
  const clock = { t: T0 + 90e3 };
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  assert.deepEqual(again.snapshot(clock.t).totals, h.snap().totals);
  // A saved day from main: no inside figure, no seconds counted.
  const old = new Store(); old.set('totals:' + dayKey(T0), { todayDown: 1000, todayUp: 2000, peakDown: 500, peakAt: T0 });
  const fromMain = new Monitor({ config: cfg(), store: old, now: () => T0 });
  assert.deepEqual(fromMain.snapshot(T0).totals, { todayDown: 1000, todayUp: 2000, todayInside: 0, peakDown: 500, peakAt: T0, counted: 'ports' });
  // Damaged numbers start from zero instead of poisoning the day.
  const bad = new Store(); bad.set('totals:' + dayKey(T0), { todayDown: 'x', todayUp: -4, todayInside: null, measuredSec: {}, peakDown: 5 });
  assert.equal(new Monitor({ config: cfg(), store: bad, now: () => T0 }).snapshot(T0).totals.todayInside, 0);
  // Measuring on top of a day main counted is a mixed day.
  const mixed = house({ store: old }).first().steady(60, STREAM);
  assert.equal(mixed.snap().totals.counted, 'part'); assert.ok(mixed.snap().totals.todayDown > 1000);
  // A new day starts over, inside included.
  h.idle(30 * 3600, STREAM);
  assert.equal(h.snap().totals.todayInside, 0); assert.equal(h.m.totals.measuredSec, 0);
});

// ---------- what the page and the answers say ----------
const lines = (s) => s.brief.lines;
test('the brief, measured: the stream only', () => {
  const s = house().first().steady(60, STREAM).snap();
  assert.equal(lines(s)[0], '500 kbps coming in from the internet and 2.0 Mbps going out.');
  assert.equal(lines(s)[1], '56.0 Mbps is moving inside the house, from the PC to devices on the router. That is not internet traffic.');
  assert.equal(lines(s).filter((l) => /56\.0 Mbps/.test(l)).length, 1, 'the stream is said once');
  assert.equal(lines(s).some((l) => /of what is coming in/.test(l)), false);
});

test('the brief, not measured: the stream only', () => {
  const s = house({ on: false }).first().steady(60, STREAM).snap();
  assert.equal(lines(s)[0], "56.5 Mbps coming in and 58.0 Mbps going out through the gateway's ports. Some of that can be traffic between devices in the house.");
  assert.equal(lines(s).some((l) => /inside the house/.test(l)), false);
  assert.equal(lines(s).some((l) => /from the internet/.test(l)), false);
});

test('inside under 1 Mbps is not spoken of, and unknown ends give the plain sentence', () => {
  const quiet = house().first().steady(60, { pc: [0, 0.8], router: [0.8, 0], bbDown: 0 }).snap();
  assert.equal(lines(quiet).some((l) => /inside the house/.test(l)), false);
  const s = house().first().steady(60, { pc: [30, 30], router: [30, 30], bbDown: 0 }).snap();
  assert.ok(lines(s).includes('60.0 Mbps is moving between devices in the house. That is not internet traffic.'));
  // A made-up end name never reaches a sentence.
  const odd = JSON.parse(JSON.stringify(s)); odd.internet.inside = { known: true, rate: 7e6, from: '<img src=x onerror=1>', to: 'router' };
  const b = makeBrief(odd).lines.join(' '); assert.doesNotMatch(b, /<img/); assert.match(b, /between devices in the house/);
});

test('the answers: the internet, today and the busiest, measured and not', () => {
  const m = house().first().steady(60, STREAM).snap();
  assert.ok(answer('how is the internet', m).text.startsWith('The internet connection is up. 500 kbps in and 2.0 Mbps out right now, from the internet. Going out is worked out, not read directly. 56.0 Mbps is moving inside the house, from the PC to devices on the router. That is not internet traffic.'));
  assert.match(answer('how much today', m).text, /^So far today: .* in and .* out from the internet\. .* moved between devices in the house and is not counted as internet use\./);
  assert.match(answer('what is using the most', m).text, /56\.0 Mbps is going to devices on the router from the PC, inside the house\./);
  const n = house({ on: false }).first().steady(60, STREAM).snap();
  assert.match(answer('how is the internet', n).text, /^The internet connection is up\. 56\.5 Mbps in and 58\.0 Mbps out through the gateway's ports right now\. Some of that can be traffic between devices in the house\./);
  assert.match(answer('how much today', n).text, /through the gateway's ports \(which also count traffic between devices in the house\)\./);
});

test('the tools tell an AI helper whether the internet figure is measured, and nothing from the broadband page', async () => {
  const snap = house().first().steady(60, STREAM).snap();
  const o = JSON.parse(await runTool('get_overview', {}, { snapshot: () => snap }));
  assert.equal(o.internet.measured, true); assert.equal(o.internet.inside_from, 'pc'); assert.equal(o.internet.inside_to, 'router'); assert.equal(o.internet.out_worked_out_not_read, true);
  assert.equal(o.today.counted, 'internet'); assert.match(o.today.inside_the_house, /MB|GB|KB/);
  assert.match(o.summary, /coming in from the internet/);
  assert.deepEqual(leaks(JSON.stringify(o)), []);
});

async function pageOf(snap, hash = '#now', prefs = null) {
  return (await loadPage(PAGE, { hash, prefs, answers: { 'api/snapshot': snap, 'api/session': HERE } })).html();
}

test('the Now page, measured: the internet figure, the inside figure and the small print', async () => {
  const snap = house().first().steady(60, STREAM).snap();
  for (const prefs of [null, { style: 'plain' }]) {
    const html = await pageOf(snap, '#now', prefs);
    assert.match(html, /Coming in now/); assert.match(html, /Going out now/);
    assert.match(html, /Inside the house<\/span><span class="lvv">56\.0/);
    assert.match(html, /Going out is worked out, not read directly\./);
    assert.match(html, /500 kbps coming in from the internet and 2\.0 Mbps going out\./);
    assert.doesNotMatch(html, /Through the gateway<\/span>/);
  }
  const html = await pageOf(snap, '#now', { style: 'plain' });
  assert.match(html, /Internet, last 30 minutes/); assert.match(html, /Inside the house <b class="num">56\.0/);
  assert.match(html, /from the internet<\/div>/); // the totals tile
});

test('the Now page, not measured: the label and the small print say it is the ports', async () => {
  const snap = house({ on: false }).first().steady(60, STREAM).snap();
  const html = await pageOf(snap, '#now', { style: 'plain' });
  assert.match(html, /Through the gateway<\/span>/); assert.match(html, /Some of this can be traffic between devices in the house\./);
  assert.doesNotMatch(html, /Inside the house/); assert.doesNotMatch(html, /worked out, not read directly/);
  assert.match(html, /Through the gateway, last 30 minutes/);
  assert.doesNotMatch(html, /Everything passing through the gateway/);
});

test('the Gateway page tiles, measured and not', async () => {
  const m = await pageOf(house().first().steady(60, STREAM).snap(), '#network/gateway');
  assert.match(m, /Coming in from the internet/); assert.match(m, /Inside the house/); assert.match(m, /Not internet traffic/); assert.match(m, /Worked out, not read directly/);
  const n = await pageOf(house({ on: false }).first().steady(60, STREAM).snap(), '#network/gateway');
  assert.match(n, /Coming in, all ports/); assert.match(n, /Some can be traffic between devices in the house/); assert.doesNotMatch(n, /Inside the house/);
});

test('the sample house shows the measured case with some inside traffic', async () => {
  const snap = JSON.parse(JSON.stringify(createDemo({ start: T0 }).snapshot(T0 + 60e3)));
  assert.equal(snap.internet.measured, true); assert.ok(snap.internet.inside.rate > 10 * MBPS);
  assert.match(snap.brief.lines.join(' '), /is moving inside the house, from the PC to devices on the router\. That is not internet traffic\./);
  assert.match(snap.brief.lines.join(' '), /PC is sending [\d.]+ Mbps, almost all of it to devices on the router, inside the house\./);
  const html = await pageOf(snap, '#now', { style: 'plain' });
  assert.match(html, /Inside the house/);
});

// ---------- no address from the broadband page is kept anywhere ----------
test('nothing from the page addresses reaches the snapshot, the events, the notes, the history or the saved file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-bb-')); const opened = [];
  const clean = () => { for (const st of opened) { try { st.close(); } catch { /* already closed */ } } rmSync(dir, { recursive: true, force: true }); };
  try {
    const store = new Store(join(dir, 'history.db')); opened.push(store);
    const clock = { t: T0 }; let n = 0;
    const m = new Monitor({ config: cfg(), store, now: () => clock.t });
    let counter = 5e11;
    const fetchImpl = async (url) => {
      const name = url.split('/').pop();
      if (name === 'lanstatistics.ha') { n++; return ok(lanHtml.replace(/<td class="col2">459713763<\/td>/, '<td class="col2">' + (459713763 + n * 7e6) + '</td>')); }
      if (name === 'devices.ha') return ok(devicesHtml);
      counter += 1e6; return ok(bbPage({ rx: counter }));
    };
    const g = new GatewaySource({ host: '192.168.50.1', fetchImpl, broadband: true });
    const errors = [];
    g.onData = (d, ts) => { m.onGateway(d, clock.t, g.waitMs, 500); }; g.onError = (e) => errors.push(e.message);
    for (let i = 0; i < 3; i++) { clock.t += 60000; await g.poll(); m.sample(clock.t); }
    // a second, broken pass, so the error text is covered too
    const bad = new GatewaySource({ host: '192.168.50.1', broadband: true, fetchImpl: async (url) => (url.endsWith('broadbandstatistics.ha') ? ok(bbPage({ rx: 'x' })) : ok(url.endsWith('devices.ha') ? devicesHtml : lanHtml)) });
    bad.onData = (d) => m.onGateway(d, clock.t + 1000, 60000, 500); bad.onError = (e) => errors.push(e.message);
    await bad.poll();
    const dump = [JSON.stringify(m.snapshot(clock.t)), JSON.stringify(m.events), JSON.stringify(errors), JSON.stringify(m.hist), JSON.stringify(m.sources.get('gateway'))];
    for (const t of store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) dump.push(JSON.stringify(store.db.prepare('SELECT * FROM "' + t.name + '"').all()));
    assert.deepEqual(leaks(dump.join('\n')), []);
    assert.match(dump[4], /broadband page had no usable count/);
    assert.ok(store.get('totals:' + dayKey(clock.t)), 'the totals are saved');
  } finally { clean(); }
});

// ---------- the review's four problems (each of these failed before) ----------
function timedGateway(over = {}, opts = {}) {
  const clock = { now: 0 }; const asked = [];
  const fetchImpl = async (url) => {
    const name = url.split('/').pop(); asked.push(name);
    if (over[name]) return over[name](clock);
    return ok(name === 'lanstatistics.ha' ? lanHtml : name === 'devices.ha' ? devicesHtml : bbPage());
  };
  const g = new GatewaySource({ host: '192.168.50.1', fetchImpl, broadband: true, now: () => clock.now, ...opts });
  const got = []; g.onData = (d) => got.push(d.broadband);
  return { g, asked, clock, got };
}
const notThere = (took) => (clock) => { clock.now += took; return { ok: false, status: 404, text: async () => 'gone' }; };

test('1. a slow "page not there" counts as strain, and the device list waits; a quick one stays free', async () => {
  const slow = timedGateway({ 'broadbandstatistics.ha': notThere(15000) });
  await slow.g.poll();
  assert.equal(slow.g.waitMs, 120000);
  assert.deepEqual(slow.asked, ['lanstatistics.ha', 'broadbandstatistics.ha']); // devices.ha is not asked in that pass
  const quick = timedGateway({ 'broadbandstatistics.ha': notThere(300) });
  await quick.g.poll();
  assert.equal(quick.g.waitMs, 60000); assert.deepEqual(quick.asked, ['lanstatistics.ha', 'broadbandstatistics.ha', 'devices.ha']);
});

test('1. a broadband page that times out after 20 s is strain too: the next wait grows and devices.ha is not asked in that pass', async () => {
  let fail = true;
  const t = timedGateway({ 'broadbandstatistics.ha': (clock) => { if (!fail) return ok(bbPage()); clock.now += 20000; throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); } });
  await t.g.poll();
  assert.equal(t.g.waitMs, 120000); assert.deepEqual(t.asked, ['lanstatistics.ha', 'broadbandstatistics.ha']);
  fail = false; await t.g.poll(); // the list that was left out is asked for in the next good pass
  assert.deepEqual(t.asked.slice(2), ['lanstatistics.ha', 'broadbandstatistics.ha', 'devices.ha']);
  // a good but slow answer is strain as well
  const s = timedGateway({ 'broadbandstatistics.ha': (clock) => { clock.now += 30000; return ok(bbPage()); } });
  await s.g.poll(); assert.equal(s.g.waitMs, 120000); assert.equal(s.asked.includes('devices.ha'), false);
});

test('1. three passes in a row with the page unusable for the same reason, and it is not asked for again, with one note', async () => {
  const t = timedGateway({ 'broadbandstatistics.ha': notThere(100) }, { namesEvery: 0 });
  for (let i = 0; i < 5; i++) await t.g.poll();
  assert.equal(t.asked.filter((n) => n === 'broadbandstatistics.ha').length, 3);
  assert.deepEqual(t.got.map((b) => b.problem), [BROADBAND_NOTES.missing, BROADBAND_NOTES.missing, BROADBAND_STOPPED, BROADBAND_STOPPED, BROADBAND_STOPPED]);
  assert.equal(t.g.waitMs, 60000, 'the counters carry on at the usual pace');
  // different reasons do not add up, and a good read starts the count again
  let mode = 'missing';
  const u = timedGateway({ 'broadbandstatistics.ha': () => (mode === 'missing' ? { ok: false, status: 404, text: async () => '' } : mode === 'good' ? ok(bbPage()) : ok(bbPage({ rxOnly: true, rx: '' }))) }, { namesEvery: 0 });
  for (const m of ['missing', 'unusable', 'missing', 'good', 'missing', 'missing', 'unusable']) { mode = m; await u.g.poll(); }
  assert.equal(u.asked.filter((n) => n === 'broadbandstatistics.ha').length, 7);
  assert.equal(u.g.bbStopped, false);
});

test('2. a count that jumps to an impossible figure is refused: nothing reaches the figures, the peak, the totals or the history', () => {
  const store = new Store(); const h = house({ store }).first().step(60, STREAM);
  h.c.rx = 9e15; // from about 5e11 to 9e15 in one pass
  const s = h.step(60, STREAM).snap();
  assert.equal(s.internet.measured, false);
  assert.equal(net(s).known, false); assert.equal(net(s).down, 0); // the pass waits for its split: not known, not the sum of the ports
  assert.doesNotMatch(s.brief.lines.join(' '), /Gbps|Tbps/);
  assert.ok(s.totals.peakDown < 100 * MBPS && s.totals.todayDown < 1e9, 'the totals are not poisoned');
  assert.ok(Math.max(...s.history.series.internet.down) < 100 * MBPS);
  assert.ok(store.db.prepare("SELECT MAX(down) AS m FROM samples WHERE link = 'internet'").get().m < 100 * MBPS);
  assert.match(s.sources.find((x) => x.id === 'gateway').note, /waits for the next reading/); // inside the wait for a split: what is true is that the figure waits
  // the reading was forgotten: the next pass starts clean, and the one after is measured again
  assert.equal(h.step(60, STREAM).snap().internet.measured, false);
  assert.equal(h.step(60, STREAM).snap().internet.measured, true);
});

test('2. a rate above the line own speed is refused when the speed is known, and a rate a little above the ports is only timing', () => {
  const h = house().first();
  const s = h.step(60, { pc: [0, 0], router: [60, 0], bbDown: 60 }, (b) => ({ ...b, speedMbps: 10 })).snap(); // 60 Mbps on a 10 Mbps line
  assert.equal(s.internet.measured, false);
  const t = house().first().step(60, { pc: [0, 0], router: [60, 0], bbDown: 63 }).snap(); // within 10 % of the ports
  assert.equal(t.internet.measured, true);
  const u = house().first().step(60, { pc: [0, 0], router: [60, 0], bbDown: 67 }).snap(); // past it
  assert.equal(u.internet.measured, false);
  const v = house().first().step(60, { pc: [0, 0], router: [0.2, 0], bbDown: 1.1 }).snap(); // small figures: 1 Mbps is the least margin
  assert.equal(v.internet.measured, true);
});

test('3. the broadband count is dated when it was read: a gap that changes from 4.9 s to 0.3 s makes no inside traffic', () => {
  const R = { pc: [0, 20], router: [60, 0], bbDown: 60 }; // 60 down to the router, 20 up from the PC, all of it internet
  const withGap = (gap) => (b) => ({ ...b, rxBytes: b.rxBytes + 60 * MBPS * gap, at: h.clock.t + gap * 1000 });
  const h = house(); h.first(withGap(4.9));
  const s = h.step(60, R, withGap(0.3)).snap();
  assert.equal(s.internet.measured, true);
  assert.equal(s.internet.inside.known, false); assert.doesNotMatch(s.brief.lines.join(' '), /inside the house/);
  near(net(s).down, 60 * MBPS); near(net(s).up, 20 * MBPS); // the receive count itself, dated when it arrived
  assert.equal(h.step(60, R, withGap(0.3)).snap().internet.inside.known, false);
});

test('3. a reader that gives no read time still cannot make inside traffic out of a changing gap: the margin covers it, and the figures are the ports own sums', () => {
  const R = { pc: [0, 20], router: [60, 0], bbDown: 60 };
  const stampedAtCounters = (gap) => (b) => ({ ...b, rxBytes: b.rxBytes + 60 * MBPS * gap }); // no at: the count is dated with the counters page, as before
  const h = house().first(stampedAtCounters(4.9));
  const s = h.step(60, R, stampedAtCounters(0.3)).snap(); // the false figure is 4.6 Mbps, under max(1 Mbps, 10 % of 60)
  assert.deepEqual(s.internet.inside, { known: false, small: true }); near(net(s).up, 20 * MBPS);
  assert.doesNotMatch(s.brief.lines.join(' '), /inside the house/);
  assert.equal(h.step(60, R, stampedAtCounters(0.3)).snap().internet.inside.known, false);
  // a stream bigger than the margin is still told
  const big = house().first().steady(60, STREAM).snap(); assert.ok(big.internet.inside.rate > 50 * MBPS);
  // just under and just over the margin: 10 % of the ports' 66 to 68 Mbps is about 6.6 to 6.8 Mbps
  const under = house().first().steady(60, { pc: [0, 10], router: [65.9, 0], bbDown: 60 }).snap(); assert.equal(under.internet.inside.known, false);
  const over = house().first().steady(60, { pc: [0, 10], router: [68, 0], bbDown: 60 }).snap(); near(over.internet.inside.rate, 8 * MBPS);
});

test('4. the overview says the internet link is measured only when it is', async () => {
  const sum = house({ on: false }).first().steady(60, STREAM).snap();
  const a = JSON.parse(await runTool('get_overview', {}, { snapshot: () => sum }));
  assert.equal(a.links.find((l) => l.id === 'internet').measured, false); assert.equal(a.internet.measured, false);
  const real = house().first().steady(60, STREAM).snap();
  const b = JSON.parse(await runTool('get_overview', {}, { snapshot: () => real }));
  assert.equal(b.links.find((l) => l.id === 'internet').measured, true); assert.equal(b.internet.measured, true);
});

// ---------- wording ----------
const pcBox = (up) => ({ id: 'd-pc', name: 'PC', kind: 'pc', online: true, floor: 'down', via: 'self', conn: 'Wired', down: 0, up, hasRate: true });
test('5. The PC is not said to send "out" what it sends to the router side, and the stream is said once', () => {
  const m = house().first().steady(60, STREAM).snap(); m.devices = [pcBox(58 * MBPS)];
  const b = makeBrief(m).lines;
  assert.ok(b.includes('PC is sending 58.0 Mbps, almost all of it to devices on the router, inside the house.'), b.join(' | '));
  assert.equal(b.some((l) => /sending .* out\./.test(l)), false);
  const some = JSON.parse(JSON.stringify(m)); some.internet.inside.rate = 20 * MBPS;
  assert.ok(makeBrief(some).lines.includes('PC is sending 58.0 Mbps, 20.0 Mbps of it to devices on the router, inside the house.'));
  const n = house({ on: false }).first().steady(60, STREAM).snap(); n.devices = [pcBox(58 * MBPS)];
  assert.ok(makeBrief(n).lines.includes('PC is sending 58.0 Mbps out.'));
});

test('5. not measured and the router not read: the sum is not called "coming in" about the router side', () => {
  const n = house({ on: false }).first().steady(60, STREAM).snap(); n.router = { listing: false, lastLook: null };
  const text = makeBrief(n).lines.concat(answer('what is using the most', n).text).join(' ');
  assert.match(text, /Mbps is going to devices on the router through the gateway's ports\./); assert.doesNotMatch(text, /of what is coming in/);
});

test('5. the internet answer says the peak is today\'s, and how the day was counted', () => {
  const m = house().first().steady(60, STREAM).snap();
  assert.match(answer('how is the internet', m).text, /Today's busiest moment so far was 500 kbps coming in \(from the internet\)\.$/);
  assert.doesNotMatch(answer('how is the internet', m).text, /last half hour/);
  const part = JSON.parse(JSON.stringify(m)); part.totals.counted = 'part';
  assert.match(answer('how is the internet', part).text, /part of the day counted from the internet, part through the gateway's ports\)\.$/);
  const n = house({ on: false }).first().steady(60, STREAM).snap();
  assert.match(answer('how is the internet', n).text, /Today's busiest moment so far was .* coming in \(through the gateway's ports\)\.$/);
});

test('5. the page labels "Coming in now" and the peak tile by what they count', async () => {
  const n = await pageOf(house({ on: false }).first().steady(60, STREAM).snap(), '#now', { style: 'plain' });
  assert.match(n, /Coming in now \(all ports\)/); assert.match(n, /Going out now \(all ports\)/); assert.match(n, /Peak in today, all ports/);
  const m = await pageOf(house().first().steady(60, STREAM).snap(), '#now', { style: 'plain' });
  assert.match(m, /Coming in now<\/span>/); assert.match(m, /Peak in today/); assert.doesNotMatch(m, /all ports/);
});

// ---------- the second review (each of these failed before) ----------
test('1. a 50 Mbps download with a 3 Mbps in-house flow: the internet download is the receive count, and inside is "too small to tell apart", never zero', async () => {
  const R = { pc: [0, 3], router: [53, 0.4], bbDown: 50 };
  const h = house().first().steady(60, R); const s = h.snap();
  assert.equal(s.internet.measured, true);
  near(net(s).down, 50 * MBPS); // not the ports' 53
  assert.deepEqual(s.internet.inside, { known: false, small: true });
  assert.equal(s.internet.upApprox, true); near(net(s).up, 3.4 * MBPS); // the ports' upload, which may hold a little in-house traffic
  assert.match(net(s).note, /Small amounts of traffic between devices in the house cannot be told apart\./); assert.doesNotMatch(net(s).note, /is not in it/);
  const all = lines(s).join(' ');
  assert.match(lines(s)[0], /^50\.0 Mbps coming in from the internet and up to 3\.4 Mbps going out\.$/);
  assert.doesNotMatch(all, /inside the house|between devices in the house\. That/);
  assert.equal(s.history.series.inside.down.every((v) => v === 0 || v === null), true); // zero, or not known before the monitor ran
  assert.equal(s.totals.todayInside, 0);
  const o = JSON.parse(await runTool('get_overview', {}, { snapshot: () => s }));
  assert.equal(o.internet.inside_the_house, 'too small to tell apart'); assert.equal('inside_the_house_now' in o.internet, false);
  assert.equal(o.internet.out_may_include_inside_traffic, true); assert.doesNotMatch(JSON.stringify(o.internet), /0 bps/);
  assert.match(answer('how is the internet', s).text, /50\.0 Mbps in and up to 3\.4 Mbps out right now, from the internet\. .*Small amounts of traffic between devices in the house cannot be told apart\./);
  const html = await pageOf(s, '#now', { style: 'plain' });
  assert.doesNotMatch(html, /Inside the house/); assert.match(html, /Small amounts of traffic between devices in the house cannot be told apart, so going out may include a little of it\./);
  assert.match(html, /Going out now \(up to\)/);
});

test('2. a stream that starts or stops between the two reads is a blip: inside is stated only after two passes in a row', () => {
  const idle = { pc: [0, 0], router: [0, 0], bbDown: 0 };
  const h = house().first().step(60, idle).step(60, STREAM);
  assert.equal(h.snap().internet.inside.known, false); near(net(h.snap()).down, 0.5 * MBPS);
  assert.doesNotMatch(lines(h.snap()).join(' '), /inside the house/);
  const second = h.step(60, STREAM).snap();
  assert.equal(second.internet.inside.known, true); near(second.internet.inside.rate, 56 * MBPS);
  assert.equal(h.step(60, idle).step(60, STREAM).snap().internet.inside.known, false); // it dropped out in between, so it starts again
});

test('2. a broadband answer that came 9 s after the counters, after a 50 Mbps download stopped 1 s in, gives no split that pass, and the next pass is right', () => {
  const R = { pc: [0, 20], router: [50, 0], bbDown: 50 };
  const h = house().first().steady(60, R);
  const lateAnswer = (b) => { h.c.rx += 50 * MBPS * 1; return { ...b, rxBytes: h.c.rx, at: h.clock.t + 9000, took: 900 }; }; // the traffic stopped 1 s after the counters page
  const blip = h.step(60, R, lateAnswer).snap();
  assert.equal(blip.internet.measured, false);
  assert.equal(net(blip).known, false); assert.equal(net(blip).down, 0); assert.equal(net(blip).up, 0); assert.equal(net(blip).label, 'Through the gateway'); // a gap, not the sum of the ports
  assert.match(lines(blip)[0], /no reading right now/); assert.doesNotMatch(lines(blip).join(' '), /inside the house|from the internet|not measured yet/); // it was measured before, so it is a quiet figure, not a new one
  assert.match(blip.sources.find((x) => x.id === 'gateway').note, /waits for the next reading/); assert.doesNotMatch(blip.sources.find((x) => x.id === 'gateway').note, /sum of the gateway's ports/);
  const late4 = house().first().steady(60, R); late4.m.noSplitRun = 4; // a house already past the wait: the figure is the sum of the ports, and the note says why
  assert.match(late4.step(60, R, (b) => ({ ...b, at: late4.clock.t + 9000, took: 900 })).snap().sources.find((x) => x.id === 'gateway').note, /answered too late/);
  const after = h.step(60, { pc: [0, 20], router: [0, 0], bbDown: 0 }).snap(); // the reading was kept as the start of this rate
  assert.equal(after.internet.measured, true); near(net(after).down, 0); assert.equal(after.internet.inside.known, false);
  // a slow answer, however late the stamp says it came, is also left out
  const g = house().first().steady(60, R);
  assert.equal(g.step(60, R, (b) => ({ ...b, took: 3500 })).snap().internet.measured, false);
  assert.equal(g.step(60, R, (b) => ({ ...b, took: 2900 })).snap().internet.measured, true);
});

test('3. a quick failure partway through the page is strain on every pass it happens, over 10 passes', async () => {
  const t = timedGateway({ 'broadbandstatistics.ha': () => ({ ok: true, status: 200, text: async () => { throw new Error('connection reset'); } }) });
  const waits = []; const devicesAt = [];
  for (let i = 0; i < 10; i++) { const before = t.asked.length; await t.g.poll(); waits.push(t.g.waitMs); if (t.asked.slice(before).includes('devices.ha')) devicesAt.push(i + 1); }
  assert.deepEqual(waits.slice(0, 3), [120000, 240000, 300000]);
  assert.equal(t.asked.filter((n) => n === 'broadbandstatistics.ha').length, 3); // then it is let alone
  assert.equal(devicesAt.some((p) => p <= 3), false); assert.equal(devicesAt.length >= 1, true); // the device list waited, and then was read
  assert.equal(waits[9], 60000);
  assert.equal(t.got[2].problem, BROADBAND_SLOW_STOPPED);
  // a quick 503 is the same
  const u = timedGateway({ 'broadbandstatistics.ha': () => ({ ok: false, status: 503, text: async () => '' }) });
  await u.g.poll(); assert.equal(u.g.waitMs, 120000); assert.equal(u.asked.includes('devices.ha'), false);
});

test('4. a broadband page that always takes 6 s is read three times, then the reader behaves as with the setting off, and the device list is read', async () => {
  const t = timedGateway({ 'broadbandstatistics.ha': (clock) => { clock.now += 6000; return ok(bbPage()); } });
  const waits = []; const names = [];
  for (let i = 0; i < 10; i++) { const before = t.asked.length; await t.g.poll(); waits.push(t.g.waitMs); names.push(t.asked.slice(before)); }
  assert.deepEqual(waits.slice(0, 3), [120000, 240000, 300000]);
  assert.equal(t.asked.filter((n) => n === 'broadbandstatistics.ha').length, 3);
  assert.deepEqual(names[0], ['lanstatistics.ha', 'broadbandstatistics.ha']);
  assert.deepEqual(names[3], ['lanstatistics.ha', 'devices.ha']); // the first good pass after it reads the list that waited
  assert.deepEqual(names[4], ['lanstatistics.ha']);
  assert.equal(waits[9], 60000);
  assert.equal(t.asked.filter((n) => n === 'devices.ha').length >= 2, true); // pass 1, and the fifth pass's turn too
  assert.equal(t.got[2].problem, BROADBAND_SLOW_STOPPED); assert.equal(t.got[5].problem, BROADBAND_SLOW_STOPPED);
  assert.equal(BROADBAND_SLOW_STOPPED, "The gateway's broadband page was slow or failing, so it is no longer being read. The rest carries on.");
});

test('5. only this computer can be said to send to the router side, and only when the inside traffic enters at its port', () => {
  const m = house().first().steady(60, STREAM).snap();
  const pc2 = { id: 'm-02000000f0f0', name: 'Made Up Desktop', kind: 'pc', online: true, floor: 'down', via: 'gateway', conn: 'Wired', down: 0, up: 30 * MBPS, hasRate: true };
  m.devices = [pcBox(10 * MBPS), pc2];
  const b = makeBrief(m).lines;
  assert.ok(b.includes('Made Up Desktop is sending 30.0 Mbps out.'), b.join(' | '));
  assert.equal(b.some((l) => /almost all of it|of it to/.test(l)), false);
  const other = JSON.parse(JSON.stringify(m)); other.devices = [pcBox(58 * MBPS)]; other.internet.inside = { ...other.internet.inside, from: 'router', to: 'pc' };
  assert.equal(makeBrief(other).lines.some((l) => /almost all of it|of it to/.test(l)), false);
});

test('6. a line speed under 1 Mbps or not a number is not known, and a refused count keeps one steady note', () => {
  assert.equal(parseBroadband(bbPage({ speed: '0.001' })).speedMbps, null);
  assert.equal(parseBroadband(bbPage({ speed: '0' })).speedMbps, null);
  assert.equal(parseBroadband(bbPage({ speed: '9999999' })).speedMbps, null);
  assert.equal(parseBroadband(bbPage({ speed: '1' })).speedMbps, 1);
  const h = house().first().steady(60, STREAM, (b) => ({ ...b, speedMbps: 0.001 }));
  assert.equal(h.snap().internet.measured, true); // a fake line speed does not keep the split refused
  h.c.rx = 9e15; const noteOf = () => h.snap().sources.find((x) => x.id === 'gateway').note;
  h.step(60, STREAM); const one = noteOf();
  h.step(60, STREAM); const two = noteOf(); // the reading was forgotten, so this is a first reading again
  assert.equal(one, two, 'one steady sentence'); assert.match(one, /waits for the next reading/); // inside the wait for a split
  h.step(60, STREAM); assert.doesNotMatch(noteOf(), /looked wrong|cannot be used yet|waits for the next reading/);
  // past the wait (set here, as a house that has had no split for a while): the same steady sentence, and it is the one about the sum of the ports
  const g = house().first().steady(60, STREAM); g.c.rx = 9e15; g.m.noSplitRun = 4;
  g.step(60, STREAM); const three = g.snap().sources.find((x) => x.id === 'gateway').note;
  g.step(60, STREAM); const four = g.snap().sources.find((x) => x.id === 'gateway').note;
  assert.match(three, /looked wrong/); assert.match(four, /looked wrong/); assert.doesNotMatch(four, /cannot be used yet/);
});

// ---------- a stream that is not yet confirmed is not "small" (follow-up) ----------
const IDLE = { pc: [0, 0], router: [0, 0], bbDown: 0 };
const S50 = { pc: [0.2, 50], router: [50, 0], bbDown: 0.2 }; // the PC streams 50 Mbps to the router side, with 200 kbps really from the internet
const HELD = 50 * MBPS * 30; // what one pass of 30 s of the 50 Mbps stream is, in bytes
const gapOf = (down) => ({ down, up: 0, devices: [], names: [], all: false, unread: false });
/** The snapshot with the made-up the PC box, and the cable to the router read, so the sentences are the plain ones. */
const briefOf = (s) => makeBrief(s).lines;
const withPc = (s, up) => { s.devices = [pcBox(up)]; s.routerGap = gapOf(s.links.find((l) => l.id === 'router').down); return s; };

test('7. the stream, pass by pass: pending is not small, and nothing goes to "Out today" that later turns out to be inside', async () => {
  const h = house().first().step(60, IDLE);
  const idle = withPc(h.snap(), 0);
  assert.deepEqual(idle.internet.inside, { known: false, small: true });

  h.step(60, S50); const p1 = withPc(h.snap(), 50 * MBPS);
  assert.deepEqual(p1.internet.inside, { known: false, pending: true, rate: 50 * MBPS });
  assert.deepEqual(briefOf(p1), ['200 kbps coming in from the internet and up to 50.0 Mbps going out.', '50.0 Mbps is going to devices on the router through the gateway\'s ports.', 'PC is sending 50.0 Mbps.']);
  const all1 = briefOf(p1).join(' ') + answer('how is the internet', p1).text;
  assert.doesNotMatch(all1, /[Ss]mall|a little|of what is coming in|inside the house/);
  assert.match(answer('how is the internet', p1).text, /Going out may include traffic between devices in the house\. The next reading will tell\./);
  assert.match(net(p1).note, /Going out may include traffic between devices in the house\. The next reading will tell\./); assert.doesNotMatch(net(p1).note, /[Ss]mall/);
  const o1 = JSON.parse(await runTool('get_overview', {}, { snapshot: () => p1 }));
  assert.equal(o1.internet.inside_the_house, 'not yet confirmed'); assert.match(o1.internet.inside_unconfirmed_figure, /^50\.0 Mbps \(unconfirmed/);
  assert.equal('inside_the_house_now' in o1.internet, false); assert.equal(o1.internet.out_may_include_inside_traffic, true);
  assert.equal(p1.history.series.inside.down.every((v) => v === 0 || v === null), true, 'nothing drawn for inside');
  assert.equal(p1.totals.todayUp, 0); assert.equal(p1.totals.todayInside, 0); near(p1.totals.todayDown, 0.2 * MBPS * 30); // the download is counted at once, the rest is held

  h.step(60, S50); const p2 = withPc(h.snap(), 50 * MBPS);
  assert.deepEqual(p2.internet.inside, { known: true, rate: 50 * MBPS, from: 'pc', to: 'router' });
  assert.deepEqual(briefOf(p2), ['200 kbps coming in from the internet and 0 bps going out.', '50.0 Mbps is moving inside the house, from the PC to devices on the router. That is not internet traffic.', 'PC is sending 50.0 Mbps, almost all of it to devices on the router, inside the house.']);
  const o2 = JSON.parse(await runTool('get_overview', {}, { snapshot: () => p2 }));
  assert.equal(o2.internet.inside_the_house_now, '50.0 Mbps'); assert.equal('inside_the_house' in o2.internet, false);
  near(p2.totals.todayInside, 2 * HELD); assert.ok(p2.totals.todayUp < 1, 'none of the stream went to Out today');

  h.step(60, S50); const p3 = h.snap();
  near(p3.totals.todayInside, 3 * HELD); assert.ok(p3.totals.todayUp < 1);

  h.step(60, IDLE); const end = h.snap();
  assert.deepEqual(end.internet.inside, { known: false, small: true });
  near(end.totals.todayInside, 3 * HELD); assert.ok(end.totals.todayUp < 1); near(end.totals.todayDown, 0.2 * MBPS * 90);
});

test('7. the pending page: the panel and the Gateway tile say what is not known, never "small" or "a little"', async () => {
  const h = house().first().step(60, IDLE).step(60, S50); const s = withPc(h.snap(), 50 * MBPS);
  const now = await pageOf(s, '#now', { style: 'plain' });
  assert.match(now, /Going out may include traffic between devices in the house\. The next reading will tell\./);
  assert.match(now, /Going out now \(up to\)/); assert.doesNotMatch(now, /Small amounts|a little|Inside the house/);
  const gw = await pageOf(s, '#network/gateway');
  assert.match(gw, /Up to this\. Going out may include traffic between devices in the house\. The next reading will tell\./);
  assert.doesNotMatch(gw, /a little traffic|Small amounts|Inside the house/);
});

test('7. a blip, over the margin for one pass only, is never stated and its going out lands in "Out today" once', () => {
  const h = house().first().step(60, IDLE).step(60, S50);
  assert.equal(h.snap().internet.inside.pending, true); assert.equal(h.snap().totals.todayUp, 0);
  const after = h.step(60, IDLE).snap();
  assert.deepEqual(after.internet.inside, { known: false, small: true });
  near(after.totals.todayUp, HELD); assert.equal(after.totals.todayInside, 0);
  const later = h.step(60, IDLE).snap(); near(later.totals.todayUp, HELD); // counted once, not again
});

test('7. a pass with no split in the middle of a stream: the held pass goes to Out today as it was, and the stream is pending again after, not stated', () => {
  const h = house().first().step(60, IDLE).step(60, S50);
  const gone = h.step(60, S50, { problem: BROADBAND_NOTES.missing }).snap();
  assert.equal(gone.internet.measured, false);
  near(gone.totals.todayUp, HELD); // the held pass as it was; this pass waits for its split and adds nothing
  assert.equal(gone.totals.todayInside, 0);
  assert.equal(h.step(60, S50).snap().internet.measured, false); // a first reading again
  const back = h.step(60, S50).snap();
  assert.equal(back.internet.inside.pending, true); // above the margin, but not in the pass before
  assert.equal(back.totals.todayInside, 0);
  const sure = h.step(60, S50).snap();
  assert.equal(sure.internet.inside.known, true); near(sure.totals.todayInside, 2 * HELD);
  near(sure.totals.todayUp, HELD); // 1 held and released; the broken pass and the first reading wait for a split and add nothing; the confirmed pair added nothing
});

test('7. a restart while a pass is held: what was held goes to Out today as not confirmed, once', () => {
  const store = new Store();
  const h = house({ store }).first().step(60, IDLE).step(60, S50);
  assert.equal(h.snap().totals.todayUp, 0);
  const clock = { t: h.clock.t + 5000 };
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  near(again.snapshot(clock.t).totals.todayUp, HELD); assert.equal(again.snapshot(clock.t).totals.todayInside, 0);
  assert.equal(store.get('totals:' + dayKey(T0)).heldUp > 0, true);
  const third = new Monitor({ config: cfg(), store, now: () => clock.t });
  near(third.snapshot(clock.t).totals.todayUp, HELD); // a second start before any sample still counts it once: the saved day is only changed by a sample
});

test('7. a new day while a pass is held: the old day keeps it as not confirmed and the new day starts clean', () => {
  const store = new Store();
  const h = house({ store }).first().step(60, IDLE).step(60, S50);
  h.idle(30 * 3600, IDLE);
  near(store.get('totals:' + dayKey(T0)).todayUp, HELD);
  assert.equal(h.snap().totals.todayInside, 0); assert.ok(h.m.held === null || h.m.held.sp !== h.m.split);
});

test('7. "of what is coming in" is never more than the coming-in figure beside it: 50 in and a 3 Mbps flow in the house', () => {
  const R = { pc: [0, 3], router: [53, 0.4], bbDown: 50 };
  const small = withPc(house().first().steady(60, R).snap(), 5 * MBPS);
  assert.ok(briefOf(small).includes("53.0 Mbps is going to devices on the router through the gateway's ports."), briefOf(small).join(' | '));
  assert.ok(briefOf(small).includes('PC is sending 5.0 Mbps.'));
  assert.doesNotMatch(briefOf(small).join(' '), /of what is coming in/);
  const stated = JSON.parse(JSON.stringify(small));
  for (const inside of [{ known: true, rate: 3 * MBPS, from: 'pc', to: 'router' }, { known: true, rate: 3 * MBPS, from: 'pc', to: 'gwwifi' }]) {
    stated.internet.inside = inside;
    const said = makeBrief(stated).lines.concat(answer('what is using the most', stated).text);
    for (const l of said) for (const m of l.matchAll(/([\d.]+) (kbps|Mbps) of what is coming in/g)) assert.ok(Number(m[1]) * (m[2] === 'Mbps' ? 1e6 : 1e3) / 8 <= 50 * MBPS, l);
    assert.doesNotMatch(said.join(' '), /53\.0 Mbps of what is coming in/);
  }
});

