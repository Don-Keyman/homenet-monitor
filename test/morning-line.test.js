// The morning line: one or two sentences about the night that just ended, first under the headline from 6 AM until noon.
// It says only what is on record. Made-up history and events; nothing here reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { overnightLine, lastNight, isMorning } from '../src/analyst.js';
import { loadPage } from './helpers/page.js';

const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0).getTime();
const MIN = 60e3;
/** History in 20-minute stretches from `from` to `to`, at `rate` bytes a second (a function of the time). */
const hist = (from, to, rate) => { const points = []; for (let t = from; t < to; t += 20 * MIN) points.push({ at: new Date(t).toISOString(), in_avg: rate(t), out_avg: 0 }); return { bucketSec: 1200, points }; };
const snap = (ts, events = []) => ({ ts, links: [{ id: 'internet', measured: true }], events });

test('the night is 11 PM to 6 AM, the one that ended last, and the morning is 6 AM until noon', () => {
  assert.deepEqual(lastNight(at(14, 9)), { from: at(13, 23), to: at(14, 6) });
  assert.deepEqual(lastNight(at(14, 5, 59)), { from: at(12, 23), to: at(13, 6) }, 'before 6 AM the night is not over yet');
  assert.deepEqual(lastNight(at(14, 23, 30)), { from: at(13, 23), to: at(14, 6) });
  assert.deepEqual([5, 6, 11, 12].map((h) => isMorning(at(14, h))), [false, true, true, false]);
});

test('a quiet night: the total, and that nothing was flagged', () => {
  const now = at(14, 8);
  const line = overnightLine(snap(now), hist(at(13, 12), now, () => 20e3), { now });
  // 20 kB a second for 7 hours is 504 MB
  assert.equal(line.text, 'Last night was quiet: 504 MB came in from the internet between 11 PM and 6 AM. Nothing was flagged.');
  assert.deepEqual([line.from, line.to], [at(13, 23), at(14, 6)]);
});

test('a busy night names when it was busiest, and what was flagged with its time', () => {
  const now = at(14, 8);
  const h = hist(at(13, 12), now, (t) => (t >= at(14, 1) && t < at(14, 2) ? 4e6 : 300e3));
  const events = [
    { ts: at(14, 3, 12), severity: 'notice', kind: 'new-device', title: 'A new device joined the router Wi-Fi' },
    { ts: at(14, 4), severity: 'info', kind: 'wifi-join', title: 'iPad joined Wi-Fi' },
    { ts: at(14, 2), severity: 'warn', kind: 'login-fail', title: 'Not checked', unverified: true },
    { ts: at(13, 21), severity: 'warn', kind: 'login-fail', title: 'Before the night' },
  ];
  const text = overnightLine(snap(now, events), h, { now }).text;
  assert.match(text, /^Last night \d+(\.\d+)? GB came in from the internet between 11 PM and 6 AM, the most around 1:00\sAM\. /);
  assert.match(text, /One thing was flagged, at 3:12\sAM: a new device joined the router Wi-Fi\.$/);
  const two = overnightLine(snap(now, events.concat([{ ts: at(14, 5), severity: 'warn', title: 'Another thing.' }])), h, { now }).text;
  assert.match(two, /2 things were flagged, the first at 3:12\sAM: a new device joined the router Wi-Fi\.$/);
});

test('it says only what is on record: no total for a night half missing, and nothing at all with no history', () => {
  const now = at(14, 8);
  const half = overnightLine(snap(now), hist(at(14, 3), now, () => 20e3), { now });
  assert.equal(half.text, 'Last night is only partly on record, so there is no total for it. Nothing was flagged.');
  assert.equal(overnightLine(snap(now), { bucketSec: 1200, points: [] }, { now }), null);
  assert.equal(overnightLine(snap(now), null, { now }), null);
  // when the internet figure is not measured, it does not claim the internet
  const s = { ...snap(now), links: [{ id: 'internet', measured: false }] };
  assert.match(overnightLine(s, hist(at(13, 12), now, () => 20e3), { now }).text, /came through the gateway between/);
});

test('it is a morning line: nothing after noon or before 6 AM, unless the sample page asks', () => {
  for (const h of [3, 12, 18]) assert.equal(overnightLine(snap(at(14, h)), hist(at(12, 12), at(14, h), () => 20e3), { now: at(14, h) }), null, `${h}:00`);
  assert.ok(overnightLine(snap(at(14, 18)), hist(at(12, 12), at(14, 18), () => 20e3), { now: at(14, 18), always: true }));
});

test('the sample page shows it first under the headline, at any hour', async () => {
  const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
  const html = (await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'plain' } })).html();
  assert.match(html, /<\/h2>[\s\S]{0,4000}?<p>Last night [^<]*between 11 PM and 6 AM[^<]*<\/p>/);
});
