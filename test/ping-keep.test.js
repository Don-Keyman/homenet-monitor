// Keeping a ping log: the writer, the one-writer rule, the stop word, and the monitor starting it when the log goes quiet.
// The ping here is a stand-in that says made-up lines. Only the last two tests start the real ping program, on Windows, and
// they ping this computer itself (127.0.0.1), so nothing leaves it. Every test has its own pipe, file and data folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepPingLog, askPingLog, pingTargetOk, pipeFor } from '../src/ping-keep.js';
import { createPingTail, parsePingLine } from '../src/ping-log.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS } from '../src/config.js';

const WIN = process.platform === 'win32';
const BIN = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const at = (h, m, s = 0) => new Date(2026, 11, 14, h, m, s);
const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; let v; while (!(v = await fn()) && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); return v; };
let n = 0;
/** A data folder, a log file in it and a pipe of its own, and a ping that says what the test hands it. done() ends a writer a failed check left running, so the run never hangs on it. */
function bench() {
  const home = mkdtempSync(join(tmpdir(), 'netmon-keep-')); const file = join(home, 'pinglog.txt');
  const pipe = WIN ? `\\\\.\\pipe\\netmon-test-${process.pid}-${++n}` : join(home, 'keep.sock');
  const pings = [];
  const run = (target) => {
    const c = new EventEmitter(); c.stdout = new PassThrough(); c.pid = 4000 + pings.length; c.target = target; c.at = Date.now();
    c.kill = () => { c.killed = true; setImmediate(() => c.emit('exit', null, 'SIGTERM')); return true; };
    pings.push(c); return c;
  };
  return { home, file, pipe, pings, base: { file, home, pipe, run, target: '192.168.50.1', lookMs: 0, clock: () => at(20, 25, 11) }, done: async () => { await askPingLog({ pipe, word: 'stop' }); rmSync(home, { recursive: true, force: true }); } };
}

test('an address for ping is a plain address or name, never one of ping\'s own switches', async () => {
  for (const ok of ['192.168.50.1', 'fd00::1', 'router1.example', 'a']) assert.equal(pingTargetOk(ok), true, ok);
  for (const bad of ['', '-t', '/n', '-n 5', '192.168.50.1 -l 65500', 'a b', '192.168.50.1;x', null, undefined, 5, 'x'.repeat(254)]) assert.equal(pingTargetOk(bad), false, String(bad));
  const b = bench();
  try { await assert.rejects(keepPingLog({ ...b.base, target: '-t' }), /not an address/); assert.equal(b.pings.length, 0); } finally { await b.done(); }
  assert.equal(DEFAULTS.pingLog.ping, '', 'off unless an address is set');
  assert.notEqual(pipeFor(join(tmpdir(), 'one')), pipeFor(join(tmpdir(), 'two')), 'each data folder has its own pipe');
});

test('the writer adds what ping says with the time in front, one writer for a data folder, and stop ends it', async () => {
  const b = bench();
  try {
    const k = await keepPingLog(b.base);
    assert.equal(b.pings.length, 1); assert.equal(b.pings[0].target, '192.168.50.1'); assert.equal(k.pid(), 4000);
    b.pings[0].stdout.write('\r\nPinging 192.168.50.1 with 32 bytes of data:\r\nReply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\nRequest timed out.\r\n');
    await waitFor(() => existsSync(b.file) && readFileSync(b.file, 'utf8').split('\r\n').length > 3);
    const text = readFileSync(b.file, 'utf8');
    assert.equal(text, '20:25:11 Pinging 192.168.50.1 with 32 bytes of data:\r\n20:25:11 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\n20:25:11 Request timed out.\r\n');
    const now = at(20, 25, 30).getTime();
    assert.deepEqual(text.split('\r\n').map((l) => parsePingLine(l, now)).filter(Boolean).map((p) => [p.ok, p.ms]), [[true, 8], [false, null]], 'the report card reads the lines');
    // never two: a second writer for the same data folder starts nothing, whatever file it is for, and says so by its answer
    assert.equal(await keepPingLog(b.base), null); assert.equal(await keepPingLog({ ...b.base, file: join(b.home, 'other.txt') }), null); assert.equal(b.pings.length, 1);
    assert.equal(await askPingLog({ pipe: b.pipe }), true, 'status: one is being kept');
    assert.equal(await askPingLog({ pipe: b.pipe, word: 'stop' }), true);
    await k.ended;
    assert.equal(b.pings[0].killed, true, 'the ping is ended with the writer'); assert.equal(k.pid(), null);
    assert.equal(await askPingLog({ pipe: b.pipe }), false, 'status: none now');
    assert.equal(await askPingLog({ pipe: b.pipe, word: 'stop' }), false);
    // and the data folder is free for a new writer
    const again = await keepPingLog(b.base); assert.ok(again); await again.stop();
  } finally { await b.done(); }
});

test('a log that something else is writing is left alone: the writer looks first, and starts no ping if the file grew', async () => {
  const b = bench();
  try {
    writeFileSync(b.file, '20:25:01 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\n');
    const asked = keepPingLog({ ...b.base, lookMs: 400 });
    assert.ok(await waitFor(() => askPingLog({ pipe: b.pipe }), 2000), 'it is looking');
    appendFileSync(b.file, '20:25:02 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\n'); // a window adds its next line
    assert.equal(await asked, null); assert.equal(b.pings.length, 0, 'no ping was started');
    assert.equal(await askPingLog({ pipe: b.pipe }), false, 'and it let go of the pipe');
    // a file that stayed as it was gets its writer
    const k = await keepPingLog({ ...b.base, lookMs: 50 }); assert.ok(k); assert.equal(b.pings.length, 1); await k.stop();
    // a stop asked for during the look starts nothing either
    const waiting = keepPingLog({ ...b.base, lookMs: 400 });
    assert.ok(await waitFor(() => askPingLog({ pipe: b.pipe }), 2000)); assert.equal(await askPingLog({ pipe: b.pipe, word: 'stop' }), true);
    assert.equal(await waiting, null); assert.equal(b.pings.length, 1);
  } finally { await b.done(); }
});

test('a ping that ends is started again, and one that keeps ending waits longer each time', async () => {
  const b = bench();
  try {
    const k = await keepPingLog({ ...b.base, againMs: 30 });
    for (let i = 0; i < 3; i++) { b.pings[i].emit('exit', 1, null); b.pings[i].emit('exit', 1, null); assert.ok(await waitFor(() => b.pings.length === i + 2), `start ${i + 2}`); }
    const gaps = b.pings.slice(1).map((p, i) => p.at - b.pings[i].at);
    assert.ok(gaps[0] >= 28 && gaps[1] >= 58 && gaps[2] >= 118, `waits grow: ${gaps}`);
    // a ping that cannot be started at all is tried again too, and stop ends the waiting
    b.pings[3].emit('error', new Error('spawn ENOENT')); assert.equal(b.pings.length, 4);
    await k.stop(); await new Promise((r) => setTimeout(r, 300)); assert.equal(b.pings.length, 4, 'nothing is started after stop');
  } finally { await b.done(); }
  // it looks before it pings again too: with something else adding to the file by then, no second ping, and the writer ends
  const c = bench(); let other;
  try {
    const k = await keepPingLog({ ...c.base, againMs: 20, lookMs: 200 });
    c.pings[0].emit('exit', 1, null);
    other = setInterval(() => appendFileSync(c.file, '20:25:12 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\n'), 20); // a window someone opened on the same file
    let over = false; k.ended.then(() => { over = true; });
    assert.ok(await waitFor(() => over, 3000), 'the writer ended'); assert.equal(c.pings.length, 1, 'no second ping');
    assert.equal(await askPingLog({ pipe: c.pipe }), false, 'and it let go of the pipe');
  } finally { clearInterval(other); await c.done(); }
});

test('a file that cannot be added to is said once in the log, and the writer goes on', async () => {
  const b = bench(); const said = [];
  try {
    const k = await keepPingLog({ ...b.base, file: join(b.home, 'no-such-folder', 'pinglog.txt'), log: (t) => said.push(t) });
    b.pings[0].stdout.write('Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\nRequest timed out.\r\n');
    assert.ok(await waitFor(() => said.length > 0)); await new Promise((r) => setTimeout(r, 30));
    assert.equal(said.length, 1); assert.match(said[0], /could not be added/); assert.equal(k.pid(), 4000);
    await k.stop();
  } finally { await b.done(); }
});

test('lines are added the way the file is already saved, so the reader goes on reading it', async () => {
  const b = bench();
  try {
    writeFileSync(b.file, Buffer.from('20:24:59 Reply from 192.168.50.1: bytes=32 time=9ms TTL=57\r\n', 'utf16le')); // what Windows PowerShell wrote
    let now = at(20, 25, 5).getTime();
    const tail = createPingTail({ file: b.file, now: () => now }); tail.read();
    const k = await keepPingLog(b.base);
    b.pings[0].stdout.write('Reply from 192.168.50.1: bytes=32 time=12ms TTL=57\r\n');
    await waitFor(() => readFileSync(b.file).length > 130);
    assert.match(readFileSync(b.file, 'utf16le'), /TTL=57\r\n20:25:11 Reply from 192\.168\.50\.1: bytes=32 time=12ms TTL=57\r\n$/);
    now = at(20, 26, 5).getTime();
    assert.deepEqual(tail.read(), [{ ts: at(20, 25).getTime(), ok: 1, miss: 0, avgMs: 12, maxMs: 12 }]);
    await k.stop();
  } finally { await b.done(); }
  const c = bench();
  try { // one byte a letter stays that way, even with the zero bytes a power cut can leave at the end of a file
    writeFileSync(c.file, Buffer.concat([Buffer.from('20:24:58 Reply from 192.168.50.1: bytes=32 time=9ms TTL=57\r\n20:24:59 Reply from 192.168.50.1: bytes=32 time=9ms TTL=57\r\n'), Buffer.alloc(8)]));
    const k = await keepPingLog(c.base);
    c.pings[0].stdout.write('Reply from 192.168.50.1: bytes=32 time=12ms TTL=57\r\n');
    await waitFor(() => readFileSync(c.file).length > 140);
    assert.match(readFileSync(c.file, 'latin1'), /\0{8}20:25:11 Reply from 192\.168\.50\.1: bytes=32 time=12ms TTL=57\r\n$/);
    await k.stop();
  } finally { await c.done(); }
});

test('the reader counts the reads that found nothing new, and a kept log gone quiet says the monitor is on it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-keep-')); const file = join(dir, 'pinglog.txt');
  try {
    const tail = createPingTail({ file, now: () => at(20, 0, 30).getTime(), kept: true });
    tail.read(); assert.equal(tail.idle(), 1, 'a file that is not there counts'); tail.read(); assert.equal(tail.idle(), 2);
    const line = '20:00:01 Request timed out.\r\n';
    writeFileSync(file, line + line); tail.read(); assert.equal(tail.idle(), 0, 'the file appeared');
    tail.read(); assert.equal(tail.idle(), 1); assert.equal(tail.note(), null);
    writeFileSync(file, line + line + line); tail.read(); assert.equal(tail.idle(), 0, 'it grew');
    tail.read(); tail.read(); tail.read(); assert.equal(tail.idle(), 3);
    assert.equal(tail.note(), 'Nothing is being added to the ping log. The monitor keeps trying to start it again.');
    writeFileSync(file, line + line);
    const plain = createPingTail({ file, now: () => at(20, 0, 30).getTime() }); for (let i = 0; i < 4; i++) plain.read();
    assert.match(plain.note(), /The window that writes it may have stopped/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the monitor starts the writer when nothing is being added: at the first such read and every tenth after', async () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-keep-')); let idle = 0; let starts = 0;
  const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false } });
  const sources = { pingTail: { read: () => [], note: () => null, idle: () => idle }, startPingLog: () => { starts++; if (starts === 3) throw new Error('could not start'); } };
  const app = createApp({ config, store: new Store(), now: () => at(20, 0, 30).getTime(), sources, secrets: { read: () => null, has: () => false } });
  try {
    await app.start(); assert.equal(starts, 0, 'a log that is being written is left alone');
    const seen = [];
    for (idle = 1; idle <= 30; idle++) { app.pingLogStep(); seen.push(starts); }
    assert.deepEqual([seen[0], seen[1], seen[8], seen[9], seen[18], seen[19], seen[29]], [1, 1, 1, 2, 2, 3, 4], 'reads 1, 10, 20 and 30; a start that throws stops nothing');
    idle = 0; app.pingLogStep(); assert.equal(starts, 4);
  } finally { await app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('the command refuses what it cannot do, and answers status and stop when nothing is kept', () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-keep-'));
  const run = (...args) => spawnSync(process.execPath, [BIN, 'ping-log', ...args], { encoding: 'utf8', env: { ...process.env, NETMON_HOME: home }, timeout: 30000 });
  const set = (pingLog) => writeFileSync(join(home, 'config.json'), JSON.stringify({ pingLog }));
  try {
    // status and stop need no file: they speak to the writer of the data folder
    let r = run('status'); assert.equal(r.status, 0); assert.match(r.stdout, /No ping log is being kept/);
    r = run('stop'); assert.equal(r.status, 0); assert.match(r.stdout, /No ping log was being kept/);
    r = run('again'); assert.equal(r.status, 1); assert.match(r.stderr, /stop, status or nothing/);
    r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /No ping log file is set/);
    set({ file: 'pinglog.txt', ping: '192.168.50.1' }); r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /has to be a full path/);
    // with no address set no ping is started on any system
    set({ file: join(home, 'pinglog.txt') }); r = run(); assert.equal(r.status, 1); assert.match(r.stderr, WIN ? /No address to ping is set/ : /only offered on Windows/);
    assert.equal(existsSync(join(home, 'pinglog.txt')), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('on Windows: the real ping program, against this computer itself', { skip: !WIN }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-keep-')); const file = join(home, 'pinglog.txt');
  let k = null;
  try {
    k = await keepPingLog({ file, home, target: '127.0.0.1', lookMs: 0 });
    assert.ok(k); assert.equal(await keepPingLog({ file, home, target: '127.0.0.1', lookMs: 0 }), null, 'the named pipe lets one writer in');
    const now = Date.now();
    const answers = () => (existsSync(file) ? readFileSync(file, 'utf8').split('\r\n').map((l) => parsePingLine(l, now)).filter((p) => p && p.ok).length : 0);
    assert.ok(await waitFor(() => answers() >= 2, 15000), 'ping\'s own lines are read as answers');
    assert.equal(await askPingLog({ home }), true); assert.equal(await askPingLog({ home, word: 'stop' }), true); await k.ended;
    assert.equal(await askPingLog({ home }), false);
  } finally { if (k) await k.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('on Windows: a writer that is ended the hard way takes its ping with it', { skip: !WIN }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-keep-')); const file = join(home, 'pinglog.txt');
  // A writer in a process of its own, so it can be ended without its stop ever running. It prints its ping's process number.
  const script = `import { keepPingLog } from ${JSON.stringify(new URL('../src/ping-keep.js', import.meta.url).href)};
    const k = await keepPingLog({ file: process.argv[1], home: process.argv[2], target: '127.0.0.1', lookMs: 0 }); console.log(k.pid());`;
  const writer = spawn(process.execPath, ['--input-type=module', '-e', script, file, home], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; writer.stdout.on('data', (d) => { out += d; });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let pid = 0;
  try {
    assert.ok(await waitFor(() => /^\d+\r?\n/.test(out), 15000), 'the writer started its ping'); pid = Number(out.trim());
    assert.ok(pid > 0); assert.equal(alive(pid), true);
    writer.kill(); // on Windows this ends the process at once: no stop, no clean-up
    assert.ok(await waitFor(() => !alive(pid), 10000), 'the ping ended with its writer');
  } finally {
    try { writer.kill(); } catch { /* gone */ }
    if (pid && alive(pid)) { try { process.kill(pid); } catch { /* gone */ } }
    await waitFor(() => writer.exitCode !== null || writer.signalCode !== null, 5000);
    rmSync(home, { recursive: true, force: true });
  }
});
