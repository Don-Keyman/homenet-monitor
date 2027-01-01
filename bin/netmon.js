#!/usr/bin/env node
// Command line for the home network monitor.
import { existsSync, readFileSync, writeFileSync, appendFileSync, openSync, mkdirSync, rmSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { loadConfig, saveConfig, dataHome, gatewayProblem, pickGateway, parseRouteList, ownAddresses, isPushKey, PUSH_KEY_NAME, demoListen, pageAlsoFrom, pageAddressFor, dialFrom, NO_ROUTER_SIDE, merge, DEFAULTS } from '../src/config.js';
import { createApp, createDemoApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { selfHost, onlyHere, inLink, hereAt, linkProblem } from '../src/page-link.js';
import { keptRun } from '../src/kept.js';
import { parseLog } from '../src/sources/router-log.js';
import { fetchGateway } from '../src/sources/gateway.js';
import { hasSecret, promptAndStore, askInBox, forgetSecret, swapSecret, readSecret, storeSecret, HOW_TO_PASTE, newLogin, forgetWaiting } from '../src/secrets.js';
import { CODE_FILE, packCode, readCode } from '../src/code-bundle.js';
import { systemExe, dropPsModulePath } from '../src/win-paths.js';
import { firewallAdvice } from '../src/firewall-rule.js';
import { savedFingerprints } from '../src/sources/router-ssh.js';
import { routerSender } from '../src/router-sender.js';
import { trustRouter } from '../src/router-trust.js';
import { serveStdio } from '../src/mcp.js';
import { pushScriptFor } from '../src/push-script.js';
import { openRest, byHand } from '../src/setup-rest.js';
import { openGuard } from '../src/router-guard.js';
import { captureRouter } from '../src/router-capture.js';
import { routerCheck, renderLine } from '../src/router-check.js';
import { canConnect } from '../src/net-probe.js';
import { scrubLog, leaks } from '../src/scrub.js';
import { coverage } from '../src/coverage.js';
import { loadSdk } from '../src/ask-claude.js';
import { cleanText, houseNames, isRouterAddress, nameLabel } from '../src/util.js';
import { setupSteps, renderSteps, routerWalk, restartWaitMs, layoutOf, bareAddress, routerAddressProblem, gatewayAddressProblem, USUAL_GATEWAY, PARTS, partIsOn, partPatch, renderParts, pageSwitches } from '../src/setup-steps.js';
import { runKeep } from '../src/keep-run.js';
import { MIN_WAIT_MS } from '../src/keeper.js';
import { recordExists, removeLicence, launchKeeper, isToken, tokenIn, keeperRefusal, carryArgs, startedWith, logLine, KEEPER_RECORD } from '../src/keeper-files.js';
import { keepPingLog, askPingLog, pingTargetOk } from '../src/ping-keep.js';
import { guessBox, whatWorks } from '../src/box-guess.js';
import { autostartStatus, setAutostart, applySwitch, switchFailed, shortcutCommand, shortcutLine, startupDir, SHORTCUT } from '../src/autostart.js';
import { takeHome, cleanHome, homeToCarry, homeMark } from '../src/home-flag.js';
import { createAuth, loadPasscode, savePasscode, removePasscode, passcodeProblem, MIN_PASSCODE } from '../src/auth.js';
import { typedFrom, typedWords } from '../src/typed.js';
import { createSetup, SCREENS_PORT, PHONE_STEPS, KEEPS_OLD } from '../src/setup-page.js';
import { setupOpener } from '../src/setup-open.js';

dropPsModulePath(); // before anything is started: see win-paths.js
// --home <folder> is applied first, before any setting is read: it becomes NETMON_HOME, so the keeper and the monitor it starts inherit it.
let argv; let homeFlag = null;
try {
  const t = takeHome(process.argv.slice(2));
  argv = t.rest; homeFlag = t.home;
  if (t.home) process.env.NETMON_HOME = t.home;
  else if (process.env.NETMON_HOME) process.env.NETMON_HOME = cleanHome(process.env.NETMON_HOME); // a folder named without its full path is read from here, once: what this command starts works from other folders
} catch (e) { process.stderr.write(`${e.message}\n`); process.exit(1); }
const [cmd = 'help', ...rest] = argv;
const flag = (name, def = null) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? (rest[i + 1] ?? true) : def; };
const given = (name) => { const v = flag(name); return typeof v === 'string' ? v : null; }; // a flag that came with a value
const SCRIPT = fileURLToPath(import.meta.url);
const APP = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');
// The messages name a command as "netmon stop". They are printed the way this copy is run, such as "node bin\netmon.js stop"
// (src/typed.js): typed is for this window, pageWords for the page, which is read by someone who is not in any folder.
// Both are set once the commands are known, further down.
let typed = (s) => s; let pageWords = (s) => s;
const say = (s = '') => process.stdout.write(`${typed(s)}\n`);
const sayErr = (s) => process.stderr.write(`${typed(s)}\n`);
// Between a question this program asked and a program it starts in the same window. On Windows this program's own reading of the
// keyboard stays open for an instant after its question is closed, and it takes the first line typed or pasted at the program that
// was started: seen on a real console, where the first line vanished and the second arrived, and with this wait the first arrived.
const keyboardFree = () => sleep(200);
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
/** The addresses a phone in the house can open the page at, as a link holds them: the one it listens on, or every one when that cannot be told. */
function phoneAddresses(cfg) {
  if (cfg.bind !== '0.0.0.0' && cfg.bind !== '::') return [inLink(cfg.bind)]; // the settings name one address: the page answers at no other
  if (cfg.bind === '0.0.0.0') { try { return [pageAddressFor(cfg)]; } catch { /* it listens on every address */ } }
  return ownAddresses();
}
async function serve(app, cfg, autostart = null, parts = null, setupOpen = null) {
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
  if (app.mode !== 'demo' && cfg.bind === '0.0.0.0') { try { pageAddressFor(cfg); houseSide = () => { try { return pageAddressFor(cfg); } catch { return null; } }; } catch { /* no house address: every address, as before */ } }
  const run = keptRun({ app, home: cfg.home, token, buildWeb: (onStop) => createServer(app, { port, bind: houseSide ? '127.0.0.1' : cfg.bind, houseSide, auth, allowHosts: cfg.allowHosts || [], alsoFrom, autostart, parts, setupOpen, onStop, kept: token, look: cfg.look, words: pageWords }) });
  const bound = await run.run();
  if (bound === null) return; // stopped while the port was being bound, or the keeper's licence was already gone; the stop is already exiting
  if (app.mode !== 'demo' && !token) byHand(cfg.home, { started: true }); // a setup window that was going to start it does not have to any more
  say(`Home network monitor is running${app.mode === 'demo' ? ' on made-up sample data' : ''}.`);
  say(`  On this computer:   http://${hereAt(cfg)}:${bound}`);
  if (linkProblem(cfg)) say(`  ${linkProblem(cfg)}`);
  if (app.mode === 'demo') say('  This is sample data and it opens on this computer only.');
  else if (onlyHere(cfg.bind)) say('  Only this computer can open it.');
  else if (auth && auth.isSet()) for (const a of phoneAddresses(cfg)) say(`  Around the house:   http://${a}:${bound}  (asks for the passcode)`);
  else say('  Other devices are refused until a passcode is set: netmon passcode');
  if (alsoFrom) say('  Devices on the router\'s Wi-Fi can open it too, through the router, with the passcode.');
  say('Press Ctrl+C to stop.');
  // Stop closes the page (cutting held connections after a short grace), then the app signs out of the router and saves the history,
  // then exits. A router reader finishes the one request in flight (up to 10 seconds) and then signs out (up to 4 seconds), and the
  // exit timer in src/lifecycle.js is longer than the grace and both of those together. More than one stop signal still stops once.
}

/** Starts the keeper as its own hidden process and returns. The keeper starts the monitor and starts it again after an unexpected stop. Used by the start-at-sign-in shortcut. still is looked at last: a start that was planned may have been called off meanwhile. */
async function background(cfg, started = { bind: given('bind'), port: given('port') }, still = () => true) {
  const keep = carryArgs(started); // checked before anything is opened or started; only these two carry over
  cfg.bind = started.bind || cfg.bind; const port = Number(started.port || cfg.port);
  const was = tokenIn(cfg.home);
  if (await canConnect(selfHost(cfg.bind), port, { ms: 1500 })) { say(`Something already answers on port ${port}, most likely the monitor: http://${hereAt(cfg)}:${port}`); if (linkProblem(cfg)) say(`  ${linkProblem(cfg)}`); say('  If you changed an answer or a setting, it counts from the next start: netmon stop, then netmon start --background'); return; }
  const other = tokenIn(cfg.home); if (other && other !== was) { say('The monitor was started from another window just now, so it is not started a second time.'); return; }
  if (!still()) { say('The monitor was started or stopped from another window meanwhile, or setup was opened there, so nothing is started here.'); return; }
  mkdirSync(cfg.home, { recursive: true });
  const out = openSync(join(cfg.home, 'netmon.out.log'), 'a'); const err = openSync(join(cfg.home, 'netmon.err.log'), 'a');
  // The licence is written here, before the keeper exists, so a stop typed at once finds it. The keeper takes the token from NETMON_KEPT.
  const child = launchKeeper({ home: cfg.home, script: SCRIPT, args: ['keep', ...keep], started, cwd: APP, stdio: ['ignore', out, err] });
  byHand(cfg.home, { started: true }); // a setup window that was going to start it does not have to any more
  say(`Started in the background (keeper process ${child.pid}).`);
  say('  It starts again by itself if it stops unexpectedly. `netmon stop` stops it for good.');
  say(`  Page:        http://${hereAt(cfg)}:${port}`);
  if (linkProblem(cfg)) say(`  ${linkProblem(cfg)}`);
  if (!onlyHere(cfg.bind) && loadPasscode(cfg.home)) for (const a of phoneAddresses(cfg)) say(`  On a phone:  http://${a}:${port}  (asks for the passcode)`);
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

// Setup asks where the gateway is only while its reader is on, so the way back to that question starts with the switch.
const ASK_AGAIN = 'To be asked this again: netmon parts on gateway, then netmon setup';
const NOT_WINDOWS = 'This computer is not running Windows, so the monitor cannot read it. The sample page still works here: netmon demo';
const autostartLine = (st) => (!st.supported ? 'Start at sign-in: only offered on Windows.' : `Start at sign-in: ${st.on ? `on (shortcut "${SHORTCUT}" in ${startupDir()})` : 'off'}`);

async function yesNo(rl, question, def) {
  const a = (await rl.question(typed(`${question} [y or n, Enter for ${def ? 'yes' : 'no'}] `))).trim().toLowerCase();
  return a ? a.startsWith('y') : def;
}

/**
 * netmon setup router: the router hookup as one walk. It runs the steps that are still missing, in order, and asks before each one.
 * Every step is one of the commands that already exist, run as its own process, so nothing about how the app signs in is different.
 * It never signs in to the router. It needs a terminal, and the monitor stopped, because it changes settings the monitor reads at start.
 * A monitor that is running, or set to be kept running, is not a refusal: the walk offers to stop it, and starts a hidden one again
 * when the walk has ended. No step runs until it is seen to be stopped, and it is never started during the walk.
 */
async function routerSetup(standing, seenBox) {
  const cfg = loadConfig(); const n = houseNames(cfg.house);
  if (!process.stdin.isTTY) throw new Error('netmon setup router asks before each step, so it needs a terminal window. Nothing was changed.');
  const kept = recordExists(cfg.home); const walk = { bind: given('bind'), port: given('port') };
  const pause = openRest(cfg.home); const paused = pause.get(); // the setup screens may have stopped the monitor, and be waiting to start it again
  const started = startedWith(cfg.home) || (paused.again && paused.started) || walk; // read now, for a stop takes the record away: a hidden monitor is started again the way it was, not the way this walk was
  const startIt = ['netmon start --background', ...carryArgs(started)].join(' '); // a bad address or port ends it here, before anything is stopped
  const host = selfHost(walk.bind || started.bind || cfg.bind); const port = Number(walk.port || started.port || cfg.port);
  const up = await canConnect(host, port, { ms: 1500 });
  let again = false; let stoppedAt = 0;
  if (kept || up) {
    say(up ? `The monitor is running${kept ? ', and is set to be kept running hidden' : ''}.` : 'The monitor is set to be kept running hidden, and could start during this.');
    say('  This walk changes settings the monitor reads when it starts, so the monitor has to be stopped while the walk runs.');
    // What answers on the page's port may be a monitor that uses another data folder, also when this folder keeps one: nothing there says whose it is.
    if (up) say(`  This walk changes the settings in ${cfg.home}. If the monitor that is running uses another data folder, answer no: it is not this walk's to stop.`);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let yes; try { yes = await yesNo(rl, kept && up ? '  Stop it now, and start it again when the walk ends?' : '  Stop it now?', kept); } finally { rl.close(); }
    if (!yes) { say('  Nothing was changed. To do it yourself: netmon stop, then netmon setup router again.'); return; }
    if (!(await stopForWalk(cfg, host, port, { kept, up }))) return;
    again = kept && up; stoppedAt = Date.now(); if (again) pause.set({ again, stoppedAt, started }); // for the setup screens, and for a stop typed elsewhere
    say(again ? `  Stopped. It is started again, hidden, when the walk ends. If this window is closed before that: ${startIt}`
      : '  Stopped. Start it again yourself when the walk has ended, the way you usually do.');
    say();
  } else if (paused.again) {
    stoppedAt = paused.stopping ? Date.now() : paused.stoppedAt; // that window was cut off while the monitor was stopping: the rest counts from now, as it would in the screens
    pause.set({ again: true, stopping: false, stoppedAt }); again = true; // taken over: a setup window that waits to start it leaves that to this walk
    say(`The monitor was stopped for the router steps on the setup screens. It is started again, hidden, when this walk ends. If this window is closed before that: ${startIt}`); say();
  }
  let lastLive = paused.askedAt; // when the walk itself, or the setup screens before it, last connected to the router
  let signs = false; let asked = false;
  try { await routerSteps(cfg, n, seenBox, () => { lastLive = Date.now(); }); } finally {
    // A monitor with the whole hookup in place signs in to the router when it starts, so that start is asked for, with the name it uses.
    const c = loadConfig(); signs = c.router.web.enabled === true && Boolean(c.router.host && c.router.web.pin) && hasSecret(c.home, 'router-login');
    if (again && signs) {
      asked = true; say(); const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { again = await yesNo(rl, `The monitor signs in to the router when it starts, as "${clean(c.router.web.user)}". Is that the name you sign in to the router's own page with, and shall it start now?`, false); } finally { rl.close(); }
      if (!again) pause.set({ again: false });
      if (!again) say(`  It stays stopped. To try one sign-in by itself first: netmon router-check --sign-in. To start the monitor: ${startIt}`);
    }
    if (again) {
      // A monitor reads at its start and remembers nothing of how long the one before it was waiting after a slow answer. So, as for
      // every start a program makes: not sooner than five minutes after the stop, nor than a minute after this walk's own look at the router.
      const wait = Math.ceil(restartWaitMs({ stoppedAt, lastLive, now: Date.now(), minWaitMs: MIN_WAIT_MS }) / 1000);
      say();
      if (wait > 0) {
        say(`Starting the monitor again in ${wait >= 90 ? `about ${Math.round(wait / 60)} minutes` : `${wait} seconds`}, so the gateway and the router get a rest between its last reading and its next.`);
        say(`  Keep this window open until it says it has started. If it is closed first: ${startIt}`);
        await sleep(wait * 1000);
      }
      await background(loadConfig(), started, () => pause.get().again && pause.mine());
    }
  }
  say(); for (const l of standing({ short: true })) say(l);
  const g = openGuard(cfg.home).state(); // after a refusal the login is checked first, not tried again
  if (signs && !again && !asked && !g.stopped && !g.refused) say("To try the login once: netmon router-check --sign-in. When it counts the router's devices and says the router answered the sign-out, start the monitor: netmon start --background. The devices are then on the page, under Network, Router.");
}

/**
 * Stops the monitor for the router walk, the way netmon stop does: the keeper's licence goes first, then the page is asked to stop.
 * True only when nothing answers on the page's port any more. A kept monitor this cannot see (another port) stops by itself within
 * a minute of losing its licence, so that minute is waited out.
 */
async function stopForWalk(cfg, host, port, { kept, up }) {
  const token = tokenIn(cfg.home); const startAs = ['netmon start --background', ...carryArgs(startedWith(cfg.home) || {})].join(' '); // read before they go. A file left behind by a power cut says nothing about the monitor that answers now
  if (!removeLicence(cfg.home)) { say(`  ${KEEPER_RECORD} could not be removed, so the monitor may be started again during the walk. Nothing else was changed. It is in ${cfg.home}`); return false; }
  if (up) {
    let theirs = false;
    try { const r = await fetch(`http://${inLink(host)}:${port}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(token ? { kept: token } : {}), signal: AbortSignal.timeout(5000) }); theirs = r.status === 409; } catch { /* looked at below: what counts is that nothing answers any more */ }
    if (theirs) { say(`  The monitor that answers on port ${port} is another one, not the hidden one of ${cfg.home}, so it was left running and the walk has not started. Stop it where it was started, then try again.${kept ? `\n  The hidden one is no longer set to be kept running. To start it again: ${startAs}` : ''}`); return false; }
    // It signs out of the router and saves its history before it ends.
    for (let i = 0; i < 30; i++) { if (!(await canConnect(host, port, { ms: 1000 }))) return true; await sleep(1000); }
    say(`  Something still answers on port ${port} after half a minute, so the walk has not started. Try: netmon stop${kept ? `\n  The monitor is no longer set to be kept running, so it may still stop by itself. To start it again: ${startAs}` : ''}`);
    return false;
  }
  if (kept) { say('  The page did not answer, so a kept monitor may be running where this cannot see it. It stops by itself within a minute: waiting for that.'); await sleep(65e3); }
  return true;
}

async function routerSteps(cfg, n, seenBox, wasLive = () => {}) {
  const facts = () => ({ routerLogin: hasSecret(loadConfig().home, 'router-login'), routerStopped: Boolean(openGuard(cfg.home).state().stopped) });
  const todo = routerWalk(cfg, facts());
  say(`Setting up the reading of the ${n.router}'s device list`);
  say('  It changes nothing on the router. It saves settings, a login and a certificate fingerprint on this computer.');
  say(`  ${todo.length === 1 ? 'Everything is in place, so there is one step: a look.' : `${todo.length} steps. Each one asks first, and answering no stops here with nothing more changed.`}`);
  say('  It never signs in to the router. A first sign-in is its own command: netmon router-check --sign-in');
  const AGAIN = 'Run netmon setup router again to carry on.';
  let i = 0;
  for (const step of todo) {
    // Told before anything more is asked for, a long password above all. It looks at this computer's own addresses only and sends nothing.
    const stop = step.id === 'address' ? null : dialFrom(loadConfig()).stop;
    if (stop) {
      say(); say(`  ${stop === NO_ROUTER_SIDE ? `This computer is not on the network of the router's saved address, ${loadConfig().router.host}, so it cannot read the device list yet. If that address is right, connect this computer to the router, by its cable or its Wi-Fi. If it is wrong, correct router.host in config.json, in ${cfg.home}` : stop}`);
      say(`  ${AGAIN}`); break;
    }
    i++; say(); say(`Step ${i} of ${todo.length}: ${step.title}`); say(`  ${step.why}`);
    if (step.live) say(step.id === 'check' ? '  This step opens up to three short connections to the router, one after the other, and sends no login.' : '  This step connects to the router once.');
    let rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!(await yesNo(rl, '  Do this now?', false))) { say(`  Stopped here. ${AGAIN}`); break; }
      if (step.id === 'address') {
        // In a house where this computer sits behind the router, the first box it reaches is the router, and Windows already knows its address.
        const box = seenBox(); const offer = box && (box.kind === 'asus' || layoutOf(cfg).box === 'asus') && isRouterAddress(box.ip) && String(cfg.gateway.host).trim() !== box.ip ? box.ip : null;
        if (!offer) say("  If you do not know it: a phone on the router's Wi-Fi shows it in the Wi-Fi details, as Router or Gateway.");
        const typed = bareAddress(await rl.question(offer ? `  The router's inside address. This computer reaches the internet through ${offer}${box.kind === 'asus' ? ', which looks like an ASUS router' : ''}.\n  Press Enter to use that, or type another [${offer}] `
          : "  The router's inside address (four numbers, such as the one in your browser's bar when you open its page): ")) || offer || '';
        const wrong = routerAddressProblem(typed, cfg, box); if (wrong) { say(`  ${wrong} Nothing was saved.`); say(`  ${AGAIN}`); break; }
        saveConfig(cfg.home, { router: { host: typed } }); say('  Saved.');
      } else if (step.id === 'switch') { saveConfig(cfg.home, { router: { web: { enabled: true } } }); say('  Switched on. To undo: netmon parts off router-list'); }
    } finally { rl.close(); rl = null; }
    if (step.command) {
      // its own process, with this terminal: the hidden prompt and the command's own questions work as they do when typed
      await keyboardFree();
      const r = spawnSync(process.execPath, [SCRIPT, ...step.command.split(' ')], { stdio: 'inherit' }); // the data folder goes with it: --home became NETMON_HOME before anything else ran
      if (step.live) wasLive();
      if (r.status !== 0) { say(`  "netmon ${step.command}" did not finish, so the walk stops here. Nothing after it was done.`); say(`  ${AGAIN}`); break; }
      // a step that ran without doing its job (a fingerprint that did not match) leaves the next one waiting
      if (routerWalk(loadConfig(), facts()).some((x) => x.id === step.id && step.id !== 'check')) { say(`  That step is not done yet, so the walk stops here. ${AGAIN}`); break; }
    }
  }
}

/**
 * netmon setup screens: the first-time questions as screens in the browser, from a small page of its own that only this computer can
 * open. It works while the monitor is stopped, and ends when the person leaves the screens or closes the window. The basic steps ask no
 * box anything. The optional router steps (src/setup-router.js) stop the monitor, connect to the router only on a press that says so,
 * and leave the monitor to be started again at the end.
 */
async function setupScreens(standing, seenBox) {
  carryArgs({ bind: given('bind'), port: given('port') }); // the same check background() makes, before anything is opened
  const port = Number(given('screens-port') ?? SCREENS_PORT); const closing = new AbortController(); // a password box that is still open goes with setup
  // A hidden monitor is looked for, and started again after the router steps, the way it was started: a stop takes that record away, so it is kept in the file of src/setup-rest.js.
  const pause = openRest(dataHome()); const asked = { bind: given('bind'), port: given('port') };
  const how = () => startedWith(dataHome()) || pause.get().started || asked;
  const asStarted = () => { const c = loadConfig(); const k = how(); return { ...c, bind: k.bind || c.bind, port: Number(k.port || c.port) }; };
  let rebound = false; // an answer given here says who can open the page, so the --bind of the monitor that is stopped no longer counts
  /** How the monitor is started again. Never open to the house against the settings, also when they were changed since it was stopped. */
  const back = () => { const s = pause.get().started; return !s ? (rebound ? { ...asked, bind: null } : asked) : s.bind && !onlyHere(s.bind) && onlyHere(loadConfig().bind) ? { ...s, bind: null } : s; };
  const startLine = () => ['netmon start --background', ...carryArgs(back())].join(' ');
  // A monitor that was running when setup opened goes on answering where it did, also after an answer here moved the page or the port in the settings was changed: it is looked for in both places, so it is never taken for a stopped one.
  let at = asStarted(); const opened = at;
  const setup = createSetup({
    load: () => loadConfig(), isNew: () => !existsSync(loadConfig().file), firstBox: seenBox,
    write: (patch) => { saveConfig(dataHome(), patch); const s = patch.bind && pause.get().started; rebound = rebound || Boolean(patch.bind); if (s) pause.set({ started: { ...s, bind: null } }); },
    passcode: { has: () => Boolean(loadPasscode(dataHome())), keep: (p) => savePasscode(dataHome(), p) },
    autostart: { status: () => autostartStatus(), apply: (on, st) => applySwitch(on, st, { bind: rebound ? null : given('bind'), port: given('port'), home: homeToCarry() }) }, // the same rule as back(): the shortcut never keeps a --bind the answers have replaced
    monitor: {
      running: async () => {
        at = asStarted(); if (await canConnect(selfHost(at.bind), at.port, { ms: 1500 })) return true;
        if ((selfHost(opened.bind) === selfHost(at.bind) && opened.port === at.port) || !(await canConnect(selfHost(opened.bind), opened.port, { ms: 1500 }))) return false;
        at = opened; return true;
      },
      start: () => { const planned = pause.get().again; return background(loadConfig(), back(), () => !planned || (pause.get().again && pause.mine())); }, line: startLine,
      kept: () => recordExists(dataHome()),
      stop: async (o) => {
        const c = at; const was = how(); pause.set({ started: { bind: rebound ? null : was.bind, port: was.port } }); // at: where running() has just found it answering, which is not always where the settings now say
        if (!(await stopForWalk(c, selfHost(c.bind), c.port, o))) return 'The monitor could not be stopped, so the router steps have not started. The window setup was started from says how to go on.';
        say(`The monitor was stopped for the router steps. It starts again when they are done${was.bind && back().bind !== was.bind ? ', and your settings then say who can open its page' : ''}. If this window is closed before that: ${startLine()}`);
        return null;
      },
      url: () => `http://${hereAt(at)}:${at.port}`, phones: () => { const c = { ...asStarted(), bind: loadConfig().bind }; return phoneAddresses(c).map((a) => `http://${a}:${c.port}`); },
    },
    routerFacts: () => ({ routerLogin: hasSecret(dataHome(), 'router-login'), routerStopped: Boolean(openGuard(dataHome()).state().stopped) }),
    router: {
      guard: openGuard(dataHome()), rest: pause,
      login: { has: () => hasSecret(dataHome(), 'router-login'), password: () => readSecret(dataHome(), 'router-login'),
        ask: async (user, save) => { const as = newLogin(dataHome()); const n = await askInBox(dataHome(), as, user, { signal: closing.signal }); swapSecret(dataHome(), as, 'router-login', save); return n; } },
    },
    windows: process.platform === 'win32', log: (l) => sayErr(clean(l)),
  });
  let last = null; const page = { state: setup.state, home: homeMark(dataHome()), save: async (body) => { const r = await setup.save(body); if (!r.error) last = r; return r; } };
  let end; const ended = new Promise((resolve) => { end = resolve; });
  const web = createServer({}, { port, setup: page, look: loadConfig().look, words: pageWords, onStop: () => end() });
  let bound; try { bound = await web.listen(); } catch (e) { throw e.code === 'EADDRINUSE' ? new Error(`Something already answers on port ${port}, most likely setup that is still open: http://localhost:${port}`) : e; }
  const url = `http://localhost:${bound}`;
  say(`Setup is open in your browser: ${url}`); say('  Only this computer can open it, and nothing is saved until you press the save button there.'); say('  Leave this window open until you are done. To stop: Close setup in the browser, or Ctrl+C here.');
  process.once('SIGINT', () => end()); // the same way out as Close setup, so a monitor that was stopped here comes back. A second Ctrl+C ends the wait for it.
  if (await setup.open()) say(`  ${pause.get().stoppedAt ? 'The monitor was stopped for the router steps the last time. It starts again by itself when it has had its rest and they are done.' : 'The monitor was still to be started when setup ended the last time. It starts by itself when the router has had its rest.'} If this window is closed before that: ${startLine()}`);
  if (process.platform === 'win32' && !rest.includes('--no-open')) spawn(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${url}'`], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  await ended; closing.abort(); say(); say('Closing setup.');
  // A press that is still under way ends first: the sign-out of a test sign-in, or a monitor that is stopping.
  const slow = setTimeout(() => say('A step is still under way and ends first, which can take a minute. Please do not press Ctrl+C again: that cuts it off.'), 1500);
  const left = await setup.leave(); clearTimeout(slow); process.removeAllListeners('SIGINT'); await web.close(); say('Setup is closed.');
  // This window is free again, so what the last screen named to type is said here once more, with where setup stands.
  if (last) for (const n of last.notes) say(`  ${n}`);
  // Closed before the save button there are no settings, so there is nothing to list: the next setup starts from its first question.
  if (!existsSync(loadConfig().file)) say('Nothing was saved, so setup is still to be done. To open it again: netmon setup screens');
  else {
    say(); for (const l of standing({ short: true })) say(l);
    say('Change any of this later: "Change setup" on the page\'s Look screen, netmon setup screens, or netmon setup to answer in this window.');
  }
  if (left === null) return;
  say(); say(`The monitor starts again in ${left >= 90e3 ? `about ${Math.round(left / 60e3)} minutes` : `${Math.ceil(left / 1000)} seconds`}. Keep this window open until it says it has started.`);
  await sleep(left);
  if (!pause.get().again) say('The monitor was started or stopped from another window meanwhile, so nothing is started here.');
  else if (!setup.mine()) say(`Setup was opened again meanwhile, so that window starts the monitor when it is done. If that window is closed already: ${startLine()}`);
  else try { await setup.start(); } catch (e) { say(`The monitor could not be started, so it is still stopped. To start it: ${startLine()}`); throw e; }
}

// The sample page has a port of its own. On the monitor's port, the file that is double-clicked would find the sample there and never run setup.
const DEMO_PORT = 8790;

const commands = {
  async demo() {
    const { bind, note } = demoListen(flag('bind'));
    if (note) say(note);
    await serve(createDemoApp(), { port: DEMO_PORT, bind });
  },

  async start() {
    const cfg = loadConfig(); cfg.bind = given('bind') || cfg.bind;
    if (rest.includes('--background')) return background(cfg);
    if (!isToken(process.env.NETMON_KEPT) && recordExists(cfg.home)) throw new Error(keeperRefusal('The monitor is set to be kept running hidden and could start during this.'));
    // The page's start-at-sign-in switch. A shortcut made from here starts the monitor the way this one was started.
    const auto = { status: () => autostartStatus(), set: (on) => setAutostart(on, { bind: given('bind'), port: given('port'), home: homeToCarry() }) };
    // The page's "Change setup" button. Setup opened from there looks for this monitor where it was started.
    const setupOpen = setupOpener({ script: SCRIPT, cwd: APP, home: homeMark(dataHome()), args: carryArgs({ bind: given('bind'), port: given('port') }) });
    await serve(createApp({ config: cfg, autostart: auto }), cfg, auto, pageSwitches({ config: cfg, load: () => loadConfig({ home: cfg.home }), save: (patch) => saveConfig(cfg.home, patch) }), setupOpen);
  },

  /** Used by start --background. Starts the monitor, and starts it again after an unexpected stop. A stop that was asked for ends the keeper. */
  async keep() {
    const cfg = loadConfig(); cfg.bind = given('bind') || cfg.bind;
    const port = Number(flag('port', cfg.port));
    const carry = carryArgs({ bind: given('bind'), port: given('port') }); // the same check background() made
    await runKeep({ home: cfg.home, host: selfHost(cfg.bind), port, script: SCRIPT, args: ['start', ...carry], cwd: APP, words: pageWords });
  },

  /** Asks the running monitor to save its history and stop. */
  async stop() {
    // A slip in a hand-edited settings file never keeps a monitor from being stopped.
    let cfg; try { cfg = loadConfig(); } catch (e) { sayErr(e.message); cfg = { ...DEFAULTS, home: dataHome() }; }
    const port = Number(flag('port', cfg.port));
    const kept = recordExists(cfg.home); const cleared = removeLicence(cfg.home); // always, whether or not anything answers: a keeper that is waiting to start the monitor again ends at its next look, and a kept monitor at its next look (within a minute)
    const planned = byHand(cfg.home); // a setup window that was going to start it again leaves it stopped now
    const stuck = (what) => { say(`${what} It is in ${cfg.home}`); process.exitCode = 1; };
    let r;
    try { r = await fetch(`http://${inLink(selfHost(given('bind') || cfg.bind))}:${port}/api/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5000) }); }
    catch {
      if (!cleared) { stuck(`The page did not answer and ${KEEPER_RECORD} could not be removed, so a monitor may still be running or be started again.`); return; }
      say(kept ? 'The page did not answer. The monitor was set to be kept running and that has been called off; a monitor that is still running stops by itself within a minute.' : `The monitor is not running.${planned ? ' Setup was going to start it again, and that has been called off.' : ''}`);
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
    try { r = await fetch(`http://${inLink(selfHost(given('bind') || cfg.bind))}:${port}/api/router/pause`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ minutes }), signal: AbortSignal.timeout(15000) }); }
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
   * and whether to start it now. Each has a flag for use without typing. It ends with the short list of where going live stands.
   * setup --status prints the whole list and nothing else: it asks nothing and changes nothing.
   */
  async setup() {
    // The answers are saved together, once the questions about the house are done: setup that is broken off leaves nothing behind, so the double-click file runs it again.
    let answers = {}; const save = (p) => { answers = merge(answers, p); }; const soFar = () => loadConfig({ overrides: answers });
    const cfg = loadConfig(); const st = autostartStatus();
    // The first box on this computer's way out, as Windows already holds it (nothing is sent): looked up once, and only when it is needed (again: once more, where none was found).
    let box; const seenBox = (again) => { if (box === undefined || (again && !box)) { const f = firstBox(); box = f ? { ip: f.ip, kind: guessBox(f) } : null; } return box; };
    const standing = (o) => { const c = loadConfig(); return renderSteps(setupSteps(c, { passcode: Boolean(loadPasscode(c.home)), autostart: autostartStatus(), routerLogin: hasSecret(c.home, 'router-login'), routerStopped: Boolean(openGuard(c.home).state().stopped), pushKey: hasSecret(c.home, PUSH_KEY_NAME), claudeKey: hasSecret(c.home, 'claude-admin'), firstBox: seenBox() }), o); };
    if (flag('status')) { for (const l of standing()) say(l); return; }
    if (rest[0] === 'router') { await routerSetup(standing, seenBox); return; }
    if (rest[0] === 'screens') { await setupScreens(standing, seenBox); return; }
    const ask = () => createInterface({ input: process.stdin, output: process.stdout });
    let rl = process.stdin.isTTY ? ask() : null;
    const pick = async (name, yes, no, question, def) => { const v = given(name); if (v === yes) return true; if (v === no) return false; return rl ? yesNo(rl, question, def) : def; };
    const wasUp = await canConnect(selfHost(cfg.bind), Number(flag('port', cfg.port)), { ms: 1500 });
    say('Home network monitor setup'); say(`  App folder:           ${APP}`); say(`  Settings and history: ${cfg.home}`);
    if (process.platform !== 'win32') say(`  ${NOT_WINDOWS}`);
    say();
    if (rl) { say('Not sure of an answer? Press Enter. It takes the one in brackets, and you can change it later.'); say(); }
    try {
      // How the internet reaches this computer. It decides which names are asked for and which steps the list below shows.
      const lay = layoutOf(cfg); let boxes = { one: 1, two: 2 }[given('boxes')] ?? null; let box = ['att', 'asus', 'other'].includes(given('box')) ? given('box') : null;
      if (given('boxes') && boxes === null) throw new Error('Say one or two: netmon setup --boxes one');
      if (given('box') && box === null) throw new Error('Say att, asus or other: netmon setup --boxes one --box other');
      if (boxes === null && box) boxes = 1;
      // What will work here, said up front from what Windows already knows about the first box on the way out.
      const first = seenBox(); const guess = first ? first.kind : null;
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
          save({ layout: next, gateway: { enabled: gatewayOn } });
          // said only where nothing more is asked about the gateway below
          const asksNext = rl && gatewayOn && next.boxes === 2 && first && guess !== 'att' && soFar().gateway.host === 'auto';
          if (!asksNext) say(gatewayOn ? '  The gateway reader is on.' : '  The gateway reader is switched off: this house has no gateway of a kind the monitor reads.');
        }
      }
      const here = layoutOf(soFar());
      // Two boxes, and the first one this computer reaches does not look like an AT&T gateway: left to find the gateway by itself, the
      // reader would ask that box. Nothing is sent to find this out, so the person is asked where the gateway is, or the reader goes off.
      const gwNow = soFar().gateway;
      if (rl && here.boxes === 2 && first && guess !== 'att' && gwNow.enabled !== false && gwNow.host === 'auto') {
        say(`The first box this computer reaches (at ${first.ip}) ${guess === 'asus' ? 'looks like an ASUS router' : 'does not look like an AT&T gateway'}, so the monitor cannot find the gateway by itself.`);
        if (!(await yesNo(rl, 'Is the box from your internet company an AT&T fiber gateway? It is the only make of gateway the monitor can read so far.', false))) {
          save({ gateway: { enabled: false } }); say('  The gateway reader is switched off: the monitor has no reader for that box yet.'); say(`  ${ASK_AGAIN}`);
        } else {
          const at = bareAddress(await rl.question("The gateway's own address. An AT&T gateway uses 192.168.1.254 unless someone changed it. Press Enter for that, or type another [192.168.1.254] ")) || USUAL_GATEWAY;
          const wrong = gatewayAddressProblem(at, cfg, first);
          if (wrong) { save({ gateway: { enabled: false } }); say(`  ${wrong} The gateway reader is switched off for now.`); say(`  ${ASK_AGAIN}`); }
          else { save({ gateway: { host: at } }); say(`  The gateway reader will ask ${at}, once a minute at most. The gateway line on the page says whether it answers.`); }
        }
      }
      say(`  House: ${here.boxes === 2 ? 'two boxes, a gateway and a router' : here.box === 'att' ? 'one box, an AT&T fiber gateway' : here.box === 'asus' ? 'one box, an ASUS router' : 'one box, of a make the monitor cannot read yet'}.`);
      // What this house calls things. Enter keeps the name shown. The page and its sentences use these names.
      const was = houseNames(cfg.house); const now = { ...was };
      const has = { pc: true, gateway: here.boxes === 2 || here.box === 'att', router: here.box !== 'att' }; // a box this house does not have is not asked about
      const NAME_ASKS = [['pc', 'pc-name', 'What do you call this computer?'], ['gateway', 'gateway-name', 'What do you call the box the internet comes in through (the gateway)?'], ['router', 'router-name', 'What do you call your router?']];
      for (const [k, flagName, question] of NAME_ASKS) { // a yes or no is not a name: it keeps the one shown, like Enter
        const typed = given(flagName) ?? (rl && has[k] ? await rl.question(`${question} [${nameLabel(was, k)}] `) : '');
        if (!/^\s*(y|yes|n|no)?\s*$/i.test(typed)) now[k] = houseNames({ [k]: typed })[k];
      }
      if (NAME_ASKS.some(([k]) => now[k] !== was[k])) save({ house: now });
      say(`  Names: ${['pc', 'gateway', 'router'].filter((k) => has[k]).map((k) => nameLabel(now, k)).join(', ')}.`);
      const wasHouse = !onlyHere(cfg.bind);
      let house = await pick('page', 'house', 'this', 'Let phones and tablets in the house open the page? They sign in with a passcode you choose.', wasHouse);
      // The page is never opened to the house without a passcode. Only the owner can choose one, by typing it here.
      if (house && !loadPasscode(cfg.home)) {
        if (rl) { rl.close(); try { await choosePasscode(cfg.home); say('  Passcode saved.'); } catch (e) { say(`  ${e.message}`); house = false; } finally { rl = ask(); } } // the question reader is put away first, so nothing echoes the typing
        else house = false;
        if (!house) say('  No passcode is set, so the page stays on this computer. Run "netmon passcode" first, then setup again.');
      }
      if (house !== wasHouse) save({ bind: house ? '0.0.0.0' : '127.0.0.1' });
      say(house ? '  Page: open to devices in the house, with the passcode.' : '  Page: this computer only.');
      if (house && process.platform === 'win32') for (const l of PHONE_STEPS) say(`  ${l}`);
      const changed = Object.keys(answers).length > 0; if (changed || !existsSync(cfg.file)) saveConfig(cfg.home, answers);
      if (st.supported) {
        const on = await pick('autostart', 'on', 'off', 'Start the monitor when you sign in to this computer?', st.on);
        let failed = null; try { applySwitch(on, st, { bind: given('bind'), port: given('port'), home: homeToCarry() }); } catch (e) { failed = e; }
        say(`  ${autostartLine(autostartStatus())}`);
        if (failed) say(`  ${switchFailed(on, failed)}`);
      } else say(`  ${autostartLine(st)}`);
      if (await pick('start', 'yes', 'no', 'Start the monitor now?', Boolean(rl))) { say(); await background(loadConfig()); } // it says itself when one is already running
      else if (!wasUp) say('  To start it later: netmon start --background');
      else if (changed) say(`  ${KEEPS_OLD}`);
    } finally { if (rl) rl.close(); }
    say(); for (const l of standing({ short: true })) say(l);
    say('Change any of this later: run netmon setup again.');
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
    if (partIsOn(cfg, part) === on) { say(`${part.title}: already ${word}.${on && part.note ? ` ${part.note}` : ''}`); return; }
    if (on && part.on) { say(`${part.title}: not switched on. ${part.on}`); return; }
    saveConfig(cfg.home, partPatch(part, on));
    say(`${part.title}: ${word}.${on && part.note ? ` ${part.note}` : ''}`);
    say('  It takes effect when the monitor is next started (netmon stop, then netmon start).');
  },

  /** Looks, changes nothing: what this computer can reach and what is set up. */
  /** What will work in this house, from what this computer already holds. Nothing is sent and nothing is changed. */
  async supported() {
    if (process.platform !== 'win32') { say(NOT_WINDOWS); return; }
    const first = firstBox();
    if (first) sayFirstBox(first, guessBox(first));
    else { say('Windows shows no box that this computer reaches the internet through. Is its cable or Wi-Fi connected?'); say("  What can work here: this computer's own numbers."); }
    say();
    say('Nothing was sent to any box and nothing was changed. To set it up in your browser: netmon setup screens, or double-click "Home network monitor.cmd". To answer in this window instead: netmon setup');
  },
  async check() {
    const cfg = loadConfig();
    say(`Settings and history folder: ${cfg.home}`);
    say(`Node ${process.version} on ${process.platform}${process.platform === 'win32' ? '' : ' (the PC reader only runs on Windows)'}`);
    say(`This computer's house addresses: ${ownAddresses().join(', ') || 'none found'}`);
    const port = Number(flag('port', cfg.port));
    say(await canConnect(selfHost(cfg.bind), port, { ms: 1500 }) ? `Something answers on port ${port}, most likely the monitor: http://${hereAt(cfg)}:${port}`
      : `The monitor is not running (nothing answers on port ${port}). To start it: netmon start --background`);
    if (linkProblem(cfg)) say(`  ${linkProblem(cfg)}`);
    say(`  Its error log, if it has written one: ${join(cfg.home, 'netmon.err.log')}`);
    const asked = cfg.gateway.enabled !== false; const gw = asked ? gatewayHost(cfg) : null;
    // One request at most, and none at all when the address set as the gateway is the router's.
    const gwProblem = gw ? gatewayProblem({ ...cfg, gateway: { ...cfg.gateway, host: gw } }) : null;
    if (!asked) say('Gateway status page: not asked, because the reading of the gateway is switched off.');
    else if (!gw) say("Gateway status page: could not work out the gateway's address from this computer.");
    else if (gwProblem) say(`Gateway status page: not read. ${gwProblem}`);
    else try {
      const g = await fetchGateway({ host: gw });
      say(`Gateway status page: readable. Ports seen: ${g.ports.map((p) => `${p.name} (${p.up ? 'connected' : 'nothing plugged in'}${p.linkBps ? `, ${p.linkBps / 1e6} Mbps` : ''})`).join('; ') || 'none'}. Wi-Fi devices on the gateway: ${g.wifiClients.length}.`);
    } catch (e) { say(`Gateway status page: could not be read at ${gw} (${clean(String(e.message).split('\n')[0])}).`); }
    // The router: levels 0 and 1 of the router check, which opens a connection to each port at most and sends nothing.
    // It has no sign-in and no certificate handshake here; netmon router-check goes further.
    if (!cfg.router.host && !cfg.router.sendsFrom && !cfg.router.web.enabled) say('Router: not set up, so nothing is asked of it. If it is an ASUS router: netmon setup router');
    else {
      const router = await routerCheck({ config: cfg, hasLogin: hasSecret(cfg.home, 'router-login'), guard: openGuard(cfg.home), upTo: 1 });
      say('Router:');
      for (const l of router.lines.filter((x) => x.level <= 1)) say(renderLine(l));
    }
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
    if (!r.events.length) say('No router events were found in that file. Give the .txt or .log file you saved from the router.');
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
    const hasLogin = hasSecret(cfg.home, 'router-login'); const user = clean(cfg.router.web.user);
    // The admin name is said back before anything signs in with it: a router whose admin name is not the usual one refuses the usual one,
    // and it locks its sign-in page after wrong tries. It is said on the screen only, and is not written to the report file.
    if (hasLogin) say(`The saved router login is for the admin name "${user}". To change it: netmon router-login`);
    if (signIn && hasLogin && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      let yes; try { yes = await yesNo(rl, `This signs in to the router once, as "${user}". Is that the name you sign in to the router's own page with?`, false); } finally { rl.close(); }
      if (!yes) { say('Nothing was sent to the router. Save the right name and its password with: netmon router-login'); return; }
    }
    const r = await routerCheck({ config: cfg, hasLogin, getPassword: () => readSecret(cfg.home, 'router-login'), guard: openGuard(cfg.home), signIn, monitorRunning });
    say(r.text);
    mkdirSync(cfg.home, { recursive: true });
    writeFileSync(file, `${r.text}\n`, { mode: 0o600 }); // the text that was checked, with "netmon" for the command: written as typed it could hold this computer's folder, and with it an account name
    say(`  File: ${file}`);
  },

  /** The owner types the router's admin password here. It is never shown, logged or sent anywhere but the router. */
  async 'router-login'() {
    const cfg = loadConfig(); let user = cfg.router.web.user;
    // The name the router's own sign-in page asks for. Enter keeps the one shown; a new one is saved only together with the password.
    if (process.platform === 'win32' && process.stdin.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { user = (await rl.question(`The router's admin name: the name you sign in to the router's own page with. Press Enter to keep the one shown [${user}] `)).trim() || user; } finally { rl.close(); }
      if (user.length > 64 || /[\u0000-\u001f\u007f]/.test(user)) throw new Error('That is not a name a router signs in with (64 characters at most, and only ones a key types). Nothing was saved.');
      // A monitor that is running keeps the name it started with and reads the password anew at each sign-in. With a new name saved
      // under it, it would sign in with the old name and the new password, and the router counts that as a wrong try.
      // shortcut: a monitor started in a window on a port other than the saved one is not seen here, a record of its port would be needed for that.
      if (user !== cfg.router.web.user && (recordExists(cfg.home) || (await canConnect(selfHost(given('bind') || cfg.bind), Number(flag('port', cfg.port)), { ms: 1500 })))) {
        throw new Error(`The monitor is running or set to be kept running, and it keeps the admin name it started with ("${clean(cfg.router.web.user)}") until it starts again. Nothing was saved. Stop it first with netmon stop, run netmon router-login again, then start it.`);
      }
      say("Now the router's admin password. It is not shown while you type or paste it.");
      say(`  ${HOW_TO_PASTE}`);
      await keyboardFree();
    }
    if (user === cfg.router.web.user) promptAndStore(cfg.home, 'router-login', user);
    else {
      const as = newLogin(cfg.home); promptAndStore(cfg.home, as, user); // beside the one in use, which stays until the new one is whole
      swapSecret(cfg.home, as, 'router-login', () => saveConfig(cfg.home, { router: { web: { user } } }));
    }
    say(`Saved: the router login for the admin name "${clean(user)}", on this computer for this Windows user only. To remove it: netmon forget-router-login`);
    // Only after the password was stored: the record of wrong sign-ins starts again from nothing.
    const guard = openGuard(cfg.home); const before = guard.state(); guard.clear();
    if (before.refused || before.stopped) say('The monitor may try the router sign-in again.');
  },
  async 'forget-router-login'() { const { home } = loadConfig(); forgetSecret(home, 'router-login'); forgetWaiting(home); say('Removed.'); },

  /** The owner types a Claude admin key here, for the usage card. It is never shown or logged, and goes only to Anthropic. */
  async 'claude-usage-key'() {
    const cfg = loadConfig();
    if (process.platform === 'win32') say(HOW_TO_PASTE);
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
      if (onlyHere(cfg.bind)) say('The page still opens on this computer only. To let phones and tablets in: netmon setup');
    } else throw new Error('Say: netmon passcode, netmon passcode status, or netmon passcode remove');
  },

  /** The router's security certificate. --trust shows it and saves it only after the owner types the match; --reset forgets it, for after a router reset or update. */
  async 'router-pin'() {
    const cfg = loadConfig();
    if (rest.includes('--reset')) { saveConfig(cfg.home, { router: { web: { pin: null } } }); say('Forgotten. The router is not read until you trust its certificate again: netmon router-pin --trust. If the monitor is running, stop it and start it again.'); return; }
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
    if (!isPushKey(readSecret(cfg.home, PUSH_KEY_NAME))) { sayErr('Waiting for the push key to be made on the PC: netmon push-key'); process.exitCode = 1; return; }
    const { text, digest } = pushScriptFor(cfg);
    process.stdout.write(text);
    // To standard error, so it stays out of the script when the output is saved to a file.
    sayErr(`Check: ${digest}\nOn the router, "openssl dgst -sha256" of the pasted file should show the same.\n`
      + 'The script asks for the key when it starts on the router: the one netmon push-key showed you.');
  },

  /** Makes the key the router signs its posts with, if there is none, and shows it this once. It is kept with the saved secrets. */
  async 'push-key'() {
    const cfg = loadConfig();
    // On a second PC that passes router readings on: the key made on the main PC is typed here, hidden, and never shown.
    if (rest.includes('--type')) { if (process.platform === 'win32') say(HOW_TO_PASTE); promptAndStore(cfg.home, PUSH_KEY_NAME, '', { ask: 'push' }); say('Saved on this computer for this Windows user only. To remove it: netmon forget-push-key'); return; }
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

  /**
   * Keeps the ping log: pings the address in pingLog.ping once a second and adds each answer to pingLog.file. The monitor starts it
   * hidden when nothing is being added to that file; typed, it runs in this window. Never two for one data folder: see src/ping-keep.js.
   */
  async 'ping-log'() {
    const cfg = loadConfig(); const pl = cfg.pingLog || {};
    const word = rest.find((a) => !a.startsWith('--'));
    if (word === 'status') { say(await askPingLog({ home: cfg.home }) ? 'The ping log is being kept.' : 'No ping log is being kept by this program.'); return; }
    if (word === 'stop') {
      if (!await askPingLog({ home: cfg.home, word: 'stop' })) { say('No ping log was being kept by this program.'); return; }
      say(`The ping log has stopped.${pl.enabled !== false && pl.file && pingTargetOk(pl.ping) ? ' A running monitor starts it again within a few minutes, for as long as pingLog.ping is set.' : ''}`);
      return;
    }
    if (word) throw new Error('ping-log takes stop, status or nothing.');
    const file = typeof pl.file === 'string' ? pl.file.trim() : '';
    if (!file) throw new Error('No ping log file is set: pingLog.file in config.json.');
    if (!isAbsolute(file)) throw new Error('pingLog.file has to be a full path, such as C:/Users/you/pinglog.txt, for a ping log to be kept.');
    if (process.platform !== 'win32') throw new Error('Keeping a ping log is only offered on Windows.');
    if (!pingTargetOk(pl.ping)) throw new Error('No address to ping is set: pingLog.ping in config.json, an address that answers pings.');
    const kept = await keepPingLog({ file, target: pl.ping, home: cfg.home, log: (t) => logLine(cfg.home, t) });
    if (!kept) { say('A ping log is already being kept, or something else is adding to that file, so nothing was started.'); return; }
    say(`Pinging ${pl.ping} once a second and adding each answer to ${file}. Ctrl+C or netmon ping-log stop ends it.`);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { kept.stop(); });
    await kept.ended;
  },

  async coverage() {
    let area = '';
    for (const r of coverage({ mode: 'live' })) { if (r.area !== area) { area = r.area; say(`\n${area}`); } say(`  [${r.label}] ${r.what}\n      ${r.how}`); }
  },

  /** The few commands a new person needs. help --all prints every command and option. */
  async help() { say(rest.includes('--all') || rest[0] === 'all' ? helpText() : startHelp()); },
};
// A data folder that is not the usual one goes into the command that is shown, or the command would act on the usual folder.
// In this window that is a --home that was typed (a NETMON_HOME set here is still set for the next command); on the page and in
// the keeper's log it is any folder but the usual one, because whoever reads those is in another window. The window the page's
// "Change setup" button opens (NETMON_SAY_HOME, src/setup-open.js) was handed its folder unseen, and some of its lines are for
// another window by their own words, so there every command names the folder too.
const inFolder = (t, home) => (home ? `${t} --home "${home}"` : t);
typed = typedWords(inFolder(typedFrom(SCRIPT, process.cwd(), process.argv[1]), homeFlag ?? (process.env.NETMON_SAY_HOME ? homeToCarry() : null)), Object.keys(commands));
pageWords = typedWords(inFolder(typedFrom(SCRIPT, APP), homeToCarry()), Object.keys(commands));

/** The short help: what a new person needs, and where the rest is. */
function startHelp() {
  return `Home network monitor: one page that shows what your home network is doing.

Type a command like this:  netmon <command>

New here? These three, in this order:
  demo                  see the page with a made-up house; it reads nothing real
  supported             see what will work in your house; it sends nothing and changes nothing
  setup                 set it up for your house: a few questions, then it starts
${process.platform === 'win32' ? `                        (double-clicking "Home network monitor.cmd" here asks them in your browser)\n` : ''}
Day to day:
  start --background    start the monitor hidden; it opens on http://localhost:8787
  stop                  stop it, and keep it stopped
  setup --status        where every step of setup stands
  setup screens         the same questions as setup, as screens to click through in your browser
  parts                 what is switched on, with one switch for each part
  check                 what this computer can reach; it changes nothing
  passcode              choose the passcode phones and tablets sign in with
  setup router          read an ASUS router's device list: a walk through the steps

Every command and option:  netmon help --all`;
}

function helpText() {
  return `netmon <command>

  New here? "netmon demo" shows a made-up house. "netmon setup" sets it up for yours.
  "netmon help" lists only the few commands most people need.

  help [--all]                  the few commands most people need; --all prints this whole list
  setup [--status]              first-time questions: one box or two, names, who can open the page,
                                whether to start at sign-in and now; it ends with where every step
                                stands (--status prints only that list and changes nothing)
  setup screens                 the same questions as screens to click through in the browser,
                                on this computer only. The router steps are there too: they end
                                with one test sign-in that is a press of its own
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
  ping-log [stop|status]        keep a ping log: ping the address in pingLog.ping once a second into
                                pingLog.file. The monitor starts it hidden by itself; never two at
                                once. stop ends it, status says whether one is being kept
  supported                     say what will work in this house, before any setup; it sends nothing
                                and changes nothing
  check                         look at what this computer can reach; changes nothing
  router-check [--sign-in]      look at the router in steps and stop where it should; --sign-in adds
                                one sign-in, two reads and a sign-out
  coverage                      list exactly what can and cannot be tracked
  import-log <file> [--report]  translate a saved router log into plain words
  brief                         print the current plain-words summary
  router-login                  type the router's admin name and password (the password hidden;
                                both kept on this computer). Stop the monitor first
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
                                settings, 8787 if none is saved; demo uses 8790 unless --port is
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
  --screens-port <number>, --no-open (setup screens)
                                Which port the screens use, 8791 if none is given, and do not open
                                the browser by itself.
  --status (setup)
                                Print where every step of going live stands, from what is saved on
                                this computer. It asks nothing of the gateway or the router and
                                changes nothing.
  --base <url> (brief, mcp)
                                Where the running monitor is, if not on the saved port of this
                                computer.

Data folder: ${dataHome()}`;
}

// --help (or -h) anywhere is a question, never an option of a command: "netmon setup --help" prints the help and runs no setup.
const chosen = [cmd, ...rest].some((a) => a === '--help' || a === '-h') ? 'help' : cmd;
if (!Object.hasOwn(commands, chosen)) {
  // A command it does not know is a mistake, not a request for help: say so where errors go, with the short help, and exit with 1.
  sayErr(`There is no command called "${chosen}".\n\n${startHelp()}`);
  process.exitCode = 1;
} else commands[chosen]().catch((e) => { sayErr(plainError(e)); process.exit(1); });

/** The few mistakes a first run makes, in plain words. Anything else keeps its own message. */
function plainError(e) {
  if (e && e.code === 'EADDRINUSE' && cmd === 'demo') return 'That port is already in use on this computer. If the sample page is already running, press Ctrl+C in its window, or pick another port with --port.';
  if (e && e.code === 'EADDRINUSE') return 'That port is already in use on this computer. If the monitor is already running, stop it first (Ctrl+C in its window, or netmon stop), or pick another port with --port.';
  if (e && e.code === 'ERR_SOCKET_BAD_PORT') return '--port needs a number from 1 to 65535.';
  if (e && e.code === 'ENOENT' && e.path) return `There is no file called "${e.path}".`;
  if (e && e.code === 'EISDIR') return 'That is a folder. Give the file inside it.';
  if (e && e.message === 'fetch failed') return 'The monitor is not running, or not on the port in the settings. Start it with: netmon start --background';
  return e.message;
}
