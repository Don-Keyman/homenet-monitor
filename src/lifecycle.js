// Starting and stopping the monitor, kept apart from bin/netmon.js so that tests can drive it with made-up parts.
// Start: the page port is bound first. Only when that worked does anything start that signs in to the router,
// so a port that is taken ends the run before the router has been touched.
// Stop: it runs once, however many stop signals arrive. The page stops taking connections and cuts the ones still open after
// a short grace, then the app stops (which signs out of the router and saves the history), then the process exits.
// A connection that is held open can delay the sign-out by the grace at most, and can never stop it.

const HARD_MS = 20000; // the grace (3 s) plus the longest the app's own stop can take (about 14 s), with room

/**
 * @param {{listen: () => Promise<number>, close: () => Promise<void>}} web  from createServer()
 * @param {{start: () => Promise<void>, stop: () => Promise<unknown>}} app
 * @param {object} [o]  for tests: exit (code) => void, setTimer, hardMs
 */
export function createLifecycle(web, app, { exit = (code) => process.exit(code), setTimer = setTimeout, hardMs = HARD_MS } = {}) {
  let starting = null; let winding = null; let leaving = null; let left = false;
  const leave = (code) => { if (left) return; left = true; exit(code); };

  // The page server closes, then the app stops, once. A start that is still going is waited for first, so nothing it
  // opens is left behind. Nothing here can end without the app's stop having been asked, short of the hard timer below.
  const wind = () => {
    winding ||= (async () => {
      try { await web.close(); } catch { /* closing anyway */ }
      if (starting) await starting.catch(() => {});
      try { await app.stop(); } catch (e) { console.error(`[netmon] stopping did not finish cleanly: ${e && e.message ? e.message : e}`); }
    })();
    return winding;
  };

  // The hard timer is started once, by the first stop or the first failed start, whichever comes first.
  let armed = false;
  const arm = (code) => {
    if (armed) return; armed = true;
    const t = setTimer(() => leave(code), hardMs); if (t && t.unref) t.unref();
  };

  const stop = (code = 0) => {
    if (!leaving) {
      arm(code);
      leaving = wind().then(() => leave(code));
    }
    return leaving;
  };

  return {
    /**
     * Binds the page port, then starts the app. A failed bind throws before the app starts. A failed start stops what it began, then
     * throws (with the hard timer running, so a stop that never ends still exits, with 1). A stop asked while the port was being
     * bound means the app is never started, and the answer is null.
     */
    async run() {
      const bound = await web.listen();
      if (winding) return null;
      starting = app.start();
      try { await starting; } catch (e) { arm(1); await wind(); throw e; }
      return bound;
    },
    stop,
  };
}
