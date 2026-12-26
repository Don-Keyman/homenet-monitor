// Task 5: a certificate the owner trusts himself. Real reader and real commands against the in-process stand-in router.
// Made-up values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import { RouterWebSource } from '../src/sources/router-http.js';
import { memoryGuard } from '../src/router-guard.js';
import { trustCertificate, trustRouter } from '../src/router-trust.js';
import { DEFAULTS, merge, NO_ROUTER_SIDE } from '../src/config.js';
import { startFakeRouter, tlsSkip, LOOPBACK_NET } from './helpers/fake-router.js';

const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const trust = (r, ask, save, extra = {}) => trustCertificate({ host: r.host, port: r.port, localAddress: '127.0.0.1', show() {}, ask, save, houseAddress: () => true, ...extra });
const reader = (r, pin) => new RouterWebSource({ host: r.host, port: r.port, pin, getPassword: () => 'made-up-pass-1', guard: memoryGuard(), from: () => '127.0.0.1' });

test('with no trusted certificate, nothing at all is sent', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const src = reader(r, null); const errs = []; src.onError = (e) => errs.push(e);
    await src.poll(); await src.poll();
    assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0); assert.equal(src.stopped, 'untrusted');
    assert.equal(errs.length, 1); assert.equal(errs[0].kind, 'untrusted'); assert.match(errs[0].message, /router-pin --trust/);
  } finally { await r.stop(); }
});

test('trusting needs the typed match, and a wrong match saves nothing', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    let saved = null; const full = r.fingerprint256.replace(/:/g, ''); const no = { saved: false, why: 'no-match' };
    const flip = (s) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
    const typed = async (v) => { const { typed: count, ...said } = await trust(r, async () => v, (p) => { saved = p; }); if (count !== undefined) assert.equal(count, v.length); return said; }; // a wrong answer is told by its length only
    for (const v of ['', '00000000', full.slice(-8), full.slice(-32), full.slice(-31), full.slice(-33), full.slice(1), full.slice(0, 63), flip(full), full + 'A', full + full]) assert.deepEqual(await typed(v), no);
    assert.equal(saved, null); // 8, 32, anything short of 64, one wrong, and too long: nothing saved
    assert.equal((await typed(full)).saved, true); assert.equal(saved, full); assert.equal(r.requests.length, 0);
    saved = null; assert.equal((await typed(r.fingerprint256)).saved, true); assert.equal(saved, full); // with colons
    saved = null; assert.equal((await typed(r.fingerprint256.toLowerCase())).saved, true); assert.equal(saved, full); // lower case
    saved = null; assert.equal((await typed(full.replace(/(.{4})/g, '$1 ').trim())).saved, true); assert.equal(saved, full); // groups with spaces
  } finally { await r.stop(); }
});

test('the answer is asked for before the fingerprint is shown, and show is told whether it matched', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const order = []; const full = r.fingerprint256.replace(/:/g, '');
    await trust(r, async () => { order.push('ask'); return full; }, () => order.push('save'), { before: () => order.push('before'), show: (fp, m) => order.push(`show:${fp === r.fingerprint256}:${m}`) });
    assert.deepEqual(order, ['before', 'ask', 'show:true:true', 'save']);
    const order2 = [];
    await trust(r, async () => { order2.push('ask'); return 'nope'; }, () => order2.push('save'), { show: (fp, m) => order2.push(`show:${m}`) });
    assert.deepEqual(order2, ['ask', 'show:false']);
  } finally { await r.stop(); }
});

test('after the certificate changes, nothing is sent', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const src = reader(r, r.fingerprint256); src.onError = () => {};
    assert.ok(await src.poll()); const n = r.requests.length; assert.ok(n > 0);
    await r.swapCertificate(); await src.poll();
    assert.equal(r.requests.length, n); assert.equal(src.stopped, 'certificate');
    await src.poll(); assert.equal(r.requests.length, n); // and it stays stopped
  } finally { await r.stop(); }
});

test('trust is refused for an address that is not a house address', async () => {
  const real = tls.connect; let calls = 0; tls.connect = (...a) => { calls++; return real(...a); };
  try {
    let saved = false;
    assert.deepEqual(await trustCertificate({ host: '203.0.113.9', port: 8443, localAddress: '192.168.50.20', show() {}, ask: async () => '00000000', save: () => { saved = true; } }), { saved: false, why: 'not-house' });
    assert.equal(calls, 0); assert.equal(saved, false);
    await assert.rejects(trustCertificate({ host: '192.168.50.1', port: 8443, show() {}, ask: async () => '', save() {} }), /connect from is missing/);
    assert.equal(calls, 0);
  } finally { tls.connect = real; }
});

test('the trust command stops with words, and opens nothing, when the settings or the link say no', { skip: tlsSkip() }, async () => {
  const real = tls.connect; let calls = 0; tls.connect = (...a) => { calls++; return real(...a); };
  const r = await startFakeRouter();
  try {
    const out = []; let asked = 0; let saved = 0;
    const res = await trustRouter({ config: cfg({ router: { host: '192.168.50.1' } }), print: (l) => out.push(l), ask: async () => { asked++; return ''; }, save: () => { saved++; },
      networks: () => [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }] });
    assert.deepEqual(res, { saved: false, why: 'stopped' }); assert.ok(out.includes(NO_ROUTER_SIDE));
    assert.equal(asked, 0); assert.equal(saved, 0); assert.equal(calls, 0);

    const out2 = []; let pin = null;
    const config = cfg({ router: { host: r.host, web: { port: r.port } } });
    const ok = await trustRouter({ config, print: (l) => out2.push(l), ask: async () => { out2.push('<ASKED>'); return r.fingerprint256.replace(/:/g, '').slice(0); }, save: (p) => { pin = p; }, networks: () => [LOOPBACK_NET], houseAddress: () => true });
    assert.equal(ok.saved, true); assert.equal(pin, r.fingerprint256.replace(/:/g, ''));
    const text = out2.join('\n'); assert.ok(text.includes(r.fingerprint256)); assert.ok(text.includes(`https://${r.host}:${r.port}`)); assert.match(text, /No page of the router does/); assert.match(text, /the line named "Certificate",\s+not the one named "Public Key"/); assert.match(text, /whole fingerprint/); assert.match(text, /matches it/);
    // the words come before the ask, and the fingerprint only after it
    assert.ok(out2.findIndex((l) => /whole fingerprint/.test(l)) < out2.indexOf('<ASKED>'));
    assert.ok(out2.slice(0, out2.indexOf('<ASKED>')).every((l) => !l.includes(r.fingerprint256.slice(0, 11))));
    assert.ok(out2.findIndex((l) => l.includes(r.fingerprint256)) > out2.indexOf('<ASKED>'));
    // no part of the fingerprint is printed after a mismatch, a wrong length or an empty answer
    const stripped = r.fingerprint256.replace(/:/g, '');
    for (const typedText of ['1234', stripped.slice(-32), stripped.slice(0, 63), stripped.slice(0, 63) + (stripped[63] === 'A' ? 'B' : 'A'), '']) {
      const out3 = []; let pin3 = null;
      const bad = await trustRouter({ config, print: (l) => out3.push(l), ask: async () => typedText, save: (p) => { pin3 = p; }, networks: () => [LOOPBACK_NET], houseAddress: () => true });
      assert.deepEqual(bad, { saved: false, why: 'no-match', typed: typedText.length }); assert.equal(pin3, null);
      const t3 = out3.join('\n');
      for (let i = 0; i + 8 <= 64; i++) assert.equal(t3.includes(stripped.slice(i, i + 8)), false);
      for (let i = 0; i + 8 <= r.fingerprint256.length; i++) assert.equal(t3.includes(r.fingerprint256.slice(i, i + 8)), false);
      assert.match(t3, /nothing was saved/);
      if (typedText.length !== 64) assert.ok(t3.includes(`That was ${typedText.length} characters, and the fingerprint has 64`));
      else { assert.match(t3, /did not match what the router showed/); assert.match(t3, /the line named "Public Key"/); assert.match(t3, /a different device may be answering as the router/); }
      assert.doesNotMatch(t3, /matches it/);
    }
    assert.equal(r.requests.length, 0);
    // a router whose secure page is shut: plain words, where to look, and the question is never asked
    await r.stop(); const out4 = [];
    const shut = await trustRouter({ config, print: (l) => out4.push(l), ask: async () => assert.fail('nothing to compare'), save: () => assert.fail('nothing to save'), networks: () => [LOOPBACK_NET], houseAddress: () => true });
    assert.deepEqual(shut, { saved: false, why: 'no-answer' }); assert.match(out4.join('\n'), /did not answer at that address, so nothing was saved[\s\S]*check the address and the port[\s\S]*secure page may be switched off/);
  } finally { tls.connect = real; await r.stop(); }
});

// ---- Task 6: reader hardening ----
import { openGuard } from '../src/router-guard.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { readAppGet } from '../src/sources/router-http.js';
import { Monitor } from '../src/monitor.js';
import { Store } from '../src/store.js';

const START = 1_800_000_000_000;
const rig = (r, over = {}) => {
  const clock = { t: START };
  const now = () => clock.t;
  const src = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => '127.0.0.1', now, guard: memoryGuard({ now }), ...over });
  const errs = []; src.onError = (e) => errs.push(e);
  return { src, clock, errs, now };
};
const home = () => mkdtempSync(join(tmpdir(), 'reader-'));

test('two wrong sign-ins stop the reader for good, and a new reader built afterwards sends nothing', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const dir = home();
  try {
    const clock = { t: START }; const now = () => clock.t;
    const { src, errs } = rig(r, { getPassword: () => 'made-up-wrong', guard: openGuard(dir, { now }), now });
    for (let i = 0; i < 5; i++) { await src.poll(); clock.t += 120e3; }
    assert.equal(r.loginAttempts, 2); assert.equal(src.stopped, 'refused');
    assert.equal(errs[0].kind, 'refused');
    const again = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => '127.0.0.1', now, guard: openGuard(dir, { now }) });
    again.onError = () => {};
    await again.poll(); await again.poll();
    assert.equal(r.loginAttempts, 2); assert.equal(again.stopped, 'refused');
  } finally { await r.stop(); }
});

test('an unknown answer code stops after one try', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock, errs } = rig(r); r.set({ code: '42' });
    for (let i = 0; i < 3; i++) { await src.poll(); clock.t += 120e3; }
    assert.equal(r.loginAttempts, 1); assert.equal(src.stopped, 'refused'); assert.equal(errs[0].kind, 'refused');
  } finally { await r.stop(); }
});

test('a lock-out answer stops the reader on the first try', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter({ lockAfter: 0 });
  try {
    const { src, clock, errs } = rig(r);
    for (let i = 0; i < 3; i++) { await src.poll(); clock.t += 120e3; }
    assert.equal(r.loginAttempts, 1); assert.equal(src.stopped, 'locked'); assert.equal(errs[0].kind, 'locked');
    assert.match(errs[0].message, /^The router has locked its sign-in page after wrong tries\. The monitor has stopped trying\. Sign in to the router yourself once it lets you, then save the login again\.$/);
  } finally { await r.stop(); }
});

test('the guard is asked last: when it says no, nothing is sent', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock } = rig(r); src.onError = () => {};
    src.guard.refused({ known: false });
    for (let i = 0; i < 2; i++) { await src.poll(); clock.t += 120e3; }
    assert.equal(r.requests.length, 0); assert.equal(src.stopped, 'refused');
    const { src: b, clock: c2, errs } = rig(r);
    b.guard.claim(); await b.poll(); // a try was just claimed: too soon, so nothing is sent and nothing is an error
    assert.equal(r.requests.length, 0); assert.equal(errs.length, 0); assert.equal(b.stopped, null);
    c2.t += 61e3; assert.ok(await b.poll()); assert.equal(r.loginAttempts, 1);
  } finally { await r.stop(); }
});

test('a taken seat is waited out, not counted as a wrong sign-in', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock, errs } = rig(r); r.set({ seat: 'taken' });
    for (let i = 0; i < 3; i++) { await src.poll(); clock.t += 60e3; }
    assert.equal(r.loginAttempts, 1); assert.equal(src.stopped, null); assert.equal(errs.at(-1).kind, 'seat');
    assert.equal(errs.at(-1).message, "Someone is signed in to the router's admin page, so the monitor is waiting its turn.");
    assert.equal(src.guard.state().refused, 0);
    r.set({ seat: 'free' }); clock.t += 5 * 60e3; assert.ok(await src.poll()); assert.equal(r.loginAttempts, 2);
  } finally { await r.stop(); }
});

test('a router that keeps signing the reader out gets a few tries, then a long wait', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock, errs } = rig(r); r.set({ data: 'html' });
    for (let i = 0; i < 10; i++) { await src.poll(); clock.t += 120e3; }
    assert.ok(r.loginAttempts <= 4); assert.equal(errs.at(-1).kind, 'empty'); assert.ok(r.signOuts >= 1);
    assert.equal(errs.at(-1).message, 'The router keeps signing the monitor out, so it is waiting before it tries again.');
    assert.equal(src.guard.state().refused, 0); assert.equal(src.stopped, null);
  } finally { await r.stop(); }
});

test('an oversized or garbage answer ends that read and keeps the session', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock, errs } = rig(r);
    r.set({ data: 'huge' }); assert.equal(await src.poll(), null); assert.equal(errs.at(-1).kind, 'answer');
    r.set({ data: 'garbage' }); assert.equal(await src.poll(), null); assert.equal(errs.at(-1).kind, 'answer');
    r.set({ data: 'ok' }); assert.ok(await src.poll());
    assert.equal(r.loginAttempts, 1); assert.equal(src.guard.state().refused, 0);
  } finally { await r.stop(); }
});

test('a read slower than ten seconds ends that read and keeps the session', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, errs } = rig(r, { requestImpl: async (o) => { if (o.path === '/appGet.cgi') throw Object.assign(new Error('The router did not answer in time'), { kind: 'slow' }); return (await import('../src/sources/router-http.js')).request(o); } });
    assert.equal(await src.poll(), null); assert.equal(errs.at(-1).kind, 'slow'); assert.ok(src.token); assert.equal(r.loginAttempts, 1);
  } finally { await r.stop(); }
});

test('one answer cannot add more than 500 devices', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src } = rig(r); r.set({ data: 'many' });
    const out = await src.poll();
    assert.equal(out.clients.length, 500); assert.equal(out.truncated, true);
    const small = readAppGet({ get_clientlist: { aa: { mac: '02:00:00:00:00:09' } } }); assert.equal(small.truncated, undefined);
  } finally { await r.stop(); }
});

test('stopping signs out, even in the middle of a read', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src } = rig(r); assert.ok(await src.poll());
    r.set({ delayMs: 300 });
    const p = src.poll(); await src.stop(); await p;
    assert.equal(r.signOuts, 1);
  } finally { await r.stop(); }
});

test('a sign-in cut off by a dropping link is not a refused sign-in', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock, errs } = rig(r);
    r.cutNext(); assert.equal(await src.poll(), null);
    assert.equal(errs.at(-1).kind, 'link'); assert.equal(src.guard.state().refused, 0); assert.equal(src.stopped, null);
    clock.t += 61e3; assert.ok(await src.poll()); assert.equal(r.loginAttempts, 2);
    src.token = null; clock.t += 61e3;
    await r.down(); assert.equal(await src.poll(), null);
    assert.equal(errs.at(-1).kind, 'link'); assert.equal(src.guard.state().refused, 0); assert.equal(src.stopped, null);
    await r.up(); clock.t += 61e3; assert.ok(await src.poll()); assert.equal(src.guard.state().refused, 0);
  } finally { await r.stop(); }
});

test('a missing from-address is a link problem, sends nothing and costs no try', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    let here = null; const { src, clock, errs } = rig(r, { from: () => here });
    assert.equal(await src.poll(), null); assert.equal(errs.at(-1).kind, 'link'); assert.equal(r.requests.length, 0);
    assert.equal(src.guard.state().lastTryAt, null);
    here = '127.0.0.1'; assert.ok(await src.poll());
  } finally { await r.stop(); }
});

test('netmon router-login clears the guard in the folder the reader keeps its guard in', () => {
  const dir = home();
  const g = openGuard(dir); g.refused({ known: false });
  assert.equal(openGuard(dir).state().stopped, 'refused');
  const config = loadConfig({ home: dir });
  assert.equal(config.home, dir);
  assert.equal(loadConfig({ home: undefined, overrides: {} }).home, loadConfig().home);
  const saved = process.env.NETMON_HOME; process.env.NETMON_HOME = dir;
  try { assert.equal(loadConfig().home, dir); openGuard(loadConfig().home).clear(); } finally { if (saved === undefined) delete process.env.NETMON_HOME; else process.env.NETMON_HOME = saved; }
  assert.equal(openGuard(dir).state().stopped, null);
});

test('the monitor keeps at most 2,000 known devices, dropping the oldest unseen first; the store forgets devices unseen for 30 days', () => {
  const clock = { t: START };
  const m = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store: new Store(), now: () => clock.t });
  const mac = (i) => `02:00:${[24, 16, 8, 0].map((s) => ((i >> s) & 255).toString(16).padStart(2, '0')).join(':')}`;
  for (let i = 1; i <= 2000; i++) { clock.t += 1000; m.onRouterClients([{ mac: mac(i), online: true }], clock.t, 'web'); }
  assert.equal(m.devices.size, 2000);
  clock.t += 1000; m.onRouterClients([{ mac: mac(5000), online: true }], clock.t, 'web');
  assert.equal(m.devices.size, 2000); assert.ok(m.devices.has(mac(5000))); assert.ok(!m.devices.has(mac(1))); assert.ok(m.devices.has(mac(2)));
  const s = new Store();
  s.putDevice({ mac: mac(1), firstSeen: START - 40 * 86400e3, lastSeen: START - 40 * 86400e3 });
  s.putDevice({ mac: mac(2), firstSeen: START - 40 * 86400e3, lastSeen: START - 1 * 86400e3 });
  s.prune(30, START);
  assert.deepEqual(s.devices().map((d) => d.mac), [mac(2)]);
});


// ---- Task 6, review follow-ups ----
import { createApp } from '../src/app.js';

test('stop() covers a pass that has only just started, and no request follows the one in flight', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    r.set({ delayMs: 200 });
    const { src } = rig(r);
    const p = src.poll(); src.poll(); src.poll(); // later calls while a pass is busy must not hide it from stop()
    await src.stop(); await p;
    assert.deepEqual(r.requests.map((q) => q.path), ['/login.cgi', '/Logout.asp']); // the read never went out
    assert.equal(r.signOuts, 1); assert.equal(src.token, null);
  } finally { await r.stop(); }
});

test('a sign-in answer that says nothing is a link problem, and three in a row start a long wait', async () => {
  for (const answer of [{ status: 503, body: '<html>restarting</html>' }, { status: 200, body: '' }, { status: 200, body: '  ' }]) {
    let calls = 0; const clock = { t: START }; const now = () => clock.t;
    const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', from: () => '192.168.50.20', now, guard: memoryGuard({ now }),
      requestImpl: async () => { calls++; return answer; } });
    const errs = []; src.onError = (e) => errs.push(e);
    for (let i = 0; i < 10; i++) { await src.poll(); clock.t += 120e3; }
    assert.ok(calls <= 4, `${calls} sign-ins`); assert.ok(calls >= 3);
    assert.ok(errs.every((e) => e.kind === 'link')); assert.equal(src.guard.state().refused, 0); assert.equal(src.stopped, null);
  }
  // a whole 200 answer that parses and is not recognised is still a refusal
  const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', from: () => '192.168.50.20', requestImpl: async () => ({ status: 200, body: '{"made_up":"x"}' }) });
  const errs = []; src.onError = (e) => errs.push(e); await src.poll();
  assert.equal(errs[0].kind, 'refused'); assert.equal(src.stopped, 'refused');
});

test('devices unseen for 30 days are pruned against the last time the app saw anything, not against now', () => {
  const s = new Store(); const day = 86400e3;
  s.putDevice({ mac: '02:00:00:00:00:01', firstSeen: START - 90 * day, lastSeen: START });
  s.putDevice({ mac: '02:00:00:00:00:02', firstSeen: START - 90 * day, lastSeen: START - 10 * day });
  s.putDevice({ mac: '02:00:00:00:00:03', firstSeen: START - 90 * day, lastSeen: START - 40 * day });
  s.prune(30, START + 35 * day); // five weeks off: the two seen within 30 days of the last sighting stay
  assert.deepEqual(s.devices().map((d) => d.mac).sort(), ['02:00:00:00:00:01', '02:00:00:00:00:02']);
});

const macOf = (i) => `02:00:${[24, 16, 8, 0].map((sh) => ((i >> sh) & 255).toString(16).padStart(2, '0')).join(':')}`;
const testConfig = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });

test('the device limit holds when the monitor loads, and what a dropped device left in the side maps goes with it', () => {
  const s = new Store();
  for (let i = 1; i <= 2100; i++) s.putDevice({ mac: macOf(i), firstSeen: START, lastSeen: START + i * 1000 });
  s.setName('m-' + macOf(1).replace(/:/g, ''), 'Made Up Name'); // the oldest, but named
  const clock = { t: START + 1e7 };
  const m = new Monitor({ config: testConfig(), store: s, now: () => clock.t });
  assert.equal(m.devices.size, 2000); assert.ok(m.devices.has(macOf(1))); assert.ok(!m.devices.has(macOf(2))); assert.ok(m.devices.has(macOf(2100)));

  const victim = macOf(2); m.devices.set(victim, { mac: victim, id: 'm-' + victim.replace(/:/g, ''), firstSeen: START, lastSeen: START, down: 0, up: 0, spark: [], via: null });
  const id = m.devices.get(victim).id;
  m.usage.set(id, { down: 1, up: 1 }); m.heavySince.set(id, 1); m.devMin.set(id, { slot: 0, n: 0, down: 0, up: 0 });
  m.rates64.update(`as:${victim}:d`, 1, 1); m.rates64.update(`as:${victim}:u`, 1, 1);
  m.onRouterClients([{ mac: macOf(9000), online: true }], clock.t, 'web');
  assert.equal(m.devices.size, 2000); assert.ok(!m.devices.has(victim)); assert.ok(m.devices.has(macOf(1)));
  assert.equal(m.usage.has(id), false); assert.equal(m.heavySince.has(id), false); assert.equal(m.devMin.has(id), false);
  assert.equal(m.rates64.prev.has(`as:${victim}:d`), false); assert.equal(m.rates64.prev.has(`as:${victim}:u`), false);
});

function stubWeb(onStop) {
  const w = { started: 0, onData() {}, onError() {}, start() { w.started++; w.go?.(); }, async stop() { await onStop?.(); } };
  return w;
}
const appWith = (web, extra = {}) => createApp({
  config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true } } }), home: '/nonexistent' },
  store: extra.store || new Store(), sources: { routerWeb: web }, secrets: { read: () => 'made-up-pass-1', has: () => true }, houseAddress: () => true, now: extra.now,
});
const waysOf = (app) => Object.fromEntries(app.snapshot().router.ways.map((w) => [w.id, w]));

test('stopping the app waits for the readers before the database is closed', async () => {
  const order = []; const store = new Store(); const close = store.close.bind(store); store.close = () => { order.push('closed'); close(); };
  const web = stubWeb(async () => { await new Promise((r) => setTimeout(r, 50)); order.push('reader stopped'); });
  const app = appWith(web, { store });
  await app.start(); await app.stop();
  assert.deepEqual(order, ['reader stopped', 'closed']);
});

test('the way shows needs-owner for a missing login, error for other trouble, and says when the list was cut', async () => {
  const web = stubWeb(); const app = appWith(web);
  await app.start();
  try {
    web.onError(Object.assign(new Error('No router login has been saved on the PC yet.'), { kind: 'login' })); assert.equal(waysOf(app).web.state, 'needs-owner');
    web.onError(new Error('made-up failure inside the app')); assert.equal(waysOf(app).web.state, 'error');
    web.onError(Object.assign(new Error('x'), { kind: 'link' })); assert.equal(waysOf(app).web.state, 'waiting');
    web.onData({ clients: [{ mac: macOf(1), online: true }], info: {}, truncated: true });
    assert.equal(waysOf(app).web.state, 'ok'); assert.match(waysOf(app).web.note, /only the first 1 are shown/);
  } finally { await app.stop(); }
});

test('a missing saved login reaches the reader as kind login and a thrown onData shows as an error, not as waiting', async () => {
  const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => null, from: () => '192.168.50.20', requestImpl: async () => { throw new Error('should not be called'); } });
  const errs = []; src.onError = (e) => errs.push(e); await src.poll(); assert.equal(errs[0].kind, 'login');
  const ok = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', from: () => '192.168.50.20', requestImpl: async (o) => (o.path === '/login.cgi' ? { status: 200, body: '{"asus_token":"made-up-token"}' } : { status: 200, body: '{"get_clientlist":{}}' }) });
  const e2 = []; ok.onError = (e) => e2.push(e); ok.onData = () => { throw new Error('made-up failure in onData'); };
  await ok.poll(); assert.equal(e2[0].kind, undefined); assert.match(e2[0].message, /onData/);
});


// ---- Task 7: freeing the router's admin seat ----
test('pausing signs the reader out and holds it off; resuming or time passing brings it back', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock } = rig(r);
    assert.ok(await src.poll()); assert.equal(r.loginAttempts, 1);
    await src.pause(15 * 60e3); assert.equal(r.signOuts, 1);
    const n = r.requests.length; assert.equal(await src.poll(), null); assert.equal(r.requests.length, n);
    clock.t += 15 * 60e3 + 1; assert.ok(await src.poll()); assert.equal(r.loginAttempts, 2);
    await src.pause(15 * 60e3); assert.equal(r.signOuts, 2);
    src.resume(); clock.t += 60e3; assert.ok(await src.poll()); assert.equal(r.loginAttempts, 3); // resumed early: the next sign-in is allowed again
  } finally { await r.stop(); }
});

test('a pause does not slow or speed the reader: a held pass is neither good nor bad for the pace', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src } = rig(r);
    assert.ok(await src.poll()); await src.pause(15 * 60e3);
    for (let i = 0; i < 5; i++) await src.poll();
    assert.equal(src.waitMs, 60000);
  } finally { await r.stop(); }
});

test('pause and resume in a tight loop cannot cause more than one sign-in a minute', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const { src, clock } = rig(r);
    for (let i = 0; i < 20; i++) { await src.pause(0); src.resume(); await src.poll(); }
    assert.equal(r.loginAttempts, 1);
    for (let i = 0; i < 20; i++) { await src.pause(15 * 60e3); src.resume(); await src.poll(); }
    assert.equal(r.loginAttempts, 1); // still inside the same minute
    clock.t += 61e3; await src.poll(); assert.equal(r.loginAttempts, 2);
  } finally { await r.stop(); }
});

test('a pause asked while a read is under way still ends signed out', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); r.set({ delayMs: 200 });
  try {
    const { src } = rig(r);
    const reading = src.poll(); await src.pause(15 * 60e3); await reading;
    assert.equal(src.token, null); assert.equal(r.signOuts, 1);
    const n = r.requests.length; await src.poll(); assert.equal(r.requests.length, n);
  } finally { await r.stop(); }
});

