// The page open to the house listens on two named addresses, this computer and its house address, and not on every address.
// Here the "house address" is a second loopback address, so nothing leaves this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';

const get = (host, port, path = '/api/health') => new Promise((resolve, reject) => {
  const r = http.get({ host, port, path, agent: false, timeout: 3000 }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
  r.on('error', reject); r.on('timeout', () => r.destroy(new Error('timeout')));
});
// 127.0.0.2 is loopback on Linux and Windows; macOS has no such address by default.
const skip = process.platform === 'darwin' ? 'needs a second loopback address' : false;
const quiet = { log: () => {} };

test('without a house side nothing changes: one listener', async () => {
  const app = await createDemoApp(); const web = createServer(app, { port: 0, ...quiet });
  const port = await web.listen();
  try { assert.equal(web.houseSide(), null); assert.equal((await get('127.0.0.1', port)).status, 200); } finally { await web.close(); }
});

test('with a house side the page answers on both addresses, through the same server', { skip }, async () => {
  const app = await createDemoApp(); const seen = [];
  const web = createServer(app, { port: 0, houseSide: () => '127.0.0.2', isHere: (sock) => { seen.push(sock.localAddress); return true; }, ...quiet });
  const port = await web.listen();
  try {
    assert.equal(web.houseSide(), '127.0.0.2');
    assert.equal(web.server.address().address, '127.0.0.1'); // never every address
    assert.equal((await get('127.0.0.1', port)).status, 200);
    const side = await get('127.0.0.2', port);
    assert.equal(side.status, 200); assert.match(side.body, /"ok":true/);
    assert.ok(seen.includes('127.0.0.2')); // the seats and the who-may-open check saw the house-side connection
  } finally { await web.close(); }
  await assert.rejects(get('127.0.0.2', port)); // closed with the server
});

test('the house side is counted against the same seats', { skip }, async () => {
  const app = await createDemoApp();
  const web = createServer(app, { port: 0, houseSide: () => '127.0.0.2', isHere: () => true, seats: { perAddress: 1, others: 1, here: 0 }, ...quiet });
  const port = await web.listen();
  try { await assert.rejects(get('127.0.0.2', port)); } finally { await web.close(); }
});

test('the house address changed while the page is up: it moves along at the next look, and stays put while there is none', { skip }, async () => {
  const app = await createDemoApp(); let addr = '127.0.0.2'; let look = null; const timers = () => { const f = look; look = null; return f; };
  const web = createServer(app, { port: 0, houseSide: () => addr, isHere: () => true, setTimer: (f, ms) => { if (ms === 60e3) look = f; return null; }, clearTimer: () => {}, ...quiet });
  const port = await web.listen(); const settle = () => new Promise((r) => { setTimeout(r, 50); });
  try {
    addr = null; timers()(); assert.equal(web.houseSide(), '127.0.0.2'); assert.equal((await get('127.0.0.2', port)).status, 200);
    addr = '127.9.9.9'; timers()(); await settle(); assert.equal(web.houseSide(), '127.9.9.9'); assert.equal((await get('127.9.9.9', port)).status, 200); await assert.rejects(get('127.0.0.2', port));
    assert.equal(typeof look, 'function', 'it goes on looking');
  } finally { await web.close(); }
});

test('no house address, or one that cannot be listened on, never stops the page on this computer', async () => {
  for (const houseSide of [() => null, () => { throw new Error('x'); }, () => '8.8.8.8', () => 'not an address', () => '192.168.50.1']) {
    const lines = []; let timers = 0;
    const app = await createDemoApp();
    const web = createServer(app, { port: 0, houseSide, log: (l) => lines.push(l), setTimer: () => { timers++; return null; }, clearTimer: () => {} });
    const port = await web.listen();
    try { assert.equal((await get('127.0.0.1', port)).status, 200); assert.equal(web.houseSide(), null); assert.ok(timers >= 1, 'it will look again'); assert.ok(lines.length >= 1); }
    finally { await web.close(); }
  }
});
