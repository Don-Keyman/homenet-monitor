import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLine, parseLog, splitLine, parseTimestamp, collapse } from '../src/sources/router-log.js';

const now = new Date(2026, 11, 10, 12, 0, 0);
const sample = readFileSync(new URL('./fixtures/router-syslog-sample.txt', import.meta.url), 'utf8');

test('timestamps take the current year, or last year when that would be in the future', () => {
  assert.equal(parseTimestamp('Dec', '9', '21:14:33', now).getFullYear(), 2026);
  assert.equal(parseTimestamp('Dec', '28', '21:14:33', now).getFullYear(), 2025);
});

test('splits tag, pid and message, with or without a router name', () => {
  const a = splitLine('Dec  9 21:14:34 dnsmasq-dhcp[2817]: DHCPACK(br0) 192.168.50.112 3a:11:22:33:44:55 Living-room-iPad', now);
  assert.equal(a.tag, 'dnsmasq-dhcp'); assert.equal(a.pid, 2817); assert.equal(a.host, null);
  const b = splitLine('Dec  9 22:50:00 GT-BE98_Pro-1A2B hostapd: eth6: STA x', now);
  assert.equal(b.host, 'GT-BE98_Pro-1A2B'); assert.equal(b.tag, 'hostapd');
  const c = splitLine('Dec  9 21:31:45 WAN Connection: WAN was restored.', now);
  assert.equal(c.tag, 'WAN Connection'); assert.equal(c.host, null);
  const d = splitLine('<13>Dec  9 21:14:33 wlceventd: wlceventd_proc_event(722): eth6: Assoc x', now);
  assert.equal(d.tag, 'wlceventd');
});

test('a Wi-Fi join reads as a sentence and uses the band map and names', () => {
  const e = parseLine('Dec  9 21:14:33 wlceventd: wlceventd_proc_event(722): eth6: Assoc 3A:11:22:33:44:55, status: Successful (0), rssi:-52',
    { now, names: new Map([['3a:11:22:33:44:55', "Family iPad"]]), bands: { eth6: '6 GHz' } });
  assert.equal(e.kind, 'wifi-join');
  assert.equal(e.title, "Family iPad joined 6 GHz Wi-Fi, strong signal");
  assert.equal(e.mac, '3a:11:22:33:44:55');
});

test('outside failed sign-ins are alerts; inside ones are warnings', () => {
  const out = parseLine('Dec  9 22:22:01 HTTP login: Detect abnormal logins at 5 times. The newest one was from 203.0.113.77.', { now });
  assert.equal(out.kind, 'login-fail'); assert.equal(out.severity, 'alert'); assert.equal(out.outside, true); assert.equal(out.count, 5);
  assert.equal(out.title, "Failed sign-ins to the router's admin page from an outside address (203.0.113.77)"); assert.equal(out.idTitle, `5 failed ${out.title.slice(7)}`); // the words events saved before 2026-12-26 were given their ids by
  const inside = parseLine("Dec  9 22:40:00 dropbear[9911]: Bad password attempt for 'admin' from 192.168.50.20:50122", { now });
  assert.equal(inside.severity, 'warn'); assert.equal(inside.outside, false);
});

test('lines that tell different numbers of tries stay apart: whether the router adds them up is not known, so they are not added together', () => {
  const at = (min, n) => `Dec  9 22:${min}:01 HTTP login: Detect abnormal logins at ${n} times. The newest one was from 192.168.50.23.`;
  assert.deepEqual(parseLog([at(10, 5), at(12, 10), at(14, 15)].join('\n'), { now }).events.map((e) => e.count), [5, 10, 15]);
  const both = [at(10, 5), at(10, 10)].map((l) => parseLine(l, { now }).ts.getTime()); assert.deepEqual(parseLog([at(10, 5), at(10, 10)].join('\n'), { now }).events.map((e) => e.idTs), both); // two in one second keep the ids they had, not "#1"
});

test('whole log: noise is dropped, bursts are folded, names are learned from DHCP', () => {
  const r = parseLog(sample, { now, bands: { eth6: '6 GHz', eth7: '5 GHz' } });
  assert.equal(r.lines, 20);
  assert.equal(r.recognised, 19);
  const kinds = r.events.map((e) => e.kind);
  assert.deepEqual(kinds, ['wifi-join', 'dhcp', 'wifi-leave', 'port-down', 'port-up', 'wan-up', 'login-fail', 'fw-drop',
    'router-service', 'login-fail', 'wifi-steer', 'wifi-join']);
  // The join happened before the DHCP line that names the device, and still gets the name.
  assert.equal(r.events[0].title, 'Living-room-iPad joined 6 GHz Wi-Fi, strong signal');
  const logins = r.events.find((e) => e.kind === 'login-fail');
  assert.equal(logins.count, 15, 'three bursts of five fold into one line');
  const drop = r.events.find((e) => e.kind === 'fw-drop');
  assert.match(drop.title, /Blocked an outside knock from 198\.51\.100\.9 aimed at remote desktop/);
  assert.match(r.events[4].title, /connected at 1 Gbps/);
});

test('collapse keeps separate lines when events are far apart', () => {
  const t = (min) => new Date(2026, 11, 9, 10, min);
  const evs = [0, 5, 40].map((m) => ({ kind: 'x', title: 't', ts: t(m) }));
  assert.equal(collapse(evs).length, 2);
});

const twoOdd = 'Dec  9 23:01:00 made-up-daemon[12]: frobnicated the widget 7\nDec  9 23:02:00 other-daemon: odd \x1b[2J text\n';

test('the import report counts every line once: read, noise or unmatched', () => {
  const r = parseLog(sample + twoOdd, { now, bands: { eth6: '6 GHz', eth7: '5 GHz' } });
  assert.equal(r.report.unmatched, 2);
  assert.equal(r.report.lines, r.report.read + r.report.noise + r.report.unmatched);
  assert.equal(r.report.lines, r.lines);
  assert.equal(r.unmatchedLines.length, 2);
  assert.equal(Object.values(r.report.byKind).reduce((a, b) => a + b, 0), r.report.read);
  assert.equal(r.report.byKind['wifi-join'] >= 1, true);
  assert.equal(parseLog(sample, { now }).report.unmatched, 0);
});

test('unmatched lines kept in memory are at most 200, each at most 300 characters', () => {
  const many = Array.from({ length: 250 }, (_, i) => `Dec  9 23:00:00 made-up-daemon: ${'x'.repeat(400)} ${i}`).join('\n');
  const r = parseLog(many, { now });
  assert.equal(r.report.unmatched, 250);
  assert.equal(r.unmatchedLines.length, 200);
  assert.ok(r.unmatchedLines.every((l) => l.length <= 300));
});

test('import-log --report prints the counts without control characters; without --report it prints no report', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-log-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'log.txt');
  writeFileSync(file, sample + twoOdd);
  const script = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
  const run = (...a) => spawnSync(process.execPath, [script, 'import-log', file, ...a], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  const withReport = run('--report');
  assert.equal(withReport.status, 0, withReport.stderr);
  assert.doesNotMatch(withReport.stdout, /\x1b/);
  assert.match(withReport.stdout, /2 not understood/);
  assert.match(withReport.stdout, /odd \[2J text/);
  const plain = run();
  assert.equal(plain.status, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /not understood/);
});

test('21. a line of a date, a long run of spaces and no colon is split in time that grows with its length, not with its square', () => {
  const stamp = 'Dec  9 21:14:33';
  const cost = (n) => { const line = stamp + ' '.repeat(n) + 'x'; let best = Infinity; for (let k = 0; k < 5; k++) { const t = process.hrtime.bigint(); for (let i = 0; i < 200; i++) splitLine(line, now); best = Math.min(best, Number(process.hrtime.bigint() - t)); } return best; };
  assert.equal(splitLine(stamp + ' '.repeat(1900) + 'x', now), null);
  const small = cost(200), large = cost(1900); // 9.5 times longer: about 10 times the work if it grows with the length, about 90 if it grows with the square
  assert.ok(large / Math.max(small, 1) < 40, `small ${small} ns, large ${large} ns`);
});

test('21. the split is the same as before for lines with spaces in odd places', () => {
  const stamp = 'Dec  9 21:14:33';
  for (const l of [stamp + '   x', stamp + '   ', stamp + ' tag no colon [12]', stamp + ' :x']) assert.equal(splitLine(l, now), null, JSON.stringify(l)); // one space is the gap, so ":x" has no tag at all
  const a = splitLine(stamp + '    kernel  [12]:   spaced out', now); assert.equal(a.tag, 'kernel'); assert.equal(a.pid, 12); assert.equal(a.msg, '  spaced out');
  const b = splitLine(stamp + '   : text with an empty tag', now); assert.equal(b.tag, ''); assert.equal(b.host, null); assert.equal(b.msg, 'text with an empty tag');
  const c = splitLine(stamp + '  [7]: x', now); assert.equal(c.tag, ''); assert.equal(c.pid, 7);
  const d = splitLine('<13>Dec  9 21:14:33 GT-BE98   hostapd: x', now); assert.equal(d.host, 'GT-BE98'); assert.equal(d.tag, 'hostapd');
});

test('22. parseLog leaves out lines dated after notAfter and counts them; without notAfter nothing changes', () => {
  const at = (h) => `Dec 10 ${h}:00:00 wlceventd: wlceventd_proc_event(685): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52`;
  const text = [at('09'), at('11'), at('12'), at('13'), 'Dec 10 13:30:00 WAN Connection: Ethernet link down.'].join('\n');
  const open = parseLog(text, { now });
  assert.equal(open.future, 0); assert.equal(open.report.future, 0); assert.equal(open.events.length, 5);
  const cut = parseLog(text, { now, notAfter: now.getTime() });
  assert.equal(cut.future, 2); assert.equal(cut.report.future, 2);
  assert.deepEqual(cut.events.map((e) => e.ts.getHours()), [9, 11, 12]); // exactly at the limit stays
  assert.equal(cut.report.read, 5); assert.equal(cut.report.read + cut.report.noise + cut.report.unmatched, cut.report.lines);
});

test('8. import-log prints no control characters from a reason or a detail in the log, with or without --report', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-log-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'log.txt');
  writeFileSync(file, [
    'Dec  9 21:14:33 wlceventd: wlceventd_proc_event(645): eth6: Deauth_ind 02:5E:10:00:00:A1, status: 0, reason: odd \x1b[2J\x07text\u202e (4), rssi:-71',
    'Dec  9 21:15:00 WAN Connection: Ethernet link down \x1b]0;made-up\x07 and more',
  ].join('\n'));
  const script = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
  for (const extra of [[], ['--report']]) {
    const r = spawnSync(process.execPath, [script, 'import-log', file, ...extra], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/, extra.join(' ')); // only the line ends are control characters
    assert.match(r.stdout, /odd \[2J text/); assert.match(r.stdout, /Ethernet link down/);
  }
});

test('a repeated word in a router or SSH line is read in time that grows with the length, not with its square', () => {
  const stamp = 'Dec  9 21:14:33';
  const cost = (tag, unit, n) => { const line = (stamp + ' ' + tag + ': ' + unit.repeat(Math.ceil(n / unit.length))).slice(0, n); let best = Infinity; for (let k = 0; k < 5; k++) { const t0 = process.hrtime.bigint(); for (let i = 0; i < 100; i++) parseLine(line, { now }); best = Math.min(best, Number(process.hrtime.bigint() - t0)); } return best; };
  for (const [tag, unit] of [['WAN Connection', 'cable'], ['miniupnpd', 'add'], ['miniupnpd', 'redirect '], ['dropbear', 'Bad password attempt'], ['dropbear', 'Max auth tries reached ']]) {
    const small = cost(tag, unit, 250), large = cost(tag, unit, 2000); // 8 times longer: about 8 times the work in step with the length, about 64 with the square
    assert.ok(large / Math.max(small, 1) < 30, tag + ' ' + unit + ': small ' + small + ' ns, large ' + large + ' ns');
  }
});

test('the cable, UPnP and SSH searches give what they gave when a word comes more than once or in another order', () => {
  const at = (tag, msg) => parseLine('Dec  9 21:14:33 ' + tag + ': ' + msg, { now });
  assert.equal(at('WAN Connection', 'Cable was unplugged')?.kind, 'wan-down');
  assert.equal(at('WAN Connection', 'unplugged the CABLE')?.kind, undefined); // unplugged comes first: no event
  assert.equal(at('WAN Connection', 'unplugged, then cable, then unplugged again')?.kind, 'wan-down');
  assert.equal(at('WAN Connection', 'cable\u2028unplugged')?.kind, undefined); // a line end is not crossed
  assert.equal(at('miniupnpd', 'ADD a mapping, port 8080 then port 9090')?.dport, 8080);
  assert.equal(at('miniupnpd', 'port 1 first, then redirect of port 2')?.dport, 2);
  assert.equal(at('miniupnpd', 'redirect add port x, port 33')?.dport, 33);
  assert.equal(at('miniupnpd', 'port 5 only')?.kind, undefined);
  assert.equal(at('dropbear', 'Bad password attempt for x from 203.0.113.9:22 and from 192.168.50.4')?.ip, '203.0.113.9');
  assert.equal(at('dropbear', 'from 203.0.113.9 then Max auth tries reached')?.kind, undefined);
  assert.equal(at('dropbear', 'Max auth tries reached from 192.168.50.4:1')?.severity, 'warn');
});

test('import-log without --report keeps the columns as they were, and an event with an unknown month does not crash it', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'netmon-log-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'log.txt');
  writeFileSync(file, [
    'Dec  9 21:14:33 wlceventd: wlceventd_proc_event(722): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52',
    'Dec  9 21:16:00 HTTP login: Failed login from 192.168.50.9',
    'Abc 10 10:00:00 wlceventd: wlceventd_proc_event(722): eth6: Assoc 02:5E:10:00:00:A1, status: Successful (0), rssi:-52',
  ].join('\n'));
  const script = fileURLToPath(new URL('../bin/netmon.js', import.meta.url));
  for (const extra of [[], ['--report']]) {
    const r = spawnSync(process.execPath, [script, 'import-log', file, ...extra], { env: { ...process.env, NETMON_HOME: home }, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no date\s+a device/i);
    if (!extra.length) {
      assert.match(r.stdout, /\S {4}a device \(02:5e:10:00:00:a1\) joined/i); // the sign column keeps its width
      assert.match(r.stdout, /\S {2}! [A-Z]\w* sign-in|\S {2}! Failed sign-in/);
    }
  }
});
