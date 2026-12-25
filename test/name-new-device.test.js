// A new device is named right from its alert on the Now screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage } from './helpers/page.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const NOON = new Date(2026, 11, 14, 12, 0, 0).getTime();

test('the alert for a new device offers "Name it" first, and other alerts do not', async () => {
  const snap = createDemo({ start: NOON }).snapshot(NOON); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const fresh = snap.alerts.find((a) => a.kind === 'new-device');
  assert.ok(fresh, 'the sample house has a new device');
  snap.alerts.push({ id: 'made-up', severity: 'notice', kind: 'heavy-upload', ts: NOON, device: fresh.device, title: 'Made up', detail: 'Made up.' });
  const html = (await loadPage(PAGE, { hash: '#now', prefs: { style: 'plain' }, answers: { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap } })).html();
  const want = `data-nameit="${fresh.device}">Name it</button><button class="btn sm" data-dev="${fresh.device}">Open the device</button>`;
  assert.equal(html.split(want).length - 1, 1, 'once, on the new device alert only');
});
