// The router check. Real check against the in-process stand-in router, or with the connection and the adapter list
// handed in. No test starts a program or depends on the system it runs on. Made-up values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { routerCheck, assertReportClean } from '../src/router-check.js';
import { canConnect, readInterfaces } from '../src/net-probe.js';
import { systemExe } from '../src/win-paths.js';
import { memoryGuard } from '../src/router-guard.js';
import { DEFAULTS, merge, NO_ROUTER_SIDE } from '../src/config.js';
import { startFakeRouter, tlsSkip, LOOPBACK_NET } from './helpers/fake-router.js';

// The web sign-in is switched on here, so the checks that follow it are reached; the switched-off cases say so.
const cfg = (over = {}) => ({ ...merge(DEFAULTS, merge({ router: { web: { enabled: true } } }, over)), home: '/nonexistent' });
const HOUSE = [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }, { name: 'Wi-Fi', address: '192.168.50.20', netmask: '255.255.255.0' }];
const quiet = async () => null; // the adapter list, for the tests that do not look at it

test('in a pass-through house the check stops at level 0, says why, dials nothing and never prints the sender', async () => {
  let dialled = 0;
  const out = await routerCheck({ config: cfg({ router: { host: null, sendsFrom: '203.0.113.9' } }), hasLogin: true, guard: memoryGuard(), signIn: true, interfaces: quiet, networks: () => [], connect: async () => { dialled++; return true; } });
  assert.equal(out.level, 0); assert.equal(dialled, 0); assert.match(out.text, /that is expected/); assert.match(out.text, /an outside address/);
  assert.equal(out.text.includes('203.0.113'), false);
  const early = await routerCheck({ config: cfg({ router: { host: null } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => [], connect: async () => { dialled++; return true; } });
  assert.equal(early.level, 0); assert.equal(dialled, 0); assert.match(early.text, /that is expected/); assert.match(early.text, /not set/); // the words do not wait for the sender to be saved
});

test('with no address on the router\'s network the check stops at level 0 and dials nothing', async () => {
  let dialled = 0;
  const out = await routerCheck({ config: cfg({ router: { host: '192.168.50.1' } }), hasLogin: true, guard: memoryGuard(), signIn: true, interfaces: quiet,
    networks: () => [HOUSE[0]], connect: async () => { dialled++; return true; } });
  assert.equal(out.level, 0); assert.equal(dialled, 0); assert.match(out.text, /no address on the router's network/); assert.equal(out.text.includes('192.168.'), false);
  assert.equal(out.lines.find((l) => l.item === "This computer has an address on the router's network").result, 'no');
});

test('level 1 dials the secure port and the SSH port from the address on the router\'s network, and never the plain port', async () => {
  const calls = [];
  await routerCheck({ config: cfg({ router: { host: '192.168.50.1' } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE,
    connect: async (host, port, o) => { calls.push([host, port, o.localAddress]); return false; } });
  assert.deepEqual(calls.map((c) => c[1]).sort((a, b) => a - b), [22, 8443]);
  assert.ok(calls.every((c) => c[0] === '192.168.50.1' && c[2] === '192.168.50.20'));
});

test('a port that is 80 or not a whole number from 1 to 65535 is never dialled, and never makes the check throw', async () => {
  for (const port of [80, null, 70000, 0, 1.5, '22']) {
    const calls = [];
    const out = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', ssh: { port } } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE,
      connect: async (h, p) => { calls.push(p); return false; } });
    assert.deepEqual(calls, [8443], String(port));
    const l = out.lines.find((x) => x.item === "The router's SSH answers");
    assert.equal(l.result, 'not checked'); assert.ok(l.note.length > 10);
  }
  for (const port of [70000, null, 80]) { // the admin port: the same rule as a second line of defence
    const calls = [];
    const out = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', web: { port } } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE,
      connect: async (h, p) => { calls.push(p); return true; } });
    assert.ok(!calls.includes(80) && !calls.includes(port)); assert.equal(out.level <= 1, true);
    if (port !== 80) assert.ok(out.lines.some((x) => x.level === 1 && x.result === 'not checked'));
  }
});

test('a bad admin port means nothing at all is dialled, the SSH port included', async () => {
  for (const port of [0, null, 65536, -1]) {
    let dialled = 0;
    const out = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', web: { port } } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => { dialled++; return true; } });
    assert.equal(dialled, 0, String(port)); assert.equal(out.level, 1);
    assert.ok(out.lines.filter((l) => l.level === 1).every((l) => l.result === 'not checked'));
  }
});

test('a router address that is not a house address stops the check before any connection, and loopback is not a house address', async () => {
  for (const host of ['203.0.113.9', '127.0.0.1']) {
    let dialled = 0;
    const out = await routerCheck({ config: cfg({ router: { host } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => [LOOPBACK_NET], connect: async () => { dialled++; return true; } });
    assert.equal(out.level, 0); assert.equal(dialled, 0); assert.match(out.text, /not a house address/); assert.equal(out.text.includes(host), false);
  }
});

test('settings from the old example file: nothing about an unprotected sign-in while the web sign-in is off, the words when it is on', async () => {
  const old = { host: '192.168.50.1', web: { https: false, port: 80 } };
  for (const enabled of [false, true]) {
    let dialled = 0;
    const out = await routerCheck({ config: cfg({ router: { ...old, web: { ...old.web, enabled } } }), hasLogin: true, guard: memoryGuard(), signIn: true, interfaces: quiet, networks: () => HOUSE, connect: async () => { dialled++; return true; } });
    assert.equal(dialled, 0); assert.equal(out.level, 0);
    if (enabled) assert.match(out.text, /unprotected/);
    else { assert.doesNotMatch(out.text, /unprotected/); assert.ok(out.lines.some((l) => l.item === 'The router sign-in is switched on' && l.result === 'no')); }
  }
  let dialled = 0; // the plain port with a secure sign-in is refused in its own words
  const plain = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', web: { port: 80 } } }), hasLogin: true, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => { dialled++; return true; } });
  assert.equal(dialled, 0); assert.match(plain.text, /plain port/);
});

test('the line about Windows keeping connections apart: yes, no with the words, or not checked; it never stops the check', async () => {
  const run = (interfaces) => routerCheck({ config: cfg({ router: { host: '192.168.50.1' } }), hasLogin: false, guard: memoryGuard(), interfaces, networks: () => HOUSE, connect: async () => false });
  const line = (o) => o.lines.find((l) => l.item === "Windows keeps this computer's connections apart");
  const tight = { weakHostSend: false, weakHostReceive: false, forwarding: false };
  assert.equal(line(await run(async () => [{ name: 'Ethernet', ...tight }])).result, 'yes');
  assert.equal(line(await run(async () => null)).result, 'not checked');
  const loose = await run(async () => [{ name: 'Ethernet', ...tight }, { name: 'Wi-Fi', ...tight, forwarding: true }]);
  assert.equal(line(loose).result, 'no'); assert.match(line(loose).note, /The monitor did not change that and will not/); assert.equal(loose.level, 1);
  assert.equal(line(await run(async () => [{ name: 'Ethernet', ...tight }, { name: 'vEthernet (Made Up Switch)', ...tight, forwarding: true }])).result, 'yes'); // a virtual adapter is not one of the real ones
});

test('the report never holds the router, sender or listen address, or this computer\'s own address', async () => {
  const out = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', sendsFrom: '198.51.100.7', listenOn: '192.168.50.20' } }), hasLogin: true, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => true,
    houseAddress: (h) => h === '192.168.50.1' });
  for (const v of ['192.168.50.1', '198.51.100.7', '192.168.50.20', '192.168.1.20']) assert.equal(out.text.includes(v), false);
});

test('Windows programs are started by full path', () => {
  assert.match(systemExe('powershell.exe', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }), /^C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.equal(systemExe('ssh.exe', { platform: 'win32', env: { SystemRoot: 'D:\\Win\\' } }), 'D:\\Win\\System32\\OpenSSH\\ssh.exe');
  assert.equal(systemExe('ssh-keygen.exe', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }), 'C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe');
  assert.throws(() => systemExe('netsh.exe', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }), /No full path/);
  assert.equal(systemExe('powershell.exe', { platform: 'linux', env: {} }), 'powershell.exe');
  assert.equal(systemExe('cmd.exe', { platform: 'win32', env: {} }), 'C:\\Windows\\System32\\cmd.exe'); // the window the setup screens open in (src/setup-open.js)
  assert.throws(() => systemExe('calc.exe', { platform: 'win32', env: {} }));
});

test('readInterfaces is null off Windows and starts nothing; on Windows it is one read-only call by full path', async () => {
  let started = 0;
  assert.equal(await readInterfaces({ platform: 'linux', run: async () => { started++; return '[]'; } }), null);
  assert.equal(started, 0);
  const calls = [];
  const got = await readInterfaces({ platform: 'win32', run: async (file, args) => {
    calls.push([file, args.join(' ')]);
    return JSON.stringify([{ InterfaceAlias: 'Ethernet', WeakHostSend: 0, WeakHostReceive: 'Disabled', Forwarding: 1 }, { InterfaceAlias: 'Wi-Fi', WeakHostSend: 'Enabled', WeakHostReceive: false, Forwarding: 0 }]);
  } });
  assert.deepEqual(got, [{ name: 'Ethernet', weakHostSend: false, weakHostReceive: false, forwarding: true }, { name: 'Wi-Fi', weakHostSend: true, weakHostReceive: false, forwarding: false }]);
  assert.equal(calls.length, 1); assert.match(calls[0][0], /powershell\.exe$/); assert.match(calls[0][1], /Get-NetIPInterface/); assert.doesNotMatch(calls[0][1], /\bSet-|\bNew-|\bRemove-/);
  assert.equal((await readInterfaces({ platform: 'win32', run: async () => JSON.stringify({ InterfaceAlias: 'Only', WeakHostSend: 0, WeakHostReceive: 0, Forwarding: 0 }) })).length, 1); // one adapter is not a list
  assert.equal(await readInterfaces({ platform: 'win32', run: async () => 'not json' }), null);
  assert.equal(await readInterfaces({ platform: 'win32', run: async () => { throw new Error('nope'); } }), null);
});

test('canConnect takes an options object and says no when it cannot connect from the address given', async () => {
  const net = await import('node:net');
  const srv = net.createServer((s) => s.destroy()); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    assert.equal(await canConnect('127.0.0.1', port, { localAddress: '127.0.0.1', ms: 1000 }), true);
    assert.equal(await canConnect('127.0.0.1', port), true);
    // An address that is not this computer's cannot be connected from, so nothing is sent and the answer is no. The server
    // is still listening, so this does not rest on a closed port staying closed.
    assert.equal(await canConnect('127.0.0.1', port, { localAddress: '192.0.2.1', ms: 1000 }), false);
  } finally { await new Promise((r) => srv.close(r)); }
});

test('readInterfaces gives null, not a guess, for an empty list or any value that is not a known on or off', async () => {
  const one = (o) => readInterfaces({ platform: 'win32', run: async () => JSON.stringify([{ InterfaceAlias: 'Ethernet', WeakHostSend: 0, WeakHostReceive: 0, Forwarding: 0, ...o }]) });
  assert.equal(await readInterfaces({ platform: 'win32', run: async () => '[]' }), null);
  for (const bad of [null, 2, 'Ignored', '1 ', '', [], {}, 'NotSet', -1]) {
    for (const field of ['WeakHostSend', 'WeakHostReceive', 'Forwarding']) assert.equal(await one({ [field]: bad }), null, `${field} ${JSON.stringify(bad)}`);
  }
  assert.equal(await one({ WeakHostSend: undefined }), null); // a missing value
  for (const good of [true, false, 0, 1, 'enabled', 'DISABLED', 'Enabled']) assert.equal((await one({ Forwarding: good })).length, 1);
  assert.equal((await one({ Forwarding: 'ENABLED' }))[0].forwarding, true);
});

test('systemExe takes the Windows folder only from a drive path, and falls back to C:\\Windows', () => {
  const win = (SystemRoot, more = {}) => systemExe('ssh.exe', { platform: 'win32', env: { SystemRoot, ...more } });
  for (const bad of ['Windows', '\\\\host\\share', '\\\\?\\C:\\Windows', 'C:Windows', 'C:/Windows', 'C:\\Win\\..\\x', '1:\\Windows', 'C:\\Win:dows', '', 'C:\\', 'C:\\Windows\\\\x']) {
    assert.equal(win(bad), 'C:\\Windows\\System32\\OpenSSH\\ssh.exe', JSON.stringify(bad));
  }
  assert.equal(win('d:\\Win Dir\\NT'), 'd:\\Win Dir\\NT\\System32\\OpenSSH\\ssh.exe');
  assert.equal(win(undefined, { windir: 'E:\\Windows' }), 'E:\\Windows\\System32\\OpenSSH\\ssh.exe'); // the other usual setting
  assert.equal(win('Windows', { windir: 'E:\\Windows' }), 'E:\\Windows\\System32\\OpenSSH\\ssh.exe');
});

test('the sign-in line says yes, how long to wait, or stopped, and looks without recording anything', async () => {
  const guardOf = (state) => ({ state: () => state, mayTry: () => { throw new Error('this must not be asked at level 0'); } });
  const run = (state) => routerCheck({ config: cfg({ router: { host: '192.168.50.1' } }), hasLogin: true, guard: guardOf(state), interfaces: quiet, networks: () => HOUSE, connect: async () => false, now: () => 1000000 });
  const line = (o) => o.lines.find((l) => l.item === 'The monitor may try the router sign-in');
  assert.equal(line(await run({ refused: 0, stopped: null, lastTryAt: null })).result, 'yes');
  assert.equal(line(await run({ refused: 0, stopped: null, lastTryAt: 1000000 - 120000 })).result, 'yes');
  const wait = line(await run({ refused: 1, stopped: null, lastTryAt: 1000000 - 20000 }));
  assert.equal(wait.result, 'no'); assert.match(wait.note, /about 40 seconds/);
  assert.equal(line(await run({ refused: 0, stopped: null, lastTryAt: 1000000 + 500000 })).result, 'no'); // a clock gone back: never over a minute
  assert.match(line(await run({ refused: 0, stopped: null, lastTryAt: 1000000 + 500000 })).note, /about 60 seconds/);
  assert.equal(line(await run({ refused: 2, stopped: 'refused', lastTryAt: 1 })).result, 'stopped');
});

test('a sender that is set but not usable says so, a missing one says not set, and the lines read as item: value', async () => {
  const run = (router) => routerCheck({ config: cfg({ router }), hasLogin: true, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => false });
  const bad = await run({ host: '192.168.50.1', sendsFrom: '192.168.50.20' }); // this computer's own address cannot be the router's
  assert.match(bad.text, /Where the router's messages come from: set, but not usable/); assert.equal(bad.text.includes('192.168.50.20'), false);
  const unset = await run({ host: null });
  assert.match(unset.text, /Where the router's messages come from: not set/);
  assert.match((await run({ host: '192.168.50.1', sendsFrom: '203.0.113.9' })).text, /Where the router's messages come from: an outside address/);
});

test('the line about this computer\'s address on the router\'s network is there, as not checked, when an earlier stop came first', async () => {
  const item = "This computer has an address on the router's network";
  const bad = await routerCheck({ config: cfg({ router: { host: '203.0.113.9' } }), hasLogin: true, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => true });
  assert.equal(bad.lines.find((l) => l.item === item).result, 'not checked');
  const off = await routerCheck({ config: cfg({ router: { host: '192.168.50.1', web: { enabled: false } } }), hasLogin: true, guard: memoryGuard(), interfaces: quiet, networks: () => HOUSE, connect: async () => true });
  assert.equal(off.lines.find((l) => l.item === item).result, 'not checked');
});

test('the command removes an older report first, and writes the new one', () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-check-'));
  try {
    const file = join(home, 'router-check-report.txt'); writeFileSync(file, 'older report');
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/netmon.js', import.meta.url)), 'router-check'], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(r.status, 0); // no router address is set, so the check stops at level 0 without any connection
    assert.ok(existsSync(file)); assert.doesNotMatch(readFileSync(file, 'utf8'), /older report/); assert.match(readFileSync(file, 'utf8'), /stopped at level 0/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- against the stand-in router ----
const live = (r, extra = {}, web = {}) => cfg({ router: { host: r.host, web: { port: r.port, pin: r.fingerprint256, ...web }, ...extra } });
// The stand-in answers on its own port only; the SSH port is not there.
const reach = (r) => (host, port, o) => (port === r.port ? canConnect(host, port, o) : Promise.resolve(false));
const base = (r, over = {}) => ({ config: live(r), hasLogin: true, getPassword: () => 'made-up-pass-1', guard: memoryGuard(), houseAddress: () => true, networks: () => [LOOPBACK_NET], interfaces: quiet, connect: reach(r), waitMs: 10, ...over });
const reads = (r) => r.requests.filter((q) => q.path === '/appGet.cgi').length;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Runs the check and, once the first read has been answered, does `during` to the stand-in router, in the wait before the second.
async function withTrouble(r, during, over = {}) {
  const done = routerCheck(base(r, { signIn: true, waitMs: 500, ...over }));
  while (reads(r) < 1) await pause(5);
  await pause(50);
  await during();
  return done;
}

test('without --sign-in the check connects and looks at the certificate but sends no request', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const out = await routerCheck(base(r));
    assert.equal(out.level, 2); assert.equal(r.requests.length, 0); assert.equal(r.loginAttempts, 0); assert.match(out.text, /can be reached from the PC/);
    assert.match(out.text, /\[yes\] The router's certificate is the one you trusted$/m);
    await pause(100); assert.equal(r.connections, 2); // one for the plain connection of level 1, one for the handshake of level 2
    assert.match(out.text, /Add --sign-in/);
    assert.equal(out.text.includes(r.fingerprint256.slice(0, 8)), false);
  } finally { await r.stop(); }
});

test('upTo 1 opens no connection beyond level 1\'s own: no handshake, not only no request', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const out = await routerCheck(base(r, { upTo: 1 }));
    await pause(100); assert.equal(out.level, 1); assert.equal(r.connections, 1); // level 1's own connection and nothing after it
    assert.equal(out.lines.some((l) => l.level >= 2), false);
    assert.equal(r.requests.length, 0);
  } finally { await r.stop(); }
});

test('with --sign-in it signs in once, reads twice, signs out, and the report holds no private values', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const out = await routerCheck(base(r, { signIn: true }));
    assert.equal(out.level, 3); assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 1);
    assert.equal(reads(r), 2);
    assert.match(out.text, /Devices connected: 3/); assert.doesNotMatch(out.text, /192\.168\.|02:00:00|made-up-/);
    assert.match(out.text, /the router answered the sign-out/);
    assert.equal(out.text.includes(r.fingerprint256.slice(0, 8)), false);
    assert.match(out.text, /Devices with a band: not checked|Devices with a band.*not set/); // no wlBands in the settings, so bands are not told apart
    assert.match(out.text, /Devices by Wi-Fi number\. Wi-Fi number 1: 1 device, number 2: 1 device\. Nothing in the router's answer says which band/);
    assert.match(out.text, /find its number on the Router page \(it lists the devices under each number\), and set router\.web\.wlBands/);
  } finally { await r.stop(); }
});

test('devices named the PC, Windows, Router, Devices, counters and connected do not stop a good report', { skip: tlsSkip() }, async () => {
  const names = ['PC', 'Windows', 'Router', 'Devices', 'counters', 'connected'];
  const clients = names.map((n, i) => ({ mac: `02:00:00:00:00:0${i + 1}`, name: n, nickName: n, ip: `192.168.50.1${i}`, isWL: '1', isOnline: '1', rssi: '-60', curTx: '100', curRx: '100' }));
  const r = await startFakeRouter({ clients });
  try {
    const out = await routerCheck(base(r, { signIn: true }));
    assert.equal(out.level, 3); assert.match(out.text, /Devices connected: 6/);
    assert.equal(r.signOuts, 1);
  } finally { await r.stop(); }
});

test('the checking step: a device name from the answers in a value, an address or a hardware address anywhere, or a held value, each throws', () => {
  const answers = [{ get_clientlist: { '02:00:00:00:00:01': { mac: '02:00:00:00:00:01', name: 'made-up-tv', nickName: 'Made Up TV' } } }];
  const line = (value, over = {}) => ({ level: 3, item: 'Devices connected', result: 'yes', note: '', value, ...over });
  const check = (lines, text, must = []) => assertReportClean({ text: text ?? lines.map((l) => `${l.item}: ${l.value}`).join('\n'), lines, answers, must });
  check([line('3')]); // digits: fine
  assert.throws(() => check([line('made-up-tv')]), /private/); // a name in a value
  assert.throws(() => check([line('Made Up TV')]), /private/);
  assert.throws(() => check([line('3')], 'Devices connected: 3\nsee 8.8.8.8'), /private/); // an address anywhere
  assert.throws(() => check([line('3')], 'Devices connected: 3\nsee 02:00:00:11:22:33'), /private/); // a hardware address anywhere
  assert.throws(() => check([line('3')], 'Devices connected: 3\nsee 192.0.2.7', ['192.0.2.7']), /private/); // a held value
  assert.throws(() => check([line('3', { item: 'x' })], 'a 203.0.113.9 b', ['203.0.113.9']), /private/);
});

test('a real leak through the whole check still throws: an address or a held value in a guard note', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const noteGuard = (note) => ({ ...memoryGuard(), state: () => ({ refused: 0, stopped: null, lastTryAt: null }), mayTry: () => ({ ok: false, why: 'too-soon', note }) });
    for (const note of ['Look at 8.8.8.8 now.', `Look at ${r.host} now.`, `The one trusted was ${r.fingerprint256}.`, `The one trusted was ${r.fingerprint256.replace(/:/g, '').toLowerCase()}.`, 'Device 02:00:00:11:22:33 is here.']) {
      await assert.rejects(routerCheck(base(r, { signIn: true, guard: noteGuard(note) })), /private/, note);
    }
    assert.equal(r.loginAttempts, 0);
    const clean = await routerCheck(base(r, { signIn: true, guard: noteGuard('Wait a little.') })); // nothing to hide: no throw
    assert.match(clean.text, /Wait a little/);
  } finally { await r.stop(); }
});

test('a read that throws still ends with a sign-out, and nothing is signed in twice', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); r.set({ data: 'garbage' });
  try {
    const out = await routerCheck(base(r, { signIn: true }));
    assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 1); assert.match(out.text, /cannot read/);
  } finally { await r.stop(); }
});

test('when the second read fails the report keeps the first, says so, and still signs out', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const out = await withTrouble(r, async () => { r.set({ data: 'garbage' }); });
    assert.equal(out.level, 3); assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 1); assert.equal(reads(r), 2);
    assert.match(out.text, /Devices connected: 3/);
    const l = out.lines.find((x) => /^Traffic counters that rose/.test(x.item));
    assert.equal(l.result, 'not checked'); assert.match(l.note, /cannot read/);
  } finally { await r.stop(); }
});

test('with the router gone during the wait the report does not say it signed out', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const out = await withTrouble(r, () => r.down());
    assert.equal(r.loginAttempts, 1); assert.equal(r.signOuts, 0);
    assert.match(out.text, /no answer came/); assert.match(out.text, /admin seat/); assert.doesNotMatch(out.text, /answered the sign-out|signed out again/);
    assert.match(out.text, /Devices connected: 3/);
  } finally { await r.stop(); }
});

test('no trusted certificate, a changed one or none shown stop the check at level 2, in words, with no level 3 line', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    for (const signIn of [true, false]) {
      const none = await routerCheck(base(r, { signIn, config: live(r, {}, { pin: null }) }));
      assert.equal(none.level, 2); assert.match(none.text, /none trusted yet/); assert.match(none.text, /netmon router-pin --trust/);
      const changed = await routerCheck(base(r, { signIn, config: live(r, {}, { pin: '00'.repeat(32) }) }));
      assert.equal(changed.level, 2); assert.match(changed.text, /has changed since you trusted it/); assert.match(changed.text, /router-pin --reset/); assert.match(changed.text, /router-pin --trust/);
      assert.doesNotMatch(changed.text, /has not been trusted yet/);
      for (const o of [none, changed]) {
        assert.equal(o.lines.some((l) => l.level === 3), false); assert.doesNotMatch(o.text, /--sign-in/);
        assert.match(o.text, /The check stopped at level 2/);
      }
    }
    await r.down(); // a router that shows no certificate
    const gone = await routerCheck(base(r, { signIn: true, connect: async () => true }));
    assert.equal(gone.level, 2); assert.match(gone.text, /did not show a (security )?certificate/); assert.equal(gone.lines.some((l) => l.level === 3), false);
    assert.match(gone.text, /The check stopped at level 2/);
    assert.equal(r.loginAttempts, 0); assert.equal(r.requests.length, 0);
  } finally { await r.stop(); }
});

test('a stopped guard, a running monitor or no saved login stop the check before the sign-in, in their own words', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const stopped = memoryGuard(); stopped.refused(); // an answer the router did not explain stops the guard
    const g = await routerCheck(base(r, { signIn: true, guard: stopped }));
    assert.equal(g.level, 2); assert.match(g.text, /says to (wait|stop)/);
    const running = await routerCheck(base(r, { signIn: true, monitorRunning: true }));
    assert.equal(running.level, 2); assert.match(running.text, /monitor is running/);
    const noLogin = await routerCheck(base(r, { signIn: true, hasLogin: false }));
    assert.equal(noLogin.level, 2); assert.match(noLogin.text, /router-login/);
    assert.equal(r.loginAttempts, 0); assert.equal(r.requests.length, 0);
  } finally { await r.stop(); }
});

test('a refused sign-in is tried once, the words follow the guard, and the reader then has only one try left', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const guard = memoryGuard();
  try {
    const out = await routerCheck(base(r, { signIn: true, guard, getPassword: () => 'made-up-wrong-pass' }));
    assert.equal(r.loginAttempts, 1); assert.equal(guard.state().refused, 1); assert.equal(guard.state().stopped, null); assert.equal(r.signOuts, 0); // nothing was signed in, so nothing to sign out
    assert.match(out.text, /did not accept the sign-in/); assert.match(out.text, /One more wrong try and the monitor stops/); assert.match(out.text, /router-login/);
    assert.doesNotMatch(out.text, /stopped trying/); assert.match(out.text, /The check stopped at level 3/); assert.doesNotMatch(out.text, /went as far/);
    // a look after it does not send the person back to the same login; a clean record does
    const look = (await routerCheck(base(r, { guard }))).text; assert.match(look, /went as far as level 2\.$/m); assert.doesNotMatch(look, /To try the login once|--sign-in/); assert.match(look, /did not accept the last sign-in\. Sign in to the router's own page/);
    const soon = (await routerCheck(base(r, { signIn: true, guard }))).text; assert.match(soon, /Nothing was sent\. The router did not accept the last sign-in/); assert.equal(r.loginAttempts, 1); // again straight away: the login, not the clock
    const held = { ...memoryGuard(), state: () => ({ refused: 1, stopped: null, lastTryAt: null }) }; assert.match((await routerCheck(base(r, { guard: held }))).text, /may try the router sign-in.*One more wrong try and the monitor stops/);
    const unread = { ...memoryGuard(), state: () => ({ refused: 0, stopped: 'refused', lastTryAt: null }) }; const noRecord = (await routerCheck(base(r, { guard: unread }))).text; assert.match(noRecord, /says to stop/); assert.doesNotMatch(noRecord, /did not accept/); // the record could not be read: no refusal is made up
    const shut = { ...memoryGuard(), state: () => ({ refused: 1, stopped: 'locked', lastTryAt: null }) }; const lockedOut = (await routerCheck(base(r, { guard: shut }))).text; assert.match(lockedOut, /once it lets you/); assert.doesNotMatch(lockedOut, /own page in your browser/);
    assert.match((await routerCheck(base(r))).text, /went as far as level 2\. To try the login once/);
  } finally { await r.stop(); }
  const r2 = await startFakeRouter(); const g2 = memoryGuard(); r2.set({ code: '2' }); // an answer the router does not explain stops the guard after one
  try {
    const out = await routerCheck(base(r2, { signIn: true, guard: g2 }));
    assert.ok(g2.state().stopped); assert.match(out.text, /has now stopped trying/); assert.doesNotMatch(out.text, /One more wrong try/);
  } finally { await r2.stop(); }
});

test('nothing in the check ever dials port 80, the SSH port setting included', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const ports = [];
  try {
    await routerCheck(base(r, { signIn: true, connect: (h, p, o) => { ports.push(p); return reach(r)(h, p, o); } }));
    assert.ok(ports.length >= 2 && !ports.includes(80));
    ports.length = 0;
    await routerCheck(base(r, { signIn: true, config: live(r, { ssh: { port: 80 } }), connect: (h, p, o) => { ports.push(p); return reach(r)(h, p, o); } }));
    assert.deepEqual(ports, [r.port]);
  } finally { await r.stop(); }
});

test('with router.web.wlBands set, odd entries are named as ignored, and a clean setting says nothing', async () => {
  const out = await routerCheck({ config: cfg({ router: { host: null, web: { wlBands: { 1: '2.4 GHz', 2: 'fast', x: '5 GHz' } } } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => [], connect: async () => true });
  const line = out.lines.find((l) => l.item.includes('router.web.wlBands'));
  assert.equal(line.result, 'no'); assert.match(line.note, /ignored.*whole number from 1 to 9.*2\.4 GHz, 5 GHz, 6 GHz/);
  const clean = await routerCheck({ config: cfg({ router: { host: null, web: { wlBands: { 1: '2.4 GHz' } } } }), hasLogin: false, guard: memoryGuard(), interfaces: quiet, networks: () => [], connect: async () => true });
  assert.equal(clean.lines.some((l) => l.item.includes('router.web.wlBands')), false);
});

test('why nothing was sent is told from the sign-in record as it is then, not as it was when the check began', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter(); const real = memoryGuard(); let asked = 0;
  // Another program is refused between the start of the check and its own turn.
  const guard = { ...real, state: () => real.state(), mayTry: () => { if (!asked++) real.refused(); return real.mayTry(); } };
  try {
    const out = await routerCheck(base(r, { signIn: true, guard }));
    assert.match(out.text, /Nothing was sent\. The router did not accept the last sign-in|Nothing was sent\. The record of router sign-ins says to stop/); assert.equal(r.loginAttempts, 0);
  } finally { await r.stop(); }
});
