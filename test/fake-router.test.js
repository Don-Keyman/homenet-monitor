// The stand-in router that later tests sign in to. Made-up values only: it listens on 127.0.0.1 and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import tls from 'node:tls';
import { tlsSkip, startFakeRouter } from './helpers/fake-router.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// A plain POST to the stand-in; it has its own made-up certificate, so this one call does not check it.
const post = (r, path, body, token) => new Promise((resolve, reject) => {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) };
  if (token) headers.Cookie = `asus_token=${token}`;
  const req = https.request({ host: r.host, port: r.port, path, method: 'POST', headers, rejectUnauthorized: false, agent: false }, (res) => {
    let data = ''; res.setEncoding('utf8'); res.on('data', (d) => { data += d; }); res.on('end', () => resolve(data));
  });
  req.on('error', reject); req.end(body);
});

test('stand-in router: signs in, serves the device list, counts wrong tries, and shows a new certificate after a swap', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter({ lockAfter: 3 });
  try {
    const bad = await post(r, '/login.cgi', 'login_authorization=' + b64('admin:made-up-wrong'));
    assert.equal(JSON.parse(bad).error_status, '3'); assert.equal(r.loginAttempts, 1);
    const ok = JSON.parse(await post(r, '/login.cgi', 'login_authorization=' + b64('admin:made-up-pass-1')));
    assert.match(ok.asus_token, /^tok-\d+$/);
    const data = JSON.parse(await post(r, '/appGet.cgi', 'hook=x', ok.asus_token));
    assert.equal(Object.keys(data.get_clientlist).filter((k) => k !== 'maclist').length, 3);
    const before = r.fingerprint256; const after = await r.swapCertificate();
    assert.notEqual(after, before); assert.equal(r.requests.length, 3);
  } finally { await r.stop(); }
});

test('stand-in router: records a request whose body never fully arrives', { skip: tlsSkip() }, async () => {
  const r = await startFakeRouter();
  try {
    const sock = tls.connect({ host: r.host, port: r.port, rejectUnauthorized: false });
    await new Promise((resolve, reject) => { sock.once('secureConnect', resolve); sock.once('error', reject); });
    sock.write('POST /login.cgi HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/x-www-form-urlencoded\r\n'
      + 'Cookie: asus_token=tok-made-up\r\nContent-Length: 500\r\n\r\nlogin_authorization=');
    // Wait until the stand-in has the request (a short poll, 2 s at most), then cut the connection mid-body.
    for (let i = 0; i < 200 && r.requests.length === 0; i++) await new Promise((res) => setTimeout(res, 10));
    sock.destroy();
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(r.requests.length, 1);
    assert.equal(r.requests[0].method, 'POST'); assert.equal(r.requests[0].path, '/login.cgi');
    assert.equal(r.requests[0].cookie, 'asus_token=tok-made-up');
  } finally { await r.stop(); }
});
