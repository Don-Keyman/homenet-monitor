// One plain line for an error on something the monitor keeps open for long (a listener, a program it started, a connection).
// Each such thing makes its own, so the same thing says it at most once a minute and a repeating error cannot fill the log.
// The line holds the error's short code at most (for example EADDRINUSE), never its message, which can carry an address or a path.

const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

/**
 * @param {{log?: (line: string) => void, now?: () => number, everyMs?: number}} [o]
 * @returns {(what: string, err: unknown, then?: string) => boolean}  true when a line was written, false when it was held back
 */
export function makeErrorLog({ log = (line) => console.error(line), now = Date.now, everyMs = 60e3 } = {}) {
  let last = null; let held = 0;
  return (what, err, then = '') => {
    const t = now();
    if (last !== null && t >= last && t - last < everyMs) { held++; return false; }
    const code = err && typeof err.code === 'string' && SAFE_CODE.test(err.code) ? ` (${err.code})` : '';
    const more = held ? ` ${held} more like it came since the last line.` : '';
    last = t; held = 0;
    log(`[netmon] ${what} had an error${code}.${then ? ` ${then}` : ''}${more}`);
    return true;
  };
}
