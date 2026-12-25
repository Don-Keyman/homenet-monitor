// Task 14: the privacy guard. Every address and hardware address in the repository is made-up, or is on a reviewed list with its reason.
// The walk reads only inside the repository, skips .git (a folder, or a file in a git worktree) and node_modules, follows no link, and normalises line endings, so Windows and Linux agree.
// A failure reports the path, the line, the kind and the reason, and never the value, so a house address cannot reach the test output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockOwner } from '../src/names.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules']); // by name, whether it is a folder or a file

// Private addresses outside the two sample ranges that the address-rule tests need, to prove where a range starts and stops.
// Capped at 16, and none may be in 192.168/16 (V11). Nothing from the house goes here.
export const RANGE_ENTRIES = [
  { value: '10.0.0.0', why: "first address of the 10 range; appears only in the plan's own text" },
  { value: '10.0.0.1', why: 'the address-rule tests and the scrubber must treat a 10-range address as private' },
  { value: '172.16.0.0', why: "first address of the 172.16 range; appears only in the plan's own text" },
  { value: '172.16.0.1', why: 'the address-rule tests must treat a 172.16-range address as private' },
  { value: '172.31.255.254', why: "last usable address of the 172.16 range; appears only in the plan's own text" },
];
export const RANGE_EDGES = RANGE_ENTRIES.map((e) => e.value);
// Public addresses just outside a company block named in src/names.js, which the tests use to prove where a block stops.
// Each must give no owner from src/names.js. Everything inside a block is an entry in allowed-values.json whose reason starts 'company block'.
export const OWNER_BLOCK_EDGES = [
  { value: '140.82.128.4', why: 'just past a company block, proves where the block stops' },
  { value: '104.24.0.0', why: 'just past a company block, proves where the block stops' },
];

/*
 * What the finder does not cover, on purpose: a value split across a line break, a value written with percent signs or \u escapes,
 * a hardware address written with dots in groups of four, and twelve hex digits that are not in quotes.
 * Also not seen at all: a hardware address with a word of one to four hex digits joined on by its own separator, in front or behind,
 * other than the runs of seven and of fourteen named below (so not one after 'abc:', not a run of eight, and not the fourteen dashed bytes Windows shows as a DUID);
 * an IPv6 address written in full right after a word of one to four hex digits and a colon, such as 'add:';
 * a UTF-16 file with no byte order mark that has more than a few zero bytes on both sides of its two-byte pairs (it is skipped as binary).
 * Side effects: a run of six, seven or fourteen two-digit values, such as times, reads as hardware addresses; a four-part version number in a name needs a list entry;
 * and a word of one to four hex digits and a colon straight in front of a short IPv6 address is read as part of that address.
 * What it does cover: IPv4, IPv6 (short and full, digits only too, and right after a word and a colon), hardware addresses with colons or dashes
 * (right after or right before a ':' or a '-' too), twelve hex digits in quotes, the address in a run of seven bytes (a DHCP client id: its last six),
 * the two addresses in a router log's MAC= run of fourteen bytes, files saved as UTF-8 with a byte order mark or as UTF-16 with or without one,
 * and file and folder names.
 */

// Plain text saved as UTF-16 with no byte order mark has a zero in every second byte, nearly all of them on the same side.
const sixteenSide = (buf) => {
  let even = 0; let odd = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0) { if (i % 2) odd++; else even++; }
  return odd > 10 * even ? 'le' : even > 10 * odd ? 'be' : null;
};
const bigEnd = (buf) => Buffer.from(buf.subarray(0, buf.length - (buf.length % 2))).swap16().toString('utf16le'); // a last odd byte is dropped, not thrown on
const decode = (buf) => {
  let s;
  if (buf[0] === 0xff && buf[1] === 0xfe) s = buf.subarray(2).toString('utf16le');
  else if (buf[0] === 0xfe && buf[1] === 0xff) s = bigEnd(buf.subarray(2));
  else if (buf.includes(0)) {
    const side = sixteenSide(buf);
    if (!side) return null; // a binary file holds no readable address
    s = side === 'le' ? buf.toString('utf16le') : bigEnd(buf);
  } else s = buf.toString('utf8');
  return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
};

// A read that fails says which file or folder, by its path inside the repository made safe to print, and the error's code.
// The error's own words are dropped: they hold the full path on this computer, user folder and all.
const reading = (p, read) => {
  try { return read(); } catch (e) {
    const code = e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(e.code) ? e.code : 'no error code';
    throw new Error('could not read ' + (p ? safePath(p) : 'the top folder') + ': ' + code);
  }
};

/**
 * Every file as { path (always with /), text (line endings as \n) }, and every file and folder path. Links are left alone.
 * `io` is the two reads it makes, so a test can make one fail.
 */
export function walkAll(dir = ROOT, rel = '', out = { files: [], paths: [] }, io = { readdirSync, readFileSync }) {
  const entries = reading(rel, () => io.readdirSync(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const p = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { out.paths.push(p); walkAll(join(dir, e.name), p, out, io); continue; }
    if (!e.isFile()) continue;
    out.paths.push(p);
    const text = decode(reading(p, () => io.readFileSync(join(dir, e.name))));
    if (text !== null) out.files.push({ path: p, text });
  }
  return out;
}
export const walk = (dir = ROOT) => walkAll(dir).files;

const V4 = /(?<![\d.]|\\u[0-9a-f]{0,3})(?:\d{1,3}\.){3}\d{1,3}(?![\d]|\.\d)/g;
// An IPv6 address starts where no letter, digit or colon comes before it, or right after a word and a colon ('addr:', 'src:').
// The word has to hold a letter that is not a hex digit, or be five long, so it cannot be a part of the address itself.
const V6 = /(?:(?<![0-9a-zA-Z:])|(?<=(?:[g-zG-Z_][0-9a-zA-Z_]*|[0-9a-zA-Z_]{5}):))(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){0,6})?)(?![0-9a-zA-Z:]|\.\d)/gi;
// A hardware address is six hex pairs joined by ':' or by '-'. It may sit right after or right before a ':' or a '-', as after 'name-' or 'mac:'.
// What it may not have is one to four more hex digits joined on by its own separator: that is a longer run, a time or date, or part of an IPv6 address.
const WORD = '[0-9a-zA-Z_]';
const noMoreBefore = (sep) => `(?<![0-9a-f])(?<!(?<!${WORD})[0-9a-f]{1,4}${sep})`;
const noMoreAfter = (sep) => `(?![0-9a-f])(?!${sep}[0-9a-f]{1,4}(?!${WORD}))`;
const six = (sep) => `[0-9a-f]{2}(?:${sep}[0-9a-f]{2}){5}`;
const both = (shape) => new RegExp(shape(':') + '|' + shape('-'), 'gi');
const MAC = both((sep) => noMoreBefore(sep) + six(sep) + noMoreAfter(sep));
// A run of seven: one byte for the kind, then the address (a DHCP client id). The last six are the address.
const MAC_SEVEN = both((sep) => `(?<!${WORD})${noMoreBefore(sep)}[0-9a-f]{2}${sep}(${six(sep)})${noMoreAfter(sep)}`);
const MAC_RUN = new RegExp(noMoreBefore(':') + '(?:[0-9a-f]{2}:){13}[0-9a-f]{2}' + noMoreAfter(':'), 'gi'); // a router log's MAC= field: destination, source, type
const MAC_BARE = /(['"`])([0-9a-f]{12})\1/gi;

/** Every address-like value in one line, lower-cased, with its kind. */
export function findValues(text) {
  const found = [];
  for (const m of text.matchAll(V4)) if (m[0].split('.').every((o) => Number(o) <= 255)) found.push({ kind: 'ipv4', value: m[0] });
  for (const m of text.matchAll(V6)) if (m[0] !== '::') found.push({ kind: 'ipv6', value: m[0].toLowerCase() });
  for (const m of text.matchAll(MAC)) found.push({ kind: 'mac', value: m[0].toLowerCase() });
  for (const m of text.matchAll(MAC_SEVEN)) found.push({ kind: 'mac', value: (m[1] || m[2]).toLowerCase() });
  for (const m of text.matchAll(MAC_RUN)) { const b = m[0].toLowerCase().split(':'); found.push({ kind: 'mac', value: b.slice(0, 6).join(':') }, { kind: 'mac', value: b.slice(6, 12).join(':') }); }
  for (const m of text.matchAll(MAC_BARE)) found.push({ kind: 'mac', value: m[2].toLowerCase() });
  return found;
}

const octets = (v) => v.split('.').map(Number);
// Judged by the numbers, so a leading zero cannot hide a sample-range address.
const plain = (v) => octets(v).join('.');
const inV4 = (v, prefix) => plain(v).startsWith(prefix);
export const isPrivateV4 = (v) => { const [a, b] = octets(v); return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); };
const sampleRange = (v) => inV4(v, '192.168.1.') || inV4(v, '192.168.50.');
const docRange = (v) => inV4(v, '192.0.2.') || inV4(v, '198.51.100.') || inV4(v, '203.0.113.');
const docV6 = (v) => /^2001:0*db8(:|$)/.test(v);
const madeUpMac = (v) => /^02[:-]00[:-]00[:-]/.test(v) || /^020000[0-9a-f]{6}$/.test(v);

/**
 * What is wrong in the files and in the names of files and folders, as { path, line, kind, why }. The value itself is never in it.
 * A name that holds an address has the address replaced by <value> in the path it reports.
 */
export function notOnTheList(files, allowed, edges = RANGE_EDGES, paths = []) {
  const listed = new Set(allowed.map((a) => a.value.toLowerCase()));
  const judge = ({ kind, value }) => {
    if (kind === 'ipv4') {
      if (isPrivateV4(value)) return sampleRange(value) || edges.includes(plain(value)) ? null : 'a private address outside the two sample ranges';
      return docRange(value) || listed.has(value) ? null : 'not made-up and not on the list';
    }
    if (kind === 'ipv6') return docV6(value) || listed.has(value) ? null : 'not made-up and not on the list';
    return madeUpMac(value) || listed.has(value) ? null : 'not made-up and not on the list';
  };
  const bad = [];
  for (const f of files) {
    f.text.split('\n').forEach((line, i) => {
      for (const v of findValues(line)) { const why = judge(v); if (why) bad.push({ path: safePath(f.path), line: i + 1, kind: v.kind, why }); }
    });
  }
  for (const p of paths) {
    for (const v of findValues(p)) { const why = judge(v); if (why) bad.push({ path: safePath(p), line: 0, kind: v.kind, why: 'in a file or folder name: ' + why }); }
  }
  return bad;
}

// What safePath hides on top of the finder's own shapes. These are looser on purpose, so a name in a shape the finder does not see is still not printed whole.
// They hide some harmless things too, such as the end of a date in a file name; a path in a message only has to be good enough to find the file.
const LOOSE = [
  /[0-9a-f]{2}(?:[:-][0-9a-f]{2})+/gi, // any run of hex pairs joined by colons or dashes
  /\d+(?:\.\d+){3,}/g, // any dotted quad, and any longer run of numbers and dots
  /[0-9a-z:]*::[0-9a-z:]*/gi, // any run of letters, digits and colons that holds '::'
  /[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){2,}/gi, // three or more short hex groups joined by colons: an IPv6 address written in full
  /[0-9a-f]{12,}/gi, // twelve hex digits or more in a row
];

/**
 * A path made safe to print: every address-like run in it is replaced by <value>, matched on the path as written, in any case,
 * in every shape the finder knows and in the looser shapes above. A 14-byte MAC= run is masked whole, and so is twelve hex digits in quotes.
 * Every path this file puts in a message goes through this one function.
 */
export function safePath(p) {
  const spans = [];
  for (const re of [V4, V6, MAC_RUN, MAC, MAC_SEVEN, MAC_BARE, ...LOOSE]) for (const m of p.matchAll(re)) spans.push([m.index, m.index + m[0].length]);
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = ''; let at = 0;
  for (const [from, to] of spans) { if (to <= at) continue; out += p.slice(at, Math.max(at, from)) + '<value>'; at = to; }
  return out + p.slice(at);
}

/** The entries whose reason says 'company block' but whose address src/names.js does not give an owner for. */
export const badCompanyBlocks = (entries, owner = blockOwner) => entries.filter((e) => /^company block/i.test(e.why) && !(typeof owner(e.value) === 'string' && owner(e.value)));

const SECRET_NAMES = new Set(['config.json', 'router-guard.json', 'router-guard.lock', 'push-state.json', 'router-capture.json', 'router-check-report.txt', 'log-unmatched.txt', 'known_hosts', 'router-known-hosts']);
/** Paths of secret, settings, capture or report files, compared in lower case so the answer is the same on every system. */
export function secretFiles(paths) {
  return paths.filter((p) => { const n = p.split('/').pop().toLowerCase(); return SECRET_NAMES.has(n) || /\.(secret|pem|key)$/.test(n); }).map(safePath);
}

const LISTED = JSON.parse(readFileSync(join(ROOT, 'test/fixtures/allowed-values.json'), 'utf8'));
const ALLOWED = [...LISTED, ...OWNER_BLOCK_EDGES];
const ip = (...n) => n.join('.'); // built here so this file holds no private address of its own
const withTree = (fn) => { const d = mkdtempSync(join(tmpdir(), 'privacy-')); try { return fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };

test('the lists are short, and RANGE_EDGES holds nothing from 192.168/16', () => {
  assert.ok(RANGE_EDGES.length <= 16);
  assert.deepEqual(RANGE_EDGES.filter((v) => v.startsWith('192.168.')), []);
  for (const e of ALLOWED) { assert.equal(typeof e.value, 'string'); assert.ok(e.why && e.why.length > 3, e.value); }
  assert.equal(new Set(ALLOWED.map((e) => e.value.toLowerCase())).size, ALLOWED.length);
});

test('every company block entry is inside a block that src/names.js names, and the two edge values are outside', () => {
  assert.deepEqual(badCompanyBlocks(LISTED).map((e) => e.why), []);
  assert.ok(LISTED.filter((e) => /^company block/i.test(e.why)).length > 40);
  for (const e of OWNER_BLOCK_EDGES) assert.equal(blockOwner(e.value), null, e.why);
  // a made-up entry for an address in no block fails
  assert.equal(badCompanyBlocks([{ value: '192.0.2.5', why: 'company block, public fact in src/names.js' }]).length, 1);
  assert.equal(badCompanyBlocks([{ value: '192.0.2.5', why: 'Company block, public fact in src/names.js' }]).length, 1); // a capital letter does not skip the check
  assert.equal(badCompanyBlocks([{ value: '192.0.2.5', why: 'a mask' }]).length, 0);
});

test('the finder sees addresses in every shape, and the list cannot wave a private one through', () => {
  const kinds = (s) => findValues(s).map((x) => x.kind + ':' + x.value);
  assert.deepEqual(kinds(`a ${ip(10, 1, 2, 3)} b`), ['ipv4:' + ip(10, 1, 2, 3)]);
  assert.deepEqual(kinds('v 1.2.3.4.5 and 999.1.1.1'), []);
  assert.deepEqual(kinds('x 2001:db8::1 y'), ['ipv6:2001:db8::1']);
  assert.deepEqual(kinds('time 12:30:45'), []);
  assert.deepEqual(kinds('m AA-BB-CC-DD-EE-FF'), ['mac:aa-bb-cc-dd-ee-ff']);
  assert.deepEqual(kinds('k "3a1122334455"'), ['mac:3a1122334455']);
  // a router log's MAC= field is one run of fourteen bytes: destination, source, type
  assert.deepEqual(kinds('IN=br0 MAC=02:00:00:aa:aa:aa:02:00:00:bb:bb:bb:08:00 SRC=x'), ['mac:02:00:00:aa:aa:aa', 'mac:02:00:00:bb:bb:bb']);
  // a full IPv6 address with digits only
  const full = ['2001', '0', '0', '0', '0', '0', '0', '1'].join(':');
  assert.deepEqual(kinds('x ' + full), ['ipv6:' + full]);
  // a hardware address right after a '-' or a ':', and right before one
  const m6 = '02:00:00:00:00:01'; const d6 = '02-00-00-00-00-01';
  assert.deepEqual(kinds('name-' + m6), ['mac:' + m6]);
  assert.deepEqual(kinds('mac:' + m6), ['mac:' + m6]);
  assert.deepEqual(kinds('host:' + d6), ['mac:' + d6]);
  assert.deepEqual(kinds('dev-' + d6 + '-old.log'), ['mac:' + d6]);
  assert.deepEqual(kinds(m6 + ': seen today'), ['mac:' + m6]);
  assert.deepEqual(kinds('mac:02:00:00:aa:aa:aa:02:00:00:bb:bb:bb:08:00: in'), ['mac:02:00:00:aa:aa:aa', 'mac:02:00:00:bb:bb:bb']); // the run of fourteen too
  // a run of seven bytes, as in a DHCP client id: the last six are the address
  assert.deepEqual(kinds('id 01:' + m6), ['mac:' + m6]);
  assert.deepEqual(kinds('id=01-' + d6), ['mac:' + d6]);
  // six pairs inside something longer are still left alone: a date and time, a run of eight, an IPv6 address
  assert.deepEqual(kinds('at 2026-12-10-12-30-45'), []);
  assert.deepEqual(kinds('e ' + d6 + '-02-03'), []);
  assert.deepEqual(kinds('x 2001:db8:11:22:33:44:55:66'), ['ipv6:2001:db8:11:22:33:44:55:66']);
  // an IPv6 address right after a word and a colon, short and full
  assert.deepEqual(kinds('addr:2001:db8::1'), ['ipv6:2001:db8::1']);
  assert.deepEqual(kinds('src:' + full + ' down'), ['ipv6:' + full]);
  assert.deepEqual(kinds('a:hover::before'), []); // a style rule is not an address
  const file = (text) => [{ path: 'x', text }];
  assert.equal(notOnTheList(file(ip(172, 20, 1, 1)), [{ value: ip(172, 20, 1, 1), why: 'listed' }]).length, 1);
  assert.equal(notOnTheList(file(ip(10, 0, 0, 1)), [], [ip(10, 0, 0, 1)]).length, 0);
  assert.equal(notOnTheList(file('192.168.50.9 203.0.113.5 02:00:00:00:00:01 192.168.1.20'), []).length, 0);
  assert.equal(notOnTheList(file(ip(8, 8, 4, 4)), []).length, 1);
});

test('a failure never shows the value it found', () => {
  const planted = [ip(10, 77, 88, 99), ['fd12', '3456', '789a'].join(':') + '::1', ['02', '5e', '77', '88', '99', 'aa'].join(':')];
  const report = JSON.stringify(notOnTheList([{ path: 'a.txt', text: 'one ' + planted.join(' and ') + ' here' }], [], RANGE_EDGES, ['x_' + planted[0] + '.log']));
  assert.ok(report.includes('"kind":"ipv4"') && report.includes('"kind":"ipv6"') && report.includes('"kind":"mac"'));
  assert.ok(report.includes('a.txt') && report.includes('"line":1'));
  for (const bit of ['77', '88', '99', 'fd12', '3456', '789a', '5e:77', 'aa']) assert.equal(report.includes(bit), false, bit);
});

test('the walk stays inside the repository, skips .git however it is made, and reads what Windows writes', () => {
  const files = walk();
  assert.ok(files.length > 50);
  for (const f of files) {
    assert.ok(!f.path.includes('\\') && !f.path.startsWith('/'), safePath(f.path));
    assert.ok(!f.path.split('/').some((p) => SKIP.has(p)), safePath(f.path));
    assert.equal(f.text.includes('\r'), false, safePath(f.path));
  }
  assert.ok(files.some((f) => f.path === 'README.md') && files.some((f) => f.path === 'src/util.js'));
  withTree((d) => {
    const addr = ip(10, 66, 55, 44);
    writeFileSync(join(d, '.git'), 'gitdir: ' + addr + '\n'); // a worktree's .git is a file
    mkdirSync(join(d, 'node_modules')); writeFileSync(join(d, 'node_modules', 'a.txt'), addr);
    writeFileSync(join(d, 'crlf.txt'), 'a\r\nb ' + addr + '\r\n');
    writeFileSync(join(d, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('x ' + addr, 'utf16le')]));
    const be = Buffer.from('y ' + addr, 'utf16le').swap16(); writeFileSync(join(d, 'utf16be.txt'), Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
    writeFileSync(join(d, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(addr)]));
    // UTF-16 with no byte order mark, both ways round, and one cut short by a byte
    writeFileSync(join(d, 'plain16.txt'), Buffer.from('z ' + addr + '\r\n', 'utf16le'));
    writeFileSync(join(d, 'plain16be.txt'), Buffer.concat([Buffer.from('w ' + addr, 'utf16le').swap16(), Buffer.from([0])]));
    writeFileSync(join(d, 'bin.dat'), Buffer.from([0, 1, 2, 0]));
    try { symlinkSync(ROOT, join(d, 'link')); } catch { /* a system that does not allow links has none to follow */ }
    const got = walk(d);
    assert.deepEqual(got.map((f) => f.path).sort(), ['bom.txt', 'crlf.txt', 'plain16.txt', 'plain16be.txt', 'utf16.txt', 'utf16be.txt']);
    assert.equal(got.find((f) => f.path === 'plain16.txt').text, 'z ' + addr + '\n');
    assert.equal(got.find((f) => f.path === 'crlf.txt').text, 'a\nb ' + addr + '\n');
    for (const f of got) assert.equal(notOnTheList([f], []).length, 1, safePath(f.path)); // each is read and its address is found
  });
});

test('an address in a file or folder name is found', () => {
  withTree((d) => {
    mkdirSync(join(d, 'sub-' + ip(10, 66, 55, 44))); writeFileSync(join(d, 'sub-' + ip(10, 66, 55, 44), 'ok.txt'), 'fine');
    const { files, paths } = walkAll(d);
    const bad = notOnTheList(files, [], RANGE_EDGES, paths);
    assert.equal(bad.length, 2);
    assert.ok(bad.every((b) => b.path.includes('<value>') && b.line === 0 && !JSON.stringify(b).includes('66')));
  });
});

test('a name that holds an address never reaches the output, in any case or shape', () => {
  const hex = (...b) => b.join(':');
  const planted = [
    hex('02', '5E', '77', '88', '99', 'AA'), // upper-case hardware address
    ['FD12', '3456', '789A'].join(':') + '::1', // upper-case IPv6
    hex('AA', 'B1', 'C2', 'D3', 'E4', 'F5', 'A6', 'B7', 'C8', 'D9', 'EA', 'FB', '08', '00'), // a MAC= run of 14 bytes
    ['5E', '77', '88', '99', '0A', '1B'].join(''), // twelve hex digits
    ip(10, 66, 55, 44), // a private address, as a folder name
  ];
  const names = ['x_' + planted[0] + '.log', 'y_' + planted[1] + '.log', 'MAC=' + planted[2] + '.txt', '"' + planted[3] + '"', planted[4] + '/Config.JSON'];
  const shown = (fn) => { let m = ''; try { assert.deepEqual(fn(), []); } catch (e) { m = e.message; } return m + JSON.stringify(fn()); };
  const outputs = [shown(() => notOnTheList([], [], RANGE_EDGES, names)), shown(() => secretFiles(names)), shown(() => notOnTheList([{ path: names[0], text: 'a ' + ip(10, 1, 2, 3) }], []))];
  assert.ok(outputs[0].includes('<value>') && outputs[1].includes('<value>'));
  for (const out of outputs) {
    const low = out.toLowerCase();
    for (const v of planted) for (let i = 0; i + 4 <= v.length; i++) assert.equal(low.includes(v.slice(i, i + 4).toLowerCase()), false, 'a part of a name shows: ' + v.slice(i, i + 4));
  }
  assert.equal(secretFiles(names).length, 1); // the secret-looking file in the address-named folder is still found
  assert.equal(notOnTheList([], [], RANGE_EDGES, names).length, 6); // the 14-byte run gives two reports
});

test('a name in a shape the finder does not see is still not printed whole', () => {
  const b = ['5E', '77', '88', '99', '0A', '1B'];
  const v6 = ['FD12', '3456', '789A'].join(':') + '::1';
  // [what comes before, the value, what comes after]; the finder sees nothing in the first seven
  const names = [
    ['abc-', b.join('-'), '.log'], // a hardware address after three hex digits and its own separator
    ['abc:', b.join(':'), '.log'],
    ['id-', [...b, 'C2', 'D3'].join('-'), '.txt'], // a run of eight
    ['duid-', ['00', '01', '00', '01', '2F', '3E', '4D', '5C', ...b].join('-'), '.txt'], // fourteen with dashes
    ['v', ip(10, 66, 55, 44) + '.7', '.txt'], // five numbers with dots
    ['ab:', v6.replace('::', ':0:0:0:0:'), '.log'], // a full IPv6 address after a short hex word and a colon
    ['y_', v6, 'zz.log'], // letters straight after an IPv6 address
    ['dev-', b.join('-'), '.log'], // the two shapes the finder used to miss
    ['addr:', v6, '.log'],
  ];
  names.slice(0, 7).forEach((n) => assert.deepEqual(findValues(n.join('')), [], 'the finder sees it after all: ' + n[0]));
  const text = 'a ' + ip(8, 8, 4, 4); // something else is wrong in the file, so its path is printed
  for (const [before, value, after] of names) {
    const name = before + value + after;
    const outputs = [safePath(name), safePath('docs/' + name + '/notes.md'), JSON.stringify(notOnTheList([{ path: name, text }], [])), JSON.stringify(secretFiles([name + '/config.json']))];
    for (const out of outputs) {
      assert.ok(out.includes('<value>'), before);
      for (let i = 0; i + 4 <= value.length; i++) assert.equal(out.toLowerCase().includes(value.slice(i, i + 4).toLowerCase()), false, 'a part of a name shows after ' + before);
    }
  }
  // names with nothing address-like in them are printed as they are
  for (const p of ['README.md', 'src/sources/router-http.js', 'test/router-e2e.test.js', 'docs/working-together.md']) assert.equal(safePath(p), p);
});

test('a file or folder the walk cannot read is named by its safe path and the error code, never by the full path', () => {
  withTree((d) => {
    const addr = ip(10, 66, 55, 44);
    mkdirSync(join(d, 'sub')); writeFileSync(join(d, 'sub', 'x-' + addr + '.txt'), 'fine'); writeFileSync(join(d, 'ok.txt'), 'fine');
    // the error Node gives: its words hold the whole path
    const refuse = (code, path) => { throw Object.assign(new Error(code + ": permission denied, open '" + path + "'"), { code, path }); };
    const thrown = (io, dir = d) => { try { walkAll(dir, '', undefined, io); } catch (e) { return e; } return assert.fail('the walk did not stop'); };
    const sub = join(d, 'sub'); const inSub = join(sub, 'x-' + addr + '.txt');
    const cases = [
      [thrown({ readdirSync, readFileSync: (p) => (p === inSub ? refuse('EACCES', p) : readFileSync(p)) }), 'could not read sub/x-<value>.txt: EACCES'],
      [thrown({ readdirSync: (p, o) => (p === sub ? refuse('EPERM', p) : readdirSync(p, o)), readFileSync }), 'could not read sub: EPERM'],
      [thrown({ readdirSync, readFileSync: () => { throw new Error('odd, at ' + d); } }), 'could not read ok.txt: no error code'],
      [thrown(undefined, join(d, 'gone-' + addr)), 'could not read the top folder: ENOENT'], // a real failed read, not a made one
    ];
    for (const [e, words] of cases) {
      assert.equal(e.message, words);
      assert.equal(e.cause, undefined); assert.equal(e.path, undefined); // nothing of the first error rides along
      assert.equal(e.message.includes(d) || e.message.includes(tmpdir()) || e.message.includes('66'), false);
    }
    assert.equal(walkAll(d).files.length, 2); // and with nothing in the way, the same tree is read
  });
});

test('every address and MAC in the tree is on the reviewed list', () => {
  const { files, paths } = walkAll();
  assert.deepEqual(notOnTheList(files, ALLOWED, RANGE_EDGES, paths), []);
});

test('no secret, settings, capture or report file is in the tree, whatever the case of its name', () => {
  assert.deepEqual(secretFiles(['a/Config.JSON', 'x.PEM', 'k/Id.Key', 'Router-Guard.Lock', 'KNOWN_HOSTS', 'ok.json', 'keys.md', 'a/b.Secret']), ['a/Config.JSON', 'x.PEM', 'k/Id.Key', 'Router-Guard.Lock', 'KNOWN_HOSTS', 'a/b.Secret']);
  assert.deepEqual(secretFiles(walkAll().paths), []);
});
