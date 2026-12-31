// Wires the readers to the Monitor, and offers the same small interface in demo mode.
import { createNamer } from './names.js';
import { isPrivateIp, isRouterAddress, isHouseAddress, houseNames, inHouseWords } from './util.js';
import { join, isAbsolute } from 'node:path';
import { existsSync, renameSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Monitor, CHART_LINKS } from './monitor.js';
import { dayKey } from './alerts.js';
import { Store } from './store.js';
import { PcSource } from './sources/pc.js';
import { GatewaySource } from './sources/gateway.js';
import { RouterWebSource } from './sources/router-http.js';
import { openGuard } from './router-guard.js';
import { RouterSshSource } from './sources/router-ssh.js';
import { readBundle } from './sources/router-bundle.js';
import { SyslogSource } from './sources/syslog-udp.js';
import { parseLog } from './sources/router-log.js';
import { createDemo } from './sources/demo.js';
import { answer, briefText, makeBrief, overnightLine, lastNight, isMorning } from './analyst.js';
import { askClaude, loadSdk } from './ask-claude.js';
import { readClaudeUsage, createUsageKeeper } from './claude-usage.js';
import { createPingTail, pingReport } from './ping-log.js';
import { pingTargetOk, launchPingLog } from './ping-keep.js';
import { wifiDrops } from './wifi-drops.js';
import { createStreamTail, streamReport, READ_MS, LEFT_MS, NEAR_MS, BUSY_MS } from './stream-report.js';
import { whatThen, THEN_SPAN_MS } from './then.js';
import { Limiter } from './auth.js';
import { isPushKey, PUSH_KEY_NAME, gatewayProblem, webProblem, routerSide, routerSideProblem, NO_ROUTER_SIDE, TWO_ROUTER_SIDES, pickGateway, gatewayCandidates, ownNetworks, OLD_SYSLOG_BIND, pushOptions, senderProblem, senderOf, senderNote, listenAddressFor, pushPortProblem } from './config.js';
import { startPushListener } from './ingest-server.js';
import { relayProblem, readRelay, sendRelay } from './relay.js';
import { CODE_FILE, readCode, installCode } from './code-bundle.js';
import { sealPush, openPush } from './push-crypto.js';
import { bucketHistory, deviceBuckets, lastDays } from './tools.js';
import { coverage } from './coverage.js';
import { readSecret, hasSecret, secretStamp } from './secrets.js';
import { createFootprint } from './footprint.js';
import { releaseFile } from './release-file.js';

// The router script posts once a minute at most and doubles its wait after a failed post (60, 120, 240 ... seconds).
// So the gap the feed may leave is three times its pace: one lost post (a gap of three minutes) is not a stopped feed.
const PUSH_EXPECT_MS = 3 * 60e3;
// While the feed's listener is not up, it is tried again this slowly, one try at a time.
const PUSH_RETRY_MS = 60e3;
const CODE_FRESH_SEC = 300; // a handed-over copy of the program is taken only this soon after it was sealed
const SECOND_PC = 'the second PC'; // what a PC that passes the router's numbers on is called when it gave no name of its own
// An imported log line dated later than now plus this is left out: the router's clock may be a little ahead of this computer's, no more.
const IMPORT_FUTURE_MS = 10 * 60e3;
const LOG_RETRY_MS = 60e3; // the live log's listener is tried again this often until it opens
const LONG_CLOSED_MS = 10 * 60e3; // listeners closed this long for want of an address say the router may still be sending
const STILL_SENDING = "The router may still be sending to the address this computer had on its network. If the PC is staying off that network, clear the router's remote log field and stop the push script.";
const TWO_WAYS_OUT = "This computer has two connections and the router's address is not set yet, so the monitor is not guessing which one leads to the gateway. Set gateway.host, or set the router's address with netmon setup.";
const SSH_NOT_HOUSE = "The router's address in the settings is not a house address, so the monitor will not connect to it over SSH.";

const plain = (e) => String(e && e.message ? e.message : e).split('\n')[0].slice(0, 200);
// The same, with any address taken out, for notes about the router log, whose sender must never reach the page.
// IPv6 first (full, compressed, bracketed, with a %zone, or with a dotted quad on the end, as in ::ffff:192.0.2.7), then IPv4.
// No word-boundary conditions, so letters, digits, _ or : next to an address cannot hide it; a port directly after an address goes too.
// It may also take a clock time like 12:30:45; that is the safe side.
const IPV6 = /\[?[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,}(?:\.\d{1,3}){0,3}(?:%[\w.-]+)?\]?(?::\d+)?/g;
const IPV4 = /\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?/g;
const plainNoAddress = (e) => plain(e).replace(IPV6, 'an address').replace(IPV4, 'an address');

/**
 * The live app. Nothing here starts until start() is called.
 * networks and houseAddress are for tests only, which admit the stand-in router's 127.0.0.1 with them; no setting reaches them.
 * pushListener starts the router's feed; only a test passes its own, with the same arguments and the same answer.
 * webReader and syslogListener build the admin-page reader and the live log from the one options object each would get; only a test passes its own.
 * stopWaitMs is the longest stop() waits for the SSH reader to end; after that the app closes anyway. No other reader has a time limit.
 * linkEveryMs is how often the app looks at this computer's own addresses (no network traffic) and brings the readers and listeners in line.
 */
export function createApp({ config, store = null, now = Date.now, sources = {}, secrets = null, networks = ownNetworks, houseAddress = isRouterAddress, pushListener = startPushListener, webReader = (options) => new RouterWebSource(options), relaySend = sendRelay, relayAddress = isHouseAddress, codeInstall = installCode, codeRoot = fileURLToPath(new URL('..', import.meta.url)), syslogListener = (options) => new SyslogSource(options), linkEveryMs = 60000, stopWaitMs = 10000, autostart = null }) {
  // Saved sign-ins. Tests hand in their own reader, so they never set environment variables for secrets.
  if (secrets && typeof secrets.read !== 'function') throw new TypeError('The reader for saved sign-ins must have a read function.');
  const vault = secrets || { read: (name) => readSecret(config.home, name), has: (name) => hasSecret(config.home, name), stamp: (name) => secretStamp(config.home, name) };
  const haveSecret = (name) => (typeof vault.has === 'function' ? vault.has(name) : vault.read(name) != null);
  const db = store || new Store(join(config.home, 'history.db'));
  // With look-ups off the namer still shows who holds an address block, which needs no question to anyone.
  const lookups = !(config.names && config.names.reverseLookup === false);
  const namer = sources.namer || createNamer({ now, reverseLookup: lookups, perMinute: Math.max(1, Number(config.names && config.names.perMinute) || 1) });
  const monitor = new Monitor({ config, store: db, now, namer });
  const running = []; let timer = null; let namesTimer = null; let prevPushCpu = null;
  let pushWhy = null; // the sentence on what proves a post is the router's, kept on the push way's note while it runs
  let pushRetry = null; let logRetry = null; let stopped = false;
  let pushHandle = null; let feedSince = { push: null, syslog: null }; let syslogSource = null; // what the quiet-feed notes read
  let webSource = null; // the router's admin-page reader, once it runs; pauseRouter lets go of its seat
  let linkTimer = null; let linking = false;
  let pingTail = null; let pingTimer = null; let pingStart = null; let lineKept = { at: 0, report: null }; // the internet report card, from a ping log this computer keeps
  let streamTail = null; let streamTimer = null; let streamKept = { at: -Infinity, report: null }; // the stream report card, from the log the streaming host on this computer keeps
  let usage = null; let usageTimer = null; // this month's Claude API use, only when switched on and an admin key is saved
  let sshReader = null; // the SSH reader, once it runs; the only one stop() gives a time limit
  // The listeners the link timer looks after. bound is the address one listens on; closedAt is when it was closed for want of an address.
  const L = { push: { bound: null, closedAt: null, busy: false, wanted: false, byAddress: false, addressRetry: false, linkOwned: false }, syslog: { bound: null, closedAt: null, busy: false, wanted: false, byAddress: false, addressRetry: false, linkOwned: false } };
  const sideWords = () => routerSideProblem(config, { networks, houseAddress }) || NO_ROUTER_SIDE;
  const sNote = () => { try { return senderNote(config, { networks }); } catch { return null; } };
  const withSender = (note) => { const sn = sNote(); const n = String(note || ''); return sn && !n.includes(sn) ? `${n.replace(/\.$/, '')}. ${sn}` : n; };
  const pushWay = (state, note) => monitor.way('push', state, withSender(note));
  const pushWaiting = () => { const by = monitor.ways.get('push').by; return by ? `Waiting for ${by} to send the router's numbers` : 'Waiting for the router to send its numbers'; };
  const closedWords = (id, why) => (L[id].closedAt !== null && now() - L[id].closedAt > LONG_CLOSED_MS ? `${why} ${inHouseWords(STILL_SENDING, config.house)}` : why);
  const clockTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const namesByMac = () => new Map([...monitor.devices.values()].map((d) => [d.mac, monitor.nameOf(d)])); // the parser gets these names only, so an event id never depends on the last look; the monitor puts a remembered name in afterwards
  const foot = sources.footprint || createFootprint({ now, keepDays: config.history.keepDays, files: store ? [] : ['history.db', 'history.db-wal'].map((f) => join(config.home, f)) });
  const gates = { run: true, file: true, login: false, ssh: false, syslog: false, key: false, connect: false };
  // Claude costs money per question, so the question box only hands over so many, and one at a time.
  const cl = config.claude || {};
  const perMinute = new Limiter({ max: Math.max(1, Number(cl.maxPerMinute) || 4), windowMs: 60e3, now });
  const perDay = new Limiter({ max: Math.max(1, Number(cl.maxPerDay) || 40), windowMs: 86400e3, now });
  let asking = false;
  const logShape = (r) => ({ lines: r.lines, recognised: r.recognised, skipped: r.skipped || 0, cutLines: r.cutLines || 0, cutEvents: r.cutEvents || 0, future: r.future || 0 });

  // A saved router.syslog.bind is ignored, and the live log's note says so whatever its state (V1).
  const oldBind = Array.isArray(config.ignored) && config.ignored.includes('router.syslog.bind');
  const logWay = (state, note, closed = false) => { const n = withSender(note); monitor.way('syslog', state, oldBind ? `${n}. ${OLD_SYSLOG_BIND}` : n, closed); };
  const QUIET_MS = 30 * 60e3;
  const quietNote = (since, refused) => `Nothing has arrived from the router's saved address since ${clockTime(since)}. ${refused} ${refused === 1 ? 'message' : 'messages'} from another address ${refused === 1 ? 'was' : 'were'} not taken. If your provider changed your outside address, set it again with netmon router-sender.`;
  // A feed that is on, has heard nothing from the router for 30 minutes and has turned others away says so, with a count and a time and no address.
  const quiet = { push: false, syslog: false };
  let syslogNote = null; // the open live log's way of rewriting its note, so a change in the dropped count is told within 10 seconds
  const seen = { push: { at: null, refused: 0 }, syslog: { at: null, refused: 0 } }; // refusals up to the last accepted line, which are not counted again
  const quietFeedNotes = () => {
    const t = now();
    for (const id of ['push', 'syslog']) {
      const feed = id === 'push' ? pushHandle : syslogSource; const w = monitor.ways.get(id);
      const since = feed && (feed.lastAccepted || feedSince[id]);
      if (feed && feed.lastAccepted !== seen[id].at) seen[id] = { at: feed.lastAccepted, refused: Number(feed.refusedFrom) || 0 };
      const refused = feed ? (Number(feed.refusedFrom) || 0) - seen[id].refused : 0; // since the last accepted line, or since the start
      if (!feed || !w || (w.state !== 'waiting' && w.state !== 'ok')) continue;
      if (!since || refused <= 0 || t - since < QUIET_MS) {
        // Lines arrived again: take the quiet note off (a way that is ok gets its own note with the next reading).
        if (quiet[id] && w.state === 'waiting') { if (id === 'syslog') logWay('waiting', 'Listening for the router log'); else pushWay('waiting', `${pushWaiting()}. ${pushWhy}`); }
        quiet[id] = false;
        if (id === 'syslog' && syslogNote && syslogNote.s === syslogSource) syslogNote.write(w.state, true); // only writes when the words differ from the last ones written
        continue;
      }
      quiet[id] = true;
      if (id === 'syslog' && syslogNote) syslogNote.forget(); // the quiet words replace the note, so it is written again when they go
      if (id === 'syslog') logWay(w.state, quietNote(since, refused)); else pushWay(w.state, quietNote(since, refused));
    }
  };
  // While the admin-page reader is paused, the web way carries the time the pause ends, read from the reader itself.
  const markPause = (s) => {
    const until = webSource && webSource.pausedUntil, way = s.router.ways.find((w) => w.id === 'web');
    if (way && typeof until === 'number' && Number.isFinite(until) && until > s.ts) way.pausedUntil = until;
  };
  // The stretches the monitor was running: any link's saved step proves it, so a step where the internet figure was not known does not look like a gap. One row for each minute that has one.
  const ran = (from, to) => db.ranMinutes(from, to);
  // The internet report card: the last 30 days of the ping log's minutes, worked out again at most every ten minutes.
  const lineReport = (ts) => {
    if (!pingTail) return null;
    const note = pingTail.note && pingTail.note(); // why nothing new is coming in, when that is so
    if (ts - lineKept.at >= (lineKept.report ? 600e3 : 60e3) || ts < lineKept.at) { // with nothing to show yet it looks again after a minute
      const from = ts - 30 * 86400e3;
      lineKept = { at: ts, report: pingReport(db.samples('ping', from, ts), db.samples('pingms', from, ts), { from, to: ts }) };
    }
    return lineKept.report ? (note ? { ...lineKept.report, note } : lineKept.report) : { note: note || 'Reading the ping log. The first figures come in a minute or two.' };
  };
  // Devices that keep dropping off Wi-Fi: the last 7 days of the join and leave events already saved, worked out again at most every ten minutes. It asks nothing of the router.
  let dropsKept = { at: -Infinity, report: null };
  const dropsReport = (ts) => {
    if (ts - dropsKept.at >= 600e3 || ts < dropsKept.at) {
      const from = ts - 7 * 86400e3; let report = null;
      try { report = wifiDrops(db.wifiEventsSince(from), { from, to: ts }); } catch (e) { console.error(`[netmon] The Wi-Fi drop-off list could not be worked out: ${plain(e)}`); }
      dropsKept = { at: ts, report };
    }
    return dropsKept.report;
  };
  // A read that found the file missing, or no longer than a minute before, means nobody is writing it. With pingLog.ping set the
  // writer is then started: at the first such read and at every tenth after it. It starts no ping when a writer is already running,
  // or when it finds the file growing after all (a read can fail while a window is in the middle of adding a line).
  const pingStep = () => {
    if (!pingTail || stopped) return;
    for (const m of pingTail.read()) { db.putSample(m.ts, 'ping', m.ok, m.miss); db.putSample(m.ts, 'pingms', m.avgMs, m.maxMs); }
    if (pingTail.state) db.set('pingTail', pingTail.state());
    const idle = pingStart && pingTail.idle ? pingTail.idle() : 0;
    if (idle === 1 || (idle > 0 && idle % 10 === 0)) { try { pingStart(); } catch (e) { monitor.lastErr = plain(e); } }
  };
  // The stream report card: the streaming host's own log, read once a minute from where the last read stopped. A file on this computer;
  // nothing is asked of the gateway, the router or the streaming host. The switch is looked at on every read, so off is off at once.
  const STREAM_SHOWN = 10; // sessions sent to the page
  const streamOn = () => !(config.streamReport && config.streamReport.enabled === false);
  // While a session is on, what the readers last said of each device is kept with it: its signal and Wi-Fi link speed, or 1 for a cable. Nothing is asked
  // for this. It is every device, so one marked later as the device the stream is watched on has its readings from the sessions before.
  // How busy this computer was, and how much of that was the monitor, is kept beside it: the last two minutes each time, so none is missed between two reads.
  const keepReadings = () => db.tx(() => {
    for (const d of monitor.signals()) db.putSample(d.at, `sig:${d.id}`, d.wired ? 1 : d.rssi < 0 ? d.rssi : 0, d.linkMbps > 0 ? d.linkMbps : 0);
    for (const b of foot.busy()) db.putSample(b.ts, 'busy', b.pc, b.own);
  });
  const streamStep = () => {
    if (!streamTail || stopped || !streamOn()) return;
    const on = () => streamTail.sessions().some((x) => x.end == null); const was = on(); // the read that finds a session over still keeps the latest reading, which can be from just after its end
    streamTail.read(); if (streamTail.state) db.set('streamReport', streamTail.state());
    if (was || on()) { try { keepReadings(); } catch (e) { console.error(`[netmon] The readings for the stream report card could not be kept: ${plain(e)}`); } }
    streamKept = { at: -Infinity, report: null };
  };
  // Each hiccup is held against the ping log's minutes already saved here, worked out again at most once a minute.
  const streamCard = (ts) => {
    if (!streamTail || !streamOn()) return null;
    if (ts - streamKept.at >= 60e3 || ts < streamKept.at) {
      let report = null;
      try {
        const list = streamTail.sessions().slice(-STREAM_SHOWN).map((x) => (x.who ? { ...x, watch: monitor.watchedOn(x.who) } : x));
        // Only the minutes from a session's first hiccup to its last are looked up: a session with none asks the history nothing.
        const rows = (link) => list.flatMap((x) => { const t = (x.hiccups || []).flatMap((h) => [h.ts, h.to ?? h.ts]); return t.length ? db.samples(link, Math.min(...t) - 120e3, Math.max(...t) + 120e3) : []; });
        // What the router saw of the devices a session was watched on, around each hiccup the picture was asked for again at. Looked up only when the devices are known.
        const watch = [...monitor.watch]; const lost = list.flatMap((x) => { const ids = x.watch || watch; return ids.length ? (x.hiccups || []).filter((h) => h.kind === 'lost').map((h) => ({ ...h, ids })) : []; });
        const readings = lost.flatMap((h) => h.ids.flatMap((id) => db.samples(`sig:${id}`, h.ts - READ_MS, (h.to ?? h.ts) + READ_MS).map((r) => ({ ts: r.ts, id, wired: r.down > 0, rssi: r.down < 0 ? r.down : null, linkMbps: r.up > 0 ? r.up : null }))));
        const events = lost.flatMap((h) => db.eventsBetween(h.ts - LEFT_MS, (h.to ?? h.ts) + NEAR_MS, 200));
        const busy = list.flatMap((x) => (x.hiccups && x.hiccups.length ? db.samples('busy', x.start, (x.end ?? ts) + BUSY_MS) : [])); // the whole session, for what was usual in it
        report = streamReport(list, { ping: rows('ping'), pingms: rows('pingms'), watch, readings, events, busy, now: ts });
      } catch (e) { console.error(`[netmon] The stream report card could not be worked out: ${plain(e)}`); }
      streamKept = { at: ts, report };
    }
    const note = streamTail.note && streamTail.note(); // why nothing can be read, when that is so
    return streamKept.report ? (note ? { ...streamKept.report, note } : streamKept.report) : note ? { sessions: [], note } : null;
  };
  // The morning line: one or two sentences about the night that just ended, first under the headline from 6 AM until noon.
  // It is worked out from the history kept on this computer, once for each night, and asks nothing of the gateway or the router.
  let nightKept = { to: 0, line: null };
  const morningLine = (s) => {
    if (!isMorning(s.ts)) return;
    const { to } = lastNight(s.ts);
    if (nightKept.to !== to) {
      let line = null;
      try { const from = s.ts - 48 * 3600e3; line = overnightLine(s, bucketHistory(db.samples('internet', from, s.ts), from, s.ts), { now: s.ts }); } catch (e) { console.error(`[netmon] The morning line could not be worked out: ${plain(e)}`); }
      nightKept = { to, line };
    }
    if (nightKept.line && s.brief && Array.isArray(s.brief.lines)) { s.overnight = nightKept.line; s.brief.lines.unshift(nightKept.line.text); }
  };
  // A copy of the program waiting for the second PC (netmon second-pc-update put it in the data folder): sealed with the push key and
  // handed over once, in the answer to that PC's own post. The file is renamed first, so a copy is never handed out twice.
  const codeToHand = () => {
    try {
      const file = join(config.home, CODE_FILE);
      if (!existsSync(file)) return null;
      const key = vault.read(PUSH_KEY_NAME); if (!isPushKey(key)) return null;
      renameSync(file, `${file}.sent`);
      const p = sealPush(key, String(Math.floor(now() / 1000)), readFileSync(`${file}.sent`).toString('base64'));
      return { ts: p.ts, iv: p.iv, sig: p.sig, body: p.body.toString('base64') };
    } catch (e) { monitor.lastErr = plain(e); return null; }
  };
  // Start at sign-in is offered here but switched off: a card says so. Hide holds only until the switch is seen on again, so a shortcut that goes missing later is said again.
  let offSince = null; const AUTO_OFF = 'autostart:off';
  const autostartCard = (s) => {
    const st = autostart && autostart.status(); if (!st || !st.supported) return;
    if (st.on) { offSince = null; if (monitor.acks.has(AUTO_OFF)) monitor.unack(AUTO_OFF); return; }
    offSince ??= s.ts;
    s.alerts.push({ id: AUTO_OFF, severity: 'notice', kind: 'autostart', ts: offSince, device: null, acked: monitor.acks.has(AUTO_OFF), title: 'The monitor will not start by itself',
      detail: `Start at sign-in is switched off on ${houseNames(config.house).pc}, so after a restart nothing is recorded until someone starts it.` });
    s.brief = makeBrief(s); // it counts the cards
  };
  const api = {
    mode: 'live', monitor, config,
    snapshot() { quietFeedNotes(); const s = monitor.snapshot(now()); autostartCard(s); morningLine(s); if (usage && usage.latest()) s.claudeUsage = usage.latest(); const lr = lineReport(s.ts); if (lr) s.lineReport = lr; const wd = dropsReport(s.ts); if (wd) s.wifiDrops = wd; const sr = streamCard(s.ts); if (sr) s.streamReport = sr; s.coverage = coverage({ mode: 'live', names: s.names, config, on: { ...gates, run: monitor.sources.get('pc').status === 'ok' || monitor.sources.get('gateway').status === 'ok' } }); s.claude = gates.key; s.self = { ...foot.read(), days: db.daysKept(config.history.keepDays, now()) }; markPause(s); return s; },
    /** True for a device the monitor has actually seen. Names and kinds are only kept for those. */
    knows(id) { return monitor.knows(id); },
    rename(id, name) { monitor.rename(id, name); return { ok: true }; },
    setKind(id, kind) { monitor.setKind(id, kind); return { ok: true }; },
    /** Marks a device as one the stream is watched on: for the sessions with no name, or, with `who`, for the ones under that paired name. False for a name no listed session has, but a mark saved under one can still come off. */
    setWatch(id, on, who = null) {
      if (who && !(streamTail && streamTail.sessions().some((x) => x.who === who)) && !(on === false && monitor.watchers.has(who))) return false;
      monitor.setWatch(id, on, who); streamKept = { at: -Infinity, report: null }; return { ok: true };
    },
    ack(id) { monitor.ack(id); return { ok: true }; },
    unack(id) { monitor.unack(id); return { ok: true }; },
    settings(patch) { return monitor.setSettings(patch); },
    /** One device's past: a chart's worth of averages, seven days of totals, and its events. */
    device(id, hours) {
      const to = now(); const from = to - hours * 3600e3;
      const pc = id === 'd-pc'; // the PC's own adapter already has a history point every 10 seconds
      const rows = db.samples(pc ? 'pc' : `dev:${id}`, from, to);
      const weekAgo = new Date(to); weekAgo.setDate(weekAgo.getDate() - 6);
      return {
        id, hours, ...deviceBuckets(rows, ran(from, to), from, to, { dense: pc }),
        days: lastDays(db.usageSince(dayKey(weekAgo.getTime())), id, to, db.get('firstStart')),
        events: db.eventsForDevice(id, to - 30 * 86400e3, 20, 3).filter((e) => !(e.kind === 'new-device' && monitor.ownId(id))).map((e) => monitor.view(e)), // up to 3 live-log ones, which are marked unverified
      };
    },
    importLog(text) {
      const r = parseLog(String(text), { names: namesByMac(), bands: monitor.bands(), now: new Date(now()), notAfter: now() + IMPORT_FUTURE_MS });
      const added = monitor.addEvents(r.events, 'log');
      if (r.events.length) monitor.way('log', 'ok', `${r.events.length} events read`);
      else monitor.way('log', 'off', 'No router events found in that file');
      return { ...logShape(r), added, events: r.events.slice(-300).reverse().map((e) => ({ id: e.id, ts: +e.ts, source: 'log', kind: e.kind, severity: e.severity, title: e.title, detail: e.detail, count: e.count || 1 })) };
    },
    /** The router posted its own numbers (push mode). */
    ingestRouter(text) {
      // A second PC's passed-on reading is JSON; the router's own script sends plain sections, which never open with a brace.
      const relayed = String(text)[0] === '{';
      const b = relayed ? readRelay(text) : readBundle(String(text), { bands: monitor.bands(), prevCpu: prevPushCpu });
      if (!relayed) prevPushCpu = b.cpu;
      monitor.pushBy(relayed ? b.from || SECOND_PC : null);
      monitor.onRouterClients(b.clients, now(), 'push', PUSH_EXPECT_MS); monitor.onRouterInfo(b.info, now()); gates.ssh = true;
      const w = monitor.ways.get('push');
      if (w) { const n = pushWhy && !String(w.note || '').includes(pushWhy) ? `${String(w.note || '').replace(/\.$/, '')}. ${pushWhy}` : String(w.note || ''); if (withSender(n) !== w.note) pushWay(w.state, n); }
      const code = relayed && b.takesCode ? codeToHand() : null;
      return { ok: true, clients: b.clients.length, ...(code ? { code } : {}) };
    },
    /** "What was wrong then?": what the saved history says about the minutes around one moment. Reads this computer's own file only. */
    lookBack(at) {
      const from = at - THEN_SPAN_MS; const to = at + THEN_SPAN_MS;
      return whatThen({ at, ping: db.samples('ping', from, to), pingms: db.samples('pingms', from, to), internet: db.samples('internet', from, to), pc: db.samples('pc', from, to),
        top: db.busiest(from, to), events: db.eventsBetween(from, to).map((e) => monitor.view(e)), ranMin: ran(from, to).length });
    },
    /** The traffic charts only: the other things saved minute by minute (how busy this computer was, a device's signal) are not given out under a made-up link name. */
    history(link, hours) {
      const to = now(); const from = to - hours * 3600e3;
      return { link, hours, ...bucketHistory(CHART_LINKS.includes(link) ? db.samples(link, from, to) : [], from, to) };
    },
    async ask(question) {
      const snap = api.snapshot();
      if (!gates.key) return answer(question, snap);
      const builtIn = (why) => { const a = answer(question, snap); return { ...a, text: `${a.text}\n\n(${why} This answer is from the built-in helper.)` }; };
      if (asking) return builtIn('Claude is still answering the last question.');
      if (!perMinute.take()) return builtIn('Claude has had several questions in the last minute.');
      if (!perDay.take()) return builtIn("Claude has had today's limit of questions.");
      asking = true;
      try { return await (sources.askClaude || askClaude)(question, api, { names: config.house, model: cl.model, effort: cl.effort, maxTokens: Math.min(Math.max(Number(cl.maxTokens) || 4000, 500), 16000) }); }
      catch (e) { console.error(`[netmon] Claude did not answer: ${plain(e)}`); return builtIn('Claude could not be reached just now.'); } // the real reason stays in the PC's log
      finally { asking = false; }
    },
    brief() { return briefText(api.snapshot()); },
    /**
     * Lets go of the router's admin seat for this many minutes (0 to 240; 0 takes it up again), so the owner can sign in himself.
     * Gives { ok: false } when no admin-page reader is running, so there is nothing to pause. Sign-ins still keep the guard's gap.
     */
    async pauseRouter(minutes) {
      if (!webSource) return { ok: false, until: null };
      const m = Math.min(240, Math.max(0, Math.round(Number(minutes) || 0)));
      const at = now();
      if (m === 0) {
        webSource.resume();
        monitor.way('web', 'waiting', 'Signing in to the router');
        monitor.addEvents([{ ts: at, kind: 'router-pause', severity: 'info', title: 'The monitor took up the router sign-in again' }], 'monitor');
        return { ok: true, until: null };
      }
      const until = at + m * 60e3;
      monitor.way('web', 'waiting', `Paused until ${clockTime(until)} so you can sign in to the router`);
      monitor.addEvents([{ ts: at, kind: 'router-pause', severity: 'info', title: `The monitor let go of the router sign-in until ${clockTime(until)}` }], 'monitor');
      await webSource.pause(m * 60e3);
      return { ok: true, until };
    },

    async start() {
      const c = config;
      let webGuard = null;
      { const sender = senderOf(c); if (sender && !isHouseAddress(sender)) monitor.hideAddress(sender); } // the router's outside address never shows, is never stored, never looked up
      // The router's feed: its own listener, started here and closed by stop(). The way reads waiting only once it listens (Y4).
      const startPush = async () => {
        const problem = senderProblem(c);
        if (problem) { pushWay('needs-owner', problem); return false; }
        const opts = pushOptions(c, vault, { now });
        if (!opts) {
          pushWay('needs-owner', c.router.host || c.router.sendsFrom ? `Waiting for the push key to be made on ${houseNames(c.house).pc}: netmon push-key` : 'Waiting for the address the router sends from: netmon router-sender');
          return false;
        }
        pushWay('off', NOT_LISTENING);
        // A port the settings cannot have is refused before anything is opened, in a sentence of its own.
        const portProblem = pushPortProblem(opts.port);
        if (portProblem) { pushWay('error', portProblem); return false; }
        // No address on the router's network is not a failure: the way waits, and the link timer tries again when one is back.
        let bind;
        L.push.byAddress = false; L.push.addressRetry = false;
        try { bind = listenAddressFor(c, { networks }); } catch (e) {
          // Before the link timer has taken over this listener, no address is shown as an error and tried again each minute, as it always was.
          L.push.byAddress = L.push.linkOwned; L.push.addressRetry = !L.push.linkOwned;
          if (L.push.linkOwned) pushWay('waiting', closedWords('push', plainNoAddress(e))); else pushWay('error', plainNoAddress(e));
          return false;
        }
        let listener;
        try {
          listener = await pushListener(api, { getKey: opts.getKey, from: opts.from, port: opts.port, bind });
        } catch (e) {
          // A failure to open names no address and holds no Node words; the app's own sentences (no code) are shown as they are.
          const opened = e && e.code === 'EADDRINUSE' ? "The port for the router's numbers is already in use on this computer."
            : e && e.code ? "The listener for the router's numbers could not open on this computer." : plainNoAddress(e);
          pushWay('error', opened);
          return false;
        }
        if (stopped) { try { await listener.close(); } catch { /* closing anyway */ } return false; }
        L.push.entry = { stop: () => listener.close() }; running.push(L.push.entry);
        pushHandle = listener; feedSince.push = now(); L.push.bound = bind; L.push.closedAt = null;
        pushWhy = isHouseAddress(opts.from)
          ? "Other devices on the router's network could pretend to be the router, so the key is what proves a post is the router's."
          : "Every device behind the router looks like the router from here, so the key is what proves a post is the router's.";
        pushWay('waiting', `${pushWaiting()}. ${pushWhy}`);
        return true;
      };
      // Waiting on the owner or in error is tried again once a minute, one try at a time, until it listens; stop() ends it.
      // One try at a time, whether it comes from the retry or from the link timer. No address is for the link timer to retry, not this one.
      const guarded = (l, fn) => async () => { if (l.busy) return; l.busy = true; try { await fn(); } finally { l.busy = false; } };
      const attemptPush = async () => {
        pushRetry = null;
        if (await startPush() || stopped || L.push.byAddress) return;
        pushRetry = setTimeout(tryPush, PUSH_RETRY_MS); pushRetry.unref?.();
      };
      const tryPush = guarded(L.push, attemptPush);
      const NOT_LISTENING = "Switched on in the settings, but the listener for the router's numbers is not running.";
      // One router reader at a time: SSH, then the admin page, then push. Push beside a reader that runs says so (finding 4).
      const pushBeside = () => { if (a.push.enabled) pushWay('off', `${NOT_LISTENING} The router is already being read another way.`); };
      let followGateway = () => {};
      if (c.pc.enabled) {
        const s = sources.pc || new PcSource({ adapter: c.pc.adapter, intervalSec: c.pc.intervalSec });
        s.onSample = (x) => { monitor.onPc(x); foot.onProbe(x.self, x.ts); followGateway(x); }; s.onError = (e) => monitor.source('pc', 'error', plain(e));
        try { s.start(); running.push(s); monitor.source('pc', 'waiting', 'Starting'); } catch (e) { monitor.source('pc', 'off', plain(e)); }
      }
      // A PC that passes router readings on is the second monitor in the house, so it never asks the gateway: the main PC does that.
      if (c.router.relayTo && c.gateway.enabled) monitor.source('gateway', 'off', 'Not read from this PC. It only reads the router and passes that on; the main PC reads the gateway.');
      const gwProblem = c.router.relayTo ? null : c.gateway.enabled && c.gateway.host ? gatewayProblem(c) : null;
      if (gwProblem) monitor.source('gateway', 'error', gwProblem); // refused before any request
      else if (c.gateway.enabled && c.gateway.host && !c.router.relayTo) {
        const auto = c.gateway.host === 'auto';
        const g = sources.gateway || new GatewaySource({ host: auto ? null : c.gateway.host, intervalSec: c.gateway.intervalSec, broadband: Boolean(c.gateway.broadband) && c.gateway.broadband.enabled === true });
        // Set to 'auto', the gateway is whatever the PC's adapter routes through, and only ever an address inside the house
        // that is not the router's. The new address is read through the source's own timer, so reads never overlap.
        // It looks at the default routes of every real connection, not only the main one's, and never takes the router's own address.
        if (auto) followGateway = (x) => {
          const routes = Array.isArray(x.routes) ? x.routes : x.nic && x.nic.gateway ? [{ nextHop: x.nic.gateway, metric: null }] : [];
          const ip = pickGateway(routes, { routerHost: c.router.host });
          if (ip && isPrivateIp(ip) && g.host !== ip && !gatewayProblem({ gateway: { host: ip }, router: c.router })) g.setHost(ip);
          else if (!ip && !c.router.host && new Set(gatewayCandidates(routes).map((r) => r.nextHop)).size > 1) { if (g.host) g.setHost(null); monitor.source('gateway', 'waiting', TWO_WAYS_OUT); } // nothing is read while it is unclear
        };
        g.onData = (d, ts) => monitor.onGateway(d, ts, g.waitMs, g.lastReadMs); g.onDevices = (list) => monitor.onGatewayDevices(list); g.onError = (e) => monitor.source('gateway', 'error', `Could not read the gateway page: ${plain(e)}`);
        g.start(); running.push(g); monitor.source('gateway', 'waiting', auto ? `Finding the gateway's address from ${houseNames(c.house).pc}'s adapter` : 'Starting');
      }
      const a = c.router;
      // The words a way shows for each kind of trouble: waiting for a seat, a signed-out reader or a missing link is not an error.
      const wayFor = (kind) => (kind === 'seat' || kind === 'empty' || kind === 'link' ? 'waiting' : kind === 'untrusted' || kind === 'login' ? 'needs-owner' : 'error');
      const onRouter = (b, way, expectMs = 0, ownAddress = null) => {
        monitor.onRouterClients(b.clients, now(), way, expectMs, ownAddress); monitor.onRouterInfo(b.info, now());
        if (b.truncated) { const w = monitor.ways.get(way); monitor.way(way, 'ok', `${w.note}. The router listed more devices than the monitor takes in one go, so only the first ${b.clients.length} are shown.`); }
      };
      // Passing each admin-page reading on to the main PC (router.relayTo), one post at a time. What happened is said after the reader's own note.
      let passing = false; let updating = false;
      const ownName = houseNames(c.house).pc === houseNames().pc ? null : houseNames(c.house).pc; // only a name the owner gave this PC is sent along
      const passOn = (b) => {
        if (!a.relayTo) return;
        const base = String((monitor.ways.get('web') || {}).note || '');
        const say = (words) => { const w0 = monitor.ways.get('web'); if (w0 && w0.state === 'ok' && w0.note === base) monitor.way('web', 'ok', `${base}. ${words}`); };
        const problem = relayProblem(a.relayTo, relayAddress); if (problem) { say(problem); return; }
        let key = null; try { key = vault.read(PUSH_KEY_NAME); } catch { key = null; }
        if (!isPushKey(key)) { say('Not passed on: waiting for the push key to be typed here (netmon push-key --type)'); return; }
        if (passing || stopped) return;
        passing = true;
        const takes = a.takeCode === true && typeof api.restart === 'function'; // only a monitor that can be started again takes a new copy
        relaySend(a.relayTo, key, b, { now, from: ownName, takesCode: takes }).then((ans) => {
          if (!takes || !ans || !ans.code || updating) { say('Passed on to the main PC'); return; }
          // A new copy of the program from the main PC: opened with the push key, tried, put in place, and the monitor is started again.
          try {
            const c0 = ans.code;
            if (!(Math.abs(now() / 1000 - Number(c0.ts)) <= CODE_FRESH_SEC)) throw new Error('it was sealed too long ago');
            const text = openPush(key, { ts: String(c0.ts), iv: c0.iv, sig: c0.sig, body: Buffer.from(String(c0.body), 'base64') });
            if (text === null) throw new Error('it was not sealed with the push key');
            const n = codeInstall(codeRoot, readCode(Buffer.from(text, 'base64')));
            updating = true;
            console.error(`${new Date(now()).toISOString()} Home network monitor: the main PC handed over a new copy of the program (${n} files). Stopping now so it is started again with it.`);
            api.restart();
          } catch (e) { say(`Passed on to the main PC. A new copy of the program from the main PC was not put in: ${plain(e)}`); }
        }, (e) => say(`Not passed on: ${plain(e)}`)).finally(() => { passing = false; });
      };
      let sshSource = null; // the one SSH reader, built once; it asks for the address to connect from before each connection
      if (a.host && a.ssh.enabled) {
        if (!houseAddress(a.host)) monitor.way('ssh', 'error', SSH_NOT_HOUSE);
        else {
          const s = sources.routerSsh || new RouterSshSource({ host: a.host, ...a.ssh, from: () => routerSide(c, { networks, houseAddress }), knownHosts: join(c.home, 'router-known-hosts'), bands: monitor.bands() });
          s.onData = (b) => { gates.ssh = true; onRouter(b, 'ssh', s.waitMs); };
          s.onError = (e) => { const link = e && e.kind === 'link' && e.message === NO_ROUTER_SIDE; monitor.way('ssh', link ? 'waiting' : 'error', link ? sideWords() : plain(e)); };
          sshSource = sshReader = s; running.push(s); monitor.way('ssh', 'waiting', 'Connecting over SSH'); s.start(); // the first pass may say at once that there is no address
        }
        pushBeside();
      } else if (a.host && a.web.enabled) {
        // A plain sign-in, the plain port or an address outside the house is refused before anything is opened (W6, X1).
        const problem = webProblem(c, { houseAddress });
        if (problem) { monitor.way('web', 'error', problem); if (a.push.enabled) pushWay('off', NOT_LISTENING); }
        else if (!haveSecret('router-login')) { monitor.way('web', 'needs-owner', `Waiting for the router login to be typed on ${houseNames(c.house).pc}`); if (a.push.enabled) pushWay('off', NOT_LISTENING); }
        else {
          const w = sources.routerWeb || webReader({ host: a.host, port: a.web.port, user: a.web.user, intervalSec: a.web.intervalSec, wlBands: a.web.wlBands || null,
            // Only a certificate the owner trusted himself (netmon router-pin --trust) is used; with none, nothing is sent.
            pin: a.web.pin || null,
            getPassword: () => vault.read('router-login'),
            // One guard, built once and kept while the app runs, with the app's own clock.
            now, guard: webGuard || (webGuard = openGuard(c.home, { now })),
            // The end time of a release the owner asked for is kept in the data folder, so a monitor started again keeps off the router until then.
            release: releaseFile(c.home, { now }),
            // Connections leave from this computer's own address on the router's network, asked again before each one (W2).
            from: () => routerSide(c, { networks, houseAddress }) });
          w.onSignIn = (x) => monitor.readerSignedIn(x); w.onData = (b) => { gates.login = true; onRouter(b, 'web', w.waitMs, w.lastFrom); passOn(b); }; w.onError = (e) => monitor.way('web', wayFor(e && e.kind), e && e.kind === 'link' && e.message === NO_ROUTER_SIDE ? sideWords() : plain(e));
          webSource = w; w.start(); running.push(w); monitor.way('web', 'waiting', w.pausedUntil > now() ? `Paused until ${clockTime(w.pausedUntil)} so you can sign in to the router` : 'Signing in to the router'); pushBeside(); // a release kept from before a restart is still on
        }
      } else if (a.push.enabled) { L.push.wanted = true; L.push.attempt = attemptPush; await tryPush(); }
      if (a.syslog.enabled) {
        const problem = senderProblem(c);
        if (problem) logWay('needs-owner', problem);
        else {
          // Tried again once a minute, one try at a time, until it listens; stop() ends it. A failed try is closed first, so only one listener is ever open.
          L.syslog.wanted = true;
          const startLog = async () => {
            let bind = null;
            // A stand-in listener goes through the same listen-address step as the real one.
            // No address on the router's network is not a failure: the way waits, and the link timer tries again when one is back.
            L.syslog.byAddress = false; L.syslog.addressRetry = false;
            try { bind = listenAddressFor(c, { networks }); } catch (e) {
              L.syslog.byAddress = L.syslog.linkOwned; L.syslog.addressRetry = !L.syslog.linkOwned;
              if (L.syslog.linkOwned) logWay('waiting', closedWords('syslog', plainNoAddress(e)), true); else logWay('error', `Could not listen for the router log: ${plainNoAddress(e)}`);
              return false;
            }
            let s = sources.syslog;
            s = typeof s === 'function' ? s({ port: a.syslog.port, allowFrom: senderOf(c), bind }) : s || syslogListener({ port: a.syslog.port, allowFrom: senderOf(c), bind, names: namesByMac, bands: () => monitor.bands(), now });
            // The note is worked out from what it depends on and written only when the words differ from the last ones written:
            // the last batch (its size and time), today's count over the daily limit, this listener's dropped count, and the day.
            let lastBatch = null; let lastBatchAt = 0; let lastWritten = 'Listening for the router log'; // what the way says when the listener opens
            const comma = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
            const when = (ms) => (new Date(ms).toDateString() === new Date(now()).toDateString() ? clockTime(ms) : `${new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}, ${clockTime(ms)}`); // the date too, once it is not today
            const compose = () => {
              const over = monitor.liveLogDropped; const lost = Number(s.dropped) || 0; // the monitor gives today's count, right whenever it is asked
              return `${lastBatch === null ? 'Listening for the router log' : `${lastBatch} ${lastBatch === 1 ? 'event' : 'events'} from the live log at ${when(lastBatchAt)}`}${over ? `. Live log: ${comma(over)} lines today were over the daily limit and were not kept` : ''}${lost ? `. Live log: ${comma(lost)} ${lost === 1 ? 'line was' : 'lines were'} dropped since the listener opened, because too many came in a second` : ''}`;
            };
            // Only a batch moves the way's last-heard time; a rewrite for a count or a day change keeps the time it had.
            const write = (state, keepHeard = false) => {
              const text = compose(); if (text === lastWritten) return; lastWritten = text;
              const w = monitor.ways.get('syslog'); const heard = w && w.lastAt;
              logWay(state, text);
              if (keepHeard && w) { w.lastAt = heard; monitor.deriveRouter(); }
            };
            s.onEvents = (ev) => {
              gates.syslog = true; monitor.addEvents(ev, 'syslog'); lastBatch = ev.length; lastBatchAt = now();
              lastWritten = null; write('ok'); // every batch writes, even with the same words: it is the way's last-heard time
            };
            // Dropped lines are told even when no event came in (a flood of junk): the listener calls this when dropping starts, then at most once a minute.
            // The 10-second step in quietFeedNotes writes the note again whenever the words would differ.
            syslogNote = { s, write, forget: () => { lastWritten = null; } };
            s.onDropped = () => { if (stopped || syslogSource !== s) return; const w = monitor.ways.get('syslog'); if (w && (w.state === 'ok' || w.state === 'waiting')) write(w.state, true); };
            // An error after it is listening: close it and say so. The link timer opens it again on the same address it would choose now, as it does when the address comes back.
            // An error while it is still starting is the start's own (below); one from a listener already closed is ignored.
            s.onError = (e) => {
              if (stopped || syslogSource !== s) return;
              closeListener('syslog').catch(() => {});
              logWay('error', `The router log stopped: ${plainNoAddress(e)}. It is not listening now, and the monitor will try to listen again after a pause.`);
            };
            try { await s.start(); } catch (e) { try { s.stop(); } catch { /* closing anyway */ } logWay('error', `Could not listen for the router log: ${plainNoAddress(e)}`); return false; }
            if (stopped) { try { s.stop(); } catch { /* closing anyway */ } return false; }
            running.push(s); syslogSource = s; feedSince.syslog = now(); L.syslog.bound = bind; L.syslog.closedAt = null; logWay('waiting', 'Listening for the router log');
            return true;
          };
          const attemptLog = async () => {
            logRetry = null;
            if (await startLog() || stopped || L.syslog.byAddress) return;
            logRetry = setTimeout(tryLog, LOG_RETRY_MS); logRetry.unref?.();
          };
          const tryLog = guarded(L.syslog, attemptLog);
          L.syslog.attempt = attemptLog;
          await tryLog();
        }
      } else if (oldBind) logWay('off', 'Not switched on');
      // The ping log: read once a minute from where the last read stopped. A file on this computer; nothing is sent anywhere.
      const pl = c.pingLog || {};
      if (pl.enabled !== false && (sources.pingTail || (typeof pl.file === 'string' && pl.file.trim()))) {
        // With an address in pingLog.ping the monitor keeps the log going itself (Windows only, and the file given as a full path,
        // so the writer and this reader mean the same file): see pingStep and ping-keep.js.
        pingStart = sources.startPingLog || (process.platform === 'win32' && pingTargetOk(pl.ping) && isAbsolute(String(pl.file).trim()) ? () => launchPingLog(c.home) : null);
        pingTail = sources.pingTail || createPingTail({ file: pl.file.trim(), now, kept: Boolean(pingStart), from: db.get('pingTail') });
        pingStep(); pingTimer = setInterval(() => { try { pingStep(); } catch (e) { monitor.lastErr = plain(e); } }, 60e3); pingTimer.unref?.();
      }
      // The streaming host's log, the same way. It is followed whenever its place is set, and read only while the part is switched on.
      const st = c.streamReport || {};
      if (sources.streamTail || (typeof st.log === 'string' && st.log.trim())) {
        streamTail = sources.streamTail || createStreamTail({ path: st.log.trim(), now, kept: db.get('streamReport'), keepMs: c.history.keepDays * 86400e3 });
        streamStep(); streamTimer = setInterval(() => { try { streamStep(); } catch (e) { monitor.lastErr = plain(e); } }, 60e3); streamTimer.unref?.();
      }
      // Claude usage on the page: Anthropic is asked, not the house's network. First a minute after the start, then hourly.
      const cu = c.claude.usage || {};
      if (cu.enabled && (sources.claudeUsage || haveSecret('claude-admin'))) {
        usage = createUsageKeeper({ now, read: () => (sources.claudeUsage ? sources.claudeUsage() : readClaudeUsage({ key: vault.read('claude-admin'), now: now(), creditUsd: cu.creditUsd, limitUsd: cu.limitUsd })) });
        usageTimer = setInterval(() => { usage.tick().catch(() => {}); }, 60e3); usageTimer.unref?.();
      }
      if (sources.askClaude) gates.key = true; // a stand-in, for tests
      else if (c.claude.enabled && (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE)) gates.key = Boolean(await loadSdk());
      // One timer looks at this computer's own addresses (no network traffic) and brings the readers and listeners in line.
      const closeListener = async (id) => {
        const l = L[id]; l.bound = null; l.linkOwned = true;
        if (id === 'push') {
          const h = pushHandle; pushHandle = null; feedSince.push = null;
          const i = running.indexOf(l.entry); if (i >= 0) running.splice(i, 1);
          if (h) { try { await h.close(); } catch { /* closing anyway */ } }
        } else {
          const s = syslogSource; syslogSource = null; feedSince.syslog = null;
          const i = running.indexOf(s); if (i >= 0) running.splice(i, 1);
          if (s) { try { s.stop(); } catch { /* closing anyway */ } }
        }
      };
      const listenStep = async (id) => {
        const l = L[id]; if (!l.wanted || stopped || l.busy || !l.attempt) return;
        const open = id === 'push' ? pushHandle : syslogSource;
        // A try for another reason is already waiting its turn. One that waits for an address is taken over: the link timer does that now.
        if (!open && (id === 'push' ? pushRetry : logRetry)) {
          if (!l.addressRetry) return;
          if (id === 'push') { clearTimeout(pushRetry); pushRetry = null; } else { clearTimeout(logRetry); logRetry = null; }
          l.linkOwned = true;
        }
        l.busy = true;
        try {
          if (open) {
            let addr = null; let why = null;
            try { addr = listenAddressFor(c, { networks }); } catch (e) { why = plainNoAddress(e); }
            if (!why && addr === l.bound) return;
            await closeListener(id);
            if (why) {
              if (l.closedAt === null) l.closedAt = now();
              if (id === 'push') pushWay('waiting', closedWords(id, why)); else logWay('waiting', closedWords(id, why), true);
              return;
            }
          }
          await l.attempt();
        } finally { l.busy = false; }
      };
      // While there is no address on the router's network, a reader's way says so; when it is back the reader's own state shows again with its next pass.
      // A reader that is paused keeps its own words.
      const sideStep = (id, reader, back) => {
        if (!reader || (typeof reader.held === 'function' && reader.held())) return;
        const w = monitor.ways.get(id);
        if (!routerSide(c, { networks, houseAddress })) {
          const words = sideWords();
          if (w && (w.state === 'waiting' || w.state === 'ok') && w.note !== words) monitor.way(id, 'waiting', words);
        } else if (w && (w.note === NO_ROUTER_SIDE || w.note === TWO_ROUTER_SIDES)) monitor.way(id, 'waiting', back);
      };
      const webStep = () => sideStep('web', webSource, 'Signing in to the router');
      const sshStep = () => sideStep('ssh', sshSource, 'Connecting over SSH');
      const noteStep = () => {
        for (const id of ['syslog', 'push']) {
          const w = monitor.ways.get(id); if (!w) continue;
          const n = withSender(w.note); if (n !== w.note) monitor.way(id, w.state, n);
        }
      };
      const link = async () => {
        if (linking || stopped) return; linking = true; // never two passes at once
        try { webStep(); sshStep(); await listenStep('syslog'); await listenStep('push'); noteStep(); } catch (e) { monitor.lastErr = plain(e); } finally { linking = false; }
      };
      webStep(); sshStep(); noteStep();
      linkTimer = setInterval(link, Math.max(1, Number(linkEveryMs) || 60000)); linkTimer.unref?.();
      monitor.sample(now()); foot.start();
      timer = setInterval(() => { foot.tick(); try { quietFeedNotes(); monitor.sample(now()); } catch (e) { monitor.lastErr = plain(e); } }, 10e3);
      // Name look-ups have their own 5-second timer; the namer itself holds them to one at a time and its per-minute limit.
      if (lookups) { namesTimer = setInterval(() => { namer.pump().catch(() => {}); }, 5e3); namesTimer.unref?.(); }
    },
    /** One look at whether a Claude usage read is due; the minute timer calls the same thing. False when off or not due. */
    pingLogStep() { pingStep(); lineKept = { at: 0, report: null }; },
    streamReportStep() { streamStep(); },
    claudeUsageTick() { return usage ? usage.tick() : Promise.resolve(false); },
    /** Stops the readers. The router's web reader signs out on the way, so the returned promise is worth waiting for. */
    async stop() {
      stopped = true; clearTimeout(pushRetry); clearTimeout(logRetry); clearInterval(linkTimer); clearInterval(timer); clearInterval(namesTimer); clearInterval(usageTimer); clearInterval(pingTimer); clearInterval(streamTimer);
      // Every reader is waited for in full, as before: the router's web reader finishes its read and signs out, and the exit timer in bin/netmon.js covers that.
      // Only the SSH reader gets a time limit, so a program that never ends cannot hold the app open. A session that ends after the limit
      // is already marked ended, so it drops its data and nothing reaches the closed store.
      let wait = null;
      const closing = running.splice(0).map((s) => {
        let p; try { p = s.stop(); } catch { return null; }
        if (s !== sshReader) return p;
        const limit = new Promise((resolve) => { wait = setTimeout(resolve, stopWaitMs); });
        return Promise.race([p, limit]);
      });
      const done = await Promise.allSettled(closing); // a read that ends during shutdown must not meet a closed database
      clearTimeout(wait);
      monitor.flush(); db.close();
      return done;
    },
  };
  return api;
}

/** Same interface, made-up house. Runs anywhere, touches nothing. */
export function createDemoApp({ start = Date.now() } = {}) {
  const demo = createDemo({ start });
  const api = {
    mode: 'demo',
    snapshot() { const s = demo.snapshot(Date.now()); const on = s.brief ? overnightLine(s, demo.history('internet', 48, s.ts), { always: true }) : null; if (on) { s.overnight = on; s.brief.lines.unshift(on.text); } s.coverage = coverage({ mode: 'demo' }); s.claude = false; return s; },
    knows(id) { return api.snapshot().devices.some((d) => d.id === id); },
    rename(id, name) { demo.rename(id, name); return { ok: true }; },
    setKind(id, kind) { demo.setKind(id, kind); return { ok: true }; },
    setWatch(id, on, who) { demo.setWatch(id, on, who); return { ok: true }; },
    ack(id) { demo.ack(id); return { ok: true }; },
    unack(id) { demo.unack(id); return { ok: true }; },
    settings(patch) { return demo.settings(patch); },
    device(id, hours) { return demo.device(id, hours, Date.now()); },
    importLog(text) { const r = parseLog(String(text)); return { lines: r.lines, recognised: r.recognised, skipped: r.skipped || 0, cutLines: r.cutLines || 0, cutEvents: r.cutEvents || 0, added: 0, events: r.events.slice(-300).reverse().map((e) => ({ ts: +e.ts, source: 'log', kind: e.kind, severity: e.severity, title: e.title, detail: e.detail, count: e.count || 1 })) }; },
    ingestRouter() { throw new Error('Demo mode does not take router data.'); },
    lookBack(at) { return demo.lookBack(at); },
    history(link, hours) { return demo.history(link, hours, Date.now()); },
    async ask(q) { return answer(q, api.snapshot()); },
    brief() { return briefText(api.snapshot()); },
    async start() {}, stop() {},
  };
  return api;
}
