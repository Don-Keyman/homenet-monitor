// "What was wrong then?": what the saved history says about the ten minutes around one moment. Pure: it reads rows
// already on this computer and asks nothing of the gateway or the router. The page puts the facts into words.
const MIN = 60e3;
const OUTAGE_MISSES = 10; // the same lines the internet report card draws: a minute with ten seconds of lost pings is an outage,
const SLOW_MS = 100; // and a minute that averaged 100 ms is slow
export const THEN_SPAN_MS = 5 * MIN; // looked at on each side of the moment

/**
 * @param {object} o
 * @param {number} o.at  the moment asked about
 * @param {Array<{ts, down, up}>} [o.ping]  one row a minute: down = pings answered, up = pings lost
 * @param {Array<{ts, down, up}>} [o.pingms]  one row a minute: down = average ms, up = slowest ms
 * @param {Array<{ts, down, up}>} [o.internet]  the house's traffic to the internet, bytes a second
 * @param {Array<{ts, down, up}>} [o.pc]  this computer's own traffic, the one device that is measured even when the router is not being read
 * @param {Array<{id, name, down, up}>} [o.top]  devices by their average traffic in the window
 * @param {Array<{ts, title}>} [o.events]
 * @param {number} [o.ranMin]  minutes of the window the monitor has any reading for
 * @returns {{at, from, to, verdict: 'not-running'|'no-pings'|'down'|'slow'|'shaky'|'fine', ping: null|object, use: null|object, pc: null|object, top: object[], events: object[]}}
 */
export function whatThen({ at, ping = [], pingms = [], internet = [], pc = [], top = [], events = [], ranMin = 0 }) {
  const from = at - THEN_SPAN_MS; const to = at + THEN_SPAN_MS;
  const inWin = (r) => r.ts >= from && r.ts <= to;
  const p = ping.filter((r) => inWin(r) && r.down + r.up > 0); const ms = pingms.filter(inWin);
  let pingOut = null;
  if (p.length) {
    const lost = p.reduce((a, r) => a + r.up, 0); const answered = p.reduce((a, r) => a + r.down, 0);
    const out = p.filter((r) => r.up >= OUTAGE_MISSES); const slow = ms.filter((r) => r.down >= SLOW_MS);
    const withMs = ms.filter((r) => r.down > 0);
    pingOut = {
      minutes: p.length, answered, lost,
      outFrom: out.length ? out[0].ts : null, outTo: out.length ? out[out.length - 1].ts + MIN : null, outLost: out.reduce((a, r) => a + r.up, 0),
      slowMin: slow.length, avgMs: withMs.length ? Math.round(withMs.reduce((a, r) => a + r.down, 0) / withMs.length) : null,
      worstAvgMs: ms.reduce((a, r) => Math.max(a, r.down || 0), 0), worstMs: ms.reduce((a, r) => Math.max(a, r.up || 0), 0),
    };
  }
  const net = internet.filter(inWin);
  const use = net.length ? {
    down: net.reduce((a, r) => a + r.down, 0) / net.length, up: net.reduce((a, r) => a + r.up, 0) / net.length,
    peakDown: net.reduce((a, r) => Math.max(a, r.down), 0), peakUp: net.reduce((a, r) => Math.max(a, r.up), 0),
  } : null;
  const own = pc.filter(inWin);
  const verdict = !pingOut ? (ranMin || net.length ? 'no-pings' : 'not-running')
    : pingOut.outFrom !== null ? 'down' : pingOut.slowMin ? 'slow' : pingOut.lost >= 3 ? 'shaky' : 'fine';
  return {
    at, from, to, verdict, ping: pingOut, use,
    pc: own.length ? { down: own.reduce((a, r) => a + r.down, 0) / own.length, up: own.reduce((a, r) => a + r.up, 0) / own.length } : null,
    top: top.filter((d) => d.down + d.up > 0).slice(0, 3),
    events: events.filter(inWin).sort((a, b) => a.ts - b.ts).slice(0, 5).map((e) => ({ ts: e.ts, title: String(e.title || '') })),
  };
}
