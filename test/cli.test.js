// The command line run as its own process. Only "help" and made-up command names are run: nothing here starts a
// server or reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
/** Runs netmon in its own temporary data folder, removed when the test ends. */
const run = (t, ...args) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
  });
};

test('a command netmon does not know is a mistake: named on standard error, help there too, exit 1', (t) => {
  for (const name of ['made-up-command', 'toString']) {
    const r = run(t, name);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, new RegExp(`^netmon does not know the command "${name}"\\.\\n`));
    assert.match(r.stderr, /router-login/);
    assert.equal(r.stdout, '');
  }
});

test('help, --help and no command print the help to standard output and exit 0', (t) => {
  for (const args of [['help'], ['--help'], []]) {
    const r = run(t, ...args);
    assert.equal(r.status, 0, args.join(' '));
    assert.match(r.stdout, /^netmon <command>/);
    assert.match(r.stdout, /router-login/);
    assert.equal(r.stderr, '');
  }
});

test('the help names every flag a command accepts', (t) => {
  const r = run(t, 'help');
  const line = (name) => r.stdout.split('\n').find((l) => l.trimStart().startsWith(`${name} `));
  const options = r.stdout.slice(r.stdout.indexOf('\nOptions\n'));
  assert.match(line('import-log'), /\[--report\]/);
  assert.match(options, /--report \(import-log\)[\s\S]*log-unmatched\.txt/);
  assert.match(line('start'), /--background/);
  assert.match(line('router-check'), /--sign-in/);
  assert.match(options, /--home <folder> \(every command\)/);
  assert.match(options, /--bind <address> \(start, keep, stop, autostart, router-check, router-capture, router-release\)/);
  assert.doesNotMatch(options, /--bind <address> \([^)]*demo/);
  assert.match(options, /--port <number> \(demo, start, keep, stop, autostart, router-check, router-capture, router-release\)/);
  assert.match(options, /--page house\|this, --autostart on\|off, --start yes\|no \(setup\)/);
  assert.match(options, /--base <url> \(brief, mcp\)/);
});

test('the help says a background monitor comes back by itself, how often, and that stop is for good', (t) => {
  const r = run(t, 'help');
  assert.match(r.stdout.split('\n').find((l) => l.trimStart().startsWith('keep ')), /used by start --background; not for typing/);
  const options = r.stdout.slice(r.stdout.indexOf('\nOptions\n')).replace(/\s+/g, ' ');
  assert.match(options, /starts it again after 5 minutes, then 5, 10, 15 and 15 minutes, at most 5 times, and then gives up and writes a line to netmon\.err\.log/);
  assert.match(options, /netmon stop stops it for good, the keeper too/);
});

// Reads the text of bin/netmon.js; it starts nothing. The lines background() prints. What it does is checked below with made-up parts.
test('background() prints the keeper line and the comes-back line, and starts the keeper, not the monitor', () => {
  const src = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n');
  const m = /^async function background\(cfg\) \{\n[\s\S]*?^\}\n/m.exec(src); assert.ok(m, 'found background()');
  assert.match(m[0], /say\(\`Started in the background \(keeper process \${child\.pid}\)\.\`\);/);
  assert.ok(m[0].includes("say('  It starts again by itself if it stops unexpectedly. `netmon stop` stops it for good.');"));
  for (const l of ['Page:', 'Error log:', 'To stop it:  netmon stop']) assert.ok(m[0].includes(l), l);
  assert.match(m[0], /script: SCRIPT, args: \['keep', \.\.\.keep\]/);
  assert.ok(m[0].indexOf('carryArgs(') < m[0].indexOf('openSync('), 'the address and port are checked before a log file is opened');
  assert.ok(m[0].indexOf('carryArgs(') < m[0].indexOf('launchKeeper('), 'and before anything is started');
});

/** Runs netmon in a given data folder. A port is passed so that nothing on this computer is asked at its usual one. */
const runIn = (home, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
const homeFor = (t) => { const d = mkdtempSync(join(tmpdir(), 'netmon-cli-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('start --background and keep refuse a bad address or port before anything is opened or started', async (t) => {
  for (const args of [['start', '--background', '--bind', 'a b'], ['start', '--background', '--port', 'abc'], ['keep', '--bind', 'a;b'], ['keep', '--port', '99999']]) {
    const home = homeFor(t);
    const r = runIn(home, ...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /not an address|not a port number/);
    assert.equal(r.stdout, '');
    assert.equal(existsSync(join(home, 'netmon.err.log')), false, 'no log file opened');
    assert.equal(existsSync(join(home, 'keeper.json')), false, 'no keeper record');
  }
});

test('no line of the help is longer than 100 characters', (t) => {
  const r = run(t, 'help');
  for (const l of r.stdout.split('\n')) if (!l.startsWith('Data folder:')) assert.ok(l.length <= 100, `${l.length}: ${l}`);
});

test('the help says truly who can open the page', (t) => {
  const r = run(t, 'help');
  const options = r.stdout.slice(r.stdout.indexOf('\nOptions\n')).replace(/\s+/g, ' ');
  assert.match(options, /Without it, start uses what setup saved: this computer only until you choose house there/);
  assert.match(options, /0\.0\.0\.0 lets other devices in the house sign in with the passcode/);
  assert.match(options, /with no passcode set they are refused/);
  assert.match(options, /demo always stays on this computer and does not use --bind/);
  assert.match(options, /router-check \(with --sign-in\)/);
  assert.match(options, /use the port saved in the settings, 8787 if none is saved; demo uses 8787 unless --port is given, whatever port is saved/);
  assert.match(options, /Nothing is saved if every line was understood \(an older log-unmatched\.txt is left as it was\)/);
  assert.match(options, /at most 200 lines, each cut to 300 characters\. They are shown with real addresses and names, so do not paste the screen anywhere/);
  assert.doesNotMatch(options, /Without it the page opens on this computer only/);
});

// Reads the text of bin/netmon.js; it starts nothing. Pins: demo() gets its address from demoListen and nothing else,
// the only line in demo() that names bind is the one that asks demoListen and the one that hands the answer to serve(),
// demo() does not read the saved settings, and serve() is called from start() and demo() only.
test('the demo command takes its address from demoListen alone, and only start and demo call serve()', () => {
  const src = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n'); // Windows checks files out with CRLF
  const span = (name) => { const m = new RegExp(`^  async ${name}\\(\\) \\{\\n[\\s\\S]*?^  \\},?\\n`, 'm').exec(src); assert.ok(m, `found ${name}() in bin/netmon.js`); return [m.index, m.index + m[0].length, m[0]]; };
  const [dFrom, dTo, demo] = span('demo'); const [sFrom, sTo] = span('start');
  const bindLines = demo.split('\n').filter((l) => /bind/.test(l)).map((l) => l.trim());
  assert.deepEqual(bindLines, ["const { bind, note } = demoListen(flag('bind'));", 'await serve(createDemoApp(), { port: 8787, bind });']);
  assert.doesNotMatch(demo, /loadConfig|cfg\b/, 'demo() does not read the saved settings');
  const calls = [...src.matchAll(/\bserve\(/g)].map((m) => m.index);
  const owner = (at) => (/async function $/.test(src.slice(Math.max(0, at - 16), at)) ? 'definition' : at > dFrom && at < dTo ? 'demo' : at > sFrom && at < sTo ? 'start' : 'elsewhere');
  assert.deepEqual(calls.map(owner), ['definition', 'demo', 'start']);
});

test('a first-run mistake is said in plain words: a file that is not there', (t) => {
  const r = run(t, 'import-log', 'no-such-file.txt');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^There is no file called "[^"]*no-such-file\.txt"\.\n$/); // Windows gives the whole path
});

test('supported says what will work, ends with what it did not do, and exits 0', (t) => {
  const r = run(t, 'supported');
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, process.platform === 'win32' ? /What can work here: .*\n\nNothing was sent to any box and nothing was changed\./s : /not running Windows.*netmon demo\n$/);
});
