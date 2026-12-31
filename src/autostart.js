// Start-at-sign-in switch. On means one shortcut in this Windows user's Startup folder; off means that shortcut is gone.
// No service, no scheduled task, no registry change and no administrator rights. Nothing here runs unless someone flips the switch.
import { existsSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homeProblem } from './home-flag.js';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { systemExe } from './win-paths.js';

export const SHORTCUT = 'Home network monitor.lnk';
const APP_DIR = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '');

/** This user's Startup folder, or null where Windows has not said where it is. */
export function startupDir(env = process.env) {
  return env.APPDATA ? join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup') : null;
}

/** What the shortcut runs after "node bin/netmon.js". Only a plain address and port can get in. */
export function startArgs({ bind = null, port = null, home = null } = {}) {
  const a = ['start', '--background'];
  if (bind != null) {
    if (!/^[0-9a-fA-F:.]{2,45}$/.test(String(bind))) throw new Error('That is not an address this computer can listen on.');
    a.push('--bind', String(bind));
  }
  if (port != null) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('That is not a port number.');
    a.push('--port', String(n));
  }
  if (home != null) {
    // The shortcut's arguments are one string that Windows splits, so the folder goes in double quotes. A backslash just before the closing quote
    // would swallow it: the trailing ones are taken off, and a drive root such as C:\ keeps its backslash doubled, the way Windows reads it.
    // Windows swaps %NAME% for a value when it runs a shortcut, so a folder with a percent sign could become another folder at sign-in.
    if (String(home).includes('%')) throw new Error('The start-at-sign-in shortcut cannot carry a data folder with a percent sign in its name. Use a folder without one.');
    const bad = homeProblem(String(home), 'The data folder name');
    if (bad) throw new Error(bad);
    const cut = String(home).replace(/[\\/]+$/, '');
    a.push('--home', `"${/^[A-Za-z]:$/.test(cut) ? `${cut}\\\\` : cut}"`);
  }
  return a;
}

/** What the shortcut runs, word for word: the node program, the script and the arguments. */
export function shortcutCommand({ bind = null, port = null, home = null, node = process.execPath, appDir = APP_DIR } = {}) {
  const script = join(appDir, 'bin', 'netmon.js');
  if (/"/.test(script)) throw new Error('The app folder has a quote mark in its name, so a shortcut to it cannot be written.');
  return { node, script, args: [`"${script}"`, ...startArgs({ bind, port, home })].join(' ') };
}

export function autostartStatus({ dir = startupDir(), platform = process.platform } = {}) {
  if (platform !== 'win32' || !dir) return { supported: false, on: false };
  return { supported: true, on: existsSync(join(dir, SHORTCUT)) };
}

// The values travel as environment variables, so nothing typed anywhere becomes part of the command itself.
const MAKE = [
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:NETMON_LNK)",
  '$s.TargetPath = $env:NETMON_NODE',
  '$s.Arguments = $env:NETMON_ARGS',
  '$s.WorkingDirectory = $env:NETMON_DIR',
  '$s.WindowStyle = 7',
  "$s.Description = 'Starts the home network monitor when you sign in. Delete this shortcut to stop that.'",
  '$s.Save()',
].join('; ');

function makeShortcut({ file, node, args, cwd }) {
  execFileSync(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', MAKE], {
    env: { ...process.env, NETMON_LNK: file, NETMON_NODE: node, NETMON_ARGS: args, NETMON_DIR: cwd }, windowsHide: true, timeout: 20000, stdio: 'ignore',
  });
}

/**
 * Turns the switch on or off and says how it now stands.
 * dir, platform and run exist so this can be checked on any computer and on a folder that is not the real Startup folder.
 */
export function setAutostart(on, { dir = startupDir(), bind = null, port = null, home = null, platform = process.platform, run = makeShortcut, node = process.execPath, appDir = APP_DIR } = {}) {
  if (platform !== 'win32' || !dir) throw new Error('Starting at sign-in is only offered on Windows.');
  const file = join(dir, SHORTCUT);
  if (!on) { rmSync(file, { force: true }); return autostartStatus({ dir, platform }); }
  const { args } = shortcutCommand({ bind, port, home, node, appDir });
  mkdirSync(dir, { recursive: true });
  run({ file, node, args, cwd: appDir });
  return autostartStatus({ dir, platform });
}

/** The line `netmon autostart on` prints: what the shortcut runs, word for word. */
export const shortcutLine = (c) => `The shortcut runs: "${c.node}" ${c.args}`;

/** What setup says when that answer could not be applied. The program that writes the shortcut says only that its command failed; a folder that cannot go in one says why. */
export const switchFailed = (on, e) => `The start-at-sign-in shortcut could not be ${on ? 'made' : 'removed'}${/^Command failed|ETIMEDOUT/.test(e.message) ? '' : `: ${e.message}`}. The rest of setup is saved. To try it again: netmon autostart ${on ? 'on' : 'off'}`;

/** Applies the answer to "start at sign-in". When it is on the shortcut is written again, so it always carries the folder in force. */
export function applySwitch(on, status, opts = {}) {
  if (on) setAutostart(true, opts);
  else if (status.on) setAutostart(false, opts);
}
