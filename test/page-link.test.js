// The page's address as the commands print it and knock at it. Nothing here opens a connection or looks a name up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { selfHost, onlyHere, inLink, hereAt, linkProblem } from '../src/page-link.js';

test('the printed link opens: an IPv6 address stands in brackets, and this computer\'s own addresses are localhost', () => {
  const link = (bind) => hereAt({ bind });
  for (const bind of ['127.0.0.1', '0.0.0.0', '::', '::1', 'localhost', '::ffff:127.0.0.1']) assert.equal(link(bind), 'localhost', bind);
  assert.equal(link('192.168.50.20'), '192.168.50.20'); assert.equal(link('fd00::1'), '[fd00::1]'); assert.equal(inLink('my-pc'), 'my-pc');
  assert.equal(new URL(`http://${link('fd00::1')}:8787/`).port, '8787');
  assert.equal(selfHost('::'), '127.0.0.1'); assert.equal(onlyHere('::ffff:127.0.0.1'), true); assert.equal(onlyHere('::ffff:192.168.50.1'), false); assert.equal(onlyHere('1270.example'), false);
});

test('a name the page would turn away is said under the link, and one it takes is not', () => {
  assert.match(linkProblem({ bind: 'my-pc' }), /turns "my-pc" away[^.]*\. Add that name to "allowHosts"/);
  assert.equal(linkProblem({ bind: 'my-pc', allowHosts: ['My-PC'] }), null);
  for (const bind of ['127.0.0.1', '0.0.0.0', '::', '192.168.50.20', 'fd00::1', 'localhost']) assert.equal(linkProblem({ bind }), null, bind);
});
