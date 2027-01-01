// The Claude usage card on the Now screen: the month's API credit, how much is used, and how much is left to use.
// Every number here is made up. Nothing reads a real account: the card is drawn only when a reading carries the figures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage } from './helpers/page.js';
import { claudeUsageSample, createDemo } from '../src/sources/demo.js';
import { modelLabel } from '../src/claude-usage.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';

const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const NOON = new Date(2026, 11, 14, 12, 0, 0).getTime();

test('the made-up month adds up: the days make the total, the parts make the total, and it is the same all day', () => {
  const u = claudeUsageSample(NOON);
  assert.equal(u.sample, true); assert.equal(u.month, 12); assert.equal(u.daysInMonth, 31); assert.equal(u.days.length, 14);
  const cents = (list) => Math.round(list.reduce((a, x) => a + x.usd * 100, 0));
  assert.equal(cents(u.days), Math.round(u.usedUsd * 100));
  assert.equal(cents(u.by), Math.round(u.usedUsd * 100));
  assert.ok(u.usedUsd > 0 && u.usedUsd < u.creditUsd);
  assert.deepEqual({ ...claudeUsageSample(NOON + 3 * 3600e3), asOf: 0 }, { ...u, asOf: 0 });
  // the rows read as the real card's do: each model by its name, the one that cost most first, and what has no model last as "Other"
  assert.deepEqual(u.by.map((x) => x.label), ['claude-opus-5-5', 'claude-haiku-5-5', null].map(modelLabel));
  assert.deepEqual(u.by.map((x) => x.usd), u.by.map((x) => x.usd).sort((a, b) => b - a));
});

test('the sample page shows the card, marked Sample, and the Look screen can switch it off', async () => {
  const page = await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'plain' } });
  const html = page.html();
  assert.match(html, /<section class="card claude"><h2><span>Claude usage, [A-Z][a-z]+<\/span><span class="tag">Sample<\/span><\/h2>/);
  assert.match(html, /used of \$100\.00 API credit/);
  assert.match(html, /Unused credit does not carry over\./);
  assert.match(html, /These numbers are made up\./);
  assert.match(await (await loadPage(SAMPLE, { hash: '#look' })).html(), /Claude usage/);
  const off = await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'plain', cards: { claude: false } } });
  assert.ok(!off.html().includes('class="card claude"'));
});

test('the card says what is left and how long there is, and writes a label as text', async () => {
  // the page as the app serves it, given a made-up reading that carries the figures
  const draw = async (u) => {
    const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' }); snap.claudeUsage = u; delete snap.lineReport; // the sample's other card carries its own Sample tag
    return (await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } })).html();
  };
  const base = { year: 2026, month: 12, daysInMonth: 31, creditUsd: 100, usedUsd: 40, days: Array.from({ length: 30 }, (_, i) => ({ day: i + 1, usd: i === 4 ? 40 : 0 })), by: [{ label: '<b>x</b> & co', usd: 40 }], tokens: { in: 2e6, out: 3e5 }, asOf: NOON };
  const html = await draw(base);
  assert.match(html, /\$60\.00 left, and 1 day to use it\./);
  assert.ok(!html.includes('<b>x</b>'), 'a label is not markup'); assert.match(html, /&lt;b&gt;x&lt;\/b&gt; &amp; co/);
  assert.equal(html.split('class="tocome"').length - 1, 1, 'one day still to come');
  assert.ok(!html.includes('<span class="tag">Sample</span></h2>'), 'a real reading is not marked Sample');
  assert.match(await draw({ ...base, days: base.days.concat([{ day: 31, usd: 0 }]) }), /and the month ends today\./);
  assert.match(await draw({ ...base, usedUsd: 140 }), /\$0\.00 left/, 'never a figure below nothing');
  assert.match(await draw({ ...base, creditUsd: 0 }), /No monthly limit is set, so this is what was spent\./);
  // a monthly spend limit, as the Console shows it, takes the credit's place
  const lim = await draw({ ...base, creditUsd: 100, limitUsd: 295, usedUsd: 186.15 });
  assert.match(lim, /used of \$295\.00 monthly limit/);
  assert.match(lim, /\$108\.85 to go before the limit, with 1 day left in the month\. The count starts again on the 1st\./);
  assert.ok(!lim.includes('does not carry over'));
  // pace: said only when the days so far point past the limit, never in the first two days, never on the last day
  const days = (n, each) => Array.from({ length: n }, (_, i) => ({ day: i + 1, usd: each }));
  const fast = await draw({ ...base, limitUsd: 295, usedUsd: 186.15, days: days(15, 12.41) });
  assert.match(fast, /At this pace the limit is reached around December 24, and the month would end near \$384\.71\./);
  assert.ok(!(await draw({ ...base, limitUsd: 295, usedUsd: 60, days: days(15, 4) })).includes('At this pace'), 'on course: nothing said');
  assert.ok(!(await draw({ ...base, limitUsd: 295, usedUsd: 60, days: days(2, 30) })).includes('At this pace'), 'too early to say');
  assert.match(await draw({ ...base, limitUsd: 295, usedUsd: 300, days: days(15, 20) }), /The limit is reached\./);
  assert.ok(!lim.includes('At this pace'), 'one day left: nothing said');
});

test('the real monitor sends no Claude usage, so the real page has no such card', () => {
  const snap = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store: new Store(), now: () => NOON }).snapshot(NOON);
  assert.equal('claudeUsage' in snap, false);
});
