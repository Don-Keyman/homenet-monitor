// The keeper's deciding part, driven with a made-up clock, a made-up start, a made-up port check and a made-up log.
// Nothing here starts a program, opens a port or waits real time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decide, runKeeper, WAITS_MS, MIN_WAIT_MS, MAX_RESTARTS, STEADY_MS } from '../src/keeper.js';

const M = 60e3;
const MIN = 5 * M; // the shortest wait

/** A made-up world: endings are handed out in order, and each run lasts what the script says. */
function world({ runs, busy = [], throwLog = false, onSleep = null }) {
  let t = 1_700_000_000_000; const w = { starts: 0, sleeps: [], lines: [], probes: 0, asked: false };
  const script = [...runs]; const busyScript = [...busy];
  w.opts = {
    now: () => t,
    startMonitor: async () => {
      w.starts += 1;
      const r = script.shift();
      if (!r) throw new Error('the keeper started more than the script allows');
      t += r.ran ?? 1000;
      if (r.asks) w.asked = true;
      if (r.throws) throw new Error('could not start');
      return { code: r.code ?? null, signal: r.signal ?? null };
    },
    portBusy: async () => { w.probes += 1; return busyScript.shift() ?? false; },
    lost: () => (w.asked ? (w.other ? 'other' : 'gone') : null),
    sleep: async (ms) => { w.sleeps.push(ms); t += ms; if (onSleep) onSleep(w); },
    log: (line) => { if (throwLog) throw new Error('disk full'); w.lines.push(line); },
  };
  return w;
}

test('the waits are 5, 5, 10, 15 and 15 minutes, at most 5 restarts, never under 5 minutes', () => {
  assert.deepEqual(WAITS_MS, [5, 5, 10, 15, 15].map((m) => m * M));
  assert.equal(MAX_RESTARTS, 5);
  assert.equal(MIN_WAIT_MS, MIN);
  assert.ok(WAITS_MS.every((w) => w >= MIN_WAIT_MS));
});

test('decide: exit code 0 is a stop that was asked for', () => {
  assert.deepEqual(decide({ restarts: 0 }, { code: 0, signal: null }, 5), { action: 'stop' });
  assert.deepEqual(decide({ restarts: 4 }, { code: 0, signal: null }, 5), { action: 'stop' });
});

test('decide: a code, a signal or a failed start is unexpected', () => {
  for (const e of [{ code: 1, signal: null }, { code: null, signal: 'SIGKILL' }, { code: 0, signal: 'SIGTERM' }, { failed: true }]) {
    assert.deepEqual(decide({ restarts: 0 }, e, 5), { action: 'wait', waitMs: MIN, restarts: 1 }, JSON.stringify(e));
  }
});

test('decide: no wait is ever under 5 minutes, however the run went', () => {
  for (let restarts = 0; restarts <= 6; restarts++) for (const ran of [-5, 0, 1, MIN, STEADY_MS - 1, STEADY_MS, STEADY_MS * 3]) {
    const d = decide({ restarts }, { code: 1 }, ran);
    if (d.action === 'wait') assert.ok(d.waitMs >= MIN, `${restarts} ${ran}`);
  }
});

for (const [name, run] of [['a non-zero code', { code: 3 }], ['an ending by signal', { signal: 'SIGKILL' }], ['a start that throws', { throws: true }]]) {
  test(`${name}: started again after 5, 5, 10, 15, 15 minutes, then it gives up with one line`, async () => {
    const w = world({ runs: Array.from({ length: 6 }, () => run) });
    assert.equal(await runKeeper(w.opts), 'gave-up');
    assert.equal(w.starts, 6); // the first start and five restarts
    assert.deepEqual(w.sleeps, [5, 5, 10, 15, 15].map((m) => m * M));
    assert.equal(w.lines.length, 6); // five restarts and the giving up
    assert.match(w.lines[5], /giving up after the monitor ended unexpectedly 6 times\. The monitor is not started again/);
    assert.equal(w.lines.filter((l) => /giving up/.test(l)).length, 1);
    for (const l of w.lines) assert.match(l, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
  });
}

test('exit code 0 starts nothing again, and writes nothing', async () => {
  const w = world({ runs: [{ code: 0 }] });
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 1); assert.deepEqual(w.sleeps, []); assert.deepEqual(w.lines, []);
});

test('an unexpected end and then a clean stop: the stop stays stopped', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }] });
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 2); assert.deepEqual(w.sleeps, [MIN]);
});

test('the monitor ended, the licence was taken away during the wait: no start follows, and one line says it was told to stop', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }], onSleep: (x) => { x.asked = true; } });
  assert.equal(await runKeeper(w.opts), 'told-to-stop');
  assert.equal(w.starts, 1);
  assert.equal(w.probes, 0, 'not even a port check');
  assert.equal(w.lines.length, 2);
  assert.match(w.lines[0], /Starting it again in 5 minutes/);
  assert.match(w.lines[1], /^\d{4}-\d\d-\d\dT\S+ Home network monitor keeper: it was told to stop/);
});

test('a licence that is gone before the first start means nothing is started', async () => {
  const w = world({ runs: [{ code: 1 }] }); w.asked = true;
  assert.equal(await runKeeper(w.opts), 'told-to-stop');
  assert.equal(w.starts, 0);
});

test('the licence taken away while the monitor ran, when it then ended with a signal: no restart', async () => {
  const w = world({ runs: [{ signal: 'SIGKILL', asks: true }, { code: 0 }] });
  assert.equal(await runKeeper(w.opts), 'told-to-stop');
  assert.equal(w.starts, 1); assert.deepEqual(w.sleeps, []);
});

test('a clean end (exit code 0) writes no line at all, whatever the licence says: gone or held by a newer keeper', async () => {
  for (const other of [false, true]) {
    const w = world({ runs: [{ code: 0, asks: true }] }); w.other = other;
    assert.equal(await runKeeper(w.opts), 'stopped');
    assert.deepEqual(w.lines, [], 'the error log stays empty'); assert.equal(w.starts, 1);
  }
});

test('an exit code Windows reports as an unsigned number is shown as the signed one', async () => {
  const w = world({ runs: [{ code: 4294967295 }, { code: 2147483647 }, { code: 2147483648 }, { code: 3221225477 }, { code: 0 }] });
  await runKeeper(w.opts);
  assert.match(w.lines[0], /ended with exit code -1\. Starting/);
  assert.match(w.lines[1], /ended with exit code 2147483647\. Starting/);
  assert.match(w.lines[2], /ended with exit code -2147483648\. Starting/);
  assert.match(w.lines[3], /ended with exit code -1073741819\. Starting/);
});

test('the licence taken away while the port check ran: no start', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }] });
  w.opts.portBusy = async () => { w.asked = true; return false; };
  assert.equal(await runKeeper(w.opts), 'told-to-stop');
  assert.equal(w.starts, 1);
});

test('a newer keeper took over during the wait: no start follows, and one line says so', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }], onSleep: (x) => { x.asked = true; x.other = true; } });
  assert.equal(await runKeeper(w.opts), 'replaced');
  assert.equal(w.starts, 1); assert.equal(w.probes, 0);
  assert.match(w.lines[w.lines.length - 1], /^\d{4}-\d\d-\d\dT\S+ Home network monitor keeper: a newer keeper took over, so this one ends and starts nothing\.$/);
});

test('the clock is not part of any licence decision: a clock a year ahead and a year back changes nothing', async () => {
  for (const jump of [365 * 24 * 3600e3, -365 * 24 * 3600e3]) {
    const w = world({ runs: [{ code: 1 }, { code: 0 }] });
    const clock = w.opts.now; let t0 = 0; w.opts.now = () => clock() + (t0++ % 2 ? jump : 0); // the clock steps between the keeper's looks
    w.opts.sleep = async (ms) => { w.sleeps.push(ms); };
    const r = await runKeeper(w.opts);
    assert.equal(r, 'stopped'); assert.equal(w.starts, 2);
  }
  const gone = world({ runs: [{ code: 1 }, { code: 0 }], onSleep: (x) => { x.asked = true; } });
  const c = gone.opts.now; let n = 0; gone.opts.now = () => c() + (n++ % 2 ? 365 * 24 * 3600e3 : 0);
  assert.equal(await runKeeper(gone.opts), 'told-to-stop'); assert.equal(gone.starts, 1);
});

test('a licence check that throws does not stop the keeper', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }] });
  w.opts.lost = () => { throw new Error('no'); };
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 2);
});

test('a run that stayed up for an hour clears the count', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 1 }, { code: 1, ran: STEADY_MS }, { code: 1 }, { code: 0 }] });
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.deepEqual(w.sleeps, [5, 5, 5, 5].map((m) => m * M));
  const short = world({ runs: [{ code: 1 }, { code: 1 }, { code: 1, ran: STEADY_MS - 1 }, { code: 0 }] });
  await runKeeper(short.opts);
  assert.deepEqual(short.sleeps, [5, 5, 10].map((m) => m * M));
});

test('something already answers on the port: no second start, and it counts as a failed try', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }], busy: [true] });
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 2); // the first, and the one after the busy try
  assert.deepEqual(w.sleeps, [MIN, MIN]);
  assert.equal(w.probes, 2);
  assert.match(w.lines[1], /already answers/);
});

test('a port that stays busy uses up the tries; the giving-up line says so and does not claim the monitor ended each time', async () => {
  const w = world({ runs: [{ code: 1 }], busy: [true, true, true, true, true, true] });
  assert.equal(await runKeeper(w.opts), 'gave-up');
  assert.equal(w.starts, 1);
  assert.deepEqual(w.sleeps, [5, 5, 10, 15, 15].map((m) => m * M));
  const last = w.lines[w.lines.length - 1];
  assert.match(last, /giving up after the monitor ended unexpectedly once and 5 times something already answered on the page port/);
  assert.doesNotMatch(last, /unexpectedly 6 times/);
});

test('a log write that throws does not stop the keeper', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 1 }, { code: 0 }], throwLog: true });
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 3);
});

test('a port check that throws does not stop the keeper', async () => {
  const w = world({ runs: [{ code: 1 }, { code: 0 }] });
  w.opts.portBusy = async () => { throw new Error('no'); };
  assert.equal(await runKeeper(w.opts), 'stopped');
  assert.equal(w.starts, 2);
});

test('the log line holds the date, the exit code or the signal name and nothing else from the run', async () => {
  const w = world({ runs: [{ code: 7 }, { signal: 'SIGKILL' }, { code: 0 }] });
  await runKeeper(w.opts);
  assert.match(w.lines[0], /^\S+ Home network monitor ended with exit code 7\. Starting it again in 5 minutes \(restart 1 of 5\)\.$/);
  assert.match(w.lines[1], /was ended by signal SIGKILL\. Starting it again in 5 minutes/);
});

test('the deciding file imports nothing', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/keeper.js', import.meta.url)), 'utf8');
  assert.doesNotMatch(src, /^import /m);
});
