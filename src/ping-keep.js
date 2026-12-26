// Keeping a ping log: the small program that writes one, so no window has to be left open for it.
// It runs Windows' own ping against one address, once a second, and adds each thing ping says to a text file with the time in
// front: "20:25:11 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57". That is all it sends and all it writes.
// One writer for a data folder, never two: the writer listens on a named pipe made from the folder's name, and a second one
// that finds the pipe taken ends at once. The same pipe takes the word "stop".
// A log that something else is writing is left alone: before it pings, at its start and each time its ping has ended, the
// writer watches the file for ten seconds and ends if it grew.
// The ping ends with its writer, however the writer ends: Node puts a program it starts in a group that Windows ends together
// with it. A ping started by PowerShell does not (it pings on unseen), which is one more reason the writer is this program.
// Off unless pingLog.ping is set. The monitor starts the writer when nothing is being added to the file: pingStep in app.js.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { appendFileSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { systemExe } from './win-paths.js';

/** An address or a name ping can be handed. It starts with a letter or a figure, so it is never read as one of ping's own switches. */
export const pingTargetOk = (v) => typeof v === 'string' && /^[0-9A-Za-z][0-9A-Za-z.:-]{0,252}$/.test(v);
const AGAIN_MS = 5000; // a ping that ended is started again after this long
const AGAIN_MAX_MS = 300e3; // and one that keeps ending at once waits twice as long each time, up to this (a name that cannot be found is looked up at each start)
const RAN_WELL_MS = 60e3;
const LOOK_MS = 10e3; // longer than the gap between two lines of a ping that is timing out

/** The pipe that stands for one data folder on this computer. */
export const pipeFor = (home) => `\\\\.\\pipe\\homenet-ping-log-${createHash('sha256').update(resolve(home).toLowerCase()).digest('hex').slice(0, 16)}`;

const sizeOf = (file) => { try { return statSync(file).size; } catch { return -1; } };
/** How the file's letters are saved: two bytes each when it already is that way (what Windows PowerShell wrote), one otherwise. A line added the other way would not be read. */
function lettersOf(file) {
  let fd = null;
  try {
    // the start of the file, not its end: zero bytes at the end can be what a power cut left there
    fd = openSync(file, 'r'); const b = Buffer.alloc(64);
    return b.subarray(0, readSync(fd, b, 0, 64, 0)).includes(0) ? 'utf16le' : 'utf8';
  } catch { return 'utf8'; } finally { if (fd !== null) { try { closeSync(fd); } catch { /* already closed */ } } }
}

// Not detached: that is what makes Windows end the ping together with the writer.
const realPing = (target) => spawn(systemExe('ping.exe'), ['-t', target], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });

/**
 * Keeps the log until it is stopped. Resolves with null when nothing was started: another writer has this data folder, or
 * something else is adding to the file. Otherwise with { stop, ended, pid }: stop() ends the ping and the writer, ended
 * resolves when both are gone, and pid() is the running ping's process number.
 * @param {object} o  file, target and home; the rest is for tests: pipe, run (starts the ping), againMs, lookMs, clock, log
 */
export function keepPingLog({ file, target, home, pipe = pipeFor(home), run = realPing, againMs = AGAIN_MS, lookMs = LOOK_MS, clock = () => new Date(), log = () => {} }) {
  if (!pingTargetOk(target)) return Promise.reject(new Error('That is not an address ping can be handed.'));
  return new Promise((settle, fail) => {
    let child = null; let timer = null; let stopping = false; let wait = againMs; let done; const ended = new Promise((r) => { done = r; });
    const stop = () => {
      if (stopping) return ended;
      stopping = true; clearTimeout(timer); server.close();
      if (child) { try { child.kill(); } catch { /* it is ending anyway */ } } else done();
      return ended;
    };
    /** Watches the file for lookMs and says whether it stayed as it was. No ping is started without it. */
    const look = (then) => { const was = sizeOf(file); return setTimeout(() => then(sizeOf(file) === was), lookMs); };
    const start = () => {
      const letters = lettersOf(file); const began = Date.now(); let c; let said = false;
      const gone = () => {
        if (child !== c) return; child = null;
        if (stopping) { done(); return; }
        if (Date.now() - began >= RAN_WELL_MS) wait = againMs; // it ran well, so the count starts over
        // after the wait it looks again before it pings: something else may have taken up the file meanwhile, and then this writer ends
        timer = setTimeout(() => { timer = look((quiet) => (quiet ? start() : stop())); }, wait); wait = Math.min(wait * 2, AGAIN_MAX_MS);
      };
      try { c = run(target); } catch { c = null; }
      child = c;
      if (!c) { log('The ping program could not be started for the ping log.'); gone(); return; }
      c.once('error', () => { log('The ping program could not be started for the ping log.'); gone(); }); c.once('exit', gone);
      // shortcut: ping's words are read one byte a letter, so an accented letter in another language's line may come out wrong; the figures never do. Read them in the console's own letters if a line is ever not understood.
      const lines = createInterface({ input: c.stdout.setEncoding('latin1') });
      c.stdout.on('error', () => {}); lines.on('error', () => {}); // a pipe that breaks ends the ping, which is handled above
      lines.on('line', (l) => {
        if (!l.trim()) return;
        try { appendFileSync(file, Buffer.from(`${clock().toTimeString().slice(0, 8)} ${l.trimEnd()}\r\n`, letters)); }
        catch { if (!said) { said = true; log('A line could not be added to the ping log file. Its folder has to be there and open to writing.'); } } // the line is left out, and it is said once for each ping
      });
    };
    const server = net.createServer((s) => {
      s.on('error', () => {});
      s.on('data', (d) => { if (String(d).startsWith('stop')) stop().then(() => s.end('stopped\n')); });
    });
    server.on('error', (e) => (e && e.code === 'EADDRINUSE' ? settle(null) : fail(e))); // a later error finds the answer already given, and changes nothing
    server.listen(pipe, () => look((quiet) => { // not kept in `timer`, so a stop asked for during this first look still gets its answer here
      if (stopping) { settle(null); return; }
      if (!quiet) { stop(); settle(null); return; } // something else is writing it
      start(); settle({ stop, ended, pid: () => (child ? child.pid : null) });
    }));
  });
}

/**
 * Speaks to the writer of this data folder. With the word "stop" it asks it to stop and waits until it has. Resolves true
 * when a writer answered, false when none is running.
 */
export function askPingLog({ home, pipe = pipeFor(home), word = '' }) {
  return new Promise((settle) => {
    const s = net.connect(pipe, () => { if (word) s.write(`${word}\n`); else { settle(true); s.end(); } });
    let said = false;
    s.on('data', () => { said = true; }); s.on('error', () => settle(false)); s.on('close', () => settle(said));
  });
}

/**
 * Starts the writer as a hidden program of its own, so it goes on when the monitor that started it stops. It is handed nothing:
 * it finds the data folder the way the monitor did (NETMON_HOME, which it inherits as a full path: bin/netmon.js) and reads the file and the address from the settings.
 * It works from the data folder, so it never holds the program's own folder in use.
 */
export function launchPingLog(home) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/netmon.js', import.meta.url)), 'ping-log'], { detached: true, windowsHide: true, stdio: 'ignore', cwd: home });
  child.on('error', () => {}); // a start that failed is tried again at a later read
  child.unref();
}
