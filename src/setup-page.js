// Setup as screens in the browser (netmon setup screens): what the screens start from, and what their answers change in the
// settings. The questions, the answers already chosen and what is saved are those of the typed setup in bin/netmon.js.
// Nothing here asks the gateway or the router anything, and nothing is written until the save is pressed. The router steps come after
// it and are in src/setup-router.js.
import { layoutOf, setupSteps, bareAddress, gatewayAddressProblem, USUAL_GATEWAY } from './setup-steps.js';
import { houseNames, nameLabel } from './util.js';
import { onlyHere } from './page-link.js';
import { whatWorks } from './box-guess.js';
import { passcodeProblem } from './auth.js';
import { switchFailed } from './autostart.js';
import { createRouterSteps } from './setup-router.js';

/** The screens have a port of their own, so they never stand in the way of the monitor (8787) or the sample (8790). */
export const SCREENS_PORT = 8791;
export const PHONE_STEPS = [
  'One thing is left before a phone can open it: Windows Firewall has to let phones in. This prints the one line to run: netmon firewall-rule page',
  'If Windows asks whether to allow access, choose Cancel: that box would open every port of the program.'];
export const KEEPS_OLD = 'The monitor that is running keeps the settings it started with. For what you changed here: netmon stop, then netmon start --background';

const NAMES = ['pc', 'gateway', 'router'];
const CHOICES = { boxes: ['two', 'one'], box: ['att', 'asus', 'other'], att: ['no', 'yes'], who: ['here', 'house'], auto: ['off', 'on'] };

/**
 * The answers as these settings hold them: what each screen has chosen when it opens. gw is empty where the gateway is found by itself.
 * @param {object} cfg  @param {{ip: string, kind: string|null}|null} first  the first box on this computer's way out, as Windows holds it
 * @param {{saved?: boolean, auto?: boolean}} [o]  saved: a settings file is there, so a gateway reader that is on was somebody's choice
 */
export function answersNow(cfg, first, { saved = true, auto = false } = {}) {
  const lay = layoutOf(cfg); const two = lay.boxes === 2; const kind = first ? first.kind : null; const named = cfg.gateway.host !== 'auto';
  const att = !(two && cfg.gateway.enabled === false) && (kind === 'att' || named || (two && saved && !first));
  return { boxes: two ? 'two' : 'one', box: two ? kind || 'other' : lay.box, att: att ? 'yes' : 'no', gw: named ? String(cfg.gateway.host).trim() : first && kind !== 'att' ? USUAL_GATEWAY : '',
    names: Object.fromEntries(NAMES.map((k) => [k, nameLabel(cfg.house, k)])), who: onlyHere(cfg.bind) ? 'here' : 'house', auto: auto ? 'on' : 'off' };
}

/** What these answers change in the settings, and only that: the same answers again change nothing. An address that cannot be the gateway's gives a problem instead. */
export function patchFor(cfg, a, first) {
  const patch = {}; const lay = layoutOf(cfg); const next = a.boxes === 'one' ? { boxes: 1, box: a.box } : { boxes: 2, box: null };
  const moved = next.boxes !== lay.boxes || next.box !== lay.box;
  if (moved) patch.layout = next;
  // The gateway reader follows the answer. With one box it is only touched when the answer changed, so a reader the owner switched off stays off.
  const on = cfg.gateway.enabled !== false; const want = next.boxes === 2 ? a.att === 'yes' : moved ? next.box === 'att' : on;
  if (want !== on) patch.gateway = { enabled: want };
  const start = answersNow(cfg, first).gw;
  if (next.boxes === 2 && want && start) {
    const at = a.gw.trim() === start ? start : bareAddress(a.gw) || start; // one left as it was is not looked at again: a settings file may name it in a way nobody types
    if (at !== String(cfg.gateway.host).trim()) {
      const problem = gatewayAddressProblem(at, cfg, first);
      if (problem) return { problem };
      patch.gateway = { ...patch.gateway, host: at };
    }
  }
  const was = houseNames(cfg.house); const now = { ...was };
  const has = { pc: true, gateway: next.boxes === 2 || next.box === 'att', router: next.box !== 'att' }; // a box this house does not have was not asked about
  for (const k of NAMES) if (has[k] && a.names[k].trim() && a.names[k].trim() !== nameLabel(was, k)) now[k] = houseNames({ [k]: a.names[k] })[k];
  if (NAMES.some((k) => now[k] !== was[k])) patch.house = now;
  if ((a.who === 'house') === onlyHere(cfg.bind)) patch.bind = a.who === 'house' ? '0.0.0.0' : '127.0.0.1';
  return { patch };
}

const known = (a) => Boolean(a) && typeof a === 'object' && Object.entries(CHOICES).every(([k, list]) => list.includes(a[k]))
  && typeof a.gw === 'string' && a.gw.length <= 100 && Boolean(a.names) && NAMES.every((k) => typeof a.names[k] === 'string' && a.names[k].length <= 200)
  && (a.passcode === undefined || typeof a.passcode === 'string');
const found = (first, windows) => (first ? `Found: this computer reaches the internet through a box at ${first.ip}. ${whatWorks(first.kind)[0]}`
  : windows ? 'Windows shows no box on this computer\'s way to the internet right now, so nothing could be filled in for you.'
    : 'This computer is not running Windows, so the monitor cannot read it. The sample page still works here: netmon demo');

/**
 * The two things the setup page asks its server for: state() is what the screens start from, save() keeps the answers and starts the monitor.
 * Both answer with the facts as they now are. Everything that touches this computer is handed in, so a test runs it on made-up settings.
 * @param {object} o
 * @param {() => object} o.load                the settings  @param {(patch: object) => void} o.write  @param {() => boolean} o.isNew  no settings file yet
 * @param {(again?: boolean) => {ip: string, kind: string|null}|null} o.firstBox  as Windows already holds it; again: look once more where none was found
 * @param {{has: () => boolean, keep: (passcode: string) => void}} o.passcode
 * @param {{status: () => {supported: boolean, on: boolean}, apply: (on: boolean, status: object) => void}} o.autostart
 * @param {{running: () => Promise<boolean>, start: () => Promise<void>, url: () => string, phones: () => string[], line: () => string}} o.monitor  line: the command that starts it by hand
 * @param {() => {routerLogin: boolean, routerStopped: boolean}} o.routerFacts  what else the list in setup-steps.js has to know about the router
 * @param {{guard: object, login: object, networks?: () => Array, houseAddress?: (h: string) => boolean}} o.router  what the router steps need besides these (src/setup-router.js); o.monitor then also has kept() and stop()
 * @param {boolean} o.windows  @param {(line: string) => void} o.log  @param {number} [o.waitMs]  how long a monitor that was just started has to answer
 */
export function createSetup({ load, write, isNew, firstBox, passcode, autostart, monitor, routerFacts, router, windows, log, waitMs = 20e3, everyMs = 500 }) {
  let busy = null; let closed = false; let waiting = false; // waiting: something saved here is not in force yet, because the monitor was already running
  let mine = false; let phone = []; // mine: the monitor was started from here  phone: what is left to do before a phone can open the page
  const start = async () => { await monitor.start(); mine = true; waiting = false; };
  const steps = createRouterSteps({ load, write, firstBox, log, ...router, monitor: { ...monitor, start } });
  const now = (cfg) => answersNow(cfg, firstBox(), { saved: !isNew(), auto: autostart.status().on });
  const answers = async () => {
    const end = Date.now() + waitMs;
    while (!(await monitor.running())) { if (Date.now() >= end) return false; await new Promise((r) => { setTimeout(r, everyMs); }); }
    return true;
  };
  /** How the router's list is read: asks (this computer asks it), fed (it comes from elsewhere), part (half set up) or off. */
  function routerWay(cfg) {
    const r = cfg.router || {}; const step = setupSteps(cfg, { ...routerFacts(), firstBox: firstBox() }).find((s) => s.id === 'router');
    return step.state === 'done' || (r.ssh && r.ssh.enabled) ? 'asks' : (r.push && r.push.enabled) || r.relayTo ? 'fed' : step.state === 'part' ? 'part' : 'off';
  }
  /** The facts as they are now. own: the monitor that runs was started from here, and nothing was saved since, so it runs with what is saved. */
  function facts(running, said = [], last = []) {
    waiting = waiting && running; const own = running && mine && !waiting; const notes = [...said, ...phone, ...(waiting ? [KEEPS_OLD] : []), ...last];
    const cfg = load(); const first = firstBox(); const a = now(cfg);
    return { saved: !isNew(), running, own, url: monitor.url(), notes, answers: a, autostart: autostart.status().supported, passcode: passcode.has(), found: found(first, windows), ip: first ? first.ip : '',
      moves: !isNew() && Object.keys(patchFor(cfg, a, first).patch || {}).length > 0, // left as they are, the answers would still change what is saved: the reader is on and would ask the wrong box
      readerOff: layoutOf(cfg).box === 'att' && cfg.gateway.enabled === false ? 'Reading the gateway is switched off in the settings. To switch it on: netmon parts on gateway' : '',
      notGateway: [first && first.kind === 'asus' ? first.ip : '', String((cfg.router || {}).host || '').trim()].filter(Boolean), router: routerWay(cfg), steps: steps.facts() };
  }
  /** One press of the router steps, once the basic setup is saved. */
  async function press(p) {
    if (isNew()) return { error: 'Save the basic setup first.', at: 'check' };
    if (p.do === 'begin' && ['asks', 'fed'].includes(routerWay(load()))) return { error: 'Reading the router is set up already.' };
    const { error, at, received } = await steps.act(p); const running = await monitor.running();
    if (error) return { error, at, running, steps: steps.facts() };
    return { ...facts(running), received };
  }
  async function save({ answers: a, was, start: asked, off }) { // off: "Save, do not start", which also calls off a start that was on its way. "Save the changes" does not
    const notes = []; const wasUp = await monitor.running(); waiting = waiting && wasUp;
    if (a !== undefined) {
      if (!known(a)) return { error: 'Setup does not know one of those answers. Nothing was saved.' };
      const cfg = load();
      // The screens send every answer back, so settings changed elsewhere since they were read would be put back without anybody asking for it.
      if (JSON.stringify(was) !== JSON.stringify(now(cfg))) return { error: 'The settings were changed in another window since this page was opened, so nothing was saved. Load this page again to see them as they are now.' };
      const { patch, problem } = patchFor(cfg, a, firstBox());
      if (problem) return { error: `${problem} Nothing was saved.`, at: 'box' };
      const house = a.who === 'house'; const had = passcode.has();
      // The page is never opened to the house without a passcode, whatever the screens allowed.
      const wrong = !house ? null : a.passcode !== undefined ? passcodeProblem(a.passcode) : had ? null : 'No passcode is chosen yet.';
      if (wrong) return { error: `${wrong} Nothing was saved, and ${had ? 'the passcode chosen before still counts' : 'the page stays on this computer until a passcode is chosen'}.`, at: 'page' };
      let kept = false; // the passcode goes first, so it has changed already when the settings then cannot be written: the message says which one counts
      try { if (house && a.passcode !== undefined) { passcode.keep(a.passcode); kept = true; } if (Object.keys(patch).length || isNew()) write(patch); }
      catch (e) { log(`The answers could not be saved: ${e.message}`); return { error: `The answers could not be saved on this computer${e.code ? ` (${e.code})` : ''}. The window setup was started from says why.${kept ? ' The passcode was saved, though: the one typed here is the one that counts now.' : ''}` }; }
      waiting = waiting || (wasUp && Object.keys(patch).length > 0);
      const st = autostart.status(); const on = a.auto === 'on';
      if (st.supported) { try { autostart.apply(on, st); } catch (e) { notes.push(switchFailed(on, e)); } }
      if (house && had && a.passcode !== undefined && wasUp) notes.push('Devices that were signed in stay signed in until the monitor restarts.');
      phone = house ? [...(windows ? PHONE_STEPS : []), ...monitor.phones().map((url) => `On a phone: ${url} (asks for the passcode)`)] : [];
    }
    let running = wasUp;
    if (asked && !wasUp && steps.restMs() > 0) steps.finish(true); // the monitor was stopped for the router steps, or the router was asked just now: it starts when both have had their rest
    else if (asked && !wasUp) {
      try { await steps.start(); running = await answers(); if (!running) notes.push('The monitor was started, but its page does not answer yet. Give it a minute, then press the button again.'); }
      catch (e) { log(e.message); notes.push(`The monitor could not be started: ${e.message}`); }
    }
    if (off) steps.drop();
    return facts(running, notes, !running && !asked && steps.facts().held !== 'again' ? [`To start it later: ${monitor.line()}`] : []);
  }
  return {
    async state() { firstBox(true); const running = await monitor.running(); return facts(running); },
    async save(body) {
      if (busy || closed) return { error: closed ? 'Setup is closing, so nothing more is done here.' : 'Setup is still busy with the last press.' };
      busy = body.router && typeof body.router === 'object' ? press(body.router) : save(body);
      try { return await busy; } finally { busy = null; }
    },
    open: steps.open, mine: steps.mine, start: steps.start,
    /** For the end of setup: waits for a press that is still running, then says how long the monitor that was stopped for the router steps has to wait before it is started, or null. */
    async leave() { closed = true; try { await busy; } catch { /* told where it was pressed */ } return steps.leave(); },
  };
}
