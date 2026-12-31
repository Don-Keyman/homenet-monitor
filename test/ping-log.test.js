// The internet report card: reading a ping log this computer keeps, and the report made from its minutes.
// Everything here is made up. No ping is sent and no real log is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePingLine, createPingTail, pingReport } from '../src/ping-log.js';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';
import { DEFAULTS } from '../src/config.js';
import { loadPage } from './helpers/page.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';

const MIN = 60e3;
const at = (h, m, s = 0) => new Date(2026, 11, 14, h, m, s).getTime();
const hms = (t) => new Date(t).toTimeString().slice(0, 8);
const u16 = (text) => Buffer.from(text, 'utf16le');

test('a line is a ping answered, a ping lost, or nothing', () => {
  const now = at(20, 25, 30);
  assert.deepEqual(parsePingLine('20:25:11 Reply from 192.168.50.1: bytes=32 time=82ms TTL=57', now), { ts: at(20, 25, 11), ok: true, ms: 82 });
  assert.deepEqual(parsePingLine('20:25:12 Reply from 192.168.50.1: bytes=32 time<1ms TTL=57\r', now), { ts: at(20, 25, 12), ok: true, ms: 1 });
  for (const lost of ['Request timed out.', 'General failure.', 'Destination host unreachable.', 'Reply from 192.168.50.1: Destination host unreachable.', 'PING: transmit failed. General failure.'])
    assert.deepEqual(parsePingLine(`20:25:13 ${lost}`, now), { ts: at(20, 25, 13), ok: false, ms: null }, lost);
  for (const not of ['20:25:13 ', '20:25:13 Pinging 192.168.50.1 with 32 bytes of data:', '20:25:13 Ping statistics for 192.168.50.1:', '20:25:13     Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),', '20:25:13 Approximate round trip times in milli-seconds:', '20:25:13     Minimum = 7ms, Maximum = 9ms, Average = 8ms', 'no time here', ''])
    assert.equal(parsePingLine(not, now), null, not);
  // other languages are told by shape: an answer ends with the time and TTL, a lost ping is a sentence with no figure
  for (const [line, ms] of [['Antwort von 192.168.50.1: Bytes=32 Zeit=8ms TTL=57', 8], ['R\u00e9ponse de 192.168.50.1\u00a0: octets=32 temps=12 ms TTL=57', 12], ['Respuesta desde 192.168.50.1: bytes=32 tiempo<1m TTL=57', 1], ['Reply from fd00::1: time=3ms', 3]])
    assert.deepEqual(parsePingLine(`20:25:14 ${line}`, now), { ts: at(20, 25, 14), ok: true, ms }, line);
  for (const lost of ['Zeit\u00fcberschreitung der Anforderung.', 'Zielhost nicht erreichbar.', 'D\u00e9lai d\u2019attente de la demande d\u00e9pass\u00e9.', 'Tiempo de espera agotado para esta solicitud.'])
    assert.deepEqual(parsePingLine(`20:25:15 ${lost}`, now), { ts: at(20, 25, 15), ok: false, ms: null }, lost);
  for (const not of ['Ping wird ausgef\u00fchrt f\u00fcr 192.168.50.1 mit 32 Bytes Daten:', 'Ping-Statistik f\u00fcr 192.168.50.1:', '    Pakete: Gesendet = 4, Empfangen = 4, Verloren = 0', '    (0% Verlust),', '    Minimum = 7ms, Maximum = 9ms, Mittelwert = 8ms', 'Control-C', '^C'])
    assert.equal(parsePingLine(`20:25:16 ${not}`, now), null, not);
  // just across midnight the line belongs to yesterday; a line hours from now cannot be placed
  assert.equal(parsePingLine('23:59:59 Request timed out.', new Date(2026, 11, 15, 0, 0, 5).getTime()).ts, new Date(2026, 11, 14, 23, 59, 59).getTime());
  assert.equal(parsePingLine('09:00:00 Request timed out.', now), null);
});

test('the tail starts at the end, reads only what was added, and gives whole minutes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-ping-')); const file = join(dir, 'pinglog.txt');
  try {
    let now = at(20, 0, 30);
    writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), u16('19:59:58 Request timed out.\r\n19:59:59 Request timed out.\r\n')]));
    const tail = createPingTail({ file, now: () => now });
    assert.deepEqual(tail.read(), []); // what was there before is not counted
    appendFileSync(file, u16('20:00:31 Reply from 192.168.50.1: bytes=32 time=10ms TTL=57\r\n20:00:32 Request timed out.\r\n20:00:33 Reply from 192.168.50.1: bytes=32 time=30ms TTL=57\r\n20:00:3'));
    now = at(20, 0, 40); assert.deepEqual(tail.read(), []); // the minute is not over, and the last line is not whole
    appendFileSync(file, u16('4 Reply from 192.168.50.1: bytes=32 time=20ms TTL=57\r\n20:01:05 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57\r\n'));
    now = at(20, 1, 10);
    assert.deepEqual(tail.read(), [{ ts: at(20, 0), ok: 3, miss: 1, avgMs: 20, maxMs: 30 }]);
    now = at(20, 2, 10); assert.deepEqual(tail.read(), [{ ts: at(20, 1), ok: 1, miss: 0, avgMs: 8, maxMs: 8 }]);
    assert.deepEqual(tail.read(), []);
    // the file is started again (shorter than before): begin at its end, count nothing old
    writeFileSync(file, u16('20:02:11 Request timed out.\r\n')); assert.deepEqual(tail.read(), []);
    assert.equal(tail.note(), null);
    rmSync(file); assert.deepEqual(tail.read(), []); assert.match(tail.note(), /not there/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the tail reads a log saved one byte a letter too (what cmd and newer PowerShell write)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-ping-')); const file = join(dir, 'pinglog.txt');
  try {
    let now = at(20, 0, 30);
    writeFileSync(file, '19:59:59 Request timed out.\r\n'); // an odd number of bytes
    const tail = createPingTail({ file, now: () => now });
    assert.deepEqual(tail.read(), []);
    appendFileSync(file, '20:00:31 Reply from 192.168.50.1: bytes=32 time=10ms TTL=57\r\n20:00:32 Request timed out.\r\n20:00:3');
    now = at(20, 0, 40); assert.deepEqual(tail.read(), []);
    appendFileSync(file, '3 Reply from 192.168.50.1: bytes=32 time=30ms TTL=57\r\n');
    now = at(20, 1, 10); assert.deepEqual(tail.read(), [{ ts: at(20, 0), ok: 2, miss: 1, avgMs: 20, maxMs: 30 }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the report counts outages, stray lost pings and slow minutes, and never rounds up to 100', () => {
  const t0 = at(12, 0); const row = (i, ok, miss) => ({ ts: t0 + i * MIN, down: ok, up: miss });
  const pings = []; for (let i = 0; i < 1000; i++) pings.push(row(i, 60, 0));
  pings[10] = row(10, 59, 1); pings[500] = row(500, 58, 2);                                   // 3 stray
  pings[100] = row(100, 20, 40); pings[101] = row(101, 0, 60); pings[102] = row(102, 45, 15);   // one outage, 115 s
  pings[700] = row(700, 30, 30);                                                              // a second, 30 s
  const speeds = pings.map((p, i) => ({ ts: p.ts, down: i === 300 || i === 301 ? 140 : 9, up: i === 300 ? 412 : 12 }));
  const r = pingReport(pings, speeds, { from: t0 - 5 * MIN, to: t0 + 999 * MIN });
  assert.equal(r.outages, 2); assert.deepEqual(r.longest, { ts: t0 + 100 * MIN, seconds: 115 });
  assert.equal(r.strayLost, 3); assert.equal(r.lost, 148); assert.equal(r.slowMin, 2); assert.equal(r.worstMs, 412);
  assert.deepEqual(r.strays, [{ ts: t0 + 500 * MIN, lost: 2 }, { ts: t0 + 10 * MIN, lost: 1 }]); // newest first, outage minutes left out
  assert.deepEqual(r.troubles, [{ ts: t0 + 700 * MIN, kind: 'out', seconds: 30 }, { ts: t0 + 300 * MIN, kind: 'slow', minutes: 2, worstMs: 412 }, { ts: t0 + 100 * MIN, kind: 'out', seconds: 115 }]); // newest first, a slow stretch is one entry
  assert.equal(r.watchedMin, 1000); assert.equal(r.from, t0); assert.ok(r.upPct < 100 && r.upPct > 99.7);
  const one = pingReport([row(0, 6000000, 1)], [], { from: t0, to: t0 + MIN });
  assert.equal(one.upPct, 99.99); assert.equal(one.outages, 0); assert.equal(one.longest, null);
  const many = pingReport(Array.from({ length: 80 }, (_, i) => row(i, 59, 1)), [], { from: t0, to: t0 + 80 * MIN });
  assert.equal(many.strayLost, 80); assert.equal(many.strays.length, 50); assert.equal(many.strays[0].ts, t0 + 79 * MIN); // capped, the count is not
  assert.equal(pingReport([], [], { from: 0, to: 1 }), null);
  assert.equal(pingReport([row(0, 0, 0)], [], { from: t0, to: t0 + MIN }), null);
});

// Windows' ping waits before it says a ping is lost, so with the line down it writes a line every five seconds and not every second.
const OK = 'Reply from 192.168.50.1: bytes=32 time=8ms TTL=57'; const GONE = 'Request timed out.';
const linesOf = (from, to, everySec, text) => { let s = ''; for (let t = from; t < to; t += everySec * 1000) s += `${hms(t)} ${text}\r\n`; return s; };
/** The saved rows a stretch of log gives, read once a minute by the real reader. parts: [from, to, seconds between lines, text]. */
function rowsOf(parts, { restartAt = null, file = 'x' } = {}) {
  let text = Buffer.alloc(0); let now = parts[0][0]; const rows = [];
  const io = { openSync: () => 1, fstatSync: () => ({ size: text.length }), readSync: (fd, buf, off, len, pos) => text.copy(buf, off, pos, pos + len), closeSync() {} };
  let tail = createPingTail({ file, now: () => now, io }); tail.read();
  const all = parts.flatMap(([from, to, sec, words]) => { const out = []; for (let t = from; t < to; t += sec * 1000) out.push([t, `${hms(t)} ${words}\r\n`]); return out; });
  const end = parts.at(-1)[1] + 2 * MIN;
  for (let t = now + 25e3; t <= end; t += MIN) {
    now = t; while (all.length && all[0][0] <= now) text = Buffer.concat([text, Buffer.from(all.shift()[1])]);
    if (restartAt !== null && now >= restartAt) { restartAt = null; tail = createPingTail({ file, now: () => now, io, from: JSON.parse(JSON.stringify(tail.state())) }); }
    rows.push(...tail.read());
  }
  return { down: rows.map((r) => ({ ts: r.ts, down: r.ok, up: r.miss })), ms: rows.map((r) => ({ ts: r.ts, down: r.avgMs, up: r.maxMs })), rows };
}

test('an outage is told at its real length though a lost ping takes seconds, and a single lost ping is still one', () => {
  const from = at(20, 0); const cut = at(20, 5); const back = at(20, 22); const end = at(20, 30);
  const { down, ms } = rowsOf([[from, cut, 1, OK], [cut + 4e3, back, 5, GONE], [back, end, 1, OK]]);
  const r = pingReport(down, ms, { from, to: end });
  assert.equal(r.outages, 1); assert.ok(Math.abs(r.longest.seconds - 17 * 60) <= 10, `told as ${r.longest.seconds} s of 1020`);
  const few = rowsOf([[from, cut, 1, OK], [cut + 4e3, cut + 5e3, 5, GONE], [cut + 5e3, at(20, 9), 1, OK], [at(20, 9) + 4e3, at(20, 9) + 5e3, 5, GONE], [at(20, 9) + 5e3, end, 1, OK]]);
  const f = pingReport(few.down, few.ms, { from, to: end }); assert.equal(f.lost, 2); assert.equal(f.strayLost, 2); assert.equal(f.outages, 0);
  // refused at once, one line a second, is counted as before; and a stretch with no lines in it (the writer was stopped) is not made of lost pings
  const fast = rowsOf([[from, cut, 1, OK], [cut, at(20, 7), 1, 'General failure.'], [at(20, 7), end, 1, OK]]); assert.equal(pingReport(fast.down, fast.ms, { from, to: end }).longest.seconds, 120);
  const gap = rowsOf([[from, cut, 1, OK], [cut, cut + 1e3, 1, GONE], [cut + 40e3, cut + 41e3, 1, GONE], [cut + 41e3, end, 1, OK]]); assert.equal(pingReport(gap.down, gap.ms, { from, to: end }).lost, 2);
});

test('the monitor started again reads on where it stopped: no minute is lost, and an outage stays one', () => {
  const from = at(20, 0); const parts = [[from, at(20, 5), 1, OK], [at(20, 5), at(20, 9), 1, 'General failure.'], [at(20, 9), at(20, 12), 1, OK]];
  const plain = rowsOf(parts); assert.equal(plain.rows.length, 12);
  for (const m of [6, 7, 10]) assert.deepEqual(rowsOf(parts, { restartAt: at(20, m) }).rows, plain.rows, `started again at 20:${m}`);
  // with the line down a lost ping comes every five seconds: the first one after the restart stands for the seconds since the last one before it
  const slow = [[from, at(20, 5), 1, OK], [at(20, 5), at(20, 9), 5, GONE], [at(20, 9), at(20, 12), 1, OK]]; const whole = rowsOf(slow).rows;
  for (const m of [6, 7]) assert.deepEqual(rowsOf(slow, { restartAt: at(20, m) }).rows, whole, `in a slow outage, started again at 20:${m}`);
  // what an earlier run left is not used for another file, nor when it is old, nor from a clock that was set back
  const text = Buffer.from(linesOf(at(20, 0), at(20, 1), 1, OK)); const io = { openSync: () => 1, fstatSync: () => ({ size: text.length }), readSync: (fd, buf, off, len, pos) => text.copy(buf, off, pos, pos + len), closeSync() {} };
  const left = { file: 'x', when: at(20, 1), at: 0, open: [{ ts: at(19, 59), ok: 3, miss: 0, sum: 24, maxMs: 8 }] };
  const read = (file, now, when = left) => createPingTail({ file, now: () => now, io, from: when }).read().map((r) => [r.ts, r.ok]);
  assert.deepEqual(read('x', at(20, 2)), [[at(19, 59), 3], [at(20, 0), 60]]);
  assert.deepEqual(read('y', at(20, 2)), []); assert.deepEqual(read('x', at(20, 11)), []); assert.deepEqual(read('x', at(20, 0, 59)), []); assert.deepEqual(read('x', at(20, 2), null), []);
  assert.equal(createPingTail({ file: 'x', now: () => at(20, 0), io: { ...io, openSync: () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); } } }).state(), null); // nothing read yet: nothing to go on from
});

test('an outage with a stretch nobody watched in the middle is one outage, and a good minute between two makes them two', () => {
  const t0 = at(12, 0); const row = (i, ok, miss) => ({ ts: t0 + i * MIN, down: ok, up: miss });
  const report = (rows) => { const r = pingReport(rows, [], { from: t0, to: t0 + 60 * MIN }); return [r.outages, r.longest.seconds, r.strayLost]; };
  assert.deepEqual(report([row(0, 60, 0), row(1, 0, 60), row(2, 0, 6), row(5, 0, 8), row(6, 0, 60), row(7, 20, 40), row(8, 60, 0)]), [1, 174, 0]); // the PC was started again in the middle
  assert.deepEqual(report([row(1, 0, 60), row(2, 60, 0), row(3, 0, 60)]), [2, 60, 0]);
  assert.deepEqual(report([row(1, 0, 60), row(2, 59, 1), row(3, 0, 30)]), [2, 60, 1]);
  assert.deepEqual(report([row(1, 0, 60), row(7, 0, 50)]), [2, 60, 0]); // six minutes apart: not known to be the same one
  assert.deepEqual(report([row(1, 0, 60), row(9, 0, 4)]), [1, 60, 4]);
});

test('the night the clocks go back has an hour twice, and each line goes to its own', (t) => {
  const was = process.env.TZ; process.env.TZ = 'America/Chicago'; t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
  const first = Date.UTC(2027, 10, 7, 6, 20); if (hms(first) !== '01:20:00' || hms(first + 3600e3) !== '01:20:00') { t.skip('this computer cannot take another time zone for a test'); return; }
  for (const ts of [first, first + 3600e3]) for (const late of [0, 5e3, 9 * MIN]) assert.equal(parsePingLine('01:20:00 Request timed out.', ts + late).ts, ts, `read ${late / 1000} s later`);
  assert.equal(parsePingLine('01:59:58 Request timed out.', first + 40 * MIN).ts, first + 40 * MIN - 2e3); assert.equal(parsePingLine('01:59:58 Request timed out.', first + 100 * MIN).ts, first + 100 * MIN - 2e3);
  for (const midnight of [Date.UTC(2027, 10, 7, 5, 0), Date.UTC(2027, 10, 8, 6, 0), Date.UTC(2027, 2, 14, 6, 0), Date.UTC(2027, 2, 15, 5, 0)]) { // where the day of 25 hours begins and ends, and where the day of 23 hours does
    assert.equal(hms(midnight), '00:00:00'); assert.equal(parsePingLine('23:59:59 Request timed out.', midnight + 5e3).ts, midnight - 1e3); assert.equal(parsePingLine(`00:00:01 ${OK}`, midnight - 2e3).ts, midnight + 1e3);
  }
});

test('a power cut that leaves zero bytes at the end of the log costs no minute after the restart', () => {
  const start = at(20, 0); let now = start; let text = Buffer.from(linesOf(start, start + 20e3, 1, OK)); const rows = [];
  const io = { openSync: () => 1, fstatSync: () => ({ size: text.length }), readSync: (fd, buf, off, len, pos) => text.copy(buf, off, pos, Math.min(pos + len, text.length)), closeSync() {} };
  let tail = createPingTail({ file: 'x', now: () => now, io }); tail.read();
  text = Buffer.concat([text, Buffer.from(linesOf(at(20, 0, 20), at(20, 0, 50), 1, OK)), Buffer.alloc(2)]); // the cut, before the next read
  now = at(20, 3); tail = createPingTail({ file: 'x', now: () => now, io, from: tail.state() }); rows.push(...tail.read());
  for (let m = 4; m < 8; m++) { text = Buffer.concat([text, Buffer.from(linesOf(at(20, m), at(20, m + 1), 5, GONE))]); now = at(20, m + 1); rows.push(...tail.read()); }
  assert.deepEqual(rows.map((r) => [r.ts, r.ok, r.miss]), [[at(20, 0), 30, 0], [at(20, 4), 0, 51], [at(20, 5), 0, 60], [at(20, 6), 0, 60], [at(20, 7), 0, 60]]); // the line stuck to the zeros is the only one lost
});

test('two lost pings with an answer between them are two, and a line half written at a restart is not lost', () => {
  const start = at(20, 0); const say = (sec, words) => `${hms(start + sec * 1000)} ${words}\r\n`; let now = start; let text = Buffer.alloc(0);
  const io = { openSync: () => 1, fstatSync: () => ({ size: text.length }), readSync: (fd, buf, off, len, pos) => text.copy(buf, off, pos, Math.min(pos + len, text.length)), closeSync() {} };
  let tail = createPingTail({ file: 'x', now: () => now, io }); tail.read();
  const all = Buffer.from(say(1, GONE) + say(2, OK) + say(5, GONE) + say(6, OK) + say(7, OK));
  text = all.subarray(0, all.length - 20); now = start + 10e3; tail.read(); tail = createPingTail({ file: 'x', now: () => now, io, from: tail.state() });
  text = all; now = at(20, 1, 5); assert.deepEqual(tail.read().map((r) => [r.ok, r.miss]), [[3, 2]]);
});

test('a lost ping is told in East Asian Windows too, as the writer saves its words', () => {
  const now = at(20, 25, 30); const said = (bytes) => `20:25:13 ${Buffer.from(bytes).toString('latin1')}`; // one byte a letter: see ping-keep.js
  for (const stop of [[0x81, 0x42], [0xa1, 0xa3], [0xa1, 0x43]]) assert.deepEqual(parsePingLine(said([0x97, 0x76, 0x8b, 0x81, ...stop]), now), { ts: at(20, 25, 13), ok: false, ms: null });
});

test('a two-byte log with half a letter in it is read from the first minute after a start', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-ping-')); const file = join(dir, 'pinglog.txt');
  try {
    let now = at(20, 0, 30); writeFileSync(file, u16('19:59:59 Request timed out.\r\n').subarray(0, 41)); // cut short, as a power cut can leave it
    const tail = createPingTail({ file, now: () => now }); tail.read();
    appendFileSync(file, u16(`20:00:31 ${OK}\r\n20:00:32 ${OK}\r\n`));
    now = at(20, 1, 10); assert.deepEqual(tail.read().map((r) => [r.ts, r.ok]), [[at(20, 0), 2]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('in the app: a monitor started again goes on with the ping log where the one before it stopped', async () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-line-')); const file = join(home, 'pinglog.txt'); const db = join(home, 'history.db'); let now = at(20, 0, 20);
  const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false }, pingLog: { file, enabled: true, ping: '' } });
  const build = () => { const store = new Store(db); return { store, app: createApp({ config, store, now: () => now, sources: {}, secrets: { read: () => null, has: () => false } }) }; };
  writeFileSync(file, '');
  const one = build();
  try { await one.app.start(); appendFileSync(file, linesOf(at(20, 1), at(20, 1, 30), 1, OK)); now = at(20, 1, 30); one.app.pingLogStep(); } finally { await one.app.stop(); }
  appendFileSync(file, linesOf(at(20, 1, 30), at(20, 2, 10), 1, OK)); now = at(20, 2, 10);
  const two = build();
  try { await two.app.start(); assert.deepEqual(two.store.samples('ping', 0, now).map((r) => [r.ts, r.down, r.up]), [[at(20, 1), 60, 0]]); } finally { await two.app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('in the app: off without a file, and with one the minutes are saved and the report rides on the snapshot', async () => {
  const build = (extra, sources = {}) => {
    const home = mkdtempSync(join(tmpdir(), 'netmon-line-')); let now = at(20, 0, 30);
    const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false }, ...extra });
    const store = new Store();
    return { home, store, set: (t) => { now = t; }, app: createApp({ config, store, now: () => now, sources, secrets: { read: () => null, has: () => false } }) };
  };
  assert.equal(DEFAULTS.pingLog.file, '');
  const off = build({});
  try { await off.app.start(); assert.equal('lineReport' in off.app.snapshot(), false); } finally { await off.app.stop(); rmSync(off.home, { recursive: true, force: true }); }
  let give = []; let why = 'Nothing is being added to the ping log.';
  const on = build({}, { pingTail: { read: () => { const g = give; give = []; return g; }, note: () => why } });
  const unread = build({ pingLog: { file: '', enabled: false } }, { pingTail: { read: () => { throw new Error('read'); }, note: () => null } });
  try { await unread.app.start(); assert.equal('lineReport' in unread.app.snapshot(), false); } finally { await unread.app.stop(); rmSync(unread.home, { recursive: true, force: true }); }
  try {
    await on.app.start();
    assert.deepEqual(on.app.snapshot().lineReport, { note: why }); // nothing to show yet, and the reason goes to the page
    why = null; assert.match(on.app.snapshot().lineReport.note, /The first figures come in a minute or two/); // nothing read yet, nothing wrong
    give = [{ ts: at(20, 0), ok: 58, miss: 2, avgMs: 9, maxMs: 40 }, { ts: at(20, 1), ok: 0, miss: 60, avgMs: 0, maxMs: 0 }];
    on.set(at(20, 2, 30)); on.app.pingLogStep();
    const r = on.app.snapshot().lineReport;
    assert.equal('note' in r, false); why = 'gone quiet'; assert.equal(on.app.snapshot().lineReport.note, 'gone quiet'); // a card with numbers carries the reason too
    assert.equal(r.outages, 1); assert.equal(r.lost, 62); assert.equal(r.strayLost, 2); assert.equal(r.watchedMin, 2);
    assert.deepEqual(on.store.samples('ping', 0, at(21, 0)).map((x) => [x.down, x.up]), [[58, 2], [0, 60]]);
  } finally { await on.app.stop(); rmSync(on.home, { recursive: true, force: true }); }
});

test('the page draws the card with a line to quote, and only when a reading carries the report', async () => {
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = at(12, 0);
  const draw = async (lineReport, open = ['quote']) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
    if (lineReport) snap.lineReport = lineReport; else delete snap.lineReport;
    return (await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, open, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } })).html();
  };
  assert.ok(!(await draw(null)).includes('class="card claude line"'));
  const empty = await draw({ note: 'Lines are being added to the ping log, but none of them can be read.' });
  assert.match(empty, /Internet report card<\/span><\/h2><p class="cus">Lines are being added to the ping log, but none of them can be read\./);
  const html = await draw({ from: NOON - 30 * 86400e3, to: NOON, watchedMin: 21600, spanMin: 43200, answered: 1295000, lost: 1135, upPct: 99.91, outages: 2, longest: { ts: at(9, 14), seconds: 1020 }, strayLost: 47, slowMin: 38, worstMs: 412 });
  assert.match(html, /Internet, last 30 days<\/span><span class="sev gl"><svg.*?<\/svg>2 outages<\/span><\/h2>/); // the card's one state, in its heading
  assert.match(html, /<b class="num">99\.91%<\/b>/);
  assert.match(html, /the line answered 99\.91% of the time, with 2 outages, the longest 17 minutes on December 14 at 9:14\s?AM, 47 seconds more without an answer, and slow \(over 100 ms\) for 38 minutes in all\./);
  assert.match(html, /It covers 50% of that time/); assert.match(html, /<b>Lost pings<\/b><small style="white-space:normal">Time without an answer in all, outages included\.<\/small><\/span><span class="num">19 minutes<\/span>/);
  // the sentence to quote stays folded behind its button until it is pressed
  const first = await draw({ from: NOON - 30 * 86400e3, to: NOON, watchedMin: 21600, spanMin: 43200, answered: 1295000, lost: 1135, upPct: 99.91, outages: 2, longest: { ts: at(9, 14), seconds: 1020 }, strayLost: 47, slowMin: 38, worstMs: 412 }, []);
  assert.ok(!first.includes('the line answered')); assert.match(first, /data-tbl="quote" aria-expanded="false">One sentence to quote</);
  assert.ok(!html.includes('class="lostline"')); // a report with no times listed draws no line
  const mins = (n) => Array.from({ length: n }, (_, i) => ({ ts: NOON - (i + 1) * 3600e3, lost: i === 1 ? 2 : 1 }));
  const few = await draw({ from: NOON - 86400e3, to: NOON, watchedMin: 1440, spanMin: 1440, answered: 86396, lost: 4, upPct: 99.99, outages: 0, longest: null, strayLost: 4, slowMin: 0, worstMs: 20, strays: mins(3) });
  assert.match(few, /with no outages, 4 seconds without an answer, and never slow/);
  assert.match(few, /class="lostline"><p class="small muted">Latest: Today, 11:00\s?AM · Today, 10:00\s?AM \(2 seconds\) · Today, 9:00\s?AM<\/p><\/div>/);
  const lots = { from: NOON - 86400e3, to: NOON, watchedMin: 1440, spanMin: 1440, answered: 86380, lost: 20, upPct: 99.97, outages: 0, longest: null, strayLost: 20, slowMin: 0, worstMs: 20, strays: mins(8) };
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' }); snap.lineReport = lots;
  const page = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  const shut = page.html().match(/class="lostline">.*?<\/div>/)[0];
  assert.equal(shut.split(' · ').length, 5); assert.match(shut, /Show all 8 times/); assert.ok(!shut.includes('earlier ones'));
  page.click({ tbl: 'lostall' });
  const open = page.html().match(/class="lostline">.*?<\/div>/)[0];
  assert.equal(open.split(' · ').length, 9); assert.match(open, /and earlier ones<\/p>/); assert.match(open, /Show fewer/);
  const calm = await draw({ from: NOON - 86400e3, to: NOON, watchedMin: 1440, spanMin: 1440, answered: 86400, lost: 0, upPct: 100, outages: 0, longest: null, strayLost: 0, slowMin: 0, worstMs: 20 });
  assert.match(calm, /Internet, last 1 day</); assert.match(calm, /with no outages, no other lost pings, and never slow for a whole minute\./);
});

test('the tail says why when lines arrive that cannot be read, or when nothing is added', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-ping-')); const file = join(dir, 'pinglog.txt');
  try {
    let now = at(20, 0, 30); writeFileSync(file, '');
    const tail = createPingTail({ file, now: () => now });
    tail.read(); assert.equal(tail.note(), null);
    appendFileSync(file, 'Reply from 192.168.50.1: bytes=32 time=10ms TTL=57\r\n'); tail.read(); // plain ping -t: no time on the line
    assert.match(tail.note(), /none of them can be read/);
    appendFileSync(file, '20:00:31 Reply from 192.168.50.1: bytes=32 time=10ms TTL=57\r\n'); tail.read(); assert.equal(tail.note(), null);
    tail.read(); tail.read(); assert.equal(tail.note(), null); tail.read(); assert.match(tail.note(), /Nothing is being added/);
    appendFileSync(file, '20:00:35 Request timed out.\r\n'); tail.read(); assert.equal(tail.note(), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the trouble list: three entries with dates, the rest behind a button, and a copy that says what it cannot tell', async () => {
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = at(12, 0);
  const troubles = [{ ts: NOON - 2 * 3600e3, kind: 'slow', minutes: 7, worstMs: 180 }, { ts: NOON - 26 * 3600e3, kind: 'out', seconds: 1020 }, { ts: NOON - 50 * 3600e3, kind: 'out', seconds: 45 }, { ts: NOON - 80 * 3600e3, kind: 'slow', minutes: 1, worstMs: 0 }];
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  snap.lineReport = { from: NOON - 5 * 86400e3, to: NOON, watchedMin: 7200, spanMin: 7200, answered: 430000, lost: 1065, upPct: 99.75, outages: 2, longest: { ts: NOON - 26 * 3600e3, seconds: 1020 }, strayLost: 0, slowMin: 8, worstMs: 180, troubles };
  const page = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, open: ['quote'], answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  const part = () => page.html().match(/<h3>Trouble list<\/h3>.*?<h3>To quote/)[0];
  assert.equal(part().split('class="li"').length - 1, 3); assert.match(part(), /Show all 4/);
  assert.match(part(), /<b>Today, 10:00\s?AM<\/b><small[^>]*>Slow for 7 minutes, slowest ping 180 ms</);
  assert.match(part(), /<b>Yesterday, 10:00\s?AM<\/b><small[^>]*>No internet for 17 minutes</);
  assert.match(part(), /It cannot tell whether the cause was the provider's line|provider&#39;s line/);
  page.click({ tbl: 'troubleall' });
  assert.equal(part().split('class="li"').length - 1, 4); assert.match(part(), /Slow for 60 seconds</);
  snap.lineReport.troubles = [];
  const calm = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  assert.match(calm.html(), /No outages or slow stretches to list\./); assert.ok(!calm.html().includes('data-copy'));
});

test('a lost ping before a part of the log that was passed over does not lengthen one after it', () => {
  let text = Buffer.from(`${hms(at(20, 0, 1))} ${OK}\r\n`); let now = at(20, 0, 1); const add = (t, words) => { text = Buffer.concat([text, Buffer.from(`${hms(t)} ${words}\r\n`)]); };
  const io = { openSync: () => 1, fstatSync: () => ({ size: text.length }), readSync: (fd, buf, off, len, pos) => text.copy(buf, off, pos, pos + len), closeSync() {} };
  const tail = createPingTail({ file: 'x', now: () => now, io }); tail.read();
  add(at(20, 0, 10), GONE); now = at(20, 0, 11); tail.read();
  text = Buffer.from('\r\n'); now = at(20, 0, 12); tail.read(); // the file was started again: what was in between is not known
  add(at(20, 0, 15), GONE); now = at(20, 1, 5);
  assert.deepEqual(tail.read().map((r) => [r.ok, r.miss]), [[0, 2]]); // two lost pings, not one of 1 second and one of 5
});
