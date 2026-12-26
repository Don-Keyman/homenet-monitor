// Settings. Everything has a default; config.json in the data folder overrides it.
// No passwords live in this file. The router login is kept by src/secrets.js.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { isHouseAddress, isRouterAddress, isSenderAddress, onSameNetwork } from './util.js';

export const DEFAULTS = {
  title: 'Home network',
  port: 8787,
  bind: '127.0.0.1', // this computer only. '0.0.0.0' lets phones and tablets in the house open the page; setup asks
  allowHosts: [], // names this page may be opened by. Only localhost and house addresses are trusted by themselves; a name, even the computer's own, works only when listed here
  // In a pass-through house a phone on the router's Wi-Fi reaches this computer from the router's outside address, so the page
  // would turn it away as a caller from outside. true lets that one address (router.sendsFrom) open the page as well, with the
  // passcode like every other device. Off until the owner switches it on. It changes nothing in a house whose router sends from a house address.
  throughRouter: false,
  // What this house calls its two sides: the devices on the router, and the devices on the gateway. A house with the router upstairs might say Upstairs and Downstairs.
  floors: { up: 'On the router', down: 'On the gateway' },
  // What this house calls the computer the monitor runs on, its gateway and its router. The page and the sentences use these names.
  house: { pc: 'the PC', gateway: 'gateway', router: 'Wi-Fi router' },
  // How the internet reaches this computer, as setup asks it. boxes: 2 is a gateway with your own router behind it; 1 is one box.
  // box says what that one box is: 'att' (an AT&T fiber gateway), 'asus' (an ASUS router) or 'other'. It only words what setup says; no reader looks at it.
  layout: { boxes: 2, box: null },
  // Two things the page can do that read nothing from the network: answer typed questions (the Ask tab) and translate a router
  // log you saved. Each can be switched off: netmon parts off ask, netmon parts off saved-log. connector is the connector for
  // Claude apps on this computer (netmon mcp): off, it refuses to start.
  features: { ask: true, savedLog: true, connector: true },
  // true puts a switch for each part of the monitor on the page's settings screen, for the computer the monitor runs on.
  // First-time setup switches it on for a new install; netmon parts on page-switches does it later.
  pageSwitches: false,
  // The look a browser gets the first time it opens the page: 'plain', 'house', 'dusk' or 'acid'. Each browser's own choice on the
  // Look screen wins after that. Left out, it is 'plain' for a new install, and 'house' where a settings file was saved before this
  // setting existed, so a page that opened in the lit house goes on doing so.
  look: null,
  pc: { enabled: true, adapter: null, intervalSec: 5, expectedLinkMbps: 2500 },
  gateway: {
    enabled: true, host: 'auto', intervalSec: 60, // 'auto' follows the gateway address the PC's own adapter uses. Read once a minute; slower after a failed or slow read
    pcPort: null, // name of the gateway port the PC is plugged into, as the status page calls it
    routerPort: null, // name of the gateway port the cable to the Wi-Fi router is plugged into
    // Read the gateway's broadband page too, once in each pass (one more request a minute), for the count of what really came in from the internet.
    // With it, traffic between devices in the house is no longer counted as internet use. Off unless you switch it on.
    broadband: { enabled: false },
  },
  router: {
    model: null, // what to call the router's model on its page, such as "ASUS GT-BE98 Pro". Left empty, the page shows the model the router itself reports
    host: null, // the router's inside address. Every connection to it is made from this computer's own address on that network
    // Where the router's messages come from, if not from host: in a pass-through house, its outside address. Typed with
    // netmon router-sender. It is only ever accepted from, never dialled, and never shown.
    sendsFrom: null,
    listenOn: null, // this computer's address on the router's network, for the live log and the router's posts. Left empty, it is worked out again from the router's address whenever the link changes
    // Web sign-in. Only ever over the router's secure port: the router's certificate fingerprint is saved the first time (pin)
    // and checked on every read after. There is no setting for a plain sign-in.
    // wlBands says which band each of the router's Wi-Fi numbers means, such as { "1": "2.4 GHz" }. Left empty, a device is just "Wi-Fi".
    web: { enabled: false, https: true, port: 8443, user: 'admin', intervalSec: 60, pin: null, wlBands: null },
    ssh: { enabled: false, port: 22, user: 'admin', keyFile: null, intervalSec: 60 },
    syslog: { enabled: false, port: 5514 },
    // The router sends its numbers to the PC instead of the PC asking. Its key is kept with the saved secrets (router-push-key), never here.
    push: { enabled: false, port: 8788 },
    // Only on a second PC cabled to the router: where it passes each admin-page reading on to, the main PC's router feed, such as
    // "http://192.168.1.67:8788". Left empty, nothing is passed on. With it set, this PC never asks the gateway. The push key is typed here too (netmon push-key --type).
    relayTo: null,
    // Only on that second PC: true lets the main PC hand it a new copy of the program (netmon second-pc-update there). It is taken only when
    // sealed with the push key, tried first, and only by a monitor started with start --background, which is then started again.
    takeCode: false,
    // Which band each radio is on, by the interface name the router's log uses, such as { "eth7": "5 GHz" }.
    // Nothing is guessed here. The readers ask the router itself and remember the answer.
    bands: {},
  },
  alerts: { heavyUploadMbps: 20, heavyUploadMinutes: 5, staleSec: 90 },
  // Claude in the Ask tab. The caps keep a runaway page or script from spending the key: questions a minute, questions a day, answer size.
  claude: { enabled: false, model: 'claude-opus-5-5', effort: 'medium', maxPerMinute: 4, maxPerDay: 40, maxTokens: 4000, usage: { enabled: false, creditUsd: 0, limitUsd: 0 } },
  history: { keepDays: 30 },
  // A ping log some other window on this computer keeps (one line a second). Set, the monitor reads it once a minute for the
  // internet report card. It only reads the file. Empty: no report card.
  // ping is for a computer with no such window: an address that answers pings, in figures (a name cannot be looked up while the
  // internet is out, and that is the time that counts). Set (Windows only, with file a full path), the monitor
  // keeps the log itself: a hidden writer pings that address once a second into the file, and is started again when nothing is being added.
  // Empty: it starts no ping.
  pingLog: { file: '', enabled: true, ping: '' }, // enabled false leaves the file unread: netmon parts off ping-log
  // The log the game-streaming host on this computer keeps (Sunshine, or a program built from it). Set, the monitor reads it once
  // a minute for the stream report card: one line for each streaming session. log is the log file, or the folder the host keeps
  // its logs in. It only reads. Empty: no card. Use forward slashes or doubled backslashes: "C:/Program Files/Sunshine/config/sunshine.log".
  streamReport: { log: '', enabled: true }, // enabled false leaves the log unread: netmon parts off stream-report
  // Ask the name server this computer already uses (in most homes the gateway) who runs an outside address, so the page
  // can say Netflix instead of a number. One question at a time, at most perMinute a minute, each answer kept for a day.
  names: { reverseLookup: true, perMinute: 1 },
};

/** The page's looks, by the names the page itself uses for them. */
export const LOOKS = ['plain', 'house', 'dusk', 'acid'];

export const SAME_AS_ROUTER = "The gateway's address and the router's address are set to the same value. Set gateway.host to the gateway.";
/** Why the gateway must not be read with these settings, or null. The app and `netmon check` both ask this before any request. */
export function gatewayProblem(config) {
  const gw = config && config.gateway && config.gateway.host; const router = config && config.router && config.router.host;
  if (gw && router && gw !== 'auto' && String(gw).trim().toLowerCase() === String(router).trim().toLowerCase()) return SAME_AS_ROUTER;
  return null;
}

export function dataHome(env = process.env) {
  if (env.NETMON_HOME) return env.NETMON_HOME;
  if (process.platform === 'win32' && env.LOCALAPPDATA) return join(env.LOCALAPPDATA, 'homenet-monitor');
  return join(homedir(), '.homenet-monitor');
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  return out;
}

export const OLD_SYSLOG_BIND = 'The old router.syslog.bind setting is no longer used. Use router.listenOn.';

/** Settings that are no longer settings. Dropped from a saved file when it is loaded; returns the paths it found. */
function dropOld(c) {
  const found = [];
  const web = c.router && c.router.web; const syslog = c.router && c.router.syslog;
  if (isObj(web) && 'allowPlainHttp' in web) { delete web.allowPlainHttp; found.push('router.web.allowPlainHttp'); } // there is no plain sign-in (W6)
  if (isObj(syslog) && 'bind' in syslog) { delete syslog.bind; found.push('router.syslog.bind'); } // one way to choose the address: router.listenOn (V1)
  return found;
}

/**
 * A settings file saved before the settings were renamed: "asus" is now "router", and the gateway's
 * asusPort is routerPort. The old names are read as the new ones; where a file holds both, the new one wins.
 */
export function renameOld(f) {
  if (!isObj(f)) return f;
  const out = { ...f };
  for (const [old, now] of [['asus', 'router']]) {
    if (!(old in out)) continue;
    out[now] = isObj(out[old]) && isObj(out[now]) ? merge(out[old], out[now]) : now in out ? out[now] : out[old];
    delete out[old];
  }
  if (isObj(out.gateway)) {
    const g = { ...out.gateway };
    for (const [old, now] of [['asusPort', 'routerPort']]) { if (old in g) { if (!(now in g)) g[now] = g[old]; delete g[old]; } }
    out.gateway = g;
  }
  return out;
}

// Windows PowerShell and some editors start a saved file with an invisible mark (a byte order mark), which JSON.parse refuses.
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
// What a new install starts with where that differs from what an older settings file is read as: the Plain look, and any cable speed is fine.
const NEW_INSTALL = { look: 'plain', pc: { expectedLinkMbps: 0 } };

export function loadConfig({ home = dataHome(), overrides = {} } = {}) {
  const file = join(home, 'config.json');
  let fromFile = NEW_INSTALL;
  if (existsSync(file)) {
    try { fromFile = renameOld(readJson(file)); } catch (e) { throw new Error(`config.json could not be read: ${e.message}\nThe file is ${file}. A path in it is written with forward slashes, or with each backslash doubled.`); }
  }
  const c = merge(merge(DEFAULTS, fromFile), overrides);
  const ignored = dropOld(c);
  if (c.pingLog && typeof c.pingLog.ping === 'string') c.pingLog.ping = c.pingLog.ping.trim(); // the monitor and the log's writer both read it here
  if (!LOOKS.includes(c.look)) c.look = 'house';
  return { ...c, home, file, ignored };
}

/** Writes a change back to config.json, keeping what is already there. */
export function saveConfig(home, patch) {
  mkdirSync(home, { recursive: true });
  const file = join(home, 'config.json');
  // A settings file that is made here belongs to a new install, whichever command saved first, so it opens in the Plain look
  // and has the page's own switches for each part.
  // A file from before the look setting has no look in it, and that is how an older install is known and keeps the look it had.
  const cur = existsSync(file) ? renameOld(readJson(file)) : { ...NEW_INSTALL, pageSwitches: true };
  const next = merge(cur, patch);
  // A new file first, then a swap, so a power cut in the middle leaves the old settings and not half a file.
  const text = JSON.stringify(next, null, 2); const tmp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(tmp, text); renameSync(tmp, file); }
  catch { rmSync(tmp, { force: true }); writeFileSync(file, text); } // the swap was refused (a file held open on Windows): write it the plain way
  return next;
}

// ---- The router's addresses: which one is dialled, which one is accepted from, and which of this computer's is used. ----

const VIRTUAL = /vEthernet|Hyper-V|WSL|VMware|VirtualBox/i;
/** One entry per private IPv4 address on an adapter that is not virtual by name. Reads the adapter list only; sends nothing. */
export function ownNetworks(list = networkInterfaces()) {
  const out = [];
  for (const [name, addrs] of Object.entries(list || {})) {
    if (VIRTUAL.test(name)) continue;
    for (const a of addrs || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isRouterAddress(a.address)) out.push({ name, address: a.address, netmask: a.netmask });
  }
  return out;
}
export function ownAddresses(list = networkInterfaces()) { return ownNetworks(list).map((n) => n.address); }

/** The own IPv4 address of the adapter of that name, or null. */
export function addressOfAdapter(name, list = networkInterfaces()) {
  const a = (list[name] || []).find((x) => (x.family === 'IPv4' || x.family === 4) && !x.internal);
  return a ? a.address : null;
}

const maskBits = (m) => String(m || '').split('.').reduce((n, part) => n + ((Number(part) >>> 0).toString(2).match(/1/g) || []).length, 0);
/** The address of this computer's own network that holds `target`. The narrowest wins; two of the same width give null (X3). */
function widestHolding(target, networks) {
  const holding = (networks || []).filter((n) => onSameNetwork(n.address, target, n.netmask));
  if (!holding.length) return [];
  const widest = Math.max(...holding.map((n) => maskBits(n.netmask)));
  return holding.filter((n) => maskBits(n.netmask) === widest);
}
export function ownAddressOn(target, networks) {
  const best = widestHolding(target, networks);
  return best.length === 1 ? best[0].address : null;
}

export const NO_ROUTER_SIDE = "This computer has no address on the router's network right now, so the monitor is not connecting to it. If the PC left the router's Wi-Fi, the saved log is the way that remains.";

/** This computer's own address on the router's network, or null. Everything that dials the router asks this first (W2). */
export function routerSide(config, { networks = ownNetworks, houseAddress = isRouterAddress } = {}) {
  const host = config && config.router && config.router.host;
  if (!host || !houseAddress(host)) return null;
  return ownAddressOn(host, networks());
}

export const TWO_ROUTER_SIDES = "This computer has two connections on the router's network, so the monitor is not choosing between them and is not connecting to the router. Disconnect one of them and it carries on.";
/** Why there is no address to connect from: null when there is one, else the words for two connections or for none. */
export function routerSideProblem(config, { networks = ownNetworks, houseAddress = isRouterAddress } = {}) {
  if (routerSide(config, { networks, houseAddress })) return null;
  const host = config && config.router && config.router.host;
  if (host && houseAddress(host) && widestHolding(host, networks()).length >= 2) return TWO_ROUTER_SIDES;
  return NO_ROUTER_SIDE;
}

/** The default routes that could lead to the gateway: an address inside the house, and not the router's own address. */
export function gatewayCandidates(routes, { routerHost = null } = {}) {
  const router = String(routerHost || '').trim().toLowerCase();
  return (Array.isArray(routes) ? routes : []).filter((r) => r && isRouterAddress(r.nextHop) && !(router && String(r.nextHop).toLowerCase() === router))
    .sort((a, b) => (typeof a.metric === 'number' ? a.metric : Infinity) - (typeof b.metric === 'number' ? b.metric : Infinity) || 0);
}
/** The text PowerShell printed for the default routes (one object, a list, or nothing) as a list of routes. Not JSON gives an empty list. */
export function parseRouteList(text) {
  let v;
  try { v = JSON.parse(String(text || '').trim() || '[]'); } catch { return []; }
  return (Array.isArray(v) ? v : [v]).filter((r) => r && typeof r === 'object' && !Array.isArray(r)).map((r) => ({ nextHop: r.nextHop, metric: typeof r.metric === 'number' ? r.metric : null }));
}

/**
 * The gateway: the next hop of the lowest-ranked default route that is inside the house and is not the router's address.
 * With no router address and more than one next hop that qualifies, null: the monitor does not guess (X2).
 */
export function pickGateway(routes, { routerHost = null } = {}) {
  const c = gatewayCandidates(routes, { routerHost });
  if (!c.length) return null;
  if (!String(routerHost || '').trim() && new Set(c.map((r) => r.nextHop)).size > 1) return null;
  return c[0].nextHop;
}

const UNPROTECTED = 'The router sign-in is set to go unprotected, so it was not sent. Set router.web.https back to true. The monitor only signs in over the router\'s secure port.';
const PLAIN_PORT = "The router sign-in is set to the router's plain port, so it was not sent. Set router.web.port to the router's secure port, 8443 unless you changed it.";
const NOT_HOUSE = "The router's address is not a house address, so the monitor will not sign in to it from here.";
/** Why the router must not be dialled with these settings, or null. Asked by everything that dials, before anything else (X1). */
export function webProblem(config, { houseAddress = isRouterAddress } = {}) {
  const a = (config && config.router) || {}; const web = a.web || {};
  if (web.https !== true) return UNPROTECTED;
  if (Number(web.port) === 80) return PLAIN_PORT;
  if (!a.host || !houseAddress(a.host)) return NOT_HOUSE;
  return null;
}

/** May the router be dialled, and from which address: { from } or { stop: <words to print> }. Opens nothing, never throws. */
export function dialFrom(config, { networks = ownNetworks, houseAddress = isRouterAddress } = {}) {
  const problem = webProblem(config, { houseAddress });
  if (problem) return { stop: problem };
  const from = routerSide(config, { networks, houseAddress });
  return from ? { from } : { stop: routerSideProblem(config, { networks, houseAddress }) };
}

const isSet = (v) => v !== null && v !== undefined;
/**
 * The one address the router's messages are accepted from (V5). router.sendsFrom when it is set and acceptable, else null with
 * no fall back; router.host only when router.sendsFrom is not set, and only when it is a private IPv4 address.
 */
export function senderOf(config, { own = ownAddresses } = {}) {
  const a = (config && config.router) || {};
  if (isSet(a.sendsFrom)) return isSenderAddress(a.sendsFrom) && !own().includes(a.sendsFrom) ? a.sendsFrom : null;
  return isRouterAddress(a.host) ? a.host : null;
}

/**
 * The one address outside the house ranges that may open the page as well, or null: the address the router sends from, only
 * when the owner switched throughRouter on and that address is not a house address (a house address may open the page anyway).
 * A device behind the router arrives from it. It is only ever accepted from, never dialled and never shown.
 */
export function pageAlsoFrom(config, { own = ownAddresses } = {}) {
  if (!config || config.throughRouter !== true) return null;
  const from = senderOf(config, { own });
  return from && isSenderAddress(from) && !isHouseAddress(from) ? from : null;
}

export const SENDER_AGAIN = 'The address the router sends from needs setting again. Use netmon router-sender.';
/** The Router page's words when there is a router address or sender set but no acceptable sender. */
export function senderProblem(config, { own = ownAddresses } = {}) {
  const a = (config && config.router) || {};
  if (!isSet(a.sendsFrom) && !a.host) return null;
  return senderOf(config, { own }) ? null : SENDER_AGAIN;
}

const LISTEN_ON_WRONG = "router.listenOn is set to an address that is not on the router's network. Clear it, or set it to this computer's address there.";
const NO_LISTEN_SIDE = "This computer has no address on the router's network right now. The live log and the router sending its numbers wait until it is back.";
const NO_LISTEN = "The monitor could not work out which of this computer's addresses the router can reach. Set router.listenOn to it.";
const ownOf = (networks) => () => networks().map((n) => n.address);
// The (X4) case: a house sender, and router.listenOn set to an address not on the sender's network by its own adapter's mask.
function listenOnWrong(config, networks, houseAddress) {
  const on = config.router && config.router.listenOn; if (!isSet(on)) return false;
  const sender = senderOf(config, { own: ownOf(networks) });
  if (!sender || !houseAddress(sender)) return false;
  const net = networks().find((n) => n.address === on);
  return !net || !onSameNetwork(on, sender, net.netmask);
}

/**
 * The one address of this computer that the live log and the push listener listen on (V2, W4). Opens no socket and looks up
 * no name. Throws a plain sentence when there is none that fits.
 */
export function listenAddressFor(config, { networks = ownNetworks, houseAddress = isHouseAddress, adapterAddress = addressOfAdapter } = {}) {
  const a = config.router || {}; const gw = (config.gateway && config.gateway.host) || null;
  const nets = networks();
  let pick = null;
  if (isSet(a.listenOn)) {
    if (listenOnWrong(config, () => nets, houseAddress)) throw new Error(LISTEN_ON_WRONG);
    pick = a.listenOn;
  } else {
    const sender = senderOf(config, { own: ownOf(() => nets) });
    if (sender && houseAddress(sender)) {
      pick = ownAddressOn(sender, nets);
      if (!pick) throw new Error(NO_LISTEN_SIDE);
    } else if (gw && gw !== 'auto' && houseAddress(gw)) pick = ownAddressOn(gw, nets);
    else if (gw === 'auto' && config.pc && config.pc.adapter) pick = adapterAddress(config.pc.adapter) || null;
  }
  if (!pick || !nets.some((n) => n.address === pick) || !houseAddress(pick)) throw new Error(NO_LISTEN);
  return pick;
}

/**
 * The address the page listens on for the house: the listeners' own answer, or, where the settings do not say which that is, the only
 * house address this computer has. A new install has none of those settings, and listening on every address makes Windows ask, which can
 * leave rules that block the page. With two addresses and nothing set it is not guessed, and a wrong router.listenOn is told, not passed over.
 */
export function pageAddressFor(config, { networks = ownNetworks, houseAddress = isHouseAddress, ...more } = {}) {
  try { return listenAddressFor(config, { networks, houseAddress, ...more }); } catch (e) {
    if (isSet(config.router && config.router.listenOn)) throw e;
    const own = networks().map((n) => n.address).filter(houseAddress);
    if (own.length === 1) return own[0];
    throw new Error(own.length ? `The monitor could not work out which of this computer's addresses (${own.join(', ')}) the phones in the house use. Set router.listenOn in config.json to that one, then start the monitor again.`
      : 'This computer has no address inside a house right now, so phones have nothing to open. Is its cable or Wi-Fi connected?');
  }
}

/** A word on the Router page about the two sender settings, or null (W3, X4). Never guesses; the typed sender still decides. */
export function senderNote(config, { networks = ownNetworks } = {}) {
  if (listenOnWrong(config, networks, isHouseAddress)) return LISTEN_ON_WRONG;
  if (isSet(config.router && config.router.sendsFrom) && routerSide(config, { networks })) {
    return "Both the router's address and a separate address it sends from are set. If the PC is on the router's own network, clear the second one with netmon router-sender --clear.";
  }
  return null;
}

/** Where the sample page listens. Always this computer only: it takes no passcode, so no setting and no flag can widen it. */
export const DEMO_BIND = '127.0.0.1';
export const DEMO_BIND_NOTE = 'The sample page stays on this computer, so --bind is not used.';
/** The address demo listens on, and a line to print when --bind was given (true or a value). Neither --bind nor the saved bind is looked at. */
export const demoListen = (bindFlag = null) => ({ bind: DEMO_BIND, note: bindFlag === null || bindFlag === undefined ? null : DEMO_BIND_NOTE });

/** The sentence for a push port the monitor would refuse, or null. A missing port is 8788. */
export const PUSH_PORT_WRONG = "The port for the router's numbers must be a number from 1 to 65535.";
export const pushPortProblem = (port) => (port === undefined || port === null || (Number.isInteger(port) && port >= 1 && port <= 65535) ? null : PUSH_PORT_WRONG);

export const PUSH_KEY_NAME = 'router-push-key';
/** A push key is at least 32 characters of letters, digits, - and _. */
export const isPushKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(k);

/**
 * What the push listener needs, or null when push is off, no sender is known, or no valid key is saved right now.
 * The key itself is never a field. getKey reads the saved key at most once in any five minutes and gives the remembered
 * answer in between, so a post does not start PowerShell on Windows (Y10); a vault with a cheap check of whether the key
 * is still saved is asked that at every call, so a removed key is refused at once. A vault that can also say when the
 * key file last changed is asked that too, so a new key is read at once. Without these, within five minutes.
 */
export function pushOptions(config, secrets, { now = Date.now } = {}) {
  const p = config && config.router && config.router.push;
  if (!p || p.enabled !== true) return null;
  const from = senderOf(config); if (!from) return null;
  const readKey = () => { let k = null; try { k = secrets.read(PUSH_KEY_NAME); } catch { return null; } return isPushKey(k) ? k : null; };
  const stillSaved = () => { if (typeof secrets.has !== 'function') return true; try { return secrets.has(PUSH_KEY_NAME) === true; } catch { return false; } };
  let remembered = null; let readAt = null; let stampSeen;
  const stampNow = () => { if (typeof secrets.stamp !== 'function') return undefined; try { return secrets.stamp(PUSH_KEY_NAME); } catch { return undefined; } };
  const getKey = () => {
    // Gone is forgotten: a key made after this one was removed is read at once, never the removed one (review finding 2).
    if (!stillSaved()) { remembered = null; readAt = null; return null; }
    const t = now();
    const stamp = stampNow();
    if (readAt === null || t - readAt >= 300e3 || t < readAt || stamp !== stampSeen) { remembered = readKey(); readAt = t; stampSeen = stamp; }
    return remembered;
  };
  if (!getKey()) return null;
  // The saved port as it is: missing is 8788; anything else is checked by the caller, so 0 or "8788" is refused, not replaced.
  return { getKey, from, port: p.port === undefined || p.port === null ? 8788 : p.port };
}
