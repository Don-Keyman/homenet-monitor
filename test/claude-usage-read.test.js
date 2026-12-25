// The reader behind the Claude usage card, against a made-up Anthropic. No key, no network: `fetch` is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readClaudeUsage, createUsageKeeper, shapeUsage, monthRange, modelLabel } from '../src/claude-usage.js';
import { DEFAULTS } from '../src/config.js';
import { setupSteps } from '../src/setup-steps.js';

const NOW = Date.UTC(2026, 11, 15, 1, 30); // 15 December 2026, early in the UTC day
const KEY = 'made-up-admin-key';
const row = (day, model, centsAmount) => ({ starting_at: new Date(Date.UTC(2026, 11, day)).toISOString(), ending_at: new Date(Date.UTC(2026, 11, day + 1)).toISOString(), group: { model }, cost: { currency: 'USD', amount: centsAmount, requests: 3 } });
const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function service(replies) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url: new URL(url), init }); const r = replies[Math.min(calls.length - 1, replies.length - 1)]; if (r instanceof Error) throw r; return r; };
  return { fetch, calls };
}

test('the month and the range asked for follow the UTC calendar and never pass 31 days', () => {
  const r = monthRange(NOW);
  assert.deepEqual([r.year, r.month, r.today, r.daysInMonth], [2026, 12, 15, 31]);
  assert.equal(new Date(r.from).toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(new Date(r.to).toISOString(), '2026-12-16T00:00:00.000Z');
  const last = monthRange(Date.UTC(2026, 11, 31, 23, 59));
  assert.equal((last.to - last.from) / 86400e3, 31);
});

test('model ids read as names, and a row with no model is Other', () => {
  assert.equal(modelLabel('claude-opus-5-5'), 'Claude Opus 5.5');
  assert.equal(modelLabel('claude-haiku-4-5-20251001'), 'Claude Haiku 4.5');
  assert.equal(modelLabel(null), 'Other');
  assert.equal(modelLabel('<b>x</b>'), 'Bxb');
});

test('one read: cents become dollars, days are filled in, models are ranked, tokens are counted', async () => {
  const s = service([
    answer({ data: [row(1, 'claude-opus-5-5', '250.000000'), row(1, 'claude-haiku-5-5', '10.500000'), row(14, 'claude-opus-5-5', '1200.000000'), row(15, null, '4.000000')], has_more: false, next_page: null, data_refreshed_at: '2026-12-14T20:00:00Z' }),
    answer({ data: [{ usage: { uncached_input_tokens: 1000, cache_read_input_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 0 }, output_tokens: 300 } }], has_more: false, data_refreshed_at: '2026-12-14T20:00:00Z' }),
  ]);
  const u = await readClaudeUsage({ key: KEY, now: NOW, creditUsd: 100, fetch: s.fetch });
  assert.equal(u.usedUsd, 14.65);
  assert.equal(u.days.length, 15);
  assert.deepEqual(u.days[0], { day: 1, usd: 2.61 }); // 2.605 dollars, to the cent
  assert.deepEqual(u.days[1], { day: 2, usd: 0 });
  assert.deepEqual(u.days[13], { day: 14, usd: 12 });
  assert.deepEqual(u.by.map((x) => x.label), ['Claude Opus 5.5', 'Claude Haiku 5.5', 'Other']);
  assert.deepEqual(u.tokens, { in: 1700, out: 300 });
  assert.equal(u.creditUsd, 100);
  assert.equal(u.asOf, Date.parse('2026-12-14T20:00:00Z'));
  assert.equal('sample' in u, false);
  assert.equal('limitUsd' in u, false); // only when a limit is set
  assert.equal(shapeUsage({ range: monthRange(NOW), asOf: NOW, limitUsd: 295 }).limitUsd, 295);
  // Two requests, both to Anthropic, both GET, with the key only in its header.
  assert.equal(s.calls.length, 2);
  for (const c of s.calls) {
    assert.equal(c.url.origin, 'https://api.anthropic.com');
    assert.equal(c.init.method, 'GET');
    assert.equal(c.init.headers['x-api-key'], KEY);
    assert.ok(c.init.headers['anthropic-beta']);
    assert.equal(c.url.href.includes(KEY), false);
    assert.equal(c.url.searchParams.get('starting_at'), '2026-12-01T00:00:00.000Z');
    assert.equal(c.url.searchParams.get('ending_at'), '2026-12-16T00:00:00.000Z');
  }
  assert.equal(s.calls[0].url.pathname, '/v1/organizations/analytics/cost');
  assert.equal(s.calls[0].url.searchParams.get('time_bucket_width'), '1d');
  assert.equal(s.calls[1].url.pathname, '/v1/organizations/analytics/usage');
});

test('a second page is followed, and the reader stops after four', async () => {
  const more = (d) => answer({ data: [row(d, 'claude-opus-5-5', '100')], has_more: true, next_page: 'page_x', data_refreshed_at: '2026-12-14T20:00:00Z' });
  const s = service([more(1), more(2), more(3), more(4), more(5), more(6), more(7), more(8), more(9)]);
  const u = await readClaudeUsage({ key: KEY, now: NOW, fetch: s.fetch });
  assert.equal(s.calls.filter((c) => c.url.pathname.endsWith('/cost')).length, 4);
  assert.equal(s.calls[1].url.searchParams.get('page'), 'page_x');
  assert.ok(u.usedUsd >= 4);
});

test('no figures yet is not the same as nothing spent', async () => {
  const s = service([answer({ data: [], has_more: false, data_refreshed_at: null })]);
  assert.equal(await readClaudeUsage({ key: KEY, now: NOW, fetch: s.fetch }), null);
  assert.equal(s.calls.length, 1);
  const z = service([answer({ data: [], has_more: false, data_refreshed_at: '2026-12-14T20:00:00Z' }), answer({ data: [], data_refreshed_at: null })]);
  const u = await readClaudeUsage({ key: KEY, now: NOW, fetch: z.fetch });
  assert.equal(u.usedUsd, 0);
  assert.equal('tokens' in u, false);
});

test('a refused key is said plainly, and no error ever carries the key', async () => {
  for (const reply of [answer({ error: { message: `bad ${KEY}` } }, 401), answer({}, 500), new Error(`boom ${KEY}`), answer({ data: 'no' })]) {
    const s = service([reply]);
    await assert.rejects(readClaudeUsage({ key: KEY, now: NOW, fetch: s.fetch }), (e) => { assert.equal(String(e.message).includes(KEY), false); assert.equal(Boolean(e.refused), reply.status === 401); return true; });
  }
  await assert.rejects(readClaudeUsage({ key: '', now: NOW, fetch: async () => { throw new Error('must not be asked'); } }), /No admin key/);
});

test('the token line is left out when only that request fails', async () => {
  const s = service([answer({ data: [row(2, 'claude-opus-5-5', '100')], has_more: false, data_refreshed_at: '2026-12-14T20:00:00Z' }), answer({}, 500)]);
  const u = await readClaudeUsage({ key: KEY, now: NOW, fetch: s.fetch });
  assert.equal(u.usedUsd, 1);
  assert.equal('tokens' in u, false);
});

test('the keeper asks at most once an hour, waits longer after a failure, and stops for good after a refusal', async () => {
  let t = 0; let reads = 0; let mode = 'ok';
  const k = createUsageKeeper({ now: () => t, everyMs: 1000, read: async () => { reads++; if (mode === 'fail') throw new Error('x'); if (mode === 'refuse') throw Object.assign(new Error('no'), { refused: true }); return { usedUsd: reads }; } });
  assert.equal(await k.tick(), true); assert.equal(reads, 1); assert.equal(k.latest().usedUsd, 1);
  t = 3599e3; assert.equal(await k.tick(), false); // "everyMs: 1000" is raised to an hour
  t = 3600e3; assert.equal(await k.tick(), true); assert.equal(reads, 2);
  mode = 'fail'; t = 2 * 3600e3; await k.tick(); assert.equal(reads, 3);
  assert.equal(k.latest().usedUsd, 2); // the last good reading stays
  t = 3 * 3600e3; assert.equal(await k.tick(), false); // two hours after a first failure
  t = 4 * 3600e3; mode = 'refuse'; assert.equal(await k.tick(), true); assert.equal(reads, 4);
  t = 400 * 3600e3; assert.equal(await k.tick(), false); assert.equal(reads, 4);
  assert.equal(k.state().refused, true);
});

test('two ticks at once make one read', async () => {
  let reads = 0; let done;
  const k = createUsageKeeper({ now: () => 0, read: () => { reads++; return new Promise((r) => { done = r; }); } });
  const a = k.tick(); const b = await k.tick(); done({ usedUsd: 1 }); await a;
  assert.equal(b, false); assert.equal(reads, 1);
});

test('it is off unless switched on, and setup says what is missing', () => {
  assert.equal(DEFAULTS.claude.usage.enabled, false);
  const step = (cfg, facts) => setupSteps(cfg, facts).find((x) => x.id === 'claude-usage');
  assert.equal(step(DEFAULTS, {}).state, 'off');
  const on = { ...DEFAULTS, claude: { ...DEFAULTS.claude, usage: { enabled: true, creditUsd: 50 } } };
  assert.equal(step(on, {}).state, 'part');
  assert.equal(step(on, {}).next, 'netmon claude-usage-key');
  assert.equal(step(on, { claudeKey: true }).state, 'done');
});

test('shapeUsage ignores rows from outside the month and amounts that are not numbers', () => {
  const range = monthRange(NOW);
  const u = shapeUsage({ range, asOf: NOW, costRows: [row(1, 'a', 'abc'), row(1, 'a', '-5'), { starting_at: '2026-11-30T00:00:00Z', group: {}, cost: { amount: '100' } }, null] });
  assert.equal(u.days.reduce((a, x) => a + x.usd, 0), 0);
});

// ---------- in the app: nothing unless switched on, and the reading rides on the page's snapshot ----------
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { Store } from '../src/store.js';

const appWith = (usage, sources) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-usage-'));
  const config = structuredClone({ ...DEFAULTS, home, pc: { ...DEFAULTS.pc, enabled: false }, gateway: { ...DEFAULTS.gateway, enabled: false }, claude: { ...DEFAULTS.claude, usage } });
  return { home, app: createApp({ config, store: new Store(), sources, secrets: { read: () => null, has: () => false } }) };
};

test('switched off, the app never asks, even with a reader at hand', async () => {
  let reads = 0; const { app, home } = appWith({ enabled: false }, { claudeUsage: async () => { reads++; return { usedUsd: 1 }; } });
  try { await app.start(); assert.equal(await app.claudeUsageTick(), false); assert.equal(reads, 0); assert.equal('claudeUsage' in app.snapshot(), false); }
  finally { await app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('switched on with no key saved, the app does not ask either', async () => {
  const { app, home } = appWith({ enabled: true }, {});
  try { await app.start(); assert.equal(await app.claudeUsageTick(), false); assert.equal('claudeUsage' in app.snapshot(), false); }
  finally { await app.stop(); rmSync(home, { recursive: true, force: true }); }
});

test('switched on, one read lands on the snapshot and a second tick inside the hour asks nothing', async () => {
  let reads = 0; const { app, home } = appWith({ enabled: true, creditUsd: 50 }, { claudeUsage: async () => { reads++; return { year: 2026, month: 12, daysInMonth: 31, creditUsd: 50, usedUsd: 3.5, days: [], by: [], asOf: 1 }; } });
  try {
    await app.start();
    assert.equal('claudeUsage' in app.snapshot(), false); // not before the first read
    assert.equal(await app.claudeUsageTick(), true);
    assert.equal(app.snapshot().claudeUsage.usedUsd, 3.5);
    assert.equal(await app.claudeUsageTick(), false); assert.equal(reads, 1);
  } finally { await app.stop(); rmSync(home, { recursive: true, force: true }); }
});

// ---------- typing the key: PowerShell writes the encrypted file itself, nothing is piped ----------
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { promptAndStore } from '../src/secrets.js';

test('the key prompt hands PowerShell the file path in an environment variable and pipes nothing', () => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-key-')); const calls = [];
  try {
    const run = (file, args, o) => { calls.push({ file, args, o }); writeFileSync(o.env.NETMON_SECRET_FILE, 'made-up-encrypted-text'); return { status: 0 }; };
    promptAndStore(home, 'claude-admin', '', { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, run, ask: 'key' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].o.stdio, 'inherit');
    assert.equal(calls[0].o.env.NETMON_SECRET_FILE, join(home, 'claude-admin.secret'));
    assert.equal(calls[0].args.join(' ').includes(home), false); // the path is never part of the command
    assert.match(calls[0].args.at(-1), /Read-Host -AsSecureString/);
    assert.ok(existsSync(join(home, 'claude-admin.secret')));
    // nothing typed, a failed run, and a run that wrote nothing are each said plainly
    assert.throws(() => promptAndStore(home, 'claude-admin', '', { platform: 'win32', env: {}, run: () => ({ status: 3 }), ask: 'key' }), /Nothing was typed/);
    assert.throws(() => promptAndStore(home, 'claude-admin', '', { platform: 'win32', env: {}, run: () => ({ status: 1 }), ask: 'key' }), /could not store/);
    assert.throws(() => promptAndStore(home, 'claude-admin', '', { platform: 'win32', env: {}, run: () => ({ status: 0 }), ask: 'key' }), /could not store/);
    // the router password takes the same road, and a prompt that fails leaves the saved one as it was
    writeFileSync(join(home, 'router-login.secret'), 'the-old-one');
    assert.throws(() => promptAndStore(home, 'router-login', 'admin', { platform: 'win32', env: {}, run: () => ({ status: 1 }) }), /could not store/);
    assert.throws(() => promptAndStore(home, 'router-login', 'admin', { platform: 'win32', env: {}, run: () => ({ status: 3 }) }), /Nothing was typed/);
    assert.equal(readFileSync(join(home, 'router-login.secret'), 'utf8'), 'the-old-one');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
