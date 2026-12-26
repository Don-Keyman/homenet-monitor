// "What's new": the list of changes that goes out with the page, the one line on Now after an update, and what counts as shown.
// Made-up data only: the sample page, with what a browser would have saved put in by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadPage, pageText } from './helpers/page.js';

const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
// The list as the page's script holds it: [day, what is new, a sentence or two], newest first.
const NEWS = JSON.parse(JSON.stringify(vm.runInNewContext(/\nvar NEWS=(\[\n[\s\S]*?\n\]);\n/.exec(pageText(PAGE).replace(/\r\n/g, '\n'))[1])));
const SAID = NEWS.map((n) => n[1]);
// The page writes a line's words as text, the way its own esc() does. A line may hold any of these five.
const AS_TEXT = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => s.replace(/[&<>"']/g, (c) => AS_TEXT[c]);
const unesc = (s) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => Object.keys(AS_TEXT).find((c) => AS_TEXT[c] === e));
// "Wi-Fi" is kept on one line by a span around it: read past it here.
const flat = (html) => html.replaceAll('<span class="nb">Wi-Fi</span>', 'Wi-Fi');
const line = (html) => (/<a class="newsline" href="#new">(.*?)<\/a>/.exec(flat(html)) || [])[1];
const tagged = (html) => [...flat(html).matchAll(/<b>([^<]*) <span class="tag new">New<\/span><\/b>/g)].map((m) => unesc(m[1]));
const listed = (html) => [...flat(html).matchAll(/<div class="li"><span class="tx"><b>([^<]*?)(?: <span class="tag new">New<\/span>)?<\/b>/g)].map((m) => unesc(m[1]));
// The sample page offers its first-time card until Done is pressed there; these browsers have pressed it.
const DONE = { style: 'plain', partsSeen: 'yes' };

test("what's new: every line is short, plain and dated, with nothing that belongs to one house's tickets", () => {
  assert.ok(NEWS.length >= 1 && NEWS.length <= 30, `the list holds ${NEWS.length} lines: keep the newest 30 and drop the oldest`);
  assert.equal(new Set(SAID).size, SAID.length, 'two lines say the same thing is new: the page tells lines apart by those words');
  for (const [day, what, sentence, ...rest] of NEWS) {
    assert.equal(rest.length, 0, what);
    assert.match(day, /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, what);
    assert.ok(what.length >= 4 && what.length <= 48, `"${what}" is ${what.length} letters: say what is new in 48 or fewer, so it fits the line on a phone`);
    assert.ok(sentence.length <= 160 && /[.?!]$/.test(sentence), `"${what}": a sentence or two, 160 letters at most, ending in a full stop`);
    const repoTalk = /#\d+|\bPRs?\b|\bissue \d+|pull request|\bcommit\b/i.exec(`${what} ${sentence}`);
    assert.equal(repoTalk, null, `"${what}" says "${repoTalk && repoTalk[0]}": a line is written for someone using the page, not for the repo`);
  }
  assert.deepEqual(NEWS.map((n) => n[0]), NEWS.map((n) => n[0]).sort().reverse(), 'newest first');
});

test("what's new: a browser that has never opened the page is told nothing is new, and the list is still there", async () => {
  const first = await loadPage(SAMPLE, { hash: '#now' });
  assert.equal(line(first.html()), undefined);
  assert.deepEqual(first.saved('netmon.news'), SAID);
  const list = await loadPage(SAMPLE, { hash: '#new', open: ['oldnews'] });
  assert.deepEqual(tagged(list.html()), []);
  assert.deepEqual(listed(list.html()), SAID);
  assert.ok(!list.html().replaceAll('<span class="nb">Wi-Fi</span>', '').includes('Wi-Fi'), '"Wi-Fi" can be split over two lines');
  for (const [, what, sentence] of NEWS) assert.ok(flat(list.html()).includes(`<small>${esc(sentence)}</small>`), what);
  assert.match((await loadPage(SAMPLE, { hash: '#look' })).html(), /<h2>What's new<\/h2>.*href="#new"/);
});

test("what's new: a browser that knows the page and meets the list for the first time hears the newest line only", async () => {
  // It has saved a look, or it has been to a Network page: either says it has opened the page before.
  for (const known of [{ prefs: DONE }, { prefs: null, saved: { 'netmon.net': 'router' } }]) {
    const page = await loadPage(SAMPLE, { hash: '#now', ...known });
    assert.deepEqual(page.saved('netmon.news'), SAID.slice(1));
    // (The second browser has not pressed Done on the sample's first-time card, which keeps the top of Now to itself.)
    if (known.prefs) assert.equal(line(page.html()).replace(/<svg.*$/, ''), `<b>New in the monitor</b><span>${esc(SAID[0])}</span>`);
  }
});

test("what's new: after an update the line counts what this browser has not shown, and opening the list is what marks it shown", async (t) => {
  if (NEWS.length < 3) return t.skip('needs three lines');
  // The browser last showed the list when it ended at the third line. One of the two since was added below a line it had seen.
  const before = SAID.filter((_, i) => i !== 0 && i !== 2);
  const page = await loadPage(SAMPLE, { hash: '#now', prefs: DONE, saved: { 'netmon.news': before }, open: [] });
  assert.ok(line(page.html()).includes(`<span>${esc(SAID[0])}, and 1 more change</span>`), line(page.html()));
  assert.deepEqual(page.saved('netmon.news'), before, 'looking at Now marks nothing');

  // In the same tab: press the line, read the list, go back to Now, look at the list again.
  await page.go('#new');
  assert.deepEqual(tagged(page.html()), [SAID[0], SAID[2]]);
  assert.deepEqual(page.saved('netmon.news'), SAID);
  await page.advance(4100); // the page redraws every two seconds: the tags stay for this visit
  assert.deepEqual(tagged(page.html()), [SAID[0], SAID[2]]);
  await page.go('#now');
  assert.equal(line(page.html()), undefined, 'the line goes without a reload');
  await page.advance(4100);
  assert.equal(line(page.html()), undefined);
  await page.go('#new');
  assert.deepEqual(tagged(page.html()), [], 'a tag is for one visit');

  // And after a reload.
  const after = await loadPage(SAMPLE, { hash: '#now', prefs: DONE, saved: { 'netmon.news': page.saved('netmon.news') } });
  assert.equal(line(after.html()), undefined);
});

test("what's new: the list opens far enough down to show every line the Now line counted", async (t) => {
  if (NEWS.length < 7) return t.skip('needs seven lines, so that some are folded away');
  // Only the seventh line is new, below the fold: one added, or reworded, under lines this browser has shown.
  const low = await loadPage(SAMPLE, { hash: '#new', prefs: DONE, saved: { 'netmon.news': SAID.filter((_, i) => i !== 6) }, open: [] });
  assert.deepEqual(tagged(low.html()), [SAID[6]]);
  assert.deepEqual(listed(low.html()), SAID.slice(0, 7));
  // Every line is new: none is marked shown while folded away.
  const all = await loadPage(SAMPLE, { hash: '#new', prefs: DONE, saved: { 'netmon.news': [] }, open: [] });
  assert.deepEqual(tagged(all.html()), SAID);
  // Nothing is new: five lines, and the rest behind the button.
  const none = await loadPage(SAMPLE, { hash: '#new', prefs: DONE, saved: { 'netmon.news': SAID }, open: [] });
  assert.deepEqual(listed(none.html()), SAID.slice(0, 5));
  assert.match(none.html(), /data-tbl="oldnews" aria-expanded="false">Show older</);
  await none.click({ tbl: 'oldnews' });
  assert.deepEqual(listed(none.html()), SAID);
});

test("what's new: the first-time card has the top of Now to itself", async () => {
  // A new install with the page's switches on: the welcome card is asked once, and nothing else is put above the headline with it.
  const page = await loadPage(SAMPLE, { hash: '#now', prefs: { ...DONE, partsSeen: 'no' }, saved: { 'netmon.news': [] } });
  assert.match(page.html(), /Welcome\. Choose what this monitor does/);
  assert.equal(line(page.html()), undefined);
  // Once Done has been pressed there, the line takes the card's place.
  const later = await loadPage(SAMPLE, { hash: '#now', prefs: DONE, saved: { 'netmon.news': [] } });
  assert.doesNotMatch(later.html(), /Welcome\. Choose what this monitor does/);
  assert.ok(line(later.html()).includes(`, and ${NEWS.length - 1} more change`), line(later.html()));
});
