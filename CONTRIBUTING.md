# Adding to the monitor

Thank you for looking. The most useful thing to add is a reader for a box the monitor does not understand yet: another internet company's gateway, or another make of router.

## Before you start

- Node.js 22.13 or newer. There are no packages to install.
- `node --test test/*.test.js` runs every check, on made-up data, on Windows, Mac or Linux.
- `node bin/netmon.js demo` shows the page on a made-up house.
- If you change the page (`web/`) or anything the sample page is built from, run `node scripts/build-preview.js`. The checks fail when `dist/preview.html` is out of date.

## Rules a reader must keep

These exist because home gateways are easy to knock over. One test at once a second took a whole house offline.

1. **Once a minute at most, one request at a time.** Use `intervalMs` and `guardWait` from `src/pacing.js` as the gateway reader does: they hold the pace and wait longer after a slow or failed answer.
2. **Read only.** A reader never changes a setting on a box.
3. **Never use a router's outside (WAN) side,** and never ask a person to open an admin page or SSH to it.
4. **Stop after a refused sign-in.** Routers lock their sign-in page after wrong tries. `src/router-guard.js` keeps the count; use it.
5. **Cap what you read.** A page from a box is input you do not control: limit rows, cells and lengths, as `src/sources/gateway.js` does.

## How a reader is put together

- Readers live in `src/sources/`. `gateway.js` (status pages, no sign-in) and `router-http.js` (admin page, with a sign-in) are the two to copy from.
- `src/app.js` starts each reader from the settings, and `src/monitor.js` turns readings into what the page shows.
- `src/box-guess.js` is where setup guesses the make of the first box, and `src/coverage.js` is the list of what can and cannot be seen. Add your box to both.

## Made-up data only

Nothing from a real house goes in this repo: no real addresses, hardware addresses, device names or passwords. `test/privacy.test.js` fails on an address that is not from the sample ranges already used in `test/fixtures/`.

To get the shape of a real answer without its contents, save one page from your box, replace every address and name by hand with made-up ones, and add it under `test/fixtures/`. For an ASUS router, `node bin\netmon.js router-capture` does the replacing for you and saves nothing if it finds anything private.

## Sending a change

Open a pull request that says what changed and what you tried it on. If you ran it against a real box, say which make and model, and how long it ran.

If someone using the page would notice your change, add one line for it to the `NEWS` list near the top of the script in `web/index.html`, then rebuild the sample page. The page shows that list under "What's new", so people who update see what changed.
