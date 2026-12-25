// "What was wrong then?": the verdict for the ten minutes around a moment, from saved history only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { whatThen } from '../src/then.js';
import { thenSample } from '../src/sources/demo.js';
import { Store } from '../src/store.js';
import { loadPage } from './helpers/page.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';

const MIN = 60e3;
const AT = new Date(2026, 11, 14, 20, 40, 0).getTime();
const mins = (f) => Array.from({ length: 11 }, (_, i) => ({ ts: AT + (i - 5) * MIN, ...f(i) }));
const good = mins(() => ({ down: 60, up: 0 })); const quick = mins(() => ({ down: 8, up: 15 }));

test('each verdict comes from the pings, with the same lines as the report card', () => {
  assert.equal(whatThen({ at: AT }).verdict, 'not-running');
  assert.equal(whatThen({ at: AT, ranMin: 4 }).verdict, 'no-pings');
  const fine = whatThen({ at: AT, ping: good, pingms: quick });
  assert.equal(fine.verdict, 'fine'); assert.equal(fine.ping.avgMs, 8); assert.equal(fine.ping.lost, 0);
  assert.equal(whatThen({ at: AT, ping: mins((i) => ({ down: 59, up: i < 2 ? 1 : 0 })), pingms: quick }).verdict, 'fine', 'two stray pings are not a hiccup');
  assert.equal(whatThen({ at: AT, ping: mins((i) => ({ down: 59, up: i < 3 ? 1 : 0 })), pingms: quick }).verdict, 'shaky');
  const slow = whatThen({ at: AT, ping: good, pingms: mins((i) => ({ down: i === 5 ? 180 : 8, up: i === 5 ? 400 : 15 })) });
  assert.equal(slow.verdict, 'slow'); assert.equal(slow.ping.slowMin, 1); assert.equal(slow.ping.worstMs, 400);
  const down = whatThen({ at: AT, ping: mins((i) => (i === 4 || i === 5 ? { down: 20, up: 40 } : { down: 60, up: 0 })), pingms: mins(() => ({ down: 300, up: 900 })) });
  assert.equal(down.verdict, 'down', 'an outage is said before slowness');
  assert.deepEqual([down.ping.outFrom, down.ping.outTo, down.ping.outLost], [AT - MIN, AT + MIN, 80]);
});

test('only the ten minutes around the moment count', () => {
  const far = [{ ts: AT - 6 * MIN, down: 0, up: 60 }, { ts: AT + 6 * MIN, down: 0, up: 60 }];
  const r = whatThen({ at: AT, ping: [...good, ...far], pingms: quick, events: [{ ts: AT - 20 * MIN, title: 'Too early' }, { ts: AT, title: 'In time' }],
    internet: mins(() => ({ down: 1000, up: 100 })), top: [{ id: 'd-a', down: 0, up: 0 }, { id: 'd-b', down: 5, up: 1 }] });
  assert.equal(r.pc, null); assert.deepEqual(whatThen({ at: AT, pc: [{ ts: AT, down: 10, up: 2 }, { ts: AT + MIN, down: 30, up: 4 }, { ts: AT + 9 * MIN, down: 9e9, up: 9e9 }] }).pc, { down: 20, up: 3 });
  assert.equal(r.verdict, 'fine'); assert.deepEqual(r.events, [{ ts: AT, title: 'In time' }]);
  assert.deepEqual(r.use, { down: 1000, up: 100, peakDown: 1000, peakUp: 100 }); assert.deepEqual(r.top.map((d) => d.id), ['d-b']);
});

test('the store finds the busiest devices and the events between two times', () => {
  const s = new Store();
  s.putSample(AT, 'dev:d-a', 100, 10); s.putSample(AT + MIN, 'dev:d-a', 300, 10); s.putSample(AT, 'dev:d-b', 900, 0); s.putSample(AT + 30 * MIN, 'dev:d-c', 9e9, 0); s.putSample(AT, 'internet', 5e9, 0);
  assert.deepEqual(s.busiest(AT - 5 * MIN, AT + 5 * MIN).map((r) => [r.id, r.down]), [['d-b', 900], ['d-a', 200]]);
  s.putEvent({ id: 'e1', ts: AT - 9 * MIN, title: 'Before' }); s.putEvent({ id: 'e2', ts: AT, title: 'During' });
  assert.deepEqual(s.eventsBetween(AT - 5 * MIN, AT + 5 * MIN).map((e) => e.title), ['During']);
  s.close();
});

test('the sample house tells all three stories', () => {
  assert.deepEqual([0, 1, 2].map((k) => thenSample(AT - (AT % (30 * MIN)) + k * 10 * MIN + MIN).verdict), ['slow', 'down', 'fine']);
});

test('the page puts the answer into words and names the busiest device', async () => {
  const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
  const snap = createDemo({ start: AT }).snapshot(AT + 20 * MIN); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const res = whatThen({ at: AT, ping: good, pingms: mins((i) => ({ down: i === 5 ? 180 : 8, up: i === 5 ? 400 : 15 })), internet: mins(() => ({ down: 125000, up: 12500 })), top: [{ id: 'd-laptop', down: 1000, up: 125000 }] });
  const page = await loadPage(PAGE, { hash: '#activity', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap, 'api/then': res } });
  assert.match(page.html(), /What was wrong then\?/);
  const now = await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } });
  assert.doesNotMatch(now.html(), /What was wrong then\?|class="card claude line"/, 'both looking-back cards live on Activity, not Now');
  assert.doesNotMatch(page.html(), /The internet was slow to answer/);
  await page.click({ then: '20' });
  const html = page.html();
  assert.match(html, /The internet was slow to answer\./); assert.match(html, /For 1 minute pings took about 180 ms at the worst/);
  assert.match(html, /The busiest device was Work laptop/); assert.match(html, /nothing new was asked of the network/);
});

test('the monitor answers /api/then for a past moment and refuses nonsense', async () => {
  const { createDemoApp } = await import('../src/app.js'); const { createServer } = await import('../src/server.js');
  const srv = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1' }); const port = await srv.listen();
  try {
    const base = `http://127.0.0.1:${port}`; const at = Date.now() - 20 * MIN;
    const r = await (await fetch(`${base}/api/then?at=${at}`)).json();
    assert.equal(r.at, at); assert.ok(['slow', 'down', 'fine'].includes(r.verdict));
    for (const bad of ['', '?at=soon', `?at=${Date.now() + 3600e3}`, '?at=-5']) assert.equal((await fetch(`${base}/api/then${bad}`)).status, 400, bad);
  } finally { await srv.close(); }
});
