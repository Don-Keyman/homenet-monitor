// First-time setup as screens to click through: a sample, on the sample page only. Nothing here is saved or sent, and every
// address, name and code is made up. The tests press the buttons the screens draw and read what the page says back, and they
// hold the screens to the rules the typed setup already keeps: no page for the house without a passcode, nothing sent to the
// router before its address, login and code are in place, a secret never drawn or kept, and a refused sign-in means stop.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPage } from './helpers/page.js';
import { house, screens } from './helpers/setup.js';
import { stripTags } from './helpers/tags.js';
import { createDemo } from '../src/sources/demo.js';
import { makeBrief } from '../src/analyst.js';
import { coverage } from '../src/coverage.js';

const SAMPLE = fileURLToPath(new URL('../dist/preview.html', import.meta.url));
const PAGE = fileURLToPath(new URL('../web/index.html', import.meta.url));
const DONE = { style: 'plain', partsSeen: 'yes' };
const ROUTER = '192.168.50.1';
const GATEWAY = '192.168.1.254';
// the sample router's code, as a browser shows it: 32 pairs with colons between
const CODE = '5E1F9A3C7D2B48E06F91A4C3D7B25E8019F4A6C2D8B37E5041F9A2C6D3B87E15'.replace(/(..)(?=.)/g, '$1:');
const WRONG = 'F' + CODE.slice(1);
const BOXES = ['su-n-pc', 'su-n-gateway', 'su-n-router', 'su-host', 'su-user', 'su-code', 'su-p1', 'su-p2', 'su-pw'];
const AS_TEXT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const unesc = (s) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => AS_TEXT[e]);

// A browser makes each box anew when a screen is drawn, holding what the page drew into it: a password box is empty again.
// The stand-in keeps one box per id for good, so after each press its boxes are set to what a browser would now show.
function redraw(page) {
  const html = page.html();
  for (const id of BOXES) {
    if (!html.includes(`id="${id}"`)) continue;
    const drawn = new RegExp(`id="${id}" value="([^"]*)"`).exec(html) || new RegExp(`<textarea id="${id}"[^>]*>([^<]*)</textarea>`).exec(html);
    page.el(id).value = drawn ? unesc(drawn[1]) : '';
  }
}
const open = async (hash = '#setup') => { const page = await loadPage(SAMPLE, { hash, prefs: DONE }); redraw(page); return page; };
const title = (page) => (/<h2 class="su-t"[^>]*>(.*?)<\/h2>/.exec(page.html()) || [])[1];
const said = (page) => (/<p class="su-msg"[^>]*>.*?<span>(.*?)<\/span><\/p>/.exec(page.html()) || [])[1] || '';
const ledger = (page) => stripTags((/<div class="su-sent" id="su-led">(.*?)<\/div>/.exec(page.html()) || [])[1].replace(/<\/b>/g, ': '), ' ').replace(/\s+/g, ' ').trim();
// the part of the ledger that says what was saved and sent, without the line about the monitor itself
const sent = (page) => ledger(page).replace(/ (The monitor|Now running): .*$/, '');
const running = (page) => (/ ((?:The monitor|Now running): .*)$/.exec(ledger(page)) || [])[1] || '';
const helper = (page) => /<pre id="su-ait"[^>]*>([\s\S]*?)<\/pre>/.exec(page.html())[1];
// Only a button the screen draws can be pressed. A press nothing draws is made with force(), to show it does nothing.
const press = async (page, what) => { assert.ok(page.html().includes(`data-su="${what}"`), `the screen "${title(page)}" draws no button for "${what}"`); await page.click({ su: what }); redraw(page); };
const force = async (page, what) => { await page.click({ su: what }); redraw(page); };
const pressAll = async (page, ...what) => { for (const w of what) await press(page, w); };
const go = async (page, hash) => { await page.go(hash); redraw(page); };
const clean = (page) => assert.doesNotMatch(page.html(), /undefined|NaN|\[object/);

// the basic setup with the answers already chosen, then the router steps as far as asked
async function reach(stop, { user = '', att = false, host = '' } = {}) {
  const page = await open();
  await press(page, 'next');
  if (att) await press(page, 'pick:att=yes');
  await pressAll(page, 'next', 'next', 'next', 'start', 'go:addr');
  if (stop === 'addr') return page;
  if (host) await page.type('su-host', host);
  await press(page, 'next');
  if (stop === 'login') return page;
  if (user) await page.type('su-user', user);
  await press(page, 'pw');
  await page.type('su-pw', 'made-up-word');
  await pressAll(page, 'pwok', 'next');
  if (stop === 'code') return page;
  await page.type('su-code', CODE);
  await pressAll(page, 'compare', 'next');
  return page;
}
const refuse = (page) => pressAll(page, 'pick:says=no', 'signin');
const again = async (page) => { await pressAll(page, 'relogin', 'pw'); await page.type('su-pw', 'another-made-up-word'); await pressAll(page, 'pwok', 'next'); };

test('setup screens: the answers already chosen carry a newcomer from the first screen to a running monitor', async () => {
  const page = await open();
  assert.equal(title(page), 'How does the internet reach this computer?');
  assert.match(page.html(), /Basic setup, step 1 of 5/);
  assert.equal(ledger(page), 'Saved on this computer: nothing yet Sent to your boxes by setup: nothing');
  const seen = [];
  for (const w of ['next', 'next', 'next', 'next']) { await press(page, w); seen.push(title(page)); clean(page); }
  assert.deepEqual(seen, ['Is the internet company&#39;s box from AT&amp;T?', 'What do you call them?', 'Who can open the monitor&#39;s page?', 'Check, then start']);
  assert.match(page.html(), /This computer only\./, 'the safe answer is the one already chosen');
  assert.match(ledger(page), /^Saved on this computer: nothing yet/, 'nothing is saved before the button on the review');
  await press(page, 'start');
  assert.equal(title(page), 'The basic setup is done');
  assert.equal(ledger(page), 'Saved on this computer: your answers Sent to your boxes by setup: nothing Now running: only this computer is read, not a gateway or a router', 'a box that is not read is not asked anything');
  assert.match(page.html(), /<a class="btn pri" id="su-go" aria-describedby="su-t su-h" href="#now">Open the page<\/a>/);
  clean(page);
});

test('setup screens: one box of a make the monitor cannot read offers no router steps', async () => {
  const page = await open();
  await pressAll(page, 'pick:boxes=one', 'next', 'pick:box=other', 'next', 'next', 'next', 'start');
  assert.equal(title(page), 'The basic setup is done');
  assert.ok(!page.html().includes('data-su="go:addr"'));
  await go(page, '#setup/addr');
  assert.equal(title(page), 'The basic setup is done', 'the address of a router screen does not open it either');
});

test('setup screens: a screen asked for by its address waits for the ones before it, and says so', async () => {
  for (const hash of ['#setup/try', '#setup/code', '#setup/done', '#setup/nowhere']) {
    const fresh = await open(hash);
    assert.equal(title(fresh), 'How does the internet reach this computer?', hash);
    assert.equal(said(fresh), 'The sample starts at the beginning: it keeps nothing when the page is loaded again.', hash);
  }
  const page = await reach('addr');
  await go(page, '#setup/try');
  assert.equal(title(page), 'Your router&#39;s address');
  assert.equal(said(page), 'That step comes later. This one comes first.');
  await press(page, 'next');
  assert.equal(said(page), '', 'the word about the step goes with the next press');
  // a move by address just after a press is still a move: nothing here leans on the clock
  const far = await reach('try');
  await go(far, '#setup/addr'); await go(far, '#setup/try');
  assert.equal(title(far), 'One test sign-in, as &quot;admin&quot;');
});

test('setup screens: the page is not opened to the house without a passcode, and the passcode is never drawn', async () => {
  const page = await open();
  await pressAll(page, 'next', 'next', 'next', 'pick:who=house', 'next');
  assert.equal(title(page), 'Who can open the monitor&#39;s page?');
  assert.match(said(page), /^Use at least 6 characters\. Nothing was saved, and the page stays on this computer until a passcode is chosen\.$/);
  for (const [a, b, fault] of [['aaaaaa', 'aaaaaa', /cannot be one character repeated/], ['sample-word-1', 'sample-word-2', /The two did not match/]]) {
    await page.type('su-p1', a); await page.type('su-p2', b); await press(page, 'next');
    assert.equal(title(page), 'Who can open the monitor&#39;s page?'); assert.match(said(page), fault);
    assert.equal(page.el('su-p1').value, '', 'after a fault both boxes are empty again, as in a browser');
  }
  // a picture character counts as one, so three of the same are neither six characters nor a passcode
  await page.type('su-p1', '\u{1F600}\u{1F600}\u{1F600}'); await page.type('su-p2', '\u{1F600}\u{1F600}\u{1F600}'); await press(page, 'next');
  assert.match(said(page), /^Use at least 6 characters\./);
  // Enter after the first passcode goes on to the second box, and does not press Next
  await page.type('su-p1', 'sample-word-1');
  assert.equal(page.el('su-live').textContent, '13 characters. Now type it once more.');
  assert.equal(await page.key('su-p1', 'Enter'), true);
  assert.equal(title(page), 'Who can open the monitor&#39;s page?'); assert.equal(page.el('su-p1').value, 'sample-word-1');
  await page.type('su-p2', 'sample-word-1');
  assert.equal(page.el('su-live').textContent, '13 characters. The two match.');
  assert.equal(await page.key('su-p2', 'Enter'), true);
  assert.equal(title(page), 'Check, then start');
  assert.match(page.html(), /Phones and tablets in the house too, with the passcode\./);
  await press(page, 'back');
  assert.match(page.html(), /A passcode of 13 characters is chosen\. It is not shown\./);
  assert.ok(!page.html().includes('sample-word'));
});

test('setup screens: at the passcode boxes a person can still choose not to let other devices in', async () => {
  const here = (page) => { assert.equal(title(page), 'Who can open the monitor&#39;s page?'); assert.match(page.html(), /data-su="pick:who=here" aria-pressed="true"/); assert.ok(!page.html().includes('id="su-p1"')); };
  const page = await open();
  await pressAll(page, 'next', 'next', 'next');
  assert.ok(!page.html().includes('No, this computer only'), 'nothing to take back yet');
  // a button beside Next, also after a refused passcode and after a chosen one
  for (const before of [[], ['next']]) {
    await pressAll(page, 'pick:who=house', ...before);
    assert.match(page.html(), /data-su="pick:who=here">No, this computer only</);
    await press(page, 'pick:who=here'); here(page); assert.equal(said(page), '');
  }
  await press(page, 'pick:who=house'); await page.type('su-p1', 'sample-word-1'); await page.type('su-p2', 'sample-word-1'); await pressAll(page, 'next', 'back');
  assert.match(page.html(), /A passcode of 13 characters is chosen/);
  await press(page, 'pick:who=here'); here(page);
  // Back closes the boxes first, and only then goes to the step before
  await pressAll(page, 'pick:who=house', 'back'); here(page);
  await press(page, 'back'); assert.equal(title(page), 'What do you call them?');
  await press(page, 'next'); // the review was seen already, so it is next
  assert.equal(title(page), 'Check, then start'); assert.match(page.html(), /This computer only\./);
});

test('setup screens: no way round its screen saves a page for the house without a passcode', async () => {
  // from the review: Change, the other choice, then the review again by its address without choosing a passcode
  const page = await open();
  await pressAll(page, 'skip', 'go:page', 'pick:who=house'); await go(page, '#setup/check');
  assert.equal(title(page), 'Check, then start');
  assert.match(page.html(), /Phones and tablets in the house too\. No passcode is chosen yet\./);
  for (const way of ['start', 'save']) {
    await press(page, way);
    assert.equal(title(page), 'Who can open the monitor&#39;s page?', way);
    assert.match(said(page), /^No passcode is chosen yet\. Nothing was saved/, way);
    assert.match(ledger(page), /^Saved on this computer: nothing yet/, way);
    await go(page, '#setup/check');
  }
  // by the address of the review, and after a first save
  const typed = await open();
  await pressAll(typed, 'next', 'next', 'next', 'pick:who=house'); await go(typed, '#setup/check'); await press(typed, 'start');
  assert.equal(title(typed), 'Who can open the monitor&#39;s page?');
  const later = await reach('addr');
  await go(later, '#setup/page'); await press(later, 'pick:who=house'); await go(later, '#setup/check'); await press(later, 'start');
  assert.equal(title(later), 'Who can open the monitor&#39;s page?');
  await go(later, '#setup/done');
  assert.match(later.html(), /Who can open the page<small>This computer only\.<\/small>/, 'what was saved before still stands');
});

test('setup screens: the foot line and the last screen read what was saved, not a choice pressed since', async () => {
  const page = await reach('addr');
  await press(page, 'later');
  assert.equal(running(page), 'Now running: only this computer is read, not a gateway or a router');
  await go(page, '#setup/box'); await press(page, 'pick:att=yes');
  assert.equal(running(page), 'Now running: only this computer is read, not a gateway or a router', 'a choice is not the house\'s until it is saved');
  await go(page, '#setup/done');
  assert.match(page.html(), /Reading the internet company&#39;s box<small>The monitor cannot read that box yet\.<\/small>/);
  await go(page, '#setup/check');
  assert.match(page.html(), /Your answers are saved\. A change is saved when you press the button at the bottom\./);
  await press(page, 'start');
  assert.equal(running(page), 'Now running: the gateway is asked once a minute at most');
});

test('setup screens: the router address has to be inside the house, and a refused one is not kept', async () => {
  const page = await reach('addr', { att: true });
  assert.equal(title(page), 'Your router&#39;s address');
  for (const [host, fault] of [['8.8.8.8', /not an address inside a house/], ['192.168.050.1', /not an address inside a house/], ['router.example', /not an address inside a house/], [GATEWAY, /the gateway&#39;s address, not the router&#39;s/]]) {
    await page.type('su-host', host); await press(page, 'next');
    assert.equal(title(page), 'Your router&#39;s address', host); assert.match(said(page), fault, host);
    assert.equal(page.el('su-host').value, host, 'what was typed stays in the box');
  }
  await page.type('su-host', `https://${ROUTER}:8443/`); await press(page, 'next'); // pasted as a browser shows it
  assert.equal(title(page), 'The name you sign in to the router with');
  assert.equal(running(page), 'The monitor: stopped for the router steps, and starts again at the end', 'a running monitor never meets a login that is being changed');
  // a refused address typed later, and left without being accepted, does not become the router's
  await go(page, '#setup/addr');
  assert.equal(page.el('su-host').value, ROUTER);
  await page.type('su-host', '8.8.8.8'); await press(page, 'next'); await press(page, 'later');
  assert.equal(running(page), 'Now running: the gateway is asked once a minute at most');
  await press(page, 'go:login'); await go(page, '#setup/addr');
  assert.equal(page.el('su-host').value, ROUTER);
});

test('setup screens: the gateway\'s address is never the router\'s, whichever of the two was saved first', async () => {
  // the address is accepted while the company's box is not read, and the house is then saved again with a gateway read at it
  const page = await reach('addr');
  await page.type('su-host', GATEWAY); await press(page, 'next');
  await press(page, 'pw'); await page.type('su-pw', 'made-up-word'); await pressAll(page, 'pwok', 'next');
  await page.type('su-code', CODE); await pressAll(page, 'compare', 'next');
  assert.equal(title(page), 'One test sign-in, as &quot;admin&quot;');
  await go(page, '#setup/box'); await pressAll(page, 'pick:att=yes', 'next', 'start');
  for (const hash of ['#setup/try', '#setup/code', '#setup/login']) { await go(page, hash); assert.equal(title(page), 'Your router&#39;s address', hash); }
  await force(page, 'signin');
  assert.match(sent(page), /1 look at its code and no sign-in$/);
  await press(page, 'next');
  assert.match(said(page), /the gateway&#39;s address, not the router&#39;s/);
  await press(page, 'later');
  assert.ok(!page.html().includes('data-su="go:try"'), 'the last screen does not offer the sign-in either');
  // text that is not an address is refused, not swapped for the address that was found
  for (const typed of ['//192.168.50.9', ':8443', '/', '']) {
    const other = await reach('addr');
    await other.type('su-host', typed); await press(other, 'next');
    assert.equal(title(other), 'Your router&#39;s address', JSON.stringify(typed)); assert.match(said(other), /not an address inside a house/, JSON.stringify(typed));
  }
});

test('setup screens: the router password is taken in a box of its own, and only its length is kept', async () => {
  const page = await reach('login');
  assert.ok(!page.html().includes('id="su-pw"'), 'no password box until it is asked for');
  assert.match(page.html(), /not the Wi-Fi password/, 'which password is meant is said on the screen, not behind a fold');
  await page.type('su-user', 'homeadmin');
  assert.equal(page.el('su-go').textContent, 'Enter the password for "homeadmin"');
  await pressAll(page, 'pw', 'pwok');
  assert.equal(said(page), 'Nothing was typed, so nothing was saved.');
  await press(page, 'pw');
  assert.match(page.html(), /Router admin password for user homeadmin/);
  await page.type('su-pw', 'made-up-word'); await page.click({ su: 'pwok' });
  assert.equal(page.el('su-pw').value, '', 'the box is emptied as soon as it is read');
  assert.match(page.html(), /Received 12 characters\. They are not shown\.<br>Saved for the name "homeadmin"/);
  assert.ok(!page.html().includes('made-up-word'));
  assert.equal(sent(page), 'Saved on this computer: your answers, the router login Sent to your boxes by setup: nothing');
});

test('setup screens: the code is compared only when all of it came in, and a mismatch saves nothing', async () => {
  const page = await reach('code', { host: '192.168.50.7' });
  assert.equal(title(page), 'Copy the router&#39;s code from your browser');
  assert.match(page.html(), /Open <b class="su-addr">https:\/\/192\.168\.50\.7:8443<\/b> in Chrome or Edge/, 'the address to open is written out, and is the one that was given');
  assert.match(page.html(), /<b class="su-n">1<\/b>192\.168\.50\.7:8443<\/span>/);
  await page.type('su-code', CODE.slice(0, 11));
  assert.equal(await page.key('su-code', 'Enter'), false, 'Enter in a code that is not whole is left to the box');
  await press(page, 'compare');
  assert.match(said(page), /^The whole code is 64 characters, and 8 came in\. Nothing was sent to the router\./);
  assert.match(sent(page), /Sent to your boxes by setup: nothing$/);
  await page.type('su-code', CODE.replace(/:/g, '').slice(0, 62) + '\uFB00'); await press(page, 'compare'); // one character that would become two letters if made capital
  assert.match(said(page), /not part of the code\. Nothing was sent to the router\./);
  assert.match(sent(page), /Sent to your boxes by setup: nothing$/);
  await page.type('su-code', WRONG);
  assert.equal(page.el('su-msg').hidden, true, 'what was said about the last try goes once the typing changes');
  assert.equal(await page.key('su-code', 'Enter'), true, 'Enter on a whole code moves to the button');
  assert.match(sent(page), /Sent to your boxes by setup: nothing$/, 'and does not press it: comparing connects to the router');
  await press(page, 'compare');
  assert.match(said(page), /did not match what the router showed, so nothing was saved\. No sign-in was tried\./);
  assert.match(sent(page), /the router login Sent to your boxes by setup: to the router, 1 look at its code and no sign-in$/);
  assert.ok(!page.html().includes('class="su-codev"'), 'the router\'s own code is not shown after a mismatch');
  await go(page, '#setup/try');
  assert.equal(title(page), 'Copy the router&#39;s code from your browser', 'no sign-in screen without a code that matched');
  // as a person may well paste it: with the line's own name, in small letters, with spaces and a line break
  await page.type('su-code', ' Certificate ' + CODE.toLowerCase().replace(/:/g, ' ') + '\n'); await press(page, 'compare');
  assert.match(page.html(), /What you pasted matches what the router showed\. Saved on this computer\./);
  assert.match(sent(page), /the router login, the router's code Sent to your boxes by setup: to the router, 2 looks at its code and no sign-in$/);
});

test('setup screens: a sign-in is its own press, and one refusal stops everything until the password is entered again', async () => {
  const page = await reach('try', { user: 'homeadmin' });
  assert.equal(title(page), 'One test sign-in, as &quot;homeadmin&quot;');
  assert.match(page.html(), /id="su-go" aria-describedby="su-t su-h" data-su="later">Not now<\/button>/, 'Enter does not sign in');
  await refuse(page);
  assert.equal(title(page), 'The router refused the sign-in');
  assert.match(page.html(), /<p class="su-help" id="su-h" role="alert">The router did not accept the sign-in as "homeadmin"\./, 'the refusal is said aloud');
  assert.ok(!page.html().includes('data-su="signin"'), 'nothing on the screen signs in again');
  assert.match(page.html(), /data-su="relogin">Enter the name and password again</);
  await force(page, 'signin'); await force(page, 'signin');
  assert.match(sent(page), /1 look at its code and 1 sign-in$/, 'a press that got through anyway sends nothing');
  // what an AI helper is given: the step, what happened, the rules, and nothing that is the person's own
  const ai = helper(page);
  assert.match(ai, /Where I am: Router \(optional\), step 4 of 4, on the screen &quot;The router refused the sign-in&quot;\./);
  assert.match(ai, /What happened before: the router has refused 1 test sign-in\./);
  for (const rule of [/Do not suggest passwords to try/, /do not tell me to try again/, /Do not tell me to reset the router/, /do not ask for a picture or a copy of the screen/]) assert.match(ai, rule);
  for (const own of ['homeadmin', '192.168.', CODE.slice(0, 11), 'made-up-word']) assert.ok(!ai.includes(own), own);
  await press(page, 'later');
  assert.match(page.html(), /<span class="tag st error">Stopped<\/span>/);
  assert.match(helper(page), /Reading the router: stopped, after the router refused a sign-in\./, 'the helper can tell a stopped setup from a finished one');
  // changing the address, and changing it back, is not a way to a second sign-in with the same password
  await go(page, '#setup/addr'); await page.type('su-host', '192.168.50.2'); await press(page, 'next');
  await go(page, '#setup/addr'); await page.type('su-host', ROUTER); await pressAll(page, 'next', 'next');
  await page.type('su-code', CODE); await pressAll(page, 'compare', 'next');
  assert.equal(title(page), 'The router refused the sign-in');
  assert.ok(!page.html().includes('data-su="signin"'));
  await press(page, 'relogin');
  assert.equal(title(page), 'The name you sign in to the router with');
  assert.match(page.html(), /The router refused "homeadmin" a moment ago\./);
  await go(page, '#setup/try');
  assert.equal(title(page), 'The name you sign in to the router with', 'no sign-in screen until the password is entered again');
  await press(page, 'pw'); await page.type('su-pw', 'another-made-up-word'); await pressAll(page, 'pwok', 'next');
  assert.match(page.html(), /The router has refused once already\./);
  await pressAll(page, 'pick:says=yes', 'signin');
  assert.match(page.html(), /<p class="su-help" id="su-h" role="status">The router accepted the sign-in, and the monitor signed out again\./);
  await press(page, 'next');
  assert.equal(title(page), 'Where setup stands');
  assert.match(page.html(), /Reading the router<small>\d+ devices at the first sign-in\.<\/small><\/span><span class="tag st ok">On<\/span>/);
  assert.match(page.html(), /Nothing is half done\./);
  assert.equal(running(page), 'Now running: the router is asked once a minute at most');
  clean(page);
});

test('setup screens: a second refusal locks sign-ins, and no screen or address leads to a third', async () => {
  const page = await reach('try');
  await refuse(page); await again(page); await press(page, 'signin');
  assert.equal(title(page), 'The router refused twice');
  for (const way of ['signin', 'relogin', 'back', 'pw']) assert.ok(!page.html().includes(`data-su="${way}"`), way);
  assert.match(page.html(), /id="su-go" aria-describedby="su-t su-h" data-su="later">Finish without the router</);
  for (const way of ['signin', 'relogin', 'go:login', 'go:try', 'back', 'pick:refs=0', 'pick:sign=', 'pick:trust=ok']) { await force(page, way); assert.equal(title(page), 'The router refused twice', way); }
  for (const hash of ['#setup/addr', '#setup/login', '#setup/code', '#setup/try']) { await go(page, hash); assert.equal(title(page), 'The router refused twice', hash); }
  assert.match(sent(page), /1 look at its code and 2 sign-ins$/);
  assert.match(helper(page), /What happened before: the router has refused 2 test sign-ins\./);
  await go(page, '#setup/running');
  assert.ok(!page.html().includes('data-su="go:addr"') && /Reading the router is locked/.test(page.html()), 'the router is not offered again once it is locked');
  await go(page, '#setup/try');
  assert.equal(said(page), '', 'the locked screen is not called a step that comes later');
  await press(page, 'later');
  assert.match(page.html(), /Reading the router<small>The router refused twice\. Setup will not sign in again\.<\/small><\/span><span class="tag st error">Locked<\/span>/);
  assert.ok(!page.html().includes('data-su="relogin"'));
  clean(page);
});

test('setup screens: on the monitor\'s own page they are a sample. A real install has no way into them there, and its Look screen does not link to them', async () => {
  assert.match((await loadPage(SAMPLE, { hash: '#look', prefs: DONE })).html(), /<a class="btn" href="#setup">Change setup<\/a>/);
  const at = new Date(2026, 11, 14, 12, 0, 0).getTime();
  const snap = createDemo({ start: at }).snapshot(at); snap.brief = makeBrief(snap); snap.coverage = coverage({ mode: 'demo' });
  const answers = { 'api/session': { here: true, signedIn: true, passcodeSet: false }, 'api/snapshot': snap };
  for (const hash of ['#setup', '#setup/try']) {
    const page = await loadPage(PAGE, { hash, prefs: DONE, answers });
    assert.ok(!page.html().includes('class="card su"'), hash);
    assert.equal(page.root.getAttribute('data-setup'), null, hash);
  }
  assert.ok(!(await loadPage(PAGE, { hash: '#look', prefs: DONE, answers })).html().includes('#setup'));
});

// ---- The real screens, as setup serves them, over a made-up setup in a folder of its own (helpers/setup.js) ----
// What the sample cannot show: what the server says back, and the boxes as a browser would hold them. No router or gateway is asked anything here.
const help = (s) => (/id="su-h"[^>]*>(.*?)<\/p>/.exec(s.page.html()) || [])[1];

test('setup screens: a name with an & in it stays as it was typed, however often its screen is drawn', async (t) => {
  const s = await screens(house(t)); await s.press('next', 'next');
  assert.equal(s.title(), 'What do you call them?');
  await s.page.type('su-n-pc', 'Games & Films PC'); await s.press('next', 'back');
  assert.equal(s.page.el('su-n-pc').value, 'Games & Films PC', 'the box holds the name, as a browser reads what the page drew');
  await s.press('next', 'back');
  assert.match(s.page.html(), /id="su-n-pc" value="Games &amp; Films PC"/);
});

test('setup screens: the browser\'s own Back and Forward keep what was typed, as the Back button on the screen does', async (t) => {
  const s = await screens(house(t)); const p = s.page; await s.press('next', 'pick:att=yes');
  await p.type('su-gw', '192.168.1.253'); await p.go('#setup/house'); await p.go('#setup/box');
  assert.match(p.html(), /id="su-gw" value="192\.168\.1\.253"/);
  await s.press('next'); assert.equal(s.title(), 'What do you call them?');
  await p.type('su-n-pc', 'Attic PC'); await p.go('#setup/box'); await p.go('#setup/names');
  assert.match(p.html(), /id="su-n-pc" value="Attic PC"/);
  // a passcode that was typed is never kept: only the Next on its own screen takes one
  await s.press('next', 'pick:who=house'); await p.type('su-p1', 'made-up words'); await p.type('su-p2', 'made-up words'); await p.go('#setup/names'); await p.go('#setup/check');
  assert.match(p.html(), /No passcode is chosen yet/);
});

test('setup screens: a start that came to nothing gives the start button back without a reload', async (t) => {
  const h = house(t, { config: {} }); const state = h.setup.state; let startsIn = 0;
  h.setup.state = async () => { const r = await state(); return { ...r, steps: { ...r.steps, startsIn } }; }; // a start is on its way, and later is not any more
  const s = await screens(h, '#setup/running');
  assert.equal(s.title(), 'The basic setup is done'); assert.equal(s.main(), 'The monitor starts now');
  assert.match(s.page.html(), /id="su-go"[^>]* disabled>/);
  startsIn = null; await s.page.advance(1500);
  assert.equal(s.main(), 'Start the monitor'); assert.doesNotMatch(s.page.html(), /id="su-go"[^>]* disabled>/);
  assert.match(help(s), /The monitor is not running yet\./);
});

test('setup screens: the help on who can open the page follows the choice on the screen, not only what is saved', async (t) => {
  const s = await screens(house(t)); await s.press('next', 'next', 'next');
  assert.equal(s.title(), 'Who can open the monitor&#39;s page?'); assert.match(help(s), /The safe choice is already picked/);
  await s.press('pick:who=house');
  assert.doesNotMatch(s.page.html(), /The safe choice is already picked/, 'not in the words for a helper either');
  assert.match(help(s), /Phones and tablets in the house will be able to open it too, with the passcode\.$/);
  assert.doesNotMatch(help(s), /can open it now/, 'nothing is saved yet');
  const inside = await screens(house(t, { config: { bind: '0.0.0.0' }, passcode: 'made-up words' })); await inside.press('next', 'next', 'next');
  assert.match(help(inside), /Phones and tablets in the house can open it now\.$/);
  await inside.press('pick:who=here');
  assert.match(help(inside), /The safe choice is already picked/);
});

test('setup screens: the one-box screen says a make is already picked only where a box was found, and only while that make is the one picked', async (t) => {
  const none = await screens(house(t, { first: null })); await none.press('pick:boxes=one', 'next');
  assert.equal(none.title(), 'What is that one box?'); assert.equal(help(none), 'This decides what the page can show.');
  const found = await screens(house(t)); await found.press('pick:boxes=one', 'next');
  assert.equal(help(found), 'This decides what the page can show. The make that was found is already picked.');
  await found.press('pick:box=att'); assert.equal(help(found), 'This decides what the page can show.', 'another make is picked now');
  await found.press('pick:box=asus'); assert.match(help(found), /The make that was found is already picked\.$/);
});
