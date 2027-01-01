import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync, writeFileSync, appendFileSync, renameSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSessionReader, createStreamTail, streamReport, STALE_MS, WAIT_MS, RETUNE_MS, READ_MS, LEFT_MS, BUSY_MS, BUSIER } from '../src/stream-report.js';
import { stripTags } from './helpers/tags.js';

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
  // Past the list each kind is still counted by itself, as in it: this computer failing to send beside lost picture data is two hiccups, and a sign of one kind does not hide the next of the other.
  const sec = (x) => x / 60; const SEND = ['WSASendMsg() failed: 10035', 'Warning']; const full = Array.from({ length: 40 }, (_, i) => 5 + i * 2);
  const both = sessionsOf([line(0, 'CLIENT CONNECTED'), ...full.map((m) => line(m, ...AGAIN)), line(100, ...SEND), line(100 + sec(10), ...AGAIN), line(100 + sec(40), ...SEND), line(100 + sec(80), ...AGAIN), line(200, 'CLIENT DISCONNECTED')]).done[0];
  assert.equal(both.hiccups.length, 40); assert.equal(both.more, 3);
  const run = sessionsOf([line(0, 'CLIENT CONNECTED'), ...full.map((m) => line(m, ...AGAIN)), ...Array.from({ length: 7 }, (_, i) => line(100 + sec(30 * i), ...AGAIN)), line(200, 'CLIENT DISCONNECTED')]).done[0];
  assert.equal(run.more, 1); // seven signs half a minute apart are one hiccup past the list, as they are in it
  // An open session saved by an earlier run held one time for every kind: it is taken up without a stumble.
  const old = createSessionReader({ open: { start: at(0), detail: true, more: 1, over: at(100), hiccups: full.map((m) => ({ ts: at(m), to: at(m), kind: 'lost', n: 1 })) }, last: at(100) });
  old.feed(line(100 + sec(10), ...SEND)); old.feed(line(200, 'CLIENT DISCONNECTED')); assert.equal(old.take()[0].more, 2);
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

test('a log rolled twice between two reads: the file in between is read too, and of more files than one read takes the oldest are let go', () => {
  const dir = tmp(); let now = at(100);
  try {
    const f = join(dir, 'host.log');
    put(f, [line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 10);
    const tail = createStreamTail({ path: dir, now: () => now }); tail.read();
    renameSync(f, `${f}.1`); utimesSync(`${f}.1`, new Date(at(11)), new Date(at(11)));
    put(`${f}.2`, [line(30, 'CLIENT DISCONNECTED'), line(60, 'CLIENT CONNECTED')], 61);
    put(f, [line(90, ...AGAIN), line(120, 'CLIENT DISCONNECTED')], 120);
    now = at(101); tail.read(); // a minute later, not hours: the file being followed is still the one to go on from
    assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 1], [at(60), at(120), 'left', 1]]);
    // Ten more files by the next read: the newest eight are gone through, as on a first read.
    for (let i = 0; i < 10; i++) put(join(dir, `later-${i}.log`), [line(200 + i * 10, 'CLIENT CONNECTED'), line(205 + i * 10, 'CLIENT DISCONNECTED')], 206 + i * 10);
    now = at(102); tail.read();
    assert.deepEqual(tail.sessions().map((x) => x.start).filter((t) => t >= at(200)), Array.from({ length: 8 }, (_, i) => at(220 + i * 10)));
    const first = createStreamTail({ path: dir, now: () => now }); first.read(); assert.deepEqual(first.sessions().map((x) => x.start), Array.from({ length: 8 }, (_, i) => at(220 + i * 10))); // thirteen files there: a first read takes the newest eight too
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('taken up from what was saved: only what was written after the file being followed is read, and a file that cannot be opened is passed over', () => {
  // An older log already told, and the host's log with a session going. What is saved then is taken up a few minutes later, after the log `moved` on.
  const run = (moved, io = fs) => {
    const dir = tmp();
    try {
      const older = join(dir, 'older.log'); const host = join(dir, 'host.log');
      put(older, [line(-50, 'CLIENT CONNECTED'), line(-20, 'CLIENT DISCONNECTED')], -20); put(host, [line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 10);
      const tail = createStreamTail({ path: dir, now: () => at(100) }); tail.read(); const kept = JSON.parse(JSON.stringify(tail.state()));
      moved(dir, host);
      const next = createStreamTail({ path: dir, now: () => at(104), kept, io: typeof io === 'function' ? io(dir) : io }); next.read();
      return { sessions: brief(next), note: next.note() };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  const whole = [[at(-50), at(-20), 'left', 0], [at(0), at(60), 'left', 2]];
  // The log was rolled: the older file is not gone through again from its top (its "connected" would cut the session short).
  assert.deepEqual(run((dir, host) => { renameSync(host, `${host}.1`); utimesSync(`${host}.1`, new Date(at(11)), new Date(at(11))); put(host, [line(40, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60); }).sessions, whole);
  // The file being followed is gone altogether: the newest file is read, and nothing older again.
  assert.deepEqual(run((dir, host) => { put(join(dir, 'new.log'), [line(40, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60); rmSync(host); }).sessions, whole);
  // Another program's log, written to after the host's and held shut, does not stand between the reader and the host's new file.
  const shut = (dir) => ({ ...fs, openSync: (p, ...rest) => { if (p === join(dir, 'helper.log')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.openSync(p, ...rest); } });
  assert.deepEqual(run((dir, host) => { put(join(dir, 'helper.log'), [line(21, 'A helper wrote')], 21); renameSync(host, `${host}.1`); utimesSync(`${host}.1`, new Date(at(11)), new Date(at(11))); put(host, [line(40, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60); }, shut), { sessions: whole, note: null });
  // The newest file itself cannot be opened: that is said.
  const newest = (dir) => ({ ...fs, openSync: (p, ...rest) => { if (p === join(dir, 'host.log') && fs.statSync(p).mtimeMs > at(50)) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.openSync(p, ...rest); } });
  assert.equal(run((dir, host) => { renameSync(host, `${host}.1`); utimesSync(`${host}.1`, new Date(at(11)), new Date(at(11))); put(host, [line(40, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60); }, newest).note, "The streaming host's log could not be read.");
});

test('one log file that the host rolls into numbered copies beside it: the lines written just before the roll are not lost', () => {
  const dir = tmp(); const file = join(dir, 'sunshine.log'); let now = at(100);
  try {
    put(file, [line(-5, BANNER), line(0, 'CLIENT CONNECTED'), line(10, ...AGAIN)], 10);
    // Not its copies, so never read: a file kept by hand beside it, and another program's rolled log.
    ['sunshine.log.old', 'sunshine.log.1.bak', 'sunshine.log.bak2', 'sunshine.logs1', 'moonbeam.log.1'].forEach((n, i) => put(join(dir, n), [line(-900 + i * 100, 'CLIENT CONNECTED'), line(-850 + i * 100, 'CLIENT DISCONNECTED')], -850 + i * 100));
    const tail = createStreamTail({ path: file, now: () => now }); tail.read();
    assert.deepEqual(brief(tail), [[at(0), null, null, 1]]);
    // The copy's name is in another case than the setting's, as it can be on Windows, where a name opens whatever case it is typed in.
    const copy = join(dir, 'Sunshine.LOG.1'); add(file, [line(20, ...AGAIN)]); renameSync(file, copy); utimesSync(copy, new Date(at(21)), new Date(at(21)));
    put(file, [line(40, ...AGAIN), line(60, 'CLIENT DISCONNECTED')], 60);
    now = at(101); tail.read();
    assert.deepEqual(tail.sessions().map((x) => [x.start, x.end, x.how, x.hiccups.map((h) => h.ts)]), [[at(0), at(60), 'left', [at(10), at(20), at(40)]]]);
    // A first read goes through the copies as well, oldest first, so a session that began before the roll is told whole.
    const first = createStreamTail({ path: file, now: () => now }); first.read();
    assert.deepEqual(brief(first), [[at(0), at(60), 'left', 3]]);
    // A folder that cannot be listed (the file itself can be read): the file is still followed, only without its copies.
    const shut = createStreamTail({ path: file, now: () => now, io: { ...fs, readdirSync: () => { throw Object.assign(new Error('not allowed'), { code: 'EPERM' }); } } }); shut.read();
    assert.equal(shut.note(), null); assert.deepEqual(brief(shut), []); // the half of the session in this file has no beginning, so nothing is listed, and nothing is called unreadable
    add(file, [line(70, 'CLIENT CONNECTED'), line(80, 'CLIENT DISCONNECTED')]); shut.read(); assert.deepEqual(brief(shut), [[at(70), at(80), 'left', 0]]);
    const none = createStreamTail({ path: dir, now: () => now, io: { ...fs, readdirSync: () => { throw Object.assign(new Error('not allowed'), { code: 'EPERM' }); } } }); none.read();
    assert.equal(none.note(), "The streaming host's log could not be read."); // the folder itself: that is not "nothing there"
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('with no log left in the folder the card says so, and what was kept still ages out', () => {
  const dir = tmp(); let now = at(100);
  try {
    const f = join(dir, 'host.log'); put(f, [line(0, 'CLIENT CONNECTED'), line(30, 'CLIENT DISCONNECTED')], 30);
    const tail = createStreamTail({ path: dir, now: () => now, keepMs: 86400e3 }); tail.read();
    assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 0]]);
    rmSync(f); now = at(105); tail.read();
    assert.equal(tail.note(), "The streaming host's log is not where streamReport.log says."); assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 0]]); // not yet older than what is kept
    now = at(30) + 86400e3 + 1; tail.read(); assert.deepEqual(brief(tail), []);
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

test('a log that cannot be read is no reading: a session is not "on now" for ever, and a newer log is reached past one held shut', () => {
  const dir = tmp(); let now = at(20);
  try {
    const f = join(dir, 'host.log'); put(f, [line(0, 'CLIENT CONNECTED'), line(20, ...AGAIN)], 20);
    const tail = createStreamTail({ path: dir, now: () => now }); tail.read(); assert.deepEqual(brief(tail), [[at(0), null, null, 1]]);
    rmSync(f); for (let m = 21; m <= 40; m++) { now = at(m); tail.read(); }
    assert.deepEqual(brief(tail), [[at(0), at(20), null, 1]]); assert.match(tail.note(), /not where/); // over, with its end not known
    put(f, [line(0, 'CLIENT CONNECTED'), line(20, ...AGAIN), line(25, 'CLIENT DISCONNECTED')], 41); now = at(42); tail.read();
    assert.deepEqual(brief(tail), [[at(0), at(25), 'left', 1]]); assert.equal(tail.note(), null); // back again: gone through from its top
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const two = tmp();
  try {
    const f = join(two, 'host.log'); let shut = false; const io = { ...fs, openSync: (p, ...rest) => { if (shut && p === `${f}.1`) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return fs.openSync(p, ...rest); } };
    put(f, [line(0, 'CLIENT CONNECTED')], 0); now = at(5); const tail = createStreamTail({ path: two, now: () => now, io }); tail.read();
    renameSync(f, `${f}.1`); shut = true; put(f, [line(60, 'CLIENT CONNECTED'), line(120, 'CLIENT DISCONNECTED')], 120);
    for (let m = 121; m <= 135; m++) { now = at(m); tail.read(); }
    assert.deepEqual(brief(tail), [[at(60), at(120), 'left', 0]]); assert.equal(tail.note(), null);
  } finally { rmSync(two, { recursive: true, force: true }); }
});

test('a try that never began is over at once, also in a log that notes no more than that', () => {
  const { done, open } = sessionsOf([line(0, 'CLIENT CONNECTED'), line(0.2, 'Initial Ping Timeout', 'Error'), line(599.9, 'Creating a virtual display'), line(600, 'CLIENT CONNECTED'), line(630, 'CLIENT DISCONNECTED')]);
  assert.deepEqual(done.map((s) => [s.start, s.end, s.how]), [[at(600), at(630), 'left']]); assert.equal(open, null);
  // an hour into a session it is another device that failed to join: the one playing goes on
  const two = sessionsOf([line(0, 'CLIENT CONNECTED'), line(60, 'Initial Ping Timeout', 'Error'), line(90, ...AGAIN), line(120, 'CLIENT DISCONNECTED')]).done;
  assert.deepEqual(two.map((s) => [s.start, s.end, s.how, s.hiccups.length]), [[at(0), at(120), 'left', 1]]);
});

test('the PC put to sleep in mid-session: the session ended then, not when the PC woke up and the host noticed', () => {
  const night = (last, from = 60, wake = 540) => {
    const dir = tmp(); let now = at(from);
    try {
      const f = join(dir, 'host.log'); put(f, [line(0, 'CLIENT CONNECTED'), line(30, ...AGAIN), line(from - 0.5, ...AGAIN)], from);
      const tail = createStreamTail({ path: dir, now: () => now }); tail.read();
      add(f, last); now = at(wake); tail.read(); return brief(tail);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(night([line(539.9, ...AGAIN), line(540.1, '192.0.2.9: Ping Timeout')]), [[at(0), at(60), 'lost', 2]]); // what the host stumbled over on waking is not a hiccup
  assert.deepEqual(night([line(61, '192.0.2.9: Ping Timeout')]), [[at(0), at(61), 'lost', 2]]); // cut off long before: it keeps its own end
  assert.deepEqual(night([line(540, 'CLIENT DISCONNECTED')]), [[at(0), at(540), 'left', 2]]); // the device was there to say goodbye, so it was no sleep
  assert.deepEqual(night([line(300, ...AGAIN), line(540, '192.0.2.9: Ping Timeout')]), [[at(0), at(540), 'lost', 3]]); // the host wrote in the middle of it: the PC was awake, and only the card was switched off
  assert.deepEqual(night([line(300, ...AGAIN), line(539, 'Process terminated')]), [[at(0), at(539), 'host', 3]]); // only the card was switched off, and the game was closed as it came back on
});

test('a session cut off by sleep keeps its end when the log is gone through again, and when the PC sleeps in another', () => {
  const dir = tmp(); let now = at(60);
  try {
    const f = join(dir, 'host.log'); put(f, [line(0, 'CLIENT CONNECTED'), line(59, ...AGAIN)], 60);
    let tail = createStreamTail({ path: dir, now: () => now }); tail.read();
    add(f, [line(540, '192.0.2.9: Ping Timeout')]); now = at(541); tail.read(); const first = [at(0), at(60), 'lost', 1]; assert.deepEqual(brief(tail), [first]);
    const kept = JSON.parse(JSON.stringify(tail.state()));
    now = at(560); const later = createStreamTail({ path: dir, now: () => now, kept }); later.read(); assert.deepEqual(brief(later), [first]); // the monitor off for longer than it can be followed on from
    add(f, [line(600, 'CLIENT CONNECTED')]); now = at(620); tail.read(); add(f, [line(900, '192.0.2.9: Ping Timeout')]); now = at(900.5); tail.read();
    assert.deepEqual(brief(tail), [first, [at(600), at(620), 'lost', 0]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the log\'s place changed in the settings: the new place is gone through in full, and nothing is carried over from the old one', () => {
  const a = tmp(); const b = tmp(); const now = at(500);
  try {
    put(join(a, 'host.log'), [line(400, 'CLIENT CONNECTED'), line(450, ...AGAIN)], 450);
    for (let i = 0; i < 3; i++) put(join(b, `host-${i}.log`), [line(i * 100, BANNER), line(i * 100 + 1, 'CLIENT CONNECTED'), line(i * 100 + 31, 'CLIENT DISCONNECTED')], i * 100 + 31);
    const old = createStreamTail({ path: a, now: () => now }); old.read(); const kept = JSON.parse(JSON.stringify(old.state()));
    const starts = (from) => { const tail = createStreamTail({ path: b, now: () => at(502), kept: from }); tail.read(); return tail.sessions().map((s) => [s.start, s.end]); };
    assert.deepEqual(starts(kept), [[at(1), at(31)], [at(101), at(131)], [at(201), at(231)], [at(400), at(450)]]);
    const { path, ...before } = kept; assert.equal(path, a); const same = createStreamTail({ path: a, now: () => at(502), kept: before }); same.read(); assert.deepEqual(brief(same), [[at(400), null, null, 1]]); // saved by a monitor from before the place was noted: carried on
  } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
});

test('a folder with hundreds of rolled copies: the log being written is still the one followed', () => {
  const dir = tmp();
  try {
    const f = join(dir, 'host.log'); for (let i = 1; i <= 230; i++) put(`${f}.${i}`, [line(-1000 + i, 'a line')], -1000 + i);
    put(f, [line(0, 'CLIENT CONNECTED'), line(30, 'CLIENT DISCONNECTED')], 30);
    const tail = createStreamTail({ path: dir, now: () => at(40) }); tail.read(); assert.deepEqual(brief(tail), [[at(0), at(30), 'left', 0]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the night the clocks go back has an hour twice: a session over it keeps its length and its hiccups', (t) => {
  const was = process.env.TZ; process.env.TZ = 'America/Chicago'; t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
  const one = Date.UTC(2027, 10, 7, 6, 0); const hour = (ms) => new Date(ms).getHours(); if (hour(one) !== 1 || hour(one + 60 * MIN) !== 1) { t.skip('this computer cannot take another time zone for a test'); return; }
  const l = (min, msg, level = 'Info') => `${stamp(one + min * MIN)}: ${level}: ${msg}`; const told = (lines) => sessionsOf(lines).done.map((s) => [(s.start - one) / MIN, (s.end - one) / MIN, s.hiccups.map((h) => (h.ts - one) / MIN)]);
  assert.deepEqual(told([l(40, 'CLIENT CONNECTED'), l(50, ...AGAIN), l(59, ...AGAIN), l(80, ...AGAIN), l(95, 'CLIENT DISCONNECTED')]), [[40, 95, [50, 59, 80]]]);
  assert.deepEqual(told([l(-30, 'CLIENT CONNECTED'), l(30, ...AGAIN), l(100, ...AGAIN), l(150, 'CLIENT DISCONNECTED')]).map((x) => x.slice(0, 2)), [[-30, 150]]);
  // A log with few lines in it says nothing by its order, but what was added since the last read was written after that read.
  const dir = tmp(); let now = one + 75 * MIN;
  try {
    const f = join(dir, 'host.log'); writeFileSync(f, `${l(-60, 'CLIENT CONNECTED')}\r\n`); const tail = createStreamTail({ path: dir, now: () => now }); tail.read();
    appendFileSync(f, `${l(75.5, 'CLIENT DISCONNECTED')}\r\n`); now += MIN; tail.read(); assert.deepEqual(brief(tail), [[one - 60 * MIN, one + 75.5 * MIN, 'left', 0]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a cause is named only for what was seen: the minute itself watched, nothing from after the session, and no single reading for a long run', () => {
  const TV = 'm-020000000021'; const slot = (min) => Math.floor(at(min) / MIN) * MIN; const clean = (...m) => m.map((x) => ({ ts: slot(x), down: 60, up: 0 }));
  const judge = (hiccup, o, session = {}) => { const { cause, unwatched, wifi } = streamReport([{ start: at(0), end: at(60), how: 'left', detail: true, more: 0, ...session, hiccups: [{ kind: 'lost', n: 1, ...hiccup }] }], { watch: [TV], now: at(300), ...o }).sessions[0].hiccups[0]; return [cause, Boolean(unwatched), wifi ? wifi[0].signal : undefined]; };
  const read = (min, rssi) => ({ ts: at(min), id: TV, wired: false, rssi, linkMbps: 400 });
  // the ping log has the minute before but not the hiccup's own
  const h = { ts: slot(10) + 5e3, to: slot(10) + 5e3 };
  assert.deepEqual(judge(h, { ping: clean(9) }), ['unwatched', false, undefined]); assert.deepEqual(judge(h, { ping: clean(10) }), ['unknown', false, undefined]);
  assert.deepEqual(judge(h, { ping: clean(9), readings: [read(10, -80)] }), ['wifi', true, 'weak']); assert.deepEqual(judge(h, { ping: [{ ts: slot(9), down: 50, up: 10 }] }), ['network', false, undefined]);
  assert.deepEqual(judge({ ts: at(10), to: at(14) }, { ping: clean(10, 11, 12, 13) }), ['unwatched', false, undefined]); assert.deepEqual(judge({ ts: at(10), to: at(14) }, { ping: clean(10, 11, 12, 13, 14) }), ['unknown', false, undefined]);
  // switched off once the session was over: no clue. Cut off instead, leaving Wi-Fi just after the noted end can be the reason.
  const last = { ts: at(60) - 4e3, to: at(60) - 4e3 }; const off = { ping: clean(59, 60), readings: [read(59.5, -48)], events: [{ ts: at(60) + 8e3, kind: 'wifi-leave', device: TV }] };
  assert.equal(judge(last, off)[0], 'unknown'); assert.equal(judge(last, off, { how: 'host' })[0], 'unknown'); assert.equal(judge(last, off, { how: 'lost' })[0], 'wifi'); assert.equal(judge(last, off, { end: null, how: null })[0], 'wifi');
  // forty minutes of trouble: one weak reading, or leaving Wi-Fi far into it, does not explain it. Weak all along, or leaving as it began, does.
  const run = { ts: at(10), to: at(50) }; const ping = clean(...Array.from({ length: 43 }, (_, i) => 9 + i)); const steady = (rssi) => Array.from({ length: 41 }, (_, i) => read(10 + i, rssi)); const left = (min) => [{ ts: at(min), kind: 'wifi-leave', device: TV }];
  assert.deepEqual(judge(run, { ping, readings: steady(-50).concat(read(30.5, -80)) }), ['unknown', false, 'strong']); assert.deepEqual(judge(run, { ping, readings: steady(-80) }), ['wifi', false, 'weak']);
  assert.equal(judge(run, { ping, readings: steady(-50), events: left(45) })[0], 'unknown'); assert.equal(judge(run, { ping, readings: steady(-50), events: left(11) })[0], 'wifi');
  // two and a half minutes hold only two readings, and a good one stands on each side
  assert.deepEqual(judge({ ts: at(30.1), to: at(32.5) }, { ping: clean(29, 30, 31, 32, 33), readings: [read(30, -48), read(31, -82), read(32, -82), read(33, -48)] }), ['wifi', false, 'weak']);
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

test('the picture asked for again as the device watching changes the quality is not a hiccup, and one a few seconds later is', () => {
  const RETUNE = 'Client [Made-up tablet] set runtime bitrate to 57000 kbps (1 session(s))'; const sec = (s) => s / 60;
  const { done } = sessionsOf([line(0, 'CLIENT CONNECTED'), line(5, RETUNE), line(5 + sec(0.02), ...AGAIN), line(5 + sec(1.9), ...AGAIN), line(5 + sec(3), ...AGAIN),
    line(8, 'Bitrate change requested by [Made-up tablet] but no matching active session was found', 'Warning'), line(8 + sec(0.02), ...AGAIN), line(9, RETUNE), line(9 + sec(0.2), ...AGAIN), line(9 + sec(0.5), 'Capture restart request: source=made-up', 'Debug'), line(10, 'CLIENT DISCONNECTED')]);
  // Only the two the change does not explain, and the screen capture stumbling just after one: that is this computer's own doing, whatever was asked for.
  assert.deepEqual(done[0].hiccups, [{ ts: at(5 + sec(3)), to: at(5 + sec(3)), kind: 'lost', n: 1 }, { ts: at(8 + sec(0.02)), to: at(8 + sec(0.02)), kind: 'lost', n: 1 }, { ts: at(9 + sec(0.5)), to: at(9 + sec(0.5)), kind: 'screen', n: 1 }]);
  assert.equal(RETUNE_MS, 2000);
  // Only the whole picture asked for is the change's own doing: picture data reported lost, or the host slowing down for missing packets, is a hiccup even then.
  const { done: real } = sessionsOf([line(0, 'CLIENT CONNECTED'), line(5, RETUNE), line(5 + sec(0.5), 'type [IDX_INVALIDATE_REF_FRAMES]', 'Debug'), line(5 + sec(1), 'Adaptive video pacing: cut to 20000 kbps'), line(6, 'CLIENT DISCONNECTED')]);
  assert.deepEqual(real[0].hiccups, [{ ts: at(5 + sec(0.5)), to: at(5 + sec(1)), kind: 'lost', n: 2 }]);
  // Read in two goes, with what the first one remembered saved in between: the change is still known when the picture is asked for.
  const first = createSessionReader(); first.feed(line(0, 'CLIENT CONNECTED')); first.feed(line(5, RETUNE));
  const second = createSessionReader(JSON.parse(JSON.stringify({ open: first.open(), last: first.last() }))); second.feed(line(5 + sec(0.02), ...AGAIN)); second.feed(line(6, 'CLIENT DISCONNECTED'));
  assert.deepEqual(second.take()[0].hiccups, []);
});

// The lines that name the device watching, as one program built from Sunshine writes them: as a session is set up, and when the device changes the quality.
const setup = (min, name) => line(min, `createVirtualDisplay called: client_uid='00000000-0000-0000-0000-000000000000' client_name='${name}' hdr_profile='' width=1920`, 'Debug');
const resolving = (min, name) => line(min, `Resolving active virtual display device_id from guid=0 client_name='${name}'.`, 'Debug');

test('a session carries the name the device watching was paired under, and no other word of the log', () => {
  const who = (lines) => { const { done, open } = sessionsOf(lines); return [...done, ...(open ? [open] : [])].map((s) => s.who); };
  assert.deepEqual(who([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED')]), ['Den TV']);
  assert.deepEqual(who([setup(-0.2, 'Den TV'), resolving(-0.1, ''), line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED')]), ['Den TV']); // a line with the name left out does not clear it
  assert.deepEqual(who([setup(-0.2, ''), line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED')]), [undefined]); // the words after an empty name are not taken for one
  assert.deepEqual(who([resolving(-0.2, "Kids' tablet"), line(0, 'CLIENT CONNECTED')]), ["Kids' tablet"]); assert.deepEqual(who([setup(-0.2, "Kids' tablet"), line(0, 'CLIENT CONNECTED')]), ["Kids' tablet"]);
  // Noted more than a minute before the session began, it was for one that never did.
  assert.deepEqual(who([setup(-1, 'Den TV'), line(0, 'CLIENT CONNECTED')]), ['Den TV']); assert.deepEqual(who([setup(-1.01, 'Den TV'), line(0, 'CLIENT CONNECTED')]), [undefined]);
  // Changing the quality names it too, when nothing did before. The same words after it has left name nobody.
  assert.deepEqual(who([line(0, 'CLIENT CONNECTED'), line(5, 'Client [Den TV] set runtime bitrate to 20000 kbps'), line(20, 'CLIENT DISCONNECTED')]), ['Den TV']);
  assert.deepEqual(who([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(5, 'Client [Tablet] set runtime bitrate to 20000 kbps')]), ['Den TV']);
  assert.deepEqual(who([line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED'), line(20.1, 'Bitrate change requested by [Den TV] but no matching active session was found', 'Warning')]), [undefined]);
  // The next device being set up while one is still watching belongs to the next session, not to the one going.
  assert.deepEqual(who([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), setup(30, 'Tablet'), line(30.1, 'CLIENT CONNECTED')]), ['Den TV', 'Tablet']);
  assert.deepEqual(who([line(0, 'CLIENT CONNECTED'), setup(30, 'Tablet'), line(40, 'CLIENT DISCONNECTED')]), [undefined]);
  // A name is for one session: another device can join within the same minute, and the host notes no name for that.
  assert.deepEqual(who([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(0.3, 'CLIENT CONNECTED')]), [undefined]); assert.deepEqual(who([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(0.2, 'CLIENT DISCONNECTED'), resolving(0.3, 'Den TV'), line(0.4, 'CLIENT CONNECTED')]), ['Den TV']);
  assert.equal(who([setup(-0.2, 'x'.repeat(200)), line(0, 'CLIENT CONNECTED')])[0].length, 40);
  const saved = JSON.stringify(sessionsOf([setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED')]).done); assert.doesNotMatch(saved, /client_uid|0000-|hdr|createVirtual/);
});

test('the paired name is there after a restart, and what an earlier version saved without names is gone through again', () => {
  const dir = tmp(); const file = join(dir, 'host.log'); let now = at(36);
  try {
    writeFileSync(file, `${[setup(-0.2, 'Den TV'), line(0, 'CLIENT CONNECTED'), line(20, 'CLIENT DISCONNECTED'), setup(29.9, 'Tablet'), line(30, 'CLIENT CONNECTED'), line(35, 'Opus initialized: 48 kHz')].join('\n')}\n`);
    const first = createStreamTail({ path: file, now: () => now }); first.read(); const kept = JSON.parse(JSON.stringify(first.state()));
    assert.deepEqual(first.sessions().map((s) => [s.who, s.end]), [['Den TV', at(20)], ['Tablet', null]]);
    appendFileSync(file, `${line(38, 'CLIENT DISCONNECTED')}\n`); now = at(39);
    const next = createStreamTail({ path: file, now: () => now, kept }); next.read(); assert.deepEqual(next.sessions().map((s) => [s.who, s.end]), [['Den TV', at(20)], ['Tablet', at(38)]]);
    // Restarted between the line that names it and the one that begins the session: the name is still there.
    const half = join(dir, 'half.log'); writeFileSync(half, `${setup(35.9, 'Tablet')}\n`); const a = createStreamTail({ path: half, now: () => at(36) }); a.read(); appendFileSync(half, `${line(36.1, 'CLIENT CONNECTED')}\n`);
    const b = createStreamTail({ path: half, now: () => at(37), kept: JSON.parse(JSON.stringify(a.state())) }); b.read(); assert.equal(b.sessions()[0].who, 'Tablet'); rmSync(half);
    // Saved by a version that kept no names, a minute ago: not carried on from, so the names are found. A session whose log is gone stays as it was.
    const { v, ...old } = kept; const bare = ({ who, ...s }) => s; assert.ok(v);
    const before = { ...old, done: [{ ...bare(kept.done[0]), start: at(-500), end: at(-400) }, ...old.done.map(bare)], open: null };
    const again = createStreamTail({ path: file, now: () => now, kept: before }); again.read();
    assert.deepEqual(again.sessions().map((s) => [s.start, s.who, s.end]), [[at(-500), undefined, at(-400)], [at(0), 'Den TV', at(20)], [at(30), 'Tablet', at(38)]]);
    // Not read for hours with a session open: it is listed with its end not known, and with its name.
    rmSync(file); const lost = createStreamTail({ path: file, now: () => at(300), kept }); assert.deepEqual(lost.sessions().map((s) => [s.who, s.how, s.end]), [['Den TV', 'left', at(20)], ['Tablet', null, at(35)]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('more log than one read takes: a session going as the monitor is updated is carried on, and one whose end was passed over is not joined to the next', () => {
  const dir = tmp(); const file = join(dir, 'host.log'); let now = at(1); const fill = (from, to, mb) => Array.from({ length: mb * 640 }, (_, i) => line(from + (to - from) * i / (mb * 640), 'x'.repeat(1600), 'Debug')); const text = (lines) => `${lines.join('\n')}\n`;
  try {
    writeFileSync(file, text([line(0, 'CLIENT CONNECTED'), line(0.9, 'x', 'Debug')])); const first = createStreamTail({ path: file, now: () => now }); first.read();
    for (let m = 6; m <= 60; m += 6) { appendFileSync(file, text(fill(m - 5, m, 0.3))); now = at(m); first.read(); }
    const { v, ...old } = JSON.parse(JSON.stringify(first.state())); assert.ok(v); appendFileSync(file, text([line(90, ...AGAIN), line(120, 'CLIENT DISCONNECTED')])); now = at(60.5);
    const next = createStreamTail({ path: file, now: () => now, kept: old }); next.read(); assert.deepEqual(brief(next), [[at(0), at(120), 'left', 1]]);
    // Two files, gone through from the start: the first ends with a session open, and the lines that end it are in the part of the second that is passed over.
    const older = join(dir, 'a.log'); const newer = join(dir, 'b.log'); rmSync(file); now = at(800); writeFileSync(older, text([line(0, 'CLIENT CONNECTED'), line(20, 'x', 'Debug')])); utimesSync(older, at(20) / 1e3, at(20) / 1e3);
    writeFileSync(newer, text([line(600, BANNER), line(601, 'CLIENT CONNECTED'), ...fill(602, 699, 2.5), line(700, 'CLIENT DISCONNECTED')])); utimesSync(newer, at(700) / 1e3, at(700) / 1e3);
    const both = createStreamTail({ path: dir, now: () => now }); both.read(); assert.deepEqual(brief(both), [[at(0), at(20), null, 0]]);
    // The same with no pause between the files, as when the host rolls its log in mid-session: it is one session still.
    writeFileSync(newer, text([...fill(20.1, 24, 2.5), line(25, 'CLIENT DISCONNECTED')])); utimesSync(newer, at(700) / 1e3, at(700) / 1e3);
    const rolled = createStreamTail({ path: dir, now: () => now }); rolled.read(); assert.deepEqual(brief(rolled), [[at(0), at(25), 'left', 0]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('each hiccup says how busy this computer was around it, what was usual, and the monitor\'s share of that same reading', () => {
  const now = at(200); const h = (ts, kind = 'lost', to = ts) => ({ ts, to, kind, n: 1 });
  const every = (from, to, pc) => Array.from({ length: (to - from) * 6 }, (_, i) => ({ ts: at(from) + i * 10e3, down: pc, up: 0.24 }));
  const put = (list, ts, down, up) => list.filter((r) => Math.abs(r.ts - ts) > 5e3).concat({ ts, down, up });
  let busy = every(0, 60, 21); busy = put(busy, at(10) + 4e3, 62.4, 0.31); busy = put(busy, at(10) + 24e3, 99, 9); busy = put(busy, at(20) - 7e3, 40.4, 1); busy = put(busy, at(30) + 90e3, 80, 3);
  const session = { start: at(0), end: at(60), how: 'left', detail: true, more: 0, hiccups: [h(at(10)), h(at(20)), h(at(30), 'send', at(31.6)), h(at(40), 'screen')] };
  const r = (s, rows, t = now) => streamReport([s], { busy: rows, now: t }).sessions[0].hiccups.map((x) => x.busy);
  assert.deepEqual(r(session, busy), [{ pc: 62, own: 0.3, usual: 21, high: true }, { pc: 40, own: 1, usual: 21, high: false }, { pc: 80, own: 3, usual: 21, high: true }, { pc: 21, own: 0.2, usual: 21, high: false }]);
  assert.equal(BUSY_MS, 12e3); assert.equal(BUSIER, 20);
  // Told by the figures as shown: 40.6 and 20.6 are 41 and 21, which is 20 apart. Over a run of minutes it is the middle reading: one busy moment in it does not speak for all of it.
  const near = every(0, 60, 20.6); assert.deepEqual(r({ ...session, hiccups: [h(at(20))] }, put(near, at(20) + 3e3, 40.6, 0))[0], { pc: 41, own: 0, usual: 21, high: true });
  const run = (min) => r({ ...session, hiccups: [h(at(10), 'lost', at(10 + min))] }, put(near, at(11) + 3e3, 70, 0))[0].pc; assert.equal(run(2), 70); assert.equal(run(2.1), 21); assert.equal(run(25), 21);
  // Being busy is told and not blamed: the cause stays what it was.
  assert.deepEqual(streamReport([session], { busy, now }).sessions[0].hiccups[0], { ts: at(10), kind: 'lost', n: 1, cause: 'unwatched', busy: { pc: 62, own: 0.3, usual: 21, high: true } });
  // Only readings from the session itself count toward its usual, and two minutes of them are needed to have one.
  assert.equal(r(session, [...every(-60, -1, 95), ...busy, ...every(61, 200, 95)])[3].usual, 21); assert.equal(r({ ...session, end: null }, busy)[3].usual, 21);
  const short = every(39, 41, 30); assert.equal(short.length, 12); assert.deepEqual(r(session, short)[3], { pc: 30, own: 0.2, usual: 30, high: false }); assert.deepEqual(r(session, short.slice(1))[3], { pc: 30, own: 0.2, usual: null, high: false });
  // A reading handed over twice counts once, and one from just after the session's end is told with the hiccup there but is not part of its usual.
  const low = every(39, 41, 30).slice(0, 11); assert.equal(r(session, [...low, ...low])[3].usual, null); const mixed = [...every(38, 40, 20), ...every(40, 41.5, 60)]; assert.equal(r(session, [...mixed, ...every(40, 41.5, 60)])[3].usual, 20);
  const tail = { ...session, end: at(41), hiccups: [h(at(41))] }; assert.deepEqual(r(tail, [...low, { ts: at(41) + 9e3, down: 50, up: 0 }])[0], { pc: 50, own: 0, usual: null, high: false });
  // No reading near it (from before this was kept, or the monitor was being started): nothing is said. One too new waits, like its cause.
  assert.equal(r(session, short)[0], undefined); assert.ok(!('busy' in streamReport([session], { now }).sessions[0].hiccups[0]));
  assert.deepEqual(r({ ...session, end: null }, busy, at(40) + WAIT_MS - 1).map(Boolean), [true, true, true, false]);
});

test('each hiccup is held against what was last read of the device watching: a cable, its signal, leaving Wi-Fi, and nothing when nothing was read', () => {
  const now = at(200); const slot = (min) => Math.floor(at(min) / MIN) * MIN; const TV = 'm-020000000021'; const PAD = 'm-020000000022'; const OTHER = 'm-020000000023';
  const h = (min, kind = 'lost', n = 1, toMin = min) => ({ ts: at(min), to: at(toMin), kind, n });
  const sessions = [{ start: at(0), end: null, how: null, detail: true, more: 0, hiccups: [h(10), h(20), h(30), h(40), h(50), h(60, 'send'), h(70), h(80), h(90), h(100), h(110), h(120), h(130), h(140), h(150, 'lost', 3, 152), h(199)] }];
  const ping = [10, 20, 30, 40, 70, 90, 100, 110, 120, 130, 140, 150, 151, 152].map((m) => ({ ts: slot(m), down: 60, up: 0 })).concat({ ts: slot(50), down: 57, up: 3 });
  const read = (min, id, rssi, linkMbps, wired = false) => ({ ts: at(min), id, wired, rssi, linkMbps });
  const readings = [
    read(9.4, TV, -50, 1201), read(10.8, TV, -58, 866), read(10.5, OTHER, -90, 6), // the lower of the readings on either side of it; a device not marked is not looked at
    read(20.2, TV, -80, 144),
    read(29.9, TV, -80, 144), read(30.1, PAD, null, null, true),
    read(50.3, TV, -77, null),
    read(68.4, TV, -60, 866), // 96 seconds before the one at 70: too far to be its reading
    read(90.2, PAD, null, null), read(199, TV, -80, 144),
    read(100.3, TV, -70, 433), read(110.2, PAD, null, null), // a fair signal, and one the reader gave no figure for: neither is trouble
    read(118.6, TV, -80, 144), read(119.5, TV, -50, 1201), read(120.5, TV, -50, 1201), read(121.4, TV, -80, 144), // only the reading just before and the one just after count, not the ones beyond them
    read(129.5, TV, -80, 144), read(130.4, TV, null, null, true), // listed as cabled for one reading, as a device that has just dropped off Wi-Fi can be: it is not called cabled
    read(139.8, PAD, null, null, true),
    { ts: at(152) + READ_MS, id: TV, wired: false, rssi: -80, linkMbps: 144 }, { ts: at(152) + READ_MS + 1, id: PAD, wired: true, rssi: null, linkMbps: null }, // one that went on for minutes: up to this long after its last sign, and no longer
  ];
  const events = [
    { ts: at(40) - 20e3, kind: 'wifi-leave', device: TV }, { ts: at(40) - 16e3, kind: 'wifi-join', device: TV }, { ts: at(40) - 5e3, kind: 'wifi-leave', device: OTHER }, { ts: at(40) - 30e3, kind: 'dhcp', device: TV }, // an event of another kind, though it came first, is not a leave
    { ts: at(70) - LEFT_MS - 1e3, kind: 'wifi-leave', device: TV }, { ts: at(70) + 16e3, kind: 'wifi-leave', device: TV }, // too long before, and too long after
    { ts: at(80) + 3e3, kind: 'wifi-steer', device: TV }, { ts: at(90) - 30e3, kind: 'wifi-join', device: PAD },
    { ts: at(130) - 5e3, kind: 'wifi-leave', device: TV }, { ts: at(140) - 5e3, kind: 'wifi-leave', device: PAD }, { ts: at(152) + 10e3, kind: 'wifi-steer', device: TV },
  ];
  const r = streamReport(sessions, { ping, watch: [TV, PAD], readings, events, now });
  // The same reading handed over twice (two hiccups close together look up overlapping minutes) is one reading, also one taken at the hiccup's very instant.
  const exact = [read(10, PAD, null, null, true), read(10, TV, -80, 144), read(9, TV, -50, 1201), read(11, TV, -50, 1201)]; const one = (rs) => streamReport([{ ...sessions[0], hiccups: [h(10)] }], { watch: [TV, PAD], readings: rs, now }).sessions[0].hiccups[0];
  assert.deepEqual(one(exact).wifi, [{ id: TV, rssi: -80, signal: 'weak', linkMbps: 144 }, { id: PAD, wired: true }]); assert.deepEqual(one([...exact, ...exact]), one(exact));
  assert.deepEqual(streamReport(sessions, { ping, watch: [TV, PAD], readings: [...readings, ...readings], events, now }), r);
  assert.deepEqual(r.sessions[0].hiccups, [
    { ts: at(10), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: TV, rssi: -58, signal: 'good', linkMbps: 866 }] },
    { ts: at(20), kind: 'lost', n: 1, cause: 'wifi', wifi: [{ id: TV, rssi: -80, signal: 'weak', linkMbps: 144 }] },
    { ts: at(30), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: TV, rssi: -80, signal: 'weak', linkMbps: 144 }, { id: PAD, wired: true }] }, // one weak, one on a cable: which was watching is not known, so no cause is named
    { ts: at(40), kind: 'lost', n: 1, cause: 'wifi', wifi: [{ id: TV, rssi: null, signal: null, linkMbps: null, left: 'left', leftAt: at(40) - 20e3 }] }, // the first thing that happened to it
    { ts: at(50), kind: 'lost', n: 1, cause: 'network', lost: 3, slow: false, wifi: [{ id: TV, rssi: -77, signal: 'weak', linkMbps: null }] }, // the ping log's finding stands, with the reading beside it
    { ts: at(60), kind: 'send', n: 1, cause: 'pc' },
    { ts: at(70), kind: 'lost', n: 1, cause: 'unknown' },
    { ts: at(80), kind: 'lost', n: 1, cause: 'wifi', unwatched: true, wifi: [{ id: TV, rssi: null, signal: null, linkMbps: null, left: 'steered', leftAt: at(80) + 3e3 }] }, // no ping log for that minute, and it says so
    { ts: at(90), kind: 'lost', n: 1, cause: 'wifi', wifi: [{ id: PAD, rssi: null, signal: null, linkMbps: null, left: 'joined', leftAt: at(90) - 30e3 }] },
    { ts: at(100), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: TV, rssi: -70, signal: 'fair', linkMbps: 433 }] },
    { ts: at(110), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: PAD, rssi: null, signal: null, linkMbps: null }] },
    { ts: at(120), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: TV, rssi: -50, signal: 'strong', linkMbps: 1201 }] },
    { ts: at(130), kind: 'lost', n: 1, cause: 'wifi', wifi: [{ id: TV, rssi: -80, signal: 'weak', linkMbps: 144, left: 'left', leftAt: at(130) - 5e3 }] },
    { ts: at(140), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: PAD, wired: true, left: 'left', leftAt: at(140) - 5e3 }] }, // on a cable at every reading: whatever the events say, its Wi-Fi is not blamed
    { ts: at(150), kind: 'lost', n: 3, cause: 'wifi', wifi: [{ id: TV, rssi: -80, signal: 'weak', linkMbps: 144, left: 'steered', leftAt: at(152) + 10e3 }] },
    { ts: at(199), kind: 'lost', n: 1, cause: null }, // too new to judge: nothing is said of its Wi-Fi yet either
  ]);
  assert.equal(READ_MS, 90e3); assert.equal(LEFT_MS, 60e3);
  // With no device marked, nothing is looked at and the report is as it was.
  const bare = streamReport(sessions, { ping, readings, events, now });
  assert.ok(bare.sessions[0].hiccups.every((x) => !('wifi' in x) && x.cause !== 'wifi'));
  assert.deepEqual(bare.sessions[0].hiccups[1], { ts: at(20), kind: 'lost', n: 1, cause: 'unknown' });
  // A session that says which devices it was watched on is held against those, and hands them on with its name; one that does not, against the marks.
  const named = streamReport([{ ...sessions[0], who: 'Tablet', watch: [PAD] }, { ...sessions[0], start: at(-1) }], { ping, watch: [TV], readings, events, now }).sessions;
  assert.deepEqual([named[0].who, named[0].watch], ['Tablet', [PAD]]); assert.deepEqual(named[0].hiccups[2].wifi, [{ id: PAD, wired: true }]); assert.ok(!('who' in named[1])); assert.deepEqual(named[1].hiccups[2].wifi.map((w) => w.id), [TV]);
  // What the device did before the session began (waking up and joining Wi-Fi) is not told with the session's first hiccup; the same thing after it began is.
  const early = (joinedAt) => streamReport([{ start: at(0), end: null, how: null, detail: true, more: 0, hiccups: [h(0.4)] }], { ping: [{ ts: slot(0), down: 60, up: 0 }], watch: [TV], readings: [read(0.2, TV, -50, 1201)], events: [{ ts: joinedAt, kind: 'wifi-join', device: TV }], now }).sessions[0].hiccups[0];
  assert.deepEqual(early(at(0) - 1), { ts: at(0.4), kind: 'lost', n: 1, cause: 'unknown', wifi: [{ id: TV, rssi: -50, signal: 'strong', linkMbps: 1201 }] });
  assert.deepEqual(early(at(0)), { ts: at(0.4), kind: 'lost', n: 1, cause: 'wifi', wifi: [{ id: TV, rssi: -50, signal: 'strong', linkMbps: 1201, left: 'joined', leftAt: at(0) }] });
});

test('the page draws one line for each session on Activity, says when a cause is not known, and folds the times away', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const { loadPage } = await import('./helpers/page.js');
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime(); const H = 3600e3;
  const open = async (streamReport, prefs = {}) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
    assert.equal(snap.streamReport.sample, true); // the sample house has a made-up card of its own
    if (streamReport) snap.streamReport = streamReport; else delete snap.streamReport;
    snap.watch = []; // no device is marked as the one the stream is watched on: the words about its Wi-Fi have a test of their own below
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
  assert.match(c(), /<b>Today, 11:00\s?AM<\/b><small>On now\. 2 hiccups: 1 with no cause found, 1 still being checked\.<\/small><\/span><span class="num">60 minutes<\/span>/);
  assert.match(c(), /<b>Yesterday, 9:00\s?AM<\/b><small>Smooth: no hiccups\.<\/small><\/span><span class="num">2 hours<\/span>/);
  assert.match(c(), /1 hiccup, while the ping log lost pings or ran slow\. It was cut off: the device watching stopped answering\./);
  assert.match(c(), /7 hiccups: 1 while the ping log lost pings or ran slow, 1 with no ping log to check against, 1 when this computer could not send, 1 when this computer&#39;s screen capture stumbled, 3 more not listed\. It was ended on this computer: the game was closed or the streaming host stopped\./);
  assert.match(c(), /No trouble in the log\./); assert.match(c(), /only notes the picture being asked for again when the streaming host&#39;s log level is Debug/);
  assert.equal(c().split('class="li sess"').length - 1, 5); assert.match(c(), /Show all 6/); assert.ok(!c().includes('muted streamtimes'));
  page.click({ tbl: 'allstream' }); assert.equal(c().split('class="li sess"').length - 1, 6);
  page.click({ tbl: 'streamtimes' });
  assert.match(c(), /<p class="small muted streamtimes">11:30\s?AM: cause not known, the ping log lost nothing · 11:59\s?AM: still being checked<\/p>/);
  assert.match(c(), /the ping log had no answer for 12 seconds<\/p>/); assert.match(c(), /pings ran slow · [\d:]+\s?AM: cause not known, no ping log covers it · [\d:]+\s?AM: this computer could not send · [\d:]+\s?AM: this computer&#39;s screen capture stumbled<\/p>/);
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

test('the page says what was last read of the device watching at each hiccup, and the device is picked on the card', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js');
  const { loadPage, pageText } = await import('./helpers/page.js');
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime(); const H = 3600e3;
  const open = async (streamReport, watch) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
    assert.deepEqual(snap.watch, ['d-tv']); // the sample house has one marked
    snap.streamReport = streamReport; if (watch) snap.watch = watch; else delete snap.watch; // a monitor from before this sends no list
    return loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': () => snap, 'api/name': { ok: true } } });
  };
  const card = (page) => (page.html().match(/<section class="card stream">.*?<\/section>/) || [''])[0];
  const hic = (h, cause, wifi, more = {}) => ({ ts: NOON - h * H, kind: 'lost', n: 1, cause, ...(wifi ? { wifi } : {}), ...more });
  const row = (from, to, hiccups) => ({ start: NOON - from * H, end: NOON - to * H, how: 'left', detail: true, more: 0, hiccups });
  const tv = (rssi, signal, linkMbps, more = {}) => ({ id: 'd-tv', rssi, signal, linkMbps, ...more });
  const ps = { id: 'd-ps', wired: true }; const S9 = 9e3; const t = (h) => NOON - h * H;
  const report = { sessions: [
    // a reading with no signal figure is not "no trouble": nothing more is said
    row(3, 2, [hic(2.5, 'unknown', [tv(-52, 'strong', 1201)]), hic(2.25, 'network', [tv(-70, 'fair', null)], { lost: 4, slow: false }), hic(2.1, 'unknown', [{ id: 'm-gone', rssi: null, signal: null, linkMbps: null }])]),
    row(27, 26, [hic(26.5, 'wifi', [tv(-79, 'weak', 216)]), hic(26.25, 'wifi', [tv(-61, 'good', 864, { left: 'left', leftAt: t(26.25) - S9 })]), hic(26.1, 'wifi', [tv(null, null, null, { left: 'steered', leftAt: t(26.1) + 2e3 })]), hic(26.05, 'wifi', [tv(null, null, null, { left: 'joined', leftAt: t(26.05) - 1e3 })]),
      hic(26.03, 'wifi', [tv(-79, 'weak', 216)], { unwatched: true }), hic(26.4, 'wifi', [tv(-52, 'strong', 1201, { left: 'left', leftAt: t(26.4) + 8 * 60e3 })], { n: 12 })]),
    row(51, 50, [hic(50.5, 'unknown', [ps]), hic(50.2, 'unwatched', [ps]), { ts: t(50.1), kind: 'send', n: 1, cause: 'pc' }]),
    row(75, 74, [hic(74.5, 'unknown', [tv(-52, 'strong', 1201)]), hic(74.2, 'unknown')]),
    row(99, 98, [hic(98.5, 'unknown', [tv(-52, 'strong', 1201)]), hic(98.2, 'network', [tv(-70, 'fair', null), ps], { lost: 4, slow: false })]), // two devices marked, neither in trouble
    // trouble in a reading, though the cause named is another: the ping log's, and one weak beside one on a cable
    row(123, 122, [hic(122.5, 'network', [tv(-80, 'weak', 144, { left: 'left', leftAt: t(122.5) - S9 })], { lost: 3, slow: false }), hic(122.2, 'unknown', [tv(-80, 'weak', 144), ps])]),
    row(147, 146, [hic(146.5, 'unknown'), hic(146.2, 'network', null, { lost: 2, slow: false })]),
    row(171, 170, [hic(170.5, 'unknown', [tv(null, null, 866)]), hic(170.2, 'wifi', [tv(null, null, 866, { left: 'left', leftAt: t(170.2) - S9 })])]), // a link speed the reader gave with no signal figure
  ] };
  const page = await open(report, ['d-tv']); const c = () => card(page); page.click({ tbl: 'allstream' }); await page.settle();
  // One line for each session. "No Wi-Fi trouble" is said once, and only when every such hiccup has a reading and no reading shows any; so is a cable.
  assert.match(c(), /3 hiccups: 1 while the ping log lost pings or ran slow, 2 with no cause found\.</);
  assert.match(c(), /6 hiccups, all while the device watching had weak <span class="nb">Wi-Fi<\/span>, or had just left or joined it\.</);
  assert.match(c(), /3 hiccups: 1 with no cause found, 1 with no ping log to check against, 1 when this computer could not send\. The device watching was on a cable\.</);
  assert.match(c(), /2 hiccups, both with no cause found\. Nothing was read of the device you watch on at 1 of them\.</);
  assert.match(c(), /2 hiccups: 1 while the ping log lost pings or ran slow, 1 with no cause found\. The last reading of the device watching showed no <span class="nb">Wi-Fi<\/span> trouble\.</);
  assert.equal(c().split('showed no <span class="nb">Wi-Fi</span> trouble').length - 1, 1); assert.equal(c().split('was on a cable.<').length - 1, 1);
  assert.match(c(), /2 hiccups: 1 while the ping log lost pings or ran slow, 1 with no cause found\. Nothing was read of the device you watch on then\.</);
  const JUDGED = /held against the ping log, and against the last reading of the device you watch on: its <span class="nb">Wi-Fi<\/span> signal, and whether it left <span class="nb">Wi-Fi<\/span>\. Devices are read once a minute, so a stumble shorter than that leaves no mark there\./;
  assert.match(c(), /A hiccup is a moment the device watching asked for the picture again, or this computer could not send or capture it\.<\/p>/); // closed, the small print is one sentence; the rest comes with the times or the picker
  page.click({ tbl: 'streamwho' }); await page.settle(); assert.match(c(), JUDGED); page.click({ tbl: 'streamwho' }); await page.settle(); assert.doesNotMatch(c(), JUDGED);
  page.click({ tbl: 'streamtimes' }); await page.settle(); assert.match(c(), JUDGED);
  assert.ok(!c().includes('<br>')); // each hiccup with a reading is a paragraph of its own
  const W = '<span class="nb">Wi-Fi</span>'; const times = [...c().replaceAll('</p><p class="small muted streamtimes">', '<br>').matchAll(/<p class="small muted streamtimes">(.*?)<\/p>/g)].map((m) => m[1].replace(/\d+:\d\d\s?[AP]M/g, 'T'));
  assert.deepEqual(times[0].split('<br>'), [`T: cause not known, the ping log lost nothing; Living room TV had a strong ${W} signal, link 1201 Mbps`, `T: the ping log had no answer for 4 seconds; Living room TV had a fair ${W} signal`, `T: cause not known, the ping log lost nothing; a device no longer listed was on ${W}, signal not known`]);
  assert.deepEqual(times[1].split('<br>'), [`T: the ping log lost nothing; Living room TV had a weak ${W} signal, link 216 Mbps`, `T: the ping log lost nothing; Living room TV left ${W} 9 seconds before (good ${W} signal, link 864 Mbps)`,
    `T: the ping log lost nothing; the router nudged Living room TV off a weak ${W} link at that moment`, `T: the ping log lost nothing; Living room TV joined ${W} 1 second before`,
    `T: no ping log covers it; Living room TV had a weak ${W} signal, link 216 Mbps`, // never "the ping log lost nothing" where no ping log was kept
    `T (12 times): the ping log lost nothing; Living room TV left ${W} 8 minutes after the first (strong ${W} signal, link 1201 Mbps)`]); // one counted over minutes: the leave is placed against the time shown
  assert.deepEqual(times[2].split('<br>'), ['T: cause not known, the ping log lost nothing; PlayStation was on a cable', 'T: cause not known, no ping log covers it; PlayStation was on a cable', 'T: this computer could not send']);
  assert.deepEqual(times[4].split('<br>'), [`T: cause not known, the ping log lost nothing; Living room TV had a strong ${W} signal, link 1201 Mbps`, `T: the ping log had no answer for 4 seconds; Living room TV had a fair ${W} signal; PlayStation was on a cable`]);
  assert.deepEqual(times[5].split('<br>'), [`T: the ping log had no answer for 3 seconds; Living room TV left ${W} 9 seconds before (weak ${W} signal, link 144 Mbps)`, `T: cause not known, the ping log lost nothing; Living room TV had a weak ${W} signal, link 144 Mbps; PlayStation was on a cable`]);
  assert.equal(times[6], 'T: cause not known, the ping log lost nothing · T: the ping log had no answer for 2 seconds'); // no reading in the session: side by side, as before
  assert.deepEqual(times[7].split('<br>'), [`T: cause not known, the ping log lost nothing; Living room TV was on ${W}, signal not known, link 866 Mbps`, `T: the ping log lost nothing; Living room TV left ${W} 9 seconds before (link 866 Mbps)`]);
  assert.doesNotMatch(c(), /undefined|NaN|\[object|null/);
  // The device is picked on the card: every device but this computer, by name, each press shown at once and sent to the monitor. A chip stays where it was pressed.
  assert.match(c(), /<button class="btn sm" data-tbl="streamwho" aria-expanded="false">Change the device you watch on<\/button>/); assert.ok(!c().includes('data-watch='));
  page.click({ tbl: 'streamwho' }); await page.settle();
  const chips = () => [...c().matchAll(/<button class="fchip( on)?" data-watch="([^"]+)" aria-pressed="(true|false)">(.*?)<\/button>/g)].map((m) => [m[2], m[3] === 'true', m[4]]);
  const names = chips().map((x) => x[2].replace(/ <span.*$/, '')); assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y))); const order = chips().map((x) => x[0]);
  assert.ok(chips().some((x) => x[0] === 'd-tv' && x[1] === true && x[2] === 'Living room TV <span class="c">5 GHz</span>')); assert.ok(chips().length > 8); assert.ok(chips().every((x) => x[0] !== 'd-pc'));
  assert.ok(chips().some((x) => x[0] === 'd-ps' && x[1] === false && x[2] === 'PlayStation <span class="c">cable</span>')); assert.match(c(), /aria-expanded="true">Done<\/button>/);
  const pressed = page.click({ watch: 'd-ps' });
  assert.deepEqual(chips().filter((x) => x[1]).map((x) => x[0]).sort(), ['d-ps', 'd-tv']); assert.deepEqual(chips().map((x) => x[0]), order); await pressed; // on before the monitor has answered, and nothing moved
  await page.click({ watch: 'd-tv' });
  assert.deepEqual(page.calls.filter((x) => x.url === 'api/name').map((x) => x.body), [{ id: 'd-ps', watch: true }, { id: 'd-tv', watch: false }]);
  // A long device name wraps inside the card, in the picker and in the lines of hiccups, while a chip's band note stays in one piece.
  const css = pageText(PAGE).match(/<style>([\s\S]*?)<\/style>/)[1].replace(/\/\*[\s\S]*?\*\//g, ''); // the page put together, so its styles are in it
  const rule = (sel) => [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].filter((r) => r[1].split(',').some((x) => x.trim() === sel)).map((r) => r[2]).join(';');
  for (const want of [/white-space:normal/, /overflow-wrap:anywhere/, /max-width:100%/]) assert.match(rule('.stream .suggest .fchip'), want);
  assert.match(rule('.stream .suggest .fchip .c'), /white-space:nowrap/); assert.match(rule('.stream .suggest .fchip .c'), /flex:none/); assert.match(rule('.streamtimes'), /overflow-wrap:anywhere/);
  // Nothing marked: the card says how to pick, and says nothing of a reading it never had.
  const none = await open(report, []); assert.match(card(none), />Pick the device you watch on<\/button>/); assert.doesNotMatch(card(none), /Nothing was read/);
  assert.match(card(none), /held against the ping log\. Pick the device you watch on, and it is held against that device&#39;s <span class="nb">Wi-Fi<\/span> as well\./);
  // A monitor from before the marks sends no list. Its naming route would take a mark for "clear this name", so there is nothing to pick there.
  const old = await open(report); assert.ok(!card(old).includes('streamwho')); assert.doesNotMatch(card(old), /Pick the device|data-watch/); assert.match(card(old), /held against the ping log\.<\/p>/);
  old.click({ tbl: 'streamwho' }); await old.settle(); assert.ok(!card(old).includes('data-watch'));
  // A device that is marked but no longer listed can still be unmarked.
  const gone = await open(report, ['m-gone']); await gone.click({ tbl: 'streamwho' });
  assert.match(card(gone), /<div class="suggest" role="group" aria-label="The devices you watch the stream on"><button class="fchip on" data-watch="m-gone" aria-pressed="true">A device no longer listed<\/button>/);
  // A card with no session yet offers nothing to pick, and does not say to.
  assert.ok(!card(await open({ sessions: [] }, ['d-tv'])).includes('streamwho')); assert.doesNotMatch(card(await open({ sessions: [] }, [])), /Pick the device|last reading of/);
});

test('the page names the device each session was on, says how busy this computer was, and asks which device each paired name is', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js'); const { loadPage } = await import('./helpers/page.js');
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime(); const H = 3600e3;
  const open = async (sessions) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' }); snap.watch = ['d-ps']; snap.streamReport = { sessions };
    const page = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': () => snap, 'api/name': { ok: true } } });
    return Object.assign(page, { card: () => (page.html().match(/<section class="card stream">.*?<\/section>/) || [''])[0] });
  };
  const ran = (pc, usual, own = 0.3) => ({ pc, own, usual, high: usual !== null && pc - usual >= 20 }); const hic = (h, busy, more = {}) => ({ ts: NOON - h * H, kind: 'lost', n: 1, cause: 'unknown', ...(busy ? { busy } : {}), ...more });
  const row = (from, hiccups, who, watch) => ({ start: NOON - from * H, end: NOON - (from - 1) * H, how: 'left', detail: true, more: 0, hiccups, ...(who ? { who, watch } : {}) });
  const EVIL = 'Den <b>"TV"</b> & \'co\'';
  const page = await open([
    row(3, [hic(2.5, ran(62, 21)), hic(2.2, ran(24, 21))], 'Couch', []), row(27, [hic(26.5, ran(90, 21, 4.5))], EVIL, ['d-tv']), row(51, [hic(50.5, ran(70, 21)), hic(50.2, ran(71, 21))], 'Couch', []),
    row(75, [hic(74.5, ran(22, 21)), hic(74.2, ran(35, 21))]), row(99, [hic(98.5, ran(22, 21)), hic(98.2)], 'Couch', []), row(123, [hic(122.5, ran(50, null))], 'Couch', []), row(147, [hic(146.5, ran(70, 21)), hic(146.4, ran(70, 21)), hic(146.2, ran(70, 21))], 'Couch', []), row(171, [hic(170.5, ran(100, 85))], 'Couch', []),
  ]); const c = page.card; page.click({ tbl: 'allstream' }); await page.settle();
  const rows = () => [...c().matchAll(/<div class="li(?: sess)?"><span class="tx"><b>(.*?)<\/b><small(?: style="white-space:normal")?>(.*?)<\/small>/g)].map((m) => [m[1].replace(/^.*?[AP]M/, 'T').replace(/&#39;/g, "'").replace(/&quot;/g, '"'), m[2]]);
  assert.deepEqual(rows().map((r) => r[0]), ['T, on Couch', 'T, on Den &lt;b&gt;"TV"&lt;/b&gt; &amp; \'co\'', 'T, on Couch', 'T', 'T, on Couch', 'T, on Couch', 'T, on Couch', 'T, on Couch']); // the name as it was typed when pairing, never as markup; none, and nothing is said
  // Said beside the cause, never as the cause. With a reading missing, or none to call usual, nothing is claimed for the session.
  assert.deepEqual(rows().map((r) => r[1].replace(/^.*no cause found\. ?/, '')), ['This computer was busier than usual at 1 of them.', 'Nothing was read of the device you watch on then. This computer was busier than usual then.', 'This computer was busier than usual at both.', 'Nothing was read of the device you watch on then. This computer was not much busier than usual.', '', '', 'This computer was busier than usual at all of them.', '']); // a processor near full all session is not told as nothing to see
  assert.ok(rows().every((r) => /with no cause found\./.test(r[1]))); assert.doesNotMatch(c(), /graphics card/);
  page.click({ tbl: 'streamtimes' }); await page.settle();
  const times = [...c().replaceAll('</p><p class="small muted streamtimes">', '<br>').matchAll(/<p class="small muted streamtimes">(.*?)<\/p>/g)].map((m) => m[1].replace(/\d+:\d\d\s?[AP]M/g, 'T').split('<br>')); const none = 'T: cause not known, the ping log lost nothing';
  assert.deepEqual(times[0], [`${none}; this computer was 62% busy (usually 21%), the monitor itself 0.3%`, `${none}; this computer was 24% busy (usually 21%), the monitor itself 0.3%`]);
  assert.deepEqual(times[4], [`${none}; this computer was 22% busy (usually 21%), the monitor itself 0.3%`, none]); assert.deepEqual(times[5], [`${none}; this computer was 50% busy, the monitor itself 0.3%`]);
  assert.match(c(), /and against the last reading of the device you watch on.*leaves no mark there\./); // said as soon as one session is held against a device, though another is not picked for yet
  assert.match(c(), /How busy this computer was is its processor, read every 10 seconds\. Its graphics card is not read\./);
  // One line for each paired name, and one for the sessions with none. Each opens by itself, and a press is sent with its name.
  assert.match(c(), />Pick the device you watch on<\/button>/); page.click({ tbl: 'streamwho' }); await page.settle();
  const lines = () => rows().slice(8); assert.deepEqual(lines(), [['Couch', 'Not picked yet'], ['Den &lt;b&gt;"TV"&lt;/b&gt; &amp; \'co\'', 'Living room TV'], ['Sessions with no name', 'PlayStation']]);
  assert.match(c(), /These are the names your devices were paired under on the streaming host\. Say which device each one is, once\./); assert.ok(!c().includes('data-watch='));
  assert.deepEqual([...c().matchAll(/data-tbl="who:[^"]*" aria-expanded="(\w+)" aria-label="([^"]*)">(\w+)</g)].map((m) => [m[1], m[2].slice(0, 12), m[3]]), [['false', 'Pick Couch', 'Pick'], ['false', 'Change Den &', 'Change'], ['false', 'Change sessi', 'Change']]);
  page.click({ tbl: 'who:Couch' }); await page.settle(); assert.match(c(), /<div class="suggest" role="group" aria-label="The devices that are Couch">/); assert.match(c(), /data-watch="d-ipad" data-who="Couch" aria-pressed="false"/); assert.ok(!c().includes('aria-pressed="true"'));
  const sent = page.click({ watch: 'd-ipad', who: 'Couch' }); assert.match(lines()[0][1], /^iPad/); assert.equal(lines()[2][1], 'PlayStation'); assert.match(c(), /data-watch="d-ipad" data-who="Couch" aria-pressed="true"/); await sent; // at once, on every session under that name
  await page.click({ watch: 'd-tv', who: EVIL }); await page.click({ watch: 'd-tv' });
  assert.deepEqual(page.calls.filter((x) => x.url === 'api/name').map((x) => x.body), [{ id: 'd-ipad', watch: true, who: 'Couch' }, { id: 'd-tv', watch: false, who: EVIL }, { id: 'd-tv', watch: true }]);
  // Pressed just as its session dropped off the list: nothing happens, and nothing breaks.
  await page.click({ watch: 'd-ipad', who: 'Gone' }); assert.equal(page.calls.filter((x) => x.url === 'api/name').length, 3);
  // One name only: its devices are there to press at once. Every session known: the card offers to change it, not to pick.
  const one = await open([row(3, [hic(2.5)], 'Couch', ['d-tv'])]); assert.match(one.card(), />Change the device you watch on<\/button>/); one.click({ tbl: 'streamwho' }); await one.settle();
  assert.match(one.card(), /data-watch="d-tv" data-who="Couch" aria-pressed="true"/); assert.doesNotMatch(one.card(), /data-tbl="who:/); assert.doesNotMatch(one.card(), /undefined|NaN|\[object|null/);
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

test('in the app: while a session is on the readers\' word on each device is kept, a device is marked over the page\'s own route, and its reading rides on the hiccup', async () => {
  const { createApp } = await import('../src/app.js'); const { Store } = await import('../src/store.js'); const { DEFAULTS } = await import('../src/config.js'); const { createServer } = await import('../src/server.js');
  const home = tmp(); let now = at(10) + 5e3; const store = new Store();
  const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false } });
  const mac = (n) => `02:00:00:00:00:${n}`; const id = (n) => `m-0200000000${n}`; const TV = id(21); const PAD = id(22);
  const later = new Store(); // stands for the same history file opened by the next start
  const going = { start: at(0), end: null, how: null, detail: true, more: 0, hiccups: [] }; let list = [];
  let found = null; // what the next read of the host's log finds
  const make = (st = store) => createApp({ config, store: st, now: () => now, sources: { streamTail: { read() { if (found) { list = found; found = null; } }, sessions: () => list, note: () => null } }, secrets: { read: () => null, has: () => false } });
  const sig = (dev) => store.samples(`sig:${dev}`, 0, at(1000)).map((r) => ({ ...r })); const clients = (rssi) => [{ mac: mac(21), name: 'Made-up TV', conn: '5 GHz', rssi, linkDownMbps: 144 }, { mac: mac(22), name: 'Made-up tablet', conn: 'Wired' }, { mac: mac(23), name: 'Made-up speaker', conn: '2.4 GHz' }];
  const app = make();
  try {
    await app.start();
    // No session on (the last one has ended): nothing is kept, however often the router is read.
    list = [{ ...going, start: at(-60), end: at(-30), how: 'left' }];
    app.monitor.onRouterClients(clients(-60), at(9), 'web'); app.streamReportStep(); assert.deepEqual(sig(TV), []);
    // A session on: each device's last reading is kept at the time it was read, once, with 1 standing for a cable and 0 for a figure the reader did not give.
    // The read that finds the session begun keeps that minute's reading already.
    found = [going]; app.monitor.onRouterClients(clients(-80), at(10), 'web'); app.streamReportStep(); assert.deepEqual(sig(TV), [{ ts: at(10), down: -80, up: 144 }]); app.streamReportStep();
    assert.deepEqual(sig(TV), [{ ts: at(10), down: -80, up: 144 }]); assert.deepEqual(sig(PAD), [{ ts: at(10), down: 1, up: 0 }]); assert.deepEqual(sig(id(23)), [{ ts: at(10), down: 0, up: 0 }]);
    // The reading after the hiccup is kept as well, and is the lower of the two around it.
    now = at(11) + 5e3; app.monitor.onRouterClients(clients(-85), at(11), 'web'); app.streamReportStep();
    assert.deepEqual(sig(TV), [{ ts: at(10), down: -80, up: 144 }, { ts: at(11), down: -85, up: 144 }]);
    // A reading that gives no figure is kept as none: the figure from the reading before is not told again as this one's.
    now = at(13) + 5e3; app.monitor.onRouterClients([{ mac: mac(21), name: 'Made-up TV', conn: '5 GHz' }], at(13), 'web'); app.streamReportStep();
    assert.deepEqual(sig(TV).at(-1), { ts: at(13), down: 0, up: 0 }); assert.equal(app.snapshot().devices.find((d) => d.id === TV).rssi, -85); // the device list still shows the last figure given
    // Each figure stands by itself: a link speed given with no signal, and a signal given with no link speed.
    now = at(13.2) + 5e3; app.monitor.onRouterClients([{ mac: mac(21), name: 'Made-up TV', conn: '5 GHz', linkDownMbps: 433 }], at(13.2), 'web'); app.streamReportStep(); assert.deepEqual(sig(TV).at(-1), { ts: at(13.2), down: 0, up: 433 });
    now = at(13.4) + 5e3; app.monitor.onRouterClients([{ mac: mac(21), name: 'Made-up TV', conn: '5 GHz', rssi: -70 }], at(13.4), 'web'); app.streamReportStep(); assert.deepEqual(sig(TV).at(-1), { ts: at(13.4), down: -70, up: 0 });
    // The read that finds the session over still keeps the latest reading, which can be from just after its end. After that nothing more is kept.
    found = [{ ...going, end: at(14) + 30e3, how: 'left' }]; now = at(15) + 5e3; app.monitor.onRouterClients(clients(-88), at(14), 'web'); app.streamReportStep();
    assert.deepEqual(sig(TV).at(-1), { ts: at(14), down: -88, up: 144 });
    now = at(16) + 5e3; app.monitor.onRouterClients(clients(-60), at(15), 'web'); app.streamReportStep(); assert.equal(sig(TV).length, 6);
    // Nothing is marked yet, so nothing is said of any device's Wi-Fi.
    list = [{ ...going, hiccups: [{ ts: at(10.5), to: at(10.5), kind: 'lost', n: 1 }] }]; now = at(20); app.streamReportStep();
    assert.deepEqual(app.snapshot().watch, []); assert.deepEqual(app.snapshot().streamReport.sessions[0].hiccups, [{ ts: at(10.5), kind: 'lost', n: 1, cause: 'unwatched' }]);
    const server = createServer(app, { port: 0, bind: '127.0.0.1' }); const base = `http://127.0.0.1:${await server.listen()}`;
    try {
      const post = async (body) => (await fetch(`${base}/api/name`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
      assert.equal(await post({ id: TV, name: 'Den TV' }), 200);
      assert.equal(await post({ id: TV, watch: true }), 200); assert.equal(await post({ id: id(99), watch: true }), 404); // only a device the monitor has seen
      const snap = await (await fetch(`${base}/api/snapshot`)).json();
      assert.deepEqual(snap.watch, [TV]); assert.equal(snap.devices.find((d) => d.id === TV).name, 'Den TV'); // marking does not wipe the name
      assert.deepEqual(snap.streamReport.sessions[0].hiccups, [{ ts: at(10.5), kind: 'lost', n: 1, cause: 'wifi', unwatched: true, wifi: [{ id: TV, rssi: -85, signal: 'weak', linkMbps: 144 }] }]); // at once, not a minute later; no ping log is kept here, and it says so
      // The tablet on a cable is marked too: which of the two was watching is not known, so the cause is not named. A saved event for the TV, from just after, is told with it.
      assert.equal(await post({ id: PAD, watch: true }), 200);
      app.monitor.addEvents([{ ts: at(10.5) + 7e3, kind: 'wifi-leave', severity: 'info', mac: mac(21), title: 'Made-up TV left 5 GHz Wi-Fi' }], 'syslog');
      now = at(21); app.streamReportStep();
      assert.deepEqual(app.snapshot().streamReport.sessions[0].hiccups[0], { ts: at(10.5), kind: 'lost', n: 1, cause: 'unwatched', wifi: [{ id: TV, rssi: -85, signal: 'weak', linkMbps: 144, left: 'left', leftAt: at(10.5) + 7e3, unverified: true }, { id: PAD, wired: true }] }); // from the live log, and it says so
      // The mark comes off, also off a device the monitor does not know (one it has since forgotten).
      assert.equal(await post({ id: PAD, watch: false }), 200); assert.equal(await post({ id: id(99), watch: false }), 200);
      assert.deepEqual(app.snapshot().watch, [TV]); assert.equal(app.snapshot().streamReport.sessions[0].hiccups[0].cause, 'wifi');
    } finally { await server.close(); }
    // How busy this computer was is kept while a session is on, from the figures the monitor's own footprint already takes, and rides on the hiccup.
    for (let i = 0; i < 40; i++) store.putSample(at(10) + i * 10e3, 'busy', i === 3 ? 70 : 20, 0.2);
    now = at(22); app.streamReportStep(); assert.deepEqual(app.snapshot().streamReport.sessions[0].hiccups[0].busy, { pc: 70, own: 0.2, usual: 20, high: true });
    // At most twelve are kept, the oldest mark going first, and the marks are there after a restart.
    for (let i = 30; i < 45; i++) app.setWatch(id(i), true);
    assert.equal(app.snapshot().watch.length, 12); assert.ok(!app.snapshot().watch.includes(TV)); assert.deepEqual(store.get('watch'), app.snapshot().watch);
    later.set('watch', store.get('watch'));
  } finally { await app.stop(); }
  const again = make(later);
  try { await again.start(); assert.equal(again.snapshot().watch.length, 12); assert.equal(again.snapshot().watch.at(-1), id(44)); } finally { await again.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('in the app: the device watching is found by the name it was paired under, or is what the owner said of that name', async () => {
  const { createApp } = await import('../src/app.js'); const { Store } = await import('../src/store.js'); const { DEFAULTS } = await import('../src/config.js'); const { createServer } = await import('../src/server.js');
  const home = tmp(); const now = at(20); const store = new Store(); const later = new Store();
  const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false } });
  const mac = (n) => `02:00:00:00:00:${n}`; const id = (n) => `m-0200000000${n}`; const TV = id(21); const PAD = id(22); const TV2 = id(23);
  const row = (n, who) => ({ start: at(n), end: at(n + 2), how: 'left', detail: true, more: 0, hiccups: [{ ts: at(n + 1), to: at(n + 1), kind: 'lost', n: 1 }], ...(who ? { who } : {}) });
  let list = [row(0, 'TV'), row(3, 'Couch'), row(6), row(9, 'den tv')]; const ran = [{ ts: at(19), pc: 33, own: 0.2 }, { ts: at(19) + 10e3, pc: 0, own: 0 }];
  const make = (st) => createApp({ config, store: st, now: () => now, sources: { footprint: { start() {}, tick() {}, onProbe() {}, read: () => null, busy: () => ran }, streamTail: { read() {}, sessions: () => list, note: () => null } }, secrets: { read: () => null, has: () => false } });
  const app = make(store); const on = (a = app) => Object.fromEntries(a.snapshot().streamReport.sessions.map((s) => [s.who || '-', s.watch]));
  try {
    await app.start(); app.monitor.onRouterClients([{ mac: mac(21), name: 'Den-TV', conn: '5 GHz', rssi: -80 }, { mac: mac(22), name: 'Made-up tablet', conn: 'Wired' }], at(1), 'web'); // read in the first session
    store.putSample(at(1), `sig:${TV}`, -80, 144); store.putSample(at(4), `sig:${PAD}`, 1, 0); store.putSample(at(10), `sig:${TV}`, -50, 1201); app.streamReportStep();
    app.monitor.onRouterClients([{ mac: mac(25), name: 'Couch', conn: 'Wired' }], at(1), 'web'); app.monitor.devices.get(mac(25)).self = true; app.streamReportStep(); // this computer is on the list too, and never watches itself
    // One device's own name fits: it is the one, with nothing marked. A name that fits none has nothing to go by, and a session with no name says so by carrying none.
    assert.deepEqual(on(), { TV: [TV], Couch: [], '-': undefined, 'den tv': [TV] });
    const wifi = (who) => app.snapshot().streamReport.sessions.find((s) => (s.who || '-') === who).hiccups[0].wifi;
    assert.equal(wifi('TV')[0].signal, 'weak'); assert.equal(wifi('Couch'), undefined); assert.equal(wifi('den tv')[0].signal, 'strong');
    const server = createServer(app, { port: 0, bind: '127.0.0.1' }); const base = `http://127.0.0.1:${await server.listen()}`;
    try {
      const post = async (body) => (await fetch(`${base}/api/name`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
      // Said once for a name, it holds for that name alone. Only a name a listed session has, and only a device the monitor has seen.
      assert.equal(await post({ id: PAD, watch: true, who: 'Couch' }), 200); assert.deepEqual(on(), { TV: [TV], Couch: [PAD], '-': undefined, 'den tv': [TV] }); assert.deepEqual(wifi('Couch'), [{ id: PAD, wired: true }]); assert.deepEqual(app.snapshot().watch, []);
      assert.equal(await post({ id: PAD, watch: true, who: 'Somebody' }), 404); assert.equal(await post({ id: PAD, watch: false, who: 'Somebody' }), 404); assert.equal(await post({ id: id(99), watch: true, who: 'Couch' }), 404); assert.deepEqual(store.get('watchers'), { Couch: [PAD] });
      // A press on a name that was matched by itself starts from what is shown.
      assert.equal(await post({ id: PAD, watch: true, who: 'TV' }), 200); assert.deepEqual(on().TV, [TV, PAD]); assert.equal(await post({ id: TV, watch: false, who: 'TV' }), 200); assert.deepEqual(on().TV, [PAD]);
      assert.equal(await post({ id: TV, watch: false, who: 'den tv' }), 200); assert.deepEqual(on()['den tv'], []); // and it stays off
      assert.equal(await post({ id: TV, watch: true, who: 'TV' }), 200); assert.equal(await post({ id: PAD, watch: false, who: 'TV' }), 200); assert.deepEqual(on().TV, [TV]);
    } finally { await server.close(); }
    // Two devices that fit settle nothing; one with exactly that name is the one even so.
    app.monitor.onRouterClients([{ mac: mac(21), name: 'Den-TV', conn: '5 GHz' }, { mac: mac(23), name: 'Loft TV', conn: '5 GHz' }, { mac: mac(24), conn: '5 GHz' }, { mac: mac(26), name: '\u{1F4FA}', conn: '5 GHz' }], now, 'web'); // the last is named by a picture alone, as another device's name can be
    list = [row(0, 'Loft'), row(3, 'tv'), row(6, 'DEN TV'), row(9, 'My Loft TV!'), row(12, 'Device'), row(15, '!!'), row(16, '\u{1F3AE}'), row(18, 'V')]; app.streamReportStep();
    assert.deepEqual(on(), { Loft: [TV2], tv: [], 'DEN TV': [TV], 'My Loft TV!': [TV2], Device: [], '!!': [], '\u{1F3AE}': [], V: [] }); // a part of a word is no fit, nor is a device with no name of its own
    list = [row(3, 'TV'), row(6, 'tv')]; app.setWatch(PAD, true); app.streamReportStep(); assert.deepEqual(on(), { TV: [TV], tv: [] }); // "TV" was said; "tv" fits two, and a mark made for sessions with no name is not taken for it
    app.rename(TV2, 'tv'); app.streamReportStep(); assert.deepEqual(on().tv, [TV2]); app.rename(TV2, ''); // the name the owner gave a device counts, and exactly that name wins over the marks
    // What was said of a name can still be taken back once its last session is off the list, but nothing new is said of it.
    assert.equal(app.setWatch(TV, true, 'Couch'), false); assert.deepEqual(app.setWatch(PAD, false, 'Couch'), { ok: true }); assert.deepEqual(app.monitor.watchers.get('Couch'), []); assert.equal(app.setWatch(PAD, false, 'Somebody'), false); app.monitor.setWatch(PAD, true, 'Couch');
    list = [row(0, 'Loft'), row(3)]; app.streamReportStep(); assert.deepEqual(on(), { Loft: [], '-': undefined }); app.setWatch(TV2, true); assert.deepEqual(on().Loft, [TV2]); app.setWatch(TV2, false); // a part of a name does not go against a mark
    // A device a name was said to be is not let go with the ones long unseen.
    assert.ok(app.monitor.watchers.get('Couch').includes(PAD)); app.setWatch(PAD, false); assert.ok(!app.monitor.watch.has(PAD));
    app.monitor.devices.get(mac(22)).lastSeen = 1; for (let i = 0; app.monitor.devices.size < 2100; i++) app.monitor.devices.set(`x${i}`, { ...app.monitor.devices.get(mac(24)), mac: `x${i}`, id: `x${i}`, lastSeen: at(1) + i });
    app.monitor.dropOldestUnseen(); assert.ok(app.monitor.devices.size < 2100); assert.ok(app.monitor.devices.has(mac(22)));
    // Only while a session is on is this computer's own load kept, zero included.
    assert.deepEqual(store.samples('busy', 0, now), []); list = [{ ...row(18, 'TV'), end: null, how: null }]; app.streamReportStep(); assert.deepEqual(store.samples('busy', 0, now).map((r) => [r.ts, r.down, r.up]), [[at(19), 33, 0.2], [at(19) + 10e3, 0, 0]]);
    assert.deepEqual(app.history('busy', 24).points, []); assert.deepEqual(app.history(`sig:${TV}`, 24).points, []); store.putSample(at(19), 'inside', 9e5, 0); assert.ok(app.history('inside', 1).points.length); // the charts' own route gives out traffic only
    list = [{ ...row(9, 'TV'), end: at(10) + 1e3 }]; store.putSample(at(10) + 8e3, 'busy', 77, 0.4); app.streamReportStep(); assert.deepEqual(app.snapshot().streamReport.sessions[0].hiccups[0].busy, { pc: 77, own: 0.4, usual: null, high: false }); // a hiccup as the session ends has its reading from just after
    later.set('watchers', JSON.parse(JSON.stringify(store.get('watchers'))));
  } finally { await app.stop(); }
  const again = make(later); try { await again.start(); list = [row(0, 'Couch')]; again.streamReportStep(); assert.deepEqual(on(again), { Couch: [PAD] }); } finally { await again.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('the sample page shows the card, and nothing in it is a real name or address', async () => {
  const { streamReportSample } = await import('../src/sources/demo.js');
  const r = streamReportSample(at(0));
  assert.equal(r.sample, true); assert.equal(r.sessions[0].end, null); assert.ok(r.sessions.length > 5);
  assert.ok(r.sessions.every((s, i) => i === 0 || s.start < r.sessions[i - 1].start)); // newest first, as the monitor sends them
  assert.deepEqual([...new Set(r.sessions.flatMap((s) => s.hiccups.map((h) => h.cause)))].sort(), ['network', 'pc', 'unknown']);
  assert.ok(r.sessions.every((s) => s.hiccups.every((h) => !('wifi' in h)))); // nothing marked: nothing said of any device's Wi-Fi
  // With the sample house's TV marked, the hiccups the picture was asked for again at say what was read of it, and two of them find their cause there.
  const w = streamReportSample(at(0), ['d-tv']); const seen = w.sessions.flatMap((s) => s.hiccups.filter((h) => h.wifi));
  assert.equal(seen.length, 5); assert.ok(seen.every((h) => h.kind === 'lost' && h.wifi.length === 1 && h.wifi[0].id === 'd-tv'));
  assert.deepEqual(seen.map((h) => h.cause), ['unknown', 'network', 'wifi', 'wifi', 'network']); assert.deepEqual(seen.map((h) => h.wifi[0].signal), ['strong', 'strong', 'weak', 'good', 'good']); assert.equal(seen[3].wifi[0].left, 'left');
  assert.ok(w.sessions.every((s) => s.who === 'Living room' && s.watch[0] === 'd-tv' && s.hiccups.every((h) => h.busy.pc > 0 && h.busy.own < 1))); assert.equal(w.sessions.flatMap((s) => s.hiccups).filter((h) => h.busy.high).length, 2);
  assert.ok(w.sessions.every((s) => s.hiccups.every((h) => h.kind !== 'lost' || h.wifi))); // every such hiccup in the sample has a reading, so its card never says one was missing
  // The sample house marks its living room TV, and the mark can be moved like on the real page.
  const { createDemo } = await import('../src/sources/demo.js'); const house = createDemo({ start: at(0) });
  assert.deepEqual(house.snapshot(at(0)).watch, ['d-tv']); assert.ok(house.snapshot(at(0)).streamReport.sessions.some((s) => s.hiccups.some((h) => h.wifi)));
  house.setWatch('d-tv', false); house.setWatch('d-ipad', true);
  assert.deepEqual(house.snapshot(at(0)).watch, ['d-ipad']); assert.ok(house.snapshot(at(0)).streamReport.sessions.every((s) => s.hiccups.every((h) => !h.wifi)));
});

test('a Wi-Fi cause that only the live log speaks for says so; a weak signal that was read, or an event that was read, stands by itself', async () => {
  const { createDemo } = await import('../src/sources/demo.js'); const { makeBrief } = await import('../src/analyst.js'); const { coverage } = await import('../src/coverage.js'); const { loadPage } = await import('./helpers/page.js');
  const TV = 'd-tv'; const slot = Math.floor(at(9) / MIN) * MIN; const ping = [0, 1, 2].map((i) => ({ ts: slot + i * MIN, down: 60, up: 0 }));
  const left = (more = {}) => ({ ts: at(10) - 9e3, kind: 'wifi-leave', device: TV, ...more }); const heard = left({ unverified: true });
  const judge = (rssi, events) => { const [h] = streamReport([{ start: at(0), end: at(60), how: 'left', detail: true, more: 0, hiccups: [{ ts: at(10), to: at(10), kind: 'lost', n: 1 }] }], { ping, watch: [TV], readings: [{ ts: at(9.5), id: TV, rssi, wired: false, linkMbps: null }], events, now: at(300) }).sessions[0].hiccups; return [h.cause, h.unverified === true, h.wifi[0].unverified === true]; };
  assert.deepEqual(judge(-50, [heard]), ['wifi', true, true]); assert.deepEqual(judge(-50, [left()]), ['wifi', false, false]); assert.deepEqual(judge(-80, [heard]), ['wifi', false, true]);
  assert.deepEqual(judge(-50, [{ ...heard, ts: at(10) - 12e3 }, left()]), ['wifi', false, false]); // both say it: the one that was read is told, though the other is a little earlier
  // a long run: an event that was read six minutes in did not start it, so the one heard just before is what is told
  const long = streamReport([{ start: at(0), end: at(60), how: 'left', detail: true, more: 0, hiccups: [{ ts: at(10), to: at(20), kind: 'lost', n: 5 }] }], { ping: Array.from({ length: 14 }, (_, i) => ({ ts: slot + i * MIN, down: 60, up: 0 })), watch: [TV], events: [heard, left({ ts: at(16) })], now: at(300) }).sessions[0].hiccups[0];
  assert.deepEqual([long.cause, long.unverified, long.wifi[0].leftAt], ['wifi', true, at(10) - 9e3]);
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url)); const NOON = new Date(2026, 0, 10, 12).getTime();
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const hic = (min, more, w) => ({ ts: NOON - min * MIN, kind: 'lost', n: 1, cause: 'wifi', ...more, wifi: [{ id: TV, rssi: -50, signal: 'strong', linkMbps: 866, left: 'left', leftAt: NOON - min * MIN - 9e3, ...w }] });
  snap.streamReport = { sessions: [{ start: NOON - 120 * MIN, end: NOON - 60 * MIN, how: 'left', detail: true, more: 0, hiccups: [hic(100, { unverified: true }, { unverified: true }), hic(90, {}, {}), hic(80, { unverified: true }, { unverified: true, rssi: null, signal: null, linkMbps: null })] }] };
  const page = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': () => snap } });
  const card = () => stripTags(page.html().match(/<section class="card stream">.*?<\/section>/)[0]);
  assert.match(card(), /3 hiccups: 1 while the device watching had weak Wi-Fi, or had just left or joined it, 2 as the device watching left or joined Wi-Fi, going by the router(&#39;|')s live log, which is not checked\./);
  page.click({ tbl: 'streamtimes' }); await page.settle();
  assert.match(card(), /left Wi-Fi 9 seconds before \(unverified; strong Wi-Fi signal, link 866 Mbps\)/); assert.match(card(), /left Wi-Fi 9 seconds before \(strong Wi-Fi signal, link 866 Mbps\)/); assert.match(card(), /left Wi-Fi 9 seconds before \(unverified\)/);
});
