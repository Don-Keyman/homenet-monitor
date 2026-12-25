// Limits on the gateway's page: a page that is crafted, or just broken, cannot freeze the monitor or fill it with made-up devices.
// Every page here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { parseTables, parseLanStatistics, parseDevices, readText, MAX_PAGE } from '../src/sources/gateway.js';

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const cfg = () => ({ ...merge(DEFAULTS, {}), home: '/nonexistent' });
const mac = (i) => '02:00:' + [24, 16, 8, 0].map((s) => ((i >>> s) & 255).toString(16).padStart(2, '0')).join(':');
const timed = (f) => { const t0 = performance.now(); const r = f(); return [r, performance.now() - t0]; };
const WIFI_HEAD = '<table summary="Wi-Fi Client Connection Statistics"><tr><th>MAC Address</th><th>IP Address</th><th>Access Point</th><th>Signal</th><th>Transmit Bytes</th><th>Receive Bytes</th></tr>';
const wifiRow = (i) => `<tr><td>${mac(i)}</td><td>192.168.50.9</td><td>5 GHz</td><td>-50 dBm</td><td>1000</td><td>2000</td></tr>`;
const KB = 1024;
const fill = (s, n) => s.repeat(Math.floor(n / s.length));
const readAll = (page) => { parseTables(page); parseLanStatistics(page); parseDevices(page); };
const best = (page) => Math.min(...[1, 2, 3, 4, 5].map(() => timed(() => readAll(page))[1]));
// The speed of the machine does not matter here: the same kind of page is read at 64 KB and at 256 KB (four times the input).
// A reader that grows in step with the input takes about four times as long; one that grows with the square takes sixteen times. Twelve leaves room for a slow, noisy runner.
// The 2 ms floor keeps a fast, noisy 64 KB reading from making the ratio jump about; the 5 s ceiling is only a backstop.
const linear = (make, label) => {
  const small = best(make(64 * KB)); const big = best(make(256 * KB));
  assert.ok(big <= 12 * Math.max(small, 2), `${label}: 64 KB took ${small.toFixed(1)} ms, 256 KB took ${big.toFixed(1)} ms`);
  assert.ok(big < 5000, `${label}: 256 KB took ${big.toFixed(0)} ms`);
};

test('a page of unclosed comments, of unclosed tables, rows or cells, or one cell full of < takes time in step with its size', () => {
  const pages = {
    comments: (n) => fill('<!--', n),
    tables: (n) => fill('<table>', n),
    tablesWithRows: (n) => fill('<table><tr>', n),
    rows: (n) => '<table>' + fill('<tr><td>', n),
    cells: (n) => '<table><tr>' + fill('<td>a', n),
    bigCell: (n) => '<table summary="LAN-side device"><tr><td>' + '<'.repeat(n) + '</td></tr></table>',
    digits: (n) => '<table summary="Wi-Fi Client Connection Statistics"><tr><td>' + '1'.repeat(n) + '</td></tr></table>',
  };
  for (const [name, make] of Object.entries(pages)) linear(make, name);
});

test('a comment that never closes hides the rest of the page, and a cell is cut at 2,000 characters', () => {
  assert.deepEqual(parseTables('<!-- never closed <table><tr><td>x</td></tr></table>'), []);
  const [t] = parseTables('<table summary="s"><tr><td>' + 'a'.repeat(5000) + '</td><td>b</td></tr></table>');
  assert.equal(t.rows[0][0].length, 2000); assert.equal(t.rows[0][1], 'b');
});

test('a page over 256 KB is refused, whether it streams or not', async () => {
  assert.equal(MAX_PAGE, 256 * 1024);
  await assert.rejects(readText({ text: async () => 'x'.repeat(MAX_PAGE + 1) }), /too large/);
  const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
  let sent = 0; let cancelled = false;
  const body = { getReader: () => ({ read: async () => (sent++ < 100 ? { done: false, value: chunk } : { done: true }), cancel: async () => { cancelled = true; } }) };
  await assert.rejects(readText({ body }), /too large/);
  assert.ok(cancelled && sent <= 6, 'it stopped reading once past the limit');
  assert.equal((await readText({ text: async () => 'x'.repeat(MAX_PAGE) })).length, MAX_PAGE);
});

test('a page with 70,000 clients gives back 256 and says it was cut; a page with 20 ports gives 16', () => {
  const html = WIFI_HEAD + Array.from({ length: 70000 }, (_, i) => wifiRow(i)).join('') + '</table>';
  const r = parseLanStatistics(html);
  assert.equal(r.wifiClients.length, 256); assert.equal(r.truncated.wifiClients, true);
  assert.equal(r.wifiClients[0].mac, mac(0));
  const names = Array.from({ length: 20 }, (_, i) => `Port ${i + 1}`);
  const eth = '<table summary="LAN Ethernet Statistics"><tr><th>x</th>' + names.map((n) => `<th>${n}</th>`).join('') + '</tr><tr><td>State</td>' + names.map(() => '<td>Up</td>').join('') + '</tr></table>';
  const p = parseLanStatistics(eth);
  assert.equal(p.ports.length, 16); assert.equal(p.truncated.ports, true); assert.equal(p.ports[15].name, 'Port 16');
  assert.equal(parseLanStatistics(WIFI_HEAD + wifiRow(1) + '</table>').truncated, undefined, 'nothing cut, nothing said');
  const devs = '<table summary="LAN-side device list">' + Array.from({ length: 700 }, (_, i) => `<tr><td>MAC Address</td><td>${mac(i)}</td></tr><tr><td>Name</td><td>Dev${i}</td></tr>`).join('') + '</table>';
  const d = parseDevices(devs);
  assert.equal(d.length, 512); assert.equal(d.truncated, true); assert.equal(d[511].name, 'Dev511');
  assert.equal(parseDevices('<table summary="LAN-side device list"><tr><td>MAC Address</td><td>' + mac(1) + '</td></tr></table>').truncated, undefined);
});

test('control characters in a port name are gone and the name is cut to 40', () => {
  const eth = '<table summary="LAN Ethernet Statistics"><tr><th>x</th><th>Port\u0007 \u202e1' + 'z'.repeat(100) + '</th></tr><tr><td>State</td><td>Up</td></tr></table>';
  const [p] = parseLanStatistics(eth).ports;
  assert.equal(p.name.length, 40); assert.ok(!/[\u0000-\u001f\u202e]/.test(p.name)); assert.match(p.name, /^Port 1z/);
});

function rig() {
  const clock = { t: T0 }; const store = new Store();
  const m = new Monitor({ config: cfg(), store, now: () => clock.t });
  clock.t += 20 * 60e3; // past the first 15 minutes, when what is seen is not news
  return { m, clock, store };
}
const client = (i) => ({ mac: mac(i), ip: '192.168.50.9', band: '5', rssi: -60, txBytes: 1000, rxBytes: 1000 });

test('a control character in a gateway device name is gone, and a name with nothing left is skipped', () => {
  const { m } = rig();
  m.onGateway({ ports: [], wifiClients: [client(1), client(2)] }, m.clock());
  m.onGatewayDevices([{ mac: mac(1), name: 'Den\u0007\u202e Phone' }, { mac: mac(2), name: '\u0007\u200b ' }]);
  assert.equal(m.devices.get(mac(1)).hostname, 'Den Phone');
  assert.equal(m.gwNames.has(mac(2)), false);
  assert.equal(m.devices.get(mac(2)).hostname, undefined);
});

test('a dropped device leaves no rate keys, and a port that is no longer listed leaves none either', () => {
  const { m, clock } = rig();
  for (let b = 0; b < 9; b++) { // 2,304 made-up devices, past the 2,000 kept
    m.onGateway({ ports: [], wifiClients: Array.from({ length: 256 }, (_, i) => client(b * 256 + i)) }, clock.t);
    clock.t += 60e3;
  }
  assert.equal(m.devices.size, 2000);
  const keys = [...m.rates.prev.keys()].filter((k) => k.startsWith('gw:'));
  assert.ok(keys.length <= 2 * 2000 + 2 * 256, 'keys: ' + keys.length);
  for (const k of keys) assert.ok(m.devices.has(k.split(':').slice(1, -1).join(':')), 'left behind: ' + k);
  const port = (name) => ({ name, up: true, linkBps: 1e9, txBytes: 5, rxBytes: 5 });
  m.onGateway({ ports: [port('Port 1'), port('Port 2')], wifiClients: [] }, clock.t); clock.t += 60e3;
  m.onGateway({ ports: [port('Port 1')], wifiClients: [] }, clock.t);
  const ports = [...m.rates.prev.keys()].filter((k) => k.startsWith('gwp:'));
  assert.deepEqual(ports.sort(), ['gwp:Port 1:rx', 'gwp:Port 1:tx']);
});

test('the gateway page may add 100 new-device events a day; other readers are not held back, and the next day starts again', () => {
  const { m, clock, store } = rig();
  m.onGateway({ ports: [], wifiClients: Array.from({ length: 256 }, (_, i) => client(i)) }, clock.t);
  m.onGateway({ ports: [], wifiClients: Array.from({ length: 256 }, (_, i) => client(256 + i)) }, clock.t + 1000);
  const fromGateway = () => m.events.filter((e) => e.source === 'gateway' && e.kind === 'new-device').length;
  assert.equal(fromGateway(), 100);
  assert.equal(m.devices.size, 512, 'every device still shows');
  assert.equal(m.addEvents([{ ts: clock.t, kind: 'new-device', title: 'A router device joined' }], 'router'), 1);
  // a restart on the same day does not give a fresh allowance
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  assert.equal(again.addEvents([{ ts: clock.t, kind: 'new-device', title: 'one more' }], 'gateway'), 0);
  clock.t += 36 * 3600e3;
  assert.equal(again.addEvents([{ ts: clock.t, kind: 'new-device', title: 'next day' }], 'gateway'), 1);
});

test('the gateway source note says when a page was cut, and says nothing when it was not', () => {
  const { m, clock } = rig();
  m.onGateway({ ports: [], wifiClients: [client(1)], truncated: { wifiClients: true } }, clock.t);
  assert.match(m.sources.get('gateway').note, /more Wi-Fi devices than the monitor takes, so only the first 1 are shown/);
  const list = [{ mac: mac(1), name: 'A' }]; list.truncated = true;
  m.onGatewayDevices(list); m.onGateway({ ports: [], wifiClients: [client(1)] }, clock.t);
  assert.match(m.sources.get('gateway').note, /more named devices than the monitor takes/);
  m.onGatewayDevices([{ mac: mac(1), name: 'A' }]); m.onGateway({ ports: [], wifiClients: [client(1)] }, clock.t);
  assert.doesNotMatch(m.sources.get('gateway').note, /more .* than the monitor takes/);
});

test('wide and tall tables, for each of the three tables, take time in step with their size', () => {
  // the reviewer's page: a very wide header, then thousands of rows with no hardware address
  const wideHead = '<th>' + 'ma'.repeat(32) + '</th>';
  const pages = {
    'wide Wi-Fi header, many empty rows': (n) => { const room = n - 400; const heads = Math.floor(room * 0.4 / wideHead.length); return '<table summary="Wi-Fi Client Connection Statistics"><tr>' + wideHead.repeat(heads) + '<th>MAC</th></tr>' + fill('<tr><td></td></tr>', room - heads * wideHead.length) + '</table>'; },
    'tall Wi-Fi table': (n) => '<table summary="Wi-Fi Client Connection Statistics"><tr><th>MAC Address</th></tr>' + fill('<tr><td></td></tr>', n - 400) + '</table>',
    'wide Ethernet header': (n) => '<table summary="LAN Ethernet Statistics"><tr><th>x</th>' + fill('<th>p</th>', n - 400) + '</tr><tr><td>State</td></tr></table>',
    'tall Ethernet table': (n) => '<table summary="LAN Ethernet Statistics"><tr><th>x</th><th>Port 1</th></tr>' + fill('<tr><td>State</td><td>Up</td></tr>', n - 400) + '</table>',
    'wide Ethernet row': (n) => '<table summary="LAN Ethernet Statistics"><tr><th>x</th><th>Port 1</th></tr><tr><td>State</td>' + fill('<td>Up</td>', n - 400) + '</tr></table>',
    'tall device list, no valid addresses': (n) => '<table summary="LAN-side device list">' + fill('<tr><td>MAC Address</td><td>x</td></tr>', n - 400) + '</table>',
    'wide device row': (n) => '<table summary="LAN-side device list"><tr><td>MAC Address</td><td>' + mac(1) + '</td></tr><tr><td>Name</td>' + fill('<td>y</td>', n - 400) + '</tr></table>',
    'thousands of tables': (n) => fill('<table summary="LAN-side device list"><tr><td>Name</td></tr></table>', n - 400),
  };
  for (const [name, make] of Object.entries(pages)) { assert.ok(make(MAX_PAGE).length <= MAX_PAGE, name + ' is over the page limit'); linear(make, name); }
});

test('a table is cut at 8,192 rows and a row at 64 cells, and the cut is what is read', () => {
  const [t] = parseTables('<table summary="s">' + '<tr><td>a</td></tr>'.repeat(9000) + '</table>');
  assert.equal(t.rows.length, 8192);
  const [w] = parseTables('<table summary="s"><tr>' + Array.from({ length: 100 }, (_, i) => `<td>c${i}</td>`).join('') + '</tr></table>');
  assert.equal(w.rows[0].length, 64); assert.equal(w.rows[0][63], 'c63');
  // a device whose hardware address is on the last row read is found; one on the next row is not
  const list = (before) => '<table summary="LAN-side device list">' + '<tr><td>Other</td><td>x</td></tr>'.repeat(before) + `<tr><td>MAC Address</td><td>${mac(1)}</td></tr></table>`;
  assert.equal(parseDevices(list(8191)).length, 1);
  assert.equal(parseDevices(list(8192)).length, 0);
});

test('the limits on tables, rows and cells sit far above a real page: 512 devices of 12 rows each are all read', () => {
  const dev = (i) => `<tr><td>MAC Address</td><td>${mac(i)}</td></tr><tr><td>Name</td><td>Dev${i}</td></tr>` + '<tr><td>Other</td><td>x</td></tr>'.repeat(10);
  const html = '<table summary="LAN-side device list">' + Array.from({ length: 512 }, (_, i) => dev(i)).join('') + '</table>';
  const d = parseDevices(html);
  assert.equal(d.length, 512); assert.equal(d.truncated, undefined);
  assert.equal(parseTables(fillTables(64)).length, 64); assert.equal(parseTables(fillTables(200)).length, 64);
});
const fillTables = (n) => '<table><tr><td>a</td></tr></table>'.repeat(n);

test('a band is read only from a short run of digits before GHz; a longer run gives nothing, not a wrong value', () => {
  const band = (s) => parseLanStatistics(WIFI_HEAD + `<tr><td>${mac(1)}</td><td></td><td>${s}</td></tr></table>`).wifiClients[0].band;
  assert.equal(band('Wi-Fi 2.4 GHz'), '2.4'); assert.equal(band('5GHz'), '5'); assert.equal(band('6 GHz'), '6');
  assert.equal(band('123456789012 GHz'), null); assert.equal(band('12345678 GHz'), '12345678');
});

test('the gateway note says how many new-device notices were held back today, and nothing when none were', () => {
  const { m, clock } = rig();
  m.onGateway({ ports: [], wifiClients: [client(1)] }, clock.t);
  assert.doesNotMatch(m.sources.get('gateway').note, /held back/);
  m.onGateway({ ports: [], wifiClients: Array.from({ length: 256 }, (_, i) => client(1000 + i)) }, clock.t + 1000);
  m.onGateway({ ports: [], wifiClients: Array.from({ length: 256 }, (_, i) => client(2000 + i)) }, clock.t + 2000);
  assert.match(m.sources.get('gateway').note, /413 new-device notices from the gateway were held back today, over its limit of 100 a day/);
});

test('the held-back sentence is right for one notice and for many', () => {
  const { m, clock } = rig();
  m.onGateway({ ports: [], wifiClients: Array.from({ length: 101 }, (_, i) => client(1000 + i)) }, clock.t);
  const note = m.sources.get('gateway').note;
  assert.match(note, /1 new-device notice from the gateway was held back today, over its limit of 100 a day/);
  assert.doesNotMatch(note, /notices/);
});
