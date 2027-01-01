// Safer settings. Made-up values only: sample-house addresses, documentation addresses and made-up- secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import net from 'node:net';
import dgram from 'node:dgram';
import dns from 'node:dns';
// Namespace imports, so a function that does not exist yet fails its own test and not the whole file.
import * as C from '../src/config.js';
import * as U from '../src/util.js';
import * as H from './helpers/fake-router.js';
import * as W from '../src/sources/router-http.js';
import * as S from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';

const { DEFAULTS, merge, loadConfig, senderOf, senderProblem, senderNote, listenAddressFor, routerSide, ownNetworks, ownAddresses, webProblem, dialFrom, pushOptions, NO_ROUTER_SIDE } = C;
const { isHouseAddress, isSenderAddress, isRouterAddress, onSameNetwork, listenProblem } = U;
const { startFakeRouter, tlsSkip, LOOPBACK_NET } = H;
const { RouterWebSource, request } = W;
const { readSecret } = S;

const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const tempHome = (saved) => { const home = mkdtempSync(join(tmpdir(), 'netmon-cfg-')); writeFileSync(join(home, 'config.json'), JSON.stringify(saved)); return home; };
const waysOf = (app) => Object.fromEntries(app.snapshot().router.ways.map((w) => [w.id, w]));
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };

test('the example settings are never weaker than the defaults', () => {
  const ex = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  const c = merge(DEFAULTS, ex);
  assert.equal(c.router.web.https, true); assert.equal(c.router.web.port, 8443); assert.equal('allowPlainHttp' in c.router.web, false);
  assert.equal(c.bind, '127.0.0.1'); assert.equal('plain' in c.router.push, false);
  assert.equal(JSON.stringify(ex).match(/"(token|password|passcode|pin|key)":\s*"[^"]/i), null);
});

test('a plain HTTP sign-in is refused always, and so is a public router address', async () => {
  const realConnect = net.connect; const realTls = tls.connect; const toPort80 = []; let tlsCalls = 0;
  net.connect = (...a) => { const o = a[0]; if ((o && typeof o === 'object' ? Number(o.port) : Number(o)) === 80) toPort80.push(o); return realConnect.apply(net, a); };
  const homes = [];
  const refused = async (config) => {
    const spy = { started: false, start() { spy.started = true; }, stop() { return Promise.resolve(); } };
    const app = createApp({ config, store: new Store(), sources: { routerWeb: spy }, secrets: { read: () => 'made-up-pass-1', has: () => true } });
    try { await app.start(); return { started: spy.started, web: waysOf(app).web }; } finally { await app.stop(); }
  };
  try {
    // https off, with an old allowPlainHttp: true saved beside it, which loading drops
    const home = tempHome({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true, https: false, allowPlainHttp: true } } }); homes.push(home);
    const loaded = loadConfig({ home });
    assert.equal('allowPlainHttp' in loaded.router.web, false);
    let r = await refused(loaded);
    assert.equal(r.started, false); assert.equal(r.web.state, 'error'); assert.match(r.web.note, /unprotected/);
    assert.equal(webProblem(loaded), r.web.note);
    // a public router address
    const pub = cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '203.0.113.9', web: { enabled: true } } });
    r = await refused(pub);
    assert.equal(r.started, false); assert.equal(r.web.state, 'error'); assert.match(r.web.note, /not a house address/);
    assert.equal(webProblem(pub), r.web.note);
    // https on, but the plain port
    const p80 = cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true, https: true, port: 80 } } });
    r = await refused(p80);
    assert.equal(r.started, false); assert.equal(r.web.state, 'error'); assert.match(r.web.note, /plain port/);
    assert.equal(webProblem(p80), r.web.note);
    assert.equal(toPort80.length, 0); // nothing of any kind was opened to the plain port (W6)
    // the lowest layer: no from-address, no socket (X1, X5)
    tls.connect = (...a) => { tlsCalls++; return realTls.apply(tls, a); };
    await assert.rejects(request({ host: '192.168.50.1', port: 8443, pin: 'ab'.repeat(32), path: '/login.cgi', method: 'POST', body: 'x=1' }), /connect from is missing/);
    await assert.rejects(request({ host: '192.168.50.1', port: 8443, pin: 'ab'.repeat(32), path: '/login.cgi', localAddress: 'router.example' }), /connect from is missing/);
    assert.equal(tlsCalls, 0);
    // the stand-in's address gets through by the injected check and by nothing else
    assert.match(webProblem(cfg({ router: { host: '127.0.0.1' } })), /not a house address/);
    assert.equal(webProblem(cfg({ router: { host: '127.0.0.1' } }), { houseAddress: () => true }), null);
  } finally {
    net.connect = realConnect; tls.connect = realTls;
    for (const h of homes) rmSync(h, { recursive: true, force: true });
  }
});

test('the reader asks for its from-address before every connection and opens nothing without one', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  const realTls = tls.connect; const seen = [];
  tls.connect = (...a) => { seen.push(a[0]); return realTls.apply(tls, a); };
  let current = '127.0.0.1';
  const src = new RouterWebSource({ host: r.host, port: r.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => current });
  const errors = []; src.onError = (e) => errors.push(e);
  try {
    const first = await src.poll();
    assert.ok(first); assert.equal(first.clients.length, 3); assert.equal(r.loginAttempts, 1);
    assert.ok(seen.length >= 2); for (const o of seen) assert.equal(o.localAddress, '127.0.0.1');
    current = null;
    const before = r.requests.length; const calls = seen.length;
    assert.equal(await src.poll(), null);
    assert.equal(r.requests.length, before); assert.equal(seen.length, calls);
    assert.equal(errors.length, 1); assert.equal(errors[0].kind, 'link'); assert.equal(errors[0].message, NO_ROUTER_SIDE);
    assert.ok(src.token); // the session is kept for when the address is back
    current = '127.0.0.1';
    assert.ok(await src.poll());
    assert.equal(r.loginAttempts, 1);
  } finally { await src.stop(); tls.connect = realTls; await r.stop(); }
});

test('the app signs in through a real web reader against the stand-in, and a wrong password never shows', { skip: tlsSkip() }, async () => {
  for (const [password, want] of [['made-up-pass-1', 'ok'], ['made-up-wrong', 'error']]) {
    const r = await startFakeRouter();
    const app = createApp({ // the sign-in guard keeps its record in the data folder, so this one gets a folder of its own
      config: { ...cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: r.host, web: { enabled: true, port: r.port, pin: r.fingerprint256 } } }), home: mkdtempSync(join(tmpdir(), 'app-home-')) },
      store: new Store(), networks: () => [LOOPBACK_NET], houseAddress: () => true,
      secrets: { read: (n) => (n === 'router-login' ? password : null), has: () => true },
    });
    try {
      await app.start();
      await waitFor(() => waysOf(app).web.state !== 'waiting');
      const web = waysOf(app).web;
      assert.equal(web.state, want);
      assert.equal(r.loginAttempts, 1);
      assert.equal(String(web.note).includes(password), false);
    } finally { await app.stop(); await r.stop(); }
  }
});

test('isHouseAddress', () => { for (const a of ['192.168.50.1', '10.0.0.1', '172.16.0.1', 'fd00::1']) assert.equal(isHouseAddress(a), true); for (const a of ['203.0.113.9', '172.32.0.1', '127.0.0.1', '::1', 'router.example', '']) assert.equal(isHouseAddress(a), false); });

test('where the router sends from is its own setting, and an outside address is allowed there and nowhere else', () => {
  for (const a of ['203.0.113.9', '192.168.1.64', '198.51.100.255']) assert.equal(isSenderAddress(a), true);
  for (const a of ['127.0.0.1', '127.1', '127.9.9.9', '0.0.0.0', '0.0.0.1', '255.255.255.255', '224.0.0.1', '240.0.0.1', '169.254.0.1', '1', '1.2.3', '203.0.113.009', '203.0.113.9\n', ' 203.0.113.9', '....', ':::', '::1', '::', 'ff02::1', '2001:db8::9', '::ffff:203.0.113.9', 'router.example', '', '203.0.113.9 & calc', '203.0.113.0/24']) assert.equal(isSenderAddress(a), false);
  const own = () => ['192.168.1.20'];
  assert.equal(senderOf(cfg({ router: { host: '192.168.50.1' } }), { own }), '192.168.50.1');
  assert.equal(senderOf(cfg({ router: { host: null, sendsFrom: '203.0.113.9' } }), { own }), '203.0.113.9');
  assert.equal(senderOf(cfg({ router: { host: '203.0.113.9' } }), { own }), null); // a public address in the dialled setting is not quietly reused as the sender
  for (const bad of ['2001:db8::9', '127.0.0.1', 'router.example', '192.168.1.20']) assert.equal(senderOf(cfg({ router: { host: '192.168.50.1', sendsFrom: bad } }), { own }), null); // set but not acceptable: nothing is used in its place (V5)
  assert.match(senderProblem(cfg({ router: { host: '192.168.50.1', sendsFrom: '127.0.0.1' } })), /needs setting again/);
});

const NETS = [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }, { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }];

test('the page listens on this computer\'s one house address when the settings do not say which, and does not choose between two', () => {
  const one = [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }]; const two = [...one, { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }];
  const page = (over, nets) => C.pageAddressFor(merge(DEFAULTS, over), { networks: () => nets });
  assert.throws(() => listenAddressFor(merge(DEFAULTS, {}), { networks: () => one })); // a new install: nothing says which, and the router's messages still wait to be told
  assert.equal(page({}, one), '192.168.1.20'); assert.equal(page({ router: { host: '192.168.50.1' } }, one), '192.168.1.20');
  assert.throws(() => page({}, two), /could not work out which of this computer's addresses \(192\.168\.1\.20, 192\.168\.50\.20\) the phones/); assert.throws(() => page({}, []));
  assert.equal(page({ gateway: { host: '192.168.50.1' } }, two), '192.168.50.20');
});

// Every listenAddressFor and routerSide call made by the tests below, so that the no-socket test can make them all again under its spies.
const LISTEN_CALLS = [];
const track = (fn) => (...a) => { LISTEN_CALLS.push(() => fn(...a)); return fn(...a); };
const listen = (...a) => track(listenAddressFor)(...a);
const side = (...a) => track(routerSide)(...a);

test('the listeners use this computer\'s address on the gateway\'s network when the sender is an outside address', () => {
  const networks = () => NETS;
  assert.equal(listen(cfg({ gateway: { host: '192.168.1.254' }, router: { sendsFrom: '203.0.113.9' } }), { networks }), '192.168.1.20');
  assert.throws(() => listen(cfg({ gateway: { host: null }, router: { sendsFrom: '203.0.113.9' } }), { networks }), /router\.listenOn/);
  assert.throws(() => listen(cfg({ router: { sendsFrom: '203.0.113.9', listenOn: '198.51.100.7' } }), { networks }), /router\.listenOn/); // a named address that is not this computer's own
});

test('with the PC on two networks the listeners take the address on the router\'s network, and nothing when that adapter is gone', () => {
  const both = () => NETS, cableOnly = () => NETS.slice(0, 1);
  const c = cfg({ gateway: { host: 'auto' }, router: { host: '192.168.50.1' } });
  assert.equal(listen(c, { networks: both }), '192.168.50.20'); // never the cable's address
  assert.equal(side(c, { networks: both }), '192.168.50.20');
  assert.throws(() => listen(c, { networks: cableOnly }), /no address on the router's network/);
  assert.equal(side(c, { networks: cableOnly }), null);
  assert.equal(side(cfg({ router: { host: '203.0.113.9' } }), { networks: both }), null); // a public address never has a side
  assert.equal(side(cfg({ router: { host: null } }), { networks: both }), null);
  assert.equal(side(cfg({ router: { host: '192.168.1.64' } }), { networks: both }), '192.168.1.20'); // first kind of house: the router's outside is on the cable's network
  assert.match(senderNote(cfg({ router: { host: '192.168.50.1', sendsFrom: '203.0.113.9' } }), { networks: both }), /router-sender --clear/);
  assert.equal(senderNote(cfg({ router: { host: null, sendsFrom: '203.0.113.9' } }), { networks: both }), null);
});

test('an adapter\'s own mask decides what is on its network', () => {
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.200', '255.255.255.0'), true);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.200', '255.255.255.128'), false);
  assert.equal(onSameNetwork('192.168.1.20', '192.168.50.1', '255.255.255.0'), false);
  assert.equal(onSameNetwork('192.168.1.20', '192.168.50.1', '255.255.0.0'), true);
  for (const bad of [['192.168.50.1', 'router.example', '255.255.255.0'], ['192.168.50.1', '192.168.50.2', ''], ['192.168.50.1', '192.168.50.2', '0.0.0.0'], ['192.168.50.1', '192.168.50.2', undefined]]) assert.equal(onSameNetwork(...bad), false); // a missing or all-open mask matches nothing
});

test('with the gateway set to follow the adapter, the listeners use the named adapter and never a route or a name', () => {
  const networks = () => [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }, { name: 'Ethernet 2', address: '192.168.1.21', netmask: '255.255.255.0' }];
  const adapterAddress = (name) => ({ 'Ethernet 2': '192.168.1.21' })[name];
  assert.equal(listen(cfg({ gateway: { host: 'auto' }, pc: { adapter: 'Ethernet 2' }, router: { sendsFrom: '203.0.113.9' } }), { networks, adapterAddress }), '192.168.1.21'); // the named one, not the first
  assert.throws(() => listen(cfg({ gateway: { host: 'auto' }, pc: { adapter: null }, router: { sendsFrom: '203.0.113.9' } }), { networks, adapterAddress }), /router\.listenOn/);
  assert.throws(() => listen(cfg({ gateway: { host: 'gateway.example' }, router: { sendsFrom: '203.0.113.9' } }), { networks, adapterAddress }), /router\.listenOn/);
});

test('two of this computer\'s networks that both hold the address: the narrower one wins, and a tie is no answer', () => {
  const wide = { name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.0.0' }, narrow = { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' };
  const c = cfg({ gateway: { host: 'auto' }, router: { host: '192.168.50.1' } });
  assert.equal(side(c, { networks: () => [wide, narrow] }), '192.168.50.20');
  assert.equal(listen(c, { networks: () => [wide, narrow] }), '192.168.50.20');
  const twin = [{ name: 'Ethernet', address: '192.168.50.30', netmask: '255.255.255.0' }, narrow];
  assert.equal(side(c, { networks: () => twin }), null);
  assert.throws(() => listen(c, { networks: () => twin }), /no address on the router's network/); // (X3)
});

test('a listen address left over from the pass-through set-up is refused once the sender is on the router\'s network', () => {
  const networks = () => NETS, c = cfg({ router: { host: '192.168.50.1', listenOn: '192.168.1.20' } });
  assert.throws(() => listen(c, { networks }), /not on the router's network/);
  assert.match(senderNote(c, { networks }), /not on the router's network/);
  assert.equal(listen(cfg({ router: { host: '192.168.50.1', listenOn: '192.168.50.20' } }), { networks }), '192.168.50.20'); // (X4)
});

test('only a private IPv4 address is ever a router to dial', () => {
  for (const no of ['fd00::1', 'fe80::1', '169.254.3.4', '0.0.0.0', '192.168.050.1', 'router.example', '203.0.113.9']) assert.equal(isRouterAddress(no), false);
  for (const yes of ['192.168.50.1', '10.0.0.1', '172.16.0.1']) assert.equal(isRouterAddress(yes), true);
  assert.equal(side(cfg({ router: { host: 'fd00::1' } }), { networks: () => NETS }), null); // (X18)
  assert.equal(senderOf(cfg({ router: { host: 'fd00::1' } }), { own: () => [] }), null); assert.equal(senderOf(cfg({ router: { host: '169.254.3.4' } }), { own: () => [] }), null); // nor is anything else ever taken as the sender in its place
});

test('one helper answers "may I dial, and from where", and one answers "is this an address to listen on"', () => {
  const networks = () => NETS, c = cfg({ router: { host: '192.168.50.1' } });
  assert.deepEqual(dialFrom(c, { networks }), { from: '192.168.50.20' });
  assert.deepEqual(dialFrom(c, { networks: () => NETS.slice(0, 1) }), { stop: NO_ROUTER_SIDE });
  assert.match(dialFrom(cfg({ router: { host: '192.168.50.1', web: { https: false } } }), { networks: () => NETS.slice(0, 1) }).stop, /unprotected/); // the settings problem is said first, link or no link
  assert.match(dialFrom(cfg({ router: { host: '203.0.113.9' } }), { networks }).stop, /not a house address/);
  assert.deepEqual(dialFrom(cfg({ router: { host: '127.0.0.1' } }), { networks: () => [LOOPBACK_NET], houseAddress: () => true }), { from: '127.0.0.1' }); // how tests admit the stand-in
  assert.equal(listenProblem('192.168.1.20'), null); assert.equal(listenProblem('127.0.0.1', () => true), null);
  for (const [bind, why] of [['', 'missing'], [null, 'missing'], ['0.0.0.0', 'every-address'], ['::', 'every-address'], ['203.0.113.9', 'not-house'], ['router.example', 'not-house'], ['127.0.0.1', 'not-house']]) assert.equal(listenProblem(bind), why);
});

test('working out the listen address opens no socket and looks up no name', () => {
  assert.ok(LISTEN_CALLS.length >= 20); // every call made above
  const real = { createSocket: dgram.createSocket, connect: net.connect, lookup: dns.lookup }; let calls = 0;
  dgram.createSocket = (...a) => { calls++; return real.createSocket.apply(dgram, a); };
  net.connect = (...a) => { calls++; return real.connect.apply(net, a); };
  dns.lookup = (...a) => { calls++; return real.lookup.apply(dns, a); };
  try { for (const call of LISTEN_CALLS) { try { call(); } catch { /* the throwing ones throw again; only sockets are counted */ } } } finally { Object.assign(dgram, { createSocket: real.createSocket }); net.connect = real.connect; dns.lookup = real.lookup; }
  assert.equal(calls, 0);
  // A spy on a module's default export cannot catch a named import, so the source itself is read too.
  for (const f of ['../src/config.js', '../src/util.js']) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /(from|import\(|require\()\s*['"](node:)?(net|dgram|dns|dns\/promises)['"]/, f);
  }
});

test('an address on a virtual adapter is not one of this computer\'s own', () => {
  const list = {
    'vEthernet (WSL)': [{ address: '192.168.50.9', netmask: '255.255.240.0', family: 'IPv4', internal: false }],
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }, { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false }],
    lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
  };
  assert.deepEqual(ownNetworks(list), [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }]);
  assert.deepEqual(ownAddresses(list), ['192.168.1.20']);
});

test('router-sender never repeats the address', async () => {
  const { routerSender } = await import('../src/router-sender.js');
  const own = () => ['192.168.1.20'];
  const run = async ({ answers, mode = 'set', saved = null }) => {
    const printed = []; const saves = []; const q = [...answers];
    await routerSender({ config: cfg({ router: { host: null, sendsFrom: saved } }), mode, ask: async () => q.shift(), print: (l) => printed.push(l), save: (p) => saves.push(p), own });
    return { text: printed.join('\n'), saves };
  };
  let r = await run({ answers: ['203.0.113.9', '203.0.113.9'] });
  assert.deepEqual(r.saves, [{ router: { sendsFrom: '203.0.113.9' } }]);
  assert.equal(r.text.includes('203.0.113'), false); assert.match(r.text, /outside address/);
  assert.doesNotMatch(r.text, /remove it first/); // nothing was replaced
  r = await run({ answers: ['192.168.50.1', '192.168.50.1'] });
  assert.deepEqual(r.saves, [{ router: { sendsFrom: '192.168.50.1' } }]); assert.match(r.text, /house address/); assert.equal(r.text.includes('192.168.50'), false);
  for (const answers of [['203.0.113.9', '203.0.113.8'], ['router.example', 'router.example'], ['127.0.0.1', '127.0.0.1'], ['192.168.1.20', '192.168.1.20']]) {
    r = await run({ answers });
    assert.deepEqual(r.saves, [], answers[0]); assert.ok(r.text.length > 0);
    for (const typed of answers) assert.equal(r.text.includes(typed), false, typed);
  }
  r = await run({ mode: 'check', answers: ['203.0.113.9'], saved: '203.0.113.9' });
  assert.match(r.text, /Same/); assert.doesNotMatch(r.text, /\d/); assert.deepEqual(r.saves, []);
  r = await run({ mode: 'check', answers: ['198.51.100.7'], saved: '203.0.113.9' });
  assert.match(r.text, /Different/); assert.doesNotMatch(r.text, /\d/); assert.deepEqual(r.saves, []);
  r = await run({ answers: ['198.51.100.7', '198.51.100.7'], saved: '203.0.113.9' });
  assert.deepEqual(r.saves, [{ router: { sendsFrom: '198.51.100.7' } }]); assert.match(r.text, /remove it first/); assert.equal(r.text.includes('198.51.100'), false); assert.equal(r.text.includes('203.0.113'), false);
  r = await run({ mode: 'clear', answers: [], saved: '203.0.113.9' });
  assert.deepEqual(r.saves, [{ router: { sendsFrom: null } }]); assert.match(r.text, /remove it first/); assert.equal(r.text.includes('203.0.113'), false);
});

test('an old syslog bind setting is ignored and said so', async () => {
  const home = tempHome({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', syslog: { enabled: false, bind: '0.0.0.0' } } });
  try {
    const c = loadConfig({ home });
    assert.equal('bind' in c.router.syslog, false); assert.equal('bind' in DEFAULTS.router.syslog, false);
    const app = createApp({ config: c, store: new Store(), secrets: { read: () => null, has: () => false } });
    try { await app.start(); assert.match(waysOf(app).syslog.note, /no longer used/); assert.match(waysOf(app).syslog.note, /router\.listenOn/); } finally { await app.stop(); }
    // switched on, with a stand-in listener: the note stays beside the listener's own words
    const log = { start() { return Promise.resolve(); }, stop() {} };
    const on = createApp({ config: { ...c, router: { ...c.router, syslog: { ...c.router.syslog, enabled: true } } }, store: new Store(), sources: { syslog: log }, networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: () => null, has: () => false } });
    try { await on.start(); assert.equal(waysOf(on).syslog.state, 'waiting'); assert.match(waysOf(on).syslog.note, /no longer used/); } finally { await on.stop(); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the push key is not kept in the settings file, and a short key is not a key', () => {
  assert.equal('token' in DEFAULTS.router.push, false);
  assert.deepEqual(DEFAULTS.router.push, { enabled: false, port: 8788 });
  assert.equal(DEFAULTS.router.sendsFrom, null); assert.equal(DEFAULTS.router.listenOn, null);
  let current = 'made-up-short';
  const secrets = { read: () => current, has: () => current !== null };
  const c = cfg({ router: { host: '192.168.50.1', push: { enabled: true } } });
  assert.equal(pushOptions(c, secrets), null);
  const KEY = `made-up-${'k'.repeat(35)}`; assert.equal(KEY.length, 43);
  current = KEY;
  const p = pushOptions(c, secrets);
  assert.equal(typeof p.getKey, 'function'); assert.equal(p.from, '192.168.50.1'); assert.equal(p.port, 8788);
  assert.equal('key' in p, false); assert.equal('token' in p, false);
  assert.equal(p.getKey(), KEY);
  current = null;
  assert.equal(p.getKey(), null); // read again at every call, so forgetting the key stops the feed at once
  assert.equal(pushOptions(cfg({ router: { host: '192.168.50.1', push: { enabled: true, token: KEY } } }), { read: () => null, has: () => false }), null);
  assert.equal(pushOptions(cfg({ router: { host: '192.168.50.1', push: { enabled: false } } }), { read: () => KEY, has: () => true }), null);
});

test('on Windows a saved secret cannot be replaced by an environment variable', () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-sec-'));
  try {
    assert.equal(readSecret(home, 'router-login', { platform: 'win32', env: { NETMON_ROUTER_LOGIN: 'made-up-x' } }), null);
    assert.equal(readSecret(home, 'router-login', { platform: 'linux', env: { NETMON_ROUTER_LOGIN: 'made-up-x' } }), 'made-up-x'); // off Windows, where the tests run, it still works
    assert.equal(S.hasSecret(home, 'router-login', { platform: 'win32', env: { NETMON_ROUTER_LOGIN: 'made-up-x' } }), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- more on safer settings ----

test('onSameNetwork takes only strictly written addresses and a mask of ones then zeros', () => {
  assert.equal(onSameNetwork('192.168.050.1', '192.168.50.2', '255.255.255.0'), false); // a leading zero
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '255.255.255.00'), false);
  assert.equal(onSameNetwork(['192.168.50.1'], '192.168.50.2', '255.255.255.0'), false); // not a string
  assert.equal(onSameNetwork('192.168.50.1', ['192.168.50.2'], '255.255.255.0'), false);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', ['255.255.255.0']), false);
  assert.equal(onSameNetwork(' 192.168.50.1', '192.168.50.2', '255.255.255.0'), false);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '255.0.255.0'), false); // not contiguous
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '0.255.255.255'), false);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '255.255.255.1'), false);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '0.0.0.0'), false);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.2', '255.255.255.255'), false); // a one-address mask: only equal addresses match
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.1', '255.255.255.255'), true);
  assert.equal(onSameNetwork('192.168.50.1', '192.168.50.200', '255.255.255.0'), true);
  assert.equal(onSameNetwork('192.168.50.3', '192.168.1.1', '255.255.0.0'), true);
  assert.equal(onSameNetwork('127.0.0.1', '127.9.9.9', '255.0.0.0'), true); // a wide mask joins addresses that differ in the second number
  assert.equal(onSameNetwork('127.0.0.1', '127.0.0.1', '255.0.0.0'), true);
});

test('this computer\'s own networks are private IPv4 only, never a self-assigned 169.254 address', () => {
  const list = {
    'Ethernet 3': [{ address: '169.254.3.4', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  };
  assert.deepEqual(ownNetworks(list), [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }]);
});

test('an unbound or broadcast address to connect from is refused before any socket', async () => {
  const realTls = tls.connect; let tlsCalls = 0;
  tls.connect = (...a) => { tlsCalls++; return realTls.apply(tls, a); };
  try {
    for (const from of ['0.0.0.0', '0.1.2.3', '224.0.0.1', '240.0.0.1', '255.255.255.255']) {
      await assert.rejects(request({ host: '192.168.50.1', port: 8443, pin: 'ab'.repeat(32), path: '/login.cgi', localAddress: from }), /^Error: The address to connect from is missing\.$/);
    }
  } finally { tls.connect = realTls; }
  assert.equal(tlsCalls, 0);
});

test('isHouseAddress takes only a well-formed IPv6 address', () => {
  for (const a of ['fd00::1', 'fe80::1', 'fd00:0:0:0:0:0:0:1', 'fd00:1:2:3:4:5:6::', 'fc00::']) assert.equal(isHouseAddress(a), true, a);
  for (const a of ['fd00:1:2', 'fd00::1::2', 'fd00:::1', 'fd00::1%eth0', '[fd00::1]', 'fd00::12345', 'fd00:1:2:3:4:5:6:7:8', 'fd00:1:2:3:4:5:6:7::', 'fd00::192.168.50.1', 'fe80::1%7', ' fd00::1', 'fd00::1\n']) assert.equal(isHouseAddress(a), false, a);
});

/**
 * A relay on 127.0.0.1 in front of the stand-in that cuts both sides once `cutAfter` bytes of the router's answers have
 * come back, or, when `cutAfterMs` is given, that long after the connection opened.
 */
async function cuttingRelay(target, cutAfter, cutAfterMs = 0) {
  const pairs = new Set();
  const server = net.createServer((client) => {
    const up = net.connect({ host: '127.0.0.1', port: target });
    pairs.add(client); pairs.add(up);
    let back = 0;
    if (cutAfterMs) { const t = setTimeout(() => { up.destroy(); client.destroy(); }, cutAfterMs); client.on('close', () => clearTimeout(t)); }
    client.on('error', () => {}); up.on('error', () => {});
    client.on('data', (d) => up.write(d));
    up.on('data', (d) => {
      back += d.length;
      if (back >= cutAfter) { up.destroy(); client.destroy(); return; }
      client.write(d);
    });
    client.on('close', () => up.destroy()); up.on('close', () => client.destroy());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => { for (const s of pairs) s.destroy(); server.close(() => r()); }) };
}
const within = (p, ms) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('still waiting')), ms); })]).finally(() => clearTimeout(t)); };

test('an answer the router cuts off part-way is an error, and the reader is free to read again', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); let relay = null; let src = null;
  try {
    r.set({ data: 'huge' });
    const login = await request({ host: r.host, port: r.port, pin: r.fingerprint256, path: '/login.cgi', method: 'POST', localAddress: '127.0.0.1',
      body: `login_authorization=${encodeURIComponent(Buffer.from('admin:made-up-pass-1').toString('base64'))}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const token = JSON.parse(login.body).asus_token; assert.ok(token);
    relay = await cuttingRelay(r.port, 200 * 1024); // well past the handshake and the headers, well short of the end
    const err = await within(request({ host: '127.0.0.1', port: relay.port, pin: r.fingerprint256, path: '/appGet.cgi', method: 'POST', body: 'hook=x', localAddress: '127.0.0.1', timeoutMs: 1500,
      headers: { Cookie: `asus_token=${token}`, 'Content-Type': 'application/x-www-form-urlencoded' } }).then(() => null, (e) => e), 3000);
    assert.ok(err instanceof Error); assert.notEqual(err.message, 'still waiting');
    assert.doesNotMatch(err.message, /127\.0\.0\.1|\d+\.\d+\.\d+\.\d+/);
    // The reader: the failure comes through onError and the next pass is not blocked.
    src = new RouterWebSource({ host: '127.0.0.1', port: relay.port, pin: r.fingerprint256, getPassword: () => 'made-up-pass-1', from: () => '127.0.0.1' });
    const errors = []; src.onError = (e) => errors.push(e);
    assert.equal(await within(src.poll(), 3000), null);
    assert.equal(errors.length, 1); assert.equal(src.busy, false);
  } finally { if (src) { src.halted = true; src.token = null; } if (relay) await relay.close(); await r.stop(); }
});

test('a connection the router closes before it answers is an error in plain words', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); let relay = null;
  try {
    r.set({ delayMs: 2000 }); // the stand-in holds its answer, so the cut lands after the request went out and before any answer
    relay = await cuttingRelay(r.port, Infinity, 500);
    const err = await within(request({ host: '127.0.0.1', port: relay.port, pin: r.fingerprint256, path: '/login.cgi', method: 'POST', localAddress: '127.0.0.1', timeoutMs: 4000,
      body: `login_authorization=${encodeURIComponent(Buffer.from('admin:made-up-pass-1').toString('base64'))}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).then(() => null, (e) => e), 3000);
    assert.ok(err instanceof Error);
    assert.equal(err.message, 'The router closed the connection before it answered.');
  } finally { if (relay) await relay.close(); await r.stop(); }
});

test('a settings file saved with an invisible mark at its start (Windows PowerShell does this) is read, and saved to, like any other', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cfg-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), '\uFEFF' + JSON.stringify({ port: 8790 }));
  assert.equal(C.loadConfig({ home }).port, 8790);
  C.saveConfig(home, { bind: '0.0.0.0' });
  const c = C.loadConfig({ home }); assert.equal(c.port, 8790); assert.equal(c.bind, '0.0.0.0');
  assert.deepEqual(readdirSync(home), ['config.json']); // saved as a new file and swapped in: no half file, nothing left behind
});

test('demo listens on this computer only, whatever --bind says and whatever bind is saved', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-demo-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  C.saveConfig(home, { bind: '0.0.0.0' });
  assert.equal(C.loadConfig({ home }).bind, '0.0.0.0'); // the saved bind is there, and demo does not read it
  for (const flag of [null, undefined, '0.0.0.0', '::', '192.168.50.20', true]) assert.equal(C.demoListen(flag).bind, '127.0.0.1');
  assert.equal(C.demoListen(null).note, null);
  assert.equal(C.demoListen('0.0.0.0').note, 'The sample page stays on this computer, so --bind is not used.');
  assert.equal(C.demoListen(true).note, C.DEMO_BIND_NOTE);
});
