// The page and its small API. Only answers computers inside the house, and only signed-in ones unless it is this computer asking.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import net, { isIP } from 'node:net';
import { isLanIp, isSenderAddress } from './util.js';
import { makeErrorLog } from './error-line.js';
import { assemblePage, PageProblem } from './page.js';
import { LOOKS } from './config.js';

// What the page route answers when the page's own files cannot be put together. The reason names files, so it goes to the error log only.
const PAGE_TROUBLE = "The page could not be put together, and the monitor's error log says why.";
const LIMIT = { json: 64 * 1024, importLog: 2 * 1024 * 1024 };
const COOKIE = 'netmon_s';
// The page asks for at most a week (its longest range), so no request may read more than that.
const MAX_HOURS = 168;
// The two heavy reads. An answer is kept for a short while and handed to the same question again, and a run of different
// questions is slowed down. The page asks again only after a minute, so neither touches its own refresh.
// How many connections at once: per house address, all other devices together, and this computer's own. They add up to the server's 200.
export const SEATS = { perAddress: 20, others: 150, here: 50 };
const GRACE_MS = 3000; // when the page stops, connections still open after this long are cut
const HEAVY = { keepMs: 20e3, keepMax: 64, burst: 10, refillMs: 5e3 };

/** The marks a browser puts on a request tell where it came from. Gives a reason to refuse, or null to let it through. */
// One exception: a person clicking a link to the page (from a status page, a chat or a mail) is a top-level visit marked cross-site.
// The page is the same file for everyone and holds no readings (they are fetched afterwards from the same origin), so that visit may pass.
// Nothing else does: no /api route, no other method, nothing a page elsewhere would load into a frame, embed or object.
const PAGE_ROUTES = ['/', '/index.html'];
const clickedLink = (headers, method, path) => method === 'GET' && PAGE_ROUTES.includes(path)
  && (headers['sec-fetch-site'] === 'cross-site' || headers['sec-fetch-site'] === 'same-site')
  && (headers['sec-fetch-mode'] === undefined || headers['sec-fetch-mode'] === 'navigate')
  && (headers['sec-fetch-dest'] === undefined || headers['sec-fetch-dest'] === 'document');
export const crossSite = (headers, method = 'GET', path = '') => {
  const site = headers['sec-fetch-site'], origin = headers.origin;
  if (site !== undefined && site !== 'same-origin' && site !== 'none' && !clickedLink(headers, method, path)) return 'sec-fetch-site';
  if (origin !== undefined) { let ok = false; try { ok = new URL(origin).host === String(headers.host || '').toLowerCase(); } catch { /* bad header */ } if (!ok) return 'origin'; }
  return null;
};

const bare = (addr) => String(addr || '').replace(/^::ffff:/i, '').replace(/%.*$/, '');
/** True only for a real address inside the house. Names that merely look like one ("127.evil.example") are not addresses. */
export const local = (addr) => { const a = bare(addr); return isIP(a) !== 0 && isLanIp(a); };

// The name in the address bar must be this computer: a house address, localhost, or a name the owner listed in allowHosts.
// A name that anyone on the network could answer for (the computer's own name with .lan or .home) is not trusted by itself.
// That stops a web page elsewhere from pointing its own name at this app and reading it through the browser.
export const hostOk = (header, extra = []) => {
  const h = String(header || '').toLowerCase().trim();
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/.exec(h);
  if (!m) return false; // no Host at all, or one with a path, spaces or anything else odd
  const name = m[1].replace(/^\[|\]$/g, '');
  if (isIP(name)) return local(name);
  if (m[1].startsWith('[')) return false;
  if (name === 'localhost') return true;
  return extra.map((x) => String(x).toLowerCase()).includes(name);
};
// The computer the monitor runs on, asking itself. Start-up changes are only taken from there.
// A connection from this computer to one of its own addresses has the same address at both ends.
export const sameComputer = (sock) => { const a = bare(sock.remoteAddress); return a === '::1' || (isIP(a) === 4 && a.startsWith('127.')) || (Boolean(a) && a === bare(sock.localAddress)); };
const cookieOf = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{1,100})(?:;|$)`).exec(String(req.headers.cookie || '')); return m ? m[1] : null; };

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    const tooBig = () => Object.assign(new Error(`That is too big. The limit is ${limit >= 1048576 ? `${Math.round(limit / 1048576)} MB` : `${Math.round(limit / 1024)} KB`}.`), { status: 413 });
    if (Number(req.headers['content-length']) > limit) { reject(tooBig()); req.resume(); return; }
    // Past the limit: answer with the reason, stop keeping what arrives, and hang up shortly after.
    req.on('data', (c) => { size += c.length; if (size > limit) { if (chunks.length || size - c.length === 0) { chunks.length = 0; reject(tooBig()); setTimeout(() => req.destroy(), 500).unref(); } } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Keeps the last answers to the heavy reads for a short while, and lets only a few new ones through at a time. */
function heavyReads({ keepMs, keepMax, burst, refillMs } = HEAVY, now = Date.now) {
  const kept = new Map(); let tokens = burst, at = now();
  return {
    async read(key, run) {
      const t = now(); const hit = kept.get(key);
      if (hit && t - hit.at < keepMs) return { body: hit.body };
      tokens = Math.min(burst, tokens + (t - at) / refillMs); at = t;
      if (tokens < 1) return { wait: Math.max(1, Math.ceil(((1 - tokens) * refillMs) / 1000)) };
      tokens -= 1;
      const body = await run();
      kept.delete(key); kept.set(key, { at: t, body });
      for (const k of kept.keys()) { if (kept.size <= keepMax) break; kept.delete(k); }
      return { body };
    },
  };
}

/**
 * @param {object} app   from createApp() or createDemoApp()
 * @param {object} o
 * @param {number} [o.port]
 * @param {string} [o.bind]  defaults to this computer only
 * @param {(() => string|null)|null} [o.houseSide]  gives this computer's one address in the house. With it the page also listens there, on the same port,
 *   through a second listener that hands its connections to the same server. So the page is on two named addresses and not on every address:
 *   Windows asks about a program that listens on every address, and its question leaves rules that block the page for the house.
 * @param {{isSet: () => boolean, login: Function, sessions: object}|null} [o.auth]  from createAuth(); without it other devices are refused
 * @param {string[]} [o.allowHosts]
 * @param {string|null} [o.alsoFrom]  one address outside the house ranges that may open the page as well: the router's, in a pass-through house (pageAlsoFrom in src/config.js). Such a caller is never this computer and signs in like any other device
 * @param {{status: () => object, set: (on: boolean) => object}|null} [o.autostart]
 * @param {(() => void)|null} [o.onStop]  @param {string|null} [o.kept]  the keeper's token this monitor runs under: a stop that names another one was meant for another monitor
 * @param {{list: () => object[], set: (id: string, on: boolean) => object}|null} [o.parts]  from pageSwitches(); without it the page has no switches for the monitor's parts
 * @param {(() => Promise<{url: string, already: boolean}>)|null} [o.setupOpen]  from setupOpener(): opens the setup screens on this computer, for the page's "Change setup" button; without it the page has no such button
 * @param {{state: () => Promise<object>, save: (body: object) => Promise<object>, home?: string}|null} [o.setup]  from createSetup(): this server then holds the setup screens and nothing of the monitor, for this computer only. home: homeMark() of its data folder (src/home-flag.js)
 * @param {(sock: object) => boolean} [o.isHere]  for tests: who counts as this computer
 * @param {{perAddress: number, others: number, here: number}} [o.seats]  [o.graceMs]  for tests: how many connections at once, and the pause before open ones are cut on close
 * @param {(line: string) => void} [o.log]  [o.now]  [o.setTimer]  [o.clearTimer]  for tests: where the error line goes, the clock, and the pause before a new bind
 * @param {() => Promise<string>} [o.readPage]  for tests: what puts the page together
 * @param {((text: string) => string)|null} [o.words]  puts what a person really types in place of "netmon" in every answer but the page itself (src/typed.js)
 * @param {string|null} [o.look]  the look a browser that has saved none opens the page in (the "look" setting); without it the page's own first look, the plain one
 */
export function createServer(app, { port = 8787, bind = '127.0.0.1', houseSide = null, auth = null, allowHosts = [], alsoFrom = null, autostart = null, onStop = null, kept = null, parts = null, setup = null, setupOpen = null, isHere = sameComputer, log = (line) => console.error(line), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, seats = SEATS, graceMs = GRACE_MS, readPage = assemblePage, look = null, words = null } = {}) {
  const firstLook = LOOKS.includes(look) ? look : null;
  const heavy = heavyReads();
  // Who may ask at all: an address inside the house, or the one address the owner let in beside those. Anything that is not a
  // usable sender address (a name, IPv6, this computer's loopback) lets no one extra in.
  const extra = isSenderAddress(alsoFrom) ? alsoFrom : null;
  const inside = (addr) => local(addr) || (extra !== null && bare(addr) === extra);
  // Why the page could not be put together goes to the error log: at once when the reason is a new one, and at most once a minute
  // while it stays the same, so asking for a broken page again and again cannot fill the log.
  let pageSaid = { why: null, line: null };
  const pageTrouble = (why) => { if (why !== pageSaid.why) pageSaid = { why, line: makeErrorLog({ log, now }) }; pageSaid.line('The page\'s own files', null, why); };
  // When the wrong-passcode limit has tripped, the page shows one card saying so. It names no address and is gone when the limit clears.
  const withSignInCard = (snap) => {
    const t = auth && auth.tries.tripped && auth.tries.tripped();
    if (!t) return snap;
    const id = `signin:locked:${t.since}`;
    const min = Math.max(1, Math.ceil(t.wait / 60));
    const acked = Boolean(app.monitor && app.monitor.acks && app.monitor.acks.has(id));
    return { ...snap, alerts: [...(snap.alerts || []), { id, severity: 'warn', kind: 'sign-in', ts: t.since, device: null, acked,
      title: 'Too many wrong passcodes were tried on this page',
      detail: `New devices are turned away for about ${min} minute${min === 1 ? '' : 's'}. A device that has signed in since the monitor last started may still get a few tries.` }] };
  };
  // The timeouts are checked every 5 seconds, not the 30 of the default, so a sender that never finishes its headers (15 s)
  // or its request (30 s) is cut within 5 seconds after its time is up.
  const server = http.createServer({ connectionsCheckingInterval: 5e3 }, async (req, res) => {
    // On every answer: no frame, no reading by another site. The page's own answer adds its fuller policy over this one.
    const base = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
    const send = (status, body, type = 'application/json; charset=utf-8', extra = {}) => {
      const data = typeof body !== 'string' ? JSON.stringify(body, words ? (k, v) => (typeof v === 'string' && k !== 'name' && k !== 'who' ? words(v) : v) : undefined) // a name (who: the one a device was paired under) is what someone typed or a device calls itself, and goes out as it is saved
        : words && type.startsWith('text/plain') ? words(body) : body;
      res.writeHead(status, { 'Content-Type': type, ...base, ...extra });
      res.end(data);
    };
    try {
      if (!inside(req.socket.remoteAddress)) return send(403, { error: 'This page only answers inside the house.' });
      if (!hostOk(req.headers.host, allowHosts)) return send(403, { error: 'Open this page by localhost or the computer\'s house address.' });
      let url; try { url = new URL(req.url, 'http://x'); } catch { return send(400, { error: 'That address is not valid.' }); } // a request nobody should send is not a fault of the monitor, so it is not logged
      // A request the browser marks as coming from another site gets nothing, on any route, before any reading.
      const path = url.pathname;
      if (crossSite(req.headers, req.method, path)) return send(403, { error: 'Requests from another site are not accepted.' });
      const here = isHere(req.socket) && local(req.socket.remoteAddress); // a caller let in through the router is never this computer
      if (setup) {
        if (!here) return send(403, { error: 'Setup only opens on the computer it runs on.' });
        if (![...PAGE_ROUTES, '/api/setup', '/api/setup-home', '/api/stop'].includes(path)) return send(404, { error: 'Not found' });
      }
      const passcodeSet = Boolean(auth && auth.isSet());
      const session = cookieOf(req, COOKIE);
      const signedIn = here || (passcodeSet && auth.sessions.has(session));
      const refuse = () => send(401, passcodeSet
        ? { error: 'Sign in first.', signIn: true }
        : { error: 'This page has no passcode yet, so it only opens on the computer the monitor runs on.', signIn: false });

      // The router's feed has a listener of its own (src/ingest-server.js); the page takes none of it.
      if (path === '/api/ingest/router') return send(404, { error: 'Not found' });

      if (req.method === 'GET') {
        if (path === '/' || path === '/index.html') {
          // The page is put together from web/index.html and the design files on every request (src/page.js), so an edit to one shows on the next load.
          let page;
          try { page = await readPage(); } catch (e) {
            if (!(e instanceof PageProblem)) throw e;
            pageTrouble(e.message);
            return send(500, { error: PAGE_TROUBLE });
          }
          // The page itself holds no readings. Its one script only runs with the mark made for this answer.
          const nonce = randomBytes(16).toString('base64');
          const html = page.replace('<html lang="en"', `<html lang="en"${firstLook ? ` data-look="${firstLook}"` : ''}${setup ? ' data-app="setup"' : ''}`).replace('<script>', `<script nonce="${nonce}">`);
          return send(200, html, 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache',
            'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` });
        }
        if (setup && path === '/api/setup-home') return send(200, { home: setup.home || '' }); // whose setup this is, for the "Change setup" button of a monitor (src/setup-open.js)
        if (setup) return path === '/api/setup' ? send(200, await setup.state()) : send(404, { error: 'Not found' });
        if (path === '/api/session') return send(200, { here, signedIn, passcodeSet, ...(here && setupOpen ? { setup: true } : {}) }); // setup: this page can open the setup screens
        if (!signedIn) return refuse();
        if (path === '/api/snapshot') return send(200, withSignInCard(await app.snapshot()));
        if (path === '/api/brief') return send(200, `${await app.brief()}\n`, 'text/plain; charset=utf-8');
        if (path === '/api/history' || path === '/api/device') {
          const hist = path === '/api/history';
          const who = String(url.searchParams.get(hist ? 'link' : 'id') || (hist ? 'internet' : '')).slice(0, 80);
          const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || (hist ? 6 : 24), 0.1), MAX_HOURS);
          const r = await heavy.read(`${path}|${who}|${hours}`, () => (hist ? app.history(who, hours) : app.device(who, hours)));
          if (!r.wait) return send(200, r.body);
          return send(429, { error: 'That was asked for too often. Try again in a moment.', wait: r.wait }, undefined, { 'Retry-After': String(r.wait) });
        }
        if (path === '/api/then') {
          const at = Number(url.searchParams.get('at')); // a moment in the past, as the page's clock counts it
          if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 60e3) return send(400, { error: 'That is not a time in the past.' });
          const r = await heavy.read(`${path}|${Math.floor(at / 60e3)}`, () => app.lookBack(at));
          if (!r.wait) return send(200, r.body);
          return send(429, { error: 'That was asked for too often. Try again in a moment.', wait: r.wait }, undefined, { 'Retry-After': String(r.wait) });
        }
        if (path === '/api/events') { const s = await app.snapshot(); const since = Number(url.searchParams.get('since')) || 0; return send(200, s.events.filter((e) => e.ts >= since)); }
        if (path === '/api/coverage') return send(200, (await app.snapshot()).coverage);
        if (path === '/api/health') return send(200, { ok: true, mode: app.mode });
        if (path === '/api/autostart') return send(200, { ...(autostart ? autostart.status() : { supported: false, on: false }), here });
        if (path === '/api/parts') return send(200, parts ? { offered: true, here, parts: parts.list() } : { offered: false });
        return send(404, { error: 'Not found' });
      }

      if (req.method === 'POST') {
        // Everything else must come from this page, not from some other site open in a browser.
        const origin = req.headers.origin;
        if (origin) { let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch { /* bad header */ } if (!ok) return send(403, { error: 'Cross-site requests are not accepted.' }); }
        if (!/^application\/json/i.test(req.headers['content-type'] || '')) return send(415, { error: 'Send JSON.' });
        // Only these three may be asked without a sign-in. Every other route is refused here, before any of the body is read.
        // The refusals that need no body come first for every route. The logout uses no body at all.
        if (path === '/api/logout') {
          if (auth && session) auth.sessions.drop(session);
          return send(200, { ok: true }, undefined, { 'Set-Cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
        }
        if (path === '/api/login') { if (!passcodeSet) return refuse(); }
        else if (path === '/api/router/pause') {
          // Only this computer may let go of the router's seat, whether or not a passcode is set.
          if (!app.pauseRouter) return send(404, { error: 'Not offered here.' });
          if (!here) return send(403, { error: 'Do this on the computer the monitor runs on.' });
        } else if (!signedIn) return refuse();
        let body; try { body = JSON.parse((await readBody(req, path === '/api/import-log' ? LIMIT.importLog : LIMIT.json)).toString('utf8') || '{}'); } catch (e) { if (e.status) throw e; return send(400, { error: 'That was not valid JSON.' }); }
        if (body === null || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: 'That was not valid JSON.' });

        if (setup && path === '/api/setup') { const r = await setup.save(body); return send(r.error ? 400 : 200, r); }
        if (path === '/api/login') {
          const r = auth.login(typeof body.passcode === 'string' ? body.passcode : '', bare(req.socket.remoteAddress));
          if (r.ok) return send(200, { ok: true }, undefined, { 'Set-Cookie': `${COOKIE}=${r.session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.round(auth.sessions.ttlMs / 1000)}` });
          if (r.wait) { const min = Math.ceil(r.wait / 60); return send(429, { error: `Too many wrong tries. Try again in ${min} minute${min === 1 ? '' : 's'}.`, wait: r.wait }, undefined, { 'Retry-After': String(r.wait) }); }
          return send(401, { error: 'That passcode is not right.', signIn: true });
        }
        if (path === '/api/router/pause') {
          if (typeof body.minutes !== 'number' || !Number.isFinite(body.minutes)) return send(400, { error: 'Say how many minutes.' });
          const r = await app.pauseRouter(body.minutes);
          return r.ok ? send(200, r) : send(409, { error: 'The monitor is not signing in to the router through its admin page, so there is nothing to pause.' });
        }

        const feat = (app.config && app.config.features) || {}; // a part switched off answers as if it were not there
        if ((path === '/api/ask' && feat.ask === false) || (path === '/api/import-log' && feat.savedLog === false)) return send(404, { error: 'That part is switched off in the settings.' });
        if (path === '/api/ask') return send(200, await app.ask(String(body.question || '').slice(0, 2000)));
        if (path === '/api/name') {
          const id = String(body.id || '').slice(0, 80); if (!id) return send(400, { error: 'Which device?' });
          const mark = (on) => { const r = app.setWatch(id, on, body.who == null ? null : String(body.who).slice(0, 80)); return r ? send(200, r) : send(404, { error: 'No streaming session is listed under that name.' }); };
          if (body.watch === false) return mark(false); // the mark comes off even a device the monitor no longer lists
          if (app.knows && !app.knows(id)) return send(404, { error: 'The monitor has not seen that device.' });
          if (body.watch === true) return mark(true); // the stream is watched on this device
          if (body.kind != null) app.setKind(id, String(body.kind).slice(0, 20));
          if (body.name != null || body.kind == null) app.rename(id, String(body.name || '').slice(0, 80));
          return send(200, { ok: true });
        }
        if (path === '/api/ack') { const id = String(body.id || '').slice(0, 120); return send(200, body.undo ? app.unack(id) : app.ack(id)); }
        if (path === '/api/settings') return send(200, app.settings(body));
        if (path === '/api/autostart') {
          if (!autostart) return send(404, { error: 'Not offered here.' });
          if (!here) return send(403, { error: 'Change this on the computer the monitor runs on.' });
          if (typeof body.on !== 'boolean') return send(400, { error: 'Say on or off.' });
          try { return send(200, { ...autostart.set(body.on), here: true }); }
          catch (e) { return send(409, { error: String(e && e.message || e).split('\n')[0].slice(0, 200) }); }
        }
        if (path === '/api/parts') {
          if (!parts) return send(404, { error: 'Not offered here.' });
          if (!here) return send(403, { error: 'Change this on the computer the monitor runs on.' });
          if (typeof body.on !== 'boolean') return send(400, { error: 'Say on as true or false.' });
          const r = parts.set(String(body.id || '').slice(0, 40), body.on);
          return r.error ? send(400, r) : send(200, { offered: true, here: true, parts: r });
        }
        if (path === '/api/setup-open') {
          if (!setupOpen) return send(404, { error: 'Not offered here.' });
          if (!here) return send(403, { error: 'Open setup on the computer the monitor runs on.' });
          try { return send(200, await setupOpen()); }
          catch (e) { return send(409, { error: String(e && e.message || e).split('\n')[0].slice(0, 200) }); }
        }
        if (path === '/api/stop') {
          if (!onStop) return send(404, { error: 'Not offered here.' });
          if (!here) return send(403, { error: 'Stop it on the computer the monitor runs on.' });
          if (body.kept && body.kept !== kept) return send(409, { error: 'That stop was meant for another monitor.' });
          send(200, { ok: true }); setTimeout(onStop, 50); return undefined;
        }
        if (path === '/api/import-log') return send(200, app.importLog(String(body.text || '')));
        return send(404, { error: 'Not found' });
      }
      return send(405, { error: 'Not allowed' });
    } catch (e) {
      if (!e || !e.status) console.error(`[netmon] request failed: ${e && e.stack ? e.stack : e}`);
      if (res.headersSent) { res.end(); return undefined; }
      send(e && e.status ? e.status : 500, { error: e && e.status ? e.message : 'Something went wrong inside the monitor.' });
    }
    return undefined;
  });
  server.requestTimeout = 30e3; server.headersTimeout = 15e3; server.maxConnections = 200;
  // Seats: no one house address holds more than perAddress connections, all other devices together hold at most others, and
  // this computer has here of its own that no one else can use up. The three add up to the 200 above, so this computer is never shut out.
  // Past its seats a connection is closed at once. An address is forgotten as soon as its last connection closes.
  let hereOpen = 0; let othersOpen = 0; const perAddr = new Map();
  server.on('connection', (sock) => {
    if (isHere(sock)) {
      if (hereOpen >= seats.here) { sock.destroy(); return; }
      hereOpen++; sock.once('close', () => { hereOpen--; });
      return;
    }
    const who = bare(sock.remoteAddress);
    if ((perAddr.get(who) || 0) >= seats.perAddress || othersOpen >= seats.others) { sock.destroy(); return; }
    perAddr.set(who, (perAddr.get(who) || 0) + 1); othersOpen++;
    sock.once('close', () => { othersOpen--; const left = perAddr.get(who) - 1; if (left > 0) perAddr.set(who, left); else perAddr.delete(who); });
  });
  // Once the page is up, an error on the server is never the end of the monitor and is never silent: one plain line, at most one a minute.
  // A server that still listens goes on. One that no longer listens binds again to the same address and port after a pause,
  // which doubles after each failed try (a minute, up to ten) and starts again once it listens. A failed bind at start-up is not this: listen() rejects.
  const oneLine = makeErrorLog({ log, now });
  const MIN_PAUSE = 60e3; const MAX_PAUSE = 600e3;
  let up = false; let closing = false; let retry = null; let pause = MIN_PAUSE; let boundPort = port;
  const bindAgain = () => {
    if (closing || retry || server.listening) return;
    const wait = pause; pause = Math.min(pause * 2, MAX_PAUSE);
    retry = setTimer(() => { retry = null; if (!closing && !server.listening) server.listen(boundPort, bind); }, wait);
    if (retry && retry.unref) retry.unref();
  };
  const lasting = (e) => {
    oneLine('The page server', e, server.listening ? 'It is still listening.' : 'It is not listening now and will try again after a pause.');
    if (!server.listening) bindAgain();
  };
  // The house side: a plain listener on this computer's house address. Each connection it takes is handed to the server above, so the seats,
  // the time limits, who may open the page and everything else are the same code. It is never the end of the monitor: when it cannot
  // listen (no such address yet) it says one line and tries again a minute later. While it listens it looks once a minute whether this
  // computer's address is still the same one, and moves along when it changed: a listener whose address goes away is told nothing. That look asks the network nothing.
  let side = null; let sideTimer = null; let sideAt = null;
  const sideLater = () => { if (closing || sideTimer) return; sideTimer = setTimer(() => { sideTimer = null; sideUp(); }, MIN_PAUSE); if (sideTimer && sideTimer.unref) sideTimer.unref(); };
  const sideUp = () => {
    if (closing || !houseSide) return;
    let addr = null; try { addr = houseSide(); } catch { addr = null; }
    const fits = typeof addr === 'string' && isIP(addr) === 4 && isLanIp(addr);
    if (side && side.listening) { if (!fits || addr === sideAt) { sideLater(); return; } side.close(); side = null; }
    if (!fits) { oneLine('The page for the house', new Error('no house address'), 'It will look again in a minute. This computer can still open the page.'); sideLater(); return; }
    const s = net.createServer((sock) => { server.emit('connection', sock); });
    side = s; sideAt = addr;
    s.on('error', (e) => { oneLine('The page for the house', e, 'It will try again in a minute. This computer can still open the page.'); try { s.close(); } catch { /* not open */ } if (side === s) side = null; sideLater(); });
    s.listen(boundPort, addr, sideLater);
  };
  return {
    server,
    houseSide: () => (side && side.listening ? sideAt : null),
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, bind, () => {
        server.removeListener('error', reject);
        boundPort = server.address().port;
        if (!up) { up = true; server.on('error', lasting); server.on('listening', () => { pause = MIN_PAUSE; }); }
        if (!houseSide) { resolve(boundPort); return; }
        sideUp();
        if (side) { const s = side; const done = () => { s.removeListener('listening', done); s.removeListener('error', done); resolve(boundPort); }; s.once('listening', done); s.once('error', done); } else resolve(boundPort);
      });
    }),
    // Stops taking connections and closes the idle ones. A connection still open after the grace (a half-sent request, a held one) is cut,
    // so this always finishes within the grace.
    close: () => new Promise((resolve) => {
      closing = true; if (retry) clearTimer(retry); retry = null;
      if (sideTimer) clearTimer(sideTimer); sideTimer = null; if (side) { try { side.close(); } catch { /* not open */ } side = null; }
      const cut = setTimer(() => { if (server.closeAllConnections) server.closeAllConnections(); }, graceMs); if (cut && cut.unref) cut.unref();
      server.close(() => { clearTimer(cut); resolve(); });
      if (server.closeIdleConnections) server.closeIdleConnections();
    }),
  };
}
