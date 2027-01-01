// Turns Wi-Fi router system-log lines into plain-language events.
// Works on a log saved by hand from the router's System Log page, on lines read over SSH,
// and on lines forwarded live by the router (remote log server).
import { normMac, signalWord, portLabel, isPrivateIp, looksLikeIp, cleanText } from '../util.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MAC = '([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})';
const IP = '((?:\\d{1,3}\\.){3}\\d{1,3})';
const IFACE = '([\\w.]{1,16})'; // wl0, eth10, and guest or multi-link networks such as wl0.1

/** Programs whose lines this reader knows; one of theirs that gives no event is ordinary chatter, not a gap. */
const KNOWN_TAGS = /^(wlceventd|hostapd|roamast|dnsmasq-dhcp|dropbear|kernel|rc_service|acsd|miniupnpd|WAN Connection|WAN\(\d\).*|HTTP login|login)$/i;

/** Limits for one import or one live line, so a huge or crafted log cannot tie the monitor up. */
export const LOG_LIMITS = { lineChars: 2000, lines: 20000, events: 2000 };

/** Syslog lines carry no year: pick the most recent year that does not land in the future. */
export function parseTimestamp(mon, day, time, now = new Date()) {
  const m = MONTHS[mon.toLowerCase()];
  if (m == null) return null;
  const [hh, mm, ss] = time.split(':').map(Number);
  let d = new Date(now.getFullYear(), m, Number(day), hh, mm, ss);
  if (d.getTime() - now.getTime() > 36 * 3600 * 1000) d = new Date(now.getFullYear() - 1, m, Number(day), hh, mm, ss);
  return d;
}

export function splitLine(line, now) {
  // Optional "<pri>" prefix when the line arrives over the network.
  // The spaces and the tag cannot match the same characters: the tag starts at a character that is not a space (or the gap is spaces only),
  // so a long run of spaces is tried one way, not once for each place the tag could begin.
  const m = /^(?:<\d+>)?([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}:\d{2}:\d{2})(?:\s+([^:\[\s][^:\[]*?)|\s\s+)(?:\[(\d+)\])?:\s?(.*)$/.exec(line.trim());
  if (!m) return null;
  const [, mon, day, time, rawTag = '', pid, msg] = m;
  // Some firmwares put the router's name before the tag ("GT-BE98 kernel"); stock logs do not.
  let tag = rawTag.trim();
  let host = null;
  const two = /^(\S+)\s+(\S+)$/.exec(tag);
  if (two && !/^(Connection|login)$/i.test(two[2])) { host = two[1]; tag = two[2]; }
  return { ts: parseTimestamp(mon, day, time, now), host, tag, pid: pid ? Number(pid) : null, msg };
}

// Three searches that used one pattern each with ".*" in the middle, which takes time that grows with the square of the line when a word repeats.
// Each now finds the first word and looks for the second one after it, so the time grows with the length. The answers are the same:
// "." never crossed a line end, so each stretch between line ends is searched on its own.
const LINE_ENDS = /[\n\r\u2028\u2029]/;
/** The same as /cable.*unplugged/i.test(text). */
function cableUnplugged(text) {
  for (const part of text.split(LINE_ENDS)) {
    const c = /cable/i.exec(part);
    if (c && /unplugged/i.test(part.slice(c.index + 5))) return true;
  }
  return false;
}
/** The same as /(?:redirect|add).*?port (\d+)/i.exec(text): the first "redirect" or "add", then the first "port <number>" after it. */
function upnpPort(text) {
  for (const part of text.split(LINE_ENDS)) {
    const k = /redirect|add/i.exec(part);
    if (!k) continue;
    const m = /port (\d+)/i.exec(part.slice(k.index + k[0].length));
    if (m) return m;
  }
  return null;
}

/** The same as /(Bad password attempt|Login attempt for nonexistent user|Max auth tries reached).*?from <address>/.exec(text): [whole, words, address]. */
const FROM_IP = new RegExp(`from ${IP}`);
function sshFailure(text) {
  for (const part of text.split(LINE_ENDS)) {
    const k = /Bad password attempt|Login attempt for nonexistent user|Max auth tries reached/.exec(part);
    if (!k) continue;
    const m = FROM_IP.exec(part.slice(k.index + k[0].length));
    if (m) return [null, k[0], m[1]];
  }
  return null;
}

function reasonWords(reason) {
  const r = reason.toLowerCase();
  if (r.includes('inactivity')) return 'went quiet and was dropped';
  if (r.includes('leaving') || r.includes('has left')) return 'left on its own';
  if (r.includes('previous authentication no longer valid')) return 'was signed out by the router';
  if (r.includes('4-way handshake')) return 'failed the Wi-Fi password handshake';
  if (r.includes('unspecified')) return 'disconnected';
  return 'disconnected (' + reason.replace(/\s*\(\d+\)\s*$/, '').toLowerCase() + ')';
}

/**
 * @param {string} line one raw log line
 * @param {object} ctx  { now, names: Map<mac,name>, bands: {iface: '5 GHz'} }
 * @returns {object|null} event: { ts, source:'router', kind, severity, title, detail, mac?, ip?, raw }
 */
export function parseLine(line, ctx = {}) {
  if (typeof line !== 'string' || line.length > LOG_LIMITS.lineChars) return null; // checked before any pattern runs
  const p = splitLine(line, ctx.now);
  if (!p) return null;
  const names = ctx.names || new Map();
  const bands = ctx.bands || {};
  let named = null; // the name put into this event's words, when one was found; kept on the event as `as`
  const who = (mac) => { const n = names.get(normMac(mac)); if (n) { named = n; return n; } return `a device (${normMac(mac)})`; };
  // A guest or multi-link network (wl0.1) rides on its parent radio (wl0).
  const own = (k) => (Object.hasOwn(bands, k) ? bands[k] : undefined); // an interface called "constructor" is a name, not a lookup into Object
  const band = (iface) => { const b = own(iface) || own(String(iface).split('.')[0]); return b ? `${b} Wi-Fi` : `Wi-Fi (${iface})`; };
  const joinBand = (iface) => own(iface) || own(String(iface).split('.')[0]) || undefined; // the bare band name, kept on a join so the monitor can count it
  const ev = (kind, severity, title, extra = {}) => ({ ts: p.ts, source: 'router', kind, severity, title, detail: null, raw: cleanText(line, 400), ...(named ? { as: named } : {}), ...extra });
  const { tag, msg } = p;
  let m;

  // --- Wi-Fi joins and leaves ---
  if (/^wlceventd$/i.test(tag)) {
    if ((m = new RegExp(`:\\s*${IFACE}: (Assoc|ReAssoc) ${MAC}, status: (\\w+)`).exec(msg))) {
      const rssi = Number((/rssi:(-?\d{1,3})/.exec(msg) || [])[1]) || null; // rssi:0 means the router did not measure it
      const sig = rssi ? signalWord(rssi) : null;
      const ok = /success/i.test(m[4]);
      return ev(ok ? 'wifi-join' : 'wifi-fail', ok ? 'info' : 'notice',
        ok ? `${who(m[3])} joined ${band(m[1])}${sig ? `, ${sig} signal` : ''}` : `${who(m[3])} tried to join ${band(m[1])} and was refused`,
        { mac: normMac(m[3]), iface: m[1], rssi, ...(ok && joinBand(m[1]) ? { band: joinBand(m[1]) } : {}) });
    }
    // Two shapes are seen on this firmware line: with "status: 0, reason: ..., rssi:0" and with only "reason: ...".
    if ((m = new RegExp(`:\\s*${IFACE}: (Disassoc|Deauth_ind|Deauth) ${MAC},(?: status: \\d+,)? reason: ([^,]{1,120})`).exec(msg))) {
      const rssi = Number((/rssi:(-?\d{1,3})/.exec(msg) || [])[1]) || null;
      return ev('wifi-leave', 'info', `${who(m[3])} ${reasonWords(m[4])} (${band(m[1])})`,
        { mac: normMac(m[3]), iface: m[1], rssi, detail: m[4].trim() });
    }
    if (new RegExp(`: Auth ${MAC}`).test(msg)) return null; // the Assoc line that follows tells the story
  }
  if (/^hostapd$/i.test(tag)) {
    if ((m = new RegExp(`${IFACE}: STA ${MAC} IEEE 802\\.11: (associated|disassociated)`).exec(msg))) {
      return m[3] === 'associated'
        ? ev('wifi-join', 'info', `${who(m[2])} joined ${band(m[1])}`, { mac: normMac(m[2]), iface: m[1], ...(joinBand(m[1]) ? { band: joinBand(m[1]) } : {}) })
        : ev('wifi-leave', 'info', `${who(m[2])} left ${band(m[1])}`, { mac: normMac(m[2]), iface: m[1] });
    }
    if (new RegExp(`STA ${MAC}`).test(msg)) return null; // handshake chatter
  }
  if (/^roamast$/i.test(tag) && (m = new RegExp(MAC).exec(msg)) && /weak signal|disconnect|deauth/i.test(msg)) {
    const nudge = ev('wifi-steer', 'info', `The router nudged ${who(m[1])} off a weak Wi-Fi link so it can pick a better one`, { mac: normMac(m[1]) });
    delete nudge.as; // the name is not at the start of these words, so it is not kept for replacing
    return nudge;
  }

  // --- Addresses handed out ---
  if (/^dnsmasq-dhcp$/i.test(tag)) {
    if ((m = new RegExp(`DHCPACK\\((\\w+)\\) ${IP} ${MAC}(?: (\\S+))?`).exec(msg))) {
      const mac = normMac(m[3]);
      const host = m[4] && m[4] !== '*' ? cleanText(m[4], 64) : null; // the device chose this name itself
      return ev('dhcp', 'info', `${host || who(mac)} was given the address ${m[2]}`, { mac, ip: m[2], hostname: host, ...(host ? { as: host } : {}) });
    }
    return null; // DISCOVER / OFFER / REQUEST are steps of the same exchange
  }

  // --- Logins to the router itself ---
  if (/abnormal logins/i.test(msg) || (/login/i.test(msg) && /fail|invalid|wrong|incorrect/i.test(msg))) {
    const ip = (new RegExp(IP).exec(msg) || [])[1] || null;
    const count = (/at (\d+) times/i.exec(msg) || [])[1];
    const outside = ip && !isPrivateIp(ip);
    const what = `sign-in${count && count !== '1' ? 's' : ''} to the router's admin page from ${outside ? 'an outside address' : 'inside the house'}${ip ? ` (${ip})` : ''}`;
    // idTitle: the title held the number of tries until 2026-12-26, and the id is made from it, so a log saved again after that adds nothing.
    return ev('login-fail', outside ? 'alert' : 'warn', `Failed ${what}`,
      { idTitle: `${count ? count + ' failed' : 'Failed'} ${what}`, ip, count: count ? Number(count) : 1, outside: !!outside });
  }
  if (/^dropbear$/i.test(tag)) {
    if ((m = sshFailure(msg))) {
      const outside = !isPrivateIp(m[2]);
      return ev('login-fail', outside ? 'alert' : 'warn', `Failed SSH sign-in to the router from ${outside ? 'an outside address' : 'inside the house'} (${m[2]})`, { ip: m[2], outside });
    }
    if ((m = new RegExp(`(Password|Pubkey) auth succeeded for '([^']+)' from ${IP}`).exec(msg))) {
      return ev('login-ok', isPrivateIp(m[3]) ? 'notice' : 'alert', `Someone signed in to the router over SSH from ${isPrivateIp(m[3]) ? '' : 'an outside address, '}${m[3]}`, { ip: m[3], outside: !isPrivateIp(m[3]) });
    }
    // Every SSH connection starts with this line. From inside the house it is routine; from outside it means the router's SSH port is reachable from the internet.
    if ((m = new RegExp(`Child connection from ${IP}`).exec(msg)) && !isPrivateIp(m[1])) {
      return ev('ssh-knock', 'warn', `An outside address reached the router's SSH port (${m[1]})`, { ip: m[1], outside: true });
    }
    return null;
  }
  if (/login/i.test(msg) && /success/i.test(msg)) {
    const ip = (new RegExp(IP).exec(msg) || [])[1] || null;
    return ev('login-ok', ip && !isPrivateIp(ip) ? 'warn' : 'notice', `Someone signed in to the router's admin page${ip ? ` from ${ip}` : ''}`, { ip });
  }

  // --- Internet link ---
  if (/^WAN Connection$/i.test(tag) || /^WAN\(\d\)/i.test(tag) || /WAN\(\d\) link/i.test(msg)) {
    if (/restored|link up/i.test(msg)) return ev('wan-up', 'notice', 'The internet link to the router came back');
    if (/link down|disconnected|did not function|not function properly/i.test(msg) || cableUnplugged(msg)) {
      return ev('wan-down', 'alert', 'The router lost its internet link', { detail: msg });
    }
  }
  if (/^kernel$/i.test(tag)) {
    // Cable events: "eth1 (Ext switch port: 2) (Logical Port: 10) (phyId: a) Link Up at 1000 mbps full duplex".
    const sw = msg.indexOf(' (Ext switch port: ');
    if (sw > 0) {
      const iface = (/([\w.]{1,16})$/.exec(msg.slice(Math.max(0, sw - 16), sw)) || [])[1] || null;
      const rest = msg.slice(sw, sw + 300);
      const port = Number((/^ \(Ext switch port: (\d{1,3})\)/.exec(rest) || [])[1]);
      if (iface && Number.isFinite(port)) {
        if ((m = /Link Up at (\d{1,6}) mbps (\w{1,10}) duplex/i.exec(rest))) {
          const speed = Number(m[1]) >= 1000 ? `${Number(m[1]) / 1000} Gbps` : `${m[1]} Mbps`;
          return ev('port-up', 'notice', `A cable on the router connected at ${speed}`, { iface, port, linkMbps: Number(m[1]) });
        }
        if (/Link DOWN/i.test(rest)) return ev('port-down', 'notice', 'A cable on the router went quiet (unplugged, or the device at the other end turned off)', { iface, port });
      }
      return null;
    }
    // A Wi-Fi 7 device that could not finish joining across bands. The line names no device.
    if (msg.includes('MLO ERROR')) {
      return ev('wifi-fail', 'notice', 'A Wi-Fi 7 device failed to join across bands (multi-link)', { detail: cleanText(msg.replace(/=+/g, ' '), 160) });
    }
    // Firewall lines, only when the router's "logged packets" setting is on: "DROP IN=eth0 OUT= ... SRC=a DST=b ... PROTO=TCP SPT=1 DPT=23".
    if ((m = /(DROP|ACCEPT) ?IN=(\S{0,32}) OUT=(\S{0,32})/.exec(msg))) {
      const field = (k) => { const i = msg.indexOf(` ${k}=`); if (i < 0) return null; const v = msg.slice(i + k.length + 2, i + k.length + 2 + 48); const sp = v.indexOf(' '); return sp < 0 ? v : v.slice(0, sp); };
      const src = field('SRC'); const dst = field('DST'); const proto = field('PROTO');
      if (!src || !looksLikeIp(src) || !dst || !looksLikeIp(dst) || !/^\w{1,12}$/.test(proto || '')) return null;
      const inbound = m[2] && !m[3];
      const dptText = field('DPT'); const dpt = dptText && /^\d{1,5}$/.test(dptText) ? Number(dptText) : null;
      return ev(m[1] === 'DROP' ? 'fw-drop' : 'fw-accept', 'info',
        m[1] === 'DROP'
          ? `Blocked ${inbound ? 'an outside knock' : 'a connection'} from ${src}${dpt ? ` aimed at ${portLabel(dpt)}` : ''}`
          : `Allowed a connection from ${src}${dpt ? ` to ${portLabel(dpt)}` : ''}`,
        { ip: src, dst, proto, dport: dpt });
    }
    return null; // other kernel chatter is not shown
  }

  // --- Router housekeeping worth knowing ---
  if (/^rc_service$/i.test(tag) && (m = /notify_rc (\w+)/.exec(msg))) {
    const what = m[1].replace(/^(restart|start|stop)_/, (x) => x.replace('_', ' ') + ' ').replace(/_/g, ' ');
    if (/reboot/i.test(m[1])) return ev('router-reboot', 'warn', 'The router was told to restart');
    if (/restart_(wireless|net|wan|firewall|httpd)/.test(m[1])) return ev('router-service', 'notice', `The router restarted part of itself (${what.trim()})`);
    return null;
  }
  if (/^acsd$/i.test(tag) && (m = /([\w.]{1,16}): selected channel spec: \S{1,24} \(([^)]{1,24})\)/.exec(msg))) {
    return ev('wifi-channel', 'info', `${band(m[1])} moved to channel ${m[2]}`, { iface: m[1] });
  }
  if (/firmware|FAUPGRADE|new fw/i.test(msg) && /upgrade|available|check/i.test(msg) && /avail|new/i.test(msg)) {
    return ev('firmware', 'notice', 'The router says a firmware update is available');
  }
  if (/^miniupnpd$/i.test(tag) && (m = upnpPort(msg))) {
    return ev('upnp', 'notice', `A device asked the router to open ${portLabel(Number(m[1]))} to the internet (UPnP)`, { dport: Number(m[1]) });
  }
  return null;
}

/**
 * Parses a whole saved log. Returns the events plus how many lines were understood.
 * Over-long lines are skipped, only the newest lines and events are kept, and the counts say what was left out.
 */
export function parseLog(text, ctx = {}) {
  const names = new Map(ctx.names || []);
  let lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  const total = lines.length;
  const cutLines = Math.max(0, total - LOG_LIMITS.lines);
  if (cutLines) lines = lines.slice(-LOG_LIMITS.lines); // a log is oldest first, so this keeps the newest
  const fit = lines.filter((l) => l.length <= LOG_LIMITS.lineChars);
  const skipped = lines.length - fit.length;
  // First pass: learn names from DHCP lines so earlier Wi-Fi lines can use them too.
  const dhcp = new RegExp(`DHCPACK\\(\\w{1,16}\\) ${IP} ${MAC} (\\S{1,80})`);
  for (const l of fit) {
    if (!l.includes('DHCPACK(')) continue;
    const m = dhcp.exec(l); const name = m && m[3] !== '*' ? cleanText(m[3], 64) : null;
    if (name && !names.has(normMac(m[2]))) names.set(normMac(m[2]), name);
  }
  const events = [];
  let dated = 0;
  // The report counts every line looked at once: read (gave an event), noise (known chatter, or not a log line at all)
  // or unmatched (a log line from a program this reader does not know, or a line too long to read).
  const report = { lines: lines.length, read: 0, noise: 0, unmatched: 0, future: 0, byKind: {} };
  // A saved log can say it was written later than the caller's limit (ctx.notAfter, in ms). Those lines are counted and left out before anything else is done with them.
  const unmatchedLines = [];
  // A line that cleans down to nothing (only invisible characters) is counted but not kept: there is nothing to show or save.
  const unmatched = (l) => { report.unmatched++; const shown = cleanText(l, 300); if (shown && unmatchedLines.length < 200) unmatchedLines.push(shown); };
  for (const l of lines) {
    if (l.length > LOG_LIMITS.lineChars) { unmatched(l); continue; }
    const sp = splitLine(l, ctx.now);
    if (sp) dated++;
    const e = parseLine(l, { ...ctx, names });
    if (e && ctx.notAfter != null && e.ts instanceof Date && e.ts.getTime() > ctx.notAfter) { report.read++; report.future++; continue; } // understood, then left out: it stays in "read" like a repeat
    if (e) { events.push(e); report.read++; report.byKind[e.kind] = (report.byKind[e.kind] || 0) + 1; }
    else if (!sp || KNOWN_TAGS.test(sp.tag)) report.noise++;
    else unmatched(l);
  }
  // Lines in one second share a time; each gets its own millisecond in line order, so the later line is the newer event.
  // It comes from the data alone, so the same log read twice gives the same ids.
  // idTs keeps the id what it always was: the whole-second time, and "#k" for the k-th repeat of the same event in that second.
  const inSecond = new Map(); const repeats = new Map();
  for (const e of events) {
    const ms = e.ts instanceof Date ? e.ts.getTime() : null;
    if (ms === null) continue;
    const n = inSecond.get(ms) || 0; inSecond.set(ms, n + 1);
    const same = `${ms}|${e.kind}|${e.idTitle || e.title}|${e.mac || ''}`; const k = repeats.get(same) || 0; repeats.set(same, k + 1);
    e.idTs = k ? `${ms}#${k}` : ms;
    if (n) e.ts = new Date(ms + n);
  }
  // netmon import-log writes unmatchedLines to log-unmatched.txt in the data folder, through scrubLog. Not here: they stay in memory.
  // One real join or leave makes the router write several lines: they are one event, so the repeats go before the bursts are counted.
  // The ids above came from the whole list, so a kept line has the id it has always had.
  const single = dropRepeats(events);
  report.repeats = events.length - single.length; // lines that were read and understood, then left out as repeats of a line kept; they stay in "read"
  const folded = collapse(single);
  const cutEvents = Math.max(0, folded.length - LOG_LIMITS.events);
  return { events: cutEvents ? folded.slice(-LOG_LIMITS.events) : folded, report, unmatchedLines, lines: total, recognised: dated, skipped, cutLines, cutEvents, future: report.future, names };
}

/** How close, in time, two lines of one device and radio must be to be the same join or leave. The router writes the several lines of one moment inside the same second or the next; a real second leave or join takes longer. */
export const REPEAT_MS = 5000;
/** Most device-and-radio entries a live log keeps between batches. */
export const CARRY_MAX = 500;

/**
 * Leaves out the repeats of one Wi-Fi join or leave. The router writes more than one line for the same moment (an Assoc and a ReAssoc line;
 * a Disassoc, a Deauth and a Deauth_ind line; the Wi-Fi program's own line besides). The events must be in the order the lines were written.
 * For one device and one radio (a guest network counts as its parent), a join or leave line is a repeat when the last join or leave line
 * seen for them is the same kind and no more than 5 seconds before it. A join or leave of the other kind in between always starts a new moment.
 * The fuller line wins: a thin line (no reason, no signal) followed by a full repeat is dropped and the full one is kept exactly as it was read.
 * Two full lines, or two thin ones: the first stands. No kept line is changed. Every other event passes through untouched.
 * @param {object[]} events events from parseLine, oldest first
 * @param {Map} [carry] what is remembered from earlier batches (the live log); updated here, kept to the window and to CARRY_MAX entries
 */
export function dropRepeats(events, carry = new Map()) {
  const out = []; const run = {}; // run marks entries made in this call, whose slot in out can still be changed
  let newest = -Infinity;
  for (const e of events) {
    const mac = e && e.mac; const ts = e && e.ts instanceof Date ? e.ts.getTime() : e && Number.isFinite(e.ts) ? e.ts : null;
    if (!e || (e.kind !== 'wifi-join' && e.kind !== 'wifi-leave') || !mac || typeof e.iface !== 'string' || !e.iface || ts === null) { out.push(e); continue; }
    const key = `${mac}|${e.iface.split('.')[0]}`;
    const full = e.kind === 'wifi-leave' ? Boolean(e.detail) : e.rssi != null;
    const last = carry.get(key);
    if (ts > newest) newest = ts;
    if (last && last.kind === e.kind && Math.abs(ts - last.ts) <= REPEAT_MS) {
      if (full && !last.full && last.run === run) { out[last.slot] = e; last.full = true; } // the fuller line takes the place of the thin one
      last.ts = ts; carry.delete(key); carry.set(key, last); // the newest line sets the window, and the entry moves to the recent end
      continue;
    }
    carry.delete(key); carry.set(key, { kind: e.kind, ts, full, run, slot: out.length });
    out.push(e);
  }
  for (const [key, v] of carry) if (v.ts < newest - REPEAT_MS) carry.delete(key); // only what is still inside the window stays
  while (carry.size > CARRY_MAX) carry.delete(carry.keys().next().value); // the oldest entry goes first
  return out;
}

/** Link and cable events that undo each other: the opposite one coming between ends a burst. */
const OPPOSITE = { 'wan-down': 'wan-up', 'wan-up': 'wan-down', 'port-down': 'port-up', 'port-up': 'port-down' };

/**
 * Folds bursts of the same thing (same kind + device/address inside 10 minutes) into one line with a count.
 * For the link and the cables, the opposite event ends the burst, so "down, back, down" stays three lines.
 */
export function collapse(events, windowMs = 10 * 60 * 1000) {
  const out = [];
  const open = new Map();
  const linkKey = new Map(); // the open burst of each link or cable kind, by kind and cable
  for (const e of events) {
    const key = `${e.kind}|${e.mac || ''}|${e.ip || ''}|${e.idTitle || e.title}`; // idTitle: lines that tell different numbers of tries stay apart, as they were saved
    const cable = `${e.iface || ''}|${e.port ?? ''}`;
    if (OPPOSITE[e.kind]) { open.delete(linkKey.get(`${OPPOSITE[e.kind]}|${cable}`)); linkKey.set(`${e.kind}|${cable}`, key); }
    const prev = open.get(key);
    if (prev && e.ts && prev.lastTs && e.ts - prev.lastTs <= windowMs) {
      prev.count = (prev.count || 1) + (e.count || 1);
      prev.lastTs = e.ts;
      continue;
    }
    const copy = { ...e, count: e.count || 1, lastTs: e.ts };
    open.set(key, copy);
    out.push(copy);
  }
  return out;
}
