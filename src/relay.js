// A second PC, cabled to the router: it reads the router's admin page itself and passes each reading on to the main PC.
// The main PC takes it on the router feed's own listener (ingest-server.js), so a reading is sealed and signed with the
// push key exactly as the router's own script would do it, and gets through the same checks.
// Nothing here signs in to the router or asks it anything: it only carries what the admin-page reader already read.
import http from 'node:http';
import { sealPush } from './push-crypto.js';
import { isHouseAddress, cleanText } from './util.js';
import { MAX_CLIENTS } from './sources/router-http.js';

const PATH = '/api/ingest/router';
const MAX_ANSWER = 64 * 1024 * 1024;
const answerOf = (chunks, size) => { if (!chunks.length || size > MAX_ANSWER) return {}; try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; } catch { return {}; } };
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Why `to` cannot be passed to, in plain words, or null. Only http://<an address inside the house>:<port>, nothing after it. */
export function relayProblem(to, houseAddress = isHouseAddress) {
  let u; try { u = new URL(String(to)); } catch { return 'The address to pass the router readings to is not a web address. It looks like http://192.168.1.67:8788'; }
  if (u.protocol !== 'http:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return 'The address to pass the router readings to must look like http://192.168.1.67:8788, with nothing after the port.';
  if (!u.port) return 'The address to pass the router readings to needs the port of the main PC\'s router feed, such as :8788.';
  if (!houseAddress(u.hostname)) return 'The router readings are only passed to an address inside the house.';
  return null;
}

/** One reading as the text that is sealed and posted. `from` is the name this PC was given in its settings (house.pc), if any, so the main PC's page can say who reads the router. */
export const relayText = (b, from = null, takesCode = false) => JSON.stringify({ relay: 1, clients: b.clients, info: b.info, ...(from ? { from } : {}), ...(takesCode ? { takesCode: true } : {}) });

/** The reading in a passed-on post: { clients, info }. Throws when the text is not one. At most MAX_CLIENTS devices. */
export function readRelay(text) {
  const o = JSON.parse(String(text));
  if (!isObject(o) || o.relay !== 1 || !Array.isArray(o.clients)) throw new Error('That was not a passed-on router reading.');
  const all = o.clients.filter(isObject);
  const from = typeof o.from === 'string' ? cleanText(o.from, 32) : null;
  return { clients: all.slice(0, MAX_CLIENTS), info: isObject(o.info) ? o.info : {}, ...(all.length > MAX_CLIENTS ? { truncated: true } : {}), ...(from ? { from } : {}), ...(o.takesCode === true ? { takesCode: true } : {}) };
}

/** Posts one reading. Resolves with the main PC's answer when it took it; rejects with plain words when it did not. One request, no retry. */
export function sendRelay(to, key, b, { now = Date.now, request = http.request, timeoutMs = 5000, from = null, takesCode = false } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(String(to));
    const post = sealPush(key, String(Math.floor(now() / 1000)), relayText(b, from, takesCode));
    const req = request({ host: u.hostname, port: Number(u.port), method: 'POST', path: PATH, agent: false, timeout: timeoutMs,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': post.body.length, 'X-Netmon-Ts': post.ts, 'X-Netmon-Iv': post.iv, 'X-Netmon-Sig': post.sig } }, (res) => {
      // The answer is small unless it carries a new copy of the program, which only a PC that said it takes one is sent.
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (takesCode && size <= MAX_ANSWER) chunks.push(c); });
      res.on('end', () => (res.statusCode === 200 ? resolve(answerOf(chunks, size)) : reject(new Error(res.statusCode === 403 ? 'the main PC did not accept it (the key, this PC\'s clock, or the address it expects the router side to send from)' : `the main PC answered ${res.statusCode}`))));
    });
    req.on('timeout', () => req.destroy(new Error('the main PC did not answer in time')));
    req.on('error', (e) => reject(new Error(e && e.code === 'ECONNREFUSED' ? 'nothing is listening there (is the router feed switched on at the main PC?)' : String((e && e.message) || e).split('\n')[0].slice(0, 120))));
    req.end(post.body);
  });
}
