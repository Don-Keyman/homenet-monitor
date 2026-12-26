// The stream report card: how each game-streaming session went, read from the log the streaming host on this computer keeps.
// Sunshine and the programs built from it all write the same kind of log: "[2026-01-31 20:25:11.123]: Info: CLIENT CONNECTED".
// This file only READS that log, once a minute, from where it left off. It sends nothing, changes nothing in the streaming
// host and never writes to, moves or closes the log. None of the log's words are kept or shown, so no device name or address
// in it goes anywhere: only when a session began and ended, and when the picture stumbled. Off unless streamReport.log is set.
import { openSync, readSync, fstatSync, closeSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const MIN = 60e3;
export const SETTLE_MS = 15e3; // the device watching always asks for a whole picture as a session starts: that is not a hiccup
export const SAME_MS = MIN; // signs of one kind this close together are one hiccup, with a count
export const SHORT_MS = MIN; // a session shorter than this never got going, and is not listed
export const NEAR_MS = 15e3; // a ping minute this close to a hiccup is "at the same moment"
export const WAIT_MS = 3 * MIN; // the ping log's minutes arrive a little late: a hiccup newer than this is not judged yet
export const STALE_MS = 10 * MIN; // what an earlier run remembered is taken up again only this soon after it was saved
const SLOW_MS = 100; // the same line the internet report card draws
const MAX_LINE = 2000; const MAX_HICCUPS = 40; const MAX_KEPT = 30; const MAX_FILES = 200;
const BACKLOG = 2 * 1024 * 1024; // one read takes no more of a file than its last 2 MB; what is older is skipped, not caught up on
const FIRST_FILES = 8; // a first read goes through this many of the newest files, so a session already going is found and the card starts with a few days on it
const HEAD = 64; // a mark made from this much of a file's beginning tells it from the one the host starts in its place. Only the mark is kept: a log rolled in the middle of a line begins with any words at all.
const NOT_THERE = "The streaming host's log is not where streamReport.log says.";
const UNREADABLE = "The streaming host's log could not be read.";
const NOT_A_HOST_LOG = "Lines are being read, but none of them looks like a streaming host's log. Each line has to start like [2026-01-31 20:25:11.123]: Info:";

const LINE = /^\uFEFF?\[(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?\]: (\w+): (.*)$/;
const LOG_NAME = /\.log(\.\d+)?$/i; // in a folder: the log and the numbered ones it was rolled into
const STARTED = /^\w+ version: /; // the first thing the host writes each time it starts
const TIMEOUT = /(^|: )Ping Timeout$/; // "Initial Ping Timeout" is a session that never began: it is left to end by itself, too short to list
// What counts as a hiccup, by the words the host uses. Only the kind is kept, never the line.
const SIGNS = [
  // 'lost': the device watching says picture data never reached it, or the host slowed down because packets went missing
  ['lost', /IDX_REQUEST_IDR_FRAME|IDX_INVALIDATE_REF_FRAMES|Adaptive video pacing: cut/],
  // 'send': this computer could not hand the picture to its own network card
  ['send', /WSASendMsg\(\)(?: batch)? failed|Video frame send aborted/],
  // 'screen': this computer's own screen capture or picture encoder stumbled or started again
  ['screen', /capture reinit|forcing re-?init|Capture restart request|Capture size changed|Couldn't acquire next frame|Could not encode video packet|encode wait timeout|Hang detected/i],
];
// shortcut: the wording was checked against Sunshine's source and one real log of a program built from it; add a line here when a host words a sign differently.

/**
 * Follows the host's lines and keeps the sessions. feed(line) is true for a line of the host's own shape.
 * A session runs from CLIENT CONNECTED to CLIENT DISCONNECTED ('left'). The other ends: the device watching stopped
 * answering ('lost'), it was ended on this computer ('host': the host stopped or started again, or the game was closed), or the end was never seen (null).
 * shortcut: one session at a time. Two devices watching at once are told as one session that ends when the first leaves; count the host's "active sessions" figure if anyone streams to two.
 * @param {{open?: object|null, last?: number}} [from]  where an earlier reader stopped
 */
export function createSessionReader({ open = null, last = 0 } = {}) {
  const done = [];
  const close = (ts, how) => { const s = open; open = null; if (ts - s.start >= SHORT_MS) done.push({ start: s.start, end: ts, how, detail: s.detail, hiccups: s.hiccups, more: s.more }); };
  const hiccup = (ts, kind) => {
    const h = open.hiccups.findLast((x) => x.kind === kind);
    if (h && ts - h.to <= SAME_MS) { h.to = ts; h.n++; } else if (open.hiccups.length < MAX_HICCUPS) open.hiccups.push({ ts, to: ts, kind, n: 1 });
    else { if (!(ts - open.over <= SAME_MS)) open.more++; open.over = ts; } // past what the list holds, signs close together are still one
  };
  return {
    feed(line) {
      const m = LINE.exec(line); if (!m) return false;
      const ts = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6], +(m[7] || 0)).getTime(); const msg = m[9]; // the host writes its own local time
      // shortcut: the hour that comes twice the night the clocks go back is read as its first pass, so a session over it is told an hour short; add the hour when a line is earlier than the one before it, if that night matters.
      if (STARTED.test(msg)) { if (open) close(last, 'host'); } // the host started with a session still open: it ended when the host did
      else if (msg === 'CLIENT CONNECTED') { if (open) close(last, null); open = { start: ts, detail: false, hiccups: [], more: 0 }; }
      else if (open) {
        if (m[8] === 'Debug' || m[8] === 'Verbose') open.detail = true; // only a log this wordy notes the picture being asked for again
        if (msg === 'CLIENT DISCONNECTED') close(ts, 'left');
        else if (TIMEOUT.test(msg)) close(ts, 'lost');
        else if (msg === 'Session ended' || msg === 'Process terminated') close(ts, 'host'); // reached only when the device did not leave first: the host ended it, or the game it was showing was closed
        else if (ts - open.start >= SETTLE_MS) { const sign = SIGNS.find(([, re]) => re.test(msg)); if (sign) hiccup(ts, sign[0]); }
      }
      last = ts; return true;
    },
    /** The sessions finished since the last take. */
    take: () => done.splice(0),
    open: () => open, last: () => last,
  };
}

/**
 * Follows the log on disk. `path` is the log file, or the folder the host keeps its logs in (the newest one is followed).
 * read() takes in what was added since the last read. sessions() is every session known, oldest first, the one still going
 * last with end: null. state() is what to save so the next start carries on where this one stopped.
 * A log rolled into a new file is followed by what the file is, not what it is called, so the lines written just before the
 * roll are not missed.
 * @param {object} o
 * @param {null|object} [o.kept]  what state() gave an earlier run
 * @param {number} [o.keepMs]  sessions older than this are dropped
 */
export function createStreamTail({ path, now = Date.now, kept = null, keepMs = 30 * 86400e3, io = { openSync, readSync, fstatSync, closeSync, readdirSync, statSync } }) {
  // After a longer stop the files in between may be gone, so a session left open then cannot be trusted to still be the one going.
  const fresh = Boolean(kept && now() - kept.at < STALE_MS && now() >= kept.at);
  let cur = fresh && kept.cur ? { ...kept.cur } : null;
  let reader = createSessionReader(fresh ? { open: kept.open, last: kept.last } : {});
  let done = kept && Array.isArray(kept.done) ? kept.done.slice() : [];
  // What was open before a long stop is listed with its end not known. Going through the files again replaces it when they still hold it.
  const park = (open, last) => { if (open && last - open.start >= SHORT_MS) done = done.filter((d) => d.start !== open.start).concat({ start: open.start, end: last, how: null, detail: Boolean(open.detail), hiccups: open.hiccups || [], more: open.more || 0 }); };
  if (kept && !fresh) park(kept.open, kept.last);
  let readAt = fresh ? kept.at : null; // a long gap between two reads (the card switched off, the PC asleep) is a long stop too
  const stale = () => readAt !== null && now() - readAt > STALE_MS;
  const places = new Map(cur ? [[cur.id, cur]] : []); // where each file already read was left: going back to one never reads it twice
  let note = null; let seen = 0; let used = 0; // lines read since the start, and how many were the host's
  const list = () => {
    const st = io.statSync(path, { bigint: true });
    const paths = st.isDirectory() ? io.readdirSync(path).filter((n) => LOG_NAME.test(n)).sort().slice(-MAX_FILES).map((n) => join(path, n)) : [path];
    return paths.map((p) => {
      try { const s = p === path ? st : io.statSync(p, { bigint: true }); return s.isFile() ? { path: p, id: s.ino ? String(s.ino) : p, size: Number(s.size), mtime: Number(s.mtimeMs) } : null; } catch { return null; }
    }).filter(Boolean).sort((a, b) => a.mtime - b.mtime || b.size - a.size); // written to last comes last; of two written in the same instant, the emptier is the newer
  };
  /**
   * Feeds the whole lines of one file from `from` on, and gives where the next read starts and the mark of how the file begins.
   * A file that is shorter than `from`, or begins differently than `head`, was started afresh by the host and is read from its top.
   * shortcut: a host that rolls its log in the middle of a line loses that one line to this reader; join the two halves if a session's end is ever missed that way.
   */
  const readFrom = (file, from, head = null) => {
    let fd = null;
    try {
      fd = io.openSync(file.path, 'r'); const size = io.fstatSync(fd).size; // asked of the open file: a folder's own list can be behind while the host holds the file open
      const hb = Buffer.alloc(HEAD); // a log's first line carries the time to the millisecond, so no two logs begin alike; a file still shorter than this has no mark yet
      const first = io.readSync(fd, hb, 0, HEAD, 0) === HEAD ? createHash('sha256').update(hb).digest('hex').slice(0, 16) : null;
      let at = from > size || (from > 0 && head && first !== head) ? 0 : from;
      const skipped = size - at > BACKLOG; if (skipped) at = size - BACKLOG;
      if (size <= at) return { at, head: first };
      const buf = Buffer.alloc(size - at); const got = io.readSync(fd, buf, 0, buf.length, at);
      const cut = got > 0 ? buf.lastIndexOf(10, got - 1) : -1;
      if (cut < 0) return { at: got > 4 * MAX_LINE ? at + got : at, head: first }; // no whole line yet; a stretch this long with no line end is not a log line, so it is let go
      const lines = buf.toString('utf8', 0, cut).split('\n'); if (skipped) lines.shift(); // the first one may be cut in half
      for (const l of lines) { if (!l.trim()) continue; seen++; if (l.length <= MAX_LINE && reader.feed(l.trimEnd())) used++; }
      return { at: at + cut + 1, head: first };
    } finally { if (fd !== null) { try { io.closeSync(fd); } catch { /* already closed */ } } }
  };
  return {
    note: () => note,
    read() {
      if (stale()) { park(reader.open(), reader.last()); reader = createSessionReader(); cur = null; places.clear(); }
      readAt = now();
      try {
        const files = list();
        if (!files.length) { note = NOT_THERE; return; }
        for (const id of places.keys()) if (!files.some((f) => f.id === id)) places.delete(id);
        const go = (f) => { const p = places.get(f.id); cur = { id: f.id, ...readFrom(f, p ? p.at : 0, p ? p.head : null) }; places.set(f.id, cur); };
        const live = files[files.length - 1]; const mine = cur && files.find((f) => f.id === cur.id);
        if (mine) go(mine); // the file being followed, wherever it is now: to its end
        // Then on to the newest file. With nothing followed yet, a few files back, so a session already going is found.
        // shortcut: the file written to last is the one followed, so a folder is taken to hold one program's logs; follow every file that grows if a host ever shares its folder.
        if (mine !== live) (cur ? [live] : files.slice(-FIRST_FILES)).forEach(go);
        note = seen > 20 && !used ? NOT_A_HOST_LOG : null;
      } catch (e) { note = e && e.code === 'ENOENT' ? NOT_THERE : UNREADABLE; }
      const cutoff = now() - keepMs;
      for (const s of reader.take()) { done = done.filter((d) => d.start !== s.start); done.push(s); } // read again, a session replaces what was kept of it
      done = done.filter((s) => s.end >= cutoff).sort((a, b) => a.start - b.start).slice(-MAX_KEPT);
    },
    sessions() { const o = stale() ? null : reader.open(); return o ? [...done.filter((d) => d.start !== o.start), { ...o, end: null, how: null }] : done.slice(); },
    state: () => ({ at: now(), cur, open: reader.open(), last: reader.last(), done }),
  };
}

/**
 * The report for the page: the sessions newest first, and for each hiccup what the ping log saw at that moment. Pure.
 * cause is 'pc' (this computer's own doing: it could not send, or its screen capture stumbled), 'network' (the ping log lost
 * pings or ran slow at the same moment), 'unknown' (the ping log was being kept and saw nothing), 'unwatched' (no ping log
 * covers that moment), or null (too new to judge: the ping log's minutes arrive late).
 * @param {Array<{start, end, how, detail, hiccups: Array<{ts, to, kind, n}>, more}>} sessions
 * @param {object} o
 * @param {Array<{ts, down, up}>} [o.ping]  one row a minute: down = pings answered, up = pings lost
 * @param {Array<{ts, down, up}>} [o.pingms]  one row a minute: down = average ms
 */
export function streamReport(sessions, { ping = [], pingms = [], now }) {
  const lostAt = new Map(ping.filter((r) => r.down + r.up > 0).map((r) => [r.ts, r.up])); const msAt = new Map(pingms.map((r) => [r.ts, r.down]));
  const judge = (h) => {
    if (h.kind !== 'lost') return { cause: 'pc' };
    const to = h.to ?? h.ts; if (now - to < WAIT_MS) return { cause: null };
    let watched = false; let lost = 0; let slow = false;
    for (let t = Math.floor((h.ts - NEAR_MS) / MIN) * MIN; t <= to + NEAR_MS; t += MIN) { if (!lostAt.has(t)) continue; watched = true; lost += lostAt.get(t); if (msAt.get(t) >= SLOW_MS) slow = true; }
    return !watched ? { cause: 'unwatched' } : lost || slow ? { cause: 'network', lost, slow } : { cause: 'unknown' };
  };
  return { sessions: [...sessions].sort((a, b) => b.start - a.start).map((s) => ({ start: s.start, end: s.end ?? null, how: s.how || null, detail: Boolean(s.detail), more: s.more || 0, hiccups: (s.hiccups || []).map((h) => ({ ts: h.ts, kind: h.kind, n: h.n, ...judge(h) })) })) };
}
