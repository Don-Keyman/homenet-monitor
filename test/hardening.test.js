// Fixes to the existing router code, and the command printer for Windows Firewall. Made-up values only.
// Nothing here starts a program, dials a port outside this computer, or depends on the system it runs on.
import test, { mock } from 'node:test';
import http from 'node:http';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDemoApp } from '../src/app.js';
import { createDemo } from '../src/sources/demo.js';
import { loadPage } from './helpers/page.js';
import { createServer } from '../src/server.js';
import { createAuth, savePasscode } from '../src/auth.js';
import { parseLine } from '../src/sources/router-log.js';
import { firewallRule, firewallListLines, firewallAdvice } from '../src/firewall-rule.js';
import { DEFAULTS, merge } from '../src/config.js';
import { promptAndStore } from '../src/secrets.js';
import { sshArgs, runSsh, savedFingerprints } from '../src/sources/router-ssh.js';
import { PHONE_STEPS } from '../src/setup-page.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** A file's text with Windows line ends turned into plain ones, as git on Windows may have checked it out. */
const readText = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const tmp = () => mkdtempSync(join(tmpdir(), 'netmon-hard-'));

/** A stand-in for a started program: the test decides what it prints and how it ends. */
function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new PassThrough(); c.stderr = new PassThrough(); c.stdin = new PassThrough();
  c.killed = false; c.kill = () => { c.killed = true; };
  return c;
}

test('a data folder with a space in its name does not break the router\'s saved SSH identity', () => {
  const folder = 'C:\\Users\\Made Up\\AppData\\Local\\homenet-monitor\\known_hosts';
  const a = sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', knownHosts: folder });
  const i = a.findIndex((x) => x.startsWith('UserKnownHostsFile'));
  assert.equal(a[i - 1], '-o');
  assert.equal(a[i], `UserKnownHostsFile="${folder}"`);
  assert.equal(a[a.indexOf('GlobalKnownHostsFile=none') - 1], '-o');
  for (const bad of ['C:\\a"b\\known_hosts', '"', '/data/x"y', 'a\nb', 'a\rb']) assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', knownHosts: bad }), /folder name/, JSON.stringify(bad));
});

test('SSH error output is kept to 64 KB, the identity warning is seen at the start or at the end, and the last line is still shown', async () => {
  const fail = async (...chunks) => {
    const c = fakeChild(); const p = runSsh({ host: '192.168.50.1', bindAddress: '192.168.50.20' }, 'echo hi', { spawnProgram: () => c, platform: 'linux' });
    for (const x of chunks) c.stderr.write(x);
    c.stdout.end(); await new Promise((r) => setImmediate(r)); c.emit('close', 255);
    return p.then(() => assert.fail('it should have been refused'), (e) => e);
  };
  const warn = '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\n';
  assert.match((await fail(warn, 'x'.repeat(200 * 1024), '\nlast words here\n')).message, /not the one saved the first time/);
  assert.match((await fail('x'.repeat(200 * 1024), '\nlast words here\n')).message, /^SSH to the router failed: last words here$/);
  assert.match((await fail('x'.repeat(100 * 1024), warn, 'last words here\n')).message, /not the one saved the first time/);
  assert.match((await fail('x'.repeat(100 * 1024), warn, 'y'.repeat(1000), '\nlast words here\n')).message, /not the one saved the first time/);
  assert.match((await fail('x'.repeat(100 * 1024), warn, 'x'.repeat(100 * 1024), '\nlast words here\n')).message, /^SSH to the router failed: last words here$/);
});

test('SSH is started by its system path on Windows and by its plain name elsewhere', async () => {
  const seen = [];
  const run = (platform, env) => { const c = fakeChild(); const p = runSsh({ host: '192.168.50.1', bindAddress: '192.168.50.20' }, 'x', { spawnProgram: (file) => { seen.push(file); return c; }, platform, env }); c.stdout.end('ok'); c.emit('close', 0); return p; };
  await run('win32', { SystemRoot: 'C:\\Windows' }); await run('linux', {});
  assert.equal(seen[0], 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'); assert.equal(seen[1], 'ssh');
});

test('the saved router fingerprint is read with ssh-keygen on the app\'s own file, and none saved is said so', () => {
  const dir = tmp();
  try {
    const file = join(dir, 'router-known-hosts');
    assert.equal(savedFingerprints(file, { run: () => assert.fail('nothing to read') }), null);
    writeFileSync(file, '192.168.50.1 ssh-ed25519 AAAAmadeup\n');
    const calls = [];
    const out = savedFingerprints(file, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: (f, args) => { calls.push([f, args]); return '256 SHA256:abcMadeUpFingerprint 192.168.50.1 (ED25519)\nnot a line\n'; } });
    assert.deepEqual(out, ['SHA256:abcMadeUpFingerprint (ED25519)']);
    assert.equal(calls[0][0], 'C:\\Windows\\System32\\OpenSSH\\ssh-keygen.exe'); assert.deepEqual(calls[0][1], ['-l', '-f', file]);
    assert.deepEqual(savedFingerprints(file, { run: () => { throw new Error('boom'); } }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** The text of every file the app is built from: bin/netmon.js and everything under src/. */
function appFiles() {
  const out = [{ name: 'bin/netmon.js', text: readText(join(ROOT, 'bin', 'netmon.js')) }];
  const walk = (rel) => { for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) { if (e.isDirectory()) walk(`${rel}/${e.name}`); else if (/\.js$/.test(e.name)) out.push({ name: `${rel}/${e.name}`, text: readText(join(ROOT, rel, e.name)) }); } };
  walk('src');
  return out;
}
const STARTERS = /\b(spawn|spawnSync|execFile|execFileSync|execSync|fork)\(\s*(['"`])/;

test('no Windows program is started by its bare name', () => {
  const files = appFiles().filter((f) => f.name !== 'src/win-paths.js');
  assert.ok(files.length > 20, 'the search found the app\'s files');
  for (const f of files) {
    assert.doesNotMatch(f.text, STARTERS, `${f.name} starts a program named by a plain string`);
    const left = f.text.replace(/systemExe\('[a-z-]+\.exe'/g, 'systemExe(');
    assert.doesNotMatch(left, /['"`](powershell|ping|ssh|ssh-keygen)\.exe['"`]/i, `${f.name} names a Windows program outside systemExe`);
  }
  const using = files.filter((f) => /\b(spawn|spawnSync|execFile|execFileSync)\b/.test(f.text) && /child_process/.test(f.text)).map((f) => f.name);
  assert.ok(using.includes('src/secrets.js') && using.includes('src/autostart.js') && using.includes('src/sources/pc.js') && using.includes('src/sources/router-ssh.js'), 'the search sees the files that start programs');
});

test('the router user name reaches PowerShell only through the environment, never in the command text', () => {
  const run = (user) => {
    const home = tmp(); const calls = [];
    try {
      promptAndStore(home, 'router-login', user, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run: (file, args, o) => { calls.push({ file, args, o }); writeFileSync(o.env.NETMON_SECRET_FILE, 'made-up-secret'); return { status: 0 }; } });
      assert.equal(calls[0].o.stdio, 'inherit'); assert.equal(calls[0].o.env.NETMON_SECRET_FILE, join(home, 'router-login.secret')); // nothing is piped; PowerShell writes the file
      assert.equal(readFileSync(join(home, 'router-login.secret'), 'utf8'), 'made-up-secret');
    } finally { rmSync(home, { recursive: true, force: true }); }
    return calls[0];
  };
  const plain = run('admin');
  const hostile = ["x'; Remove-Item C:\\* #", 'x"; calc; "', '$(calc)', '`$(calc)`', "it\u2019s a \u2018quote\u2019", 'a\nb\r\nc', '%USERPROFILE%', '$env:NETMON_ROUTER_USER'];
  assert.equal(plain.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(plain.o.env.NETMON_ROUTER_USER, 'admin');
  assert.match(plain.args.at(-1), /\$env:NETMON_ROUTER_USER/);
  for (const u of hostile) {
    const c = run(u);
    assert.deepEqual(c.args, plain.args, `the command changed for ${JSON.stringify(u)}`);
    assert.equal(c.o.env.NETMON_ROUTER_USER, u.replace(/[\u0000-\u001f\u007f]/g, ' '));
  }
});

/** Runs the page on made-up data on this computer's loopback only, and hands over its port. */
async function withPage(opts, fn) {
  const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', ...opts });
  const watched = [];
  // Before the page's own handler: note, at the moment each answer is sent, whether any of the request body was taken.
  web.server.prependListener('request', (req, res) => {
    const writeHead = res.writeHead;
    res.writeHead = function (status, ...rest) { watched.push({ status, bodyTaken: req.readableDidRead }); return writeHead.call(this, status, ...rest); };
  });
  const port = await web.listen();
  try { await fn(port, watched); } finally { await web.close(); }
}
const rawGet = (port, path) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject); req.end();
});

test('a malformed address gets a 400 and leaves the error log alone', async () => {
  const log = mock.method(console, 'error', () => {});
  try {
    await withPage({}, async (port) => {
      for (const path of ['//', '//[', '//%']) assert.equal(await rawGet(port, path), 400, path);
      assert.equal(await rawGet(port, '/api/health'), 200);
    });
    assert.equal(log.mock.callCount(), 0, 'something was written to the error log');
  } finally { log.mock.restore(); }
});

test('a request body is not read before the sign-in check', async () => {
  const home = tmp();
  try {
    savePasscode(home, 'made-up passcode');
    const big = JSON.stringify({ text: 'x'.repeat(1024 * 1024) });
    for (const auth of [createAuth({ home }), null]) {
      await withPage({ auth, isHere: () => false }, async (port, watched) => {
        for (const path of ['/api/ask', '/api/name', '/api/ack', '/api/settings', '/api/autostart', '/api/setup-open', '/api/stop', '/api/import-log', '/api/nothing-here']) {
          const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
          assert.equal(r.status, 401, path);
          assert.equal(watched.at(-1).status, 401);
          assert.equal(watched.at(-1).bodyTaken, false, `${path} took the body before the sign-in check`);
        }
        // The routes that need no sign-in still read their body.
        const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
        assert.ok([400, 401].includes(login.status));
        if (auth) { assert.equal(login.status, 400); assert.equal(watched.at(-1).bodyTaken, true); }
      });
    }
    // Signed in (this computer) nothing changes: the body is read and a bad one is still a 400.
    await withPage({ isHere: () => true }, async (port) => {
      const bad = await fetch(`http://127.0.0.1:${port}/api/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
      assert.equal(bad.status, 400);
      const ok = await fetch(`http://127.0.0.1:${port}/api/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'made-up' }) });
      assert.equal(ok.status, 200);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('an interface called constructor is just a name', () => {
  const line = (iface) => `<13>Dec 10 14:02:11 wlceventd: wlceventd_proc_event(685): ${iface}: Assoc 02:00:00:00:00:a1, status: Successful (0), rssi:-52`;
  const ctx = { now: new Date(2026, 11, 10, 15, 0, 0), bands: { eth6: '5 GHz' } };
  assert.match(parseLine(line('eth6'), ctx).title, /5 GHz Wi-Fi/);
  for (const name of ['constructor', 'constructor.1', 'toString', '__proto__', 'hasOwnProperty']) {
    const title = parseLine(line(name), ctx).title;
    assert.match(title, new RegExp(`Wi-Fi \\(${name.replace(/\./g, '\\.')}\\)`), name);
    assert.doesNotMatch(title, /function|object|native code/i, name);
  }
});

const FROM = '192.168.1.254'; const TO = '192.168.50.20';
const ADD_LINE = /^netsh advfirewall firewall add rule name="Home network monitor (syslog|push)" dir=in action=allow protocol=(UDP|TCP) localport=[0-9]{1,5} localip=[0-9.]+ remoteip=[0-9.]+ profile=any$/;

test('the firewall line is narrow, names its rule, and is only ever printed', () => {
  const add = firewallRule('syslog', { from: FROM, to: TO, port: 5514 });
  assert.match(add, ADD_LINE);
  assert.match(add, /remoteip=192\.168\.1\.254/); assert.match(add, /localport=5514/); assert.match(add, /protocol=UDP/); assert.match(add, /name="Home network monitor syslog"/);
  assert.match(add, /localip=192\.168\.50\.20/); assert.match(add, /profile=any/); assert.doesNotMatch(add, /profile=private/i);
  const push = firewallRule('push', { from: '203.0.113.9', to: TO, port: 8788 });
  assert.match(push, ADD_LINE); assert.match(push, /protocol=TCP/); assert.match(push, /remoteip=203\.0\.113\.9 /); assert.match(push, /name="Home network monitor push"/);
  assert.match(firewallRule('push', { from: FROM, port: 8788, remove: true }), /^netsh advfirewall firewall delete rule name="Home network monitor push"/);
  assert.equal(firewallRule('syslog', { remove: true }), 'netsh advfirewall firewall delete rule name="Home network monitor syslog"');
  assert.equal(firewallRule('push', { remove: true, from: 'any; calc', to: 'x', port: 'x' }), 'netsh advfirewall firewall delete rule name="Home network monitor push"');
});

test('nothing but address characters can reach the firewall line', () => {
  const badFrom = ['any', '', '0.0.0.0', '127.0.0.1', 'router.example', '203.0.113.9 & calc', '203.0.113.0/24', '2001:db8::9', '203.0.113.009',
    '"', '203.0.113.9"', '203.0.113.9\n', '203.0.113.9\r\ncalc', ' 203.0.113.9', '203.0.113.9 ', '203.0.113.9.', '.203.0.113.9', '203.0.113.9|calc', '203.0.113.9;calc', '203.0.113.9&&calc', '203.0.113.9^', '%USERPROFILE%',
    '203.0.113.9-203.0.113.20', '203.0.113.9,203.0.113.10', '203.0.113.256', '203.0.113', '0203.0.113.9', '203.0.113.9\u0000', '\u0662\u0660\u0663.0.113.9', '\uff12\uff10\uff13.0.113.9', '203.0.113.9\u2028calc', '224.0.0.1', '169.254.1.1', '203.0.113.9 203.0.113.10',
    null, undefined, 5, ['203.0.113.9'], { toString: () => '203.0.113.9' }];
  for (const from of badFrom) {
    assert.throws(() => firewallRule('push', { from, to: TO, port: 8788 }), (e) => /^The firewall rule needs the address the router sends from\.$/.test(e.message), JSON.stringify(from));
  }
  const badTo = ['203.0.113.9', '0.0.0.0', 'host.example', '192.168.050.20', '192.168.50.20 & calc', '192.168.50.20\n', '192.168.50.20.', '"192.168.50.20"', '\uff11\uff19\uff12.168.50.20', '192.168.50.20/24', 'fe80::1', '169.254.1.1', '127.0.0.1', '', null, undefined, 7];
  for (const to of badTo) assert.throws(() => firewallRule('syslog', { from: FROM, to, port: 5514 }), (e) => /^The firewall rule needs the address this computer listens on\.$/.test(e.message), JSON.stringify(to));
  for (const port of ['5514 & calc', '5514', 0, 65536, -1, 55.5, NaN, null, undefined, '', [5514]]) assert.throws(() => firewallRule('syslog', { from: FROM, to: TO, port }), /port number/, String(port));
  for (const which of ['syslog & calc', 'list', '__proto__', 'constructor', 'push\n', '', undefined, null, 'SYSLOG']) {
    assert.throws(() => firewallRule(which, { from: FROM, to: TO, port: 5514 }), /Say syslog, push or page\.$/, String(which));
    assert.throws(() => firewallRule(which, { remove: true }), /Say syslog, push or page\.$/, String(which));
  }
  // What is allowed: the shape is checked on the whole line, so a line is either exactly this or it was refused.
  for (const [which, port] of [['syslog', 5514], ['push', 8788], ['push', 65535], ['syslog', 1]]) assert.match(firewallRule(which, { from: '198.51.100.7', to: '192.168.50.20', port }), ADD_LINE);
});

test('the words around the firewall line, for every way it is printed', () => {
  const config = merge(DEFAULTS, { router: { sendsFrom: '203.0.113.9' } });
  const own = () => []; const calls = [];
  const listen = () => { calls.push('listen'); return TO; };
  const RUN = /Run this yourself in an administrator window\. If Windows asks whether to allow access when the monitor starts, choose Cancel: that box would open every port of the program to everyone\./;
  const outside = firewallAdvice('syslog', { config, listen, own }).join('\n');
  assert.match(outside, RUN); assert.match(outside.split('\n').find((l) => l.startsWith('netsh ')), ADD_LINE);
  assert.match(outside, /If you added this rule before for another address, remove that one first: netmon firewall-rule syslog --remove\./);
  assert.match(outside, /This rule names your outside address\. It is shown here so you can run it\. The monitor does not keep this line anywhere, but Windows keeps the rule, and a pasted command can stay in PowerShell's history file\./);
  assert.match(outside, /remoteip=203\.0\.113\.9 /); assert.match(outside, /localport=5514/); assert.match(outside, /localip=192\.168\.50\.20/);
  assert.equal(outside.split('\n').filter((l) => l.startsWith('netsh ')).length, 1);
  const house = firewallAdvice('push', { config: merge(DEFAULTS, { router: { sendsFrom: '192.168.50.1', push: { port: 9001 } } }), listen, own }).join('\n');
  assert.doesNotMatch(house, /outside address/); assert.match(house, /remoteip=192\.168\.50\.1 /); assert.match(house, /localport=9001/); assert.match(house, /protocol=TCP/); assert.match(house, /remove that one first: netmon firewall-rule push --remove/);
  const fromHost = firewallAdvice('syslog', { config: merge(DEFAULTS, { router: { host: '192.168.50.1' } }), listen, own }).join('\n');
  assert.match(fromHost, /remoteip=192\.168\.50\.1 /);
  // The undo needs neither the sender nor the listen address.
  calls.length = 0;
  const undo = firewallAdvice('syslog', { config: merge(DEFAULTS, {}), remove: true, listen: () => assert.fail('no listen address needed'), own }).join('\n');
  assert.match(undo, RUN); assert.match(undo, /^netsh advfirewall firewall delete rule name="Home network monitor syslog"$/m); assert.doesNotMatch(undo, /remove that one first|outside address/);
  const list = firewallAdvice('list', { config, listen: () => assert.fail('no listen address needed'), own }).join('\n');
  assert.equal(list, firewallListLines().join('\n'));
  // Nothing printed suggests changing a network's profile, and none names one.
  for (const text of [outside, house, undo, list]) assert.doesNotMatch(text, /Set-NetConnectionProfile|profile=(private|public|domain)|Private profile|network profile/i);
  for (const text of [house, undo, list]) assert.doesNotMatch(text, /203\.0\.113\.9/);
  // No sender known: refused in words, with nothing printed. A listen address that cannot be found: its own sentence.
  assert.throws(() => firewallAdvice('syslog', { config: merge(DEFAULTS, {}), listen, own }), /sends from/);
  assert.throws(() => firewallAdvice('syslog', { config, listen: () => { throw new Error('No address of this computer fits.'); }, own }), /No address of this computer fits/);
  for (const which of ['', 'other', '__proto__', undefined]) assert.throws(() => firewallAdvice(which, { config, listen, own }), /Say: netmon firewall-rule syslog, netmon firewall-rule push, netmon firewall-rule page or netmon firewall-rule list/);
});

test('every netmon command the router-sender words name is one the help lists', () => {
  const sender = readText(join(ROOT, 'src', 'router-sender.js'));
  const bin = readText(join(ROOT, 'bin', 'netmon.js'));
  const help = bin.slice(bin.indexOf('function helpText()'), bin.indexOf('Data folder:'));
  const listed = new Set([...help.matchAll(/^ {2}([a-z][a-z-]*)\b/gm)].map((m) => m[1]));
  const named = new Set([...sender.matchAll(/netmon ([a-z][a-z-]*)/g)].map((m) => m[1]));
  assert.ok(named.has('firewall-rule') && named.has('router-sender'), 'the search found the commands');
  for (const n of named) assert.ok(listed.has(n), `netmon ${n} is named in the words but is not in the help`);
  assert.ok(listed.has('firewall-rule'));
  assert.match(bin, /async 'firewall-rule'\(\)/);
});

test('setup tells the owner to choose Cancel at the Windows box', () => {
  // the typed setup and the setup screens say the same two lines, kept in src/setup-page.js
  const words = PHONE_STEPS.join('\n'); const bin = readText(join(ROOT, 'bin', 'netmon.js'));
  assert.match(bin, /for \(const l of PHONE_STEPS\) say\(/);
  assert.ok(words.includes("If Windows asks whether to allow access, choose Cancel: that box would open every port of the program."));
  assert.doesNotMatch(bin + words, /page needs no rule/); // phones cannot open the page without it
  assert.ok(words.includes('Windows Firewall has to let phones in. This prints the one line to run: netmon firewall-rule page'));
  assert.doesNotMatch(bin + words, /Windows may ask once/);
});

test('netsh is never started by the app and no test starts it', () => {
  const files = appFiles();
  for (const f of files) {
    if (f.name === 'src/firewall-rule.js' || f.name === 'src/win-paths.js') continue;
    assert.doesNotMatch(f.text, /netsh/i, `${f.name} mentions netsh`);
  }
  const rule = files.find((f) => f.name === 'src/firewall-rule.js').text;
  assert.doesNotMatch(rule, /child_process|\b(spawn|spawnSync|execFile|execFileSync|execSync|exec|fork)\b/, 'the printer holds no way to start a program');
  for (const f of files) assert.doesNotMatch(f.text, /systemExe\(\s*['"`]netsh/, `${f.name} asks for netsh's path`);
  // The one place that would need child_process and netsh together is nowhere: no file has both.
  for (const f of files) assert.ok(!(/child_process/.test(f.text) && /netsh/i.test(f.text)), `${f.name} could start netsh`);
  const mine = readText(fileURLToPath(import.meta.url));
  assert.doesNotMatch(mine, /^import .*child_process/m, 'this test file starts nothing');
});

test('the list command shows whole rules, and every line of it is fixed text', () => {
  const lines = firewallListLines();
  assert.deepEqual(lines, [
    "Run these yourself. The first three show the monitor's own rules in full; each should name one local address and one port, and one remote address (the page's rule: LocalSubnet, and the router's address if you let devices in through the router). No rules found is fine if you have not added one.",
    'netsh advfirewall firewall show rule name="Home network monitor syslog" verbose',
    'netsh advfirewall firewall show rule name="Home network monitor push" verbose',
    'netsh advfirewall firewall show rule name="Home network monitor page" verbose',
    'This one is for PowerShell. It lists every rule Windows holds for node.exe. A line that says Inbound, Allow and True is a wide rule from the Windows box: remove it in Windows Defender Firewall, under Inbound Rules. A line that says Inbound, Block is what choosing Cancel at that box leaves behind; it is safe to keep, but while it is there Windows also blocks the router\'s messages, because a Block beats an Allow, so remove it in the same place once the narrow rule is added. Nothing listed is fine.',
    "Get-NetFirewallApplicationFilter -Program '*\\node.exe' | Get-NetFirewallRule | Format-Table DisplayName,Direction,Action,Enabled,Profile",
  ]);
  for (const l of lines) assert.doesNotMatch(l, /findstr/i);
  // Fixed text: the same whatever the settings hold, and the function takes nothing from them.
  assert.equal(firewallListLines.length, 0);
  const hostile = merge(DEFAULTS, { router: { sendsFrom: '203.0.113.9', host: '192.168.50.1', listenOn: '192.168.50.20', syslog: { port: 5514 }, push: { port: 8788 } } });
  assert.deepEqual(firewallAdvice('list', { config: hostile, listen: () => assert.fail('no listen address needed'), own: () => [] }), lines);
  assert.deepEqual(firewallAdvice('list', { config: merge(DEFAULTS, {}), listen: () => assert.fail('no listen address needed'), own: () => [] }), lines);
});

test('the router pause and the login are refused before any body is read, and the logout reads none', async () => {
  const home = tmp();
  try {
    savePasscode(home, 'made-up passcode');
    const big = JSON.stringify({ minutes: 5, passcode: 'x'.repeat(512 * 1024) });
    const send = (port, path, body = big) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    const offered = () => Object.assign(createDemoApp(), { pauseRouter: async (m) => ({ ok: true, minutes: m }) });
    // Pause from another computer: refused with its own words, nothing read.
    await withPage({ isHere: () => false, auth: createAuth({ home }) }, async (port, watched) => {
      const r = await send(port, '/api/router/pause'); assert.equal(r.status, 404); assert.equal(watched.at(-1).bodyTaken, false);
    });
    const web = createServer(offered(), { port: 0, bind: '127.0.0.1', isHere: () => false, auth: createAuth({ home }) });
    const seen = []; web.server.prependListener('request', (req, res) => { const w = res.writeHead; res.writeHead = function (s, ...a) { seen.push({ s, taken: req.readableDidRead }); return w.call(this, s, ...a); }; });
    const port = await web.listen();
    try {
      const r = await send(port, '/api/router/pause'); assert.equal(r.status, 403); assert.deepEqual(seen.at(-1), { s: 403, taken: false });
    } finally { await web.close(); }
    // Login with no passcode set: refused, nothing read.
    await withPage({ isHere: () => false, auth: null }, async (p2, watched) => {
      const r = await send(p2, '/api/login'); assert.equal(r.status, 401); assert.equal(watched.at(-1).bodyTaken, false);
    });
    // Logout reads no body, even a bad one, and still ends the visit.
    await withPage({ isHere: () => false, auth: createAuth({ home }) }, async (p3, watched) => {
      const r = await send(p3, '/api/logout', '{not json ' + 'x'.repeat(100 * 1024)); assert.equal(r.status, 200); assert.match(r.headers.get('set-cookie'), /Max-Age=0/); assert.equal(watched.at(-1).bodyTaken, false);
    });
    // For a caller who is allowed nothing changes: the pause reads its body and answers, a login with a bad body is still a 400.
    const ok = createServer(offered(), { port: 0, bind: '127.0.0.1', isHere: () => true });
    const p4 = await ok.listen();
    try {
      const r = await send(p4, '/api/router/pause', JSON.stringify({ minutes: 5 })); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, minutes: 5 });
      assert.equal((await send(p4, '/api/router/pause', JSON.stringify({ minutes: 'x' }))).status, 400);
    } finally { await ok.close(); }
    await withPage({ isHere: () => false, auth: createAuth({ home }) }, async (p5) => {
      assert.equal((await send(p5, '/api/login', '{not json')).status, 400);
      assert.equal((await send(p5, '/api/login', JSON.stringify({ passcode: 'not it' }))).status, 401);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the router\'s saved-identity path is refused when ssh would read part of it as something else', () => {
  const ok = (p) => sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', knownHosts: p });
  for (const bad of ['C:\\Users\\100%\\k', '/data/%d/k', '/data/${HOME}/k', 'C:\\a$b\\k', '~/k', '~', '\\\\host\\share\\k', 'C:\\Users\\a\\', 'C:\\a"b']) assert.throws(() => ok(bad), /folder name/, bad);
  // An ordinary Windows data folder, with a space in the user name, and a short-form folder name with a tilde inside, still pass.
  for (const good of ['C:\\Users\\Jo Made Up\\AppData\\Local\\homenet-monitor\\router-known-hosts', 'C:\\Users\\MADEUP~1\\AppData\\Local\\homenet-monitor\\router-known-hosts', '/home/made-up/.homenet-monitor/router-known-hosts']) {
    assert.ok(ok(good).includes(`UserKnownHostsFile="${good}"`), good);
  }
});

test('a user name or an address that starts like an option is refused, and the destination follows --', () => {
  for (const user of ['-Fx', '-oProxyCommand=x', '.hidden', '', 'a b', 'a@b']) assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', user }), /looks wrong/, JSON.stringify(user));
  for (const host of ['-oProxyCommand=x', '-F/x', '.x', '', ':1', 'a b']) assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host, user: 'admin' }), /looks wrong/, JSON.stringify(host));
  const a = sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', user: 'admin', keyFile: '/keys/made-up' });
  const i = a.indexOf('admin@192.168.50.1');
  assert.ok(i > 0); assert.equal(a[i - 1], '--'); assert.equal(a[i + 1], 'sh -s'); assert.equal(a.filter((x) => x === '--').length, 1);
  assert.equal(sshArgs({ bindAddress: '192.168.50.20', host: 'router1.example', user: 'a1' }).at(-2), 'a1@router1.example');
});

/** Where a program is named in the text: the first argument of each start call, read up to the comma that ends it. */
const firstArg = (text, open) => { let depth = 0; for (let i = open + 1; i < text.length; i++) { const ch = text[i]; if (ch === '(' || ch === '[' || ch === '{') depth++; else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) return text.slice(open + 1, i).trim(); depth--; } else if (ch === ',' && depth === 0) return text.slice(open + 1, i).trim(); } return ''; };
const START = /(?<![.\w])(spawn|spawnSync|execFile|execFileSync)\(/g;
// A good value is the whole of one call: one of the four fixed program names, with at most the platform and env the function was itself given.
const CALL = String.raw`systemExe\('(powershell|ping|ssh|ssh-keygen)\.exe'(?:, \{ platform(?:, env)? \})?\)`;
const DIRECT = new RegExp(`^${CALL}$`);
// Or the platform check that ends in such a call, with the same fixed name, plain, for every other system.
const BY_PLATFORM = new RegExp(String.raw`^platform === 'win32' \? ${CALL} : '\1'$`);
const goodValue = (v) => DIRECT.test(v) || BY_PLATFORM.test(v);
const lineOf = (text, i) => text.slice(0, i).split('\n').length;
const shown = (text, i) => `line ${lineOf(text, i)}: ${text.split('\n')[lineOf(text, i) - 1].trim().slice(0, 90)}`;
/** Every place a name stands in the text as a word of its own: not part of a longer word, and not a property after a single dot. */
const mentions = (text, name) => [...text.matchAll(new RegExp(String.raw`(?<![\w$])(?<!(?<!\.)\.)${name}(?![\w$])`, 'g'))].map((m) => m.index);
/** The place just after the bracket that closes the one opened at `open`, stepping over quoted text and anything after a backslash. -1 when the brackets do not pair up. */
const afterClose = (text, open) => {
  const pairs = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === '\\') i++; continue; }
    if (ch === '(' || ch === '[' || ch === '{') stack.push(ch);
    else if (pairs[ch]) { if (stack.pop() !== pairs[ch]) return -1; if (stack.length === 0) return i + 1; }
  }
  return -1;
};
/**
 * What is wrong with a name that is handed to a start call, one plain line each. Empty when nothing is.
 * The name may stand in the file in two ways only: where `const` or `let` sets it from a good value, and where it is handed on as
 * the first argument of a call. Everything else is refused, because this test cannot tell it from a second way of setting the name:
 * a parameter of the same name (with or without a default), a plain or `+=` assignment, a destructuring one, a `var`, a loop or
 * catch name, and even a mention in a comment.
 */
function nameFaults(name, text) {
  const faults = [];
  let set = 0;
  for (const i of mentions(text, name)) {
    const before = text.slice(0, i);
    const after = text.slice(i + name.length);
    if (/(?<![\w$.])(?:const|let)\s+$/.test(before)) {
      const value = /^\s*=\s*([^;]*);/.exec(after);
      if (value && goodValue(value[1].trim())) set++; else faults.push(`${shown(text, i)} (set from something that is not one whole systemExe call)`);
      continue;
    }
    // Handed on: `callee(name,` or `callee(name)`. A function being written looks the same up to here, so the text after the
    // closing bracket decides: a body or an arrow there means the name is a parameter.
    const call = /[\w$]\($/.test(before) && /^\s*[,)]/.test(after) && !/(?<![\w$.])function\s*\*?\s*[\w$]*\($/.test(before);
    const end = call ? afterClose(text, i - 1) : -1;
    const handedOn = end > 0 && !/^\s*(\{|=>)/.test(text.slice(end));
    if (!handedOn) faults.push(`${shown(text, i)} (the name may only be set by const or let from systemExe, and handed on as a first argument)`);
  }
  if (set === 0) faults.push(`${name} is never set by const or let from one whole systemExe call`);
  return faults;
}
/** What is wrong with the first argument of a start call. Empty when it is a whole systemExe call, process.execPath, or a name that only ever comes from one. */
function whyNot(first, text) {
  if (goodValue(first) || first === 'process.execPath') return [];
  if (!/^[A-Za-z_]\w*$/.test(first)) return ['not one whole systemExe call with a fixed program name'];
  return nameFaults(first, text);
}
// Two readers take the program as an argument so a test can hand in a stand-in. `made` is the one place a reader's name is set.
// Where the reader holds the start call itself, `made` runs on to that call, so nothing can come between the two.
// A reader's name may be mentioned in `made` and nowhere else, except to call it, and every call in the file must hand it a
// good value. So a reader cannot be kept in a second name, passed on, renamed, or called by another name.
// A reader's name that is a parameter (no `wholeFile`) is looked for in the whole of its function, from its parameter list to the
// end of its body (see functionOfParam, further down). When that end cannot be told with certainty the reader is refused.
// Calls are looked for in the whole file either way.
const HANDED_IN = {
  'src/net-probe.js': { name: 'file', readers: [
    { name: 'runPowerShell', wholeFile: true, made: /(?<![\w$.])const runPowerShell = \(file, args\) => new Promise\(\(resolve, reject\) => \{\s*execFile\(file, args,/g },
    { name: 'run', made: /(?<![\w$.])run = runPowerShell(?![\w$])/g },
  ] },
  'src/sources/router-ssh.js': { name: 'f', readers: [
    { name: 'run', made: /(?<![\w$.])run = \(f, args\) => execFileSync\(f, args,/g },
  ] },
};
/** What is wrong with a start call that takes a handed-in name. Empty when nothing is. */
function handedInFaults(h, c, found) {
  const faults = [];
  const text = c.text;
  if (found.filter((o) => o.file === c.file && o.first === h.name).length !== 1) faults.push('only one start call may take the handed-in name in this file');
  const spans = [];
  for (const r of h.readers) {
    const made = [...text.matchAll(r.made)];
    if (made.length !== 1) faults.push(`${r.name} is not made exactly once in the shape this test knows`);
    for (const m of made) spans.push({ from: m.index, to: m.index + m[0].length, reader: r });
  }
  const inMade = (i) => spans.some((s) => i >= s.from && i < s.to);
  if (!inMade(c.at)) faults.push('the start call is not inside a reader this test knows');
  let calls = 0;
  const sc = codeOf(text);
  for (const s of spans) {
    const name = s.reader.name;
    const fn = s.reader.wholeFile ? null : functionOfParam(sc, text, s.from);
    if (!s.reader.wholeFile && !fn) faults.push(`${shown(text, s.from)} (${name} is not a parameter of a function whose start and end can be told with certainty)`);
    const reach = fn ? [fn.from, fn.to] : [s.reader.wholeFile ? 0 : s.from, text.length];
    for (const i of mentions(text, name)) {
      if (inMade(i)) continue;
      if (text[i + name.length] === '(') {
        calls++;
        const why = whyNot(firstArg(text, i + name.length), text);
        if (why.length) faults.push(`${shown(text, i)} (a caller that does not name systemExe: ${why.join('; ')})`);
      } else if (i >= reach[0] && i < reach[1]) faults.push(`${shown(text, i)} (the reader is mentioned without being called)`);
    }
  }
  if (calls === 0) faults.push('no caller was found');
  return faults;
}
function startSites(files) {
  const found = [];
  for (const file of files) {
    const f = { ...file, text: file.text.replace(/\r\n/g, '\n') };
    if (f.name === 'src/win-paths.js') continue;
    for (const m of f.text.matchAll(START)) found.push({ site: `${f.name}:${lineOf(f.text, m.index)}`, file: f.name, call: m[1], first: firstArg(f.text, m.index + m[0].length - 1), at: m.index, text: f.text });
  }
  return found;
}
function badStarts(found) {
  const out = [];
  for (const c of found) {
    const h = HANDED_IN[c.file];
    const why = h && c.first === h.name ? handedInFaults(h, c, found) : whyNot(c.first, c.text);
    if (why.length) out.push(`${c.site} ${c.call}(${c.first} [${why.join('; ')}]`);
  }
  return out;
}

// ---- What the call sites alone cannot show: the file is read as a whole ----
const START_NAMES = ['spawn', 'spawnSync', 'execFile', 'execFileSync'];
const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'new', 'instanceof', 'yield', 'await', 'extends', 'default']);
const NOT_A_FUNCTION = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
const wordBefore = (text, at) => /([A-Za-z_$][\w$]*)\s*$/.exec(text.slice(Math.max(0, at - 80), at))?.[1] ?? '';
/** The same, but nothing when the word is a property after a dot: `x.return` is a name there, not the keyword. */
const keywordBefore = (text, at) => /(?<![\w$.])([A-Za-z_$][\w$]*)\s*$/.exec(text.slice(Math.max(0, at - 80), at))?.[1] ?? '';
/**
 * The text with everything that is not code blanked out (comments, what stands between quote marks, patterns between slashes),
 * and which bracket closes which. `sure` is false when the text could be read in two ways: brackets that do not pair up, quoted
 * text that does not end, or a slash that may be a division or the start of a pattern. A file that is not sure is refused.
 */
function codeOf(text) {
  const n = text.length;
  const out = text.split('');
  const close = new Map(); const openOf = new Map();
  const stack = [];
  let sure = true; let last = ''; let lastAt = -1;
  const blank = (from, to) => { for (let k = from; k < to && k < n; k++) if (out[k] !== '\n') out[k] = ' '; };
  // The words of a `...` text, from `from` up to its end or up to the next ${, where code starts again.
  const template = (from) => {
    for (let j = from; j < n; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '`') { blank(from, j); last = '`'; lastAt = j; return j + 1; }
      else if (text[j] === '$' && text[j + 1] === '{') { blank(from, j); stack.push({ ch: '${', at: j + 1 }); last = '{'; lastAt = j + 1; return j + 2; }
    }
    sure = false; blank(from, n); return n;
  };
  let i = 0;
  if (text.startsWith('#!')) { i = text.indexOf('\n'); if (i < 0) i = n; blank(0, i); }
  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { let j = text.indexOf('\n', i); if (j < 0) j = n; blank(i, j); i = j; continue; }
    if (ch === '/' && text[i + 1] === '*') { let j = text.indexOf('*/', i + 2); if (j < 0) { sure = false; j = n; } else j += 2; blank(i, j); i = j; continue; }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n && text[j] !== ch && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      if (text[j] !== ch) sure = false;
      blank(i + 1, j); last = ch; lastAt = j; i = j + 1; continue;
    }
    if (ch === '`') { i = template(i + 1); continue; }
    if (ch === '/') {
      // A pattern or a division: told by what stands before it. After ) it is a pattern only when the brackets belong to if, for or while.
      let pattern;
      if (last === ')') pattern = NOT_A_FUNCTION.has(keywordBefore(text, openOf.get(lastAt) ?? 0));
      else if (last === '}' || last === '.') { pattern = true; sure = false; }
      else if (/[\w$]/.test(last)) { const word = keywordBefore(text, lastAt + 1); pattern = REGEX_AFTER.has(word); if (word === 'of') sure = false; }
      else pattern = !/[\]'"`]/.test(last);
      if ((last === '+' || last === '-') && text[lastAt - 1] === last) sure = false;
      if (pattern) {
        let j = i + 1; let set = false;
        for (; j < n && text[j] !== '\n'; j++) { const c = text[j]; if (c === '\\') j++; else if (c === '[') set = true; else if (c === ']') set = false; else if (c === '/' && !set) break; }
        if (text[j] !== '/') sure = false;
        blank(i + 1, j); last = ']'; lastAt = j; i = j + 1; continue;
      }
    }
    if (ch === '(' || ch === '[' || ch === '{') stack.push({ ch, at: i });
    else if (ch === ')' || ch === ']' || ch === '}') {
      const top = stack.pop();
      const want = { ')': '(', ']': '[', '}': '{' }[ch];
      if (!top || (top.ch !== want && !(ch === '}' && top.ch === '${'))) sure = false;
      else {
        close.set(top.at, i); openOf.set(i, top.at);
        if (top.ch === '${') { i = template(i + 1); continue; }
      }
    }
    last = ch; lastAt = i; i++;
  }
  if (stack.length) sure = false;
  return { code: out.join(''), close, openOf, sure };
}
/** The pair of brackets that most closely surrounds a place: [where it opens, where it closes]. Null when there is none. */
const around = (sc, i) => { let best = null; for (const [o, c] of sc.close) if (o < i && c > i && (!best || o > best[0])) best = [o, c]; return best; };
/**
 * The function whose parameter list a place stands in: directly, or inside one { } that is a whole parameter of that list (with
 * `= {}` after it or nothing). Gives the function's name, where its list opens, where its body starts, and whether it is
 * `declared`: written as `function name(` at the very start of a line, with at most export and async before it, and so not a
 * function made on the spot and called with settings of the caller's own. Null when the place is anything else: the brackets
 * of an if, a for or a catch, a destructuring in the body, a call.
 */
function paramPlace(sc, text, i) {
  if (!sc.sure) return null;
  let p = around(sc, i);
  if (p && text[p[0]] === '{') {
    if (!/[(,]\s*$/.test(text.slice(Math.max(0, p[0] - 80), p[0])) || !/^(?:\s*=\s*\{\})?\s*[,)]/.test(text.slice(p[1] + 1))) return null;
    p = around(sc, p[0]);
  }
  if (!p || text[p[0]] !== '(') return null;
  const name = wordBefore(text, p[0]);
  if (NOT_A_FUNCTION.has(name)) return null;
  const body = /^\s*(?:=>\s*)?(\{)?/.exec(text.slice(p[1] + 1));
  if (!body[1] && !/=>/.test(body[0])) return null;
  const declared = name !== '' && new RegExp(String.raw`^(?:export )?(?:async )?function ${name.replace(/\$/g, '\\$&')}\($`).test(text.slice(text.lastIndexOf('\n', p[0]) + 1, p[0] + 1));
  return { name, declared, from: p[0], body: body[1] ? p[1] + body[0].length : -1 };
}
/**
 * The same function with where it ends, for one that has a body in { }. The end is found twice and both have to agree: by pairing
 * the brackets, and by the first later line that starts with } at the indent of the function's own first line. Null when they do
 * not agree, so a stray } at the start of a line, in code, in a comment or in quoted text, cannot cut the function short.
 */
function functionOfParam(sc, text, i) {
  const f = paramPlace(sc, text, i);
  if (!f || f.body < 0) return null;
  const end = sc.close.get(f.body);
  if (end === undefined) return null;
  const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', f.from) + 1))[0];
  const byLine = text.indexOf(`\n${indent}}`, f.from);
  if (byLine < 0 || byLine + 1 + indent.length !== end) return null;
  return { name: f.name, from: f.from, to: end + 1 };
}
// The start call itself, handed in under another name so that a test can pass a stand-in. Each place is named here: the file, the
// exact text, and the function whose parameter it is. A start call given another name anywhere else is refused. Inside that
// function the handed-in name may only be called, with a first argument that passes the same rule as a direct start call, or
// handed on in the exact text given as `passedOn`.
const START_HANDED_IN = {
  'src/secrets.js': [{ name: 'run', made: /(?<![\w$.])run = spawnSync(?![\w$])/g, places: [{ fn: 'promptAndStore' }] },
    { name: 'run', made: /(?<![\w$.])run = spawn(?![\w$])/g, places: [{ fn: 'askInBox' }] }],
  'src/sources/router-ssh.js': [{ name: 'spawnProgram', made: /(?<![\w$.])spawnProgram = spawn(?![\w$])/g, places: [
    { fn: 'constructor', passedOn: /(?<![\w$.])runSsh\(\{ \.\.\.this\.opts, bindAddress \}, script, \{ spawnProgram, onChild:/g },
    { fn: 'runSsh' },
  ] }],
};
// platform and env decide what systemExe answers, so in a file that starts a program the two words may stand in code only: as the
// default of a parameter of a declared function (`platform = process.platform`, `env = process.env`), compared with fixed text,
// inside one whole systemExe call, where one entry of env is read, and in the exact pieces of text named here. Everything else
// is refused, because this test cannot tell it from a second way of setting them: const, let, var, a destructuring, a plain
// parameter, an assignment, a setting handed to another function under that name.
const PLATFORM_ENV_KNOWN = {
  'src/secrets.js': [
    /(?<![\w$.])const fromEnv = \(name, platform, env\) => \(platform !== 'win32' && env\[envName\(name\)\] \? env\[envName\(name\)\] : null\);/g,
    /(?<![\w$.])fromEnv\(name, platform, env\)/g,
    /(?<![\w$.])env: \{ \.\.\.env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file \}/g, // the prompts: the name shown, and where PowerShell writes the encrypted file
  ],
  'src/autostart.js': [
    /(?<![\w$.])autostartStatus\(\{ dir, platform \}\)/g,
    /(?<![\w$.])env: \{ \.\.\.process\.env, NETMON_LNK: file, NETMON_NODE: node, NETMON_ARGS: args, NETMON_DIR: cwd \}/g,
  ],
  'src/setup-open.js': [
    /(?<![\w$.])env: windowVars\(process\.env, o\)/g, // the window the setup screens open in: what the monitor was started with, without the keeper's token, and where the program is
  ],
};
const READ_ON = String.raw`\s*(?:[,)\]};:]|\?(?!\?=)|&&(?!=)|\|\|(?!=)|[!=]==)`;
const spansOf = (text, re) => [...text.matchAll(re)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
const inSpans = (spans, i) => spans.some((s) => i >= s.from && i < s.to);
/** What is wrong with a file as a whole, one plain line each: a start call under another name, and a platform or env that is not the function's own default. */
function fileFaults(file) {
  if (file.name === 'src/win-paths.js') return [];
  const text = file.text.replace(/\r\n/g, '\n');
  const sc = codeOf(text);
  const lines = text.split('\n');
  const faults = [];
  const say = (i, why) => faults.push(`${file.name} ${shown(text, i)} (${why})`);
  const codeMentions = (name) => mentions(text, name).filter((i) => sc.code[i] !== ' ');
  // A start call is written by its own name with its bracket straight after it, or handed in at a place named above.
  const known = START_HANDED_IN[file.name] ?? [];
  const made = known.map((k) => spansOf(text, k.made));
  let starts = 0;
  for (const name of START_NAMES) for (const i of codeMentions(name)) {
    starts++;
    if (/^import \{ [^}]* \} from 'node:child_process';$/.test(lines[lineOf(text, i) - 1])) continue;
    if (text[i + name.length] === '(' && text[i - 1] !== '.') continue; // a call site, checked by badStarts
    if (!inSpans(made.flat(), i)) say(i, 'a start call may only be called by its own name with its bracket straight after it, or handed in at a place this test names');
  }
  if (starts === 0 && known.length === 0) return [];
  if (!sc.sure) return [`${file.name} starts a program, and its text cannot be read with certainty: brackets or quote marks that do not pair up, or a slash that may be a division or a pattern`];
  known.forEach((k, at) => {
    if (made[at].length !== k.places.length) faults.push(`${file.name}: "${k.name} = a start call" is known ${k.places.length} time(s) and stands ${made[at].length} time(s)`);
    const left = [...k.places];
    for (const s of made[at]) {
      const fn = functionOfParam(sc, text, s.from);
      if (!fn) { say(s.from, `not a parameter of a function whose start and end can be told with certainty`); continue; }
      const which = left.findIndex((p) => p.fn === fn.name);
      if (which < 0) { say(s.from, `handed in to ${fn.name || 'a function with no name'}, which is not a place this test names`); continue; }
      const place = left.splice(which, 1)[0];
      const passed = place.passedOn ? spansOf(text, place.passedOn) : [];
      let uses = 0;
      for (const i of codeMentions(k.name)) {
        if (i < fn.from || i >= fn.to || inSpans([s], i)) continue;
        if (text[i + k.name.length] === '(') {
          uses++;
          const why = whyNot(firstArg(text, i + k.name.length), text);
          if (why.length) say(i, `the handed-in start call is given a program that is not from systemExe: ${why.join('; ')}`);
        } else if (inSpans(passed, i)) uses++;
        else say(i, `inside ${fn.name} the handed-in start call may only be called, or handed on in the text this test names`);
      }
      if (uses === 0) say(s.from, `${k.name} is never used in ${fn.name}`);
    }
  });
  // platform and env.
  const pieces = (PLATFORM_ENV_KNOWN[file.name] ?? []).flatMap((re) => spansOf(text, re));
  const calls = spansOf(text, new RegExp(CALL, 'g'));
  for (const name of ['platform', 'env']) for (const i of codeMentions(name)) {
    const after = text.slice(i + name.length);
    if (inSpans(pieces, i) || inSpans(calls, i)) continue;
    if (new RegExp(String.raw`^ = process\.${name}(?=\s*[,})])`).test(after) && paramPlace(sc, text, i)?.declared) continue;
    if (/^ [!=]== '[\w-]*'/.test(after)) continue;
    const dot = /^\.[A-Za-z_$][\w$]*/.exec(after);
    const entry = dot ? after.slice(dot[0].length) : after[0] === '[' && sc.close.has(i + name.length) ? text.slice(sc.close.get(i + name.length) + 1) : null;
    if (entry !== null && new RegExp(`^${READ_ON}`).test(entry)) continue;
    say(i, `${name} may only be the function's own default, process.${name}, and be used in the ways this test names`);
  }
  return faults;
}
/** Everything wrong with how these files start programs: each call site, then each file as a whole. */
const startFaults = (files) => [...badStarts(startSites(files)), ...files.flatMap(fileFaults)];
/** The lines that bring in child_process: only a plain named import of the four calls that take a program and arguments, with no alias. */
function badImports(f) {
  const bad = [];
  const lines = f.text.split(/\r?\n/);
  lines.forEach((l, i) => {
    if (!/child_process/.test(l)) return;
    const m = /^import \{ ([^}]*) \} from 'node:child_process';$/.exec(l);
    const names = m ? m[1].split(',').map((x) => x.trim()) : null;
    if (!names || !names.every((n) => ['spawn', 'spawnSync', 'execFile', 'execFileSync'].includes(n))) bad.push(`${f.name}:${i + 1} ${l.trim()}`);
  });
  return bad;
}

test('every program the app starts is named by systemExe, process.execPath or a name that only ever comes from them', () => {
  const files = appFiles().filter((f) => f.name !== 'src/win-paths.js');
  const found = startSites(files);
  const sitesText = found.map((c) => `${c.site} ${c.call}(${c.first}`).join('; ');
  assert.deepEqual(badStarts(found), [], `a program is started by a name that is not from systemExe. Call sites found: ${sitesText}`);
  assert.deepEqual(files.flatMap(fileFaults), [], 'a start call stands under another name, or platform or env is not the function\'s own default');
  for (const want of ['src/secrets.js', 'src/autostart.js', 'src/sources/pc.js', 'bin/netmon.js', 'src/net-probe.js', 'src/sources/router-ssh.js']) assert.ok(found.some((c) => c.file === want), `no call site found in ${want}: ${sitesText}`);
  assert.deepEqual(files.flatMap(badImports), [], 'child_process is brought in only by a plain named import of spawn, spawnSync, execFile or execFileSync');
  assert.ok(files.some((f) => /child_process/.test(f.text)), 'the search found the imports');
});

test('the program-name check refuses the shapes it is there to refuse', () => {
  const sys = "import { spawn } from 'node:child_process';\nimport { systemExe } from './win-paths.js';\n";
  const one = (name, body, extra = {}) => badStarts(startSites([{ name, text: sys + body, ...extra }]));
  assert.deepEqual(one('src/x.js', "const exe = platform === 'win32' ? systemExe('ssh.exe') : 'ssh';\nspawn(exe, []);"), []);
  assert.equal(one('src/x.js', "spawn('powershell.exe', []);").length, 1);
  assert.equal(one('src/x.js', "const PS = 'powershell.exe';\nspawn(PS, []);").length, 1);
  // a name reused: one assignment from systemExe does not excuse another
  assert.equal(one('src/x.js', "function a() { const exe = systemExe('ssh.exe'); spawn(exe, []); }\nfunction b() { const exe = 'powershell.exe'; spawn(exe, []); }").length, 2);
  assert.equal(one('src/x.js', "let exe = systemExe('ssh.exe');\nexe = 'cmd.exe';\nspawn(exe, []);").length, 1);
  // the good shapes, as the app writes them
  const good = "const exe = platform === 'win32' ? systemExe('ssh.exe', { platform, env }) : 'ssh';\nspawn(exe, []);\n";
  assert.deepEqual(one('src/x.js', good), []);
  assert.deepEqual(one('src/x.js', "function a() {\n  const exe = systemExe('ssh.exe');\n  return spawn(exe, []);\n}\nfunction b() {\n  let exe = systemExe('ssh-keygen.exe', { platform });\n  return go(exe);\n}\nspawn(systemExe('powershell.exe'), []);\nspawn(process.execPath, []);\n"), []);
  // 1. a parameter is not an assignment: with a default, and beside a good const of the same name
  assert.equal(one('src/x.js', "function go(exe = systemExe('ssh.exe')) { spawn(exe, []); }").length, 1);
  assert.equal(one('src/x.js', "function go({ exe = systemExe('ssh.exe') } = {}) { spawn(exe, []); }").length, 1);
  for (const also of ['function go(exe) { spawn(exe, []); }', 'function go(exe, more) { spawn(exe, []); }', 'const go = (exe) => spawn(exe, []);', 'const go = exe => spawn(exe, []);', 'const o = { go(exe) { spawn(exe, []); } };']) assert.equal(one('src/x.js', `const exe = systemExe('ssh.exe');\n${also}`).length, 1, also);
  // 2. systemExe( followed by anything: the argument has to be one fixed program name, and the settings only the ones handed down
  for (const call of ['systemExe(settings.program)', "systemExe('ssh.exe' + more)", 'systemExe(name)', "systemExe('cmd.exe')", "systemExe('ssh.exe', { platform: 'linux' })", "systemExe('ssh.exe', { env: other })", "systemExe('ssh.exe').replace('ssh', 'other')"]) {
    assert.equal(one('src/x.js', `const exe = ${call};\nspawn(exe, []);`).length, 1, call);
    assert.equal(one('src/x.js', `spawn(${call}, []);`).length, 1, call);
  }
  // 3. a good call followed by || and a plain name, on one line or carried onto the next
  assert.equal(one('src/x.js', "const exe = systemExe('ssh.exe') || 'ssh.exe';\nspawn(exe, []);").length, 1);
  assert.equal(one('src/x.js', "const exe = systemExe('ssh.exe')\n  || 'ssh.exe';\nspawn(exe, []);").length, 1);
  assert.equal(one('src/x.js', "spawn(systemExe('ssh.exe') || 'ssh.exe', []);").length, 1);
  // 4. += and its kin after a good assignment
  for (const op of ['+=', '||=', '??=', '&&=']) assert.equal(one('src/x.js', `let exe = systemExe('ssh.exe');\nexe ${op} '.bak';\nspawn(exe, []);`).length, 1, op);
  // 5. a destructuring reassignment, and the other ways to set a name that are not a plain const or let
  for (const set of ["[exe] = ['cmd.exe'];", '({ exe } = other);', '({ program: exe } = other);', "var exe = 'cmd.exe';", 'for (exe of list) {}', 'const { exe } = other;']) assert.equal(one('src/x.js', `let exe = systemExe('ssh.exe');\n${set}\nspawn(exe, []);`).length, 1, set);
  // 6. the other side of the platform check has to be the same fixed name, not something from settings
  for (const other of ['settings.program', 'env.SSH_PROGRAM', "'cmd'", 'program', "'ssh' + more"]) assert.equal(one('src/x.js', good.replace("'ssh';", `${other};`)).length, 1, other);
  assert.equal(one('src/x.js', good.replace("platform === 'win32'", 'settings.useSystem')).length, 1);
  // the two named exceptions: one start call each, inside the reader this test knows, and callers that name systemExe
  const probe = "const runPowerShell = (file, args) => new Promise((resolve, reject) => {\n  execFile(file, args, {}, (e, out) => (e ? reject(e) : resolve(out)));\n});\n\nexport async function readInterfaces({ platform = process.platform, run = runPowerShell } = {}) {\n  if (platform !== 'win32') return null;\n  return run(systemExe('powershell.exe', { platform }), []);\n}\n";
  const keys = "export function savedFingerprints(file, { platform = process.platform, env = process.env, run = (f, args) => execFileSync(f, args, { encoding: 'utf8' }) } = {}) {\n  const exe = platform === 'win32' ? systemExe('ssh-keygen.exe', { platform, env }) : 'ssh-keygen';\n  return String(run(exe, ['-l', '-f', file]));\n}\n";
  // a note in a string elsewhere in the file that happens to use the word is not a mention of the reader
  const elsewhere = "function note() {\n  return 'To start again, run netmon start.';\n}\n";
  assert.deepEqual(one('src/net-probe.js', probe), []);
  assert.deepEqual(one('src/sources/router-ssh.js', keys + elsewhere), []);
  assert.equal(one('src/net-probe.js', probe + "function more() { execFile(file, []); }").length, 2);
  assert.equal(one('src/net-probe.js', probe + "async function s() { await run('powershell.exe', []); }").length, 1);
  assert.equal(one('src/sources/router-ssh.js', keys.replace("platform === 'win32' ? systemExe('ssh-keygen.exe', { platform, env }) : 'ssh-keygen'", "'ssh-keygen'")).length, 1);
  assert.equal(one('src/net-probe.js', probe.replace('(file, args) => new Promise((resolve, reject) => {\n', "(file, args) => new Promise((resolve, reject) => {\n  file = 'cmd.exe';\n")).length, 1);
  // 7. the handed-in reader under another name: kept in a second name, passed on, renamed where it is handed in, or called without its own brackets
  const inRead = (s) => probe.replace("  if (platform !== 'win32') return null;\n", `  ${s}\n`);
  const inKeys = (s) => keys.replace('  return String(', `  ${s}\n  return String(`);
  for (const alias of ["const again = runPowerShell;\nagain('cmd.exe', []);\n", "export { runPowerShell };\n", "export const other = (name) => runPowerShell(name, []);\n", "['cmd.exe'].forEach(runPowerShell);\n", "function more({ go = runPowerShell } = {}) {\n  return go('cmd.exe', []);\n}\n"]) assert.equal(one('src/net-probe.js', probe + alias).length, 1, alias);
  for (const alias of ["const go = run; go('cmd.exe', []);", "run.call(null, 'cmd.exe', []);", "run?.('cmd.exe', []);", "[run][0]('cmd.exe', []);", "other(run);", "run('cmd.exe', []);"]) {
    assert.equal(one('src/net-probe.js', inRead(alias)).length, 1, alias);
    assert.equal(one('src/sources/router-ssh.js', inKeys(alias)).length, 1, alias);
  }
  assert.equal(one('src/net-probe.js', probe.replace('run = runPowerShell }', 'run: go = runPowerShell }').replace('return run(', 'return go(')).length, 1);
  assert.equal(one('src/sources/router-ssh.js', keys.replace('run = (f, args)', 'run: go = (f, args)').replace('String(run(', 'String(go(')).length, 1);
  // Windows line ends: the same good lines are accepted and a bad one is still refused
  const crlf = (s) => s.replaceAll('\n', '\r\n');
  assert.deepEqual(one('src/x.js', crlf("const exe = platform === 'win32' ? systemExe('ssh.exe') : 'ssh';\nspawn(exe, []);\n")), []);
  assert.equal(one('src/x.js', crlf("const PS = 'powershell.exe';\nspawn(PS, []);\n")).length, 1);
  assert.deepEqual(one('src/net-probe.js', crlf(probe)), []);
  assert.deepEqual(one('src/sources/router-ssh.js', crlf(keys + elsewhere)), []);
  assert.equal(one('src/x.js', crlf("const exe = systemExe('ssh.exe')\n  || 'ssh.exe';\nspawn(exe, []);\n")).length, 1);
  assert.equal(one('src/net-probe.js', crlf(inRead("const go = run; go('cmd.exe', []);"))).length, 1);
  assert.equal(one('src/sources/router-ssh.js', crlf(inKeys("const go = run; go('cmd.exe', []);"))).length, 1);
  assert.deepEqual(badImports({ name: 'src/x.js', text: crlf("import { execFileSync, spawn } from 'node:child_process';\nimport { join } from 'node:path';\n") }), []);
  assert.equal(badImports({ name: 'src/x.js', text: crlf("import { spawn as go } from 'node:child_process';\nimport { join } from 'node:path';\n") }).length, 1);
  // other ways to bring the calls in
  const imp = (line) => badImports({ name: 'src/x.js', text: `${line}\n` }).length;
  assert.equal(imp("import { spawn, execFileSync } from 'node:child_process';"), 0);
  for (const bad of ["import * as cp from 'node:child_process';", "import cp from 'node:child_process';", "import { spawn as go } from 'node:child_process';", "import { exec } from 'node:child_process';", "import { execSync } from 'node:child_process';", "import { fork } from 'node:child_process';", "import { spawn, exec } from 'node:child_process';", "const cp = require('node:child_process');", "const cp = await import('node:child_process');", "import { spawn } from 'child_process';"]) assert.equal(imp(bad), 1, bad);
});

test('the program-name check refuses four more shapes: a start call handed in, a start call under a second name, a local platform or env, and a stray closing bracket', () => {
  const sys = "import { spawn, spawnSync, execFile, execFileSync } from 'node:child_process';\nimport { systemExe } from './win-paths.js';\n";
  const faults = (name, body) => startFaults([{ name, text: sys + body }]);
  // Each row is a label, the file name the made-up text is read under, and the text. Every row of a `bad` list has to be refused, and every row of a `good` list accepted.
  const accepted = (rows) => rows.filter(([, name, body]) => faults(name, body).length === 0).map(([label]) => label);
  const refused = (rows) => rows.flatMap(([label, name, body]) => { const f = faults(name, body); return f.length ? [`${label}: ${f.join(' | ')}`] : []; });
  const crlf = (s) => s.replaceAll('\n', '\r\n');
  const X = 'src/x.js'; const SECRETS = 'src/secrets.js'; const SSH = 'src/sources/router-ssh.js'; const PROBE = 'src/net-probe.js';
  // Made-up text in the shapes the app writes: the places a start call is handed in, and the two readers.
  const box = "export function askInBox(home, user, { platform = process.platform, env = process.env, run = spawn } = {}) {\n  const shown = String(user);\n  return run(systemExe('powershell.exe', { platform, env }), ['-NoProfile'], { env: { ...env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file } });\n}\n";
  const prompt = "export function promptAndStore(home, user, { platform = process.platform, env = process.env, run = spawnSync } = {}) {\n  if (platform !== 'win32') throw new Error('Made up.');\n  const shown = String(user);\n  const r = run(systemExe('powershell.exe', { platform, env }), ['-NoProfile'],\n    { encoding: 'utf8', env: { ...env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file } });\n  return r.status;\n}\n" + box;
  const ssh = "export class MadeUpSource {\n  constructor({ host, run = null, spawnProgram = spawn } = {}) {\n    this.opts = { host };\n    this.run = run || ((script, { bindAddress }) => runSsh({ ...this.opts, bindAddress }, script, { spawnProgram, onChild: (c) => { this.child = c; } }));\n  }\n}\n\nexport function runSsh(opts, script, { spawnProgram = spawn, platform = process.platform, env = process.env, onChild = null } = {}) {\n  return new Promise((resolve) => {\n    const exe = platform === 'win32' ? systemExe('ssh.exe', { platform, env }) : 'ssh';\n    const c = spawnProgram(exe, ['made-up'], { windowsHide: true });\n    if (onChild) onChild(c);\n    c.on('close', () => resolve(''));\n  });\n}\n";
  const probe = "const runPowerShell = (file, args) => new Promise((resolve, reject) => {\n  execFile(file, args, {}, (e, out) => (e ? reject(e) : resolve(out)));\n});\n\nexport async function readInterfaces({ platform = process.platform, run = runPowerShell } = {}) {\n  if (platform !== 'win32') return null;\n  return run(systemExe('powershell.exe', { platform }), []);\n}\n";
  const keys = "export function savedFingerprints(file, { platform = process.platform, env = process.env, run = (f, args) => execFileSync(f, args, { encoding: 'utf8' }) } = {}) {\n  if (!file) return null;\n  const exe = platform === 'win32' ? systemExe('ssh-keygen.exe', { platform, env }) : 'ssh-keygen';\n  return String(run(exe, ['-l', '-f', file]));\n}\n";

  // 1. The start call itself handed in under another name.
  const inPrompt = (s) => prompt.replace('  const shown = String(user);\n', `  const shown = String(user);\n  ${s}\n`);
  const bad1 = [
    ['1a a plain name given to the handed-in start call', SECRETS, prompt.replace("run(systemExe('powershell.exe', { platform, env }),", "run('powershell.exe',")],
    ['1a2 a plain name given to the one of the password box', SECRETS, prompt.replace(box, box.replace("systemExe('powershell.exe', { platform, env })", "'powershell.exe'"))],
    ['1b a name from somewhere else given to it', SECRETS, inPrompt('const exe = user.program;').replace("run(systemExe('powershell.exe', { platform, env }),", 'run(exe,')],
    ['1c a second call of it with a plain name', SECRETS, inPrompt("run('cmd.exe', []);")],
    ['1d the same, where the start call is spawn', SSH, ssh.replace('spawnProgram(exe,', "spawnProgram('ssh',")],
    ['1e a program from the settings given to it', SSH, ssh.replace('spawnProgram(exe,', 'spawnProgram(opts.program,')],
    ['1f a start call handed in at a place nobody named', X, "function more({ start = spawn } = {}) {\n  return start('cmd.exe', []);\n}\n"],
    ['1g the known text in a file that is not the known one', X, prompt],
    ['1h the known text a second time in the known file', SECRETS, `${prompt}export function again(home, { run = spawnSync } = {}) {\n  return run('cmd.exe', []);\n}\n`],
    ['1i the known text in a function with another name', SECRETS, prompt.replace('promptAndStore', 'somethingElse')],
    ['1j the handed-in start call kept in a second name', SECRETS, inPrompt("const go = run; go('cmd.exe', []);")],
    ['1k the handed-in start call passed on to something else', SSH, ssh.replace('runSsh({ ...this.opts, bindAddress }, script, { spawnProgram,', 'other({ ...this.opts, bindAddress }, script, { spawnProgram,')],
    ['1l the hand-in renamed where it is handed in', SECRETS, prompt.replace('run = spawnSync', 'run: go = spawnSync').replace('const r = run(', 'const r = go(')],
    ['1m the known text set inside a function, not handed in', SECRETS, prompt.replace(', run = spawnSync }', ' }').replace('  const shown', "  let run; run = spawnSync;\n  run('cmd.exe', []);\n  const shown")],
  ];
  const good1 = [['1 the one hand-in to promptAndStore', SECRETS, prompt], ['1 the two hand-ins of spawn, beside the reader', SSH, ssh + keys], ['1 the same with Windows line ends', SSH, crlf(ssh + keys)]];
  assert.deepEqual(refused(good1), [], 'the three places the app hands a start call in are accepted');

  // 2. A start call kept in a second name, or with something between its name and the bracket.
  const bad2 = [
    ['2a kept in a second name', X, "const go = spawn;\ngo('cmd.exe', []);\n"],
    ['2b a space before the bracket', X, "spawn ('cmd.exe', []);\n"],
    ['2c a line break before the bracket', X, "spawn\n('cmd.exe', []);\n"],
    ['2d a comment before the bracket', X, "spawn/* made up */('cmd.exe', []);\n"],
    ['2e taken out of a list', X, "[spawn][0]('cmd.exe', []);\n"],
    ['2f called with .call', X, "spawn.call(null, 'cmd.exe', []);\n"],
    ['2g called with ?.', X, "spawnSync?.('cmd.exe', []);\n"],
    ['2h a default in a destructuring', X, "const { go = execFile } = {};\ngo('cmd.exe', []);\n"],
    ['2i passed on to something else', X, 'other(execFileSync);\n'],
    ['2j set later', X, "let go;\ngo = execFileSync;\ngo('cmd.exe', []);\n"],
    ['2k written after three dots', X, "const all = [...spawn('cmd.exe', [])];\n"],
    ['2l sent out of the file', X, 'export { spawn };\n'],
  ];
  const good2 = [
    ['2 a direct call with a good name', X, "spawn(systemExe('ssh.exe'), []);\nexecFileSync(process.execPath, []);\n"],
    ['2 the words in a comment and in quoted text', X, "// spawn is not written here, and neither is const go = spawn\nconst note = 'spawn (made up)';\nconst more = `execFile ${1 + 1} spawnSync`;\nspawn(systemExe('ssh.exe'), []);\n"],
  ];
  assert.deepEqual(refused(good2), [], 'a start call written by its own name is accepted');

  // 3. A platform or env that is not the function's own default.
  const own = (first, body) => `function go(${first}) {\n${body}  return spawn(systemExe('ssh.exe', { platform, env }), []);\n}\n`;
  const defaults = '{ platform = process.platform, env = process.env } = {}';
  const bad3 = [
    ['3a a const platform in the function', X, "function go() {\n  const platform = 'linux';\n  return spawn(systemExe('ssh.exe', { platform }), []);\n}\n"],
    ['3b a const env in the function', X, own('{ platform = process.platform } = {}', "  const env = { SystemRoot: 'D:\\\\made-up' };\n")],
    ['3c a let and a var', X, own('', "  let platform = 'linux';\n  var env = {};\n")],
    ['3d a const platform in front of the platform check', X, "function go() {\n  const platform = 'linux';\n  const exe = platform === 'win32' ? systemExe('ssh.exe', { platform }) : 'ssh';\n  return spawn(exe, []);\n}\n"],
    ['3e both taken out of something else', X, own('settings', '  const { platform, env } = settings;\n')],
    ['3f taken out of something else, with the right default written beside it', X, own('settings', '  const { platform = process.platform, env = process.env } = settings;\n')],
    ['3g a const at the top of the file', X, `const platform = 'linux';\nconst env = {};\n${own('', '')}`],
    ['3h set again after the default', X, own(defaults, "  platform = 'linux';\n")],
    ['3i one entry of env changed', X, own(defaults, "  env.SystemRoot = 'D:\\\\made-up';\n")],
    ['3j set again by destructuring', X, own(defaults, '  ({ env } = other);\n')],
    ['3k plain parameters, no default', X, own('platform, env', '')],
    ['3l a parameter of a function inside', X, `function go({ env = process.env } = {}) {\n  const start = (platform) => spawn(systemExe('ssh.exe', { platform, env }), []);\n  return start('linux');\n}\n`],
    ['3m a loop name', X, own('{ platform = process.platform } = {}', '').replace('  return spawn', '  for (const env of list) spawn')],
    ['3n a local env given to the start call itself', X, "function go() {\n  const env = { PATH: 'made-up' };\n  return spawn(systemExe('ssh.exe'), [], { env });\n}\n"],
    ['3o brought in from another file', X, `import { platform, env } from './made-up.js';\n${own('', '')}`],
    ['3p the default written for something that is not a function', X, `for (const { platform = process.platform, env = process.env } of list) {\n  spawn(systemExe('ssh.exe', { platform, env }), []);\n}\n`],
    ['3q the default written in a function made on the spot, which is handed made-up settings', X, `list.forEach(({ platform = process.platform, env = process.env }) => spawn(systemExe('ssh.exe', { platform, env }), []));\n`],
    ['3r a made-up platform handed to a function under that name', X, `${own(defaults, '')}go({ platform: 'linux' });\n`],
  ];
  const good3 = [
    ['3 both as the function\'s own defaults', X, own(defaults, '')],
    ['3 the platform check, as the app writes it', X, `function go(${defaults}) {\n  if (platform !== 'win32') return null;\n  const exe = platform === 'win32' ? systemExe('ssh.exe', { platform, env }) : 'ssh';\n  return spawn(exe, []);\n}\n`],
    ['3 the words in a comment and in quoted text, and one entry of env read', X, own(defaults, "  // const platform = 'linux' is not written here, and env is only read\n  const note = 'platform and env';\n  if (env.MADE_UP) return note;\n")],
    ['3 a plain parameter with the default', X, "function dir(env = process.env) {\n  return env.MADE_UP ? 1 : 2;\n}\nspawn(systemExe('ssh.exe'), []);\n"],
  ];
  assert.deepEqual(refused(good3), [], 'platform and env as the function\'s own defaults are accepted');

  // 4. A closing bracket at the start of a line inside a function that takes a reader, and the reader kept in a second name after it.
  const stray = (text, at, s) => text.replace(at, `${s}${at}`);
  const P_AT = "  return run(systemExe('powershell.exe'"; const K_AT = '  const exe = platform';
  const bad4 = [
    ['4a a block closed at the start of a line, then a second name', PROBE, stray(probe, P_AT, "  if (platform !== 'win32') {\n    return null;\n}\n  const go = run; go('cmd.exe', []);\n")],
    ['4b the same in the other reader', SSH, ssh + stray(keys, K_AT, "  if (!file) {\n    return null;\n}\n  const go = run; go('cmd.exe', []);\n")],
    ['4c the bracket inside quoted text', PROBE, stray(probe, P_AT, "  const note = `\n}`;\n  const go = run; go('cmd.exe', []);\n")],
    ['4d the bracket inside a comment', SSH, ssh + stray(keys, K_AT, "  /* made up\n}\n  */\n  const go = run; go('cmd.exe', []);\n")],
    ['4e the reader passed on after the bracket', PROBE, stray(probe, P_AT, "  if (platform !== 'win32') {\n    return null;\n}\n  other(run);\n")],
    ['4f the same in a function that takes a start call', SECRETS, stray(prompt, '  const r = run(', "  if (!home) {\n    return null;\n}\n  const go = run; go('cmd.exe', []);\n")],
  ];
  const good4 = [
    ['4 a block closed where it should be', PROBE, stray(probe, P_AT, "  if (platform !== 'win32') {\n    return null;\n  }\n")],
    ['4 a closing bracket in quoted text in the middle of a line', SSH, ssh + stray(keys, K_AT, "  const note = 'made up }';\n  const more = `${note} }`;\n")],
    ['4 the two readers as the app writes them', PROBE, probe], ['4 with Windows line ends', PROBE, crlf(probe)],
  ];
  assert.deepEqual(refused(good4), [], 'a function that takes a reader and ends where it looks like it ends is accepted');

  // A file that starts a program and whose text can be read in two ways is refused whole, since a shape could hide in it.
  const unsure = [
    ['5a brackets that do not pair up', X, "spawn(systemExe('ssh.exe'), []);\n}\n"],
    ['5b quoted text that does not end', X, "spawn(systemExe('ssh.exe'), []);\nconst note = `made up\n"],
    ['5c a slash after a closing bracket: a division or the start of a pattern', X, "function a() {}\n/x/.test('made up');\nspawn(systemExe('ssh.exe'), []);\n"],
  ];

  assert.deepEqual(accepted([...bad1, ...bad2, ...bad3, ...bad4, ...unsure]), [], 'every one of these shapes is refused');
});

test('the printed add commands end with where to look if the messages still do not arrive, and the undo does not', () => {
  const SENTENCE = "If the router's messages still do not arrive after this, run netmon firewall-rule list and look for a Block line.";
  const config = merge(DEFAULTS, { router: { sendsFrom: '203.0.113.9' } });
  for (const which of ['syslog', 'push']) {
    const add = firewallAdvice(which, { config, listen: () => TO, own: () => [] });
    assert.equal(add.at(-1), SENTENCE); assert.match(add.at(-2), ADD_LINE);
    assert.ok(!firewallAdvice(which, { config, remove: true }).includes(SENTENCE));
  }
});

test('the router\'s saved-identity path may not hold an apostrophe', () => {
  for (const bad of ["C:\\Users\\O'Made\\k", "/data/it's/k", "'", "/data/k'"]) assert.throws(() => sshArgs({ bindAddress: '192.168.50.20', host: '192.168.50.1', knownHosts: bad }), /apostrophe/, bad);
});


// ---- the router page, run through the page's own script with a bare-bones stand-in for the browser ----
// No real browser is used here, so layout, colours and real clicks are not checked by these tests.
const PAGE = join(ROOT, 'web', 'index.html');
const ROW_NAMES = ['Saved log', 'Router sign-in', 'Live log', 'Router sends its numbers', 'SSH'];
const PAUSE_WORDS = 'Free the router sign-in for 15 minutes';
const WAY_IDS = ['log', 'web', 'syslog', 'push', 'ssh'];
const sampleSnapshot = () => JSON.parse(JSON.stringify(createDemo({ start: Date.now() }).snapshot(Date.now())));
const withWays = (ways, mutate) => { const s = sampleSnapshot(); if (ways === undefined) delete s.router.ways; else s.router.ways = ways; if (mutate) mutate(s); return s; };
const way = (id, state, note = 'Made-up note', lastAt = Date.now() - 120e3) => ({ id, state, note, lastAt });
const live = (snap, session = { here: true, signedIn: true, passcodeSet: false }, extra = {}) => ({ 'api/snapshot': snap, 'api/session': session, ...extra });
const BAD_WORDS = /undefined|NaN|\[object|null/;

test('the router page lists the five ways in plain words, with a state word and an icon, and the note and time of each', async () => {
  const snap = withWays([way('log', 'ok', 'Reading a saved file', Date.now() - 300e3), way('web', 'needs-owner', 'Needs the sign-in saved'), way('syslog', 'waiting', 'Listening'), way('push', 'error', 'Stopped by an error'), way('ssh', 'off', 'Not switched on', null)]);
  const page = await loadPage(PAGE, { answers: live(snap) });
  const html = page.html();
  ROW_NAMES.forEach((n) => assert.ok(html.includes('>' + n + '<'), n));
  assert.ok(html.indexOf('>Saved log<') < html.indexOf('>Router sign-in<') && html.indexOf('>Router sign-in<') < html.indexOf('>Live log<') && html.indexOf('>Live log<') < html.indexOf('>Router sends its numbers<') && html.indexOf('>Router sends its numbers<') < html.indexOf('>SSH<'));
  for (const w of ['Working', 'Needs you', 'Waiting', 'Problem', 'Off']) assert.ok(html.includes('>' + w + '<'), w);
  assert.ok(html.includes('Ways the monitor reads the router'));
  assert.match(html, /Reading a saved file/); assert.match(html, /5 min ago/);
  assert.equal((html.match(/data-way="/g) || []).length, 5);
  assert.equal((html.match(/class="sev"><svg/g) || []).length >= 5, true, 'every state has an icon');
  assert.doesNotMatch(html, BAD_WORDS);
});

test('a way\'s note, name and state from the server are escaped, and an odd state or time reads as plain words', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const snap = withWays([way('log', 'ok', evil), way('web', '<b>bogus</b>', evil, 'soon'), way('syslog', 'ok', '"><script>alert(1)</script>', { a: 1 }), way('push', 'waiting', 'x', -5), way('ssh', 'off', 'x', 1e300)]);
  const page = await loadPage(PAGE, { answers: live(snap) });
  const html = page.html();
  assert.doesNotMatch(html, /<img src=x/); assert.doesNotMatch(html, /<script>alert/); assert.doesNotMatch(html, /<b>bogus/);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('>Unknown<'), 'a state that is not one of the five says Unknown');
  assert.doesNotMatch(html, BAD_WORDS);
  assert.ok(html.includes('Not heard from yet'));
});

test('a missing, empty, wrong or too long list of ways does not break the router page', async () => {
  const long = Array.from({ length: 2000 }, (_, i) => way(WAY_IDS[i % 7] || '<img src=x onerror=alert(1)>', 'ok', 'n' + i));
  const cases = [undefined, null, [], 'text', 7, {}, [null, 3, 'x', {}], long, [way('log', 'ok'), way('log', 'error'), way('web', 'ok')]];
  for (const ways of cases) {
    const page = await loadPage(PAGE, { answers: live(withWays(ways)) });
    const html = page.html();
    assert.ok(html.includes('About the router'), 'the page still draws: ' + JSON.stringify(ways)?.slice(0, 40));
    assert.doesNotMatch(html, BAD_WORDS); assert.doesNotMatch(html, /<img src=x/);
    assert.ok((html.match(/data-way="/g) || []).length <= 5, 'never more than five rows');
  }
  const empty = await loadPage(PAGE, { answers: live(withWays([])) });
  assert.match(empty.html(), /Ways the monitor reads the router/);
});

test('an event is called unverified only when unverified is exactly true, and the hover text says why', async () => {
  const at = Date.now() - 60e3;
  const mk = (u) => ({ id: 'e-' + String(u), ts: at, source: 'syslog', kind: 'wifi-join', severity: 'info', title: 'Made-up event', detail: '', device: null, count: 1, ...(u === undefined ? {} : { unverified: u }) });
  for (const u of [false, 'true', 1, 'yes', {}, [], null, undefined, '<b>x</b>']) {
    const snap = withWays(undefined, (s) => { s.events = [mk(u)]; });
    const html = (await loadPage(PAGE, { answers: live(snap), hash: '#activity' })).html();
    assert.ok(html.includes('Made-up event'), 'the event shows');
    assert.doesNotMatch(html, />unverified</, JSON.stringify(u)); assert.doesNotMatch(html, /<b>x<\/b>/);
  }
  const html = (await loadPage(PAGE, { answers: live(withWays(undefined, (s) => { s.events = [mk(true)]; })), hash: '#activity' })).html();
  assert.equal((html.match(/>unverified</g) || []).length, 1);
  assert.ok(html.includes("title=\"From the router's live log, which has no way to prove who sent a line.\""));
});

test('the pause button shows only on this computer, with the router sign-in working or waiting, and reads Resume now while paused', async () => {
  const states = { ok: true, waiting: true, off: false, 'needs-owner': false, error: false, odd: false };
  for (const [state, shown] of Object.entries(states)) {
    for (const session of [{ here: true, signedIn: true }, { here: false, signedIn: true }, { here: 'true', signedIn: true }, null]) {
      const snap = withWays(WAY_IDS.map((id) => way(id, id === 'web' ? state : 'off')));
      const html = (await loadPage(PAGE, { answers: live(snap, session ?? { status: 401, body: {} }) })).html();
      assert.equal(html.includes(PAUSE_WORDS), shown && session !== null && session.here === true, state + ' ' + JSON.stringify(session));
    }
  }
  const snap = withWays(WAY_IDS.map((id) => way(id, id === 'web' ? 'ok' : 'off')));
  const pauses = []; const until = Date.now() + 15 * 60e3;
  // The page reads the pause end time from the snapshot, so this stand-in server puts it there once a pause was asked for.
  const paused = () => { const s = JSON.parse(JSON.stringify(snap)); if (pauses.at(-1)?.minutes) s.router.ways.find((x) => x.id === 'web').pausedUntil = until; return s; };
  const page = await loadPage(PAGE, { answers: live(paused, undefined, { 'api/router/pause': (b) => { pauses.push(b); return { status: 200, body: { ok: true, until: b.minutes ? until : null } }; } }) });
  assert.ok(page.html().includes(PAUSE_WORDS));
  await page.click({ pause: 'start' });
  assert.deepEqual(pauses, [{ minutes: 15 }]);
  await page.advance(2000); // the button follows the next snapshot, which the page does not draw until its entrance is over
  assert.ok(page.html().includes('>Resume now<') || page.html().includes('Resume now')); assert.ok(!page.html().includes(PAUSE_WORDS));
  await page.click({ pause: 'resume' });
  assert.deepEqual(pauses, [{ minutes: 15 }, { minutes: 0 }]);
  await page.advance(2000);
  assert.ok(page.html().includes(PAUSE_WORDS));
  assert.equal(page.calls.filter((c) => c.url === 'api/router/pause').every((c) => c.method === 'POST'), true);
});

test('if the pause request fails, the page says so in plain words and the button comes back', async () => {
  const snap = withWays(WAY_IDS.map((id) => way(id, id === 'web' ? 'waiting' : 'off')));
  for (const answer of [{ status: 409, body: { error: 'nothing to pause' } }, { status: 403, body: {} }, () => { throw new Error('offline'); }]) {
    const page = await loadPage(PAGE, { answers: live(snap, undefined, { 'api/router/pause': answer }) });
    await page.click({ pause: 'start' });
    const html = page.html();
    assert.ok(html.includes(PAUSE_WORDS), 'the button is back');
    assert.match(html, /role="alert"[^>]*>[^]*That did not work/);
    assert.doesNotMatch(html, BAD_WORDS); assert.doesNotMatch(html, />Resume now</);
    assert.ok(!/disabled/.test(html.slice(html.indexOf('data-pause'), html.indexOf('data-pause') + 80)));
  }
});

