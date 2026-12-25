// Reads the Wi-Fi router through the same web interface its phone app uses. Needs the router's admin login,
// which the owner types on the PC (see src/secrets.js). Read-only calls only: device list and router load.
// What it can give: who is connected, names, signal, link speed, and running traffic totals per radio.
// It cannot give how much data each device moves.
//
// The sign-in only ever travels over the router's secure port; nothing in this file can open any other kind of connection.
// The router makes its own certificate, so it cannot be checked the usual way. Instead the owner compares its fingerprint
// himself (netmon router-pin --trust) and the saved one is checked before every request. With none saved, or with a
// different one shown, nothing is sent. Every connection is made from this computer's own address
// on the router's network, which the caller must give: without one nothing is opened.
import https from 'node:https';
import tls from 'node:tls';
import { isIP } from 'node:net';
import { normMac, cleanText, looksLikeIp } from '../util.js';
import { NBAND, cleanWlBands, isWifiNumber } from './router-parsers.js';
import { NO_ROUTER_SIDE } from '../config.js';
import { memoryGuard } from '../router-guard.js';
import { intervalMs, guardWait } from '../pacing.js';
import { makeErrorLog } from '../error-line.js';

const tlsErrors = makeErrorLog(); // a connection's errors after its first, said in the log at most once a minute

const UA = 'asusrouter-Android-DUTUtil-1.0.0.245';
const RADIOS = [0, 1, 2, 3];
const NVRAM = ['wan0_state_t', 'productid', 'firmver', 'buildno', 'extendno', ...RADIOS.flatMap((n) => [`wl${n}_nband`, `wl${n}_ifname`])];
export const HOOKS = `get_clientlist();cpu_usage(appobj);memory_usage(appobj);netdev(appobj);${NVRAM.map((k) => `nvram_get(${k})`).join(';')};uptime()`;
const MAX_ANSWER = 2 * 1024 * 1024;
export const MAX_CLIENTS = 500; // devices taken from one answer; the rest are dropped

const normPin = (fp) => String(fp || '').toUpperCase().replace(/[^0-9A-F]/g, '');
/**
 * Decides whether a certificate may be used.
 * @param {string} seen  the SHA-256 fingerprint the router just showed
 * @param {string|null} saved  the one the owner trusted, if any
 * @returns {'match'|'untrusted'|'changed'|'none'}  only 'match' lets anything be sent
 */
export function checkPin(seen, saved) {
  const a = normPin(seen); const b = normPin(saved);
  if (a.length !== 64) return 'none';
  if (!b) return 'untrusted';
  return a === b ? 'match' : 'changed';
}

const MISSING_FROM = 'The address to connect from is missing.';
// An IPv4 address a connection can really be made from: not 0.0.0.0/8 (unbound) and nothing from 224.0.0.0 up.
const plainFrom = (a) => typeof a === 'string' && isIP(a) === 4 && Number(a.split('.')[0]) > 0 && Number(a.split('.')[0]) < 224;

const UNTRUSTED = "The router's security certificate has not been checked by you yet, so nothing was sent. Run netmon router-pin --trust on the PC.";

/** Reads the certificate the router shows, from `localAddress`, and closes without writing a byte. Gives its SHA-256 in capitals with colons, or null. */
export async function fetchFingerprint({ host, port, localAddress, timeoutMs = 10000 }) {
  if (!plainFrom(localAddress)) throw new Error(MISSING_FROM);
  const sock = await openTls({ host, port, timeoutMs, localAddress });
  const fp = (sock.getPeerCertificate() || {}).fingerprint256;
  sock.destroy();
  return fp || null;
}

function openTls({ host, port, timeoutMs, localAddress }) {
  if (!plainFrom(localAddress)) return Promise.reject(new Error(MISSING_FROM));
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, localAddress, rejectUnauthorized: false, ...(isIP(host) ? {} : { servername: host }) });
    const timer = setTimeout(() => sock.destroy(Object.assign(new Error('The router did not answer in time'), { kind: 'slow' })), timeoutMs);
    let settled = false;
    sock.once('secureConnect', () => { settled = true; clearTimeout(timer); resolve(sock); });
    // Stays for the life of the connection: the first error fails the connect; one after it is said in the log, never unhandled.
    sock.on('error', (e) => { clearTimeout(timer); if (settled) tlsErrors('A connection to the router', e); settled = true; reject(e); });
  });
}

/**
 * One request to the router, over a connection made from `localAddress`. The certificate is checked before a single byte
 * of the request is sent, and the request is written to that checked connection and never to a new one. With no trusted
 * `pin`, nothing is opened at all.
 * @param {{host, port, pin?: string|null, path, method?, headers?, body?, timeoutMs?, localAddress: string}} o
 */
export async function request({ host, port, pin = null, path, method = 'GET', headers = {}, body = null, timeoutMs = 10000, localAddress }) {
  if (!plainFrom(localAddress)) throw new Error(MISSING_FROM); // before anything is opened (X5)
  if (!normPin(pin)) throw Object.assign(new Error(UNTRUSTED), { kind: 'untrusted' }); // nothing is opened without a trusted certificate (P2)
  const sock = await openTls({ host, port, timeoutMs, localAddress });
  const fp = (sock.getPeerCertificate() || {}).fingerprint256;
  const verdict = checkPin(fp, pin);
  if (verdict !== 'match') {
    sock.destroy();
    if (verdict === 'untrusted') throw Object.assign(new Error(UNTRUSTED), { kind: 'untrusted' });
    throw Object.assign(new Error(verdict === 'changed'
      ? "The router's security certificate is not the one you trusted, so nothing was sent. If you reset the router or updated its firmware, run netmon router-pin --reset on the PC, then netmon router-pin --trust."
      : 'The router did not show a security certificate.'), verdict === 'changed' ? { kind: 'certificate', pinChanged: true } : {});
  }
  return new Promise((resolve, reject) => {
    const agent = new https.Agent({ keepAlive: false });
    agent.createConnection = () => sock; // the connection that was just checked, and nothing else
    let settled = false;
    // Settles once, whatever happens, and always closes the connection.
    const finish = (err, value) => {
      if (settled) return; settled = true;
      sock.destroy(); agent.destroy();
      if (err) reject(err); else resolve(value);
    };
    const cutOff = () => finish(new Error('The router stopped part-way through its answer.'));
    const req = https.request({ host, port, path, method, headers: { ...headers, Connection: 'close' }, timeout: timeoutMs, agent }, (res) => {
      let data = ''; res.setEncoding('utf8');
      res.on('data', (d) => { data += d; if (data.length > MAX_ANSWER) req.destroy(Object.assign(new Error('Answer too large'), { kind: 'answer' })); });
      res.on('end', () => finish(null, { status: res.statusCode, body: data }));
      res.on('aborted', cutOff);
      res.on('error', cutOff);
      res.on('close', () => { if (!res.complete) cutOff(); });
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('The router did not answer in time'), { kind: 'slow' })));
    // Node's own words for a connection closed before any answer are "socket hang up"; say it plainly instead.
    req.on('error', (e) => finish(e && e.code === 'ECONNRESET' ? new Error('The router closed the connection before it answered.') : e));
    sock.once('close', () => setImmediate(() => { if (!settled) cutOff(); })); // the connection gone before the answer's end
    if (body) req.write(body);
    req.end();
  });
}

/**
 * The only keys readAppGet looks at, top level and per device. It reads nothing else, so the capture's scrubber (src/scrub.js)
 * keeps exactly these and the two cannot drift apart.
 */
export const APPGET_KEYS = {
  top: ['get_clientlist', 'cpu_usage', 'memory_usage', 'netdev', 'wan0_state_t', 'productid', 'firmver', 'buildno', 'extendno',
    ...RADIOS.flatMap((n) => [`wl${n}_nband`, `wl${n}_ifname`]), 'uptime'],
  client: ['mac', 'name', 'nickName', 'ip', 'vendor', 'isWL', 'isGN', 'isOnline', 'rssi', 'curTx', 'curRx', 'wlConnectTime', 'mlo'],
};
const picked = (o, keys) => { const out = {}; for (const k of keys) { const v = o[k]; if (v !== undefined) out[k] = v; } return out; };

const hex = (v) => { if (v == null || v === '') return null; const n = Number.parseInt(String(v), 16); return Number.isFinite(n) ? n : null; };
const num = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : null; };
const secsOf = (t) => { const m = /^(\d{1,4}):(\d{2}):(\d{2})$/.exec(String(t || '')); return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null; };

/**
 * Turns the router's JSON into the Monitor's shapes. Pure, so it is tested without a router.
 * @param {object} j
 * @param {{wlBands?: object|null, prevCpu?: object|null}} [o]  wlBands says which band each "isWL" number means (see cleanWlBands).
 *   Nothing in the router's answer ties a number to a radio, so with none given a Wi-Fi device is called just "Wi-Fi".
 *   The number each device reported is kept as wifiNumber, and info.wifiNumbers counts the devices per number.
 */
export function readAppGet(answer, { wlBands = null, prevCpu = null } = {}) {
  const j = picked(answer, APPGET_KEYS.top);
  const list = j.get_clientlist && typeof j.get_clientlist === 'object' ? j.get_clientlist : {};
  const bandOf = cleanWlBands(wlBands).bands;
  const clients = []; let truncated = false; const perNumber = {};
  for (const [key, entry] of Object.entries(list)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue; // the list also carries "maclist" and a version number
    const c = picked(entry, APPGET_KEYS.client);
    const mac = normMac(c.mac ? c.mac : key);
    if (!mac) continue;
    const wl = Number(c.isWL || 0);
    const rssi = Number(c.rssi);
    const out = {
      mac, name: cleanText(c.nickName, 64), hostname: cleanText(c.name, 64), ip: looksLikeIp(c.ip) ? c.ip : null,
      conn: wl ? (bandOf[wl] || 'Wi-Fi') : 'Wired', rssi: wl && Number.isFinite(rssi) && rssi < 0 ? rssi : null, online: String(c.isOnline) === '1',
    };
    // The rest is only there on newer firmware, and only kept when the router really sent it.
    // Link speed is how fast the radio link could go right now, not how much is being used.
    const extra = {
      linkDownMbps: wl ? num(c.curTx) : null, linkUpMbps: wl ? num(c.curRx) : null, connectedSec: wl ? secsOf(c.wlConnectTime) : null,
      guest: c.isGN != null && String(c.isGN) !== '' && String(c.isGN) !== '0' ? true : null,
      multiLink: String(c.mlo ?? '') === '1' ? true : null, maker: cleanText(c.vendor, 40),
    };
    for (const [k, v] of Object.entries(extra)) if (v != null) out[k] = v;
    if (clients.length >= MAX_CLIENTS) { truncated = true; break; }
    if (isWifiNumber(wl)) { out.wifiNumber = wl; perNumber[wl] = (perNumber[wl] || 0) + 1; }
    clients.push(out);
  }
  const cu = j.cpu_usage || {};
  let total = 0; let usage = 0;
  for (const [k, v] of Object.entries(cu)) { if (/_total$/.test(k)) total += Number(v) || 0; if (/_usage$/.test(k)) usage += Number(v) || 0; }
  const cpu = total ? { total, usage } : null;
  let cpuPct = null;
  if (cpu && prevCpu && cpu.total > prevCpu.total) cpuPct = Math.round(((cpu.usage - prevCpu.usage) / (cpu.total - prevCpu.total)) * 100);
  const mem = j.memory_usage || {};
  const mt = Number(mem.mem_total); const mu = Number(mem.mem_used);
  const nd = j.netdev && typeof j.netdev === 'object' ? j.netdev : {};
  // Running totals since the router started, per group: the internet port, all cabled ports together, and each radio.
  const groups = {};
  for (const [k, v] of Object.entries(nd)) {
    const m = /^(INTERNET|WIRED|BRIDGE|WIRELESS\d)_(rx|tx)$/.exec(k); const n = hex(v);
    if (!m || n == null) continue;
    const id = m[1].startsWith('WIRELESS') ? `wl${m[1].slice(8)}` : m[1].toLowerCase();
    (groups[id] = groups[id] || {})[`${m[2]}Bytes`] = n;
  }
  // Which band each radio is on, as the router itself has it set. Keyed both by radio number and by the name its log lines use.
  const bands = {};
  for (const n of RADIOS) {
    const b = NBAND[Number(j[`wl${n}_nband`])]; if (!b) continue;
    bands[`wl${n}`] = b;
    const ifn = String(j[`wl${n}_ifname`] || ''); if (/^[\w.]{1,16}$/.test(ifn)) bands[ifn] = b;
  }
  const upText = typeof j.uptime === 'string' ? j.uptime : '';
  const secs = Number((/\((\d+) secs/.exec(upText) || [])[1]);
  const fw = [j.firmver, j.buildno].map((x) => cleanText(x, 20)).filter(Boolean).join('.');
  const ext = cleanText(j.extendno, 30);
  const info = {
    cpuPct, memPct: mt && Number.isFinite(mu) ? Math.round((mu / mt) * 100) : null,
    uptimeDays: Number.isFinite(secs) ? Math.floor(secs / 86400) : null,
    wan: j.wan0_state_t != null && j.wan0_state_t !== '' ? (String(j.wan0_state_t) === '2' ? 'up' : 'down') : null,
    wanRxBytes: hex(nd.INTERNET_rx), wanTxBytes: hex(nd.INTERNET_tx),
  };
  const model = cleanText(j.productid, 40); if (model) info.model = model;
  if (fw) info.firmware = `${fw}${ext ? `_${ext}` : ''}`;
  if (Object.keys(groups).length) info.groups = groups;
  if (Object.keys(bands).length) info.bands = bands;
  info.wifiNumbers = Object.keys(perNumber).map(Number).sort((a, b) => a - b).map((number) => ({ number, devices: perNumber[number], band: bandOf[number] || null }));
  return { clients, cpu, info, ...(truncated ? { truncated } : {}) };
}

const MINUTE = 60e3;
const FLOOR_SEC = 60; // the router readers are never faster than once a minute, whatever the settings say
const LONGEST_WAIT_MS = 5 * MINUTE; // after a failed or slow pass; or the interval itself if the owner set a longer one
const GOOD_TO_RECOVER = 3; // good passes in a row that bring the wait back to the interval

/**
 * The pace both router readers share, the same rule as the gateway reader's. One timer, set after each pass finishes.
 * After a failed or slow pass the wait doubles, up to five minutes; three good passes in a row bring it back.
 * A pass is slow only when it takes more than slowMs and also more than twice this router's usual time,
 * and the usual time follows the passes that were not slow.
 */
export class Pace {
  constructor({ intervalSec = FLOOR_SEC, slowMs = 5000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    this.intervalMs = intervalMs(intervalSec, FLOOR_SEC); // at least once a minute, at most 2,147,483 seconds
    this.slowMs = slowMs; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.maxWaitMs = Math.max(LONGEST_WAIT_MS, this.intervalMs);
    this.waitMs = this.intervalMs; this.goodRun = 0; this.timer = null;
    this.usualMs = slowMs; this.lastPassMs = null;
  }
  #bad() { this.goodRun = 0; this.waitMs = Math.min(this.maxWaitMs, this.waitMs * 2); }
  #good() { if (++this.goodRun >= GOOD_TO_RECOVER) this.waitMs = this.intervalMs; }
  /** A pass that failed. */
  bad() { this.#bad(); }
  /** A pass that came back with an answer, and took `tookMs`. Slow ones count as bad. */
  answered(tookMs) {
    this.lastPassMs = tookMs;
    if (tookMs > Math.max(this.slowMs, 2 * this.usualMs)) return this.#bad();
    this.usualMs = 0.8 * this.usualMs + 0.2 * tookMs;
    this.#good();
  }
  arm(fn) {
    this.cancel();
    this.timer = this.setTimer(fn, guardWait(this.waitMs, FLOOR_SEC * 1000)); this.timer?.unref?.();
  }
  cancel() { if (this.timer) this.clearTimer(this.timer); this.timer = null; }
}
const SEAT_WAIT_MS = 5 * MINUTE; // a taken admin seat: no sooner than this
const SIGNED_OUT_WAITS = [5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
const KINDS = ['login', 'refused', 'locked', 'seat', 'certificate', 'untrusted', 'slow', 'answer', 'empty', 'link'];
const LOCKED_WORDS = 'The router has locked its sign-in page after wrong tries. The monitor has stopped trying. Sign in to the router yourself once it lets you, then save the login again.';
const SEAT_WORDS = "Someone is signed in to the router's admin page, so the monitor is waiting its turn.";
const EMPTY_WORDS = 'The router keeps signing the monitor out, so it is waiting before it tries again.';
const SILENT_WORDS = 'The router did not answer the sign-in properly, so the monitor is waiting before it tries again.';
const REFUSED_WORDS = 'The router refused the saved sign-in. The monitor has stopped trying. Save the login again to restart it.';
const kinded = (message, kind) => Object.assign(new Error(message), { kind });
/** Any error that is not one of the reader's own kinds is a problem with the link: it never counts as a refused password. */
const asKind = (e) => (e && KINDS.includes(e.kind) ? e : Object.assign(e instanceof Error ? e : new Error(String(e)), { kind: 'link' }));
const isPage = (text) => String(text).trimStart().startsWith('<');

export class RouterWebSource {
  /**
   * @param {object} o
   * @param {string} o.host
   * @param {number} [o.port]
   * @param {string|null} [o.pin]  the certificate fingerprint the owner trusted. With none, nothing is sent.
   * @param {object} [o.guard]  the sign-in guard, asked with claim() as the last step before every sign-in. Build it once and keep it.
   * @param {() => number} [o.now]  the clock, for the waits
   * @param {() => string|null} o.getPassword
   * @param {() => string|null} o.from  this computer's address on the router's network, asked just before each connection.
   *   With null nothing is opened; the session and everything else are kept for when it is back.
   */
  constructor({ host, port = 8443, user = 'admin', getPassword, intervalSec = 60, slowMs = 5000, setTimer = setTimeout, clearTimer = clearTimeout, wlBands = null, pin = null, now = Date.now, guard = memoryGuard({ now }), requestImpl = request, from, release = null }) {
    if (typeof from !== 'function') throw new TypeError('The router reader needs a way to find the address to connect from.');
    Object.assign(this, { host, port, user, getPassword, wlBands, pin, guard, requestImpl, from, now });
    this.stopped = null; // 'refused', 'locked', 'untrusted' or 'certificate'; nothing is sent while it is set
    this.pace = new Pace({ intervalSec, slowMs, setTimer, clearTimer }); this.running = false;
    this.token = null; this.prevCpu = null; this.halted = false;
    this.waitUntil = 0; this.signedOutReads = 0; this.signedOutWaits = 0; this.silentTries = 0; this.silentWaits = 0; this.current = null;
    this.onData = () => {}; this.onError = () => {}; this.onSignIn = () => {}; this.busy = false;
    this.lastFrom = null; // the address the newest request left from, so the monitor can tell this computer's own adapter in the router's list
    // set by pause(): while the clock is before it, nothing is sent. A release kept on disk (o.release, with read, save and clear) is taken up here,
    // so a monitor started again during a release keeps off the router until its end time.
    this.release = release; this.pausedUntil = 0;
    try { if (release) this.pausedUntil = Number(release.read()) || 0; } catch { this.pausedUntil = 0; }
  }
  /** True once stop() was called, or while a pause lasts: no further request goes out. */
  held() {
    if (this.pausedUntil && this.now() >= this.pausedUntil) { this.pausedUntil = 0; try { this.release?.clear(); } catch { /* left as it is */ } } // the release ran out
    return this.halted || this.now() < this.pausedUntil;
  }
  /** The wait before the next pass, now. */
  get waitMs() { return this.pace.waitMs; }
  /**
   * One request, made from the address `from()` gives right now. With none, nothing is opened and the error says why.
   * `gate`, when given, is the last step before the request goes out; it returns false to send nothing.
   */
  async send(o, gate = null) {
    const localAddress = this.from();
    if (!localAddress) throw kinded(NO_ROUTER_SIDE, 'link');
    if (gate && !gate()) return null;
    this.lastFrom = localAddress;
    return this.requestImpl({ host: this.host, port: this.port, pin: this.pin, localAddress, ...o });
  }
  /** Asks the guard, and records the try. False when the guard says wait; throws when it says stop. */
  claimSignIn() {
    const c = this.guard.claim();
    if (c.ok) return true;
    if (c.why === 'refused' || c.why === 'locked') {
      this.stopped = c.why;
      throw kinded(c.note || (c.why === 'locked' ? LOCKED_WORDS : REFUSED_WORDS), c.why);
    }
    if (c.note) throw kinded(c.note, 'link');
    return false; // too soon after the last try: nothing is sent, and the next pass asks again
  }
  /** Signs in. True when a session is held, false when the guard asked for more time. */
  async login() {
    const pw = this.getPassword();
    if (!pw) throw kinded('No router login has been saved on the PC yet.', 'login');
    const auth = Buffer.from(`${this.user}:${pw}`).toString('base64');
    const body = `login_authorization=${encodeURIComponent(auth)}`;
    let r;
    try {
      r = await this.send({ path: '/login.cgi', method: 'POST', body,
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, () => this.claimSignIn());
    } catch (e) { throw asKind(e); } // a dropped link, a reset or a time-out is never a refused password
    if (!r) return false;
    const from = this.lastFrom;
    // An answer that says nothing (a router restarting answers with an error status, an empty body, or closes after the headers)
    // is a problem with the link, not a refused password. It still may not go on for ever: three in a row start a long wait.
    if (r.status !== 200 || !String(r.body || '').trim()) {
      this.silentTries += 1;
      if (this.silentTries >= 3) { this.waitUntil = this.now() + SIGNED_OUT_WAITS[Math.min(this.silentWaits, SIGNED_OUT_WAITS.length - 1)]; this.silentWaits += 1; }
      throw kinded(SILENT_WORDS, 'link');
    }
    this.silentTries = 0; this.silentWaits = 0;
    let j = null; try { j = JSON.parse(r.body); } catch { /* not JSON */ }
    if (j === null && /^\s*[{[]/.test(r.body)) throw kinded("The router's answer to the sign-in stopped part-way.", 'link'); // cut before a whole JSON body
    if (j && /^[\w-]{4,128}$/.test(String(j.asus_token || ''))) { this.token = String(j.asus_token); this.guard.signedIn(); this.onSignIn({ at: this.now(), address: from }); return true; }
    const code = j && typeof j === 'object' ? String(j.error_status ?? '') : '';
    if (code === '9') { this.waitUntil = this.now() + SEAT_WAIT_MS; throw kinded(SEAT_WORDS, 'seat'); }
    if (code === '7') {
      this.guard.locked(); this.stopped = 'locked';
      const secs = Number(j.remaining_lock_time ?? j.lock_time);
      throw kinded(Number.isFinite(secs) && secs > 0 ? `${LOCKED_WORDS} The router says to wait ${Math.round(secs)} seconds.` : LOCKED_WORDS, 'locked');
    }
    const known = code === '3';
    this.guard.refused({ known });
    if (this.guard.state().stopped) this.stopped = 'refused';
    const said = known ? `The router refused the sign-in (code ${code}).` : 'The router did not accept the sign-in.';
    throw kinded(this.stopped ? `${said} The monitor has stopped trying. Save the login again to restart it.` : said, 'refused');
  }
  /** One data read. Gives the router's JSON, or null when the answer means \"signed out\". */
  async fetchOnce() {
    const body = `hook=${encodeURIComponent(HOOKS)}`;
    let r;
    try {
      r = await this.send({ path: '/appGet.cgi', method: 'POST', body,
        headers: { 'User-Agent': UA, Cookie: `asus_token=${this.token}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } });
    } catch (e) { throw asKind(e); }
    if (isPage(r.body)) return null;
    let j = null; try { j = JSON.parse(r.body); } catch { throw kinded('The router answered with something the monitor cannot read.', 'answer'); }
    return j && typeof j === 'object' && j.get_clientlist ? j : null;
  }
  poll() {
    if (this.busy) return Promise.resolve(null); // a pass is under way; stop() waits for that one, not for this
    const p = this.pass(); this.current = p; return p;
  }
  /** Stays stopped while the guard says so; opens again by itself when the guard does (the login saved again). */
  stillStopped() {
    if (this.stopped === 'refused' || this.stopped === 'locked') {
      const m = this.guard.mayTry();
      if (!m.ok && (m.why === 'refused' || m.why === 'locked')) return true;
      this.stopped = null;
    }
    return Boolean(this.stopped);
  }
  async pass() {
    if (this.busy || this.held() || this.stillStopped() || this.now() < this.waitUntil) return null;
    this.busy = true;
    // A pass that sends nothing because one of the waits above is running is neither good nor bad for the pace.
    // Every other pass gets one verdict, given before the data is handed on so waitMs is already the next wait.
    const t0 = this.now(); let judged = false;
    const judge = (took) => { if (judged) return; judged = true; if (took == null) this.pace.bad(); else this.pace.answered(took); };
    try {
      // One sign-in is kept and reused. The router has one admin seat, so signing in on every read would keep pushing the owner out.
      // Once stop() has been called, no further request goes out after the one in flight; stop() signs out.
      if (!this.token && !(await this.login())) return null;
      if (this.held()) return null;
      let j = await this.fetchOnce();
      if (!j) {
        if (this.held()) return null;
        if (await this.signedOut()) { judge(null); return null; }
        this.token = null; // one fresh sign-in is allowed, if the guard lets one through now
        if (!(await this.login())) return null;
        if (this.held()) return null;
        j = await this.fetchOnce();
        if (!j && (await this.signedOut())) { judge(null); return null; }
        if (!j) throw kinded('The router signed in but did not return its device list.', 'empty');
      }
      this.signedOutReads = 0; this.signedOutWaits = 0;
      const out = readAppGet(j, { wlBands: this.wlBands, prevCpu: this.prevCpu });
      this.prevCpu = out.cpu; judge(this.now() - t0); this.onData(out); return out;
    } catch (e) {
      // Network calls already turned their own errors into kinds; anything else keeps its own words and shows as an error.
      if (e && (e.kind === 'untrusted' || e.kind === 'certificate')) this.stopped = e.kind;
      judge(null); this.onError(e); return null;
    } finally { this.busy = false; }
  }
  /** Counts a signed-out read. After three in a row it signs out and waits 5, then 15, then 60 minutes. True when it is now waiting. */
  async signedOut() {
    this.signedOutReads += 1;
    if (this.signedOutReads < 3) return false;
    this.waitUntil = this.now() + SIGNED_OUT_WAITS[Math.min(this.signedOutWaits, SIGNED_OUT_WAITS.length - 1)];
    this.signedOutWaits += 1;
    await this.logout();
    this.onError(kinded(EMPTY_WORDS, 'empty'));
    return true;
  }
  /**
   * Signs out, so the router's one admin seat is free for the owner's own browser. Says whether the router answered:
   * true when it did, false when the sign-out was sent and nothing came back, undefined when there was no sign-in to end.
   */
  async logout() {
    const token = this.token; this.token = null;
    if (!token) return undefined;
    try { await this.send({ path: '/Logout.asp', headers: { 'User-Agent': UA, Cookie: `asus_token=${token}` }, timeoutMs: 4000 }); return true; } catch { return false; /* the router may already have dropped it */ }
  }
  /**
   * Lets go of the router's one admin seat for `ms`, so the owner can sign in himself. Signs out now, after any read under way,
   * and sends nothing until the time is up. Passes held off this way are neither good nor bad for the pace.
   * Coming back is never sooner than the guard allows: the next sign-in still waits for its 60-second gap.
   */
  async pause(ms) {
    const n = Number(ms);
    this.pausedUntil = this.now() + (Number.isFinite(n) && n > 0 ? n : 0);
    try { if (this.pausedUntil > this.now()) this.release?.save(this.pausedUntil); else this.release?.clear(); } catch { /* kept in memory only */ }
    if (this.current) await this.current.catch(() => {});
    return this.logout();
  }
  /** Ends a pause at once. The next sign-in still goes through the guard. */
  resume() { this.pausedUntil = 0; try { this.release?.clear(); } catch { /* left as it is */ } }
  /** One timer, set after each pass ends: passes of this reader never overlap or bunch up. */
  async #cycle() {
    this.pace.timer = null;
    await this.poll();
    if (this.running && !this.pace.timer) this.pace.arm(() => this.#cycle());
  }
  start() { this.halted = false; if (this.running) return; this.running = true; this.#cycle(); }
  /** Waits for a read that is under way, then signs out. */
  async stop() {
    this.running = false; this.pace.cancel(); this.halted = true;
    if (this.current) await this.current.catch(() => {});
    return this.logout();
  }
}
