// The end time of a router release (netmon router-release) kept in a small file in the data folder, so that a monitor started
// again keeps off the router's admin seat until the time is up. The file holds a time and nothing else.
import { writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_FILE = 'router-release.txt';
const LONGEST_MS = 240 * 60e3; // the longest release there can be; a time further off than this is a damaged file

/** The file kept in `home`. read() gives the end time, or 0 when there is no release, it is over, or the file is damaged. */
export function releaseFile(home, { now = Date.now } = {}) {
  const file = join(home, RELEASE_FILE);
  return {
    read() {
      let text;
      try { text = readFileSync(file, 'utf8'); } catch { return 0; }
      if (!/^\d{10,15}\n?$/.test(text)) return 0;
      const until = Number(text);
      return until > now() && until <= now() + LONGEST_MS ? until : 0;
    },
    save(until) { try { mkdirSync(home, { recursive: true }); writeFileSync(file, `${Math.round(until)}\n`); } catch { /* the release then holds only while this process runs */ } },
    clear() { try { rmSync(file, { force: true }); } catch { /* left as it is */ } },
  };
}
