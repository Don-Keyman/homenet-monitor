// a reading interval has a floor and a ceiling of 2,147,483 seconds, the most a timer can hold. A timer cannot hold more than 2,147,483,647 ms
// (above that it fires after 1 ms, which would read the gateway or router back to back). Made-up timers only; nothing waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GatewaySource } from '../src/sources/gateway.js';
import { Pace } from '../src/sources/router-http.js';
import { CEILING_MS, CEILING_SEC, intervalMs, guardWait } from '../src/pacing.js';

const MAX_TIMER = 2147483647;
const page = readFileSync(new URL('./fixtures/gateway-lanstatistics.html', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const ODD = [2147484, 3e6, 1e12, 1e300, Infinity, NaN, -1, -Infinity, 0, 'text', '', null, undefined, {}, [], true];

/** A timer that only records what it was asked, so nothing waits. */
function recorder() {
  const t = { delays: [], list: [] };
  t.set = (fn, ms) => { t.delays.push(ms); const h = { fn }; t.list.push(h); return h; };
  t.clear = (h) => { t.list = t.list.filter((x) => x !== h); };
  t.fire = async () => { const h = t.list.shift(); if (h) { h.fn(); await settle(); } };
  return t;
}
const inRange = (delays, floorMs) => {
  for (const d of delays) {
    assert.ok(Number.isInteger(d), `whole number: ${d}`);
    assert.ok(d >= floorMs, `not below the floor: ${d}`);
    assert.ok(d <= CEILING_MS, `not above the ceiling: ${d}`);
    assert.ok(d <= MAX_TIMER, `fits a timer: ${d}`);
  }
};

test('the shared interval rule: floor, whole milliseconds, ceiling of 2,147,483 seconds', () => {
  assert.equal(CEILING_SEC, 2147483); assert.equal(CEILING_MS, 2147483000);
  assert.equal(intervalMs(600, 15), 600000); assert.equal(intervalMs('600', 15), 600000); assert.equal(intervalMs(15.5, 15), 15500); assert.equal(intervalMs(60.0001, 60), 60001, 'a fraction rounds up'); assert.equal(intervalMs(59.9999, 60), 60000);
  assert.equal(intervalMs(86400, 60), 86400000); assert.equal(intervalMs(86401, 60), 86401000); assert.equal(intervalMs(2147482, 60), 2147482000); assert.equal(intervalMs(2147483, 60), 2147483000);
  assert.equal(intervalMs(2147484, 60), 2147483000); assert.equal(intervalMs(1e12, 60), 2147483000); assert.equal(intervalMs(Infinity, 60), 2147483000);
  for (const bad of [NaN, -1, -Infinity, 0, 'text', '', null, undefined, {}, 59]) assert.equal(intervalMs(bad, 60), 60000, String(bad));
  assert.equal(guardWait(NaN, 15000), 15000); assert.equal(guardWait(Infinity, 15000), CEILING_MS); assert.equal(guardWait(-5, 15000), 15000);
  assert.equal(guardWait(1e15, 0), CEILING_MS); assert.equal(guardWait(1234.1, 0), 1235); assert.equal(guardWait(864060000, 0), 864060000); assert.equal(guardWait(0, 0), 0);
});

test('the gateway reader: no interval, however odd, gives a wait outside the floor and the ceiling', async () => {
  for (const intervalSec of ODD) {
    const t = recorder();
    const fetchImpl = async () => { throw new Error('timeout'); };
    const g = new GatewaySource({ host: '192.168.50.2', intervalSec, fetchImpl, setTimer: t.set, clearTimer: t.clear, namesEvery: 0 });
    g.onError = () => {};
    g.start(); await settle();
    for (let i = 0; i < 6; i++) await t.fire();
    g.stop();
    assert.ok(t.delays.length >= 6, String(intervalSec));
    inRange(t.delays, 60000);
    assert.ok(g.waitMs >= 60000 && g.waitMs <= CEILING_MS, String(intervalSec));
  }
});

test('the gateway reader: 2,147,484 seconds and above wait 2,147,483 seconds, and a failed read stays there', async () => {
  for (const intervalSec of [2147484, 1e12, Infinity]) {
    const t = recorder();
    const g = new GatewaySource({ host: '192.168.50.2', intervalSec, fetchImpl: async () => { throw new Error('x'); }, setTimer: t.set, clearTimer: t.clear, namesEvery: 0 });
    g.onError = () => {};
    assert.equal(g.intervalMs, CEILING_MS);
    await g.poll(); assert.equal(g.waitMs, CEILING_MS, 'the doubled wait is held at the ceiling');
    await g.poll(); assert.equal(g.waitMs, CEILING_MS);
    g.start(); await settle(); await t.fire();
    assert.deepEqual([...new Set(t.delays)], [CEILING_MS]);
    g.stop();
  }
  // The doubling for an interval just under the ceiling cannot pass it either, and 86,401 seconds is read as set.
  const t = recorder();
  const g = new GatewaySource({ host: '192.168.50.2', intervalSec: 2147482, fetchImpl: async () => { throw new Error('x'); }, setTimer: t.set, clearTimer: t.clear, namesEvery: 0 });
  g.onError = () => {};
  await g.poll(); await g.poll(); assert.equal(g.waitMs, 2147482000);
});

test('the gateway reader: a slow read at the ceiling still waits no more than the ceiling', async () => {
  const t = recorder(); let now = 0;
  const g = new GatewaySource({ host: '192.168.50.2', intervalSec: 1e12, now: () => now, setTimer: t.set, clearTimer: t.clear, namesEvery: 0,
    fetchImpl: async () => { now += 20000; return { ok: true, text: async () => page }; } });
  g.onData = () => {};
  g.start(); await settle(); await t.fire(); await t.fire(); g.stop();
  assert.ok(t.delays.length >= 2); inRange(t.delays, 60000);
});

test('the gateway reader: a new address after the clock was set back waits as long as before, not less', async () => {
  const t = recorder(); let now = 1e12;
  const g = new GatewaySource({ host: '192.168.50.2', intervalSec: 60, now: () => now, setTimer: t.set, clearTimer: t.clear, namesEvery: 0,
    fetchImpl: async () => ({ ok: true, text: async () => page }) });
  g.onData = () => {};
  g.start(); await settle(); now -= 864000e3; // ten days back
  g.setHost('192.168.50.3');
  assert.equal(t.delays[t.delays.length - 1], 864060000); g.stop();
});

test('the gateway reader: a new address read keeps to the same bounds', async () => {
  const t = recorder(); let now = 1e12;
  const g = new GatewaySource({ host: '192.168.50.2', intervalSec: Infinity, now: () => now, setTimer: t.set, clearTimer: t.clear, namesEvery: 0,
    fetchImpl: async () => ({ ok: true, text: async () => page }) });
  g.onData = () => {};
  g.start(); await settle(); now -= 1e13; // the clock jumps back: the time left must not run past a day
  g.setHost('192.168.50.3');
  inRange(t.delays, 0); g.stop();
});

test('Pace for the router readers: odd intervals and a failed pass stay between one minute and the ceiling', () => {
  for (const intervalSec of ODD) {
    const t = recorder();
    const p = new Pace({ intervalSec, setTimer: t.set, clearTimer: t.clear });
    p.arm(() => {});
    for (let i = 0; i < 8; i++) { p.bad(); p.arm(() => {}); p.answered(60000); p.arm(() => {}); }
    inRange(t.delays, 60000);
  }
  for (const intervalSec of [2147484, 1e12, Infinity]) {
    const p = new Pace({ intervalSec, setTimer: () => ({}), clearTimer: () => {} });
    assert.equal(p.waitMs, CEILING_MS); p.bad(); assert.equal(p.waitMs, CEILING_MS);
  }
});

test('below the ceiling nothing changes: the one minute floors, 600 seconds, one day, and just under the ceiling', () => {
  const g = (intervalSec) => new GatewaySource({ host: '192.168.50.2', intervalSec, setTimer: () => ({}), clearTimer: () => {} }).waitMs;
  const p = (intervalSec) => new Pace({ intervalSec, setTimer: () => ({}), clearTimer: () => {} }).waitMs;
  assert.deepEqual([3, 15, 16, 60, 61, 600, 86400, 86401, 2147483].map(g), [60000, 60000, 60000, 60000, 61000, 600000, 86400000, 86401000, 2147483000]);
  assert.deepEqual([3, 60, 61, 600, 86400, 86401, 2147483].map(p), [60000, 60000, 61000, 600000, 86400000, 86401000, 2147483000]);
});
