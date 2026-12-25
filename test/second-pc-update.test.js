// The main PC hands its copy of the program to the second PC. Made-up files and values only; every listener is on 127.0.0.1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { packCode, readCode, installCode, CODE_FILE } from '../src/code-bundle.js';
import { createIngestServer } from '../src/ingest-server.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';

const KEY = 'made-up-key-0123456789abcdefghijklmnop';
const LOOP = '127.0.0.1';
const READING = { clients: [{ mac: '02:00:00:00:00:01', ip: '192.168.50.21', name: 'Made-up TV', conn: '5 GHz', rssi: -51, online: true }], info: {}, cpu: null };
const settle = async (ok, ms = 3000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };
const tmp = () => mkdtempSync(join(tmpdir(), 'netmon-code-'));
/** A made-up program folder: one file in each of the three folders, plus things a pack must leave behind. */
const madeUp = (dir, word) => {
  for (const d of ['bin', 'src/sources', 'web']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'bin/netmon.js'), `console.log(${JSON.stringify(word)});\n`);
  writeFileSync(join(dir, 'src/sources/a.js'), `export const a = ${JSON.stringify(word)};\n`);
  writeFileSync(join(dir, 'web/index.html'), `<p>${word}</p>`);
  writeFileSync(join(dir, 'config.json'), '{"not":"packed"}');
  return dir;
};

test('a pack holds the program and nothing else, and a pack with a path outside the three folders is refused', () => {
  const a = madeUp(tmp(), 'one');
  try {
    const files = readCode(packCode(a));
    assert.deepEqual([...files.keys()].sort(), ['bin/netmon.js', 'package.json', 'src/sources/a.js', 'web/index.html']);
    const bad = (files0) => gzipSync(JSON.stringify({ code: 1, files: files0 }));
    const ok = { 'package.json': '', 'bin/netmon.js': '' };
    for (const p of ['../x.js', 'src/../../x.js', '/etc/x', 'C:\\x.js', 'src\\x.js', 'config.json', 'src/.hidden', 'test/x.js']) assert.throws(() => readCode(bad({ ...ok, [p]: '' })), /does not belong/, p);
    assert.throws(() => readCode(bad({ 'package.json': '' })), /missing the program/);
    assert.throws(() => readCode(Buffer.from('not a pack')));
  } finally { rmSync(a, { recursive: true, force: true }); }
});

test('the real program packs, and every one of its files has a name the other side takes', () => {
  const files = readCode(packCode(fileURLToPath(new URL('..', import.meta.url))));
  assert.ok(files.has('src/app.js') && files.has('web/index.html') && files.has('src/sources/pc-probe.ps1'));
  assert.ok(![...files.keys()].some((f) => /^(test|docs|dist)\//.test(f)));
});

test('a new copy is tried first: one that does not run changes nothing, one that runs replaces the old and removes what is gone', () => {
  const from = madeUp(tmp(), 'new'); const to = madeUp(tmp(), 'old');
  try {
    writeFileSync(join(to, 'src/old-only.js'), 'gone in the new copy');
    const files = readCode(packCode(from));
    assert.throws(() => installCode(to, files, { check: () => 'the new copy did not run when it was tried' }), /did not run/);
    assert.match(readFileSync(join(to, 'bin/netmon.js'), 'utf8'), /old/); assert.ok(existsSync(join(to, 'src/old-only.js'))); assert.ok(!existsSync(join(to, '.code-next')));
    // The real check starts the new copy's own netmon.js with "help".
    const broken = new Map(files); broken.set('bin/netmon.js', Buffer.from('this is not a program('));
    assert.throws(() => installCode(to, broken), /did not run/);
    assert.equal(installCode(to, files), 4);
    assert.match(readFileSync(join(to, 'bin/netmon.js'), 'utf8'), /new/); assert.match(readFileSync(join(to, 'src/sources/a.js'), 'utf8'), /new/);
    assert.ok(!existsSync(join(to, 'src/old-only.js'))); assert.ok(existsSync(join(to, 'config.json'))); assert.ok(!existsSync(join(to, '.code-next')));
  } finally { rmSync(from, { recursive: true, force: true }); rmSync(to, { recursive: true, force: true }); }
});

/** A main PC behind the real feed listener, and a second PC whose admin-page reader is a stand-in. */
async function twoPcs({ takeCode, kept = true, secondKey = KEY }) {
  const home = tmp(); const root = madeUp(tmp(), 'old');
  const main = createApp({ config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false } }), home }, store: new Store(), secrets: { read: (n) => (n === 'router-push-key' ? KEY : null), has: () => true } });
  let saved = 0;
  const feed = createIngestServer(main, { getKey: () => KEY, from: LOOP, port: 0, bind: LOOP, state: { read: () => saved, write: (t) => { saved = t; } }, houseAddress: () => true, senderAddress: (a) => a === LOOP });
  const port = await feed.listen();
  const web = { start() {}, stop() {}, waitMs: 60000, lastFrom: null };
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) }, relayTo: `http://${LOOP}:${port}`, takeCode } }), home: '/nonexistent' };
  const second = createApp({ config: cfg, store: new Store(), relayAddress: (a) => a === LOOP, codeRoot: root, sources: { routerWeb: web },
    networks: () => [{ name: 'Ethernet', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: (n) => (n === 'router-push-key' ? secondKey : 'made-up-pass'), has: () => true } });
  let restarts = 0; if (kept) second.restart = () => { restarts++; };
  await main.start(); await second.start();
  const note = () => String((second.snapshot().router.ways.find((x) => x.id === 'web') || {}).note || '');
  let sent = 0; // the feed takes one post a second at most, so a second send waits a little over a second
  const send = async () => { if (sent++) await new Promise((r) => setTimeout(r, 1100)); const before = feed.lastAccepted; web.onData(READING); await settle(() => feed.lastAccepted !== before && /Passed on|Not passed on|not put in/.test(note())); await new Promise((r) => setTimeout(r, 50)); };
  const close = async () => { await second.stop(); await main.stop(); await feed.close().catch(() => {}); rmSync(home, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); };
  return { home, root, send, note, close, restarts: () => restarts };
}
const newCopy = (home) => { const from = madeUp(tmp(), 'new'); writeFileSync(join(home, CODE_FILE), packCode(from)); rmSync(from, { recursive: true, force: true }); };
const runs = (root) => readFileSync(join(root, 'bin/netmon.js'), 'utf8').includes('new') ? 'new' : 'old';

test('the second PC is handed the new copy once, in the answer to its own post, puts it in and asks to be started again', async () => {
  const t = await twoPcs({ takeCode: true });
  try {
    await t.send(); assert.equal(runs(t.root), 'old'); assert.equal(t.restarts(), 0); // nothing waiting: an ordinary reading
    newCopy(t.home);
    await t.send(); await settle(() => t.restarts() === 1);
    assert.equal(runs(t.root), 'new'); assert.equal(t.restarts(), 1);
    assert.ok(!existsSync(join(t.home, CODE_FILE)) && existsSync(join(t.home, `${CODE_FILE}.sent`))); // handed over once
    await t.send(); assert.equal(t.restarts(), 1);
  } finally { await t.close(); }
});

test('a second PC that has not said yes in its settings, or cannot be started again, is sent nothing and the copy keeps waiting', async () => {
  for (const o of [{ takeCode: false }, { takeCode: true, kept: false }]) {
    const t = await twoPcs(o);
    try {
      newCopy(t.home); await t.send();
      assert.equal(runs(t.root), 'old'); assert.equal(t.restarts(), 0); assert.ok(existsSync(join(t.home, CODE_FILE)), JSON.stringify(o));
    } finally { await t.close(); }
  }
});

test('a copy that does not run when tried is not put in, and the second PC says so and keeps reading', async () => {
  const t = await twoPcs({ takeCode: true });
  try {
    const from = madeUp(tmp(), 'new'); writeFileSync(join(from, 'bin/netmon.js'), 'this is not a program(');
    writeFileSync(join(t.home, CODE_FILE), packCode(from)); rmSync(from, { recursive: true, force: true });
    await t.send(); await settle(() => /not put in/.test(t.note()));
    assert.match(t.note(), /A new copy of the program from the main PC was not put in: the new copy did not run/);
    assert.equal(runs(t.root), 'old'); assert.equal(t.restarts(), 0);
  } finally { await t.close(); }
});
