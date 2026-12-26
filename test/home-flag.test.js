// --home <folder>: the data folder named on the command line, and carried by the start-at-sign-in shortcut.
// Everything runs on temporary folders and made-up names. The one monitor started here has every reader off, and ends before its test does.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startArgs, setAutostart, shortcutCommand, shortcutLine, applySwitch, SHORTCUT } from '../src/autostart.js';
import { takeHome, cleanHome, homeToCarry } from '../src/home-flag.js';
import { dataHome } from '../src/config.js';
import { recordExists } from '../src/keeper-files.js';

const NETMON = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
const folder = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-home-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (fn, ms = 20000) => { for (let i = 0; i < ms / 50 && !(await fn()); i++) await sleep(50); return fn(); };
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const netmon = (env, ...args) => spawnSync(process.execPath, [NETMON, ...args], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });

/** Splits a command line the way Windows programs do: spaces separate, double quotes group, backslashes before a quote are halved. */
function winSplit(line) {
  const out = []; let cur = null; let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      let n = 0; while (line[i] === '\\') { n++; i++; }
      if (line[i] === '"') { cur = (cur ?? '') + '\\'.repeat(n >> 1); if (n & 1) { cur += '"'; } else { quoted = !quoted; cur ??= ''; } } else { cur = (cur ?? '') + '\\'.repeat(n); i--; }
    } else if (c === '"') { quoted = !quoted; cur ??= ''; }
    else if (c === ' ' && !quoted) { if (cur !== null) out.push(cur); cur = null; }
    else cur = (cur ?? '') + c;
  }
  if (cur !== null) out.push(cur);
  return out;
}

test('startArgs: no home gives today\'s arguments; a folder is quoted after start --background; trailing backslashes go; a quote mark is refused', () => {
  assert.deepEqual(startArgs(), ['start', '--background']);
  assert.deepEqual(startArgs({ home: null }), ['start', '--background']);
  assert.deepEqual(startArgs({ home: 'C:\\netmon-data' }), ['start', '--background', '--home', '"C:\\netmon-data"']);
  assert.deepEqual(startArgs({ home: 'C:\\made up\\data folder' }), ['start', '--background', '--home', '"C:\\made up\\data folder"']);
  assert.deepEqual(startArgs({ home: 'C:\\made up\\data\\' }), ['start', '--background', '--home', '"C:\\made up\\data"']);
  assert.deepEqual(startArgs({ home: 'C:\\made up\\data\\\\' }), ['start', '--background', '--home', '"C:\\made up\\data"']);
  assert.deepEqual(startArgs({ bind: '127.0.0.1', port: 8787, home: 'D:\\x' }), ['start', '--background', '--bind', '127.0.0.1', '--port', '8787', '--home', '"D:\\x"']);
  assert.throws(() => startArgs({ home: 'C:\\data %SOMETHING% x' }), /shortcut cannot carry a data folder with a percent sign in its name\. Use a folder without one\./);
  assert.throws(() => startArgs({ home: 'C:\\100%' }), /percent sign/);
  const refuses = (home, sentence) => assert.throws(() => startArgs({ home }), (e) => e.message === sentence, JSON.stringify(home));
  refuses('C:\\a"b', 'The data folder name has a quote mark in it.');
  refuses('C:\\a\nb', 'The data folder name has a line break or another control character in it.');
  refuses('C:\\a\u0001b', 'The data folder name has a line break or another control character in it.');
  refuses('C:\\' + 'x'.repeat(250), 'The data folder name is longer than 240 characters.');
  refuses('', 'The data folder needs a name.');
});

test('setAutostart with a home hands --home "<folder>" to the shortcut maker; without one it does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-startup-'));
  try {
    const calls = []; const run = (o) => { calls.push(o); writeFileSync(o.file, 'shortcut'); };
    const o = { dir, platform: 'win32', run, node: 'C:\\node\\node.exe', appDir: 'C:\\app' };
    setAutostart(true, { ...o, home: 'C:\\made up\\data\\' });
    const script = join('C:\\app', 'bin', 'netmon.js');
    assert.equal(calls[0].args, `"${script}" start --background --home "C:\\made up\\data"`);
    setAutostart(true, o);
    assert.equal(calls[1].args, `"${script}" start --background`);
    assert.doesNotMatch(calls[1].args, /--home/);
    assert.throws(() => setAutostart(true, { ...o, home: 'C:\\a"b' }), (e) => e.message === 'The data folder name has a quote mark in it.');
    assert.throws(() => setAutostart(true, { ...o, home: 'C:\\a%b%' }), /percent sign/);
    assert.equal(calls.length, 2);
    assert.deepEqual(shortcutCommand({ ...o, home: 'C:\\d' }), { node: o.node, script, args: `"${script}" start --background --home "C:\\d"` });
    assert.ok(existsSync(join(dir, SHORTCUT)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Windows splits the shortcut\'s arguments so --home comes out as one whole value', () => {
  for (const home of ['C:\\made up\\data folder', 'C:\\made up\\data folder\\', 'D:\\']) {
    const line = startArgs({ bind: '127.0.0.1', home }).join(' ');
    const parts = winSplit(line);
    const want = /^[A-Za-z]:\\?$/.test(home) ? home : home.replace(/\\+$/, '');
    assert.deepEqual(parts, ['start', '--background', '--bind', '127.0.0.1', '--home', want], line);
  }
});

test('NETMON_HOME named without its full path is read from where the command was typed, and handed on as a full path', (t) => {
  const d = realpathSync(folder(t)); // a temporary folder can be reached through a link, and the command reports where it really is
  const r = spawnSync(process.execPath, [NETMON, 'help', '--all'], { cwd: d, env: { ...process.env, NETMON_HOME: 'made-up-data' }, encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0); assert.ok(r.stdout.trimEnd().endsWith(`Data folder: ${cleanHome(join(d, 'made-up-data'))}`), r.stdout.slice(-200));
});

test('takeHome and cleanHome: absolute, no trailing slash, the rest of the arguments left alone', () => {
  const r = takeHome(['start', '--home', 'some/where//', '--port', '9']);
  assert.deepEqual(r.rest, ['start', '--port', '9']);
  assert.ok(r.home.endsWith('where') && !/[\\/]$/.test(r.home));
  assert.equal(takeHome(['help']).home, null);
  assert.equal(cleanHome('a%b'), cleanHome('a%b')); // --home itself still takes a percent sign
  assert.ok(takeHome(['--home', 'a%b', 'help']).home.endsWith('a%b'));
  assert.throws(() => takeHome(['--home', 'one', '--home', 'two']), /only once/);
  assert.throws(() => takeHome(['help', '--home=one']), (e) => e.message === 'Write --home <folder> with a space, not --home=<folder>.');
  assert.throws(() => takeHome(['--home=']), /with a space/);
  // The length is checked again once the folder is absolute, so a short relative name from a deep folder is not let through.
  assert.throws(() => takeHome(['--home', 'x'.repeat(239)]), (e) => e.message === 'The --home folder name is longer than 240 characters.');
  assert.throws(() => takeHome(['--home', 'one', 'help', '--home', 'one']), /only once/);
  if (process.platform === 'win32') assert.equal(cleanHome('C:\\'), 'C:\\');
});

test('--home wins over NETMON_HOME, and a command that reads settings shows the --home folder was used', (t) => {
  const mine = folder(t); const other = folder(t);
  writeFileSync(join(mine, 'config.json'), JSON.stringify({ port: 8123 }));
  writeFileSync(join(other, 'config.json'), JSON.stringify({ port: 8456 }));
  const r = netmon({ NETMON_HOME: other }, 'check', '--home', mine);
  assert.match(r.stdout, new RegExp('Settings and history folder: ' + mine.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')));
  assert.doesNotMatch(r.stdout, new RegExp(other.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')));
  const h = netmon({ NETMON_HOME: other }, '--home', mine + '/', 'help', '--all');
  assert.equal(h.status, 0);
  assert.ok(h.stdout.includes('Data folder: ' + mine), h.stdout.slice(-200));
  const b = netmon({ NETMON_HOME: other, }, 'brief', '--home', mine, '--base', 'http://127.0.0.1:1');
  assert.notEqual(b.status, 0); // nothing answers there; it must not have touched the other folder
  assert.deepEqual(readdirSync(other), ['config.json']);
});

test('--home refusals: one plain sentence, exit 1, and no folder is made', (t) => {
  const parent = folder(t); const target = join(parent, 'never-made');
  const cases = [
    [['help', '--home', ''], /needs a folder/],
    [['help', '--home', '   '], /needs a folder/],
    [['help', '--home'], /needs a folder/],
    [['help', '--home', '--port', '1'], /needs a folder/],
    [['help', '--home', target + '"x'], /quote mark/],
    [['help', '--home', target + '\nx'], /line break or another control/],
    [['help', '--home', target + '\u0007'], /line break or another control/],
    [['help', '--home', join(target, 'y'.repeat(241))], /longer than 240/],
    [['start', '--background', '--home', target + '"x'], /quote mark/],
    [['help', '--home=' + target], /^Write --home <folder> with a space, not --home=<folder>\.\s*$/],
    [['help', '--home', 'x'.repeat(239)], /longer than 240/],
    [['help', '--home', target, '--home', target + '2'], /only once/],
    [['help', '--home', target, '--home', target], /only once/],
  ];
  for (const [args, want] of cases) {
    const r = netmon({}, ...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, want);
    assert.equal(r.stderr.trim().split('\n').length, 1, 'one sentence');
    assert.equal(r.stdout, '');
  }
  assert.deepEqual(readdirSync(parent), []);
  const edge = netmon({}, 'help', '--home', join(target, 'z'.repeat(240 - target.length - 1)));
  assert.equal(edge.status, 0); // exactly 240 is allowed
  assert.deepEqual(readdirSync(parent), []);
});

test('homeToCarry: the default folder carries nothing; another folder is carried, cleaned', (t) => {
  const base = folder(t);
  const unset = { LOCALAPPDATA: base, NETMON_HOME: '' };
  const def = dataHome(unset);
  for (const platform of ['win32', 'linux']) {
    assert.equal(homeToCarry({ env: unset, platform }), null, 'NETMON_HOME empty');
    assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: def }, platform }), null, 'the default named outright');
    assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: def + '/' }, platform }), null, 'trailing slash');
  }
  assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: def.toUpperCase() }, platform: 'win32' }), null, 'other case on Windows');
  assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: def.replaceAll('/', '//') }, platform: 'win32' }), null, 'doubled slashes');
  if (process.platform === 'win32') assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: def.replaceAll('/', '\\') + '\\' }, platform: 'win32' }), null, 'other slashes on Windows');
  assert.notEqual(homeToCarry({ env: { ...unset, NETMON_HOME: def.toUpperCase() }, platform: 'linux' }), null, 'case matters elsewhere');
  const elsewhere = join(base, 'other data') + '/';
  assert.equal(homeToCarry({ env: { ...unset, NETMON_HOME: elsewhere }, platform: 'win32' }), cleanHome(elsewhere));
  assert.ok(!/[\\/]$/.test(homeToCarry({ env: { ...unset, NETMON_HOME: elsewhere }, platform: 'win32' })));
});

test('the line autostart on prints says what the shortcut runs, word for word; applySwitch rewrites the shortcut whenever the answer is on', (t) => {
  const c = shortcutCommand({ node: 'C:\\node\\node.exe', appDir: 'C:\\app', home: 'C:\\d e\\' });
  assert.equal(shortcutLine(c), `The shortcut runs: "C:\\node\\node.exe" ${c.args}`);
  assert.match(shortcutLine(c), /--home "C:\\d e"$/);
  const dir = folder(t); const calls = [];
  const o = { dir, platform: 'win32', node: 'C:\\node\\node.exe', appDir: 'C:\\app', run: (x) => { calls.push(x.args); writeFileSync(x.file, 'shortcut'); } };
  applySwitch(true, { on: true }, { ...o, home: 'C:\\new' }); // already on: still written again, so it carries the folder in force
  assert.equal(calls.length, 1); assert.match(calls[0], /--home "C:\\new"$/);
  applySwitch(false, { on: false }, o); assert.equal(calls.length, 1);
  assert.ok(existsSync(join(dir, SHORTCUT)));
  applySwitch(false, { on: true }, o);
  assert.ok(!existsSync(join(dir, SHORTCUT)));
});

test('autostart with no word only says how the switch stands, in a temporary APPDATA', (t) => {
  const mine = folder(t); const appdata = folder(t);
  const r = netmon({ APPDATA: appdata }, 'autostart', '--home', mine);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /The shortcut runs/);
  assert.deepEqual(readdirSync(appdata), []);
});

test('start --background --home: the keeper\'s record and logs land in the --home folder and the monitor it starts sees the same folder', async (t) => {
  const mine = folder(t); const other = folder(t); const port = await freePort();
  writeFileSync(join(mine, 'config.json'), JSON.stringify({ pc: { enabled: false }, gateway: { enabled: false }, names: { reverseLookup: false } }));
  const env = { NETMON_HOME: other };
  const r = netmon(env, 'start', '--background', '--home', mine, '--port', String(port));
  assert.equal(r.status, 0, r.stderr);
  const pid = Number(/keeper process (\d+)/.exec(r.stdout)?.[1]);
  assert.ok(pid > 0);
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(async () => {
    if (alive()) { netmon({}, 'stop', '--home', mine, '--port', String(port)); await until(() => !alive()); }
    if (alive()) process.kill(pid);
    await until(() => !alive());
  });
  const page = async () => { try { return (await fetch('http://127.0.0.1:' + port + '/api/autostart', { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
  assert.ok(await until(page), 'the monitor started');
  assert.ok(recordExists(mine), 'the keeper\'s record is in the --home folder');
  assert.equal(recordExists(other), false);
  assert.ok(existsSync(join(mine, 'netmon.out.log')) && existsSync(join(mine, 'netmon.err.log')));
  assert.deepEqual(readdirSync(other), [], 'nothing in the other folder');
  // The monitor holds on only while the record in its own folder is its keeper's: it is still up, so it read the same folder.
  await sleep(500);
  assert.ok(await page(), 'the monitor stays up');
  const stopped = netmon({}, 'stop', '--home', mine, '--port', String(port));
  assert.match(stopped.stdout, /Stopped/);
  assert.ok(await until(() => !alive()), 'the keeper ended');
  assert.equal(recordExists(mine), false);
  assert.equal(await page(), false);
});
