// The game stream alone must not raise "sending a lot out".
// The PC's own upload is split by the monitor into what went to the internet and what stayed inside the house. The heavy-upload check counts the
// internet part when the monitor can tell. All made-up data: documentation-range addresses only, a clock of the test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const MBPS = 125000;
const MINUTES = 5;
const cfg = (on = true) => ({ ...merge(DEFAULTS, { gateway: { pcPort: 'Port 1', routerPort: 'Port 2', broadband: { enabled: on } }, alerts: { heavyUploadMbps: 20, heavyUploadMinutes: MINUTES } }), home: '/nonexistent' });
const port = (name, mbps, tx, rx) => ({ name, up: true, linkBps: mbps * 1e6, txBytes: tx, rxBytes: rx });

/** A house whose gateway counters grow by the rates (Mbps) given to step(). Port 1 is the PC's, Port 2 the router's; with wifi on, one made-up device is on the gateway's own Wi-Fi. */
function house({ on = true, wifi = false } = {}) {
  const store = new Store();
  const clock = { t: T0 };
  const m = new Monitor({ config: cfg(on), store, now: () => clock.t });
  const c = { s: [1e9, 1e9], a: [1e9, 1e9], w: [1e9, 1e9], rx: 5e11, tx: 1520 };
  const data = () => ({
    ports: [port('Port 1', 2500, c.s[0], c.s[1]), port('Port 2', 5000, c.a[0], c.a[1])],
    wifiClients: wifi ? [{ mac: '02:00:00:00:00:b1', ip: '192.168.50.31', band: '5', rssi: -50, txBytes: c.w[0], rxBytes: c.w[1] }] : [],
    ...(on ? { broadband: { usable: true, rxBytes: c.rx, txBytes: c.tx } } : {}),
  });
  const grow = (sec, r) => {
    c.s[0] += r.pc[0] * MBPS * sec; c.s[1] += r.pc[1] * MBPS * sec; c.a[0] += r.router[0] * MBPS * sec; c.a[1] += r.router[1] * MBPS * sec; c.rx += (r.bbDown || 0) * MBPS * sec;
    if (r.wifi) { c.w[0] += r.wifi[0] * MBPS * sec; c.w[1] += r.wifi[1] * MBPS * sec; }
  };
  const api = {
    m, clock, store,
    first: () => { m.onGateway(data(), clock.t, 60000, 500); return api; },
    // r: { pc: [down, up], router: [down, up], wifi: [down, up], bbDown } in Mbps. The PC's own adapter reports its gateway figure at the same moment.
    // expect is how long the gateway reader says it will wait before its next read.
    step: (sec, r, expect = 60000) => {
      clock.t += sec * 1000; grow(sec, r);
      m.onPc({ nic: null, downBps: r.pc[0] * MBPS, upBps: r.pc[1] * MBPS, host: 'desktop-pc', ts: clock.t });
      m.onGateway(data(), clock.t, expect, 500); m.sample(clock.t);
      return api;
    },
    run: (min, r) => { for (let i = 0; i < min; i++) api.step(60, r); return api; },
    // time passes with no gateway read; only the PC's adapter reports (upMbps) and the monitor samples
    quiet: (sec, upMbps) => { clock.t += sec * 1000; m.onPc({ nic: null, downBps: 0, upBps: upMbps * MBPS, host: 'desktop-pc', ts: clock.t }); m.sample(clock.t); return api; },
    // real timing: the gateway counters grow every 5 s at rate(t) (Mbps, [pcUp, routerDown]); the PC is sampled every 5 s, the monitor every 10 s, the gateway read every 60 s
    live: (sec, rate) => {
      for (let i = 0; i < sec / 5; i++) {
        clock.t += 5000;
        const [up, down] = rate((clock.t - T0) / 1000);
        grow(5, { pc: [0, up], router: [down, 0], bbDown: 0 });
        m.onPc({ nic: null, downBps: 0, upBps: up * MBPS, host: 'desktop-pc', ts: clock.t });
        if ((clock.t - T0) % 60000 === 0) m.onGateway(data(), clock.t, 60000, 500);
        if ((clock.t - T0) % 10000 === 0) m.sample(clock.t);
      }
      return api;
    },
    card: () => m.snapshot(clock.t).alerts.find((a) => a.kind === 'heavy-upload' && a.device === 'd-pc'),
    close: () => store.close(),
  };
  return api;
}
const mbps = (text) => Number(/about ([\d.]+) Mbps/.exec(text)[1]);
const STREAM = { pc: [0.5, 80], router: [80, 0], bbDown: 0.5 }; // 80 Mbps from the PC to the router side, a little really from the internet
const STREAM_PLUS = { pc: [0.5, 110], router: [80, 0], bbDown: 0.5 }; // the same, and 30 Mbps really sent to the internet
const REAL30 = { pc: [0.5, 30], router: [0.5, 0], bbDown: 0.5 };

test('a steady stream inside the house for longer than the limit raises no card', (t) => {
  const h = house().first().run(MINUTES + 6, STREAM);
  t.after(() => h.close());
  assert.equal(h.m.snapshot(h.clock.t).internet.inside.from, 'pc');
  assert.equal(h.card(), undefined);
  assert.equal(h.m.heavySince.has('d-pc'), false);
});

test('the same stream plus real upload: the card comes, and its figure is the internet part', (t) => {
  const h = house().first().run(MINUTES + 6, STREAM_PLUS);
  t.after(() => h.close());
  const a = h.card();
  assert.ok(a, 'expected a heavy upload card');
  assert.match(a.detail, /^Steady upload to the internet, about /);
  assert.ok(Math.abs(mbps(a.detail) - 30) < 1, a.detail);
  assert.match(a.detail, /Traffic moving inside the house is not counted\./);
});

test('a stream that starts is counted from the first gateway read on: the clock is cleared there and no card comes, pending or stated', (t) => {
  const h = house().first().step(60, { pc: [0, 0], router: [0, 0], bbDown: 0 });
  t.after(() => h.close());
  h.step(60, STREAM);
  const s1 = h.m.snapshot(h.clock.t);
  assert.equal(s1.internet.inside.pending, true);
  assert.equal(h.m.heavySince.has('d-pc'), false, 'cleared at the gateway read that counted the pending stream');
  h.run(MINUTES + 4, STREAM);
  assert.equal(h.m.snapshot(h.clock.t).internet.inside.known, true);
  assert.equal(h.card(), undefined);
});

test('the internet figure not measured: 80 Mbps up from the PC raises the card as before', (t) => {
  const h = house({ on: false }).first().run(MINUTES + 6, STREAM);
  t.after(() => h.close());
  assert.equal(h.m.snapshot(h.clock.t).internet.measured, false);
  const a = h.card();
  assert.ok(a);
  assert.match(a.detail, /^Steady upload, about 80\.0 Mbps, for \d+ minutes\./);
  assert.doesNotMatch(a.detail, /internet|inside/);
});

test('no inside traffic stated or pending: the whole upload is counted, with the old words', (t) => {
  const h = house().first().run(MINUTES + 6, { pc: [0.5, 40], router: [0.5, 0], bbDown: 0.5 });
  t.after(() => h.close());
  const a = h.card();
  assert.ok(a);
  assert.match(a.detail, /^Steady upload, about 40\.0 Mbps, for \d+ minutes\./);
});

test('another device sending a lot is unchanged, even while the PC streams inside the house', (t) => {
  const h = house().first();
  t.after(() => h.close());
  let bytes = 0;
  h.m.onRouterClients([{ mac: '02:00:00:00:00:a1', hostname: 'nas', online: true, downBytes: 1, upBytes: 0 }], h.clock.t);
  for (let i = 0; i < MINUTES + 6; i++) {
    bytes += 40 * MBPS * 60;
    h.step(60, STREAM);
    h.m.onRouterClients([{ mac: '02:00:00:00:00:a1', hostname: 'nas', online: true, downBytes: 1, upBytes: bytes }], h.clock.t);
    h.m.sample(h.clock.t);
  }
  const cards = h.m.snapshot(h.clock.t).alerts.filter((a) => a.kind === 'heavy-upload');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].device === 'd-pc', false);
  assert.match(cards[0].detail, /^Steady upload, about /);
  assert.doesNotMatch(cards[0].detail, /internet|inside the house/);
});

test('the inside traffic stops and the internet upload carries on: the clock counts from when the internet part went over', (t) => {
  const h = house().first().run(MINUTES + 6, STREAM);
  t.after(() => h.close());
  assert.equal(h.card(), undefined);
  h.run(2, STREAM); // keep the stream going a little longer
  const stopped = h.clock.t;
  h.run(2, REAL30); // inside traffic gone, 30 Mbps really going out
  assert.equal(h.card(), undefined, 'two minutes is under the limit');
  assert.ok(h.m.heavySince.get('d-pc') > stopped, 'the clock starts after the stream ended');
  h.run(MINUTES, REAL30);
  const a = h.card();
  assert.ok(a);
  assert.ok(Math.abs(mbps(a.detail) - 30) < 1, a.detail);
});

// ---------- inside traffic that the PC did not send ----------
/** The minute (counting 60 s steps from the first) at which the PC's card first shows, or null by 40 minutes. rates(n) gives the traffic for step n. */
function cardMinute(opts, rates) {
  const h = house(opts).first();
  let n = 0;
  while (!h.card() && n < 40) { h.step(60, rates(n)); n++; }
  const at = h.card() ? n : null;
  h.close();
  return at;
}
const PLAIN = (mbps) => () => ({ pc: [0, mbps], router: [0, 0], bbDown: 0 });

test('case G: The PC really sends 60 to the internet while a Wi-Fi device sends 50 to the router side: the card comes, at the minute a plain 60 Mbps upload would bring it', (t) => {
  const g = { pc: [0, 60], router: [50, 0], wifi: [0, 50], bbDown: 0 };
  const h = house({ wifi: true }).first().run(MINUTES + 6, g);
  t.after(() => h.close());
  const s = h.m.snapshot(h.clock.t);
  assert.equal(s.internet.inside.known, true); assert.equal(s.internet.inside.from, 'pc'); // the split names the PC, though it did not send it
  const a = h.card();
  assert.ok(a, 'expected a heavy upload card');
  assert.ok(Math.abs(mbps(a.detail) - 60) < 1, a.detail); // the Wi-Fi device could have sent all of the inside traffic, so none is taken off
  assert.match(a.detail, /^Steady upload, about /);
  assert.equal(cardMinute({ wifi: true }, () => g), cardMinute({}, PLAIN(60)));
});

test('case H: The PC streams 60 to the router side, a device there copies 50 to it, and it sends 45 to the internet: the card comes, at the minute a plain 45 Mbps upload would bring it', (t) => {
  const hh = { pc: [50, 105], router: [60, 50], bbDown: 0 };
  const h = house().first().run(MINUTES + 6, hh);
  t.after(() => h.close());
  assert.equal(h.m.snapshot(h.clock.t).internet.inside.known, true);
  const a = h.card();
  assert.ok(a, 'expected a heavy upload card');
  assert.ok(Math.abs(mbps(a.detail) - 45) < 1, a.detail);
  assert.equal(cardMinute({}, () => hh), cardMinute({}, PLAIN(45)));
});

test('bursts of copying to the PC while it sends 60 to the internet: the card comes at the minute a plain 60 Mbps upload would bring it, in every pattern', () => {
  const plain = cardMinute({}, PLAIN(60));
  assert.equal(plain, MINUTES + 1);
  for (const [on, off] of [[1, 1], [2, 2], [2, 3]]) { // minutes on and off (60, 120 and 150 second bursts, with the gateway read once a minute)
    const at = cardMinute({}, (n) => ((n % (on + off)) < on ? { pc: [50, 60], router: [0, 50], bbDown: 0 } : { pc: [0, 60], router: [0, 0], bbDown: 0 }));
    assert.equal(at, plain, 'pattern ' + on + '/' + off);
  }
});

test('an old inside figure is not used while the gateway reader is backed off: a real upload after a stopped stream counts within 90 seconds', (t) => {
  const h = house().first().run(3, STREAM);
  t.after(() => h.close());
  h.step(60, STREAM, 330000); // the reader now says it will wait 330 seconds
  assert.equal(h.m.snapshot(h.clock.t).internet.inside.known, true);
  const read = h.clock.t;
  for (let i = 0; i < 12; i++) h.quiet(10, 60); // 120 seconds of a real 60 Mbps upload, no gateway read
  assert.ok(h.m.heavySince.has('d-pc'), 'the real upload is counted');
  assert.ok(h.m.heavySince.get('d-pc') <= read + 100e3, 'the clock started within about 90 seconds of the last read');
});

test('real timing: The PC sampled every 5 s, the monitor every 10 s, the gateway read every 60 s', () => {
  // two shapes of stream going to the router side at the rate the gateway counts: a ramp between 36 and 85 Mbps (a triangle over 40 seconds),
  // and mostly 85 Mbps, dipping to 36 for 5 seconds every 30 seconds
  const shapes = {
    ramp: (sec) => { const p = (sec % 40) / 40; return 36 + 49 * (p < 0.5 ? p * 2 : 2 - p * 2); },
    dips: (sec) => (sec % 30 < 5 ? 36 : 85),
  };
  for (const [name, f] of Object.entries(shapes)) {
    const h = house().first();
    h.live(60 * (MINUTES + 6), (sec) => [f(sec), f(sec)]);
    assert.equal(h.m.snapshot(h.clock.t).internet.inside.known, true, name);
    assert.equal(h.card(), undefined, name + ': the stream alone raises nothing');
    // 30 Mbps really sent to the internet is added: the card comes the limit's minutes after it began
    const began = h.clock.t;
    const plus = (sec) => [f(sec) + 30, f(sec)];
    h.live(60 * (MINUTES - 1), plus);
    assert.equal(h.card(), undefined, name + ': under the limit');
    h.live(60 * 3, plus);
    const a = h.card();
    assert.ok(a, name + ': expected a heavy upload card');
    assert.ok(a.ts <= began + 90e3 && a.ts >= began - 1, name + ': the clock began when the upload did');
    h.close();
  }
});
