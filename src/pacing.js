// The one place that turns a reading interval into milliseconds for a timer.
// Node's setTimeout cannot hold more than 2,147,483,647 ms: above that it warns and fires after 1 ms, which would
// make a reader ask again the moment each read ends. So every interval has a ceiling of 2,147,483 seconds, the largest
// whole number of seconds a timer can hold (about 24 days), and every wait handed to a timer goes through guardWait().
// Every setting below the ceiling behaves exactly as it did before. Nothing here ever makes a reader faster than its own floor.

export const CEILING_SEC = 2147483;
export const CEILING_MS = CEILING_SEC * 1000;

/**
 * The interval in milliseconds for a reader whose floor is floorSec seconds.
 * Nothing readable, or below the floor: the floor. At or above the ceiling, or Infinity: the ceiling.
 * A fraction of a millisecond rounds up, so a wait is never shorter than the setting says.
 */
export function intervalMs(intervalSec, floorSec) {
  const sec = Number(intervalSec);
  if (Number.isNaN(sec) || sec < floorSec) return floorSec * 1000;
  if (sec >= CEILING_SEC) return CEILING_MS;
  return Math.ceil(sec * 1000);
}

/** A wait for a timer: a whole number of milliseconds (rounded up), never below floorMs, never above the ceiling. NaN is the floor. */
export function guardWait(ms, floorMs = 0) {
  const n = Number(ms);
  if (Number.isNaN(n)) return floorMs;
  return Math.min(CEILING_MS, Math.max(floorMs, Math.ceil(n)));
}
