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
    why = null; assert.equal('lineReport' in on.app.snapshot(), false); // nothing read yet, nothing wrong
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
  assert.match(html, /the line answered 99\.91% of the time, with 2 outages, the longest 17 minutes on December 14 at 9:14\s?AM, 47 other lost pings, and slow \(over 100 ms\) for 38 minutes in all\./);
  assert.match(html, /It covers 50% of that time/);
  // the sentence to quote stays folded behind its button until it is pressed
  const first = await draw({ from: NOON - 30 * 86400e3, to: NOON, watchedMin: 21600, spanMin: 43200, answered: 1295000, lost: 1135, upPct: 99.91, outages: 2, longest: { ts: at(9, 14), seconds: 1020 }, strayLost: 47, slowMin: 38, worstMs: 412 }, []);
  assert.ok(!first.includes('the line answered')); assert.match(first, /data-tbl="quote" aria-expanded="false">One sentence to quote</);
  assert.ok(!html.includes('class="lostline"')); // a report with no times listed draws no line
  const mins = (n) => Array.from({ length: n }, (_, i) => ({ ts: NOON - (i + 1) * 3600e3, lost: i === 1 ? 2 : 1 }));
  const few = await draw({ from: NOON - 86400e3, to: NOON, watchedMin: 1440, spanMin: 1440, answered: 86396, lost: 4, upPct: 99.99, outages: 0, longest: null, strayLost: 4, slowMin: 0, worstMs: 20, strays: mins(3) });
  assert.match(few, /class="lostline"><p class="small muted">Latest: Today, 11:00\s?AM · Today, 10:00\s?AM \(2\) · Today, 9:00\s?AM<\/p><\/div>/);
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
