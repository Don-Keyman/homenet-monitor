// The monitor's run, with what it does when a keeper started it (a token in NETMON_KEPT). Kept apart from bin/netmon.js so that a test can run it.
// - Once the page port is bound, and before the app starts, it reads keeper.json: gone or another token means a stop was typed just before, or a
//   newer keeper took over, so it closes the page and exits with code 0 without starting anything.
// - A stop that was asked for (the page's stop, Ctrl+C, a stop signal) removes keeper.json whatever token it holds: stop means stop for good.
// - Once a minute it looks at keeper.json. If it no longer holds it, it stops itself in the same orderly way, exit code 0, and leaves the file alone
//   (when another keeper holds it, that keeper goes on). `lookMs` exists for tests only: bin/netmon.js never passes it.
import { createLifecycle } from './lifecycle.js';
import { licenceState, removeLicence, watchLicence } from './keeper-files.js';

export const LOOK_MS = 60e3;
export const RESTART_CODE = 75; // not 0, so the keeper starts the monitor again after its usual wait

/**
 * @param {object} o
 * @param {object} o.app  has start(), stop() and mode
 * @param {(onStop: () => void) => {listen: Function, close: Function}} o.buildWeb  makes the page server, given what its stop button calls
 * @param {string} o.home  the data folder
 * @param {string|null} o.token  the keeper's token, or null for a plain monitor
 */
export function keptRun({ app, buildWeb, home, token, lookMs = LOOK_MS, exit }) {
  let heardEarly = false; let life = null;
  const asked = () => { if (token && app.mode !== 'demo') removeLicence(home); return life.stop(); };
  const guarded = { start: async () => { if (token && licenceState(home, token) !== 'mine') { heardEarly = true; life.stop(); return undefined; } return app.start(); }, stop: () => app.stop() };
  life = createLifecycle(buildWeb(() => asked()), guarded, exit ? { exit } : {});
  // A kept monitor can ask to be started again (a new copy of the program was put in): an orderly stop that keeps the keeper's record.
  if (token && app.mode !== 'demo') app.restart = () => life.stop(RESTART_CODE);
  // Stop signals are taken before anything starts, so one that comes while the app is still starting is answered by the lifecycle.
  process.on('SIGINT', () => asked()); process.on('SIGTERM', () => asked());
  return {
    /** Resolves to the bound port, or null when the run was stopped before it began. */
    async run() {
      const bound = await life.run();
      if (bound === null || heardEarly) return null;
      if (token && app.mode !== 'demo') watchLicence(home, token, () => { life.stop(); }, { everyMs: lookMs });
      return bound;
    },
  };
}
