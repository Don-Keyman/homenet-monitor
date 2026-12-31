// The page's own switches for the parts of the monitor: offered only where the pageSwitches setting is on, changed only from the
// computer the monitor runs on, and never a way to switch a reader on that is not already running.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DEFAULTS, merge, loadConfig, saveConfig } from '../src/config.js';
import { pageSwitches, PARTS } from '../src/setup-steps.js';
import { createDemoApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { coverage, COVERAGE } from '../src/coverage.js';

const SCRIPT = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
// APPDATA points at the temporary folder too: on Windows `setup` keeps start-at-sign-in as it is by writing the shortcut again, which pointed the real one at this test's folder.
const run = (home, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, NETMON_HOME: home, APPDATA: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
const tmp = (t) => { const home = mkdtempSync(join(tmpdir(), 'netmon-switch-')); t.after(() => rmSync(home, { recursive: true, force: true })); return home; };
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function withServer(opts, fn) {
  const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', ...opts });
  const p = await web.listen();
  try { await fn(`http://127.0.0.1:${p}`); } finally { await web.close(); }
}

test('page switches: off unless the setting is on, so an install that never asked for them has none', () => {
  assert.equal(DEFAULTS.pageSwitches, false);
  assert.equal(pageSwitches({ config: merge(DEFAULTS, {}), load: () => ({}), save: () => { throw new Error('saved'); } }), null);
});

test('page switches: a part that reads nothing changes at once; a reader is saved for the next start and cannot be switched on from the page', (t) => {
  const home = tmp(t); saveConfig(home, { pageSwitches: true });
  const config = loadConfig({ home }); const before = JSON.stringify(DEFAULTS);
  const sw = pageSwitches({ config, load: () => loadConfig({ home }), save: (patch) => saveConfig(home, patch) });
  const row = (id) => sw.list().find((r) => r.id === id);
  assert.deepEqual(sw.list().map((r) => r.id), PARTS.map((p) => p.id).filter((id) => id !== 'page-switches'));

  sw.set('ask', false);
  assert.equal(config.features.ask, false, 'the running monitor follows at once');
  assert.deepEqual({ on: row('ask').on, running: row('ask').running, canOn: row('ask').canOn }, { on: false, running: false, canOn: true });
  sw.set('ask', true); assert.equal(config.features.ask, true);

  sw.set('gateway', false);
  assert.equal(config.gateway.enabled, true, 'the running reader is left alone');
  assert.equal(loadConfig({ home }).gateway.enabled, false);
  assert.deepEqual({ on: row('gateway').on, running: row('gateway').running, canOn: row('gateway').canOn }, { on: false, running: true, canOn: true });
  sw.set('gateway', true); assert.equal(loadConfig({ home }).gateway.enabled, true, 'an off that has not taken effect can be undone');

  // After a start with the reader off, the page cannot switch it back on.
  const stopped = loadConfig({ home, overrides: { gateway: { enabled: false } } });
  const later = pageSwitches({ config: stopped, load: () => stopped, save: () => { throw new Error('saved'); } });
  assert.match(later.set('gateway', true).error, /netmon parts on gateway/);
  assert.match(later.set('router-list', true).error, /netmon setup router/);
  assert.match(later.set('page-switches', false).error, /no part/);
  assert.match(later.set('nothing', false).error, /no part/);
  assert.equal(JSON.stringify(DEFAULTS), before, 'the defaults are not written through');
});

test('page switches: the API is not there without them, and takes a change only from this computer as a plain true or false', async () => {
  await withServer({}, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/parts`)).json(), { offered: false });
    assert.equal((await post(`${base}/api/parts`, { id: 'ask', on: false })).status, 404);
  });
  const sets = []; const rows = [{ id: 'ask', on: true }];
  const parts = { list: () => rows, set: (id, on) => { sets.push([id, on]); return id === 'ask' ? rows : { error: 'There is no part by that name.' }; } };
  await withServer({ parts }, async (base) => {
    assert.deepEqual(await (await fetch(`${base}/api/parts`)).json(), { offered: true, here: true, parts: rows });
    for (const bad of [{ id: 'ask' }, { id: 'ask', on: 'no' }, { id: 'ask', on: 0 }]) assert.equal((await post(`${base}/api/parts`, bad)).status, 400);
    assert.equal((await post(`${base}/api/parts`, { id: 'ask', on: false }, { origin: 'http://elsewhere.example' })).status, 403);
    assert.deepEqual(sets, []);
    assert.deepEqual(await (await post(`${base}/api/parts`, { id: 'ask', on: false })).json(), { offered: true, here: true, parts: rows });
    assert.equal((await post(`${base}/api/parts`, { id: 'x', on: false })).status, 400);
    assert.deepEqual(sets, [['ask', false], ['x', false]]);
  });
  await withServer({ parts, isHere: () => false }, async (base) => { // another device in the house
    assert.equal((await post(`${base}/api/parts`, { id: 'ask', on: false })).status, 401); // not signed in
    assert.deepEqual(sets.length, 2);
  });
});

test('netmon setup: a first setup switches the page switches on; a house that already has settings keeps its page as it is', (t) => {
  const fresh = tmp(t);
  assert.equal(run(fresh, 'setup', '--start', 'no').status, 0);
  assert.equal(JSON.parse(readFileSync(join(fresh, 'config.json'), 'utf8')).pageSwitches, true);
  const old = tmp(t); writeFileSync(join(old, 'config.json'), '{"title":"Home"}');
  assert.equal(run(old, 'setup', '--start', 'no').status, 0);
  assert.equal('pageSwitches' in JSON.parse(readFileSync(join(old, 'config.json'), 'utf8')), false);
  assert.equal(run(fresh, 'setup', '--status').status, 0); assert.ok(existsSync(join(fresh, 'config.json')));
});

test('netmon mcp: the connector refuses to start once it is switched off', (t) => {
  const home = tmp(t);
  assert.equal(run(home, 'parts', 'off', 'connector').status, 0);
  const r = run(home, 'mcp'); assert.equal(r.status, 1); assert.match(r.stderr, /The connector is switched off/);
  assert.equal(run(home, 'parts', 'off', 'ping-log').status, 0);
  assert.equal(loadConfig({ home }).pingLog.enabled, false);
});

test('what it can see: a part that is switched off is left out, and nothing is left out when nothing is switched off', () => {
  const areas = (config) => coverage({ mode: 'live', config }).map((r) => `${r.area}/${r.gate}`);
  assert.equal(areas(merge(DEFAULTS, {})).length, COVERAGE.length);
  assert.equal(coverage({ mode: 'live' }).length, COVERAGE.length);
  const some = areas(merge(DEFAULTS, { gateway: { enabled: false }, features: { connector: false, savedLog: false } }));
  assert.ok(!some.some((a) => a.startsWith('Gateway/')) && !some.includes('AI helper/connect') && !some.includes('Wi-Fi router/file'));
  assert.ok(some.includes('PC/run') && some.includes('AI helper/run') && some.includes('Wi-Fi router/login'), 'a part that only waits for setup stays');
  const none = areas(merge(DEFAULTS, { pc: { enabled: false }, features: { ask: false } }));
  assert.ok(!none.some((a) => a.startsWith('PC/')) && !none.includes('AI helper/key') && none.includes('AI helper/connect'));
});
