// The router steps of the setup screens (netmon setup screens): its address, its login, the certificate code and one test sign-in.
// Each is one press. They save what the typed walk saves (netmon setup router) and are stricter in three places:
// - reading the router stays switched off until the test sign-in has worked, so a monitor that starts never makes the first one;
// - after one refusal nothing is sent until the password has been entered again, and the count goes on, so a second one locks;
// - the router is asked once a minute at most, whatever is pressed.
// The monitor is stopped while they run, and started again no sooner than five minutes after, also when setup is closed and opened
// again in between: src/setup-rest.js keeps the times. The refusals are counted and kept on disk by src/router-guard.js, which nothing
// here changes. The password never comes through here: login.ask() has Windows take it.
import { layoutOf, bareAddress, routerAddressProblem, restartWaitMs } from './setup-steps.js';
import { dialFrom, ownNetworks, NO_ROUTER_SIDE } from './config.js';
import { isRouterAddress } from './util.js';
import { trustCertificate, notAnswering } from './router-trust.js';
import { routerCheck } from './router-check.js';
import { MIN_WAIT_MS } from './keeper.js';
import { openRest } from './setup-rest.js';

const GAP_MS = 60e3; // the router is never asked twice within a minute
const RUNS = { error: 'The monitor is running, and it is stopped for the router steps. Press "Connect my router" to go on.', at: 'running' };
const OTHER_CODE = 'The code the router shows is not the one you trusted, so no sign-in was tried. If you reset the router or updated its firmware, press "Paste another code" and copy it from your browser again. If you did neither, stop here: something else may be answering as the router.';
const NO_MATCH = 'What you pasted did not match what the router showed, so nothing was saved. No sign-in was tried. A mismatch can mean a copying slip, or a different device answering as the router. Copy the line named Certificate again, not Public Key.';

/**
 * act(press) does one step and answers {} or { error, at }: at names the screen the words belong to. facts() is what the screens draw.
 * Everything that touches this computer or the router is handed in, so a test runs it against a made-up router.
 * @param {object} o
 * @param {() => object} o.load  the settings  @param {(patch: object) => void} o.write
 * @param {() => {ip: string, kind: string|null}|null} o.firstBox  as Windows already holds it
 * @param {object} o.guard  the sign-in guard (openGuard in the app)
 * @param {{has: () => boolean, password: () => string|null, ask: (user: string, save: () => void) => Promise<number>}} o.login
 *   ask has Windows take the password, runs save when it is stored, and answers with how many characters came in
 * @param {{running: () => Promise<boolean>, kept: () => boolean, stop: (o: {up: boolean, kept: boolean}) => Promise<string|null>, start: () => Promise<void>}} o.monitor
 *   kept: it is set to be kept running hidden; stop answers with words when it could not
 * @param {object} [o.rest]  what is kept from one setup window to the next (openRest in the app)
 * @param {(line: string) => void} o.log
 */
export function createRouterSteps({ load, write, firstBox, guard, login, monitor, log, networks = ownNetworks, houseAddress = isRouterAddress, now = Date.now, rest = openRest(null, { now }), minWaitMs = MIN_WAIT_MS, readGapMs = 10e3, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let begun = false; // the router steps were begun in this window, so no monitor is running
  let entered = false; // the password was entered since the last refusal, and that one still counts
  let starting = null; let launching = null; let startedAt = 0; // the start that is on its way: { at, timer }, the one going out right now, and when the last one went out
  let looks = 0; let signs = 0; let devices = null; let cut = false; // cut: the last refusal is only counted as one, because setup was cut off during that sign-in

  const wrongHost = (host, cfg) => routerAddressProblem(host, cfg, firstBox(), houseAddress);
  /** Where the sign-ins stand. stop: nothing is sent until the password is entered again. lock: nothing more is sent from these screens. */
  const stand = () => { let g = guard.state(); if (g.lastTryAt > now()) { guard.mayTry(); g = guard.state(); } return { lock: g.stopped === 'locked' ? 'router' : g.refused >= 2 ? 'setup' : '', stop: !entered && Boolean(g.stopped || g.refused), refused: g.refused || (g.stopped ? 1 : 0), lastTryAt: g.lastTryAt || 0 }; };
  const waitMs = () => Math.min(GAP_MS, Math.max(0, Math.max(rest.get().askedAt, stand().lastTryAt) + GAP_MS - now()));
  const tooSoon = () => { const s = Math.ceil(waitMs() / 1000); return s ? { error: `The router is asked once a minute at most, so nothing was sent yet. Press again in ${s} ${s === 1 ? 'second' : 'seconds'}.` } : null; };
  const asking = () => rest.set({ askedAt: now() }); // before the router is asked and after, so it counts from the end, and also if setup is cut off
  const notYet = () => { if (starting) clearTimer(starting.timer); starting = null; };
  /** Why the steps may go on. again: a monitor was stopped for them and is to be started again  asked: none was, but a start was asked for  idle: neither. A start that was dealt with by hand or in another window is off here too */
  const held = () => { const r = rest.get(); if (starting && !r.again) notYet(); return launching ? '' : r.again ? (r.stoppedAt ? 'again' : 'asked') : begun ? 'idle' : ''; };
  const restMs = () => { const r = rest.get(); return restartWaitMs({ stoppedAt: r.stoppedAt, lastLive: r.askedAt, now: now(), minWaitMs }); };
  const runs = async () => (await monitor.running()) || monitor.kept();
  /**
   * Only a start that went out ends the "to be started again", so one that fails or is cut off is not forgotten. Nor is one that came back
   * with nothing started, as when something else answers on the monitor's port: a start that went out leaves the monitor kept running
   * hidden, so while none is kept it is still to be started. A second press gets the one that is on its way.
   */
  const start = () => {
    if (launching) return launching;
    begun = false; startedAt = now(); const r = rest.get();
    launching = (r.again && r.stoppedAt && monitor.kept() ? Promise.resolve() : monitor.start()) // kept again since it was stopped: another window has just started it
      .then(() => { launching = null; if (rest.get().again && !monitor.kept()) startedAt = 0; else if (rest.mine()) rest.set({ again: false, stoppedAt: 0, started: null }); }, (e) => { launching = null; startedAt = 0; throw e; });
    return launching;
  };

  async function begin() {
    if (stand().lock) return {}; // nothing is sent any more, so there is nothing to stop the monitor for
    let up = await monitor.running(); if (launching) { try { await launching; } catch { /* still to be started */ } up = await monitor.running(); }
    const kept = monitor.kept();
    if (up && !kept) {
      if (begun) { notYet(); rest.set({ again: false }); } // it was seen to be stopped here, so this one was started since
      begun = false;
      return { error: rest.get().again ? 'The monitor that was stopped for the router steps still answers. It can take a minute to end: press the button again then. If it was started in a window of its own, stop it there first.'
        : 'The monitor that is running was started in a window of its own, so setup does not stop it. Stop it there, or with: netmon stop. Then press the button again. Nothing was changed.' };
    }
    notYet();
    if (kept) { // noted before the stop: a window that is cut off during it leaves word that the monitor is to come back, and that it was still stopping
      startedAt = 0; rest.set({ again: true, stoppedAt: now(), stopping: true }); const no = await monitor.stop({ up, kept });
      rest.set({ stoppedAt: now(), stopping: false }); // the rest counts from the end of the stop, also of one that did not work: that monitor may have been ending all the while
      if (no) { if (monitor.kept()) rest.set({ again: false }); else finish(); return { error: no }; } // no longer kept: it may still end by itself, so it is looked after like one that was stopped
    }
    begun = true; return {};
  }

  function address({ host: given }, cfg) {
    const host = bareAddress(typeof given === 'string' ? given.slice(0, 100) : ''); const wrong = wrongHost(host, cfg);
    if (wrong) return { error: `${wrong} Nothing was saved.` };
    // Looks at this computer's own addresses only: told here, before a password is asked for.
    const { stop } = dialFrom({ ...cfg, router: { ...cfg.router, host } }, { networks, houseAddress });
    if (stop) return { error: stop === NO_ROUTER_SIDE ? `This computer is not on the network of ${host}, so it could not read a router there. If the address is right, connect this computer to the router first, by its cable or its Wi-Fi. Nothing was saved.` : `${stop} Nothing was saved.` };
    if (host !== cfg.router.host) write({ router: { host, web: { pin: null, enabled: false } } }); // another address is another box: its code is compared afresh
    return {};
  }

  async function askLogin({ user: given }) {
    const user = typeof given === 'string' ? given.trim() : '';
    if (!user || user.length > 64 || /[\u0000-\u001f\u007f]/.test(user)) return { error: 'That is not a name a router signs in with (64 characters at most, and only ones a key types). Nothing was saved.' };
    let received;
    try { received = await login.ask(user, () => write({ router: { web: { user, enabled: false } } })); } catch (e) { return { error: e.message }; }
    const before = guard.state(); entered = Boolean(before.refused || before.stopped);
    if (entered) rest.set({ trying: { refusals: 1, since: before.lastTryAt } });
    guard.clear();
    if (entered) { guard.tried(); guard.refused({ known: true }); rest.set({ trying: null }); } // the refusal still counts: the next one is the second, and not sooner than in a minute
    return { received };
  }

  async function compare({ code }, cfg) {
    const typed = String(code ?? '').replace(/[\s:]/g, '');
    if (!/^[0-9a-f]{64}$/i.test(typed)) return { error: 'The whole code is 64 letters and numbers. Nothing was sent to the router.' };
    const wait = tooSoon(); if (wait) return wait;
    const { host } = cfg.router; const { port } = cfg.router.web; const dial = dialFrom(cfg, { networks, houseAddress });
    if (dial.stop) return { error: `${dial.stop} Nothing was sent.` };
    looks++; asking(); let r;
    try { r = await trustCertificate({ host, port, localAddress: dial.from, ask: async () => typed, show: () => {}, save: (pin) => write({ router: { web: { pin, enabled: false } } }), houseAddress }); }
    catch (e) { log(`The router's certificate could not be read: ${e.message}`); return { error: `The router did not answer at that address, so nothing was saved. ${notAnswering(`https://${host}:${port}`)}` }; }
    finally { asking(); }
    return r.saved ? {} : { error: r.why === 'no-match' ? NO_MATCH : 'The router did not show a security certificate, so nothing was saved.' };
  }

  async function signIn(_, cfg) {
    const wait = tooSoon(); if (wait) return wait;
    const before = guard.state(); let r = null;
    rest.set({ askedAt: now(), trying: { refusals: before.refused + 1, since: before.lastTryAt } }); // trying: so a setup that is cut off before the router has answered is known to have tried
    // The check looks at the settings first, and would stop at the switch that stays off until this has worked.
    try { r = await routerCheck({ config: { ...cfg, router: { ...cfg.router, web: { ...cfg.router.web, enabled: true } } }, hasLogin: true, getPassword: login.password, guard, signIn: true, networks, houseAddress, now, waitMs: readGapMs }); }
    catch (e) { log(`The test sign-in could not be finished: ${e.message}`); }
    rest.set({ askedAt: now(), trying: null }); cut = false; if (r && r.level >= 2) looks++;
    const after = guard.state(); if (after.lastTryAt !== before.lastTryAt) signs++;
    if (after.refused > before.refused || (after.stopped && !before.stopped)) { entered = false; return {}; } // facts() says the rest
    if (!after.refused) entered = false; // it worked: a refusal the monitor meets later stops these steps like any other
    const line = (item) => (r ? r.lines.find((l) => l.item === item) : null) || {};
    const listed = line('Devices listed').value;
    if (listed !== undefined) { write({ router: { web: { enabled: true } } }); devices = Number(listed); return {}; }
    if (line('Signed in to the router').result === 'yes') return { error: 'The router accepted the sign-in, but its device list could not be read, so reading it stays off. Wait a minute, then try again.' };
    const why = r && r.lines.filter((l) => l.level === r.level && l.note && l.result !== 'yes' && !/SSH/.test(l.item)).pop();
    if (why && /certificate (has changed|is not the one)/.test(why.note)) return { error: OTHER_CODE, at: 'code' };
    return { error: why ? why.note : 'The test could not be finished. The window setup was started from says why.' };
  }

  /** The end of the router steps: a monitor that was stopped for them is started again. asked: the person asked for a start, also where none was running. */
  function finish(asked = false) {
    held(); if (starting || launching || !(asked || rest.get().again)) return {};
    if (asked) rest.set({ again: true });
    const ms = restMs();
    starting = { at: now() + ms, timer: setTimer(async () => { starting = null; if (!rest.mine() || !rest.get().again) return; try { await start(); } catch (e) { log(`The monitor could not be started: ${e.message}`); } }, ms) };
    return {};
  }

  const missing = (cfg) => (!cfg.router.host || wrongHost(cfg.router.host, cfg) ? 'addr' : !login.has() || stand().stop ? 'login' : !cfg.router.web.pin ? 'code' : 'try');
  const STEPS = { address: ['addr', address], login: ['login', askLogin], compare: ['code', compare], signin: ['try', signIn] };
  const ORDER = ['addr', 'login', 'code', 'try'];
  return {
    async act(press) {
      const cfg = load(); const lay = layoutOf(cfg);
      if (press.do === 'finish') return finish();
      if (lay.boxes === 1 && lay.box !== 'asus') return { error: 'This house has no router that the monitor can read.', at: 'running' };
      if (press.do === 'begin') return begin();
      if (!Object.hasOwn(STEPS, press.do)) return { error: 'Setup does not know that press.' };
      if (stand().lock) return {};
      if (!held()) return RUNS;
      if (await runs() || launching) { if (begun || monitor.kept()) { notYet(); rest.set({ again: false }); } begun = false; return RUNS; } // else the one that was stopped may still be ending
      notYet(); begun = true;
      const [at, step] = STEPS[press.do]; const first = missing(cfg);
      if (ORDER.indexOf(first) < ORDER.indexOf(at)) return { error: 'That step comes later. This one comes first.', at: first };
      return step(press, cfg);
    },
    finish, restMs,
    /** Starts the monitor now, for a person who asks for it once its rest is over. */
    start() { notYet(); return start(); },
    /** The person said not to start it, so it is not started by itself either. */
    drop() { notYet(); if (rest.get().again) rest.set({ again: false }); },
    /**
     * Setup was opened. A monitor that an earlier window stopped for these steps is now this one's to start: says whether there is one.
     * One that still answers may be ending, so only a hidden one that was started since (it is kept again) needs no start.
     */
    open() {
      const { again, trying, stopping } = rest.get();
      if (stopping) rest.set({ stopping: false, stoppedAt: now() }); // that window was cut off while the monitor was stopping, so when the stop ended is not known: the rest counts from now, never from earlier
      if (trying) { // that window was cut off before it knew how a sign-in ended. If it was sent, it counts as refused, so no third wrong one can follow
        if (guard.state().lastTryAt !== trying.since && guard.state().refused < trying.refusals) { guard.refused({ known: true }); cut = true; log('Setup was cut off during a test sign-in, so how that ended is not known. It counts as refused: check the name and password on the router\'s own page first.'); }
        rest.set({ trying: null, askedAt: now() });
      }
      if (!again) { rest.set({ started: null }); return false; }
      const due = !monitor.kept(); rest.set({ again: due }); if (due) finish();
      return due;
    },
    facts() {
      const h = held(); const cfg = load(); const { host, web } = cfg.router; const s = stand(); const box = firstBox();
      return { host: host && !wrongHost(host, cfg) ? host : '', offer: box && (box.kind === 'asus' || layoutOf(cfg).box === 'asus') && !wrongHost(box.ip, cfg) ? box.ip : '', asus: Boolean(box) && box.kind === 'asus',
        port: web.port, user: web.user, login: login.has(), code: Boolean(web.pin), on: web.enabled === true, refused: s.refused, stop: s.stop, lock: s.lock, cut,
        held: h, unlock: 'netmon router-login', startsIn: starting ? Math.max(0, Math.ceil(Math.min(minWaitMs, starting.at - now()) / 1000)) : !h && now() - startedAt < GAP_MS ? 0 : null, // 0 also while the page of one just started does not answer yet
        devices, looks, signs };
    },
    /** For the end of setup: how long the monitor that was stopped here still has to wait before it is started, or null when none has to be. */
    async leave() { notYet(); try { await launching; } catch { /* still to be started, so it is tried once more */ } return rest.get().again ? restMs() : null; },
    /** False once another setup window has been opened: that one starts the monitor. */
    mine: rest.mine,
  };
}
