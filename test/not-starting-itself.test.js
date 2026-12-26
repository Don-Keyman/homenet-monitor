// The card that says the monitor will not start by itself: start at sign-in is offered here and is switched off. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { DEFAULTS, merge } from '../src/config.js';
import { Store } from '../src/store.js';
import { briefText } from '../src/analyst.js';
import { createDemo } from '../src/sources/demo.js';
import { loadPage } from './helpers/page.js';

const T = Date.UTC(2026, 0, 10, 12);
function house(st, extra = {}) {
  const state = { t: T, ...st };
  const app = createApp({ config: { ...merge(DEFAULTS, extra), home: '/nonexistent' }, store: new Store(), now: () => state.t, secrets: { read: () => null, has: () => false }, autostart: { status: () => ({ supported: state.supported, on: state.on }) } });
  return { state, app, card: () => app.snapshot().alerts.find((a) => a.kind === 'autostart') };
}

test('switched off, a card says so with the computer\'s own name; on, or not offered here, there is none', () => {
  const h = house({ supported: true, on: false }, { house: { pc: 'Den PC' } });
  const c = h.card();
  assert.equal(c.title, 'The monitor will not start by itself'); assert.match(c.detail, /switched off on Den PC/); assert.equal(c.severity, 'notice'); assert.equal(c.ts, T); assert.equal(c.acked, false);
  h.state.t += 60e3; assert.equal(h.card().ts, T); // it keeps the time it was first seen
  assert.match(briefText(h.app.snapshot()), /Note: The monitor will not start by itself/); // other readers of the summary get it too
  const last = () => h.app.snapshot().brief.lines.at(-1);
  assert.equal(last(), '1 small note below, nothing urgent.'); // the summary counts the card
  h.state.on = true; assert.equal(h.card(), undefined); assert.ok(!last().includes('small note'));
  assert.equal(house({ supported: false, on: false }).card(), undefined);
  const plain = createApp({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store: new Store(), now: () => T, secrets: { read: () => null, has: () => false } });
  assert.equal(plain.snapshot().alerts.length, 0);
});

test('Hide lasts while the switch stays off, and a switch that goes off again is said again', () => {
  const h = house({ supported: true, on: false });
  h.app.ack(h.card().id); assert.equal(h.card().acked, true);
  h.state.on = true; h.app.snapshot(); h.state.on = false; h.state.t += 60e3;
  assert.equal(h.card().acked, false); assert.equal(h.card().ts, T + 60e3);
});

test('on the page the card leads to the switch, and the sample page shows it when its own switch is off', async () => {
  const says = (page) => page.html().includes('The monitor will not start by itself'); // true or false: a page's whole text is too long to print
  const off = await loadPage('dist/preview.html', { hash: '#now', saved: { 'netmon.autostart': false } });
  assert.ok(says(off)); assert.ok(off.html().includes('href="#network/pc/autostart">Open the switch<')); assert.equal(off.html().match(/will not start by itself/g).length, 1);
  await off.advance(2000); assert.equal(off.html().match(/will not start by itself/g).length, 1); // one card, however often the page asks again
  await off.click({ ack: 'autostart:off' }); assert.ok(!says(off));
  await off.go('#network/pc/autostart'); assert.ok(off.html().includes('id="autostart"')); assert.ok(!off.html().includes('id="autostart" data-autostart="1" checked'));
  assert.ok(!says(await loadPage('dist/preview.html', { hash: '#now' })));
  const shut = await loadPage('dist/preview.html', { hash: '#network/pc', saved: { 'netmon.autostart': false, 'netmon.folds': { 'pc:l1': true, 'pc:l0': true } } });
  assert.ok(!shut.html().includes('id="autostart"')); await shut.go('#network/pc/autostart'); assert.ok(shut.html().includes('id="autostart"')); // the link opens the folded card it leads to
  assert.deepEqual(shut.saved('netmon.folds'), { 'pc:l0': true });
});

test('the switch is asked for on each visit to its screen, and one missed answer does not take it off the page', async () => {
  const snap = createDemo({ start: Date.now() }).snapshot(Date.now()); let on = true; let up = true; let asked = 0;
  const page = await loadPage('web/index.html', { hash: '#now', answers: { 'api/snapshot': snap, 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/autostart': () => { asked++; return up ? { status: 200, body: { supported: true, on, here: true } } : { status: 500, body: {} }; } } });
  const isOn = () => /id="autostart"[^>]*>/.exec(page.html())[0].includes(' checked');
  await page.go('#network/pc'); assert.equal(asked, 2); assert.ok(isOn());
  on = false; await page.go('#now'); await page.go('#network/pc'); assert.ok(!isOn()); // the shortcut went missing while the page was open
  up = false; await page.go('#now'); await page.go('#network/pc'); assert.ok(!isOn()); // drawn from the last answer
  up = true; on = true; await page.go('#now'); await page.go('#network/pc'); assert.ok(isOn());
});

test('"Ask about it" asks about the card it is on: only a long upload asks what is sending the most', async () => {
  const snap = createDemo({ start: Date.now() }).snapshot(Date.now());
  const card = (kind) => ({ id: `x:${kind}`, severity: 'notice', kind, ts: snap.ts, device: null, title: kind, detail: '' });
  snap.alerts = [card('slow-link'), card('heavy-upload'), card('sign-in')]; // the wrong-passcodes card comes from the web server, so the helper does not know of it: no button
  const page = await loadPage('web/index.html', { hash: '#alerts', answers: { 'api/snapshot': snap, 'api/session': { here: true, signedIn: true, passcodeSet: false } } });
  assert.deepEqual([...page.html().matchAll(/data-ask="([^"]*)"/g)].map((x) => x[1]), ['Is anything wrong?', 'What is sending the most out?']);
});
