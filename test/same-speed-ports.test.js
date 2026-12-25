// Two live gateway ports at the same speed (the usual house: the PC and the router both at 1 gig): the PC's port is the one
// whose byte count moves in step with the PC's own adapter. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Monitor } from '../src/monitor.js';
import { DEFAULTS, merge } from '../src/config.js';

const NOW = Date.UTC(2026, 11, 10, 18, 31, 0); const MIN = 60e3; const MB = 1e6;

function run(steps, folder = mkdtempSync(join(tmpdir(), 'same-speed-')), keep = false) {
  const store = new Store(join(folder, 'history.db'));
  try {
    let t = NOW; const m = new Monitor({ config: { ...merge(DEFAULTS, {}), home: '/nonexistent' }, store, now: () => t });
    const roles = [];
    let pc = 0; let a = 0; let b = 0;
    for (const [dPc, dA, dB] of steps) {
      t += MIN; pc += dPc; a += dA; b += dB;
      m.onPc({ ts: t, host: 'MADE-UP', nic: { name: 'Ethernet', linkBps: 1e9, errors: 0, discards: 0, rxBytes: pc * 0.9, txBytes: pc * 0.1 }, downBps: 0, upBps: 0, programs: [], listeners: [] });
      m.onGateway({ ports: [{ name: 'Port 1', up: true, linkBps: 1e9, txBytes: a * 0.9, rxBytes: a * 0.1 }, { name: 'Port 2', up: true, linkBps: 1e9, txBytes: b * 0.9, rxBytes: b * 0.1 }], wifiClients: [] }, t);
      roles.push(m.gatewayPorts.map((p) => p.role || '-').join(' '));
    }
    return roles;
  } finally { store.close(); if (!keep) rmSync(folder, { recursive: true, force: true }); }
}

test('the port that moves with the PC is the PC\'s, after three reads that agree, and it stays', () => {
  const roles = run([[0, 0, 0], [5 * MB, 5.2 * MB, 40 * MB], [8 * MB, 7.9 * MB, 1 * MB], [3 * MB, 3.1 * MB, 90 * MB], [4 * MB, 4 * MB, 4.1 * MB], [6 * MB, 6 * MB, 20 * MB]]);
  assert.deepEqual(roles, ['- -', '- -', '- -', 'pc router', 'pc router', 'pc router']); // the fifth read cannot tell them apart, and changes nothing
});

test('no guess while the two ports cannot be told apart, or the PC is idle', () => {
  assert.deepEqual(run([[0, 0, 0], [5 * MB, 5 * MB, 5.1 * MB], [5 * MB, 5 * MB, 5.1 * MB], [5 * MB, 5 * MB, 5.1 * MB], [5 * MB, 5 * MB, 5.1 * MB]]).at(-1), '- -');
  assert.deepEqual(run([[0, 0, 0], [1000, 1000, 9 * MB], [1000, 1000, 9 * MB], [1000, 1000, 9 * MB], [1000, 1000, 9 * MB]]).at(-1), '- -');
});

test('a cable moved to the other port is followed after three reads', () => {
  const one = [5 * MB, 5 * MB, 50 * MB]; const other = [5 * MB, 50 * MB, 5 * MB];
  assert.deepEqual(run([[0, 0, 0], one, one, one, other, other, other]).slice(-4), ['pc router', 'pc router', 'pc router', 'router pc']);
});

test('the answer is kept across a restart: the first read after it already knows the ports', () => {
  const folder = mkdtempSync(join(tmpdir(), 'same-speed-')); const one = [5 * MB, 5 * MB, 50 * MB];
  assert.equal(run([[0, 0, 0], one, one, one], folder, true).at(-1), 'pc router');
  assert.deepEqual(run([[0, 0, 0]], folder), ['pc router']);
});
