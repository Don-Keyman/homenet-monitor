// Requests that another web site makes through the visitor's browser, the headers on every answer, and the limits on the heavy reads. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';

async function withServer(app, opts, fn) {
  const web = createServer(app, { port: 0, bind: '127.0.0.1', ...opts });
  const p = await web.listen();
  try { await fn(p); } finally { await web.close(); }
}
/** A request with headers of our choosing (fetch will not send Host, Origin or Sec-Fetch-* as given). */
const ask = (port, path, headers = {}, method = 'GET', body = null) => new Promise((resolve, reject) => {
  const h = { Host: `127.0.0.1:${port}`, ...headers };
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: h, setHost: false }, (res) => {
    let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on('error', reject); req.end(body);
});
/** A stand-in app that counts the reads asked of it. */
const counting = () => {
  const app = createDemoApp(); const n = { history: 0, device: 0, snapshot: 0, hours: [] };
  const h = app.history.bind(app), d = app.device.bind(app), s = app.snapshot.bind(app);
  app.history = (l, hrs) => { n.history++; n.hours.push(hrs); return h(l, hrs); };
  app.device = (i, hrs) => { n.device++; n.hours.push(hrs); return d(i, hrs); };
  app.snapshot = () => { n.snapshot++; return s(); };
  return { app, n };
};

const ROUTES = ['/', '/api/session', '/api/snapshot', '/api/brief', '/api/history?link=internet&hours=6', '/api/device?id=d-pc&hours=24', '/api/events', '/api/coverage', '/api/health', '/api/autostart', '/api/nothing'];

test('a request a browser marks as from another site gets nothing, on every route, before any reading', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    const own = `http://127.0.0.1:${port}`;
    const refused = [
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' }, // another port or name on the same computer is another site's page
      { 'Sec-Fetch-Site': 'something-new' },
      { Origin: 'http://evil.example' },
      { Origin: 'null' },
      { Origin: `http://127.0.0.1:${port + 1}` },
      { Origin: 'not a url' },
      { 'Sec-Fetch-Site': 'same-origin', Origin: 'http://evil.example' }, // the two headers disagree
      { 'Sec-Fetch-Site': 'none', Origin: 'http://evil.example' },
      { 'Sec-Fetch-Site': 'cross-site', Origin: own },
    ];
    for (const route of ROUTES) for (const h of refused) {
      // The page itself may be visited by a clicked link; that is tested below. A foreign Origin on it is still refused.
      if ((route === '/' || route === '/index.html') && (!h.Origin || h.Origin === own)) continue;
      const r = await ask(port, route, h);
      assert.equal(r.status, 403, `${route} ${JSON.stringify(h)}`);
      assert.match(r.text, /another site/i);
    }
    assert.deepEqual([n.history, n.device, n.snapshot], [0, 0, 0]);
  });
});

test('requests with no marks, or marks of the page itself, pass as they did before', async () => {
  const { app } = counting();
  await withServer(app, {}, async (port) => {
    const own = `http://127.0.0.1:${port}`;
    const passing = [
      {}, // a command-line tool, or an old browser's plain navigation
      { 'Sec-Fetch-Site': 'same-origin' },
      { 'Sec-Fetch-Site': 'none' }, // typed in the address bar or a bookmark
      { Origin: own },
      { 'Sec-Fetch-Site': 'same-origin', Origin: own },
      { Origin: own.toUpperCase().replace('HTTP', 'http') },
    ];
    for (const h of passing) {
      for (const route of ['/', '/api/health', '/api/snapshot', '/api/history?link=internet&hours=1']) assert.equal((await ask(port, route, h)).status, 200, `${route} ${JSON.stringify(h)}`);
      assert.equal((await ask(port, '/api/nothing', h)).status, 404);
    }
  });
});

test('writes from another site are still refused, and the new check sits in front of them', async () => {
  const { app } = counting();
  await withServer(app, {}, async (port) => {
    const h = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' };
    const r = await ask(port, '/api/settings', h, 'POST', '{}');
    assert.equal(r.status, 403);
    assert.equal((await ask(port, '/api/settings', { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, 'POST', '{}')).status, 200);
  });
});

test('every answer says it cannot be framed or read by another site', async () => {
  const { app } = counting();
  await withServer(app, {}, async (port) => {
    for (const [route, h] of [['/', {}], ['/api/health', {}], ['/api/snapshot', {}], ['/api/history?link=internet', {}], ['/api/nothing', {}], ['/api/health', { 'Sec-Fetch-Site': 'cross-site' }], ['/api/ingest/router', {}]]) {
      const r = await ask(port, route, h); const x = r.headers;
      assert.equal(x['x-frame-options'], 'DENY', route);
      assert.equal(x['x-content-type-options'], 'nosniff', route);
      assert.equal(x['cross-origin-resource-policy'], 'same-origin', route);
      assert.match(x['content-security-policy'], /frame-ancestors 'none'/, route);
    }
    const page = (await ask(port, '/')).headers['content-security-policy'];
    assert.match(page, /default-src 'self'/); assert.match(page, /script-src 'nonce-/); assert.match(page, /connect-src 'self'/); // the page's own policy is kept
    assert.match((await ask(port, '/api/health')).headers['content-security-policy'], /default-src 'none'/);
    const post = await ask(port, '/api/settings', { 'Content-Type': 'application/json' }, 'POST', '{}');
    assert.equal(post.headers['x-frame-options'], 'DENY');
  });
});

test('the history and device reads are bounded to a week, which is the most the page asks for', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    await ask(port, '/api/history?link=internet&hours=720');
    await ask(port, '/api/device?id=d-pc&hours=99999');
    await ask(port, '/api/history?link=internet&hours=0');
    assert.deepEqual(n.hours, [168, 168, 6]); // 0 falls back to the default, as before
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/history?link=internet&hours=720`)).json()).hours, 168);
  });
});

test('the same heavy read asked again soon is answered from the last answer', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    const a = await ask(port, '/api/history?link=internet&hours=6');
    const b = await ask(port, '/api/history?link=internet&hours=6');
    assert.equal(a.status, 200); assert.equal(a.text, b.text);
    assert.equal(n.history, 1);
    await ask(port, '/api/history?link=internet&hours=24'); // another range is another read
    assert.equal(n.history, 2);
    await ask(port, '/api/device?id=d-pc&hours=24'); await ask(port, '/api/device?id=d-pc&hours=24');
    assert.equal(n.device, 1);
    // an answer for a signed-in visitor is not handed to one who is not: the sign-in check comes first
    await ask(port, '/api/snapshot'); await ask(port, '/api/snapshot');
    assert.equal(n.snapshot, 2); // the page's own refresh is never held back
  });
});

test('a run of different heavy reads is slowed down with a wait to try again, and the page refresh is not touched', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    const codes = [];
    for (let h = 1; h <= 14; h++) codes.push((await ask(port, `/api/history?link=internet&hours=${h}`)).status);
    assert.equal(codes.filter((c) => c === 200).length, 10);
    assert.deepEqual([...new Set(codes.slice(10))], [429]);
    const r = await ask(port, '/api/device?id=d-pc&hours=5');
    assert.equal(r.status, 429); assert.ok(Number(r.headers['retry-after']) >= 1);
    assert.equal(n.history, 10); assert.equal(n.device, 0);
    assert.equal((await ask(port, '/api/history?link=internet&hours=3')).status, 200); // a read already answered still comes back
    assert.equal((await ask(port, '/api/snapshot')).status, 200);
    assert.equal((await ask(port, '/api/events')).status, 200);
  });
});

const CLICK = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

test('a clicked link to the page passes and gets the page, with the framing headers', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    for (const h of [CLICK, { ...CLICK, 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'document' }]) {
      for (const route of ['/', '/index.html']) {
        const r = await ask(port, route, h);
        assert.equal(r.status, 200, `${route} ${JSON.stringify(h)}`);
        assert.match(r.text, /<script nonce="/);
        assert.equal(r.headers['x-frame-options'], 'DENY'); assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
        assert.equal(r.headers['cross-origin-resource-policy'], 'same-origin');
      }
    }
    assert.deepEqual([n.history, n.device, n.snapshot], [0, 0, 0]); // the page holds no readings
    const page = (await ask(port, '/', CLICK)).text;
    assert.ok(!/<script[^>]*\ssrc=|<link[^>]*href="(?!data:)/i.test(page)); // one file: nothing else is loaded from anywhere (the icon is written into the page)
  });
});

test('the same marks on the API, on other methods and on anything but the page are refused', async () => {
  const { app, n } = counting();
  await withServer(app, {}, async (port) => {
    for (const route of ROUTES.filter((r) => r !== '/')) assert.equal((await ask(port, route, CLICK)).status, 403, route);
    assert.equal((await ask(port, '/api/snapshot', CLICK)).status, 403);
    assert.equal((await ask(port, '/favicon.ico', CLICK)).status, 403);
    assert.equal((await ask(port, '/?x=1', { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://evil.example' })).status, 403);
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      for (const route of ['/', '/api/settings', '/api/login', '/api/stop']) assert.equal((await ask(port, route, { ...CLICK, 'Content-Type': 'application/json' }, method, '{}')).status, 403, `${method} ${route}`);
    }
    assert.deepEqual([n.history, n.device, n.snapshot], [0, 0, 0]);
  });
});

test('a cross-site frame, embed or object of the page is refused, whatever else it sends', async () => {
  const { app } = counting();
  await withServer(app, {}, async (port) => {
    for (const dest of ['iframe', 'frame', 'embed', 'object', 'image', 'script', 'empty']) for (const mode of ['navigate', 'no-cors', 'cors', 'nested-navigate']) {
      const r = await ask(port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Dest': dest });
      assert.equal(r.status, 403, `${mode} ${dest}`);
    }
    assert.equal((await ask(port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' })).status, 403);
    assert.equal((await ask(port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' })).status, 403);
  });
});

test('a signed-out visitor who arrives by a clicked link on a house address gets the page and the sign-in, and nothing else', async () => {
  const { app, n } = counting();
  // Not this computer, and a passcode is set: the visitor is signed out.
  const auth = { isSet: () => true, login: () => ({ ok: false }), sessions: { has: () => false, drop() {} } };
  await withServer(app, { isHere: () => false, auth }, async (port) => {
    assert.equal((await ask(port, '/', CLICK)).status, 200);
    assert.equal((await ask(port, '/api/session', CLICK)).status, 403); // the page asks this itself, from its own origin
    const s = await ask(port, '/api/session', { 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(s.status, 200); assert.deepEqual(JSON.parse(s.text), { here: false, signedIn: false, passcodeSet: true });
    for (const route of ['/api/snapshot', '/api/history?link=internet', '/api/device?id=d-pc']) {
      assert.equal((await ask(port, route, CLICK)).status, 403, route);
      assert.equal((await ask(port, route, { 'Sec-Fetch-Site': 'same-origin' })).status, 401, route);
    }
    assert.equal((await ask(port, '/api/login', { ...CLICK, 'Content-Type': 'application/json' }, 'POST', '{"passcode":"made-up-code-1"}')).status, 403);
    assert.deepEqual([n.history, n.device, n.snapshot], [0, 0, 0]);
  });
});
