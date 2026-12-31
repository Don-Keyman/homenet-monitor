// The stream report card: how each game-streaming session went, read from the log the streaming host on this computer keeps.
// Sunshine and the programs built from it all write the same kind of log: "[2026-01-31 20:25:11.123]: Info: CLIENT CONNECTED".
// This file only READS that log, once a minute, from where it left off. It sends nothing, changes nothing in the streaming
// host and never writes to, moves or closes the log. Kept from it: when a session began and ended, when the picture stumbled, and
// the name the watching device was paired under. No address and no other words of it are kept. Off unless streamReport.log is set.
// Each hiccup is then held against the ping log, against how busy this computer was, and against what the monitor's own
// once-a-minute reading said of the device watching. That reading is the one already being taken: nothing more is asked.
import { openSync, readSync, fstatSync, closeSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { cleanText, signalWord } from './util.js';

const MIN = 60e3;
export const SETTLE_MS = 15e3; // the device watching always asks for a whole picture as a session starts: that is not a hiccup
export const SAME_MS = MIN; // signs of one kind this close together are one hiccup, with a count
export const SHORT_MS = MIN; // a session shorter than this never got going, and is not listed
export const NEAR_MS = 15e3; // a ping minute this close to a hiccup is "at the same moment"
export const WAIT_MS = 3 * MIN; // the ping log's minutes arrive a little late: a hiccup newer than this is not judged yet
export const STALE_MS = 10 * MIN; // what an earlier run remembered is taken up again only this soon after it was saved
export const RETUNE_MS = 2e3; // the picture asked for again this soon after the device watching changed the stream's quality is part of that change
export const READ_MS = 90e3; // the router is read once a minute: a reading this close to a hiccup is the one from that moment
export const LEFT_MS = MIN; // a device leaving or joining Wi-Fi this long before a hiccup is told with it
export const BUSY_MS = 12e3; // how busy this computer is, is read every 10 seconds: a reading this close to a hiccup covers it
export const BUSIER = 20; // points above the session's usual that count as busier than usual
const USUAL_MIN = 12; // fewer readings than this, two minutes' worth, do not make a "usual"
const STATE = 2; // what the saved state holds. One from before the paired names is carried on from only with a session still open, whose beginning may be too far back to find again; else the logs still there are gone through again for the names.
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
const TIMEOUT = /(^|: )(Initial )?Ping Timeout$/; // "Initial" is a session that never began: over in seconds, so too short to list
const LEFT = { 'wifi-leave': 'left', 'wifi-steer': 'steered', 'wifi-join': 'joined' }; // the saved events that say a device's Wi-Fi link broke or was made again
const RETUNE = / set runtime bitrate to \d/; // the device watching asked for another quality: the whole picture it asks for with that is not a hiccup
// The name the watching device was paired under: noted as its session is set up, just before CLIENT CONNECTED, and again when it changes the quality.
const SETUP = / client_name='(?!')(.+?)'(?= \w+=|\.?$)/; const CLIENT = /^Client \[(.+)\] set runtime bitrate to \d/;
const WHO_MS = MIN; // a name noted longer than this before a session began was for another one
// shortcut: these are the words of one program built from Sunshine; a host that notes no name has its sessions listed without one. Add its words here if that host is ever used.
const WHOLE = /IDX_REQUEST_IDR_FRAME/; // that request. Picture data reported lost, or the host slowing down, still counts just after a change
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

/** An open session as it is listed once over. */
const ended = (s, end, how) => ({ start: s.start, end, how, detail: Boolean(s.detail), hiccups: s.hiccups || [], more: s.more || 0, ...(s.who ? { who: s.who } : {}) });

/**
 * Follows the host's lines and keeps the sessions. feed(line) is true for a line of the host's own shape.
 * A session runs from CLIENT CONNECTED to CLIENT DISCONNECTED ('left'). The other ends: the device watching stopped
 * answering ('lost'), it was ended on this computer ('host': the host stopped or started again, or the game was closed), or the end was never seen (null).
 * shortcut: a host that is killed in mid-session and not started again leaves no end, so its session stays the one going; at the usual log level a long quiet session looks just the same. Ask Windows whether the host still runs if that is ever seen.
 * shortcut: one session at a time. Two devices watching at once are told as one session that ends when the first leaves; count the host's "active sessions" figure if anyone streams to two.
 * @param {{open?: object|null, last?: number, named?: object|null}} [from]  where an earlier reader stopped
 */
export function createSessionReader({ open = null, last = 0, named = null } = {}) {
  const done = []; let jumped = false; // named: the name last noted for a session still to begin, and when. jumped: whether lines were passed over
  const close = (ts, how) => { const s = open; open = null; if (ts - s.start >= SHORT_MS) done.push(ended(s, ts, how)); };
  const hiccup = (ts, kind) => {
    const h = open.hiccups.findLast((x) => x.kind === kind);
    if (h && ts - h.to <= SAME_MS) { h.to = ts; h.n++; } else if (open.hiccups.length < MAX_HICCUPS) open.hiccups.push({ ts, to: ts, kind, n: 1 });
    else { // past what the list holds, signs of one kind close together are still one; each kind is counted by itself, as in the list
      const over = open.over && typeof open.over === 'object' ? open.over : (open.over = {}); // an earlier run saved one time for every kind
      if (!(ts - over[kind] <= SAME_MS)) open.more++; over[kind] = ts;
    }
  };
  return {
    /** `since` is a time this line is known to have been written after, when there is one. */
    feed(line, since = 0) {
      const m = LINE.exec(line); if (!m) return false;
      let ts = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6], +(m[7] || 0)).getTime(); const msg = m[9]; // the host writes its own local time
      // The night the clocks go back has one hour twice. A line earlier than what came before it is from the second pass.
      if (Math.max(last, since) - ts > MIN && new Date(ts + 60 * MIN).getHours() === +m[4]) ts += 60 * MIN;
      if (jumped) { jumped = false; if (open && ts - last > STALE_MS) close(last, null); } // what ended it can be among the lines passed over: its end is not known
      if (STARTED.test(msg)) { if (open) close(last, 'host'); } // the host started with a session still open: it ended when the host did
      else if (msg === 'CLIENT CONNECTED') { if (open) close(last, null); open = { start: ts, detail: false, hiccups: [], more: 0, ...(named && ts - named.ts <= WHO_MS ? { who: named.who } : {}) }; named = null; } // one name for one session: another device can join within the minute, and the host then notes no name
      else if (SETUP.test(msg)) { const who = cleanText(SETUP.exec(msg)[1], 40); if (who) named = { who, ts }; } // while another session is still open this is the next one being set up
      else if (open) {
        if (m[8] === 'Debug' || m[8] === 'Verbose') open.detail = true; // only a log this wordy notes the picture being asked for again
        if (msg === 'CLIENT DISCONNECTED') close(ts, 'left');
        else if (TIMEOUT.test(msg) && !(/Initial/.test(msg) && ts - open.start >= SHORT_MS)) close(ts, 'lost'); // 'Initial' is said of a try to connect: well into a session it is another device's
        else if (msg === 'Session ended' || msg === 'Process terminated') close(ts, 'host'); // reached only when the device did not leave first: the host ended it, or the game it was showing was closed
        else if (RETUNE.test(msg)) { open.tuned = ts; const who = CLIENT.test(msg) && !open.who ? cleanText(CLIENT.exec(msg)[1], 40) : null; if (who) open.who = who; }
        else if (ts - open.start >= SETTLE_MS) { const sign = SIGNS.find(([, re]) => re.test(msg)); if (sign && !(WHOLE.test(msg) && ts - open.tuned <= RETUNE_MS)) hiccup(ts, sign[0]); }
      }
      last = ts; return true;
    },
    /** The sessions finished since the last take. */
    take: () => done.splice(0),
    /** Said before the first line after a stretch that was passed over. */
    jump: () => { jumped = true; },
    open: () => open, last: () => last, named: () => named,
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
  // One read from another place (streamReport.log was changed) is not followed on from either.
  const fresh = Boolean(kept && (kept.v === STATE || kept.open) && (kept.path === undefined || kept.path === path) && now() - kept.at < STALE_MS && now() >= kept.at);
  let cur = fresh && kept.cur ? { ...kept.cur } : null;
  let reader = createSessionReader(fresh ? { open: kept.open, last: kept.last, named: kept.named } : {});
  let done = kept && Array.isArray(kept.done) ? kept.done.slice() : [];
  // What was open before a long stop is listed with its end not known. Going through the files again replaces it when they still hold it.
  const park = (open, last) => { if (open && last - open.start >= SHORT_MS) done = done.filter((d) => d.start !== open.start).concat(ended(open, last, null)); };
  if (kept && !fresh) park(kept.open, kept.last);
  let readAt = fresh ? kept.at : null; // when the log was last read. A long gap (the card switched off, the PC asleep, a log that cannot be read) is a long stop too
  let gap = null; // the session that was going as such a gap began, the gap's two ends, and whether the host wrote anything well inside it: then the PC was not asleep
  const stale = () => readAt !== null && now() - readAt > STALE_MS;
  const places = new Map(cur ? [[cur.id, cur]] : []); // where each file already read was left: going back to one never reads it twice
  let note = null; let seen = 0; let used = 0; // lines read since the start, and how many were the host's
  const list = () => {
    const st = io.statSync(path, { bigint: true });
    // A folder: every log in it. One file: that file, and the numbered copies the host rolled it into beside it, so the lines written just before a roll are still found.
    const dir = st.isDirectory() ? path : dirname(path); const base = basename(path).toLowerCase(); // Windows opens a file whatever case its name is typed in
    const rolled = (n) => n.toLowerCase().startsWith(`${base}.`) && /^\d+$/.test(n.slice(base.length + 1));
    let names = []; try { names = io.readdirSync(dir); } catch (e) { if (dir === path) throw e; } // one file whose folder cannot be listed is still read, without its copies
    const paths = names.filter(dir === path ? (n) => LOG_NAME.test(n) : rolled).sort().map((n) => join(dir, n)).concat(dir === path ? [] : path);
    return paths.map((p) => {
      try { const s = p === path ? st : io.statSync(p, { bigint: true }); return s.isFile() ? { path: p, id: s.ino ? String(s.ino) : p, size: Number(s.size), mtime: Number(s.mtimeMs) } : null; } catch { return null; }
    }).filter(Boolean).sort((a, b) => a.mtime - b.mtime || b.size - a.size).slice(-MAX_FILES); // written to last comes last; of two written in the same instant, the emptier is the newer
  };
  /**
   * Feeds the whole lines of one file from `from` on, and gives where the next read starts and the mark of how the file begins.
   * A file that is shorter than `from`, or begins differently than `head`, was started afresh by the host and is read from its top.
   * `since` is when it was last read to its end.
   * shortcut: a host that rolls its log in the middle of a line loses that one line to this reader; join the two halves if a session's end is ever missed that way.
   */
  const readFrom = (file, from, head = null, since = 0) => {
    let fd = null;
    try {
      fd = io.openSync(file.path, 'r'); const size = io.fstatSync(fd).size; // asked of the open file: a folder's own list can be behind while the host holds the file open
      const hb = Buffer.alloc(HEAD); // a log's first line carries the time to the millisecond, so no two logs begin alike; a file still shorter than this has no mark yet
      const first = io.readSync(fd, hb, 0, HEAD, 0) === HEAD ? createHash('sha256').update(hb).digest('hex').slice(0, 16) : null;
      let at = from > size || (from > 0 && head && first !== head) ? 0 : from;
      if (at < from) since = 0; // from its top: not what was added since the last read
      const skipped = size - at > BACKLOG; if (skipped) { at = size - BACKLOG; reader.jump(); }
      if (size <= at) return { at, head: first };
      const buf = Buffer.alloc(size - at); const got = io.readSync(fd, buf, 0, buf.length, at);
      const cut = got > 0 ? buf.lastIndexOf(10, got - 1) : -1;
      if (cut < 0) return { at: got > 4 * MAX_LINE ? at + got : at, head: first }; // no whole line yet; a stretch this long with no line end is not a log line, so it is let go
      const lines = buf.toString('utf8', 0, cut).split('\n'); if (skipped) lines.shift(); // the first one may be cut in half
      for (const l of lines) { if (!l.trim()) continue; seen++; if (l.length <= MAX_LINE && reader.feed(l.trimEnd(), since)) { used++; const t = reader.last(); if (gap && t > gap.from + 2 * MIN && t < gap.to - 2 * MIN) gap.awake = true; } }
      return { at: at + cut + 1, head: first };
    } finally { if (fd !== null) { try { io.closeSync(fd); } catch { /* already closed */ } } }
  };
  return {
    note: () => note,
    read() {
      if (stale()) {
        const o = reader.open(); if (o) gap = { start: o.start, from: readAt, to: now() };
        park(o, reader.last()); reader = createSessionReader(); cur = null; places.clear();
      }
      try {
        const files = list();
        if (!files.length) { note = NOT_THERE; return; }
        for (const id of places.keys()) if (!files.some((f) => f.id === id)) places.delete(id);
        const go = (f, since) => { const p = places.get(f.id); cur = { id: f.id, ...readFrom(f, p ? p.at : 0, p ? p.head : null, since) }; places.set(f.id, cur); };
        const live = files[files.length - 1]; const mine = cur && files.find((f) => f.id === cur.id);
        if (mine) go(mine, cur.at > 0 ? readAt : 0); // the file being followed, wherever it is now: to its end
        // Then on to the newest file. With nothing followed yet, a few files back, so a session already going is found.
        // shortcut: the file written to last is the one followed, so a folder is taken to hold one program's logs; follow every file that grows if a host ever shares its folder.
        // A log rolled twice between two reads leaves a file in between: every file written to after the one followed is read, in order.
        // One of those that cannot be opened (another program's, held shut) is passed over, so it never stands between the reader and the newest file.
        if (mine !== live) (mine ? files.slice(files.indexOf(mine) + 1) : cur ? [live] : files).slice(-FIRST_FILES).forEach((f) => { try { go(f); } catch (e) { if (f === live) throw e; } });
        note = seen > 20 && !used ? NOT_A_HOST_LOG : null; readAt = now();
      } catch (e) { note = e && e.code === 'ENOENT' ? NOT_THERE : UNREADABLE; } finally { // also with no log left to read: what is kept still ages out
        const cutoff = now() - keepMs;
        for (let s of reader.take()) {
          const was = done.find((d) => d.slept && d.start === s.start); // worked out before: the log read again still holds the wrong end
          // Cut off as the PC woke up: the host noticed only then that nobody was there, so the session ended when the PC went to sleep.
          if (was) s = was; else if (gap && !gap.awake && s.start === gap.start && s.how === 'lost' && s.end > gap.from && Math.abs(s.end - gap.to) <= 2 * MIN) { s.end = gap.from; s.slept = true; s.hiccups = s.hiccups.filter((h) => h.ts <= gap.from); }
          done = done.filter((d) => d.start !== s.start); done.push(s); // read again, a session replaces what was kept of it
        }
        done = done.filter((s) => s.end >= cutoff).sort((a, b) => a.start - b.start).slice(-MAX_KEPT);
      }
    },
    sessions() { const o = stale() ? null : reader.open(); return o ? [...done.filter((d) => d.start !== o.start), { ...o, end: null, how: null }] : done.slice(); },
    state: () => ({ v: STATE, path, at: readAt ?? now(), cur, open: reader.open(), last: reader.last(), named: reader.named(), done }),
  };
}

/**
 * The report for the page: the sessions newest first, and for each hiccup what the ping log saw at that moment. Pure.
 * cause is 'pc' (this computer's own doing: it could not send, or its screen capture stumbled), 'network' (the ping log lost
 * pings or ran slow at the same moment), 'wifi' (the ping log saw nothing, and every device the stream is watched on had a weak
 * signal or left or joined Wi-Fi at that moment; with `unwatched: true` when no ping log covers that moment), 'unknown' (the ping log was being kept and saw nothing), 'unwatched' (no ping log
 * covers that moment), or null (too new to judge: the ping log's minutes arrive late).
 * A hiccup the picture was asked for again at also carries `wifi`, when a device the stream is watched on was on the router's
 * or the gateway's list at that moment: one entry for each such device, { id, wired: true } on a cable, else { id, rssi, signal,
 * linkMbps } with the lower of the readings on either side of it (the middle one, when the hiccup went on for more than two minutes), and { left: 'left' | 'steered' | 'joined', leftAt } when the saved
 * events say it left or joined Wi-Fi just before, after the session began, with `unverified: true` when only the router's live log said so, which
 * nobody signs. A cause that rests on nothing better than that carries `unverified: true` too. The readers look once a minute, so a stumble shorter than that leaves no mark here.
 * Any hiccup also carries `busy` when this computer's processor was being read then: { pc, own, usual, high }, the busiest reading
 * around it in percent (the middle one, when the hiccup went on for more than two minutes), the monitor's own share of that same reading, the middle reading of the whole session (null when it was too
 * short to say), and whether pc was well above that. It is told beside the cause and never named as one.
 * @param {Array<{start, end, how, detail, hiccups: Array<{ts, to, kind, n}>, more, who?: string, watch?: string[]}>} sessions  watch: the devices this one was watched on, when it has a name to tell by
 * @param {object} o
 * @param {Array<{ts, down, up}>} [o.ping]  one row a minute: down = pings answered, up = pings lost
 * @param {Array<{ts, down, up}>} [o.pingms]  one row a minute: down = average ms
 * @param {string[]} [o.watch]  the devices the stream is watched on, as the owner marked them, for the sessions that carry none of their own
 * @param {Array<{ts, id, wired, rssi, linkMbps}>} [o.readings]  what the readers said of those devices while a session ran
 * @param {Array<{ts, kind, device}>} [o.events]  saved events from around the hiccups
 * @param {Array<{ts, down, up}>} [o.busy]  one row every 10 seconds of a session: down = how busy this computer was, up = the monitor's own share, both in percent
 */
export function streamReport(sessions, { ping = [], pingms = [], watch = [], readings = [], events = [], busy = [], now }) {
  const lostAt = new Map(ping.filter((r) => r.down + r.up > 0).map((r) => [r.ts, r.up])); const msAt = new Map(pingms.map((r) => [r.ts, r.down]));
  const low = (list) => (list.length ? Math.min(...list) : null);
  const long = (h, to) => to - h.ts > 2 * MIN; // over a run this long one bad reading says little of it: the middle one is told
  const wifiAt = (h, to, s, ids) => ids.flatMap((id) => {
    const told = long(h, to) ? (list) => (list.length ? list.sort((a, b) => a - b)[(list.length - 1) >> 1] : null) : low; // of two in the middle the weaker: with a good reading on each side of two bad ones the run was bad
    const all = readings.filter((r) => r.id === id && r.ts >= h.ts - READ_MS && r.ts <= to + READ_MS).sort((a, b) => a.ts - b.ts)
      .filter((r, i, a) => !i || r.ts !== a[i - 1].ts); // two hiccups close together look up overlapping minutes, so a reading can come twice
    // The last reading before the hiccup, the first after it, and any in between: one older or later than those says nothing of that moment.
    const near = all.filter((r, i) => !(all[i + 1] && all[i + 1].ts <= h.ts) && !(all[i - 1] && all[i - 1].ts >= to));
    // What it did before the session began (waking up and joining, say) is not part of the session, nor is being switched off once it was properly over.
    const till = s.how === 'left' || s.how === 'host' ? s.end : Infinity;
    const sure = (e) => !e.unverified && e.ts <= h.ts + 2 * MIN; // one that was read, early enough to be the cause, is told before one only heard
    const left = events.filter((e) => e.device === id && LEFT[e.kind] && e.ts >= Math.max(h.ts - LEFT_MS, s.start) && e.ts <= Math.min(to + NEAR_MS, till)).sort((a, b) => sure(b) - sure(a) || a.ts - b.ts)[0];
    if (!near.length && !left) return []; // nothing was said of it then: it was not on the list, or no session was known to be running
    const rssi = told(near.map((r) => r.rssi).filter((v) => v < 0));
    // On a cable only when every reading says so: a reader can list a device that has just dropped off Wi-Fi as cabled for a minute.
    return [{ id, ...(near.length && near.every((r) => r.wired) ? { wired: true } : { rssi, signal: signalWord(rssi), linkMbps: told(near.map((r) => r.linkMbps).filter((v) => v > 0)) }), ...(left ? { left: LEFT[left.kind], leftAt: left.ts, ...(left.unverified ? { unverified: true } : {}) } : {}) }];
  });
  const judge = (h, s) => {
    if (h.kind !== 'lost') return { cause: 'pc' };
    const to = h.to ?? h.ts; if (now - to < WAIT_MS) return { cause: null };
    let watched = true; let lost = 0; let slow = false; // watched only when the ping log has every minute the hiccup itself was in
    for (let t = Math.floor((h.ts - NEAR_MS) / MIN) * MIN; t <= to + NEAR_MS; t += MIN) { if (!lostAt.has(t)) { if (t + MIN > h.ts && t <= to) watched = false; continue; } lost += lostAt.get(t); if (msAt.get(t) >= SLOW_MS) slow = true; }
    const wifi = wifiAt(h, to, s, s.watch || watch); const seen = wifi.length ? { wifi } : {};
    if (lost || slow) return { cause: 'network', lost, slow, ...seen };
    // Only when every device it could have been watched on was in trouble: one weak device beside one on a cable settles nothing.
    // Leaving or joining well into a long run is told, but it did not start the trouble.
    if (wifi.length && wifi.every((w) => !w.wired && ((w.left && w.leftAt <= h.ts + 2 * MIN) || w.signal === 'weak'))) return { cause: 'wifi', ...(wifi.some((w) => w.unverified && w.signal !== 'weak') ? { unverified: true } : {}), ...(watched ? {} : { unwatched: true }), ...seen };
    return { cause: watched ? 'unknown' : 'unwatched', ...seen };
  };
  const each = [...new Map(busy.map((r) => [r.ts, r])).values()]; // two sessions close together look up overlapping seconds, so a reading can come twice
  const busyIn = (s) => {
    const end = s.end ?? now; const mine = each.filter((r) => r.ts >= s.start && r.ts <= end + BUSY_MS); const sorted = mine.filter((r) => r.ts <= end).map((r) => r.down).sort((a, b) => a - b);
    const usual = sorted.length >= USUAL_MIN ? Math.round(sorted[sorted.length >> 1]) : null;
    return (h) => {
      const to = h.to ?? h.ts; const near = now - to < WAIT_MS ? [] : mine.filter((r) => r.ts >= h.ts - BUSY_MS && r.ts <= to + BUSY_MS); // like the rest, not told until its readings are all in
      if (!near.length) return {};
      near.sort((a, b) => a.down - b.down); const one = near[long(h, to) ? near.length >> 1 : near.length - 1];
      const pc = Math.round(one.down); return { busy: { pc, own: Math.round(one.up * 10) / 10, usual, high: usual !== null && pc - usual >= BUSIER } };
    };
  };
  return { sessions: [...sessions].sort((a, b) => b.start - a.start).map((s) => { const busyAt = busyIn(s); return { start: s.start, end: s.end ?? null, how: s.how || null, detail: Boolean(s.detail), more: s.more || 0, ...(s.who ? { who: s.who, watch: s.watch || watch } : {}), hiccups: (s.hiccups || []).map((h) => ({ ts: h.ts, kind: h.kind, n: h.n, ...judge(h, s), ...busyAt(h) })) }; }) };
}
