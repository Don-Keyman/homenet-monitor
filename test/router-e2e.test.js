// Task 14: the whole app, started from settings, against the in-process stand-in router. Made-up values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouterWebSource } from '../src/sources/router-http.js';
import { createApp } from '../src/app.js';
import { loadConfig, saveConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { startFakeRouter, tlsSkip, LOOPBACK_NET } from './helpers/fake-router.js';

const START = 1_800_000_000_000;
const until = async (ok, what) => {
  for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((res) => setTimeout(res, 25)); }
  assert.fail('gave up waiting for ' + what);
};
const webWay = (app) => app.snapshot().router.ways.find((w) => w.id === 'web');
// The settings go through the real settings path: written to config.json in a temp data folder, then read back.
const build = (r, pin, home, clock) => {
  saveConfig(home, { pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false }, router: { host: r.host, web: { enabled: true, port: r.port, pin } } });
  return createApp({
    config: loadConfig({ home }),
    store: new Store(),
    secrets: { read: () => 'made-up-pass-1', has: () => true }, // the only place the password comes from
    houseAddress: () => true,
    networks: () => [LOOPBACK_NET],
    now: () => clock.t,
    linkEveryMs: 3600e3,
    // The reader's own timer is a minute at least; the test shortens only the wait, and moves the clock itself for the guard's gap.
    webReader: (o) => new RouterWebSource({ ...o, setTimer: (fn) => setTimeout(fn, 40) }),
  });
};

test('whole app against the stand-in router: trusted certificate to snapshot to sign-out', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const home = mkdtempSync(join(tmpdir(), 'e2e-')); const clock = { t: START };
  const app = build(r, r.fingerprint256.replace(/:/g, ''), home, clock);
  try {
    await app.start(); await until(() => webWay(app).state === 'ok', 'the web way to be ok');
    assert.ok(existsSync(join(home, 'config.json')), 'the settings file was written');
    // What this search does not do. It reads each file as plain text, so a password written as UTF-16 or base64 would not be seen.
    // And it looks once, here, after the first good read: a file written later in the run is not looked at.
    const names = readdirSync(home); assert.ok(names.length > 1, 'the sign-in guard has written its own file too');
    for (const f of names) assert.equal(readFileSync(join(home, f)).toString('latin1').includes('made-up-pass'), false, f);
    assert.equal(app.snapshot().devices.filter((d) => d.floor === 'up').length, 3);
    await app.pauseRouter(15); await until(() => r.signOuts === 1, 'the sign-out');
    await app.pauseRouter(0); await r.swapCertificate(); clock.t += 61e3;
    await until(() => webWay(app).state === 'error', 'the certificate error');
    assert.match(webWay(app).note, /security certificate/);
  } finally { await app.stop(); await r.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('the same app with no trusted certificate sends nothing and asks for the owner', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const home = mkdtempSync(join(tmpdir(), 'e2e-')); const clock = { t: START };
  const app = build(r, null, home, clock);
  try {
    await app.start(); await until(() => webWay(app).state !== 'waiting', 'the web way to settle');
    assert.equal(r.connections, 0); assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0);
    assert.equal(webWay(app).state, 'needs-owner');
    // A later retry must send nothing either: move the clock past a minute, let the reader's timer run a few times, and count again.
    clock.t += 61e3; await new Promise((res) => setTimeout(res, 300)); clock.t += 61e3; await new Promise((res) => setTimeout(res, 300));
    assert.equal(r.connections, 0); assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0);
    // After a failed pass the reader's wait grows to five minutes at most. Move the clock on past six minutes in all, so a try that came back after five would show, and count once more.
    clock.t += 5 * 60e3; await new Promise((res) => setTimeout(res, 300));
    assert.ok(clock.t - START > 6 * 60e3);
    assert.equal(r.connections, 0); assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0);
    assert.equal(webWay(app).state, 'needs-owner');
  } finally { await app.stop(); await r.stop(); rmSync(home, { recursive: true, force: true }); }
});
