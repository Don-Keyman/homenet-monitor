import test from 'node:test';
import assert from 'node:assert/strict';
import { guessBox, whatWorks } from '../src/box-guess.js';

test('the first box is guessed from its hardware address or its address, and never without a reason', () => {
  const asus = ['04', 'D4', 'C4', '00', '00', '01']; // a public ASUS maker prefix and a made-up tail, joined here so no whole address sits in the repo
  assert.equal(guessBox({ mac: asus.join('-'), ip: '192.168.50.1' }), 'asus');
  assert.equal(guessBox({ mac: asus.join(':').toLowerCase() }), 'asus');
  assert.equal(guessBox({ mac: '02-00-00-00-00-01', ip: '192.168.1.254' }), 'att');
  assert.equal(guessBox({ mac: '02-00-00-00-00-01', ip: '192.168.50.254' }), 'att'); // a gateway whose network number was changed
  assert.equal(guessBox({ mac: '02-00-00-00-00-01', ip: '192.168.50.25' }), null);
  assert.equal(guessBox({ mac: '02-00-00-00-00-01', ip: '192.168.50.1' }), null);
  assert.equal(guessBox({ mac: null, ip: null }), null);
  assert.equal(guessBox(), null);
});

test('each kind of first box gets its own words for what will work', () => {
  assert.match(whatWorks('asus')[0], /ASUS router/);
  assert.match(whatWorks('att')[0], /AT&T gateway/);
  assert.match(whatWorks(null)[1], /this computer's own numbers/);
});
