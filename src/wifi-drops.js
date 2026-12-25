// Devices that keep dropping off Wi-Fi: counted from the Wi-Fi join and leave events the monitor already keeps.
// Pure: it reads a list of events and asks nothing of the router.

const MIN = 60e3;
export const BACK_MS = 5 * MIN; // left and back inside this long is a drop-off; longer is a device that went away
export const MOVE_MS = 10e3; // a leave this close to a join on another band is a change of band, not a drop-off
export const BURST_MS = 10 * MIN; // leaves of one device inside this long are kept as one event with a count
export const KEEPS = 3; // this many drop-offs in the stretch puts a device on the list
const MAX_DEVICES = 20; const MAX_TIMES = 10;

/**
 * @param {Array<{ts: number, kind: string, device: string, count?: number, band?: string, detail?: string}>} events  any order; only wifi-join and wifi-leave with a device are used
 * @returns {null | {from, to, devices: Array<{id, drops, last, times: number[]}>}}  null when no Wi-Fi join or leave was heard at all;
 *   devices with KEEPS drop-offs or more, the most first; times are the latest ones, newest first
 */
export function wifiDrops(events, { from, to }) {
  const by = new Map();
  for (const e of events || []) {
    if (!e || !e.device || (e.kind !== 'wifi-join' && e.kind !== 'wifi-leave') || !(e.ts >= from && e.ts <= to)) continue;
    if (!by.has(e.device)) by.set(e.device, []);
    by.get(e.device).push(e);
  }
  if (!by.size) return null;
  const devices = [];
  for (const [id, list] of by) {
    list.sort((a, b) => a.ts - b.ts);
    let drops = 0; const times = []; let band = null; let joinedAt = -Infinity;
    list.forEach((e, i) => {
      if (e.kind === 'wifi-join') { band = e.band || band; joinedAt = e.ts; return; }
      if (/leaving|has left/i.test(e.detail || '')) return; // the device chose to leave (a phone going to sleep does this all day): not a drop-off
      const n = Math.max(1, Number(e.count) || 1);
      const next = list.slice(i + 1).find((x) => x.kind === 'wifi-join');
      const gap = next ? next.ts - e.ts : Infinity;
      // A join just before the leave, or a join on another band just after it: the device changed band and was never off.
      const moved = n === 1 && (e.ts - joinedAt <= MOVE_MS || (gap <= MOVE_MS && band && next.band && next.band !== band));
      if (moved) return;
      // Every leave of a burst but the last was followed by another leave, so the device came back in between. The last one counts when a join follows.
      const got = n - 1 + (gap <= (n > 1 ? BURST_MS : 0) + BACK_MS ? 1 : 0);
      if (got) { drops += got; times.push(e.ts); }
    });
    if (drops >= KEEPS) devices.push({ id, drops, last: times[times.length - 1], times: times.slice(-MAX_TIMES).reverse() });
  }
  devices.sort((a, b) => b.drops - a.drops || b.last - a.last);
  return { from, to, devices: devices.slice(0, MAX_DEVICES) };
}
