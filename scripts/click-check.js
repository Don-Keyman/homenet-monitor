// Clicks through the sample page (dist/preview.html, made-up data, no network) in a headless browser and
// lists what looks wrong: script errors, parts wider than the screen, the page jumping after a press, slow presses.
// Needs Playwright, which is not a dependency of this repo: run it where Playwright is installed.
// Usage: node scripts/click-check.js [--shots <folder>] [--quick] [--look <style>-<theme>] [--fit]
// --fit is a quick pass over eight phone sizes, from very small to the largest: only what is too wide or cut short, no pressing.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const url = pathToFileURL(resolve(root, 'dist/preview.html')).href;
const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1] || ''; };
const shots = arg('--shots'), quick = process.argv.includes('--quick'), look = arg('--look'), fit = process.argv.includes('--fit'); // --look dusk-light runs one style and theme
if (shots) mkdirSync(shots, { recursive: true });

// Screen sizes as a phone's browser reports them: very small, small Android, small iPhone, iPhone, newer iPhone, big Android, the two largest iPhones.
const PHONES = [[320, 568], [360, 780], [375, 667], [393, 852], [402, 874], [412, 915], [430, 932], [440, 956]].map(([w, h]) => [`phone-${w}`, w, h]);
const SIZES = fit ? PHONES : [['desktop', 1440, 900], ['phone', 390, 844], ['small-phone', 320, 640]];
const STYLES = ['house', 'acid', 'plain', 'dusk'], THEMES = ['light', 'dark'];
const VIEWS = ['now', 'devices', 'network/gateway', 'network/router', 'network/pc', 'activity', 'ask', 'look', 'sees', 'alerts', 'new', 'setup'];
const SLOW_MS = 200, JUMP_PX = 4;
const found = [];
const note = (where, what) => { const line = `${where}: ${what}`; if (!found.includes(line)) { found.push(line); console.log(line); } };

// Runs in the page: anything that sticks out past the right or left edge of the screen.
function tooWide() {
  const w = document.documentElement.clientWidth, out = [];
  if (document.documentElement.scrollWidth > w + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth}px wide on a ${w}px screen)`);
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.right <= w + 1 && r.left >= -1) continue;
    // Inside a box that scrolls sideways or clips on purpose, sticking out is fine.
    let p = el.parentElement, ok = false;
    while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') { ok = true; break; } p = p.parentElement; }
    if (ok || getComputedStyle(el).position === 'fixed' && r.width > w) continue;
    if (el.closest('svg') && el.tagName !== 'svg') continue;
    out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''} sticks out (${Math.round(r.left)} to ${Math.round(r.right)} on a ${w}px screen)`);
    if (out.length > 4) break;
  }
  return out;
}

// Runs in the page: words that end in dots because their box is too narrow.
function cutShort() {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!el.clientWidth || getComputedStyle(el).textOverflow !== 'ellipsis' || el.scrollWidth <= el.clientWidth + 1) continue;
    out.push(`"${el.textContent.trim().slice(0, 40)}" is cut short with dots (${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : ''})`);
    if (out.length > 4) break;
  }
  return out;
}

const CLICKABLE = 'button:not([disabled]), [role=button], summary, select, input[type=checkbox], a[href^="#"]';
const label = (page, i) => page.evaluate(([sel, i]) => {
  const el = [...document.querySelectorAll(sel)].filter((e) => e.offsetParent || e.getClientRects().length)[i];
  if (!el) return null;
  const d = Object.entries(el.dataset).map(([k, v]) => `${k}=${v}`).join(' ');
  return `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"${d ? ' [' + d + ']' : ''}`;
}, [CLICKABLE, i]);

async function open(page, hash) {
  await page.goto('about:blank');
  await page.goto(`${url}#${hash}`);
  await page.waitForSelector('#view *');
  await page.waitForTimeout(150);
}

async function run(browser, [sizeName, width, height], style, theme) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600, isMobile: width < 600, reducedMotion: 'no-preference' });
  await ctx.addInitScript(([style, theme]) => {
    try { if (!localStorage.getItem('netmon.prefs')) localStorage.setItem('netmon.prefs', JSON.stringify({ style, theme })); } catch (e) {}
    // Layout shifts that no press caused: the page moving by itself.
    window.__shift = 0;
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  }, [style, theme]);
  const page = await ctx.newPage();
  let where = '';
  page.on('pageerror', (e) => note(where, `script error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') note(where, `console error: ${m.text().slice(0, 200)}`); });

  for (const view of VIEWS) {
    where = `${sizeName} ${style} ${theme} #${view}`;
    await open(page, view);
    for (const w of await page.evaluate(tooWide)) note(where, w);
    if (shots) await page.screenshot({ path: resolve(shots, `${sizeName}-${style}-${theme}-${view.replace('/', '-')}.png`), fullPage: true });
    if (fit) { for (const w of await page.evaluate(cutShort)) note(where, w); continue; }

    // Sitting still through two refreshes of the made-up data: nothing should move.
    await page.evaluate(() => { window.scrollTo(0, 0); window.__shift = 0; });
    await page.waitForTimeout(4500);
    const shift = await page.evaluate(() => window.__shift);
    if (shift > 0.02) note(where, `page moves by itself while idle (layout shift ${shift.toFixed(3)})`);

    // Scroll to the bottom in steps: things pinned to the top must stay there, and nothing may appear sideways.
    const tall = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < tall; y += Math.round(height * 0.8)) { await page.evaluate((y) => window.scrollTo(0, y), y); await page.waitForTimeout(40); }
    for (const w of await page.evaluate(tooWide)) note(where, `after scrolling: ${w}`);
    await page.evaluate(() => window.scrollTo(0, 0));

    // Press everything, one at a time, from a fresh copy of the view each time.
    const count = await page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent || e.getClientRects().length).length, CLICKABLE);
    for (let i = 0; i < count; i++) {
      if (i) { await ctx.clearCookies(); await page.evaluate(([s, t]) => { localStorage.clear(); localStorage.setItem('netmon.prefs', JSON.stringify({ style: s, theme: t })); }, [style, theme]); await open(page, view); }
      const name = await label(page, i);
      if (!name) continue;
      const at = `${where}, pressing ${name}`;
      where = at;
      const res = await page.evaluate(async ([sel, i]) => {
        const el = [...document.querySelectorAll(sel)].filter((e) => e.offsetParent || e.getClientRects().length)[i];
        el.scrollIntoView({ block: 'center' });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const key = el.outerHTML.replace(/ (class|aria-pressed|aria-expanded|aria-selected)="[^"]*"/g, '').slice(0, 300);
        const y0 = el.getBoundingClientRect().top, s0 = window.scrollY, hash0 = location.hash;
        const t0 = performance.now();
        if (el.tagName === 'SELECT') { el.selectedIndex = (el.selectedIndex + 1) % el.options.length; el.dispatchEvent(new Event('change', { bubbles: true })); }
        else el.click();
        const sync = performance.now() - t0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const frame = performance.now() - t0;
        await new Promise((r) => setTimeout(r, 350));
        const same = [...document.querySelectorAll(sel)].find((e) => e.outerHTML.replace(/ (class|aria-pressed|aria-expanded|aria-selected)="[^"]*"/g, '').slice(0, 300) === key);
        const sheet = document.querySelector('dialog[open]');
        return { sync, frame, moved: same && location.hash === hash0 && !sheet ? same.getBoundingClientRect().top - y0 : 0, scrolled: location.hash === hash0 ? window.scrollY - s0 : 0, gone: !same, sheet: !!sheet, hash: location.hash };
      }, [CLICKABLE, i]);
      if (res.sync > SLOW_MS) note(at, `slow: the page was busy for ${Math.round(res.sync)} ms`);
      // Changing the look resizes everything, and an Ask answer is added above its buttons on purpose.
      if (Math.abs(res.moved) > JUMP_PX && !/\[(pref|reset|ask)=/.test(name)) note(at, `the button moved ${Math.round(res.moved)}px under the finger`);
      for (const w of await page.evaluate(tooWide)) note(at, `afterwards ${w}`);
      if (res.sheet) {
        const fits = await page.evaluate(() => { const r = document.querySelector('dialog[open]').getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1 ? '' : `the pop-up does not fit the screen (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)} on ${innerWidth}x${innerHeight})`; });
        if (fits) note(at, fits);
        if (shots && i < 40) await page.screenshot({ path: resolve(shots, `${sizeName}-${style}-${theme}-${view.replace('/', '-')}-sheet.png`) });
        await page.keyboard.press('Escape'); await page.waitForTimeout(100);
        if (await page.evaluate(() => !!document.querySelector('dialog[open]'))) note(at, 'Escape did not close the pop-up');
      }
      where = `${sizeName} ${style} ${theme} #${view}`;
    }
  }
  await ctx.close();
}

const browser = await chromium.launch();
for (const size of SIZES) for (const style of STYLES) for (const theme of THEMES) {
  if (quick && !(style === 'plain' && theme === 'dark')) continue;
  if (look && look !== `${style}-${theme}`) continue;
  await run(browser, size, style, theme);
}
await browser.close();
console.log(found.length ? `\n${found.length} things to look at.` : '\nNothing found.');
process.exitCode = found.length ? 1 : 0;
