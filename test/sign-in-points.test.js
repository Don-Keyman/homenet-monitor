// the page's sign-in: the lock-out, the Host check and the dismissed-card cap.
// Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Tries, createAuth, hashPasscode } from '../src/auth.js';
import { createServer, hostOk } from '../src/server.js';
import { createApp, createDemoApp } from '../src/app.js';
import { Monitor } from '../src/monitor.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';

const BIN = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));

// ---- point 10: the lock-out ----

test('a stranger cannot lock out an address that signed in before, and the most guesses an hour is not more than before', () => {
  let t = 0; const tries = new Tries({ now: () => t });
  tries.ok('192.168.50.20'); // the family phone signed in once
  // Six made-up addresses, five tries each, from one guesser.
  let guesses = 0;
  for (const a of ['.101', '.102', '.103', '.104', '.105', '.106']) for (let i = 0; i < 5; i++) { if (tries.wait('192.168.50' + a) === 0) { tries.fail('192.168.50' + a); guesses++; } }
  assert.equal(guesses, 20, 'strangers are turned away at 20 of the 30');
  assert.ok(tries.tripped(), 'the limit shows as tripped');
  assert.ok(tries.wait('192.168.50.107') > 0, 'a new stranger is refused');
  assert.equal(tries.wait('192.168.50.20'), 0, 'the remembered address is not');
  for (let i = 0; i < 5; i++) { assert.equal(tries.wait('192.168.50.20'), 0); tries.fail('192.168.50.20'); }
  assert.ok(tries.wait('192.168.50.20') > 0, 'but only 5 tries of its own');
  // The family can use the room left (30 in all), never more.
  tries.ok('192.168.50.21'); for (let i = 0; i < 5; i++) { if (tries.wait('192.168.50.21') === 0) tries.fail('192.168.50.21'); }
  assert.ok(tries.all.length <= 30, 'never more than 30 wrong tries in a window');
  assert.ok(tries.wait('192.168.50.21') > 0);
  t = 10 * 60e3 + 1; assert.equal(tries.wait('192.168.50.107'), 0); assert.equal(tries.tripped(), null);
});

test('without a remembered address the cap works as before, and a restart forgets addresses', () => {
  let t = 0; const tries = new Tries({ now: () => t });
  for (let i = 0; i < 20; i++) tries.fail(`203.0.113.${i}`);
  assert.ok(tries.wait('203.0.113.200') > 0);
  const fresh = new Tries({ now: () => t }); assert.equal(fresh.isKnown('192.168.50.20'), false);
  tries.ok('192.168.50.20'); t = 31 * 86400e3; assert.equal(tries.isKnown('192.168.50.20'), false, 'forgotten after a sign-in would have run out');
  const small = new Tries({ knownMax: 2, now: () => 0 }); small.ok('a'); small.ok('b'); small.ok('c');
  assert.equal(small.known.size, 2);
});

test('login: a remembered address signs in with the right passcode while the cap is tripped; a stranger does not; this computer is counted like any address', () => {
  const record = hashPasscode('made-up-code-1'); let t = 0;
  const auth = createAuth({ record, now: () => t });
  assert.equal(auth.login('made-up-code-1', '192.168.50.20').ok, true);
  for (let i = 0; i < 20; i++) auth.login('wrong', `192.168.50.${100 + i % 6}`);
  auth.tries.all = Array.from({ length: 20 }, () => 0); // the guesser's 20 wrong tries are in
  assert.equal(auth.login('made-up-code-1', '192.168.50.150').ok, false, 'a stranger with the right passcode is refused while tripped');
  assert.equal(auth.login('made-up-code-1', '192.168.50.20').ok, true);
  // This computer is a stranger until it signs in, like any address: it is refused while the limit is tripped.
  assert.equal(auth.login('made-up-code-1', '127.0.0.1').ok, false);
});

test('six wrong tries from this computer: the sixth is refused, as before; and it does not lock the house out more than any address', async () => {
  const auth = createAuth({ record: hashPasscode('made-up-code-1') });
  const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', auth });
  const port = await web.listen();
  try {
    const tryIt = async (passcode) => (await send(port, '/api/login', { passcode })).status;
    for (let i = 0; i < 4; i++) assert.equal(await tryIt('wrong'), 401);
    assert.equal(await tryIt('wrong'), 429, 'the fifth is answered with the wait, as before');
    assert.equal(await tryIt('wrong'), 429, 'the sixth is refused');
    assert.equal(await tryIt('made-up-code-1'), 429, 'even with the right passcode, for the rest of the window');
    assert.equal(auth.tries.all.length, 5, 'the sixth is not even counted; this computer adds 5 to the count, as any address would');
    assert.equal(auth.tries.tripped(), null, 'and 5 alone do not trip the limit for the house');
    // While strangers are capped it is a stranger too, until it has signed in.
    const other = createAuth({ record: hashPasscode('made-up-code-1') }); other.tries.all = Array.from({ length: 20 }, () => Date.now());
    assert.equal(other.login('made-up-code-1', '127.0.0.1').ok, false);
    other.tries.ok('127.0.0.1'); assert.equal(other.login('made-up-code-1', '127.0.0.1').ok, true, 'once signed in it is a known address like any other');
  } finally { await web.close(); }
});

test('the card keeps one id for one episode, and a new one only after the limit has been clear for a whole window', () => {
  let t = 1_000_000; const tries = new Tries({ now: () => t });
  const ids = new Set();
  // A slow guesser on many addresses: three wrong tries a minute, for two hours, so the oldest tries keep ageing out while it goes on.
  for (let i = 0; i < 120; i++) { for (let k = 0; k < 3; k++) tries.fail(`203.0.113.${(i * 3 + k) % 200}`); const x = tries.tripped(); if (x) ids.add(x.since); t += 60e3; }
  assert.equal(ids.size > 0, true); assert.equal(ids.size, 1, 'one episode, one id');
  t += 5 * 60e3; assert.equal(tries.tripped(), null); // quiet for half a window
  for (let i = 0; i < 20; i++) tries.fail('203.0.113.250'); assert.equal([...ids][0], tries.tripped().since, 'a gap shorter than a window is the same episode');
  t += 11 * 60e3; assert.equal(tries.tripped(), null); // clear for longer than a window
  for (let i = 0; i < 20; i++) tries.fail('203.0.113.251');
  assert.notEqual(tries.tripped().since, [...ids][0], 'a later episode gets a new id');
});

// ---- point 10: the card ----

const get = (port, path, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  req.on('error', reject); req.end();
});
const send = (port, path, body, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  req.on('error', reject); req.end(JSON.stringify(body));
});

test('the page shows one plain card while the sign-in limit is tripped, naming no address, and not otherwise', async () => {
  const auth = createAuth({ record: hashPasscode('made-up-code-1') });
  const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', auth });
  const port = await web.listen();
  try {
    const cards = async () => JSON.parse((await get(port, '/api/snapshot')).body).alerts.filter((a) => a.kind === 'sign-in');
    assert.equal((await cards()).length, 0);
    auth.tries.all = Array.from({ length: 20 }, () => Date.now());
    const [card, ...more] = await cards(); assert.equal(more.length, 0);
    assert.equal(card.severity, 'warn'); assert.match(card.title, /Too many wrong passcodes/);
    assert.doesNotMatch(JSON.stringify(card), /\d+\.\d+\.\d+\.\d+/);
    auth.tries.all = []; assert.equal((await cards()).length, 0);
  } finally { await web.close(); }
});

test('the card is only for a signed-in or this-computer reader, cannot collide with another card, and is dismissed through the usual route', async () => {
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false } }), home: '/nonexistent' };
  const app = createApp({ config: cfg, store: new Store(), secrets: { read: () => null, has: () => false } });
  await app.start();
  const auth = createAuth({ record: hashPasscode('made-up-code-1') });
  auth.tries.all = Array.from({ length: 20 }, () => Date.now());
  // A house device that has not signed in learns nothing: the snapshot is refused and the session answer is the same as ever.
  const away = createServer(app, { port: 0, bind: '127.0.0.1', auth, isHere: () => false });
  const pa = await away.listen();
  try {
    const r = await get(pa, '/api/snapshot'); assert.equal(r.status, 401); assert.doesNotMatch(r.body, /sign-in|wrong passcodes|signin/);
    assert.deepEqual(JSON.parse((await get(pa, '/api/session')).body), { here: false, signedIn: false, passcodeSet: true });
  } finally { await away.close(); }
  // This computer sees it, and dismissing it uses /api/ack like any card.
  const here = createServer(app, { port: 0, bind: '127.0.0.1', auth });
  const ph = await here.listen();
  try {
    const cards = async () => JSON.parse((await get(ph, '/api/snapshot')).body).alerts;
    const card = (await cards()).find((a) => a.kind === 'sign-in');
    assert.ok(card); assert.equal(card.acked, false); assert.match(card.id, /^signin:locked:\d+$/);
    const ids = (await cards()).filter((a) => a.kind !== 'sign-in').map((a) => a.id);
    assert.ok(!ids.some((id) => id.startsWith('signin:')), 'no card from alerts.js starts that way');
    assert.doesNotMatch(JSON.stringify(card), /\d+\.\d+\.\d+\.\d+/);
    assert.equal((await send(ph, '/api/ack', { id: card.id })).status, 200);
    assert.equal((await cards()).find((a) => a.kind === 'sign-in').acked, true);
    assert.equal((await send(ph, '/api/ack', { id: card.id, undo: true })).status, 200);
    assert.equal((await cards()).find((a) => a.kind === 'sign-in').acked, false);
  } finally { await here.close(); await app.stop(); }
});

// ---- point 28: the Host check ----

test('the Host check takes localhost and address literals, and names only when listed', async () => {
  const { hostname } = await import('node:os'); const me = hostname().toLowerCase();
  for (const good of ['localhost', 'LOCALHOST', 'localhost:8787', '127.0.0.1', '127.0.0.1:8787', '[::1]', '[::1]:8787', '192.168.50.20', '192.168.50.20:8787', '192.168.50.5:80', '[FE80::1]:8787'.toLowerCase().replace('fe80::1', '::1')]) assert.equal(hostOk(good), true, good);
  for (const bad of [me, `${me}.lan`, `${me}.home`, `${me}.local`, `${me.toUpperCase()}.LAN:8787`, 'some-pc.lan', 'some-pc.home:8787', 'some-pc', 'evil.example', '203.0.113.9', '[2001:db8::1]:8787', '', 'localhost.evil.example', '192.168.50.20.evil.example']) assert.equal(hostOk(bad), false, bad);
  assert.equal(hostOk('some-pc.lan', ['some-pc.lan']), true);
  assert.equal(hostOk('SOME-PC.LAN:8787', ['some-pc.lan']), true);
  assert.equal(hostOk('other-pc.lan', ['some-pc.lan']), false);
});

test('a request that names the computer by a .lan or .home name is refused unless that name is listed', async () => {
  // The computer's real name, so this fails on the code before the change (which trusted it with .lan and .home).
  const me = hostname().toLowerCase();
  for (const [allow, want] of [[[], 403], [[`${me}.lan`], 200]]) {
    const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', allowHosts: allow });
    const port = await web.listen();
    try { assert.equal((await get(port, '/api/health', { host: `${me}.lan:${port}` })).status, want); assert.equal((await get(port, '/api/health', { host: `${me}.home:${port}` })).status, 403); } finally { await web.close(); }
  }
});

// This pins behaviour main already has (the message prints localhost and addresses only); it passes before and after the change and is here so it stays so.
test('the start-up message prints addresses and localhost, no name', () => {
  const bin = readFileSync(BIN, 'utf8');
  const lines = bin.split('\n').filter((l) => /say\(`  (On this computer|Around the house)/.test(l));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => /http:\/\/(\$\{hereAt\(cfg\)\}|\$\{a\}):/.test(l)));
  assert.doesNotMatch(bin, /hostname\(\)/);
});

// ---- point 13: dismissed cards ----

test('a flood of made-up dismissal ids cannot grow the set, a real dismissal still works, and it survives a restart', () => {
  const store = new Store(); const cfg = { ...merge(DEFAULTS, {}), home: '/nonexistent' };
  const m = new Monitor({ config: cfg, store });
  m.ack('new:m-aabbccddeeff'); m.ack('login:inside:2026-01-01');
  assert.equal(m.acks.has('new:m-aabbccddeeff'), true);
  for (let i = 0; i < 5000; i++) m.ack(`made-up-${i}`);
  assert.equal(m.acks.size, 500); assert.equal(store.get('acks', []).length, 500);
  m.ack('made-up-4999'); assert.equal(m.acks.size, 500);
  m.unack('made-up-4999'); assert.equal(m.acks.size, 499);
  const again = new Monitor({ config: cfg, store }); assert.equal(again.acks.size, 499); assert.equal(again.acks.has('made-up-4998'), true);
  const small = new Monitor({ config: cfg, store: new Store() }); small.ack('new:m-112233445566');
  const restarted = new Monitor({ config: cfg, store: small.store }); assert.equal(restarted.acks.has('new:m-112233445566'), true);
});
