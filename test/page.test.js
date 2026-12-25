// The page is put together from web/index.html and the design files in web/design/ (src/page.js).
// The app's own files are checked as they are; every refusal is checked on made-up files in a temporary folder.
// Made-up data only. The server checks stay on this computer's own loopback address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemblePage, assemblePageSync, MARKER, ICON_MARKER, PageProblem } from '../src/page.js';
import { createServer } from '../src/server.js';
import { createDemoApp } from '../src/app.js';
import { loadPage, pageText } from './helpers/page.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const T0 = Date.UTC(2026, 11, 10, 18, 31, 0);
const HTML = ['<!DOCTYPE html>', '<html><head>', '<style>', MARKER, '</style>', '</head><body><p>Made-up page</p>', '<script>', 'var madeUp = 1;', '</script>', '</body></html>', ''].join('\n');
const GOOD = { 'index.html': HTML, 'design/index.css': '@import "one.css";\n@import "two.css";\n', 'design/one.css': 'a{color:red}\n', 'design/two.css': 'b{color:blue}\n' };
/** The made-up page with these styles in it: everything before the marker line, the styles, everything after it. */
const filled = (css, html = HTML) => { const [before, after] = html.split(MARKER); return before + css + after.replace(/^\r?\n/, ''); };

/** A made-up web folder in a temporary place: the good files, with some changed, or left out when given as null. Every read has finished before the folder goes. */
async function inFolder(changes, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'netmon-page-'));
  try {
    mkdirSync(join(dir, 'design'));
    for (const [name, text] of Object.entries({ ...GOOD, ...changes })) if (text !== null) writeFileSync(join(dir, name), text);
    return await fn(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Both forms refuse with the same plain words: one line, and never the folder's full path on this computer. */
async function refused(changes, words, setUp = () => {}) {
  await inFolder(changes, async (dir) => {
    setUp(dir);
    let sync = null; try { assemblePageSync(dir); } catch (e) { sync = e; }
    const waited = await assemblePage(dir).then(() => null, (e) => e);
    for (const e of [sync, waited]) {
      assert.ok(e instanceof PageProblem, 'not refused: ' + JSON.stringify(changes));
      assert.match(e.message, words);
      assert.equal(e.message.includes(dir) || e.message.includes(tmpdir()), false, 'the words hold a full path');
      assert.doesNotMatch(e.message, /[\r\n]/);
    }
    assert.equal(sync.message, waited.message);
  });
}

async function withServer(opts, fn) {
  const web = createServer(createDemoApp(), { port: 0, bind: '127.0.0.1', ...opts });
  const port = await web.listen();
  try { await fn(`http://127.0.0.1:${port}`); } finally { await web.close(); }
}

test('the page as the app puts it together has no marker left, one style block, and styles that begin with the tokens banner', async () => {
  const page = assemblePageSync();
  assert.equal(page.includes(MARKER), false); assert.equal(page.includes('NETMON_DESIGN'), false);
  assert.equal(page.match(/<style\b/gi).length, 1); assert.equal(page.match(/<\/style/gi).length, 1);
  const css = /<style>\r?\n([\s\S]*)<\/style>/.exec(page)[1];
  assert.ok(css.startsWith('/* ---- tokens:'), 'the styles begin with the tokens banner');
  assert.match(css, /\}\r?\n$/, 'the last rule ends its line right before the closing tag');
  // The rest of the page is as it was written: its start and end, the sample page's marker, and its one script.
  assert.ok(page.startsWith('<!DOCTYPE html>')); assert.match(page, /<\/html>\r?\n$/);
  assert.ok(page.includes('<!--NETMON_INLINE-->')); assert.equal(page.split('<script').length, 2);
  assert.equal(await assemblePage(), page, 'the two forms give the same text');
});

test('the design files go in exactly as they are, in the listed order: nothing is added and nothing is taken out', async () => {
  const one = '/* first */\r\na::before{content:"$& $1 $\' $` $$ \\u00e9 \u00e9"}\r\n\r\n'; // text a careless replace would change, Windows line ends, a blank last line
  const two = 'b{color:blue} /* no line end after this */';
  // Listed the other way round, with a capital, single quotes and odd spacing. An @import inside a comment lists nothing.
  const index = '/* @import "not-listed.css"; */\n@import "two.css";\n\n  @IMPORT  \'one.css\' ;\n/* never closed: @import "nor-this.css";';
  await inFolder({ 'design/index.css': index, 'design/one.css': one, 'design/two.css': two }, async (dir) => {
    assert.equal(assemblePageSync(dir), filled(two + one)); assert.equal(await assemblePage(dir), filled(two + one));
  });
  // The marker's own line end goes with it, whichever kind it is, and a marker with no line end after it is swapped too.
  const windows = HTML.replace(/\n/g, '\r\n'); const tight = HTML.replace(MARKER + '\n', MARKER);
  assert.ok(windows.includes('<style>\r\n' + MARKER + '\r\n</style>')); assert.ok(tight.includes(MARKER + '</style>'));
  await inFolder({ 'index.html': windows }, (dir) => assert.equal(assemblePageSync(dir), windows.replace(MARKER + '\r\n', 'a{color:red}\nb{color:blue}\n')));
  await inFolder({ 'index.html': tight }, (dir) => assert.equal(assemblePageSync(dir), tight.replace(MARKER, 'a{color:red}\nb{color:blue}\n')));
  await inFolder({}, (dir) => assert.equal(assemblePageSync(dir), HTML.replace(MARKER + '\n', 'a{color:red}\nb{color:blue}\n')));
});

test('an edit to a design file shows the next time the page is put together', async () => {
  await inFolder({}, async (dir) => {
    assert.equal(await assemblePage(dir), filled('a{color:red}\nb{color:blue}\n'));
    writeFileSync(join(dir, 'design', 'one.css'), 'a{color:green}\n');
    assert.equal(await assemblePage(dir), filled('a{color:green}\nb{color:blue}\n')); assert.equal(assemblePageSync(dir), filled('a{color:green}\nb{color:blue}\n'));
    writeFileSync(join(dir, 'design', 'three-3.css'), 'i{color:grey}\n'); writeFileSync(join(dir, 'design', 'index.css'), '@import "three-3.css";\n@import "one.css";\n');
    assert.equal(await assemblePage(dir), filled('i{color:grey}\na{color:green}\n'));
  });
});

test('a page with no design marker, or with more than one, is refused', async () => {
  await refused({ 'index.html': HTML.replace(MARKER + '\n', '') }, /^web\/index\.html has lost its design marker/);
  await refused({ 'index.html': HTML.replace(MARKER, MARKER + '\n' + MARKER) }, /^web\/index\.html has the design marker \S+ 2 times/);
  await refused({ 'index.html': HTML + '<!-- ' + MARKER + ' -->' + MARKER }, /3 times/);
  await refused({ 'index.html': null }, /^web\/index\.html is missing\.$/);
});

test('a design file is listed by a plain file name in its own folder, and anything else is refused', async () => {
  const plant = (dir) => { writeFileSync(join(dir, 'outside.css'), 'i{color:grey}\n'); mkdirSync(join(dir, 'design', 'sub')); writeFileSync(join(dir, 'design', 'sub', 'inner.css'), 'i{color:grey}\n'); };
  const names = ['../outside.css', '..\\outside.css', './one.css', 'sub/inner.css', 'sub\\inner.css', '/made-up/one.css', 'C:/made-up/one.css', 'C:\\made-up\\one.css', 'file:///made-up/one.css',
    'https://example.com/one.css', '//example.com/one.css', 'One.css', 'one.CSS', 'one.scss', 'one.css.txt', 'one', '.css', 'o ne.css', ' one.css', 'one.css ', 'one.css\n', 'one..css', 'on_e.css', 'one.css?v=2', 'one.css#x', 'one.css:x', 'on\u00e9.css', '%6fne.css', ''];
  for (const name of names) {
    for (const q of ['"', "'"]) await refused({ 'design/index.css': '@import "two.css";\n@import ' + q + name + q + ';\n' }, /^web\/design\/index\.css lists ".*"\. A design file is listed by its plain name/, plant);
  }
  await refused({ 'design/index.css': '@import "' + 'x'.repeat(500) + '/one.css";\n' }, /lists "x{60}\.\.\."\. A design file/); // a long name is cut short in the words
  // An @import in any other shape cannot be followed, so it is refused too, wherever it stands.
  const shapes = ['@import url("one.css");', '@import url(one.css);', '@import "one.css" screen;', '@import "one.css" layer(base);', '@import one.css;', '@import "one.css" "two.css";',
    '@import "one.css"\n@import "two.css";', '@import;', '@import "one.css', '@import "one.css\';', 'a::after{content:"@import"}'];
  for (const shape of shapes) await refused({ 'design/index.css': '@import "two.css";\n' + shape + '\n' }, /^web\/design\/index\.css has an @import line the app cannot follow/);
  // The plain names themselves are fine: small letters, digits and dashes.
  await inFolder({ 'design/index.css': '@import "one.css";@import"a-1.css";\n', 'design/a-1.css': 'i{color:grey}\n' }, (dir) => assert.equal(assemblePageSync(dir), filled('a{color:red}\ni{color:grey}\n')));
});

test('a listed file that is not there, or cannot be read, is refused in plain words', async () => {
  await refused({ 'design/two.css': null }, /^web\/design\/index\.css lists "two\.css", and there is no such file in web\/design\.$/);
  await refused({ 'design/index.css': null }, /^web\/design\/index\.css is missing\.$/);
  await refused({ 'design/two.css': null }, /^web\/design\/two\.css could not be read( \([A-Z0-9_]+\))?\.$/, (dir) => mkdirSync(join(dir, 'design', 'two.css'))); // a folder where the file should be
});

test('an index.css that lists nothing is refused', async () => {
  for (const text of ['', '\n\n', '/* nothing listed yet */\n', '/* @import "one.css"; */\n', 'a{color:red}\n', '@charset "utf-8";\n']) await refused({ 'design/index.css': text }, /^web\/design\/index\.css lists no design files/);
});

test('a design file that holds "</style", in any letter case, is refused', async () => {
  for (const bad of ['</style>', '</STYLE>', '</Style\n>', 'a{color:red}\n/* </style */\n', 'a::after{content:"</sTyLe"}', '</style']) {
    await refused({ 'design/one.css': bad }, /^web\/design\/one\.css has "<\/style" in it/);
    await refused({ 'design/two.css': 'b{color:blue}\n' + bad }, /^web\/design\/two\.css has "<\/style" in it/);
    await refused({ 'design/index.css': GOOD['design/index.css'] + '/* ' + bad + ' */\n' }, /^web\/design\/index\.css has "<\/style" in it/);
  }
  await inFolder({ 'design/one.css': 'a{color:red} /* <style> and < /style and <\\/style are only text */\n' }, (dir) => assert.ok(assemblePageSync(dir).includes('only text')));
});

test('the page server sends the page put together, with nothing changed but the mark on its script', async () => {
  await withServer({}, async (base) => {
    for (const route of ['/', '/index.html']) {
      const r = await fetch(base + route); const html = await r.text();
      assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8'); assert.equal(r.headers.get('cache-control'), 'no-cache');
      const nonce = /script-src 'nonce-([^']+)'/.exec(r.headers.get('content-security-policy'))[1];
      assert.equal(html.replace(`<script nonce="${nonce}">`, '<script>'), await assemblePage());
      assert.match(html, /<style>\r?\n\/\* ---- tokens:/);
    }
  });
});

test('the page server reads the page again for every request, so an edit shows on the next load', async () => {
  await inFolder({}, async (dir) => {
    await withServer({ readPage: () => assemblePage(dir) }, async (base) => {
      const styles = async () => /<style>\n([\s\S]*)<\/style>/.exec(await (await fetch(base + '/')).text())[1];
      assert.equal(await styles(), 'a{color:red}\nb{color:blue}\n');
      writeFileSync(join(dir, 'design', 'two.css'), 'b{color:teal}\n');
      assert.equal(await styles(), 'a{color:red}\nb{color:teal}\n');
    });
  });
});

test('when the page cannot be put together the answer is a 500 with one plain sentence, and the reason goes to the error log only', async () => {
  const SENTENCE = "The page could not be put together, and the monitor's error log says why.";
  const lines = []; const clock = { t: T0 };
  await inFolder({ 'design/two.css': null }, async (dir) => {
    await withServer({ readPage: () => assemblePage(dir), log: (l) => lines.push(l), now: () => clock.t }, async (base) => {
      const ask = async (route = '/') => { const r = await fetch(base + route); return { status: r.status, type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy'), text: await r.text() }; };
      const a = await ask();
      assert.equal(a.status, 500); assert.equal(a.type, 'application/json; charset=utf-8'); assert.equal(a.text, JSON.stringify({ error: SENTENCE }));
      assert.match(a.csp, /default-src 'none'/); // the plain answer's own policy, with no script mark in it
      // Nothing of the reason, of a file's name or place, or of where in the code it failed is in the answer.
      assert.doesNotMatch(a.text, /two|\.css|\.js|web\/|design|[\\/]|\bat \w/); assert.equal(a.text.includes(dir) || a.text.includes(tmpdir()), false);
      assert.deepEqual(lines, ['[netmon] The page\'s own files had an error. web/design/index.css lists "two.css", and there is no such file in web/design.']);
      assert.equal(lines[0].includes(dir) || lines[0].includes(tmpdir()), false, 'the log line holds no full path either');
      // Asked again and again, the same reason is said once a minute at most. The other page route counts with it.
      assert.equal((await ask('/index.html')).status, 500); assert.equal((await ask()).text, a.text); assert.equal(lines.length, 1);
      // A new reason is said at once.
      writeFileSync(join(dir, 'design', 'two.css'), 'b{color:blue}</style>\n');
      assert.equal((await ask()).text, a.text); assert.equal(lines.length, 2); assert.match(lines[1], /^\[netmon\] The page's own files had an error\. web\/design\/two\.css has "<\/style" in it/);
      await ask(); assert.equal(lines.length, 2);
      clock.t += 61e3; await ask();
      assert.equal(lines.length, 3); assert.match(lines[2], /two\.css has "<\/style" in it.* 1 more like it came since the last line\.$/);
      // The rest of the monitor goes on answering all the while, and once the file is right the page is back on the next load.
      assert.equal((await fetch(base + '/api/health')).status, 200);
      writeFileSync(join(dir, 'design', 'two.css'), 'b{color:blue}\n');
      const ok = await ask(); assert.equal(ok.status, 200); assert.match(ok.text, /<script nonce="/); assert.match(ok.csp, /script-src 'nonce-/);
      assert.equal(lines.length, 3);
    });
  });
});

test('a failure that is not one of the page\'s own refusals is answered as any other fault inside the monitor', async (t) => {
  const said = []; t.mock.method(console, 'error', (line) => { said.push(String(line)); });
  const lines = [];
  await withServer({ readPage: async () => { throw new Error('made-up fault'); }, log: (l) => lines.push(l) }, async (base) => {
    const r = await fetch(base + '/');
    assert.equal(r.status, 500); assert.deepEqual(await r.json(), { error: 'Something went wrong inside the monitor.' });
  });
  assert.equal(said.length, 1); assert.match(said[0], /^\[netmon\] request failed: Error: made-up fault/); assert.deepEqual(lines, []);
});

test('a test that loads web/index.html gets the page put together, however the path is written, and a page with the marker left in is refused', async () => {
  const whole = assemblePageSync();
  const ways = [fileURLToPath(new URL('../web/index.html', import.meta.url)), join(ROOT, 'web', 'index.html'), join(ROOT, 'test', '..', 'web', 'index.html')];
  if (process.platform === 'win32') ways.push(ways[0].toUpperCase(), ways[0].replace(/\\/g, '/'));
  for (const file of ways) assert.equal(pageText(file), whole, file.slice(ROOT.length));
  const page = await loadPage(ways[1], { answers: { 'api/session': { status: 401, body: {} } } });
  assert.equal(typeof page.html(), 'string');
  await inFolder({ 'whole.html': filled('a{color:red}\n') }, async (dir) => {
    assert.equal(pageText(join(dir, 'whole.html')), filled('a{color:red}\n')); // any other page is read as it is
    assert.throws(() => pageText(join(dir, 'index.html')), /still has the design marker/);
    await assert.rejects(loadPage(join(dir, 'index.html')), /still has the design marker/);
  });
});

test('the page carries its own icon and the lines a phone needs to open it from the home screen like an app', async () => {
  const page = assemblePageSync();
  assert.equal(page.includes(ICON_MARKER), false, 'no icon marker is left');
  // The SVG goes in with plain line ends, whatever this computer checked the file out with (Windows gives it its own).
  const svg = Buffer.from(readFileSync(join(ROOT, 'web/design/icon.svg'), 'utf8').replace(/\r\n/g, '\n')); const png = readFileSync(join(ROOT, 'web/design/icon.png'));
  assert.ok(page.includes(`<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${svg.toString('base64')}">`));
  assert.ok(page.includes(`<link rel="apple-touch-icon" sizes="180x180" href="data:image/png;base64,${png.toString('base64')}">`));
  // A PNG, 180 by 180: the size a phone's home screen asks for.
  assert.equal(png.subarray(1, 4).toString(), 'PNG'); assert.equal(png.readUInt32BE(16), 180); assert.equal(png.readUInt32BE(20), 180);
  for (const line of ['<meta name="apple-mobile-web-app-title" content="Home network">', '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">']) assert.ok(page.includes(line), line);
  assert.ok(page.indexOf('apple-touch-icon') < page.indexOf('</head>'), 'the icon sits in the head');
  assert.equal(await assemblePage(), page, 'the two forms give the same text');
  // The sample page carries the icon too.
  assert.ok(readFileSync(join(ROOT, 'dist/preview.html'), 'utf8').includes(`data:image/png;base64,${png.toString('base64')}`));
});

test('the icon is the same text on every computer: an SVG checked out with Windows line ends gives the lines a plain one gives', async () => {
  const withMarker = HTML.replace('<style>', `${ICON_MARKER}\n<style>`);
  const pages = [];
  for (const svg of ['<svg>\n<path/>\n</svg>\n', '<svg>\r\n<path/>\r\n</svg>\r\n']) {
    await inFolder({ 'index.html': withMarker, 'design/icon.svg': svg, 'design/icon.png': 'png' }, async (dir) => {
      pages.push(assemblePageSync(dir)); assert.equal(await assemblePage(dir), pages[pages.length - 1]);
    });
  }
  assert.equal(pages[1], pages[0]);
  assert.ok(pages[0].includes(`data:image/svg+xml;base64,${Buffer.from('<svg>\n<path/>\n</svg>\n').toString('base64')}">`));
});

test('the icon marker: once at most, and its files must be there', async () => {
  const withMarker = HTML.replace('<style>', `${ICON_MARKER}\n<style>`);
  await inFolder({ 'index.html': withMarker, 'design/icon.svg': '<svg/>', 'design/icon.png': 'png' }, async (dir) => {
    const want = filled('a{color:red}\nb{color:blue}\n', withMarker).replace(`${ICON_MARKER}\n`,
      `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}">\n<link rel="apple-touch-icon" sizes="180x180" href="data:image/png;base64,${Buffer.from('png').toString('base64')}">\n`);
    assert.equal(assemblePageSync(dir), want); assert.equal(await assemblePage(dir), want);
  });
  await inFolder({ 'index.html': withMarker, 'design/icon.svg': '<svg/>' }, async (dir) => {
    assert.throws(() => assemblePageSync(dir), (e) => e instanceof PageProblem && e.message === 'web/design/icon.png is missing.');
    await assert.rejects(assemblePage(dir), (e) => e instanceof PageProblem && e.message === 'web/design/icon.png is missing.');
  });
  await inFolder({ 'index.html': withMarker.replace(ICON_MARKER, ICON_MARKER + ICON_MARKER), 'design/icon.svg': '<svg/>', 'design/icon.png': 'png' }, (dir) => {
    assert.throws(() => assemblePageSync(dir), (e) => e instanceof PageProblem && /icon marker .* 2 times/.test(e.message));
  });
});
