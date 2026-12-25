// The program's own files as one pack, so the main PC can hand its copy to a second PC that has no other way to get it.
// The pack is the files under bin, src and web plus package.json: no settings, no saved secrets, no history.
// Nothing here uses the network. The pack travels sealed with the push key, in the answer to the second PC's own post (app.js).
import { gzipSync, gunzipSync } from 'node:zlib';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';

export const CODE_FILE = 'second-pc-code.gz'; // in the main PC's data folder while a pack waits to be handed over
const DIRS = ['bin', 'src', 'web'];
// Only plain names under the three folders: nothing absolute, no "..", no backslash, no hidden first letter.
const OK_PATH = /^(package\.json|(bin|src|web)(\/[A-Za-z0-9][A-Za-z0-9._-]*)+)$/;
const MAX_BYTES = 32 * 1024 * 1024;

const walk = (root, dir) => readdirSync(join(root, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(root, `${dir}/${e.name}`) : e.isFile() ? [`${dir}/${e.name}`] : []));

/** Packs the program in `root`. Throws when a file's name is not one the other side would take. */
export function packCode(root) {
  const files = {};
  for (const f of ['package.json', ...DIRS.flatMap((d) => walk(root, d))]) {
    if (!OK_PATH.test(f)) throw new Error(`A file's name cannot be packed: ${f}`);
    files[f] = readFileSync(join(root, f)).toString('base64');
  }
  return gzipSync(JSON.stringify({ code: 1, files }));
}

/** The files in a pack, as a Map of path to bytes. Throws when it is not a pack, or holds a path outside the three folders. */
export function readCode(buf) {
  const o = JSON.parse(gunzipSync(buf, { maxOutputLength: MAX_BYTES }).toString('utf8'));
  if (!o || o.code !== 1 || !o.files || typeof o.files !== 'object' || Array.isArray(o.files)) throw new Error('That is not a pack of the program.');
  const out = new Map();
  for (const [f, v] of Object.entries(o.files)) {
    if (!OK_PATH.test(f) || typeof v !== 'string') throw new Error('The pack holds a file that does not belong in it.');
    out.set(f, Buffer.from(v, 'base64'));
  }
  if (!out.has('package.json') || !out.has('bin/netmon.js')) throw new Error('The pack is missing the program itself.');
  return out;
}

const put = (root, files) => { for (const [f, data] of files) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), data); } };
/** The new copy is tried before it replaces anything: its help text must print. Null when it does, a sentence when it does not. */
const tryIt = (dir) => (spawnSync(process.execPath, [join(dir, 'bin', 'netmon.js'), 'help'], { encoding: 'utf8', timeout: 30000, windowsHide: true }).status === 0 ? null : 'the new copy did not run when it was tried');

/**
 * Puts a pack's files in place of the program in `root`. The new copy is first written beside it and tried; only then are
 * the files replaced, and files of the old copy that the new one does not have are removed. The running program keeps
 * running its old code until it is started again.
 */
export function installCode(root, files, { check = tryIt } = {}) {
  const next = join(root, '.code-next');
  rmSync(next, { recursive: true, force: true });
  try {
    put(next, files);
    const problem = check(next);
    if (problem) throw new Error(problem);
  } finally { rmSync(next, { recursive: true, force: true }); }
  put(root, files);
  for (const d of DIRS) { let old = []; try { old = walk(root, d); } catch { old = []; } for (const f of old) if (!files.has(f)) rmSync(join(root, f), { force: true }); }
  return files.size;
}
