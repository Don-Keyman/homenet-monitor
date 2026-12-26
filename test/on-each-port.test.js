// What is plugged into each of the gateway's cabled ports, from the device list the monitor already reads. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Monitor } from '../src/monitor.js';
import { Store } from '../src/store.js';
import { DEFAULTS, merge } from '../src/config.js';
import { parseDevices } from '../src/sources/gateway.js';
import { createDemo } from '../src/sources/demo.js';
import { loadPage } from './helpers/page.js';

const T = Date.UTC(2026, 0, 10, 12); const mac = (n) => `02:5e:10:00:01:${String(n).padStart(2, '0')}`;
const port = (name, up = true) => ({ name, up, linkBps: up ? 1e9 : null, txBytes: 0, rxBytes: 0 });
const row = (n, name, conn, on = true) => ({ mac: mac(n), name, conn, on });
const make = () => new Monitor({ config: { ...merge(DEFAULTS, { gateway: { pcPort: 'Port 1', routerPort: 'WAN/LAN Port' } }), home: '/nonexistent' }, store: new Store(), now: () => T });
const holds = (m) => m.snapshot().gatewayPorts.map((p) => (p.holds ? [...p.holds, p.more] : null));

test('a port says what the gateway lists on it, under the name you gave it; the PC\'s and the router\'s ports stay as they are', () => {
  const m = make();
  m.onGatewayDevices([row(1, 'Desktop-PC', 'Ethernet LAN-1'), row(3, 'Den-TV', 'Ethernet LAN-3'), row(4, null, 'Ethernet LAN-4'), row(5, 'Old-Box', 'Ethernet LAN-3', false), row(6, 'Phone', 'Wi-Fi / 5 GHz / Type: Home / Name: Ethernet LAN-3')]);
  m.onGateway({ ports: [port('Port 1'), port('Port 2', false), port('Port 3'), port('Port 4'), port('WAN/LAN Port')], wifiClients: [] }, T);
  assert.deepEqual(holds(m), [null, null, ['Den TV', 0], ['Unnamed device', 0], null]);
  assert.equal(m.snapshot().devices.length, 0); // it adds no devices
  m.rename('m-025e10000103', 'Big TV'); assert.deepEqual(holds(m)[2], ['Big TV', 0]);
});

test('a device the router once listed with no name takes the name the gateway gives', () => {
  const m = make(); m.onRouterClients([{ mac: mac(3), conn: 'Wired', online: true }], T);
  m.onGatewayDevices([row(3, 'Den-TV', 'Ethernet LAN-3')]); m.onGateway({ ports: [port('Port 1'), port('Port 3')], wifiClients: [] }, T);
  assert.deepEqual(holds(m)[1], ['Den TV', 0]);
});

test('several on one port are the first two and a count; a pulled cable forgets them at once', () => {
  const m = make(); const up = [port('Port 1'), port('Port 3')];
  m.onGatewayDevices([1, 2, 3, 4].map((n) => row(n, `Box ${n}`, 'Ethernet LAN-3')));
  m.onGateway({ ports: up, wifiClients: [] }, T); assert.deepEqual(holds(m)[1], ['Box 1', 'Box 2', 2]);
  m.onGateway({ ports: [port('Port 1'), port('Port 3', false)], wifiClients: [] }, T + 60e3); assert.equal(holds(m)[1], null);
  m.onGateway({ ports: up, wifiClients: [] }, T + 120e3); assert.equal(holds(m)[1], null); // something else may be on it now
});

test('the gateway\'s own page is read right: its cabled device is on port 1', () => {
  const m = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store: new Store(), now: () => T });
  m.onGatewayDevices(parseDevices(readFileSync(new URL('./fixtures/gateway-devices.html', import.meta.url), 'utf8')));
  m.onGateway({ ports: [port('Port 1'), port('Port 2')], wifiClients: [] }, T);
  assert.deepEqual(holds(m), [['Desktop PC', 0], null]);
});

test('the Gateway screen says it in words', async () => {
  const snap = createDemo({ start: Date.now() }).snapshot(Date.now());
  snap.gatewayPorts = [{ name: 'Port 2', up: true, linkMbps: 100, role: null, holds: ['Den TV', 'Printer'], more: 3 }, { name: 'Port 3', up: true, linkMbps: 1000, role: null }, { name: 'Port 4', up: false, linkMbps: null, role: null }];
  const page = await loadPage('web/index.html', { hash: '#network/gateway', answers: { 'api/snapshot': snap, 'api/session': { here: true, signedIn: true, passcodeSet: false } } });
  const said = [...page.html().matchAll(/<b>Port \d<\/b><small>([^<]*)</g)].map((x) => x[1]);
  assert.deepEqual(said, ['Den TV, Printer and 3 more · linked at 100 Mbps', 'Something is plugged in · linked at 1 Gbps', 'Nothing plugged in']);
});
