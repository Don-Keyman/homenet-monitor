// the probe's pause between samples is a whole number of seconds from 1 to 3600. Made-up values only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PcSource } from '../src/sources/pc.js';

test('the PC probe interval is a whole number of seconds from 1 to 3600, and 5 when unreadable', () => {
  const sec = (intervalSec) => new PcSource({ intervalSec }).intervalSec;
  assert.equal(new PcSource().intervalSec, 5);
  assert.deepEqual([1, 5, 60, 3600].map(sec), [1, 5, 60, 3600]);
  assert.deepEqual([0, -3, 0.2].map(sec), [1, 1, 1], 'too small: no pause at all would be a loop');
  assert.deepEqual([3601, 1e12, Infinity].map(sec), [3600, 3600, 3600]);
  assert.equal(sec(7.4), 7); assert.equal(sec('30'), 30);
  for (const bad of [NaN, 'text', '', '  ', null, undefined, {}, [], true]) assert.equal(sec(bad), 5, String(bad));
});
