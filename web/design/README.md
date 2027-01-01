# The look of the page

Everything about how the page looks is in this folder. Change these files and the page changes; nothing else needs touching for colours, type, spacing or layout.

## The files

- **`tokens.css`**: the settings. Colours, type sizes, spacing, corner shapes, shadows. Change a value here and the whole page follows. It holds the styles ("Lit house", whose colours the plain tokens are, "Plain", the one a new install opens in, and "Dusk") and both themes (day and night) of each.
- **`page.css`**: the rules that use those settings, in sections with a banner each: base, frame, building blocks, now, charts, lists, activity, ask, settings rows, device sheet, wider screens, motion.
- **`setup.css`**: the setup screens, where first-time setup is drawn as screens to click through: one narrow panel and one question at a time, the big choices, the boxes to type in, the tag on a press that sends something to a box, and the line at the foot that says what has been saved and sent. Its names all start with `su`. It comes after `page.css`, whose building blocks it uses, and before `dusk.css` and `acid.css`; the few rules that change the screens for one style are at its own end.
- **`acid.css`**: the "Acid house" style: the lit house turned up loud, with colour drifting behind the page, paint dripping off the header and poured lettering. It holds its own colours too. The page keeps `data-style="house"` for it and adds `data-trip`, so each rule starts from `:root[data-trip]`. Its drip shapes come from `node scripts/make-drips.js`, with the numbers written beside each one. The page's script also sets `data-busy` (0 to 3) for it, by how much the main link is carrying, and the colours run hotter as it rises.
- **`dusk.css`**: the few rules only the Dusk style uses (soft panels on a shadow, rounded buttons and pickers). Each starts from `:root[data-style="dusk"]`.
- **`icon.svg`** and **`icon.png`**: the page's icon, a house with a pulse through it, white on black. The SVG is the browser tab's icon; the PNG (180 by 180 pixels) is what a phone puts on its home screen. The PNG is a picture of the SVG: change the SVG, then make the PNG again at 180 by 180. Both go into the page itself, so the sample page carries them too.
- **`index.css`**: the list of files, in order, one `@import "name.css";` line each. A new file goes in this folder and gets a line here.

The app puts the text of the listed files into the page's one `<style>` block each time the page is asked for (`src/page.js`). So an edit shows on the next reload, with no restart and no build step.

## Seeing your change

Use made-up data. The real monitor stays as it is.

- **A live page:** `node bin/netmon.js demo --port 8790`, then open `http://localhost:8790`. Any free port will do. Reload after each edit.
- **The sample page:** `node scripts/build-preview.js` writes `dist/preview.html`, one file with made-up data that opens straight from the disk. It is checked in, so rebuild it before you commit a change to the look.
- **Every setting of the look:** the Look button at the top right of the page switches style, theme, density and text size. Check a change in day and night, and in every style.

## What lives outside this folder

- **The drawings** (the house, the ship, the icons) are drawn by the page's script in `web/index.html`: look for `SHIP` and `ico(`. They take their colours from the tokens.
- **The home-screen lines** (the app's name, "Home network", and the lines that open it full screen with the clock bar over the page) are in the head of `web/index.html`.
- **The browser's bar colour** is set in the same script (`themecolor`), with six fixed colours that match `--page` in each style and theme. Change them together.
- **Which style, theme, density and text size is on** is a set of `data-` attributes on the page's top element, set by that script: `data-style` (`house`, `plain` or `dusk`; "Acid house" is `house` with `data-trip` beside it), `data-theme` (`light`, `dark`, or absent for automatic), `data-density`, `data-text`.

## Rules the page relies on

- Blue (`--down`) means coming in and orange (`--up`) means going out. Nothing decorative uses either.
- A status colour always comes with an icon and a word, never colour alone.
- No font is loaded: the lettering uses the heaviest round face the device already has.
- A design file holds styles only. The app refuses a file with `</style` in it and says why in its error log.

## Checking

`node --test test/*.test.js`. One check compares `dist/preview.html` with a fresh build, so a change to the look fails it until the sample page is rebuilt.
