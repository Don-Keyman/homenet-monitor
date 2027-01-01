// The "Change setup" button on the monitor's page: it opens the setup screens (netmon setup screens) on this computer.
// The monitor runs hidden, and setup says things in its window and takes Ctrl+C there, so it gets a window a person can see:
// Windows PowerShell starts a command window, which is how a hidden program gets a visible one. That window stays open, in the
// program's folder, when setup has ended, so what setup named to type can be typed there.
import { execFile } from 'node:child_process';
import { systemExe } from './win-paths.js';
import { canConnect } from './net-probe.js';
import { SCREENS_PORT } from './setup-page.js';

// The folders travel as environment variables, so no name of a folder becomes part of a command.
// A monitor the keeper started has Ctrl+C switched off, and Windows hands that on to every program started from it, the new window
// included (seen on a real computer: Ctrl+C in the window did nothing). So PowerShell first switches it back on for itself, and the
// window takes that from it. Should that part fail, the window still opens.
const CTRL_C = '[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);';
const OPEN = 'try { $c = Add-Type -Namespace NetmonWin -Name Con -PassThru -MemberDefinition $env:NETMON_CTRL_C; [void]$c::SetConsoleCtrlHandler([IntPtr]::Zero, $false) } catch { }; '
  + 'Start-Process -FilePath $env:NETMON_CMD -WorkingDirectory $env:NETMON_DIR -ArgumentList $env:NETMON_ARGS';
const WINDOW = ['/d /k title Home network monitor setup & "%NETMON_NODE%" "%NETMON_SCRIPT%" setup screens', '& echo. & echo Setup has ended. You can close this window.'];
const AGAIN_MS = 15e3; // setup takes a few seconds to answer on its port: a second press in that time opens no second window
const PLAIN = new RegExp('^[\\w:.-]+$');

/**
 * What the window is started with: everything the monitor was started with (its data folder among it) and where the program is.
 * The keeper's token stays behind: a window that held it would count as a monitor the keeper started, and so would every command typed there.
 * NETMON_SAY_HOME: a line that window prints may be typed in another window, so its commands name the data folder (bin/netmon.js).
 * @param {object} from  the monitor's own environment  @param {{cwd: string, node: string, script: string, args: string[]}} o
 */
export function windowVars(from, { cwd, node, script, args }) {
  const own = Object.fromEntries(Object.entries(from).filter(([k]) => k.toUpperCase() !== 'NETMON_KEPT'));
  return { ...own, NETMON_SAY_HOME: '1', NETMON_CTRL_C: CTRL_C, NETMON_CMD: systemExe('cmd.exe'), NETMON_DIR: cwd, NETMON_NODE: node, NETMON_SCRIPT: script, NETMON_ARGS: [WINDOW[0], ...args, WINDOW[1]].join(' ') };
}

function openWindow(o) {
  return new Promise((resolve, reject) => {
    execFile(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', OPEN], { env: windowVars(process.env, o), windowsHide: true, timeout: 20000 }, (e) => (e ? reject(e) : resolve()));
  });
}

/**
 * What the page's button calls, or null where it is not offered: setup as screens opens its window on Windows only.
 * It answers with where the screens are, and already: they were open before this press, so nothing was started.
 * @param {object} o
 * @param {string} o.script  the whole path of bin/netmon.js  @param {string} o.cwd  the program's folder
 * @param {string[]} [o.args]  the --bind and --port this monitor was started with (carryArgs), so setup looks for it where it answers
 * @param {number} [o.port]  @param {string} [o.node]  @param {() => number} [o.now]
 * @param {(o: object) => Promise<void>} [o.run]  @param {(port: number) => Promise<boolean>} [o.answers]  for tests: no program is started, no port is tried
 * @returns {(() => Promise<{url: string, already: boolean}>)|null}
 */
export function setupOpener({ script, cwd, args = [], port = SCREENS_PORT, node = process.execPath, platform = process.platform, run = openWindow, answers = (p) => canConnect('127.0.0.1', p, { ms: 1500 }), now = Date.now }) {
  if (platform !== 'win32') return null;
  if (!args.every((a) => PLAIN.test(a))) throw new Error('Only plain words can be passed on to setup.');
  const url = `http://localhost:${port}`; let last = -Infinity; let busy = null;
  const press = async () => {
    if (await answers(port)) return { url, already: true };
    if (now() - last < AGAIN_MS) return { url, already: false }; // still on its way
    last = now();
    try { await run({ cwd, node, script, args }); } catch { last = -Infinity; throw new Error('The setup window could not be opened. To open setup yourself, type on this computer: netmon setup screens'); }
    return { url, already: false };
  };
  // Two presses at once are one press: the second gets the answer of the first.
  return () => { busy = busy || press().finally(() => { busy = null; }); return busy; };
}
