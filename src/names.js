// Turns an outside address into the name of whoever runs it, where a public name is on record.
// The router only knows addresses. A reverse look-up often gives the company (Netflix, Google), never the exact site.
import { isPrivateIp } from './util.js';

const OWNERS = [
  [/(^|\.)(1e100\.net|googleusercontent\.com|googlevideo\.com|google\.com)$/, 'Google'],
  [/(^|\.)(nflxvideo\.net|netflix\.com)$/, 'Netflix'],
  [/(^|\.)amazonaws\.com$/, 'Amazon cloud'],
  [/(^|\.)cloudfront\.net$/, 'Amazon delivery network'],
  [/(^|\.)(akamaitechnologies\.com|akamaiedge\.net|akamai\.net)$/, 'Akamai delivery network'],
  [/(^|\.)(fbcdn\.net|facebook\.com|tfbnw\.net)$/, 'Meta'],
  [/(^|\.)(apple\.com|aaplimg\.com|icloud\.com)$/, 'Apple'],
  [/(^|\.)(msedge\.net|microsoft\.com|azure\.com|windows\.net|office\.com|live\.com)$/, 'Microsoft'],
  [/(^|\.)cloudflare\.(com|net)$/, 'Cloudflare'],
  [/(^|\.)fastly\.net$/, 'Fastly delivery network'],
  [/(^|\.)(playstation\.net|sonyentertainmentnetwork\.com)$/, 'PlayStation'],
  [/(^|\.)(steampowered\.com|valve\.net|steamcontent\.com)$/, 'Steam'],
  [/(^|\.)(zoom\.us|zoom\.com)$/, 'Zoom'],
  [/(^|\.)(spotify\.com|scdn\.co)$/, 'Spotify'],
];
// Many big networks publish no reverse name for their addresses. For those, the registered holder of the
// address block is shown instead. It names the network carrying the traffic, not the site behind it.
const BLOCKS = [
  ['2606:4700::/32', 'Cloudflare network'], ['104.16.0.0/13', 'Cloudflare network'], ['172.64.0.0/13', 'Cloudflare network'], ['162.158.0.0/15', 'Cloudflare network'],
  ['1.1.1.0/24', 'Cloudflare DNS'], ['1.0.0.0/24', 'Cloudflare DNS'], ['8.8.8.0/24', 'Google DNS'], ['8.8.4.0/24', 'Google DNS'],
  ['2a04:4e42::/32', 'Fastly delivery network'], ['151.101.0.0/16', 'Fastly delivery network'], ['199.232.0.0/16', 'Fastly delivery network'],
  ['2606:50c0::/32', 'GitHub'], ['140.82.112.0/20', 'GitHub'], ['185.199.108.0/22', 'GitHub'],
  ['2607:6bc0::/48', 'Anthropic (Claude)'], ['160.79.104.0/23', 'Anthropic (Claude)'],
  ['2607:f8b0::/32', 'Google'], ['2001:4860::/32', 'Google'], ['2a00:1450::/32', 'Google'], ['2404:6800::/32', 'Google'], ['142.250.0.0/15', 'Google'], ['172.217.0.0/16', 'Google'],
  ['2600:9000::/28', 'Amazon delivery network'], ['2600:1f00::/24', 'Amazon cloud'],
  ['2620:1ec::/36', 'Microsoft'], ['2603:1000::/24', 'Microsoft'], ['2a01:111::/32', 'Microsoft'], ['13.64.0.0/11', 'Microsoft'], ['40.64.0.0/10', 'Microsoft'],
  ['20.0.0.0/11', 'Microsoft'], ['20.40.0.0/13', 'Microsoft'], ['20.48.0.0/12', 'Microsoft'], ['20.64.0.0/10', 'Microsoft'], ['20.160.0.0/12', 'Microsoft'], ['20.184.0.0/13', 'Microsoft'], ['20.192.0.0/10', 'Microsoft'],
  ['2a03:2880::/32', 'Meta'], ['157.240.0.0/16', 'Meta'],
  ['2620:149::/32', 'Apple'], ['2a01:b740::/32', 'Apple'], ['2403:300::/32', 'Apple'], ['17.0.0.0/8', 'Apple'],
  ['2600:1400::/24', 'Akamai delivery network'], ['2a02:26f0::/29', 'Akamai delivery network'],
  ['162.254.192.0/21', 'Steam'], ['155.133.224.0/19', 'Steam'],
];

/** An address as a string of bits, or null if it is not an address. */
function bits(ip) {
  const s = String(ip || '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) { const p = s.split('.').map(Number); return p.some((x) => x > 255) ? null : p.map((x) => x.toString(2).padStart(8, '0')).join(''); }
  if (!s.includes(':') || !/^[0-9a-f:]+$/i.test(s)) return null;
  const [head, tail = null] = s.split('::');
  const h = head ? head.split(':') : []; const t = tail ? tail.split(':') : [];
  if (s.split('::').length > 2 || (tail === null ? h.length !== 8 : h.length + t.length > 7)) return null;
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.some((g) => g.length < 1 || g.length > 4)) return null;
  return groups.map((g) => parseInt(g, 16).toString(2).padStart(16, '0')).join('');
}
const BLOCK_BITS = BLOCKS.map(([cidr, who]) => { const [net, len] = cidr.split('/'); return [bits(net).slice(0, Number(len)), who, net.includes(':')]; });

/** The holder of the address block, for the networks in the list above. */
export function blockOwner(ip) {
  const b = bits(ip); if (!b) return null;
  const hit = BLOCK_BITS.find(([prefix, , v6]) => v6 === (b.length === 128) && b.startsWith(prefix));
  return hit ? hit[1] : null;
}

const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu']);

/** "ipv4-c001.1.oca.nflxvideo.net" -> "nflxvideo.net"; "x.y.co.uk" -> "y.co.uk". */
export function shortHost(host) {
  const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length < 2 || !/^[a-z0-9.-]+$/.test(parts.join('.'))) return null;
  const tld = parts[parts.length - 1];
  const take = tld.length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) && parts.length >= 3 ? 3 : 2;
  return parts.slice(-take).join('.');
}

/** A reverse name -> what to show: "Netflix (nflxvideo.net)" or just the short name. */
export function ownerLabel(host) {
  const short = shortHost(host); if (!short) return null;
  const hit = OWNERS.find(([re]) => re.test(short));
  return hit ? `${hit[1]} (${short})` : short;
}

// A look-up that times out or is refused says the name server is struggling, so the next one waits longer.
// Any answer, "no such name" included, says it is fine.
const STRUGGLING = new Set(['ETIMEOUT', 'ETIMEDOUT', 'EREFUSED', 'ECONNREFUSED']);
const LONGEST_GAP_MS = 10 * 60e3;

/**
 * Looks names up in the background and remembers them. name(ip) never waits: it answers from memory and queues the rest.
 * Look-ups go through the name server this computer already uses, which in most homes is the gateway, so they go
 * one at a time and at most perMinute in any minute.
 * @param {{lookup?: (ip: string) => Promise<string[]>, makeResolver?: (o: {timeout: number, tries: number}) => {reverse: (ip: string) => Promise<string[]>},
 *   reverseLookup?: boolean, perMinute?: number, max?: number, ttlMs?: number, now?: () => number}} o
 */
export function createNamer({ lookup, makeResolver, reverseLookup = true, perMinute = 1, max = 3000, maxWaiting = 300, ttlMs = 24 * 3600e3, now = Date.now } = {}) {
  const cache = new Map(); // ip -> { label, at }
  const queue = new Set(); let busy = false;
  const baseGap = 60e3 / Math.max(1, Number(perMinute) || 1);
  let gap = baseGap; let nextAt = -Infinity;
  async function reverse(ip) {
    if (lookup) return lookup(ip);
    if (!makeResolver) { const { Resolver } = await import('node:dns/promises'); makeResolver = (o) => new Resolver(o); }
    // A fresh resolver for each look-up: one question, no retries, and the name servers as they are now
    // (one that belonged to a connection that has gone is not asked).
    return makeResolver({ timeout: 3000, tries: 1 }).reverse(ip);
  }
  return {
    /** The label for an address if one is known, else null. Private and odd addresses are never looked up. */
    name(ip) {
      if (!ip || !(/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || (ip.includes(':') && /^[0-9a-f:]+$/i.test(ip))) || isPrivateIp(ip)) return null;
      const c = cache.get(ip);
      if (reverseLookup && (!c || now() - c.at > ttlMs)) {
        queue.delete(ip); queue.add(ip); // asked for again just now: to the back, which is looked up first
        if (queue.size > maxWaiting) queue.delete(queue.values().next().value); // the one nobody has asked about for longest
      }
      return (c && c.label) || blockOwner(ip); // a reverse name where one is on record, else who holds the address block
    },
    /** Starts at most one queued look-up, when the limit allows. Safe to call often. Returns how many finished (0 or 1). */
    async pump() {
      if (busy || !queue.size || now() < nextAt) return 0;
      busy = true; const started = now();
      const ip = [...queue].pop(); queue.delete(ip); // newest first: what is on the page now, not addresses from hours ago
      try {
        let label = null;
        try { const hosts = await reverse(ip); label = ownerLabel(hosts && hosts[0]); gap = baseGap; }
        catch (e) { gap = e && STRUGGLING.has(e.code) ? Math.min(LONGEST_GAP_MS, gap * 2) : baseGap; } // no name on record is the usual answer
        if (cache.size >= max) cache.delete(cache.keys().next().value);
        cache.set(ip, { label, at: now() });
        return 1;
      } finally { nextAt = started + gap; busy = false; }
    },
    get size() { return cache.size; },
    get waiting() { return queue.size; },
    /** The current gap between look-ups. */
    get gapMs() { return gap; },
  };
}

/** Replaces addresses with owner labels where known and folds duplicates: five Netflix addresses become one line. */
export function labelTalking(list, namer) {
  const out = new Map();
  for (const t of list || []) {
    const label = namer ? namer.name(t.host) : null;
    const host = label || t.host; const key = `${host}|${t.what}`;
    if (!out.has(key)) out.set(key, { host, what: t.what, ...(label ? { addr: t.host } : {}) });
  }
  return [...out.values()];
}
