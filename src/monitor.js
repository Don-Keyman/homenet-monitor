// The middle of the app. Every reader (the PC, gateway, router, logs) hands its numbers to the Monitor,
// and the Monitor answers one question: "what does the whole house look like right now?" (snapshot()).
import { labelTalking } from './names.js';
import { RateTracker, isRandomMac, normMac, portLabel, signalWord, cleanText, looksLikeIp, houseNames, inHouseWords, nameLabel, startName, hashId } from './util.js';
import { makeBrief, routerGap } from './analyst.js';
import { buildAlerts, dayKey } from './alerts.js';
import { labelDevices } from './device-names.js';
import { baseSettings, mergeSettings } from './settings.js';
import { BROADBAND_NOTES, BROADBAND_STOPPED, BROADBAND_SLOW_STOPPED } from './sources/gateway.js';
import { layoutOf } from './setup-steps.js';
import { BAND_NAMES, MAX_WIFI_NUMBER, isWifiNumber } from './sources/router-parsers.js';

const STEP_MS = 10e3; // one history point every 10 seconds
const DATED_MS = 10 * 60e3; // the router's last look counts as an old reading, not one from now, only when it is older than this: a reader that failed once or signed in again does not make a reading from seconds ago old
const FACTS_FRESH_MS = 86400e3; // the router's moment-in-time figures from the last look are shown only while the look is younger than this
const HIST = 180; // 30 minutes on screen
const LINKS = ['internet', 'pc', 'router', 'gwwifi']; export const CHART_LINKS = [...LINKS, 'inside']; // the links whose traffic is saved for the charts
const ONLINE_MS = 3 * 60e3;
const ACK_MAX = 500; // dismissed cards kept, in memory and saved
const WATCH_MAX = 12; // devices a person can mark as the ones the stream is watched on
const MAX_DEVICES = 2000; // known devices kept in memory
const MIN_MS = 60e3;
const INSIDE_FRESH_MS = 90e3; // the heavy-upload check takes inside traffic off the PC's upload only while the split is no older than this, however long the gateway reader is waiting
// The internet figure is the gateway's own count of what came in from the internet (its broadband page), when that is read.
// Traffic between two devices in the house through the gateway shows on two ports and never on that count, so it is told apart from the internet.
const BB_LATE_MS = 3000; // a broadband answer that took longer than this, or came this long after the counters page, is not matched with the ports
const NOISE_BPS = 125000; // 1 Mbps: the least that is told apart from timing noise between two pages
const NOISE_SHARE = 0.1; // or this share of what the ports sent out, if that is more
const TX_ALIVE_BPS = 1000; // bytes a second: the broadband page's send count only counts as moving above this (on the gateway measured it does not move at all)
const FIRST_COUNT_MS = 3 * 60e3; // a house whose one box is the router: how long after a start the router's first count of the internet is waited for before this computer alone is counted
const WAIT_PASSES = 3; // while the gateway's own count is switched on, the internet figure waits for a split for this many gateway passes in a row without one; from the next pass it falls back to the sum of the ports
const MAX_EVENTS = 400; // believed events kept in memory
const MAX_UNVERIFIED = 200; // live-log events kept in memory, besides those
const SHOWN_EVENTS = 200; // events in the snapshot
const SHOWN_UNVERIFIED = 50; // at least this many live-log events show, when there are that many
const LIVE_LOG_PER_DAY = 20000; // most events the live log may store in one local day
const GATEWAY_NEW_PER_DAY = 100; // most new-device events the gateway page may add in one local day; a real house has a few
const OUTSIDE_WORDS = "the router's outside address";
const PORT_STEP_MIN = 100e3; // bytes the PC must have moved between two gateway reads before its port can be told from the other by them
const QUIET_BPS = 500; // a device averaging less than this over a minute gets no history row for that minute
// The ways into the router, in the order the page lists them, and the states each can be in.
export const WAYS = ['log', 'web', 'syslog', 'push', 'ssh'];
const WAY_STATES = ['off', 'needs-owner', 'waiting', 'ok', 'error'];
const WAY_OFF = { log: 'No saved log read yet', web: 'Not switched on', syslog: 'Not switched on', push: 'Not switched on', ssh: 'Not switched on' };
const LIVE_WAYS = ['web', 'ssh', 'push']; // readers that report on a schedule, so a long silence means they stopped
// The ways that read the router's own state. Only these can make the summary ok or waiting: a live-log line comes
// unsigned over the network and a saved log is old news, so neither may clear a red state or stand in for a reader.
const STATE_WAYS = ['web', 'ssh', 'push'];
const LIVE_ONLY_NOTE = 'Live log only: events as they happen, not checked. The router itself is not being read.';
const LIVE_WAITING_NOTE = "Live log only: listening for the router's log. The router itself is not being read.";
const LOOK_FUTURE_MS = 5 * 60e3; // a saved look time further ahead than this is not believed
const MAX_LOOK = 200; // devices kept from the last full look at the router
const MAX_LOOK_NAMES = 300; // names kept for devices the router listed as known but not connected; used only to word events
const LOOK_EVERY_MS = 60e3; // the look is written to disk no more than once a minute
const NOTE_ORDER = ['web', 'ssh', 'push', 'syslog', 'log']; // whose note the one-line summary shows first
const MAC_ID = /^m-[0-9a-f]{12}$/;
const MAX_HEARD = 60; // devices kept in the heard list (what the live log alone has heard); the one heard longest ago goes to make room
const HEARD_KEEP_MS = 14 * 86400e3; // a device not heard from for this long is dropped from the heard list
const HEARD_EVERY_MS = 60e3; // the heard list is written to disk no more than once a minute
const HEARD_KINDS = { 'wifi-join': 'join', 'wifi-leave': 'leave', dhcp: 'address' }; // the live-log event kinds that feed the heard list, and the word each is kept as
const HEARD_WORDS = ['join', 'leave', 'address'];
const OWN_SIGNIN = "The monitor signed in to the router's admin page";
const SIGNIN_FROM = "Someone signed in to the router's admin page from "; // how the log reader words a successful admin-page sign-in
const SIGNIN_MS = 2 * 60e3; // a log line this close to a sign-in the reader made may be that sign-in
const MAX_SIGNINS = 50; // the reader's own recent sign-ins kept in memory, never saved
/** For an event saved before events carried `as`: the name in its title, for the two shapes the monitor has always written, only when the shape matches exactly. Otherwise null. */
function savedName(ev) {
  let m;
  if (ev.kind === 'new-device' && (m = /^(.+) joined for the first time$/.exec(ev.title))) return m[1];
  if (ev.kind === 'dhcp' && (m = /^(.+) was given the address \S+$/.exec(ev.title)) && !m[1].startsWith('a device (')) return m[1];
  return null;
}
const macOfId = (id) => id.slice(2).replace(/(..)(?=.)/g, '$1:');
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const LOOK_CONNS = ['Wired', 'Wi-Fi', '2.4 GHz', '5 GHz', '6 GHz']; // the connection words the monitor itself writes; anything else reads as Wi-Fi
const lookConn = (v) => (typeof v === 'string' && LOOK_CONNS.includes(v) ? v : 'Wi-Fi');
const WAN_WORDS = ['up', 'down'];
const pctOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null);
const HEARD_FUTURE_MS = 60e3; // a "last heard from" time further ahead than this is not shown
/**
 * Which boxes this house has and reads, for the page: 'on', 'off' (switched off in the settings), 'none' (this house has no
 * such box) or, for the router, 'unread' (a make with no reader). The page leaves out what is not 'on'.
 */
export function partsOf(config) {
  const lay = layoutOf(config); const off = (x) => Boolean(x) && x.enabled === false;
  return {
    pc: off(config.pc) ? 'off' : 'on',
    gateway: lay.boxes === 1 && lay.box !== 'att' ? 'none' : off(config.gateway) ? 'off' : 'on',
    router: lay.box === 'att' ? 'none' : lay.box === 'other' ? 'unread' : 'on',
  };
}

export const DEVICE_KINDS = ['phone', 'tablet', 'laptop', 'pc', 'tv', 'console', 'speaker', 'camera', 'printer', 'iot', 'unknown'];

const KINDS = [
  [/iphone|pixel|galaxy|android|phone/i, 'phone'], [/ipad|tablet|kindle|fire\b/i, 'tablet'],
  [/tv|roku|chromecast|firestick|shield|bravia|appletv|apple-tv/i, 'tv'],
  [/playstation|ps[45]|xbox|switch|steamdeck/i, 'console'], [/macbook|laptop|thinkpad|surface|notebook/i, 'laptop'],
  [/desktop|pc\b|imac|workstation/i, 'pc'], [/echo|homepod|sonos|speaker|nest-?mini|alexa/i, 'speaker'],
  [/cam|doorbell|ring|wyze|arlo/i, 'camera'], [/print|epson|canon|brother|hp[0-9a-f]{4,}/i, 'printer'],
  [/thermo|nest|ecobee|plug|bulb|hue|vacuum|roomba|esp[_-]?\w+|tasmota|shelly/i, 'iot'],
];
export function guessKind(name) { for (const [re, k] of KINDS) if (re.test(name || '')) return k; return 'unknown'; }
const cabledPort = (conn) => Number((/^Ethernet\b.*\bLAN[- ]?(\d{1,2})\b/i.exec(conn || '') || [])[1]) || null; // "Ethernet LAN-3" in the gateway's device list is "Port 3" on its counters page
const portNumber = (name) => Number((/^Port (\d{1,2})$/i.exec(name || '') || [])[1]) || null;
const idOf = (mac) => `m-${mac.replace(/:/g, '')}`;

/** The name the page would show for a listed device (the same rule as nameOf with no personal name): the router's name, else the device's own reported name. Null when there is no real name: a placeholder, an address or a hardware address is not one. */
function listedName(c) {
  const host = typeof c.hostname === 'string' && c.hostname.trim() !== '*' ? cleanText(c.hostname, 64) : null;
  const name = cleanText(c.name, 64) || (host ? cleanText(host.replace(/[-_]+/g, ' '), 64) : null);
  if (!name || name === 'Unnamed device' || looksLikeIp(name) || /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(name) || /^[0-9a-f]{12}$/i.test(name)) return null;
  return name;
}

/** The router's own facts from a good read, checked one by one: anything of the wrong type or out of range is dropped. Null when nothing is left. No address of any kind. */
function readFacts(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const f = {};
  const firmware = typeof v.firmware === 'string' ? cleanText(v.firmware, 60) : null; if (firmware) f.firmware = firmware;
  if (typeof v.uptimeDays === 'number' && Number.isFinite(v.uptimeDays) && v.uptimeDays >= 0 && v.uptimeDays <= 36500) f.uptimeDays = v.uptimeDays;
  if (WAN_WORDS.includes(v.wan)) f.wan = v.wan;
  const mem = pctOrNull(v.memPct); if (mem != null) f.memPct = mem;
  const cpu = pctOrNull(v.cpuPct); if (cpu != null) f.cpuPct = cpu;
  return Object.keys(f).length ? f : null;
}

/** The saved look, checked: anything that does not fit is dropped, so a damaged file shows nothing rather than something wrong. */
function readLook(v, now) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || typeof v.at !== 'number' || !Number.isFinite(v.at) || v.at <= 0 || v.at > now + LOOK_FUTURE_MS || !Array.isArray(v.devices)) return null;
  const devices = []; const ids = new Set();
  for (const x of v.devices.slice(0, MAX_LOOK * 5)) { // each field is taken only when it has the right type; a device that fails is dropped, a repeated id keeps the first
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !MAC_ID.test(x.id) || ids.has(x.id) || typeof x.name !== 'string') continue;
    const name = cleanText(x.name, 64); if (!name) continue;
    ids.add(x.id);
    devices.push({ id: x.id, name, kind: DEVICE_KINDS.includes(x.kind) ? x.kind : 'unknown', conn: lookConn(x.conn),
      rssi: typeof x.rssi === 'number' && Number.isFinite(x.rssi) ? x.rssi : null, linkDownMbps: numOrNull(x.linkDownMbps), linkUpMbps: numOrNull(x.linkUpMbps), wifiNumber: isWifiNumber(x.wifiNumber) ? x.wifiNumber : null });
    if (devices.length >= MAX_LOOK) break;
  }
  const listed = Number.isInteger(v.listed) && v.listed >= devices.length && v.listed <= 100000 ? v.listed : devices.length;
  const names = []; const nameIds = new Set(); // names of listed-not-connected devices: id and name only, checked the same way; a row from before this has none
  if (Array.isArray(v.names)) {
    for (const x of v.names.slice(0, MAX_LOOK_NAMES * 5)) {
      if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !MAC_ID.test(x.id) || nameIds.has(x.id) || typeof x.name !== 'string') continue;
      const name = cleanText(x.name, 64); if (!name) continue;
      nameIds.add(x.id); names.push({ id: x.id, name });
      if (names.length >= MAX_LOOK_NAMES) break;
    }
  }
  const facts = readFacts(v.facts); // a row from before this has none
  const way = typeof v.way === 'string' && STATE_WAYS.includes(v.way) ? v.way : null; // which reader made the look; a row from before this, or a name not known, has none
  const by = way === 'push' && typeof v.by === 'string' ? cleanText(v.by, 32) : null; // the second PC that passed the look on, if one did
  return { at: v.at, devices, listed, names, ...(facts ? { facts } : {}), ...(way ? { way } : {}), ...(by ? { by } : {}) };
}
/**
 * The 30 minutes before `end` for each link and for 'inside', from the samples saved every step: one query for each. A step with no saved sample
 * (the monitor was not running, or the inside figure was not measured) is null, so the charts leave a gap and never show it as zero traffic.
 */
function loadHist(store, end) {
  const from = end - (HIST - 1) * STEP_MS; const hist = {};
  for (const l of [...LINKS, 'inside']) {
    const down = new Array(HIST).fill(null); const up = new Array(HIST).fill(null);
    for (const r of store.samples(l, from, end)) { const i = Math.round((r.ts - from) / STEP_MS); if (i >= 0 && i < HIST) { down[i] = r.down; up[i] = l === 'inside' ? 0 : r.up; } }
    hist[l] = { down, up: l === 'inside' ? new Array(HIST).fill(0) : up };
  }
  return hist;
}
/** The saved look, or null when it cannot be read at all: a row that is not JSON, or one that holds something unexpected, counts as no look. */
function loadLook(store, now) {
  try { return readLook(store.get('lastLook', null), now); } catch { return null; }
}

/** The saved heard list, checked the same way as the look: each field only when it has the right type, a bad row dropped, a repeated id keeps the first, a time in the future drops the entry, and more than the limit is cut. Not what is expected at all: an empty list. */
function readHeard(v, now) {
  const out = [];
  if (!Array.isArray(v)) return out;
  const okTime = (t) => typeof t === 'number' && Number.isFinite(t) && t > 0 && t <= now + LOOK_FUTURE_MS;
  const ids = new Set();
  for (const x of v.slice(0, MAX_HEARD * 5)) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !MAC_ID.test(x.id) || ids.has(x.id)) continue;
    const l = x.last;
    if (!l || typeof l !== 'object' || !HEARD_WORDS.includes(l.kind) || !okTime(l.ts) || !okTime(x.firstAt) || !okTime(x.lastAt) || x.firstAt > x.lastAt) continue;
    if (now - x.lastAt > HEARD_KEEP_MS) continue;
    ids.add(x.id);
    out.push({ id: x.id, name: typeof x.name === 'string' ? cleanText(x.name, 64) || null : null, firstAt: x.firstAt, lastAt: x.lastAt,
      last: { kind: l.kind, ts: l.ts, band: l.kind === 'join' && BAND_NAMES.includes(l.band) ? l.band : null }, wifi: x.wifi === true });
    if (out.length >= MAX_HEARD) break;
  }
  return out;
}
/** The saved heard list as a map by device id. A row that cannot be read, or is not what is expected, counts as an empty list. Never throws. */
function loadHeard(store, now) {
  try { return new Map(readHeard(store.get('heardOnRouter', null), now).map((h) => [h.id, h])); } catch { return new Map(); }
}

const BB_WRONG = "The broadband count looked wrong (more than the gateway handed out, or faster than the line), so it is not used and the internet figure is the sum of the gateway's ports.";
const BB_LATE = "The broadband page answered too late to be matched with the ports, so the internet figure is the sum of the gateway's ports.";
const BB_NOT_YET = "The broadband count was read, but it cannot be used yet (it needs a second reading, or the gateway ports for the PC and the router are not both known), so the internet figure is the sum of the gateway's ports.";
const BB_WAITING = 'The broadband count could not be used this time, so the internet figure waits for the next reading.';
const nonNeg = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
/** A day's saved totals. One from before the internet figure was split has no inside or seconds-counted fields; they start at zero, and the day reads as counted from the ports. */
const readTotals = (v) => {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const r = { ...o, todayDown: nonNeg(o.todayDown), todayUp: nonNeg(o.todayUp), peakDown: nonNeg(o.peakDown), peakAt: o.peakAt ?? null, todayInside: nonNeg(o.todayInside), measuredSec: nonNeg(o.measuredSec), portsSec: nonNeg(o.portsSec) };
  // A day saved before the seconds were counted was all counted from the ports. How long is not known, but it is not nothing.
  if (o.measuredSec === undefined && o.portsSec === undefined && (r.todayDown > 0 || r.todayUp > 0)) r.portsSec = 1;
  return r;
};
const freshTotals = () => readTotals(null);

export class Monitor {
  /** @param {{config: object, store: import('./store.js').Store, now?: () => number}} o */
  constructor({ config, store, now = Date.now, namer = null }) {
    this.cfg = config; this.store = store; this.clock = now; this.namer = namer;
    store.prune(config.history.keepDays, now()); // at the start too: a computer that is off each night never runs past a midnight
    this.rates = new RateTracker({ wrapBits: 32 }); // gateway counters roll over at 4 GB
    this.rates64 = new RateTracker();
    this.devices = new Map();
    this.gwNames = new Map(); this.gwCabled = []; // { mac, name, port }: what the gateway lists on its cabled ports
    this.names = store.names();
    this.acks = new Set(store.get('acks', []).slice(-ACK_MAX));
    this.kinds = new Map(Object.entries(store.get('kinds', {}))); // icons a person picked, by device id
    this.watch = new Set(store.get('watch', []).slice(-WATCH_MAX)); // the devices a person said the stream is watched on, by device id
    this.watchers = new Map(Object.entries(store.get('watchers', {}))); // the same for one name the streaming host paired a device under: name -> device ids
    this.signIns = []; // sign-ins the admin-page reader made itself: { at, address, used }; memory only, so no address is saved
    this.look = loadLook(store, now()); // the router's devices as the last good read listed them: { at, devices, listed, names }
    this.lookSaved = 0; this.lookDirty = false;
    this.heard = loadHeard(store, now()); // what the live log alone has heard, by device id: { id, name, firstAt, lastAt, last: { kind, ts, band }, wifi }; no address of any kind
    // This computer's own adapters' hardware addresses, from the PC probe. Memory only, never saved. Empty until the first the PC sample of a run, so the first picture may still list an adapter that is off.
    this.ownMacs = new Set();
    this.heardSaved = 0; this.heardDirty = false;
    this.devMin = new Map(); // device id -> the minute being averaged for its history
    this.baseSettings = baseSettings(config); // what config.json and the defaults say, before anything changed on the page
    this.settings = mergeSettings(this.baseSettings, store.get('settings', {}));
    this.applySettings();
    this.events = (store.recentEventsSplit ? store.recentEventsSplit(400, 200) : store.recentEvents(300)).sort((a, b) => b.ts - a.ts);
    this.trimEvents();
    this.eventIds = new Set(this.events.map((e) => e.id));
    this.link = Object.fromEntries(LINKS.map((l) => [l, { down: 0, up: 0, linkBps: null, known: false }]));
    this.histEnd = Math.floor(now() / STEP_MS) * STEP_MS;
    this.hist = loadHist(store, this.histEnd); // 'inside' keeps only down: the rate of traffic between devices in the house. A step with no saved sample is null: not known, not zero
    this.split = null; // the last read's split of the gateway's traffic into internet and inside the house, or null when the broadband count was not usable
    this.insideNow = { rate: 0, from: null, to: null, known: false };
    this.held = null; // the pending pass whose going-out and inside amounts wait one pass: { sp, up, inside, steps } in bytes; steps are the history steps written for it, so the chart can follow the settlement
    this.startedAt = now();
    this.routerWanSeen = false; // the router has given WAN counts at least once in this run
    this.bbGivenUp = false; // the gateway reader has given up the broadband page: the wait for a split is over
    this.gwAnswered = false; this.routerPortSeen = false; this.pcPortSeen = false; // the gateway has answered at least once, and said which port is the router's, and which is this computer's, in its last answer
    this.noSplitRun = 0; // gateway passes in a row that gave no split (see WAIT_PASSES)
    this.prevAbove = false; // was inside traffic over the margin in the pass before; it is only stated when it is over in two passes in a row
    this.refusedHold = false; // the last count was refused and no good split has followed: the note stays the same sentence
    this.pc = null; this.programs = []; this.router = { model: config.router.model, cpuPct: null, memPct: null, uptimeDays: null, wan: null };
    this.learnedBands = store.get('routerBands', {}) || {};
    this.gatewayPorts = []; this.heavySince = new Map(); this.heavyBasis = new Map();
    this.hn = houseNames(config.house); // what this house calls its computer, gateway and router
    this.noRouterNote = partsOf(config).router === 'unread' ? 'A make the monitor cannot read yet' : 'Not set up yet';
    this.sources = new Map([
      ['pc', { id: 'pc', label: nameLabel(config.house, 'pc'), status: 'off', note: config.pc && config.pc.enabled === false ? 'Switched off' : 'Not started', last: 0, chosen: Boolean(config.pc) && config.pc.enabled === false }],
      ['gateway', { id: 'gateway', label: nameLabel(config.house, 'gateway'), status: 'off', note: config.gateway && config.gateway.enabled === false ? 'Switched off' : 'Not started', last: 0, chosen: Boolean(config.gateway) && config.gateway.enabled === false }],
      ['router', { id: 'router', label: nameLabel(config.house, 'router'), status: 'off', note: this.noRouterNote, last: 0, derived: true }],
    ]);
    this.wayExpect = new Map();
    this.closedWays = new Set(); // ways that said they are shut for want of an address, so not listening
    this.ways = new Map(WAYS.map((id) => [id, { id, state: 'off', note: WAY_OFF[id], lastAt: null }]));
    if (this.look && this.look.by) this.ways.get('push').by = this.look.by; // a second PC was passing the router's numbers on before the restart
    const first = store.get('firstStart');
    if (!first) store.set('firstStart', now());
    // Everything seen in the first 15 minutes of the very first run is "what was already here", not news.
    this.learnUntil = (first || now()) + 15 * 60e3;
    for (const d of store.devices()) {
      this.devices.set(d.mac, { mac: d.mac, id: idOf(d.mac), firstSeen: d.firstSeen, lastSeen: d.lastSeen, hostname: d.hostname, routerName: d.routerName, baseline: d.baseline, online: false, down: 0, up: 0, spark: [], via: d.via === 'gateway' || d.via === 'router' ? d.via : null }); // the way it was last seen by, as the monitor itself wrote it
    }
    this.day = dayKey(now());
    this.usage = store.usage(this.day);
    this.dropOldestUnseen();
    for (const ev of this.events) this.retitle(ev); // a device the look remembers reads by its name after a restart too
    this.totals = readTotals(store.get(`totals:${this.day}`, null));
    // A restart while a pass is held: what was held goes to "Out today" as not confirmed. That is the choice: it may have been inside the house, but nothing is lost, and nothing is counted twice.
    this.totals.todayUp += this.totals.heldUp || 0; this.totals.heldUp = 0;
    this.lastErr = null;
    this.hidden = null; // the router's outside address, when it must never show (hideAddress)
    this.liveDay = null; this.liveKept = 0; this.liveDropped = 0; // the live log's count for the local day
    this.gwDay = null; this.gwKept = 0; this.gwDropped = 0; // the gateway page's new-device count for the local day
    this.gwPortKeys = new Set(); this.gwNamesCut = false;
  }

  /**
   * The router's outside address is never shown, stored or looked up. Give it here (or null to stop). From then on a
   * connection to it in the PC's program list reads "the router's outside address" with no address, counts as inside the
   * house and is never queued for a name look-up, and event words that hold it have it replaced before they are stored.
   */
  hideAddress(value) {
    this.hidden = typeof value === 'string' && value ? value : null;
    this.hiddenRe = this.hidden ? new RegExp(`(?<![\\d.])${this.hidden.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d]|\\.\\d)`, 'g') : null;
  }
  /** A device's talking-to list: the router's outside address is named in words and never handed to the namer. */
  talkingOf(list) {
    const rest = []; const hid = new Map();
    for (const t of list || []) { if (this.isHidden(t.host)) hid.set(t.what, { host: OUTSIDE_WORDS, what: t.what }); else rest.push(t); }
    return [...labelTalking(rest, this.namer), ...hid.values()];
  }
  isHidden(a) { return Boolean(this.hidden) && typeof a === 'string' && a.replace(/^::ffff:/i, '') === this.hidden; }
  scrubHidden(text) { return this.hiddenRe && typeof text === 'string' ? text.replace(this.hiddenRe, OUTSIDE_WORDS) : text; }

  // ---------- readers call these ----------

  source(id, status, note) {
    const s = this.sources.get(id); if (!s) return;
    if (s.status !== status) s.since = this.clock();
    s.status = status; if (note != null) s.note = note;
    if (status === 'ok') s.last = this.clock();
  }

  /**
   * How one way into the router is doing. The "router" source line is worked out from these, never set directly:
   * ok if web, ssh or push is ok; else error if any way failed; else waiting if web, ssh or push is waiting; else off.
   */
  way(id, state, note, closed = false) {
    const w = this.ways.get(id); if (!w || !WAY_STATES.includes(state)) return;
    if (closed) this.closedWays.add(id); else this.closedWays.delete(id);
    w.state = state; if (note != null) w.note = cleanText(note, 640) || w.note; // long enough for a way's note with the sender and long-closed sentences added
    if (state === 'ok') w.lastAt = this.clock();
    this.deriveRouter();
  }

  /** Who the router's posted numbers come from: a second PC's name when it passes them on, null when the router posts its own. */
  pushBy(name) { const w = this.ways.get('push'); if (name) w.by = name; else delete w.by; }

  deriveRouter(now = this.clock()) {
    const ws = [...this.ways.values()];
    const pick = (st, ids = WAYS) => NOTE_ORDER.filter((id) => ids.includes(id)).map((id) => this.ways.get(id)).find((w) => w.state === st);
    const decider = pick('ok', STATE_WAYS) || pick('error') || pick('waiting', STATE_WAYS) || null;
    const status = decider ? decider.state : 'off';
    const from = status === 'off' || status === 'waiting' ? pick('needs-owner') || decider : decider;
    const s = this.sources.get('router');
    if (s.status !== status) s.since = now;
    // The live log alone never makes the router "ok": it says so, and the status stays off.
    // While it is open and listening (ok, or waiting with its listener open) the note says so; a shut listener keeps its own words.
    const log = this.ways.get('syslog');
    const liveOnly = WAYS.every((id) => id === 'syslog' || this.ways.get(id).state === 'off') && (log.state === 'ok' || (log.state === 'waiting' && !this.closedWays.has('syslog')));
    if (liveOnly) s.mode = 'live-log'; else delete s.mode; // a label for the page only; the status stays what it is
    if (status === 'error' && decider.id === 'push' && decider.by) s.by = decider.by; else delete s.by; // the card names the PC that went quiet
    s.status = status; s.note = liveOnly ? (log.state === 'ok' ? LIVE_ONLY_NOTE : LIVE_WAITING_NOTE) : from ? from.note : this.noRouterNote;
    s.last = Math.max(0, ...ws.filter((w) => w.state === 'ok').map((w) => w.lastAt || 0));
  }

  /** One sample from the PC probe (PcSource.ingest output). */
  onPc(s) {
    const prev = this.pc?.nic;
    if (Array.isArray(s.adapterMacs) && s.adapterMacs.length) { // a sample with none (an old probe answer, or a failed one) leaves the last known set
      for (const x of s.adapterMacs) { const n = normMac(x); if (n) this.ownMacs.add(n); } // only ever added to during a run: an adapter missing from one answer (unplugged, or around sleep) stays this computer's
      for (const d of this.devices.values()) if (this.ownMacs.has(d.mac)) d.self = true;
    }
    const nic = s.nic ? { ...s.nic } : null;
    if (nic && prev) {
      nic.errorsRising = nic.errors > prev.errors; nic.discardsRising = nic.discards > prev.discards + 50;
      if (prev.linkBps && nic.linkBps && prev.linkBps !== nic.linkBps) {
        this.addEvents([{ ts: s.ts, kind: 'link-speed', severity: nic.linkBps < prev.linkBps ? 'warn' : 'notice', device: 'd-pc',
          title: `${startName(this.hn.pc)}'s cable reconnected at ${nic.linkBps / 1e6 >= 1000 ? nic.linkBps / 1e9 + ' Gbps' : nic.linkBps / 1e6 + ' Mbps'}`, detail: `It was ${prev.linkBps / 1e6} Mbps before.` }], 'pc');
      }
    }
    this.pc = { nic, down: s.downBps || 0, up: s.upBps || 0, host: s.host };
    if (s.downBps != null) Object.assign(this.link.pc, { down: s.downBps, up: s.upBps || 0, linkBps: nic?.linkBps || null, known: true, at: this.clock(), src: 'pc' });
    this.programs = (s.programs || []).map((p) => {
      let moved = 0; // connections to the router's outside address are counted as inside the house
      const remotes = p.remotes.map((r) => {
        if (this.isHidden(r.ip) || this.isHidden(r.host)) { if (!r.inside) moved += r.conns || 0; return { host: OUTSIDE_WORDS, port: r.port, what: r.what, conns: r.conns, inside: true }; }
        return { host: r.host, port: r.port, what: r.what, conns: r.conns, inside: r.inside };
      });
      return {
        name: p.name, label: p.desc || p.name, desc: p.desc || null, conns: p.conns, outside: Math.max(0, p.outside - moved), inside: p.inside + moved,
        remotes, listening: (p.listening || []).map((port) => ({ port, what: portLabel(port) })),
      };
    });
    this.source('pc', 'ok', nic ? `${nic.name}, ${this.programs.length} programs with open connections` : 'No wired adapter found');
  }

  /**
   * Two live ports the speed cannot tell apart (both at 1 gig, say): the PC's is the one whose byte count moved in step with
   * the PC's own adapter since the last read, the same cable counted at both ends. Three reads in a row must agree before it
   * is believed or changed, and the answer is kept across restarts. Asks nothing new of the gateway.
   */
  portInStep(up) {
    const nic = this.pc?.nic; const was = this.portStep;
    const sum = (x) => (x && x.rxBytes != null && x.txBytes != null ? x.rxBytes + x.txBytes : null);
    const st = this.portStep = { pc: sum(nic), ports: new Map(up.map((p) => [p.name, sum(p)])), pick: was ? was.pick : this.store.get('pcPortPick') ?? null, cand: was?.cand ?? null, hits: was?.hits ?? 0 };
    const pcMoved = was && was.pc != null && st.pc != null ? st.pc - was.pc : 0;
    const off = up.map((p) => (was && was.ports.get(p.name) != null && st.ports.get(p.name) != null ? Math.abs(st.ports.get(p.name) - was.ports.get(p.name) - pcMoved) : null));
    if (pcMoved >= PORT_STEP_MIN && off[0] != null && off[1] != null) {
      const i = off[0] <= off[1] ? 0 : 1;
      if (off[i] <= pcMoved * 0.25 && off[1 - i] >= pcMoved * 0.5) { // one port close, the other clearly not: anything less is no vote
        st.hits = st.cand === up[i].name ? st.hits + 1 : 1; st.cand = up[i].name;
        if (st.hits >= 3 && st.pick !== st.cand) { st.pick = st.cand; this.store.set('pcPortPick', st.pick); } // kept, so a restart starts from the last answer and not from "not known"
      }
    }
    return up.find((p) => p.name === st.pick) || null;
  }

  /** One read of the gateway status page (parseLanStatistics output). */
  onGateway(data, ts = this.clock(), expectMs = 0, readMs = null) {
    const up = data.ports.filter((p) => p.up);
    const g = this.cfg.gateway;
    let pcPort = up.find((p) => p.name === g.pcPort);
    let routerPort = up.find((p) => p.name === g.routerPort);
    // No names set: if exactly two ports are live, the one that matches the PC's adapter speed is the PC.
    if (!pcPort && !routerPort && up.length === 2 && this.pc?.nic?.linkBps) {
      const want = this.pc.nic.linkBps; // both are bits per second
      const same = up.filter((p) => p.linkBps === want);
      if (same.length === 1) { pcPort = same[0]; routerPort = up.find((p) => p !== pcPort); }
    }
    const moved = up.length === 2 ? this.portInStep(up) : (this.portStep = null);
    if (!pcPort && !routerPort && moved) { pcPort = moved; routerPort = up.find((p) => p !== pcPort); }
    this.gwAnswered = true; this.routerPortSeen = Boolean(routerPort); this.pcPortSeen = Boolean(pcPort);
    const portKeys = new Set(data.ports.flatMap((p) => [`gwp:${p.name}:tx`, `gwp:${p.name}:rx`]));
    for (const k of this.gwPortKeys) if (!portKeys.has(k)) this.rates.forget(k); // a port no longer listed leaves nothing behind
    this.gwPortKeys = portKeys;
    this.gwCabled = this.gwCabled.filter((c) => up.some((p) => portNumber(p.name) === c.port)); // shortcut: a cable swapped between two readings keeps the old name until the next device list, about five minutes; only a port seen empty forgets it at once
    this.gatewayPorts = data.ports.map((p) => ({ name: p.name, up: p.up, linkMbps: p.linkBps ? p.linkBps / 1e6 : null, role: p === pcPort ? 'pc' : p === routerPort ? 'router' : null }));
    const portRate = (p) => ({ down: this.rates.update(`gwp:${p.name}:tx`, p.txBytes, ts), up: this.rates.update(`gwp:${p.name}:rx`, p.rxBytes, ts) });
    const gw = { pc: null, router: null }; // each port's rates from this read: the split uses these, so every figure in it is from the same reading
    for (const p of up) {
      const r = portRate(p);
      if (p === pcPort) gw.pc = r;
      if (p === routerPort) gw.router = r;
      if (p === routerPort && r.down != null) Object.assign(this.link.router, { down: r.down, up: r.up || 0, linkBps: p.linkBps || null, known: true, at: this.clock(), src: 'gateway' });
      if (p === pcPort && r.down != null && (!this.pc || !this.link.pc.known || this.link.pc.src === 'gateway')) Object.assign(this.link.pc, { down: r.down, up: r.up || 0, linkBps: p.linkBps || null, known: true, at: this.clock(), src: 'gateway' });
    }
    let wd = 0; let wu = 0; let any = false;
    for (const c of data.wifiClients) {
      const d = this.touch(c.mac, ts, { via: 'gateway', ip: c.ip, conn: c.band ? `${c.band} GHz` : 'Wi-Fi', rssi: c.rssi, hostname: this.gwNames.get(c.mac) });
      d.holdMs = Math.max(ONLINE_MS, expectMs + 30e3); // a longer wait between reads is not the device leaving
      const down = this.rates.update(`gw:${c.mac}:tx`, c.txBytes, ts); const upr = this.rates.update(`gw:${c.mac}:rx`, c.rxBytes, ts);
      if (down != null) { d.down = down; d.up = upr || 0; wd += d.down; wu += d.up; any = true; }
    }
    const wifiKnown = any || !data.wifiClients.length;
    if (wifiKnown) Object.assign(this.link.gwwifi, { down: wd, up: wu, known: true, at: this.clock(), src: 'gateway' });
    const why = this.splitRead(data.broadband, ts, gw, wifiKnown ? { down: wd, up: wu } : null);
    const roles = routerPort ? `router cable on ${routerPort.name}` : 'router port not identified yet';
    this.sources.get('gateway').expectMs = expectMs; // the gap the source means to leave before its next reading
    const cut = [];
    if (data.broadband && (data.broadband.problem === BROADBAND_STOPPED || data.broadband.problem === BROADBAND_SLOW_STOPPED)) this.bbGivenUp = true; // the page will not be asked for again, so nothing is waited for
    const waits = this.cfg.gateway?.broadband?.enabled === true && !this.bbGivenUp && this.noSplitRun <= WAIT_PASSES; // the figure is waiting for a split, not the sum of the ports: the sentences that say it is the sum would not be true
    if (data.broadband && data.broadband.problem) cut.push(waits && (Object.values(BROADBAND_NOTES).includes(data.broadband.problem) || data.broadband.problem === BROADBAND_STOPPED) ? BB_WAITING : data.broadband.problem);
    else if (data.broadband && data.broadband.rxBytes != null && why && waits) cut.push(BB_WAITING);
    else if (data.broadband && data.broadband.rxBytes != null && why === 'implausible') cut.push(BB_WRONG);
    else if (data.broadband && data.broadband.rxBytes != null && why === 'late') cut.push(BB_LATE);
    else if (data.broadband && data.broadband.rxBytes != null && why) cut.push(inHouseWords(BB_NOT_YET, this.hn));
    if (data.truncated?.ports) cut.push(`The gateway listed more ports than the monitor takes, so only the first ${data.ports.length} are shown.`);
    if (data.truncated?.wifiClients) cut.push(`The gateway listed more Wi-Fi devices than the monitor takes, so only the first ${data.wifiClients.length} are shown.`);
    this.openGatewayDay();
    if (this.gwDropped > 0) cut.push(`${this.gwDropped} new-device ${this.gwDropped === 1 ? 'notice from the gateway was' : 'notices from the gateway were'} held back today, over its limit of ${GATEWAY_NEW_PER_DAY} a day. The devices themselves still show.`);
    if (this.gwNamesCut) cut.push('The gateway listed more named devices than the monitor takes, so only the first ones are used.');
    this.source('gateway', 'ok', `${up.length} cabled ports live, ${data.wifiClients.length} on its Wi-Fi, ${roles}${readMs == null ? '' : `, last read took ${(readMs / 1000).toFixed(1)} s`}${cut.length ? `. ${cut.join(' ')}` : ''}`);
  }

  /**
   * Splits one gateway read into what came in from the internet and what moved between devices in the house, using the broadband
   * page's receive count (data.broadband). Every figure is from this one read, so the clocks agree: The PC's port is taken from the
   * gateway's own count for it, not from the PC's adapter, which is on a different clock. Leaves no split, and says why ('first' or 'implausible'), when it cannot be told; null when it could.
   * A counter that went backwards, a first reading, a page that was not read or a port that is not known all give no split, and the internet figure stays the sum of the ports.
   */
  splitRead(bb, ts, gw, wifi) {
    const why = this.#split(bb, ts, gw, wifi);
    this.noSplitRun = why ? this.noSplitRun + 1 : 0; // passes in a row with no split: a split ends the wait at once
    if (why) this.prevAbove = false; // a pass with no split breaks the run of two
    // After a refused count the note stays one steady sentence until a good split follows, not alternating with "needs a second reading".
    if (why === 'implausible') this.refusedHold = true; else if (why === null) this.refusedHold = false; else if (why === 'first' && this.refusedHold) return 'implausible';
    return why;
  }
  #split(bb, ts, gw, wifi) {
    this.split = null;
    // The broadband count has its own read time (the reader stamps it when the answer arrives, some seconds after the counters page); the ports keep theirs.
    const bbAt = bb && Number.isFinite(bb.at) ? bb.at : ts;
    let rx = null; let tx = null;
    if (bb && bb.rxBytes != null) {
      rx = this.rates64.update('bb:rx', bb.rxBytes, bbAt);
      if (bb.txBytes != null) tx = this.rates64.update('bb:tx', bb.txBytes, bbAt); else this.rates64.forget('bb:tx');
    } else { this.rates64.forget('bb:rx'); this.rates64.forget('bb:tx'); } // a gap in the readings must not become one long, flat average
    const ports = [['pc', gw.pc], ['router', gw.router], ['gwwifi', wifi]];
    if (rx == null || ports.some(([, r]) => !r || !Number.isFinite(r.down))) return 'first';
    // A slow or late answer cannot be lined up with the counters page: no split this pass. The reading is kept as the start of the next rate.
    if ((Number.isFinite(bb.took) && bb.took > BB_LATE_MS) || bbAt - ts > BB_LATE_MS) return 'late';
    const rates = ports.map(([id, r]) => ({ id, down: r.down, up: r.up || 0 }));
    const portsDown = rates.reduce((a, r) => a + r.down, 0); const portsUp = rates.reduce((a, r) => a + r.up, 0);
    // What came in from the internet cannot be more than the gateway handed to its ports, give or take timing. A count that says otherwise, or that is
    // faster than the line itself, is not believed: the reading is forgotten so the next pass starts clean, and nothing from it reaches the figures.
    // A line speed under 1 Mbps, or not a sensible number, is taken as not known.
    const margin = Math.max(NOISE_BPS, NOISE_SHARE * portsDown);
    const lineBps = Number.isFinite(bb.speedMbps) && bb.speedMbps >= 1 && bb.speedMbps <= 1e5 ? (bb.speedMbps * 1e6) / 8 : null;
    if (rx > portsDown + margin || (lineBps !== null && rx > lineBps)) { this.rates64.forget('bb:rx'); this.rates64.forget('bb:tx'); return 'implausible'; }
    // The gateway's send count is only believed when it is seen to move, and not when it claims more than the ports sent in. On the gateway this was built against it does not move at all.
    const sendAlive = tx != null && tx >= TX_ALIVE_BPS && tx <= portsUp + Math.max(NOISE_BPS, NOISE_SHARE * portsUp) && (lineBps === null || tx <= lineBps);
    let inside = sendAlive ? ((portsDown - rx) + (portsUp - tx)) / 2 : portsDown - rx; // with a send count that moves, both sides tell the inside figure: take the middle
    inside = Math.min(Math.max(0, inside), portsUp); // nothing inside can be more than the ports took in
    // The error that is left. The counters page and the broadband page are read a few seconds apart (never more than BB_LATE_MS), and each rate is an
    // average over its own interval, so the two windows are shifted by that gap. Over a 60 s interval a gap of up to 7 s moves up to 7/60 (about 12 %) of whatever changed
    // in those seconds from one window to the other: at 60 Mbps, up to about 7 Mbps of false "inside" (or of a missing one) when a stream starts or stops in the gap, and
    // nothing when the traffic is steady. So inside is only believed when it is at least max(1 Mbps, 10 % of what the ports sent out), which covers a gap up to about
    // 6 s at 60 Mbps, and only stated when it was over that in this pass and in the pass before, so a single blip is not. Otherwise it is "too small to tell apart":
    // the internet download is still the receive count, and the upload is the ports' own upload (it may hold a little in-house traffic), unless the send count moves.
    // Three states: under the margin ("small"), over it in this pass only ("pending": not yet believed), over it in this pass and the one before ("stated").
    const above = inside >= margin; const stated = above && this.prevAbove; const pending = above && !stated; this.prevAbove = above;
    const ends = stated ? (() => {
      const from = rates.reduce((a, r) => (r.up > a.up ? r : a)); const to = rates.reduce((a, r) => (r.down > a.down ? r : a));
      return from.id !== to.id && from.up > inside / 2 && to.down > inside / 2 ? { from: from.id, to: to.id } : null;
    })() : null;
    const up = Math.max(0, sendAlive ? tx : stated ? portsUp - inside : portsUp);
    this.split = { at: ts, down: rx, up, upWorkedOut: !sendAlive, upApprox: !stated && !sendAlive, stated, pending, inside, pcUp: rates.find((r) => r.id === 'pc').up, othersUp: rates.filter((r) => r.id !== 'pc').reduce((a, r) => a + r.up, 0), from: ends ? ends.from : null, to: ends ? ends.to : null };
    return null;
  }

  /** The names the gateway holds for devices that joined it, by hardware address. Names only: it adds no devices. */
  onGatewayDevices(list) {
    // Names come off a page on the network: cleaned and cut before they are compared or kept, and skipped when nothing is left.
    this.gwNamesCut = Boolean(list.truncated);
    const named = [];
    for (const x of list) { const name = x.mac ? cleanText(x.name, 40) : null; if (name) named.push([x.mac, name]); }
    this.gwNames = new Map(named);
    this.gwCabled = list.flatMap((x) => { const port = x.on && x.mac ? cabledPort(x.conn) : null; return port ? [{ mac: x.mac, name: this.gwNames.get(x.mac) || null, port }] : []; });
    for (const [mac, name] of this.gwNames) {
      const d = this.devices.get(mac);
      if (d && d.via === 'gateway' && d.hostname !== name) { d.hostname = name; d.dirty = true; }
    }
  }

  /**
   * The router's own list of devices.
   * @param {Array<{mac, name?, hostname?, ip?, conn?, rssi?, online?, downBytes?, upBytes?, talking?}>} list
   */
  onRouterClients(list, ts = this.clock(), way = 'web', expectMs = 0, ownAddress = null) {
    // This computer's own Wi-Fi adapter: the one listed device at the address the admin-page reader connects from, when it is on Wi-Fi.
    // Two devices at that address, or a cabled one, or no address known, mark nothing. Only an admin-page read marks; any other reader's list clears the mark.
    const atOwn = [];
    for (const c of list) {
      const mac = normMac(c.mac); if (!mac) continue;
      if (c.online === false && !this.devices.has(mac)) continue;
      const d = this.touch(mac, c.online === false ? null : ts, { via: 'router', ip: c.ip, conn: c.conn, rssi: c.rssi, hostname: c.hostname, routerName: c.name });
      if (c.online === false) d.online = false;
      if (ownAddress && c.ip === ownAddress) atOwn.push({ mac, online: c.online !== false, wifi: c.conn !== 'Wired' });
      if (c.downBytes != null) {
        const down = this.rates64.update(`as:${mac}:d`, c.downBytes, ts); const up = this.rates64.update(`as:${mac}:u`, c.upBytes, ts);
        if (down != null) { d.down = down; d.up = up || 0; d.hasRate = true; }
      }
      // Extras the web reader can give on newer firmware. Link speed is what the radio link could carry, not what is in use.
      for (const k of ['linkDownMbps', 'linkUpMbps', 'connectedSec']) if (k in c) d[k] = Number.isFinite(c[k]) && c[k] >= 0 ? c[k] : null;
      if ('linkDownMbps' in c) d.linkAt = ts;
      if (way === 'web') d.wifiNumber = isWifiNumber(c.wifiNumber) ? c.wifiNumber : null; // the router's own number for the Wi-Fi it sorted this device under; which band that is, is the owner's to say
      if ('guest' in c) d.guest = c.guest === true;
      if ('multiLink' in c) d.multiLink = c.multiLink === true;
      if (c.maker != null) d.maker = cleanText(c.maker, 40);
      if (Array.isArray(c.talking)) d.talking = c.talking.filter((t) => t && looksLikeIp(t.host)).slice(0, 8).map((t) => ({ host: String(t.host), what: cleanText(t.what, 40) }));
    }
    const ownMac = way === 'web' && atOwn.length === 1 && atOwn[0].online && atOwn[0].wifi ? atOwn[0].mac : null;
    for (const d of this.devices.values()) d.self = d.mac === ownMac || this.ownMacs.has(d.mac); // worked out again on every read, never saved; a device in the probe's set is this computer's whichever way the two disagree
    if (way === 'web') { // a device the admin page no longer lists keeps no number
      const listed = new Set(list.map((c) => normMac(c.mac)));
      for (const d of this.devices.values()) if (d.wifiNumber && !listed.has(d.mac)) d.wifiNumber = null;
    }
    this.rememberLook(list, ts, way);
    const n = list.filter((c) => c.online !== false).length;
    this.wayExpect.set(way, expectMs); // the gap the reader means to leave before its next reading; push says nothing and keeps the old rule
    const by = way === 'push' ? this.ways.get('push').by : null;
    this.way(way, 'ok', `${n} devices connected${list.some((c) => c.downBytes != null) ? ', with per-device traffic' : ', names and signal only'}${by ? `. Read by ${by}, which passes the numbers on` : ''}`);
  }

  /** Keeps what the page needs to show the router's devices later: the devices of this good read, and when it was. No addresses. */
  rememberLook(list, ts, way = null) {
    const seen = new Set(); const devices = [];
    for (const c of list) {
      const d = c.online === false ? null : this.devices.get(normMac(c.mac) || '');
      if (!d || d.self || seen.has(d.id)) continue; // this computer's own adapter is not one of the house's devices
      seen.add(d.id); // every device the router listed is counted, though only the first MAX_LOOK are kept
      if (devices.length < MAX_LOOK) devices.push({ id: d.id, name: this.nameOf(d, false), kind: guessKind(this.nameOf(d, false)), conn: lookConn(d.conn), rssi: d.rssi ?? null, linkDownMbps: d.linkDownMbps ?? null, linkUpMbps: d.linkUpMbps ?? null, wifiNumber: d.wifiNumber ?? null });
    }
    const names = []; const nameIds = new Set(); // devices the router listed as known but not connected: id and name only, for wording events, never shown as devices
    for (const c of list) {
      const mac = c.online === false ? normMac(c.mac) : null;
      if (!mac || seen.has(idOf(mac)) || nameIds.has(idOf(mac)) || names.length >= MAX_LOOK_NAMES) continue;
      const name = listedName(c); if (!name) continue;
      nameIds.add(idOf(mac)); names.push({ id: idOf(mac), name });
    }
    const by = way === 'push' ? this.ways.get('push').by : null;
    this.look = { at: ts, devices, listed: seen.size, names, ...(STATE_WAYS.includes(way) ? { way } : {}), ...(by ? { by } : {}) }; this.lookDirty = true; // the router's own facts, if this read gave any, are added by onRouterInfo straight after
    this.saveLook(ts);
  }
  /** Writes the look if it changed and a minute has gone since the last write. Called after a read and on every sample, so the newest look lands once the minute is up. */
  saveLook(now = this.clock(), force = false) {
    if (!this.lookDirty || (!force && now - this.lookSaved < LOOK_EVERY_MS)) return;
    this.store.set('lastLook', this.look); this.lookSaved = now; this.lookDirty = false;
  }
  /**
   * When a way last gave something, for the page. What the process has heard wins. After a restart, the sign-in way falls back to the last look
   * (its last good read, but only the way that made the look, and only when that way has no time of its own) and the live log to its newest saved event.
   * A time from the future is ignored.
   */
  heardOf(w, now) {
    const ok = (t) => (Number.isFinite(t) && t > 0 && t <= now + HEARD_FUTURE_MS ? t : null);
    const own = ok(w.lastAt); if (own != null) return own;
    if (this.look && this.look.way === w.id) return ok(this.look.at);
    if (w.id === 'syslog') { let best = null; for (const e of this.events) if (e.source === 'syslog' && ok(e.ts) != null && (best == null || e.ts > best)) best = e.ts; return best; }
    return null;
  }
  /** True while a reader that lists the router's devices is ok. The live log and a saved log never count. */
  listing() { return STATE_WAYS.some((id) => this.ways.get(id).state === 'ok'); }

  onRouterInfo(info, ts = this.clock()) {
    Object.assign(this.router, Object.fromEntries(Object.entries(info).filter(([k, v]) => v != null && ['cpuPct', 'memPct', 'uptimeDays', 'wan'].includes(k))));
    // What the router says about itself is kept beside the name from the settings, not over it.
    const said = cleanText(info.model, 40); if (said) this.router.reportedModel = said;
    const fw = cleanText(info.firmware, 60); if (fw) this.router.firmware = fw;
    const facts = readFacts(info); // kept with the last look, so they can be shown, marked with its time, after the reader stops or the monitor restarts
    if (facts && this.look) { this.look.facts = facts; this.lookDirty = true; this.saveLook(ts); }
    if (info.bands && typeof info.bands === 'object') this.learnBands(info.bands);
    // How many devices reported each Wi-Fi number, so the owner can say what a number means. Small whole numbers and counts only.
    if (Array.isArray(info.wifiNumbers)) {
      this.router.wifiNumbers = info.wifiNumbers.slice(0, MAX_WIFI_NUMBER).filter((w) => w && isWifiNumber(w.number) && Number.isInteger(w.devices) && w.devices >= 0)
        .map((w) => ({ number: w.number, devices: w.devices, band: BAND_NAMES.includes(w.band) ? w.band : null }));
    }
    const counted = info.wanRxBytes != null && info.wanTxBytes != null; // half a count is no count: a sent figure that is missing is not a zero
    if (counted) this.routerWanSeen = true; // once the router has given WAN counts the cable is waited for for the rest of the run
    if (counted && !this.cfg.gateway.enabled) {
      const down = this.rates64.update('wan:rx', info.wanRxBytes, ts); const up = this.rates64.update('wan:tx', info.wanTxBytes, ts);
      if (down != null && up != null) Object.assign(this.link.router, { down, up, known: true, at: this.clock(), src: 'router' });
    }
    // Running totals per group (each radio, and all cabled ports together) become speeds. The router "sends" to its devices,
    // so its sent count is their download. The internet port is the other way round.
    if (info.groups && typeof info.groups === 'object') {
      const out = [];
      for (const [id, g] of Object.entries(info.groups).slice(0, 12)) {
        if (!/^(wl\d|wired|internet|bridge)$/.test(id) || !g || g.txBytes == null || g.rxBytes == null) continue; // half a count is no count here either
        const tx = this.rates64.update(`grp:${id}:tx`, g.txBytes, ts); const rx = this.rates64.update(`grp:${id}:rx`, g.rxBytes, ts);
        if (tx == null || rx == null) continue;
        const inward = id === 'internet';
        out.push({ id, band: id.startsWith('wl') ? this.bands()[id] || null : null, down: (inward ? rx : tx) || 0, up: (inward ? tx : rx) || 0 });
      }
      this.router.groups = out; // a group this read gave no speed for is left out, even when that is all of them: a speed from an older read is not shown as this one's
    }
  }

  /** Which band each radio is on, as the router itself reported it. Remembered, so a saved log reads right later too. */
  learnBands(map) {
    const next = { ...this.learnedBands };
    for (const [k, v] of Object.entries(map).slice(0, 16)) if (/^[\w.]{1,16}$/.test(k) && /^(2\.4|5|6) GHz$/.test(String(v))) next[k] = v;
    if (JSON.stringify(next) === JSON.stringify(this.learnedBands)) return;
    this.learnedBands = next; this.store.set('routerBands', next);
  }
  /**
   * The router page's Wi-Fi numbers, each with a hint: how many of its devices were seen joining each band, in the log events held.
   * Unverified (live-log lines could be forged). It only counts. It never sets a device's band or a number's band.
   */
  wifiNumbersSeen() {
    if (!this.router.wifiNumbers) return this.router.wifiNumbers;
    const joined = new Map(); // device id -> bands it was seen joining
    for (const e of this.events) if (e.kind === 'wifi-join' && e.device && BAND_NAMES.includes(e.band)) { if (!joined.has(e.device)) joined.set(e.device, new Set()); joined.get(e.device).add(e.band); }
    return this.router.wifiNumbers.map((w) => {
      const per = {};
      for (const d of this.devices.values()) if (d.wifiNumber === w.number && d.online && d.via === 'router' && d.conn !== 'Wired') for (const b of joined.get(d.id) || []) per[b] = (per[b] || 0) + 1;
      const seen = BAND_NAMES.filter((b) => per[b]).map((band) => ({ band, devices: per[band] }));
      return seen.length ? { ...w, seen } : { ...w };
    });
  }

  /** Bands by interface name: what the router reported, over anything set by hand. */
  bands() { return { ...(this.cfg.router.bands || {}), ...this.learnedBands }; }

  /** The admin-page reader signed in to the router at `at`, from `address`, its own address on the router's network. Kept in memory only. */
  readerSignedIn({ at, address }) {
    if (!Number.isFinite(at) || !looksLikeIp(address)) return;
    this.signIns.push({ at, address: String(address), used: false });
    if (this.signIns.length > MAX_SIGNINS) this.signIns.shift();
  }
  /** Uses up the reader's sign-in that a log line for `address` at `ts` could be: same address, within 2 minutes, the nearest in time, one line per sign-in. */
  takeSignIn(address, ts) {
    let best = null;
    for (const s of this.signIns) if (!s.used && s.address === address && Math.abs(ts - s.at) <= SIGNIN_MS && (!best || Math.abs(ts - s.at) < Math.abs(ts - best.at))) best = s;
    if (best) best.used = true;
    return Boolean(best);
  }
  /**
   * The name of the device at `address`, for the words of an event at `ts`, or null. That is the device last read with that address, connected now or
   * not: a sign-in is often the first thing heard from a device after a quiet spell. When more than one has had the address, it is the one connected now.
   * It must have been read with that address by `ts` and have a name: a line from before (a saved log, or the first minute after a start) keeps
   * the bare address, since another device may have had it then. This computer's own adapter is not one of the house's devices, so it is never named here.
   */
  nameAt(address, ts, unverified = false) {
    const had = [...this.devices.values()].filter((d) => d.ip === address && d.ipSince <= ts);
    const at = had.length > 1 ? had.filter((d) => d.online) : had;
    const name = at.length === 1 && !at[0].self ? this.nameForMac(at[0].mac, unverified) : null;
    return name && name !== 'Unnamed device' ? name : null;
  }

  /** The name the page shows for the device with this hardware address, or null when none is known: a person's own name, then what the page shows (live entry, or the last look's when no reader is listing). */
  nameForMac(mac, unverified = false) {
    return this.names.get(idOf(mac)) || this.listedForMac(mac, unverified);
  }
  /** The same without the owner's own name: what the router, the device or the last look calls it. */
  listedForMac(mac, unverified = false) {
    const id = idOf(mac);
    const d = this.devices.get(mac); const r = this.look ? this.look.devices.find((x) => x.id === id) : null;
    const shown = d && (d.online || !r || this.listing()) ? this.nameOf(d, false) : (r ? r.name : null);
    if (shown && shown !== 'Unnamed device') return shown;
    const listed = this.look && this.look.names ? this.look.names.find((x) => x.id === id) : null; // last: a device the router listed as not connected
    const heard = unverified ? this.heard.get(id) : null; // last, and only for an unverified (live-log) event or the heard-only entry: a name from an unsigned hand-out never reaches a believed event
    return listed ? listed.name : heard && heard.name ? heard.name : shown;
  }
  /** An event about a device known by a name reads with the name where it says "a device (hardware address)". Only the words change. */
  retitle(ev) {
    if (typeof ev.device !== 'string' || !MAC_ID.test(ev.device) || typeof ev.title !== 'string') return;
    const token = `a device (${macOfId(ev.device)})`;
    if (!ev.title.includes(token)) return;
    const name = this.nameForMac(macOfId(ev.device), ev.unverified === true);
    if (name && name !== 'Unnamed device') ev.title = ev.title.split(token).join(name);
  }

  /**
   * The words an event is shown with. An event that remembers which name was put into its title (`as`) shows the name the page has for the device now,
   * in the first place `as` stands. A name from the unsigned live log reaches only an unverified event (see nameForMac). Nothing saved is changed: this is a copy.
   * `labels` is what labelDevices gave for this snapshot: a device that shares its name reads with its number ("iPad 2") where its name stands first.
   */
  view(ev, labels = null) {
    const out = this.viewNamed(ev);
    const l = labels && out && typeof out.title === 'string' && typeof out.device === 'string' ? labels.get(out.device) : null;
    if (!l || !out.title.startsWith(l.from) || /^[A-Za-z0-9]/.test(out.title.slice(l.from.length))) return out;
    return { ...out, title: l.to + out.title.slice(l.from.length) };
  }
  viewNamed(ev) {
    if (!ev || typeof ev.title !== 'string' || typeof ev.device !== 'string' || !MAC_ID.test(ev.device)) return ev;
    const as = typeof ev.as === 'string' && ev.as ? ev.as : savedName(ev);
    if (!as) return ev;
    let name = this.nameForMac(macOfId(ev.device), ev.unverified === true);
    if (!name || name === 'Unnamed device') return ev;
    name = this.scrubHidden(cleanText(name, 240));
    if (!name || name === as) return ev;
    if (!ev.title.startsWith(as)) return ev; // the name stands first in every title but one (the nudge), which keeps its saved words
    return { ...ev, title: name + ev.title.slice(as.length) };
  }

  /** Whether the sum of the ports is the house's traffic, not this computer's alone. In a house with one box that is no gateway it is only ever this computer's: the router's count is not a sum. */
  readsHouse() { const gw = partsOf(this.cfg).gateway; return gw === 'on' || (gw === 'off' && this.routerWanSeen); }

  /** Events from the log translator, the live log listener, or this class itself. Each is given the id it is kept under. */
  addEvents(list, source = 'router') {
    const fresh = [];
    const live = source === 'syslog'; // the live log is unsigned: its events are marked, kept at notice level at most, and limited per day
    const gw = source === 'gateway'; // the gateway page can list any number of made-up devices, so its new-device events have a daily limit of their own
    if (gw) this.openGatewayDay();
    if (live) this.openLiveDay();
    for (const e of list) {
      const mac = e.mac ? normMac(e.mac) : null;
      const ts = e.ts instanceof Date ? e.ts.getTime() : (e.ts || this.clock());
      const title = this.scrubHidden(cleanText(e.title, 240)); if (!title) continue;
      const ev = {
        id: e.id || `e-${hashId(`${e.idTs ?? ts}|${e.kind}|${e.idTitle ? this.scrubHidden(cleanText(e.idTitle, 240)) : title}|${mac || ''}`)}`,
        ts, source, kind: String(e.kind || 'note').slice(0, 40), severity: e.severity || 'info',
        title, detail: this.scrubHidden(cleanText(e.detail, 300)), device: e.device || (mac ? idOf(mac) : null), count: e.count || 1,
      };
      if (typeof e.as === 'string') { const as = this.scrubHidden(cleanText(e.as, 240)); if (as && title.startsWith(as)) ev.as = as; } // the name that is in the title, so the page's name can stand in for it later
      if (ev.kind === 'wifi-join' && BAND_NAMES.includes(e.band)) ev.band = e.band; // only a band name from the list; it is a hint and never sets a device's band
      if (live) { ev.unverified = true; if (ev.severity === 'alert' || ev.severity === 'warn') ev.severity = 'notice'; }
      e.id = ev.id;
      if (this.eventIds.has(ev.id)) continue;
      if (gw) { if (this.gwKept >= GATEWAY_NEW_PER_DAY) { this.gwDropped++; continue; } this.gwKept++; }
      if (live) { if (this.liveKept >= LIVE_LOG_PER_DAY) { this.liveDropped++; continue; } this.liveKept++; }
      // A sign-in the monitor's own reader made reads as that, only for a log line that matches one of its sign-ins (see takeSignIn). It stays the same kind of event, and the same source and mark.
      // Any other admin-page sign-in from a device known by a name says the name, and keeps the address the log gave.
      const signIn = ev.kind === 'login-ok' && e.ip && title === `${SIGNIN_FROM}${e.ip}`; const who = signIn ? this.nameAt(e.ip, ts, live) : null;
      if (signIn && (source === 'syslog' || source === 'log') && this.takeSignIn(e.ip, ts)) ev.title = OWN_SIGNIN;
      else if (who) ev.title = this.scrubHidden(`${SIGNIN_FROM}${who} (${e.ip})`);
      this.retitle(ev); // after the id is made, so the id does not depend on a name
      this.eventIds.add(ev.id); this.events.push(ev); fresh.push(ev);
      if (live && mac) this.hear(ev.kind, mac, ts, e);
    }
    // One write for the whole batch: a big imported log does not hold the app up line by line.
    if (fresh.length) {
      const put = () => { for (const ev of fresh) this.store.putEvent(ev); };
      if (this.store.tx) this.store.tx(put); else put();
      this.events.sort((a, b) => b.ts - a.ts); for (const old of this.trimEvents()) this.eventIds.delete(old.id);
    }
    if (live) { this.store.set(`liveLog:${this.liveDay}`, { kept: this.liveKept, dropped: this.liveDropped }); this.saveHeard(); }
    if (gw) this.store.set(`gatewayNew:${this.gwDay}`, { kept: this.gwKept, dropped: this.gwDropped });
    return fresh.length;
  }

  /** Notes that the live log heard this device: a join, a leave or an address hand-out. Only the kept events of the live log come here. The address handed out is never kept; the name from a hand-out is. */
  hear(kind, mac, ts, e) {
    const word = HEARD_KINDS[kind]; if (!word || !Number.isFinite(ts)) return;
    const id = idOf(mac);
    let host = word === 'address' && typeof e.hostname === 'string' && e.hostname.trim() !== '*' ? cleanText(e.hostname, 64) : null;
    const addressLike = (v) => v === 'Unnamed device' || looksLikeIp(v) || /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(v) || /^[0-9a-f]{12}$/i.test(v) || /^(?:[0-9a-f]{4}\.){2}[0-9a-f]{4}$/i.test(v); // an address is no name, as for the router's own list
    if (host && addressLike(host)) host = null;
    if (host) host = cleanText(host.replace(/[-_]+/g, ' '), 64); // as the router's and the gateway's names are shown
    if (host && (addressLike(host) || /^[0-9a-f]{12}$/i.test(host.replace(/ /g, '')) || looksLikeIp(host.replace(/ /g, '.')))) host = null; // and again after the swap, so a dash or an underscore cannot hide an address
    if (host) host = this.scrubHidden(host);
    let h = this.heard.get(id);
    if (!h) {
      if (this.heard.size >= MAX_HEARD) {
        let oldest = null; for (const x of this.heard.values()) if (!oldest || x.lastAt < oldest.lastAt) oldest = x;
        this.heard.delete(oldest.id);
      }
      h = { id, name: null, firstAt: ts, lastAt: ts, last: { kind: word, ts, band: null }, wifi: false };
      this.heard.set(id, h);
    }
    h.firstAt = Math.min(h.firstAt, ts);
    if (ts >= h.last.ts) { h.last = { kind: word, ts, band: word === 'join' && BAND_NAMES.includes(e.band) ? e.band : null }; h.lastAt = Math.max(h.lastAt, ts); }
    if (word !== 'address') h.wifi = true;
    if (host) h.name = host;
    this.heardDirty = true;
  }
  /** Writes the heard list if it changed and a minute has gone since the last write, after dropping what has not been heard from for 14 days. */
  saveHeard(now = this.clock(), force = false) {
    for (const [id, h] of this.heard) if (now - h.lastAt > HEARD_KEEP_MS) { this.heard.delete(id); this.heardDirty = true; } // on every call, changed or not: the 14 days hold while the app keeps running
    if (!this.heardDirty || (!force && now - this.heardSaved < HEARD_EVERY_MS)) return;
    this.store.set('heardOnRouter', [...this.heard.values()]); this.heardSaved = now; this.heardDirty = false;
  }

  /**
   * Keeps the in-memory list to 400 believed events and 200 unverified ones (the live log's), newest first, each kind apart.
   * Neither kind can crowd out the other. The oldest of a kind goes first. Returns what was dropped.
   */
  trimEvents() {
    const dropped = [];
    const dropOldest = (pick) => { for (let i = this.events.length - 1; i >= 0; i--) if (pick(this.events[i])) { dropped.push(...this.events.splice(i, 1)); return true; } return false; };
    // The two kinds are capped apart and never trade places: a believed event is never dropped to make room for an unverified one, nor the other way round.
    while (this.events.filter((e) => e.unverified).length > MAX_UNVERIFIED) dropOldest((e) => e.unverified);
    while (this.events.filter((e) => !e.unverified).length > MAX_EVENTS) dropOldest((e) => !e.unverified);
    return dropped;
  }

  /** How many live-log events today were over the daily limit and not kept. */
  get liveLogDropped() { this.openLiveDay(); return this.liveDropped; }

  /** The live log's count for today, read back from the store so that a restart does not give it a fresh allowance. */
  openLiveDay() {
    const day = dayKey(this.clock());
    if (day === this.liveDay) return;
    const saved = this.store.get(`liveLog:${day}`, null) || {};
    this.liveDay = day; this.liveKept = Number(saved.kept) || 0; this.liveDropped = Number(saved.dropped) || 0;
  }

  /** The gateway page's new-device count for today, read back from the store so that a restart does not give it a fresh allowance. */
  openGatewayDay() {
    const day = dayKey(this.clock());
    if (day === this.gwDay) return;
    const saved = this.store.get(`gatewayNew:${day}`, null) || {};
    this.gwDay = day; this.gwKept = Number(saved.kept) || 0; this.gwDropped = Number(saved.dropped) || 0;
  }

  // ---------- bookkeeping ----------

  /**
   * Trims the known devices down to MAX_DEVICES: the ones unseen longest go first (the store still holds them until they age
   * out). A device a person named or gave an icon is never dropped, nor is `keep`. What the dropped ones left in the side
   * maps goes too.
   */
  dropOldestUnseen(keep = null) {
    const extra = this.devices.size - MAX_DEVICES;
    if (extra <= 0) return;
    const linked = new Set([...this.watchers.values()].flat());
    const drop = [...this.devices.values()].filter((d) => d !== keep && !this.names.has(d.id) && !this.kinds.has(d.id) && !this.watch.has(d.id) && !linked.has(d.id))
      .sort((a, b) => a.lastSeen - b.lastSeen).slice(0, extra);
    for (const d of drop) {
      const m = this.devMin.get(d.id); if (m) this.flushMinute(d.id, m);
      this.devMin.delete(d.id); this.usage.delete(d.id); this.heavySince.delete(d.id);
      this.rates.forget(`gw:${d.mac}:tx`); this.rates.forget(`gw:${d.mac}:rx`);
      this.rates64.forget(`as:${d.mac}:d`); this.rates64.forget(`as:${d.mac}:u`);
      this.devices.delete(d.mac);
    }
  }

  touch(mac, ts, f = {}) {
    let d = this.devices.get(mac);
    const now = this.clock();
    if (!d) {
      d = { mac, id: idOf(mac), firstSeen: ts || now, lastSeen: 0, baseline: now < this.learnUntil, online: false, down: 0, up: 0, spark: [], via: null };
      if (this.ownMacs.has(mac)) d.self = true;
      this.devices.set(mac, d);
      this.dropOldestUnseen(d);
      if (!d.baseline && !d.self) { // this computer's own adapter never raises a first-time event
        const label = cleanText(f.routerName, 64) || cleanText(f.hostname, 64) || 'A device with no name';
        this.addEvents([{ ts: d.firstSeen, kind: 'new-device', severity: 'notice', mac, title: `${label} joined for the first time`, ...(label !== 'A device with no name' ? { as: label } : {}), detail: isRandomMac(mac) ? 'It uses a private Wi-Fi address.' : null }], f.via === 'gateway' ? 'gateway' : 'router');
      }
    }
    // Names and labels come from the devices themselves, so they are trimmed and stripped of hidden characters before they are kept.
    if (f.via && ts) d.via = f.via; // only a device actually seen by that reader: a "known but not connected" row does not say how it was seen
    if (f.ip != null && looksLikeIp(f.ip) && d.ip !== String(f.ip)) { d.ip = String(f.ip); d.ipSince = ts || now; } // since when it has had this address, as far as this run of the monitor has seen
    if (Number.isFinite(Number(f.rssi)) && f.rssi != null && f.rssi !== '') { d.rssi = Number(f.rssi); d.rssiAt = ts; }
    for (const [k, max] of [['conn', 24], ['hostname', 64], ['routerName', 64]]) { const v = cleanText(f[k], max); if (v) d[k] = v; }
    if (ts) { d.lastSeen = ts; d.online = true; }
    d.dirty = true;
    return d;
  }

  /** A gateway port as the page gets it: one that is neither the PC's nor the router's says what the gateway lists on it, the first two by name and how many more. */
  portView(p) {
    const on = p.role || !p.up ? [] : this.gwCabled.filter((c) => c.port === portNumber(p.name)).map((c) => { const d = this.devices.get(c.mac); return this.nameOf({ ...d, id: idOf(c.mac), hostname: d?.hostname || c.name }); });
    return on.length ? { ...p, holds: on.slice(0, 2), more: Math.max(0, on.length - 2) } : p;
  }

  nameOf(d, own = true) {
    return (own && this.names.get(d.id)) || d.routerName || (d.hostname && d.hostname !== '*' ? d.hostname.replace(/[-_]+/g, ' ') : null) || 'Unnamed device';
  }

  /** Today's totals as the page gets them: counted from the internet, from the gateway's ports, or both during the day, or 'pc' in a house where only this computer is measured. */
  totalsView() {
    const t = this.totals;
    // 'none': nothing was counted today (no gateway is read), so the page shows a dash, never a zero.
    const counted = t.measuredSec > 0 && t.portsSec === 0 ? 'internet' : t.measuredSec > 0 ? 'part' : t.portsSec > 0 ? (t.house || this.readsHouse() ? 'ports' : 'pc') : 'none';
    return { todayDown: Math.round(t.todayDown), todayUp: Math.round(t.todayUp), todayInside: Math.round(t.todayInside), peakDown: t.peakDown, peakAt: t.peakAt, counted };
  }
  /** Whether the internet figure is the gateway's own count (or the router's, where that is the one box), and the traffic that stayed inside the house. */
  internetView() {
    const m = this.link.internet.measured === true; const n = this.insideNow;
    // Inside traffic is only given as a figure when it is stated. Pending (over the margin once, not yet confirmed) carries its figure, named as unconfirmed by the flag.
    // Otherwise there is no figure at all: not zero, but "too small to tell apart" when measured, and nothing when not.
    const inside = m && n.known ? { known: true, rate: Math.round(n.rate), ...(n.from && n.to ? { from: n.from, to: n.to } : {}) } : m && n.pending ? { known: false, pending: true, rate: Math.round(n.pendingRate) } : m && !this.link.internet.byRouter ? { known: false, small: true } : { known: false }; // the router's count of the internet says nothing of the inside
    return { measured: m, upWorkedOut: m && this.link.internet.upWorkedOut === true, upApprox: m && this.link.internet.upApprox === true, inside };
  }

  /** Call every 10 seconds: writes one history point and keeps the day's totals. */
  sample(now = this.clock()) { return this.store.tx ? this.store.tx(() => this.sampleStep(now)) : this.sampleStep(now); } // one trip to the disk for the whole step
  sampleStep(now) {
    const staleMs = (this.cfg.alerts.staleSec || 90) * 1000;
    // A way that reports on a schedule and has gone quiet has stopped. The live log and a saved log only speak when
    // there is something to say, so a quiet one steps back to what it was before rather than failing, and never holds up the summary.
    for (const w of this.ways.values()) {
      if (w.state !== 'ok' || now - (w.lastAt || 0) <= Math.max(staleMs, (this.wayExpect.get(w.id) || 0) + 30e3)) continue;
      if (w.by) { w.state = 'error'; w.note = `Nothing has come from ${w.by} since ${new Date(w.lastAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. It reads the router and passes the numbers on, so what the page shows of the router is from then. Check that it is on and its monitor is running.`; }
      else if (LIVE_WAYS.includes(w.id)) { w.state = 'error'; w.note = `Nothing new for ${Math.round((now - w.lastAt) / 1000)} seconds`; }
      else if (w.id === 'syslog') { w.state = 'waiting'; w.note = 'Listening for the router log, nothing new lately'; }
      else { w.state = 'off'; w.note = `Last saved log: ${w.note}`; }
    }
    this.deriveRouter(now);
    this.saveLook(now); this.saveHeard(now);
    for (const s of this.sources.values()) {
      if (s.derived) continue; // worked out from the ways above
      // A source that said it will wait longer than staleSec before its next reading gets that wait plus 30 s of slack.
      if (s.status === 'ok' && now - s.last > Math.max(staleMs, (s.expectMs || 0) + 30e3)) { s.status = 'error'; s.since = now; s.note = `Nothing new for ${Math.round((now - s.last) / 1000)} seconds`; }
    }
    // A link whose reader has gone quiet is not known (never a made-up zero), and is known again at its next reading. The wait is the one that turns the source to "Nothing new".
    const routerWait = Math.max(0, ...STATE_WAYS.map((id) => this.wayExpect.get(id) || 0));
    for (const id of ['pc', 'router', 'gwwifi']) {
      const k = this.link[id]; if (!k.known) continue;
      const expect = k.src === 'router' ? routerWait : (this.sources.get(k.src)?.expectMs || 0);
      if (now - k.at > Math.max(staleMs, expect + 30e3)) { k.known = false; k.down = 0; k.up = 0; }
    }
    for (const d of this.devices.values()) if (d.online && d.via !== 'self' && now - d.lastSeen > (d.via === 'gateway' && d.holdMs ? d.holdMs : ONLINE_MS)) { d.online = false; d.down = 0; d.up = 0; }

    const L = this.link;
    // When the gateway's own count of the internet is fresh (from its latest read), the internet figure is that count. Otherwise it is the sum of the ports, as before.
    const sp = this.split; const gwSrc = this.sources.get('gateway');
    const measured = Boolean(sp) && now - sp.at <= Math.max(staleMs, ((gwSrc && gwSrc.expectMs) || 0) + 30e3);
    if (measured) {
      L.internet.had = true;
      Object.assign(L.internet, { down: sp.down, up: sp.up, known: true, measured: true, byRouter: false, upWorkedOut: sp.upWorkedOut, upApprox: sp.upApprox });
      // The chart and the inside total only ever see a stated figure: a pending one is kept apart, as pendingRate.
      this.insideNow = { rate: sp.stated ? sp.inside : 0, from: sp.from, to: sp.to, known: sp.stated, pending: sp.pending, pendingRate: sp.pending ? sp.inside : 0 };
    } else {
      // Without a fresh split: while the gateway's own count is on, wait for one for a few passes. Then the sum of the ports, known only when every part is known.
      // A part is waited for only while a reader that can feed it is on: the probe or the gateway reader for this computer, the gateway reader (once it has said which port is the router's) or a router way for the cable, the gateway reader for its Wi-Fi.
      const gwOn = this.sources.get('gateway').status !== 'off'; const pcOn = this.sources.get('pc').status !== 'off';
      const waiting = gwOn && this.cfg.gateway?.broadband?.enabled === true && !this.bbGivenUp && this.noSplitRun <= WAIT_PASSES;
      const routerOwn = !this.cfg.gateway?.enabled && this.routerWanSeen; // the router's own numbers feed the cable only once an answer has had WAN counts
      const waited = { pc: pcOn || (gwOn && (!this.gwAnswered || this.pcPortSeen)), router: (gwOn && (!this.gwAnswered || this.routerPortSeen)) || routerOwn, gwwifi: gwOn };
      // In a house whose one box is the router, this computer is behind it: the router's own count of the internet already holds this computer's part.
      const single = !this.cfg.gateway?.enabled && layoutOf(this.cfg).box === 'asus'; const alone = single && routerOwn;
      const early = single && !routerOwn && now - this.startedAt < FIRST_COUNT_MS && STATE_WAYS.some((id) => ['ok', 'waiting'].includes(this.ways.get(id).state)); // the router is being read and has not answered yet: this computer alone is not counted as the house
      const ends = alone ? ['router'] : ['pc', 'router', 'gwwifi'];
      const whole = !waiting && !early && ends.every((id) => !waited[id] || L[id].known) && ends.some((id) => L[id].known);
      L.internet.down = whole ? ends.reduce((n, id) => n + L[id].down, 0) : 0;
      L.internet.up = whole ? ends.reduce((n, id) => n + L[id].up, 0) : 0;
      L.internet.known = whole; if (whole) L.internet.had = true;
      Object.assign(L.internet, { measured: whole && alone, byRouter: alone, upWorkedOut: false, upApprox: false });
      this.insideNow = { rate: 0, from: null, to: null, known: false, pending: false, pendingRate: 0 };
    }

    const today = dayKey(now);
    // A pass whose inside figure was over the margin once is held back for one pass (see this.held). The next pass decides where it goes.
    // A new day, like a restart, does not wait for it: what is held goes to "Out today" as not confirmed, so nothing is lost.
    if (this.held && today !== this.day) { this.totals.todayUp += this.held.up; this.held = null; this.totals.heldUp = 0; this.store.set(`totals:${this.day}`, this.totals); }
    if (this.held && !(measured && sp === this.held.sp)) { // a newer split, no split, or a split too old to use: the held pass is settled
      const h = this.held; this.held = null;
      if (measured && sp.stated && sp.at > h.sp.at) { this.totals.todayInside += h.inside; this.totals.todayUp += Math.max(0, h.up - h.inside); this.settleSteps(h.steps); } // confirmed: it was inside the house, and so were the chart's steps for it
      else this.totals.todayUp += h.up; // not confirmed (small, no split, or a late pass): the going-out was internet traffic after all, as first counted
    }
    const holding = measured && sp.pending && sp.upApprox; // going out holds inside traffic only when it is the ports' figure, not the gateway's own send count
    if (measured && sp.pending && !this.held) this.held = { sp, up: 0, inside: 0, steps: [] };
    if (today !== this.day) { this.day = today; this.usage = new Map(); this.totals = freshTotals(); this.store.prune(this.cfg.history.keepDays, now); }

    const slot = Math.floor(now / STEP_MS) * STEP_MS;
    const gap = Math.round((slot - this.histEnd) / STEP_MS); // steps since the last one in the history; 0 or less: this is the same step again
    const steps = Math.min(HIST, Math.max(1, gap));
    const dt = (steps * STEP_MS) / 1000;
    // The same step again (the first sample after a start, in the step the history was restored to) writes over the last value. Steps skipped before this one were never measured: null, not zero.
    // A link not measured yet in this run (known is false) leaves its step as it is: a saved reading stays, a step never measured stays null.
    const put = (h, down, up, known = true) => {
      if (gap <= 0) { if (known) { h.down[h.down.length - 1] = down; h.up[h.up.length - 1] = up; } return; }
      for (let i = 0; i < steps - (known ? 1 : 0); i++) { h.down.push(null); h.up.push(null); }
      if (known) { h.down.push(down); h.up.push(up); }
      h.down.splice(0, h.down.length - HIST); h.up.splice(0, h.up.length - HIST);
    };
    for (const id of LINKS) {
      put(this.hist[id], L[id].down, L[id].up, L[id].known);
      if (L[id].known) this.store.putSample(slot, id, L[id].down, L[id].up);
    }
    put(this.hist.inside, this.insideNow.rate, 0, measured); // not measured: the step is left as it is, like a link not known. A measured split with a figure too small to state is a real zero.
    // the inside figure is kept on disk only while it is measured
    if (measured && this.insideNow.known) this.store.putSample(slot, 'inside', this.insideNow.rate, 0);
    this.histEnd = slot;
    const add = Math.min(dt, 30);
    if (L.internet.known) this.totals.todayDown += L.internet.down * add; // what came in is measured, so it is counted at once
    if (holding) this.held.up += L.internet.up * add; else if (L.internet.known) this.totals.todayUp += L.internet.up * add;
    if (measured && sp.pending) {
      this.held.inside += sp.inside * add;
      // What this step's chart point holds, so a confirmed pass can move the inside part to where it belongs. The same step written again replaces its entry.
      const step = { slot, down: L.internet.down, up: L.internet.up, inside: sp.inside, held: holding };
      const at = this.held.steps.findIndex((x) => x.slot === slot);
      if (at >= 0) this.held.steps[at] = step; else this.held.steps.push(step);
    }
    this.totals.heldUp = this.held ? this.held.up : 0; // saved with the day, so a restart folds it into "Out today" (see the constructor)
    if (L.internet.measured) { this.totals.todayInside += this.insideNow.rate * add; this.totals.measuredSec += add; } else if (L.internet.known) { this.totals.portsSec += add; if (this.readsHouse()) this.totals.house = true; } // saved with the day: after a restart, or with the gateway switched off since, it was still the house that was counted
    if (L.internet.known && L.internet.down > this.totals.peakDown) { this.totals.peakDown = L.internet.down; this.totals.peakAt = now; }
    this.store.set(`totals:${this.day}`, this.totals);

    const heavy = (this.cfg.alerts.heavyUploadMbps || 20) * 125000;
    const minute = Math.floor(now / MIN_MS) * MIN_MS;
    // One-minute averages per device, written only for minutes with real traffic, so 30 days of history stays small.
    const track = (id, down, up) => {
      let m = this.devMin.get(id);
      if (m && m.slot !== minute) { this.flushMinute(id, m); m = null; }
      if (!m) { m = { slot: minute, n: 0, down: 0, up: 0 }; this.devMin.set(id, m); }
      m.n++; m.down += down; m.up += up;
    };
    // The heavy-upload check counts `check` (default: the whole upload). For the PC it can be the upload to the internet only: see pcCheck.
    const bump = (id, down, up, check = up, basis = null) => {
      const u = this.usage.get(id) || { down: 0, up: 0 };
      u.down += down * add; u.up += up * add; this.usage.set(id, u);
      if (down || up) this.store.putUsage(this.day, id, u.down, u.up);
      if (basis) this.heavyBasis.set(id, basis); else this.heavyBasis.delete(id);
      if (check > heavy) { if (!this.heavySince.has(id)) this.heavySince.set(id, now); } else this.heavySince.delete(id);
    };
    for (const d of this.devices.values()) {
      d.spark.push(d.down + d.up); if (d.spark.length > 30) d.spark.shift();
      bump(d.id, d.online ? d.down : 0, d.online ? d.up : 0);
      if (d.via === 'gateway' || d.hasRate) track(d.id, d.online ? d.down : 0, d.online ? d.up : 0);
      if (d.dirty) { this.store.putDevice(d); d.dirty = false; }
    }
    if (this.pc) { this.pcSpark = this.pcSpark || []; this.pcSpark.push(this.pc.down + this.pc.up); if (this.pcSpark.length > 30) this.pcSpark.shift(); bump('d-pc', L.pc.down, L.pc.up, ...this.pcCheck(L, now)); }
  }

  /** True for a link that is not known now but was read before (its reader has gone quiet, or the figure is waiting again), as against one not read yet. */
  quiet(id) { const k = this.link[id]; return !k.known && (id === 'internet' ? k.had === true : k.at != null); }
  /** What the router's cable says about itself, true for each way it can be not known. */
  routerNote() {
    const k = this.link.router;
    if (k.known) return k.src === 'router' ? "Measured from the router's own numbers" : 'Measured on the gateway port the router is plugged into';
    if (this.quiet('router')) {
      if (k.src === 'router') return 'The router has not given its numbers lately, so there is no reading right now';
      return this.sources.get('gateway').status === 'ok' ? "The gateway is answering, but the port the router is plugged into is not live or not found, so there is no reading right now" : 'The gateway has not answered lately, so there is no reading right now';
    }
    if (this.sources.get('gateway').status !== 'off') return this.gwAnswered && !this.routerPortSeen ? 'The gateway reader has answered, but none of its ports is the one the router is plugged into' : 'Waiting for the gateway reader to find the router port';
    if (!this.cfg.gateway?.enabled && STATE_WAYS.some((id) => this.ways.get(id).state !== 'off')) return "The router has not given its internet counts, so the cable to it is not measured";
    return 'The gateway is not being read, so the cable to the router is not measured';
  }
  /** What the internet figure says when it is not known: which reader it is waiting for. */
  internetNote() {
    if (this.link.internet.known && partsOf(this.cfg).gateway === 'none') return 'Only this computer is measured, not the rest of the house.';
    if (this.link.internet.known) return 'Everything passing through the gateway that this app can see';
    const gwOn = this.sources.get('gateway').status !== 'off';
    if (gwOn && !this.gwAnswered) return 'Waiting for the gateway reader. Without it only this computer is seen, not the house.';
    if (this.quiet('pc') || this.quiet('router') || this.quiet('gwwifi')) return 'A reader has gone quiet, so there is no reading right now.';
    if (gwOn && this.cfg.gateway?.broadband?.enabled === true && !this.bbGivenUp && this.noSplitRun <= WAIT_PASSES) return "Waiting for the gateway's count of what came in from the internet.";
    return 'Waiting for every reader to give a first reading.';
  }

  /**
   * A pending pass was confirmed as traffic inside the house: the chart's steps for it are corrected, in memory and in the store. Going out becomes what is left
   * after the inside part (not below zero) when the figure had held it, and the inside line gets the inside figure. Coming in is not touched. A step that has
   * left the kept history is skipped. Called before the current step is written, so this.histEnd is the newest step in the history.
   */
  settleSteps(steps) {
    for (const st of steps) {
      const i = this.hist.internet.down.length - 1 - Math.round((this.histEnd - st.slot) / STEP_MS);
      if (i < 0 || i >= this.hist.internet.down.length) continue;
      if (st.held) { const up = Math.max(0, st.up - st.inside); this.hist.internet.up[i] = up; this.store.putSample(st.slot, 'internet', st.down, up); }
      this.hist.inside.down[i] = st.inside; this.store.putSample(st.slot, 'inside', st.inside, 0);
    }
  }

  /**
   * What the heavy-upload check counts for the PC: its upload without the traffic that stayed inside the house, when the monitor can tell.
   * Returns [figure, basis]; basis is null when the whole upload is counted, as before.
   * The split names the ends of the inside traffic loosely (the port that uploads most), so who sent it is not taken from that. Only the part
   * that no other gateway port could have sent is taken off: inside minus what the other ports uploaded in the same gateway read, never below zero.
   * Two figures are compared, and the larger is kept. s is the PC's latest reading, which is quick but swings. sp.pcUp is its upload in the same
   * gateway read as the inside figure, a one-minute average: like for like, so it does not dip when a swinging stream dips. The quick one starts the
   * clock early and the averaged one keeps it from starting over in every trough. The result is never below s minus off, so nothing new is hidden.
   * That errs toward showing the card. Used only when the internet figure is measured and the split is at most INSIDE_FRESH_MS old;
   * a pending figure counts the same way as a stated one. L.pc.up may be the PC's own adapter reading or the gateway's count for its port.
   */
  pcCheck(L, now) {
    const s = L.pc.up; const sp = this.split;
    if (L.internet.measured === true && L.internet.byRouter) return L.internet.up < s ? [L.internet.up, { up: L.internet.up }] : [s, null]; // the router counts what leaves the house: this computer cannot have sent more than that to the internet
    if (L.internet.measured !== true || !sp || !(sp.stated || sp.pending) || now - sp.at > INSIDE_FRESH_MS) return [s, null];
    const off = Math.max(0, sp.inside - sp.othersUp);
    if (off <= 0) return [s, null];
    const up = Math.max(0, s - off, sp.pcUp - off);
    return [up, { up }];
  }

  /** Whether a name or an icon can be kept for this id: this computer, a device a reader has seen, one the last look remembers, or one only the live log has heard. */
  knows(id) {
    return id === 'd-pc' || this.heard.has(id) || [...this.devices.values()].some((d) => d.id === id) || Boolean(this.look && this.look.devices.some((r) => r.id === id));
  }

  rename(id, name) {
    const clean = cleanText(name, 40) || ''; // a typed name is cleaned like a name a device gave itself, so it cannot carry hidden or control characters to a terminal or an AI helper
    if (clean) this.names.set(id, clean); else this.names.delete(id);
    this.store.setName(id, clean || null);
  }

  /**
   * Dismisses a card. At most ACK_MAX ids are kept, in memory and saved; the oldest go first, so a flood of made-up ids cannot grow it.
   * The one card for several new devices dismisses each device on it, as that device's own card would. If that card is not there as the page drew it
   * (a device joined or was named since), nothing is dismissed: the next look at the page shows the card as it is now.
   */
  ack(id) {
    const k = String(id);
    const ids = /^new:(up|down):/.test(k) ? (this.snapshot().alerts.find((a) => a.id === k)?.devices || []).map((d) => `new:${d}`) : [k];
    for (const x of ids) { this.acks.delete(x); this.acks.add(x); }
    while (this.acks.size > ACK_MAX) this.acks.delete(this.acks.values().next().value);
    this.store.set('acks', [...this.acks]);
  }
  /** Brings a dismissed card back. */
  unack(id) { this.acks.delete(String(id)); this.store.set('acks', [...this.acks]); }

  /** The icon a person picked for a device. Anything not on the list goes back to guessing from the name. */
  setKind(id, kind) {
    if (DEVICE_KINDS.includes(kind) && kind !== 'unknown') this.kinds.set(id, kind); else this.kinds.delete(id);
    this.store.set('kinds', Object.fromEntries(this.kinds));
  }

  /**
   * Marks a device as one the stream is watched on, or takes the mark off. At most WATCH_MAX are kept; the oldest mark goes first.
   * The marks are for the sessions with no name in the host's log. With `who`, a name it paired a device under, the mark is for that name.
   */
  setWatch(id, on, who = null) {
    const k = String(id); const ids = (who ? this.watchedOn(who) : [...this.watch]).filter((x) => x !== k).concat(on ? k : []).slice(-WATCH_MAX);
    if (who) { this.watchers.set(who, ids); this.store.set('watchers', Object.fromEntries(this.watchers)); } else { this.watch = new Set(ids); this.store.set('watch', ids); }
  }
  /**
   * The devices a stream was watched on, from the name the streaming host paired the watching one under: what a person said of
   * that name, else the one device whose own name fits it ("TV" and "Den TV"), else none: the page then asks. Two devices that
   * fit settle nothing, and neither does a part of a name that fits another device than the ones a person marked.
   */
  watchedOn(who) {
    if (this.watchers.has(who)) return this.watchers.get(who);
    const words = (s) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `; const name = words(who); if (!name.trim()) return []; // nothing but signs: every name like it would look the same
    const all = [...this.devices.values()].filter((d) => !d.self && !this.ownMacs.has(d.mac)).map((d) => ({ id: d.id, name: this.nameOf(d) })).filter((d) => d.name !== 'Unnamed device').map((d) => ({ id: d.id, name: words(d.name) }));
    const same = all.filter((d) => d.name === name); const fit = same.length ? same : all.filter((d) => d.name.includes(name) || name.includes(d.name));
    return fit.length === 1 && (same.length || !this.watch.size || this.watch.has(fit[0].id)) ? [fit[0].id] : [];
  }
  /**
   * What the readers last said of each device that is online: when, and its signal and Wi-Fi link speed, or that it is on a cable.
   * Nothing is asked for this: it is what the last reading of the router or the gateway already held.
   * A figure that reading did not give is null: the device list keeps showing the last one given, but here an old figure would be told as a new reading.
   */
  signals() {
    return [...this.devices.values()].filter((d) => d.online && d.lastSeen > 0 && !d.self && !this.ownMacs.has(d.mac)).slice(0, MAX_LOOK)
      .map((d) => ({ id: d.id, at: d.lastSeen, wired: d.conn === 'Wired', rssi: d.rssiAt === d.lastSeen ? d.rssi ?? null : null, linkMbps: d.linkAt === d.lastSeen ? d.linkDownMbps ?? null : null }));
  }

  flushMinute(id, m) {
    if (m.n && (m.down + m.up) / m.n >= QUIET_BPS) this.store.putSample(m.slot, `dev:${id}`, m.down / m.n, m.up / m.n);
  }
  /** Writes the minutes still being averaged. Called when the app stops. */
  flush() { this.saveLook(this.clock(), true); this.saveHeard(this.clock(), true); /* a clean stop writes the look, facts included, whatever the minute says */ for (const [id, m] of this.devMin) this.flushMinute(id, m); this.devMin.clear(); }

  /** Alert settings changed on the page. Only what differs from the config is saved. */
  setSettings(patch) {
    this.settings = patch && patch.reset ? mergeSettings(this.baseSettings, {}) : mergeSettings(this.settings, patch);
    this.store.set('settings', this.settings);
    this.applySettings();
    return this.settings;
  }
  applySettings() {
    const s = this.settings; const a = this.cfg.alerts;
    a.heavyUploadMbps = s.heavyUploadMbps; a.heavyUploadMinutes = s.heavyUploadMinutes; a.staleSec = s.staleSec;
    a.off = Object.fromEntries(Object.entries(s.rules).filter(([, on]) => !on).map(([k]) => [k, true]));
    this.cfg.pc.expectedLinkMbps = s.expectedLinkMbps;
  }

  // ---------- the picture ----------

  /**
   * While no reader that lists devices is ok: the devices of the last full look, marked stale (not online, not offline), each with the time of
   * that look. A device seen online some other way keeps its live entry. One that was only known from the history, or was left offline by a reader
   * that stopped, is replaced by its remembered entry. What the live log has heard (the heard list) is attached as `heard` to a remembered device when it is
   * newer than the look, for the page to word as not checked. A device only the live log has heard is added as its own stale entry (`heardOnly`),
   * with no rates, no totals and no look time. None of this counts a device online or offline, and none of it makes an event or an alert.
   */
  withRemembered(devices, now = this.clock()) {
    const look = this.look; const at = look ? look.at : null;
    if ((!look || !look.devices.length) && !this.heard.size) return devices;
    const heardNote = (id) => { const h = this.heard.get(id); return h && (at == null || h.last.ts > at) ? { kind: h.last.kind, ts: h.last.ts, band: h.last.band } : null; };
    const remembered = new Map(look ? look.devices.filter((r) => !this.ownMacs.has(macOfId(r.id))).map((r) => [r.id, r]) : []);
    const kept = devices.filter((d) => d.online || !remembered.has(d.id));
    const live = new Set(kept.map((d) => d.id));
    const old = new Map(devices.map((d) => [d.id, d]));
    for (const r of remembered.values()) {
      if (live.has(r.id)) continue;
      const mac = macOfId(r.id); const was = old.get(r.id);
      const name = this.names.get(r.id) || r.name;
      const named = this.names.has(r.id);
      const heard = heardNote(r.id);
      kept.push({
        id: r.id, mac, name, listed: r.name, named, kind: this.kinds.get(r.id) || r.kind, floor: 'up', via: 'router', conn: r.conn, rssi: r.rssi, signal: signalWord(r.rssi), ip: null, online: false,
        stale: true, lastLook: at, down: 0, up: 0, hasRate: false, ...this.todayOf(r.id), spark: [], firstSeen: was ? was.firstSeen : at, lastSeen: at,
        isNew: false, privateMac: isRandomMac(mac), linkBps: null, talking: [], wifiNumber: r.wifiNumber, linkDownMbps: r.linkDownMbps, linkUpMbps: r.linkUpMbps,
        guest: false, multiLink: false, maker: null, ...(heard ? { heard } : {}),
      });
    }
    const shownIds = new Set(kept.filter((d) => d.online || d.stale).map((d) => d.id));
    const extra = []; const own = new Map(); // devices the gateway knows keep their own entry; they only get the note
    for (const h of this.heard.values()) {
      if (now - h.lastAt > HEARD_KEEP_MS) continue;
      if (shownIds.has(h.id) || remembered.has(h.id)) continue;
      const mac = macOfId(h.id);
      const raw = this.devices.get(mac);
      // A device saved before `via` was kept has none, and is treated as on the router on purpose: in the house the router's devices saved before this are never read by the router again
      // in day-to-day running, so they would otherwise never show as heard. A real line for such a device means it is on the router; a forged one only makes an entry that says "not checked" and takes the device out of the offline count
      // until the gateway sees it again, and the gap closes by itself the first time the gateway sees the device again (it then has `via` 'gateway').
      if (raw && raw.via && raw.via !== 'router') { own.set(h.id, { kind: h.last.kind, ts: h.last.ts, band: h.last.band }); continue; }
      if (this.devices.get(mac)?.self || this.ownMacs.has(mac)) continue; // this computer's own adapter, when the monitor knows it, is not one of the house's devices
      const name = this.nameForMac(mac, true) || 'Unnamed device';
      extra.push({
        id: h.id, mac, name, listed: this.listedForMac(mac, true) || 'Unnamed device', named: this.names.has(h.id), kind: this.kinds.get(h.id) || guessKind(name), floor: 'up', via: 'router', conn: h.wifi ? 'Wi-Fi' : null, rssi: null, signal: signalWord(null), ip: null, online: false,
        stale: true, heardOnly: true, lastLook: null, down: 0, up: 0, hasRate: false, todayDown: null, todayUp: null, spark: [], firstSeen: h.firstAt, lastSeen: h.lastAt,
        isNew: false, privateMac: isRandomMac(mac), linkBps: null, talking: [], wifiNumber: null, linkDownMbps: null, linkUpMbps: null,
        guest: false, multiLink: false, maker: null, heard: { kind: h.last.kind, ts: h.last.ts, band: h.last.band },
      });
    }
    const noted = kept.map((d) => (own.has(d.id) && !d.stale && d.heard === undefined && own.get(d.id).ts > d.lastSeen ? { ...d, heard: own.get(d.id) } : d));
    if (!extra.length) return noted;
    const gone = new Set(extra.map((d) => d.id)); // a device the router side knew and left offline in the history is shown once, as the heard one
    return noted.filter((d) => !gone.has(d.id)).concat(extra);
  }

  /** What a remembered device was measured at today, kept with its remembered entry; null when it was not measured (never a zero made up). Its speed stays not known. */
  todayOf(id) {
    const u = this.usage.get(id);
    return u && (u.down || u.up) ? { todayDown: Math.round(u.down), todayUp: Math.round(u.up) } : { todayDown: null, todayUp: null };
  }
  /** Whether this device id is one of this computer's own adapters, as far as the probe has said. */
  ownId(id) { return typeof id === 'string' && id.startsWith('m-') && this.ownMacs.has(macOfId(id)); }

  snapshot(now = this.clock()) {
    const cfg = this.cfg;
    // A first-time event for this computer's own adapter is not shown: the readers can list it before the first probe sample says whose it is. The event stays saved.
    const shownEvents = this.events.filter((e) => !(e.kind === 'new-device' && this.ownId(e.device)));
    const devices = [];
    const pcRow = Boolean(this.pc) || this.link.pc.known || this.link.pc.at != null; // once this computer's link has been read at all, its row stays
    const oneBox = partsOf(cfg).gateway === 'none';
    for (const d of this.devices.values()) {
      if (d.self && oneBox && pcRow) continue; // the one box lists this computer too: it has its own row below
      if (!d.online && this.ownMacs.has(d.mac)) continue; // this computer's own adapter, when it is not online, is not one of the house's devices: not offline, not remembered
      const name = this.nameOf(d);
      const u = this.usage.get(d.id) || { down: 0, up: 0 };
      const fresh = !d.baseline && now - d.firstSeen < 86400e3 && !this.names.has(d.id);
      const measured = d.via === 'gateway' || Boolean(d.hasRate); // the router keeps no byte count for devices cabled into it
      devices.push({
        id: d.id, mac: d.mac, name, listed: this.nameOf(d, false), named: this.names.has(d.id), kind: this.kinds.get(d.id) || guessKind(name), floor: d.via === 'router' ? 'up' : 'down', via: d.via || 'gateway',
        conn: d.conn || 'Wi-Fi', rssi: d.rssi ?? null, signal: signalWord(d.rssi), ip: d.ip || null, online: d.online,
        down: d.online ? d.down : 0, up: d.online ? d.up : 0, hasRate: measured,
        todayDown: measured || u.down ? Math.round(u.down) : null, todayUp: measured || u.up ? Math.round(u.up) : null, spark: measured ? d.spark.slice() : [], firstSeen: d.firstSeen, lastSeen: d.lastSeen,
        isNew: fresh && !d.self && !this.acks.has(`new:${d.id}`), privateMac: isRandomMac(d.mac), ...(d.self ? { self: true } : {}), linkBps: null, talking: this.talkingOf(d.talking),
        wifiNumber: d.wifiNumber ?? null, linkDownMbps: d.linkDownMbps ?? null, linkUpMbps: d.linkUpMbps ?? null, guest: d.guest === true, multiLink: d.multiLink === true, maker: d.maker || null,
      });
    }
    if (pcRow) {
      const u = this.usage.get('d-pc') || { down: 0, up: 0 };
      // In a one-box house the router says how this computer is connected: the adapter with the address in use, else the one it saw last.
      const own = oneBox ? [...this.devices.values()].filter((d) => d.self).sort((a, b) => b.lastSeen - a.lastSeen) : [];
      const seat = own.find((d) => d.ip && d.ip === this.pc?.nic?.ip) || own[0]; const air = seat && seat.conn !== 'Wired' ? seat : null;
      const top = this.programs[0];
      devices.push({
        id: 'd-pc', mac: null, name: this.names.get('d-pc') || (this.hn.pc === houseNames().pc && this.pc?.host) || nameLabel(this.cfg.house, 'pc'), kind: this.kinds.get('d-pc') || 'pc', ...(oneBox ? { floor: 'up', via: 'router' } : { floor: 'down', via: 'gateway' }), conn: air ? air.conn || 'Wi-Fi' : 'Wired', rssi: air && air.online ? air.rssi ?? null : null, signal: air && air.online ? signalWord(air.rssi) : null,
        ...(air && air.online ? { wifiNumber: air.wifiNumber ?? null, linkDownMbps: air.linkDownMbps ?? null, linkUpMbps: air.linkUpMbps ?? null, guest: air.guest === true, multiLink: air.multiLink === true } : {}),
        ip: this.pc?.nic?.ip || null, online: true, ...(this.quiet('pc') ? { quiet: true } : {}), down: this.link.pc.down, up: this.link.pc.up, hasRate: this.link.pc.known,
        todayDown: Math.round(u.down), todayUp: Math.round(u.up), spark: (this.pcSpark || []).slice(), firstSeen: this.store.get('firstStart'), lastSeen: now, isNew: false, privateMac: false,
        linkBps: this.link.pc.linkBps, topProgram: top ? top.label : null,
        talking: labelTalking(this.programs.flatMap((p) => p.remotes.filter((r) => !r.inside).map((r) => ({ host: r.host, what: r.what }))), this.namer).slice(0, 8),
      });
    }
    const byBusy = (a, b) => Number(b.online) - Number(a.online) || (b.down + b.up) - (a.down + a.up) || a.name.localeCompare(b.name);
    devices.sort(byBusy);
    // The names are finished over everything the page will show, before the alerts and the events are worded, so a twin reads the same everywhere.
    // The order of twins goes by when the monitor first saw each one, which does not change with how a device is being shown.
    const listing = this.listing();
    const shown = listing ? devices : this.withRemembered(devices, now);
    const labels = labelDevices(shown, { since: (d) => (d.mac ? this.devices.get(d.mac)?.firstSeen ?? null : null) });
    const finished = new Map(shown.map((d) => [d.id, d]));
    for (const d of devices) { // a device that is shown as its remembered entry is still in this list for the alerts
      const s = finished.get(d.id);
      if (s && s !== d) { d.name = s.name; if (s.named) d.named = true; else delete d.named; if (s.needsName) d.needsName = true; }
      delete d.listed;
    }
    if (!listing) shown.sort(byBusy);

    const note = {
      internet: this.link.internet.measured ? (this.link.internet.byRouter ? `What the ${this.hn.router} counts as coming in from the internet. Traffic between devices in the house is not in it.` : this.insideNow.known ? "What the gateway counts as coming in from the internet. Traffic between devices in the house is not in it." : this.insideNow.pending ? "What the gateway counts as coming in from the internet. Going out may include traffic between devices in the house. The next reading will tell." : "What the gateway counts as coming in from the internet. Small amounts of traffic between devices in the house cannot be told apart.") : this.internetNote(),
      pc: this.link.pc.src === 'gateway' ? `Measured on the gateway's port for ${this.hn.pc}` : this.pc ? `Measured on ${this.hn.pc}'s own adapter` : `Measured on the gateway's port for ${this.hn.pc}`,
      router: this.routerNote(),
      gwwifi: "Devices on the gateway's own Wi-Fi",
    };
    const label = { internet: this.link.internet.measured || oneBox ? 'Internet' : 'Through the gateway', pc: nameLabel(this.cfg.house, 'pc'), router: oneBox ? `The ${this.hn.router}'s internet cable` : `Cable to the ${this.hn.router}`, gwwifi: 'Gateway Wi-Fi' };
    const links = LINKS.map((id) => ({
      id, label: label[id], ...(id === 'internet' ? { measured: this.link.internet.measured === true } : {}), linkBps: this.link[id].linkBps, note: note[id], known: this.link[id].known, ...(this.quiet(id) ? { quiet: true } : {}), down: this.link[id].down, up: this.link[id].up,
      spark: this.hist[id].down.slice(-30), sparkUp: this.hist[id].up.slice(-30),
    }));

    const sources = [...this.sources.values()].map((s) => ({ id: s.id, label: s.label, status: s.status, note: s.note, since: s.since || null, ...(s.mode ? { mode: s.mode } : {}), ...(s.by ? { by: s.by } : {}), ...(s.chosen && s.status === 'off' ? { chosen: true } : {}) }));
    // Believed events first; the live log's unverified ones fill what is left and never push a believed one off the page.
    const live = shownEvents.filter((e) => e.unverified); const sure = shownEvents.filter((e) => !e.unverified);
    const takeSure = Math.min(sure.length, SHOWN_EVENTS - Math.min(live.length, SHOWN_UNVERIFIED));
    const events = [...sure.slice(0, takeSure), ...live.slice(0, SHOWN_EVENTS - takeSure)].sort((a, b) => b.ts - a.ts).map((e) => this.view(e, labels));
    const pc = { nic: this.pc?.nic || null, down: this.link.pc.down, up: this.link.pc.up };
    // The router's own reading of its internet link counts for the alerts only while it is read, or from a look under a day old, and then with when it was read.
    const fresh = !this.listing() && this.look && this.look.facts && now - this.look.at < FACTS_FRESH_MS;
    const routerForAlerts = this.listing() ? this.router : { ...this.router, wan: fresh && this.look.facts.wan ? this.look.facts.wan : null, wanAt: fresh && this.look.facts.wan ? this.look.at : null, wanDated: Boolean(fresh && this.look.facts.wan && now - this.look.at > DATED_MS) };
    const alerts = buildAlerts({ now, devices, events: shownEvents, pc, router: routerForAlerts, sources, cfg, heavySince: this.heavySince, heavyBasis: this.heavyBasis })
      .map((a) => ({ ...a, acked: this.acks.has(a.id) }));
    // The alerts above were worked out from the devices as they are today, without the remembered ones.

    // While the router is not being read, its own figures are not given as current: they come back under lastFacts, from the last look, with that look's time.
    const routerNow = listing ? this.router : { ...this.router, cpuPct: null, memPct: null, uptimeDays: null, wan: null, firmware: undefined };
    // The processor, memory, running time and internet link are true only for the moment they were read, so they stay only for a look under a day old. Firmware stays.
    let lastFacts = null;
    if (!listing && this.look && this.look.facts) {
      const { firmware, ...moment } = this.look.facts;
      lastFacts = now - this.look.at < FACTS_FRESH_MS ? { ...moment, ...(firmware ? { firmware } : {}) } : firmware ? { firmware } : null;
    }

    const lookOwn = this.look ? this.look.devices.filter((r) => this.ownMacs.has(macOfId(r.id))).length : 0; // a look saved earlier may hold this computer's own adapter: it is not shown or counted
    const snap = {
      ts: now, mode: 'live', title: cfg.title, floors: { up: cfg.floors.up.toLowerCase(), down: cfg.floors.down.toLowerCase() }, names: { ...this.hn }, watch: [...this.watch],
      sources, links, history: { stepSec: STEP_MS / 1000, end: this.histEnd, series: this.hist },
      devices: shown, programs: this.namer ? this.programs.map((p) => ({ ...p, remotes: p.remotes.map((r) => (r.inside ? r : { ...r, host: this.namer.name(r.host) || r.host })) })) : this.programs, pc, router: { ...routerNow, ...(lastFacts ? { lastFacts } : {}), listing, heardDevices: shown.filter((d) => d.heardOnly).length, lastLook: this.look ? this.look.at : null, lastLookDevices: this.look ? this.look.listed - lookOwn : null, lastLookShown: this.look ? this.look.devices.length - lookOwn : null, wifiNumbers: this.wifiNumbersSeen(), bands: this.bands(), ways: [...this.ways.values()].map((w) => ({ ...w, lastAt: this.heardOf(w, now) })) }, gatewayPorts: this.gatewayPorts.map((p) => this.portView(p)),
      events, alerts, settings: { ...this.settings, rules: { ...this.settings.rules } }, totals: this.totalsView(),
      internet: this.internetView(), parts: partsOf(cfg),
      features: { ask: !(cfg.features && cfg.features.ask === false), savedLog: !(cfg.features && cfg.features.savedLog === false) },
    };
    snap.routerGap = routerGap(snap);
    snap.brief = makeBrief(snap);
    return snap;
  }
}
