// Two small looks at this computer's own network: can a connection be opened, and how Windows is set to treat connections.
// Neither sends a byte or changes anything.
import net from 'node:net';
import { execFile } from 'node:child_process';
import { systemExe } from './win-paths.js';

/**
 * Opens a connection and closes it again without writing anything. True when it was accepted.
 * @param {string} host
 * @param {number} port
 * @param {{localAddress?: string, ms?: number}} [o]  localAddress is the address of this computer to connect from
 */
export const canConnect = (host, port, { localAddress, ms = 3000 } = {}) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: ms, ...(localAddress ? { localAddress } : {}) });
  const done = (ok) => { s.destroy(); resolve(ok); };
  s.once('connect', () => done(true)); s.once('timeout', () => done(false)); s.on('error', () => done(false)); // stays, so a second error after the first is not unhandled
});

const PS = 'Get-NetIPInterface -AddressFamily IPv4 | Select-Object InterfaceAlias,WeakHostSend,WeakHostReceive,Forwarding | ConvertTo-Json -Compress';
// The only values Windows gives for these: on or off as a boolean, 0 or 1, or the word Enabled or Disabled. Anything else is not read.
const known = (v) => typeof v === 'boolean' || v === 0 || v === 1 || (typeof v === 'string' && /^(enabled|disabled)$/i.test(v));
const on = (v) => v === true || v === 1 || (typeof v === 'string' && /^enabled$/i.test(v));
const runPowerShell = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(out)));
});

/**
 * How Windows is set for each IPv4 adapter: weak-host sending, weak-host receiving and forwarding. One read-only
 * Get-NetIPInterface; it changes nothing. Null off Windows, and null when the answer cannot be read.
 * @param {{platform?: string, run?: (file: string, args: string[]) => Promise<string>}} [o]  run is there so a test starts no program
 * @returns {Promise<Array<{name: string, weakHostSend: boolean, weakHostReceive: boolean, forwarding: boolean}>|null>}
 */
export async function readInterfaces({ platform = process.platform, run = runPowerShell } = {}) {
  if (platform !== 'win32') return null;
  try {
    const out = await run(systemExe('powershell.exe', { platform }), ['-NoProfile', '-NonInteractive', '-Command', PS]);
    const j = JSON.parse(String(out).trim());
    const list = Array.isArray(j) ? j : [j];
    if (!list.length || !list.every((x) => x && typeof x === 'object' && typeof x.InterfaceAlias === 'string' && [x.WeakHostSend, x.WeakHostReceive, x.Forwarding].every(known))) return null;
    return list.map((x) => ({ name: x.InterfaceAlias, weakHostSend: on(x.WeakHostSend), weakHostReceive: on(x.WeakHostReceive), forwarding: on(x.Forwarding) }));
  } catch { return null; }
}
