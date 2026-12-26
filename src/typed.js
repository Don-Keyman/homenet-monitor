// What a person types to run a command of this program. Its own messages are written as "netmon stop". A copy that was
// downloaded and unzipped has no "netmon" to type, so what is printed or shown says it the way that copy is run:
// "node bin\netmon.js stop".
import { basename, isAbsolute, relative } from 'node:path';

/**
 * How this copy is run from where the person is.
 * @param {string} script  the whole path of bin/netmon.js
 * @param {string} from    the folder the person is in
 * @param {string} [ranAs] what was started (process.argv[1]): by another name than netmon.js, the program is installed as a command of its own
 * @returns {string} "node bin\netmon.js" in the program's own folder, "node" and the whole path from anywhere else, or "netmon"
 */
export function typedFrom(script, from, ranAs = script) {
  if (basename(String(ranAs)) !== basename(script)) return 'netmon';
  const rel = relative(from, script);
  const path = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : script;
  // shortcut: quoted whenever it holds more than plain path characters, which covers spaces, apostrophes, brackets and ampersands; a folder with a dollar sign or a backtick in its name would still need the shell's own escaping.
  return `node ${/[^\w.:\\/-]/.test(path) ? `"${path}"` : path}`;
}

/**
 * A function that puts what is typed in place of "netmon" wherever a text names one of the program's commands.
 * Anything else that holds the word (a file name such as netmon.err.log, a sentence about netmon) is left as it is.
 * @param {string} typed     from typedFrom
 * @param {string[]} names   the commands the program knows
 * @returns {(text: string) => string}
 */
export function typedWords(typed, names) {
  if (typed === 'netmon' || !names.length) return (text) => text;
  const known = names.map((n) => n.replace(/[^a-z-]/g, '')).filter(Boolean).join('|');
  const re = new RegExp(`(?<![\\w./\\\\-])netmon (?=(?:${known})(?![\\w-])|<command>)`, 'g');
  return (text) => (typeof text === 'string' && text.includes('netmon ') ? text.replace(re, () => `${typed} `) : text);
}
