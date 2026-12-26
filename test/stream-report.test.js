import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync, writeFileSync, appendFileSync, renameSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionReader, createStreamTail, streamReport, STALE_MS, WAIT_MS } from '../src/stream-report.js';

// Made-up log lines in the shape a Sunshine-family streaming host writes, in this computer's own time as the host does.
const T0 = new Date(2026, 0, 31, 20, 0, 0).getTime(); const MIN = 60e3;
const pad = (n, w = 2) => String(n).padStart(w, '0');
const stamp = (ms) => { const d = new Date(ms); return `[${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}]`; };
const line = (min, msg, level = 'Info') => `${stamp(T0 + min * MIN)}: ${level}: ${msg}`;
const at = (min) => T0 + min * MIN;
const AGAIN = ['type [IDX_REQUEST_IDR_FRAME]', 'Debug']; const BANNER = 'Sunshine version: v2026.1.1 commit: 0000000';
const sessionsOf = (lines) => { const r = createSessionReader(); for (const l of lines) r.feed(l); return { done: r.take(), open: r.open() }; };

test('a session runs from the device connecting to it leaving, and the picture asked for again is a hiccup', () => {
  const { done, open } = sessionsOf([
    line(-5, BANNER), line(0, 'CLIENT CONNECTED'),
    line(0.1, ...AGAIN), // every session starts by asking for a whole picture: not a hiccup
    line(10, ...AGAIN), line(10.5, 'type [IDX_INVALIDATE_REF_FRAMES]', 'Debug'), line(11.2, ...AGAIN), // close together: one hiccup, counted three times
    line(30, ...AGAIN),
    line(40, 'WSASendMsg() failed: 10035', 'Warning'),
    line(50, 'Capture size changed [1920x1080 -> 3840x2160]'),
    line(60, 'Reinitializing audio capture'), // sound starting again is not counted
    line(90, 'CLIENT DISCONNECTED'), line(90.01, 'Session ended'),
  ]);
  assert.equal(open, null);
  assert.deepEqual(done, [{ start: at(0), end: at(90), how: 'left', detail: true, more: 0, hiccups: [
    { ts: at(10), to: at(11.2), kind: 'lost', n: 3 }, { ts: at(30), to: at(30), kind: 'lost', n: 1 }, { ts: at(40), to: at(40), kind: 'send', n: 1 }, { ts: at(50), to: at(50), kind: 'screen', n: 1 },
  ] }]);
});

test('the other ways a session ends: cut off, the host stopping, the host starting again, and one that never got going', () => {
  const how = (lines) => sessionsOf(lines).done.map((s) => [s.how, s.end]);
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(20, '192.168.50.23: Ping Timeout'), line(20.01, 'Session ended', 'Debug')]), [['lost', at(20)]]);
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(20, 'Session ended')]), [['host', at(20)]]);
  // The game it was showing was closed on the PC: a quieter log says only this, and the session is over.
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(20, 'Process terminated'), line(300, 'Opus initialized: 48 kHz')]), [['host', at(20)]]);
  // The host started again with the session open (a crash, or the power went): it ended with the last line before that.
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(15, 'Opus initialized: 48 kHz'), line(200, BANNER)]), [['host', at(15)]]);
  // Its end was never seen, and another began: the end is not known.
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(15, 'Opus initialized: 48 kHz'), line(200, 'CLIENT CONNECTED')]), [[null, at(15)]]);
  // Ten seconds and "Initial Ping Timeout": the stream never started, so there is nothing to list.
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(0.16, 'Initial Ping Timeout', 'Error'), line(0.17, 'Session ended')]), []);
  assert.deepEqual(how([line(0, 'CLIENT CONNECTED'), line(0.5, 'CLIENT DISCONNECTED')]), []);
});

test('a log that is not wordy enough to note hiccups says so, a session still going stays open, and other text is passed over', () => {
  const quiet = sessionsOf([line(0, 'CLIENT CONNECTED'), line(30, 'CLIENT DISCONNECTED')]).done[0];
  assert.equal(quiet.detail, false); assert.deepEqual(quiet.hiccups, []);
  const going = sessionsOf([line(0, 'CLIENT CONNECTED'), line(5, ...AGAIN)]);
  assert.deepEqual(going.done, []); assert.deepEqual(going.open, { start: at(0), detail: true, more: 0, hiccups: [{ ts: at(5), to: at(5), kind: 'lost', n: 1 }] });
  const r = createSessionReader();
  assert.equal(r.feed('20:25:11 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57'), false); assert.equal(r.feed('    Device Name      : a graphics card'), false);
  assert.equal(r.feed(line(0, 'CLIENT CONNECTED')), true); assert.equal(r.feed(`\uFEFF${line(1, 'anything')}`), true);
  // Far more hiccups than the list holds: the rest are counted, not kept.
  const many = sessionsOf([line(0, 'CLIENT CONNECTED'), ...Array.from({ length: 50 }, (_, i) => line(5 + i * 2, ...AGAIN)), line(150, ...AGAIN), line(150.02, ...AGAIN), line(150.05, ...AGAIN), line(200, 'CLIENT DISCONNECTED')]).done[0];
  assert.equal(many.hiccups.length, 40); assert.equal(many.more, 11); // the three close together at the end are one more, not three
});

const tmp = () => mkdtempSync(join(tmpdir(), 'netmon-stream-'));
const put = (file, lines, mtimeMin) => { writeFileSync(file, lines.map((l) => `${l}\r\n`).join('')); if (mtimeMin !== undefined) utimesSync(file, new Date(at(mtimeMin)), new Date(at(mtimeMin))); };
const add = (file, lines) => appendFileSync(file, lines.map((l) => `${l}\r\n`).join(''));
const brief = (tail) => tail.sessions().map((s) => [s.start, s.end, s.how, s.hiccups.length]);

test('a folder of logs: the newest is followed, an older one is gone through once, and a rolled log loses no line', () => {
  const dir = tmp(); let now = at(100);
  try {
    const old = join(dir, 'host-20260131-190000-000.log'); const cur = join(dir, 'host-20260131-195500-000.log');
    put(old, [line(-60, BANNER), line(-50, 'CLIENT CONNECTED'), line(-20, 'CLIENT DISCONNECTED')], -19);
    put(cur, [`\uFEFF${line(-5, BANNER)}`, line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 11);
    appendFileSync(cur, line(20, ...AGAIN).slice(0, 40)); // the host is in the middle of writing this line: it waits for its end
    writeFileSync(join(dir, 'notes.txt'), 'not a log\n');
    const tail = createStreamTail({ path: dir, now: () => now });
    tail.read();
    assert.equal(tail.note(), null);
    assert.deepEqual(brief(tail), [[at(-50), at(-20), 'left', 0], [at(0), null, null, 1]]);
    tail.read(); assert.deepEqual(brief(tail), [[at(-50), at(-20), 'left', 0], [at(0), null, null, 1]]); // nothing added, nothing changes
    // The host rolls its log: the file gets a number and a new one takes its name. The lines written just before the roll are still read.
    add(cur, [line(20, ...AGAIN).slice(40), line(40, ...AGAIN)]);
    renameSync(cur, `${cur}.1`); utimesSync(`${cur}.1`, new Date(at(41)), new Date(at(41)));
    put(cur, [line(42, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60);
    tail.read();
    assert.deepEqual(tail.sessions().map((s) => [s.end, s.how, s.hiccups.map((h) => h.ts)]), [[at(-20), 'left', []], [at(60), 'left', [at(10), at(20), at(40), at(42)]]]);
    // A later start carries on from what was saved: nothing is read twice, and a session still going is picked up where it was.
    add(cur, [line(70, 'CLIENT CONNECTED'), line(80, ...AGAIN)]); tail.read();
    const kept = JSON.parse(JSON.stringify(tail.state()));
    assert.doesNotMatch(JSON.stringify(kept), /type|IDX|CLIENT|Debug|Info|2026-/); assert.match(kept.cur.head, /^[0-9a-f]{16}$/); // none of the log's words are saved, only times, kinds and a mark of how the file begins
    now = at(102); add(cur, [line(101, 'CLIENT DISCONNECTED')]);
    let bytes = 0; const io = { ...fs, readSync: (fd, buf, off, len, pos) => { bytes += len; return fs.readSync(fd, buf, off, len, pos); } };
    const next = createStreamTail({ path: dir, now: () => now, kept, io }); next.read();
    assert.deepEqual(brief(next).slice(1), [[at(0), at(60), 'left', 4], [at(70), at(101), 'left', 1]]);
    assert.ok(bytes < 200, `${bytes} bytes read`); // only the one new line, not the files again
    // After a long stop what was open cannot be trusted: the files are gone through again, and nothing is listed twice.
    const saved = JSON.parse(JSON.stringify(next.state())); now = at(102) + STALE_MS + 1;
    const late = createStreamTail({ path: dir, now: () => now, kept: saved }); late.read();
    assert.deepEqual(brief(late), brief(next));
    // Sessions older than the history is kept for are dropped.
    now = at(0) + 40 * 86400e3; late.read(); assert.deepEqual(brief(late), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('one log file: read from where the last read stopped, and from the top again when the host starts it afresh', () => {
  const dir = tmp(); const file = join(dir, 'sunshine.log'); const now = () => at(300);
  try {
    const none = createStreamTail({ path: file, now }); none.read();
    assert.equal(none.note(), "The streaming host's log is not where streamReport.log says."); assert.deepEqual(none.sessions(), []);
    put(file, [line(-5, BANNER), line(0, 'CLIENT CONNECTED'), line(30, 'Opus initialized: 48 kHz')]);
    const tail = createStreamTail({ path: file, now }); tail.read();
    assert.deepEqual(brief(tail), [[at(0), null, null, 0]]);
    const stopped = JSON.parse(JSON.stringify(tail.state()));
    // The host starts again and writes a new log over the old one, already longer than where the last read stopped.
    put(file, [line(100, BANNER), ...Array.from({ length: 12 }, (_, i) => line(100.1 + i / 100, 'Creating encoder [hevc_nvenc]')), line(110, 'CLIENT CONNECTED'), line(150, 'CLIENT DISCONNECTED')]);
    tail.read();
    assert.deepEqual(brief(tail), [[at(0), at(30), 'host', 0], [at(110), at(150), 'left', 0]]);
    // The monitor was stopped for hours with a session on, and the host has started its log afresh since: the session is still listed, its end not known.
    const back = createStreamTail({ path: file, now: () => at(300) + STALE_MS + 1, kept: stopped }); back.read();
    assert.deepEqual(brief(back), [[at(0), at(30), null, 0], [at(110), at(150), 'left', 0]]);
    // Stopped a second time before that: the session is still one line.
    const twice = createStreamTail({ path: file, now: () => at(300) + STALE_MS + 1, kept: { ...stopped, done: [{ start: at(0), end: at(20), how: null, detail: false, hiccups: [], more: 0 }] } }); twice.read();
    assert.deepEqual(brief(twice), brief(back));
    // A file of something else says so, once enough lines have gone by.
    put(file, Array.from({ length: 30 }, (_, i) => `20:25:${pad(i)} Reply from 192.168.50.1: bytes=32 time=8ms TTL=57`));
    const wrong = createStreamTail({ path: file, now }); wrong.read();
    assert.match(wrong.note(), /none of them looks like a streaming host's log/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('not read for hours (the card was switched off, or the PC slept): the logs are gone through again, so two sessions are never told as one', () => {
  const dir = tmp(); let now = at(100);
  try {
    const f = join(dir, 'host.log');
    put(f, [line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 10);
    const tail = createStreamTail({ path: dir, now: () => now }); tail.read();
    assert.deepEqual(brief(tail), [[at(0), null, null, 1]]);
    // Meanwhile the host rolled its log twice, and the first session's end is in the file in between.
    renameSync(f, `${f}.1`); utimesSync(`${f}.1`, new Date(at(11)), new Date(at(11)));
    put(`${f}.2`, [line(30, 'CLIENT DISCONNECTED'), line(60, 'CLIENT CONNECTED')], 61);
    put(f, [line(90, ...AGAIN), line(120, 'CLIENT DISCONNECTED')], 120);
    now = at(800);
    assert.deepEqual(brief(tail), []); // what was on then is not shown as still going
    tail.read();
    assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 1], [at(60), at(120), 'left', 1]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('another log written in turns in the same folder does not send the reader back to the top of the host\'s', () => {
  const dir = tmp(); let bytes = 0;
  try {
    const host = join(dir, 'host.log'); const other = join(dir, 'helper.log'); const touch = (f, min) => utimesSync(f, new Date(at(min)), new Date(at(min)));
    put(host, [line(-5, BANNER), ...Array.from({ length: 20 }, (_, i) => line(-4 + i / 100, 'Creating encoder [hevc_nvenc]')), line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 10); put(other, [line(1, 'A helper started')], 1);
    const io = { ...fs, readSync: (fd, buf, off, len, pos) => { bytes += len; return fs.readSync(fd, buf, off, len, pos); } };
    const tail = createStreamTail({ path: dir, now: () => at(100), io }); tail.read();
    add(other, [line(11, 'A helper wrote')]); touch(other, 11); tail.read(); // the other file is the one written to last
    bytes = 0; add(host, [line(20, ...AGAIN)]); touch(host, 20); tail.read(); // and now the host's again: only its new line is read
    assert.ok(bytes < 400, `${bytes} bytes read`); assert.deepEqual(brief(tail), [[at(0), null, null, 2]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a log far longer than one read takes: only its last 2 MB is read, and the session there is found', () => {
  const dir = tmp(); const file = join(dir, 'sunshine.log'); let most = 0;
  try {
    writeFileSync(file, `${line(-600, 'Creating encoder [hevc_nvenc]')}\r\n`.repeat(45000)); // about 2.7 MB
    add(file, [line(0, 'CLIENT CONNECTED'), line(30, 'CLIENT DISCONNECTED')]);
    const io = { ...fs, readSync: (fd, buf, off, len, pos) => { most = Math.max(most, len); return fs.readSync(fd, buf, off, len, pos); } };
    const tail = createStreamTail({ path: file, now: () => at(300), io }); tail.read();
    assert.equal(most, 2 * 1024 * 1024); assert.equal(tail.note(), null);
    assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 0]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('each hiccup is held against the ping log: lost pings, a slow minute, nothing seen, not watched, too new, and the PC itself', () => {
  const now = at(120); const slot = (min) => Math.floor(at(min) / MIN) * MIN;
  const h = (min, kind = 'lost', n = 1, toMin = min) => ({ ts: at(min), to: at(toMin), kind, n });
  const sessions = [{ start: at(0), end: null, how: null, detail: true, more: 0, hiccups: [h(10.2), h(20.5), h(30.5), h(40.5), h(50, 'send'), h(60, 'screen'), h(70.5, 'lost', 5, 73.5), h(100, 'lost', 3, 119), h(119)] },
    { start: at(-300), end: at(-200), how: 'left', detail: false, more: 2, hiccups: [] }];
  const ping = [{ ts: slot(10), down: 57, up: 3 }, { ts: slot(9), down: 59, up: 1 }, { ts: slot(20), down: 60, up: 0 }, { ts: slot(30), down: 60, up: 0 }, { ts: slot(40), down: 0, up: 0 }, { ts: slot(70), down: 60, up: 0 }, { ts: slot(73), down: 58, up: 2 }];
  const pingms = [{ ts: slot(20), down: 140, up: 600 }, { ts: slot(30), down: 9, up: 30 }];
  const r = streamReport(sessions, { ping, pingms, now });
  assert.deepEqual(r.sessions.map((s) => s.start), [at(0), at(-300)]); // newest first
  assert.deepEqual(r.sessions[0].hiccups, [
    { ts: at(10.2), kind: 'lost', n: 1, cause: 'network', lost: 4, slow: false }, // its own minute, and the one before it that is only 12 seconds away
    { ts: at(20.5), kind: 'lost', n: 1, cause: 'network', lost: 0, slow: true },
    { ts: at(30.5), kind: 'lost', n: 1, cause: 'unknown' },
    { ts: at(40.5), kind: 'lost', n: 1, cause: 'unwatched' }, // a minute with no ping answered or lost was not being watched
    { ts: at(50), kind: 'send', n: 1, cause: 'pc' }, { ts: at(60), kind: 'screen', n: 1, cause: 'pc' },
    { ts: at(70.5), kind: 'lost', n: 5, cause: 'network', lost: 2, slow: false }, // one that went on for minutes is held against every minute of it
    { ts: at(100), kind: 'lost', n: 3, cause: null }, // still going two minutes ago: not judged from its first minute
    { ts: at(119), kind: 'lost', n: 1, cause: null }, // the ping log's minute for it is not in yet
  ]);
  assert.equal(WAIT_MS, 3 * MIN);
  assert.deepEqual(r.sessions[1], { start: at(-300), end: at(-200), how: 'left', detail: false, more: 2, hiccups: [] });
  assert.deepEqual(streamReport([], { now }), { sessions: [] });
});

test('the page draws one line for each session on Activity, says when a cause is not known, and folds the times away', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const { loadPage } = await import('./helpers/page.js');
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime(); const H = 3600e3;
  const open = async (streamReport, prefs = {}) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
    assert.equal(snap.streamReport.sample, true); // the sample house has a made-up card of its own
    if (streamReport) snap.streamReport = streamReport; else delete snap.streamReport;
    return loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain', ...prefs }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  };
  const card = (page) => (page.html().match(/<section class="card stream">.*?<\/section>/) || [''])[0];
  assert.equal(card(await open(null)), '');
  assert.match(card(await open({ sessions: [] })), /<p class="muted" style="margin:0">No streaming session in the log yet\.<\/p>/);
  assert.match(card(await open({ sessions: [], note: 'The log is not there.' })), /<p class="muted" style="margin:0">The log is not there\.<\/p>/);
  const hic = (h, kind, cause, more = {}) => ({ ts: NOON - h * H, kind, n: 1, cause, ...more });
  const row = (from, to, how, hiccups = [], more = {}) => ({ start: NOON - from * H, end: to === null ? null : NOON - to * H, how, detail: true, more: 0, hiccups, ...more });
  const report = { sessions: [
    row(1, null, null, [hic(0.5, 'lost', 'unknown'), hic(0.01, 'lost', null)]),
    row(27, 25, 'left'),
    row(30, 29, 'lost', [hic(29.5, 'lost', 'network', { lost: 12, slow: false })]),
    row(52, 50, 'host', [hic(51.5, 'lost', 'network', { lost: 0, slow: true }), hic(51.2, 'lost', 'unwatched'), hic(51, 'send', 'pc'), hic(50.5, 'screen', 'pc')], { more: 3 }),
    row(76, 75, 'left', [], { detail: false }),
    row(100, 99, 'left'),
  ] };
  const page = await open(report); const c = () => card(page);
  assert.match(c(), /<h2><span>Stream report card<\/span><span class="sev gl">.*?On now, 2 hiccups<\/span><\/h2>/);
  assert.match(c(), /<b>Today, 11:00\s?AM<\/b><small style="white-space:normal">On now\. 2 hiccups: 1 with no cause found, 1 still being checked\.<\/small><\/span><span class="num">60 minutes<\/span>/);
  assert.match(c(), /<b>Yesterday, 9:00\s?AM<\/b><small style="white-space:normal">Smooth: no hiccups\.<\/small><\/span><span class="num">2 hours<\/span>/);
  assert.match(c(), /1 hiccup, while the ping log lost pings or ran slow\. It was cut off: the device watching stopped answering\./);
  assert.match(c(), /7 hiccups: 1 while the ping log lost pings or ran slow, 1 with no ping log to check against, 1 when this computer could not send, 1 when this computer&#39;s screen capture stumbled, 3 more not listed\. It was ended on this computer: the game was closed or the streaming host stopped\./);
  assert.match(c(), /No trouble in the log\./); assert.match(c(), /only notes the picture being asked for again when the streaming host&#39;s log level is Debug/);
  assert.equal(c().split('class="li"').length - 1, 5); assert.match(c(), /Show all 6/); assert.ok(!c().includes('muted streamtimes'));
  page.click({ tbl: 'allstream' }); assert.equal(c().split('class="li"').length - 1, 6);
  page.click({ tbl: 'streamtimes' });
  assert.match(c(), /<p class="small muted streamtimes">11:30\s?AM: cause not known, the ping log lost nothing · 11:59\s?AM: still being checked<\/p>/);
  assert.match(c(), /the ping log lost 12 pings<\/p>/); assert.match(c(), /pings ran slow · [\d:]+\s?AM: cause not known, no ping log covers it · [\d:]+\s?AM: this computer could not send · [\d:]+\s?AM: this computer&#39;s screen capture stumbled<\/p>/);
  assert.doesNotMatch(c(), /undefined|NaN|\[object/);
  // A finished session with hiccups leads the heading with their count, and a quiet one says so; the card can be hidden like any other.
  assert.match(card(await open({ sessions: report.sessions.slice(2) })), /<span class="sev gl">.*?1 hiccup last time<\/span>/);
  assert.match(card(await open({ sessions: report.sessions.slice(1) })), /<span class="sev gl">.*?Last one smooth<\/span>/);
  // One that was cut off is not called smooth, and a hiccup counted several times says so.
  const lost = card(await open({ sessions: [row(30, 29, 'lost')] }));
  assert.match(lost, /Last one cut off<\/span>/); assert.match(lost, /No hiccups\. It was cut off/); assert.doesNotMatch(lost, /[Ss]mooth/);
  const odd = await open({ sessions: [row(30, 29, 'left', [hic(29.5, 'lost', 'unknown', { n: 3 })])] }); odd.click({ tbl: 'streamtimes' });
  assert.match(card(odd), /1 hiccup, with no cause found\./); assert.match(card(odd), /AM \(3 times\): cause not known, the ping log lost nothing<\/p>/);
  // One whose end the log never showed is not called smooth either.
  const open2 = card(await open({ sessions: [row(30, 29, null)] }));
  assert.match(open2, /No hiccups seen\. The log does not show how it ended, so it may have run longer\./); assert.doesNotMatch(open2, /[Ss]mooth/);
  // Hiccups that all have the one cause say it once.
  const same = card(await open({ sessions: [row(30, 29, 'left', [hic(29.8, 'lost', 'unknown'), hic(29.5, 'lost', 'unknown'), hic(29.2, 'lost', 'unknown')]), row(40, 39, 'left', [hic(39.8, 'send', 'pc'), hic(39.5, 'send', 'pc')])] }));
  assert.match(same, /3 hiccups, all with no cause found\./); assert.match(same, /2 hiccups, both when this computer could not send\./);
  // The times button is only offered when a row in view has hiccups.
  const far = await open({ sessions: [...Array.from({ length: 5 }, (_, i) => row(10 + i * 3, 9 + i * 3, 'left')), row(52, 50, 'left', [hic(51, 'lost', 'unknown')])] });
  assert.ok(!card(far).includes('data-tbl="streamtimes"')); far.click({ tbl: 'allstream' }); assert.ok(card(far).includes('data-tbl="streamtimes"'));
  assert.equal(card(await open(report, { cards: { stream: false } })), '');
});

test('in the app: off without a place for the log, read once a minute with one, and off at once when the part is switched off', async () => {
  const { createApp } = await import('../src/app.js'); const { Store } = await import('../src/store.js'); const { DEFAULTS } = await import('../src/config.js');
  const { PARTS, partPatch, pageSwitches } = await import('../src/setup-steps.js');
  const build = (extra, sources = {}) => {
    const home = tmp(); let now = at(120);
    const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false }, ...extra });
    const store = new Store();
    return { home, store, config, set: (t) => { now = t; }, app: createApp({ config, store, now: () => now, sources, secrets: { read: () => null, has: () => false } }) };
  };
  assert.deepEqual(DEFAULTS.streamReport, { log: '', enabled: true });
  const part = PARTS.find((p) => p.id === 'stream-report'); assert.equal(part.live, true); assert.deepEqual(partPatch(part, false), { streamReport: { enabled: false } });
  const off = build({});
  try { await off.app.start(); assert.equal('streamReport' in off.app.snapshot(), false); } finally { await off.app.stop(); rmSync(off.home, { recursive: true, force: true }); }
  // A real folder: the log is read at the start, the session rides on the snapshot, and what was read is saved for the next start.
  const dir = tmp(); put(join(dir, 'sunshine.log'), [line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN), line(60, 'CLIENT DISCONNECTED')]);
  const real = build({ streamReport: { log: dir, enabled: true } });
  try {
    real.store.putSample(Math.floor(at(10) / MIN) * MIN, 'ping', 55, 5);
    await real.app.start();
    assert.deepEqual(real.app.snapshot().streamReport, { sessions: [{ start: at(0), end: at(60), how: 'left', detail: true, more: 0, hiccups: [{ ts: at(10), kind: 'lost', n: 1, cause: 'network', lost: 5, slow: false }] }] });
    assert.equal(real.store.get('streamReport').done.length, 1);
    // Switched off while running (the page's switch changes the running settings): not read again, and off the page at once.
    add(join(dir, 'sunshine.log'), [line(70, 'CLIENT CONNECTED')]);
    const sw = pageSwitches({ config: Object.assign(real.config, { pageSwitches: true }), load: () => real.config, save() {} });
    sw.set('stream-report', false); real.set(at(122)); real.app.streamReportStep();
    assert.equal('streamReport' in real.app.snapshot(), false);
    sw.set('stream-report', true); real.app.streamReportStep();
    assert.deepEqual(real.app.snapshot().streamReport.sessions.map((s) => s.end), [null, at(60)]);
    // The next start takes up what was saved: the host has started its log afresh, and the earlier session is still listed.
    const saved = real.store.get('streamReport'); put(join(dir, 'sunshine.log'), [line(123, BANNER)]);
    const later = build({ streamReport: { log: dir, enabled: true } }); later.store.set('streamReport', saved); later.set(at(124));
    try { await later.app.start(); assert.deepEqual(later.app.snapshot().streamReport.sessions.map((s) => [s.start, s.end]), [[at(0), at(60)]]); } finally { await later.app.stop(); rmSync(later.home, { recursive: true, force: true }); }
  } finally { await real.app.stop(); rmSync(real.home, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
  // Why nothing can be read goes to the page, with or without sessions.
  let why = 'The log is not there.'; let list = [];
  const noted = build({}, { streamTail: { read() {}, sessions: () => list, note: () => why } });
  try {
    await noted.app.start();
    assert.deepEqual(noted.app.snapshot().streamReport, { sessions: [], note: why });
    list = [{ start: at(0), end: at(60), how: 'left', detail: true, more: 0, hiccups: [] }]; noted.app.streamReportStep();
    assert.equal(noted.app.snapshot().streamReport.note, why); assert.equal(noted.app.snapshot().streamReport.sessions.length, 1);
    why = null; assert.equal('note' in noted.app.snapshot().streamReport, false);
  } finally { await noted.app.stop(); rmSync(noted.home, { recursive: true, force: true }); }
});

test('the sample page shows the card, and nothing in it is a real name or address', async () => {
  const { streamReportSample } = await import('../src/sources/demo.js');
  const r = streamReportSample(at(0));
  assert.equal(r.sample, true); assert.equal(r.sessions[0].end, null); assert.ok(r.sessions.length > 5);
  assert.ok(r.sessions.every((s, i) => i === 0 || s.start < r.sessions[i - 1].start)); // newest first, as the monitor sends them
  assert.deepEqual([...new Set(r.sessions.flatMap((s) => s.hiccups.map((h) => h.cause)))].sort(), ['network', 'pc', 'unknown']);
});
