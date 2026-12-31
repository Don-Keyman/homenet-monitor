// What a new install first meets: the look the page opens in, commands written the way they are typed, the welcome card,
// the headline of a house where only this computer is read, and the hidden prompt's check on a paste that went wrong.
// Made-up data only. Nothing here starts a program or touches a network beyond this computer's own loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, LOOKS } from '../src/config.js';
import { typedFrom, typedWords } from '../src/typed.js';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';
import { createDemo } from '../src/sources/demo.js';
import { promptAndStore, HOW_TO_PASTE } from '../src/secrets.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';
import { howToFind } from '../src/router-trust.js';
import { loadPage } from './helpers/page.js';
import { restartWaitMs } from '../src/setup-steps.js';
import { MIN_WAIT_MS } from '../src/keeper.js';
import { runKeep } from '../src/keep-run.js';
import { readFileSync } from 'node:fs';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const NOON = new Date(2026, 11, 14, 12, 0, 0).getTime();
const tmp = () => mkdtempSync(join(tmpdir(), 'netmon-first-'));

test('the first look: Plain for a new install, the look it had for an install from before, and the setting when there is one', () => {
  const home = tmp();
  try {
    assert.equal(loadConfig({ home }).look, 'plain'); // no settings file: a new install
    assert.equal(loadConfig({ home }).pc.expectedLinkMbps, 0); // and any cable speed is fine there: a 1 gig port is not a fault
    saveConfig(home, { port: 8790 }); // whichever command saves first, the file it makes is a new install's
    assert.equal(loadConfig({ home }).look, 'plain'); assert.equal(loadConfig({ home }).port, 8790); assert.equal(loadConfig({ home }).pc.expectedLinkMbps, 0);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ title: 'Home network' }));
    assert.equal(loadConfig({ home }).look, 'house'); // a settings file from before the setting: nothing changes for it
    assert.equal(loadConfig({ home }).pc.expectedLinkMbps, 2500);
    saveConfig(home, { port: 8791 }); assert.equal(loadConfig({ home }).look, 'house'); // and a later save does not turn it into a new one
    for (const look of LOOKS) { writeFileSync(join(home, 'config.json'), JSON.stringify({ look })); assert.equal(loadConfig({ home }).look, look); }
    writeFileSync(join(home, 'config.json'), JSON.stringify({ look: 'neon"><script>' }));
    assert.equal(loadConfig({ home }).look, 'house'); // anything else is not a look
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the page is served with the first look, and a browser that picked its own keeps its own', async () => {
  const served = async (opts) => {
    const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', ...opts }); const port = await web.listen();
    try { return await (await fetch(`http://127.0.0.1:${port}/`)).text(); } finally { await web.close(); }
  };
  assert.match(await served({ look: 'dusk' }), /<html lang="en" data-look="dusk"/);
  for (const look of [null, 'neon', '"><script>']) assert.match(await served({ look }), /<html lang="en" data-style="plain">/); // nothing but a known look is written in

  assert.equal((await loadPage(PAGE, { hash: '#now' })).root.getAttribute('data-style'), 'plain'); // nothing served, nothing saved
  assert.equal((await loadPage(PAGE, { hash: '#now', look: 'house' })).root.getAttribute('data-style'), 'house');
  assert.equal((await loadPage(PAGE, { hash: '#now', look: 'dusk' })).root.getAttribute('data-style'), 'dusk');
  assert.equal((await loadPage(PAGE, { hash: '#now', look: 'house', prefs: { style: 'plain' } })).root.getAttribute('data-style'), 'plain');
  assert.equal((await loadPage(PAGE, { hash: '#now', look: 'nothing' })).root.getAttribute('data-style'), 'plain');
});

test('a command is written the way this copy is typed', () => {
  const script = resolve('/apps/monitor/bin/netmon.js');
  assert.equal(typedFrom(script, resolve('/apps/monitor')), `node ${join('bin', 'netmon.js')}`);
  assert.equal(typedFrom(script, resolve('/somewhere/else')), `node ${script}`);
  assert.equal(typedFrom(resolve('/my apps/bin/netmon.js'), resolve('/x')), `node "${resolve('/my apps/bin/netmon.js')}"`);
  assert.equal(typedFrom(script, resolve('/apps/monitor'), resolve('/usr/bin/netmon')), 'netmon'); // installed as a command of its own
  const odd = resolve("/apps/O'Brien (home)/bin/netmon.js"); assert.equal(typedFrom(odd, resolve('/elsewhere')), `node "${odd}"`); // an apostrophe or a bracket is quoted too
  const words = typedWords('node bin\\netmon.js', ['stop', 'setup', 'router-check', 'parts']);
  assert.equal(words('Run netmon stop first.'), 'Run node bin\\netmon.js stop first.');
  assert.equal(words('netmon setup router, then netmon router-check --sign-in'), 'node bin\\netmon.js setup router, then node bin\\netmon.js router-check --sign-in');
  assert.equal(words('Usage: netmon <command>'), 'Usage: node bin\\netmon.js <command>');
  // a file name, a sentence about the program, a command it does not know, and a word that only starts like one stay as they are
  for (const same of ['See netmon.err.log', 'netmon is running', 'netmon dance', 'netmon stopped', 'bin/netmon stop', 'x-netmon stop']) assert.equal(words(same), same);
  assert.equal(typedWords('netmon', ['stop'])('Run netmon stop'), 'Run netmon stop');
  assert.equal(words(7), 7);
});

test('the page is told its commands in the short form, in every text it is sent', async () => {
  const app = createDemoApp();
  const web = createServer(app, { port: 0, bind: '127.0.0.1', words: typedWords('node bin\\netmon.js', ['parts', 'stop']),
    parts: { list: () => [{ id: 'gateway', name: 'netmon stop', who: 'netmon stop', title: 'Reading the gateway', on: false, running: false, canOn: false, how: 'To switch it on: netmon parts on gateway' }], set: () => ({ error: 'Use netmon parts on gateway' }) } });
  const port = await web.listen();
  try {
    const got = await (await fetch(`http://127.0.0.1:${port}/api/parts`)).json();
    assert.equal(got.parts[0].how, 'To switch it on: node bin\\netmon.js parts on gateway');
    assert.equal(got.parts[0].id, 'gateway');
    assert.equal(got.parts[0].name, 'netmon stop'); assert.equal(got.parts[0].who, 'netmon stop'); // a name goes out as it is saved, even one that reads like a command
    // an answer to a change, and a plain text answer
    const no = await fetch(`http://127.0.0.1:${port}/api/parts`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: JSON.stringify({ id: 'gateway', on: true }) });
    assert.equal(no.status, 400); assert.equal((await no.json()).error, 'Use node bin\\netmon.js parts on gateway');
    const brief = await (await fetch(`http://127.0.0.1:${port}/api/brief`)).text();
    assert.ok(brief.length > 20); assert.doesNotMatch(brief, /netmon (parts|stop)/);
  } finally { await web.close(); }
});

test('a data folder that is not the usual one goes into the command that is shown', () => {
  const words = typedWords('node bin\\netmon.js --home "C:\\Users\\me\\netmon data"', ['stop', 'parts']);
  assert.equal(words('To stop it: netmon stop'), 'To stop it: node bin\\netmon.js --home "C:\\Users\\me\\netmon data" stop');
  assert.equal(typedWords('netmon --home "/data/x"', ['stop'])('Run netmon stop'), 'Run netmon --home "/data/x" stop'); // also for one installed as a command
});

test('the router walk starts the monitor again no sooner than a program may, and a minute after its own look at the router', () => {
  const T = 1e9; const min = (n) => n * 60e3;
  assert.equal(MIN_WAIT_MS, min(5));
  assert.equal(restartWaitMs({ stoppedAt: T, now: T + min(1), minWaitMs: MIN_WAIT_MS }), min(4)); // a quick walk still waits out the five minutes
  assert.equal(restartWaitMs({ stoppedAt: T, now: T + min(9), minWaitMs: MIN_WAIT_MS }), 0); // a long one does not wait
  assert.equal(restartWaitMs({ stoppedAt: T, lastLive: T + min(9) - 20e3, now: T + min(9), minWaitMs: MIN_WAIT_MS }), 40e3); // its own look at the router was 20 seconds ago
  assert.equal(restartWaitMs({ stoppedAt: T, lastLive: T + min(2), now: T + min(3), minWaitMs: MIN_WAIT_MS }), min(2)); // the later of the two decides
});

test("the keeper's log names a command the way this copy is run", async () => {
  const home = tmp();
  try {
    // something already answers on the page port every time, so the keeper starts nothing, counts its tries and gives up
    const end = await runKeep({ home, host: '127.0.0.1', port: 1, script: 'none.js', portBusy: async () => true, scaleWait: () => 0, pollMs: 1, exit: () => {},
      words: typedWords('node bin\\netmon.js', ['start']) });
    assert.equal(end, 'gave-up');
    const log = readFileSync(join(home, 'netmon.err.log'), 'utf8');
    assert.match(log, /Run node bin\\netmon\.js start --background to try again\./); assert.doesNotMatch(log, /Run netmon start/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the welcome card offers what can be switched, and says Off for a part that is switched on at the computer', async () => {
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const parts = [
    { id: 'ask', title: 'The Ask tab', on: true, running: true, canOn: true }, { id: 'savedLog', title: 'Translating a saved router log', on: true, running: true, canOn: true },
    { id: 'gateway', title: 'Reading the gateway', on: false, running: false, canOn: false, how: 'To switch it on: node bin\\netmon.js parts on gateway' },
    { id: 'pc', title: 'Reading this computer', on: true, running: true, canOn: true }, { id: 'claudeUsage', title: 'Claude usage card', on: true, running: true, canOn: true },
    { id: 'router', title: 'Reading the router', on: false, running: false, canOn: false, how: 'To switch it on: node bin\\netmon.js setup router' },
  ];
  const page = await loadPage(PAGE, { hash: '#now', answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap, 'api/parts': { offered: true, here: true, parts } } });
  const card = (h) => h.slice(h.indexOf('Welcome. Choose what this monitor does'), h.indexOf('data-pref="partsSeen"'));
  const first = card(page.html());
  assert.match(first, /These parts are running\. Switch off any you do not want/);
  for (const id of ['ask', 'savedLog', 'pc']) assert.ok(first.includes(`data-partsw="${id}"`), id); // the first three that can be switched
  assert.doesNotMatch(first, /Reading the gateway|Reading the router/);
  assert.match(first, /1 more part is running, and 2 are off\. The ones that are off are switched on at the computer, not from this page\./);
  assert.match(first, /Show all 6/);
  await page.click({ tbl: 'allparts' });
  const all = card(page.html());
  assert.match(all, /<span class="lab">Reading the gateway<small>To switch it on: node bin\\netmon\.js parts on gateway<\/small><\/span><span class="tag">Off<\/span>/);
  assert.equal(all.includes('data-partsw="gateway"'), false); assert.equal(all.includes('data-partsw="router"'), false); // no switch that cannot be pressed
  assert.ok(all.includes('data-partsw="claudeUsage"'));
  assert.doesNotMatch(all, /more part/);
});

test('with only this computer read, the headline speaks for this computer and not for the house', () => {
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.alerts = [];
  const pc = snap.devices.find((d) => d.id === 'd-pc'); assert.ok(pc, 'the sample house has this computer in it');
  const only = { ...snap, devices: [{ ...pc, online: true }], sources: [{ id: 'pc', status: 'ok' }, { id: 'gateway', status: 'off' }, { id: 'router', status: 'off' }] };
  assert.equal(makeBrief(only).headline, 'This computer looks normal. Nothing else in the house is being read right now.');
  // a computer whose own reader is not answering is not called normal
  assert.doesNotMatch(makeBrief({ ...only, sources: [{ id: 'pc', status: 'error' }, { id: 'gateway', status: 'off' }] }).headline, /This computer looks normal/);
  // once another reader answers, it is the house again
  const more = { ...only, sources: [{ id: 'pc', status: 'ok' }, { id: 'gateway', status: 'ok' }] };
  assert.match(makeBrief(more).headline, /^Everything looks normal\. 1 device online/);
  assert.match(makeBrief(snap).headline, /^Everything looks normal\. \d+ devices online/);
});

test('the hidden prompt refuses a paste that went wrong, and says how to paste', () => {
  const home = tmp();
  try {
    const run = (status) => () => ({ status });
    assert.throws(() => promptAndStore(home, 'router-login', 'admin', { platform: 'win32', env: {}, run: run(4) }), /cannot be kept, so nothing was saved[\s\S]*right-click/);
    assert.throws(() => promptAndStore(home, 'router-login', 'admin', { platform: 'win32', env: {}, run: run(3) }), /Nothing was typed/);
    let script = '';
    assert.throws(() => promptAndStore(home, 'router-login', 'admin', { platform: 'win32', env: {}, run: (exe, args) => { script = args[args.length - 1]; return { status: 0 }; } }), /could not store/);
    // the check and the count happen before anything is stored, and the count is the only thing said about what came in
    const at = (text) => { const i = script.indexOf(text); assert.ok(i >= 0, text); return i; };
    assert.ok(at('exit 3') < at('exit 4')); assert.ok(at('exit 4') < at('Received')); assert.ok(at('Received') < at('Set-Content'));
    assert.doesNotMatch(script, /Write-Host[^;]*\$p\b/);
    assert.ok(script.includes('-cmatch "[^\\x20-\\x7e]"')); // plain characters only: any other comes back from Windows as a different one
    assert.match(HOW_TO_PASTE, /right-click/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the certificate step says where the fingerprint is: in the browser, at this address, on the Certificate line', () => {
  const words = howToFind('192.168.50.1', 8443);
  assert.ok(words.includes('https://192.168.50.1:8443'));
  assert.match(words, /Your web browser shows it\.\s+No page of the router does/);
  assert.match(words, /Click "Not secure"/); assert.match(words, /Chrome: click "Certificate is not valid"/); assert.match(words, /Edge: click "Your connection to this site isn't secure"/);
  assert.match(words, /"SHA-256 Fingerprints" copy the line named "Certificate",\s+not the one named "Public Key"/);
  assert.match(words, /whole fingerprint/); assert.match(words, /To paste, right-click/);
  assert.match(words, /no need to go past the warning or to sign in/);
  for (const line of words.split('\n')) assert.ok(line.length <= 120, line);
});
