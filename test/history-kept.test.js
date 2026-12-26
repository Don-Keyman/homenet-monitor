// How many days of history are saved, as the page says it next to the disk space they take. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createDemo } from '../src/sources/demo.js';
import { DEFAULTS, merge } from '../src/config.js';
import { Store } from '../src/store.js';
import { dayKey } from '../src/alerts.js';
import { loadPage } from './helpers/page.js';

const DAY = 86400e3; const T = Date.UTC(2026, 0, 31, 18);

test('days with something saved are counted: days it was off are not, nor days past the keep time, nor other saved things', () => {
  const store = new Store(); assert.equal(store.daysKept(30, T), 0);
  for (const back of [40, 12, 11, 3, 1]) store.set(`totals:${dayKey(T - back * DAY)}`, { todayDown: 1 });
  store.set('acks', []); store.set(`liveLog:${dayKey(T)}`, 1); store.set('totalsOther', 1);
  const app = createApp({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store, now: () => T, secrets: { read: () => null, has: () => false } }); // clears the 40-day-old one as it starts
  assert.equal(app.snapshot().self.days, 4);
  app.monitor.sample(T); assert.equal(app.snapshot().self.days, 5); // today counts as soon as it runs
});

test('a full history is exactly the days it keeps, and one missed day shows', () => {
  const store = new Store(); const fill = (skip) => { for (let back = 0; back <= 30; back++) if (back !== skip) store.set(`totals:${dayKey(T - back * DAY)}`, { todayDown: 1 }); };
  fill(9); assert.equal(store.daysKept(30, T), 29); fill(null); assert.equal(store.daysKept(30, T), 30);
});

test('the days are the calendar\'s: a clock change in the stretch does not add or drop one', (t) => {
  const was = process.env.TZ; process.env.TZ = 'America/Chicago'; t.after(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });
  for (const [now, what] of [[new Date(2026, 2, 20, 0, 30), 'just after midnight, clocks forward on the 8th'], [new Date(2026, 10, 10, 23, 30), 'just before midnight, clocks back on the 1st']]) {
    const store = new Store(); for (let back = 0; back <= 40; back++) store.set(`totals:${dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12).getTime())}`, { todayDown: 1 });
    assert.equal(store.daysKept(30, now.getTime()), 30, what);
  }
});

test('the page says the days in plain words, and an older monitor that does not send them reads as before', async () => {
  const says = async (self) => {
    const snap = createDemo({ start: Date.now() }).snapshot(Date.now()); snap.self = { ...snap.self, ...self };
    const page = await loadPage('web/index.html', { hash: '#network/pc', answers: { 'api/snapshot': snap, 'api/session': { here: true, signedIn: true, passcodeSet: false } } });
    return /History on disk<\/small>([^<]*)</.exec(page.html())?.[1];
  };
  assert.match(await says({ days: 12 }), /, 12 of the last 30 days$/);
  assert.match(await says({ days: 29 }), /, 29 of the last 30 days$/);
  assert.match(await says({ days: 30 }), /, the last 30 days$/);
  assert.match(await says({ days: undefined }), /, keeps 30 days$/);
});
