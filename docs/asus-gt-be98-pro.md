# ASUS GT-BE98 Pro: what it can log and report, and how the monitor uses it

Written Dec 11, 2026 for the 3.0.0.6.102 line of stock firmware. The readers were written and tested on made-up answers shaped like the ones described below. What has been tried on the real router so far, and what is still open, is in `docs/router-live-test.md`; the table near the end of this page has a row filled in only once a run on the real router has shown it.

Where this page says `netmon check`, type `node bin\netmon.js check` in the monitor's folder, and the same for every other command.

Each fact carries one of two marks:

- **Read**: I opened the page named and read it there.
- **Reported**: it came from a research pass over ASUS's pages, the Merlin site and the main community sources, and I have not re-read it at its source. Treat it as likely, not settled.

## What the router offers

| What | What it gives | What it needs | Source | Mark |
|---|---|---|---|---|
| System log, saved by hand | The General Log as a text file, `syslog.txt`, from System Log > General Log > Save | Nothing new | ASUS FAQ 1044954 | Read |
| Remote log server | Each log line sent to another computer as it is written. The setting takes an address and a port, 514 unless changed | One router setting | ASUS FAQ 1044954 | Read |
| Admin page from the outside (WAN) side | The same admin page, HTTPS only, port 8443 unless changed, with a certificate the router made itself. Set under Administration > System > Remote Access Config | Already a router setting; the monitor does not change it | ASUS FAQ 1000926 | Read |
| One admin session at a time | After a session that was not signed out, the router can make the next sign-in wait about 3 minutes | Nothing | ASUS FAQ 1000926 | Read |
| Device list over the admin page | For each device: name, nickname, address, hardware address, maker, Wi-Fi network, wired or Wi-Fi, guest network or not, online, signal, link speed each way, time connected, more than one band at once | The admin sign-in | asusrouter project, issue 1001 (stock 3.0.0.6.102_40717) | Read |
| Sign-in for programs | A sign-in request that returns a session cookie, then read-only "hooks" that answer in JSON | The admin sign-in | Community sources | Reported |
| Router load | Processor and memory in use, time since restart, internet link up or down, model and firmware | The admin sign-in | Community sources | Reported |
| Traffic totals | Running byte counts for each radio, for the cabled ports as one figure, and for the internet port | The admin sign-in | Community sources | Reported |
| Radio bands | Which band each radio is on, from the router's own settings store | The admin sign-in | Community sources | Reported |
| SSH | A command line on the router. The setting is off, LAN only, or LAN and WAN | One router setting | ASUS FAQ 1048201 | Read |
| Per-device Wi-Fi byte counts | Bytes each way for each Wi-Fi device, from the radio driver | SSH | Community sources | Reported |
| Connection table | Which outside addresses each device has connections to | SSH | Community sources | Reported |

Other points:

- The asusrouter project, the main open library for reading ASUS routers, lists the GT-BE98 Pro as "Expected to work", not "Confirmed". (Read, from the project's own page.)
- Asuswrt-Merlin supports the GT-BE98 Pro on its 3006.102 line. (Read, asuswrt-merlin.net.) The monitor does not need it and nothing here assumes it. Changing firmware is the owner's call.

## What it does not offer

- **No count for a device cabled into it**, unless Traffic Analyzer is on. Traffic Analyzer and the Apps analysis need the Trend Micro terms accepted on the router. (Reported.) That is the owner's choice. The monitor shows the cabled ports as one figure instead.
- **No SNMP on stock firmware.** (Reported.)
- **Successful sign-ins to the admin page are not logged, only failed ones.** (Reported.)
- **The firewall logs no packets unless "Logged packets type" is changed from None.** (Reported.) The monitor does not ask for that.
- **A script started over SSH is gone after a restart on stock firmware.** (Reported.)

## Security points to weigh

- An admin page that is reachable from the outside side collects sign-in attempts from strangers. The monitor translates those log lines and flags them. It cannot stop them.
- ASUS's advice from mid 2025 was to turn off remote access from the WAN side, and two 2025 advisories (CVE-2025-59366 and CVE-2025-15101) were reported against Wi-Fi router features. (All Reported. Check ASUS's own security advisory page for this model before relying on any of it.)
- Do not open the router's admin page, SSH or anything else to its outside (WAN) side, for any address, not as a fallback and not for a test. Nothing in this guide needs it.
- The monitor never turns anything on at the router. Every step below that needs a router setting waits for the owner.

## How the monitor uses it, least change first

Every step below that touches the router, the gateway or the PC is the owner's to say yes to, one at a time. `docs/router-live-test.md` has each step as a stage, with what it changes, how to undo it and what counts as a pass.

### 1. No router change, no sign-in: a saved log

Save `syslog.txt` from the router and give it to the Activity screen or to `netmon import-log <file>`. The translator turns it into plain events: Wi-Fi joins and leaves, failed sign-ins, internet link drops, restarts. Works today. A very large file is cut to its newest lines, and the page says how much was left out. `netmon import-log <file> --report` also says how many lines it did not understand, and saves those with every address, hardware address and name taken out.

### 2. The owner's sign-in, no router change: the admin page over HTTPS

This route works when the PC has an address on a network that the router's admin page is already on: the router's own inside network. It needs nothing opened to any side. The monitor only ever addresses the router by its inside address, and every connection is made from the PC's own address on that network. With no such address, or with two on the same network, nothing is opened and the Router page says why.

Set up, in this order, all of it the owner's own step, with the monitor stopped (`netmon stop`). A settings change takes effect when the monitor is next started. The settings file is `config.json` in the data folder (`%LOCALAPPDATA%\homenet-monitor` on Windows; `netmon check` prints the folder). If the file is already there, edit it and do not replace it. `docs/router-live-test.md` shows how to write it, including the Notepad file type and encoding.

1. In `config.json`, set `router.host` to the router's inside address (empty means "not set yet", not a pass-through house) and `router.web.enabled` to true. The trust step needs the host, and `netmon router-check` stops at its first level without both.
2. `netmon router-login`: the owner types the router's admin name, then the password, hidden. It is kept encrypted for that Windows user only.
3. `netmon router-pin --trust`: the trust step for the router's certificate. The router makes its own certificate, so it cannot be checked the usual way. The command asks first: the owner looks at the certificate in Chrome or Edge on a computer on the router's own network (another computer than the PC is the stronger check; the PC itself will do if it is the only one) and types or pastes the whole fingerprint, all 64 characters, that he sees there (colons and spaces and capitals do not matter). It shows the fingerprint the router offers only after the typed one matched; on a mismatch it shows none of it. Only an exact match is saved. Until one is saved, nothing at all is sent to the router. Every later connection checks the saved fingerprint before a single byte is sent, and stops if it changed. After a router reset or update, `netmon router-pin --reset` forgets it, and the trust step is done again.
There is no setting for a plain sign-in, and the plain port is never opened.

`netmon router-check` and `netmon router-check --sign-in` look at each step first (the second adds one sign-in, two reads and a sign-out). Before the certificate is trusted, the check stops at level 2 with "none trusted yet" and connects to nothing there. Then start the monitor.

How it behaves:

- **Once a minute at most,** whatever the settings say, one pass at a time. After a pass that fails or runs long it waits twice as long, up to five minutes, and three good passes bring it back. The SSH reader keeps the same pace.
- **The sign-in guard.** The router locks its sign-in page after wrong tries, so the monitor keeps a small record in its data folder. After two refused tries it stops and stays stopped, across restarts, until the owner saves the login again with `netmon router-login`. A refusal the monitor does not recognise stops it after the first try. A lock-out the router reports stops it at once, and a record it cannot read or save also means stop.
- **One sign-in, kept and reused** for the whole run, and signed out when the monitor stops. The router has one admin seat.
- **Freeing the seat.** To sign in to the router yourself, press "Free the router sign-in for 15 minutes" on the Router page of the page opened on the PC itself, or run `netmon router-release` on the PC. The monitor signs out and stays away for 15 minutes (`netmon router-release 30` for longer, up to 240; `netmon router-release 0` takes the sign-in up again, never sooner than a minute after its last sign-in). Only this computer can ask for it, with or without a passcode.
- Gives the Router page: devices with band, signal, link speed and guest network, processor and memory, firmware, time since restart, and a traffic total for each radio, the cabled ports and the internet port.
- Does not give speeds for each device. Those need step 4.
- `netmon router-capture` signs in once, reads once, signs out, and saves the answer with every address, hardware address and name replaced by a made-up one. The scrubber keeps only the fields the reader looks at and drops what it does not know, and a self-check runs before anything is written: if it finds anything private, nothing is saved. It stops if the monitor is running with the reader on.
- Because the router allows one admin session, the monitor's session may make the owner's own browser sign-in wait. Not confirmed. Stopping the monitor, or the release above, signs it out.

If the PC has no address on the router's network (see the next section), this step does not run. The reader waits, keeps its pause and its sign-in record as they are, and carries on when the address is back.

### If your gateway passes its outside address to the router

The warning stays: do not open the router's admin page, SSH or anything else to its outside (WAN) side, for any address, not as a fallback and not for a test.

In a house where the gateway passes its outside address to the router, the router's outside side is the internet. The admin page open to that side would face the whole internet, and the monitor will not use it: it refuses an address that is not a house address, and it dials nothing without an address of its own on the router's network. What works there:

- **The saved log** (step 1), with no router change.
- **The sign-in** (step 2), but only while the PC also has an address on the router's own inside network.
- **The live log and the push** (steps 3 and 4). The router sends to the PC, which is the direction that works. In that house the router's messages arrive from its outside address, so the owner types that address with `netmon router-sender`. The monitor accepts messages from it and never connects to it. It does not show it on the page or in its messages, and does not keep it in the page's data. The one place it appears is the Windows Firewall command that `netmon firewall-rule` prints, on purpose, so that the owner can run it; Windows keeps that rule. `netmon router-sender --check` compares one typed later, and `--clear` removes it.

The listen address is not always worked out by itself in that house. It is when `gateway.host` is set by hand to the gateway's inside address, or `pc.adapter` names the adapter the PC's cable uses. With `gateway.host` left as "auto" and no `pc.adapter`, the monitor stops and says to set `router.listenOn` to this computer's own address on the network the router sends from (here, the PC's address on the gateway's network).

### Which ways run together

The live log runs beside any of the others. The admin-page sign-in (step 2), the SSH reader and the push (step 4) are one at a time: the monitor starts the first that is switched on, in the order SSH, sign-in, push. With `router.web.enabled` true and `router.host` set, the push listener is never opened. To use push, switch the sign-in reader off first.

### 3. One router setting: live events

Point the router's remote log server at the PC, port 5514, and set `router.syslog.enabled`. The port is a field of its own on the router's page and starts at 514; left there, nothing arrives. The feed has no password, so the monitor opens it on one address only: The PC's own address on the same network as the address the router sends from. It is worked out from the PC's own list of connections when the sender is the router's inside address, or an inside address typed with `router-sender`; with an outside sender it is worked out only if `gateway.host` is set by hand or `pc.adapter` is named, and otherwise `router.listenOn` must be set to that address. It takes lines only from that sender, caps how many it will take a second and cuts over-long lines. Only lines it understands use up the a-second allowance, but it reads at most 200 lines a second, so a sender with the accepted address can still fill that and make the router's real lines drop for that second; the live log's note says how many lines were dropped. A sender address is not proof: anything on that network that can fake it could send lines. So every event from this feed is stamped with the time it arrived and shown as "unverified", and an unverified line never turns the page red. If the PC has no address on that network the listener is closed and the way says so; it opens again when an address is back, and on another address if the address changed. `netmon firewall-rule syslog` prints the one Windows Firewall command for it (UDP, that one address, that one sender). It runs nothing. `netmon firewall-rule list` does not show the rules either: it prints three commands for the owner to run. The router does send to the PC in a pass-through house, across the gateway (seen 2026-12-12, in the sandbox).

### 4. SSH on the router, LAN only: speeds for each device

**Not offered yet.** The script asks for the key at a prompt, runs in the foreground and ends when its window hangs up. How to leave it running after the SSH window closes, and after SSH is switched off, has not been settled on the real router, and nothing here invents a way. The rest is kept so that it is ready when that is known. A router restart stops the script.

The router sends its numbers to the PC. SSH is switched on at the router for the inside only, for the minutes this needs, and the monitor's own SSH reader stays off. The PC connecting to the router over SSH is not part of this guide.

1. `netmon push-key` makes the key on the PC and shows it once. It is kept with the saved secrets, never in the settings file.
2. `netmon push-script` prints the read-only script. It does not contain the key and prints the script's SHA-256 so the owner can compare it with the file on the router.
3. The owner pastes the script from a device on the router's own side. It asks for the key at a hidden prompt, and the owner types it there himself, from the PC's screen. The key is never sent through a chat, an issue or anything that keeps a copy.
4. The owner sets `router.push.enabled` to true and `router.web.enabled` to false, with the monitor stopped. It is his own switch; nothing turns it on. See "Which ways run together".

Each send is encrypted and signed with keys worked out from the push key and carries a time stamp. It goes to a listener of its own on its own port (`router.push.port`, 8788 unless changed), not the page's port, on the same one address as the live log. The PC refuses a send that is unsigned, late by more than 5 minutes, repeated, too big, or from another address. Only sends from another address are counted, and the count shows on the way's note only after half an hour with nothing accepted. The other checks are covered by the tests on made-up data (`test/ingest.test.js`). `netmon firewall-rule push` prints the one Windows Firewall command (TCP, that one address, that one sender). `netmon forget-push-key` removes the key, and the sends stop being accepted within a minute. The script has to be started again after each router restart.

This adds per-device speed for Wi-Fi devices and what each device is talking to.

### The PC on the router's own network as well as on its cable

If the owner keeps the PC joined to the router's own inside network, steps 2, 3 and 4 can run inside that network: the live log beside either the sign-in or the push, one at a time for those two. It has a cost and some rules:

- Every program on the PC that listens on all of its addresses then faces both networks. The monitor's page stays on this computer unless the owner has opened it to the house, but the monitor does not control other programs.
- The SSH way stays off in this arrangement, as in every other.
- No separate sender address is needed: the router's inside address is the sender. One typed earlier is cleared with `netmon router-sender --clear`, and a listen address typed earlier into `router.listenOn` must be cleared too, by the owner (delete the line or set it to `null`; an empty string keeps the feed shut), if it is on the wrong network.
- **Before the second connection is dropped,** clear the router's remote log field and stop the push script. The router goes on sending to the address the PC had, and a different device could be given that address later. After the connection is dropped the listeners close by themselves, and after ten minutes the page says the router may still be sending.
- A fixed address for the PC on the router keeps the router's messages from going to another device later. Setting it is a router change, and the owner's to make.

### Not planned

- Opening the router's admin page, SSH or anything else to the WAN side.
- Turning on the firewall's packet log.
- Traffic Analyzer, because of its terms. It is the only way the router itself counts cabled devices.
- A firmware change.

## Not confirmed until read on the real router

Each row is filled in after a stage of `docs/router-live-test.md`, in general words. A row's Found column is empty until then. A router read to fill one in waits for the owner's yes.

| What | Why it matters | Found |
|---|---|---|
| That the PC can reach the admin page at all, and that the HTTPS read and the certificate check behave as tested | Decides whether the sign-in route is open | 2026-12-11: yes, while the PC is joined to the router's own inside network. The owner did the trust step from a second computer; the check passed its connection and certificate levels; one sign-in check passed (one sign-in, two reads, a sign-out, no refused try); a ten-minute run kept one sign-in and read about once a minute |
| Whether the monitor's session blocks the owner's browser | The router has one admin seat | |
| How long the router keeps an idle admin session before it drops it | Decides whether one kept sign-in lasts | |
| How many wrong sign-ins the router allows before it locks the page, and for how long | The monitor's guard stops after two refused tries; the router's own limit is not confirmed | |
| Whether the router's admin-access list also limits the inside | A list that holds only some devices could lock the owner out of his own router. The monitor never changes it | |
| What the wired or Wi-Fi number in the device list means for each radio on this model | Until `router.web.wlBands` is set, a device from the web reader shows as "Wi-Fi" with no band guessed. Checked 2026-12-12 against what the reader already asks for: the router's answer gives each radio's band (`wlN_nband`) and name (`wlN_ifname`), and each device's number (`isWL`), but nothing that joins a device's number to a radio, so the monitor does not work it out. `netmon router-check --sign-in` says how many devices reported each number. The Router page also lists each number's devices by name, and adds a hint from the router's log: how many of a number's devices were seen joining each band (unverified, never applied by itself; with two 6 GHz radios it can only say 6 GHz). The owner finds one device whose band he knows and sets `router.web.wlBands` from its number, in `config.json` under `router.web`, for example `"wlBands": { "1": "2.4 GHz", "2": "5 GHz" }`. A device's own number also shows on its sheet until the band is set | 2026-12-13: on this router number 1 is 2.4 GHz and number 2 is 5 GHz, worked out from the PC's own adapter (joined to the 5 GHz network by name, listed under 2) and set in `router.web.wlBands`. The router also uses numbers 4 and 5; their bands are not known, because no device whose band was known has been on them |
| The units and the direction of the traffic totals | The page's rates depend on them | |
| That the band settings are readable by name on this model | Bands are asked of the router, not guessed | 2026-12-11: yes. The sign-in check read them, and they name four radios: one 2.4 GHz, one 5 GHz, two 6 GHz |
| The exact wording of this firmware's log lines | The translator was written from research | In part. 2026-12-12: live lines for a Wi-Fi leave, a join (with band and signal) and an address handed out were understood as written. Other kinds of line, and a saved log (stage 1), have not been checked on the real router |
| Whether stock firmware has the tool the push script uses to encrypt and sign (`openssl` with `enc -aes-256-ctr`, `dgst -mac HMAC` and `rand`) | If not, the router does not send its numbers; there is no unprotected way | |
| That the router's clock is within 5 minutes of the PC's | Needed for signed sends | |
| How to leave the push script running after the SSH window closes and after SSH is switched off. The script ends on a hang-up | Stage 4 is not offered until this is known | |
| The exact words the router's own page uses for its SSH setting. The documents say off, LAN only, and LAN and WAN; the page may say "No" where they say "off" | In stage 4 the owner reads that setting himself, after switching SSH on and again after switching it off. It is the only check that SSH is inside only, so he has to know which words mean what | |
| Whether the router will send its log and its posts to the PC's address, and from which address they arrive | Decides whether steps 3 and 4 work in this house | 2026-12-12: the log, yes. Its lines reach the PC across the gateway, with the PC off the router's Wi-Fi, and arrive from the router's outside address. The posts (step 4) have not been tried |

## Where it is in the code

    src/sources/router-http.js     the admin page reader, HTTPS and the certificate check
    src/sources/router-parsers.js  turns the router's answers into devices, load and totals
    src/sources/router-log.js      the log translator
    src/sources/syslog-udp.js    the live log listener
    src/sources/router-ssh.js      the SSH reader
    src/sources/router-bundle.js   what the router sends when it pushes
    src/push-script.js           the script the router would run
    src/push-crypto.js           checks and opens what the router sends
    src/ingest-server.js         the push listener, on its own port
    src/router-guard.js          the sign-in record: two refused tries, then stop
    src/router-trust.js          the certificate trust step
    src/router-check.js          netmon router-check
    src/router-capture.js        netmon router-capture
    src/scrub.js                 the scrubber for the capture
    src/router-sender.js         the address the router's messages come from
    src/firewall-rule.js         the firewall command, printed and never run
    docs/router-live-test.md     the staged live test
    test/router.test.js          checks for all of the above, on made-up answers
