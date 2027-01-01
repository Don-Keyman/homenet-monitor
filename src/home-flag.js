// The global --home <folder> option: it names the data folder and wins over NETMON_HOME.
// It is applied once, at the very top of bin/netmon.js, by setting NETMON_HOME, so everything the command starts inherits it.
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { dataHome } from './config.js';

export const MAX_HOME = 240;

/**
 * Why this folder text cannot be used, in one plain sentence, or null when it can.
 * `subject` is how the sentence names the folder; the shortcut uses its own words.
 */
export function homeProblem(v, subject = 'The --home folder name') {
  if (typeof v !== 'string' || v.trim() === '') return subject === 'The --home folder name' ? '--home needs a folder, for example: --home C:\\Users\\me\\netmon-data' : 'The data folder needs a name.';
  if (v.length > MAX_HOME) return `${subject} is longer than ${MAX_HOME} characters.`;
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) return `${subject} has a line break or another control character in it.`;
  if (v.includes('"')) return `${subject} has a quote mark in it.`;
  return null;
}

/** An absolute folder with no trailing slash or backslash. A drive root such as C:\ keeps its backslash. */
export function cleanHome(v) {
  const full = resolve(v);
  const cut = full.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(cut)) return `${cut}\\`;
  return cut === '' ? full : cut;
}

/** Takes --home and its value out of the arguments. Returns the rest and the cleaned folder (null when it was not given). Throws a plain sentence when it cannot be used. */
export function takeHome(args) {
  const rest = []; let home = null; let seen = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--home=')) throw new Error('Write --home <folder> with a space, not --home=<folder>.');
    if (args[i] !== '--home') { rest.push(args[i]); continue; }
    const v = args[i + 1]; i++;
    if (v === undefined || v.startsWith('--')) throw new Error(homeProblem(''));
    const p = homeProblem(v); if (p) throw new Error(p);
    if (seen) throw new Error('--home was given more than once. Give it only once.');
    home = cleanHome(v);
    const long = homeProblem(home); if (long) throw new Error(long); // once more, now that it is absolute
    seen = true;
  }
  return { rest, home };
}

/**
 * The data folder to carry in the start-at-sign-in shortcut: the one in force, unless it is the default one (then nothing is carried and
 * the shortcut stays as it always was). Windows folder names are compared without regard to case or to which slash is used.
 */
export function homeToCarry({ env = process.env, platform = process.platform } = {}) {
  const now = dataHome(env);
  return homeKey(now, platform) === homeKey(dataHome({ ...env, NETMON_HOME: '' }), platform) ? null : cleanHome(now);
}

/** One spelling for a data folder, to tell two of them apart: the whole path, and on Windows without regard to case or to which slash is used. */
export function homeKey(p, platform = process.platform) { const r = cleanHome(p); return platform === 'win32' ? r.toLowerCase().replaceAll('/', '\\') : r; }

/**
 * A mark for a data folder that says nothing of its name. Setup gives it on its port (/api/setup-home), so a monitor can tell setup for
 * its own data folder from setup for another copy of the monitor on this computer (src/setup-open.js). Two spellings of one folder that
 * differ by more than case and slashes (a short name, a link) count as two folders.
 */
export const homeMark = (home, platform = process.platform) => createHash('sha256').update(homeKey(home, platform)).digest('hex').slice(0, 16);
