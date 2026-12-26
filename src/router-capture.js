// netmon router-capture: one sign-in, one read and a sign-out, then the answer scrubbed and checked before anything is saved.
// Kept out of bin/netmon.js so that a test can call it. It saves only through the `write` it is given, and only text that
// the self-check found clean. The raw answer is never written anywhere.
import { RouterWebSource } from './sources/router-http.js';
import { scrubAppGet, leaks } from './scrub.js';
import { dialFrom, ownNetworks } from './config.js';
import { isRouterAddress } from './util.js';

export const RUNNING = 'The monitor is running and signed in to the router. Stop it first with netmon stop, then run this again.';
// Saving a login clears the count of refused tries, so a wrong password saved again gets two more: the router's own page comes first.
export const CHECK_FIRST = "Sign in to the router's own page in your browser with the same name and password, then sign out there. If that works, save them again with netmon router-login.";
export const LOCKED = 'The router has locked its sign-in page after wrong tries. Sign in to the router yourself once it lets you, then save the login again.';
/** What to do about the refusal the sign-in guard holds, from guard.state(), or null when it holds none. */
export const afterRefusal = (s) => (s.stopped === 'locked' ? LOCKED : s.refused ? `The router did not accept the last sign-in. ${CHECK_FIRST}` : s.stopped ? `The record of router sign-ins says to stop. ${CHECK_FIRST}` : null);
export const LEAK = 'Something private was still in the capture, so nothing was saved.';
const GUARD_WORDS = 'The record of router sign-ins says to wait or to stop, so nothing was sent.';
const FAILED = 'The capture did not work, so nothing was saved.';

/**
 * @param {object} o
 * @param {object} o.config
 * @param {() => string|null} o.getPassword
 * @param {object} o.guard  the sign-in guard (openGuard in the app, memoryGuard in tests)
 * @param {boolean} [o.monitorRunning]  true when the monitor is running with the web reader on
 * @param {() => Array} [o.networks]
 * @param {(host: string) => boolean} [o.houseAddress]
 * @param {(line: string) => void} o.print  every line it says
 * @param {(text: string) => void} o.write  the only way it saves anything
 * @param {(json: object) => {safe: object, dropped: Array}} [o.scrub]
 * @returns {Promise<{saved: boolean, why?: 'running'|'stopped'|'guard'|'failed'|'leak'}>}
 */
export async function captureRouter({ config, getPassword, guard, monitorRunning = false, networks = ownNetworks, houseAddress = isRouterAddress, print, write, scrub = scrubAppGet }) {
  if (monitorRunning) { print(RUNNING); return { saved: false, why: 'running' }; }
  const dial = dialFrom(config, { networks, houseAddress });
  if (dial.stop) { print(dial.stop); return { saved: false, why: 'stopped' }; }
  const may = guard.mayTry();
  if (!may.ok) {
    const refusal = afterRefusal(guard.state());
    print(may.note || (refusal ? `Nothing was sent. ${refusal}` : may.why === 'too-soon' ? 'The last sign-in was less than a minute ago. Wait a minute and run this again. Nothing was sent.' : GUARD_WORDS));
    return { saved: false, why: 'guard' };
  }

  const web = config.router.web;
  const reader = new RouterWebSource({ host: config.router.host, port: web.port, user: web.user, pin: web.pin || null, getPassword, guard, from: () => dial.from });
  let answer = null;
  try {
    // One sign-in, one read. A failure of either is the end: nothing is tried again.
    if (await reader.login()) answer = await reader.fetchOnce();
    else { print(GUARD_WORDS); return { saved: false, why: 'guard' }; }
  } catch (e) {
    print(String((e && e.message) || e).split('\n')[0]);
    if (e && e.kind === 'refused') print(CHECK_FIRST);
    answer = null;
  } finally {
    await reader.logout(); // does nothing when there is no sign-in to end
  }
  if (!answer) { print(FAILED); return { saved: false, why: 'failed' }; }

  let text; let raw; let left = 0;
  try {
    raw = JSON.stringify(answer);
    const { safe, dropped, leftOut } = scrub(answer);
    left = Number.isInteger(leftOut) && leftOut > 0 ? leftOut : 0;
    text = JSON.stringify({ safe, dropped, leftOut: left });
  } catch { print(FAILED); return { saved: false, why: 'failed' }; }
  let found;
  try { found = leaks(text, raw, [config.router.host, dial.from]); } catch { found = ['check']; }
  if (found.length) { print(LEAK); return { saved: false, why: 'leak' }; }
  try { write(text); } catch (e) { print(`The capture could not be saved: ${String((e && e.message) || e).split('\n')[0]}`); return { saved: false, why: 'failed' }; }
  if (left) print(`${left} ${left === 1 ? 'device was' : 'devices were'} left out of the capture (more than 254 devices, or the same device listed twice).`);
  print('Saved. It holds the router answer with every address, hardware address and name replaced by a made-up one.');
  return { saved: true };
}
