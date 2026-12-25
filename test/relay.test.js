// A second PC by the router passes its admin-page readings on to the main PC. Made-up values only; every listener here
// is on 127.0.0.1 and nothing connects anywhere else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { relayProblem, relayText, readRelay } from '../src/relay.js';
import { createIngestServer } from '../src/ingest-server.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';

const KEY = 'made-up-key-0123456789abcdefghijklmnop';
const LOOP = '127.0.0.1';
const READING = { clients: [
  { mac: '02:00:00:00:00:01', ip: '192.168.50.21', name: 'Made-up TV', conn: '5 GHz', rssi: -51, online: true },
  { mac: '02:00:00:00:00:02', ip: '192.168.50.22', name: 'Made-up phone', conn: '2.4 GHz', rssi: -60, online: true },
], info: { model: 'Made-up router', cpuPct: 12 }, cpu: null };
const settle = async (ok, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };

test('only an address inside the house, with a port and nothing after it, can be passed to', () => {
  assert.equal(relayProblem('http://192.168.1.67:8788'), null);
  assert.equal(relayProblem('http://192.168.1.67:8788/'), null);
  for (const bad of ['', 'nonsense', 'https://192.168.1.67:8788', 'http://192.168.1.67', 'http://192.168.1.67:8788/api', 'http://192.168.1.67:8788?x=1', 'http://me:pw@192.168.1.67:8788', 'http://203.0.113.5:8788', 'http://example.com:8788']) {
    assert.equal(typeof relayProblem(bad), 'string', bad);
  }
});

test('a passed-on reading is read back as it was sent, and anything else is refused', () => {
  const back = readRelay(relayText(READING));
  assert.deepEqual(back, { clients: READING.clients, info: READING.info });
  for (const bad of ['{}', '[]', '{"relay":2,"clients":[]}', '{"relay":1,"clients":{}}', 'not json', '"text"']) assert.throws(() => readRelay(bad), undefined, bad);
  assert.deepEqual(readRelay('{"relay":1,"clients":[1,null,"x",{"mac":"02:00:00:00:00:01"}],"info":7}'), { clients: [{ mac: '02:00:00:00:00:01' }], info: {} });
  const many = readRelay(JSON.stringify({ relay: 1, clients: Array.from({ length: 600 }, () => ({})), info: {} }));
  assert.equal(many.clients.length, 500); assert.equal(many.truncated, true);
});

test('from the second PC to the main PC: the reading arrives, the gateway is never asked from the second PC, and the page there says it was passed on', async () => {
  // The main PC: a real app behind the real router-feed listener, on this computer only.
  const main = createApp({ config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false } }), home: '/nonexistent' }, store: new Store(), secrets: { read: () => null, has: () => false } });
  let saved = 0;
  const feed = createIngestServer(main, { getKey: () => KEY, from: LOOP, port: 0, bind: LOOP, state: { read: () => saved, write: (t) => { saved = t; } }, houseAddress: () => true, senderAddress: (a) => a === LOOP });
  const port = await feed.listen();
  // The second PC: its admin-page reader is a stand-in that hands over one made-up reading.
  let gatewayStarts = 0;
  const web = { start() {}, stop() {}, waitMs: 60000, lastFrom: null };
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: true, host: '192.168.1.254' }, router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) }, relayTo: `http://${LOOP}:${port}` }, house: { pc: 'made-up box' } }), home: '/nonexistent' };
  const second = createApp({ config: cfg, store: new Store(), relayAddress: (a) => a === LOOP,
    sources: { routerWeb: web, gateway: { start() { gatewayStarts++; }, stop() {}, setHost() {} } },
    networks: () => [{ name: 'Ethernet', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: (n) => (n === 'router-push-key' ? KEY : 'made-up-pass'), has: () => true } });
  try {
    await main.start(); await second.start();
    web.onData(READING);
    const note = () => String((second.snapshot().router.ways.find((x) => x.id === 'web') || {}).note || '');
    await settle(() => /Passed on|Not passed on/.test(note()));
    assert.match(note(), /2 devices connected.*\. Passed on to the main PC$/);
    assert.equal(gatewayStarts, 0);
    assert.equal(main.snapshot().router.ways.find((x) => x.id === 'push').by, 'made-up box'); // the name the second PC was given in its settings
    const names = main.snapshot().devices.map((d) => d.name).sort();
    assert.deepEqual(names, ['Made-up TV', 'Made-up phone'].sort());
    assert.ok(feed.lastAccepted);
    // The main PC's feed switched off: the second PC says so in plain words and carries on.
    await feed.close();
    web.onData(READING);
    await settle(() => /Not passed on/.test(note()));
    assert.match(note(), /Not passed on: nothing is listening there/);
  } finally { await second.stop(); await main.stop(); await feed.close().catch(() => {}); }
});

test('with no push key typed on the second PC, nothing is sent and the page says what is missing', async () => {
  let sent = 0;
  const web = { start() {}, stop() {}, waitMs: 60000, lastFrom: null };
  const cfg = { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) }, relayTo: 'http://192.168.1.67:8788' } }), home: '/nonexistent' };
  const app = createApp({ config: cfg, store: new Store(), sources: { routerWeb: web }, relaySend: async () => { sent++; },
    networks: () => [{ name: 'Ethernet', address: '192.168.50.20', netmask: '255.255.255.0' }], secrets: { read: (n) => (n === 'router-push-key' ? null : 'made-up-pass'), has: () => true } });
  try {
    await app.start(); web.onData(READING);
    assert.match(String(app.snapshot().router.ways.find((x) => x.id === 'web').note), /Not passed on: waiting for the push key to be typed here/);
    assert.equal(sent, 0);
  } finally { await app.stop(); }
});

test('the main PC says who reads the router, warns in plain words when that PC goes quiet, and remembers it over a restart', () => {
  const T0 = Date.UTC(2026, 0, 5, 12, 0, 0); let t = T0;
  const store = new Store();
  const make = () => createApp({ config: { ...merge(DEFAULTS, { pc: { enabled: false }, gateway: { enabled: false } }), home: '/nonexistent' }, store, now: () => t, secrets: { read: () => null, has: () => false } });
  const main = make();
  const push = (app) => app.snapshot().router.ways.find((x) => x.id === 'push');
  // A name with a control character in it is cleaned; a post with no name is called the second PC.
  assert.equal(readRelay(relayText(READING, 'made-up\u0007box')).from, 'made-up box');
  main.ingestRouter(relayText(READING));
  assert.equal(push(main).by, 'the second PC');
  main.ingestRouter(relayText(READING, 'made-up-box'));
  assert.equal(push(main).by, 'made-up-box'); assert.equal(push(main).state, 'ok');
  assert.match(push(main).note, /^2 devices connected.*Read by made-up-box, which passes the numbers on/);
  // One lost post is not a stopped feed; three and a half minutes of nothing is.
  t = T0 + 3 * 60e3; main.monitor.sample(t); assert.equal(push(main).state, 'ok');
  t = T0 + 4 * 60e3; main.monitor.sample(t);
  assert.equal(push(main).state, 'error');
  assert.match(push(main).note, /^Nothing has come from made-up-box since \d{1,2}:00.*what the page shows of the router is from then/);
  const card = main.snapshot().alerts.find((a) => a.kind === 'source');
  assert.equal(card.title, "Made-up-box has stopped sending the router's numbers"); assert.match(card.detail, /^Nothing has come from made-up-box/);
  assert.equal(main.snapshot().router.listing, false);
  // It sends again: the warning goes.
  main.ingestRouter(relayText(READING, 'made-up-box'));
  assert.equal(push(main).state, 'ok'); assert.equal(main.snapshot().alerts.some((a) => a.kind === 'source'), false);
  // After a restart of the main PC the page still knows a second PC was sending.
  main.monitor.saveLook(t, true);
  assert.equal(push(make()).by, 'made-up-box');
  // The router's own script posting again takes the name off.
  main.monitor.pushBy(null); assert.equal(push(main).by, undefined);
});
