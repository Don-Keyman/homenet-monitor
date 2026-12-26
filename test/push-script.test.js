// The script the router runs to send its numbers: no key inside it, sealed the way the listener opens, at a slow pace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { pushScript, pushScriptDigest, pushScriptFor } from '../src/push-script.js';
import { openPush } from '../src/push-crypto.js';
import { createIngestServer } from '../src/ingest-server.js';
import { BUNDLE_SCRIPT } from '../src/sources/router-bundle.js';
import { DEFAULTS, merge } from '../src/config.js';
import { tlsSkip } from './helpers/fake-router.js';

const KEY = 'made-up-key-0123456789abcdefghijklmnop';
const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const NETS = () => [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0' }];
function shSkip() {
  if (process.platform === 'win32') return 'needs a Unix shell';
  return spawnSync('sh', ['-c', 'exit 0']).status === 0 ? false : 'needs sh';
}
/** One shell function from the script, by name, as it is written there. */
const fn = (text, name) => { const m = new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'm').exec(text); assert.ok(m, `found ${name}()`); return m[0]; };

test('the script holds no key, and what its shell lines seal, Node can open', { skip: shSkip() || tlsSkip() }, () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  assert.equal(/made-up-key|KEY='/.test(text), false); assert.match(pushScriptDigest(text), /^[0-9a-f]{64}$/);
  assert.equal(spawnSync('sh', ['-n'], { input: text }).status, 0, 'the script is valid shell');
  const dir = mkdtempSync(join(tmpdir(), 'netmon-seal-'));
  try {
    const plainFile = join(dir, 'in'); writeFileSync(plainFile, 'made-up body\n');
    const run = `${fn(text, 'derive')}\n${fn(text, 'seal')}\nKEY="$1"; derive || exit 3; ENC="$2.enc"; TS=1765400000; seal "$2" || exit 4; printf '%s\\n%s\\n' "$IV" "$SIG"`;
    const r = spawnSync('sh', ['-c', run, 'sh', KEY, plainFile], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const [iv, sig] = r.stdout.trim().split('\n');
    const sealedByShell = { ts: 1765400000, iv, sig, body: readFileSync(`${plainFile}.enc`) };
    assert.equal(sealedByShell.body.includes('made-up body'), false);
    assert.equal(openPush(KEY, sealedByShell), 'made-up body\n');
    assert.equal(openPush(`${KEY}x`, sealedByShell), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const curlSkip = () => (spawnSync('curl', ['--version']).status === 0 ? false : 'needs curl');
// A stand-in for what the script reads on the router, so the test never reads this computer's own tables (finding 11).
const MADE_UP_COLLECT = "echo '##time'; date +%s; echo '##arp'; echo '##end'";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A listener on 127.0.0.1 that takes the script's posts, and the script written with a made-up collect() and its own pid file. */
async function scriptRig() {
  const got = [];
  const server = createIngestServer({ ingestRouter: (t) => { got.push(t); return { ok: true, clients: 0 }; } },
    { getKey: () => KEY, from: '127.0.0.1', bind: '127.0.0.1', port: 0, state: { read: () => 0, write: () => {} }, houseAddress: () => true, senderAddress: (a) => a === '127.0.0.1' });
  const port = await server.listen();
  const dir = mkdtempSync(join(tmpdir(), 'netmon-run-')); const script = join(dir, 'netmon-push.sh'); const pidFile = join(dir, 'netmon-push.pid');
  writeFileSync(script, pushScript({ pcUrl: `http://127.0.0.1:${port}` }, { collect: MADE_UP_COLLECT, pidFile }));
  const children = [];
  // shell: which shell runs it; key: false leaves the copy waiting at the prompt until c.giveKey() is called.
  const start = ({ shell = 'sh', key = true } = {}) => {
    const c = spawn(shell, [script], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.output = () => out;
    c.giveKey = () => c.stdin.end(`${KEY}\n`); if (key) c.giveKey(); children.push(c); return c;
  };
  const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };
  const done = async () => {
    for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* already gone */ } }
    await server.close(); rmSync(dir, { recursive: true, force: true });
  };
  return { got, pidFile, start, groupAlive, done };
}
const exited = (child, ms) => new Promise((ok) => {
  if (child.exitCode !== null || child.signalCode !== null) { ok(true); return; }
  const t = setTimeout(() => ok(false), ms); child.once('exit', () => { clearTimeout(t); ok(true); });
});

test('the whole script, run here, sends a sealed post that the listener takes, and stops at once by its own process number', { skip: shSkip() || tlsSkip() || curlSkip() }, async () => {
  const r = await scriptRig();
  try {
    const child = r.start();
    for (let i = 0; i < 100 && !r.got.length; i++) await sleep(100);
    assert.equal(r.got.length, 1);
    assert.ok(r.got[0] === `##time\n${r.got[0].split('\n')[1]}\n##arp\n##end\n`, 'the post is the made-up collect output');
    assert.ok(/^\d+$/.test(r.got[0].split('\n')[1]), 'with a time in it');
    assert.ok(readFileSync(r.pidFile, 'utf8').trim() === String(child.pid), 'the pid file holds the script\'s number');
    process.kill(child.pid, 'SIGTERM'); // the process number alone, as the script's header says
    assert.equal(await exited(child, 2000), true, 'gone within two seconds');
    // The script stops its sleep and exits without waiting for it, so the stopped sleep can still be listed for a moment
    // until the system clears it away. On a busy machine that took longer than a fixed 100 ms.
    for (let i = 0; i < 40 && r.groupAlive(child.pid); i++) await sleep(50);
    assert.equal(r.groupAlive(child.pid), false, 'no sleep left behind');
    assert.equal(existsSync(r.pidFile), false); // its working files go with it
  } finally { await r.done(); }
});

test('a second copy of the script refuses to start while the first runs, and leaves the first one\'s pid file alone', { skip: shSkip() || tlsSkip() || curlSkip() }, async () => {
  const r = await scriptRig();
  try {
    const first = r.start();
    for (let i = 0; i < 100 && !r.got.length; i++) await sleep(100);
    assert.equal(r.got.length, 1);
    const second = r.start();
    assert.equal(await exited(second, 3000), true, 'the second copy stops');
    assert.equal(second.exitCode, 1);
    assert.ok(second.output().includes(`A process with the number in ${r.pidFile} is running. If ps shows it is this script, stop it first with: kill ${first.pid}. If it is something else, that file is left over: remove it and start again.`), 'with a plain sentence that names the number and says what to do if it is not the script');
    assert.ok(second.output().includes('Push key') === false, 'before asking for the key');
    assert.ok(readFileSync(r.pidFile, 'utf8').trim() === String(first.pid), 'the first copy\'s pid file stays');
    // A pid file that names another copy by the time this one stops is left for that copy.
    writeFileSync(r.pidFile, `${process.pid}\n`);
    process.kill(first.pid, 'SIGTERM');
    assert.equal(await exited(first, 2000), true);
    assert.ok(readFileSync(r.pidFile, 'utf8').trim() === String(process.pid), 'another copy\'s pid file is not removed');
  } finally { await r.done(); }
});

const bashSkip = () => (spawnSync('bash', ['-c', 'exit 0']).status === 0 ? false : 'needs bash');
for (const shell of ['sh', 'bash']) {
  test(`two copies started before either has its key: the one that gets its key second refuses (${shell})`, { skip: shSkip() || tlsSkip() || curlSkip() || (shell === 'bash' && bashSkip()) }, async () => {
    const r = await scriptRig();
    try {
      const first = r.start({ shell, key: false }); const second = r.start({ shell, key: false });
      for (let i = 0; i < 50 && !(first.output().includes('Push key') && second.output().includes('Push key')); i++) await sleep(100);
      assert.ok(first.output().includes('Push key') && second.output().includes('Push key'), 'both wait at the prompt');
      first.giveKey();
      const firstWrote = () => { try { return readFileSync(r.pidFile, 'utf8').trim() === String(first.pid); } catch { return false; } };
      for (let i = 0; i < 50 && !firstWrote(); i++) await sleep(100);
      assert.ok(firstWrote(), 'the first copy wrote its pid file');
      second.giveKey();
      assert.equal(await exited(second, 3000), true, 'the second copy stops');
      assert.equal(second.exitCode, 1);
      assert.ok(second.output().includes(`A process with the number in ${r.pidFile} is running.`), 'with the plain sentence');
      assert.ok(firstWrote(), 'the first copy\'s pid file stays');
      assert.equal(first.exitCode, null, 'the first copy keeps running');
    } finally { await r.done(); }
  });
}

test('the test-only pid file path is written quoted, and one that could break the quoting is refused', () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' }, { pidFile: '/tmp/a folder/netmon-push.pid' });
  assert.ok(text.includes("PIDFILE='/tmp/a folder/netmon-push.pid'\n"));
  assert.ok(pushScript({ pcUrl: 'http://192.168.1.20:8788' }).includes("PIDFILE='/tmp/netmon-push.pid'\n"));
  for (const pidFile of ["/tmp/it's.pid", '/tmp/a\\b.pid', '/tmp/a\nreboot', '/tmp/a\rb.pid']) {
    assert.throws(() => pushScript({ pcUrl: 'http://192.168.1.20:8788' }, { pidFile }), /^Error: The pid file path looks wrong\.$/);
  }
});

test('Ctrl+C at the hidden prompt gives the terminal its echo back', { skip: shSkip() || tlsSkip() }, async () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' }, { collect: MADE_UP_COLLECT, pidFile: '/nonexistent/netmon-push.pid' });
  const dir = mkdtempSync(join(tmpdir(), 'netmon-prompt-'));
  try {
    const script = join(dir, 'netmon-push.sh'); writeFileSync(script, text);
    const log = join(dir, 'stty.log');
    writeFileSync(join(dir, 'stty'), `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 }); // a stand-in stty that only records
    const child = spawn('/bin/sh', [script], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: `${dir}:${process.env.PATH}` } });
    let out = ''; child.stdout.on('data', (d) => { out += d; });
    for (let i = 0; i < 50 && !out.includes('Push key'); i++) await sleep(100);
    for (let i = 0; i < 20 && !existsSync(log); i++) await sleep(50);
    child.kill('SIGINT');
    const ok = await exited(child, 2000); if (!ok) child.kill('SIGKILL');
    assert.equal(ok, true, 'the script stops');
    assert.equal(child.exitCode, 1);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['-echo', 'echo']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the script stops with a plain sentence when the router has no curl', { skip: shSkip() || tlsSkip() }, () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  const dir = mkdtempSync(join(tmpdir(), 'netmon-nocurl-'));
  try {
    const script = join(dir, 'netmon-push.sh'); writeFileSync(script, text);
    const where = spawnSync('sh', ['-c', 'command -v openssl'], { encoding: 'utf8' }).stdout.trim();
    symlinkSync(where, join(dir, 'openssl')); // a PATH with openssl and nothing else
    const r = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: dir }, input: `${KEY}\n`, timeout: 5000 });
    assert.equal(r.status, 1);
    assert.ok((r.stdout + r.stderr).includes('This router has no curl, so it cannot send its numbers. Stopping.'));
    assert.ok(r.stdout.includes('Push key') === false, 'before asking for the key');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the loop waits the back-off it worked out, in a way a stop can cut short', () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  const loop = text.slice(text.indexOf('while true; do'));
  assert.match(loop, /next_wait "\$CODE"\n\s+sleep "\$WAIT" & SLEEPER=\$!\n\s+wait "\$SLEEPER"/);
  assert.equal(/sleep "?\$EVERY/.test(loop), false);
});

test('netmon push-script prints the script, and on standard error its check and where the key comes from', { skip: process.platform === 'win32' ? 'the stand-in adapter list is for Unix' : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-cli-'));
  try {
    // A stand-in list of this computer's adapters, so the command finds the made-up listen address; nothing else changes.
    const preload = join(dir, 'adapters.mjs');
    writeFileSync(preload, "import { createRequire, syncBuiltinESMExports } from 'node:module';\n"
      + "const os = createRequire(import.meta.url)('node:os');\n"
      + "os.networkInterfaces = () => ({ eth9: [{ family: 'IPv4', address: '192.168.1.20', netmask: '255.255.255.0', internal: false, mac: '02:00:00:00:00:01', cidr: '192.168.1.20/24' }] });\n"
      + 'syncBuiltinESMExports();\n');
    const bin = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
    const run = (router) => {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ gateway: { host: null }, router }));
      return spawnSync(process.execPath, ['--import', preload, bin, 'push-script'], { encoding: 'utf8', env: { ...process.env, NETMON_HOME: dir, NETMON_ROUTER_PUSH_KEY: KEY }, timeout: 10000 });
    };
    const router = { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20', push: { port: 8788 } };
    const ok = run(router);
    const want = pushScriptFor(cfg({ gateway: { host: null }, router }), { networks: NETS });
    assert.equal(ok.status, 0);
    assert.ok(ok.stdout === want.text, 'the script, and only the script, on standard output');
    assert.ok(ok.stderr.includes(`Check: ${want.digest}\n`), 'the check line');
    assert.ok(ok.stderr.includes('On the router, "openssl dgst -sha256" of the pasted file should show the same.'));
    assert.match(ok.stderr, /The script asks for the key when it starts on the router: the one node \S*netmon\.js push-key showed you\./);
    const none = run({ ...router, listenOn: null });
    assert.equal(none.status, 1); assert.equal(none.stdout, '');
    assert.ok(/router\.listenOn/.test(none.stderr) && none.stderr.trim().split('\n').length === 1, 'one sentence, no script');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the script asks for the key at a hidden prompt, checks openssl first, and says how to stop it', () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  assert.match(text, /^#!\/bin\/sh/); assert.ok(text.includes(BUNDLE_SCRIPT));
  assert.ok(text.includes("URL='http://192.168.1.20:8788/api/ingest/router'"));
  assert.match(text, /stty -echo[^;\n]*; read -r KEY; stty echo/);
  assert.match(text, /\$\{#KEY\}" -lt 32/);
  assert.ok(text.includes('kill "$(cat /tmp/netmon-push.pid)"'));
  assert.ok(text.includes('/tmp/netmon-push.pid'));
  assert.ok(text.includes('openssl dgst -sha256 -hmac'));
  assert.match(text, /openssl enc -aes-256-ctr/); assert.match(text, /openssl rand/);
  assert.match(text, /curl [^\n]*--data-binary/); assert.match(text, /umask 077/);
  assert.doesNotMatch(text, /X-Netmon-Token|PUT-THE-PUSH-KEY-HERE/);
  // Each check comes before the key is asked for.
  assert.ok(text.indexOf('command -v openssl') < text.indexOf('read -r KEY'));
  assert.ok(text.indexOf('openssl enc -aes-256-ctr -K 0000') < text.indexOf('read -r KEY'));
  assert.throws(() => pushScript({ pcUrl: "http://x'; reboot; '" }), /address/);
  assert.throws(() => pushScript({ pcUrl: 'http://192.168.1.20:8788', token: KEY }), /key/);
});

test('the script stops with a plain sentence when openssl cannot do the work, and refuses a short key', { skip: shSkip() }, () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  const dir = mkdtempSync(join(tmpdir(), 'netmon-nossl-'));
  try {
    const script = join(dir, 'netmon-push.sh'); writeFileSync(script, text);
    // A PATH holding a stand-in openssl that fails everything: the script stops before it asks for anything.
    writeFileSync(join(dir, 'openssl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const r = spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin` }, input: `${KEY}\n`, timeout: 10000 });
    assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /openssl on this router cannot encrypt and sign/); assert.doesNotMatch(r.stdout, /Push key/);
    if (!tlsSkip()) {
      const short = spawnSync('/bin/sh', [script], { encoding: 'utf8', input: 'made-up-short\n', timeout: 10000 });
      assert.equal(short.status, 1); assert.match(short.stdout + short.stderr, /at least 32 characters/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the script posts once a minute at most, and waits twice as long after a failed post, up to fifteen minutes', { skip: shSkip() }, () => {
  const every = (o) => /^EVERY=(\d+)$/m.exec(pushScript({ pcUrl: 'http://192.168.1.20:8788', ...o }))[1];
  assert.equal(every({}), '60'); assert.equal(every({ intervalSec: 15 }), '60'); assert.equal(every({ intervalSec: 5 }), '60');
  assert.equal(every({ intervalSec: 120 }), '120'); assert.equal(every({ intervalSec: 99999 }), '3600');
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  assert.ok(text.includes('-o /dev/null -w')); assert.match(text, /curl -s -m \d+ /);
  const waits = (every2, results) => {
    const r = spawnSync('sh', ['-c', `${fn(text, 'next_wait')}\nEVERY=${every2}; WAIT=$EVERY; for x in ${results}; do next_wait "$x"; printf '%s ' "$WAIT"; done`], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  assert.equal(waits(60, '200 000 403 000 000 000 000 200 200'), '60 120 240 480 900 900 900 60 60');
  assert.equal(waits(3600, '000 000 200'), '3600 3600 3600'); // a slow pace never gets faster after a failure
  assert.equal(waits(600, '000 000'), '900 900');
});

test('push-script with no dialled address and an outside sender names the listen address, never this computer\'s loopback', () => {
  const c = cfg({ gateway: { host: null }, router: { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20' } });
  const { text, digest } = pushScriptFor(c, { networks: NETS });
  assert.ok(text.includes('http://192.168.1.20:8788')); assert.equal(text.includes('127.0.0.1'), false); assert.equal(text.includes('203.0.113'), false);
  assert.equal(digest, pushScriptDigest(text)); assert.equal(digest, createHash('sha256').update(text).digest('hex'));
  const none = cfg({ gateway: { host: null }, router: { host: null, sendsFrom: '203.0.113.9', listenOn: null } });
  let out = 'not called';
  assert.throws(() => { out = pushScriptFor(none, { networks: NETS }); }, /router\.listenOn/);
  assert.equal(out, 'not called');
});

test("the script's address ends in the feed's own port, never the page's", () => {
  const c = cfg({ port: 8787, gateway: { host: null }, router: { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20', push: { port: 8788 } } });
  const { text } = pushScriptFor(c, { networks: NETS });
  assert.ok(text.includes(':8788/')); assert.equal(text.includes(':8787'), false);
  assert.ok(pushScriptFor({ ...c, router: { ...c.router, push: { port: 9911 } } }, { networks: NETS }).text.includes("'http://192.168.1.20:9911/api/ingest/router'"));
});

test('the push-script command prints no address of the page and no key placeholder', () => {
  const bin = readFileSync(new URL('../bin/netmon.js', import.meta.url), 'utf8');
  assert.equal(bin.includes('http://${ip}:${cfg.port}'), false);
  assert.equal(/KEY_PLACEHOLDER|PUT-THE-PUSH-KEY-HERE/.test(bin), false);
  assert.match(bin, /pushScriptFor\(/);
});

test('the prompt says typing is hidden only after hiding it worked, and a terminal that cannot hide it stops the script', { skip: shSkip() || tlsSkip() }, () => {
  const text = pushScript({ pcUrl: 'http://192.168.1.20:8788' });
  assert.match(text, /stty -echo 2>\/dev\/null && printf '\(typing stays hidden\) ' \|\| no_hide; read -r KEY/);
  assert.equal(text.includes('Push key (typing stays hidden)'), false);
  assert.match(fn(text, 'no_hide'), /\[ -t 0 \]/);
  const dir = mkdtempSync(join(tmpdir(), 'netmon-hide-'));
  try {
    const script = join(dir, 'netmon-push.sh'); writeFileSync(script, text);
    const run = (sttyExit) => {
      const bin = mkdtempSync(join(dir, 'bin-')); writeFileSync(join(bin, 'stty'), `#!/bin/sh\nexit ${sttyExit}\n`, { mode: 0o755 });
      return spawnSync('/bin/sh', [script], { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` }, input: 'made-up-short\n', timeout: 10000 });
    };
    assert.match(run(0).stdout, /Push key: \(typing stays hidden\) /);
    assert.doesNotMatch(run(1).stdout, /typing stays hidden/); // hiding failed: nothing claims it
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('push-script refuses a port the monitor would refuse, in the monitor\'s own words', () => {
  const router = { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20' };
  for (const port of [0, 99999, -1, 1.5, '8788']) {
    assert.throws(() => pushScriptFor(cfg({ gateway: { host: null }, router: { ...router, push: { port } } }), { networks: NETS }), /^Error: The port for the router's numbers must be a number from 1 to 65535\.$/, String(port));
  }
  assert.ok(pushScriptFor(cfg({ gateway: { host: null }, router: { ...router, push: { port: 65535 } } }), { networks: NETS }).text.includes(':65535/'));
});

test('netmon push-script with no push key saved prints no script and says to make the key', { skip: process.platform === 'win32' ? 'the stand-in key is for Unix' : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-nokey-'));
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ gateway: { host: null }, router: { host: null, sendsFrom: '203.0.113.9', listenOn: '192.168.1.20' } }));
    const bin = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
    const env = { ...process.env, NETMON_HOME: dir }; delete env.NETMON_ROUTER_PUSH_KEY;
    const r = spawnSync(process.execPath, [bin, 'push-script'], { encoding: 'utf8', env, timeout: 10000 });
    assert.equal(r.status, 1); assert.equal(r.stdout, ''); assert.match(r.stderr.trim(), /^Waiting for the push key to be made on the PC: node \S*netmon\.js push-key$/); // the command as this copy is run
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
