// The page takes the names of this computer, the gateway and the router from the reading it is given (names), so another house
// shows its own. With none given it shows the names it always has. Made-up data only: the sample page, with names put in its saved choices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage } from './helpers/page.js';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';
import { HOUSE_NAMES, houseNames, inHouseWords } from '../src/util.js';
import { coverage } from '../src/coverage.js';
import { answer } from '../src/analyst.js';
import { askClaude, systemFor } from '../src/ask-claude.js';

const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const SCREENS = ['#now', '#devices', '#network/gateway', '#network/router', '#network/pc', '#activity', '#alerts', '#ask', '#look', '#sees', '#new'];
const draw = async (hash, prefs) => (await loadPage(SAMPLE, { hash, prefs })).html();
// what the page itself writes; the sample house's own device and its made-up events keep the names in the sample data
const OTHER = { pc: 'Den PC', gateway: 'Fiber box', router: 'Mesh hub' };

test('with no names given, every screen reads as it did', async () => {
  const now = await draw('#now', { style: 'plain' });
  assert.match(now, /<b>Wi-Fi router<\/b>/);
  assert.match(await draw('#network/gateway', null), /The gateway\. Read from its status page/);
  assert.match(await draw('#network/pc', null), /The PC\. Read on the PC itself\./);
  assert.match(await draw('#ask', null), /What are the PC&#39;s programs doing\?|What are the PC's programs doing\?/);
});

test('given names, the page uses them for the router and the gateway on every screen', async () => {
  // The sample house's made-up events keep the names they were written with (Activity, and the gateway screen's list),
  // so those two screens are left out here. "What it can see" is checked below.
  for (const hash of SCREENS.filter((h) => !['#activity', '#network/gateway', '#sees'].includes(h))) {
    for (const style of ['house', 'acid', 'plain', 'dusk']) {
      const html = await draw(hash, { style, names: OTHER });
      assert.ok(!html.includes('Wi-Fi router'), `${hash} ${style}: the router's old name is still written`);
    }
  }
  const sees = await draw('#sees', { names: OTHER });
  assert.match(sees, /Read on Den PC itself</);
  assert.match(sees, /<h2>Den PC<\/h2>/); assert.match(sees, /<h2>Mesh hub<\/h2>/);
  assert.ok(!/[Tt]he PC\b|Wi-Fi router/.test(sees), 'the list of what it can see uses the names too');
  assert.match(await draw('#now', { style: 'plain', names: OTHER }), /<b>Mesh hub<\/b>/);
  assert.match(await draw('#network/gateway', { names: OTHER }), /The Fiber box\. Read from its status page/);
  assert.match(await draw('#network/router', { names: OTHER }), /The Mesh hub\. /);
  assert.match(await draw('#network/pc', { names: OTHER }), /Den PC\. Read on Den PC itself\./);
  assert.match(await draw('#alerts', { names: OTHER }), /Den PC&#39;s cable connects slower|Den PC's cable connects slower/);
});

test('a name is written as text, never as part of the page, and an empty or odd one falls back', async () => {
  const odd = { pc: '<b>x</b>', gateway: 'R&D <box>', router: '   ' };
  for (const hash of SCREENS) {
    const html = await draw(hash, { names: odd });
    assert.ok(!html.includes('<b>x</b>') && !html.includes('<box>'), `${hash}: a name was written as markup`);
    assert.ok(!html.includes('&amp;amp;') && !html.includes('&amp;lt;'), `${hash}: a name was escaped twice`);
  }
  assert.match(await draw('#now', { style: 'plain', names: odd }), /<b>Wi-Fi router<\/b>/);
  assert.match(await draw('#now', { style: 'plain', names: { router: 7 } }), /<b>Wi-Fi router<\/b>/);
});

// ---- the settings file and the monitor ------------------------------------
const T0 = Date.UTC(2026, 11, 14, 15, 0, 0);
const cfg = (over = {}) => ({ ...merge(DEFAULTS, over), home: '/nonexistent' });
const sample = (ts, linkBps = 2.5e9) => ({ ts, host: null, nic: { name: 'Ethernet', linkBps, errors: 0, discards: 0 }, downBps: 0, upBps: 0, programs: [], listeners: [] });

test('the settings file holds the three names, and the ones it starts with are the ones the page always used', () => {
  assert.deepEqual(DEFAULTS.house, HOUSE_NAMES);
  assert.deepEqual(houseNames(undefined), HOUSE_NAMES);
  assert.deepEqual(houseNames({ pc: '  Den   PC ', gateway: '', router: 7 }), { pc: 'Den PC', gateway: HOUSE_NAMES.gateway, router: HOUSE_NAMES.router });
  assert.equal(houseNames({ pc: 'x'.repeat(90) }).pc.length, 40);
  assert.equal(houseNames({ pc: 'Den\u0000\u202ePC\n' }).pc, 'Den PC', 'no hidden or control characters in a name');
});

test('a reading carries the names, and the monitor writes its own labels and events with them', () => {
  const plainRun = new Monitor({ config: cfg(), store: new Store(), now: () => T0 }).snapshot(T0);
  assert.deepEqual(plainRun.names, HOUSE_NAMES);
  assert.deepEqual(plainRun.sources.map((x) => x.label), ['PC', 'Gateway', 'Wi-Fi router']);

  let t = T0; const m = new Monitor({ config: cfg({ house: OTHER, pc: { expectedLinkMbps: 2500 } }), store: new Store(), now: () => t });
  m.onPc(sample(t, 1e9));
  const s = m.snapshot(t);
  assert.deepEqual(s.names, OTHER);
  assert.deepEqual(s.sources.map((x) => x.label), ['Den PC', 'Fiber box', 'Mesh hub']);
  assert.equal(s.links.find((l) => l.id === 'pc').label, 'Den PC');
  assert.equal(s.links.find((l) => l.id === 'router').label, 'Cable to the Mesh hub');
  assert.equal(s.devices.find((d) => d.id === 'd-pc').name, 'Den PC', 'with no computer name read yet, the device takes the house name');
  m.onPc({ ...sample(t, 1e9), host: 'DESKTOP-PC' });
  assert.equal(m.snapshot(t).devices.find((d) => d.id === 'd-pc').name, 'Den PC', 'and keeps it once Windows has said its own name');
  assert.match(s.alerts.find((a) => a.kind === 'slow-link').title, /^Den PC's cable connected at /);
  const all = JSON.stringify(s);
  assert.ok(!/[Tt]he PC\b|Wi-Fi router/.test(all.replace(/"model":"[^"]*"/g, '')), 'none of the old names is left in the reading');
  assert.match(answer('what are the programs doing', s).text, /Den PC/);
});

test('the list of what it can see is read out with the names, and filed under the same headings', () => {
  const rows = coverage({ mode: 'live', names: OTHER });
  assert.deepEqual([...new Set(rows.map((r) => r.area))], [...new Set(coverage({ mode: 'live' }).map((r) => r.area))]);
  assert.ok(rows.every((r) => !/[Tt]he PC\b|Wi-Fi router/.test(r.what + r.how + r.label)));
  assert.ok(rows.some((r) => r.how.includes("Read from Den PC's wired adapter")));
  assert.ok(rows.some((r) => r.how.includes('That detail has to come from the Mesh hub.')));
  assert.deepEqual(coverage({ mode: 'live', names: HOUSE_NAMES }), coverage({ mode: 'live' }));
});

test('a name that holds one of the old words is put in once and left alone', () => {
  assert.equal(inHouseWords('The PC and the Wi-Fi router', { pc: 'The PC 2', router: 'Wi-Fi router 2' }), 'The PC 2 and the Wi-Fi router 2');
  assert.equal(inHouseWords('The PC is on. Ask the PC.', { pc: 'the den PC' }), 'The den PC is on. Ask the den PC.');
    assert.equal(inHouseWords(null, OTHER), null);
});

test('the Claude helper is told about the house with its own names, and hears the same on every turn', async () => {
  assert.match(systemFor(null), /calls "Gateway"; a Windows PC called "PC"[\s\S]*called "Wi-Fi router"[\s\S]*The monitor runs on the PC\./);
  const sent = [];
  const client = { beta: { messages: { create: async (req) => { sent.push(req); return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All quiet.' }] }; } } } };
  const r = await askClaude('anything unusual?', { snapshot: () => ({}) }, { client, names: OTHER });
  assert.equal(r.text, 'All quiet.');
  assert.match(sent[0].system, /called "Den PC"/); assert.match(sent[0].system, /The monitor runs on Den PC\./);
  const words = sent[0].system + JSON.stringify(sent[0].tools);
  assert.ok(!/[Tt]he PC\b|Wi-Fi router/.test(words), 'none of the old names goes to Claude');
});
