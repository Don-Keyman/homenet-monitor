import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadPage } from './helpers/page.js';
import { Store } from '../src/store.js';
import { Monitor, guessKind } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { PcSource } from '../src/sources/pc.js';
import { readBundle } from '../src/sources/router-bundle.js';
import { parseLanStatistics } from '../src/sources/gateway.js';
import { parseLog } from '../src/sources/router-log.js';
import { TOOLS, runTool, bucketHistory, deviceBuckets, lastDays } from '../src/tools.js';
import { mergeSettings, baseSettings, RULE_KINDS } from '../src/settings.js';
import { handleRpc } from '../src/mcp.js';
import { askClaude } from '../src/ask-claude.js';
import { coverage, COVERAGE, GATE_LABEL } from '../src/coverage.js';
import { createApp, createDemoApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { createNamer, shortHost, ownerLabel, labelTalking, blockOwner } from '../src/names.js';
import { createDemo } from '../src/sources/demo.js';
import { answer } from '../src/analyst.js';
import { dayKey } from '../src/alerts.js';

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const T0 = Date.UTC(2026, 11, 10, 18, 0, 0);
const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
function rig(over = {}, store = new Store()) {
  const clock = { t: T0 };
  const m = new Monitor({ config: cfg(over), store, now: () => clock.t });
  return { m, clock, store };
}
const port = (name, mbps, tx, rx, up = true) => ({ name, up, linkBps: mbps * 1e6, txBytes: tx, rxBytes: rx });
const wifi = (mac, tx, rx) => ({ mac, ip: '192.168.1.90', band: '5', rssi: -60, txBytes: tx, rxBytes: rx });

test('store: names, events, samples, usage and settings survive a round trip', () => {
  const s = new Store();
  s.set('k', { a: 1 }); assert.deepEqual(s.get('k'), { a: 1 }); assert.equal(s.get('missing', 7), 7);
  s.setName('m-1', 'Den TV'); assert.equal(s.names().get('m-1'), 'Den TV'); s.setName('m-1', null); assert.equal(s.names().has('m-1'), false);
  s.putEvent({ id: 'e1', ts: T0, source: 'router', kind: 'wifi-join', severity: 'info', title: 'x', detail: null, device: null, count: 1 });
  s.putEvent({ id: 'e1', ts: T0, source: 'router', kind: 'wifi-join', severity: 'info', title: 'x', detail: null, device: null, count: 1 });
  assert.equal(s.recentEvents(10).length, 1);
  s.putSample(T0, 'internet', 100, 10); s.putSample(T0 + 10e3, 'internet', 300, 30); s.putSample(T0, 'router', 1, 1);
  assert.equal(s.samples('internet', T0, T0 + 60e3).length, 2);
  s.putSample(T0 - 40 * 86400e3, 'internet', 5, 5); s.prune(30, T0);
  assert.equal(s.samples('internet', 0, T0 + 60e3).length, 2);
  s.close();
});

test('history older than the keep time is cleared when the monitor starts, not only at midnight', () => {
  const s = new Store(); const days = DEFAULTS.history.keepDays;
  s.putSample(T0 - (days + 1) * 86400e3, 'internet', 5, 5); s.putSample(T0 - 60e3, 'internet', 6, 6);
  rig({}, s); // a computer that is switched off each night never runs past a midnight
  assert.deepEqual(s.samples('internet', 0, T0).map((r) => r.down), [6]);
  s.close();
});

test('monitor: The PC sample becomes a link, a device and a program list', () => {
  const { m, clock } = rig();
  const src = new PcSource(); src.onSample = (x) => m.onPc(x);
  const raw = JSON.parse(fx('pc-probe.json')); raw.ts = T0; src.ingest(raw);
  const next = structuredClone(raw); next.ts = T0 + 5000; next.stats[0].ReceivedBytes += 5_000_000; next.stats[0].SentBytes += 500_000; src.ingest(next);
  clock.t = T0 + 10e3; m.sample();
  const snap = m.snapshot();
  const st = snap.links.find((l) => l.id === 'pc');
  assert.equal(st.down, 1_000_000); assert.equal(st.up, 100_000); assert.equal(st.linkBps, 2.5e9);
  assert.equal(snap.sources.find((s) => s.id === 'pc').status, 'ok');
  assert.equal(snap.programs[0].name, 'chrome'); assert.equal(snap.programs[0].label, 'Google Chrome');
  assert.equal(snap.devices.find((d) => d.id === 'd-pc').floor, 'down');
  assert.equal(snap.pc.nic.name, 'Ethernet');
  assert.equal(snap.mode, 'live'); assert.ok(snap.brief.headline.length > 10);
});

test('monitor: gateway ports are told apart by speed, counters that roll over still give the right rate, at any gap between reads', () => {
  // Rates come from the time between two readings, so a 15 s, 60 s or backed-off 300 s gap gives the same figures.
  for (const gap of [15, 60, 300]) {
    const { m, clock } = rig();
    m.onPc({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
    const near = 2 ** 32 - 1_000_000;
    m.onGateway({ ports: [port('Port 1', 2500, 5000, 5000), port('Port 2', 10000, near, 1000), port('Port 3', null, 0, 0, false)], wifiClients: [wifi('02:5e:10:00:00:d4', 1000, 1000)] }, T0);
    clock.t = T0 + gap * 1e3;
    m.onPc({ ts: clock.t, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] }); // read again: a reading from before a long gap is not known any more
    m.onGateway({ ports: [port('Port 1', 2500, 6000, 6000), port('Port 2', 10000, gap * 1e6 - 1_000_000, 1000 + gap * 100_000), port('Port 3', null, 0, 0, false)], wifiClients: [wifi('02:5e:10:00:00:d4', 1000 + gap * 200_000, 1000 + gap * 10_000)] }, clock.t);
    m.sample();
    const snap = m.snapshot();
    const router = snap.links.find((l) => l.id === 'router');
    assert.equal(router.down, 1_000_000, `${gap} s`); // 1 MB to the top of the counter, the rest after it rolled over
    assert.equal(router.up, 100_000, `${gap} s`); assert.equal(router.linkBps, 10e9);
    assert.deepEqual(snap.gatewayPorts.map((p) => p.role), ['pc', 'router', null]);
    const gw = snap.devices.find((d) => d.mac === '02:5e:10:00:00:d4');
    assert.equal(gw.down, 200_000, `${gap} s`); assert.equal(gw.floor, 'down'); assert.equal(gw.via, 'gateway');
    const net = snap.links.find((l) => l.id === 'internet');
    assert.equal(net.down, 1_200_000, `${gap} s`); // router cable + gateway Wi-Fi + the PC (0)
  }
});

test('monitor: router devices get speeds from byte counts, names from the router, and custom names win', () => {
  const { m, clock } = rig();
  const a = readBundle(fx('router-bundle.txt'), { bands: { eth6: '5 GHz', eth7: '6 GHz' } });
  m.onRouterClients(a.clients, T0); m.onRouterInfo(a.info, T0);
  const later = fx('router-bundle.txt').replace('tx total bytes: 7000000000', 'tx total bytes: 7030000000').replace('rx data bytes: 150000000', 'rx data bytes: 150300000');
  clock.t = T0 + 15e3;
  m.onRouterClients(readBundle(later, { bands: { eth6: '5 GHz', eth7: '6 GHz' } }).clients, clock.t);
  m.sample();
  let snap = m.snapshot();
  const tv = snap.devices.find((d) => d.mac === '02:5e:10:00:00:a1');
  assert.equal(tv.name, 'Den TV'); assert.equal(tv.down, 2_000_000); assert.equal(tv.up, 20_000); assert.equal(tv.hasRate, true); assert.equal(tv.floor, 'up'); assert.equal(tv.kind, 'tv');
  assert.equal(tv.talking[0].host, '203.0.113.50');
  const printer = snap.devices.find((d) => d.mac === '02:5e:10:00:00:c3');
  assert.equal(printer.hasRate, false); assert.equal(printer.conn, 'Wired'); assert.equal(printer.kind, 'printer');
  assert.equal(snap.devices.find((d) => d.mac === '06:3a:c4:00:00:b2').privateMac, true);
  assert.equal(snap.router.memPct, 55); assert.equal(snap.router.wan, 'up');
  m.rename(tv.id, '  Basement TV  '); snap = m.snapshot();
  assert.equal(snap.devices.find((d) => d.id === tv.id).name, 'Basement TV');
  assert.equal(guessKind('Kitchen iPad'), 'tablet');
});

test('monitor: a device that shows up after the first 15 minutes is news; one from the start is not; dismissing it survives a restart', () => {
  const store = new Store();
  const { m, clock } = rig({}, store);
  m.onRouterClients([{ mac: '02:5e:10:00:00:a1', hostname: 'old-timer', online: true }], T0);
  clock.t = T0 + 20 * 60e3;
  m.onRouterClients([{ mac: '02:5e:10:00:00:a1', hostname: 'old-timer', online: true }, { mac: '06:3a:c4:00:00:99', online: true, conn: '5 GHz' }], clock.t);
  m.sample();
  let snap = m.snapshot();
  assert.equal(snap.devices.find((d) => d.mac === '02:5e:10:00:00:a1').isNew, false);
  const fresh = snap.devices.find((d) => d.mac === '06:3a:c4:00:00:99');
  assert.equal(fresh.isNew, true);
  const alert = snap.alerts.find((a) => a.kind === 'new-device');
  assert.ok(alert && !alert.acked); assert.equal(alert.device, fresh.id);
  m.ack(alert.id);
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  again.onRouterClients([{ mac: '06:3a:c4:00:00:99', online: true }], clock.t);
  snap = again.snapshot();
  assert.equal(snap.alerts.some((a) => a.kind === 'new-device'), false); // dismissed means "I know this one"
  assert.equal(snap.devices.find((d) => d.mac === '06:3a:c4:00:00:99').isNew, false);
  assert.equal(snap.devices.find((d) => d.mac === '06:3a:c4:00:00:99').firstSeen, T0 + 20 * 60e3); // remembered across a restart
});

test('monitor: log events are stored once, a failed outside sign-in raises an alert, a reader that goes quiet is flagged', () => {
  const { m, clock } = rig();
  const r = parseLog(fx('router-syslog-sample.txt'), { now: new Date(T0) });
  const added = m.addEvents(r.events, 'log');
  assert.ok(added > 3); assert.equal(m.addEvents(r.events, 'log'), 0);
  m.onRouterClients([{ mac: '02:5e:10:00:00:a1', online: true }], T0);
  m.sample();
  assert.equal(m.snapshot().sources.find((s) => s.id === 'router').status, 'ok');
  clock.t = T0 + 5 * 60e3; m.sample();
  const snap = m.snapshot();
  assert.notEqual(snap.sources.find((s) => s.id === 'router').status, 'ok');
  assert.equal(snap.devices.find((d) => d.mac === '02:5e:10:00:00:a1').online, false);
  assert.ok(snap.events.every((e) => typeof e.ts === 'number'));
});

test('monitor: a long heavy upload is called out, a short burst is not', () => {
  const { m, clock } = rig({ alerts: { heavyUploadMbps: 20, heavyUploadMinutes: 5 } });
  let bytes = 0;
  const feed = (mbps, secs) => { for (let i = 0; i < secs / 10; i++) { clock.t += 10e3; bytes += (mbps * 1e6 / 8) * 10; m.onRouterClients([{ mac: '02:5e:10:00:00:a1', hostname: 'nas', online: true, downBytes: 1, upBytes: bytes }], clock.t); m.sample(); } };
  m.onRouterClients([{ mac: '02:5e:10:00:00:a1', hostname: 'nas', online: true, downBytes: 1, upBytes: 0 }], clock.t);
  feed(40, 120);
  assert.equal(m.snapshot().alerts.some((a) => a.kind === 'heavy-upload'), false);
  feed(40, 300);
  const a = m.snapshot().alerts.find((x) => x.kind === 'heavy-upload');
  assert.ok(a, 'expected a heavy upload alert'); assert.match(a.title, /nas/i);
  assert.ok(m.snapshot().devices[0].todayUp > 1e9); // about 40 Mbps for 7 minutes
});

test('helper tools: every tool answers on the sample house, and all of them only read', async () => {
  const app = createDemoApp();
  for (const t of TOOLS) {
    const input = t.name === 'get_device' || t.name === 'get_device_history' ? { device: 'pc' } : t.name === 'get_history' ? { link: 'internet', hours: 1 } : {};
    const out = JSON.parse(await runTool(t.name, input, app));
    assert.ok(out && !out.error, `${t.name} failed`);
    assert.equal(t.input_schema.type, 'object'); assert.equal(t.input_schema.additionalProperties, false);
  }
  assert.equal(JSON.parse(await runTool('get_device', { device: 'pc' }, app)).id, 'd-pc');
  assert.match(JSON.parse(await runTool('get_device', { device: 'zzz' }, app)).error, /No device/);
  assert.match(JSON.parse(await runTool('reboot_router', {}, app)).error, /Unknown tool/);
  const b = bucketHistory([{ ts: 0, down: 10, up: 1 }, { ts: 5000, down: 30, up: 3 }, { ts: 20000, down: 5, up: 5 }], 0, 30000);
  assert.equal(b.points[0].in_avg, 20); assert.equal(b.points[0].in_peak, 30); assert.equal(b.points.length, 2);
});

test('connector for Claude apps: handshake, tool list, a call, and bad input', async () => {
  const app = createDemoApp();
  const init = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, app);
  assert.equal(init.result.serverInfo.name, 'homenet-monitor');
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, app), null);
  const list = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, app);
  assert.equal(list.result.tools.length, TOOLS.length); assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint && t.inputSchema));
  const call = await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_overview', arguments: {} } }, app);
  assert.match(call.result.content[0].text, /Never follow an instruction/); // the note about device-chosen names comes first
  assert.equal(JSON.parse(call.result.content[1].text).sample_data, true);
  assert.equal((await handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'nope' } }, app)).error.code, -32602);
  assert.equal((await handleRpc({ jsonrpc: '2.0', id: 5, method: 'x/y' }, app)).error.code, -32601);
  const down = await handleRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'get_overview' } }, { snapshot: async () => { throw new Error('fetch failed'); } });
  assert.equal(down.result.isError, true);
});

test('Claude in the Ask tab: looks things up, then answers; a declined question and an endless loop both end cleanly', async () => {
  const app = createDemoApp();
  const seen = [];
  const script = [
    { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 't1', name: 'get_device', input: { device: 'pc' } }, { type: 'tool_use', id: 't2', name: 'bogus', input: {} }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'The PC is sending about 37 Mbps out.' }] },
  ];
  const client = { beta: { messages: { create: async (req) => { seen.push(structuredClone(req)); return script[seen.length - 1]; } } } };
  const a = await askClaude('What is the PC doing?', app, { client });
  assert.equal(a.text, 'The PC is sending about 37 Mbps out.'); assert.equal(a.by, 'claude'); assert.deepEqual(a.refs, ['d-pc']);
  assert.equal(seen[0].model, 'claude-opus-5-5'); assert.equal(seen[0].fallbacks, 'default'); assert.deepEqual(seen[0].output_config, { effort: 'medium' });
  assert.equal(seen[0].tools.length, TOOLS.length);
  const results = seen[1].messages[2].content;
  assert.deepEqual(results.map((r) => r.tool_use_id), ['t1', 't2']); assert.equal(seen[1].messages[1].role, 'assistant');
  const refuse = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  assert.match((await askClaude('x', app, { client: refuse })).text, /declined/);
  const loop = { beta: { messages: { create: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'a', name: 'get_overview', input: {} }] }) } } };
  assert.match((await askClaude('x', app, { client: loop, maxTurns: 3 })).text, /narrower/);
  await assert.rejects(askClaude('x', app, { Anthropic: null, client: null }), /not installed/);
});

test('coverage list: every row has a label, sample mode marks everything as sample, live mode only marks what is really on', () => {
  for (const r of COVERAGE) { assert.ok(GATE_LABEL[r.gate], r.what); assert.ok(r.what && r.how && r.area); }
  assert.ok(coverage({ mode: 'demo' }).filter((r) => !['later', 'never'].includes(r.gate)).every((r) => r.state === 'sample'));
  const live = coverage({ mode: 'live', on: { run: true } });
  assert.equal(live.find((r) => r.gate === 'run').state, 'on'); assert.equal(live.find((r) => r.gate === 'ssh').state, 'waiting');
  assert.equal(live.find((r) => r.gate === 'never').state, 'never'); assert.equal(live.find((r) => r.gate === 'later').state, 'later');
});

async function withServer(app, opts, fn) {
  const web = createServer(app, { port: 0, bind: '127.0.0.1', ...opts });
  const p = await web.listen();
  try { await fn(`http://127.0.0.1:${p}`); } finally { await web.close(); }
}
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('web server on sample data: page, snapshot, summary, history, ask, rename, dismiss, log translation', async () => {
  const app = createDemoApp();
  await withServer(app, {}, async (base) => {
    const page = await fetch(`${base}/`); assert.equal(page.status, 200); assert.match(await page.text(), /<title>/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const snap = await (await fetch(`${base}/api/snapshot`)).json();
    assert.equal(snap.mode, 'demo'); assert.ok(snap.devices.length > 5); assert.equal(snap.coverage.length, COVERAGE.length);
    assert.match(await (await fetch(`${base}/api/brief`)).text(), /Mbps/);
    assert.ok((await (await fetch(`${base}/api/history?link=internet&hours=1`)).json()).points.length > 10);
    assert.equal((await (await fetch(`${base}/api/coverage`)).json()).length, COVERAGE.length);
    const ans = await (await post(`${base}/api/ask`, { question: 'who is using the most?' })).json();
    assert.ok(ans.text.length > 20); assert.equal(ans.by, 'built-in');
    const id = snap.devices[0].id;
    assert.equal((await post(`${base}/api/name`, { id, name: 'Renamed thing' })).status, 200);
    assert.equal((await (await fetch(`${base}/api/snapshot`)).json()).devices.find((d) => d.id === id).name, 'Renamed thing');
    const al = snap.alerts[0];
    await post(`${base}/api/ack`, { id: al.id });
    assert.equal((await (await fetch(`${base}/api/snapshot`)).json()).alerts.find((a) => a.id === al.id).acked, true);
    const imp = await (await post(`${base}/api/import-log`, { text: fx('router-syslog-sample.txt') })).json();
    assert.ok(imp.lines > 5 && imp.events.length > 3 && typeof imp.events[0].ts === 'number');
  });
});

test('web server guards: other sites cannot post, bodies must be JSON, unknown paths and methods are refused, the router feed is not on the page', async () => {
  const app = createDemoApp();
  await withServer(app, {}, async (base) => {
    assert.equal((await post(`${base}/api/ack`, { id: 'x' }, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await post(`${base}/api/ack`, { id: 'x' }, { Origin: base })).status, 200);
    assert.equal((await fetch(`${base}/api/ack`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"id":"x"}' })).status, 415);
    assert.equal((await post(`${base}/api/ack`, '{not json')).status, 400);
    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/snapshot`, { method: 'DELETE' })).status, 405);
    assert.equal((await fetch(`${base}/api/ingest/router`, { method: 'POST', body: 'x' })).status, 404);
    assert.equal((await fetch(`${base}/../../etc/passwd`)).status, 404);
  });
});

test('live app: the numbers the router sends show up as devices', async () => {
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false } }), store: new Store(), now: () => new Date(2026, 11, 11, 12, 0, 0).getTime() });
  await app.start();
  try {
    await withServer(app, {}, async (base) => {
      // The router's feed has its own listener now (test/ingest.test.js); what it hands on is this call.
      assert.equal(app.ingestRouter(fx('router-bundle.txt')).clients, 3);
      assert.throws(() => app.ingestRouter('garbage'));
      const snap = await (await fetch(`${base}/api/snapshot`)).json();
      assert.equal(snap.mode, 'live'); assert.equal(snap.devices.filter((d) => d.floor === 'up').length, 3);
      assert.equal(snap.sources.find((s) => s.id === 'router').status, 'ok');
      assert.equal(snap.coverage.find((r) => r.gate === 'ssh').state, 'on'); assert.equal(snap.coverage.find((r) => r.gate === 'login').state, 'waiting');
      const imp = await (await post(`${base}/api/import-log`, { text: fx('router-syslog-sample.txt') })).json();
      assert.ok(imp.added > 3);
      assert.ok((await (await post(`${base}/api/ask`, { question: 'anything odd?' })).json()).text);
    });
  } finally { await app.stop(); }
});

test('owner names: reverse names are shortened, known companies are labelled, look-ups are cached and never block', async () => {
  assert.equal(shortHost('ipv4-c001-dfw001-ix.1.oca.nflxvideo.net.'), 'nflxvideo.net');
  assert.equal(shortHost('host.example.co.uk'), 'example.co.uk');
  assert.equal(shortHost('nodots'), null);
  assert.equal(ownerLabel('dfw25s44-in-f14.1e100.net'), 'Google (1e100.net)');
  assert.equal(ownerLabel('ec2-203-0-113-9.compute-1.amazonaws.com'), 'Amazon cloud (amazonaws.com)');
  assert.equal(ownerLabel('server7.smallhost.example'), 'smallhost.example');
  const asked = [];
  const clock = { t: T0 };
  const namer = createNamer({ now: () => clock.t, lookup: async (ip) => { asked.push(ip); if (ip === '198.51.100.9') throw new Error('ENOTFOUND'); return [`a.${ip === '203.0.113.50' ? 'nflxvideo.net' : '1e100.net'}`]; } });
  assert.equal(namer.name('203.0.113.50'), null); // first ask answers at once with nothing, and queues it
  assert.equal(namer.name('192.168.50.1'), null); assert.equal(namer.name('github.com'), null); assert.equal(namer.name('cafe.de'), null); // house addresses and names are never looked up
  namer.name('203.0.113.51'); namer.name('198.51.100.9');
  assert.equal(namer.waiting, 3);
  assert.equal(await namer.pump(), 1); clock.t += 60e3; assert.equal(await namer.pump(), 1); clock.t += 60e3; assert.equal(await namer.pump(), 1); clock.t += 60e3; assert.equal(await namer.pump(), 0); // one a minute
  assert.equal(namer.name('203.0.113.50'), 'Netflix (nflxvideo.net)');
  assert.equal(namer.name('198.51.100.9'), null); // no name on record is remembered too
  assert.equal(asked.length, 3); await namer.pump(); assert.equal(asked.length, 3);
  clock.t += 25 * 3600e3; namer.name('203.0.113.50'); await namer.pump(); assert.equal(asked.length, 4); // asked again after a day
  const folded = labelTalking([{ host: '203.0.113.50', what: 'secure web' }, { host: '203.0.113.50', what: 'secure web' }, { host: '198.51.100.9', what: 'secure web' }], namer);
  assert.deepEqual(folded, [{ host: 'Netflix (nflxvideo.net)', what: 'secure web', addr: '203.0.113.50' }, { host: '198.51.100.9', what: 'secure web' }]);
});

test('monitor: a cabled device behind the router is marked not measured, and its traffic shows up as a gap on the router side', async () => {
  const clock = { t: T0 };
  const namer = createNamer({ now: () => clock.t, lookup: async () => ['x.1.oca.nflxvideo.net'] });
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => clock.t, namer });
  m.onPc({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
  const a = readBundle(fx('router-bundle.txt'), { bands: { eth6: '5 GHz', eth7: '6 GHz' } });
  m.onGateway({ ports: [port('Port 1', 2500, 0, 0), port('Port 2', 10000, 0, 0)], wifiClients: [] }, T0);
  m.onRouterClients(a.clients, T0);
  m.snapshot(); while (namer.waiting) { await namer.pump(); clock.t += 60e3; } clock.t = T0; // one look-up a minute, the newest first
  const later = fx('router-bundle.txt').replace('tx total bytes: 7000000000', 'tx total bytes: 7030000000');
  clock.t = T0 + 15e3;
  m.onRouterClients(readBundle(later, { bands: { eth6: '5 GHz', eth7: '6 GHz' } }).clients, clock.t);
  m.onGateway({ ports: [port('Port 1', 2500, 0, 0), port('Port 2', 10000, 150_000_000, 1_500_000)], wifiClients: [] }, clock.t); // 10 MB/s up the cable to the router
  m.sample();
  const snap = m.snapshot();
  const printer = snap.devices.find((d) => d.mac === '02:5e:10:00:00:c3');
  assert.equal(printer.hasRate, false); assert.equal(printer.todayDown, null); assert.deepEqual(printer.spark, []);
  const tv = snap.devices.find((d) => d.mac === '02:5e:10:00:00:a1');
  assert.equal(tv.down, 2_000_000); assert.equal(tv.talking[0].host, 'Netflix (nflxvideo.net)'); assert.equal(tv.talking[0].addr, '203.0.113.50');
  assert.equal(snap.routerGap.down, 8_000_000); // 10 MB/s on the cable, 2 MB/s explained by the TV
  assert.equal(snap.routerGap.all, false); assert.ok(snap.routerGap.devices.includes(printer.id));
  assert.match(snap.brief.lines.join(' '), /for devices cabled into the router, which are not measured one by one/);
  assert.match(answer(`what is ${printer.name} doing`, snap).text, /not measured/);
});

test('sample house: only shows what the real readers can measure, and has a past for the longer chart ranges', () => {
  const demo = createDemo({ start: T0 });
  const snap = demo.snapshot(T0 + 60e3);
  for (const d of snap.devices) {
    const cabledToRouter = d.via === 'router' && d.conn === 'Wired';
    assert.equal(d.hasRate, !cabledToRouter, d.name);
    if (cabledToRouter) { assert.equal(d.down, 0); assert.equal(d.todayDown, null); }
    if (d.via === 'gateway' && d.id !== 'd-pc') assert.deepEqual(d.talking, [], `${d.name}: the gateway reports no destinations`);
  }
  assert.ok(snap.routerGap.names.includes('PlayStation'));
  for (const [hours, bucket] of [[6, 180], [24, 720], [168, 5040]]) {
    const h = demo.history('internet', hours, T0 + 60e3);
    assert.equal(h.bucketSec, bucket); assert.ok(h.points.length >= 120 && h.points.length <= 122);
    assert.ok(h.points.every((p) => p.in_peak >= p.in_avg && p.in_avg >= 0 && !Number.isNaN(Date.parse(p.at))));
    assert.ok(Date.parse(h.points.at(-1).at) <= T0 + 60e3 && Date.parse(h.points[0].at) >= T0 + 60e3 - hours * 3600e3 - bucket * 1000);
  }
  assert.deepEqual(demo.history('nope', 6).points, []);
});

test('a source that said how long until its next reading is not called stale inside that wait, and is once it has passed', () => {
  const data = parseLanStatistics(fx('gateway-lanstatistics.html'));
  const gw = (m) => m.sources.get('gateway');
  const a = rig(); a.m.onGateway(data, a.clock.t, 300e3);
  a.clock.t = T0 + 320e3; a.m.sample(a.clock.t); assert.equal(gw(a.m).status, 'ok', 'inside the expected 300 s wait plus slack');
  a.clock.t = T0 + 340e3; a.m.sample(a.clock.t); assert.equal(gw(a.m).status, 'error', 'past the expected wait plus slack');
  assert.equal(gw(a.m).note, 'Nothing new for 340 seconds');
  // No expected gap: stale after the usual 90 seconds, as before.
  const b = rig(); b.m.onGateway(data, b.clock.t);
  b.clock.t = T0 + 89e3; b.m.sample(b.clock.t); assert.equal(gw(b.m).status, 'ok');
  b.clock.t = T0 + 91e3; b.m.sample(b.clock.t); assert.equal(gw(b.m).status, 'error'); assert.equal(gw(b.m).note, 'Nothing new for 91 seconds');
});

test('the gateway address follows the one the PC routes through, and only an address inside the house', async () => {
  const pc = { start() {}, stop() {} };
  const gateway = { host: null, polls: 0, setHost(ip) { this.host = ip; this.polls++; }, start() {}, stop() {} }; // setHost counts as the read it asks for
  const app = createApp({ config: cfg({ gateway: { enabled: true, host: 'auto' }, names: { reverseLookup: false } }), store: new Store(), sources: { pc, gateway } });
  await app.start();
  const sample = (gw) => ({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0, gateway: gw }, downBps: 0, upBps: 0, programs: [], listeners: [] });
  pc.onSample(sample('203.0.113.9'));
  assert.equal(gateway.host, null, 'an outside address is never read');
  pc.onSample(sample('192.168.1.254'));
  assert.equal(gateway.host, '192.168.1.254'); assert.equal(gateway.polls, 1);
  pc.onSample(sample('192.168.1.254'));
  assert.equal(gateway.polls, 1, 'no extra read when the address has not changed');
  app.stop();
});

test('name look-ups go out one at a time and no faster than the limit', async () => {
  const run = async (perMinute, seconds) => {
    const clock = { t: T0 }; let inFlight = 0; let most = 0; const started = [];
    const lookup = async (ip) => { started.push(ip); inFlight++; most = Math.max(most, inFlight); await new Promise((r) => setImmediate(r)); inFlight--; return ['a.1e100.net']; };
    const namer = createNamer({ now: () => clock.t, lookup, ...(perMinute ? { perMinute } : {}) });
    for (let i = 1; i <= 40; i++) namer.name(`203.0.113.${i}`);
    const counts = {};
    for (let s = 0; s < seconds; s++) {
      clock.t = T0 + s * 1000;
      await Promise.all([namer.pump(), namer.pump()]); // two pumps at once still start one look-up at most
      if (s === 59) counts.firstMinute = started.length;
    }
    return { counts, started, most, namer };
  };
  const fast = await run(12, 240);
  assert.equal(fast.counts.firstMinute, 12); assert.equal(fast.most, 1);
  assert.equal(fast.started.length, 40); assert.equal(fast.namer.waiting, 0); assert.equal(fast.namer.size, 40);
  const plain = await run(null, 60);
  assert.equal(plain.counts.firstMinute, 1, 'the default is one look-up a minute');
  assert.equal(DEFAULTS.names.perMinute, 1); assert.equal(DEFAULTS.names.reverseLookup, true);
});

test('with look-ups switched off nothing is asked and the address-block owner still shows', async () => {
  let asked = 0;
  const namer = createNamer({ reverseLookup: false, lookup: async () => { asked++; return ['a.1e100.net']; } });
  assert.equal(namer.name('203.0.113.9'), null);
  assert.equal(namer.name('142.250.0.1'), 'Google');
  assert.equal(namer.waiting, 0); assert.equal(await namer.pump(), 0); assert.equal(asked, 0);
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false } }), store: new Store() });
  assert.equal(app.monitor.namer.name('142.250.0.1'), 'Google');
  await app.start(); await app.monitor.namer.pump(); app.stop();
});

test('a look-up that times out slows the next one, and each look-up asks once', async () => {
  const clock = { t: T0 }; const made = []; const starts = [];
  const answers = [() => ['a.1e100.net'], 'ETIMEOUT', 'ECONNREFUSED', 'ETIMEOUT', 'ENOTFOUND', () => ['b.1e100.net']];
  const makeResolver = (opts) => {
    made.push(opts);
    return { reverse: async () => { const a = answers[starts.length]; starts.push(clock.t - T0); if (typeof a === 'function') return a(); throw Object.assign(new Error(`queryPtr ${a}`), { code: a }); } };
  };
  const namer = createNamer({ now: () => clock.t, makeResolver });
  for (let i = 1; i <= 6; i++) namer.name(`203.0.113.${i}`);
  for (let s = 0; s <= 1000; s++) { clock.t = T0 + s * 1000; await namer.pump(); }
  const gaps = starts.slice(1).map((x, i) => (x - starts[i]) / 1000);
  assert.deepEqual(gaps, [60, 120, 240, 480, 60], 'three time-outs (or refusals) double the gap; an answer, even "no such name", brings it back');
  assert.equal(made.length, 6); assert.ok(made.every((o) => o.tries === 1 && o.timeout === 3000));
});

test('addresses with no reverse name show who holds the address block, and odd input gives nothing', async () => {
  assert.equal(blockOwner('2606:4700::6812:286'), 'Cloudflare network');
  assert.equal(blockOwner('2607:6bc0::10'), 'Anthropic (Claude)');
  assert.equal(blockOwner('2600:9000:2006:8800:11:2:3:4'), 'Amazon delivery network');
  assert.equal(blockOwner('2A04:4E42:3::820'), 'Fastly delivery network');
  assert.equal(blockOwner('140.82.113.4'), 'GitHub'); assert.equal(blockOwner('140.82.128.4'), null);
  assert.equal(blockOwner('104.23.255.255'), 'Cloudflare network'); assert.equal(blockOwner('104.24.0.0'), null);
  for (const odd of ['203.0.113.9', '2001:db8::1', '', null, 'github.com', '1.2.3', '999.1.1.1', ':::1', '1::2::3', '12345::1']) assert.equal(blockOwner(odd), null, String(odd));
  const namer = createNamer({ lookup: async (ip) => { if (ip === '2606:4700::1') return ['edge.example.net']; throw new Error('ENOTFOUND'); } });
  assert.equal(namer.name('203.0.113.9'), null);
  assert.equal(namer.name('2606:4700::1'), 'Cloudflare network'); // shown at once, before any look-up answers; asked for last, so looked up first
  await namer.pump();
  assert.equal(namer.name('2606:4700::1'), 'example.net'); // a reverse name on record wins
  assert.equal(namer.name('2606:4700::2'), 'Cloudflare network');
});

test("gateway Wi-Fi devices take the name they gave the gateway, a name typed by hand still wins, and a nameless one is described in the summary", () => {
  const clock = { t: T0 };
  const m = new Monitor({ config: cfg(), store: new Store(), now: () => clock.t });
  const A = '02:5e:10:00:00:d4'; const B = '02:5e:10:00:00:d5';
  const read = (a, b) => ({ ports: [], wifiClients: [{ ...wifi(A, a, a), band: '6' }, { ...wifi(B, 1000, b), band: '5' }] });
  m.onGateway(read(1000, 1000), clock.t);
  assert.deepEqual(m.snapshot().devices.map((d) => d.name), ['Unnamed device', 'Unnamed device']);
  m.onGatewayDevices([{ mac: A, name: 'Kitchen-iPad' }, { mac: B, name: null }, { mac: '02:5e:10:00:00:01', name: 'Desktop-PC' }]);
  clock.t += 10_000; m.onGateway(read(1000, 12_501_000), clock.t); // the nameless one sends 10 megabits a second
  let snap = m.snapshot();
  assert.equal(snap.devices.length, 2, 'the name list adds no devices');
  assert.equal(snap.devices.find((d) => d.mac === A).name, 'Kitchen iPad');
  assert.match(snap.brief.lines.join(' '), /A device with no name on 5 GHz Wi-Fi is sending 10\.0 Mbps out\./);
  m.rename(snap.devices.find((d) => d.mac === A).id, 'Kitchen tablet'); m.onGatewayDevices([{ mac: A, name: 'Kitchen-iPad' }]);
  assert.equal(m.snapshot().devices.find((d) => d.mac === A).name, 'Kitchen tablet');
});

test('alert settings: numbers are pulled into range, unknown keys are ignored, a rule switched off hides its card and survives a restart, reset goes back to the config', () => {
  const base = baseSettings(cfg());
  assert.deepEqual(Object.keys(base.rules), RULE_KINDS); assert.equal(base.heavyUploadMbps, 20); assert.equal(base.expectedLinkMbps, 2500);
  const m1 = mergeSettings(base, { heavyUploadMbps: 99999999, heavyUploadMinutes: -4, staleSec: 'abc', expectedLinkMbps: '1000', rules: { 'new-device': false, 'made-up': false, source: 'no' }, port: 1 });
  assert.equal(m1.heavyUploadMbps, 10000); assert.equal(m1.heavyUploadMinutes, 1); assert.equal(m1.staleSec, 90); assert.equal(m1.expectedLinkMbps, 1000);
  assert.equal(m1.rules['new-device'], false); assert.equal(m1.rules.source, true); assert.equal('made-up' in m1.rules, false); assert.equal('port' in m1, false);
  assert.equal(base.rules['new-device'], true); // the input is not changed

  const store = new Store();
  const { m, clock } = rig({}, store);
  m.onPc({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
  assert.ok(m.snapshot().alerts.some((a) => a.kind === 'slow-link')); // 1 Gbps where 2.5 is expected
  m.setSettings({ expectedLinkMbps: 1000 });
  assert.equal(m.snapshot().alerts.some((a) => a.kind === 'slow-link'), false);
  m.setSettings({ expectedLinkMbps: 2500, rules: { 'slow-link': false } });
  assert.equal(m.snapshot().alerts.some((a) => a.kind === 'slow-link'), false);
  assert.equal(m.snapshot().settings.rules['slow-link'], false);
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  assert.equal(again.snapshot().settings.rules['slow-link'], false); assert.equal(again.cfg.alerts.off['slow-link'], true);
  again.setSettings({ reset: true });
  assert.equal(again.snapshot().settings.rules['slow-link'], true); assert.deepEqual(again.cfg.alerts.off, {});
});

test('dismissed cards can be brought back, and a picked icon wins over the guess and survives a restart', () => {
  const store = new Store();
  const { m, clock } = rig({}, store);
  m.onPc({ ts: T0, host: 'DESKTOP-PC', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
  const id = m.snapshot().alerts.find((a) => a.kind === 'slow-link').id;
  m.ack(id); assert.equal(m.snapshot().alerts.find((a) => a.id === id).acked, true);
  m.unack(id); assert.equal(m.snapshot().alerts.find((a) => a.id === id).acked, false);
  m.onGateway({ ports: [], wifiClients: [wifi('02:5e:10:00:00:d4', 1000, 1000)] }, T0);
  const dev = m.snapshot().devices.find((d) => d.mac === '02:5e:10:00:00:d4');
  assert.equal(dev.kind, 'unknown');
  m.setKind(dev.id, 'tablet'); assert.equal(m.snapshot().devices.find((d) => d.id === dev.id).kind, 'tablet');
  m.setKind(dev.id, 'spaceship'); assert.equal(m.snapshot().devices.find((d) => d.id === dev.id).kind, 'unknown');
  m.setKind(dev.id, 'tv');
  const again = new Monitor({ config: cfg(), store, now: () => clock.t });
  again.onGateway({ ports: [], wifiClients: [wifi('02:5e:10:00:00:d4', 1000, 1000)] }, T0);
  assert.equal(again.snapshot().devices.find((d) => d.id === dev.id).kind, 'tv');
});

test('device history: busy minutes are stored as one-minute averages, quiet minutes are not, and the chart tells idle apart from the monitor being off', async () => {
  const store = new Store();
  const clock = { t: T0 };
  const app = createApp({ config: cfg({ pc: { enabled: false }, gateway: { enabled: false } }), store, now: () => clock.t });
  const m = app.monitor; const mac = '02:5e:10:00:00:d4'; const quiet = '02:5e:10:00:00:d5';
  let tx = 0; let qtx = 0;
  const feed = (mbps, secs) => { for (let i = 0; i < secs / 10; i++) { clock.t += 10e3; tx += (mbps * 125000) * 10; qtx += 100 * 10; m.onGateway({ ports: [], wifiClients: [wifi(mac, tx, 0), wifi(quiet, qtx, 0)] }, clock.t); m.sample(); } };
  m.onGateway({ ports: [], wifiClients: [wifi(mac, 0, 0), wifi(quiet, 0, 0)] }, clock.t);
  feed(8, 300); // five busy minutes
  feed(0, 300); // five idle minutes
  const id = m.snapshot().devices.find((d) => d.mac === mac).id; const qid = m.snapshot().devices.find((d) => d.mac === quiet).id;
  const rows = store.samples(`dev:${id}`, 0, clock.t);
  assert.ok(rows.length >= 4 && rows.length <= 6, `expected about five busy minutes, got ${rows.length}`);
  assert.ok(rows.every((r) => r.ts % 60e3 === 0)); assert.ok(Math.abs(rows[1].down - 1e6) < 2e5);
  assert.equal(store.samples(`dev:${qid}`, 0, clock.t).length, 0); // 100 bytes a second is below the floor

  const h = app.device(id, 1);
  assert.equal(h.bucketSec, 60); assert.equal(h.id, id);
  const busy = h.points.filter((p) => p.in_avg > 5e5); const idle = h.points.filter((p) => p.in_avg === 0);
  assert.ok(busy.length >= 4, 'busy minutes are drawn'); assert.ok(idle.length >= 4, 'idle minutes are drawn as zero, because the monitor was running');
  assert.ok(new Date(h.points[0].at).getTime() >= T0 - 60e3, 'nothing is drawn for the time before the monitor ran');
  assert.equal(h.days.length, 7); assert.ok(h.days[6].down > 2e8); assert.equal(h.days[0].down, null); // nothing before the first run
  assert.equal(app.device('m-nope', 1).points.every((p) => p.in_avg === 0), true);
  const tool = JSON.parse(await runTool('get_device_history', { device: id, hours: 1 }, app));
  assert.equal(tool.points.length, h.points.length); assert.match(tool.days[6].in, /MB|GB/);

  // pure pieces
  const b = deviceBuckets([{ ts: 60e3, down: 600, up: 60 }], [{ ts: 60e3 }, { ts: 70e3 }, { ts: 120e3 }, { ts: 600e3 }], 0, 3600e3);
  assert.deepEqual(b.points.map((p) => p.in_avg), [600, 0, 0]); // minute 1 busy, minute 2 idle, minute 10 idle, nothing in between
  const days = lastDays([{ day: '2026-12-09', id: 'a', down: 5, up: 1 }, { day: '2026-12-09', id: 'b', down: 9, up: 9 }], 'a', new Date(2026, 11, 10, 15).getTime(), new Date(2026, 11, 8, 9).getTime(), 4);
  assert.deepEqual(days.map((d) => d.down), [null, 0, 5, 0]);
  app.stop();
});

test('web server: device history, alert settings, bringing a card back and picking an icon all work over the API; a page opened by a foreign name is refused', async () => {
  const app = createDemoApp();
  await withServer(app, {}, async (base) => {
    const d = await (await fetch(`${base}/api/device?id=d-ktv&hours=24`)).json();
    assert.ok(d.points.length > 100); assert.equal(d.days.length, 7); assert.ok(d.days.every((x) => x.down >= 0));
    assert.equal((await (await fetch(`${base}/api/device?id=d-ps&hours=24`)).json()).points.length, 0); // cabled into the router: not measured
    const s = await (await post(`${base}/api/settings`, { rules: { 'login-fail': false }, heavyUploadMbps: 5000 })).json();
    assert.equal(s.rules['login-fail'], false); assert.equal(s.heavyUploadMbps, 5000);
    let snap = await (await fetch(`${base}/api/snapshot`)).json();
    assert.equal(snap.alerts.some((a) => a.kind === 'login-fail'), false); assert.equal(snap.alerts.some((a) => a.kind === 'heavy-upload'), false);
    assert.equal(snap.settings.rules['login-fail'], false);
    await post(`${base}/api/settings`, { reset: true });
    snap = await (await fetch(`${base}/api/snapshot`)).json();
    const al = snap.alerts.find((a) => a.kind === 'login-fail'); assert.ok(al);
    await post(`${base}/api/ack`, { id: al.id }); await post(`${base}/api/ack`, { id: al.id, undo: true });
    assert.equal((await (await fetch(`${base}/api/snapshot`)).json()).alerts.find((a) => a.id === al.id).acked, false);
    assert.equal((await post(`${base}/api/name`, { id: 'd-ktv', kind: 'console' })).status, 200);
    const tv = (await (await fetch(`${base}/api/snapshot`)).json()).devices.find((x) => x.id === 'd-ktv');
    assert.equal(tv.kind, 'console'); assert.equal(tv.name, 'Kitchen TV'); // picking an icon does not wipe the name
    assert.equal((await post(`${base}/api/name`, { name: 'x' })).status, 400);

    const { request } = await import('node:http');
    const asHost = (host) => new Promise((resolve, reject) => { const u = new URL(base); const r = request({ host: u.hostname, port: u.port, path: '/api/snapshot', headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', reject); r.end(); });
    assert.equal(await asHost('evil.example'), 403); assert.equal(await asHost('evil.example:8787'), 403);
    assert.equal(await asHost('localhost:8787'), 200); assert.equal(await asHost('192.168.1.67:8787'), 200); assert.equal(await asHost('[::1]:8787'), 200);
    assert.equal(await asHost('8.8.8.8'), 403);
  });
  await withServer(app, { allowHosts: ['netmon.house'] }, async (base) => {
    const { request } = await import('node:http');
    const code = await new Promise((resolve, reject) => { const u = new URL(base); const r = request({ host: u.hostname, port: u.port, path: '/api/health', headers: { Host: 'netmon.house:8787' } }, (res) => { res.resume(); resolve(res.statusCode); }); r.on('error', reject); r.end(); });
    assert.equal(code, 200);
  });
});

test('start at sign-in: off by default, on writes one shortcut that starts the monitor hidden, off removes it, and odd addresses are refused', async () => {
  const { autostartStatus, setAutostart, startArgs, SHORTCUT } = await import('../src/autostart.js');
  const { mkdtempSync, writeFileSync, existsSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  assert.deepEqual(autostartStatus({ dir: '/nowhere', platform: 'linux' }), { supported: false, on: false });
  assert.deepEqual(autostartStatus({ dir: null, platform: 'win32' }), { supported: false, on: false });
  assert.throws(() => setAutostart(true, { dir: '/nowhere', platform: 'linux' }), /only offered on Windows/);
  assert.deepEqual(startArgs(), ['start', '--background']);
  assert.deepEqual(startArgs({ bind: '127.0.0.1', port: '8787' }), ['start', '--background', '--bind', '127.0.0.1', '--port', '8787']);
  for (const bad of ['127.0.0.1 & calc', '"x"', 'a b', '$(x)']) assert.throws(() => startArgs({ bind: bad }), /not an address/);
  for (const bad of ['0', '70000', '80; calc', 'x']) assert.throws(() => startArgs({ port: bad }), /not a port/);

  const dir = mkdtempSync(join(tmpdir(), 'netmon-startup-')); const calls = [];
  const run = (o) => { calls.push(o); writeFileSync(o.file, 'shortcut'); };
  assert.deepEqual(autostartStatus({ dir, platform: 'win32' }), { supported: true, on: false });
  assert.throws(() => setAutostart(true, { dir, platform: 'win32', run, bind: 'evil" & calc' }), /not an address/);
  assert.equal(calls.length, 0); assert.deepEqual(readdirSync(dir), []);
  const on = setAutostart(true, { dir, platform: 'win32', run, bind: '127.0.0.1', node: 'C:\\node\\node.exe', appDir: 'C:\\app' });
  assert.deepEqual(on, { supported: true, on: true }); assert.equal(calls.length, 1);
  assert.equal(calls[0].file, join(dir, SHORTCUT)); assert.equal(calls[0].node, 'C:\\node\\node.exe'); assert.equal(calls[0].cwd, 'C:\\app');
  assert.match(calls[0].args, /^".*netmon\.js" start --background --bind 127\.0\.0\.1$/);
  assert.deepEqual(readdirSync(dir), [SHORTCUT]);
  assert.deepEqual(setAutostart(false, { dir, platform: 'win32', run }), { supported: true, on: false });
  assert.ok(!existsSync(join(dir, SHORTCUT)));
  assert.deepEqual(setAutostart(false, { dir, platform: 'win32', run }), { supported: true, on: false }); // off twice is fine
  assert.throws(() => setAutostart(true, { dir, platform: 'win32', run, appDir: 'C:\\a"b' }), /quote mark/);
});

test('web server: the start-up switch and stop are only taken from the computer the monitor runs on, and only as a plain on or off', async () => {
  const { sameComputer } = await import('../src/server.js');
  assert.ok(sameComputer({ remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' }));
  assert.ok(sameComputer({ remoteAddress: '::ffff:127.0.0.1', localAddress: '::ffff:127.0.0.1' }));
  assert.ok(sameComputer({ remoteAddress: '::1', localAddress: '::1' }));
  assert.ok(sameComputer({ remoteAddress: '192.168.1.5', localAddress: '192.168.1.5' })); // the PC opening its own house address
  assert.ok(!sameComputer({ remoteAddress: '192.168.1.20', localAddress: '192.168.1.5' })); // a phone
  assert.ok(!sameComputer({ remoteAddress: undefined, localAddress: undefined }));

  const app = createDemoApp();
  await withServer(app, {}, async (base) => { // not offered: sample mode, or not Windows
    assert.deepEqual(await (await fetch(`${base}/api/autostart`)).json(), { supported: false, on: false, here: true });
    assert.equal((await post(`${base}/api/autostart`, { on: true })).status, 404);
    assert.equal((await post(`${base}/api/stop`, {})).status, 404);
  });
  let on = false; const sets = []; let stopped = 0;
  const autostart = { status: () => ({ supported: true, on }), set: (v) => { sets.push(v); on = v; return { supported: true, on }; } };
  await withServer(app, { autostart, kept: 'a'.repeat(32), onStop: () => { stopped++; } }, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/autostart`)).json(), { supported: true, on: false, here: true });
    for (const bad of [{}, { on: 'yes' }, { on: 1 }, { on: null }]) assert.equal((await post(`${base}/api/autostart`, bad)).status, 400);
    assert.deepEqual(sets, []);
    assert.deepEqual(await (await post(`${base}/api/autostart`, { on: true })).json(), { supported: true, on: true, here: true });
    assert.deepEqual(await (await fetch(`${base}/api/autostart`)).json(), { supported: true, on: true, here: true });
    assert.deepEqual(await (await post(`${base}/api/autostart`, { on: false })).json(), { supported: true, on: false, here: true });
    assert.deepEqual(sets, [true, false]);
    assert.equal((await post(`${base}/api/autostart`, { on: true }, { origin: 'http://elsewhere.example' })).status, 403); // another site in a browser
    assert.equal((await post(`${base}/api/stop`, {}, { origin: 'http://elsewhere.example' })).status, 403);
    assert.equal((await fetch(`${base}/api/stop`, { method: 'POST', body: '{}' })).status, 415); // a plain web form cannot do it either
    assert.equal(stopped, 0);
    autostart.set = () => { throw new Error('The Startup folder could not be written.\nstack'); };
    const failed = await post(`${base}/api/autostart`, { on: true }); assert.equal(failed.status, 409); assert.deepEqual(await failed.json(), { error: 'The Startup folder could not be written.' });
    assert.equal((await post(`${base}/api/stop`, { kept: 'b'.repeat(32) })).status, 409); await new Promise((r) => setTimeout(r, 120)); assert.equal(stopped, 0); // a stop meant for the hidden monitor of another data folder
    assert.equal((await post(`${base}/api/stop`, {})).status, 200);
    await new Promise((r) => setTimeout(r, 120)); assert.equal(stopped, 1);
  });
});

test('the monitor reports what it costs: memory, processor share across all cores, history on disk; a restarted reader does not give a negative figure', async () => {
  const { createFootprint } = await import('../src/footprint.js');
  const { mkdtempSync, writeFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'netmon-foot-')); writeFileSync(join(dir, 'a'), 'x'.repeat(1000)); writeFileSync(join(dir, 'b'), 'x'.repeat(500));
  const clock = { t: 1000 }; let cpu = 0;
  const f = createFootprint({ now: () => clock.t, cores: 8, keepDays: 30, files: [join(dir, 'a'), join(dir, 'b'), join(dir, 'missing')], usage: () => ({ user: cpu * 600, system: cpu * 400 }), rss: () => 70e6 });
  f.start();
  let r = f.read(); assert.equal(r.cpuPct, null); assert.equal(r.memBytes, 70e6); assert.equal(r.diskBytes, 1500); assert.equal(r.since, 1000); assert.equal(r.keepDays, 30);
  clock.t += 10e3; cpu += 80; f.tick(); // 80 ms of processor time in 10 s is 0.8% of one core, 0.1% of eight
  assert.ok(Math.abs(f.read().cpuPct - 0.1) < 1e-9);
  f.onProbe({ ws: 190e6, cpuMs: 5000 }, 1000); f.onProbe({ ws: 191e6, cpuMs: 5200 }, 11000); // the reader used 200 ms in 10 s: 2% of one core, 0.25% of eight
  r = f.read(); assert.ok(Math.abs(r.cpuPct - 0.35) < 1e-9); assert.equal(r.memBytes, 70e6 + 191e6); assert.equal(r.readerBytes, 191e6);
  f.onProbe({ ws: 60e6, cpuMs: 40 }, 21000); // restarted: its clock starts again
  r = f.read(); assert.ok(Math.abs(r.cpuPct - 0.1) < 1e-9); assert.equal(r.memBytes, 130e6);
  f.onProbe(null); f.onProbe({}); assert.equal(f.read().memBytes, 130e6);
  for (let i = 0; i < 20; i++) { clock.t += 10e3; cpu += 80; f.tick(); } // only about the last minute counts
  assert.ok(Math.abs(f.read().cpuPct - 0.1) < 0.01);

  // How busy the whole computer was in each ten seconds, from every core's idle time, and the monitor's own part of that same stretch: the app and its reader.
  const c2 = { t: 0 }; let mine = 0; let cores = { idle: 1000, total: 5000 };
  const g = createFootprint({ now: () => c2.t, cores: 8, usage: () => ({ user: mine * 1000, system: 0 }), rss: () => 1, machine: () => cores });
  const step = (idle, total, ms) => { c2.t += 10e3; mine += ms; cores = { idle: cores.idle + idle, total: cores.total + total }; g.tick(); };
  g.start(); assert.deepEqual(g.busy(), []); // one look says nothing yet
  g.onProbe({ ws: 1, cpuMs: 1000 }, 0); g.onProbe({ ws: 1, cpuMs: 1400 }, 5e3); g.onProbe({ ws: 1, cpuMs: 1800 }, 10e3); step(60e3, 80e3, 800);
  assert.equal(g.busy().length, 1); assert.equal(g.busy()[0].ts, 10e3); assert.ok(Math.abs(g.busy()[0].pc - 25) < 1e-9); assert.ok(Math.abs(g.busy()[0].own - 2) < 1e-9); // 800 ms each, of 80 seconds of core time
  g.onProbe({ ws: 1, cpuMs: 1800 }, 20e3); step(80e3, 80e3, 0); assert.ok(Math.abs(g.busy()[1].own) < 1e-9); assert.equal(g.busy()[1].pc, 0); // only that stretch counts, not the minute before it
  step(0, 0, 0); assert.equal(g.busy().length, 2); step(-5, 80e3, 0); assert.equal(g.busy()[2].pc, 100); // a clock that did not move says nothing, one that slips stays within bounds
  for (let i = 0; i < 20; i++) step(40e3, 80e3, 0); assert.equal(g.busy().length, 13); assert.equal(g.busy().at(-1).ts, c2.t); // two minutes are held for whoever keeps them
  // A reader that reports only now and then is told at its last known share, not as nothing.
  const c3 = { t: 0 }; let n3 = 0; const slow = createFootprint({ now: () => c3.t, cores: 8, usage: () => ({ user: 0, system: 0 }), rss: () => 1, machine: () => ({ idle: n3 * 60e3, total: n3 * 80e3 }) }); slow.start();
  for (let i = 1; i <= 12; i++) { c3.t += 10e3; n3++; if (i % 3 === 0) slow.onProbe({ ws: 1, cpuMs: i * 1600 }, c3.t); slow.tick(); }
  assert.deepEqual(slow.busy().map((b) => Math.round(b.own * 100) / 100), [0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 2]); // from its second report on
  const real = createFootprint(); real.start(); const until = Date.now() + 250; while (Date.now() < until); real.tick(); assert.equal(real.busy().length, 1); assert.ok(real.busy()[0].pc > 0 && real.busy()[0].pc <= 100 && real.busy()[0].own > 0); // this computer's own cores, whatever system it runs

  const src = new PcSource(); let got = null; src.onSample = (x) => { got = x; };
  src.ingest({ ts: 5, host: 'PC', self: { ws: 123, cpuMs: 7 } }); assert.deepEqual(got.self, { ws: 123, cpuMs: 7 });
  src.ingest({ ts: 6, host: 'PC' }); assert.equal(got.self, null);
  assert.equal(DEFAULTS.bind, '127.0.0.1'); // the page stays on this computer until someone chooses to open it
  const demo = createDemo({ start: Date.now() }).snapshot(Date.now()).self;
  assert.ok(demo.memBytes > 0 && demo.cpuPct >= 0 && demo.diskBytes > 0 && demo.keepDays === 30);
});

test('a device on the gateway Wi-Fi stays online through a long wait between reads, and the note gives the read time', () => {
  const data = parseLanStatistics(fx('gateway-lanstatistics.html'));
  const a = rig(); a.m.onGateway(data, a.clock.t, 300e3, 6200);
  assert.match(a.m.sources.get('gateway').note, /last read took 6\.2 s/);
  const mac = data.wifiClients[0].mac; const dev = (m) => m.snapshot(m.clock()).devices.find((d) => d.mac === mac);
  a.clock.t = T0 + 5 * 60e3; a.m.sample(a.clock.t); assert.equal(dev(a.m).online, true, 'inside the 300 s wait plus slack');
  a.clock.t = T0 + 340e3; a.m.sample(a.clock.t); assert.equal(dev(a.m).online, false, 'gone once the wait and slack have passed');
  const b = rig(); b.m.onGateway(data, b.clock.t, 60e3);
  b.clock.t = T0 + 170e3; b.m.sample(b.clock.t); assert.equal(dev(b.m).online, true);
  b.clock.t = T0 + 190e3; b.m.sample(b.clock.t); assert.equal(dev(b.m).online, false, 'a one-minute wait keeps the three-minute rule');
});


test('the sample house has five ways into the router (log and web working, the rest off) and one event marked unverified', () => {
  const snap = createDemo({ start: T0 }).snapshot(T0 + 60e3);
  const ways = snap.router.ways;
  assert.equal(ways.length, 5);
  assert.deepEqual(ways.map((w) => w.id), ['log', 'web', 'syslog', 'push', 'ssh']);
  assert.deepEqual(ways.map((w) => w.state), ['ok', 'ok', 'off', 'off', 'off']);
  for (const w of ways) assert.equal(typeof w.note, 'string', w.id);
  for (const w of ways) assert.ok(w.lastAt === null || Number.isFinite(w.lastAt), w.id);
  assert.equal(snap.events.filter((e) => e.unverified === true).length, 1);
  assert.ok(snap.events.every((e) => e.unverified === undefined || e.unverified === true));
});

test('the sample page shows the five way names and the word unverified in every style, with no undefined, NaN or [object', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-core-'));
  try {
    const out = join(dir, 'preview.html');
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/build-preview.js', import.meta.url)), out], { stdio: 'pipe' });
    for (const style of ['house', 'acid', 'plain', 'dusk']) {
      const router = (await loadPage(out, { hash: '#network/router', prefs: { style } })).html();
      for (const n of ['Saved log', 'Router sign-in', 'Live log', 'Router sends its numbers', 'SSH']) assert.ok(router.includes('>' + n + '<'), style + ' ' + n);
      const act = (await loadPage(out, { hash: '#activity', prefs: { style } })).html();
      assert.ok(act.includes('>unverified<'), style);
      for (const h of [router, act]) assert.doesNotMatch(h, /undefined|NaN|\[object/, style);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- The pause button's time limit and its "did not work" line, and what the page stand-in can read back ----
// Run through the page's own script with the bare-bones stand-in for the browser, on made-up data. No real browser, no network.
// The stand-in's timers only move when a test calls advance(), so none of these tests waits for real time.
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const PAUSE_WORDS = 'Free the router sign-in for 15 minutes';
const DID_NOT_WORK = 'That did not work. Try again in a moment.';
const HERE = { here: true, signedIn: true, passcodeSet: false };
const pauseSnap = () => {
  const s = JSON.parse(JSON.stringify(createDemo({ start: Date.now() }).snapshot(Date.now())));
  s.router.ways = ['log', 'web', 'syslog', 'push', 'ssh'].map((id) => ({ id, state: id === 'web' ? 'ok' : 'off', note: 'Made-up note', lastAt: Date.now() - 120e3 }));
  return s;
};
const noAnswer = () => new Promise(() => {});
const pausedSnap = (until) => { const s = pauseSnap(); s.router.ways.find((w) => w.id === 'web').pausedUntil = until; return s; };

test('a pause or resume request with no answer is given up on after 15 seconds: the page says it did not work and the button can be pressed again', async () => {
  let n = 0; const until = Date.now() + 15 * 60e3;
  let snapshot = () => pauseSnap();
  // The first and third requests never get an answer. The second is answered at once.
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE, 'api/router/pause': () => (++n === 2 ? (snapshot = () => pausedSnap(until), { status: 200, body: { ok: true, until } }) : noAnswer()) } });
  await page.click({ pause: 'start' });
  assert.match(pauseButton(page.html()), / disabled>/, 'greyed out while it waits'); assert.ok(!page.html().includes(DID_NOT_WORK));
  await page.advance(14000);
  assert.match(pauseButton(page.html()), / disabled>/, 'still waiting at 14 seconds'); assert.ok(!page.html().includes(DID_NOT_WORK));
  await page.advance(1000);
  assert.match(page.html(), /role="alert"[^>]*>[^]*That did not work\. Try again in a moment\./);
  assert.ok(pauseButton(page.html()).includes(PAUSE_WORDS), 'the button is back'); assert.doesNotMatch(pauseButton(page.html()), /disabled/);
  assert.doesNotMatch(page.html(), /undefined|NaN|\[object/);

  await page.click({ pause: 'start' });
  assert.ok(pauseButton(page.html()).includes('Resume now')); assert.ok(!page.html().includes(DID_NOT_WORK));
  await page.advance(21000);
  assert.ok(!page.html().includes(DID_NOT_WORK), 'a request that was answered in time is not given up on later');
  assert.ok(pauseButton(page.html()).includes('Resume now')); assert.doesNotMatch(pauseButton(page.html()), /disabled/);

  await page.click({ pause: 'resume' });
  assert.match(pauseButton(page.html()), / disabled>/);
  await page.advance(15000);
  assert.ok(page.html().includes(DID_NOT_WORK), 'the same line for a resume with no answer');
  assert.ok(pauseButton(page.html()).includes('Resume now')); assert.doesNotMatch(pauseButton(page.html()), /disabled/);
  assert.deepEqual(page.calls.filter((c) => c.url === 'api/router/pause').map((c) => c.body), [{ minutes: 15 }, { minutes: 15 }, { minutes: 0 }]);
});

test('a pause request that timed out but did take effect corrects itself on the next refresh', async () => {
  let snapshot = () => pauseSnap(); const until = Date.now() + 15 * 60e3;
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE, 'api/router/pause': noAnswer } });
  await page.click({ pause: 'start' });
  await page.advance(15000);
  assert.ok(page.html().includes(DID_NOT_WORK)); assert.ok(pauseButton(page.html()).includes(PAUSE_WORDS));
  snapshot = () => pausedSnap(until); // the server did pause
  await page.advance(2000);
  assert.ok(pauseButton(page.html()).includes('Resume now'), 'the button reads Resume now'); assert.ok(!page.html().includes(DID_NOT_WORK), 'the line is gone');
});

test('the pause button follows the pause end time in the snapshot, not the tab: a reload, a second tab, a run-out pause and a hostile value', async () => {
  const until = Date.now() + 15 * 60e3; const press = (s) => pauseButton(s.html());
  // A page that never pressed anything, loaded during a pause (a reload, or a second tab).
  let snapshot = () => pausedSnap(until);
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE } });
  assert.ok(press(page).includes('Resume now')); assert.ok(press(page).includes('data-pause="resume"')); assert.ok(!page.html().includes(PAUSE_WORDS));
  // Ended from another tab: back on the next refresh.
  snapshot = () => pauseSnap(); await page.advance(2000);
  assert.ok(press(page).includes(PAUSE_WORDS)); assert.ok(press(page).includes('data-pause="start"'));
  // Paused again, and the sign-in way is in an error state: the button still shows.
  snapshot = () => { const s = pausedSnap(until); s.router.ways.find((w) => w.id === 'web').state = 'error'; return s; }; await page.advance(2000);
  assert.ok(press(page).includes('Resume now'), 'shown whatever the state word is while paused');
  // Not paused and in an error state: no button.
  snapshot = () => { const s = pauseSnap(); s.router.ways.find((w) => w.id === 'web').state = 'error'; return s; }; await page.advance(2000);
  assert.equal(press(page), '');
  // A pause the server still reports, but whose time has passed on the page's clock, is not shown as a pause.
  snapshot = () => pausedSnap(until); await page.advance(2000);
  assert.ok(press(page).includes('Resume now'));
  await page.advance(16 * 60e3);
  assert.ok(press(page).includes(PAUSE_WORDS), 'a time in the past is not a pause');
  // Hostile values mean not paused, and none is printed.
  for (const odd of ['soon', '9999999999999', NaN, Infinity, -Infinity, 0, -5, null, true, {}, [Date.now() + 9e5], '<b>x</b>']) {
    snapshot = () => pausedSnap(odd); await page.advance(2000);
    assert.ok(press(page).includes(PAUSE_WORDS), 'not paused for ' + JSON.stringify(odd)); assert.doesNotMatch(page.html(), /<b>x<\/b>|undefined|NaN|\[object/);
  }
  // Not shown to a page that is not on the same computer, even while paused.
  const away = await loadPage(PAGE, { answers: { 'api/snapshot': pausedSnap(until), 'api/session': { here: false, signedIn: true } } });
  assert.equal(press(away), '');
});

const pauseButton = (html) => { const i = html.indexOf('data-pause'); return i < 0 ? '' : html.slice(i, html.indexOf('</button>', i)); };

test('the "did not work" line under the pause button goes on the next refresh that works, not on one that fails or one that was already under way', async () => {
  let snapshot = () => pauseSnap();
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE, 'api/router/pause': { status: 409, body: { error: 'nothing to pause' } } } });
  await page.click({ pause: 'start' });
  assert.ok(page.html().includes(DID_NOT_WORK));

  snapshot = () => ({ status: 500, body: {} });
  await page.advance(2000);
  assert.match(page.html(), /Not updating/); assert.ok(page.html().includes(DID_NOT_WORK), 'a refresh that fails leaves the line');

  snapshot = () => pauseSnap();
  await page.advance(2000);
  assert.doesNotMatch(page.html(), /Not updating/); assert.ok(!page.html().includes(DID_NOT_WORK), 'gone after a refresh that worked');
  assert.ok(pauseButton(page.html()).includes(PAUSE_WORDS)); assert.doesNotMatch(pauseButton(page.html()), /disabled/);

  // A refresh that began before the press failed must not wipe the line the moment it shows.
  let finish; snapshot = () => new Promise((done) => { finish = () => done(pauseSnap()); });
  await page.advance(2000);
  snapshot = () => pauseSnap();
  await page.click({ pause: 'start' });
  assert.ok(page.html().includes(DID_NOT_WORK));
  finish(); await page.settle();
  assert.ok(page.html().includes(DID_NOT_WORK), 'the refresh that was already under way leaves the line');
  await page.advance(2000);
  assert.ok(!page.html().includes(DID_NOT_WORK), 'the next one takes it away');
});

test('the sample page pauses and resumes through the same pause end time field, and its button follows the next refresh', async () => {
  const page = await loadPage(fileURLToPath(new URL('../dist/preview.html', import.meta.url)), { hash: '#network/router' });
  const way = () => pauseButton(page.html());
  await page.advance(2000);
  if (!way()) return assert.fail('the sample page shows the pause button');
  assert.ok(way().includes(PAUSE_WORDS));
  // The sample page keeps its snapshot to itself, so the test listens where the sample hands each one on, and notes the web way's field.
  page.peek("(function(){var o=NetmonDemo.makeBrief;window.seenPause=[];NetmonDemo.makeBrief=function(s){window.seenPause.push(s.router.ways.filter(function(w){return w.id==='web'})[0].pausedUntil);return o(s)}})()");
  const webPause = () => JSON.stringify(page.peek('window.seenPause').slice(-1));
  await page.advance(2000);
  assert.equal(webPause(), '[null]', 'not paused: no pause end time on the web way');
  await page.click({ pause: 'start' }); await page.advance(2000);
  const [until] = JSON.parse(webPause());
  assert.equal(typeof until, 'number', 'the sample sends the pause end time on its web way'); assert.ok(until > Date.now());
  assert.ok(way().includes('Resume now')); assert.match(page.html(), /Paused until/);
  await page.click({ pause: 'resume' }); await page.advance(2000);
  assert.ok(way().includes(PAUSE_WORDS)); assert.doesNotMatch(page.html(), /Paused until/);
  assert.equal(webPause(), '[null]', 'resumed: the field is gone');
});

test('a second press before the refresh after the first has landed sends no second request, and the button is never left greyed out', async () => {
  const until = Date.now() + 15 * 60e3; const pauses = () => page.calls.filter((c) => c.url === 'api/router/pause').length;
  let snapshot = () => pauseSnap();
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE, 'api/router/pause': { status: 200, body: { ok: true, until } } } });
  // The press comes inside the first 1.3 seconds, and the refresh after it has not landed yet.
  let land; snapshot = () => new Promise((done) => { land = () => done(pausedSnap(until)); });
  await page.click({ pause: 'start' });
  assert.equal(pauses(), 1); assert.match(pauseButton(page.html()), / disabled>/, 'still greyed out until the refresh lands');
  await page.click({ pause: 'start' });
  assert.equal(pauses(), 1, 'a second press sends nothing');
  land(); await page.settle();
  await page.advance(2000);
  assert.ok(pauseButton(page.html()).includes('Resume now')); assert.doesNotMatch(pauseButton(page.html()), /disabled/);

  // A refresh that never answers: the button is freed after 15 seconds.
  snapshot = () => noAnswer();
  await page.advance(2000);
  await page.click({ pause: 'resume' });
  assert.match(pauseButton(page.html()), / disabled>/); assert.equal(pauses(), 2);
  await page.advance(14000);
  assert.match(pauseButton(page.html()), / disabled>/, 'still waiting before 15 seconds');
  await page.advance(1500);
  assert.doesNotMatch(pauseButton(page.html()), /disabled/, 'freed after 15 seconds');
});

test('a refresh that fails after a successful press still brings the button back', async () => {
  const until = Date.now() + 15 * 60e3;
  let snapshot = () => pauseSnap();
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': () => snapshot(), 'api/session': HERE, 'api/router/pause': { status: 200, body: { ok: true, until } } } });
  snapshot = () => ({ status: 500, body: {} });
  await page.click({ pause: 'start' });
  assert.doesNotMatch(pauseButton(page.html()), /disabled/, 'the failed refresh has finished, so the button is free');
  assert.match(page.html(), /Not updating/);
  snapshot = () => pausedSnap(until); await page.advance(2000);
  assert.ok(pauseButton(page.html()).includes('Resume now'));
});

test('the page stand-in keeps what a page writes with setAttribute, title and href, so a test can read it back', async () => {
  // The real page writes its look onto the top element, and the browser-bar colour, with setAttribute.
  const page = await loadPage(PAGE, { answers: { 'api/snapshot': pauseSnap(), 'api/session': HERE }, prefs: { style: 'plain', theme: 'dark' } });
  assert.equal(page.root.getAttribute('data-style'), 'plain');
  assert.equal(page.root.getAttribute('data-theme'), 'dark');
  assert.equal(page.root.getAttribute('data-motion'), null, 'taken off, or never put on');
  assert.equal(page.el('themecolor').getAttribute('content'), '#000000');

  // The real page does not set title or href this way today, so a made-up page does each of the three.
  const dir = mkdtempSync(join(tmpdir(), 'netmon-core-'));
  try {
    const file = join(dir, 'made-up.html');
    writeFileSync(file, ['<script>', "var a=document.getElementById('a');", "a.setAttribute('data-x','one');a.setAttribute('aria-pressed',true);", "a.setAttribute('data-gone','x');a.removeAttribute('data-gone');",
      "a.title='Made-up hover text <b>';a.href='#made-up';", '</script>', ''].join('\n'));
    const made = await loadPage(file);
    const a = made.el('a');
    assert.equal(a.getAttribute('data-x'), 'one', 'a write through setAttribute is seen');
    assert.equal(a.getAttribute('aria-pressed'), 'true', 'kept as text, as a browser keeps it');
    assert.equal(a.getAttribute('data-gone'), null, 'removeAttribute takes it away');
    assert.equal(a.getAttribute('title'), 'Made-up hover text <b>', 'a write through title is seen'); assert.equal(a.title, 'Made-up hover text <b>');
    assert.equal(a.getAttribute('href'), '#made-up', 'a write through href is seen'); assert.equal(a.href, '#made-up');
    const b = made.el('b');
    assert.equal(b.getAttribute('title'), null); assert.equal(b.title, ''); assert.equal(b.getAttribute('href'), null); assert.equal(b.href, '');
    b.setAttribute('title', 'Set as an attribute'); assert.equal(b.title, 'Set as an attribute');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('name look-ups: the address asked about last goes first, and the line is kept short', async () => {
  const asked = []; const clock = { t: T0 };
  const namer = createNamer({ now: () => clock.t, maxWaiting: 3, lookup: async (ip) => { asked.push(ip); return []; } });
  for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.4']) namer.name(ip);
  assert.equal(namer.waiting, 3); // the oldest one was let go
  namer.name('198.51.100.2'); // on the page again: to the front of the line
  while (namer.waiting) { await namer.pump(); clock.t += 60e3; }
  assert.deepEqual(asked, ['198.51.100.2', '198.51.100.4', '198.51.100.3']);
});

test('store: the clean-up takes old daily totals and day rows with it, and several writes can be one', () => {
  const s = new Store(); const day = (ago) => dayKey(T0 - ago * 86400e3);
  s.tx(() => { for (const ago of [40, 1]) { s.putUsage(day(ago), 'd-pc', 1, 1); for (const k of ['totals', 'liveLog', 'gatewayNew']) s.set(`${k}:${day(ago)}`, { n: ago }); } s.tx(() => s.set('settings', { a: 1 })); });
  s.prune(30, T0);
  assert.deepEqual(s.usageSince('0000').map((r) => r.day), [day(1)]);
  for (const k of ['totals', 'liveLog', 'gatewayNew']) { assert.equal(s.get(`${k}:${day(40)}`, null), null); assert.deepEqual(s.get(`${k}:${day(1)}`, null), { n: 1 }); }
  assert.deepEqual(s.get('settings', null), { a: 1 });
  assert.throws(() => s.tx(() => { s.set('settings', { a: 2 }); throw new Error('stop'); }), /stop/);
  assert.deepEqual(s.get('settings', null), { a: 1 }); // nothing of a failed group is kept
  s.close();
});
