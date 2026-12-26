# A second PC by the router

For a house where the main PC cannot reach the router's admin page by cable (a pass-through house, where the main PC is cabled to the gateway). A second PC that is always on and cabled to the router can read the router and pass each reading to the main PC. The main PC then shows the router's devices without joining the router's Wi-Fi.

Built and checked on made-up data (`test/relay.test.js`), and running in one house since. Each step marked _owner_ changes a computer or signs in to the router, so it waits for the owner's yes.

## How it works

- The second PC runs the same program with only the router's admin-page reader switched on. It signs in to the router once, reads about once a minute, one request at a time, with the same sign-in guard as the main PC.
- After each reading it posts the result to the main PC's router feed (the listener that was built for the router's own script, port 8788). The post is encrypted and signed with the push key, so only a sender holding the key is taken.
- The second PC never asks the gateway. With `router.relayTo` set, the gateway reader does not start there, whatever the settings say.
- Only one computer signs in to the router. On the main PC the admin-page reader is switched off while the second PC does the reading.

## Steps

On the main PC (monitor stopped for the settings change):

1. _owner_ `node bin\netmon.js push-key`. It shows the key once. Write it down on paper for step 6; do not send it through a chat.
2. _owner_ In the settings file: `router.push.enabled` true and `router.web.enabled` false.
3. `router.sendsFrom` must be the address the router side sends from. In a pass-through house that is already typed in for the live log (`node bin\netmon.js router-sender --check` compares).
4. _owner_ `node bin\netmon.js firewall-rule push` prints one Windows Firewall command. Run it in an administrator window.
5. Start the monitor again.

On the second PC:

6. _owner_ Install Node.js 22 or newer and get a copy of this repo.
7. `node bin\netmon.js setup`, then in the settings file: `pc.enabled` false, `gateway.enabled` false, `router.host` the router's inside address, `router.web.enabled` true, and `router.relayTo` the main PC's address and the feed's port, such as `"http://192.168.1.67:8788"`.
8. _owner_ `node bin\netmon.js router-pin --trust` (check the router's certificate), `node bin\netmon.js router-login` (type the router's password), `node bin\netmon.js push-key --type` (type the key from step 1).
9. `node bin\netmon.js start --background`, and `node bin\netmon.js autostart on` so it comes back after a restart of that PC.

## How to tell it works

- On the second PC, the page on that PC (`http://localhost:8787`, Network, Router) says "N devices connected ... Passed on to the main PC". If not, it says why in the same place: no key typed, nothing listening on the main PC, or the main PC did not accept it.
- On the main PC, the Router page lists the devices, and the feed's line reads "The second PC reads the router".
- To have the page use that PC's own name, set `house.pc` in the second PC's settings file (for example `"house": { "pc": "the den PC" }`) and restart its monitor. The name travels with each reading.
- When the second PC goes quiet for three and a half minutes, the main PC's page says so in plain words, with the time of the last reading, and shows a card under "Things to look at". The router's devices are then marked as a last look, not as live.

## Updating the second PC's copy of the program

The second PC needs no Git and no download. On the main PC, with its own copy up to date and its monitor running:

`node bin\netmon.js second-pc-update`

It packs the main PC's copy of the program (the `bin`, `src` and `web` folders and `package.json`; no settings, no saved secrets, no history). The second PC is handed the pack in the answer to its next reading, sealed with the push key. It tries the new copy, puts it in place and stops; its keeper starts it again about five minutes later, so the main PC's page warns for a few minutes that the second PC went quiet. That restart signs in to the router once, as any start does.

The second PC takes a pack only when `router.takeCode` is `true` in its settings file and its monitor was started with `start --background`. It is off unless switched on there, because whoever holds the push key can then change the program on that PC. A pack that does not run when tried is not put in, and the second PC's Router page says so. A pack is handed over once; if it did not arrive, run the command again.

## To undo

On the second PC: `node bin\netmon.js stop`, `autostart off`, `forget-router-login`, `forget-push-key`. On the main PC: stop the monitor, set `router.push.enabled` false, remove the firewall rule (`firewall-rule push --remove`), run `forget-push-key`, start it again.

## Known limits

- The router lets one person be signed in to its admin page at a time. While the second PC is reading, sign in to the router yourself only after stopping the monitor on the second PC.
- The second PC's clock has to be within 5 minutes of the main PC's.
