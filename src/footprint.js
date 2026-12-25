// What the monitor itself costs the computer it runs on: memory, processor share and history on disk.
import { statSync } from 'node:fs';
import { availableParallelism } from 'node:os';

/**
 * @param {{now?: () => number, cores?: number, files?: string[], keepDays?: number, usage?: () => {user: number, system: number}, rss?: () => number}} o
 */
export function createFootprint({ now = Date.now, cores = availableParallelism(), files = [], keepDays = null, usage = () => process.cpuUsage(), rss = () => process.memoryUsage.rss() } = {}) {
  const own = []; const probe = []; let probeMem = null; let started = null;
  // Processor time used between the oldest and newest reading, as a share of every core together.
  const share = (ring) => {
    if (ring.length < 2) return null;
    const a = ring[0]; const b = ring[ring.length - 1]; const dt = b.t - a.t;
    return dt > 0 ? Math.max(0, (b.ms - a.ms) / dt / cores * 100) : null;
  };
  return {
    start() { started = now(); this.tick(); },
    /** Called every 10 seconds: about a minute of the app's own processor time is kept. */
    tick() { const u = usage(); own.push({ t: now(), ms: (u.user + u.system) / 1000 }); if (own.length > 7) own.shift(); },
    /** The Windows reader reports its own memory and processor time with every sample. */
    onProbe(self, ts) {
      if (!self || !(self.cpuMs >= 0)) return;
      if (probe.length && self.cpuMs < probe[probe.length - 1].ms) probe.length = 0; // the reader was restarted
      probe.push({ t: ts || now(), ms: self.cpuMs }); if (probe.length > 13) probe.shift();
      probeMem = self.ws > 0 ? self.ws : null;
    },
    read() {
      const a = share(own); const b = share(probe); const app = rss();
      let disk = 0; for (const f of files) { try { disk += statSync(f).size; } catch { /* not written yet */ } }
      return { since: started, memBytes: app + (probeMem || 0), appBytes: app, readerBytes: probeMem, cpuPct: a == null && b == null ? null : (a || 0) + (b || 0), cores, diskBytes: disk, keepDays };
    },
  };
}
