import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import dgram from 'node:dgram';
import { RateTracker } from '../src/util.js';
import { parseProbe, groupPrograms, PcSource, parseLinkSpeed } from '../src/sources/pc.js';
import { readBundle, parseWlStations, BUNDLE_SCRIPT } from '../src/sources/router-bundle.js';
import { readAppGet, RouterWebSource } from '../src/sources/router-http.js';
import { cleanWlBands } from '../src/sources/router-parsers.js';
import { ANSWER } from './fixtures/router-appget.js';
import { RouterSshSource, sshArgs } from '../src/sources/router-ssh.js';
import { SyslogSource } from '../src/sources/syslog-udp.js';
import { pushScript } from '../src/push-script.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const BANDS = { eth6: '5 GHz', eth7: '6 GHz' };

test('rate tracker: plain rate, and a 32-bit counter rolling over', () => {
  const r = new RateTracker({ wrapBits: 32 });
  assert.equal(r.update('a', 1000, 0), null);
  assert.equal(r.update('a', 6000, 5000), 1000);
  r.update('b', 2 ** 32 - 1000, 0);
  assert.equal(r.update('b', 4000, 5000), 1000); // 1000 to the top, then 4000 more, over 5 s
});

test('pc: adapters, programs and listeners from one probe line', () => {
  const s = parseProbe(JSON.parse(fx('pc-probe.json')));
  assert.equal(parseLinkSpeed('2.5 Gbps'), 2.5e9);
  const eth = s.adapters.find((a) => a.name === 'Ethernet');
  assert.equal(eth.linkBps, 2.5e9); assert.equal(eth.ip, '192.168.1.70'); assert.equal(eth.discards, 3);
  assert.ok(s.adapters.find((a) => a.name.startsWith('vEthernet')).virtual);
  assert.deepEqual(s.listeners.map((l) => l.port), [8787]); // local-only listener left out
  const progs = groupPrograms(s);
  assert.equal(progs[0].name, 'chrome'); assert.equal(progs[0].conns, 3); assert.equal(progs[0].outside, 2); assert.equal(progs[0].inside, 1);
  assert.equal(progs[0].remotes[0].host, 'video.example.com'); assert.equal(progs[0].remotes[0].conns, 2);
  const node = progs.find((p) => p.name === 'node');
  assert.equal(node.conns, 1); // the loopback connection is not counted
  assert.deepEqual(node.listening, [8787]);
});

test('pc: picks the real adapter over a busier virtual one, and works out speed', () => {
  const src = new PcSource();
  const raw = JSON.parse(fx('pc-probe.json'));
  const a = src.ingest(raw);
  assert.equal(a.nic.name, 'Ethernet'); assert.equal(a.downBps, null);
  const next = structuredClone(raw); next.ts += 5000; next.stats[0].ReceivedBytes += 5_000_000; next.stats[0].SentBytes += 500_000;
  const b = src.ingest(next);
  assert.equal(b.downBps, 1_000_000); assert.equal(b.upBps, 100_000);
});

test('router script answer: devices, names, bands, byte counts, destinations, load', () => {
  const first = readBundle(fx('router-bundle.txt'), { bands: BANDS });
  const tv = first.clients.find((c) => c.mac === '02:5e:10:00:00:a1');
  assert.equal(tv.name, 'Den TV'); assert.equal(tv.hostname, 'Living-Room-TV'); assert.equal(tv.conn, '5 GHz'); assert.equal(tv.rssi, -52);
  assert.equal(tv.downBytes, 7_000_000_000); assert.equal(tv.upBytes, 150_000_000); // router "tx" is the device's download
  assert.deepEqual(tv.talking, [{ host: '203.0.113.50', what: 'Secure web (HTTPS)' }].map((t) => ({ ...t, what: tv.talking[0].what })));
  assert.equal(tv.talking.length, 1);
  const phone = first.clients.find((c) => c.mac === '06:3a:c4:00:00:b2');
  assert.equal(phone.conn, '6 GHz'); assert.equal(phone.hostname, null);
  const printer = first.clients.find((c) => c.mac === '02:5e:10:00:00:c3');
  assert.equal(printer.conn, 'Wired'); assert.equal(printer.downBytes, undefined); assert.equal(printer.talking, undefined); // house-internal traffic is not a destination
  assert.equal(first.clients.length, 3); // the gateway on the WAN side and the empty entry are left out
  assert.equal(first.info.wan, 'up'); assert.equal(first.info.memPct, 55); assert.equal(first.info.uptimeDays, 12);
  assert.equal(first.info.wanRxBytes, 90_000_000_000); assert.equal(first.info.cpuPct, null);
  const later = fx('router-bundle.txt').replace('cpu  1000 0 500 8000 100 0 50 0 0 0', 'cpu  1100 0 600 8700 100 0 50 0 0 0');
  assert.equal(readBundle(later, { bands: BANDS, prevCpu: first.cpu }).info.cpuPct, 22);
  assert.throws(() => readBundle('<html>Login</html>'), /not with what was asked/);
});

test('router script only reads', () => {
  assert.doesNotMatch(BUNDLE_SCRIPT, /nvram (set|unset|commit)|\bservice |reboot|\brm |>\s*(?!\/dev\/null)\S|iptables|wl -i \S+ (down|up|set)\b/);
  assert.equal(parseWlStations('#if eth6\n#sta nonsense\n tx total bytes: 5').length, 0);
});

test('router web answer: device list and load', () => {
  const j = {
    get_clientlist: { '02:5E:10:00:00:A1': { name: 'Living-Room-TV', nickName: 'Den TV', ip: '192.168.50.21', isWL: '2', rssi: '-52', isOnline: '1' },
      '02:5E:10:00:00:C3': { name: 'office-printer', nickName: '', ip: '192.168.50.40', isWL: '0', rssi: '0', isOnline: '0' }, maclist: ['02:5E:10:00:00:A1'], ClientAPILevel: '2' },
    cpu_usage: { cpu1_total: '1000', cpu1_usage: '100', cpu2_total: '1000', cpu2_usage: '300' }, memory_usage: { mem_total: '2000', mem_used: '1100', mem_free: '900' },
    netdev: { INTERNET_rx: '0x14f46b0400', INTERNET_tx: '0x2cb417800' }, wan0_state_t: '2', uptime: 'Thu, 10 Dec 2026 12:00:00 -0600(1036800 secs since boot)',
  };
  const a = readAppGet(j, { wlBands: { 2: '5 GHz' } });
  assert.equal(a.clients.length, 2);
  assert.equal(readAppGet(j).clients[0].conn, 'Wi-Fi'); // which band a Wi-Fi number means is never guessed
  assert.deepEqual(a.clients[0], { mac: '02:5e:10:00:00:a1', name: 'Den TV', hostname: 'Living-Room-TV', ip: '192.168.50.21', conn: '5 GHz', rssi: -52, online: true, wifiNumber: 2 });
  assert.equal(a.clients[1].conn, 'Wired'); assert.equal(a.clients[1].rssi, null); assert.equal(a.clients[1].online, false);
  assert.equal(a.info.memPct, 55); assert.equal(a.info.uptimeDays, 12); assert.equal(a.info.wan, 'up'); assert.equal(a.info.wanRxBytes, 90_000_000_000);
  const b = readAppGet({ ...j, cpu_usage: { cpu1_total: '1100', cpu1_usage: '150', cpu2_total: '1100', cpu2_usage: '350' } }, { prevCpu: a.cpu });
  assert.equal(b.info.cpuPct, 50);
});

test('router web reader: signs in once, re-signs in when signed out, and stops after two refusals', async () => {
  const calls = []; let tokenOk = true; let accept = true;
  const requestImpl = async (o) => {
    calls.push(o.path.split('?')[0]);
    if (o.path === '/login.cgi') {
      assert.equal(o.body, `login_authorization=${encodeURIComponent(Buffer.from('admin:made-up-pass').toString('base64'))}`);
      return { status: 200, body: accept ? '{"asus_token":"made-up-token"}' : '{"error_status":"3"}' };
    }
    if (!tokenOk) { tokenOk = true; return { status: 200, body: '<html>login</html>' }; }
    return { status: 200, body: JSON.stringify({ get_clientlist: {} }) };
  };
  let clock = 1_800_000_000_000; const now = () => clock; const step = () => { clock += 61e3; };
  const src = new RouterWebSource({ host: '192.168.50.1', getPassword: () => 'made-up-pass', requestImpl, from: () => '192.168.50.20', now });
  const errors = []; src.onError = (e) => errors.push(e.message);
  assert.ok(await src.poll()); step(); assert.ok(await src.poll());
  assert.deepEqual(calls, ['/login.cgi', '/appGet.cgi', '/appGet.cgi']);
  tokenOk = false; step(); assert.ok(await src.poll());
  assert.deepEqual(calls.slice(3), ['/appGet.cgi', '/login.cgi', '/appGet.cgi']);
  src.token = null; accept = false; calls.length = 0;
  step(); await src.poll(); step(); await src.poll(); step(); await src.poll(); step(); await src.poll();
  assert.equal(calls.filter((c) => c === '/login.cgi').length, 2); // never a third try: the router would lock the owner out
  assert.equal(src.stopped, 'refused');
});

test('router SSH reader: key-only, non-interactive, and reads the answer', async () => {
  const args = sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', user: 'admin', keyFile: 'C:\\keys\\netmon' });
  assert.ok(args.includes('BatchMode=yes')); assert.equal(args.at(-1), 'sh -s'); assert.ok(args.includes('C:\\keys\\netmon'));
  const src = new RouterSshSource({ host: 'x', bands: BANDS, run: async (script) => { assert.equal(script, BUNDLE_SCRIPT); return fx('router-bundle.txt'); } });
  let got = null; src.onData = (b) => { got = b; };
  await src.poll();
  assert.equal(got.clients.length, 3);
  const bad = new RouterSshSource({ host: 'x', run: async () => { throw new Error('Permission denied'); } });
  let err = null; bad.onError = (e) => { err = e; };
  assert.equal(await bad.poll(), null); assert.match(err.message, /Permission denied/);
});

test('live router log: only the router may write, bursts fold together, and it arrives over the network', async () => {
  const s = new SyslogSource({ port: 0, allowFrom: '192.168.50.1', bind: '127.0.0.1', houseAddress: () => true });
  const got = []; s.onEvents = (ev) => got.push(...ev);
  s.handle('<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52', '192.168.50.9');
  s.flush(); assert.equal(got.length, 0);
  const port = await s.start();
  const c = dgram.createSocket('udp4');
  const send = (m) => new Promise((r) => c.send(m, port, '127.0.0.1', r));
  await send('<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52'); // a real datagram, from this computer's loopback: not the router, so refused
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(s.lines, 0); assert.equal(s.refusedFrom, 2); // the early call above and the datagram just sent
  // This computer cannot send from the router's address, so the router's own lines are handed to the socket's handler with it.
  const fromRouter = (m) => s.sock.emit('message', Buffer.from(m), { address: '192.168.50.1' });
  fromRouter('<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52');
  fromRouter('<13>Dec 10 14:02:40 some-daemon: a line nobody has a translation for');
  s.stop(); c.close();
  assert.equal(s.lines, 2); assert.equal(got.length, 1); assert.equal(got[0].kind, 'wifi-join');
});

test('router send script: needs a sane address, and carries the read-only script', () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.70:8787' });
  assert.match(text, /^#!\/bin\/sh/); assert.ok(text.includes(BUNDLE_SCRIPT)); assert.ok(text.includes("URL='http://192.168.1.70:8787/api/ingest/router'"));
  assert.throws(() => pushScript({ pcUrl: "http://x'; reboot; '" }), /address/);
});

test('a change of main adapter gives no false rate: counters are kept per adapter name', () => {
  const line = (ts, eth, wifi) => ({
    ts, host: 'MADE-UP-PC',
    adapters: [{ Name: 'Ethernet', Status: 'Up', LinkSpeed: '1 Gbps', HardwareInterface: true }, { Name: 'Wi-Fi', Status: 'Up', LinkSpeed: '866.7 Mbps', HardwareInterface: true }],
    stats: [{ Name: 'Ethernet', ReceivedBytes: eth, SentBytes: eth }, { Name: 'Wi-Fi', ReceivedBytes: wifi, SentBytes: wifi }],
    routes: [{ InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 0, InterfaceMetric: 25 }, { InterfaceAlias: 'Wi-Fi', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: 45 }],
  });
  const rank = (m) => ({ routes: [{ InterfaceAlias: 'Ethernet', NextHop: '192.168.1.254', RouteMetric: 0, InterfaceMetric: m }, { InterfaceAlias: 'Wi-Fi', NextHop: '192.168.50.1', RouteMetric: 0, InterfaceMetric: 45 }] });
  const s = new PcSource();
  assert.equal(s.ingest(line(0, 1000, 9e9)).nic.name, 'Ethernet');
  assert.equal(s.ingest(line(5000, 6000, 9e9 + 5000)).downBps, 1000);
  // The cable's rank gets worse: the Wi-Fi is main now, and its first rate is not a made-up jump between two adapters' counters.
  const swapped = s.ingest({ ...line(10000, 6000, 9e9 + 10000), ...rank(100) });
  assert.equal(swapped.nic.name, 'Wi-Fi'); assert.equal(swapped.downBps, null); // no earlier reading of this adapter, so no rate
  assert.equal(s.ingest({ ...line(20000, 6000, 9e9 + 20000), ...rank(100) }).downBps, 1000);
  const back = s.ingest({ ...line(25000, 11000, 9e9 + 25000), ...rank(25) });
  assert.equal(back.nic.name, 'Ethernet'); assert.equal(back.downBps, 250); // 5000 bytes since its own last reading, 20 seconds ago
});

test('router web answer: the Wi-Fi number each device reported is kept, and counted per number', () => {
  const dev = (i, isWL) => ({ name: 'made-up-' + i, ip: '192.168.50.' + (10 + i), mac: '02:00:00:00:00:' + (10 + i), isWL, isOnline: '1', rssi: '-60' });
  const list = { 'a': dev(1, '1'), 'b': dev(2, '1'), 'c': dev(3, '2'), 'd': dev(4, '0'), 'e': dev(5, ''), 'f': dev(6, '1.5'), 'g': dev(7, '42'), 'h': dev(8, '-1') };
  const out = readAppGet({ get_clientlist: list });
  const by = (n) => out.clients.find((c) => c.hostname === 'made-up-' + n);
  assert.equal(by(1).wifiNumber, 1); assert.equal(by(3).wifiNumber, 2);
  assert.equal('wifiNumber' in by(4), false); assert.equal('wifiNumber' in by(5), false); // wired
  assert.equal('wifiNumber' in by(6), false); assert.equal('wifiNumber' in by(7), false); assert.equal('wifiNumber' in by(8), false); // not a small whole number
  assert.equal(by(1).conn, 'Wi-Fi'); // still no band guessed
  assert.deepEqual(out.info.wifiNumbers, [{ number: 1, devices: 2, band: null }, { number: 2, devices: 1, band: null }]);
  const set = readAppGet({ get_clientlist: list }, { wlBands: { 1: '5 GHz' } });
  assert.deepEqual(set.info.wifiNumbers, [{ number: 1, devices: 2, band: '5 GHz' }, { number: 2, devices: 1, band: null }]);
  assert.deepEqual(readAppGet({ get_clientlist: {} }).info.wifiNumbers, []);
});

test('router.web.wlBands: only whole-number keys and the app\'s own band names are used, the rest is ignored', () => {
  const ok = cleanWlBands({ 1: '2.4 GHz', 2: '5 GHz', 3: '6 GHz' });
  assert.deepEqual(ok, { bands: { 1: '2.4 GHz', 2: '5 GHz', 3: '6 GHz' }, ignored: 0 });
  const bad = cleanWlBands({ 0: '5 GHz', x: '5 GHz', 1.5: '5 GHz', 10: '5 GHz', 1: '7 GHz', 2: 5, 3: '5GHz', 4: '6 GHz' });
  assert.deepEqual(bad.bands, { 4: '6 GHz' }); assert.equal(bad.ignored, 7);
  assert.deepEqual(cleanWlBands(null), { bands: {}, ignored: 0 });
  assert.deepEqual(cleanWlBands(undefined), { bands: {}, ignored: 0 });
  assert.deepEqual(cleanWlBands('1=5 GHz'), { bands: {}, ignored: 1 });
  assert.deepEqual(cleanWlBands(['5 GHz']), { bands: {}, ignored: 1 });
  assert.equal(readAppGet({ get_clientlist: { a: { mac: '02:00:00:00:00:11', isWL: '1', isOnline: '1' } } }, { wlBands: { 1: 'fast' } }).clients[0].conn, 'Wi-Fi');
});

test('the router\'s own answer has nothing that ties a device\'s Wi-Fi number to a radio, so no band is worked out', () => {
  const out = readAppGet(ANSWER); // the answer carries all four radio bands, and devices with numbers 2 and 1
  assert.equal(out.info.bands.wl0, '5 GHz'); assert.equal(out.info.bands.wl3, '2.4 GHz');
  assert.deepEqual(out.clients.filter((c) => c.wifiNumber).map((c) => c.conn), ['Wi-Fi', 'Wi-Fi']);
});
