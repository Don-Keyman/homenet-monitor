import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLanStatistics, parseDevices, GatewaySource } from '../src/sources/gateway.js';

const html = readFileSync(new URL('./fixtures/gateway-lanstatistics.html', import.meta.url), 'utf8');

test('reads the per-port Ethernet counters from the gateway status page', () => {
  const r = parseLanStatistics(html);
  assert.equal(r.ports.length, 4);
  assert.deepEqual(r.ports.map((p) => p.name), ['Port 1', 'Port 2', 'Port 3', 'ONT/LAN Port']);
  assert.equal(r.ports[0].up, true); assert.equal(r.ports[1].up, false);
  assert.equal(r.ports[0].linkBps, 2500000000);
  assert.equal(r.ports[0].txBytes, 459713763); assert.equal(r.ports[0].rxBytes, 392086324);
  assert.equal(r.ports[0].txDropped, 86994);
});

test("reads the gateway's own Wi-Fi clients", () => {
  const r = parseLanStatistics(html);
  assert.equal(r.wifiClients.length, 3);
  assert.deepEqual(r.wifiClients[1], { mac: '02:00:00:aa:bb:02', ip: '192.168.1.79', band: '5', rssi: -49, txBytes: 79391279, rxBytes: 1340756213 });
  assert.equal(r.wifiClients[2].rssi, null);
});

test("reads the names devices gave the gateway, and skips the gateway's own placeholder names", () => {
  const list = parseDevices(readFileSync(new URL('./fixtures/gateway-devices.html', import.meta.url), 'utf8'));
  assert.deepEqual(list.map((d) => [d.mac, d.name, d.ip, d.on]), [
    ['02:5e:10:00:00:d4', 'Kitchen-iPad', '192.168.1.71', true],
    ['02:5e:10:00:00:d5', null, null, false],
    ['02:5e:10:00:00:01', 'Desktop-PC', '192.168.1.64', true],
    ['02:5e:10:00:00:d6', 'Den-Phone', null, false],
  ]);
  assert.equal(list[0].conn, 'Wi-Fi / 6 GHz / Type: Home / Name: HOMENET');
  assert.deepEqual(parseDevices('<html>nothing here</html>'), []);
});

test('the gateway reader asks for names on every fourth pass, one request at a time, and a failed name read does not stop the counters', async () => {
  const asked = []; let failNames = false;
  const fetchImpl = async (url) => {
    asked.push(url.split('/').pop());
    if (url.endsWith('devices.ha')) { if (failNames) throw new Error('timeout'); return { ok: true, text: async () => readFileSync(new URL('./fixtures/gateway-devices.html', import.meta.url), 'utf8') }; }
    return { ok: true, text: async () => html };
  };
  const g = new GatewaySource({ host: '192.168.1.254', fetchImpl, namesEvery: 4 });
  let data = 0; let names = 0; let errors = 0;
  g.onData = () => data++; g.onDevices = (l) => { names += l.length; }; g.onError = () => errors++;
  await g.poll();
  assert.deepEqual(asked, ['lanstatistics.ha', 'devices.ha']); assert.equal(names, 4);
  await g.poll(); await g.poll(); await g.poll();
  assert.equal(asked.filter((a) => a === 'devices.ha').length, 1);
  failNames = true; await g.poll();
  assert.equal(asked.filter((a) => a === 'devices.ha').length, 2); assert.equal(data, 5); assert.equal(errors, 0);
});

// ---------- going easier on the gateway (Task 17) ----------
const devicesHtml = readFileSync(new URL('./fixtures/gateway-devices.html', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
/** A clock and a timer list the test moves by hand. Nothing waits on real time. */
function fakeTime(start = 0) {
  const t = { now: start, list: [] };
  t.set = (fn, ms) => { const h = { fn, at: t.now + Math.max(0, ms) }; t.list.push(h); return h; };
  t.clear = (h) => { t.list = t.list.filter((x) => x !== h); };
  t.advance = async (ms) => {
    const end = t.now + ms;
    for (;;) {
      t.list.sort((a, b) => a.at - b.at);
      const h = t.list[0]; if (!h || h.at > end) break;
      t.list.shift(); t.now = h.at; h.fn(); await settle();
    }
    t.now = end; await settle();
  };
  return t;
}
const page = (body) => ({ ok: true, text: async () => body });
const timed = (t, o) => new GatewaySource({ host: '192.168.1.254', now: () => t.now, setTimer: t.set, clearTimer: t.clear, ...o });

test('the gateway is read once a minute by default, and the device list on every fifth pass', async () => {
  const { DEFAULTS } = await import('../src/config.js');
  assert.equal(DEFAULTS.gateway.intervalSec, 60);
  const g = new GatewaySource({ host: '192.168.1.254', fetchImpl: async () => page(html) });
  assert.equal(g.waitMs, 60000); assert.equal(g.namesEvery, 5);
});

test('a failed or slow gateway read makes the next one wait longer, up to five minutes, and good reads bring it back', async () => {
  const t = fakeTime(); let mode = 'fail';
  const fetchImpl = async (url) => {
    if (url.endsWith('devices.ha')) return page(devicesHtml);
    if (mode === 'fail') throw new Error('timeout');
    if (mode === 'slow') t.now += 10001;
    return page(html);
  };
  const g = timed(t, { fetchImpl }); const errs = []; let data = 0;
  g.onError = (e) => errs.push(e); g.onData = () => data++;
  const waits = [g.waitMs];
  for (let i = 0; i < 4; i++) { await g.poll(); waits.push(g.waitMs); }
  assert.deepEqual(waits, [60000, 120000, 240000, 300000, 300000]);
  assert.equal(errs.length, 4, 'onError once per failed read');
  mode = 'ok';
  await g.poll(); assert.equal(g.waitMs, 300000); await g.poll(); assert.equal(g.waitMs, 300000);
  await g.poll(); assert.equal(g.waitMs, 60000, 'three good reads in a row return to the interval');
  mode = 'slow'; await g.poll();
  assert.equal(g.waitMs, 120000, 'a read that takes much longer than usual counts as slow'); assert.equal(data, 4, 'a slow read still gives its numbers');
  mode = 'ok'; await g.poll(); await g.poll(); await g.poll(); assert.equal(g.waitMs, 60000);
  // An owner who set a longer interval than five minutes: the back-off tops out at the interval itself.
  mode = 'fail';
  const long = timed(t, { fetchImpl, intervalSec: 600 }); long.onError = () => {};
  await long.poll(); assert.equal(long.waitMs, 600000); await long.poll(); assert.equal(long.waitMs, 600000);
});

test('gateway reads never overlap and the device list is read on every fifth pass', async () => {
  const t = fakeTime(); let inFlight = 0; let most = 0; const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url.split('/').pop()); inFlight++; most = Math.max(most, inFlight);
    g.poll(); g.setHost('192.168.1.254'); // a second read asked for while this one is out
    await new Promise((r) => setImmediate(r)); // the answer comes back later, not at once
    inFlight--;
    return page(url.endsWith('devices.ha') ? devicesHtml : html);
  };
  const g = timed(t, { fetchImpl }); g.onError = (e) => assert.fail(e);
  g.start(); await settle();
  for (let i = 1; i < 20; i++) await t.advance(60000);
  g.stop();
  assert.equal(asked.filter((a) => a === 'lanstatistics.ha').length, 20);
  assert.equal(asked.filter((a) => a === 'devices.ha').length, 4);
  assert.equal(most, 1, 'never more than one request in flight');
  assert.equal(t.list.length, 0, 'stopped means no timer left');
});

test('a change of gateway address during a read or a back-off wait starts no extra read', async () => {
  const t = fakeTime(); const asked = []; let release = null; let fail = false; let inFlight = 0; let most = 0;
  const fetchImpl = async (url) => {
    asked.push(url); inFlight++; most = Math.max(most, inFlight);
    try {
      if (release === null) await new Promise((r) => { release = r; });
      if (fail) throw new Error('timeout');
      return page(url.endsWith('devices.ha') ? devicesHtml : html);
    } finally { inFlight--; }
  };
  const g = timed(t, { fetchImpl }); g.onError = () => {};
  g.start(); await settle();
  assert.equal(asked.length, 1); assert.equal(inFlight, 1);
  g.setHost('192.168.1.253'); await settle();
  assert.equal(asked.length, 1, 'no second request while one is in flight'); assert.equal(most, 1);
  release(); await settle();
  assert.equal(inFlight, 0);
  fail = true; await t.advance(60000); // this read fails, so the next waits 120 s
  const before = asked.length;
  assert.match(asked.at(-1), /192\.168\.1\.253/, 'the next read went to the new address');
  assert.equal(g.waitMs, 120000);
  await t.advance(10000);
  g.setHost('192.168.1.252'); await settle();
  assert.equal(asked.length, before, 'no read during the back-off wait');
  await t.advance(109999); assert.equal(asked.length, before);
  fail = false; await t.advance(1);
  assert.equal(asked.length, before + 1); assert.match(asked.at(-1), /192\.168\.1\.252/);
  assert.equal(most, 1);
  g.stop();
});

test('a read that was out when the address was cleared or changed posts nothing', async () => {
  const t = fakeTime(); const hold = []; const asked = [];
  const fetchImpl = (url) => { asked.push(url); return new Promise((res) => hold.push(() => res(page(url.endsWith('devices.ha') ? devicesHtml : html)))); };
  const g = timed(t, { fetchImpl, namesEvery: 0 }); const data = []; const lists = []; const errs = [];
  g.onData = (d) => data.push(d); g.onDevices = (l) => lists.push(l); g.onError = (e) => errs.push(e);
  g.start(); await settle(); assert.equal(asked.length, 1);
  g.setHost(null); // the address is cleared while the read is out
  hold.shift()(); await settle();
  assert.equal(data.length, 0, 'nothing posted for an address that is no longer the reader\'s'); assert.equal(lists.length, 0);
  assert.equal(g.waitMs, 60000, 'it was a good read, and counts as one');
  await t.advance(60000); assert.equal(asked.length, 1, 'with no address nothing is read');
  g.setHost('192.168.1.254'); await t.advance(0); await settle();
  hold.shift()(); await settle();
  assert.equal(data.length, 1, 'a read for the current address still posts');
  g.stop(); assert.equal(errs.length, 0);
});

test('a read that fails after its address changed reports nothing, but still doubles the wait and is not asked again sooner', async () => {
  const t = fakeTime(); const fails = []; const asked = [];
  const fetchImpl = (url) => { asked.push(url); return new Promise((_, rej) => fails.push(rej)); };
  const g = timed(t, { fetchImpl, namesEvery: 0 }); const errs = [];
  g.onError = (e) => errs.push(e);
  g.start(); await settle(); assert.equal(asked.length, 1);
  await t.advance(20000); g.setHost(null); // the address is cleared while the read is out
  await t.advance(1000); fails.shift()(new Error('timeout')); await settle();
  assert.equal(errs.length, 0, 'the error of a read for an old address is not reported'); assert.equal(g.waitMs, 120000, 'but the failure counts');
  await t.advance(39000); g.setHost('192.168.1.254'); await settle(); // the address is back, 60 s after the first read began
  assert.equal(asked.length, 1, 'no read inside the longer wait');
  await t.advance(80000); assert.equal(asked.length, 1, 'still none before 120 s have passed since the failure');
  await t.advance(20000); assert.equal(asked.length, 2);
  g.stop();
});

test('a slow read for an old address still counts as slow, exactly as for the current one', async () => {
  const t2 = fakeTime(); let hold = null;
  const g2 = timed(t2, { fetchImpl: () => new Promise((r) => { hold = () => { t2.now += 30000; r(page(html)); }; }) }); const d2 = []; g2.onData = (d) => d2.push(d);
  g2.start(); await settle(); g2.setHost(null); hold(); await settle();
  assert.equal(d2.length, 0, 'nothing posted'); assert.equal(g2.waitMs, 120000, 'the slow answer counts as slow'); assert.equal(g2.namesDue, true, 'and the device list is left for the next good pass, as after any slow read');
  g2.stop();
});

test('a change of gateway address while reads are on time asks for a read at once', async () => {
  const t = fakeTime(); const asked = [];
  const g = timed(t, { host: null, fetchImpl: async (url) => { asked.push(url); return page(html); } });
  g.start(); await settle();
  assert.equal(asked.length, 0, 'no address, no read');
  g.setHost('192.168.1.254'); await t.advance(0);
  assert.equal(asked.filter((u) => u.endsWith('lanstatistics.ha')).length, 1, 'one read for the first address, and no extra one'); assert.match(asked[0], /192\.168\.1\.254/);
  g.stop();
});

test('a page that is not the gateway\'s is an error, not an empty gateway', async () => {
  const t = fakeTime(); const errs = []; let data = 0;
  const g = timed(t, { fetchImpl: async () => page('<html><body><h1>Welcome</h1><table summary="Something else"><tr><td>x</td></tr></table></body></html>') });
  g.onError = (e) => errs.push(e); g.onData = () => data++;
  assert.equal(await g.poll(), null);
  assert.equal(errs.length, 1); assert.equal(errs[0].kind, 'not-gateway');
  assert.equal(errs[0].message, 'The address set as the gateway did not answer like the gateway, so the monitor is not reading it as one.');
  assert.equal(g.waitMs, 300000); assert.equal(data, 0, 'no ports recorded');
});

test('a redirect from the gateway address is not followed', async () => {
  const t = fakeTime(); const opts = [];
  const g = timed(t, { fetchImpl: async (url, o) => { opts.push(o); return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  await g.poll();
  assert.equal(opts.length, 2);
  for (const o of opts) assert.equal(o.redirect, 'error');
});

test('a slow pass does not also fetch the device list', async () => {
  const t = fakeTime(); const asked = []; let slow = true;
  const fetchImpl = async (url) => { asked.push(url.split('/').pop()); if (slow && url.endsWith('lanstatistics.ha')) t.now += 10001; return page(url.endsWith('devices.ha') ? devicesHtml : html); };
  const g = timed(t, { fetchImpl });
  await g.poll(); // the first pass is the device list's turn, but the counters read was slow
  assert.deepEqual(asked, ['lanstatistics.ha']);
  slow = false; await g.poll();
  assert.deepEqual(asked, ['lanstatistics.ha', 'lanstatistics.ha', 'devices.ha'], 'read on the next good pass');
  await g.poll(); await g.poll(); await g.poll();
  assert.equal(asked.filter((a) => a === 'devices.ha').length, 1);
});

test('the gateway address may not be the router\'s', async () => {
  const { gatewayProblem, DEFAULTS, merge } = await import('../src/config.js');
  const { createApp } = await import('../src/app.js');
  const { Store } = await import('../src/store.js');
  const sentence = "The gateway's address and the router's address are set to the same value. Set gateway.host to the gateway.";
  const conf = (over) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
  assert.equal(gatewayProblem(conf({ gateway: { host: '192.168.50.1' }, router: { host: '192.168.50.1' } })), sentence);
  assert.equal(gatewayProblem(conf({ gateway: { host: '192.168.1.254' }, router: { host: '192.168.50.1' } })), null);
  assert.equal(gatewayProblem(conf({ gateway: { host: 'auto' }, router: { host: '192.168.50.1' } })), null);
  assert.equal(gatewayProblem(conf({ gateway: { host: '192.168.1.254' } })), null);
  const t = fakeTime(); let fetches = 0;
  const gateway = timed(t, { host: '192.168.50.1', fetchImpl: async () => { fetches++; return page(html); } });
  const app = createApp({ config: conf({ pc: { enabled: false }, gateway: { enabled: true, host: '192.168.50.1' }, router: { host: '192.168.50.1' }, names: { reverseLookup: false } }), store: new Store(), sources: { gateway } });
  await app.start(); await t.advance(600000);
  assert.equal(fetches, 0);
  const src = app.snapshot().sources.find((s) => s.id === 'gateway');
  assert.equal(src.status, 'error'); assert.equal(src.note, sentence);
  await app.stop();
});

// ---------- review fixes (Task 17, fix round 1) ----------
test('after a slow read that gave data, the gateway source stays ok through the longer wait', async () => {
  const { DEFAULTS, merge } = await import('../src/config.js');
  const { createApp } = await import('../src/app.js');
  const { Store } = await import('../src/store.js');
  const t = fakeTime(Date.UTC(2026, 11, 10, 18, 0, 0));
  const gateway = timed(t, { fetchImpl: async (url) => { if (url.endsWith('lanstatistics.ha')) t.now += 10001; return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  const app = createApp({ now: () => t.now, config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: true, host: '192.168.1.254' }, names: { reverseLookup: false } }), home: '/nonexistent' }, store: new Store(), sources: { gateway } });
  await app.start(); await settle();
  try {
    assert.equal(gateway.waitMs, 120000, 'the slow read raised the wait');
    const src = () => app.snapshot().sources.find((s) => s.id === 'gateway');
    assert.equal(src().status, 'ok');
    await t.advance(110000); app.monitor.sample(t.now);
    assert.equal(src().status, 'ok', 'a deliberate 120 s wait is not a stale source');
  } finally { await app.stop(); }
});

test('a gateway address that keeps changing never brings a read sooner than the interval', async () => {
  const t = fakeTime(); const starts = [];
  const g = timed(t, { fetchImpl: async (url) => { if (url.endsWith('lanstatistics.ha')) starts.push(t.now); return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  g.onError = (e) => assert.fail(e);
  g.start(); await settle();
  for (let i = 1; i <= 60; i++) { await t.advance(5000); g.setHost(i % 2 ? '192.168.1.253' : '192.168.1.254'); await settle(); }
  g.stop();
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 60000, `reads ${starts[i - 1]} and ${starts[i]} are less than a minute apart`);
  assert.equal(starts.length, 6, 'one read a minute over five minutes, counting the first');
});

test('an interval below a minute, or not a number, is read as a minute', async () => {
  for (const intervalSec of [0, -5, 'abc', NaN, 3, 15, 59]) {
    const t = fakeTime(); const g = timed(t, { intervalSec, fetchImpl: async () => { throw new Error('timeout'); } }); g.onError = () => {};
    assert.equal(g.waitMs, 60000, `intervalSec ${String(intervalSec)}`);
    await g.poll(); assert.equal(g.waitMs, 120000, 'and a failed read still doubles it');
  }
});

test('with a low interval in the settings the gateway is still asked once a minute at most', async () => {
  const t = fakeTime(); const starts = [];
  const g = timed(t, { intervalSec: 15, fetchImpl: async (url) => { if (url.endsWith('lanstatistics.ha')) starts.push(t.now); return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  g.onError = (e) => assert.fail(e);
  g.start(); await settle();
  for (let i = 1; i <= 60; i++) { await t.advance(5000); await settle(); }
  g.stop();
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 60000, `reads ${starts[i - 1]} and ${starts[i]} are less than a minute apart`);
  assert.equal(starts.length, 6, 'one read a minute over five minutes, counting the first');
});

test('calling start twice reads once and arms one timer', async () => {
  const t = fakeTime(); const asked = []; let release = null;
  const g = timed(t, { fetchImpl: async (url) => { asked.push(url); if (url.endsWith('lanstatistics.ha')) await new Promise((r) => { release = r; }); return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  g.start(); g.start(); await settle();
  assert.equal(asked.length, 1); assert.equal(t.list.length, 0, 'no timer while the read is out');
  release(); await settle();
  assert.equal(asked.filter((u) => u.endsWith('lanstatistics.ha')).length, 1); assert.equal(t.list.length, 1, 'one timer, armed after the read');
  g.stop();
});

test('a failed or slow device-list read makes the next read wait longer, and the counters still arrive', async () => {
  const t = fakeTime(); let mode = 'fail'; let data = 0; let errs = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('devices.ha')) { if (mode === 'fail') throw new Error('timeout'); t.now += 10001; return page(devicesHtml); }
    return page(html);
  };
  const g = timed(t, { fetchImpl, namesEvery: 1 }); g.onData = () => data++; g.onError = () => errs++;
  await g.poll();
  assert.equal(data, 1, 'the counters arrived'); assert.equal(g.waitMs, 120000); assert.equal(errs, 0);
  mode = 'slow'; await g.poll();
  assert.equal(data, 2); assert.equal(g.waitMs, 240000, 'a slow device-list read counts as slow');
  g.namesEvery = 0; // passes without a device-list read from here on
  await g.poll(); await g.poll(); assert.equal(g.waitMs, 240000, 'the run of good reads was reset');
  await g.poll(); assert.equal(g.waitMs, 60000);
});

test('a pass counts as good only if its device-list read was good too', async () => {
  const t = fakeTime(); let counters = 'fail'; let names = 'ok'; const got = [];
  const fetchImpl = async (url) => {
    if (url.endsWith('devices.ha')) { if (names === 'fail') throw new Error('timeout'); return page(devicesHtml); }
    if (counters === 'fail') throw new Error('timeout');
    return page(html);
  };
  const raised = async () => {
    const g = timed(t, { fetchImpl, namesEvery: 0 }); g.onError = () => {}; g.onData = (d) => got.push(d);
    counters = 'fail'; await g.poll(); await g.poll();
    counters = 'ok'; await g.poll(); await g.poll();
    assert.equal(g.waitMs, 240000); assert.equal(g.goodRun, 2);
    g.namesEvery = 1; // the next pass reads the device list
    return g;
  };
  const g = await raised(); names = 'fail'; got.length = 0;
  await g.poll();
  assert.equal(g.waitMs, 300000, 'a bad device-list read on the third pass doubles the raised wait'); assert.equal(g.goodRun, 0);
  assert.equal(got.length, 1, 'the counters from that pass still arrived');
  const h = await raised(); names = 'ok';
  await h.poll();
  assert.equal(h.waitMs, 60000, 'counters and device list both good: the third good pass brings the wait back');
});

test('a throw from the app\'s own device-list handler does not slow gateway reads', async () => {
  const t = fakeTime(); let data = 0;
  const g = timed(t, { fetchImpl: async (url) => page(url.endsWith('devices.ha') ? devicesHtml : html), namesEvery: 1 });
  g.onError = (e) => assert.fail(e); g.onData = () => data++; g.onDevices = () => { throw new Error('a bug in the app'); };
  const before = g.goodRun;
  await g.poll();
  assert.equal(g.waitMs, 60000); assert.equal(g.goodRun, before + 1, 'the pass counts as good'); assert.equal(data, 1, 'the counters arrived');
});

// ---------- a gateway whose normal answer is slow ----------
test('answers that each take six seconds are still read once a minute, with no back-off', async () => {
  const t = fakeTime(); const starts = [];
  const g = timed(t, { fetchImpl: async (url) => { if (url.endsWith('lanstatistics.ha')) { starts.push(t.now); t.now += 6000; } return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  g.onData = () => {}; g.start(); await settle();
  for (let i = 0; i < 20; i++) { assert.equal(g.waitMs, 60000, `read ${i}`); await t.advance(60000); }
  g.stop();
  assert.equal(g.lastReadMs, 6000);
  assert.ok(starts.length >= 18, `${starts.length} reads`);
  assert.ok(starts.slice(1).every((s, i) => s - starts[i] >= 60000), 'never sooner than a minute after the last start');
});

test('a gateway much slower than its own usual, or failing, still makes the reader back off', async () => {
  const t = fakeTime(); let took = 6000; let fail = false;
  const g = timed(t, { fetchImpl: async (url) => { if (url.endsWith('devices.ha')) return page(devicesHtml); if (fail) throw new Error('timeout'); t.now += took; return page(html); } });
  g.onData = () => {}; g.onError = () => {};
  for (let i = 0; i < 6; i++) await g.poll();
  assert.equal(g.waitMs, 60000);
  took = 19000; await g.poll(); assert.equal(g.waitMs, 120000, 'three times its usual six seconds is slow');
  took = 6000; fail = true; await g.poll(); assert.equal(g.waitMs, 240000, 'a failure still doubles it');
});

test('the time the last read took is kept', async () => {
  const t = fakeTime(); const g = timed(t, { fetchImpl: async (url) => { t.now += 1234; return page(url.endsWith('devices.ha') ? devicesHtml : html); } });
  g.onData = () => {}; assert.equal(g.lastReadMs, null); await g.poll(); assert.equal(g.lastReadMs, 1234);
});

test('a read that was out when stop() was called posts nothing: no numbers, no device list, no error', async () => {
  for (const how of ['ok', 'fail']) {
    const t = fakeTime(); const hold = []; const asked = [];
    const fetchImpl = (url) => { asked.push(url); return new Promise((res, rej) => hold.push(() => (how === 'ok' ? res(page(url.endsWith('devices.ha') ? devicesHtml : html)) : rej(new Error('timeout'))))); };
    const g = timed(t, { fetchImpl }); const data = []; const lists = []; const errs = [];
    g.onData = (d) => data.push(d); g.onDevices = (l) => lists.push(l); g.onError = (e) => errs.push(e);
    g.start(); await settle(); assert.equal(asked.length, 1);
    g.stop(); // the read is out
    hold.shift()(); await settle();
    if (how === 'ok') { hold.shift()?.(); await settle(); } // the device list read, if one was asked for
    assert.equal(data.length, 0, how); assert.equal(lists.length, 0, how); assert.equal(errs.length, 0, how);
    assert.equal(g.timer, null, 'and no timer is left behind'); assert.equal(t.list.length, 0);
    assert.equal(g.waitMs, how === 'ok' ? 60000 : 120000, 'the read still counts toward the wait');
    await t.advance(600000); assert.equal(asked.length, how === 'ok' ? 2 : 1, 'a stopped reader asks for nothing more');
  }
});

test('stop() then start() while a read is still out sends no extra request, and the dropped read still counts toward the wait', async () => {
  const t = fakeTime(); const hold = []; const asked = []; let mode = 'fail';
  const fetchImpl = (url) => { asked.push([t.now, url.split('/').pop()]); return new Promise((res, rej) => hold.push(() => (mode === 'fail' ? rej(new Error('timeout')) : res(page(html))))); };
  const g = timed(t, { fetchImpl, namesEvery: 0 }); const data = []; const errs = [];
  g.onData = (d) => data.push(d); g.onError = (e) => errs.push(e);
  g.start(); await settle(); assert.equal(asked.length, 1);
  await t.advance(5000);
  g.stop(); g.start(); await settle();
  assert.equal(asked.length, 1, 'no second request beside the one out');
  await t.advance(300000); assert.equal(asked.length, 1, 'and none while it is out');
  hold.shift()(); await settle();
  assert.equal(errs.length, 0, 'the dropped read reports nothing'); assert.equal(g.waitMs, 120000, 'but its failure counts');
  assert.ok(g.running && g.timer, 'the restarted reader goes on');
  // The timer the restart armed goes on as it does on main: it skips while the old read is out, and its next turn is the next read.
  mode = 'ok'; await t.advance(59999); assert.equal(asked.length, 1, 'no read before that turn');
  await t.advance(1); assert.equal(asked.length, 2);
  hold.shift()(); await settle(); assert.equal(data.length, 1, 'a read begun after the restart posts');
  g.stop();
});

test('a gateway read out when the app stops posts nothing and nothing reaches the store after it closes', async () => {
  const { DEFAULTS, merge } = await import('../src/config.js');
  const { createApp } = await import('../src/app.js');
  const { Store } = await import('../src/store.js');
  const t = fakeTime(Date.UTC(2026, 11, 10, 18, 0, 0)); const hold = [];
  const real = new Store(); let closed = false; const after = [];
  const store = new Proxy(real, { get(o, k) { const v = o[k]; return typeof v === 'function' ? (...a) => { if (closed) after.push(String(k)); const r = v.apply(o, a); if (k === 'close') closed = true; return r; } : v; } });
  const gateway = timed(t, { fetchImpl: (url) => new Promise((res) => hold.push(() => res(page(url.endsWith('devices.ha') ? devicesHtml : html)))) });
  const app = createApp({ now: () => t.now, config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: true, host: '192.168.1.254' }, names: { reverseLookup: false } }), home: '/nonexistent' }, store, sources: { gateway } });
  await app.start(); await settle(); assert.equal(hold.length, 1, 'one read is out');
  await app.stop(); assert.equal(closed, true);
  hold.shift()(); await settle(); hold.shift()?.(); await settle();
  assert.deepEqual(after, [], 'nothing reached the store after it closed');
  assert.equal(app.monitor.devices.size, 0, 'the numbers and the device list were dropped');
});
