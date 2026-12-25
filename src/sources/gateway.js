// Gateway reader, written for the status pages of the AT&T BGW620.
// The gateway's status pages are readable without a login, so this changes nothing on it.
// It reads http://<gateway>/cgi-bin/lanstatistics.ha, which lists per-port counters for the
// Ethernet ports (the run to the PC and the run to the Wi-Fi router) and the gateway's own Wi-Fi clients.
// It also reads /cgi-bin/devices.ha, the gateway's list of the names devices gave when they joined it.
// When gateway.broadband.enabled is on, it reads /cgi-bin/broadbandstatistics.ha once in each pass too, for the count of what
// came in from the internet. That page also lists the house's public addresses, so only a few numbers are taken from it.
import { normMac, cleanText } from '../util.js';
import { intervalMs, guardWait } from '../pacing.js';

// Tags are cut at the next '<', so a tag pattern can never run on past another tag opening.
const strip = (s) => s.replace(/<[^<>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

const MAX_CELL = 2000; // characters of one cell read at all; the real cells are a few dozen
// Far above anything a real page has (a few tables, a few hundred rows, under 20 cells in a row); they keep a made-up page from costing more than its size.
const MAX_TABLES = 64;
const MAX_ROWS = 8192; // read from one table: the device list is about a dozen rows for each of up to 512 devices
const MAX_CELLS = 64; // read from one row
export const MAX_PORTS = 16;
export const MAX_WIFI_CLIENTS = 256;
export const MAX_DEVICES = 512;

/** Lower-cases A to Z only, so every position in the result is the same position in the page. */
const lowerAscii = (s) => s.replace(/[A-Z]+/g, (x) => x.toLowerCase());
const wordChar = (c) => c !== undefined && /\w/.test(c);

/** Takes the page out of its comments. A comment that never closes runs to the end of the page, as in a browser. */
function withoutComments(html) {
  let out = ''; let pos = 0;
  for (;;) {
    const i = html.indexOf('<!--', pos);
    if (i < 0) return out + html.slice(pos);
    out += html.slice(pos, i);
    const j = html.indexOf('-->', i + 4);
    if (j < 0) return out;
    pos = j + 3;
  }
}

/**
 * Finds, from `pos` on, the next `<name ...> ... </close>` in lower-cased text. Only ever moves forward: an opening with no
 * closing, or no end to its tag, ends the search (null) and is never looked at again. `names` and `closes` are lists of
 * lower-case strings (a cell may open as td or th and close as either).
 */
function makeFinder(lc, names, closes) {
  const nextClose = closes.map(() => -2); // -2: not looked for yet, -1: there is none from here on
  const nextOpen = names.map(() => -2);
  const seek = (cache, k, needle, pos) => { if (cache[k] === -2 || (cache[k] >= 0 && cache[k] < pos)) cache[k] = lc.indexOf(needle, pos); return cache[k]; };
  return (pos) => {
    for (;;) {
      let at = -1;
      for (let k = 0; k < names.length; k++) { const i = seek(nextOpen, k, '<' + names[k], pos); if (i >= 0 && (at < 0 || i < at)) at = i; }
      if (at < 0) return null;
      const name = names.find((n) => lc.startsWith('<' + n, at));
      if (wordChar(lc[at + 1 + name.length])) { pos = at + 1; continue; } // <tablex, <track, <thead: another tag
      const gt = lc.indexOf('>', at + 1 + name.length);
      if (gt < 0) return null;
      let end = -1; let endLen = 0;
      for (let k = 0; k < closes.length; k++) { const i = seek(nextClose, k, closes[k], gt + 1); if (i >= 0 && (end < 0 || i < end)) { end = i; endLen = closes[k].length; } }
      if (end < 0) return null;
      return { attrs: lc.slice(at + 1 + name.length, gt), from: gt + 1, to: end, next: end + endLen };
    }
  };
}

/**
 * Pulls every <table> out of the page as { summary, rows: string[][] }.
 * Reads the page once from front to back with indexOf. A comment, table, row or cell that is opened and never closed
 * ends that scan instead of being searched again, so no page can make this take more than a time in step with its size.
 * Cells are cut to 2,000 characters before anything else is done to them.
 */
export function parseTables(html) {
  const out = [];
  const clean = withoutComments(String(html));
  const lc = lowerAscii(clean);
  const findTable = makeFinder(lc, ['table'], ['</table>']);
  for (let t = findTable(0); t && out.length < MAX_TABLES; t = findTable(t.next)) {
    // The summary is read from the original-case text, as before.
    const attrs = clean.slice(t.from - 1 - t.attrs.length, t.from - 1);
    const summary = (/summary="([^"]*)"/i.exec(attrs.slice(0, 4000)) || [])[1] || '';
    const rows = [];
    const body = clean.slice(t.from, t.to); const bodyLc = lc.slice(t.from, t.to);
    const findRow = makeFinder(bodyLc, ['tr'], ['</tr>']);
    for (let r = findRow(0); r && rows.length < MAX_ROWS; r = findRow(r.next)) {
      const rowText = body.slice(r.from, r.to); const rowLc = bodyLc.slice(r.from, r.to);
      const cells = [];
      const findCell = makeFinder(rowLc, ['td', 'th'], ['</td>', '</th>']);
      for (let c = findCell(0); c && cells.length < MAX_CELLS; c = findCell(c.next)) cells.push(strip(rowText.slice(c.from, Math.min(c.to, c.from + MAX_CELL))));
      if (cells.length) rows.push(cells);
    }
    out.push({ summary, rows });
  }
  return out;
}

const num = (s) => { const n = Number(String(s).replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : null; };

/** At most 16 ports and 256 Wi-Fi clients. When more were listed, `truncated` says which ({ports?, wifiClients?}); it is absent otherwise.
 * @returns {{ports: Array, wifiClients: Array, truncated?: object}} */
export function parseLanStatistics(html) {
  const tables = parseTables(html);
  const result = { ports: [], wifiClients: [] };

  const eth = tables.find((t) => /LAN Ethernet Statistics/i.test(t.summary));
  if (eth && eth.rows.length > 1) {
    const names = eth.rows[0].slice(1);
    const byLabel = new Map(eth.rows.slice(1).map((r) => [r[0].toLowerCase(), r.slice(1)]));
    const col = (label, i) => (byLabel.get(label) || [])[i];
    if (names.length > MAX_PORTS) (result.truncated ||= {}).ports = true;
    names.slice(0, MAX_PORTS).forEach((said, i) => {
      const name = cleanText(said, 40) || '';
      result.ports.push({
        name,
        up: /up/i.test(col('state', i) || ''),
        linkBps: num(col('transmit speed', i)),
        // "Transmit" is gateway -> device (the device's download); "Receive" is device -> gateway (its upload).
        txBytes: num(col('transmit bytes', i)), rxBytes: num(col('receive bytes', i)),
        txPackets: num(col('transmit packets', i)), rxPackets: num(col('receive packets', i)),
        txDropped: num(col('transmit dropped', i)), txErrors: num(col('transmit errors', i)),
        rxErrors: num(col('receive errors', i)),
      });
    });
  }

  const wifi = tables.find((t) => /Wi-Fi Client Connection Statistics/i.test(t.summary));
  if (wifi && wifi.rows.length > 1) {
    const head = wifi.rows[0].map((h) => h.toLowerCase());
    const idx = (name) => head.findIndex((h) => h.includes(name));
    // Where each column is is worked out once, not again for every row.
    const at = { mac: idx('mac'), signal: idx('signal'), ip: idx('ip address'), ap: idx('access point'), tx: idx('transmit bytes'), rx: idx('receive bytes') };
    for (const r of wifi.rows.slice(1)) {
      const mac = normMac(r[at.mac]);
      if (!mac) continue;
      if (result.wifiClients.length >= MAX_WIFI_CLIENTS) { (result.truncated ||= {}).wifiClients = true; break; }
      const sig = num(r[at.signal]);
      result.wifiClients.push({
        mac, ip: r[at.ip] || null,
        band: ((/(?<![\d.])([\d.]{1,8})\s*GHz/i.exec(r[at.ap] || '') || [])[1] || null),
        rssi: sig && sig < 0 ? sig : null,
        txBytes: num(r[at.tx]), rxBytes: num(r[at.rx]),
      });
    }
  }
  return result;
}

const cleanName = (s) => { const n = String(s || '').replace(/&nbsp;/g, ' ').trim(); return !n || /^unknown[0-9a-f]{12}$/i.test(n) ? null : n.slice(0, 40); };

/** The gateway's "Home Network Devices" page: the name each device gave, by hardware address. At most 512 devices; when more were listed the array has `truncated: true`. */
export function parseDevices(html) {
  const t = parseTables(html).find((x) => /LAN-side device/i.test(x.summary));
  const out = []; let d = null; let truncated = false;
  for (const r of t ? t.rows : []) {
    const key = (r[0] || '').toLowerCase(); const val = r[1] || '';
    if (key === 'mac address') { const mac = normMac(val); if (mac && out.length >= MAX_DEVICES) { truncated = true; d = null; continue; } d = mac ? { mac, name: null, ip: null, on: false, conn: null } : null; if (d) out.push(d); continue; }
    if (!d) continue;
    if (key === 'name') d.name = cleanName(val);
    else if (key.startsWith('ipv4 address')) { const m = /^(\d{1,3}(?:\.\d{1,3}){3})\s*\/?\s*(.*)$/.exec(val.trim()); if (m) { d.ip = m[1]; d.name = cleanName(m[2]); } else d.name = cleanName(val); }
    else if (key === 'status') d.on = /^on$/i.test(val.trim());
    else if (key === 'connection type') d.conn = val.replace(/\s*\/\s*/g, ' / ').trim() || null;
  }
  if (truncated) out.truncated = true;
  return out;
}

export const MAX_PAGE = 256 * 1024;
/** Reads a page's text, and gives up once it passes 256 KB. The real pages are a few tens of KB. */
export async function readText(res, max = MAX_PAGE) {
  if (!res.body || typeof res.body.getReader !== 'function') { const t = await res.text(); if (t.length > max) throw new Error('The gateway page was too large to be real'); return t; }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let out = ''; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { try { await reader.cancel(); } catch { /* already closed */ } throw new Error('The gateway page was too large to be real'); }
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}

export async function fetchGatewayDevices({ host, timeoutMs = 20000, fetchImpl = fetch }) {
  // redirect: 'error' so a redirect cannot send the request on to an address nobody checked.
  const res = await fetchImpl(`http://${host}/cgi-bin/devices.ha`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new Error(`Gateway answered ${res.status}`);
  return parseDevices(await readText(res));
}

export const NOT_GATEWAY = 'The address set as the gateway did not answer like the gateway, so the monitor is not reading it as one.';
/** True when the page holds at least one of the tables the gateway's status page is known to have. */
const looksLikeGateway = (html) => parseTables(html).some((t) => /LAN Ethernet Statistics|Wi-Fi Client Connection Statistics/i.test(t.summary));

export async function fetchGateway({ host, timeoutMs = 20000, fetchImpl = fetch }) {
  const res = await fetchImpl(`http://${host}/cgi-bin/lanstatistics.ha`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
  if (!res.ok) throw new Error(`Gateway answered ${res.status}`);
  const html = await readText(res);
  // A page with neither table is not "a gateway with nothing plugged in": it is some other box.
  if (!looksLikeGateway(html)) throw Object.assign(new Error(NOT_GATEWAY), { kind: 'not-gateway' });
  return parseLanStatistics(html);
}

// ---------- the broadband page (off unless gateway.broadband.enabled) ----------
// Only these rows of the IPv4 statistics table are kept. Every other row, and all of the page's text, is left behind:
// the page also holds the house's public addresses, the gateway's hardware address and its name servers, and none of them may leave this function.
const BB_COUNTS = { 'receive bytes': 'rxBytes', 'transmit bytes': 'txBytes', 'receive packets': 'rxPackets', 'transmit packets': 'txPackets', 'receive errors': 'rxErrors', 'receive drops': 'rxDrops' };
const wholeNumber = (s) => { const t = String(s ?? '').trim(); if (!/^\d{1,16}$/.test(t)) return null; const n = Number(t); return Number.isSafeInteger(n) ? n : null; };
const upDown = (s) => { const t = String(s ?? '').trim(); return /^up$/i.test(t) ? 'up' : /^down$/i.test(t) ? 'down' : 'unknown'; };
const labelled = (t, label) => (t ? t.rows.find((r) => r.length >= 2 && String(r[0]).trim().toLowerCase() === label) : undefined);

/**
 * The few figures wanted from the gateway's broadband status page: six running counts from the IPv4 statistics table
 * (null when a row is missing or is not a whole number), the broadband and line states, and the line speed in Mbps.
 * No address, name or other text from the page is returned. usable is true when the receive count was found.
 */
export function parseBroadband(html) {
  const tables = parseTables(html);
  // A table is found by its title; failing that, by a row that only that table has.
  const pick = (title, label, not) => tables.find((t) => title.test(t.summary)) || tables.find((t) => !(not && not.test(t.summary)) && labelled(t, label));
  const v4 = pick(/IPv4 Statistics/i, 'receive bytes', /IPv6/i);
  const wan = pick(/most important WAN information/i, 'broadband connection');
  const eth = pick(/^\s*Ethernet Statistics/i, 'line state', /GPON|IPv/i);
  const out = { usable: false, rxBytes: null, txBytes: null, rxPackets: null, txPackets: null, rxErrors: null, rxDrops: null, connection: 'unknown', line: 'unknown', speedMbps: null, looksRight: Boolean(v4 || wan || eth) };
  for (const [label, key] of Object.entries(BB_COUNTS)) { const r = labelled(v4, label); if (r) out[key] = wholeNumber(r[1]); }
  const conn = labelled(wan, 'broadband connection'); if (conn) out.connection = upDown(conn[1]);
  const line = labelled(eth, 'line state'); if (line) out.line = upDown(line[1]);
  const sp = labelled(eth, 'current speed (mbps)');
  // A line speed under 1 Mbps or over 100 Gbps is not a sensible number: it is left out as not known.
  if (sp && /^\d{1,7}(\.\d{1,3})?$/.test(String(sp[1]).trim())) { const v = Number(String(sp[1]).trim()); if (v >= 1 && v <= 1e5) out.speedMbps = v; }
  out.usable = out.rxBytes !== null;
  return out;
}

// What the gateway source says about the broadband page when it could not be used. Fixed sentences only: nothing from the page or the error goes in.
export const BROADBAND_NOTES = {
  missing: "The gateway's broadband page is not there or asks for a sign-in, so the internet figure is the sum of the gateway's ports.",
  unusable: "The gateway's broadband page had no usable count, so the internet figure is the sum of the gateway's ports.",
  failed: "The gateway's broadband page could not be read this time, so the internet figure is the sum of the gateway's ports.",
};
export const BROADBAND_STOPPED = "The gateway's broadband page was not usable three passes in a row, so it is not asked for again until the monitor restarts. The internet figure is the sum of the gateway's ports.";
export const BROADBAND_SLOW_STOPPED = "The gateway's broadband page was slow or failing, so it is no longer being read. The rest carries on.";
export const BB_SLOW_MS = 3000; // the broadband page's own limit: an answer slower than this is slow, whatever the counters page usually takes
const STOP_AFTER = 3; // passes in a row with the page unusable for the same reason (not there or asking for a sign-in, or no count), or in a row with it slow or failing
const broadbandError = (kind) => Object.assign(new Error(BROADBAND_NOTES[kind]), { kind });

/**
 * One read of the broadband page, with the same timeout, no-redirect rule and size cap as the other two. Throws an error with a kind:
 * missing (a clean 404, 401 or 403, a redirect, or a page that is not the gateway's), unusable (a page of the right kind with no count) or failed
 * (a timeout, a refused connection, a 5xx, or a page that broke off partway). Only failed is strain on the gateway. The result has at, the time the answer arrived, and took, how long it took.
 */
export async function fetchBroadband({ host, timeoutMs = 20000, fetchImpl = fetch, now = Date.now }) {
  let res; const began = now();
  try { res = await fetchImpl("http://" + host + "/cgi-bin/broadbandstatistics.ha", { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' }); }
  catch (e) {
    // A redirect is how a gateway sends a browser to its sign-in page. A timeout or a refused connection is the gateway under strain.
    const redirect = /redirect/i.test((e && e.message) + ' ' + (e && e.cause && e.cause.message));
    throw redirect ? broadbandError('missing') : broadbandError('failed');
  }
  const at = now(); // when the answer arrived: the count is as of this moment, not of the counters page read before it
  if (!res.ok) throw broadbandError([401, 403, 404].includes(res.status) ? 'missing' : 'failed'); // a 5xx is the gateway struggling, not "not there"
  let html;
  try { html = await readText(res); } catch { throw broadbandError('failed'); }
  const b = parseBroadband(html);
  if (!b.usable) throw broadbandError(b.looksRight ? 'unusable' : 'missing');
  b.at = at; b.took = at - began;
  return b;
}

const LONGEST_WAIT_MS = 300e3; // five minutes, or the interval itself if the owner set a longer one
const FLOOR_SEC = 60; // the gateway is never read more often than once a minute, whatever the settings say (a fixed rule: a gateway that is asked too often can stutter for the whole house)
const GOOD_TO_RECOVER = 3; // good reads in a row that bring the wait back to the interval

/**
 * Reads the gateway page on a timer and hands each result to onData. Reading only: the page needs no login.
 * One timer is set after each read finishes, so reads never overlap or bunch up. After a failed or slow read
 * the wait before the next one doubles, up to five minutes; three good reads in a row bring it back.
 */
export class GatewaySource {
  constructor({ host, intervalSec = 60, broadband = false, namesEvery = 5, slowMs = 5000, now = Date.now, fetchImpl = fetch, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    // Never faster than once a minute: a low setting, 0 or nonsense is read as a minute.
    // Never slower than 2,147,483 seconds: a timer cannot hold more than about 24 days, and above that it would fire at once.
    this.intervalMs = intervalMs(intervalSec, FLOOR_SEC);
    this.broadband = broadband === true; this.bbRun = 0; this.bbWhy = null; this.bbStrain = 0; this.bbStopped = false; this.bbStopNote = null;
    this.host = host; this.namesEvery = namesEvery; this.slowMs = slowMs;
    this.now = now; this.fetchImpl = fetchImpl; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.maxWaitMs = Math.max(LONGEST_WAIT_MS, this.intervalMs);
    this.waitMs = this.intervalMs; this.goodRun = 0; this.passes = 0; this.namesDue = false;
    this.onData = () => {}; this.onDevices = () => {}; this.onError = () => {};
    this.timer = null; this.busy = false; this.running = false; this.lastStart = null;
    this.stops = 0; // counts stop() calls, so a read that began before one can tell it was left out
    // How long the gateway usually takes to answer. It starts at slowMs and follows the reads that were not slow.
    this.usualMs = slowMs; this.lastReadMs = null;
  }
  /** A read is slow when it takes more than slowMs and also more than twice this gateway's usual answer time. */
  #slowAfter() { return Math.max(this.slowMs, 2 * this.usualMs); }
  #bad(longest) { this.goodRun = 0; this.waitMs = longest ? this.maxWaitMs : Math.min(this.maxWaitMs, this.waitMs * 2); }
  #good() { if (++this.goodRun >= GOOD_TO_RECOVER) this.waitMs = this.intervalMs; }
  /** One pass: the counters, then the device list when it is its turn and the counters came back well. */
  async poll() {
    if (this.busy || !this.host) return null; // the page can take several seconds; never stack requests on the gateway
    this.busy = true;
    try {
      if (this.namesEvery && this.passes++ % this.namesEvery === 0) this.namesDue = true;
      const host = this.host; const t0 = this.now(); this.lastStart = t0;
      // A read for an address that is no longer the reader's, or one that was out when stop() was called, still counts toward the wait,
      // exactly as before, so the gateway is never asked sooner after a failed or slow answer. Only what it would hand on (its numbers,
      // device list and error) is dropped.
      const stops = this.stops;
      const ours = () => this.host === host && this.stops === stops;
      let d;
      try { d = await fetchGateway({ host, fetchImpl: this.fetchImpl }); }
      catch (e) { this.#bad(e && e.kind === 'not-gateway'); if (ours()) this.onError(e); return null; }
      const took = this.now() - t0; this.lastReadMs = took;
      const slow = took > this.#slowAfter();
      if (!slow) this.usualMs = 0.8 * this.usualMs + 0.2 * took;
      const ts = this.now();
      let good = !slow;
      // The broadband page comes straight after the port counters, once a pass and never again in the same pass. A slow counters read skips it.
      // A failed answer (however quickly) or one slower than BB_SLOW_MS is strain on the gateway: the pass is not a good one, so the next wait grows and the device list waits.
      // Three such passes in a row and the page is not asked for again until the monitor restarts; from then on the reader behaves as with the setting off.
      // A quick, clean "not there", "asks for a sign-in" or "no count" answer costs nothing, but three in a row for the same reason also stop it.
      if (this.broadband) {
        d.broadband = { problem: this.bbStopped ? this.bbStopNote : null };
        if (!slow && !this.bbStopped) {
          const t2 = this.now(); let kind = null;
          try { d.broadband = await fetchBroadband({ host, fetchImpl: this.fetchImpl, now: this.now }); }
          catch (e) { kind = (e && e.kind) || 'failed'; d.broadband = { problem: BROADBAND_NOTES[kind] || BROADBAND_NOTES.failed }; }
          const strain = kind === 'failed' || this.now() - t2 > BB_SLOW_MS;
          if (strain) {
            good = false; this.bbRun = 0; this.bbWhy = null;
            if (++this.bbStrain >= STOP_AFTER) { this.bbStopped = true; this.bbStopNote = BROADBAND_SLOW_STOPPED; d.broadband = { problem: BROADBAND_SLOW_STOPPED }; }
          } else {
            this.bbStrain = 0;
            if (kind === 'missing' || kind === 'unusable') {
              this.bbRun = this.bbWhy === kind ? this.bbRun + 1 : 1; this.bbWhy = kind;
              if (this.bbRun >= STOP_AFTER) { this.bbStopped = true; this.bbStopNote = BROADBAND_STOPPED; d.broadband = { problem: BROADBAND_STOPPED }; }
            } else { this.bbRun = 0; this.bbWhy = null; }
          }
        }
      }
      // Names change rarely. A slow pass leaves the device list for the next good one.
      if (good && this.namesDue) {
        this.namesDue = false; const t1 = this.now();
        // A failed or slow device-list read is the same gateway under strain, so the pass is not a good one.
        let list = null;
        try { list = await fetchGatewayDevices({ host, fetchImpl: this.fetchImpl }); if (this.now() - t1 > this.#slowAfter()) good = false; } catch { good = false; /* names are a nicety; the counters are what matter */ }
        // A throw from the app's own handler is not the gateway's doing, so it leaves the pacing alone.
        if (list && ours()) { try { this.onDevices(list); } catch { /* the counters still go out */ } }
      }
      if (good) this.#good(); else this.#bad(false); // one verdict per pass
      if (!ours()) return null;
      this.onData(d, ts); // after the device list, so waitMs already holds the wait before the next read
      return d;
    } finally { this.busy = false; }
  }
  #arm(ms) {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => this.#run(), guardWait(ms, 0)); this.timer?.unref?.();
  }
  async #run() {
    this.timer = null;
    await this.poll();
    if (this.running && !this.timer) this.#arm(guardWait(this.waitMs, FLOOR_SEC * 1000));
  }
  /** A new address. The read for it goes through the same single timer: never beside a read in flight, never inside a back-off wait. */
  setHost(ip) {
    this.host = ip;
    if (!this.running || this.busy) return; // a read in flight re-arms the timer when it ends, and the next read uses the new address
    // On time: read the new address as soon as a full interval has passed since the last read began (at once if none has).
    if (this.waitMs === this.intervalMs) this.#arm(this.lastStart == null ? 0 : Math.max(0, this.lastStart + this.intervalMs - this.now()));
  }
  start() { if (this.running) return; this.running = true; this.#run(); }
  stop() { this.stops++; this.running = false; if (this.timer) this.clearTimer(this.timer); this.timer = null; }
}
