// Runs the dashboard page's own script on this computer with a bare-bones stand-in for the browser,
// so a test can look at the text the page would draw. It is not a real browser: no layout, no colours,
// no clicks on real elements. Made-up data only; nothing here touches the network.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemblePageSync, MARKER } from '../../src/page.js';

const OWN_PAGE = fileURLToPath(new URL('../../web/index.html', import.meta.url));
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * The text of a page file, as a browser would be given it. web/index.html alone is not the whole page: its styles live in web/design/.
 * So for that file this gives the page put together (src/page.js), the same text the app serves. Any other file, such as a built
 * sample page, is read as it is. A test that needs the page's text or its styles gets it here, never by reading web/index.html itself.
 */
export function pageText(file) {
  if (samePath(resolve(file), OWN_PAGE)) return assemblePageSync();
  const text = readFileSync(file, 'utf8');
  if (text.includes(MARKER)) throw new Error('This file still has the design marker, so it is not a whole page. Give web/index.html itself, or a built page.');
  return text;
}

const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

function element() {
  const attrs = new Map(); // what the page wrote with setAttribute, or by setting title or href
  const el = {
    innerHTML: '', textContent: '', className: '', value: '', hidden: false, open: false, dataset: {}, style: { setProperty() {}, removeProperty() {} },
    setAttribute(name, value) { attrs.set(String(name), String(value)); }, removeAttribute(name) { attrs.delete(String(name)); },
    getAttribute: (name) => (attrs.has(String(name)) ? attrs.get(String(name)) : null), addEventListener() {}, contains: () => false,
    querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    focus() {}, blur() {}, showModal() {}, close() {}, closest: () => null, scrollIntoView() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    children: [], lastElementChild: null, clientWidth: 600, offsetWidth: 600,
  };
  // title and href are kept with the attributes, as a browser keeps them, so a test finds a write in the same place whichever way it was made.
  for (const name of ['title', 'href']) {
    Object.defineProperty(el, name, { enumerable: true, get: () => (attrs.has(name) ? attrs.get(name) : ''), set: (value) => { attrs.set(name, String(value)); } });
  }
  return el;
}

/**
 * file: 'web/index.html' (talks to a fake monitor through fetch) or a built sample page (runs its own sample house).
 *   web/index.html is put together with its design files first, the way the app serves it (see pageText above).
 * answers: { 'api/snapshot': object|fn, 'api/session': object, 'api/router/pause': fn(body) -> { status, body } }
 * A request the page gives up on (it carries a signal, and the page aborts it) fails the way it does in a browser.
 * The page's timers do not run by themselves: a test moves them on with advance(ms).
 * open: the folds pressed open once the page has drawn ("More" under the headline, the chip for devices not seen now), so a test reads
 *   everything the page can say. Give [] to see the page as it first opens.
 * saved: what else the browser already holds for the page, by its key ({ 'netmon.news': [...] }). saved(key) on the answer reads one back.
 * app: 'setup' for the page as netmon setup screens serves it (the data-app on its top element).
 * look: the first look the monitor wrote into the page it served (the data-look on its top element), for a browser with nothing saved.
 */
export async function loadPage(file, { answers = {}, hash = '#network/router', prefs = null, saved = {}, charts = [], open = ['brief', 'gone', 'nowall'], look = null, app = null } = {}) {
  const text = pageText(file).replace(/\r\n/g, '\n');
  const code = [...text.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  const els = new Map(); const listeners = { click: [] }; const calls = [];
  const store = new Map(prefs ? [['netmon.prefs', JSON.stringify(prefs)]] : []);
  for (const [key, value] of Object.entries(saved)) store.set(key, JSON.stringify(value));
  const chartEls = charts.map((name) => { const el = element(); el.setAttribute('data-chart', name); return el; });
  const doc = {
    getElementById: (id) => { if (!els.has(id)) els.set(id, element()); return els.get(id); },
    documentElement: element(), activeElement: null, querySelector: () => null,
    // charts: the data-chart names the page should find to draw (for example 'dev:<id>'), so that what asks for a device's history is run too.
    querySelectorAll: (sel) => (sel === '[data-chart]' ? chartEls : []),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
  };
  if (look) doc.documentElement.setAttribute('data-look', look);
  if (app) doc.documentElement.setAttribute('data-app', app);
  const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const answerFor = async (url, init) => {
    const key = String(url).replace(/\?.*$/, ''); const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: key, method: init.method || 'GET', body });
    let a = answers[key];
    if (typeof a === 'function') a = await a(body);
    if (a && typeof a === 'object' && 'status' in a && 'body' in a) return reply(a.status, a.body);
    if (a === undefined) return reply(404, {});
    return reply(200, a);
  };
  const fetchStub = (url, init = {}) => {
    const answer = answerFor(url, init);
    if (!init.signal) return answer;
    const givenUp = new Promise((_, reject) => {
      const stop = () => reject(new DOMException('The request was given up on.', 'AbortError'));
      if (init.signal.aborted) stop(); else init.signal.addEventListener('abort', stop, { once: true });
    });
    return Promise.race([answer, givenUp]);
  };
  // The page's timers are kept in a list with a made-up clock of their own. Nothing runs until a test calls advance().
  const timers = []; let timerId = 0; let timerNow = 0;
  const addTimer = (fn, ms, every) => { timers.push({ id: ++timerId, fn, at: timerNow + (Number(ms) || 0), every }); return timerId; };
  const dropTimer = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); };
  // The time the page sees is the real time plus however far advance() has moved its timers, so the two agree.
  class PageDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(PageDate.now()); }
    static now() { return Date.now() + timerNow; }
  }
  const ctx = {
    document: doc, location: { hash }, history: { replaceState() {}, pushState(state, unused, to) { ctx.location.hash = to; } }, fetch: fetchStub, console, AbortController,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    setInterval: (fn, ms) => addTimer(fn, ms, Math.max(1, Number(ms) || 0)), setTimeout: (fn, ms) => addTimer(fn, ms, 0), clearTimeout: dropTimer, clearInterval: dropTimer,
    requestAnimationFrame: () => 0, performance: { now: () => 0 },
    Date: PageDate, Math, JSON, Object, Array, String, Number, Promise, isFinite, parseInt, parseFloat, Set, Map, Error, RegExp, Intl, Symbol, encodeURIComponent,
    FileReader: function FileReader() { this.readAsText = (f) => { this.result = f.text; this.onload(); }; }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  ctx.window = ctx; ctx.scrollTo = () => {}; ctx.addEventListener = (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); };
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: file });
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  await settle();
  const press = async (data) => {
    const target = { closest: (sel) => (Object.keys(data).some((k) => sel.includes('[data-' + kebab(k) + ']')) ? { dataset: data, blur() {}, parentNode: element() } : null) };
    for (const fn of listeners.click) fn({ target });
    await settle();
  };
  for (const key of open) if (doc.getElementById('view').innerHTML.includes(`data-tbl="${key}"`)) await press({ tbl: key });
  return {
    settle, calls, chartEls,
    /** Picks a file with this text in the saved-log box, as the browser's own file window would. */
    async pickLog(text) { for (const fn of listeners.change || []) fn({ target: { id: 'logfile', dataset: {}, files: [{ text }] } }); await settle(); },
    /** Runs a short expression in the page's own global scope, for checking what the page was given. Variables inside the page's own function are out of reach. */
    peek: (expression) => vm.runInContext(expression, ctx),
    html: () => doc.getElementById('view').innerHTML,
    /** Goes to another screen in the same tab, as a link on the page or the back button does: the page keeps what it holds in memory. */
    async go(to) { ctx.location.hash = to; for (const fn of listeners.hashchange || []) fn(); await settle(); },
    /** What the page has saved in the browser under this key, or undefined. */
    saved: (key) => (store.has(key) ? JSON.parse(store.get(key)) : undefined),
    /** The stand-in for the element with this id, and for the page's top element: read what the page wrote with getAttribute(name), .title or .href. */
    el: (id) => doc.getElementById(id),
    root: doc.documentElement,
    /** Moves the page's timers and the time the page sees on by this many milliseconds, and runs each timer that comes due, in order. No real time passes. */
    async advance(ms) {
      const end = timerNow + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!due) break;
        timerNow = due.at;
        if (due.every) due.at += due.every; else dropTimer(due.id);
        due.fn();
        await settle();
      }
      timerNow = end;
    },
    /** Presses the control that carries these data-... values, if the page's click handler would pick it up. */
    click: press,
    /** Types into the box with this id: sets what it holds and tells the page, as a keystroke or a paste does. */
    async type(id, value) { const target = doc.getElementById(id); target.id = id; target.value = value; for (const fn of listeners.input || []) fn({ target }); await settle(); },
    /** Presses a key in the box with this id, as a keyboard does. Gives back whether the page kept the key for itself (preventDefault). */
    async key(id, key, more = {}) { const target = doc.getElementById(id); target.id = id; target.tagName = 'INPUT'; let kept = false; for (const fn of listeners.keydown || []) fn({ target, key, ...more, preventDefault() { kept = true; } }); await settle(); return kept; },
  };
}
