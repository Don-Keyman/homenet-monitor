// The scrubber, and the check that runs after it. This is the last line before anything from the router is written to a file,
// so it fails closed everywhere: what it does not know is replaced or dropped, never kept. Nothing it writes holds a real address,
// a real hardware address or a name. Made-up stand-ins are used instead: 192.0.2.x, 198.51.100.x and 203.0.113.x, 2001:db8::n,
// 02:00:00:00:00:nn, and device-N, vendor-N, network-N and value-N.
import { normMac, looksLikeIp } from './util.js';
import { APPGET_KEYS } from './sources/router-http.js';
import { parseLine, LOG_LIMITS } from './sources/router-log.js';
import { WORDS } from './scrub-words.js';

const MAC_SEP = /[0-9a-f]{2}([:-])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4}/gi;
const MAC_DOT = /[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/gi;
const MAC_BARE = /[0-9a-f]{12}/gi;
const V4 = /(?<!\d)\d{1,3}(?:\.\d{1,3}){3}(?!\d)/g;
const V4_DASHED = /(?<!\d)\d{1,3}(?:-\d{1,3}){3}(?!\d)/g;
const V6_CANDIDATE = /[0-9a-f]*:[0-9a-f:.]*/gi;
const DOC_V4 = [[192, 0, 2], [198, 51, 100], [203, 0, 113]];
const MADE_UP_MAC = '0200000000'; // the first five bytes of every stand-in hardware address
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ue000-\uf8ff]/g;

// ---- stand-ins ----

const hex2 = (n) => n.toString(16).padStart(2, '0');
function standIns() {
  const macs = new Map(); const v4 = new Map(); const v6 = new Map(); const words = new Map();
  const number = (map, key) => { if (!map.has(key)) map.set(key, map.size + 1); return map.get(key); };
  return {
    /** The made-up hardware address for a real one (given in normMac form), or null when all 254 are used. */
    mac(real) {
      if (!macs.has(real) && macs.size >= 254) return null;
      return `02:00:00:00:00:${hex2(number(macs, real))}`;
    },
    /** The made-up address for a real one, or null when the text is not an address or the made-up ones are used up. */
    ip(real) {
      const t = String(real).trim().toLowerCase();
      if (!looksLikeIp(t)) return null;
      if (t.includes(':')) { if (!v6.has(t) && v6.size >= 0xffff) return null; return `2001:db8::${number(v6, t).toString(16)}`; }
      if (!v4.has(t) && v4.size >= 254 * DOC_V4.length) return null;
      const n = number(v4, t) - 1; const [a, b, c] = DOC_V4[Math.floor(n / 254)];
      return `${a}.${b}.${c}.${(n % 254) + 1}`;
    },
    /** device-1, vendor-2 and so on: the same text always gets the same number within its kind. */
    word(kind, text) {
      if (!words.has(kind)) words.set(kind, new Map());
      return `${kind}-${number(words.get(kind), text)}`;
    },
  };
}

// ---- the router's answer ----

/** The key itself, when it is a plain name; otherwise key-N, the same number for the same key. */
export function safeKeyName(k, seen = new Map()) {
  const s = String(k);
  if (SAFE_KEY.test(s) && !/[0-9a-f]{12}/i.test(s)) return s;
  if (!seen.has(s)) seen.set(s, seen.size + 1);
  return `key-${seen.get(s)}`;
}

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const asText = (v) => (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) ? String(v) : null);

// How each kept key is treated: 'mac', 'address' and 'text' replace the value; 'number' keeps it only when it is a number of the
// right shape (else it is emptied); 'exact' keeps it only when it matches this key's own pattern (else it becomes value-N).
const COUNT = /^\d{1,11}$/;
const CLIENT = {
  mac: ['mac'], name: ['text'], nickName: ['text'], ip: ['address'], vendor: ['text'],
  isWL: ['exact', /^\d{0,2}$/], isGN: ['exact', /^\d{0,2}$/], isOnline: ['exact', /^\d{0,2}$/], mlo: ['exact', /^\d{0,2}$/],
  rssi: ['number', /^-?\d{1,4}$/], curTx: ['number', /^\d{1,7}(\.\d{1,3})?$/], curRx: ['number', /^\d{1,7}(\.\d{1,3})?$/],
  wlConnectTime: ['number', /^\d{1,4}:\d{2}:\d{2}$/],
};
const TOP = {
  wan0_state_t: /^\d$/, productid: /^[A-Z]{2,3}-[A-Z]{1,3}\d{1,5}[A-Z]{0,2}(?:_[A-Z]{1,4})?$/, firmver: /^3\.0\.0\.\d{1,2}$/, buildno: /^\d{1,4}$/,
  extendno: /^\d{1,6}(?:-g[0-9a-f]{7,10})?$/, // the stock build suffix and nothing else
};
for (const n of [0, 1, 2, 3]) { TOP[`wl${n}_nband`] = /^\d$/; TOP[`wl${n}_ifname`] = /^[a-z]{2,4}\d{1,2}(?:\.\d{1,2})?$/; }
// Keys inside the three number maps that the reader looks at, and the shape their values may have.
const MAPS = {
  cpu_usage: [/^cpu\d{1,2}_(?:total|usage)$/, COUNT],
  memory_usage: [/^mem_(?:total|used)$/, COUNT],
  netdev: [/^(?:INTERNET|WIRED|BRIDGE|WIRELESS\d)_(?:rx|tx)$/, /^(?:0x[0-9a-f]{1,11}|\d{1,11})$/i],
};
const textKind = (key) => (/ssid/i.test(key) ? 'network' : key === 'vendor' ? 'vendor' : /name/i.test(key) ? 'device' : 'value');

function scrubClient(c, st) {
  const out = {};
  for (const k of APPGET_KEYS.client) {
    if (!Object.hasOwn(c, k)) continue;
    const [how, pattern] = CLIENT[k]; const text = asText(c[k]);
    if (how === 'mac') { const m = normMac(text); const s = m && st.mac(m); out[k] = s || st.word('value', String(text)); continue; }
    if (text === null) { out[k] = ''; continue; }
    if (how === 'address') { out[k] = text === '' ? '' : (st.ip(text) || st.word('value', text)); continue; }
    if (how === 'text') { out[k] = text === '' ? '' : st.word(textKind(k), text); continue; }
    if (how === 'number') { out[k] = pattern.test(text) ? c[k] : ''; continue; }
    out[k] = pattern.test(text) ? c[k] : st.word('value', text);
  }
  return out;
}

/**
 * Keeps only what readAppGet reads, with every address, hardware address and name replaced. Gives { safe, dropped }: safe has the
 * router answer's own shape, so readAppGet works on it; dropped lists the other top-level keys by name and type, and never
 * the value; leftOut is how many devices could not be written (a number only). The answer given in is not changed.
 */
export function scrubAppGet(json) {
  const safe = {}; const dropped = []; let leftOut = 0;
  if (!isMap(json)) return { safe, dropped, leftOut };
  const st = standIns(); const seen = new Map(); const kept = new Set(APPGET_KEYS.top);
  for (const k of Object.keys(json)) {
    const v = json[k];
    if (!kept.has(k)) { dropped.push({ key: safeKeyName(k, seen), type: typeOf(v) }); continue; }
    if (k === 'get_clientlist') {
      if (!isMap(v)) continue;
      const list = {};
      for (const [key, entry] of Object.entries(v)) {
        if (!isMap(entry)) continue; // the list's own bookkeeping, and anything that is not a device
        const c = {}; for (const f of APPGET_KEYS.client) if (Object.hasOwn(entry, f)) c[f] = entry[f];
        const mac = normMac(c.mac ? c.mac : key); // the same choice the reader makes
        if (!mac) continue;
        const stand = st.mac(mac); if (!stand || Object.hasOwn(list, stand)) { leftOut += 1; continue; } // no made-up address left, or the same device twice
        list[stand] = scrubClient(c, st);
      }
      safe[k] = list;
    } else if (MAPS[k]) {
      if (!isMap(v)) continue;
      const [keyPattern, valuePattern] = MAPS[k]; const m = {};
      for (const [mk, mv] of Object.entries(v)) if (keyPattern.test(mk)) { const t = asText(mv); m[mk] = t !== null && valuePattern.test(t) ? mv : ''; }
      safe[k] = m;
    } else if (k === 'uptime') {
      const secs = /\((\d{1,10}) secs/.exec(typeof v === 'string' ? v : '');
      if (secs) safe[k] = `(${secs[1]} secs since boot)`; // the date and time zone in front of it are left out
    } else {
      const t = asText(v);
      safe[k] = t !== null && TOP[k].test(t) ? v : st.word('value', String(t));
    }
  }
  return { safe, dropped, leftOut };
}

// ---- log lines ----

const KINDS = new Set(['dhcp', 'firmware', 'login-fail', 'login-ok', 'port-down', 'port-up', 'router-reboot', 'router-service', 'ssh-knock',
  'upnp', 'wan-down', 'wan-up', 'wifi-channel', 'wifi-fail', 'wifi-join', 'wifi-leave', 'wifi-steer']);
const M = (kind) => `\ue000${kind}\ue001`;
const TOKEN = /\ue000(\w+)\ue001|[^\s:,;=()[\]"'<>{}|\ue000\ue001]+/g;
const EDGES = /^([!-/:-@[-`{-~]*)([\s\S]*?)([!-/:-@[-`{-~]*)$/;

function isV6(c) {
  const colons = (c.match(/:/g) || []).length;
  return colons >= 2 && (c.includes('::') || colons >= 7) && /[0-9a-f]/i.test(c);
}
const shapeOf = (core) => (/^[+-]?\d+(?:\.\d+)?$/.test(core) ? 'number' : /[0-9a-f]{12}/i.test(core) ? 'mac' : /^\d{1,3}(?:\.\d{1,3}){3}$/.test(core) ? 'address' : 'word');

/** One line the reader did not understand: every word kept only if it is on the fixed list, the rest replaced by its shape. */
function scrubWords(line) {
  let s = line.slice(0, LOG_LIMITS.lineChars).replace(CONTROL, ' ').replace(/^<\d{1,3}>/, '');
  s = s.replace(/^\s*[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}/, M('time'))
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, M('time'))
    .replace(MAC_SEP, M('mac')).replace(MAC_DOT, M('mac')).replace(MAC_BARE, M('mac'))
    .replace(V6_CANDIDATE, (c) => (isV6(c) ? M('address') : c))
    .replace(V4, M('address'))
    .replace(/(?<![\d:])\d{1,2}:\d{2}:\d{2}(?![\d:])/g, M('time'))
    .replace(/\s+/g, ' ').trim();
  return s.replace(TOKEN, (tok, mark) => {
    if (mark) return `<${mark}>`;
    const [, lead, core, tail] = EDGES.exec(tok);
    if (!core || WORDS.has(core.toLowerCase())) return tok;
    return `${lead}<${shapeOf(core)}>${tail}`;
  });
}

/**
 * The text of a saved log with nothing private left. A line the reader understood is written as its kind and made-up
 * stand-ins for its hardware address and address; any other line keeps only the words on the fixed list. Timestamps become <time>.
 * @param {string} text
 * @param {{names?: Map}} [parsed]  the result of parseLog on the same text
 */
export function scrubLog(text, parsed = {}) {
  const st = standIns(); const names = parsed && parsed.names instanceof Map ? parsed.names : undefined;
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim()).slice(-LOG_LIMITS.lines);
  return lines.map((line) => {
    let e = null; try { e = parseLine(line, { names }); } catch { e = null; }
    if (!e || !KINDS.has(e.kind)) return scrubWords(line);
    const parts = [e.kind];
    if (e.mac) { const m = normMac(e.mac); parts.push((m && st.mac(m)) || '<mac>'); }
    if (e.ip) parts.push(st.ip(e.ip) || '<address>');
    return parts.join(' ');
  }).join('\n');
}

// ---- the self-check ----

const inDocRange = (parts) => parts.every((n) => n <= 255) && DOC_V4.some(([a, b, c]) => parts[0] === a && parts[1] === b && parts[2] === c);

function addressLeak(out) {
  // Hardware addresses are looked at by macLeak, so they are taken out first: their groups can look like parts of an address.
  const text = out.replace(MAC_SEP, ' ').replace(MAC_DOT, ' ').replace(MAC_BARE, ' ')
    .replace(/"firmver":"3\.0\.0\.\d{1,2}"/g, '"firmver":""'); // the one place a version number may look like an address
  for (const m of text.match(V4) || []) if (!inDocRange(m.split('.').map(Number))) return true;
  for (const m of text.match(V4_DASHED) || []) if (!inDocRange(m.split('-').map(Number))) return true;
  for (const c of text.match(V6_CANDIDATE) || []) if (isV6(c) && !/^2001:0*db8:/i.test(c)) return true;
  return false;
}
function macLeak(out) {
  for (const re of [MAC_SEP, MAC_DOT, MAC_BARE]) {
    for (const m of out.match(re) || []) if (!m.replace(/[^0-9a-f]/gi, '').toLowerCase().startsWith(MADE_UP_MAC)) return true;
    out = out.replace(re, ' ');
  }
  return false;
}
function hasWhole(hay, needle) {
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    const before = hay[i - 1]; const after = hay[i + needle.length];
    if (!(before && /[a-z0-9]/.test(before)) && !(after && /[a-z0-9]/.test(after))) return true;
  }
  return false;
}
const STAND_IN_WORDS = new Set(['device', 'vendor', 'value', 'network', 'key']);
const NAME_KEY = /^(?:name|nickname|hostname|vendor|label|title)$|ssid/i;
/** Every name-like value, and every key that is not a plain name, in a JSON text. null when the text is not an object or array. */
function privateOf(input) {
  let root; try { root = JSON.parse(input); } catch { return null; }
  if (root === null || typeof root !== 'object') return null;
  const names = new Set(); const keys = new Set(); let budget = 200000;
  const walk = (v, depth) => {
    if (budget-- <= 0 || depth > 12 || v === null || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      // A made-up hardware address used as a key is allowed to be in the output, as it is anywhere else.
      if (!Array.isArray(v) && k.length >= 3 && k.length <= 200 && safeKeyName(k) !== k && !k.replace(/[^0-9a-f]/gi, '').toLowerCase().startsWith(MADE_UP_MAC)) keys.add(k);
      // Names under 4 characters, and a name that is only one of the scrubber's own stand-in words, are not told apart from the
      // stand-ins in the output (device-1, value-2), so they are not looked for. Any longer name is.
      if (typeof x === 'string' && !Array.isArray(v) && NAME_KEY.test(k) && x.trim().length >= 4 && !STAND_IN_WORDS.has(x.trim().toLowerCase())) names.add(x.trim());
      walk(x, depth + 1);
    }
  };
  walk(root, 0);
  return { names, keys };
}
const wordsOf = (s) => {
  const out = new Set();
  for (const tok of s.replace(CONTROL, ' ').replace(/<(?:mac|address|number|word|time)>/g, ' ').match(/[^\s:,;=()[\]"'<>{}|]+/g) || []) {
    const core = EDGES.exec(tok)[2].toLowerCase();
    if (core.length >= 3 && /[a-z]/.test(core) && !WORDS.has(core)) out.add(core);
  }
  return out;
};

/**
 * Looks for what must never be saved. Gives the kinds found, in this order, from 'address', 'mac', 'name' and 'key'; empty means clean.
 * 'address' is any IPv4 or IPv6 address outside the documentation ranges, or one of the exact values in mustNotAppear.
 * 'mac' is 12 hex digits with colons, dashes, dots or nothing between, other than the made-up 02:00:00:00:00:nn.
 * 'name' is a name-like value of the input (or, for a text that is not JSON, any word not on the fixed list) found in the output.
 * 'key' is a key of the input that is not a plain name, found in the output.
 * @param {string} output  what would be saved
 * @param {string} input  what it was made from; required, so the check is never run blind
 * @param {string[]} [mustNotAppear]  exact values that count as an 'address' leak wherever they appear; empty ones are skipped
 */
export function leaks(output, input, mustNotAppear = []) {
  if (typeof input !== 'string' || !input) throw new Error('The self-check needs the original text (input) to compare with.');
  const out = String(output); const low = out.toLowerCase(); const found = new Set();
  if (addressLeak(out) || mustNotAppear.some((v) => typeof v === 'string' && v !== '' && low.includes(v.toLowerCase()))) found.add('address');
  if (macLeak(out)) found.add('mac');
  const p = privateOf(input);
  if (p) {
    for (const n of p.names) {
      const forms = [n, JSON.stringify(n).slice(1, -1)].map((x) => x.toLowerCase());
      if (forms.some((f) => hasWhole(low, f))) { found.add('name'); break; }
    }
    const flat = low.replace(/[^0-9a-z]/g, '');
    for (const k of p.keys) {
      const forms = [k, JSON.stringify(k).slice(1, -1)].map((x) => x.toLowerCase());
      const bare = k.toLowerCase().replace(/[^0-9a-z]/g, '');
      if (forms.some((f) => low.includes(f)) || (/^[0-9a-f]{12}$/.test(bare) && flat.includes(bare))) { found.add('key'); break; }
    }
  } else {
    const seen = wordsOf(out);
    for (const w of wordsOf(input)) if (seen.has(w)) { found.add('name'); break; }
  }
  return ['address', 'mac', 'name', 'key'].filter((k) => found.has(k));
}
