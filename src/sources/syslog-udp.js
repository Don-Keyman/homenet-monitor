// Listens for the router's log lines as they happen (the router's "remote log server" setting points them here).
// Listening changes nothing by itself; pointing the router at the PC is a router setting and waits for a yes.
//
// This kind of feed has no password. Any device in the house could send lines that look like the router's, so the
// listener opens on the one house address it is given (this computer's address on the router's network, which the app works out again whenever the link changes; nothing here looks for one), only takes
// lines from the address the router sends from, and takes no more than a set number a second. What arrives is still
// only a hint, not proof: every event is stamped with the time it arrived and marked unverified.
import dgram from 'node:dgram';
import { isIP } from 'node:net';
import { isHouseAddress, isSenderAddress, listenProblem } from '../util.js';
import { parseLine, collapse, dropRepeats } from './router-log.js';
import { makeErrorLog } from '../error-line.js';

export class SyslogSource {
  /** @param {{port?: number, bind?: string|null, allowFrom?: string|null, houseAddress?: (a: string) => boolean, names?: () => Map, bands?: object|(() => object), maxPerSec?: number, now?: () => number}} o */
  constructor({ port = 5514, bind = null, allowFrom = null, houseAddress = isHouseAddress, names = () => new Map(), bands = {}, maxPerSec = 20, now = Date.now, log = (line) => console.error(line), makeSocket = (type) => dgram.createSocket(type) } = {}) {
    Object.assign(this, { port, bind, allowFrom, houseAddress, names, maxPerSec, now, makeSocket });
    this.oneLine = makeErrorLog({ log, now });
    this.bands = typeof bands === 'function' ? bands : () => bands;
    this.onEvents = () => {}; this.onError = () => {}; this.sock = null; this.lines = 0; this.dropped = 0; this.pending = []; this.flushTimer = null;
    this.second = 0; this.inSecond = 0; this.keptInSecond = 0; this.onDropped = () => {}; this.droppedNoted = null; // lines looked at, and lines that became events, in the current second
    this.carry = new Map(); // the last join or leave of each device and radio, for repeats that land in the next batch
    this.refusedFrom = 0; // how many messages came from another address; the addresses themselves are not kept
    this.lastAccepted = null; // when a line from the router last arrived
  }
  handle(text, from) {
    if (!this.allowFrom || from !== this.allowFrom) { this.refusedFrom++; return; } // only the router may write to the feed
    const at = this.now();
    this.lastAccepted = at;
    const sec = Math.floor(at / 1000);
    if (sec !== this.second) { this.second = sec; this.inSecond = 0; this.keptInSecond = 0; }
    // Only lines that turn into events use up the a-second allowance, so a little junk does not cost the router's real lines their place.
    // Reading a line costs time, so no more than ten times the allowance (200 by default) are read in a second, junk or not.
    // That bound can still be filled by junk: with no password on this feed, a sender with the accepted address can send 200
    // junk lines a second and the router's real lines are dropped for that second. That cannot be fully solved here; the dropped count shows it.
    const readMax = this.maxPerSec * 10; const before = this.dropped;
    for (const line of String(text).slice(0, 8192).split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (this.inSecond >= readMax || this.keptInSecond >= this.maxPerSec || this.pending.length >= 2000) { this.dropped++; continue; } // a flood is dropped, not queued
      this.inSecond++; this.lines++;
      const e = parseLine(line.slice(0, 2000), { names: this.names(), bands: this.bands() });
      if (e) this.keptInSecond++;
      // The time in the line is not believed. Each line gets its own millisecond, in the order it arrived, so a later line is a newer event.
      if (e) { this.lastTs = this.lastTs !== undefined && this.lastTs >= at && this.lastTs - at < 1000 ? this.lastTs + 1 : at; this.pending.push({ ...e, ts: this.lastTs, unverified: true }); }
    }
    // Said when dropping starts and then at most once a minute while lines are still being dropped, also when no event arrived.
    if (this.dropped > before && (this.droppedNoted === null || at - this.droppedNoted >= 60e3)) { this.droppedNoted = at; this.onDropped(this.dropped); }
    if (this.pending.length && !this.flushTimer) { this.flushTimer = setTimeout(() => this.flush(), 1500); this.flushTimer.unref?.(); }
  }
  flush() {
    clearTimeout(this.flushTimer); this.flushTimer = null;
    // The several lines the router writes for one join or leave become one event (also when they land in two batches); then bursts of the same thing become one line with a count.
    const batch = collapse(dropRepeats(this.pending.splice(0), this.carry));
    if (batch.length) this.onEvents(batch);
  }
  async start() {
    if (!this.allowFrom || !isSenderAddress(this.allowFrom)) throw new Error('The live router log needs the address the router sends from first, so that nothing else can write to it.');
    if (listenProblem(this.bind, this.houseAddress) !== null) throw new Error('The live router log needs one address to listen on.');
    const addr = this.bind;
    return new Promise((resolve, reject) => {
      const sock = this.makeSocket(isIP(addr) === 6 ? 'udp6' : 'udp4');
      this.sock = sock; let up = false;
      sock.on('message', (msg, rinfo) => this.handle(msg.toString('utf8'), rinfo.address));
      // This handler stays for the life of the socket, so a later error is never unhandled. Before it is bound, an error is a failed start.
      // After that it is written to the log (at most a minute apart) and passed on through onError, as often as it comes; the app closes this listener and opens a new one.
      sock.on('error', (e) => {
        if (!up) { this.onError(e); reject(e); return; }
        this.oneLine('The live router log listener', e, 'It stopped listening.');
        if (this.sock === sock) this.onError(e);
      });
      sock.bind(this.port, addr, () => { up = true; this.port = sock.address().port; this.address = sock.address().address; resolve(this.port); });
    });
  }
  stop() { this.flush(); const sock = this.sock; this.sock = null; if (sock) { try { sock.close(); } catch { /* already closed */ } } }
}
