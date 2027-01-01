// Where setup stands: each step of going live, whether it is done, and the one thing to do next.
// It reads only what is already saved on this computer (the settings and which secrets exist). It asks nothing of the
// gateway or the router, and it changes nothing.
import { houseNames, nameLabel, isRouterAddress } from './util.js';

/** The house as setup asked it: two boxes, or one box of a kind ('att', 'asus' or 'other'). Anything else saved is read as two boxes. */
export function layoutOf(cfg) {
  const l = (cfg && cfg.layout) || {};
  if (l.boxes !== 1) return { boxes: 2, box: null };
  return { boxes: 1, box: ['att', 'asus'].includes(l.box) ? l.box : 'other' };
}
const HOUSE_LINE = {
  two: 'Two boxes: a gateway, and your own router behind it.',
  att: 'One box: an AT&T fiber gateway. The monitor reads its status page.',
  asus: 'One box: an ASUS router. Its device list can be read once the router steps are done.',
  other: 'One box, of a make the monitor cannot read yet. Only this computer is measured.',
};

const onlyHere = (bind) => !bind || bind === '127.0.0.1' || bind === 'localhost' || bind === '::1';

/**
 * @param {object} cfg    the settings, as loadConfig gives them
 * @param {{passcode?: boolean, autostart?: {supported: boolean, on: boolean}, routerLogin?: boolean, routerStopped?: boolean, pushKey?: boolean, firstBox?: {ip: string, kind: 'asus'|'att'|null}|null}} facts
 *   routerStopped: the record of router sign-ins says to stop, after refused tries.
 *   firstBox: the first box on this computer's way out and what it looks like, as Windows already holds it (nothing is sent to find it); null when not known.
 * @returns {Array<{id: string, title: string, state: 'done'|'on'|'off'|'part', line: string, next: string|null, yes: boolean}>}
 *   state: done = working as far as this computer can tell, on = switched on, and whether it works cannot be told from here,
 *   part = started and one thing is missing, off = not switched on.
 *   yes: the step changes something outside this app (the router or the firewall), so it is the owner's own choice.
 */
export function setupSteps(cfg, facts = {}) {
  const n = houseNames(cfg.house); const a = cfg.router || {}; const web = a.web || {};
  const house = !onlyHere(cfg.bind); const auto = facts.autostart || { supported: false, on: false };
  const steps = [];
  const add = (id, title, state, line, next = null, yes = false) => steps.push({ id, title, state, line, next, yes });

  const lay = layoutOf(cfg); const noGateway = lay.boxes === 1 && lay.box !== 'att'; const noRouter = lay.box === 'att' || lay.box === 'other';
  add('house', 'This house', 'done', HOUSE_LINE[lay.box || 'two'], null);
  const called = [`This computer is "${nameLabel(cfg.house, 'pc')}"`];
  if (!noGateway) called.push(`the gateway is "${nameLabel(cfg.house, 'gateway')}"`);
  if (lay.box !== 'att') called.push(`the router is "${nameLabel(cfg.house, 'router')}"`);
  add('names', 'Names', 'done', `${called.length === 3 ? `${called[0]}, ${called[1]} and ${called[2]}` : called.join(' and ')}.`, null);

  if (!house) add('page', 'Who can open the page', 'done', 'This computer only.', null);
  else if (facts.passcode) add('page', 'Who can open the page', 'done', 'Devices in the house, with the passcode.', null);
  else add('page', 'Who can open the page', 'part', 'Set to the house, but no passcode is chosen, so the page still answers on this computer only.', 'netmon passcode');

  if (!auto.supported) add('autostart', 'Start at sign-in', 'off', 'Only offered on Windows.', null);
  else add('autostart', 'Start at sign-in', auto.on ? 'done' : 'off', auto.on ? 'On.' : 'Off. The monitor runs when you start it.', auto.on ? null : 'netmon autostart on');

  const gw = cfg.gateway || {};
  if (noGateway && gw.enabled !== false) add('gateway', 'Reading a gateway', 'part', 'Still switched on, and this house has no gateway of a kind the monitor reads, so it finds nothing.', 'set gateway.enabled to false in config.json (monitor stopped)');
  else if (noGateway) add('gateway', 'Reading a gateway', 'off', 'Off. This house has no gateway of a kind the monitor reads.', null);
  else if (a.relayTo) add('gateway', `Reading the ${n.gateway}`, 'off', 'Not read from this computer: it passes the router\'s readings on, and the main computer reads the gateway.', null);
  else if (gw.enabled === false) add('gateway', `Reading the ${n.gateway}`, 'off', 'Switched off in the settings.', null);
  else {
    // Whether the gateway answers is never asked here. What can be told without asking: left to find the gateway by itself, the reader
    // asks the first box this computer reaches, and Windows already knows what that box looks like.
    const fb = facts.firstBox || null; const auto = gw.host === 'auto';
    const seen = 'The gateway line on the page says whether it answers.';
    if (auto && fb && fb.kind === 'att') add('gateway', `Reading the ${n.gateway}`, 'done', 'On. The first box this computer reaches looks like an AT&T gateway. Its status page is read once a minute, with no sign-in.', null);
    else if (auto && fb && lay.boxes === 2) add('gateway', `Reading the ${n.gateway}`, 'part',
      `On, but it would ask the wrong box. It finds the gateway by the first box this computer reaches, and that box (at ${fb.ip}) ${fb.kind === 'asus' ? 'looks like an ASUS router' : 'does not look like an AT&T gateway'}.`,
      'netmon setup (it asks where the gateway is), or switch the reading off: netmon parts off gateway');
    else add('gateway', `Reading the ${n.gateway}`, 'on', `On. ${auto ? 'Its status page is asked for' : `It asks ${gw.host}`} once a minute, with no sign-in. ${seen}`, null);
  }

  // The router's device list: an address, the switch, a saved login and a trusted certificate, in that order.
  const title = `Reading the ${n.router}'s device list`;
  if (noRouter) add('router', lay.box === 'att' ? 'Reading a router' : title, 'off', lay.box === 'att' ? 'Not in this house: its one box is the gateway.' : 'Not possible yet: this make of router has no reader.', null);
  else if (!web.enabled && !a.host) add('router', title, 'off', 'Not set up. It changes nothing on the router; it saves a login and a certificate fingerprint on this computer.', 'netmon setup router (a walk through the steps; it asks before each one)', true);
  else if (!a.host) add('router', title, 'part', "Switched on, but the router's inside address is not set.", 'set router.host in config.json (monitor stopped)', true);
  // The setup screens save the address first and switch the reading on last, after a test sign-in that worked. Anywhere in between,
  // their last screen says half done, so this list says the same. Not where the router's list comes another way: there it is off by choice.
  else if (!web.enabled && ((a.ssh && a.ssh.enabled) || (a.push && a.push.enabled) || a.relayTo)) add('router', title, 'off', "Off. The router's address is saved.", 'netmon setup router (a walk through the steps; it asks before each one)', true);
  else if (!web.enabled) add('router', title, 'part', "The router's address is saved, and the reading is not switched on.", 'netmon setup screens, or netmon setup router (a walk through the steps; it asks before each one)', true);
  else if (!facts.routerLogin) add('router', title, 'part', 'Switched on. The router login has not been typed on this computer.', 'netmon router-login', true);
  else if (!web.pin) add('router', title, 'part', "Switched on, login saved. The router's certificate has not been trusted yet.", 'netmon router-pin --trust', true);
  else if (facts.routerStopped) add('router', title, 'part', 'The router did not accept the saved login, so the monitor has stopped trying.', "sign in to the router's own page in a browser to check the name and the password, sign out there, then netmon router-login", true);
  else add('router', title, 'done', 'Switched on, login saved, certificate trusted. While the monitor runs, it reads about once a minute.', null, true);

  const log = a.syslog || {};
  if (!noRouter) add('live-log', 'Live router events', log.enabled ? 'done' : 'off',
    log.enabled ? `Listening on port ${log.port}. The router has to be pointed at this computer, and the firewall has to let it in.` : 'Off. Needs one router setting and one Windows Firewall rule.',
    log.enabled ? null : 'netmon firewall-rule syslog (prints the rule; it runs nothing)', true);

  const push = a.push || {};
  if (!noRouter) add('push', 'Speed for each device on the router', push.enabled ? (facts.pushKey ? 'done' : 'part') : 'off',
    push.enabled ? (facts.pushKey ? `Listening on port ${push.port} for the router's numbers.` : 'Switched on, but the push key has not been made.') : 'Off. Not offered yet: the script on the router does not keep running by itself.',
    push.enabled && !facts.pushKey ? 'netmon push-key' : null, true);

  const claude = cfg.claude || {};
  add('claude', 'Claude in the Ask tab', claude.enabled ? 'done' : 'off', claude.enabled ? 'On. Each question costs a little.' : 'Off. The built-in helper answers without it.', null);
  const cu = claude.usage || {};
  if (!cu.enabled) add('claude-usage', 'Claude usage on the page', 'off', 'Off. Nothing is asked of Anthropic.', null);
  else if (facts.claudeKey) add('claude-usage', 'Claude usage on the page', 'done', 'On. Read from Anthropic about once an hour.', null);
  else add('claude-usage', 'Claude usage on the page', 'part', 'Switched on, but no admin key is saved, so there is no card.', 'netmon claude-usage-key');
  return steps;
}

/**
 * The parts of the app that can be switched on and off: netmon parts. Each is one setting. `on` is only there for a part that
 * needs more than its setting to work: the words say what to do, and netmon parts on does not switch it on.
 */
export const PARTS = [
  { id: 'pc', title: 'Reading this computer', path: ['pc', 'enabled'] },
  { id: 'gateway', title: 'Reading the gateway', path: ['gateway', 'enabled'] },
  { id: 'broadband', title: "Reading the gateway's broadband page", path: ['gateway', 'broadband', 'enabled'], note: 'One more page read a minute on the gateway.' },
  { id: 'names', title: 'Looking up who runs an outside address', path: ['names', 'reverseLookup'] },
  { id: 'router-list', title: "Reading the router's device list", path: ['router', 'web', 'enabled'], on: 'It needs a login and a trusted certificate: netmon setup router' },
  { id: 'live-log', title: 'Live router events', path: ['router', 'syslog', 'enabled'], on: 'It needs a router setting and a firewall rule: see step 7 in the README' },
  { id: 'push', title: 'Speed for each device on the router', path: ['router', 'push', 'enabled'], on: 'It needs a key and a script on the router: see step 6 in the README' },
  { id: 'ask', title: 'The Ask tab', path: ['features', 'ask'], live: true },
  { id: 'saved-log', title: 'Translating a saved router log', path: ['features', 'savedLog'], live: true },
  { id: 'ping-log', title: 'Reading the ping log', path: ['pingLog', 'enabled'], note: 'It reads only once a file is set: pingLog.file in config.json.' },
  { id: 'stream-report', title: 'The stream report card', path: ['streamReport', 'enabled'], live: true, note: "It reads only once the streaming host's log is set: streamReport.log in config.json." },
  { id: 'connector', title: 'The connector for Claude apps on this computer', path: ['features', 'connector'], live: true },
  { id: 'claude', title: 'Claude in the Ask tab', path: ['claude', 'enabled'], on: 'It needs an Anthropic key, one install and one setting: see step 8 in the README' },
  { id: 'claude-usage', title: 'Claude usage on the page', path: ['claude', 'usage', 'enabled'], on: 'It needs an admin key: see step 8 in the README' },
  { id: 'page-switches', title: 'Switches for these parts on the page itself', path: ['pageSwitches'] },
];
const at = (o, path) => path.reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
export const partIsOn = (cfg, part) => at(cfg, part.path) === true;
/** The settings change that switches a part on or off: the one setting, nested as config.json has it. */
export const partPatch = (part, on) => part.path.reduceRight((v, k) => ({ [k]: v }), Boolean(on));
/**
 * The same switches for the page (the Parts of the monitor card), offered only where the pageSwitches setting is on.
 * From the page a part can always be switched off. Only a part marked live, which reads nothing from the network, can be switched
 * back on there, and it changes at once. A reader's off takes effect at the next start; until then it can be undone on the page,
 * and after that it goes back on at the computer.
 * @param {object} o.config  the settings the monitor is running with; a live part is changed in it too
 * @param {() => object} o.load  the settings as saved now   @param {(patch: object) => void} o.save
 * @returns {null | {list: () => object[], set: (id: string, on: boolean) => {error: string} | object[]}}
 */
export function pageSwitches({ config, load, save }) {
  if (!config || config.pageSwitches !== true) return null;
  const shown = PARTS.filter((p) => p.id !== 'page-switches');
  const list = () => { const saved = load(); return shown.map((p) => ({ id: p.id, title: p.title, on: partIsOn(saved, p), running: partIsOn(config, p), canOn: Boolean(p.live) || partIsOn(config, p), how: p.on || `To switch it on, on the computer the monitor runs on: netmon parts on ${p.id}` })); };
  return {
    list,
    set(id, on) {
      const part = shown.find((p) => p.id === id);
      if (!part) return { error: 'There is no part by that name.' };
      if (on && !part.live && !partIsOn(config, part)) return { error: `This one is not switched on from the page. ${part.on || `Use netmon parts on ${part.id} on the computer the monitor runs on.`}` };
      save(partPatch(part, on));
      // A fresh object at each level: the running settings may share theirs with the defaults.
      if (part.live) { let o = config; part.path.forEach((k, i) => { if (i === part.path.length - 1) o[k] = on; else { o[k] = { ...o[k] }; o = o[k]; } }); }
      return list();
    },
  };
}
/** The list netmon parts prints. */
export function renderParts(cfg) {
  const w = Math.max(...PARTS.map((p) => p.id.length));
  return ['What is switched on', ...PARTS.map((p) => `  ${partIsOn(cfg, p) ? '[ on]' : '[off]'} ${p.id.padEnd(w)}  ${p.title}`), '', 'Switch one: netmon parts off <name>, netmon parts on <name>. A change takes effect when the monitor is next started.'];
}

const MARK = { done: '[done]', on: '[ on ]', part: '[next]', off: '[ off]' };
/**
 * The list as lines for a terminal. The first step that is started and not finished is the one to do next.
 * short: the list setup ends with. What is done is one line each, what is half done is said in full, and everything that is off
 * is one line that counts it: netmon setup --status prints the whole list.
 */
export function renderSteps(steps, { short = false } = {}) {
  const out = ['Where setup stands'];
  const off = steps.filter((s) => s.state === 'off');
  for (const s of steps) {
    if (short && s.state === 'off') continue;
    out.push(`  ${MARK[s.state]} ${s.title}`);
    if (short && s.state === 'done') continue;
    out.push(`         ${s.line}`);
    if (s.next) out.push(`         ${s.state === 'part' ? 'Next' : 'To switch it on'}: ${s.next}${s.yes ? '  (your own choice: see the README step)' : ''}`);
  }
  if (short && off.length) out.push(`  [ off] ${off.length} more ${off.length === 1 ? 'thing is' : 'things are'} off.`);
  const part = steps.find((s) => s.state === 'part');
  out.push('');
  out.push(part ? `One thing is half done: ${part.title.charAt(0).toLowerCase()}${part.title.slice(1)}. Next: ${part.next}` : 'Nothing is half done.');
  if (short) {
    const router = steps.find((s) => s.id === 'router' && s.state === 'off' && s.next);
    if (router && !part) out.push('If your router is an ASUS, the monitor can also list every device on it: netmon setup router');
    out.push('The whole list, with what each step needs: netmon setup --status');
  }
  return out;
}

/** An address as a person types or pastes it, down to the address: no spaces or quote marks, and nothing of a browser bar's http://, port or page. */
export const bareAddress = (s) => String(s).trim().replace(/^["']+|["']+$/g, '').replace(/^https?:\/\//i, '').replace(/[/:].*$/, '');

/** The address an AT&T gateway uses unless someone changed it. */
export const USUAL_GATEWAY = '192.168.1.254';
/** Why an address typed as the gateway's is not taken, or null. box is the first box on this computer's way out, as Windows holds it. */
export function gatewayAddressProblem(typed, cfg, box = null) {
  if (!isRouterAddress(typed)) return 'That is not an address inside a house (four plain numbers in a private range).';
  return (box && box.kind === 'asus' && typed === box.ip) || typed === String(cfg.router.host || '').trim() ? "That is the router's address, not the gateway's." : null;
}

/** Why an address typed as the router's is not taken, or null. box is the first box on this computer's way out, as Windows holds it. */
export function routerAddressProblem(typed, cfg, box = null, houseAddress = isRouterAddress) {
  if (!houseAddress(typed)) return 'That is not an address inside a house (four plain numbers in a private range).';
  // With the gateway left to be found by itself, its address is only known from the box: saved as the router's, the gateway would never be read again.
  const gateway = String(cfg.gateway.host || 'auto').trim();
  if (gateway === typed || (gateway === 'auto' && box && box.kind === 'att' && box.ip === typed && layoutOf(cfg).box !== 'asus')) return "That is the gateway's address, not the router's.";
  return null;
}

/**
 * How long the router walk waits before it starts the monitor again. A monitor reads at its start, and remembers nothing of how
 * long the one before it was waiting after a slow answer, so a start made by a program is never sooner than minWaitMs after the stop
 * (the keeper's own rule), nor than a minute after the walk's own last connection to the router.
 * @param {{stoppedAt: number, lastLive?: number, now: number, minWaitMs: number}} o  times in milliseconds; lastLive 0 means the walk connected to nothing
 */
export function restartWaitMs({ stoppedAt, lastLive = 0, now, minWaitMs }) {
  return Math.max(0, Math.max(stoppedAt + minWaitMs, lastLive ? lastLive + 60e3 : 0) - now);
}

/**
 * The router hookup as a walk: the steps that are still missing, in the order they have to happen, ending with a look
 * that signs in to nothing. Worked out from what is saved on this computer; it asks nothing of the router.
 * @returns {Array<{id: 'address'|'switch'|'login'|'trust'|'check', title: string, why: string, command: string|null, live: boolean}>}
 *   command: the netmon command the step runs, or null for a step that only saves a setting.
 *   live: the step makes a connection to the router when it runs.
 */
export function routerWalk(cfg, facts = {}) {
  const n = houseNames(cfg.house); const a = cfg.router || {}; const web = a.web || {}; const steps = [];
  if (!a.host) steps.push({ id: 'address', title: `The ${n.router}'s inside address`, why: 'The address you open the router\'s own page by from inside the house. It is saved in the settings on this computer.', command: null, live: false });
  if (!web.enabled) steps.push({ id: 'switch', title: 'Switch the reading on', why: 'One setting on this computer. Nothing is sent to the router until the login and the certificate are also in place.', command: null, live: false });
  if (!facts.routerLogin || facts.routerStopped) steps.push({ id: 'login', title: facts.routerLogin ? 'Type the router login again' : 'Type the router login', why: facts.routerStopped && facts.routerLogin ? "The router did not accept the saved login, so the monitor has stopped trying. First sign in to the router's own page in your browser with the same name and password, to check them, and sign out there. This step then asks for both again, and sends nothing anywhere." : "It asks the router's admin name (Enter keeps the usual one), then the admin password at a hidden prompt, where you can paste. Both are kept on this computer for your Windows user only, and this step sends nothing anywhere.", command: 'router-login', live: false });
  if (!web.pin) steps.push({ id: 'trust', title: "Trust the router's certificate", why: 'It connects to the router once to read its certificate, and saves the fingerprint only after you type the match. It does not sign in. It says where your browser shows the fingerprint, click by click.', command: 'router-pin --trust', live: true });
  steps.push({ id: 'check', title: 'Look at each step', why: 'It checks the settings, the connection and the certificate, and stops where it should. It does not sign in.', command: 'router-check', live: true });
  return steps;
}
