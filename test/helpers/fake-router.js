// A stand-in Wi-Fi router for tests: HTTPS on 127.0.0.1, a random port, its own certificate made at test time.
// Test code only; the app never starts it. Made-up values only.
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Three made-up devices, in the field shapes the router's client list uses.
export const DEFAULT_CLIENTS = [
  { mac: '02:00:00:00:00:01', name: 'made-up-tv', nickName: 'Made Up TV', ip: '192.168.50.11', isWL: '2', isOnline: '1', rssi: '-50', curTx: '1200', curRx: '600' },
  { mac: '02:00:00:00:00:02', name: 'made-up-phone', nickName: '', ip: '192.168.50.12', isWL: '1', isGN: '1', isOnline: '1', rssi: '-65', curTx: '286', curRx: '144' },
  { mac: '02:00:00:00:00:03', name: 'made-up-desk', nickName: '', ip: '192.168.50.13', isWL: '0', isOnline: '1', rssi: '0' },
];

export const LOOPBACK_NET = { name: 'test', address: '127.0.0.1', netmask: '255.0.0.0' };

// Without openssl the TLS tests fail, so a green run always means they ran. NETMON_ALLOW_TLS_SKIP=1 is the only way to skip.
export function tlsSkip() {
  if (spawnSync('openssl', ['version']).status === 0) return false;
  const reason = 'openssl is needed for these tests';
  if (process.env.NETMON_ALLOW_TLS_SKIP === '1') return reason;
  throw new Error(reason);
}

function makeCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'fake-router-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=stand-in-router'], { stdio: 'ignore' });
    const key = readFileSync(join(dir, 'k.pem')); const cert = readFileSync(join(dir, 'c.pem'));
    return { key, cert, fingerprint256: new X509Certificate(cert).fingerprint256 };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const manyClients = () => Array.from({ length: 5000 }, (_, i) => ({
  mac: `02:00:00:${((i >> 16) & 255).toString(16).padStart(2, '0')}:${((i >> 8) & 255).toString(16).padStart(2, '0')}:${(i & 255).toString(16).padStart(2, '0')}`,
  name: `made-up-${i}`, nickName: '', ip: `192.168.50.${2 + (i % 250)}`, isWL: '1', isOnline: '1', rssi: '-60',
}));

// The same shape as a real appGet.cgi answer (see ANSWER in test/router.test.js).
function answer(clients) {
  const list = {};
  for (const c of clients) list[c.mac] = { ...c };
  list.maclist = clients.map((c) => c.mac);
  return {
    get_clientlist: list,
    cpu_usage: { cpu1_total: '1000', cpu1_usage: '100' }, memory_usage: { mem_total: '2000', mem_used: '1000' },
    netdev: { INTERNET_rx: '0x1000', INTERNET_tx: '0x800', WIRED_rx: '0x100', WIRED_tx: '0x200', WIRELESS0_rx: '0x400', WIRELESS0_tx: '0x300' },
    wan0_state_t: '2', productid: 'GT-BE98_PRO', firmver: '3.0.0.6', buildno: '102', extendno: '00000-made-up',
    wl0_nband: '1', wl0_ifname: 'wl0', wl1_nband: '4', wl1_ifname: 'wl1', wl2_nband: '2', wl2_ifname: 'wl2',
    uptime: 'Thu, 10 Dec 2026 12:00:00 -0600(86400 secs since boot)',
  };
}

const SIGNED_OUT_PAGE = '<html><head><script>top.location.href="/Main_Login.asp";</script></head><body></body></html>';
const SETTINGS = { seat: ['free', 'taken'], data: ['ok', 'html', 'garbage', 'huge', 'many'] };

export async function startFakeRouter({ user = 'admin', password = 'made-up-pass-1', lockAfter = 5, clients = DEFAULT_CLIENTS } = {}) {
  const state = { seat: 'free', data: 'ok', code: null, delayMs: 0, password };
  const tokens = new Set(); const timers = new Set();
  let cutOnce = false; let wrongTries = 0; let tokenCount = 0; let pair = makeCertificate();

  const r = {
    host: '127.0.0.1', port: 0, fingerprint256: pair.fingerprint256, requests: [], loginAttempts: 0, signOuts: 0, connections: 0, // connections: every connection that reached the stand-in, whether or not a handshake or a request followed
    set(patch) {
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in state)) throw new Error(`The stand-in router has no setting called ${k}.`);
        if (SETTINGS[k] && !SETTINGS[k].includes(v)) throw new Error(`The stand-in router's ${k} cannot be ${v}.`);
        state[k] = v;
      }
    },
    async swapCertificate() {
      pair = makeCertificate(); server.setSecureContext({ key: pair.key, cert: pair.cert });
      r.fingerprint256 = pair.fingerprint256; return r.fingerprint256;
    },
    // The next answer is closed at the socket after half of its bytes, once.
    cutNext() { cutOnce = true; },
    // Stops listening and closes open connections; the certificate, port, sessions and counters are kept.
    async down() { await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }); },
    // Listens again on the same port with the same certificate.
    async up() { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(r.port, '127.0.0.1', resolve); }); },
    async stop() {
      for (const t of timers) clearTimeout(t); timers.clear();
      await new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    },
  };

  const tokenOf = (cookie) => { const m = /(?:^|;\s*)asus_token=([^;]*)/.exec(cookie || ''); return m ? m[1] : null; };

  function signIn(body) {
    r.loginAttempts++;
    if (state.code !== null) { const code = state.code; state.code = null; return { error_status: code }; }
    if (wrongTries >= lockAfter) return { error_status: '7' };
    if (state.seat === 'taken') return { error_status: '9' };
    const sent = Buffer.from(new URLSearchParams(body).get('login_authorization') || '', 'base64').toString('utf8');
    if (sent !== `${user}:${state.password}`) { wrongTries++; return { error_status: wrongTries >= lockAfter ? '7' : '3' }; }
    wrongTries = 0; const token = `tok-${++tokenCount}`; tokens.add(token); return { asus_token: token };
  }

  function appGet(cookie) {
    if (!tokens.has(tokenOf(cookie)) || state.data === 'html') return { type: 'text/html', body: SIGNED_OUT_PAGE };
    if (state.data === 'garbage') return { type: 'text/plain', body: 'made-up garbage, not JSON {' };
    if (state.data === 'huge') return { type: 'application/json', body: JSON.stringify({ ...answer(clients), padding: 'x'.repeat(3 * 1024 * 1024) }) };
    return { type: 'application/json', body: JSON.stringify(answer(state.data === 'many' ? manyClients() : clients)) };
  }

  function route(req, body) {
    if (req.method === 'POST' && req.url === '/login.cgi') return { status: 200, type: 'application/json', body: JSON.stringify(signIn(body)) };
    if (req.method === 'POST' && req.url === '/appGet.cgi') return { status: 200, ...appGet(req.headers.cookie) };
    if (req.method === 'GET' && req.url === '/Logout.asp') {
      r.signOuts++; tokens.delete(tokenOf(req.headers.cookie)); return { status: 200, type: 'text/html', body: SIGNED_OUT_PAGE };
    }
    return { status: 404, type: 'text/plain', body: 'Not found' };
  }

  const server = https.createServer({ key: pair.key, cert: pair.cert }, (req, res) => {
    // Record the request as soon as it arrives, so one cut off mid-body still leaves a trace; the body fills in as it comes.
    const entry = { method: req.method, path: req.url, cookie: req.headers.cookie ?? null, body: '' };
    r.requests.push(entry);
    req.setEncoding('utf8');
    req.on('error', () => {}); // an aborted request just stops here; it has no answer to send
    req.on('data', (d) => { entry.body += d; });
    req.on('end', () => {
      const body = entry.body;
      const out = route(req, body);
      const send = () => {
        if (cutOnce) {
          cutOnce = false; const half = Buffer.from(out.body).subarray(0, Math.floor(Buffer.byteLength(out.body) / 2));
          res.writeHead(out.status, { 'Content-Type': out.type, 'Content-Length': Buffer.byteLength(out.body) });
          res.write(half, () => setImmediate(() => res.socket.destroy())); return;
        }
        res.writeHead(out.status, { 'Content-Type': out.type }); res.end(out.body);
      };
      if (!state.delayMs) return send();
      const t = setTimeout(() => { timers.delete(t); send(); }, state.delayMs); timers.add(t);
    });
  });
  server.on('connection', () => { r.connections++; });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  r.port = server.address().port;
  return r;
}
