// The router's feed: a small listener of its own, apart from the page, on one house address and its own port.
// It answers one thing, POST /api/ingest/router, and takes a post only when it comes from the router's address, is signed
// with the push key, is fresh, is newer than the last one taken (also across a restart), and opens with that key.
// The address a refused post came from is counted, never logged or kept.
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Limiter } from './auth.js';
import { isPushKey } from './config.js';
import { isHouseAddress, isSenderAddress, listenProblem } from './util.js';
import { signedRight, openPush } from './push-crypto.js';
import { makeErrorLog } from './error-line.js';

const PATH = '/api/ingest/router';
const OLD_PATH = '/api/ingest/asus'; // a push script put on the router before the path was renamed still posts here
const LIMIT = 1024 * 1024; // 1 MiB, as the page's server allowed before
const MAX_AGE_SEC = 300;
const STATE_FILE = 'push-state.json';
const NEEDS_BIND = 'The router feed needs one address to listen on.';
const NEEDS_FROM = 'The router feed needs the address the router sends from.';
const IDLE_MS = 3000; // a connection that sends nothing for this long is closed; the router's post is sent at once, so it never waits this long
const LIFETIME_MS = 10000; // and none lives longer than this from its connect (the router's own address too); every answer closes the connection anyway
const STRANGER_SEATS = 2; // of the four places, at most two are ever held by addresses other than the router's
const bare = (addr) => String(addr || '').replace(/^::ffff:/i, '').replace(/%.*$/, '');

/**
 * The time of the last accepted post, kept in push-state.json in the data folder. A missing file is a first run (0).
 * A file that is there but cannot be read, or holds anything but one sensible number, gives the moment this reader was made,
 * so no older post gets in. A write goes to a temp file in the same folder and is then renamed; a failed write throws.
 */
export function pushState(home, { now = Date.now } = {}) {
  const file = join(home, STATE_FILE);
  const since = Math.floor(now() / 1000);
  let written = 0; // the last time written here, so a file removed while running opens nothing
  const fromDisk = () => {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? 0 : since; }
    let v; try { v = JSON.parse(text); } catch { return since; }
    return Number.isSafeInteger(v) && v >= 0 && v <= Math.floor(now() / 1000) + MAX_AGE_SEC ? v : since;
  };
  return {
    read: () => Math.max(fromDisk(), written),
    write(ts) {
      const tmp = join(home, `.${STATE_FILE}.${process.pid}.tmp`);
      try {
        mkdirSync(home, { recursive: true });
        writeFileSync(tmp, JSON.stringify(ts), { mode: 0o600 });
        renameSync(tmp, file);
      } catch (e) {
        try { rmSync(tmp, { force: true }); } catch { /* left as it is */ }
        throw e;
      }
      written = Math.max(written, ts);
    },
  };
}

/**
 * @param {object} app  anything with ingestRouter(text); its config.home holds the saved time unless `state` is given
 * @param {object} o
 * @param {() => string|null} o.getKey  asked for every post
 * @param {string} o.from  the one address posts are taken from; may be outside the house, and is never dialled
 * @param {string} o.bind  the one house address to listen on
 * @param {(a: string) => boolean} [o.houseAddress]  [o.senderAddress]  for tests, which admit 127.0.0.1 with them
 * @param {number} [o.lifetimeMs]  for tests only, so a test need not wait 15 seconds; nothing in the app passes it
 * @param {(line: string) => void} [o.log]  for tests: where the error line goes
 * @param {number} [o.idleMs]  for tests only, so a test need not wait 10 seconds; nothing in the app passes it
 */
export function createIngestServer(app, { getKey, from, port = 8788, bind, state = null, now = Date.now, houseAddress = isHouseAddress, senderAddress = isSenderAddress, lifetimeMs = LIFETIME_MS, idleMs = IDLE_MS, log = (line) => console.error(line) } = {}) {
  if (listenProblem(bind, houseAddress) !== null) throw new Error(NEEDS_BIND);
  if (!senderAddress(from)) throw new Error(NEEDS_FROM);
  if (typeof getKey !== 'function') throw new TypeError('The router feed needs a way to read the push key.');
  let saved = state;
  const savedTime = () => { if (!saved) saved = pushState(app.config.home, { now }); return saved; };
  // The floor for an unreadable file is the moment this listener was made. With no data folder, posts are refused.
  if (!state && app && app.config && app.config.home) savedTime();
  const accepted = new Limiter({ max: 30, windowMs: 60e3, now });
  const failed = new Limiter({ max: 10, windowMs: 60e3, now });
  const counts = { refusedFrom: 0, lastAccepted: null, unsaved: 0, errors: 0 };
  const oneLine = makeErrorLog({ log, now });

  const server = http.createServer((req, res) => {
    const answer = (status, body) => {
      const data = body === '' ? '' : JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close', 'Content-Length': Buffer.byteLength(data) });
      res.end(data);
    };
    // Every refusal counts against the failed posts' own allowance. Once that is spent, the connection is closed unanswered.
    const fail = (status, body = { error: 'Not accepted' }) => {
      if (!failed.take()) { req.socket.destroy(); return; }
      answer(status, body);
      if (!req.complete) setTimeout(() => req.socket.destroy(), 500).unref(); // stop taking what is still on its way
    };
    try {
      if (req.method !== 'POST' || (req.url !== PATH && req.url !== OLD_PATH)) return fail(404, '');
      if (bare(req.socket.remoteAddress) !== from) { counts.refusedFrom++; return fail(403); }
      const tsText = String(req.headers['x-netmon-ts'] || ''); const iv = String(req.headers['x-netmon-iv'] || ''); const sig = String(req.headers['x-netmon-sig'] || '');
      if (!/^\d{9,11}$/.test(tsText) || !/^[0-9a-f]{32}$/i.test(iv) || !/^[0-9a-f]{64}$/i.test(sig)) return fail(403);
      const ts = Number(tsText);
      if (Math.abs(now() / 1000 - ts) > MAX_AGE_SEC) return fail(403);
      const key = getKey();
      if (!isPushKey(key)) return fail(403);
      if (Number(req.headers['content-length']) > LIMIT) return fail(413, { error: 'That is too big. The limit is 1 MB.' });
      const chunks = []; let size = 0; let over = false;
      req.on('data', (c) => { if (over) return; size += c.length; if (size > LIMIT) { over = true; chunks.length = 0; fail(413, { error: 'That is too big. The limit is 1 MB.' }); } else chunks.push(c); });
      req.on('error', () => {});
      req.on('end', () => {
        if (over) return;
        try {
          const post = { ts: tsText, iv, sig, body: Buffer.concat(chunks) };
          if (!signedRight(key, post)) return fail(403);
          if (!(ts > savedTime().read())) return fail(403);
          // The time is saved before an accepted turn is taken, so a post whose time could not be saved uses none.
          try { savedTime().write(ts); } catch { counts.unsaved++; return fail(403); }
          if (!accepted.take()) return fail(429, { error: 'Too often' });
          // A signed post the app cannot read is refused like any other, and is not counted as accepted.
          const text = openPush(key, post);
          if (text === null) return fail(400, { error: 'That was not what the router script sends.' });
          let taken; try { taken = app.ingestRouter(text); } catch { return fail(400, { error: 'That was not what the router script sends.' }); }
          counts.lastAccepted = now();
          return answer(200, taken);
        } catch { if (!res.headersSent) fail(403); else res.end(); }
        return undefined;
      });
    } catch { if (!res.headersSent) fail(403); else res.end(); }
    return undefined;
  });
  server.headersTimeout = 10000; server.requestTimeout = 10000; server.maxConnections = 4;
  // Strangers may hold two of the four places at most, so silent connections cannot shut the router out; and no
  // connection, the router's included, outlives its idle time or its lifetime. Nobody's address is kept or logged.
  const strangers = new Set();
  const sockets = new Set();
  server.on('connection', (sock) => {
    if (bare(sock.remoteAddress) !== from) {
      if (strangers.size >= STRANGER_SEATS) { counts.refusedFrom++; sock.destroy(); return; }
      strangers.add(sock); sock.once('close', () => strangers.delete(sock));
    }
    const life = setTimeout(() => sock.destroy(), lifetimeMs); life.unref();
    sockets.add(sock);
    sock.once('close', () => { clearTimeout(life); sockets.delete(sock); });
    sock.setTimeout(idleMs, () => sock.destroy());
  });

  return {
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, bind, () => {
        server.removeListener('error', reject);
        // Counted, and said once in the log (at most a minute apart, no address); never the end of the monitor. A later bind is not tried here.
        server.on('error', (e) => { counts.errors++; oneLine('The router feed listener', e, server.listening ? 'It is still listening.' : 'It is not listening now.'); });
        resolve(server.address().port);
      });
    }),
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); for (const s of sockets) s.destroy(); }),
    get refusedFrom() { return counts.refusedFrom; },
    get lastAccepted() { return counts.lastAccepted; },
    get unsaved() { return counts.unsaved; },
    get errors() { return counts.errors; },
    get timeouts() { return { headersMs: server.headersTimeout, requestMs: server.requestTimeout, idleMs, lifetimeMs, maxConnections: server.maxConnections }; },
  };
}

/** Builds the listener, starts it, and hands it back with the address it listens on. Errors come through unchanged. */
export async function startPushListener(app, options) {
  const s = createIngestServer(app, options);
  await s.listen();
  return Object.defineProperty(s, 'bind', { value: options.bind, enumerable: true });
}
