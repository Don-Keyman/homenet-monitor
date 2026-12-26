# Home network monitor

One page that shows what the house network is doing, in plain words, from three spots:

- **the PC** it runs on, plugged straight into the gateway
- **the gateway**, which sees the cable to the PC, the cable to the Wi-Fi router, and its own Wi-Fi
- **the Wi-Fi router**, which knows the devices behind it

It was written for a house with an AT&T fiber gateway (BGW620) and an ASUS router (GT-BE98 Pro) behind it. Those are the two makes its readers understand; the names on the page are yours to set (`node bin\netmon.js setup`).

It runs on the PC as one small Node app with no packages to install. The page opens on the PC only, until you choose to let phones and tablets in the house open it.

Everything below that touches the PC, the router or the gateway is a step you choose.

![The Now screen in the Plain look, on a made-up house: a headline in plain words, the things to look at, the devices and the internet line](docs/pictures/plain.png)

That is the Plain look, which a new install opens in. The same screen in the "Lit house" look, which draws the house with a window for each device:

![The Now screen in the Lit house look: the same headline, with the house drawn and a window for each device](docs/pictures/now.png)

The same page on a phone, in both looks:

<img src="docs/pictures/phone-plain.png" width="300" alt="The Now screen on a phone in the Plain look, with the things to look at first"> <img src="docs/pictures/phone.png" width="300" alt="The Now screen on a phone in the Lit house look">

Every picture is the sample page, with made-up devices. The look is yours to pick, on the page's Look screen.

## Quick start

You need a Windows PC that is cabled to your network and [Node.js](https://nodejs.org) 22.13 or newer. Nothing else is installed, and nothing is sent outside your house.

1. **Look first, with a made-up house.** Download this repo (the green Code button, then "Download ZIP") and unzip it into a folder that will stay where it is, such as one in Documents, not Downloads: the monitor runs from that folder, and its start-up shortcut points at it. Open a terminal in the folder and run `node bin/netmon.js demo`. The page opens on http://127.0.0.1:8787 and reads nothing real. This part also works on a Mac or Linux.
2. **See what will work in your house.** `node bin\netmon.js supported` says which kind of box your PC reaches the internet through and what the monitor can read there. It uses only what Windows already knows: nothing is sent to any box and nothing is changed.
3. **Run it for your house.** Double-click `Home network monitor.cmd`. The first time it asks a few questions (what your boxes are, what you call them, who may open the page); after that it starts the monitor and opens the page.
4. **Add the rest when you want it.** "Going live, one step at a time" below has each further step, and every one is optional.

`node bin\netmon.js help` lists the few commands a new install needs, and `node bin\netmon.js help --all` lists every one. Stuck, or would you rather be walked through it? "Using an AI to help?" below has a block to paste into an AI assistant. Where the monitor names a command to type, it writes the whole of it, the way it is typed in this folder.

What it can read depends on the boxes you have:

| Your house | What you get |
|---|---|
| Any network at all | This PC's own traffic, its programs, its cable, history and alerts |
| An AT&T fiber gateway (BGW series) | The above, plus the gateway's ports, its Wi-Fi devices and the internet line, with no sign-in |
| An ASUS router | The above, plus every device on the router, once you type the router's login on the PC |
| Other makes | This PC's own numbers only, for now |

The monitor asks a gateway or router at most once a minute, one request at a time, and slows down when a box answers slowly. That limit is built in.

## Using an AI to help?

If you would rather be walked through setup by Claude or another AI assistant, paste the block below into it first, then tell it what you see on your screen. It tells the assistant what this app is, the order of the steps, and the few things it must not have you do.

```text
I am setting up "Home network monitor" on my Windows PC. Please walk me through it one step at a time, in plain words, and wait for me to say what I see before you give the next step.

What it is: one small Node.js app (Node 22.13 or newer, no packages to install) that runs on my PC and shows a web page about what my home network is doing. The page opens on this PC only, unless I choose to let phones in the house open it. Its README is the guide: ask me to paste a part of it if you need it.

How it is run: I unzip it into a folder that stays where it is (not Downloads), open a terminal in that folder, and type commands as: node bin\netmon.js <command>
  node bin\netmon.js help              the few commands a new install needs
  node bin\netmon.js demo              a sample page with a made-up house; reads nothing real
  node bin\netmon.js supported         what it can read in my house; sends nothing
  node bin\netmon.js setup             the first-time questions; Enter takes the safe answer
  node bin\netmon.js setup --status    where every step stands; changes nothing
  node bin\netmon.js start --background    start it hidden
  node bin\netmon.js stop              stop it
  node bin\netmon.js check             where its settings are and what this PC can reach; changes nothing
Double-clicking "Home network monitor.cmd" runs setup the first time, then starts it and opens the page: http://localhost:8787

The order to go in: demo, supported, setup, start, look at the page. Everything after that is optional. Reading my own PC needs nothing more. An AT&T fiber gateway (BGW series) is read with no sign-in. An ASUS router's device list needs "node bin\netmon.js setup router", which walks a few steps and asks before each one. Other makes of box are not read yet.

Rules for you while you help me:
1. Never ask me to paste a password, a key or my home's outside IP address into this chat. The app asks for secrets itself, at a hidden prompt on my PC.
2. The router sign-in uses my router's admin name and password, exactly as I type them on the router's own sign-in page. The name is not always "admin". If the app says the router did not accept the sign-in, STOP. Do not have me try again, and do not guess: a router locks its sign-in page after wrong tries. Have me sign in to the router's own page in a browser to check the name and password, and only then save them again with: node bin\netmon.js router-login
3. One monitor at a time. Never have me start a second one for my real network. For trying things, use the sample: node bin\netmon.js demo --port 8790
4. Nothing may ask my gateway or router more often than the app does, which is once a minute. No ping loops, no refresh scripts, no running a router or gateway command again and again. Some gateways slow the whole house down when they are asked too often.
5. Do not have me change a setting on my router, my gateway or Windows Firewall unless the README's own step says to and I agree. Do not have me open the page to the internet.
6. The certificate step (node bin\netmon.js router-pin --trust) asks for a 64-character fingerprint. My web browser shows it; the router's own pages do not. The command prints the address to open and the clicks. In short: open that https address in Chrome or Edge, click "Not secure" in the address bar, open the certificate, and copy the line named "Certificate" under "SHA-256 Fingerprints", not "Public Key". To paste into the terminal, right-click.
7. "setup router" stops the monitor while it runs and may wait up to five minutes before it starts it again. That wait is on purpose: have me keep the window open.
8. If a command prints something you do not recognise, ask me to paste what it printed, with anything that looks like a password, key or outside address left out.
9. To undo: node bin\netmon.js stop, then node bin\netmon.js autostart off.

Start by asking me which step I am on and what my screen says.
```

## Day to day

Once it is set up (see "Going live, one step at a time" below), this is all there is to it.

- **Open the page:** `http://localhost:8787` in a browser on the PC.
- **It starts by itself** when you sign in to Windows, hidden, if the start-up switch is on (`node bin\netmon.js autostart on`). To start it by hand: `node bin\netmon.js start --background` starts it hidden, and `node bin\netmon.js start` runs it in the window you typed it in.
- **It comes back by itself** if a hidden one stops in a way you did not ask for: after 5 minutes, then after 5, 10, 15 and 15 more. After five tries it gives up and says so in `netmon.err.log`.
- **To stop it:** `node bin\netmon.js stop`. It saves its history first, and it stays stopped until you start it again or next sign in to Windows.
- **Is it running?** If the page opens, it is. `node bin\netmon.js check` says where its settings and history are kept.
- **Switch a part off:** `node bin\netmon.js parts` lists every part of the app and whether it is on: reading this computer, the gateway, each router way, the name look-ups, the Ask tab, translating saved logs, the ping log, the stream report card, the connector for Claude apps, and the Claude extras. `node bin\netmon.js parts off <name>` switches one off in one step, and the page leaves it out. `parts on <name>` switches it back on; for a part that needs more than a setting (a router login, a key) it says what to do and changes nothing. A change takes effect when the monitor is next started. A new install also has the same switches on the page: first-time setup puts a "Parts of the monitor" list on the settings screen, and asks it once on the Now screen. It takes changes only on the computer the monitor runs on. Off is one tap; a part that reads the network stops at the next start, and goes back on with `parts on` or setup, not from the page. An install that was set up before this has no switches on its page unless you run `node bin\netmon.js parts on page-switches`.
- **Settings kept somewhere other than the usual folder?** Add `--home <folder>` to any command.

What the page shows without anyone signing in to the router:

- **This computer:** how much it is pulling in and sending out, and which programs are talking.
- **The gateway:** each of its cable ports and its own Wi-Fi, read once a minute.
- **The internet:** what is coming in from outside the house, from the gateway's own count when that is switched on (see "What it does on the PC"). Traffic between two devices in the house is shown as inside the house, not as internet traffic.
- **On the router:** everything on the cable to the router as one total. If the router's live log is set up (step 7), the devices it has been heard to mention, each marked "live log, not checked"; what is only heard never raises an alarm. If the router has ever been read (step 5), the devices it listed then, with the time of that read.
- **What it does not know, it says.** A figure that is not measured is a dash with a few words, never a zero.

## The page

Six screens: Now, Devices, Network, Activity, Ask and Look. Network has one page for each box the traffic passes through, Gateway, Router and the PC, all laid out the same way: where the numbers come from, four figures, lists on one side, a chart and more lists on the other. The three names at the top of the section switch between them, and it reopens on the page you used last. Their addresses are `#network/gateway`, `#network/router` and `#network/pc`. An old `#pc` link lands on the PC page.

The page has four looks, picked under Look > Style. A new install opens in "Plain", the quiet one. "Lit house" draws the Now screen as the house, with a window for each device and wires for traffic coming in and going out, in day and night colours, and "Acid house" is the lit house turned up loud. "Dusk" has the plain layout in calm evening colours. All four have the same screens and numbers. Theme, text size, spacing and movement on the Look screen apply to all of them, and turning movement off stops the animation. Each browser remembers its own pick. The look a browser starts in is `look` in `config.json` (`plain`, `house`, `dusk` or `acid`); an install whose settings file is from before this setting keeps "Lit house".

## Try it on sample data

    node bin/netmon.js demo

Opens on http://127.0.0.1:8787 with a made-up house. The sample only shows what the real readers can measure.
`node scripts/build-preview.js` writes the same thing as one file, `dist/preview.html`.

## Exactly what it can track

This list is printed from the app (`node bin/netmon.js coverage`), and the page shows the same one under "Exactly what it can see".

### The PC

- **How fast the PC is pulling data in and sending it out.** Read from the PC's wired adapter every 5 seconds. _Works once it runs on the PC._
- **The PC's cable speed, errors and dropped packets.** Flags a cable that connects slower than it should. _Works once it runs on the PC._
- **Which programs on the PC have connections open, and to where.** Program name, how many connections, the site or address, and the kind of traffic. Site names come from what Windows has looked up recently. Otherwise you see who runs the address or who holds its address block, such as Cloudflare or Amazon, and failing that the address itself. _Works once it runs on the PC._
- **Which programs on the PC accept incoming connections.** Lists every listening port that is not local-only. _Works once it runs on the PC._
- **How much data each program on the PC moves.** Windows only gives this to an administrator-level tracer. It is the next stage, not in this version. _Not in this version._

### Gateway

- **Everything going up and down the cable to the Wi-Fi router, as one total.** Read from the gateway's status page once a minute. This is everything on the router combined. _Works once it runs on the PC._
- **Each device on the gateway's own Wi-Fi: speed in and out, band, signal.** The gateway counts these per device. The name is the one each device gave the gateway when it joined. A device that gave none shows as having no name until you name it. _Works once it runs on the PC._
- **Link speed and errors on each gateway port.** Shows if the cable to the router or to the PC dropped to a slower speed. _Works once it runs on the PC._
- **A whole-house in and out figure.** The PC's adapter plus the router cable plus gateway Wi-Fi, shown as "Through the gateway". Traffic between the PC and devices on the router is counted in it twice, once going out and once coming in, so it can read high. With the broadband page switched on (see below) the page shows the real internet figure instead, and the traffic that stays inside the house on its own line. _Works once it runs on the PC._
- **Which device on the router is behind the traffic on the router cable.** The gateway only sees the router. That detail has to come from the Wi-Fi router. _Cannot be seen._

### Wi-Fi router

- **What happened, in plain words, from a saved router log.** Wi-Fi joins and leaves, failed sign-ins to the router, internet link drops, restarts, ports opened by devices. Works today with no change to the router. _Works today from a saved log._
- **Who is connected to the router: name, band, signal, link speed, guest network, online or not.** Read from the router's own device list over its secure admin page, once a minute at most and slower after a failed or slow read. Also router load, memory, firmware, uptime, and a traffic total for each radio and for the cabled ports as one figure. No router setting changes. It works when this computer has an address on a network the router's admin page is already on, which is the router's own inside network. It never uses the router's outside side. _Needs your router login, typed on the PC, and the PC on the router's inside network._
- **Speed in and out for each Wi-Fi device on the router.** The router keeps byte counts per Wi-Fi device. The router sends them to the PC (step 6), which works even if the PC cannot reach the router. The monitor's own SSH reader stays off. _Needs SSH switched on at the router, inside only, for the minutes the script is started._
- **What each device on the router is talking to.** Addresses and the kind of traffic, from the router's connection table. Where an address has a public name on record, the company is shown, such as Netflix or Google. That is who runs the address, not the exact site. _Needs SSH switched on at the router, inside only._
- **Router events the moment they happen.** The router sends each log line to the PC as it is written. _Needs a log setting on the router._
- **Speed for devices cabled into the Wi-Fi router.** The router does not count these per device unless its Traffic Analyzer is on, which has its own terms to accept. A switch that copies the router cable to the PC is the other way. _Not in this version._
- **Site names for devices on the router.** Needs the router to log its name look-ups. Possible, heavier on the router, not in this version. _Not in this version._

### Everywhere

- **History, daily totals per device, and alerts.** 30 minutes live on screen, 30 days kept on the PC. Alerts for a new device, failed router sign-ins, a lost internet link, a slow cable, a long heavy upload, and a reader going quiet. _Works once it runs on the PC._
- **What is inside the traffic.** Nearly all of it is encrypted. This shows who, where and how much, never the content. _Cannot be seen._

### AI helper

- **Plain-words summary and answers to typed questions.** Built in, no account, works from the live numbers. _Works once it runs on the PC._
- **Claude answering in the Ask tab, looking things up as it goes.** Needs an Anthropic key on the PC and one small install. Each question costs a little. _Needs an Anthropic key._
- **Asking about the network from your Claude apps on the PC.** A read-only connector ships with the app. _Needs adding to a Claude app._

## Going live, one step at a time

Each step is separate. Nothing later is needed for the earlier ones to work.

1. **Run it on the PC.** Copy this folder to the PC and double-click `Home network monitor.cmd`: the first time it runs setup, and after that it starts the monitor if it is not running and opens the page. It uses the default data folder and port, and never starts a monitor when the page already answers. Typing `node bin\netmon.js setup` does the same setup. It first says what the first box on this computer's way out looks like (an ASUS router, an AT&T gateway or a make it does not know) and what will work with it. That comes from what Windows already holds, the address the computer routes through and that box's hardware address, so nothing is sent to the box. Then it asks how the internet reaches this computer: through two boxes (one from the internet company and your own router behind it) or through one box, and if one, whether that is an AT&T fiber gateway, an ASUS router or something else. When the answer is one box that is not an AT&T gateway, setup switches the gateway reader off (`gateway.enabled`), because that house has nothing for it to read; it switches it back on if the answer later changes. In a house with two boxes where the first box this computer reaches does not look like an AT&T gateway, the monitor cannot find the gateway by itself, so setup asks whether the internet company's box is an AT&T fiber gateway: yes asks for its address (Enter takes `192.168.1.254`), no switches the gateway reader off. To be asked again later: `node bin\netmon.js parts on gateway`, then setup. Then it asks what you call this computer and the boxes you have (Enter keeps the names shown), then three things, each with a safe default: who can open the page (this computer only), whether it starts when you sign in (no), and whether to start it now. It ends with a short list: what is done, what is half done and the one thing to do next, and how many more things are off. `node bin\netmon.js setup --status` shows the whole list, with every step below: it reads only what is saved on this computer and changes nothing. `node bin\netmon.js start` runs it in the window you typed it in instead. It reads the PC's adapter and the gateway's status page and changes no setting on the gateway or the router.
   Run `node bin\netmon.js check` first if you like: it only looks at what the PC can reach.
2. **Let phones and tablets open the page.** Off until you choose it in setup, and only with a passcode. Run `node bin\netmon.js passcode` and type one yourself (at least 6 characters, typing stays hidden). Only a scrambled form is saved. Without a passcode the page answers on the PC alone, whatever else is set. Other devices then see a sign-in box, and "Sign out" is on the Look screen. Five wrong tries from one device within ten minutes make it wait. Windows Firewall also has to allow incoming connections to the page's port. If Windows asks whether to allow access, choose Cancel, and add the one narrow rule that `node bin\netmon.js firewall-rule page` prints instead: you run it yourself, in an administrator window. It names one port, this computer's one address, and this computer's own network. `node bin\netmon.js firewall-rule page --remove` prints the undo.
   - **Phones on the router's Wi-Fi, in a pass-through house.** There the router holds the outside address, so a phone on its Wi-Fi reaches the PC from that address and the page turns it away as a caller from outside. To let it in, set `throughRouter` to true in `config.json` (with the monitor stopped) and print the firewall rule again: it then names the router's address as well. The address is the one saved with `netmon router-sender`; it is never dialled and never shown on the page. Such a device signs in with the passcode like any other and can never do what only the PC may (stop the monitor, change start-up). Nothing else on the internet can use this: what comes in from outside goes to the router, not to the PC. All the devices on the router's Wi-Fi share that one address, so five wrong passcodes from any of them make all of them wait ten minutes. `netmon check` says whether it is on.
   The page is plain HTTP, so the passcode and the sign-in cookie cross the house network unencrypted. Someone already on your Wi-Fi who is watching traffic could pick them up. Do not reuse a passcode from anywhere else.
3. **Start it when you sign in to the PC.** A switch, off until you turn it on: in setup, with `node bin\netmon.js autostart on` or `off`, or on the PC page of the Network screen when you open it on the PC itself. On means one shortcut, "Home network monitor", in your Windows Startup folder, which starts the monitor hidden. Off deletes that shortcut. The shortcut starts the monitor with the same data folder that was in force when the switch was turned on (`NETMON_HOME` or `--home <folder>`; nothing extra is added for the default folder), so turn it off and on again after moving the folder. Keep the data folder inside your own user folder, which other accounts on the PC cannot change. A folder with a percent sign in its name cannot go in the shortcut (Windows would change it when the shortcut runs), so autostart refuses it; `--home` is given only once. No service, no scheduled task, no registry change, no administrator rights. `node bin\netmon.js stop` stops a hidden monitor and saves its history first, and stops it for good.
   - **A hidden monitor comes back by itself.** `start --background` (which the shortcut runs) starts a small hidden keeper, and the keeper starts the monitor. If the monitor stops in any way you did not ask for (it crashed, or was ended from Task Manager), the keeper starts it again after 5 minutes, then after 5, 10, 15 and 15 minutes, at most 5 times in a row. The waits are not shorter because the gateway reader slows down after slow or failed answers and a restart must not ask sooner than it would have. After the fifth the keeper gives up and writes one line to `netmon.err.log`. A monitor that stays up for an hour starts the count over. Every restart and the giving up leave one line with the date and time in `netmon.err.log`. Before each restart the keeper makes one connection to the page port on this computer, to see whether something already answers there; if so it starts nothing and counts that as a failed try. It reads no router, gateway or secret and serves no page.
   - **One file is kept: `keeper.json` in the data folder.** It is the keeper's licence: a random token and the time it was made, which is for you to read and decides nothing. The keeper runs while the file is there and holds its token. **`netmon stop` stops it for good**: it removes the file first, then asks the page to stop, so a keeper that is only waiting ends too (within 5 seconds), and so does one whose monitor is running, when the monitor ends. If the page does not answer, `netmon stop` says so, and a monitor that is still running stops by itself within a minute; if the file cannot be removed it says that and exits with code 1. A stop asked for in a monitor a keeper started (its page's stop button, or a stop signal) removes the file whatever token it holds, so stop means stop for good. Ctrl+C in the window of a monitor started with plain `start` stops that monitor and touches no file. `start --background` writes the file itself, with the keeper's token, before it starts the keeper, so a `netmon stop` typed at once is not lost; if it cannot write the file it says so and starts nothing. A monitor started by the keeper looks at the file once its page port is bound and before it starts any reader, and then once a minute; if the file is gone or holds another token it stops itself in the orderly way with exit code 0 and leaves the file as it is (another keeper that holds it goes on). A monitor a keeper started also keeps running if its output file cannot be written. The new keeper's token is written over a file left behind by a shutdown, a sign-out or Task Manager, which blocks nothing, and an older keeper still waiting ends at its next look. While the file is there, a plain `start`, `router-check --sign-in` and `router-capture` refuse and say to run `netmon stop` first, which removes it (if the file cannot be removed, `netmon stop` says so, names the folder and exits with code 1). No process number, clock or uptime is used to decide any of this. Two hidden starts typed within about the same second can briefly leave two keepers, but within about a minute only the one that holds the file and its monitor are left. The router's sign-in record is kept on disk, so a restart does not give the monitor new sign-in tries, and so is the end time of a release from `router-release` (`router-release.txt`, a time and nothing else), so a restarted monitor stays off the router until it is over, and its router line on the page says it is paused.
4. **Translate a saved router log.** Save the log from the router's page and run `node bin\netmon.js import-log <file>`, or use "Translate a saved router log" on the Activity screen. No router change.
5. **Read the router's device list.** _Needs your yes._ `node bin\netmon.js setup router` walks the steps below in order. If the monitor is running it offers to stop it first. One that was kept running hidden (`start --background`) is started again when the walk ends: not sooner than five minutes after the stop, and only after asking, with the admin name it will use, if it would now sign in to the router. One that was started in a window is yours to start again. It offers the router's address when Windows already knows it, asks before each step, stops at the first that is not done, and never signs in to the router. The steps by hand: It changes nothing on the router. It changes settings and saves a login and a certificate fingerprint on the PC. To undo: stop the monitor, set `router.web.enabled` back to false, run `node bin\netmon.js forget-router-login` and `node bin\netmon.js router-pin --reset`.
   - First stop the monitor (`node bin\netmon.js stop`) and set two settings in `config.json`, which is in the data folder (`%LOCALAPPDATA%\homenet-monitor` on Windows; `node bin\netmon.js check` prints the folder): `router.host` to the router's inside address (the one you open the router's own page by from a device on the router), and `router.web.enabled` to true. An empty `router.host` means "not set yet", not a pass-through house. A settings change takes effect when the monitor is next started. If `config.json` is already there, edit it and do not replace it: setup and the trust step write into it. `docs/router-live-test.md` shows how to write it, including the Notepad file type and encoding.
   - **Telling the Wi-Fi bands apart (optional).** The router lists each Wi-Fi device by a number, and nothing it tells the monitor says which band a number is, so devices show as just "Wi-Fi" and the monitor never guesses. `node bin\netmon.js router-check --sign-in` says how many devices reported each number, such as "Wi-Fi number 1: 6 devices, number 2: 3 devices". The Router page also lists each number's devices by name, and a device's own sheet shows its number. Pick one device whose band you know (its own Wi-Fi settings show it), find its number there, and set `router.web.wlBands` in `config.json` to what each number means, for example `"wlBands": { "1": "2.4 GHz", "2": "5 GHz" }` inside `router.web`. Keys are whole numbers from 1 to 9; values are `2.4 GHz`, `5 GHz` or `6 GHz`. Anything else is ignored, and `node bin\netmon.js check` says so. Restart the monitor after.
   - Run `node bin\netmon.js router-login`, with the monitor stopped. It asks for the router's admin name, the one you sign in to the router's own page with (Enter keeps the one shown, `admin` unless you changed it), and then for the admin password at a hidden prompt. A new name is refused while the monitor is running, because a running monitor keeps the name it started with. To paste a long password, right-click in the window: in some windows Ctrl+V does not paste there. It says how many characters came in, never which, and saves nothing if a paste went wrong. The password is stored encrypted for your Windows account and never shown.
   - Run `node bin\netmon.js router-pin --trust`. This is the trust step for the router's certificate. It asks first: you type or paste the certificate's whole SHA-256 fingerprint, all 64 characters (colons and spaces do not matter, and neither do capitals or small letters). **The fingerprint is shown by your web browser, not by any page of the router**, and the command prints these same steps with your router's address filled in. On a computer on the router's own network (the PC itself will do), open Chrome or Edge and go to `https://` + the router's address + `:8443`. The browser may warn that the connection is not private, which is expected for a router; there is no need to go past the warning or to sign in. Click "Not secure" at the left end of the address bar. In Chrome click "Certificate is not valid"; in Edge click "Your connection to this site isn't secure", then the small certificate picture. In the window that opens, under "SHA-256 Fingerprints", copy the line named "Certificate", not the one named "Public Key". A phone's browser usually cannot show it.

     <img src="docs/pictures/certificate.png" width="640" alt="A drawn guide: click Not secure in the address bar, then Certificate is not valid, then copy the Certificate line under SHA-256 Fingerprints, not the Public Key line">

     The fingerprint the router offered is shown only after yours matched; on a mismatch none of it is shown, so it cannot be copied from the screen. Only an exact match is saved, and until one is saved nothing is sent to the router. A trust already saved keeps working; you may do this step again to have it compared on the whole fingerprint. If the router is reset or updated and the fingerprint changes, the reader stops until you run `node bin\netmon.js router-pin --reset` and then the trust step again.
   - The read goes over HTTPS on port 8443 only, from this computer's own address on the router's network. If there is none, nothing is opened.
   - `node bin\netmon.js router-check` looks at each step and stops where it should; it needs both settings above. Before the trust step it stops at level 2 with "none trusted yet". Add `--sign-in` for one sign-in, two reads and a sign-out: it first says the admin name it will sign in as and asks whether that is the name you use on the router's own page, because a router refuses the wrong name and locks its sign-in page after wrong tries. `node bin\netmon.js router-capture` saves one read with every address, hardware address and name replaced by made-up ones, and saves nothing if its check finds anything private. Then `node bin\netmon.js start`.
   - **The sign-in guard.** After two refused sign-ins the monitor stops, until you save the login again with `node bin\netmon.js router-login`. A refusal it does not recognise stops it after the first.
   - **One sign-in, once a minute.** It signs in once, keeps that sign-in for the whole run, reads about once a minute and signs out when it stops. To sign in to the router yourself, press "Free the router sign-in for 15 minutes" on the Router page (on the PC only), or run `node bin\netmon.js router-release`. `node bin\netmon.js router-release 0` takes the sign-in up again.
6. **Per-device speeds on the router.** **Not offered yet:** the script runs in the foreground and ends when its window hangs up, and how to keep it running after the SSH window closes has not been settled on the real router. The rest is here so it is ready. _Needs your yes, for SSH on the router (inside only), one Windows Firewall rule and two settings on the PC._ SSH is a router setting that you change yourself. The router sends its numbers to the PC. This is **one at a time with step 5**: with `router.web.enabled` true and `router.host` set, the push listener is never opened, so step 6 needs `router.web.enabled` set to false first.
   - Run `node bin\netmon.js push-key`. It makes the key and shows it once. Do not send it through a chat, an issue or anything that keeps a copy.
   - Run `node bin\netmon.js push-script`. It prints the read-only script the router would run. The script does not hold the key: it asks for it at a hidden prompt when it starts on the router, and you type it there yourself.
   - Set `router.push.enabled` to true (and `router.web.enabled` to false), with the monitor stopped. It is your own switch. The feed has its own listener on its own port (`router.push.port`, 8788), not the page's port, on one address: this computer's address on the same network as the address the router sends from. That is the router's own network when the router's inside address is the sender, and the gateway's network in a house where the gateway passes its outside address through. In that house, if `gateway.host` is "auto" and `pc.adapter` is not set, the monitor does not guess and says to set `router.listenOn` to this computer's address on that network.
   - `node bin\netmon.js firewall-rule push` prints the one Windows Firewall command; you run it yourself. It runs nothing. `node bin\netmon.js firewall-rule list` does not show the rules either: it prints three commands for you to run.
   - Each send is encrypted and signed with keys worked out from the push key, and carries a time stamp, so the router's clock has to be within 5 minutes of the PC's. If the router has no tool to encrypt and sign with, it cannot send its numbers this way.
   - To undo: stop the script on the router (a router restart also stops it), switch SSH off, remove the firewall rule, stop the monitor, set `router.push.enabled` to false (and `router.web.enabled` back to true if you want step 5 again), and run `node bin\netmon.js forget-push-key`.
7. **Live router events.** _Needs your yes, for one router setting and one Windows Firewall rule._ Point the router's remote log setting at the PC, port 5514 (`router.syslog.port`), and set `router.syslog.enabled`. The router's page has a separate field for the port, which starts at 514: set both and press Apply. The live log runs beside the other router ways. The monitor listens on one address only, this computer's address on the same network as the address the router sends from, and takes lines only from that sender. It works that address out by itself when the router's inside address is the sender; in a pass-through house, with `gateway.host` left as "auto" and no `pc.adapter`, set `router.listenOn` to this computer's address on the network the router sends from (there, the gateway's), with the monitor stopped. That is a check on the sender's address, not proof: this feed has no password, so every event from it is shown as "unverified". `node bin\netmon.js firewall-rule syslog` prints the firewall command. To undo: clear the router's remote log setting first, then run `node bin\netmon.js firewall-rule syslog --remove`, set `router.syslog.enabled` to false, and clear `router.listenOn` (delete the line or set it to `null`) if you set it for this.
8. **Claude in the Ask tab.** Needs an Anthropic key on the PC and `npm install @anthropic-ai/sdk`. Each question costs a little. The built-in helper works without it.
   **An internet report card** is also off by default. If this computer keeps a ping log (a window running `ping -t` that writes one time-stamped line a second to a text file), put the file's path in `"pingLog": { "file": "..." }`. Each line has to start with the time, as in `20:25:11 Reply from 192.168.50.1: bytes=32 time=8ms TTL=57`; plain `ping -t` leaves the time out, so the window adds it. In PowerShell, with an address of your choice that answers pings: `ping -t ADDRESS | ForEach-Object { "$(Get-Date -Format HH:mm:ss) $_" } | Out-File pinglog.txt -Append`. Lines in other languages than English are read too, by their shape. If lines arrive and none can be read, or nothing is being added, the page says so. The monitor then reads what is added to that file once a minute and shows the last 30 days on the Now screen: how often the line answered, outages, lost pings, slow minutes, and one sentence to quote to the internet company. Set up this way it only reads the file: it sends no pings itself and never writes to the log.
   **The monitor can keep the ping log itself**, so no window has to stay open. Windows only, and off until you add an address that answers pings, with the file given as a full path: `"pingLog": { "file": "C:/Users/you/pinglog.txt", "ping": "ADDRESS" }`. A small hidden writer then pings that address once a second, as the window would, and adds each answer to the file with the time in front. The monitor starts the writer when it finds nothing being added to the file: about a minute after the monitor itself starts, and within a couple of minutes if the writer ever stops. So with the monitor set to start at sign-in, the log comes back after a restart by itself. There is never more than one writer for a data folder, and a log that something else is writing is left alone: the writer watches the file for ten seconds before it pings, and starts nothing if the file grew. It cannot see a ping that is still running but no longer writing, so when you move from a window to this, close the window by its X or with Ctrl+C, which ends its ping too (`tasklist /FI "IMAGENAME eq PING.EXE"` lists the pings that are running). Give it the address the window pinged: one outside the house, not a router or gateway that struggles when it is asked often. The writer goes on while the monitor is stopped or started again, so the log has no gap for that, and its ping ends with it however it ends. `node bin\netmon.js ping-log status` says whether a writer is running and `ping-log stop` ends it. The writer reads the settings, and the program, only when it starts: after changing `ping`, or after an update, run `ping-log stop` and a running monitor starts a fresh one within a couple of minutes. After changing `file`, start the monitor again as well: it takes the file's place from the settings only when it starts. To stop it for good empty `ping`, start the monitor again, then run `ping-log stop`.
   **A stream report card** is also off by default. If this computer streams games to another screen with Sunshine, or a program built from it, put where that program keeps its log in `"streamReport": { "log": "..." }`: the log file itself, or the folder it keeps its logs in. In most installs that is `C:/Program Files/Sunshine/config/sunshine.log`; some builds keep a `logs` folder beside it instead. Write the path with forward slashes, or double each backslash. The monitor then reads what is added to the log once a minute and puts one line for each streaming session on the Activity screen: when it was, how long it ran, how many hiccups it had, and what the ping log saw at the same moment. When the ping log saw nothing, the line says the cause is not known. Where the host's log names the device watching, by the name it was paired under, each session carries that name, and the monitor looks for the one listed device whose own name fits it ("TV" and "Den TV"). When none or several fit, press "Pick the device you watch on" on the card and say once which device that name is; for a session with no name in the log, mark the device, or devices, the stream is watched on. Each hiccup then also says what the monitor last read of that device, which is its Wi-Fi signal and link speed, that it was on a cable, or that it had just left Wi-Fi. For that, while a session is on, the monitor keeps what its once-a-minute reading of the router or the gateway already says of each device; it asks for nothing more, and a stumble shorter than a minute leaves no mark in a reading that slow. Each hiccup also says how busy this computer's processor was around it, what was usual in that session, and how much of it was the monitor itself. That is read every 10 seconds on this computer and kept only while a session is on; the graphics card is not read. A streaming host only notes the picture being asked for again when its own log level is Debug; at the usual level the card still lists each session and how it ended, as far as the log says: a session cut short by the streaming host itself stopping is listed up to the last line the host wrote, or not at all when that line came in its first minute. It only reads the log: it changes nothing in the streaming host, keeps none of the log's words but that paired name, which it shows on the card and sends nowhere, and asks nothing of the gateway or the router. `node bin\netmon.js parts off stream-report` switches it off, and `parts on stream-report` back on.
   **Claude usage on the page** is separate and off by default: a card with this month's API spending, read from Anthropic about once an hour. It needs `"claude": { "usage": { "enabled": true, "limitUsd": <the monthly spend limit your Console shows> } }` (or `creditUsd` for a monthly credit that does not carry over) in the settings and an admin key typed at a hidden prompt (`netmon claude-usage-key`). The key is saved encrypted in the data folder, never in this repo. Anthropic gives admin keys to organizations only, so a personal Console account sets one up first.
9. **Ask from your Claude apps.** Add `node <folder>\bin\netmon.js mcp` as a local connector in the Claude app on the PC. Read-only.

## Things to know before the router steps

- **The PC sits on the gateway side of the router.** The router treats that side as the outside. So the PC cannot reach the router's sign-in page or SSH from there, and should not. `netmon check` tells you. Use the live log (step 7), put the PC on the router's own network (below), or stay with the saved log. The "router sends to the PC" way in step 6 is not offered yet.
- **Do not open the router's admin page or SSH to its outside (WAN) side,** for any address, not as a fallback and not for a test. If the gateway passes your public address through to the router, that would expose the router's sign-in to the internet.
- **On stock ASUS firmware, a script started over SSH stops when the router restarts.** It has to be started again, or the router needs firmware that can run a script at start-up.
- **Devices cabled into the Wi-Fi router are not measured one by one.** The router keeps no count for them. Their traffic is in the total for the cable to the router, and the page shows that as "Cabled into the router". The router's Traffic Analyzer would count them, but it has its own terms to accept. A switch that copies the router cable to the PC is the other way.
- **The router readers were written from research on this model and firmware, not from this router.** `docs/asus-gt-be98-pro.md` has what the GT-BE98 Pro can report, where each fact came from, the order to turn things on in, and what is still unconfirmed. No radio band is guessed: the readers ask the router which band each radio is on. Expect small fixes after the first real read.

## If your gateway passes its outside address to the router

The warning above stays. In that house the router's outside side is the internet, and the monitor will not use it: it only addresses the router by its inside address, and it dials nothing unless this computer has an address on the router's network. What works:

- **The saved log** (step 4).
- **The sign-in** (step 5), only while this computer is also on the router's own network (see the next section).
- **The live log and the router's sends** (steps 7 and 6; the sends are not offered yet). The router sends to the PC, and in this house its messages come from its outside address. `node bin\netmon.js router-sender` saves that address: you type it twice, it is never shown back, and it is only ever accepted from, never dialled. The one place it appears is the firewall command that `node bin\netmon.js firewall-rule` prints, on purpose, so that you can run it. `node bin\netmon.js router-sender --check` compares one you type with the saved one, and `--clear` removes it.

## If the PC is also on the router's own network

The sign-in or the push (one at a time: see step 6) and the live log can run inside that network. It has a cost:

- Every program on the PC that listens on all addresses then faces both networks.
- The SSH way stays off in this arrangement, as in every other.
- No separate sender address is set. If one was saved, clear it with `node bin\netmon.js router-sender --clear`.
- **Before the second connection is dropped,** clear the router's remote log field and stop the push script. The router goes on sending to the address the PC had. After the connection is dropped the listeners close by themselves, and the page says so.
- A fixed address for the PC on the router keeps the router's messages from going to another device later. Setting it is a router change, and yours to make. _Needs your yes._
- Joining it can move other traffic onto that link, such as game streaming. Join for a short check and leave again if that matters.

`docs/router-live-test.md` takes each of these as a stage, with what it changes, how to undo it and what counts as a pass.

## What it does on the PC

- Runs a read-only PowerShell probe every 5 seconds. It is started with `-ExecutionPolicy Bypass` for that one process only, so the system setting is not changed.
- Reads `http://<gateway>/cgi-bin/lanstatistics.ha` once a minute, one request at a time, and the gateway's device list on every fifth pass. After a read that fails or is slow it waits longer before the next, up to five minutes, and three good reads bring it back to once a minute. Set another pace with `"gateway": { "intervalSec": 60 }`. That page needs no sign-in.
- **Optional, off by default: the gateway's broadband page.** Set `"gateway": { "broadband": { "enabled": true } }` and the monitor also reads `http://<gateway>/cgi-bin/broadbandstatistics.ha` once in each pass, straight after the counters page. That is one more page read a minute on the gateway, one request at a time, no retries, and it waits longer after a failed or slow answer like the other pages. The page has a real count of what came in from the internet. With it, traffic from one device in the house to another through the gateway (a game stream to a device on the router, say) is no longer counted as internet use: the page shows the internet figure, and the inside-the-house figure beside it. The gateway's send count does not move on the gateway this was built against, so "going out" is worked out (the ports' upload minus what stayed inside) and the page says so. The page also lists the house's public addresses; only a few counts and the link state are taken from it, and no address is kept, shown or saved. If the page is missing, asks for a sign-in or has no usable count, the gateway line on the page says so once. For the first three passes in a row without a usable count the internet figure is left blank and waits for the next reading; from the fourth pass it is the sum of the ports, as with the setting off. Today's totals count the internet figure while it is measured. A slow or failed read of that page counts as strain on the gateway like a slow or failed counters read: the next wait grows and the device list waits a pass. A quick answer that the page is not there, asks for a sign-in or has no count costs nothing, but after three of those in a row for the same reason the page is not asked for again until the monitor restarts. A count that is more than the gateway handed to its ports, or faster than the line, is refused for that pass, and inside traffic smaller than the larger of 1 Mbps and a tenth of what the ports sent out is shown as "too small to tell apart" (the internet download is still the gateway's count, and going out may include a little in-house traffic). Inside traffic is only stated when it is over that margin in two passes in a row, and a broadband answer that is slower than 3 seconds, or comes more than 3 seconds after the counters page, is not matched with the ports that pass. A broadband page that is slow or fails three passes in a row is not asked for again until the monitor restarts, and the reader then behaves exactly as with the setting off.
- Keeps 30 days of history in `%LOCALAPPDATA%\homenet-monitor\history.db`. Settings are in `config.json` beside it. See `config.example.json`. The `layout` setting holds the answer to setup's first question (`boxes` 1 or 2, and for one box `box`: `att`, `asus` or `other`); it only decides what setup asks and lists, and no reader looks at it. The `house` setting holds what your house calls the computer the monitor runs on, its gateway and its router (`pc`, `gateway`, `router`): the page and its sentences use those names.
- Asks the name server this computer already uses, which in most homes is the gateway, who runs an outside address: one question at a time, at most one a minute unless you raise `perMinute`, each answer kept for a day. Turn it off with `"names": { "reverseLookup": false }`.
- Serves the page to the PC only by default, and never to addresses outside the house. Requests from other sites are refused. The start-up switch and stop are only taken from the PC itself.
- Shows what it costs on the PC page of the Network screen: memory, processor share and history on disk. On first measure that was about 265 MB of memory and under half a percent of the processor.
- When started hidden, it writes its messages to `netmon.out.log` and `netmon.err.log` in the same folder as the history.
- Reads the router's admin page once a minute at most, one request at a time, slower after a failed or slow read, with one sign-in kept for the run. The router sends (live log, push) arrive on their own listeners; the page itself is not used for them.
- Never reads what is inside the traffic.

## Checks

    node --test test/*.test.js

All checks are on made-up data, with no installs and nothing that needs Windows or a real network: the log translator and its size limits, the gateway page reader, the PC probe reader, the router readers (admin page, certificate check, SSH, pushed numbers, live log), the monitor, alerts, history, the helper, the Claude link with a stand-in and its caps, the connector, the web server (who may ask, the passcode sign-in), the router's own feed (sealed and signed sends), the start-up switch and the usage readout. The certificate check uses `openssl` to make a throwaway certificate and is skipped where there is none.

Checked on the PC itself: the Windows probe, the gateway reader and its broadband page, the router's live log, history, the page being served, background start and stop, the keeper bringing the monitor back after it was ended on purpose, and the start-up shortcut made in the real Startup folder and run by hand.

Not yet checked anywhere: the start-up shortcut after a real sign-in, the encrypted password store, how the router readers behave over days on the real router (`docs/router-live-test.md` says what has been tried), hidden passcode typing in a Windows window, the Claude link against the real service, and how the page looks on a real screen.

## Layout

    bin/netmon.js          commands
    src/monitor.js         turns readings into the picture the page shows
    src/sources/           one reader per spot, plus the sample house
    src/coverage.js        the list of what can and cannot be tracked
    src/analyst.js         built-in plain-words helper
    src/ask-claude.js      optional Claude helper
    src/mcp.js             connector for Claude apps
    src/server.js          the web server
    src/page.js            puts the page together from web/index.html and web/design/
    src/auth.js            the page's passcode and sign-in
    docs/                  what the Wi-Fi router can report, with sources; router-live-test.md is the staged live test
    web/index.html         the page's structure and its script
    web/design/            the page's look: stylesheets, listed in order by index.css
    test/                  checks and made-up fixtures

## Adding a box

`CONTRIBUTING.md` says how to add a reader for another gateway or router, and the rules a reader must keep.

## Security

`SECURITY.md` says what the monitor listens on, what it does and does not protect, and how to report a problem privately.

## License

MIT. See `LICENSE`.
