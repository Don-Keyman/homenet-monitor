// What the monitor itself costs the computer it runs on: memory, processor share and history on disk; and how busy that computer is in all.
import { statSync } from 'node:fs';
import { availableParallelism, cpus } from 'node:os';

// Every core's time so far, idle and in all. irq is left out: on Windows it is already counted in sys.
const allCores = () => cpus().reduce((a, { times: t }) => ({ idle: a.idle + t.idle, total: a.total + t.idle + t.user + t.nice + t.sys }), { idle: 0, total: 0 });

/**
 * @param {{now?: () => number, cores?: number, files?: string[], keepDays?: number, usage?: () => {user: number, system: number}, rss?: () => number, machine?: () => {idle: number, total: number}}} o
 */
export function createFootprint({ now = Date.now, cores = availableParallelism(), files = [], keepDays = null, usage = () => process.cpuUsage(), rss = () => process.memoryUsage.rss(), machine = allCores } = {}) {
  const own = []; const probe = []; let probeMem = null; let started = null; let was = null; const busy = [];
  // Processor time used between the oldest and newest reading, as a share of every core together.
  const share = (ring) => {
    if (ring.length < 2) return null;
    const a = ring[0]; const b = ring[ring.length - 1]; const dt = b.t - a.t;
    return dt > 0 ? Math.max(0, (b.ms - a.ms) / dt / cores * 100) : null;
  };
  return {
    start() { started = now(); this.tick(); },
    /** Called every 10 seconds: about a minute of the app's own processor time is kept, and two minutes of how busy the whole computer was. */
    tick() {
      const t = now(); const u = usage(); own.push({ t, ms: (u.user + u.system) / 1000 }); if (own.length > 7) own.shift();
      const c = machine(); const last = was; was = c; if (!last || !(c.total > last.total)) return;
      // The monitor's own share is of the same ten seconds: the app since the last tick, and the reader since its last report from before that.
      // With nothing newer from it, its last two reports: its share as last known, not none.
      const reader = probe.slice(Math.max(0, Math.min(probe.length - 2, probe.findLastIndex((p) => p.t <= own[own.length - 2].t))));
      busy.push({ ts: t, pc: Math.min(100, Math.max(0, 100 * (1 - (c.idle - last.idle) / (c.total - last.total)))), own: (share(own.slice(-2)) || 0) + (share(reader) || 0) }); if (busy.length > 13) busy.shift();
    },
    /** How busy the whole computer was over each of the last ten-second stretches, and how much of that was the monitor, in percent of every core together. */
    busy: () => busy.slice(),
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
