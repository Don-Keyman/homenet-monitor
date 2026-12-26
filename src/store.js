// History on disk, in one SQLite file, using the database that ships inside Node (no install).
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { dayKey } from './alerts.js';

let DatabaseSync;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch {
  process.stderr.write(`This needs Node.js 22.13 or newer, and this computer has ${process.versions.node}. Get it from https://nodejs.org and try again.\n`);
  process.exit(1);
}

export class Store {
  /** @param {string} file path of the database file, or ':memory:' for tests and the demo */
  constructor(file = ':memory:') {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (mac TEXT PRIMARY KEY, first_seen INTEGER, last_seen INTEGER, info TEXT);
      CREATE TABLE IF NOT EXISTS names (id TEXT PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, ts INTEGER, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
      CREATE INDEX IF NOT EXISTS events_device ON events (json_extract(body, '$.device'), COALESCE(json_extract(body, '$.unverified'), 0), ts);
      CREATE TABLE IF NOT EXISTS samples (ts INTEGER, link TEXT, down REAL, up REAL, PRIMARY KEY (ts, link));
      CREATE TABLE IF NOT EXISTS usage (day TEXT, id TEXT, down REAL, up REAL, PRIMARY KEY (day, id));
    `);
    this.renameOld(file);
    this.q = {
      kvGet: this.db.prepare('SELECT v FROM kv WHERE k = ?'),
      kvSet: this.db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
      devAll: this.db.prepare('SELECT mac, first_seen, last_seen, info FROM devices'),
      devPut: this.db.prepare(`INSERT INTO devices (mac, first_seen, last_seen, info) VALUES (?, ?, ?, ?)
        ON CONFLICT(mac) DO UPDATE SET last_seen = excluded.last_seen, info = excluded.info`),
      nameAll: this.db.prepare('SELECT id, name FROM names'),
      namePut: this.db.prepare('INSERT INTO names (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name'),
      nameDel: this.db.prepare('DELETE FROM names WHERE id = ?'),
      evPut: this.db.prepare('INSERT OR REPLACE INTO events (id, ts, body) VALUES (?, ?, ?)'),
      evRecent: this.db.prepare('SELECT body FROM events ORDER BY ts DESC LIMIT ?'),
      evBelieved: this.db.prepare("SELECT body FROM events WHERE COALESCE(json_extract(body, '$.unverified'), 0) != 1 ORDER BY ts DESC, rowid DESC LIMIT ?"),
      evUnverified: this.db.prepare("SELECT body FROM events WHERE json_extract(body, '$.unverified') = 1 ORDER BY ts DESC, rowid DESC LIMIT ?"),
      evDevBelieved: this.db.prepare("SELECT body FROM events WHERE ts >= ? AND json_extract(body, '$.device') = ? AND COALESCE(json_extract(body, '$.unverified'), 0) = 0 ORDER BY ts DESC, rowid DESC LIMIT ?"),
      evDevUnverified: this.db.prepare("SELECT body FROM events WHERE ts >= ? AND json_extract(body, '$.device') = ? AND COALESCE(json_extract(body, '$.unverified'), 0) = 1 ORDER BY ts DESC, rowid DESC LIMIT ?"),
      evSince: this.db.prepare('SELECT body FROM events WHERE ts >= ? ORDER BY ts DESC LIMIT ?'),
      evWifi: this.db.prepare("SELECT body FROM events WHERE ts >= ? AND json_extract(body, '$.kind') IN ('wifi-join', 'wifi-leave') ORDER BY ts DESC LIMIT ?"),
      evRange: this.db.prepare('SELECT body FROM events WHERE ts >= ? AND ts <= ? ORDER BY ts LIMIT ?'),
      devTop: this.db.prepare("SELECT substr(link, 5) AS id, AVG(down) AS down, AVG(up) AS up FROM samples WHERE link LIKE 'dev:%' AND ts >= ? AND ts <= ? GROUP BY link ORDER BY AVG(down) + AVG(up) DESC LIMIT ?"),
      sampPut: this.db.prepare('INSERT OR REPLACE INTO samples (ts, link, down, up) VALUES (?, ?, ?, ?)'),
      ranMin: this.db.prepare("SELECT DISTINCT (ts / 60000) * 60000 AS ts FROM samples WHERE link IN ('internet', 'pc', 'router', 'gwwifi') AND ts >= ? AND ts <= ? ORDER BY ts"),
      sampRange: this.db.prepare('SELECT ts, down, up FROM samples WHERE link = ? AND ts >= ? AND ts <= ? ORDER BY ts'),
      usePut: this.db.prepare('INSERT OR REPLACE INTO usage (day, id, down, up) VALUES (?, ?, ?, ?)'),
      useDay: this.db.prepare('SELECT id, down, up FROM usage WHERE day = ?'),
      useRange: this.db.prepare('SELECT day, id, down, up FROM usage WHERE day >= ? ORDER BY day'),
      prune1: this.db.prepare('DELETE FROM samples WHERE ts < ?'),
      prune2: this.db.prepare('DELETE FROM events WHERE ts < ?'),
      prune3: this.db.prepare('DELETE FROM devices WHERE last_seen < ?'),
      prune4: this.db.prepare('DELETE FROM usage WHERE day < ?'),
      // each day's own rows: totals:2026-01-31, liveLog:..., gatewayNew:...
      prune5: this.db.prepare("DELETE FROM kv WHERE substr(k, 1, instr(k, ':')) IN ('totals:', 'liveLog:', 'gatewayNew:') AND substr(k, instr(k, ':') + 1) < ?"),
      dayCount: this.db.prepare("SELECT COUNT(*) AS n FROM kv WHERE k > 'totals:' || ? AND k < 'totals;'"),
      newestDev: this.db.prepare('SELECT MAX(last_seen) AS t FROM devices'),
    };
  }
  /**
   * History saved before the names in it were changed ("asus" to "router") is renamed in place, once. Nothing is
   * dropped: every row keeps its time and its numbers. A copy of the file as it was is left beside it first (history.db.before-rename),
   * and if that copy cannot be made the history is left exactly as it was and this is tried again at the next start.
   */
  renameOld(file) {
    if (this.db.prepare('PRAGMA user_version').get().user_version >= 1) return;
    const has = (table) => Boolean(this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
    const old = has('samples') || has('events') || has('kv') || has('devices') || has('usage') || has('names');
    if (old && file !== ':memory:') {
      const copy = `${file}.before-rename`;
      if (!existsSync(copy)) { try { this.db.prepare('VACUUM INTO ?').run(copy); } catch { return; } }
    }
    this.db.exec(`
      BEGIN;
      UPDATE samples SET link = 'router' WHERE link = 'asus';
      UPDATE events SET body = json_set(body, '$.source', 'router') WHERE json_extract(body, '$.source') = 'asus';
      UPDATE devices SET info = json_set(info, '$.via', 'router') WHERE json_valid(info) AND json_extract(info, '$.via') = 'asus';
      UPDATE OR REPLACE kv SET k = 'routerBands' WHERE k = 'asusBands';
      UPDATE OR REPLACE kv SET k = 'heardOnRouter' WHERE k = 'heardUpstairs';
      PRAGMA user_version = 1;
      COMMIT;
    `);
  }

  get(key, fallback = null) { const r = this.q.kvGet.get(key); return r ? JSON.parse(r.v) : fallback; }
  set(key, value) { this.q.kvSet.run(key, JSON.stringify(value)); }

  devices() { return this.q.devAll.all().map((r) => ({ mac: r.mac, firstSeen: r.first_seen, lastSeen: r.last_seen, ...JSON.parse(r.info || '{}') })); }
  putDevice(d) { this.q.devPut.run(d.mac, d.firstSeen, d.lastSeen, JSON.stringify({ hostname: d.hostname || null, routerName: d.routerName || null, baseline: Boolean(d.baseline), via: d.via === 'gateway' || d.via === 'router' ? d.via : null })); }

  names() { return new Map(this.q.nameAll.all().map((r) => [r.id, r.name])); }
  setName(id, name) { if (name) this.q.namePut.run(id, name); else this.q.nameDel.run(id); }

  putEvent(e) { this.q.evPut.run(e.id, e.ts || 0, JSON.stringify(e)); }
  recentEvents(limit = 200) { return this.q.evRecent.all(limit).map((r) => JSON.parse(r.body)); }
  /** The newest events that can be believed and the newest unmarked-as-live-log ones kept apart, so a flood of the second kind cannot push out the first. */
  recentEventsSplit(believed = 300, unverified = 100) {
    return [...this.q.evBelieved.all(believed), ...this.q.evUnverified.all(unverified)].map((r) => JSON.parse(r.body));
  }
  /** One device's newest events since `ts`, chosen in the query. Believed and unverified ones are counted apart, so a flood of the second kind cannot push out the first. */
  eventsForDevice(id, ts, believed = 20, unverified = 3) {
    return [...this.q.evDevBelieved.all(ts, id, believed), ...this.q.evDevUnverified.all(ts, id, unverified)].map((r) => JSON.parse(r.body)).sort((a, b) => b.ts - a.ts);
  }
  /** The Wi-Fi joins and leaves since `ts`, newest first, for the drop-off list. */
  wifiEventsSince(ts, limit = 20000) { return this.q.evWifi.all(ts, limit).map((r) => JSON.parse(r.body)); }
  eventsSince(ts, limit = 1000) { return this.q.evSince.all(ts, limit).map((r) => JSON.parse(r.body)); }

  putSample(ts, link, down, up) { this.q.sampPut.run(ts, link, down || 0, up || 0); }
  samples(link, from, to) { return this.q.sampRange.all(link, from, to); }
  /** The minutes in the stretch that have a saved step for any of the four links, one row each ({ ts } is the start of the minute). Read-only. */
  eventsBetween(from, to, limit = 50) { return this.q.evRange.all(from, to, limit).map((r) => JSON.parse(r.body)); }
  /** The devices that moved the most between two times, by the average of their saved minutes. */
  busiest(from, to, limit = 3) { return this.q.devTop.all(from, to, limit); }
  ranMinutes(from, to) { return this.q.ranMin.all(from, to); }

  /** How many of the last keepDays days, today among them, have something saved. A day the monitor ran keeps one row of totals; a day it was off has none. */
  daysKept(keepDays, now = Date.now()) { const d = new Date(now); d.setHours(12); d.setDate(d.getDate() - keepDays); return this.q.dayCount.get(dayKey(d.getTime())).n; } // by the calendar: a day is 23 or 25 hours long when the clocks change
  putUsage(day, id, down, up) { this.q.usePut.run(day, id, down, up); }
  usage(day) { return new Map(this.q.useDay.all(day).map((r) => [r.id, { down: r.down, up: r.up }])); }
  usageSince(day) { return this.q.useRange.all(day); }

  /** Runs several writes as one: all of them land, or none do, and the disk is touched once. */
  tx(fn) {
    if (this.inTx) return fn(); // already inside one: part of it
    this.db.exec('BEGIN'); this.inTx = true;
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; } finally { this.inTx = false; }
  }

  prune(keepDays, now = Date.now()) { const cut = now - keepDays * 86400e3; this.q.prune1.run(cut); this.q.prune2.run(cut);
    const day = dayKey(cut); this.q.prune4.run(day); this.q.prune5.run(day);
    // Devices go after 30 days unseen, counted back from the last time the app saw anything: last_seen only moves while the
    // app runs, so after weeks switched off nothing known is forgotten.
    const newest = this.q.newestDev.get().t;
    if (newest) this.q.prune3.run(newest - 30 * 86400e3);
  }
  close() { this.db.close(); }
}
