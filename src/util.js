// Small shared helpers. No Node-only imports here: demo.js and the web page reuse this file.

/** Turns ever-growing byte counters into bytes-per-second, tolerating counter resets. */
export class RateTracker {
  /** @param {{wrapBits?: number}} opts wrapBits: counter width for sources whose counters roll over (the gateway page uses 32-bit). */
  constructor({ wrapBits = 0 } = {}) { this.prev = new Map(); this.wrap = wrapBits ? 2 ** wrapBits : 0; }
  /** @returns {number|null} rate per second, or null on the first sample / after a reset */
  update(key, value, tsMs) {
    const p = this.prev.get(key);
    this.prev.set(key, { value, tsMs });
    if (!p) return null;
    const dt = (tsMs - p.tsMs) / 1000;
    if (dt <= 0) return null;
    let dv = value - p.value;
    if (dv < 0) {
      // A counter that rolled over once looks like a small negative step from a value near the top.
      if (this.wrap && p.value > this.wrap * 0.5 && value < this.wrap * 0.5) dv += this.wrap;
      else return null; // counter reset: skip this interval
    }
    return dv / dt;
  }
  forget(key) { this.prev.delete(key); }
}

export function fmtBits(bps) {
  if (bps == null || Number.isNaN(bps)) return '–';
  const b = bps * 8;
  if (b >= 1e9) return (b / 1e9).toFixed(b >= 1e10 ? 0 : 2) + ' Gbps';
  if (b >= 1e6) return (b / 1e6).toFixed(b >= 1e8 ? 0 : 1) + ' Mbps';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' kbps';
  return Math.round(b) + ' bps';
}

export function fmtBytes(n) {
  if (n == null || Number.isNaN(n)) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + u[i];
}

export function normMac(mac) {
  if (!mac) return null;
  const hex = String(mac).toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return null;
  return hex.match(/../g).join(':');
}

/** A locally administered MAC usually means a phone/tablet using a private (randomised) Wi-Fi address. */
export function isRandomMac(mac) {
  const m = normMac(mac);
  if (!m) return false;
  return (parseInt(m.slice(0, 2), 16) & 0x02) !== 0;
}

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
/** Four plain decimal numbers, each 0 to 255, or null. Nothing else counts as an IPv4 address here. */
function v4(ip) {
  const m = V4.exec(String(ip || ''));
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((x) => x <= 255) ? p : null;
}

/** "Not an address out on the internet". Used to sort inside from outside in logs and connection lists. */
export function isPrivateIp(ip) {
  if (!ip) return false;
  ip = String(ip);
  if (ip.includes(':')) {
    const l = ip.toLowerCase();
    return l === '::1' || l.startsWith('fe80') || l.startsWith('fc') || l.startsWith('fd') || l === '::';
  }
  const p = v4(ip);
  if (!p) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || p[0] >= 224 || p[0] === 0;
}

/**
 * An address a caller inside the house can have: this computer, the private ranges, link-local.
 * Stricter than isPrivateIp (no multicast, no 0.x). Only the shape is checked here; callers that
 * take the address from a header must first make sure it is an address at all.
 */
export function isLanIp(ip) {
  const s = String(ip || '').toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '');
  if (s.includes(':')) return s === '::1' || /^fe[89ab][0-9a-f]:/.test(s) || /^f[cd][0-9a-f]{2}:/.test(s);
  const p = v4(s);
  if (!p) return false;
  return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
}

/** Four plain numbers with no leading zeros (so not 192.168.050.1), each 0 to 255, or null. */
function plainV4(ip) {
  if (typeof ip !== 'string') return null;
  const m = V4.exec(ip);
  if (!m || m.slice(1).some((x) => x.length > 1 && x[0] === '0')) return null;
  return v4(ip);
}
const privateV4 = (p) => p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
// An IPv6 address in its usual written form: eight groups of one to four hex digits, or exactly one "::" standing for
// the missing ones with fewer than eight written. No zone, no brackets, no dotted IPv4 tail.
const HEX4 = /^[0-9a-f]{1,4}$/i;
function firstGroupV6(ip) {
  if (typeof ip !== 'string' || !/^[0-9a-f:]+$/i.test(ip)) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const groups = halves.map((h) => (h === '' ? [] : h.split(':')));
  if (!groups.every((g) => g.every((x) => HEX4.test(x)))) return null;
  const n = groups.reduce((t, g) => t + g.length, 0);
  if (halves.length === 1 ? n !== 8 : n > 7) return null;
  return groups[0].length ? Number.parseInt(groups[0][0], 16) : 0;
}

/**
 * An address inside a house: 10/8, 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10, written as numbers.
 * Not loopback, and never a name. Functions that need this take it as an optional argument, which is how tests admit 127.0.0.1.
 */
export function isHouseAddress(host) {
  const p = plainV4(host);
  if (p) return privateV4(p) || (p[0] === 169 && p[1] === 254);
  const g = firstGroupV6(host);
  return g != null && ((g & 0xfe00) === 0xfc00 || (g & 0xffc0) === 0xfe80);
}

/** An address that may be dialled as the router: a private IPv4 address written as four plain numbers. No IPv6, no 169.254. */
export function isRouterAddress(host) {
  const p = plainV4(host);
  return Boolean(p) && privateV4(p);
}

/**
 * An address the router's messages may come from (IPv4 only). Public or private, but four plain numbers with no
 * leading zeros, and not in 0/8, 127/8, 169.254/16 or 224/3. Anything else, IPv6 included, is false.
 */
export function isSenderAddress(a) {
  const p = plainV4(a);
  if (!p) return false;
  return !(p[0] === 0 || p[0] === 127 || (p[0] === 169 && p[1] === 254) || p[0] >= 224);
}

/**
 * True when two IPv4 addresses are on one network under the mask. All three must be written the strict way (four plain
 * numbers, no leading zeros), and the mask must be ones followed by zeros. False for anything else, and for an all-zero mask.
 */
export function onSameNetwork(a, b, netmask) {
  const x = plainV4(a); const y = plainV4(b); const m = plainV4(netmask);
  if (!x || !y || !m) return false;
  const bits = ((m[0] << 24) | (m[1] << 16) | (m[2] << 8) | m[3]) >>> 0;
  if (bits === 0 || ((~bits >>> 0) & ((~bits >>> 0) + 1)) !== 0) return false; // the zeros after the ones must be one run to the end
  return x.every((n, i) => (n & m[i]) === (y[i] & m[i]));
}

/** The one check of an address to listen on: null when it is one house address, otherwise why not. Opens nothing. */
export function listenProblem(bind, houseAddress = isHouseAddress) {
  if (typeof bind !== 'string' || !bind) return 'missing';
  if (bind === '0.0.0.0' || bind === '::') return 'every-address';
  if (!houseAddress(bind)) return 'not-house';
  return null;
}

/** True for text that is an IPv4 or IPv6 address and nothing else. */
export function looksLikeIp(s) {
  const t = String(s || '');
  return Boolean(v4(t)) || (/^[0-9a-f:]{2,39}$/i.test(t) && t.includes(':') && !/:::/.test(t));
}

// Characters that do not show: control and formatting characters, private-use and unassigned ones, lone halves of a pair (all of
// \p{C}, which takes in the Unicode "tag" letters that can spell out words nobody sees), the blank letters, the variation
// selectors, and the line and paragraph separators. Text from a device could use them to carry a hidden message to a person or to an AI helper.
export const HIDDEN = /[\p{C}\u115f\u1160\u3164\uffa0\u2028\u2029\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

/**
 * Text that came from a device on the network (a name it gave itself, a line it logged).
 * Cut short, with control and invisible characters and line breaks taken out, so it cannot carry
 * a hidden message or fill the page. Returns null when nothing is left.
 */
export function cleanText(s, max = 64) {
  if (s == null) return null;
  // The last cut can land in the middle of a two-part character; the half left behind is taken off.
  const t = String(s).slice(0, max * 8).replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/[\ud800-\udbff]$/, '').trim();
  return t || null;
}

const PORTS = { 22: 'SSH', 53: 'DNS', 80: 'web', 123: 'time sync', 443: 'secure web', 853: 'private DNS',
  993: 'mail', 1900: 'device discovery', 3389: 'remote desktop', 5228: 'Google push', 5353: 'device discovery',
  8443: 'secure web (alt)', 47984: 'game streaming', 47989: 'game streaming', 47990: 'game streaming', 48010: 'game streaming' };
export function portLabel(port) { return PORTS[port] || `port ${port}`; }

export function signalWord(rssi) {
  if (rssi == null || rssi === 0) return null;
  if (rssi >= -55) return 'strong';
  if (rssi >= -67) return 'good';
  if (rssi >= -75) return 'fair';
  return 'weak';
}

// ---- The house's own names ------------------------------------------------
// What this house calls the computer the monitor runs on, its gateway and its router. They come from the settings file (house)
// and go out with every reading (names), so the page and the sentences use them. These are the names used when none is set.
export const HOUSE_NAMES = { pc: 'the PC', gateway: 'gateway', router: 'Wi-Fi router' };
const NAME_LABELS = { pc: 'PC', gateway: 'Gateway', router: 'Wi-Fi router' };
/** One of the three names as a heading or a label: "the PC" reads "PC". A name the house typed itself is shown as typed. */
export function nameLabel(names, k) { const n = houseNames(names); return n[k] === HOUSE_NAMES[k] ? NAME_LABELS[k] : n[k]; }
/** A name at the start of a sentence: "the PC" reads "The PC". */
export const startName = (name) => String(name).replace(/^the /, 'The ');
export function houseNames(given) {
  const out = {};
  for (const k of Object.keys(HOUSE_NAMES)) {
    const v = given && typeof given[k] === 'string' ? given[k].replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim() : '';
    out[k] = v || HOUSE_NAMES[k];
  }
  return out;
}
const NAME_WORDS = /Wi-Fi router|\b[Tt]he PC\b/g;
/**
 * One of the monitor's own fixed sentences, with this house's names in place of the ones it was written with. One pass, so a
 * name that itself holds one of those words is left as it is. Only for the monitor's own wording, never for text read from a device.
 */
export function inHouseWords(text, names) {
  if (typeof text !== 'string' || !names) return text;
  const n = houseNames(names);
  if (n.pc === HOUSE_NAMES.pc && n.router === HOUSE_NAMES.router) return text;
  return text.replace(NAME_WORDS, (w) => (w === 'The PC' ? startName(n.pc) : w === 'the PC' ? n.pc : n.router));
}

/** A short mark for a text: the same text always gives the same mark. For telling things apart in an id, never for a secret. */
export const hashId = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
