// Task 11: the scrubber, its self-check and the capture. Made-up values only. Nothing here depends on the computer's time zone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readAppGet, APPGET_KEYS } from '../src/sources/router-http.js';
import { parseLog } from '../src/sources/router-log.js';
import { scrubAppGet, scrubLog, leaks, safeKeyName } from '../src/scrub.js';
import { WORDS } from '../src/scrub-words.js';
import { captureRouter } from '../src/router-capture.js';
import { memoryGuard } from '../src/router-guard.js';
import { DEFAULTS, merge } from '../src/config.js';
import { startFakeRouter, tlsSkip, LOOPBACK_NET } from './helpers/fake-router.js';
import { ANSWER } from './fixtures/router-appget.js';

test('a scrubbed router answer keeps its shape and numbers and loses every address, MAC and name', () => {
  const raw = structuredClone(ANSWER); const { safe, dropped } = scrubAppGet(raw); const out = JSON.stringify({ safe, dropped });
  assert.deepEqual(leaks(out, JSON.stringify(raw)), []);
  assert.equal(readAppGet(safe).clients.length, readAppGet(raw).clients.length);
  assert.deepEqual(readAppGet(safe).clients.map((c) => c.rssi), readAppGet(raw).clients.map((c) => c.rssi));
  // '3.0.0.6.102' stays, by its own keys and patterns; the fixture's build suffix is not the stock shape, so it becomes value-N
  assert.equal(readAppGet(raw).info.firmware, '3.0.0.6.102_00000-made-up');
  assert.equal(readAppGet(safe).info.firmware, '3.0.0.6.102_' + safe.extendno); assert.match(safe.extendno, /^value-\d+$/);
  assert.equal(readAppGet(safe).info.uptimeDays, readAppGet(raw).info.uptimeDays);
  assert.deepEqual(readAppGet(safe).info.groups, readAppGet(raw).info.groups);
  const shape = (a) => a.clients.map((c) => [c.linkDownMbps, c.linkUpMbps, c.connectedSec, c.guest, c.multiLink, c.conn, c.online]);
  assert.deepEqual(shape(readAppGet(safe)), shape(readAppGet(raw)));
  for (const bad of ['Living-Room-TV', 'Den TV', 'Made Up Displays', 'office-printer', '192.168.50', '02:5E', '06:3A', 'Dec 2026']) assert.equal(out.includes(bad), false, bad);
  assert.equal(raw.get_clientlist['02:5E:10:00:00:A1'].name, 'Living-Room-TV'); // the answer given in is not changed
});

test('the same device keeps the same stand-ins everywhere in one capture', () => {
  const { safe } = scrubAppGet(structuredClone(ANSWER));
  const [first] = Object.entries(safe.get_clientlist);
  assert.equal(first[0], first[1].mac);
  assert.match(first[0], /^02:00:00:00:00:[0-9a-f]{2}$/);
  assert.match(first[1].ip, /^192\.0\.2\.\d{1,3}$/);
  assert.match(first[1].name, /^device-\d+$/); assert.match(first[1].nickName, /^device-\d+$/); assert.match(first[1].vendor, /^vendor-\d+$/);
  assert.equal(safe.get_clientlist[Object.keys(safe.get_clientlist)[1]].name, ''); // an empty name stays empty
});

test('the keep-list is exactly what the reader reads: every listed key matters, and no other key does', () => {
  // The exact lists, written out here: a key added to or taken off APPGET_KEYS must be a deliberate change to this test too.
  assert.deepEqual([...APPGET_KEYS.top].sort(), ['buildno', 'cpu_usage', 'extendno', 'firmver', 'get_clientlist', 'memory_usage', 'netdev', 'productid', 'uptime', 'wan0_state_t',
    'wl0_ifname', 'wl0_nband', 'wl1_ifname', 'wl1_nband', 'wl2_ifname', 'wl2_nband', 'wl3_ifname', 'wl3_nband']);
  assert.deepEqual([...APPGET_KEYS.client].sort(), ['curRx', 'curTx', 'ip', 'isGN', 'isOnline', 'isWL', 'mac', 'mlo', 'name', 'nickName', 'rssi', 'vendor', 'wlConnectTime']);
  const base = readAppGet(ANSWER);
  const CHANGED = { uptime: '(5 secs since boot)' }; // everything else: a value of another shape
  const differs = (mutate) => { const a = structuredClone(ANSWER); mutate(a); return JSON.stringify(readAppGet(a)) !== JSON.stringify(base); };
  for (const k of APPGET_KEYS.top) {
    assert.ok(Object.hasOwn(ANSWER, k), k + ' is in the made-up answer');
    assert.ok(differs((a) => { delete a[k]; }) || differs((a) => { a[k] = CHANGED[k] ?? 'eth9'; }), 'the reader does not use ' + k);
  }
  const first = Object.keys(ANSWER.get_clientlist)[0];
  for (const k of APPGET_KEYS.client) {
    assert.ok(Object.hasOwn(ANSWER.get_clientlist[first], k), k + ' is in the first made-up device');
    assert.ok(differs((a) => { delete a.get_clientlist[first][k]; }) || differs((a) => { a.get_clientlist[first][k] = 'eth9'; }), 'the reader does not use ' + k);
  }
  // and a key that is not listed changes nothing, at the top, in the list and in every device
  const more = structuredClone(ANSWER); more.zz_extra = 'eth9'; more.wl4_nband = '1'; more.get_clientlist.zz_extra = 'eth9';
  for (const c of Object.values(more.get_clientlist)) if (c && typeof c === 'object' && !Array.isArray(c)) { c.zz_extra = 'eth9'; c.internetState = '1'; }
  assert.deepEqual(readAppGet(more), base);
  for (const k of ['mlo', 'wlConnectTime']) assert.ok(APPGET_KEYS.client.includes(k), k);
});

test('unknown keys are dropped, and a key that is itself private is not listed by name', () => {
  const { safe, dropped } = scrubAppGet({ ...ANSWER, wan_ipaddr: '203.0.113.77', serial_no: 'MADEUP123', '3A:11:22:33:44:55': { x: 1 }, '3a1122334455': 1 });
  assert.equal('wan_ipaddr' in safe, false);
  assert.deepEqual(dropped.map((d) => d.key).sort(), ['key-1', 'key-2', 'serial_no', 'wan_ipaddr']);
  assert.deepEqual(dropped.find((d) => d.key === 'wan_ipaddr'), { key: 'wan_ipaddr', type: 'string' });
  assert.deepEqual(leaks(JSON.stringify({ safe, dropped }), '{"3A:11:22:33:44:55":1,"3a1122334455":1}'), []);
});

test('a key that would set something on the object does not', () => {
  const raw = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"x":1},"get_clientlist":{"__proto__":{"mac":"02:00:00:00:00:09"}}}');
  const { safe, dropped } = scrubAppGet(raw);
  assert.equal({}.polluted, undefined); assert.equal(safe.polluted, undefined);
  assert.deepEqual(dropped.map((d) => d.key).sort(), ['constructor', 'key-1']);
  assert.equal(readAppGet(safe).clients.length, 1); assert.equal(readAppGet(safe).clients[0].mac, '02:00:00:00:00:01'); // a key of that name is just a device here
});

test('an address-shaped value survives only under its own exact key', () => {
  const a = scrubAppGet({ ...ANSWER, some_field: '3.0.0.6' });
  assert.deepEqual(a.dropped, [{ key: 'some_field', type: 'string' }]);
  assert.equal(JSON.stringify(a.safe).includes('some_field'), false);
  assert.equal(a.safe.firmver, '3.0.0.6');
  const b = scrubAppGet({ ...ANSWER, firmver: '203.0.113.77' });
  assert.notEqual(b.safe.firmver, '203.0.113.77'); assert.match(b.safe.firmver, /^value-\d+$/);
  assert.deepEqual(leaks(JSON.stringify(b), JSON.stringify({ ...ANSWER, firmver: '203.0.113.77' })), []);
  const c = scrubAppGet({ ...ANSWER, firmver: '8.8.8.8', buildno: '10.0.0.1', productid: 'Kitchen Router', extendno: 'made up name', wl0_ifname: '192.168.50.9' });
  for (const k of ['firmver', 'buildno', 'productid', 'extendno', 'wl0_ifname']) assert.match(c.safe[k], /^value-\d+$/, k);
  assert.deepEqual(leaks(JSON.stringify(c), '8.8.8.8 10.0.0.1'), []);
});

test('a number that is not a number is emptied, not kept', () => {
  const { safe } = scrubAppGet({ ...ANSWER, cpu_usage: { cpu1_total: '1000', cpu1_usage: 'Made Up Name', cpu_extra_name: '5' }, netdev: { INTERNET_rx: '203.0.113.77', INTERNET_tx: '0x10', WIRED_rx: '123456789012345' } });
  assert.deepEqual(safe.cpu_usage, { cpu1_total: '1000', cpu1_usage: '' });
  assert.deepEqual(safe.netdev, { INTERNET_rx: '', INTERNET_tx: '0x10', WIRED_rx: '' });
});

test('more devices than there are stand-in hardware addresses: the extra ones are left out, nothing throws', () => {
  const list = {};
  for (let i = 0; i < 300; i += 1) {
    const mac = `02:5E:10:00:${(i >> 8).toString(16).padStart(2, '0')}:${(i & 255).toString(16).padStart(2, '0')}`;
    list[mac] = { mac, name: `made-up-${i}`, ip: `192.168.50.${(i % 250) + 2}`, isWL: '1', isOnline: '1', rssi: '-60' };
  }
  const raw = { ...ANSWER, get_clientlist: list }; const { safe, dropped } = scrubAppGet(raw);
  assert.ok(readAppGet(safe).clients.length > 200 && readAppGet(safe).clients.length < 300);
  assert.deepEqual(leaks(JSON.stringify({ safe, dropped }), JSON.stringify(raw)), []);
});

test('safeKeyName keeps a plain key and numbers anything else', () => {
  assert.equal(safeKeyName('wan_ipaddr'), 'wan_ipaddr');
  const seen = new Map();
  assert.equal(safeKeyName('3A:11:22:33:44:55', seen), 'key-1'); assert.equal(safeKeyName('3A:11:22:33:44:55', seen), 'key-1'); assert.equal(safeKeyName('a b', seen), 'key-2');
  assert.equal(safeKeyName('cafebabecafe_x'), 'key-1'); // holds 12 hex digits in a row
  assert.equal(safeKeyName('x'.repeat(42)), 'key-1'); assert.equal(safeKeyName('_x'), 'key-1'); assert.equal(safeKeyName(''), 'key-1');
});

const UNMATCHED = [
  ['a Wi-Fi name', 'Dec 10 20:00:01 wlceventd: wl0: SSID made-up-home-wifi joined'],
  ['a dynamic-DNS name', 'Dec 10 20:00:02 ddns: update made-up-house.example-ddns.test ok'],
  ['a provider name holding an address', 'Dec 10 20:00:03 wan: host 203-0-113-77.made-up-isp.example'],
  ['a MAC with no separators', 'Dec 10 20:00:04 foo: sta 3a1122334455 seen'],
  ['a serial number', 'Dec 10 20:00:05 foo: serial MADEUP1234567'],
  ["the router's own name", 'Dec 10 20:00:06 made-up-router-name foo: started'],
];
for (const [what, line] of UNMATCHED) test(`an unmatched log line cannot carry ${what}`, () => {
  const out = scrubLog(line, parseLog(line)); assert.deepEqual(leaks(out, line), []);
  for (const w of line.split(/[\s:]+/).filter((x) => /made-up|3a11|203-0|MADEUP/.test(x))) assert.equal(out.includes(w), false);
  assert.equal(/\d{2}:\d{2}:\d{2}/.test(out), false); assert.match(out, /^<time>/);
});

test('an unmatched line keeps its ordinary words and replaces the rest by shape', () => {
  const line = 'Dec 10 20:00:07 foo[123]: link down on eth0 for 3a:11:22:33:44:55 at 203.0.113.9 after 42 retries, 2001:db8::7 failed';
  const out = scrubLog(line, parseLog(line));
  assert.equal(out, '<time> <word>[<number>]: link down on eth0 for <mac> at <address> after <number> retries, <address> failed');
});

test('a line the reader understands is written as its kind and stand-ins, the same ones every time', () => {
  const text = [
    'Dec 10 20:00:01 wlceventd: wlceventd_proc_event(527): eth7: Assoc 3A:11:22:33:44:55, status: Successful (0), rssi:-52',
    'Dec 10 20:00:02 dnsmasq-dhcp[1]: DHCPACK(br0) 192.168.50.31 3a:11:22:33:44:55 made-up-phone-name',
    'Dec 10 20:00:03 foo: made-up-thing happened',
  ].join('\n');
  const parsed = parseLog(text); assert.ok(parsed.events.length >= 1);
  const out = scrubLog(text, parsed); const lines = out.split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(leaks(out, text), []);
  for (const bad of ['3A:11', '192.168', 'made-up']) assert.equal(out.toLowerCase().includes(bad.toLowerCase()), false, bad);
  const macs = out.match(/02:00:00:00:00:[0-9a-f]{2}/g); assert.ok(macs.length >= 2); assert.equal(new Set(macs).size, 1); // one device, one stand-in
  assert.equal(scrubLog(text, parsed), out); // the same in, the same out
});

test('a long or odd line cannot carry anything past the word list', () => {
  const line = 'Dec 10 20:00:08 foo: ' + 'link '.repeat(2000) + 'made-up-tail-name \u200b\u0001' + 'caf\u00e9 \ue000mac\ue001';
  const out = scrubLog(line, parseLog(line));
  assert.equal(out.includes('made-up'), false); assert.equal(/[\u200b\u0001\ue000\ue001\u00e9]/.test(out), false);
  assert.deepEqual(leaks(out, line), []);
});

test('every word in the list is plain: lower case, and not shaped like an address, a number or a hardware address', () => {
  assert.ok(WORDS.size > 100);
  for (const w of WORDS) { assert.equal(w, w.toLowerCase()); assert.match(w, /^[a-z][a-z0-9_.-]*$/); assert.equal(/[0-9a-f]{12}/.test(w), false); assert.equal(/^\d+(\.\d+){3}$/.test(w), false); }
  for (const w of ['kernel', 'wlceventd', 'dnsmasq-dhcp', 'hostapd', 'auth', 'deauth', 'assoc', 'disassoc', 'link', 'up', 'down', 'dhcpack', 'failed', 'login']) assert.ok(WORDS.has(w), w);
});

test('the self-check is never run blind, and catches what a scrubber could miss', () => {
  assert.throws(() => leaks('anything', ''), /input/);
  assert.deepEqual(leaks('x 8.8.8.8 y', 'z'), ['address']); assert.deepEqual(leaks('aa-bb-cc-dd-ee-ff', 'z'), ['mac']);
  assert.deepEqual(leaks('3A:11:22:33:44:55', 'z'), ['mac']); assert.deepEqual(leaks('3a1122334455', 'z'), ['mac']);
  assert.deepEqual(leaks('2606:4700::1111', 'z'), ['address']);
  assert.deepEqual(leaks('seen made-up-kitchen-tv here', '{"name":"made-up-kitchen-tv"}'), ['name']);
  assert.deepEqual(leaks('192.0.2.5 02:00:00:00:00:01 2001:db8::1 device-1', '{"name":"made-up-kitchen-tv"}'), []);
});

test('the self-check: the other shapes, the other ranges, and the exact values it is told about', () => {
  assert.deepEqual(leaks('198.51.100.7 203.0.113.250 192.0.2.1', 'z'), []);
  assert.deepEqual(leaks('192.168.50.7', 'z'), ['address']); assert.deepEqual(leaks('203.0.114.7', 'z'), ['address']); assert.deepEqual(leaks('10.0.0.1.', 'z'), ['address']);
  assert.deepEqual(leaks('host 8-8-8-8 here', 'z'), ['address']);
  assert.deepEqual(leaks('fe80::1', 'z'), ['address']); assert.deepEqual(leaks('2001:0db8:0:0:0:0:0:1', 'z'), []);
  assert.deepEqual(leaks('1:2:3:4:5:6:7:8', 'z'), ['address']);
  assert.deepEqual(leaks('02:00:00:00:00:0A 02-00-00-00-00-0b 02000000000c', 'z'), []);
  assert.deepEqual(leaks('02:00:00:00:01:01', 'z'), ['mac']); assert.deepEqual(leaks('0200.0000.0001 aabb.ccdd.eeff', 'z'), ['mac']);
  assert.deepEqual(leaks('uptime 12:00:00 seen', 'z'), []);
  assert.deepEqual(leaks('{"firmver":"3.0.0.6"}', 'z'), []); // only the firmware key may hold a version
  assert.deepEqual(leaks('{"buildno":"3.0.0.6"}', 'z'), ['address']); assert.deepEqual(leaks('{"firmver":"3.0.0.6.1"}', 'z'), ['address']);
  assert.deepEqual(leaks('seen 127.0.0.1 here', 'z', ['127.0.0.1']), ['address']);
  assert.deepEqual(leaks('SEEN Made-Up-Host.test', 'z', ['made-up-host.test', '']), ['address']);
  assert.deepEqual(leaks('nothing here', 'z', ['', 'other']), []);
  // names come from the input's name-like values; keys from the input's odd keys
  assert.deepEqual(leaks('has Den TV in it', JSON.stringify({ a: { nickName: 'den tv' } })), ['name']);
  assert.deepEqual(leaks('has the-ssid-x', JSON.stringify({ wl0_ssid: 'the-ssid-x' })), ['name']);
  assert.deepEqual(leaks('devices', JSON.stringify({ name: 'dev' })), []); // a whole-word match only
  assert.deepEqual(leaks('has weird key!', JSON.stringify({ 'weird key!': 1 })), ['key']);
  assert.deepEqual(leaks('has wan_ipaddr', JSON.stringify({ wan_ipaddr: 1 })), []); // a plain key name is not private
  // for a text input, any word that is not an ordinary one counts as a name
  assert.deepEqual(leaks('saw made-up-host-x here', 'Dec 10 foo: made-up-host-x joined'), ['name']);
  assert.deepEqual(leaks('saw link down', 'link down up'), []);
});

// ---- the capture ----
const SAY = () => { const lines = []; return { lines, print: (l) => lines.push(l) }; };
const house = { networks: () => [LOOPBACK_NET], houseAddress: () => true };
const cfgFor = (r, over = {}) => ({ ...merge(DEFAULTS, { router: { host: r.host, web: { enabled: true, port: r.port, pin: r.fingerprint256, ...(over.web || {}) } } }), home: '/nonexistent' });

test('router-capture will not run beside a signed-in monitor, obeys the guard, and asks the same settings question as every dialler', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const writes = []; const write = (t) => writes.push(t);
    const go = async (extra, config = cfgFor(r)) => { const s = SAY(); const res = await captureRouter({ config, getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print: s.print, write, ...extra }); return { res, said: s.lines.join('\n') }; };
    let o = await go({ monitorRunning: true });
    assert.deepEqual(o.res, { saved: false, why: 'running' }); assert.match(o.said, /Stop it first/); assert.match(o.said, /netmon stop/); assert.equal(o.said.includes('router-release'), false);
    const stopped = memoryGuard(); stopped.refused({ known: false });
    o = await go({ guard: stopped }); assert.deepEqual(o.res, { saved: false, why: 'guard' });
    const soon = memoryGuard(); soon.tried();
    o = await go({ guard: soon }); assert.deepEqual(o.res, { saved: false, why: 'guard' });
    o = await go({}, cfgFor(r, { web: { https: false } })); assert.deepEqual(o.res, { saved: false, why: 'stopped' }); assert.match(o.said, /unprotected/);
    o = await go({}, cfgFor(r, { web: { port: 80 } })); assert.equal(o.res.why, 'stopped');
    o = await go({ networks: () => [] }); assert.equal(o.res.why, 'stopped'); assert.match(o.said, /no address on the router's network/);
    o = await go({ houseAddress: () => false }); assert.equal(o.res.why, 'stopped');
    assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0); assert.equal(writes.length, 0);
  } finally { await r.stop(); }
});

// Made-up devices whose hardware addresses are NOT the ones the self-check allows, so a missed swap would be seen.
const OUTSIDE = (n) => Array.from({ length: n }, (_, i) => ({ mac: `0a:5e:10:00:${(i >> 8).toString(16).padStart(2, '0')}:${(i & 255).toString(16).padStart(2, '0')}`, name: `made-up-box-${i}`, nickName: '', ip: `192.168.50.${(i % 250) + 2}`, isWL: '1', isOnline: '1', rssi: '-60' }));

test('router-capture does one sign-in, one read and a sign-out, and saves only the scrubbed text', { skip: tlsSkip() }, async () => {
  const devices = OUTSIDE(3);
  const r = await startFakeRouter({ clients: devices });
  try {
    const writes = []; const s = SAY(); const guard = memoryGuard();
    const res = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard, ...house, print: s.print, write: (t) => writes.push(t) });
    assert.deepEqual(res, { saved: true });
    assert.deepEqual(r.requests.map((q) => `${q.method} ${q.path}`), ['POST /login.cgi', 'POST /appGet.cgi', 'GET /Logout.asp']);
    assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 1);
    assert.equal(writes.length, 1);
    const saved = JSON.parse(writes[0]);
    assert.equal(readAppGet(saved.safe).clients.length, 3);
    for (const d of devices) for (const form of [d.mac, d.mac.toUpperCase(), d.mac.replace(/:/g, ''), d.mac.replace(/:/g, '-'), d.ip, d.name]) assert.equal(writes[0].includes(form), false, form);
    assert.deepEqual(Object.keys(saved.safe.get_clientlist), ['02:00:00:00:00:01', '02:00:00:00:00:02', '02:00:00:00:00:03']);
    assert.equal(saved.leftOut, 0);
    for (const bad of ['made-up-tv', 'Made Up TV', 'made-up-phone', 'made-up-desk', '192.168.50', 'made-up-pass', 'asus_token', 'tok-']) assert.equal(writes[0].includes(bad), false, bad);
    assert.equal(guard.mayTry().ok, false); // the sign-in was recorded: a second capture straight away is held back
    assert.match(s.lines.join('\n'), /Saved/);
  } finally { await r.stop(); }
});

test('router-capture with a refused sign-in saves nothing and never tries again', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const writes = []; const s = SAY();
    const res = await captureRouter({ config: cfgFor(r), getPassword: () => 'a-wrong-made-up-pass', guard: memoryGuard(), ...house, print: s.print, write: (t) => writes.push(t) });
    assert.deepEqual(res, { saved: false, why: 'failed' });
    assert.equal(r.loginAttempts, 1); assert.deepEqual(r.requests.map((q) => q.path), ['/login.cgi']); assert.equal(writes.length, 0);
    assert.equal(s.lines.join('\n').includes('a-wrong-made-up-pass'), false); assert.match(s.lines.join('\n'), /Sign in to the router's own page in your browser/);
    // run again straight away: the login is what to look at, not the clock
    const guard = memoryGuard(); const once = async () => { const t = SAY(); const out = await captureRouter({ config: cfgFor(r), getPassword: () => 'a-wrong-made-up-pass', guard, ...house, print: t.print, write: () => assert.fail('nothing to save') }); return [out.why, t.lines.join('\n')]; };
    await once(); const [why, words] = await once(); assert.equal(why, 'guard'); assert.equal(r.loginAttempts, 2);
    assert.match(words, /Nothing was sent\. The router did not accept the last sign-in\. Sign in to the router's own page/); assert.doesNotMatch(words, /Wait a minute/);
    // locked: the router's own page is shut for now too, so nobody is sent to try a password there
    const t = SAY(); await captureRouter({ config: cfgFor(r), getPassword: () => 'x', guard: { ...memoryGuard(), state: () => ({ refused: 1, stopped: 'locked', lastTryAt: null }), mayTry: () => ({ ok: false, why: 'locked' }) }, ...house, print: t.print, write: () => assert.fail('nothing to save') });
    assert.match(t.lines.join('\n'), /locked its sign-in page.*once it lets you/); assert.doesNotMatch(t.lines.join('\n'), /own page in your browser/); assert.equal(r.loginAttempts, 2);
  } finally { await r.stop(); }
});

test('router-capture when the read fails signs out, saves nothing and does not read again', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); r.set({ data: 'html' });
  try {
    const writes = [];
    const res = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print() {}, write: (t) => writes.push(t) });
    assert.deepEqual(res, { saved: false, why: 'failed' });
    assert.deepEqual(r.requests.map((q) => q.path), ['/login.cgi', '/appGet.cgi', '/Logout.asp']); assert.equal(writes.length, 0);
  } finally { await r.stop(); }
});

test('router-capture with no trusted certificate, or no saved login, sends nothing', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const writes = [];
    const base = { ...house, print() {}, write: (t) => writes.push(t) };
    assert.deepEqual(await captureRouter({ ...base, guard: memoryGuard(), config: cfgFor(r, { web: { pin: null } }), getPassword: () => 'made-up-pass-1' }), { saved: false, why: 'failed' });
    assert.deepEqual(await captureRouter({ ...base, guard: memoryGuard(), config: cfgFor(r), getPassword: () => null }), { saved: false, why: 'failed' });
    assert.equal(r.requests.length, 0); assert.equal(writes.length, 0);
  } finally { await r.stop(); }
});

test('router-capture saves nothing when its own self-check finds something, and says so', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const writes = []; const s = SAY();
    const leaky = (j) => ({ safe: { ...scrubAppGet(j).safe, wan_note: 'seen at 8.8.8.8' }, dropped: [] }); // a scrubber that missed something
    const res = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print: s.print, write: (t) => writes.push(t), scrub: leaky });
    assert.deepEqual(res, { saved: false, why: 'leak' });
    assert.equal(writes.length, 0); assert.equal(s.lines.join('\n'), 'Something private was still in the capture, so nothing was saved.');
    assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 1);
    // the address the router was dialled at is a value that may never appear
    const echo = (j) => ({ safe: { ...scrubAppGet(j).safe, note: r.host }, dropped: [] });
    const res2 = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print() {}, write: (t) => writes.push(t), scrub: echo });
    assert.deepEqual(res2, { saved: false, why: 'leak' }); assert.equal(writes.length, 0);
    // a scrubber that throws saves nothing either
    const res3 = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print() {}, write: (t) => writes.push(t), scrub: () => { throw new Error('boom'); } });
    assert.deepEqual(res3, { saved: false, why: 'failed' }); assert.equal(writes.length, 0);
  } finally { await r.stop(); }
});

test('router-capture says how many devices were left out, and the saved text carries the count', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter({ clients: OUTSIDE(300) });
  try {
    const writes = []; const s = SAY();
    const res = await captureRouter({ config: cfgFor(r), getPassword: () => 'made-up-pass-1', guard: memoryGuard(), ...house, print: s.print, write: (t) => writes.push(t) });
    assert.deepEqual(res, { saved: true });
    const saved = JSON.parse(writes[0]);
    assert.equal(saved.leftOut, 46); assert.equal(Object.keys(saved.safe.get_clientlist).length, 254);
    assert.ok(s.lines.some((l) => /^46 devices were left out of the capture \(more than 254 devices, or the same device listed twice\)\.$/.test(l)), s.lines.join('|'));
    assert.equal(writes[0].includes('0a:5e'), false);
  } finally { await r.stop(); }
});

test('a model name or a build suffix of an unexpected shape becomes value-N', () => {
  for (const [key, bad] of [['productid', 'RT-SMITHHOUSE'], ['productid', 'rt-ax88u'], ['productid', 'GT-BE98_PRO_EXTRA_LONG'], ['extendno', '12345-SmithFamilyWiFi'], ['extendno', '12345-amy'], ['extendno', '1-c0a80101'], ['extendno', '1-johnsmith'], ['extendno', '1-smith-family'], ['extendno', '00000-made-up'], ['extendno', '12345-a-b-c'], ['extendno', 'SmithFamily'], ['extendno', '12345-averyverylongsuffix']]) {
    const raw = { ...ANSWER, [key]: bad }; const { safe, dropped } = scrubAppGet(raw); const out = JSON.stringify({ safe, dropped });
    assert.match(safe[key], /^value-\d+$/, bad); assert.equal(out.includes(bad), false, bad);
    assert.deepEqual(leaks(out, JSON.stringify(raw)), []);
  }
  for (const [key, good] of [['productid', 'GT-BE98_PRO'], ['productid', 'RT-AX88U'], ['productid', 'RT-AC68U'], ['extendno', '0-gdc5c59a'], ['extendno', '41700']]) assert.equal(scrubAppGet({ ...ANSWER, [key]: good }).safe[key], good);
});

test('the self-check does not trip over a device called like a stand-in word, and still catches a real-looking name', () => {
  const asInput = (name) => JSON.stringify({ get_clientlist: { a: { name } } });
  const out = JSON.stringify({ safe: { get_clientlist: { x: { name: 'device-1', vendor: 'vendor-1', ip: 'value-2' } }, productid: 'GT-BE98_PRO' } });
  for (const n of ['Device', 'DEVICE', 'Vendor', 'value', 'Network', 'key', 'Pro', 'TV', 'Bob']) assert.deepEqual(leaks(out, asInput(n)), [], n);
  assert.deepEqual(scrubAppGet(JSON.parse(asInput('Device'))).safe.get_clientlist, {}); // (no mac, so no device: only the check is of interest here)
  for (const n of ['Kitchen', 'made-up-tv', 'BE98', 'GT-BE98', 'Smith']) {
    const o = n === 'BE98' || n === 'GT-BE98' ? out : out.replace('device-1', n);
    assert.deepEqual(leaks(o, asInput(n)), ['name'], n);
  }
  assert.deepEqual(leaks(out.replace('device-1', 'My Device'), asInput('My Device')), ['name']); // only a name that is exactly a stand-in word is let through
});

test('a not-understood line that cleans down to nothing is not kept as one', () => {
  const log = ['Dec 10 20:00:03 kernel: link up', '\u200b'.repeat(2500), 'Dec 10 20:00:04 foo: something odd'].join('\n');
  const p = parseLog(log);
  assert.equal(p.report.unmatched, 2);
  assert.ok(p.unmatchedLines.every((l) => typeof l === 'string' && l.length > 0));
});

// ---- the command line ----
const BIN = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const netmon = (home, args) => spawnSync(process.execPath, [BIN, ...args], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });

test('netmon import-log --report saves the lines it did not understand only through the scrubber', () => {
  const home = mkdtempSync(join(tmpdir(), 'scrub-cli-'));
  try {
    const log = join(home, 'in.log');
    const text = ['Dec 10 20:00:01 foo: sta 3a1122334455 seen at 203.0.113.9', 'Dec 10 20:00:02 foo: SSID made-up-home-wifi joined', 'Dec 10 20:00:03 kernel: link up'].join('\n');
    writeFileSync(log, text);
    const r = netmon(home, ['import-log', log, '--report']);
    assert.equal(r.status, 0, r.stderr);
    const file = join(home, 'log-unmatched.txt'); assert.ok(existsSync(file));
    const saved = readFileSync(file, 'utf8');
    for (const bad of ['3a1122334455', '203.0.113.9', 'made-up', 'foo']) assert.equal(saved.includes(bad), false, bad);
    assert.match(saved, /<mac>/); assert.match(r.stdout, /log-unmatched\.txt/);
    assert.deepEqual(leaks(saved, text), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('netmon import-log --report with nothing unmatched saves no file', () => {
  const home = mkdtempSync(join(tmpdir(), 'scrub-cli-'));
  try {
    const log = join(home, 'in.log'); writeFileSync(log, 'Dec 10 20:00:03 kernel: link up');
    const r = netmon(home, ['import-log', log, '--report']); assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(join(home, 'log-unmatched.txt')), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('netmon router-capture with no router set says why and sends nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'scrub-cli-'));
  try {
    const r = netmon(home, ['router-capture']);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /not a house address/);
    assert.equal(existsSync(join(home, 'router-capture.json')), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('netmon import-log --report copes with a line of only invisible characters', () => {
  const home = mkdtempSync(join(tmpdir(), 'scrub-cli-'));
  try {
    const log = join(home, 'in.log');
    writeFileSync(log, ['Dec 10 20:00:03 kernel: link up', '\u200b'.repeat(2500), 'Dec 10 20:00:04 foo: something odd'].join('\n'));
    let r = netmon(home, ['import-log', log, '--report']);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.includes('null'), false); assert.match(r.stdout, /not understood: /);
    assert.equal(readFileSync(join(home, 'log-unmatched.txt'), 'utf8').trim(), '<time> <word>: <word> <word>');
    rmSync(join(home, 'log-unmatched.txt'));
    writeFileSync(log, ['Dec 10 20:00:03 kernel: link up', '\u200b'.repeat(2500)].join('\n'));
    r = netmon(home, ['import-log', log, '--report']);
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.includes('null'), false);
    assert.equal(existsSync(join(home, 'log-unmatched.txt')), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
