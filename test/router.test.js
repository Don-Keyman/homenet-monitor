// The Wi-Fi router readers as rebuilt from the GT-BE98 Pro research. Made-up answers only: nothing here talks to a real router.
import test from 'node:test';
import { answer } from '../src/analyst.js';
import assert from 'node:assert/strict';
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { readAppGet, RouterWebSource, checkPin, request, HOOKS } from '../src/sources/router-http.js';
import { parseRadios, NBAND } from '../src/sources/router-parsers.js';
import { readBundle, BUNDLE_SCRIPT } from '../src/sources/router-bundle.js';
import { sshArgs } from '../src/sources/router-ssh.js';
import { SyslogSource } from '../src/sources/syslog-udp.js';
import { readText, MAX_PAGE, fetchGateway } from '../src/sources/gateway.js';
import { createApp } from '../src/app.js';
import { ANSWER } from './fixtures/router-appget.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const hasOpenssl = spawnSync('openssl', ['version']).status === 0;
const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);

test('router web answer on this firmware: link speeds, guest and multi-link marks, model, firmware, per-radio totals, and bands as the router has them set', () => {
  const a = readAppGet(ANSWER);
  assert.equal(a.clients.length, 3); // the list's own bookkeeping entries and the bad address are not devices
  const tv = a.clients[0];
  assert.deepEqual(tv, { mac: '02:5e:10:00:00:a1', name: 'Den TV', hostname: 'Living-Room-TV', ip: '192.168.50.21', conn: 'Wi-Fi', rssi: -52, online: true, linkDownMbps: 1729, linkUpMbps: 865.5, connectedSec: 3723, multiLink: true, maker: 'Made Up Displays', wifiNumber: 2 });
  const phone = a.clients[1]; assert.equal(phone.guest, true); assert.equal(phone.name, null); assert.equal(phone.linkDownMbps, undefined); assert.equal(phone.multiLink, undefined);
  const printer = a.clients[2]; assert.equal(printer.conn, 'Wired'); assert.equal(printer.ip, null); assert.equal(printer.rssi, null); assert.equal(printer.linkDownMbps, undefined); // a cabled device has no radio link, and an odd address is dropped
  assert.equal(readAppGet(ANSWER, { wlBands: { 1: '2.4 GHz', 2: '5 GHz' } }).clients[0].conn, '5 GHz'); // only when the owner has said what the numbers mean
  assert.equal(a.info.model, 'GT-BE98_PRO'); assert.equal(a.info.firmware, '3.0.0.6.102_00000-made-up'); assert.equal(a.info.wan, 'up');
  assert.deepEqual(a.info.groups, { internet: { rxBytes: 1e9, txBytes: 1e8 }, wired: { rxBytes: 256, txBytes: 512 }, wl0: { rxBytes: 4096, txBytes: 8192 }, wl3: { rxBytes: 16, txBytes: 32 } });
  assert.deepEqual(a.info.bands, { wl0: '5 GHz', wl1: '6 GHz', wl2: '6 GHz', wl3: '2.4 GHz' }); // the odd interface name is not kept
  const old = readAppGet({ get_clientlist: {}, wan0_state_t: '' }); // older firmware: none of the extras, and nothing invented
  assert.equal(old.info.wan, null); assert.equal(old.info.model, undefined); assert.equal(old.info.groups, undefined); assert.equal(old.info.bands, undefined);
  for (const hook of ['get_clientlist()', 'netdev(appobj)', 'nvram_get(wl3_nband)', 'nvram_get(productid)', 'uptime()']) assert.ok(HOOKS.includes(hook), hook);
  assert.doesNotMatch(HOOKS, /nvram_set|apply|reboot|restart/i);
});

test('router web reader: asks with a POST, keeps one sign-in, signs out when stopped, and stops for good when the certificate changes', async () => {
  const calls = [];
  const requestImpl = async (o) => {
    calls.push({ path: o.path, method: o.method || 'GET', cookie: o.headers.Cookie || null, pin: o.pin });
    if (o.path === '/login.cgi') { return { status: 200, body: '{"asus_token":"made-up-token-1"}' }; }
    if (o.path === '/Logout.asp') return { status: 200, body: '' };
    assert.equal(o.body, `hook=${encodeURIComponent(HOOKS)}`);
    return { status: 200, body: JSON.stringify(ANSWER) };
  };
  const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', pin: 'ab'.repeat(32), requestImpl, from: () => '192.168.50.20' });
  assert.equal(src.port, 8443);
  const out = await src.poll(); await src.poll();
  assert.equal(out.clients.length, 3);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /login.cgi', 'POST /appGet.cgi', 'POST /appGet.cgi']);
  assert.equal(calls[1].pin, 'ab'.repeat(32)); assert.equal(calls[1].cookie, 'asus_token=made-up-token-1');
  await src.stop();
  assert.deepEqual(calls.at(-1), { path: '/Logout.asp', method: 'GET', cookie: 'asus_token=made-up-token-1', pin: 'ab'.repeat(32) }); assert.equal(src.token, null);
  // A token the router sends is never trusted to be well-formed.
  const odd = new RouterWebSource({ host: 'x', getPassword: () => 'made-up-pass', requestImpl: async () => ({ status: 200, body: '{"asus_token":"a b\\r\\nX: y"}' }), from: () => '192.168.50.20' });
  const errs = []; odd.onError = (e) => errs.push(e.message); await odd.poll(); assert.match(errs[0], /did not accept/); assert.equal(odd.token, null);
  // Certificate changed: one error, then no more tries, so the saved sign-in is not sent to a stranger.
  let n = 0; const changed = new RouterWebSource({ host: 'x', getPassword: () => 'made-up-pass', pin: 'cd'.repeat(32), requestImpl: async () => { n++; throw Object.assign(new Error('not the one saved'), { kind: 'certificate' }); }, from: () => '192.168.50.20' });
  changed.onError = () => {}; await changed.poll(); await changed.poll(); await changed.poll(); assert.equal(n, 1); assert.equal(changed.stopped, 'certificate');
  const none = new RouterWebSource({ host: 'x', getPassword: () => null, requestImpl: async () => { throw new Error('should not be called'); }, from: () => '192.168.50.20' });
  const e2 = []; none.onError = (e) => e2.push(e.message); await none.poll(); assert.match(e2[0], /No router login/);
});

test("the router's certificate: only a trusted one is used, and it is checked before anything is sent", { skip: hasOpenssl ? false : 'needs openssl' }, async () => {
  assert.equal(checkPin('AB:CD', null), 'none'); assert.equal(checkPin('ab'.repeat(32), null), 'untrusted');
  assert.equal(checkPin('AB:'.repeat(31) + 'AB', 'ab'.repeat(32)), 'match'); assert.equal(checkPin('ab'.repeat(32), 'cd'.repeat(32)), 'changed');
  const dir = mkdtempSync(join(tmpdir(), 'netmon-tls-'));
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=router.test'], { encoding: 'utf8' });
  if (made.status !== 0) { rmSync(dir, { recursive: true, force: true }); return; }
  let hits = 0; const bodies = [];
  const server = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => { hits++; let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { bodies.push(b); res.end('{"ok":1}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const pin = new X509Certificate(readFileSync(join(dir, 'c.pem'))).fingerprint256;
    await assert.rejects(request({ host: '127.0.0.1', port, localAddress: '127.0.0.1', pin: null, path: '/login.cgi', method: 'POST', body: 'x=1', headers: { 'Content-Length': 3 } }), (e) => e.kind === 'untrusted' && /router-pin --trust/.test(e.message));
    assert.equal(hits, 0); // with no trusted certificate nothing was sent
    const first = await request({ host: '127.0.0.1', port, localAddress: '127.0.0.1', pin, path: '/login.cgi', method: 'POST', body: 'x=1', headers: { 'Content-Length': 3 } });
    assert.equal(first.status, 200); assert.equal(hits, 1); assert.deepEqual(bodies, ['x=1']);
    const second = await request({ host: '127.0.0.1', port, localAddress: '127.0.0.1', pin, path: '/appGet.cgi' });
    assert.equal(second.status, 200); assert.equal(hits, 2);
    await assert.rejects(request({ host: '127.0.0.1', port, localAddress: '127.0.0.1', pin: 'cd'.repeat(32), path: '/login.cgi', method: 'POST', body: 'login_authorization=made-up', headers: { 'Content-Length': 27 } }), (e) => e.kind === 'certificate' && /router-pin --reset/.test(e.message));
    assert.equal(hits, 2); assert.equal(bodies.length, 2); // the server never saw the third request
  } finally { await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }); }
});

test('radio bands come from the router itself: its own settings over SSH, remembered across a restart, and never guessed', () => {
  assert.deepEqual(NBAND, { 2: '2.4 GHz', 1: '5 GHz', 4: '6 GHz' });
  assert.deepEqual(parseRadios('0 wl0 1\n1 wl1 4\n2 wl2 4\n3 wl3 2\n4 wl4 1\n1  \nnonsense'), { wl0: '5 GHz', wl1: '6 GHz', wl2: '6 GHz', wl3: '2.4 GHz' });
  assert.deepEqual(parseRadios('0 eth7 1\n1  9'), { wl0: '5 GHz', eth7: '5 GHz' }); assert.deepEqual(parseRadios(''), {});
  assert.match(BUNDLE_SCRIPT, /##radios/); assert.match(BUNDLE_SCRIPT, /nvram get wl\$\{n\}_nband/);
  const withRadios = fx('router-bundle.txt').replace('##wan', '##radios\n0 eth6 1\n1 eth7 4\n##wan');
  const b = readBundle(withRadios, { bands: {} });
  assert.equal(b.clients.find((c) => c.mac === '02:5e:10:00:00:a1').conn, '5 GHz'); assert.equal(b.info.bands.eth7, '6 GHz');
  assert.equal(readBundle(fx('router-bundle.txt'), { bands: {} }).info.bands, undefined); // an older script answer: nothing learned, nothing invented
  assert.deepEqual(DEFAULTS.router.bands, {});
  const store = new Store(); let t = T0;
  const mon = new Monitor({ config: cfg(), store, now: () => t });
  assert.deepEqual(mon.bands(), {});
  mon.onRouterInfo({ ...readAppGet(ANSWER).info, bands: { wl0: '5 GHz', eth7: '6 GHz', 'bad name!': '5 GHz', wl9: '7 GHz' } }, t);
  assert.deepEqual(mon.bands(), { wl0: '5 GHz', eth7: '6 GHz' });
  assert.deepEqual(new Monitor({ config: cfg({ router: { bands: { eth5: '2.4 GHz' } } }), store, now: () => t }).bands(), { eth5: '2.4 GHz', wl0: '5 GHz', eth7: '6 GHz' });
  // Totals per group become rates. The router's "sent" on a radio is what the devices on it downloaded.
  const next = structuredClone(readAppGet(ANSWER).info);
  next.groups.wl0.txBytes += 12_500_000; next.groups.wl0.rxBytes += 1_250_000; next.groups.internet.rxBytes += 25_000_000; next.groups.internet.txBytes += 2_500_000;
  t += 10_000; mon.onRouterInfo(next, t);
  mon.way('ssh', 'ok', 'Reading'); // the router's own facts are live only while it is being read
  const snap = mon.snapshot(t).router;
  const wl0 = snap.groups.find((g) => g.id === 'wl0'); assert.equal(wl0.band, '5 GHz'); assert.equal(wl0.down, 1_250_000); assert.equal(wl0.up, 125_000); // bytes a second, like every other rate in the app
  const net = snap.groups.find((g) => g.id === 'internet'); assert.equal(net.down, 2_500_000); assert.equal(net.up, 250_000);
  assert.equal(snap.firmware, '3.0.0.6.102_00000-made-up'); assert.equal(snap.reportedModel, 'GT-BE98_PRO'); assert.equal(snap.model, null); // no model is set, so the page shows the one the router reports assert.deepEqual(snap.bands, { wl0: '5 GHz', eth7: '6 GHz', wl1: '6 GHz', wl2: '6 GHz', wl3: '2.4 GHz' }); // the second answer named the other radios
});

test('devices read over the web keep their link speed and marks, and the snapshot carries them', () => {
  let t = T0; const mon = new Monitor({ config: cfg(), store: new Store(), now: () => t });
  mon.onRouterClients(readAppGet(ANSWER).clients, t);
  const tv = mon.snapshot(t).devices.find((d) => d.mac === '02:5e:10:00:00:a1');
  assert.equal(tv.linkDownMbps, 1729); assert.equal(tv.linkUpMbps, 865.5); assert.equal(tv.multiLink, true); assert.equal(tv.maker, 'Made Up Displays'); assert.equal(tv.conn, 'Wi-Fi');
  const phone = mon.snapshot(t).devices.find((d) => d.mac === '06:3a:c4:00:00:b2'); assert.equal(phone.guest, true);
});

test('router SSH reader: the router identity is kept in its own file, passwords and agent forwarding are off, and odd addresses are refused', () => {
  const a = sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', user: 'admin', keyFile: '/keys/netmon', knownHosts: '/data/router-known-hosts' });
  for (const want of ['BatchMode=yes', 'PasswordAuthentication=no', 'ForwardAgent=no', 'IdentitiesOnly=yes', 'UserKnownHostsFile="/data/router-known-hosts"', 'GlobalKnownHostsFile=none']) assert.ok(a.includes(want), want);
  assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host: '-oProxyCommand=evil', user: 'admin' })); assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', user: 'admin -x' }));
});

test('live router log: needs the router address, listens only on the side that faces it, and drops a flood instead of queueing it', async () => {
  await assert.rejects(new SyslogSource({ port: 0 }).start(), /sends from/);
  await assert.rejects(new SyslogSource({ port: 0, allowFrom: 'router.example' }).start(), /sends from/);
  const s = new SyslogSource({ port: 0, allowFrom: '192.168.50.1', bind: '127.0.0.1', houseAddress: () => true }); await s.start(); assert.equal(s.address, '127.0.0.1'); s.stop(); // not every adapter
  let t = 5000; const f = new SyslogSource({ allowFrom: '192.0.2.1', maxPerSec: 10, now: () => t, bands: () => ({ eth6: '5 GHz' }) });
  const got = []; f.onEvents = (ev) => got.push(...ev);
  const line = '<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52';
  for (let i = 0; i < 50; i++) f.handle(line, '192.0.2.1');
  assert.equal(f.lines, 10); assert.equal(f.dropped, 40);
  f.handle(line, '192.0.2.2'); f.handle(line, undefined); assert.equal(f.lines, 10); // someone else
  t += 1000; f.handle(`${line}\n${'x'.repeat(20000)}`, '192.0.2.1'); assert.equal(f.lines, 12); // one oversized packet is cut, not kept whole
  f.flush(); assert.ok(got.length >= 1); assert.equal(got[0].kind, 'wifi-join'); assert.ok(got.every((e) => String(e.raw || '').length <= 400));
});

test('gateway pages: a page far larger than the real one is dropped instead of read to the end', async () => {
  const big = new Response(new ReadableStream({ start(c) { const chunk = new Uint8Array(256 * 1024).fill(120); for (let i = 0; i < 12; i++) c.enqueue(chunk); c.close(); } }));
  await assert.rejects(readText(big), /too large/);
  assert.equal(await readText(new Response('<html>ok</html>')), '<html>ok</html>');
  await assert.rejects(readText({ text: async () => 'x'.repeat(MAX_PAGE + 1) }), /too large/); // a stand-in without a stream
  const g = await fetchGateway({ host: '192.168.1.254', fetchImpl: async () => new Response(fx('gateway-lanstatistics.html')) });
  assert.ok(g.ports.length > 0);
});

test('live app: router readers get their safety options from the settings, and stopping signs the web reader out', async () => {
  const seen = {};
  const web = { start() { seen.started = true; }, stop() { seen.stopped = true; return Promise.resolve('signed out'); } };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true } } }), store: new Store(), sources: { routerWeb: web },
    secrets: { read: () => 'made-up-pass', has: () => true } });
  let stopped = false;
  try {
    await app.start(); assert.equal(seen.started, true);
    web.onData(readAppGet(ANSWER));
    const snap = app.snapshot();
    assert.equal(snap.devices.filter((d) => d.floor === 'up').length, 3); assert.equal(snap.router.firmware, '3.0.0.6.102_00000-made-up'); assert.equal(snap.router.bands.wl3, '2.4 GHz');
    assert.equal(snap.coverage.find((r) => r.gate === 'login').state, 'on');
    assert.equal(app.knows(snap.devices[0].id), true);
    stopped = true; const done = await app.stop(); assert.equal(seen.stopped, true); assert.equal(done[0].value, 'signed out');
  } finally { if (!stopped) await app.stop(); }
});

test('router status is kept per way in: a live-log failure does not hide a working web reader', async () => {
  const web = { start() {}, stop() { return Promise.resolve(); } };
  const log = { start() { return Promise.reject(new Error('port in use')); }, stop() {} };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false },
    router: { host: '192.168.50.1', web: { enabled: true, pin: 'a'.repeat(64) }, syslog: { enabled: true } } }), store: new Store(),
    networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }],
    sources: { routerWeb: web, syslog: log }, secrets: { read: () => 'made-up-pass' } });
  try {
    await app.start(); web.onData(readAppGet(ANSWER));
    const ways = Object.fromEntries(app.snapshot().router.ways.map((w) => [w.id, w]));
    assert.deepEqual(Object.keys(ways), ['log', 'web', 'syslog', 'push', 'ssh']);
    assert.equal(ways.web.state, 'ok'); assert.equal(ways.syslog.state, 'error'); assert.match(ways.syslog.note, /router log/); assert.match(ways.syslog.note, /port in use/);
    assert.equal(ways.push.state, 'off'); assert.equal(app.snapshot().sources.find((s) => s.id === 'router').status, 'ok');
  } finally { await app.stop(); }
});

test('router status per way: with no saved login the web way waits for the owner, and nothing signs in', async () => {
  let started = false;
  const web = { start() { started = true; }, stop() { return Promise.resolve(); } };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true } } }), store: new Store(),
    sources: { routerWeb: web }, secrets: { read: () => null, has: () => false } });
  try {
    await app.start();
    const snap = app.snapshot(); const ways = Object.fromEntries(snap.router.ways.map((w) => [w.id, w]));
    assert.equal(ways.web.state, 'needs-owner'); assert.equal(ways.web.note, 'Waiting for the router login to be typed on the PC');
    assert.equal(started, false);
    const router = snap.sources.find((s) => s.id === 'router'); assert.equal(router.status, 'off'); assert.equal(router.note, 'Waiting for the router login to be typed on the PC'); // what the page read before
  } finally { await app.stop(); }
});

test('router status per way: the summary is worked out from the ways, a reader that stops is flagged, and a quiet log does not hold the summary up', () => {
  let t = T0; const mon = new Monitor({ config: cfg(), store: new Store(), now: () => t });
  const router = () => mon.snapshot(t).sources.find((s) => s.id === 'router');
  const way = (id) => mon.snapshot(t).router.ways.find((w) => w.id === id);
  assert.deepEqual(mon.snapshot(t).router.ways, ['log', 'web', 'syslog', 'push', 'ssh'].map((id) => ({ id, state: 'off', note: way(id).note, lastAt: null })));
  assert.equal(router().status, 'off');
  mon.way('push', 'waiting', 'Waiting for the router to send its numbers'); assert.equal(router().status, 'waiting');
  mon.way('ssh', 'error', 'refused'); assert.equal(router().status, 'error'); assert.equal(router().note, 'refused');
  mon.way('nonsense', 'ok'); mon.way('web', 'fine'); assert.equal(router().status, 'error'); // unknown ways and states change nothing
  mon.onRouterClients(readAppGet(ANSWER).clients, t, 'web'); mon.way('syslog', 'ok', '3 events from the live log'); mon.way('log', 'ok', '12 events read from a saved log');
  assert.equal(router().status, 'ok'); assert.match(router().note, /devices connected/); assert.equal(way('web').lastAt, T0);
  t += 30e3; mon.sample(t); assert.equal(router().status, 'ok'); // a reader still inside its window is not overwritten
  assert.equal(way('web').state, 'ok');
  t += 5 * 60e3; mon.sample(t);
  assert.equal(way('web').state, 'error'); assert.match(way('web').note, /^Nothing new for \d+ seconds$/); assert.equal(way('web').lastAt, T0);
  assert.equal(way('syslog').state, 'waiting'); assert.equal(way('log').state, 'off'); assert.match(way('log').note, /12 events/);
  assert.equal(router().status, 'error'); // the stopped reader is not hidden behind a quiet log
  assert.ok(mon.snapshot(t).alerts.some((a) => a.id === 'source:router'));
});

// Review fixes: the summary counts only the ways that read the router's own state (web, ssh, push).
const routerApp = (router, sources, secrets, now) => createApp({ ...(now ? { now } : {}), config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', ...router } }), store: new Store(), sources, secrets,
  networks: () => [{ name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }] }); // a stand-in listener goes through the listen-address step too, which needs an address on the router's network
const waysOf = (snap) => Object.fromEntries(snap.router.ways.map((w) => [w.id, w]));
const routerOf = (snap) => snap.sources.find((s) => s.id === 'router');
const quietLog = () => ({ start() { return Promise.resolve(); }, stop() {} });
const JOIN_LINE = '<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52';

test('router summary: a live log that is only listening does not lift the summary or hide the login note', async () => {
  const web = { start() {}, stop() { return Promise.resolve(); } };
  const app = routerApp({ web: { enabled: true }, syslog: { enabled: true } }, { routerWeb: web, syslog: quietLog() }, { read: () => null, has: () => false });
  try {
    await app.start();
    const snap = app.snapshot();
    assert.equal(waysOf(snap).syslog.state, 'waiting');
    assert.equal(routerOf(snap).status, 'off'); assert.equal(routerOf(snap).note, 'Waiting for the router login to be typed on the PC');
  } finally { await app.stop(); }
});

test('router summary: a live-log line does not clear a refused web sign-in or its alert', async () => {
  const web = { start() {}, stop() { return Promise.resolve(); } };
  const log = quietLog();
  const app = routerApp({ web: { enabled: true, pin: 'a'.repeat(64) }, syslog: { enabled: true } }, { routerWeb: web, syslog: log }, { read: () => 'made-up-pass', has: () => true });
  try {
    await app.start();
    web.onError(new Error('The router refused the sign-in'));
    log.onEvents([{ ts: T0, kind: 'wifi-join', severity: 'info', title: 'A phone joined' }]);
    const snap = app.snapshot();
    assert.equal(waysOf(snap).syslog.state, 'ok'); assert.equal(waysOf(snap).web.state, 'error');
    assert.equal(routerOf(snap).status, 'error'); assert.equal(routerOf(snap).note, 'The router refused the sign-in');
    assert.ok(snap.alerts.some((a) => a.id === 'source:router'));
  } finally { await app.stop(); }
});

test('router summary: a saved-log import is noted on its own way and leaves the summary off; an empty one says nothing was found', async () => {
  const app = routerApp({}, {}, { read: () => null, has: () => false }, () => new Date(2026, 11, 11, 12, 0, 0).getTime()); // a fixed clock: the log's lines are dated Dec 10
  try {
    await app.start();
    const r = app.importLog(`${JOIN_LINE}\n`);
    assert.ok(r.events.length >= 1);
    let snap = app.snapshot();
    assert.equal(waysOf(snap).log.state, 'ok'); assert.match(waysOf(snap).log.note, new RegExp(`^${r.events.length} events read`));
    assert.equal(routerOf(snap).status, 'off');
    app.importLog('nothing the router wrote\n');
    snap = app.snapshot();
    assert.equal(waysOf(snap).log.state, 'off'); assert.equal(waysOf(snap).log.note, 'No router events found in that file');
    assert.equal(routerOf(snap).status, 'off');
  } finally { await app.stop(); }
});

test('router summary: push or ssh alone waiting gives waiting; web ok with the live log failed is still ok', () => {
  for (const id of ['push', 'ssh']) {
    const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
    mon.way(id, 'waiting', 'Starting'); assert.equal(mon.snapshot(T0).sources.find((s) => s.id === 'router').status, 'waiting', id);
  }
  const mon = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  mon.way('syslog', 'waiting', 'Listening for the router log'); assert.equal(mon.snapshot(T0).sources.find((s) => s.id === 'router').status, 'off');
  mon.way('syslog', 'error', 'Could not listen for the router log: port in use'); mon.onRouterClients(readAppGet(ANSWER).clients, T0, 'web');
  assert.equal(mon.snapshot(T0).sources.find((s) => s.id === 'router').status, 'ok');
  const fresh = new Monitor({ config: cfg(), store: new Store(), now: () => T0 });
  assert.equal(fresh.snapshot(T0).sources.find((s) => s.id === 'router').note, 'Not set up yet');
});

test('router summary: a live-log listener that fails after it started is reported', async () => {
  const log = quietLog();
  const app = routerApp({ syslog: { enabled: true } }, { syslog: log }, { read: () => null, has: () => false });
  try {
    await app.start();
    log.onError(new Error('socket closed'));
    const snap = app.snapshot();
    assert.equal(waysOf(snap).syslog.state, 'error'); assert.match(waysOf(snap).syslog.note, /^The router log stopped/); assert.match(waysOf(snap).syslog.note, /socket closed/);
    assert.equal(routerOf(snap).status, 'error');
    log.onError(new Error('send EHOSTUNREACH 192.0.2.7:514 fe80::2:0:0:1'));
    const note = waysOf(app.snapshot()).syslog.note;
    assert.match(note, /^The router log stopped/); assert.doesNotMatch(note, /192\.0\.2|fe80/); // no address on the page
  } finally { await app.stop(); }
});

const ADDRESS_ERRORS = ['send EHOSTUNREACH 192.0.2.7:514', 'ip:2001:db8::1 down', 'ip_2001:db8::5', '_192.0.2.7', '192.0.2.7x',
  '[2001:db8::1]:514 refused', 'fe80::1%eth0 unreachable', '::ffff:192.0.2.7 gone', 'x::ffff:192.0.2.7'];
for (const text of ADDRESS_ERRORS) {
  test(`router log stopped note: no address left in ${JSON.stringify(text)}`, async () => {
    const log = quietLog();
    const app = routerApp({ syslog: { enabled: true } }, { syslog: log }, { read: () => null, has: () => false });
    try {
      await app.start();
      log.onError(new Error(text));
      const note = waysOf(app.snapshot()).syslog.note;
      assert.match(note, /^The router log stopped: /); assert.match(note, /an address/);
      assert.doesNotMatch(note, /192\.0\.2|2001|db8|fe80|ffff/i);
      assert.ok(!note.includes('an addressn') && !note.includes('an address address'), note);
    } finally { await app.stop(); }
  });
}

test('router log failed to start: the note carries no address', async () => {
  const log = { start() { return Promise.reject(new Error('bind EADDRNOTAVAIL 192.0.2.20:514')); }, stop() {} };
  const app = routerApp({ syslog: { enabled: true } }, { syslog: log }, { read: () => null, has: () => false });
  try {
    await app.start();
    const way = waysOf(app.snapshot()).syslog;
    assert.equal(way.state, 'error'); assert.match(way.note, /^Could not listen for the router log: /); assert.doesNotMatch(way.note, /192\.0\.2/);
  } finally { await app.stop(); }
});

test('createApp refuses a saved-sign-in reader that cannot read', () => {
  const config = cfg({ pc: { enabled: false }, gateway: { enabled: false } });
  assert.throws(() => createApp({ config, store: new Store(), secrets: {} }), TypeError);
  assert.throws(() => createApp({ config, store: new Store(), secrets: { read: 'made-up-pass' } }), /saved sign-ins/);
  assert.doesNotThrow(() => createApp({ config, store: new Store(), secrets: { read: () => null } })); // has is optional
});

test('the snapshot carries the pause end time on the web way: set while paused, gone when it runs out or the pause is ended, and nothing else changes', async () => {
  let clock = T0;
  const web = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', pin: 'ab'.repeat(32), from: () => '192.168.50.20', now: () => clock });
  web.start = () => {}; // no sign-in goes out
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, router: { host: '192.168.50.1', web: { enabled: true } } }), store: new Store(), sources: { routerWeb: web },
    secrets: { read: () => 'made-up-pass', has: () => true }, houseAddress: () => true, now: () => clock });
  const ways = () => Object.fromEntries(app.snapshot().router.ways.map((w) => [w.id, w]));
  try {
    await app.start();
    assert.ok(!('pausedUntil' in ways().web), 'not paused: the field is absent');
    const before = JSON.stringify(ways().web);
    const r = await app.pauseRouter(15);
    assert.equal(r.until, T0 + 15 * 60e3);
    const w = ways(); assert.equal(w.web.pausedUntil, web.pausedUntil); assert.equal(w.web.pausedUntil, T0 + 15 * 60e3); assert.equal(typeof w.web.pausedUntil, 'number');
    for (const id of ['log', 'syslog', 'push', 'ssh']) assert.ok(!('pausedUntil' in w[id]), id + ' has no such field');
    assert.deepEqual(Object.keys(w.web).sort(), ['id', 'lastAt', 'note', 'pausedUntil', 'state']);
    clock = T0 + 15 * 60e3 + 1000; // the pause has run out
    assert.ok(!('pausedUntil' in ways().web), 'run out: gone');
    clock = T0; await app.pauseRouter(15); assert.ok('pausedUntil' in ways().web);
    await app.pauseRouter(0); // ended from another tab
    assert.ok(!('pausedUntil' in ways().web), 'resumed: gone');
    assert.equal(Object.keys(ways().web).filter((k) => k !== 'note' && k !== 'state' && k !== 'lastAt').join(), 'id');
    const { note: _n, ...after } = ways().web, { note: _b, ...was } = JSON.parse(before); assert.deepEqual(after, was, 'apart from its note, the web way is as it was before the pause');
    // A reader that gives back something other than a number in the future is not shown.
    for (const odd of ['soon', NaN, Infinity, -5, null, {}, T0 - 1]) { web.pausedUntil = odd; assert.ok(!('pausedUntil' in ways().web), String(odd)); }
  } finally { await app.stop(); }
});

test('the monitor keeps the Wi-Fi number counts for the Router page, and only small whole numbers with plain counts', () => {
  const mon = new Monitor({ config: cfg(), store: new Store() });
  mon.onRouterInfo({ wifiNumbers: [{ number: 1, devices: 6, band: null }, { number: 2, devices: 3, band: '5 GHz' }, { number: 0, devices: 1 }, { number: 12, devices: 1 }, { number: 3, devices: -1 }, { number: 4, devices: 2, band: 'fast' }, null] });
  assert.deepEqual(mon.snapshot().router.wifiNumbers, [{ number: 1, devices: 6, band: null }, { number: 2, devices: 3, band: '5 GHz' }, { number: 4, devices: 2, band: null }]);
  mon.onRouterInfo({ cpuPct: 5 }); // an answer with no counts leaves the last ones alone
  assert.equal(mon.snapshot().router.wifiNumbers.length, 3);
});

test('a saved log read again hands the page the ids the monitor keeps its events under, and the answer says how many tries there were', () => {
  const app = routerApp({}, {}, { read: () => null, has: () => false }, () => new Date(2026, 11, 11, 12, 0, 0).getTime());
  const log = 'Dec 10 22:22:01 HTTP login: Detect abnormal logins at 5 times. The newest one was from 192.168.50.23.\n';
  const first = app.importLog(log); const again = app.importLog(log); assert.deepEqual([first.added, again.added], [1, 0]);
  const kept = app.snapshot().events.filter((e) => e.kind === 'login-fail'); assert.equal(kept.length, 1);
  assert.equal(first.events[0].id, kept[0].id); assert.equal(again.events[0].id, kept[0].id);
  assert.match(answer('What happened recently?', app.snapshot()).text, /Failed sign-ins to the router's admin page from inside the house \(192\.168\.50\.23\), 5 times/);
  const old = app.snapshot(); old.events = [{ ...kept[0], title: "5 failed sign-ins to the router's admin page from inside the house (192.168.50.23)" }]; // saved before the title lost its number
  assert.doesNotMatch(answer('What happened recently?', old).text, /5 times/);
});

test('22. an imported line dated later than now is left out and counted; one a few minutes ahead stays', () => {
  const t0 = Date.UTC(2026, 11, 10, 12, 0, 0);
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false } }), store: new Store(), now: () => t0 });
  const at = (min) => { const x = new Date(t0 + min * 60e3); return `Dec ${x.getDate()} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}:00`; };
  const join = (min, last) => `${at(min)} wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:${last}, status: Successful (0), rssi:-52`;
  const r = app.importLog([join(-60, 'A1'), join(5, 'A2'), join(30, 'A3'), join(60 * 30, 'A4')].join('\n'));
  assert.equal(r.future, 2); assert.equal(r.events.length, 2); assert.equal(r.added, 2);
  assert.ok(app.snapshot().events.every((e) => e.ts <= t0 + 10 * 60e3));
});
