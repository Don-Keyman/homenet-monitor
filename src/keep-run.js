// The keeper's real run: its licence, its log, its handlers and its loop. Kept apart from bin/netmon.js so that a test can run it
// against a stand-in for the monitor. `scaleWait` and `pollMs` exist for tests only: bin/netmon.js never passes them.
import { join } from 'node:path';
import { appendFileSync } from 'node:fs';
import { runKeeper } from './keeper.js';
import { makeToken, isToken, writeLicence, licenceState, removeLicenceIf, runChild, waitUnlessAsked, logLine } from './keeper-files.js';
import { canConnect } from './net-probe.js';

/**
 * @param {object} o
 * @param {string} o.home  the data folder
 * @param {string} o.host  where to knock to see whether the page port is taken
 * @param {number} o.port
 * @param {string} o.script  the program the keeper starts (node runs it)
 * @param {string[]} [o.args]
 * @param {string} [o.cwd]
 */
export async function runKeep({ home, host, port, script, args = [], cwd, stdio, portBusy = () => canConnect(host, port, { ms: 1500 }), scaleWait = (ms) => ms, pollMs = 5000, exit = (code) => process.exit(code), words = (s) => s }) {
  const handed = isToken(process.env.NETMON_KEPT) ? process.env.NETMON_KEPT : null; // start --background wrote the licence already and handed the token over
  const token = handed || makeToken();
  const log = (line) => appendFileSync(join(home, 'netmon.err.log'), `${words(line)}\n`); // words: a command it names is written the way this copy is run
  const leave = (what) => { // an error nobody planned for: one line, the licence given up, and the keeper ends rather than sit there doing nothing
    logLine(home, `Home network monitor keeper: it hit an error it did not expect (${what}) and is ending.`);
    removeLicenceIf(home, token); exit(1);
  };
  process.on('uncaughtException', (x) => leave(x && x.name ? String(x.name).replace(/[^A-Za-z0-9]/g, '') : 'error'));
  process.on('unhandledRejection', () => leave('rejection'));
  if (!handed && !writeLicence(home, token)) { logLine(home, 'Home network monitor keeper: it could not write its record, so it ends.'); return 'no-licence'; }
  process.env.NETMON_KEPT = token; // the monitor it starts inherits it, and looks at the record before it starts anything (see start)
  const lost = () => { const s = licenceState(home, token); return s === 'mine' ? null : s; };
  try {
    return await runKeeper({
      startMonitor: () => runChild({ script, args, cwd, ...(stdio ? { stdio } : {}) }),
      portBusy, lost, log,
      sleep: (ms) => waitUnlessAsked(scaleWait(ms), { asked: lost, pollMs }),
    });
  } finally { removeLicenceIf(home, token); }
}
