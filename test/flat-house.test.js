// The lit house laid flat on a wide screen, and the number tiles: the pieces the look in web/design/ depends on have to be written by the page.
// How it looks (two floors side by side under one roof, the colours) is checked by eye on the sample page. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage, pageText } from './helpers/page.js';

const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const draw = async (style, hash = '#now') => (await loadPage(SAMPLE, { hash, prefs: { style } })).html();
const count = (text, piece) => text.split(piece).length - 1;

test('the lit house: one sideways wire, from the gateway row to the router, and a named caption for the cable between the floors', async () => {
  const now = await draw('house');
  assert.equal(count(now, '<i class="lx'), 1, 'one sideways wire');
  // it is the last thing in the gateway's own row, after its name, so it runs from there to the wall
  assert.match(now, /<b>Gateway<\/b><small>Everything passes through here<\/small><\/span><i class="lx[^"]*" aria-hidden="true" style="--si:[^"]+"><\/i><\/div><\/div>/);
  assert.equal(count(now, '<div class="hr cab">'), 1, 'the cable caption has its own name');
  assert.ok(now.indexOf('<div class="flr up">') < now.indexOf('<div class="flr down">'), 'the router side is written first: a narrow screen stacks them in that order');
  // the plain and dusk styles have no lit house, so none of this is written
  for (const style of ['plain', 'dusk']) {
    const flat = await draw(style);
    assert.equal(count(flat, 'class="lx'), 0, style);
    assert.equal(count(flat, 'class="flr '), 0, style);
  }
  // the acid house is the lit house in louder colours, so it draws the same house
  const acid = await draw('acid');
  assert.equal(count(acid, '<i class="lx'), 1);
  assert.equal(count(acid, 'class="flr '), count(now, 'class="flr '));
});

test('the opening sentence: its notes are one block, so a wide screen can set them beside it', async () => {
  const now = await draw('house');
  assert.match(now, /<div class="sky"><h2 class="say">[^<]+<\/h2><div class="notes">(<p>[^<]*<\/p>)+<\/div><div class="row">/);
});

test('number tiles sit in a wrapper that measures its own width, on Now and on the Network screens', async () => {
  for (const style of ['house', 'acid', 'plain', 'dusk']) {
    for (const hash of ['#now', '#network/gateway', '#network/router', '#network/pc']) {
      const html = await draw(style, hash);
      assert.equal(count(html, '<div class="tiles">'), 1, style + ' ' + hash);
      assert.equal(count(html, '<div class="tw"><div class="tiles">'), 1, style + ' ' + hash);
    }
  }
});

test('the look: tiles go four across by the room they have, and the house lies flat from 1024 pixels', () => {
  const css = pageText(PAGE).replace(/\r\n/g, '\n');
  assert.match(css, /\.tw\{container-type:inline-size/);
  assert.match(css, /@container \(min-width:760px\)\{\.tiles\{grid-template-columns:repeat\(4,/);
  assert.doesNotMatch(css, /@media \(min-width:\d+px\)\{\.tiles\{/, 'not by the width of the window: on a wide screen the tiles sit in one column of the page');
  const flat = css.slice(css.indexOf('.lx{display:none}'));
  assert.ok(flat.startsWith('.lx{display:none}'), 'the sideways wire is hidden unless the house is flat');
  const block = flat.slice(flat.indexOf('@media (min-width:1024px){'), flat.indexOf('.strt>.live{'));
  for (const rule of ['.hbody{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}', '.flr.down{order:-1;', '.lx{display:block;']) assert.ok(block.includes(rule), rule);
});

test('the acid house: Now opens short with one button for the rest, and the page says how busy the network is', async () => {
  const shut = await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'acid' }, open: [] });
  assert.equal(count(shut.html(), '<div class="tiles">'), 0, 'the charts and lists are folded away');
  assert.equal(count(shut.html(), 'class="scene'), 1, 'the house is still there');
  assert.match(shut.html(), /<button class="btn" data-tbl="nowall" aria-expanded="false">Show the charts and lists<\/button>/);
  assert.equal(shut.root.getAttribute('data-style'), 'house');
  assert.equal(shut.root.getAttribute('data-trip'), '');
  assert.match(shut.root.getAttribute('data-busy'), /^[0-3]$/);
  const open = await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'acid' } });
  assert.equal(count(open.html(), '<div class="tiles">'), 1);
  assert.match(open.html(), /data-tbl="nowall" aria-expanded="true">Show less</);
  const house = await loadPage(SAMPLE, { hash: '#now', prefs: { style: 'house' }, open: [] });
  assert.equal(count(house.html(), 'data-tbl="nowall"'), 0, 'the lit house is as it was');
  assert.equal(count(house.html(), '<div class="tiles">'), 1);
  assert.equal(house.root.getAttribute('data-busy'), null);
});
