// Setup as screens, for the tests: the module behind the screens on a made-up Windows computer, and the screens over it.
// Made-up settings in a folder of their own, a made-up monitor and a made-up password box; nothing here reaches the network by itself.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig } from '../../src/config.js';
import { loadPasscode, savePasscode } from '../../src/auth.js';
import { openGuard } from '../../src/router-guard.js';
import { openRest } from '../../src/setup-rest.js';
import { createSetup } from '../../src/setup-page.js';
import { loadPage } from './page.js';

export const PAGE = fileURLToPath(new URL('../../web/index.html', import.meta.url));
export const ASUS = { ip: '192.168.50.1', kind: 'asus' }; export const ATT = { ip: '192.168.1.254', kind: 'att' }; export const OTHER = { ip: '192.168.50.9', kind: null };
const NETS = [{ name: 'Ethernet', address: '192.168.50.20', netmask: '255.255.255.0' }];

/** Setup on a made-up Windows computer, with a settings folder of its own. save(change) answers as the screens do: every answer, and what they were when they were read. */
export function house(t, { first = ASUS, config = null, passcode = null, up = false, kept = true, on = false, home = null, now = null, router = {}, over = {} } = {}) {
  if (!home) { home = mkdtempSync(join(tmpdir(), 'netmon-screens-')); t.after(() => rmSync(home, { recursive: true, force: true })); }
  if (config) saveConfig(home, config); if (passcode) savePasscode(home, passcode);
  const did = []; const login = { word: null, next: null }; // login: the password that is saved, and the one the box takes next
  const setup = createSetup({
    load: () => loadConfig({ home }), write: (p) => { did.push('write'); saveConfig(home, p); }, isNew: () => !existsSync(join(home, 'config.json')), firstBox: () => first,
    passcode: { has: () => Boolean(loadPasscode(home)), keep: (p) => { did.push('passcode'); savePasscode(home, p); } },
    autostart: { status: () => ({ supported: true, on }), apply: (v) => { did.push(`autostart ${v}`); } },
    monitor: { running: async () => up, kept: () => up && kept, stop: async () => { did.push('stop'); up = false; return null; }, start: async () => { did.push('start'); up = true; }, url: () => 'http://localhost:8787', phones: () => ['http://192.168.1.67:8787'], line: () => 'netmon start --background' },
    routerFacts: () => ({ routerLogin: Boolean(login.word), routerStopped: Boolean(openGuard(home).state().stopped) }),
    router: { guard: openGuard(home, now ? { now } : {}), rest: openRest(home, now ? { now } : {}), networks: () => NETS, ...(now ? { now } : {}), readGapMs: 1, login: { has: () => Boolean(login.word), password: () => login.word,
      ask: async (user, save) => { did.push(`box for ${user}`); if (!login.next) throw new Error('The box was closed, so nothing was saved.'); login.word = login.next; save(); return login.word.length; } }, ...router },
    windows: true, log: () => {}, waitMs: 50, everyMs: 5, ...over,
  });
  const read = async () => (await setup.state()).answers;
  return { home, setup, did, read, login, press: (what, more = {}) => setup.save({ router: { do: what, ...more } }), stop: () => { up = false; }, config: () => loadConfig({ home }), save: async (change = {}, start = false, was = undefined, off = false) => { const now = was || await read(); return setup.save({ answers: { ...now, ...change }, was: now, start, off }); } };
}

/** The real screens over such a setup, in the page harness. press() presses buttons that are drawn, and no others. */
const BOXES = ['su-n-pc', 'su-n-gateway', 'su-n-router', 'su-gw', 'su-p1', 'su-p2', 'su-host', 'su-user', 'su-code'];
const AS_TEXT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }; // the five the page's own esc() writes
export async function screens(h, hash = '') {
  const answers = { 'api/setup': async (body) => { const r = body ? await h.setup.save(body) : await h.setup.state(); return { status: r.error ? 400 : 200, body: r }; }, 'api/stop': { ok: true } };
  const page = await loadPage(PAGE, { app: 'setup', hash, answers });
  // a browser makes each box anew when a screen is drawn: it holds what the page drew into it, read as text (an & is drawn as &amp;)
  const redraw = () => { for (const id of BOXES) { const m = new RegExp(`id="${id}" value="([^"]*)"`).exec(page.html()) || new RegExp(`<textarea id="${id}"[^>]*>([^<]*)<`).exec(page.html()); if (page.html().includes(`id="${id}"`)) page.el(id).value = m ? m[1].replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => AS_TEXT[e]) : ''; } };
  redraw();
  const press = async (...what) => { for (const w of what) { assert.ok(page.html().includes(`data-su="${w}"`), `no button for "${w}"`); await page.click({ su: w }); const end = Date.now() + 10e3;
    do { await new Promise((r) => { setTimeout(r, 20); }); await page.settle(); } while (/<fieldset class="su-all"[^>]* disabled>/.test(page.html()) && Date.now() < end); // a press that asks the stand-in router takes as long as it takes
    redraw(); } };
  const get = (re) => (re.exec(page.html()) || [])[1] || '';
  return { page, press, title: () => get(/id="su-t">(.*?)<\/h2>/), said: () => get(/id="su-msg"[^>]*>.*?<span>(.*?)<\/span>/), main: () => get(/id="su-go"[^>]*>(.*?)<\//), helper: () => get(/id="su-ait"[^>]*>([\s\S]*?)<\/pre>/) };
}
