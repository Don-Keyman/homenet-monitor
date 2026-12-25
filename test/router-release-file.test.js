// A router release (netmon router-release) is kept in a small file, so a monitor started again keeps off the router until its end.
// Real reader against the in-process stand-in router. Made-up values only; the clock is the test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RouterWebSource } from '../src/sources/router-http.js';
import { memoryGuard } from '../src/router-guard.js';
import { releaseFile, RELEASE_FILE } from '../src/release-file.js';
import { startFakeRouter, tlsSkip } from './helpers/fake-router.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';
import { createApp } from '../src/app.js';

const START = 1_700_000_000_000; const MIN = 60e3;
const folder = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-release-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
/** A reader on the stand-in router, with the release kept in `home`. Each reader has its own memory, as a monitor started again has. */
const rig = (r, home, clock) => {
  const now = () => clock.t;
  const src = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => '127.0.0.1', now, guard: memoryGuard({ now }), release: releaseFile(home, { now }) });
  src.onError = () => {};
  return src;
};

test('a release of 15 minutes: a new reader after 2 minutes makes no sign-in until the 15 minutes are over', { skip: tlsSkip() }, async (t) => {
  const home = folder(t); const clock = { t: START };
  const r = await startFakeRouter();
  try {
    const first = rig(r, home, clock);
    assert.ok(await first.poll()); assert.equal(r.loginAttempts, 1);
    await first.pause(15 * MIN);
    assert.equal(readFileSync(join(home, RELEASE_FILE), 'utf8').trim(), String(START + 15 * MIN), 'a time and nothing else');
    clock.t += 2 * MIN; // the monitor was ended and started again
    const again = rig(r, home, clock);
    const n = r.requests.length;
    for (let i = 0; i < 3; i++) assert.equal(await again.poll(), null);
    assert.equal(r.requests.length, n, 'nothing sent'); assert.equal(r.loginAttempts, 1);
    clock.t = START + 15 * MIN - 1; assert.equal(await again.poll(), null); assert.equal(r.loginAttempts, 1);
    clock.t = START + 15 * MIN + 1; assert.ok(await again.poll()); assert.equal(r.loginAttempts, 2);
    assert.equal(existsSync(join(home, RELEASE_FILE)), false, 'the file is gone once the release is over');
  } finally { await r.stop(); }
});

test('a release taken back is forgotten by a new reader', { skip: tlsSkip() }, async (t) => {
  const home = folder(t); const clock = { t: START };
  const r = await startFakeRouter();
  try {
    const first = rig(r, home, clock);
    assert.ok(await first.poll()); await first.pause(15 * MIN);
    first.resume();
    assert.equal(existsSync(join(home, RELEASE_FILE)), false);
    clock.t += 2 * MIN;
    assert.ok(await rig(r, home, clock).poll()); assert.equal(r.loginAttempts, 2);
  } finally { await r.stop(); }
});

test('a damaged, finished or impossible file counts as no release', { skip: tlsSkip() }, async (t) => {
  const r = await startFakeRouter();
  try {
    for (const text of ['', 'soon', '{"until":1}', '-5', `${START - MIN}`, String(START + 242 * MIN), String(START + 1e6 * MIN), '1e12', '12']) {
      const home = folder(t); const clock = { t: START };
      writeFileSync(join(home, RELEASE_FILE), text);
      const before = r.loginAttempts;
      assert.ok(await rig(r, home, clock).poll(), text); assert.equal(r.loginAttempts, before + 1, text);
    }
  } finally { await r.stop(); }
});

test('with no release file and no folder, the reader goes on as before', { skip: tlsSkip() }, async (t) => {
  const home = join(folder(t), 'not-made-yet'); const clock = { t: START };
  const r = await startFakeRouter();
  try { assert.ok(await rig(r, home, clock).poll()); } finally { await r.stop(); }
});

test('releaseFile alone: save, read, clear; a folder that cannot be written does not throw', (t) => {
  const home = folder(t); let now = START;
  const f = releaseFile(home, { now: () => now });
  assert.equal(f.read(), 0);
  f.save(START + 5 * MIN); assert.equal(f.read(), START + 5 * MIN);
  now = START + 5 * MIN; assert.equal(f.read(), 0, 'over');
  now = START;
  f.save(START + 240 * MIN); assert.equal(f.read(), START + 240 * MIN, 'four hours is the longest there can be');
  f.save(START + 240 * MIN + 1); assert.equal(f.read(), 0, 'one millisecond more is a damaged file');
  f.clear(); f.clear();
  const file = join(home, 'a-file'); writeFileSync(file, 'x');
  assert.doesNotThrow(() => releaseFile(join(file, 'inside')).save(START));
});

test('a monitor started during a release shows the paused words for the router way, not "Signing in"; after a plain start it shows "Signing in"', async () => {
  for (const [pausedUntil, want] of [[START + 15 * MIN, /^Paused until .* so you can sign in to the router$/], [0, /^Signing in to the router$/]]) {
    const web = { onData() {}, onError() {}, start() {}, async stop() {}, pausedUntil };
    const app = createApp({
      config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true } } }), home: '/nonexistent' },
      store: new Store(), sources: { routerWeb: web }, secrets: { read: () => 'made-up-pass-1', has: () => true }, houseAddress: () => true, now: () => START, networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }],
    });
    try {
      await app.start();
      const way = app.snapshot().router.ways.find((w) => w.id === 'web');
      assert.equal(way.state, 'waiting'); assert.match(way.note, want);
    } finally { await app.stop(); }
  }
});
