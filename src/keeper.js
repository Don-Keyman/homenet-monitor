// The keeper: the small hidden process that `netmon start --background` starts. It starts the monitor, waits for it to end and
// decides what to do. It does nothing else: no router, no gateway, no secrets, no page (the one look it takes is a port check on this computer).
// A stop that was asked for stays stopped: exit code 0 from the monitor, or the loss of the keeper's licence (keeper.json gone, or held by a newer keeper), ends the keeper.
// Any other ending is unexpected and the monitor is started again after a wait.
// The deciding part is kept apart from the real process so that tests can drive it with a made-up clock, start and log.

const MINUTE = 60e3;
// The gateway reader backs off to 5 minutes after slow or failed answers and keeps that in memory only, so a restart is never sooner than that.
export const MIN_WAIT_MS = 5 * MINUTE;
export const WAITS_MS = [5, 5, 10, 15, 15].map((m) => m * MINUTE); // before the first restart, then each one after
export const MAX_RESTARTS = WAITS_MS.length;
export const STEADY_MS = 60 * MINUTE; // a run that stayed up this long clears the count

/**
 * What to do after one run of the monitor ended. No clock, no files, nothing started.
 * @param {{restarts: number}} state  unexpected endings counted so far
 * @param {{code?: number|null, signal?: string|null, failed?: boolean}} ending  how the run ended; failed is a start that threw or a try that was not made
 * @param {number} ranMs  how long the run lasted
 * @returns {{action: 'stop'} | {action: 'wait', waitMs: number, restarts: number} | {action: 'give-up', restarts: number}}
 */
export function decide(state, ending, ranMs) {
  if (!ending.failed && !ending.signal && ending.code === 0) return { action: 'stop' };
  const before = ranMs >= STEADY_MS ? 0 : state.restarts;
  if (before >= MAX_RESTARTS) return { action: 'give-up', restarts: before };
  return { action: 'wait', waitMs: Math.max(MIN_WAIT_MS, WAITS_MS[before]), restarts: before + 1 };
}

const minutes = (ms) => { const m = ms / MINUTE; return `${m} minute${m === 1 ? '' : 's'}`; };
const times = (n) => (n === 1 ? 'once' : `${n} times`);
/** Windows reports a process ended from outside as 4294967295; shown as the signed number it is, -1. */
const signed = (c) => { const n = Number(c); return n > 2147483647 ? n - 4294967296 : n; };
const how = (e) => (e.failed ? 'did not start' : e.signal ? `was ended by signal ${String(e.signal).replace(/[^A-Za-z0-9]/g, '')}` : `ended with exit code ${signed(e.code)}`);

/**
 * Runs the keeper until it is told to stop or gives up. Resolves to 'stopped', 'told-to-stop', 'replaced' or 'gave-up'.
 * @param {object} o
 * @param {() => Promise<{code: number|null, signal: string|null}>} o.startMonitor  starts the monitor and resolves when it has ended
 * @param {() => Promise<boolean>} o.portBusy  true when something already answers on the page port
 * @param {() => null|'gone'|'other'} [o.lost]  null while the keeper holds its licence; 'gone' when it was taken away (a stop), 'other' when a newer keeper holds it. Looked at before every start and after every wait
 * @param {(line: string) => void} o.log  writes one line; a throw is ignored
 * @param {() => number} [o.now]
 * @param {(ms: number) => Promise<void>} o.sleep  may return early; the keeper then looks at its licence
 */
export async function runKeeper({ startMonitor, portBusy, lost = () => null, log, now = Date.now, sleep }) {
  const say = (text) => { try { log(`${new Date(now()).toISOString()} ${text}`); } catch { /* the line is lost; the keeper goes on */ } };
  const asked = () => { try { return lost() || null; } catch { return null; } };
  const leaves = (why) => {
    if (why === 'other') { say('Home network monitor keeper: a newer keeper took over, so this one ends and starts nothing.'); return 'replaced'; }
    say('Home network monitor keeper: it was told to stop, so the monitor is not started again.'); return 'told-to-stop';
  };
  const state = { restarts: 0, ended: 0, skipped: 0 };
  let tryNow = true; // the first start is at once; every later one follows a wait
  for (;;) {
    { const w = asked(); if (w) return leaves(w); }
    let ending; let ranMs = 0;
    let busy = false;
    if (!tryNow) { try { busy = await portBusy(); } catch { busy = false; } }
    { const w = asked(); if (w) return leaves(w); }
    if (busy) ending = { failed: true, busy: true };
    else {
      const began = now();
      try { ending = await startMonitor(); } catch { ending = { failed: true }; }
      if (!ending || typeof ending !== 'object') ending = { failed: true };
      ranMs = Math.max(0, now() - began);
    }
    tryNow = false;
    const d = decide(state, ending, ranMs);
    if (d.action === 'stop') return 'stopped'; // a clean end writes no line, whatever the licence says
    { const w = asked(); if (w) return leaves(w); }
    if (ranMs >= STEADY_MS) { state.ended = 0; state.skipped = 0; }
    if (ending.busy) state.skipped += 1; else state.ended += 1;
    if (d.action === 'give-up') {
      const parts = [];
      if (state.ended) parts.push(`the monitor ended unexpectedly ${times(state.ended)}`);
      if (state.skipped) parts.push(`${times(state.skipped)} something already answered on the page port, so no second monitor was started`);
      say(`Home network monitor keeper: giving up after ${parts.join(' and ')}. The monitor is not started again. Run netmon start --background to try again.`);
      return 'gave-up';
    }
    state.restarts = d.restarts;
    say(ending.busy
      ? `Home network monitor: something already answers on the page port, so it was not started again. Trying again in ${minutes(d.waitMs)} (try ${d.restarts} of ${MAX_RESTARTS}).`
      : `Home network monitor ${how(ending)}. Starting it again in ${minutes(d.waitMs)} (restart ${d.restarts} of ${MAX_RESTARTS}).`);
    await sleep(d.waitMs); // a plain timer, or one that returns early when the licence is lost
  }
}
