// netmon router-check: looks at the router in levels and stops at the first one that is not allowed or does not pass.
// Level 0 sends nothing, level 1 only opens connections, level 2 only shows a certificate, level 3 (only with signIn) does one
// sign-in, two reads and a sign-out. It never opens the router's plain port, and it never sends a request without signIn.
// Kept out of bin/netmon.js so that a test can call it. The report holds no address, hardware address, name or fingerprint.
import { dialFrom, ownNetworks, senderOf, NO_ROUTER_SIDE, TWO_ROUTER_SIDES } from './config.js';
import { isRouterAddress, isHouseAddress } from './util.js';
import { RouterWebSource, checkPin, fetchFingerprint, readAppGet } from './sources/router-http.js';
import { canConnect, readInterfaces } from './net-probe.js';
import { leaks } from './scrub.js';
import { RUNNING } from './router-capture.js';
import { notAnswering } from './router-trust.js';
import { cleanWlBands, BAND_NAMES } from './sources/router-parsers.js';

const NOT_HOUSE = "The router's address in the settings is empty or not a house address, so the monitor will not connect to it. If your gateway passes its outside address to the router, that is expected: The PC could only reach the router across the public side, which the monitor does not do. The saved log, the live log and the router sending its numbers are the ways that remain.";
const SWITCHED_OFF = 'Switched off in the settings, so the monitor does not connect to the router\'s sign-in page.';
const WEB_OPEN = "The router's sign-in page can be reached from the PC. Every device on the network the PC shares with the router can reach it too. On the router's own network that is how a home router normally is; on the gateway's network it is worth knowing.";
const SSH_OPEN = "The router's SSH answers from the PC. The design wants SSH off except for the minutes the push set-up needs, and never reachable from the gateway's network.";
const WEAK_HOST = "Windows is set to pass or accept traffic across this computer's connections. The monitor did not change that and will not. It is worth knowing before the PC stays on two networks, and it means a connection the monitor makes from one address is not certain to leave by that adapter.";
const GUARD_WORDS = 'The record of router sign-ins says to wait or to stop, so nothing was sent.';
const VIRTUAL = /vEthernet|Hyper-V|WSL|VMware|VirtualBox|Loopback/i;
const MIN_GAP_MS = 60e3; // the guard's own gap between two sign-in tries
const PORT_PLAIN = "is the router's plain web port, which the monitor never opens, so it was not tried.";
const PORT_BAD = 'is not a whole number from 1 to 65535, so it was not tried.';
const portProblem = (p) => (p === 80 ? PORT_PLAIN : Number.isInteger(p) && p >= 1 && p <= 65535 ? null : PORT_BAD);
const CHANGED = "The router's certificate has changed since you trusted it, so nothing was sent. If you reset the router or updated its firmware, run netmon router-pin --reset, then netmon router-pin --trust and compare it with what your browser shows, as it asks. If you did neither, leave it alone: something else may be answering.";
const NONE_TRUSTED = 'none trusted yet. Run netmon router-pin --trust to compare the one the router shows with what your browser shows, then run this again.';
const NO_CERT = 'The router did not show a security certificate, so nothing was sent.';
const SEAT_OPEN = 'a sign-out was sent and no answer came, so the router may keep its admin seat until it lets go by itself.';
const SIGN_IN_WORDS = {
  locked: 'The router has locked its sign-in page after wrong tries. Sign in to the router yourself once it lets you, then save the login again.',
  seat: "Someone is signed in to the router's admin page, so the monitor did not sign in.",
  certificate: "The router's security certificate is not the one you trusted, so nothing was sent.",
  untrusted: "The router's security certificate has not been trusted yet, so nothing was sent.",
  slow: 'The router did not answer in time.',
  answer: 'The router answered with something the monitor cannot read.',
  empty: 'The router kept signing the monitor out.',
  login: 'No router login has been saved on this computer yet.',
};
// Saving a login clears the count of refused tries, so a wrong password saved again gets two more: the router's own page comes first.
const CHECK_FIRST = "Sign in to the router's own page in your browser with the same name and password, then sign out there. If that works, save them again with netmon router-login.";
/** The words for a sign-in or read that failed. A refusal is described from what the guard knows now, never by guessing. */
function failureWords(kind, guard) {
  if (kind === 'refused') {
    return guard.state().stopped
      ? `The router did not accept the sign-in, and the monitor has now stopped trying. ${CHECK_FIRST}`
      : `The router did not accept the sign-in. One more wrong try and the monitor stops. Before anything tries again, stop the monitor if it is running. ${CHECK_FIRST}`;
  }
  return SIGN_IN_WORDS[kind] || 'The router could not be reached.';
}
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const isText = (v) => typeof v === 'string' && v !== '';

/** One line of the report, as it is printed: "item: value" for a value, then ". note" for a sentence. */
export const renderLine = (l) => `  [${l.result}] ${l.item}${l.value ? `: ${l.value}` : ''}${l.note ? `. ${l.note}` : ''}`;

/**
 * The self-check of a finished report; throws a plain sentence when it finds anything. Addresses, hardware addresses and the held
 * values are looked for in the whole text. The names in the router's answers are looked for in the value of every level 3 line:
 * those values are digits and fixed joining words only, and the report's own sentences (which use ordinary words a device may be
 * called too, such as the PC or Windows) are never the place a name is looked for.
 * @param {{text: string, lines: Array<{level: number, value?: string}>, answers: object[], must: string[]}} o
 */
export function assertReportClean({ text, lines, answers, must }) {
  let found = leaks(text, must.join('\n') || 'none', must);
  if (answers.length) {
    const values = lines.filter((l) => l.level === 3 && l.value !== undefined).map((l) => l.value).join('\n');
    found = [...found, ...leaks(values, JSON.stringify(answers), must)];
  }
  if (found.length) throw new Error('Something private was in the router check report, so it was not shown.');
}

/**
 * The level 3 lines made from what the router answered. Counts and yes or no only. The item and the note are fixed wording written
 * here; the value is digits and the joining word "of" and nothing else, so no word of the router's can be in any line.
 * @param {{reads: Array<object|null>, wlBands: object|null, problem: string|null}} o
 */
function summarizeReads({ reads, wlBands, problem }) {
  const out = []; const add = (item, result, value = '', note = '') => out.push({ level: 3, item, result, note, ...(value !== '' ? { value: String(value) } : {}) });
  const bandsSet = Object.keys(cleanWlBands(wlBands).bands).length > 0;
  const [a, b] = reads.map((x) => (x ? readAppGet(x, { wlBands }) : null));
  if (!a) { add('The router gave its device list', 'no', '', problem || 'The first read came back empty or signed out.'); return out; }
  const has = (f) => a.clients.filter(f).length;
  add('Devices connected', 'yes', a.clients.filter((c) => c.online).length);
  add('Devices listed', 'yes', a.clients.length);
  if (bandsSet) add('Devices with a band', 'yes', has((c) => c.conn !== 'Wired' && c.conn !== 'Wi-Fi'));
  else add('Devices with a band', 'not checked', '', 'Which number means which band is not set (router.web.wlBands), so bands are not told apart.');
  // Counts only: the Wi-Fi number is a small whole number and nothing else from the router's answer goes into these words.
  const nums = a.info.wifiNumbers || [];
  if (!nums.length) add('Devices by Wi-Fi number', 'no', '', 'No device reported a Wi-Fi number.');
  else {
    const said = nums.map((w) => `${nums[0] === w ? 'Wi-Fi number' : 'number'} ${w.number}: ${w.devices} ${w.devices === 1 ? 'device' : 'devices'}`).join(', ');
    const open = nums.some((w) => !w.band);
    add('Devices by Wi-Fi number', 'yes', '', `${said}.${open ? ' Nothing in the router\'s answer says which band a number is. To name the bands, pick one device whose band you know, find its number on the Router page (it lists the devices under each number), and set router.web.wlBands in the settings, for example {"1": "2.4 GHz", "2": "5 GHz"}.' : ''}`);
  }
  add('Devices with a signal reading', 'yes', has((c) => c.rssi != null));
  add('Devices with a link speed', 'yes', has((c) => c.linkDownMbps != null || c.linkUpMbps != null));
  add('The band settings could be read', a.info.bands ? 'yes' : 'no');
  if (!b) add('Traffic counters that rose between the two reads (out of all the router has)', 'not checked', '', problem || 'The second read came back empty or signed out.');
  else {
    const ga = a.info.groups || {}; const gb = b.info.groups || {};
    const rose = Object.entries(gb).filter(([k, g]) => (ga[k] || {}).rxBytes < g.rxBytes || (ga[k] || {}).txBytes < g.txBytes).length;
    add('Traffic counters that rose between the two reads (out of all the router has)', rose ? 'yes' : 'no', `${rose} of ${Object.keys(gb).length}`);
  }
  return out;
}

/**
 * @param {object} o
 * @param {object} o.config
 * @param {boolean} o.hasLogin  a router login is saved on this computer
 * @param {() => string|null} [o.getPassword]  only asked at level 3
 * @param {object} o.guard  the sign-in guard (openGuard in the app, memoryGuard in tests)
 * @param {boolean} [o.signIn]  level 3 is only tried when this is true
 * @param {boolean} [o.monitorRunning]  the monitor is running with the web reader on
 * @param {number} [o.upTo]  the highest level that may run; `netmon check` asks for 1, so it opens no certificate handshake
 * @returns {Promise<{level: 0|1|2|3, lines: Array<{level: number, item: string, result: 'yes'|'no'|'not checked'|'stopped', note: string}>, text: string}>}
 */
export async function routerCheck({
  config, hasLogin, getPassword = () => null, guard, signIn = false, monitorRunning = false, connect = canConnect, interfaces = readInterfaces,
  houseAddress = isRouterAddress, networks = ownNetworks, now = Date.now, waitMs = 10000, upTo = 3
}) {
  const router = config.router || {}; const web = router.web || {};
  const lines = []; let level = 0; let stopped = false;
  const add = (lv, item, result, note = '', value = '') => { lines.push({ level: lv, item, result, note, ...(value !== '' ? { value } : {}) }); };
  const answers = [];
  const own = networks().map((n) => n.address);
  const ROUTER_SIDE = "This computer has an address on the router's network";

  // ---- level 0: the settings, and nothing sent ----
  const state = guard.state(); // a look that records nothing
  if (state.stopped) add(0, 'The monitor may try the router sign-in', 'stopped', 'The record of router sign-ins says to stop. '.concat(CHECK_FIRST));
  else {
    const since = state.lastTryAt === null ? MIN_GAP_MS : Math.max(0, now() - state.lastTryAt);
    if (since < MIN_GAP_MS) add(0, 'The monitor may try the router sign-in', 'no', `The last try was less than a minute ago, so the next one waits about ${Math.ceil((MIN_GAP_MS - since) / 1000)} seconds.`);
    else add(0, 'The monitor may try the router sign-in', 'yes');
  }
  add(0, 'A router login is saved on this computer', hasLogin ? 'yes' : 'no', hasLogin ? '' : 'Run netmon router-login.');
  add(0, 'A router certificate is trusted', web.pin ? 'yes' : 'no', web.pin ? '' : 'Run netmon router-pin --trust.');
  const sender = senderOf(config, { own: () => own });
  const senderSet = router.sendsFrom !== null && router.sendsFrom !== undefined;
  const wlIgnored = cleanWlBands(web.wlBands).ignored;
  if (wlIgnored) add(0, 'The Wi-Fi band numbers in the settings (router.web.wlBands)', 'no', `Some entries were ignored. Each key must be a whole number from 1 to 9 and each value one of: ${BAND_NAMES.join(', ')}.`);
  add(0, "Where the router's messages come from", sender ? 'yes' : 'no', '', sender ? (isHouseAddress(sender) ? 'a house address' : 'an outside address') : senderSet ? 'set, but not usable' : 'not set');

  let from = null;
  if (!isText(router.host) || !houseAddress(router.host)) {
    add(0, "The router's address is a house address", 'stopped', NOT_HOUSE);
    add(0, ROUTER_SIDE, 'not checked', 'Not asked, because the router has no house address to look for.');
    stopped = true;
  } else if (web.enabled !== true) {
    add(0, 'The router sign-in is switched on', 'no', SWITCHED_OFF);
    add(0, ROUTER_SIDE, 'not checked', 'Not asked, because the sign-in is switched off.');
    stopped = true;
  } else {
    // The one question about the settings and the link. It is asked once; a stop gives its own words.
    const dial = dialFrom(config, { networks, houseAddress });
    if (dial.stop === NO_ROUTER_SIDE || dial.stop === TWO_ROUTER_SIDES) {
      add(0, ROUTER_SIDE, 'no', dial.stop);
      stopped = true;
    } else if (dial.stop) {
      add(0, 'The monitor may sign in to the router', 'stopped', dial.stop);
      add(0, ROUTER_SIDE, 'not checked', 'Not asked, because the settings stopped the check first.');
      stopped = true;
    } else {
      from = dial.from;
      add(0, ROUTER_SIDE, 'yes');
    }
  }
  if (from) {
    const list = await interfaces();
    if (!list) add(0, "Windows keeps this computer's connections apart", 'not checked', 'Could not be read here.');
    else {
      const loose = list.some((x) => !VIRTUAL.test(x.name) && (x.weakHostSend || x.weakHostReceive || x.forwarding));
      add(0, "Windows keeps this computer's connections apart", loose ? 'no' : 'yes', loose ? WEAK_HOST : '');
    }
  }

  // ---- level 1: open a connection to each port and close it again. A port that is 80 or not a real port is never dialled. ----
  if (!stopped && upTo >= 1) {
    level = 1;
    const webBad = portProblem(web.port);
    if (webBad) {
      add(1, "The router's secure sign-in page answers", 'not checked', `The admin port in the settings ${webBad}`);
      add(1, "The router's SSH answers", 'not checked', 'Not tried, because the admin port in the settings is not usable and nothing is dialled then.');
      stopped = true;
    } else {
      const admin = await connect(router.host, web.port, { localAddress: from });
      add(1, "The router's secure sign-in page answers", admin ? 'yes' : 'no', admin ? WEB_OPEN : `The router's sign-in page did not answer from the PC, so nothing was sent. ${notAnswering(`the router's own address, with https:// in front and :${web.port} after it,`)}`);
      if (!admin) stopped = true;
    }
    const sshPort = router.ssh && router.ssh.port; const sshBad = portProblem(sshPort);
    if (webBad) { /* the SSH line is already there */ } else if (sshBad) add(1, "The router's SSH answers", 'not checked', `The SSH port in the settings ${sshBad}`);
    else {
      const ssh = await connect(router.host, sshPort, { localAddress: from });
      add(1, "The router's SSH answers", ssh ? 'yes' : 'no', ssh ? SSH_OPEN : 'That is as it should be.');
    }
  }

  // ---- level 2: show the certificate, send nothing. Anything but a match stops the check here. ----
  if (!stopped && upTo >= 2) {
    level = 2;
    const item = "The router's certificate is the one you trusted";
    if (!web.pin) { add(2, item, 'no', NONE_TRUSTED); stopped = true; }
    else {
      let seen = null;
      try { seen = await fetchFingerprint({ host: router.host, port: web.port, localAddress: from }); } catch { seen = null; }
      const verdict = checkPin(seen, web.pin);
      if (verdict === 'match') add(2, item, 'yes');
      else {
        add(2, item, 'no', verdict === 'changed' ? CHANGED : verdict === 'untrusted' ? NONE_TRUSTED : NO_CERT);
        stopped = true;
      }
    }
  }

  // ---- level 3: one sign-in, two reads, one sign-out. Only here is the certificate known to match. ----
  if (!stopped && upTo >= 3) {
    if (!signIn) add(3, 'One sign-in and two reads', 'not checked', 'Add --sign-in to try one.');
    else {
      const may = guard.mayTry();
      const why = !hasLogin ? SIGN_IN_WORDS.login : monitorRunning ? RUNNING : !may.ok ? (may.note || GUARD_WORDS) : null;
      if (why) { add(3, 'One sign-in and two reads', 'stopped', why); stopped = true; }
      else {
        level = 3;
        const reader = new RouterWebSource({ host: router.host, port: web.port, user: web.user, pin: web.pin, getPassword, guard, now, from: () => from, wlBands: web.wlBands || null });
        const reads = [];
        let signed = false; let problem = null; let answered;
        try {
          signed = await reader.login();
          if (signed) {
            reads.push(await reader.fetchOnce());
            await wait(waitMs);
            reads.push(await reader.fetchOnce());
          }
        } catch (e) { problem = failureWords(e && e.kind, guard); } finally {
          answered = await reader.logout(); // undefined when there is no sign-in to end
        }
        for (const x of reads) answers.push(x);
        if (!signed && !problem) add(3, 'Signed in to the router', 'stopped', GUARD_WORDS);
        else if (!signed) add(3, 'Signed in to the router', 'no', problem);
        if (!signed) stopped = true;
        else {
          add(3, 'Signed in to the router', 'yes', answered === true ? 'Once, and the router answered the sign-out.' : `Once; ${SEAT_OPEN}`);
          lines.push(...summarizeReads({ reads, wlBands: web.wlBands || null, problem }));
        }
      }
    }
  }

  const text = [
    'Router check', ...lines.map(renderLine),
    stopped ? `The check stopped at level ${level}.` : `The check went as far as level ${level}.${!signIn && hasLogin && level === 2 && !state.stopped && !state.refused ? ' To try the login once: netmon router-check --sign-in' : ''}`,
  ].join('\n');

  // The report must hold none of the values below, in any form. At levels 0 to 2 the router has answered nothing, so the values
  // themselves are the input, which keeps it from being empty. Where the router did answer, the names in its answers are looked
  // for in the value of every level 3 line, which holds digits only; the report's own sentences use ordinary words (The PC,
  // Windows, Router) that a device may be called too. Addresses and hardware addresses are looked for everywhere.
  // (assertReportClean has the details.)
  const pin = isText(web.pin) ? web.pin : null;
  const must = [router.host, router.sendsFrom, router.listenOn, ...own, pin, pin && pin.replace(/[^0-9A-Fa-f]/g, '')].filter(isText);
  assertReportClean({ text, lines, answers, must });
  return { level, lines, text };
}
