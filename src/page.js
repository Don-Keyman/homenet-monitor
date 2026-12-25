// The one place that puts the page together.
// web/index.html holds the page's structure and its script. The page's look lives in web/design/: stylesheets, listed in order
// by web/design/index.css with one @import "name.css"; line each. Their text goes into the page's one <style> block, in that
// order, in place of the marker line. Nothing is added to that text and nothing is taken out of it.
// Nothing is kept between calls: every call reads the files again, so an edit to a design file shows on the next page load.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const WEB = fileURLToPath(new URL('../web', import.meta.url));
/** The line in web/index.html, between <style> and </style>, that the design files' text takes the place of. */
export const MARKER = '/*NETMON_DESIGN*/';
/** The line in web/index.html's head that the page's icon takes the place of: web/design/icon.svg for the browser tab and
 * web/design/icon.png (180 by 180) for a phone's home screen, both written into the page itself so the sample page carries them too. */
export const ICON_MARKER = '<!--NETMON_ICONS-->';
// A design file is listed by a plain name in web/design itself: no folder, no way out of the folder, no address.
const PLAIN_NAME = /^[a-z0-9-]+\.css$/;

/** What is wrong with the page's own files, in plain words. A file is named by its place in the repo, never by its full path on this computer. */
export class PageProblem extends Error {
  constructor(words) { super(words); this.name = 'PageProblem'; }
}

const shown = (name) => JSON.stringify(name.length > 60 ? `${name.slice(0, 60)}...` : name);

/** The design files' names, in the order web/design/index.css lists them. Comments may say anything; outside them every @import has to be the plain kind. */
function listed(indexCss) {
  const names = [];
  for (const [, said] of indexCss.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ').matchAll(/@import\b([^;]*)/gi)) {
    const quoted = /^\s*(?:"([^"]*)"|'([^']*)')\s*$/.exec(said);
    if (!quoted) throw new PageProblem('web/design/index.css has an @import line the app cannot follow. Write each one as @import "name.css"; and nothing more.');
    const name = quoted[1] ?? quoted[2];
    if (!PLAIN_NAME.test(name)) throw new PageProblem(`web/design/index.css lists ${shown(name)}. A design file is listed by its plain name (small letters, digits and dashes, ending in .css) and sits in web/design itself.`);
    names.push(name);
  }
  if (!names.length) throw new PageProblem('web/design/index.css lists no design files. It needs at least one line like @import "tokens.css";');
  return names;
}

/** A design file's text, or a refusal: inside the page, "</style" would end the styles there and turn the rest of the file into page content. */
function checked(name, text) {
  if (/<\/style/i.test(text)) throw new PageProblem(`web/design/${name} has "</style" in it. No design file may hold that: inside the page it would end the styles early.`);
  return text;
}

/** The icon lines, from the two icon files' bytes. */
function iconLines(svg, png) {
  // The SVG is text: Windows checks it out with its own line ends. They are taken out first, so the page is the same on every computer.
  const lf = Buffer.from(svg.toString('utf8').replace(/\r\n/g, '\n'));
  return `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml;base64,${lf.toString('base64')}">\n` +
    `<link rel="apple-touch-icon" sizes="180x180" href="data:image/png;base64,${png.toString('base64')}">\n`;
}

/** The page with its icon marker line, if it has one, swapped for the icon lines. A page without the marker is left as it is. */
function withIcons(page, readIcon) {
  const count = page.split(ICON_MARKER).length - 1;
  if (count === 0) return page;
  if (count > 1) throw new PageProblem(`web/index.html has the icon marker ${ICON_MARKER} ${count} times. It goes there once, on a line of its own in the head.`);
  const lines = iconLines(readIcon('design/icon.svg'), readIcon('design/icon.png'));
  const at = page.indexOf(ICON_MARKER);
  return page.slice(0, at) + lines + page.slice(at + ICON_MARKER.length).replace(/^\r?\n/, '');
}

/** The page with the marker line swapped for the design files' text. The marker's own line end goes with it, so the text sits exactly where the styles were once written. */
function fill(page, css) {
  const count = page.split(MARKER).length - 1;
  if (count === 0) throw new PageProblem(`web/index.html has lost its design marker: the line ${MARKER} between <style> and </style>.`);
  if (count > 1) throw new PageProblem(`web/index.html has the design marker ${MARKER} ${count} times. It goes there once, on a line of its own between <style> and </style>.`);
  const at = page.indexOf(MARKER);
  return page.slice(0, at) + css + page.slice(at + MARKER.length).replace(/^\r?\n/, '');
}

// A read that fails says which file, by its place in the repo, and the error's short code at most.
// The error's own words are dropped: they hold the full path on this computer.
function unread(rel, e, listedName) {
  if (e && e.code === 'ENOENT') return new PageProblem(listedName ? `web/design/index.css lists ${shown(listedName)}, and there is no such file in web/design.` : `web/${rel} is missing.`);
  const code = e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(e.code) ? ` (${e.code})` : '';
  return new PageProblem(`web/${rel} could not be read${code}.`);
}

/**
 * The whole page as text: web/index.html with its marker line swapped for the design files' text, in the order index.css lists them.
 * Its icon marker line, when it has one, becomes the icon lines (see ICON_MARKER).
 * Throws a PageProblem, in plain words, when the marker is missing or is there more than once, when index.css lists nothing or
 * lists anything but a plain file name in its own folder, when a listed file is missing, or when a design file holds "</style".
 * @param {string} [web]  for tests: the folder that holds index.html and design/
 * @returns {Promise<string>}
 */
export async function assemblePage(web = WEB) {
  const read = async (rel, listedName) => { try { return await readFile(join(web, rel), 'utf8'); } catch (e) { throw unread(rel, e, listedName); } };
  const page = await read('index.html');
  let css = '';
  for (const name of listed(checked('index.css', await read('design/index.css')))) css += checked(name, await read(`design/${name}`, name));
  const icons = {};
  if (page.includes(ICON_MARKER)) for (const rel of ['design/icon.svg', 'design/icon.png']) { try { icons[rel] = await readFile(join(web, rel)); } catch (e) { throw unread(rel, e); } }
  return withIcons(fill(page, css), (rel) => icons[rel]);
}

/** The same, read without waiting, for the build script and the tests. */
export function assemblePageSync(web = WEB) {
  const read = (rel, listedName) => { try { return readFileSync(join(web, rel), 'utf8'); } catch (e) { throw unread(rel, e, listedName); } };
  const page = read('index.html');
  let css = '';
  for (const name of listed(checked('index.css', read('design/index.css')))) css += checked(name, read(`design/${name}`, name));
  return withIcons(fill(page, css), (rel) => { try { return readFileSync(join(web, rel)); } catch (e) { throw unread(rel, e); } });
}
