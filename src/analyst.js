// The built-in analyst: turns a snapshot into plain sentences and answers common questions.
// It needs no account and no internet. No Node-only imports here: the web page reuses this file.
import { fmtBits, fmtBytes, houseNames, startName } from './util.js';

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const total = (d) => (d.down || 0) + (d.up || 0);
const online = (snap) => snap.devices.filter((d) => d.online);
const floorName = (snap, f) => (snap.floors && snap.floors[f]) || (f === 'up' ? 'on the router' : 'on the gateway');

function ago(ts, now) {
  const m = Math.max(0, Math.round((now - ts) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${plural(m, 'minute')} ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${plural(h, 'hour')} ago` : `${plural(Math.round(h / 24), 'day')} ago`;
}

const clockOf = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); // the same 12-hour look as the page's clock

/** True while the router is not being read and the app holds a last full look at it, so the devices on the router can only be told as of then. */
function routerRemembered(snap) { const r = snap.router; return Boolean(r && r.listing === false && Number.isFinite(r.lastLook)); }

function guessActivity(d) {
  const down = d.down || 0; const up = d.up || 0;
  if (up > 250e3 && up > down * 2) return 'sending a lot out';
  if (down > 150e3 && up > 150e3 && up > down * 0.4) return 'on a call or playing';
  if (down > 250e3) return d.kind === 'console' ? 'downloading' : d.kind === 'tv' ? 'streaming' : 'streaming or downloading';
  if (down > 25e3) return 'browsing';
  return 'mostly idle';
}

/**
 * Traffic on the cable to the router that no measured device on the router explains.
 * The gateway sees the total; the router only counts Wi-Fi devices one by one, and only once its counters are being read.
 */
export function routerGap(snap) {
  const router = (snap.links || []).find((l) => l.id === 'router'); if (!router) return null;
  const ups = online(snap).filter((d) => d.via === 'router');
  const others = ups.filter((d) => d.id !== 'd-pc'); // this computer measures itself, so its speed says nothing of what the router counts for each device
  const blind = others.filter((d) => d.hasRate === false);
  const seen = ups.filter((d) => d.hasRate !== false).reduce((a, d) => [a[0] + (d.down || 0), a[1] + (d.up || 0)], [0, 0]);
  const left = [(router.down || 0) - seen[0], (router.up || 0) - seen[1]];
  // With one router the count is the internet alone. When this computer is not being read, or the measured devices move over 1 Mbps more than that count either way
  // (some of it stays in the house), what is left for the others cannot be told: none is given, and `unknown` says why.
  const unknown = oneBox(snap) && (left.some((v) => v < -INSIDE_SAID) || (snap.links.find((l) => l.id === 'pc') || {}).known === false);
  if (unknown) left.fill(0);
  return { down: Math.max(0, Math.round(left[0])), up: Math.max(0, Math.round(left[1])),
    ...(unknown ? { unknown } : {}), devices: blind.map((d) => d.id), names: blind.map((d) => d.name), all: others.length > 0 && blind.length === others.length,
    unread: Boolean(snap.router && snap.router.listing === false) }; // the router is not being read at all, so what is left over is not known to be cabled devices
}
const INSIDE_SAID = 125000; // 1 Mbps in bytes a second: smaller amounts of traffic inside the house are not worth a sentence
/** The snapshot's word on whether the internet figure is the gateway's own count, and the traffic inside the house. */
const internetOf = (snap) => { const i = snap && snap.internet; return i && i.measured === true ? i : null; };
/** The page's own name for one end of traffic inside the house. */
const endName = (snap, id) => (id === 'pc' ? houseNames(snap.names).pc : id === 'router' ? 'devices ' + floorName(snap, 'up') : id === 'gwwifi' ? "the gateway's Wi-Fi" : null);
/** "50 Mbps is moving inside the house, from the PC to devices on the router. That is not internet traffic." Null when there is little or none. */
export function insideLine(snap) {
  const i = internetOf(snap); const n = i && i.inside;
  if (!n || n.known !== true || !(n.rate >= INSIDE_SAID)) return null; // only when it is stated: a figure that is too small to tell apart is not spoken of
  const a = endName(snap, n.from); const b = endName(snap, n.to);
  return a && b ? fmtBits(n.rate) + ' is moving inside the house, from ' + a + ' to ' + b + '. That is not internet traffic.' : fmtBits(n.rate) + ' is moving between devices in the house. That is not internet traffic.';
}
/** A house whose one box is not a gateway: nothing in it goes through a gateway's ports. */
const oneBox = (snap) => Boolean(snap.parts) && snap.parts.gateway === 'none';
/** Nothing gives a figure for the whole house: no gateway is read, and no router says what passes through it. */
const onlyPc = (snap) => Boolean(snap.parts) && snap.parts.gateway !== 'on' && (snap.links || []).some((l) => l.id === 'router' && l.known === false);
/** What is said about the internet figure itself: measured, or the sum of the gateway's ports. */
function netLine(snap, net) {
  if (net.known === false && net.quiet !== true && snap.parts && snap.parts.gateway !== 'on') return snap.parts.pc === 'on' ? 'Only this computer is measured here. What the rest of the house is doing is not known yet.' : '';
  if (net.known === false) return net.quiet === true ? `There is no reading right now of what is coming in and going out${oneBox(snap) ? '' : ' through the gateway'}.` : 'What is coming in and going out through the gateway is not measured yet.';
  const i = internetOf(snap);
  if (onlyPc(snap)) return fmtBits(net.down) + ' coming in and ' + fmtBits(net.up) + ' going out on this computer.';
  if (i) return fmtBits(net.down) + ' coming in from the internet and ' + (i.upApprox ? 'up to ' : '') + fmtBits(net.up) + ' going out.'; // up to: it may hold a little traffic between devices in the house
  return fmtBits(net.down) + " coming in and " + fmtBits(net.up) + " going out through the gateway's ports. Some of that can be traffic between devices in the house.";
}
/** The inside traffic that is going to the router's side, in bytes a second, or 0. Only when it is measured, big enough and its two ends are known. */
const insideToRouter = (snap) => { const i = internetOf(snap); return i && i.inside && i.inside.known === true && i.inside.to === 'router' && i.inside.rate >= INSIDE_SAID ? i.inside.rate : 0; };
/** The sentences about the cable to the router. Traffic that came from inside the house is not called "coming in". */
function gapLines(snap, gap, verb = 'coming in', said = false) {
  const inUp = verb === 'coming in' ? insideToRouter(snap) : 0;
  const measured = internetOf(snap);
  const sum = !measured; // the figure is the sum of the gateway's ports, not the internet
  // The ports' own wording, never "of what is coming in": used when inside traffic is not stated (small or not yet confirmed), because then the ports' figure can hold
  // traffic that is not internet, and whenever the figure would be more than the coming-in figure beside it.
  const ports = (g) => measured && verb === 'coming in' && (Boolean(measured.inside && (measured.inside.small || measured.inside.pending)) || g.down > comingIn(snap));
  const up = floorName(snap, 'up');
  if (!inUp) return [gapLine(gap, verb, sum, ports(gap), up)];
  const from = endName(snap, snap.internet.inside.from);
  // When the brief has already said it (the line about traffic inside the house), it is not said again here.
  const out = said ? [] : [fmtBits(inUp) + ' is going to devices ' + up + (from ? ' from ' + from : '') + ', inside the house.'];
  const rest = Math.max(0, gap.down - inUp);
  if (rest > 250e3) out.push(gapLine({ ...gap, down: rest }, verb, false, ports({ down: rest }), up));
  return out;
}
/** The internet figure that is stated beside the sentences about the cable to the router. */
const comingIn = (snap) => { const l = (snap.links || []).find((x) => x.id === 'internet'); return l ? l.down : 0; };
function gapLine(gap, verb = 'coming in', sum = false, ports = false, up = 'on the router') {
  const amount = verb === 'coming in' ? gap.down : gap.up;
  if (ports && !gap.unread) return `${fmtBits(amount)} is going to devices ${up} through the gateway's ports.`;
  if (gap.unread && (sum || ports) && verb === 'coming in') return `${fmtBits(amount)} is going to devices ${up} through the gateway's ports. The router is not being read right now, so it is not known which devices are using it.`;
  if (gap.unread) return `${fmtBits(amount)} of what is ${verb} is ${verb === 'coming in' ? 'going to' : 'coming from'} devices ${up}. The router is not being read right now, so it is not known which devices are using it.`;
  if (gap.all) return `${fmtBits(amount)} of what is ${verb} is for devices ${up}. Speeds for each device there are not being read yet.`;
  return `${fmtBits(amount)} of what is ${verb} is for devices cabled into the router, which are not measured one by one${gap.names.length ? `: ${gap.names.slice(0, 3).join(', ')}` : ''}.`;
}

/** A device by name, or by how it is connected when it has given no name. */
function who(d, start = false) {
  if (d.name !== 'Unnamed device') return d.name;
  return `${start ? 'A' : 'a'} device with no name on ${d.conn === 'Wired' ? 'a cable' : `${d.conn} Wi-Fi`}`;
}

/** The few sentences at the top of the Now screen. */
export function makeBrief(snap) {
  const on = online(snap);
  const net = snap.links.find((l) => l.id === 'internet') || { down: 0, up: 0 };
  const open = (snap.alerts || []).filter((a) => !a.acked);
  const worst = open.find((a) => a.severity === 'alert') || open.find((a) => a.severity === 'warn');
  // The router's side is only known as of the last full look: devices remembered from it are not counted as online or offline.
  const remembered = routerRemembered(snap);
  const lastRead = remembered ? `Devices ${floorName(snap, 'up')} were last read ${whenOf(snap.router.lastLook, snap.ts)}.` : '';
  const here = remembered && !on.some((d) => d.floor === 'up') ? ` ${floorName(snap, 'down')}` : '';
  // With every reader off there is nothing to call normal.
  const idle = !on.length && Array.isArray(snap.sources) && snap.sources.length > 0 && snap.sources.every((s) => s.status === 'off');
  // Only this computer is giving readings: it can be called normal, the rest of the house cannot, and "1 device online" would read as a count of the house.
  const alone = on.length === 1 && on[0].id === 'd-pc' && Array.isArray(snap.sources) && snap.sources.some((s) => s.id === 'pc' && s.status === 'ok') && !snap.sources.some((s) => s.id !== 'pc' && s.status === 'ok');
  const headline = worst
    ? `One thing needs a look: ${worst.title.charAt(0).toLowerCase()}${worst.title.slice(1)}.`
    : idle ? 'Nothing is being read right now.'
      : alone ? 'This computer looks normal. Nothing else in the house is being read right now.' : `Everything looks normal. ${plural(on.length, 'device')} online${here}.`;
  const lines = [];
  if (remembered) lines.push(lastRead); // first of the lines under the headline, so the headline stays short
  const heardN = snap.router && snap.router.listing === false && Number.isFinite(snap.router.heardDevices) ? snap.router.heardDevices : 0;
  if (heardN > 0) lines.push(`The router's live log has heard ${plural(heardN, 'device')} ${floorName(snap, 'up')}. That is not checked, so ${heardN === 1 ? 'it is' : 'they are'} not counted as online or offline.`);
  if (idle) lines.push('Every reader is switched off or not set up yet.');
  const said = netLine(snap, net); if (said) lines.push(said);
  const inside = insideLine(snap); if (inside) lines.push(inside);
  const top = [...on].sort((a, b) => (b.down || 0) - (a.down || 0))[0];
  const gap = snap.routerGap || routerGap(snap);
  if (gap && gap.down > 250e3 && gap.down > ((top && top.down) || 0)) {
    lines.push(...gapLines(snap, gap, 'coming in', Boolean(inside)));
  } else if (!onlyPc(snap) && top && top.down > 100e3 && net.down > 0 && !(internetOf(snap) && top.down > net.down)) {
    const share = Math.round((top.down / net.down) * 100);
    // This computer's own figure holds what it moves inside the house, and the router's count of the internet does not tell the two apart.
    if (oneBox(snap) && top.id === 'd-pc') lines.push(`${who(top, true)} is the busiest right now (${guessActivity(top)}, ${fmtBits(top.down)}).`);
    else lines.push(`${share >= 50 ? 'Most' : 'The largest part'} of the incoming traffic is ${who(top)} ${floorName(snap, top.floor)} (${guessActivity(top)}, ${fmtBits(top.down)}).`);
  }
  const upTop = [...on].sort((a, b) => (b.up || 0) - (a.up || 0))[0];
  if (upTop && upTop.up > 500e3) {
    let why = '';
    if (upTop.kind === 'pc' && snap.programs && snap.programs.length) {
      why = ` Its busiest programs are ${snap.programs.slice(0, 2).map((p) => p.label || p.name).join(' and ')}.`;
    }
    const iv = internetOf(snap) && snap.internet.inside;
    const notStated = Boolean(iv) && iv.known !== true; // small or not yet confirmed: where it goes is not said
    // Only this computer (the probe's own device) can have this sentence, and only when the inside traffic enters at this computer's port.
    if (iv && iv.known === true && iv.from === 'pc' && iv.rate >= INSIDE_SAID && upTop.id === 'd-pc') {
      // Most of what the PC sends is going to another device in the house, so "out" would read as the internet.
      const to = endName(snap, iv.to);
      const where = (iv.rate >= 0.8 * upTop.up ? 'almost all of it' : fmtBits(iv.rate) + ' of it') + ' to ' + (to || 'other devices in the house') + ', inside the house';
      lines.push(`${who(upTop, true)} is sending ${fmtBits(upTop.up)}, ${where}.${why}`);
    } else lines.push(`${who(upTop, true)} is sending ${fmtBits(upTop.up)}${notStated ? '' : ' out'}.${why}`);
  }
  if (worst) {
    const others = open.length - 1;
    lines.push(others > 0 ? `${plural(others, 'other note')} below.` : 'Nothing else stands out.');
  } else if (open.length) {
    lines.push(`${plural(open.length, 'small note')} below, nothing urgent.`);
  }
  return { headline, lines, by: 'built-in' };
}

const HEARD_WORDS = { join: 'joining Wi-Fi', leave: 'leaving Wi-Fi', address: 'getting an address' };
/** "at 6:31 PM" for today, "yesterday at 6:31 PM" or "on Tue, Dec 8 at 6:31 PM" for another day. */
export function whenOf(ts, now) {
  const d = new Date(ts); const n = new Date(now); const y = new Date(now); y.setDate(n.getDate() - 1);
  if (d.toDateString() === n.toDateString()) return `at ${clockOf(ts)}`;
  if (d.toDateString() === y.toDateString()) return `yesterday at ${clockOf(ts)}`;
  return `on ${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${clockOf(ts)}`;
}
function deviceLine(snap, d) {
  if (d.heardOnly) return `${d.name} was heard in the router's live log${d.heard && Number.isFinite(d.heard.ts) ? ` ${whenOf(d.heard.ts, snap.ts)}${HEARD_WORDS[d.heard.kind] ? `, ${HEARD_WORDS[d.heard.kind]}` : ''}` : ''}. This is not checked: the router is not being read, so it may or may not be on it now.`;
  if (d.stale) return `${d.name} was on the router at the last full look, ${whenOf(d.lastLook, snap.ts)}. The router is not being read right now, so it may or may not be on it now.`;
  const bits = [`${d.name} is ${d.online ? 'online' : 'offline'} ${floorName(snap, d.floor)}`];
  if (d.online) {
    bits.push(`on ${d.conn === 'Wired' ? 'a cable' : d.conn + ' Wi-Fi'}${d.signal ? ` with a ${d.signal} signal` : ''}`);
    if (d.hasRate !== false) bits.push(`${guessActivity(d)} (${fmtBits(d.down)} in, ${fmtBits(d.up)} out)`);
  }
  let s = bits.join(', ') + '.';
  if (d.online && d.hasRate === false) s += d.id === 'd-pc' ? (d.quiet === true ? ' It has no reading right now.' : ' Its speed is not measured yet.') : ' Its speed is not measured, because the router keeps no count for devices cabled into it. Its traffic is still part of the total on the cable to the router.';
  if (d.todayDown != null) s += ` Today it has pulled ${fmtBytes(d.todayDown)} and sent ${fmtBytes(d.todayUp)}.`;
  if (d.talking && d.talking.length) s += ` Lately it has been talking to ${d.talking.slice(0, 3).map((t) => t.host).join(', ')}.`;
  return s;
}

const INTENTS = [
  { id: 'alerts', re: /\b(alert|wrong|unusual|weird|odd|problem|issue|safe|attack|hack|suspicious|worry|look at|anything)\b/ },
  { id: 'new', re: /\b(new|unknown|stranger|unrecogni[sz]ed|don'?t (know|recogni[sz]e))\b/ },
  { id: 'upload', re: /\b(upload\w*|sending|going out|outbound|outgoing)\b/ },
  { id: 'top', re: /\b(most|top|hog\w*|busiest|using|bandwidth|slow|lag\w*|buffer\w*|heavy)\b/ },
  { id: 'programs', re: /\b(program|app|apps|software|process\w*|pc|computer)\b/ },
  { id: 'router', re: /\b(router|wi-?fi|signal)\b/ },
  { id: 'internet', re: /\b(internet|gateway|modem|fiber|speed|down|connection|outage|offline)\b/ },
  { id: 'today', re: /\b(today|total|so far|how much data|usage)\b/ },
  { id: 'who', re: /\b(who|online|devices?|connected|what'?s on)\b/ },
  { id: 'events', re: /\b(happen\w*|recent\w*|lately|log|logs|event\w*|activity|last (hour|night))\b/ },
];

/** Answers a typed question from the current snapshot. Returns text plus the devices it mentions. */
export function answer(question, snap) {
  const q = String(question || '').toLowerCase();
  const now = snap.ts;
  const on = online(snap);
  const refs = [];
  const say = (text) => ({ text, refs, by: 'built-in' });

  // A device only the live log has heard is matched by its whole name only (3 letters or more), so a short forged name cannot take over a question.
  const nameHit = (d) => d.name && (d.heardOnly ? d.name.length >= 3 && new RegExp(`(^|[^a-z0-9])${d.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(q) : q.includes(d.name.toLowerCase()));
  const named = snap.devices.filter((d) => !d.heardOnly && nameHit(d))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (named && !(named.kind === 'pc' && /\b(program|app|apps|process)/.test(q))) {
    refs.push(named.id);
    return say(deviceLine(snap, named));
  }

  // A question that uses this house's own names (for its PC, router or gateway, or for its two sides) is read as if it used the plain word.
  const own = houseNames(snap.names);
  const ownWords = [[own.pc, 'pc'], [own.router, 'router'], [own.gateway, 'gateway'], [floorName(snap, 'up'), 'router'], [floorName(snap, 'down'), 'gateway']]
    .flatMap(([name, word]) => [String(name).toLowerCase(), String(name).toLowerCase().split(' ')[0]].filter((w) => w.length >= 3 && w !== 'the').map((w) => [w, word]));
  const plainQ = ownWords.reduce((t, [w, word]) => t.split(w).join(` ${word} `), q);
  const intent = (INTENTS.find((i) => i.re.test(plainQ)) || {}).id;
  switch (intent) {
    case 'alerts': {
      const open = (snap.alerts || []).filter((a) => !a.acked);
      if (!open.length) return say('Nothing looks off right now. No new devices, no failed sign-ins, and every link is running at its usual speed.');
      return say(`${plural(open.length, 'thing')} to look at:\n` + open.map((a) => `- ${a.title}. ${a.detail || ''}`.trim()).join('\n'));
    }
    case 'new': {
      const fresh = snap.devices.filter((d) => d.isNew);
      if (!fresh.length) return say('No new devices. Everything online has been seen here before.');
      fresh.forEach((d) => refs.push(d.id));
      return say(fresh.map((d) => `${d.name} first showed up ${ago(d.firstSeen, now)} ${floorName(snap, d.floor)} on ${d.conn === 'Wired' ? 'a cable' : d.conn + ' Wi-Fi'}.${d.privateMac ? ' It uses a private Wi-Fi address, which phones and tablets do by default, so the maker can\'t be read from it.' : ''}`).join('\n') + '\nIf you know it, give it a name on its page and it stops being flagged.');
    }
    case 'upload': {
      const ups = [...on].sort((a, b) => (b.up || 0) - (a.up || 0)).filter((d) => d.up > 20e3).slice(0, 4);
      if (!ups.length) return say('Hardly anything is going out right now.');
      ups.forEach((d) => refs.push(d.id));
      return say('Sending the most out right now:\n' + ups.map((d) => `- ${d.name}: ${fmtBits(d.up)}`).join('\n'));
    }
    case 'top': {
      const tops = [...on].sort((a, b) => total(b) - total(a)).filter((d) => total(d) > 20e3).slice(0, 5);
      const gp = snap.routerGap || routerGap(snap); const net = snap.links.find((l) => l.id === 'internet') || {};
      if (!tops.length && gp && gp.unknown && net.known !== false && net.down + net.up > 250e3) return say(`${fmtBits(net.down)} is coming in and ${fmtBits(net.up)} is going out, but which device that is for is not known right now.`);
      if (!tops.length && !(gp && gp.down + gp.up > 250e3)) return say('The network is quiet. Nothing is using more than a trickle.');
      tops.forEach((d) => refs.push(d.id));
      return say('Using the most right now:\n' + tops.map((d) => `- ${d.name}${onlyPc(snap) ? '' : ` (${floorName(snap, d.floor)})`}: ${fmtBits(d.down)} in, ${fmtBits(d.up)} out, ${guessActivity(d)}`).join('\n') + (gp && gp.down + gp.up > 250e3 ? '\n' + gapLines(snap, gp).join(' ') : ''));
    }
    case 'programs': {
      const ps = (snap.programs || []).slice(0, 6);
      if (!ps.length) return say(`I have no program list from ${houseNames(snap.names).pc} yet.`);
      const st = snap.pc || {};
      return say(`${startName(houseNames(snap.names).pc)} is moving ${fmtBits(st.down)} in and ${fmtBits(st.up)} out. Programs with open connections:\n` +
        ps.map((p) => `- ${p.label || p.name}: ${plural(p.conns, 'connection')}${p.remotes && p.remotes[0] ? `, mostly to ${p.remotes[0].host}` : ''}`).join('\n') +
        '\nI can see which programs are talking and to where. How many bytes each one moves is a later stage.');
    }
    case 'router': {
      const r = snap.router || {}; const l = snap.links.find((x) => x.id === 'router') || {};
      const ups = on.filter((d) => d.via === 'router');
      const weak = ups.filter((d) => d.signal === 'weak' || d.signal === 'fair');
      weak.forEach((d) => refs.push(d.id));
      const unread = r.listing === false ? (Number.isFinite(r.lastLook) ? `The ${houseNames(snap.names).router} is not being read right now. At the last full look, ${whenOf(r.lastLook, snap.ts)}, it had ${plural(r.lastLookDevices || 0, 'device')} on it.` : `The ${houseNames(snap.names).router} is not being read right now, and has never been read, so I cannot say what is on it.`) + (r.listing === false && r.heardDevices > 0 ? ` The live log has heard ${plural(r.heardDevices, 'device')} on it, which is not checked.` : '') : '';
      return say(`${unread || `The ${houseNames(snap.names).router} has ${plural(ups.length, 'device')} on it`}${unread ? ' It is' : ' and is'} ${l.known === false ? (l.quiet === true ? 'giving no reading right now, so what is passing through it is not known' : 'not measured yet, so what is passing through it is not known') : `passing ${fmtBits(l.down)} in and ${fmtBits(l.up)} out`}.${l.linkBps ? ` Its cable to the gateway is linked at ${fmtBits(l.linkBps / 8)}.` : ''}` +
        (r.cpuPct != null ? ` Processor ${r.cpuPct}% busy, memory ${r.memPct}% used.` : '') +
        (unread ? '' : weak.length ? ` Weakest Wi-Fi signals: ${weak.map((d) => `${d.name} (${d.signal})`).join(', ')}.` : ' Every Wi-Fi device has a good signal.'));
    }
    case 'internet': {
      const l = snap.links.find((x) => x.id === 'internet') || {};
      const t = snap.totals || {};
      const ins = insideLine(snap);
      const measured = internetOf(snap);
      const counted = t.counted === 'internet' ? ' (from the internet)' : t.counted === 'part' ? ` (part of the day counted from the internet, part ${oneBox(snap) ? 'on this computer alone' : "through the gateway's ports"})` : t.counted === 'pc' ? ' (on this computer)' : " (through the gateway's ports)";
      const small = measured && measured.inside && measured.inside.pending === true ? (measured.upApprox ? ' Going out may include traffic between devices in the house. The next reading will tell.' : '') : measured && measured.inside && measured.inside.small === true ? ' ' + 'Small amounts of traffic between devices in the house cannot be told apart.' : '';
      const peak = t.peakDown ? ` Today's busiest moment so far was ${fmtBits(t.peakDown)} coming in${counted}.` : '';
      if (l.known === false) return say((l.quiet === true ? 'The internet connection has no reading right now' : 'The internet connection is not measured yet') + ', so how much is coming in and going out is not known.' + (ins ? ' ' + ins : '') + peak);
      return say((onlyPc(snap) ? `Only this computer is measured: ${fmtBits(l.down)} in and ${fmtBits(l.up)} out right now.` : measured ? 'The internet connection is up. ' + fmtBits(l.down) + ' in and ' + (measured.upApprox ? 'up to ' : '') + fmtBits(l.up) + ' out right now, from the internet.' + (measured.upWorkedOut ? ' Going out is worked out, not read directly.' : '') + small : 'The internet connection is up. ' + fmtBits(l.down) + " in and " + fmtBits(l.up) + " out through the gateway's ports right now. Some of that can be traffic between devices in the house.") + (ins ? ' ' + ins : '') + peak);
    }
    case 'today': {
      const t = snap.totals || {};
      const big = snap.devices.filter((d) => d.todayDown != null).sort((a, b) => (b.todayDown || 0) - (a.todayDown || 0)).slice(0, 3);
      big.forEach((d) => refs.push(d.id));
      const how = t.counted === 'internet' ? ' from the internet' : t.counted === 'part' ? `, part of the day from the internet and part ${oneBox(snap) ? 'on this computer alone' : "through the gateway's ports (which also count traffic between devices in the house)"}` : t.counted === 'pc' ? ' on this computer' : " through the gateway's ports (which also count traffic between devices in the house)";
      const inn = t.counted !== 'ports' && t.todayInside > 0 ? ' ' + fmtBytes(t.todayInside) + ' moved between devices in the house and is not counted as internet use.' : '';
      return say(`So far today: ${t.counted === 'none' ? 'nothing has been counted for the whole house' : `${fmtBytes(t.todayDown)} in and ${fmtBytes(t.todayUp)} out${how}`}.${inn}${big.length ? ` Biggest users: ${big.map((d) => `${d.name} (${fmtBytes(d.todayDown)})`).join(', ')}.` : ''}`);
    }
    case 'who': {
      const up = on.filter((d) => d.floor === 'up'); const dn = on.filter((d) => d.floor === 'down');
      // "Not counted" is said only when no device on the router is counted online: for a few minutes after a reader stops, they still are.
      const readAt = routerRemembered(snap) ? ` The router is not being read right now; devices ${floorName(snap, 'up')} were last read ${whenOf(snap.router.lastLook, snap.ts)}.` : '';
      if (readAt && !up.length) return say(`${plural(on.length, 'device')} online. Devices ${floorName(snap, 'up')} were last read ${whenOf(snap.router.lastLook, snap.ts)}, so they are not counted. ${floorName(snap, 'down').replace(/^./, (c) => c.toUpperCase())} (${dn.length}): ${dn.map((d) => d.name).join(', ')}.`);
      return say(`${plural(on.length, 'device')} online. ${floorName(snap, 'up').replace(/^./, (c) => c.toUpperCase())} (${up.length}): ${up.map((d) => d.name).join(', ')}.${oneBox(snap) && !dn.length ? '' : ` ${floorName(snap, 'down').replace(/^./, (c) => c.toUpperCase())} (${dn.length}): ${dn.map((d) => d.name).join(', ')}.`}${readAt}`);
    }
    case 'events': {
      const ev = (snap.events || []).slice(0, 6);
      if (!ev.length) return say('Nothing has been logged yet.');
      return say('Most recent:\n' + ev.map((e) => `- ${ago(e.ts, now)}: ${e.title}${e.count > 1 && !e.title.startsWith(`${e.count} `) ? `, ${e.count} times` : ''}${e.unverified ? ' (unverified, from the live router log)' : ''}`).join('\n'));
    }
    default: {
      // Last of all, before the fallback: a device only the live log has heard, by its whole name. Its name is unsigned and chosen by a device, so it never wins over a question type.
      const heardNamed = snap.devices.filter((d) => d.heardOnly && nameHit(d)).sort((a, b) => b.name.length - a.name.length)[0];
      const b = snap.brief || makeBrief(snap);
      if (heardNamed) refs.push(heardNamed.id); // its line comes after the summary, as its own paragraph, so a forged name can add a line and never hide the headline
      return say(`${b.headline} ${b.lines.join(' ')}${heardNamed ? `\n\n${deviceLine(snap, heardNamed)}` : ''}\n\nYou can ask me what is using the most, who is online, what ${houseNames(snap.names).pc}'s programs are doing, about a device by name, about anything new or unusual, or how much has been used today.`);
    }
  }
}

/** One paragraph of plain text for other tools and agents to read. */
export function briefText(snap) {
  const b = snap.brief || makeBrief(snap);
  const open = (snap.alerts || []).filter((a) => !a.acked);
  return [b.headline, ...b.lines, ...open.map((a) => `Note: ${a.title}. ${a.detail || ''}`.trim())].join('\n');
}

// ---- The morning line ------------------------------------------------------
const NIGHT_FROM = 23; const NIGHT_TO = 6; // 11 PM to 6 AM, by this computer's clock
/** The night that ended most recently before now: { from, to } in milliseconds. */
export function lastNight(now) {
  const d = new Date(now); const to = new Date(d.getFullYear(), d.getMonth(), d.getDate(), NIGHT_TO, 0, 0, 0);
  if (to.getTime() > now) to.setDate(to.getDate() - 1);
  const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 1, NIGHT_FROM, 0, 0, 0);
  return { from: from.getTime(), to: to.getTime() };
}
/** True from 6 AM until noon: the hours the morning line is shown. */
export function isMorning(now) { const h = new Date(now).getHours(); return h >= NIGHT_TO && h < 12; }
/**
 * One or two sentences about the night that just ended, for the top of the page in the morning: how much came in, when it
 * was busiest, and what was flagged. It says only what is on record. hist is the internet link's history, as the app's
 * history() gives it (averages in bytes a second, one for each stretch of bucketSec seconds), covering the night.
 * Null outside the morning unless always is set (the sample page shows it at any hour), and null when there is no record.
 * @returns {{ text: string, from: number, to: number } | null}
 */
export function overnightLine(snap, hist, { now = snap.ts, always = false } = {}) {
  if (!always && !isMorning(now)) return null;
  const { from, to } = lastNight(now);
  const size = hist && Number(hist.bucketSec) > 0 ? Number(hist.bucketSec) * 1000 : 0;
  const pts = size ? (hist.points || []).map((p) => ({ t: Date.parse(p.at), down: Number(p.in_avg) })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.down) && p.t + size > from && p.t < to) : [];
  // each stretch counts only for the part of it inside the night
  const inside = (p) => Math.max(0, Math.min(p.t + size, to) - Math.max(p.t, from));
  const covered = pts.reduce((a, p) => a + inside(p), 0);
  if (!pts.length) return null;
  const flagged = (snap.events || []).filter((e) => e.ts >= from && e.ts < to && e.severity && e.severity !== 'info' && !e.unverified).sort((a, b) => a.ts - b.ts);
  const lower = (t) => `${t.charAt(0).toLowerCase()}${t.slice(1)}`.replace(/\.$/, '');
  const flags = !flagged.length ? 'Nothing was flagged.'
    : flagged.length === 1 ? `One thing was flagged, at ${clockOf(flagged[0].ts)}: ${lower(flagged[0].title)}.`
      : `${flagged.length} things were flagged, the first at ${clockOf(flagged[0].ts)}: ${lower(flagged[0].title)}.`;
  if (covered < (to - from) * 0.8) return { text: `Last night is only partly on record, so there is no total for it. ${flags}`, from, to };
  const bytes = pts.reduce((a, p) => a + p.down * inside(p) / 1000, 0);
  const top = pts.reduce((a, p) => (p.down > a.down ? p : a), pts[0]);
  const net = (snap.links || []).find((l) => l.id === 'internet');
  const came = oneBox(snap) ? 'came in' : net && net.measured === false ? 'came through the gateway' : 'came in from the internet';
  const quiet = bytes / ((to - from) / 1000) < 125e3; // under 1 Mbps on average
  const busiest = top.down >= 125e3 ? `, the most around ${clockOf(Math.max(from, top.t))}` : '';
  const text = quiet
    ? `Last night was quiet: ${fmtBytes(bytes)} ${came} between 11 PM and 6 AM${busiest}. ${flags}`
    : `Last night ${fmtBytes(bytes)} ${came} between 11 PM and 6 AM${busiest}. ${flags}`;
  return { text, from, to };
}
