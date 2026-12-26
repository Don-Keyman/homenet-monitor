// Phones on the router's Wi-Fi, in a pass-through house: they reach this computer from the router's outside address.
// The owner may let that one address open the page as well (throughRouter). Made-up addresses only. Nothing here opens a port:
// every request is handed to the server by hand, with the address it is said to come from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';
import { createAuth, savePasscode } from '../src/auth.js';
import { DEFAULTS, merge, pageAlsoFrom, pageAddressFor } from '../src/config.js';
import { firewallRule, firewallAdvice } from '../src/firewall-rule.js';

const ROUTER = '203.0.113.9'; // the router's made-up outside address
const THIS_PC = '192.168.50.20';
const T0 = Date.UTC(2026, 11, 10, 18, 31, 0);

/** One request, handed straight to the server: who it comes from, what it asks, and what it got back. */
function ask(web, from, { path = '/api/session', method = 'GET', host = `${THIS_PC}:8787`, headers = {}, body = null, localAddress = THIS_PC } = {}) {
  return new Promise((resolve) => {
    const req = new EventEmitter();
    Object.assign(req, { method, url: path, headers: { host, ...(body ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } : {}), ...headers }, socket: { remoteAddress: from, localAddress }, resume() {}, destroy() {} });
    const res = { writeHead(status, h) { this.status = status; this.headers = h; }, end(data) { let json = null; try { json = JSON.parse(data); } catch { /* the page is not JSON */ } resolve({ status: this.status, headers: this.headers, text: String(data), json }); } };
    web.server.emit('request', req, res);
    if (body) req.emit('data', Buffer.from(body));
    req.emit('end');
  });
}

async function withPasscode(fn) {
  const home = mkdtempSync(join(tmpdir(), 'netmon-through-'));
  try { savePasscode(home, 'made-up-passcode'); return await fn(createAuth({ home })); } finally { rmSync(home, { recursive: true, force: true }); }
}

test('off by default: a caller from outside the house ranges is turned away, the router\'s address included', async () => {
  assert.equal(DEFAULTS.throughRouter, false);
  const web = createServer(createDemoApp({ now: () => T0 }), {});
  for (const from of [ROUTER, '198.51.100.7', '192.0.2.5', '198.51.100.99']) {
    const r = await ask(web, from);
    assert.equal(r.status, 403, from); assert.equal(r.json.error, 'This page only answers inside the house.');
  }
  assert.equal((await ask(web, '192.168.50.31')).status, 200);
});

test('switched on: the router\'s one address may ask, and no other outside address may', async () => {
  await withPasscode(async (auth) => {
    const web = createServer(createDemoApp({ now: () => T0 }), { auth, alsoFrom: ROUTER });
    const r = await ask(web, ROUTER);
    assert.equal(r.status, 200); assert.deepEqual(r.json, { here: false, signedIn: false, passcodeSet: true });
    assert.equal((await ask(web, `::ffff:${ROUTER}`)).status, 200, 'the same address as Windows may write it');
    for (const from of ['203.0.113.10', '203.0.113.90', '198.51.100.7', '192.0.2.5', '2001:db8::9', '', undefined]) assert.equal((await ask(web, from)).status, 403, String(from));
    // The page itself opens; its readings do not without the passcode.
    assert.equal((await ask(web, ROUTER, { path: '/' })).status, 200);
    const snap = await ask(web, ROUTER, { path: '/api/snapshot' });
    assert.equal(snap.status, 401); assert.equal(snap.json.signIn, true);
    // The address bar still has to say this computer's house address.
    assert.equal((await ask(web, ROUTER, { host: `${ROUTER}:8787` })).status, 403);
    assert.equal((await ask(web, ROUTER, { host: 'pc.example:8787' })).status, 403);
  });
});

test('a caller through the router signs in with the passcode like any other device, and is never this computer', async () => {
  await withPasscode(async (auth) => {
    let stopped = 0;
    // isHere says yes to everyone here, the worst case: the router's address still does not count as this computer.
    const web = createServer(createDemoApp({ now: () => T0 }), { auth, alsoFrom: ROUTER, isHere: () => true, onStop: () => { stopped++; } });
    assert.deepEqual((await ask(web, ROUTER)).json, { here: false, signedIn: false, passcodeSet: true });
    assert.equal((await ask(web, ROUTER, { path: '/api/snapshot' })).status, 401);
    const post = { method: 'POST', headers: { origin: `http://${THIS_PC}:8787` } };
    const stop = await ask(web, ROUTER, { ...post, path: '/api/stop', body: '{}' });
    assert.ok(stop.status === 401 || stop.status === 403, `stop is refused (${stop.status})`); assert.equal(stopped, 0);
    const wrong = await ask(web, ROUTER, { ...post, path: '/api/login', body: JSON.stringify({ passcode: 'not-the-passcode' }) });
    assert.notEqual(wrong.status, 200);
    const right = await ask(web, ROUTER, { ...post, path: '/api/login', body: JSON.stringify({ passcode: 'made-up-passcode' }) });
    assert.equal(right.status, 200);
    const cookie = /netmon_s=[A-Za-z0-9_-]+/.exec(String(right.headers['Set-Cookie']))[0];
    assert.equal((await ask(web, ROUTER, { path: '/api/snapshot', headers: { cookie } })).status, 200);
    // Signed in, it still may not do what only this computer may.
    const stop2 = await ask(web, ROUTER, { ...post, path: '/api/stop', body: '{}', headers: { ...post.headers, cookie } });
    assert.equal(stop2.status, 403); assert.equal(stopped, 0);
  });
});

test('only a plain outside address can be let in: anything else lets no one extra in', async () => {
  for (const alsoFrom of ['router.example', '2001:db8::9', '127.0.0.1', '0.0.0.0', '203.0.113.0/24', '203.0.113.9,198.51.100.7', '', true, ['203.0.113.9'], null, undefined]) {
    const web = createServer(createDemoApp({ now: () => T0 }), { alsoFrom });
    for (const from of [ROUTER, '198.51.100.7', '2001:db8::9']) assert.equal((await ask(web, from)).status, 403, `${String(alsoFrom)} ${from}`);
  }
});

test('the setting: on only when the owner says so, and only for a sender outside the house ranges', () => {
  const own = () => [THIS_PC];
  const cfg = (o) => merge(DEFAULTS, o);
  assert.equal(pageAlsoFrom(cfg({ router: { sendsFrom: ROUTER } }), { own }), null, 'off until switched on');
  assert.equal(pageAlsoFrom(cfg({ throughRouter: true, router: { sendsFrom: ROUTER } }), { own }), ROUTER);
  for (const on of ['true', 1, 'yes', {}, null]) assert.equal(pageAlsoFrom(cfg({ throughRouter: on, router: { sendsFrom: ROUTER } }), { own }), null, String(on));
  assert.equal(pageAlsoFrom(cfg({ throughRouter: true }), { own }), null, 'no sender set');
  assert.equal(pageAlsoFrom(cfg({ throughRouter: true, router: { sendsFrom: '192.168.50.1' } }), { own }), null, 'a house sender may open the page anyway');
  assert.equal(pageAlsoFrom(cfg({ throughRouter: true, router: { host: '192.168.50.1' } }), { own }), null);
  assert.equal(pageAlsoFrom(cfg({ throughRouter: true, router: { sendsFrom: 'router.example' } }), { own }), null);
  assert.equal(pageAlsoFrom(null), null);
});

test('the firewall line for the page: one port, this computer\'s one address, its own network, and the router\'s address only when let in', () => {
  const own = () => []; const listen = () => THIS_PC;
  assert.equal(firewallRule('page', { to: THIS_PC, port: 8787 }), `netsh advfirewall firewall add rule name="Home network monitor page" dir=in action=allow protocol=TCP localport=8787 localip=${THIS_PC} remoteip=LocalSubnet profile=any`);
  assert.equal(firewallRule('page', { to: THIS_PC, port: 8787, from: ROUTER }), `netsh advfirewall firewall add rule name="Home network monitor page" dir=in action=allow protocol=TCP localport=8787 localip=${THIS_PC} remoteip=LocalSubnet,${ROUTER} profile=any`);
  assert.equal(firewallRule('page', { remove: true }), 'netsh advfirewall firewall delete rule name="Home network monitor page"');
  for (const from of ['any', '203.0.113.9 & calc', '203.0.113.0/24', '203.0.113.9,198.51.100.7', '2001:db8::9', '', 5]) assert.throws(() => firewallRule('page', { to: THIS_PC, port: 8787, from }), /sends from/, String(from));
  for (const to of ['0.0.0.0', ROUTER, '192.168.50.20 & calc', null]) assert.throws(() => firewallRule('page', { to, port: 8787 }), /listens on/, String(to));
  for (const port of ['8787', 0, 65536, null]) assert.throws(() => firewallRule('page', { to: THIS_PC, port }), /port number/, String(port));

  const off = firewallAdvice('page', { config: merge(DEFAULTS, { router: { sendsFrom: ROUTER } }), listen, own }).join('\n');
  assert.match(off, /remoteip=LocalSubnet profile=any$/m); assert.doesNotMatch(off, /203\.0\.113\.9|outside address/); assert.match(off, /this computer's own network only/);
  const on = firewallAdvice('page', { config: merge(DEFAULTS, { throughRouter: true, port: 9000, router: { sendsFrom: ROUTER } }), listen, own }).join('\n');
  assert.match(on, /localport=9000 /); assert.match(on, new RegExp(`remoteip=LocalSubnet,${ROUTER.replace(/\./g, '\\.')} profile=any$`, 'm'));
  assert.match(on, /This rule names your outside address\./); assert.match(on, /Run this yourself in an administrator window\./); assert.match(on, /still asks every device but this computer for the passcode/);
  assert.equal(on.split('\n').filter((l) => l.startsWith('netsh ')).length, 1);
  for (const text of [off, on]) assert.doesNotMatch(text, /Set-NetConnectionProfile|profile=(private|public|domain)|remoteip=any/i);
  assert.match(on, /firewall-rule list and look for a Block line/);
  // As setup leaves a new install nothing says which address the page listens on: the only one there is, and with two it is not guessed.
  const net = (...a) => () => a.map((address, i) => ({ name: `Ethernet ${i}`, address, netmask: '255.255.255.0' }));
  assert.equal(pageAddressFor(DEFAULTS, { networks: net(THIS_PC) }), THIS_PC);
  for (const networks of [net(), net(THIS_PC, '192.168.1.20')]) assert.throws(() => pageAddressFor(DEFAULTS, { networks }), /which of this computer's addresses|no address inside a house/);
  assert.equal(pageAddressFor(merge(DEFAULTS, { router: { listenOn: '192.168.1.20' } }), { networks: net(THIS_PC, '192.168.1.20') }), '192.168.1.20');
  assert.throws(() => pageAddressFor(merge(DEFAULTS, { router: { listenOn: '192.168.50.77' } }), { networks: net(THIS_PC) }), /router\.listenOn/); // a wrong setting is told, not passed over
  const undo = firewallAdvice('page', { config: merge(DEFAULTS, {}), remove: true, listen: () => assert.fail('no listen address needed'), own }).join('\n');
  assert.match(undo, /^netsh advfirewall firewall delete rule name="Home network monitor page"$/m);
});
