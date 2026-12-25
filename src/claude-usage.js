// This month's Claude API use, read from Anthropic's own Usage and Cost report. Off unless switched on in the settings
// AND an admin key was typed on this computer (netmon claude-usage-key). It asks Anthropic, never the gateway or the
// router, at most once an hour, one request at a time. The key goes in one request header and nowhere else: not in an
// error, a log or the page.
// The report: https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api (in beta; amounts are in cents).
const BASE = 'https://api.anthropic.com';
const HEADERS = { 'anthropic-version': '2026-10-21', 'anthropic-beta': 'analytics-usage-cost-2026-08-24' };
const DAY = 86400e3;
const MAX_PAGES = 4;

/** "claude-opus-5-5" reads as "Claude Opus 5.5". A row with no model (a tool's own charge) reads as "Other". */
export function modelLabel(id) {
  if (!id || typeof id !== 'string') return 'Other';
  const words = []; let nums = [];
  for (const part of id.replace(/[^a-z0-9-]/gi, '').slice(0, 60).split('-').filter(Boolean)) {
    if (/^\d{1,2}$/.test(part)) nums.push(part);
    else if (!/^\d+$/.test(part)) { if (nums.length) { words.push(nums.join('.')); nums = []; } words.push(part[0].toUpperCase() + part.slice(1)); }
  }
  if (nums.length) words.push(nums.join('.'));
  return words.join(' ') || 'Other';
}

/** The month `now` falls in, by the UTC calendar (the report's days are UTC days), and the range to ask for. */
export function monthRange(now) {
  const d = new Date(now); const y = d.getUTCFullYear(); const m = d.getUTCMonth();
  const from = Date.UTC(y, m, 1); const today = d.getUTCDate();
  return { year: y, month: m + 1, today, daysInMonth: new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), from, to: from + today * DAY };
}

const cents = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const round2 = (n) => Math.round(n * 100) / 100;

/** Turns the report's rows into what the page's card draws. Pure: no clock, no network. */
export function shapeUsage({ costRows = [], usageRows = [], range, creditUsd = 0, limitUsd = 0, asOf }) {
  const perDay = new Array(range.today).fill(0); const perModel = new Map();
  for (const r of costRows) {
    const c = cents(r && r.cost && r.cost.amount); if (!c) continue;
    const i = Math.floor((Date.parse(r.starting_at) - range.from) / DAY);
    if (i >= 0 && i < perDay.length) perDay[i] += c;
    const label = modelLabel(r.group && r.group.model); perModel.set(label, (perModel.get(label) || 0) + c);
  }
  const ranked = [...perModel].sort((a, b) => b[1] - a[1]);
  const by = ranked.slice(0, 5).map(([label, c]) => ({ label, usd: round2(c / 100) }));
  const rest = ranked.slice(5).reduce((a, x) => a + x[1], 0);
  if (rest > 0) by.push({ label: 'Everything else', usd: round2(rest / 100) });
  let tin = 0; let tout = 0;
  for (const r of usageRows) {
    const u = (r && r.usage) || {};
    tin += cents(u.uncached_input_tokens) + cents(u.cache_read_input_tokens);
    for (const v of Object.values(u.cache_creation || {})) tin += cents(v);
    tout += cents(u.output_tokens);
  }
  const out = {
    year: range.year, month: range.month, daysInMonth: range.daysInMonth, creditUsd: Math.max(0, Number(creditUsd) || 0),
    usedUsd: round2(perDay.reduce((a, x) => a + x, 0) / 100), days: perDay.map((c, i) => ({ day: i + 1, usd: round2(c / 100) })), by, asOf,
  };
  if (Number(limitUsd) > 0) out.limitUsd = Number(limitUsd); // the Console's monthly spend limit; the card measures against it instead of a credit
  if (usageRows.length) out.tokens = { in: tin, out: tout };
  return out;
}

class UsageError extends Error { constructor(message, refused = false) { super(message); this.refused = refused; } }

async function pages(fetchFn, url, key, timeoutMs) {
  const rows = []; let refreshed = null; let page = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const u = new URL(url); if (page) u.searchParams.set('page', page);
    let res;
    try { res = await fetchFn(u, { method: 'GET', headers: { ...HEADERS, 'x-api-key': key }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
    catch { throw new UsageError('Anthropic did not answer.'); }
    if (res.status === 401 || res.status === 403) throw new UsageError('Anthropic refused the admin key.', true);
    if (!res.ok) throw new UsageError(`Anthropic answered with an error (${Number(res.status) || 0}).`);
    let body; try { body = await res.json(); } catch { throw new UsageError('Anthropic sent an answer that could not be read.'); }
    if (!body || !Array.isArray(body.data)) throw new UsageError('Anthropic sent an answer that could not be read.');
    rows.push(...body.data); if (body.data_refreshed_at) refreshed = body.data_refreshed_at;
    if (!body.has_more || typeof body.next_page !== 'string' || !body.next_page) break;
    page = body.next_page;
  }
  return { rows, refreshed };
}

/**
 * One read: this month's cost by day and model, then the month's token count. Two requests, one after the other.
 * @returns the card's reading, or null when Anthropic has no figures ready yet (which is not the same as nothing spent).
 * `fetch` and `base` are there so a test asks a made-up service.
 */
export async function readClaudeUsage({ key, now = Date.now(), creditUsd = 0, limitUsd = 0, fetch: fetchFn = globalThis.fetch, base = BASE, timeoutMs = 20000 }) {
  if (!key || typeof key !== 'string') throw new UsageError('No admin key is saved.', true);
  const range = monthRange(now);
  const q = (path, extra) => {
    const u = new URL(path, base);
    u.searchParams.set('starting_at', new Date(range.from).toISOString()); u.searchParams.set('ending_at', new Date(range.to).toISOString());
    for (const [k, v] of extra) u.searchParams.append(k, v);
    return u;
  };
  const cost = await pages(fetchFn, q('/v1/organizations/analytics/cost', [['time_bucket_width', '1d'], ['group_by[]', 'model'], ['order_by', 'time'], ['order', 'asc'], ['limit', '1000']]), key, timeoutMs);
  if (!cost.rows.length && !cost.refreshed) return null;
  let usage = { rows: [] };
  try { usage = await pages(fetchFn, q('/v1/organizations/analytics/usage', []), key, timeoutMs); } catch (e) { if (e.refused) throw e; /* the card does without the token line */ }
  const asOf = Date.parse(cost.refreshed) || now;
  return shapeUsage({ costRows: cost.rows, usageRows: usage.rows, range, creditUsd, limitUsd, asOf });
}

/**
 * Keeps the latest reading and decides when to ask again: at most once every `everyMs` (never under an hour), one read
 * at a time, twice as long after each failure (up to a day), and never again after a refused key until the monitor
 * restarts or a new key is typed.
 */
export function createUsageKeeper({ read, now = Date.now, everyMs = 3600e3 }) {
  const every = Math.max(3600e3, Number(everyMs) || 3600e3);
  let latest = null; let next = 0; let busy = false; let fails = 0; let refused = false; let note = null;
  return {
    latest: () => latest,
    state: () => ({ refused, note, next }),
    async tick() {
      if (busy || refused || now() < next) return false;
      busy = true; next = now() + every;
      try { const r = await read(); if (r) latest = r; fails = 0; note = r ? null : 'Anthropic has no figures ready yet.'; }
      catch (e) {
        fails++; refused = Boolean(e && e.refused); note = e instanceof UsageError ? e.message : 'The read failed.';
        next = now() + Math.min(DAY, every * 2 ** Math.min(fails, 5));
      } finally { busy = false; }
      return true;
    },
  };
}
