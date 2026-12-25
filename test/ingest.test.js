// The router's feed: its own listener, apart from the page, taking only sealed, signed, fresh posts. Made-up values only;
// every listener here is on 127.0.0.1 and nothing connects anywhere else.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { sealPush, openPush, deriveKeys } from '../src/push-crypto.js';
import { createIngestServer, startPushListener, pushState } from '../src/ingest-server.js';
import { createServer } from '../src/server.js';
import { createApp, createDemoApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge, pushOptions } from '../src/config.js';

const KEY = 'made-up-key-0123456789abcdefghijklmnop';
const BUNDLE = readFileSync(new URL('./fixtures/router-bundle.txt', import.meta.url), 'utf8');
const T = 1765400000; // seconds
const LOOP = '127.0.0.1';
const anyHouse = () => true;
const loopSender = (a) => a === LOOP; // admits the test's own address as a sender; the shipped check refuses it
const memState = (v = 0) => ({ read: () => v, write: (t) => { v = t; } });
const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });

/** A stand-in for the app that only records what it is handed. */
function fakeApp() { const got = []; return { got, ingestRouter: (text) => { got.push(text); return { ok: true, clients: 1 }; } }; }

/** One raw POST. Resolves with the status and body, rejects when the listener hangs up without an answer. */
function request(port, { method = 'POST', path = '/api/ingest/router', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: LOOP, port, method, path, headers, agent: false }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body != null) req.end(body); else req.end();
  });
}
/**
 * For a request the listener is meant to refuse and close early: resolves with the answer, or with { reset: true } when the
 * connection was reset instead. On Windows the client can see a reset when the listener closes while the client is still
 * writing its body or has not yet read the answer. Any other error still rejects.
 */
const RESETS = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED']);
const refusal = (pending) => pending.catch((e) => { if (e && RESETS.has(e.code)) return { reset: true }; throw e; });
const sealedHeaders = (p) => ({ 'x-netmon-ts': String(p.ts), 'x-netmon-iv': p.iv, 'x-netmon-sig': p.sig, 'content-type': 'application/octet-stream' });

async function rig({ getKey = () => KEY, from = LOOP, state = memState(), now, app = fakeApp(), ...rest } = {}) {
  const clock = { t: T * 1000 };
  const options = { getKey, from, port: 0, bind: LOOP, state, now: now || (() => clock.t), houseAddress: anyHouse, senderAddress: loopSender, ...rest };
  const r = { app, clock, options, server: createIngestServer(app, options) };
  r.port = await r.server.listen();
  r.send = (p, extra = {}) => request(r.port, { headers: { ...sealedHeaders(p), ...extra }, body: p.body });
  r.get = (path) => request(r.port, { method: 'GET', path });
  return r;
}

test('sealed posts open with the right key and nothing else', () => {
  const k = KEY; const p = sealPush(k, 1765400000, 'hello');
  assert.equal(openPush(k, p), 'hello'); assert.equal(p.body.includes('hello'), false);
  assert.equal(openPush(k + 'x', p), null); assert.equal(openPush(k, { ...p, ts: p.ts + 1 }), null);
  assert.equal(openPush(k, { ...p, body: Buffer.concat([p.body, Buffer.from('x')]) }), null);
  assert.equal(openPush(k, { ...p, iv: '11'.repeat(16) }), null);
  assert.equal(openPush(k, { ...p, sig: p.sig.slice(0, 62) }), null);
  assert.equal(openPush(null, p), null); assert.equal(openPush(k, null), null);
  // The two keys are the plan's: HMAC-SHA256 of the saved key over two fixed words.
  const { enc, mac } = deriveKeys(k);
  assert.deepEqual(enc, createHmac('sha256', k).update('netmon-enc-v1').digest());
  assert.deepEqual(mac, createHmac('sha256', k).update('netmon-mac-v1').digest());
  assert.notDeepEqual(enc, mac);
  // A fresh random value for every post, so the same words never look the same twice.
  assert.notDeepEqual(sealPush(k, T, 'same').body, sealPush(k, T, 'same').body);
});

test('the router feed takes only a sealed, fresh post, and never the same one twice, also after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-push-'));
  const r = await rig({ state: pushState(dir, { now: () => T * 1000 }) });
  const ts = T; const key = KEY;
  // The old kind of post: signed, but readable by anyone on the way.
  const sendPlain = (when, text) => request(r.port, { headers: { 'x-netmon-ts': String(when), 'x-netmon-sig': createHmac('sha256', key).update(`${when}\n`).update(text).digest('hex') }, body: text });
  try {
    const ok = await r.send(sealPush(key, ts, BUNDLE)); assert.equal(ok.status, 200); assert.deepEqual(JSON.parse(ok.text), { ok: true, clients: 1 });
    assert.deepEqual(r.app.got, [BUNDLE]); assert.equal(r.server.lastAccepted, T * 1000);
    assert.equal((await r.send(sealPush(key, ts, BUNDLE))).status, 403); // repeated
    assert.equal((await r.send(sealPush(key, ts - 301, BUNDLE))).status, 403); // stale
    assert.equal((await r.send(sealPush(key, ts + 301, BUNDLE))).status, 403); // from the future
    assert.equal((await r.send({ ...sealPush(key, ts + 1, BUNDLE), sig: '00' })).status, 403);
    assert.equal((await r.send(sealPush('made-up-other-key-0123456789abcdefghij', ts + 1, BUNDLE))).status, 403);
    const refused = await sendPlain(ts + 2, BUNDLE); assert.equal(refused.status, 403); assert.deepEqual(JSON.parse(refused.text), { error: 'Not accepted' });
    assert.equal((await r.get('/')).status, 404); assert.equal((await r.get('/api/snapshot')).status, 404);
    assert.equal(r.app.got.length, 1);
    assert.equal(JSON.parse(readFileSync(join(dir, 'push-state.json'), 'utf8')), ts);
    await r.server.close();
    // A new listener with a new state reader: the saved time on disk is what stops the copy.
    r.server = createIngestServer(r.app, { ...r.options, state: pushState(dir, { now: () => T * 1000 }) }); r.port = await r.server.listen();
    assert.equal((await r.send(sealPush(key, ts, BUNDLE))).status, 403); // replay after restart
    assert.equal((await r.send(sealPush(key, ts + 5, BUNDLE))).status, 200);
  } finally { await r.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a stranger sending rubbish cannot crowd out the router', async () => {
  const r = await rig(); const ts = T;
  try {
    let unanswered = 0;
    for (let i = 0; i < 31; i++) await r.send({ ts: ts + i, iv: '00'.repeat(16), sig: 'bad', body: Buffer.from('x') }).catch(() => { unanswered++; });
    assert.equal(unanswered, 21); // ten failed posts a minute get an answer, the rest none
    assert.equal((await r.send(sealPush(KEY, ts + 100, BUNDLE))).status, 200);
    assert.equal(r.app.got.length, 1);
  } finally { await r.server.close(); }
});

test('the router gets thirty posts a minute, and failed posts are counted apart from them', async () => {
  const r = await rig();
  try {
    for (let i = 1; i <= 30; i++) assert.equal((await r.send(sealPush(KEY, T + i, BUNDLE))).status, 200, `post ${i}`);
    assert.equal((await r.send(sealPush(KEY, T + 31, BUNDLE))).status, 429);
    r.clock.t += 61e3;
    assert.equal((await r.send(sealPush(KEY, T + 62, BUNDLE))).status, 200);
  } finally { await r.server.close(); }
});

test('a getKey that stops giving a key stops the feed at the next post', async () => {
  let key = KEY; const r = await rig({ getKey: () => key });
  try {
    assert.equal((await r.send(sealPush(KEY, T, BUNDLE))).status, 200);
    key = null; assert.equal((await r.send(sealPush(KEY, T + 1, BUNDLE))).status, 403);
    key = 'made-up-short'; assert.equal((await r.send(sealPush('made-up-short', T + 2, BUNDLE))).status, 403); // under 32 characters is no key
    assert.equal(r.app.got.length, 1);
  } finally { await r.server.close(); }
});

test('the router feed listens on one house address, and takes an outside address as the sender but not as the place to listen', () => {
  const app = fakeApp(); const getKey = () => KEY;
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '0.0.0.0' }), /^Error: The router feed needs one address to listen on\.$/);
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '::' }), /one address/);
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '' }), /one address/);
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1' }), /one address/);
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '203.0.113.9' }), /one address/);
  assert.throws(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '127.0.0.1' }), /one address/);
  for (const from of ['127.0.0.1', 'router.example', '0.0.0.0', '', '2001:db8::9', undefined]) assert.throws(() => createIngestServer(app, { getKey, from, bind: '192.168.1.20' }), /^Error: The router feed needs the address the router sends from\.$/);
  assert.doesNotThrow(() => createIngestServer(app, { getKey, from: '203.0.113.9', bind: '192.168.1.20' }));
  assert.doesNotThrow(() => createIngestServer(app, { getKey, from: '192.168.50.1', bind: '192.168.1.20', state: memState() }));
});

test('starting the feed with an outside sender opens no connection to it', async () => {
  const seen = []; const record = (kind) => (...a) => { seen.push({ kind, args: JSON.stringify(a.filter((x) => typeof x !== 'function')) }); };
  const real = { netConnect: net.connect, netCreate: net.createConnection, tlsConnect: tls.connect, send: dgram.Socket.prototype.send, dconnect: dgram.Socket.prototype.connect };
  const wrap = (kind, fn) => function wrapped(...a) { record(kind)(...a); return fn.apply(this, a); };
  net.connect = wrap('net', real.netConnect); net.createConnection = wrap('net', real.netCreate); tls.connect = wrap('tls', real.tlsConnect);
  dgram.Socket.prototype.send = wrap('udp', real.send); dgram.Socket.prototype.connect = wrap('udp', real.dconnect);
  let r; let r2; let taken = null;
  try {
    r = await rig({ from: '203.0.113.9', senderAddress: undefined });
    await r.send(sealPush(KEY, T, BUNDLE)); // from this computer, so refused; the listener answers and dials nobody
    // And a post that goes all the way through, to the app and back, dials nobody either.
    r2 = await rig();
    taken = (await r2.send(sealPush(KEY, T, BUNDLE))).status;
  } finally {
    Object.assign(net, { connect: real.netConnect, createConnection: real.netCreate }); tls.connect = real.tlsConnect;
    dgram.Socket.prototype.send = real.send; dgram.Socket.prototype.connect = real.dconnect;
    if (r) await r.server.close();
    if (r2) await r2.server.close();
  }
  assert.equal(taken, 200); assert.equal(r2.app.got.length, 1);
  assert.equal(seen.filter((s) => s.args.includes('203.0.113')).length, 0);
  assert.equal(seen.filter((s) => s.kind !== 'net').length, 0);
});

test('posts from another address are counted and the count holds no address', async () => {
  const r = await rig({ from: '203.0.113.9', senderAddress: undefined });
  try {
    for (let i = 0; i < 3; i++) { const a = await r.send(sealPush(KEY, T + i, BUNDLE)); assert.equal(a.status, 403); assert.equal(a.text.includes('127.0.0.1'), false); }
    assert.equal(r.server.refusedFrom, 3); assert.equal(r.server.lastAccepted, null); assert.equal(r.app.got.length, 0);
    const shown = JSON.stringify(r.server); assert.equal(shown.includes('127.0.0.1'), false); assert.equal(shown.includes('203.0.113'), false);
  } finally { await r.server.close(); }
});

test('a post from another address is refused', async () => {
  const r = await rig({ from: '192.168.50.1', senderAddress: undefined });
  try {
    assert.equal((await r.send(sealPush(KEY, T, BUNDLE))).status, 403);
    assert.equal(r.server.refusedFrom, 1); assert.equal(r.app.got.length, 0);
  } finally { await r.server.close(); }
});

test('any other path or method gets an empty 404, and an oversized post is refused before it is opened', async () => {
  const r = await rig();
  try {
    for (const [method, path] of [['GET', '/api/ingest/router'], ['PUT', '/api/ingest/router'], ['POST', '/api/ingest/router/'], ['POST', '/api/ingest/router?x=1'], ['POST', '/']]) {
      // The listener closes at once without reading the body, so a reset counts as refused; an answer must be an empty 404.
      const a = await refusal(request(r.port, { method, path, headers: sealedHeaders(sealPush(KEY, T, 'x')), body: 'x' }));
      if (!a.reset) { assert.equal(a.status, 404, `${method} ${path}`); assert.equal(a.text, ''); }
    }
    const big = sealPush(KEY, T, 'x'.repeat(1024 * 1024 + 10));
    const refused = await refusal(r.send(big)); // refused on its size alone, while the client is still writing
    if (!refused.reset) assert.equal(refused.status, 413);
    assert.equal(r.app.got.length, 0);
    assert.equal((await r.send(sealPush(KEY, T + 1, 'x'.repeat(1000)))).status, 200); // a post within the limit goes through
  } finally { await r.server.close(); }
});

test('a post whose time cannot be saved is refused, and what the app cannot read is a 400 that keeps the saved time', async () => {
  const broken = { read: () => 0, write: () => { throw new Error('disk full'); } };
  const r = await rig({ state: broken });
  try { assert.equal((await r.send(sealPush(KEY, T, BUNDLE))).status, 403); assert.equal(r.app.got.length, 0); assert.equal(r.server.lastAccepted, null); } finally { await r.server.close(); }
  const state = memState();
  const r2 = await rig({ state, app: { ingestRouter: () => { throw new Error('nonsense'); } } });
  try {
    const a = await r2.send(sealPush(KEY, T, 'not a bundle')); assert.equal(a.status, 400); assert.deepEqual(JSON.parse(a.text), { error: 'That was not what the router script sends.' });
    assert.equal(state.read(), T); assert.equal((await r2.send(sealPush(KEY, T, 'not a bundle'))).status, 403);
  } finally { await r2.server.close(); }
});

test('the saved time: a missing file is a first run, an unreadable one only lets in posts after the listener started', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-push-'));
  try {
    const file = join(dir, 'push-state.json');
    assert.equal(pushState(dir, { now: () => T * 1000 }).read(), 0);
    const s = pushState(dir, { now: () => T * 1000 }); s.write(T + 3);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')), T + 3); assert.equal(pushState(dir, { now: () => T * 1000 }).read(), T + 3);
    assert.deepEqual(readdirSync(dir), ['push-state.json']); // no temp file left behind
    for (const bad of ['nonsense', '"1765400000"', '[1]', '-5', '1.5', String(T + 10 * 86400), '']) {
      writeFileSync(file, bad);
      assert.equal(pushState(dir, { now: () => (T + 50) * 1000 }).read(), T + 50, bad);
    }
    rmSync(file); mkdirSync(file); // something that is not a file in its place
    assert.equal(pushState(dir, { now: () => (T + 60) * 1000 }).read(), T + 60);
    assert.throws(() => pushState(dir, { now: () => T * 1000 }).write(T + 70));
    // A file removed while running does not open the door again: the last time written is remembered.
    rmSync(file, { recursive: true }); const kept = pushState(dir, { now: () => T * 1000 }); kept.write(T + 80); rmSync(file);
    assert.equal(kept.read(), T + 80);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a listener started on top of an unreadable saved time accepts only posts stamped after it started', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-push-')); writeFileSync(join(dir, 'push-state.json'), 'nonsense');
  const r = await rig({ state: pushState(dir, { now: () => T * 1000 }) });
  try {
    assert.equal((await r.send(sealPush(KEY, T - 10, BUNDLE))).status, 403);
    assert.equal((await r.send(sealPush(KEY, T, BUNDLE))).status, 403);
    assert.equal((await r.send(sealPush(KEY, T + 1, BUNDLE))).status, 200);
    assert.equal(JSON.parse(readFileSync(join(dir, 'push-state.json'), 'utf8')), T + 1);
  } finally { await r.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the router feed keeps its state in the data folder by default', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-push-'));
  const app = { ...fakeApp(), config: { home: dir } };
  const s = createIngestServer(app, { getKey: () => KEY, from: '203.0.113.9', bind: LOOP, port: 0, houseAddress: anyHouse, now: () => T * 1000 });
  try {
    const port = await s.listen();
    assert.equal((await request(port, { headers: sealedHeaders(sealPush(KEY, T, BUNDLE)), body: sealPush(KEY, T, BUNDLE).body })).status, 403); // wrong sender: nothing written
    assert.deepEqual(readdirSync(dir), []);
  } finally { await s.close(); }
  const r = await rig({ state: null, app: { ...fakeApp(), config: { home: dir } } });
  try { assert.equal((await r.send(sealPush(KEY, T, BUNDLE))).status, 200); assert.equal(JSON.parse(readFileSync(join(dir, 'push-state.json'), 'utf8')), T); } finally { await r.server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('the router feed holds at most four connections at a time', async () => {
  const r = await rig(); const held = [];
  try {
    for (let i = 0; i < 4; i++) { const s = net.connect({ host: LOOP, port: r.port }); await new Promise((ok) => s.once('connect', ok)); held.push(s); }
    const fifth = net.connect({ host: LOOP, port: r.port });
    const how = await new Promise((ok) => { fifth.once('close', () => ok('closed')); fifth.once('error', () => ok('closed')); setTimeout(() => ok('open'), 1500).unref(); });
    fifth.destroy(); assert.equal(how, 'closed');
  } finally { for (const s of held) s.destroy(); await r.server.close(); }
});

test('startPushListener starts the real listener and hands back its bind and live counts', async () => {
  const app = fakeApp();
  const l = await startPushListener(app, { getKey: () => KEY, from: '203.0.113.9', port: 0, bind: LOOP, state: memState(), now: () => T * 1000, houseAddress: anyHouse });
  try { assert.equal(l.bind, LOOP); assert.equal(l.refusedFrom, 0); assert.equal(l.lastAccepted, null); assert.equal(typeof l.close, 'function'); } finally { await l.close(); }
  await assert.rejects(startPushListener(app, { getKey: () => KEY, from: '203.0.113.9', port: 0, bind: '0.0.0.0' }), /^Error: The router feed needs one address to listen on\.$/);
});

test('the page no longer takes router posts', async () => {
  const web = createServer(createDemoApp(), { port: 0, bind: LOOP });
  const port = await web.listen();
  try {
    const p = sealPush(KEY, T, BUNDLE);
    assert.equal((await request(port, { headers: { ...sealedHeaders(p), host: `127.0.0.1:${port}` }, body: p.body })).status, 404);
    assert.equal((await request(port, { headers: { 'content-type': 'application/json', host: `127.0.0.1:${port}` }, body: '{}' })).status, 404);
  } finally { await web.close(); }
});

// ---- The app owns the listener (Y4) and asks for the saved key at most once a minute (Y10). ----

const NETS = () => [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }];
const pushCfg = (router = {}) => cfg({ pc: { enabled: false }, gateway: { enabled: false, host: null }, names: { reverseLookup: false }, router: { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20', push: { enabled: true }, ...router } });
const withKey = { read: () => KEY, has: () => true };
async function appWith(config, { secrets = withKey, pushListener, networks = NETS } = {}) {
  const app = createApp({ config, store: new Store(), secrets, networks, pushListener });
  await app.start();
  return app;
}
const pushWay = (app) => app.monitor.ways.get('push');

test('the push way reads waiting only once the listener is listening, and the listener gets exactly the push options', async () => {
  const calls = []; let closed = 0; let wayWhenAsked = null;
  let saved = true; const vault = { read: () => (saved ? KEY : null), has: () => saved };
  const app = await appWith(pushCfg(), { secrets: vault, pushListener: async (a, o) => { wayWhenAsked = { ...pushWay(a) }; calls.push({ a, o }); return { bind: o.bind, close: async () => { closed++; }, refusedFrom: 0, lastAccepted: null }; } });
  try {
    assert.equal(calls.length, 1); assert.equal(calls[0].a, app);
    // While the listener is being started, the way does not read waiting yet.
    assert.equal(wayWhenAsked.state, 'off'); assert.match(wayWhenAsked.note, /listener for the router's numbers is not running/);
    // getKey is handed on as the function it is: what the vault holds now is what it gives.
    saved = false; assert.equal(calls[0].o.getKey(), null); saved = true;
    assert.deepEqual(Object.keys(calls[0].o).sort(), ['bind', 'from', 'getKey', 'port']);
    assert.equal(calls[0].o.bind, '192.168.1.20'); assert.equal(calls[0].o.from, '203.0.113.9'); assert.equal(calls[0].o.port, 8788);
    assert.equal(typeof calls[0].o.getKey, 'function'); assert.equal(calls[0].o.getKey(), KEY);
    assert.equal(pushWay(app).state, 'waiting'); assert.match(pushWay(app).note, /^Waiting for the router to send its numbers/);
    assert.match(pushWay(app).note, /Every device behind the router looks like the router from here, so the key is what proves a post is the router's\.$/);
    assert.equal(pushWay(app).note.includes('203.0.113'), false); assert.equal(pushWay(app).note.includes('192.168.1.20'), false);
  } finally { await app.stop(); }
  assert.equal(closed, 1);
});

test('with a house sender the push note says other devices there could pretend to be the router', async () => {
  const binds = [];
  const app = await appWith(pushCfg({ sendsFrom: null, host: '192.168.50.1', listenOn: null }), { networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }], pushListener: async (a, o) => { binds.push(o.bind); return { bind: o.bind, close: async () => {}, refusedFrom: 0, lastAccepted: null }; } });
  try {
    assert.equal(pushWay(app).state, 'waiting'); assert.deepEqual(binds, ['192.168.50.20']);
    assert.match(pushWay(app).note, /Other devices on the router's network could pretend to be the router, so the key is what proves a post is the router's\.$/);
  } finally { await app.stop(); }
});

test('a listener that cannot start leaves the push way in error with its own words, and the app running', async () => {
  const app = await appWith(pushCfg(), { pushListener: () => { throw new Error('The router feed needs one address to listen on. (seen at 192.168.1.20)'); } });
  try {
    assert.equal(pushWay(app).state, 'error'); assert.match(pushWay(app).note, /The router feed needs one address to listen on\./);
    assert.equal(pushWay(app).note.includes('192.168.1.20'), false);
    assert.ok(app.snapshot());
  } finally { await app.stop(); }
  const rejecting = await appWith(pushCfg(), { pushListener: async () => { throw new Error('listen EADDRINUSE 192.168.1.20:8788'); } });
  try { assert.equal(pushWay(rejecting).state, 'error'); assert.equal(pushWay(rejecting).note.includes('192.168.1.20'), false); } finally { await rejecting.stop(); }
  // No address on the router's network: the listener is not even asked for.
  let asked = 0;
  const noSide = await appWith(pushCfg({ listenOn: null }), { pushListener: async () => { asked++; return { close: async () => {} }; } });
  try { assert.equal(asked, 0); assert.equal(pushWay(noSide).state, 'error'); assert.match(pushWay(noSide).note, /router\.listenOn/); } finally { await noSide.stop(); }
});

test('push switched on with no key saved, or no sender, needs the owner and never reads waiting', async () => {
  let asked = 0; const pushListener = async () => { asked++; return { close: async () => {} }; };
  const noKey = await appWith(pushCfg(), { secrets: { read: () => null, has: () => false }, pushListener });
  try { assert.equal(pushWay(noKey).state, 'needs-owner'); assert.match(pushWay(noKey).note, /netmon push-key/); } finally { await noKey.stop(); }
  const badSender = await appWith(pushCfg({ sendsFrom: '127.0.0.1' }), { pushListener });
  try { assert.equal(pushWay(badSender).state, 'needs-owner'); assert.match(pushWay(badSender).note, /router-sender/); } finally { await badSender.stop(); }
  const noSender = await appWith(pushCfg({ sendsFrom: null, host: null }), { pushListener });
  try { assert.equal(pushWay(noSender).state, 'needs-owner'); assert.match(pushWay(noSender).note, /router-sender/); } finally { await noSender.stop(); }
  assert.equal(asked, 0);
});

test('the saved push key is read at most once in five minutes, and a removed or new key takes effect within five minutes', () => {
  let reads = 0; let saved = true; let t = T * 1000;
  const secrets = { read: () => { reads++; return KEY; }, has: () => saved };
  const p = pushOptions(pushCfg(), secrets, { now: () => t });
  for (let i = 0; i < 50; i++) assert.equal(p.getKey(), KEY);
  assert.equal(reads, 1);
  t += 61e3; assert.equal(p.getKey(), KEY); assert.equal(reads, 1); // a minute is no longer enough to read again
  t += 240e3; assert.equal(p.getKey(), KEY); assert.equal(reads, 2);
  saved = false; assert.equal(p.getKey(), null); assert.equal(reads, 2); // the cheap check says it is gone; nothing is read
  // A new key made after the old one was removed is given at once; the removed key never comes back.
  const OLD = 'made-up-old-key-0123456789abcdefghijklm'; const NEW = 'made-up-new-key-0123456789abcdefghijklm';
  let inVault = OLD; let there = true; let n2 = 0;
  const s = pushOptions(pushCfg(), { read: () => { n2++; return there ? inVault : null; }, has: () => there }, { now: () => t });
  assert.equal(s.getKey(), OLD); assert.equal(n2, 1);
  there = false; assert.equal(s.getKey(), null);
  inVault = NEW; there = true; t += 5e3;
  assert.equal(s.getKey(), NEW); assert.equal(n2, 2);
  // A clock that steps back reads the key again rather than trusting the remembered one.
  t -= 10e3; assert.equal(s.getKey(), NEW); assert.equal(n2, 3);
  // A vault with no cheap check: the remembered key is given for up to a minute, then read again.
  let current = KEY; let n = 0;
  const q = pushOptions(pushCfg(), { read: () => { n++; return current; } }, { now: () => t });
  current = null; assert.equal(q.getKey(), KEY); t += 61e3; assert.equal(q.getKey(), KEY); t += 240e3; assert.equal(q.getKey(), null); assert.equal(n, 2);
});

// ---- Fix round 1: what the review found. ----

/** A second loopback address as the source of a stranger's connections, still to the listener on 127.0.0.1. */
const OTHER_LOOP = '127.0.0.2';
const otherLoopSkip = () => {
  if (process.platform !== 'linux') return 'needs a second loopback address as a source';
  return false;
};
const hold = (port, localAddress) => new Promise((resolve, reject) => {
  const c = net.connect({ host: LOOP, port, localAddress }); c.on('error', () => {}); c.resume();
  c.once('connect', () => resolve(c)); c.once('error', reject);
});
const closedWithin = (sock, ms) => new Promise((ok) => {
  if (sock.destroyed) { ok(true); return; }
  const t = setTimeout(() => ok(false), ms); t.unref(); sock.once('close', () => { clearTimeout(t); ok(true); });
});

test('silent connections from other addresses take at most two of the four places, so the router still gets in', { skip: otherLoopSkip() }, async () => {
  const r = await rig(); const held = [];
  try {
    for (let i = 0; i < 4; i++) held.push(await hold(r.port, OTHER_LOOP));
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(held.filter((c) => !c.destroyed).length, 2);
    assert.equal(r.server.refusedFrom, 2); // the two turned away are counted, never named
    for (let i = 0; i < 3; i++) assert.equal((await r.send(sealPush(KEY, T + i, BUNDLE))).status, 200, `post ${i}`);
    assert.equal(JSON.stringify(r.server).includes(OTHER_LOOP), false);
  } finally { for (const c of held) c.destroy(); await r.server.close(); }
});

test('a silent connection is closed when its time is up, whoever it is from', async () => {
  const r = await rig({ lifetimeMs: 300 });
  try {
    const c = await hold(r.port);
    assert.equal(await closedWithin(c, 1500), true);
  } finally { await r.server.close(); }
});

test('a connection that sends nothing is closed when its idle time is up, before its lifetime', async () => {
  const r = await rig({ idleMs: 300, lifetimeMs: 60000 });
  try {
    const c = await hold(r.port);
    assert.equal(await closedWithin(c, 1500), true);
  } finally { await r.server.close(); }
});

test('silent connections from an address that is not the router\'s take at most two of the four places, on any computer', async () => {
  const r = await rig({ from: '192.168.50.1', senderAddress: undefined }); const held = [];
  try {
    for (let i = 0; i < 4; i++) held.push(await hold(r.port));
    for (let i = 0; i < 20 && held.filter((c) => !c.destroyed).length > 2; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.equal(held.filter((c) => !c.destroyed).length, 2);
    assert.equal(r.server.refusedFrom, 2);
  } finally { for (const c of held) c.destroy(); await r.server.close(); }
});

test('the listener is set to close slow and silent connections: headers and request in 10 s, idle 3 s, 10 s at most, 4 at once', async () => {
  const r = await rig();
  try {
    assert.deepEqual(r.server.timeouts, { headersMs: 10000, requestMs: 10000, idleMs: 3000, lifetimeMs: 10000, maxConnections: 4 });
  } finally { await r.server.close(); }
});

test('posts with a wrong signature never use the router\'s accepted allowance', async () => {
  const r = await rig();
  try {
    for (let i = 0; i < 31; i++) await r.send(sealPush('made-up-other-key-0123456789abcdefghij', T + i, BUNDLE)).catch(() => {});
    assert.equal((await r.send(sealPush(KEY, T + 100, BUNDLE))).status, 200);
  } finally { await r.server.close(); }
});

test('wrong paths and wrong senders spend the failed allowance too, then get no answer', async () => {
  const r = await rig();
  try {
    for (let i = 0; i < 10; i++) assert.equal((await r.get('/')).status, 404);
    await assert.rejects(r.get('/'));
  } finally { await r.server.close(); }
  const r2 = await rig({ from: '192.168.50.1', senderAddress: undefined });
  try {
    for (let i = 0; i < 10; i++) assert.equal((await r2.send(sealPush(KEY, T + i, BUNDLE))).status, 403);
    await assert.rejects(r2.send(sealPush(KEY, T + 20, BUNDLE)));
    assert.equal(r2.server.refusedFrom, 11);
  } finally { await r2.server.close(); }
});

test('a post whose time could not be saved uses no accepted turn, and is counted', async () => {
  let broken = true; let saved = 0;
  const state = { read: () => saved, write: (t) => { if (broken) throw new Error('made-up disk full'); saved = t; } };
  const r = await rig({ state });
  try {
    for (let i = 0; i < 30; i++) await r.send(sealPush(KEY, T + i, BUNDLE)).catch(() => {});
    assert.equal(r.server.unsaved, 30); assert.equal(r.app.got.length, 0);
    broken = false;
    assert.equal((await r.send(sealPush(KEY, T + 50, BUNDLE))).status, 200); // in the same minute
  } finally { await r.server.close(); }
});

test('an error on the listening feed is counted and does not end the monitor', async () => {
  const realCreate = http.createServer; let inner = null;
  http.createServer = function capture(...a) { inner = realCreate.apply(this, a); return inner; };
  let l;
  try { l = await startPushListener(fakeApp(), { getKey: () => KEY, from: '203.0.113.9', port: 0, bind: LOOP, state: memState(), houseAddress: anyHouse }); } finally { http.createServer = realCreate; }
  try {
    assert.equal(l.errors, 0);
    assert.doesNotThrow(() => inner.emit('error', new Error('made-up accept failure')));
    assert.equal(l.errors, 1);
  } finally { await l.close(); }
});

test('push beside another router reader: the listener is not started, and the push way says why', async () => {
  let asked = 0; const pushListener = async () => { asked++; return { close: async () => {} }; };
  const ssh = { start() {}, stop() {} };
  const app = createApp({ config: pushCfg({ host: '192.168.50.1', ssh: { enabled: true } }), store: new Store(), secrets: withKey, networks: NETS, pushListener, sources: { routerSsh: ssh } });
  await app.start();
  try {
    assert.equal(asked, 0); assert.equal(pushWay(app).state, 'off');
    assert.equal(pushWay(app).note, "Switched on in the settings, but the listener for the router's numbers is not running. The router is already being read another way.");
  } finally { await app.stop(); }
  // The admin page is chosen but cannot be read yet: push is not running either, and the way does not claim another reader.
  const web = createApp({ config: pushCfg({ host: '192.168.50.1', web: { enabled: true } }), store: new Store(), secrets: { read: (n) => (n === 'router-login' ? null : KEY), has: (n) => n !== 'router-login' }, networks: NETS, pushListener });
  await web.start();
  try {
    assert.equal(asked, 0); assert.equal(pushWay(web).state, 'off');
    assert.equal(pushWay(web).note, "Switched on in the settings, but the listener for the router's numbers is not running.");
  } finally { await web.stop(); }
});

test('push switched on beside an admin page whose setting is refused: the listener is not started, and the push way reads off', async () => {
  let asked = 0; const pushListener = async () => { asked++; return { close: async () => {} }; };
  const app = createApp({ config: pushCfg({ host: '192.168.50.1', web: { enabled: true, port: 80 } }), store: new Store(), secrets: withKey, networks: NETS, pushListener });
  await app.start();
  try {
    assert.equal(app.monitor.ways.get('web').state, 'error');
    assert.equal(asked, 0); assert.equal(pushWay(app).state, 'off');
    assert.equal(pushWay(app).note, "Switched on in the settings, but the listener for the router's numbers is not running.");
  } finally { await app.stop(); }
});

test('push switched on beside an admin page with no login saved: the listener is not started, and the push way reads off', async () => {
  let asked = 0; const pushListener = async () => { asked++; return { close: async () => {} }; };
  const app = createApp({ config: pushCfg({ host: '192.168.50.1', web: { enabled: true } }), store: new Store(), secrets: { read: (n) => (n === 'router-login' ? null : KEY), has: (n) => n !== 'router-login' }, networks: NETS, pushListener });
  await app.start();
  try {
    assert.equal(app.monitor.ways.get('web').state, 'needs-owner');
    assert.equal(asked, 0); assert.equal(pushWay(app).state, 'off');
    assert.equal(pushWay(app).note, "Switched on in the settings, but the listener for the router's numbers is not running.");
  } finally { await app.stop(); }
});

test('after an accepted post the push note still ends with what proves a post is the router\'s', async () => {
  const app = await appWith(pushCfg(), { pushListener: async (a, o) => ({ bind: o.bind, close: async () => {}, refusedFrom: 0, lastAccepted: null }) });
  try {
    app.ingestRouter(BUNDLE);
    assert.equal(pushWay(app).state, 'ok');
    assert.match(pushWay(app).note, /\. Every device behind the router looks like the router from here, so the key is what proves a post is the router's\.$/);
    assert.equal(pushWay(app).note.includes('203.0.113'), false);
  } finally { await app.stop(); }
});

test('a port already in use, or one out of range, gives a plain sentence and no Node words', async () => {
  const taken = net.createServer(); await new Promise((ok) => taken.listen(0, LOOP, ok)); const busy = taken.address().port;
  const real = (a, o) => startPushListener(a, { ...o, bind: LOOP, houseAddress: anyHouse, state: memState() });
  const app = await appWith(pushCfg({ push: { enabled: true, port: busy } }), { pushListener: real });
  try {
    assert.equal(pushWay(app).state, 'error');
    assert.equal(pushWay(app).note, "The port for the router's numbers is already in use on this computer.");
  } finally { await app.stop(); await new Promise((ok) => taken.close(ok)); }
  for (const port of [99999, 65536, -1, 1.5]) {
    let asked = 0;
    const out = await appWith(pushCfg({ push: { enabled: true, port } }), { pushListener: async () => { asked++; return { close: async () => {} }; } });
    try {
      assert.equal(asked, 0, String(port)); assert.equal(pushWay(out).state, 'error');
      assert.equal(pushWay(out).note, "The port for the router's numbers must be a number from 1 to 65535.");
    } finally { await out.stop(); }
  }
});

test('a saved port of 0 or a port written as text is refused before anything opens, and a missing one is 8788', async () => {
  for (const port of [0, '8788']) {
    let asked = 0;
    const out = await appWith(pushCfg({ push: { enabled: true, port } }), { pushListener: async () => { asked++; return { close: async () => {} }; } });
    try {
      assert.equal(asked, 0, JSON.stringify(port)); assert.equal(pushWay(out).state, 'error');
      assert.equal(pushWay(out).note, "The port for the router's numbers must be a number from 1 to 65535.");
    } finally { await out.stop(); }
  }
  const ports = [];
  const config = pushCfg(); delete config.router.push.port;
  const app = await appWith(config, { pushListener: async (a, o) => { ports.push(o.port); return { bind: o.bind, close: async () => {} }; } });
  try { assert.deepEqual(ports, [8788]); assert.equal(pushWay(app).state, 'waiting'); } finally { await app.stop(); }
});

test('a listener that fails to open for any reason but a port in use gives one plain sentence, with no address and no Node words', async () => {
  const fail = async () => { const e = new Error('listen EACCES: permission denied 192.168.1.20:8788'); e.code = 'EACCES'; e.address = '192.168.1.20'; e.port = 8788; throw e; };
  const app = await appWith(pushCfg(), { pushListener: fail });
  try {
    assert.equal(pushWay(app).state, 'error');
    assert.equal(pushWay(app).note, "The listener for the router's numbers could not open on this computer.");
  } finally { await app.stop(); }
});

// ---- the feed's listener is tried again, and one lost post is not a stopped feed. ----

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((ok) => setImmediate(ok)); };
const quietListener = (calls) => async (a, o) => { calls.push(o); return { bind: o.bind, close: async () => { calls.closed = (calls.closed || 0) + 1; }, refusedFrom: 0, lastAccepted: null }; };

test('a push key made after the app started is picked up within a minute, and the trying stops once it listens', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let saved = null; const vault = { read: () => saved, has: () => saved !== null };
  const calls = []; const app = await appWith(pushCfg(), { secrets: vault, pushListener: quietListener(calls) });
  try {
    assert.equal(calls.length, 0); assert.equal(pushWay(app).state, 'needs-owner'); assert.match(pushWay(app).note, /netmon push-key/);
    mock.timers.tick(60e3); await flush(); assert.equal(calls.length, 0); // still no key: still waiting, and still trying
    saved = KEY;
    mock.timers.tick(60e3); await flush();
    assert.equal(calls.length, 1); assert.equal(pushWay(app).state, 'waiting');
    mock.timers.tick(10 * 60e3); await flush(); assert.equal(calls.length, 1); // listening: no more tries
  } finally { await app.stop(); mock.timers.reset(); }
});

test('an address that appears on the router\'s network after the app started is picked up within a minute', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let nets = []; const calls = [];
  const app = await appWith(pushCfg(), { networks: () => nets, pushListener: quietListener(calls) });
  try {
    assert.equal(calls.length, 0); assert.equal(pushWay(app).state, 'error');
    nets = NETS();
    mock.timers.tick(60e3); await flush();
    assert.equal(calls.length, 1); assert.equal(pushWay(app).state, 'waiting');
    mock.timers.tick(10 * 60e3); await flush(); assert.equal(calls.length, 1);
  } finally { await app.stop(); mock.timers.reset(); }
});

test('a port that was briefly taken is tried again, one try at a time, and stop() ends the trying', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0; let release = null;
  const app = await appWith(pushCfg(), { pushListener: async (a, o) => { calls++; if (calls === 1) { const e = new Error('in use'); e.code = 'EADDRINUSE'; throw e; } await new Promise((ok) => { release = ok; }); return { bind: o.bind, close: async () => {} }; } });
  try {
    assert.equal(pushWay(app).state, 'error');
    mock.timers.tick(30e3); await flush(); assert.equal(calls, 1); // not before a minute
    mock.timers.tick(30e3); await flush(); assert.equal(calls, 2); // the second try is slow to open
    mock.timers.tick(5 * 60e3); await flush(); assert.equal(calls, 2); // and nothing is stacked on it
    release(); await flush(); assert.equal(pushWay(app).state, 'waiting');
  } finally { await app.stop(); mock.timers.reset(); }
  mock.timers.enable({ apis: ['setTimeout'] });
  let more = 0;
  const gone = await appWith(pushCfg(), { secrets: { read: () => null, has: () => false }, pushListener: async () => { more++; return { close: async () => {} }; } });
  await gone.stop();
  mock.timers.tick(10 * 60e3); await flush(); assert.equal(more, 0); // the timer was cleared on stop
  mock.timers.reset();
});

test('one lost post, or posts a little over a minute apart, do not turn the router line red', async () => {
  const at = { t: Date.UTC(2026, 11, 10, 18, 0, 0) };
  const build = async (staleSec) => {
    const config = pushCfg(); config.alerts = { ...config.alerts, staleSec };
    const app = createApp({ config, store: new Store(), secrets: withKey, networks: NETS, now: () => at.t, pushListener: quietListener([]) });
    await app.start(); return app;
  };
  // The stale limit at its lowest (60 s here), posts 61 to 65 seconds apart.
  const fast = await build(60);
  try {
    for (const gap of [61, 62, 63, 64, 65, 61, 65]) {
      fast.ingestRouter(BUNDLE);
      for (let s = 10; s < gap; s += 10) { at.t += 10e3; fast.monitor.sample(at.t); assert.equal(pushWay(fast).state, 'ok', `${gap}s gap, ${s}s in`); }
      at.t += (gap - Math.floor((gap - 1) / 10) * 10) * 1e3;
    }
    fast.ingestRouter(BUNDLE); assert.equal(pushWay(fast).state, 'ok');
  } finally { await fast.stop(); }
  // The default limit: the script's next post after a lost one comes 180 seconds after the last good one.
  const dflt = await build(90);
  try {
    dflt.ingestRouter(BUNDLE);
    for (let s = 10; s <= 180; s += 10) { at.t += 10e3; dflt.monitor.sample(at.t); assert.equal(pushWay(dflt).state, 'ok', `${s}s after the last post`); }
    dflt.ingestRouter(BUNDLE); assert.equal(pushWay(dflt).state, 'ok');
    // A feed that has really stopped still shows as failed.
    at.t += 240e3; dflt.monitor.sample(at.t); assert.equal(pushWay(dflt).state, 'error');
  } finally { await dflt.stop(); }
});

test('a saved key that changes on disk is read at once, and the old one is refused', () => {
  let key = KEY; let stamp = 1; let reads = 0; let t = T * 1000;
  const NEW = 'made-up-new-key-0123456789abcdefghijklm';
  const p = pushOptions(pushCfg(), { read: () => { reads++; return key; }, has: () => true, stamp: () => stamp }, { now: () => t });
  assert.equal(p.getKey(), KEY); assert.equal(p.getKey(), KEY); assert.equal(reads, 1); // read once, then remembered
  t += 120e3; assert.equal(p.getKey(), KEY); assert.equal(reads, 1); // two minutes: still remembered
  key = NEW; stamp = 2; assert.equal(p.getKey(), NEW); assert.equal(reads, 2);
  assert.equal(p.getKey(), NEW); assert.equal(reads, 2);
});

test('a signed post the app cannot read is refused and does not count as accepted', async () => {
  const r2 = await rig({ app: { ingestRouter: () => { throw new Error('nonsense'); } } });
  try {
    assert.equal((await r2.send(sealPush(KEY, T, 'x'))).status, 400); assert.equal(r2.server.lastAccepted, null);
  } finally { await r2.server.close(); }
});
