// Reads the Wi-Fi router over SSH, using the ssh.exe that ships with Windows. Sign-in is by key file only,
// so no password is ever handled here. Turning SSH on at the router is a router setting, and stays off until the owner says yes.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { systemExe } from '../win-paths.js';
import { BUNDLE_SCRIPT, readBundle } from './router-bundle.js';
import { Pace } from './router-http.js';
import { NO_ROUTER_SIDE } from '../config.js';
import { makeErrorLog } from '../error-line.js';

const sshErrors = makeErrorLog(); // for the ssh program's pipes and process: said in the log at most once a minute

/**
 * The router's identity key is remembered in a file of this app's own the first time, and a different key is refused after that.
 * The first time trusts whatever answers, so setup shows the key's fingerprint to compare with the router's (see `netmon router-key`).
 */
export function sshArgs({ host, port = 22, user = 'admin', keyFile = null, knownHosts = null, bindAddress }) {
  if (!/^[A-Za-z0-9][\w.:-]{0,252}$/.test(String(host || '')) || !/^[A-Za-z0-9][\w.-]{0,31}$/.test(String(user || ''))) throw new Error("The router's address or user name looks wrong.");
  // The connection leaves from this computer's own address on the router's network; nothing else is accepted here (X5).
  if (typeof bindAddress !== 'string' || isIP(bindAddress) !== 4) throw new Error('The address to connect from is not an address.');
  const a = ['-b', bindAddress, '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8', '-o', 'PasswordAuthentication=no', '-o', 'ForwardAgent=no', '-p', String(Number(port) || 22)];
  // ssh_config reads a value with spaces only inside double quotes, so the path is quoted; a quote inside it could not be kept in.
  // ssh reads % and $ in this path as something to fill in, a leading ~ as a home folder, two leading backslashes as a network path, and a backslash before the closing quote as part of the quote.
  if (knownHosts && /^~|^\\\\|\\$|["'\r\n%$]/.test(String(knownHosts))) throw new Error('The data folder name has a character in it that ssh would read as something else (a quote mark or apostrophe, % or $, a line break, a ~ or two backslashes at the start, or a backslash at the end), so the router\'s saved SSH identity cannot be used. Use a folder name without one.');
  if (knownHosts) a.push('-o', `UserKnownHostsFile="${knownHosts}"`, '-o', 'GlobalKnownHostsFile=none');
  if (keyFile) a.push('-o', 'IdentitiesOnly=yes', '-i', keyFile);
  a.push('--', `${user}@${host}`, 'sh -s'); // -- so that nothing after it can be read as an option
  return a;
}

export class RouterSshSource {
  constructor({ host, port, user, keyFile, knownHosts = null, from = null, intervalSec = 60, slowMs = 5000, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, bands = {}, run = null, spawnProgram = spawn } = {}) {
    // `from` gives this computer's address on the router's network, asked just before each connection. With none, no connection is made.
    this.opts = { host, port, user, keyFile, knownHosts }; this.bands = bands; this.now = now; this.from = from; this.child = null;
    this.pace = new Pace({ intervalSec, slowMs, setTimer, clearTimer }); this.running = false;
    this.run = run || ((script, { bindAddress }) => runSsh({ ...this.opts, bindAddress }, script, { spawnProgram, onChild: (c) => { this.child = c; } }));
    this.onData = () => {}; this.onError = () => {}; this.busy = false; this.prevCpu = null;
  }
  /** The wait before the next pass, now. */
  get waitMs() { return this.pace.waitMs; }
  poll() {
    if (this.busy) return Promise.resolve(null); // one pass at a time
    this.busy = true;
    const session = { ended: false }; // stop() marks this session itself, so a restart cannot wipe the mark
    this.session = session;
    this.inFlight = this.#pass(session);
    return this.inFlight;
  }
  async #pass(session) {
    const t0 = this.now();
    try {
      const bindAddress = this.from ? this.from() : null;
      if (this.from && !bindAddress) { this.onError(Object.assign(new Error(NO_ROUTER_SIDE), { kind: 'link' })); return null; } // nothing is opened, and the pace is left as it was
      const text = await this.run(BUNDLE_SCRIPT, { bindAddress });
      if (session.ended) return null; // stopped while it ran: nothing goes on to the monitor, even from a clean exit
      const b = readBundle(text, { bands: this.bands, prevCpu: this.prevCpu });
      this.prevCpu = b.cpu; this.pace.answered(this.now() - t0); // before the data goes on, so waitMs is the next wait
      this.onData(b); return b;
    } catch (e) { if (session.ended) return null; /* a session ended by stop() is no failure */ this.pace.bad(); this.onError(e); return null; } finally { this.busy = false; this.child = null; }
  }
  async #cycle() {
    this.pace.timer = null;
    await this.poll();
    if (this.running && !this.pace.timer) this.pace.arm(() => this.#cycle());
  }
  start() { if (this.running) return; this.running = true; this.#cycle(); }
  /**
   * Stops the timer and ends a session that is under way, so no ssh program is left behind.
   * The promise settles once that session's run has ended (at once when none is under way); a restart before then waits for the next timer, never a second session.
   */
  stop() {
    this.running = false; this.pace.cancel();
    if (this.session) this.session.ended = true;
    if (this.child) { try { this.child.kill(); } catch { /* already gone */ } this.child = null; }
    return this.busy && this.inFlight ? this.inFlight.then(() => {}) : Promise.resolve();
  }
}

const ERR_KEEP = 64 * 1024; // what is kept of the program's error output, like its normal output is capped

/** The fingerprints saved in the app's own known-hosts file, as "SHA256:... (TYPE)" lines, or null when no file is saved. Starts only ssh-keygen, which reads the file and changes nothing. */
export function savedFingerprints(file, { platform = process.platform, env = process.env, run = (f, args) => execFileSync(f, args, { encoding: 'utf8', windowsHide: true, timeout: 10000 }) } = {}) {
  if (!existsSync(file)) return null;
  try {
    const exe = platform === 'win32' ? systemExe('ssh-keygen.exe', { platform, env }) : 'ssh-keygen';
    return String(run(exe, ['-l', '-f', file])).split(/\r?\n/).flatMap((l) => { const m = /^\d+ (SHA256:[A-Za-z0-9+/=]+) .*\(([A-Z0-9-]+)\)$/.exec(l.trim()); return m ? [`${m[1]} (${m[2]})`] : []; });
  } catch { return []; }
}

export function runSsh(opts, script, { spawnProgram = spawn, platform = process.platform, env = process.env, onChild = null, log = null } = {}) {
  return new Promise((resolve, reject) => {
    const exe = platform === 'win32' ? systemExe('ssh.exe', { platform, env }) : 'ssh';
    const c = spawnProgram(exe, sshArgs(opts), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    if (onChild) onChild(c);
    const oneLine = log ? makeErrorLog({ log }) : sshErrors;
    let out = ''; let err = ''; let tail = ''; let over = false; // over: the run has been settled, so a later error has nobody waiting for it
    const changed = () => /HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(`${err}\n${tail}`); // the start and the end of what it said
    const kill = setTimeout(() => { over = true; c.kill(); reject(new Error('The router did not answer over SSH in 20 seconds.')); }, 20000);
    c.stdout.on('data', (d) => { out += d; if (out.length > 2e6) c.kill(); });
    c.stderr.on('data', (d) => { const x = String(d); if (err.length < ERR_KEEP) err += x.slice(0, ERR_KEEP - err.length); tail = (tail + x).slice(-2000); });
    // These stay for the life of the program. The first error of the run is the run's failure; a later one, and any on the pipes, is said in the log.
    c.on('error', (e) => { clearTimeout(kill); if (over) oneLine('The SSH reader', e); over = true; reject(e); });
    for (const pipe of [c.stdin, c.stdout, c.stderr]) pipe.on('error', (e) => oneLine('A pipe of the SSH reader', e));
    c.on('close', (code) => {
      over = true; clearTimeout(kill);
      if (code === 0) return resolve(out);
      if (changed()) return reject(new Error("The router's identity key is not the one saved the first time, so nothing was sent. If you reset the router, run netmon router-key --reset on the PC."));
      reject(new Error(`SSH to the router failed: ${tail.trim().split('\n').pop().slice(0, 200) || `code ${code}`}`));
    });
    c.stdin.end(`${script}\n`);
  });
}
