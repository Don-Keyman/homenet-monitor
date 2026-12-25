// Windows PowerShell started by the app never inherits PSModulePath: from PowerShell 7 that variable names folders whose
// modules Windows PowerShell cannot load, and then no secret can be saved or read ("Windows could not store that").
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dropPsModulePath } from '../src/win-paths.js';

test('PSModulePath is dropped however it is spelled, and the rest stays', () => {
  assert.deepEqual(dropPsModulePath({ PSModulePath: 'C:\\made-up\\7\\Modules', PSMODULEPATH: 'x', SystemRoot: 'C:\\Windows', Path: 'p' }), { SystemRoot: 'C:\\Windows', Path: 'p' });
});

test('the program drops it before any command runs, so every program it starts is without it', () => {
  // -r loads a tiny checker first, which prints the variable when the program exits; "help" starts nothing.
  const probe = 'data:text/javascript,process.on("exit",()=>process.stderr.write("PSM="+String(process.env.PSModulePath)))';
  const r = spawnSync(process.execPath, ['--import', probe, fileURLToPath(new URL('../bin/netmon.js', import.meta.url)), 'help'], { encoding: 'utf8', env: { ...process.env, PSModulePath: 'C:\\made-up\\7\\Modules' } });
  assert.equal(r.status, 0); assert.match(r.stderr, /PSM=undefined$/);
});
