#!/usr/bin/env node
// Command line for the home network monitor.
import { existsSync, readFileSync, writeFileSync, appendFileSync, openSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { loadConfig, saveConfig, dataHome, gatewayProblem, pickGateway, parseRouteList, ownAddresses, isPushKey, PUSH_KEY_NAME, demoListen, pageAlsoFrom, listenAddressFor } from '../src/config.js';
import { createApp, createDemoApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { keptRun } from '../src/kept.js';
import { parseLog } from '../src/sources/router-log.js';
import { fetchGateway } from '../src/sources/gateway.js';
import { hasSecret, promptAndStore, forgetSecret, readSecret, storeSecret } from '../src/secrets.js';
import { CODE_FILE, packCode, readCode } from '../src/code-bundle.js';
import { systemExe, dropPsModulePath } from '../src/win-paths.js';
import { firewallAdvice } from '../src/firewall-rule.js';
import { savedFingerprints } from '../src/sources/router-ssh.js';
import { routerSender } from '../src/router-sender.js';
import { trustRouter } from '../src/router-trust.js';
import { serveStdio } from '../src/mcp.js';
import { pushScriptFor } from '../src/push-script.js';
import { openGuard } from '../src/router-guard.js';
import { captureRouter } from '../src/router-capture.js';
import { routerCheck, renderLine } from '../src/router-check.js';
import { canConnect } from '../src/net-probe.js';
import { scrubLog, leaks } from '../src/scrub.js';
import { coverage } from '../src/coverage.js';
import { loadSdk } from '../src/ask-claude.js';
import { cleanText, houseNames, isRouterAddress, nameLabel } from '../src/util.js';
import { setupSteps, renderSteps, routerWalk, layoutOf, PARTS, partIsOn, partPatch, renderParts, pageSwitches } from '../src/setup-steps.js';
import { runKeep } from '../src/keep-run.js';
import { recordExists, removeLicence, launchKeeper, isToken, keeperRefusal, carryArgs, KEEPER_RECORD } from '../src/keeper-files.js';
import { guessBox, whatWorks } from '../src/box-guess.js';
import { autostartStatus, setAutostart, applySwitch, shortcutCommand, shortcutLine, startupDir, SHORTCUT } from '../src/autostart.js';
import { takeHome, homeToCarry } from '../src/home-flag.js';
import { createAuth, loadPasscode, savePasscode, removePasscode, passcodeProblem, MIN_PASSCODE } from '../src/auth.js';

dropPsModulePath(); // before anything is started: see win-paths.js
// --home <folder> is applied first, before any setting is read: it becomes NETMON_HOME, so the keeper and the monitor it starts inherit it.
let argv;
try {
  const t = takeHome(process.argv.slice(2));
  argv = t.rest;
  if (t.home) process.env.NETMON_HOME = t.home;
} catch (e) { process.stderr.write(`${e.message}\n`); process.exit(1); }
const [cmd = 'help', ...rest] = argv;
const flag = (name, def = null) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? (rest[i + 1] ?? true) : def; };
const given = (name) => { const v = flag(name); return typeof v === 'string' ? v : null; }; // a flag that came with a value
const SCRIPT = fileURLToPath(import.meta.url);
const APP = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');
const say = (s = '') => process.stdout.write(`${s}\n`);
const clean = (s) => cleanText(s, 400) ?? ''; // text that came from a log, the router or the gateway is cleaned before it is printed
// Output piped to something that stopped reading ends a plain monitor. A monitor a keeper started keeps running: its output goes to a log file,
// and a write error there (a full disk) must not look to the keeper like a stop that was asked for.
process.stdout.on('error', () => { if (!isToken(process.env.NETMON_KEPT)) process.exit(0); });
process.removeAllListeners('warning'); // the built-in database prints an "experimental" notice on every start
process.on('warning', (w) => { if (w.name !== 'ExperimentalWarning') process.stderr.write(`${w.message}\n`); });

/** The gateway's address: the one in the settings, or the one this computer's main adapter routes through. */
function gatewayHost(cfg) {
  if (cfg.gateway.host !== 'auto') return cfg.gateway.host;
  if (process.platform !== 'win32') return null;
  try {
    // Every default route with its rank. The router's own address is skipped, and with two ways out and no router address nothing is guessed.
    // Only routes of connected adapters: Windows keeps the default route of an adapter that has been disconnected (a Wi-Fi turned off), next hop and all.
    const ps = "@(Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Where-Object { (Get-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4).ConnectionState -eq 'Connected' } | ForEach-Object { [pscustomobject]@{ nextHop = $_.NextHop; metric = $_.RouteMetric + $_.InterfaceMetric } }) | ConvertTo-Json -Compress";
    const out = execFileSync(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
    return pickGateway(parseRouteList(out), { routerHost: cfg.router.host });
  } catch { return null; }
}

const sayFirstBox = (first, guess) => { const [looks, works] = whatWorks(guess); say(`This computer reaches the internet through a box at ${first.ip}. ${looks}`); say(`  ${works}`); };

/** The first box on this computer's way out, as Windows already holds it: its address and hardware address. Nothing is sent to the box. */
function firstBox() {
  if (process.platform !== 'win32') return null;
  try {
    const ps = "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' | Where-Object { $_.NextHop -ne '0.0.0.0' -and (Get-NetIPInterface -InterfaceIndex $_.ifIndex -AddressFamily IPv4).ConnectionState -eq 'Connected' } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1; if ($r) { $n = Get-NetNeighbor -IPAddress $r.NextHop -InterfaceIndex $r.ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1; [pscustomobject]@{ ip = $r.NextHop; mac = $n.LinkLayerAddress } | ConvertTo-Json -Compress }";
    return JSON.parse(execFileSync(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim() || 'null');
  } catch { return null; }
}

// Where to knock to see if the monitor is up: its own address, or this computer when it listens on every adapter.
const selfHost = (bind) => (/^(0\.0\.0\.0|::)$/.test(bind) ? '127.0.0.1' : bind);
const onlyHere = (bind) => /^(127\.|::1$|localhost$)/.test(String(bind));

/** Reads one line typed by the owner without showing it. Piped input (no keyboard) is read as a plain line. */
function readHidden(prompt) {
  const { stdin, stdout } = process;
  return new Promise((resolve, reject) => {
    let typed = '';
    if (!stdin.isTTY) {
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => { typed += c; if (typed.length > 4096) { stdin.pause(); reject(new Error('That is too long.')); } });
      stdin.on('end', () => resolve(typed.split(/\r?\n/)[0]));
      return;
    }
    stdout.write(prompt);
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const done = (err) => { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData); stdout.write('\n'); if (err) reject(err); else resolve(typed); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new Error('Cancelled. Nothing was saved.'));
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
        else if (ch >= ' ' && typed.length < 4096) typed += ch;
      }
      return undefined;
    };
    stdin.on('data', onData);
  });
}

/** The owner chooses the page's passcode and types it twice. Only a scrambled form is saved. */
async function choosePasscode(home) {
  const first = await readHidden(`Choose a passcode for the page (at least ${MIN_PASSCODE} characters, typing stays hidden): `);
  const problem = passcodeProblem(first);
  if (problem) throw new Error(`${problem} Nothing was saved.`);
  if (process.stdin.isTTY && (await readHidden('Type it once more: ')) !== first) throw new Error('The two did not match. Nothing was saved.');
  savePasscode(home, first);
}

/**
 * Reads one typed line per question. At a keyboard the typing stays hidden; piped input is read once and handed out a
 * line at a time, so a command can ask twice.
 */
function lineAsker() {
  if (process.stdin.isTTY) return (q) => readHidden(q);
  let lines = null;
  const readAll = () => new Promise((resolve, reject) => {
    let typed = ''; process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { typed += c; if (typed.length > 4096) { process.stdin.pause(); reject(new Error('That is too long.')); } });
    process.stdin.on('end', () => resolve(typed.split(/\r?\n/)));
  });
  return async () => { if (!lines) lines = await readAll(); return lines.shift() ?? ''; };
}
async function serve(app, cfg, autostart = null, parts = null) {
  const port = Number(flag('port', cfg.port));
  const auth = cfg.home ? createAuth({ home: cfg.home }) : null;
  // The page's server takes no posts from the router; the app starts the router's feed on a listener of its own.
  // The page port is bound first; only then does the app start, and with it any sign-in to the router. A taken port ends the run here.
  // A monitor started by the keeper holds the keeper's token (NETMON_KEPT); what that changes is in src/kept.js.
  // Devices behind the router, in a pass-through house: let in only for the real monitor, only when the page is open to the house, and only with a passcode set.
  const alsoFrom = app.mode !== 'demo' && cfg.home && !onlyHere(cfg.bind) && auth && auth.isSet() ? pageAlsoFrom(cfg) : null;
  const token = isToken(process.env.NETMON_KEPT) ? process.env.NETMON_KEPT : null;
  // Open to the house: the page listens on this computer and on its one house address, not on every address. Windows asks about a program
  // that listens on every address, and that question leaves rules that block the page. With no house address found it listens as before.
  let houseSide = null;
  if (app.mode !== 'demo' && cfg.bind === '0.0.0.0') { try { listenAddressFor(cfg); houseSide = () => { try { return listenAddressFor(cfg); } catch { return null; } }; } catch { /* no house address: every address, as before */ } }
  const run = keptRun({ app, home: cfg.home, token, buildWeb: (onStop) => createServer(app, { port, bind: houseSide ? '127.0.0.1' : cfg.bind, houseSide, auth, allowHosts: cfg.allowHosts || [], alsoFrom, autostart, parts, onStop }) });
  const bound = await run.run();
  if (bound === null) return; // stopped while the port was being bound, or the keeper's licence was already gone; the stop is already exiting
  say(`Home network monitor is running${app.mode === 'demo' ? ' on made-up sample data' : ''}.`);
  say(`  On this computer:   http://localhost:${bound}`);
  if (app.mode === 'demo') say('  This is sample data and it opens on this computer only.');
  else if (onlyHere(cfg.bind)) say('  Only this computer can open it.');
  else if (auth && auth.isSet()) for (const a of ownAddresses()) say(`  Around the house:   http://${a}:${bound}  (asks for the passcode)`);
  else say('  Other devices are refused until a passcode is set: netmon passcode');
  if (alsoFrom) say('  Devices on the router\'s Wi-Fi can open it too, through the router, with the passcode.');
  say('Press Ctrl+C to stop.');
  // Stop closes the page (cutting held connections after a short grace), then the app signs out of the router and saves the history,
  // then exits. A router reader finishes the one request in flight (up to 10 seconds) and then signs out (up to 4 seconds), and the
  // exit timer in src/lifecycle.js is longer than the grace and both of those together. More than one stop signal still stops once.
}

/** Starts the keeper as its own hidden process and returns. The keeper starts the monitor and starts it again after an unexpected stop. Used by the start-at-sign-in shortcut. */
async function background(cfg) {
  const keep = carryArgs({ bind: given('bind'), port: given('port') }); // checked before anything is opened or started; only these two carry over
  const port = Number(flag('port', cfg.port));
  if (await canConnect(selfHost(cfg.bind), port, { ms: 1500 })) { say(`Something already answers on port ${port}, most likely the monitor: http://localhost:${port}`); return; }
  mkdirSync(cfg.home, { recursive: true });
  const out = openSync(join(cfg.home, 'netmon.out.log'), 'a'); const err = openSync(join(cfg.home, 'netmon.err.log'), 'a');
  // The licence is written here, before the keeper exists, so a stop typed at once finds it. The keeper takes the token from NETMON_KEPT.
  const child = launchKeeper({ home: cfg.home, script: SCRIPT, args: ['keep', ...keep], cwd: APP, stdio: ['ignore', out, err] });
  say(`Started in the background (keeper process ${child.pid}).`);
  say('  It starts again by itself if it stops unexpectedly. `netmon stop` stops it for good.');
  say(`  Page:        http://localhost:${port}`);
  say(`  Error log:   ${join(cfg.home, 'netmon.err.log')}`);
  say('  To stop it:  netmon stop');
}

/** Saves the lines import-log did not understand, but only after the scrubber and its self-check. With anything found, saves nothing. */
function saveUnmatched(r) {
  if (!r.unmatchedLines.length) return;
  const input = r.unmatchedLines.join('\n');
  const text = scrubLog(input, r);
  if (leaks(text, input).length) { say('Something private was still in the lines it did not understand, so nothing was saved.'); return; }
  const file = join(dataHome(), 'log-unmatched.txt');
  mkdirSync(dataHome(), { recursive: true });
  writeFileSync(file, `${text}\n`, { mode: 0o600 });
  say(`The lines it did not understand are saved, with every address, hardware address and name taken out, in ${file}`);
}

const autostartLine = (st) => (!st.supported ? 'Start at sign-in: only offered on Windows.' : `Start at sign-in: ${st.on ? `on (shortcut "${SHORTCUT}" in ${startupDir()})` : 'off'}`);

async function yesNo(rl, question, def) {
  const a = (await rl.question(`${question} [${def ? 'Y/n' : 'y/N'}] `)).trim().toLowerCase();
  return a ? a.startsWith('y') : def;
}

/**
 * netmon setup router: the router hookup as one walk. It runs the steps that are still missing, in order, and asks before each one.
 * Every step is one of the commands that already exist, run as its own process, so nothing about how the app signs in is different.
 * It never signs in to the router. It needs a terminal, and the monitor stopped, because it changes settings the monitor reads at start.
 */
async function routerSetup(standing) {
  const cfg = loadConfig(); const n = houseNames(cfg.house);
  if (!process.stdin.isTTY) throw new Error('netmon setup router asks before each step, so it needs a terminal window. Nothing was changed.');
  if (recordExists(cfg.home)) throw new Error(keeperRefusal('The monitor is set to be kept running hidden and could start during this.'));
  if (await canConnect(selfHost(given('bind') || cfg.bind), Number(flag('port', cfg.port)), { ms: 1500 })) throw new Error('The monitor is running. This changes settings it reads when it starts, so stop it first (netmon stop), then run netmon setup router again. Nothing was changed.');
  const facts = () => ({ routerLogin: hasSecret(loadConfig().home, 'router-login') });
  const todo = routerWalk(cfg, facts());
  say(`Setting up the reading of the ${n.router}'s device list`);
  say('  It changes nothing on the router. It saves settings, a login and a certificate fingerprint on this computer.');
  say(`  ${todo.length === 1 ? 'Everything is in place, so there is one step: a look.' : `${todo.length} steps. Each one asks first, and answering no stops here with nothing more changed.`}`);
  say('  It never signs in to the router. A first sign-in is its own command: netmon router-check --sign-in');
  let i = 0;
  for (const step of todo) {
    i++; say(); say(`Step ${i} of ${todo.length}: ${step.title}`); say(`  ${step.why}`);
    if (step.live) say('  This step connects to the router once.');
    let rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!(await yesNo(rl, '  Do this now?', false))) { say('  Stopped here. Run netmon setup router again to carry on.'); break; }
      if (step.id === 'address') {
        const typed = (await rl.question("  The router's inside address (four numbers, such as the one in your browser's bar when you open its page): ")).trim();
        if (!isRouterAddress(typed)) { say('  That is not an address inside a house (four plain numbers in a private range). Nothing was saved.'); break; }
        if (String(cfg.gateway.host).trim() === typed) { say("  That is the gateway's address, not the router's. Nothing was saved."); break; }
        saveConfig(cfg.home, { router: { host: typed } }); say('  Saved.');
      } else if (step.id === 'switch') { saveConfig(cfg.home, { router: { web: { enabled: true } } }); say('  Switched on. To undo: set router.web.enabled back to false in config.json.'); }
    } finally { rl.close(); rl = null; }
    if (step.command) {
      // its own process, with this terminal: the hidden prompt and the command's own questions work as they do when typed
      const r = spawnSync(process.execPath, [SCRIPT, ...step.command.split(' ')], { stdio: 'inherit' }); // the data folder goes with it: --home became NETMON_HOME before anything else ran
      if (r.status !== 0) { say(`  "netmon ${step.command}" did not finish, so the walk stops here. Nothing after it was done.`); break; }
      // a step that ran without doing its job (a fingerprint that did not match) leaves the next one waiting
      if (routerWalk(loadConfig(), facts()).some((x) => x.id === step.id && step.id !== 'check')) { say('  That step is not done yet, so the walk stops here.'); break; }
    }
  }
  say(); for (const l of standing()) say(l);
}

const commands = {
  async demo() {
    const { bind, note } = demoListen(flag('bind'));
    if (note) say(note);
    await serve(createDemoApp(), { port: 8787, bind });
  },

  async start() {
    const cfg = loadConfig(); cfg.bind = given('bind') || cfg.bind;
    if (rest.includes('--background')) return background(cfg);
    if (!isToken(process.env.NETMON_KEPT) && recordExists(cfg.home)) throw new Error(keeperRefusal('The monitor is set to be kept running hidden and could start during this.'));
    // The page's start-at-sign-in switch. A shortcut made from here starts the monitor the way this one was started.
    const auto = { status: () => autostartStatus(), set: (on) => setAutostart(on, { bind: given('bind'), port: given('port'), home: homeToCarry() }) };
    await serve(createApp({ config: cfg }), cfg, auto, pageSwitches({ config: cfg, load: () => loadConfig({ home: cfg.home }), save: (patch) => saveConfig(cfg.home, patch) }));
  },

  /** Used by start --background. Starts the monitor, and starts it again after an unexpected stop. A stop that was asked for ends the keeper. */
  async keep() {
    const cfg = loadConfig(); cfg.bind = given('bind') || cfg.bind;
    const port = Number(flag('port', cfg.port));
    const carry = carryArgs({ bind: given('bind'), port: given('port') }); // the same check background() made
    await runKeep({ home: cfg.home, host: selfHost(cfg.bind), port, script: SCRIPT, args: ['start', ...carry], cwd: APP });
  },

  /** Asks the running monitor to save its history and stop. */
  async stop() {
    const cfg = loadConfig(); const port = Number(flag('port', cfg.port));
    const kept = recordExists(cfg.home); const cleared = removeLicence(cfg.home); // always, whether or not anything answers: a keeper that is waiting to start the monitor again ends at its next look, and a kept monitor at its next look (within a minute)
    const stuck = (what) => { say(`${what} It is in ${cfg.home}`); process.exitCode = 1; };
    let r;
    try { r = await fetch(`http://${selfHost(given('bind') || cfg.bind)}:${port}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) }); }
    catch {
      if (!cleared) { stuck(`The page did not answer and ${KEEPER_RECORD} could not be removed, so a monitor may still be running or be started again.`); return; }
      say(kept ? 'The page did not answer. The monitor was set to be kept running and that has been called off; a monitor that is still running stops by itself within a minute.' : 'The monitor is not running.');
      return;
    }
    say(r.ok ? 'Stopped.' : `The monitor answered ${r.status} and was left running.`);
    if (!cleared) stuck(`${KEEPER_RECORD} could not be removed, so the monitor may be started again.`);
  },

  /** Asks the running monitor to let go of the router's admin seat for a while, so you can sign in to the router yourself. 0 takes it up again. */
  async 'router-release'() {
    const cfg = loadConfig(); const port = Number(flag('port', cfg.port));
    const word = rest.find((x) => !x.startsWith('--'));
    const minutes = word === undefined ? 15 : Number(word);
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > 240) throw new Error('Say a number of minutes from 0 to 240: netmon router-release 15 (0 takes the sign-in up again).');
    let r;
    try { r = await fetch(`http://${selfHost(given('bind') || cfg.bind)}:${port}/api/router/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes }), signal: AbortSignal.timeout(15000) }); }
    catch { say('The monitor is not running.'); return; }
    if (r.status === 409) { say('The monitor is not signing in to the router through its admin page, so there is nothing to let go of.'); return; }
    if (!r.ok) { say(`The monitor answered ${r.status} and nothing changed.`); return; }
    say(minutes === 0 ? 'The monitor will sign in to the router again, no sooner than a minute after its last sign-in.'
      : `The monitor has signed out and will stay away from the router for ${minutes} minutes. Sign in to the router now. netmon router-release 0 hands it back sooner.`);
  },

  /** The start-at-sign-in switch: netmon autostart [on|off]. With no word it only says how the switch stands. */
  async autostart() {
    const what = rest[0] && !rest[0].startsWith('--') ? rest[0] : null;
    const o = { bind: given('bind'), port: given('port'), home: homeToCarry() };
    if (what === 'on' || what === 'off') setAutostart(what === 'on', o);
    else if (what && what !== 'status') throw new Error('Say on or off: netmon autostart on');
    say(autostartLine(autostartStatus()));
    if (what === 'on') { const c = shortcutCommand(o); say(shortcutLine(c)); }
  },

  /**
   * First-time setup: what the house calls its computer, gateway and router, who can open the page, whether it starts at sign-in,
   * and whether to start it now. Each has a flag for use without typing. It ends with where every step of going live stands.
   * setup --status prints only that list: it asks nothing and changes nothing.
   */
  async setup() {
    const cfg = loadConfig(); const st = autostartStatus();
    const standing = () => { const c = loadConfig(); return renderSteps(setupSteps(c, { passcode: Boolean(loadPasscode(c.home)), autostart: autostartStatus(), routerLogin: hasSecret(c.home, 'router-login'), pushKey: hasSecret(c.home, PUSH_KEY_NAME), claudeKey: hasSecret(c.home, 'claude-admin') })); };
    if (flag('status')) { for (const l of standing()) say(l); return; }
    if (rest[0] === 'router') { await routerSetup(standing); return; }
    const ask = () => createInterface({ input: process.stdin, output: process.stdout });
    let rl = process.stdin.isTTY ? ask() : null;
    const pick = async (name, yes, no, question, def) => { const v = given(name); if (v === yes) return true; if (v === no) return false; return rl ? yesNo(rl, question, def) : def; };
    // A new install gets the page's own switches for each part. One that already has settings keeps its page as it is.
    if (!existsSync(cfg.file)) saveConfig(cfg.home, { pageSwitches: true });
    say('Home network monitor setup'); say(`  App folder:           ${APP}`); say(`  Settings and history: ${cfg.home}`); say();
    try {
      // How the internet reaches this computer. It decides which names are asked for and which steps the list below shows.
      const lay = layoutOf(cfg); let boxes = { one: 1, two: 2 }[given('boxes')] ?? null; let box = ['att', 'asus', 'other'].includes(given('box')) ? given('box') : null;
      if (given('boxes') && boxes === null) throw new Error('Say one or two: netmon setup --boxes one');
      if (given('box') && box === null) throw new Error('Say att, asus or other: netmon setup --boxes one --box other');
      if (boxes === null && box) boxes = 1;
      // What will work here, said up front from what Windows already knows about the first box on the way out.
      const first = firstBox(); const guess = first ? guessBox(first) : null;
      if (first) { sayFirstBox(first, guess); say(); }
      if (boxes === null && rl) {
        say('How does the internet reach this computer?');
        say('  1. Through two boxes: one from the internet company, and your own router behind it');
        say('  2. Through one box');
        const a = (await rl.question(`Type 1 or 2 [${lay.boxes === 1 ? 2 : 1}] `)).trim();
        boxes = a === '1' ? 2 : a === '2' ? 1 : lay.boxes;
      }
      if (boxes === 1 && !box && rl) {
        say('What is that one box?');
        say('  1. An AT&T fiber gateway'); say('  2. An ASUS router'); say('  3. Something else, or not sure');
        const kinds = ['att', 'asus', 'other']; const cur = lay.boxes === 1 ? kinds.indexOf(lay.box) + 1 : guess ? kinds.indexOf(guess) + 1 : 3;
        box = kinds[Number((await rl.question(`Type 1, 2 or 3 [${cur}] `)).trim()) - 1] || kinds[cur - 1];
      }
      if (boxes !== null) {
        const next = boxes === 1 ? { boxes: 1, box: box || (lay.boxes === 1 ? lay.box : 'other') } : { boxes: 2, box: null };
        // Only when the answer changes: a house whose one box is not an AT&T gateway has nothing for the gateway reader to read, so it is
        // switched off there, and back on when the answer changes to a house that has one. The same answer again leaves the setting alone.
        if (next.boxes !== lay.boxes || next.box !== lay.box) {
          const gatewayOn = next.boxes === 2 || next.box === 'att';
          saveConfig(cfg.home, { layout: next, gateway: { enabled: gatewayOn } });
          say(gatewayOn ? '  The gateway reader is on.' : '  The gateway reader is switched off: this house has no gateway of a kind the monitor reads.');
        }
      }
      const here = layoutOf(loadConfig());
      say(`  House: ${here.boxes === 2 ? 'two boxes, a gateway and a router' : here.box === 'att' ? 'one box, an AT&T fiber gateway' : here.box === 'asus' ? 'one box, an ASUS router' : 'one box, of a make the monitor cannot read yet'}.`);
      // What this house calls things. Enter keeps the name shown. The page and its sentences use these names.
      const was = houseNames(cfg.house); const now = { ...was };
      const has = { pc: true, gateway: here.boxes === 2 || here.box === 'att', router: here.box !== 'att' }; // a box this house does not have is not asked about
      const NAME_ASKS = [['pc', 'pc-name', 'What do you call this computer?'], ['gateway', 'gateway-name', 'What do you call the box the internet comes in through (the gateway)?'], ['router', 'router-name', 'What do you call your own router, if you have one?']];
      for (const [k, flagName, question] of NAME_ASKS) {
        const typed = given(flagName) ?? (rl && has[k] ? await rl.question(`${question} [${nameLabel(was, k)}] `) : '');
        if (String(typed).trim()) now[k] = houseNames({ [k]: typed })[k];
      }
      if (NAME_ASKS.some(([k]) => now[k] !== was[k])) saveConfig(cfg.home, { house: now });
      say(`  Names: ${['pc', 'gateway', 'router'].filter((k) => has[k]).map((k) => nameLabel(now, k)).join(', ')}.`);
      const wasHouse = !onlyHere(cfg.bind);
      let house = await pick('page', 'house', 'this', 'Let phones and tablets in the house open the page? They sign in with a passcode you choose. If Windows asks whether to allow access, choose Cancel. The monitor\'s page needs no rule, and the router ways need only the one narrow rule that netmon firewall-rule prints.', wasHouse);
      // The page is never opened to the house without a passcode. Only the owner can choose one, by typing it here.
      if (house && !loadPasscode(cfg.home)) {
        if (rl) { rl.close(); try { await choosePasscode(cfg.home); say('  Passcode saved.'); } catch (e) { say(`  ${e.message}`); house = false; } finally { rl = ask(); } } // the question reader is put away first, so nothing echoes the typing
        else house = false;
        if (!house) say('  No passcode is set, so the page stays on this computer. Run "netmon passcode" first, then setup again.');
      }
      if (house !== wasHouse) saveConfig(cfg.home, { bind: house ? '0.0.0.0' : '127.0.0.1' });
      say(house ? '  Page: open to devices in the house, with the passcode.' : '  Page: this computer only.');
      if (st.supported) {
        const on = await pick('autostart', 'on', 'off', 'Start the monitor when you sign in to this computer?', st.on);
        applySwitch(on, st, { bind: given('bind'), port: given('port'), home: homeToCarry() });
        say(`  ${autostartLine(autostartStatus())}`);
      } else say(`  ${autostartLine(st)}`);
      if (await pick('start', 'yes', 'no', 'Start the monitor now?', Boolean(rl))) { say(); await background(loadConfig()); }
    } finally { if (rl) rl.close(); }
    say(); for (const l of standing()) say(l);
    say(); say(`Change any of this later: run setup again, or use the switch on the ${nameLabel(loadConfig().house, 'pc')} page of the Network screen. "netmon setup --status" shows this list again and changes nothing.`);
  },

  /**
   * netmon parts: what is switched on. netmon parts off <name> and netmon parts on <name> change one setting in config.json.
   * Off is always one step. On is one step only for a part that needs nothing else; for the others it says what to do and changes nothing.
   */
  async parts() {
    const cfg = loadConfig(); const [word, name] = rest.filter((x) => !x.startsWith('--') && x !== given('home'));
    if (!word) { for (const l of renderParts(cfg)) say(l); return; }
    const part = PARTS.find((p) => p.id === name);
    if ((word !== 'on' && word !== 'off') || !part) throw new Error(`Say on or off and a name from the list: netmon parts off ask. Names: ${PARTS.map((p) => p.id).join(', ')}.`);
    const on = word === 'on';
    if (partIsOn(cfg, part) === on) { say(`${part.title}: already ${word}.`); return; }
    if (on && part.on) { say(`${part.title}: not switched on. ${part.on}`); return; }
    saveConfig(cfg.home, partPatch(part, on));
    say(`${part.title}: ${word}.${on && part.note ? ` ${part.note}` : ''}`);
    say('  It takes effect when the monitor is next started (netmon stop, then netmon start).');
  },

  /** Looks, changes nothing: what this computer can reach and what is set up. */
  /** What will work in this house, from what this computer already holds. Nothing is sent and nothing is changed. */
  async supported() {
    if (process.platform !== 'win32') { say('This computer is not running Windows, so the monitor cannot read it. The sample page still works here: netmon demo'); return; }
    const first = firstBox();
    if (first) sayFirstBox(first, guessBox(first));
    else { say('Windows shows no box that this computer reaches the internet through. Is its cable or Wi-Fi connected?'); say("  What can work here: this computer's own numbers."); }
    say();
    say('Nothing was sent to any box and nothing was changed. To set it up: netmon setup');
  },
  async check() {
    const cfg = loadConfig();
    say(`Settings and history folder: ${cfg.home}`);
    say(`Node ${process.version} on ${process.platform}${process.platform === 'win32' ? '' : ' (the PC reader only runs on Windows)'}`);
    say(`This computer's house addresses: ${ownAddresses().join(', ') || 'none found'}`);
    const gw = gatewayHost(cfg);
    // One request at most, and none at all when the address set as the gateway is the router's.
    const gwProblem = gw ? gatewayProblem({ ...cfg, gateway: { ...cfg.gateway, host: gw } }) : null;
    if (!gw) say("Gateway status page: could not work out the gateway's address from this computer.");
    else if (gwProblem) say(`Gateway status page: not read. ${gwProblem}`);
    else try {
      const g = await fetchGateway({ host: gw });
      say(`Gateway status page: readable. Ports seen: ${g.ports.map((p) => `${p.name} (${p.up ? 'connected' : 'nothing plugged in'}${p.linkBps ? `, ${p.linkBps / 1e6} Mbps` : ''})`).join('; ') || 'none'}. Wi-Fi devices on the gateway: ${g.wifiClients.length}.`);
    } catch (e) { say(`Gateway status page: could not be read at ${gw} (${clean(String(e.message).split('\n')[0])}).`); }
    // The router: levels 0 and 1 of the router check, which opens a connection to each port at most and sends nothing.
    // It has no sign-in and no certificate handshake here; netmon router-check goes further.
    const router = await routerCheck({ config: cfg, hasLogin: hasSecret(cfg.home, 'router-login'), guard: openGuard(cfg.home), upTo: 1 });
    say('Router:');
    for (const l of router.lines.filter((x) => x.level <= 1)) say(renderLine(l));
    const code = Boolean(loadPasscode(cfg.home));
    say(`Page can be opened by: ${onlyHere(cfg.bind) ? 'this computer only' : code ? 'devices in the house, with the passcode' : 'this computer only (set to the house, but no passcode is set, so other devices are refused)'}`);
    say(`Page passcode: ${code ? 'set' : 'not set'}`);
    say(`Page through the router: ${cfg.throughRouter !== true ? 'off' : pageAlsoFrom(cfg) ? (onlyHere(cfg.bind) || !code ? 'switched on, but the page is not open to the house yet' : 'on, for devices on the router\'s Wi-Fi, with the passcode') : 'switched on, but not needed or not possible: the address the router sends from is a house address or is not set (netmon router-sender)'}`);
    say(autostartLine(autostartStatus()));
    say(`Claude in the Ask tab: ${cfg.claude.enabled ? ((await loadSdk()) ? 'switched on, SDK installed' : 'switched on, SDK not installed') : 'off'}`);
  },

  async 'import-log'() {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file) throw new Error('Give the saved log file: netmon import-log <file>');
    const r = parseLog(readFileSync(file, 'utf8'));
    const c = clean; // text from the log is cleaned before it reaches the terminal, in both forms
    const when = (e) => (Number.isFinite(+e.ts) && e.ts ? e.ts.toLocaleString() : 'no date'); // a line with a month the reader does not know has no date
    say(`${r.lines} lines, ${r.recognised} with a readable date, ${r.events.length} events.`);
    if (rest.includes('--report')) {
      const rp = r.report;
      say(c(`Report: ${rp.lines} lines looked at: ${rp.read} read, ${rp.noise} noise, ${rp.unmatched} not understood.`));
      for (const [k, n] of Object.entries(rp.byKind)) say(c(`  ${k}: ${n}`));
      for (const l of r.unmatchedLines) say(c(`  not understood: ${l}`));
      if (rp.unmatched > r.unmatchedLines.length) say(`  (only the first ${r.unmatchedLines.length} are shown)`);
      saveUnmatched(r);
      for (const e of r.events) say(c(`${when(e)}  ${e.severity === 'info' ? ' ' : '!'} ${e.title}${e.count > 1 ? ` (x${e.count})` : ''}${e.detail ? ` -- ${e.detail}` : ''}`));
      return;
    }
    for (const e of r.events) { say(`${when(e)}  ${e.severity === 'info' ? ' ' : '!'} ${c(e.title)}${e.count > 1 ? ` (x${e.count})` : ''}`); if (e.detail) say(`      ${c(e.detail)}`); }
  },

  async brief() {
    const base = flag('base', `http://127.0.0.1:${loadConfig().port}`);
    const r = await fetch(`${base}/api/brief`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`The monitor answered ${r.status}.`);
    process.stdout.write(await r.text());
  },

  /**
   * One sign-in, one read and a sign-out, then the answer is scrubbed and checked, and only the scrubbed text is saved to
   * router-capture.json in the data folder. All of it is in captureRouter; this only reads its arguments and prints.
   */
  async 'router-capture'() {
    const cfg = loadConfig(); const port = Number(flag('port', cfg.port));
    // Doubt counts as running: the monitor answering on its port, with the web reader switched on, means it may hold the router's one admin seat.
    if (recordExists(cfg.home)) throw new Error(keeperRefusal('The monitor is set to be kept running hidden and could start during this.'));
    const monitorRunning = cfg.router.web.enabled === true && (await canConnect(selfHost(given('bind') || cfg.bind), port, { ms: 1500 }));
    const file = join(cfg.home, 'router-capture.json');
    const r = await captureRouter({
      config: cfg, getPassword: () => readSecret(cfg.home, 'router-login'), guard: openGuard(cfg.home), monitorRunning, print: say,
      write: (text) => { mkdirSync(cfg.home, { recursive: true }); writeFileSync(file, text, { mode: 0o600 }); },
    });
    if (r.saved) say(`  File: ${file}`);
  },

  /**
   * Looks at the router in levels (settings, connection, certificate) and writes the report to router-check-report.txt.
   * With --sign-in it also signs in once, reads twice and signs out. It sends no request without that flag.
   */
  async 'router-check'() {
    const cfg = loadConfig(); const port = Number(flag('port', cfg.port));
    const signIn = rest.includes('--sign-in');
    if (signIn && recordExists(cfg.home)) throw new Error(keeperRefusal('The monitor is set to be kept running hidden and could start during this.'));
    // Doubt counts as running: the monitor answering on its port, with the web reader switched on, means it may hold the router's one admin seat.
    const monitorRunning = signIn && cfg.router.web.enabled === true && (await canConnect(selfHost(given('bind') || cfg.bind), port, { ms: 1500 }));
    const file = join(cfg.home, 'router-check-report.txt');
    rmSync(file, { force: true }); // an older report must never look like this run's, whatever happens next
    const r = await routerCheck({ config: cfg, hasLogin: hasSecret(cfg.home, 'router-login'), getPassword: () => readSecret(cfg.home, 'router-login'), guard: openGuard(cfg.home), signIn, monitorRunning });
    say(r.text);
    mkdirSync(cfg.home, { recursive: true });
    writeFileSync(file, `${r.text}\n`, { mode: 0o600 });
    say(`  File: ${file}`);
  },

  /** The owner types the router's admin password here. It is never shown, logged or sent anywhere but the router. */
  async 'router-login'() {
    const cfg = loadConfig();
    promptAndStore(cfg.home, 'router-login', cfg.router.web.user);
    say('Saved on this computer for this Windows user only. To remove it: netmon forget-router-login');
    // Only after the password was stored: the record of wrong sign-ins starts again from nothing.
    openGuard(cfg.home).clear();
    say('The monitor may try the router sign-in again.');
  },
  async 'forget-router-login'() { forgetSecret(loadConfig().home, 'router-login'); say('Removed.'); },

  /** The owner types a Claude admin key here, for the usage card. It is never shown or logged, and goes only to Anthropic. */
  async 'claude-usage-key'() {
    const cfg = loadConfig();
    promptAndStore(cfg.home, 'claude-admin', '', { ask: 'key' });
    say('Saved on this computer for this Windows user only. To remove it: netmon forget-claude-usage-key');
    say(cfg.claude.usage && cfg.claude.usage.enabled ? 'The card appears within a few minutes of the next start of the monitor.'
      : 'The card stays off until "claude": { "usage": { "enabled": true } } is in the settings file.');
  },
  async 'forget-claude-usage-key'() { forgetSecret(loadConfig().home, 'claude-admin'); say('Removed.'); },

  /** The page's passcode: netmon passcode sets or changes it, netmon passcode remove takes it away. The owner types it; it is never shown. */
  async passcode() {
    const cfg = loadConfig(); const what = rest[0] && !rest[0].startsWith('--') ? rest[0] : 'set';
    if (what === 'remove') {
      removePasscode(cfg.home);
      say(onlyHere(cfg.bind) ? 'Passcode removed.' : 'Passcode removed. Other devices are refused until a new one is set.');
    } else if (what === 'status') say(`Page passcode: ${loadPasscode(cfg.home) ? 'set' : 'not set'}`);
    else if (what === 'set') {
      await choosePasscode(cfg.home);
      say('Passcode saved. Only a scrambled form is kept, in the settings folder. Devices that were signed in stay signed in until the monitor restarts.');
    } else throw new Error('Say: netmon passcode, netmon passcode status, or netmon passcode remove');
  },

  /** The router's security certificate. --trust shows it and saves it only after the owner types the match; --reset forgets it, for after a router reset or update. */
  async 'router-pin'() {
    const cfg = loadConfig();
    if (rest.includes('--reset')) { saveConfig(cfg.home, { router: { web: { pin: null } } }); say('Forgotten. The reader is stopped until you run netmon router-pin --trust. Restart the monitor for this to take effect.'); return; }
    if (rest.includes('--trust')) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { await trustRouter({ config: cfg, print: say, ask: () => rl.question('Whole fingerprint: '), save: (pin) => saveConfig(cfg.home, { router: { web: { pin } } }) }); } finally { rl.close(); }
      return;
    }
    say(cfg.router.web.pin ? 'A router certificate is trusted. To forget it: netmon router-pin --reset' : 'No router certificate is trusted yet, so nothing is sent to the router. Run netmon router-pin --trust.');
  },

  /** The router's SSH identity key, remembered at the first connection. --reset forgets it. */
  async 'router-key'() {
    const file = join(loadConfig().home, 'router-known-hosts');
    if (rest.includes('--reset')) { rmSync(file, { force: true }); say('Forgotten. The next connection saves whatever key the router shows then.'); return; }
    const prints = savedFingerprints(file);
    if (prints === null) { say('No router identity key is remembered yet. It is saved at the first connection.'); return; }
    say('A router identity key is remembered. Its fingerprint, to compare with the one the router shows:');
    for (const p of prints) say(`  ${p}`);
    if (!prints.length) say('  (it could not be read here)');
    say('To forget it: netmon router-key --reset');
  },

  async mcp() {
    if (loadConfig().features.connector === false) throw new Error('The connector is switched off. Switch it on with: netmon parts on connector');
    await serveStdio({ base: flag('base', `http://127.0.0.1:${loadConfig().port}`) });
  },

  /**
   * Prints the script the router would run. Printing it changes nothing; putting it on the router is the owner's step.
   * It makes no key, holds none, and does not switch push on: router.push.enabled is the owner's own setting.
   */
  async 'push-script'() {
    const cfg = loadConfig();
    // The script is no use without a key to type into it, so say so first, in the same words push-key uses.
    if (!isPushKey(readSecret(cfg.home, PUSH_KEY_NAME))) { process.stderr.write('Waiting for the push key to be made on the PC: netmon push-key\n'); process.exitCode = 1; return; }
    const { text, digest } = pushScriptFor(cfg);
    process.stdout.write(text);
    // To standard error, so it stays out of the script when the output is saved to a file.
    process.stderr.write(`Check: ${digest}\nOn the router, "openssl dgst -sha256" of the pasted file should show the same.\n`
      + 'The script asks for the key when it starts on the router: the one netmon push-key showed you.\n');
  },

  /** Makes the key the router signs its posts with, if there is none, and shows it this once. It is kept with the saved secrets. */
  async 'push-key'() {
    const cfg = loadConfig();
    // On a second PC that passes router readings on: the key made on the main PC is typed here, hidden, and never shown.
    if (rest.includes('--type')) { promptAndStore(cfg.home, PUSH_KEY_NAME, '', { ask: 'push' }); say('Saved on this computer for this Windows user only. To remove it: netmon forget-push-key'); return; }
    if (isPushKey(readSecret(cfg.home, PUSH_KEY_NAME))) { say('A push key is already saved. To make a new one, remove it first: netmon forget-push-key'); return; }
    const key = randomBytes(32).toString('base64url');
    storeSecret(cfg.home, PUSH_KEY_NAME, key);
    say('Push key, shown this once. The router script asks for it when it starts on the router; type it there. Do not send it through anything that keeps a copy:');
    say(`  ${key}`);
  },
  /** On the main PC: packs this copy of the program for the second PC, which is handed it with its next reading. */
  async 'second-pc-update'() {
    const cfg = loadConfig();
    if (!isPushKey(readSecret(cfg.home, PUSH_KEY_NAME))) throw new Error('There is no push key on this PC, so nothing could be handed over safely. This command is for the main PC, after netmon push-key.');
    const pack = packCode(APP);
    mkdirSync(cfg.home, { recursive: true }); writeFileSync(join(cfg.home, CODE_FILE), pack);
    say(`Packed this PC's copy of the program (${readCode(pack).size} files).`);
    say('The second PC is handed it with its next reading, within about a minute. It tries the new copy, puts it in place and stops; its keeper starts it again about five minutes later.');
    say('It takes it only if router.takeCode is true in its settings and its monitor was started with start --background. This PC\'s monitor must be running.');
  },
  async 'forget-push-key'() { forgetSecret(loadConfig().home, PUSH_KEY_NAME); say('Removed. The router\'s posts stop being accepted within a minute.'); },

  /** The address the router's messages come from. Typed at a prompt, twice; never shown back and never taken from the command line. */
  async 'router-sender'() {
    const cfg = loadConfig();
    const mode = rest.includes('--clear') ? 'clear' : rest.includes('--check') ? 'check' : 'set';
    await routerSender({ config: cfg, mode, ask: lineAsker(), print: say, save: (patch) => saveConfig(cfg.home, patch) });
  },

  /** Prints the Windows Firewall command for the live log or the router's push, or the one that lists the rules. It never runs it. */
  async 'firewall-rule'() {
    const which = rest.find((a) => !a.startsWith('--'));
    for (const l of firewallAdvice(which, { config: loadConfig(), remove: rest.includes('--remove') })) say(l);
  },

  async coverage() {
    let area = '';
    for (const r of coverage({ mode: 'live' })) { if (r.area !== area) { area = r.area; say(`\n${area}`); } say(`  [${r.label}] ${r.what}\n      ${r.how}`); }
  },

  async help() { say(helpText()); },
};

function helpText() {
  return `netmon <command>

  New here? "netmon demo" shows a made-up house. "netmon setup" sets it up for yours.

  setup [--status]              first-time questions: one box or two, names, who can open the page,
                                whether to start at sign-in and now; it ends with where every step
                                stands (--status prints only that list and changes nothing)
  parts [on|off <name>]         what is switched on, and one switch for each part: reading this
                                computer, the gateway, the router ways, name look-ups, the Ask tab,
                                saved logs. Off is one step; on says what a part needs first
  setup router                  the router hookup as one walk: it runs the steps still missing, in
                                order, asks before each, and never signs in to the router
  demo                          run the page on made-up sample data (this computer only)
  start [--background]          run the real monitor in this window (--background runs it hidden and
                                starts it again if it stops unexpectedly)
  keep                          used by start --background; not for typing
  stop                          ask the running monitor to save its history and stop (and the keeper
                                of a hidden one, so it is not started again)
  autostart [on|off]            start at sign-in, or not; with no word it says how the switch stands
  supported                     say what will work in this house, before any setup; it sends nothing
                                and changes nothing
  check                         look at what this computer can reach; changes nothing
  router-check [--sign-in]      look at the router in steps and stop where it should; --sign-in adds
                                one sign-in, two reads and a sign-out
  coverage                      list exactly what can and cannot be tracked
  import-log <file> [--report]  translate a saved router log into plain words
  brief                         print the current plain-words summary
  router-login                  type the router's admin password (hidden, kept on this computer)
  forget-router-login           remove the saved router password
  claude-usage-key              type a Claude admin key for the usage card (hidden)
  forget-claude-usage-key       remove the saved Claude admin key
  router-capture                sign in once, read the router once, and save the answer with every
                                address and name replaced
  router-pin [--trust|--reset]  the router's trusted certificate; --trust compares it with what you
                                see on the router's own network, --reset forgets it
  router-release [min]          let go of the router's admin seat for 15 minutes (or the number
                                given, up to 240) so you can sign in; 0 takes it back
  router-key [--reset]          the router's remembered SSH identity key and its fingerprint;
                                --reset forgets it
  passcode [remove]             choose the passcode phones and tablets sign in with (hidden), or
                                remove it
  push-key                      make the key the router's posts are signed with, and show it once
  push-key --type               on a second PC by the router: type the key made on the main PC
  second-pc-update              on the main PC: hand this copy of the program to the second PC,
                                which puts it in and starts again (router.takeCode there)
  forget-push-key               remove the push key; the router's posts stop being accepted within a
                                minute
  push-script                   print the read-only script the router would run to send its numbers
                                here
  firewall-rule <syslog|push|page|list> [--remove]
                                print the one Windows Firewall command for the live log or the push,
                                to run yourself; it runs nothing
  router-sender                 type the address the router's messages come from (--check compares,
                                --clear removes)
  mcp                           connector for Claude apps on this computer

Options
  --report (import-log)
                                Prints how many lines were read, how many were noise and how many
                                were not understood, then the ones not understood: at most 200
                                lines, each cut to 300 characters. They are shown with real
                                addresses and names, so do not paste the screen anywhere. A copy
                                with every address and name taken out is saved to log-unmatched.txt
                                in the data folder. Nothing is saved if every line was understood
                                (an older log-unmatched.txt is left as it was), or if anything
                                private is left in the copy.
  --background (start)
                                Runs the monitor as a hidden process and returns. A small hidden
                                keeper starts it and, if it stops unexpectedly (anything but a stop
                                you asked for), starts it again after 5 minutes, then 5, 10, 15 and
                                15 minutes, at most 5 times, and then gives up and writes a line to
                                netmon.err.log. A run that stays up for an hour starts the count
                                over. netmon stop stops it for good, the keeper too, also while it
                                is only waiting; a kept monitor that the page does not answer for
                                stops by itself within a minute. While it is kept, a plain start,
                                router-check --sign-in and router-capture refuse and say to run
                                netmon stop first.
  --home <folder> (every command)
                                Use this data folder instead of NETMON_HOME. autostart on and setup
                                put it in the start-at-sign-in shortcut when it is not the default.
  --bind <address> (start, keep, stop, autostart, router-check, router-capture, router-release)
                                Which address the page listens on. Without it, start uses what setup
                                saved: this computer only until you choose house there. --bind
                                0.0.0.0 lets other devices in the house sign in with the passcode
                                (netmon passcode); with no passcode set they are refused. stop and
                                router-release use it to find the running monitor. router-check
                                (with --sign-in) and router-capture use it only to see whether the
                                monitor is already running. autostart keeps it in the shortcut when
                                switched on. demo always stays on this computer and does not use
                                --bind.
  --port <number> (demo, start, keep, stop, autostart, router-check, router-capture, router-release)
                                Which port to use. Without it, these use the port saved in the
                                settings, 8787 if none is saved; demo uses 8787 unless --port is
                                given, whatever port is saved. router-check (with --sign-in) and
                                router-capture use it only to see whether the monitor is already
                                running. autostart keeps it in the shortcut when switched on. brief
                                and mcp always use the saved port; --base is how to change that.
  --page house|this, --autostart on|off, --start yes|no (setup)
                                Answer that question without being asked: who can open the page
                                (house or this computer only), start at sign-in, start the monitor
                                now.
  --boxes one|two, --box att|asus|other (setup)
                                How the internet reaches this computer, without being asked: through
                                a gateway and your own router (two), or through one box, and what
                                that box is. A box this house does not have is not asked about.
  --pc-name <name>, --gateway-name <name>, --router-name <name> (setup)
                                What this house calls the computer the monitor runs on, its gateway
                                and its router, without being asked. The page and its sentences use
                                these names. A name is at most 40 characters.
  --status (setup)
                                Print where every step of going live stands, from what is saved on
                                this computer. It asks nothing of the gateway or the router and
                                changes nothing.
  --base <url> (brief, mcp)
                                Where the running monitor is, if not on the saved port of this
                                computer.

Data folder: ${dataHome()}`;
}

const chosen = cmd === '--help' ? 'help' : cmd;
if (!Object.hasOwn(commands, chosen)) {
  // A command it does not know is a mistake, not a request for help: say so where errors go, and exit with 1.
  process.stderr.write(`netmon does not know the command "${chosen}".\n\n${helpText()}\n`);
  process.exitCode = 1;
} else commands[chosen]().catch((e) => { process.stderr.write(`${plainError(e)}\n`); process.exit(1); });

/** The few mistakes a first run makes, in plain words. Anything else keeps its own message. */
function plainError(e) {
  if (e && e.code === 'EADDRINUSE') return 'That port is already in use on this computer. If the monitor or the sample page is already running, stop it first (Ctrl+C in its window, or netmon stop), or pick another port with --port.';
  if (e && e.code === 'ERR_SOCKET_BAD_PORT') return '--port needs a number from 1 to 65535.';
  if (e && e.code === 'ENOENT' && e.path) return `There is no file called "${e.path}".`;
  return e.message;
}
