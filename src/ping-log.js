// The internet report card: how steady the line has been, worked out from a ping log this computer already keeps.
// The log is a text file some other window writes, one line a second: "HH:MM:SS Reply from <address>: bytes=32 time=8ms TTL=57".
// It may be saved two bytes a letter (UTF-16, what Windows PowerShell writes) or one (what cmd and newer PowerShell write).
// This file only READS that file, once a minute, from where it left off. It sends nothing, starts no ping and never
// writes to, moves or closes the log. Off unless pingLog.file is set.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';

const MIN = 60e3; const HOUR = 3600e3;
const QUIET_READS = 3; // this many reads in a row with nothing added (three minutes), and the page says so
const NO_LINE_READ = 'Lines are being added to the ping log, but none of them can be read. Each line has to start with the time, like 20:25:11, followed by what ping wrote.';
const NOTHING_NEW = 'Nothing is being added to the ping log. The window that writes it may have stopped.';
const NOTHING_KEPT = 'Nothing is being added to the ping log. The monitor keeps trying to start it again.';
const TAKE_UP_MS = 10 * MIN; // a monitor started again this soon reads on from where the last one stopped
const MAX_WAIT = 6; // Windows' ping waits four seconds for an answer, then one more before the next try
const MAX_READ = 512 * 1024; // one read never takes more than this; a longer backlog is skipped, not caught up on
const LINE = /^(\d\d):(\d\d):(\d\d) (.*)$/;
// Windows writes ping's lines in its own language, so they are told apart by shape, not by words.
// An answer ends with the time taken and, for most addresses, TTL: "... time=8ms TTL=57", "... Zeit=8ms TTL=57", "... temps=8 ms TTL=57".
const REPLY = /^[^,]*[=<]\s*(\d+)\s*[^\s\d=]{1,3}(\s+TTL=\d+)?$/i;
// A ping lost is a plain sentence with no figure in it: "Request timed out.", "Zielhost nicht erreichbar."
// Headings end with a colon and the statistics carry "=" or a comma, so neither is counted.
// The last three are the East Asian full stop as ping-keep.js writes it, one byte a letter: Japanese, simplified Chinese, Taiwan.
const LOST = /^[^=]*(?:[.\u3002]|\u0081B|\u00a1\u00a3|\u00a1C)$/;
// shortcut: checked against English lines from a real log and German, French and Spanish lines written from memory; add a language's own lines to the test when someone reports one that is not read.

/** One line of the log: { ts, ok, ms } for a ping answered or lost, or null for anything else (headings, statistics, blank). */
export function parsePingLine(line, now) {
  const m = LINE.exec(String(line).trim()); if (!m) return null;
  const rest = m[4].trim(); const r = REPLY.exec(rest); if (!r && !LOST.test(rest)) return null;
  const d = new Date(now); d.setHours(Number(m[1]), Number(m[2]), Number(m[3]), 0);
  let ts = d.getTime(); if (ts - now > 12 * 3600e3) ts = d.setDate(d.getDate() - 1); else if (now - ts > 12 * 3600e3) ts = d.setDate(d.getDate() + 1); // a line from just across midnight
  if (now - ts > HOUR / 2 && new Date(ts + HOUR).getHours() === d.getHours()) ts += HOUR; // the night the clocks go back has this hour twice: the nearer one is meant
  if (Math.abs(ts - now) > 2 * 3600e3) return null; // the log carries no date: a line far from now cannot be placed
  return r ? { ts, ok: true, ms: Number(r[1]) } : { ts, ok: false, ms: null };
}

/**
 * Follows the log. read() gives the whole minutes finished since the last read: [{ ts, ok, miss, avgMs, maxMs }].
 * It starts at the end of the file (the lines carry no date, so older ones cannot be placed), or where the last run stopped
 * a few minutes ago, and starts again from the end if the file shrank or grew by more than one read can take.
 * A ping that is not answered takes Windows several seconds to give up on, so in a row of lost ones each stands for the
 * seconds since the one before it: counted by the line, an outage would be told five times too short.
 * idle() is how many reads in a row found nothing new, a file that is not there included: the sign that nobody is writing it.
 * `kept` says the monitor starts the log's writer itself (pingLog.ping), which changes the words for a log gone quiet.
 * `from` is what state() gave the run before: where it stopped, the minutes it had begun, and the ping it last saw lost.
 * `io` is there so a test reads no real file.
 */
export function createPingTail({ file, now = Date.now, kept = false, from = null, io = { openSync, readSync, fstatSync, closeSync } }) {
  const on = from && from.file === file && now() >= from.when && now() - from.when < TAKE_UP_MS;
  let at = on ? from.at : null; let carry = Buffer.alloc(0); const open = new Map(on ? from.open.map((b) => [b.ts, b]) : []); let note = null; let lostAt = on ? from.lostAt ?? null : null;
  let quiet = 0; let lines = 0; let used = 0; // reads in a row that found nothing new; lines read since the start, and how many were a ping
  const add = (p) => {
    const slot = Math.floor(p.ts / MIN) * MIN; const b = open.get(slot) || { ts: slot, ok: 0, miss: 0, sum: 0, maxMs: 0 };
    if (p.ok) { b.ok++; b.sum += p.ms; b.maxMs = Math.max(b.maxMs, p.ms); lostAt = null; }
    else { const s = lostAt === null ? 1 : (p.ts - lostAt) / 1000; b.miss += s > 1 && s <= MAX_WAIT ? s : 1; lostAt = p.ts; }
    open.set(slot, b);
  };
  return {
    note: () => note,
    idle: () => quiet,
    state: () => (at === null ? null : { file, when: now(), at: at - carry.length, lostAt, open: [...open.values()] }),
    read() {
      let fd = null;
      try {
        fd = io.openSync(file, 'r'); const size = io.fstatSync(fd).size;
        if (at === null || size < at || size - at > MAX_READ) { at = size; carry = Buffer.alloc(0); quiet = 0; lostAt = null; } // a lost ping before the gap is not the start of one after it
        else if (size === at) quiet++;
        else if (size > at) {
          quiet = 0; const buf = Buffer.alloc(size - at); const got = io.readSync(fd, buf, 0, buf.length, at); at += got;
          let data = Buffer.concat([carry, buf.subarray(0, got)]);
          // Windows PowerShell writes two bytes a letter (UTF-16), so every other byte is zero. cmd and newer PowerShell write one byte a letter.
          // Told by the file's first letters, as its writer does: a power cut can leave zero bytes at the end of either kind.
          const head = Buffer.alloc(64); const enc = head.subarray(0, io.readSync(fd, head, 0, 64, 0)).includes(0) ? 'utf16le' : 'utf8';
          const whole = enc === 'utf8' ? data.length : data.length - (data.length % 2); carry = data.subarray(whole); data = data.subarray(0, whole);
          const text = data.toString(enc); const cut = text.lastIndexOf('\n');
          if (cut < 0) carry = Buffer.concat([data, carry]);
          else {
            carry = Buffer.concat([Buffer.from(text.slice(cut + 1), enc), carry]);
            const t = now();
            for (const line of text.slice(0, cut).split('\n')) { const p = parsePingLine(line.replace(/^﻿/, ''), t); if (line.trim()) lines++; if (p) { used++; add(p); } }
          }
          if (carry.length > 4096) carry = Buffer.alloc(0); // never a line: let it go
        }
        note = lines && !used ? NO_LINE_READ : quiet >= QUIET_READS ? (kept ? NOTHING_KEPT : NOTHING_NEW) : null;
      } catch (e) { quiet++; note = e && e.code === 'ENOENT' ? 'The ping log file is not there.' : 'The ping log could not be read.'; }
      finally { if (fd !== null) { try { io.closeSync(fd); } catch { /* already closed */ } } }
      const nowSlot = Math.floor(now() / MIN) * MIN; const done = [];
      for (const [slot, b] of [...open].sort((a, b) => a[0] - b[0])) {
        if (slot >= nowSlot) continue;
        open.delete(slot); done.push({ ts: b.ts, ok: b.ok, miss: b.miss, avgMs: b.ok ? Math.round(b.sum / b.ok) : 0, maxMs: b.maxMs });
      }
      return done;
    },
  };
}

const GAP_MS = 5 * MIN; // an outage still there after a stretch this long that nobody watched (the PC started again, say) is the same one
const OUTAGE_MISSES = 10; // a minute with this many seconds of lost pings or more is part of an outage; fewer are stray lost pings
const SLOW_MS = 100;
const MAX_STRAYS = 50; // the page lists this many at most; strayLost still counts them all
const MAX_TROUBLES = 50; // the same for the trouble list; outages and slowMin still count them all

/**
 * The report over a stretch of time, from the saved minutes. Pure.
 * @param {Array<{ts: number, down: number, up: number}>} pings  one row a minute: down = pings answered, up = pings lost
 * @param {Array<{ts: number, down: number, up: number}>} speeds  one row a minute: down = average ms, up = slowest ms
 * @returns {null | {from, to, watchedMin, spanMin, answered, lost, upPct, outages, longest: null|{ts, seconds}, strayLost, slowMin, worstMs, strays: Array<{ts, lost}>, troubles: Array<{ts, kind: 'out', seconds} | {ts, kind: 'slow', minutes, worstMs}>}}
 */
export function pingReport(pings, speeds, { from, to }) {
  const rows = (pings || []).filter((r) => r.ts >= from && r.ts <= to && r.down + r.up > 0); if (!rows.length) return null;
  let answered = 0; let lost = 0; let strayLost = 0; const runs = []; let run = null; const strays = [];
  for (const r of rows) {
    answered += r.down; lost += r.up;
    const same = run && r.ts - run.end <= GAP_MS;
    if (r.up >= OUTAGE_MISSES || (same && !r.down)) { // a minute only partly watched, with nothing answered in it, belongs to the outage it follows
      if (same) { run.end = r.ts; run.seconds += r.up; } else { run = { ts: r.ts, end: r.ts, seconds: r.up }; runs.push(run); }
    } else { run = null; strayLost += r.up; if (r.up > 0) strays.push({ ts: r.ts, lost: r.up }); }
  }
  let slowMin = 0; let worstMs = 0; const slows = []; let slow = null;
  for (const r of speeds || []) {
    if (r.ts < from || r.ts > to) continue; worstMs = Math.max(worstMs, r.up || 0);
    if (r.down < SLOW_MS) continue; slowMin++;
    if (slow && r.ts - slow.end <= MIN) { slow.end = r.ts; slow.minutes++; slow.worstMs = Math.max(slow.worstMs, r.up || 0); } else { slow = { ts: r.ts, end: r.ts, minutes: 1, worstMs: r.up || 0 }; slows.push(slow); }
  }
  // The trouble list: each outage and each slow stretch with when it began and how long it ran, newest first.
  const troubles = [...runs.map((x) => ({ ts: x.ts, kind: 'out', seconds: x.seconds })), ...slows.map((x) => ({ ts: x.ts, kind: 'slow', minutes: x.minutes, worstMs: x.worstMs }))]
    .sort((a, b) => b.ts - a.ts).slice(0, MAX_TROUBLES);
  const longest = runs.reduce((a, x) => (!a || x.seconds > a.seconds ? x : a), null);
  const first = rows[0].ts; const total = answered + lost;
  return {
    from: first, to, watchedMin: rows.length, spanMin: Math.max(rows.length, Math.round((to - first) / MIN)),
    answered, lost, upPct: Math.floor((answered / total) * 10000) / 100, // rounded down, so it never says 100 with a ping lost
    outages: runs.length, longest: longest ? { ts: longest.ts, seconds: longest.seconds } : null, strayLost, slowMin, worstMs,
    strays: strays.slice(-MAX_STRAYS).reverse(), // the minutes that lost a ping or a few outside an outage, newest first
    troubles,
  };
}
