// Parsers for what the Wi-Fi router prints over SSH. All pure functions.
import { normMac, isPrivateIp, looksLikeIp, cleanText } from '../util.js';

/** What the router's wlN_nband setting means. */
export const NBAND = { 2: '2.4 GHz', 1: '5 GHz', 4: '6 GHz' };
/** The band names the app uses. */
export const BAND_NAMES = ['2.4 GHz', '5 GHz', '6 GHz'];
/** The router's Wi-Fi numbers ("isWL") that are kept: small whole numbers, 1 to 9. 0 means a cable. */
export const MAX_WIFI_NUMBER = 9;
export const isWifiNumber = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_WIFI_NUMBER;

/**
 * Tidies router.web.wlBands, the owner's own word for which band each Wi-Fi number means. Keys must be small whole numbers
 * (1 to 9) and values one of the band names above. Anything else is left out and counted.
 * @returns {{bands: object, ignored: number}}
 */
export function cleanWlBands(raw) {
  if (raw === null || raw === undefined) return { bands: {}, ignored: 0 };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { bands: {}, ignored: 1 };
  const bands = {}; let ignored = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (/^[1-9]$/.test(k) && BAND_NAMES.includes(v)) bands[k] = v; else ignored += 1;
  }
  return { bands, ignored };
}

/**
 * "<radio number> <interface name> <band code>" lines, as the router itself has its radios set.
 * @returns {object} band by interface name and by radio number, such as { wl0: '5 GHz', eth7: '5 GHz' }
 */
export function parseRadios(text) {
  const out = {};
  for (const line of (text || '').split('\n')) {
    const m = /^([0-3]) ([\w.]{0,16}) ?(\d?)\s*$/.exec(line.trim());
    const band = m && NBAND[Number(m[3])];
    if (!band) continue;
    out[`wl${m[1]}`] = band; if (m[2]) out[m[2]] = band;
  }
  return out;
}

/** Splits the bundled SSH output ("##name" marker lines) into sections. */
export function splitSections(text) {
  const out = {}; let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^##(\w+)\s*$/.exec(line);
    if (m) { cur = m[1]; out[cur] = []; continue; }
    if (cur) out[cur].push(line);
  }
  for (const k of Object.keys(out)) out[k] = out[k].join('\n');
  return out;
}

export function parseProcNetDev(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([^\s:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const n = m[2].trim().split(/\s+/).map(Number);
    if (n.length < 16 || n.some(Number.isNaN)) continue;
    out[m[1]] = { rxBytes: n[0], rxPackets: n[1], rxErrors: n[2], rxDropped: n[3], txBytes: n[8], txPackets: n[9], txErrors: n[10], txDropped: n[11] };
  }
  return out;
}

/** dnsmasq.leases: "<expiry> <mac> <ip> <hostname|*> <client-id|*>" */
export function parseLeases(text) {
  return text.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 4 && normMac(p[1]))
    .map((p) => ({ mac: normMac(p[1]), ip: looksLikeIp(p[2]) ? p[2] : null, hostname: p[3] === '*' ? null : cleanText(p[3], 64), expires: Number(p[0]) || null }));
}

/** /proc/net/arp */
export function parseArp(text) {
  return text.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p.length >= 6 && looksLikeIp(p[0]) && normMac(p[3]) && p[3] !== '00:00:00:00:00:00')
    .map((p) => ({ ip: p[0], mac: normMac(p[3]), iface: p[5], reachable: p[2] !== '0x0' }));
}

/** nvram custom_clientlist: "<Name>MAC>group>type>>>" repeated. These are the names typed into the router UI. */
export function parseCustomClientList(text) {
  const out = new Map();
  for (const chunk of text.split('<')) {
    const p = chunk.split('>');
    const name = cleanText(p[0], 64);
    if (p.length >= 2 && normMac(p[1]) && name) out.set(normMac(p[1]), name);
  }
  return out;
}

/** /proc/net/nf_conntrack lines -> flows seen from the LAN side. */
export function parseConntrack(text) {
  const flows = [];
  for (const line of text.split('\n')) {
    if (!line.includes('src=') || line.length > 1000) continue;
    const proto = (/^\s*\S+\s+\d+\s+(\w+)\s+\d+/.exec(line) || [])[1];
    const kv = [...line.matchAll(/(src|dst|sport|dport|packets|bytes)=(\S+)/g)].map((m) => [m[1], m[2]]);
    const first = {}; const second = {};
    for (const [k, v] of kv) { if (!(k in first)) first[k] = v; else if (!(k in second)) second[k] = v; }
    if (!first.src || !first.dst || !looksLikeIp(first.src) || !looksLikeIp(first.dst)) continue; // only real addresses, never free text
    flows.push({
      proto, state: (/\b(ESTABLISHED|SYN_SENT|SYN_RECV|FIN_WAIT|TIME_WAIT|CLOSE|LAST_ACK)\b/.exec(line) || [])[1] || null,
      src: first.src, dst: first.dst, sport: Number(first.sport) || null, dport: Number(first.dport) || null,
      bytesOut: first.bytes != null ? Number(first.bytes) : null, bytesIn: second.bytes != null ? Number(second.bytes) : null,
      outbound: isPrivateIp(first.src) && !isPrivateIp(first.dst),
      inbound: !isPrivateIp(first.src),
    });
  }
  return flows;
}
