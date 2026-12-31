# Live test of the router ways: one stage at a time

Written for the owner. Nothing here has been run for you. Every stage waits for your own yes, and a stage that does not pass stops the test there. Nothing is retried against the router more than the stage says.

The monitor never changes a setting on the router, the gateway or Windows Firewall. Where a router setting or a firewall rule is needed, it prints the words or the command, and you do it yourself. Nothing here ever asks you to open the router's admin page or SSH to its outside (WAN) side, not for a test and not for one address. If a stage seems to need that, the stage stops and the answer is another stage.

Never type a password, key or access code into a chat, an issue or a comment. You type each of them yourself, on the PC or at the router's own prompt, where the typing is hidden.


## Where the settings live

Some stages ask you to change a setting on the PC. They live in a file called `config.json` in the monitor's data folder:

- On Windows: `%LOCALAPPDATA%\homenet-monitor\config.json`.
- If the `NETMON_HOME` variable is set, in that folder instead.
- `node bin\netmon.js check` prints the folder it is using, on its first line.

**If `config.json` is already there, edit that file. Do not replace it.** Setup may already have written settings into it, and the trust step writes the router's certificate fingerprint into it. Add or change only the lines you need. Only if it is not there, create it. In Notepad, choose "All files" as the type when you save, so that the name does not become `config.json.txt`, and save it as plain "UTF-8". The file only needs the settings you want to change, written as JSON, for example for the two settings the first stages use:

    { "router": { "host": "<the router's inside address>", "web": { "enabled": true } } }

Every other setting keeps its default, with one exception: a settings file made by hand is taken for an install from before the page had its quiet first look, so the page opens in "Lit house"; add `"look": "plain"` to it for the quiet one. The page also flags a cable to this PC slower than 2.5 Gbps then; add `"pc": { "expectedLinkMbps": 0 }` if yours is. If the file is not valid JSON the monitor says "config.json could not be read:" and does not start. **To clear a setting, delete its line.** An empty string `""` is not the same: the monitor reads it as a value, and for `router.listenOn` the live log and push stay shut. `config.example.json` in the app folder shows the common settings, and `DEFAULTS` in `src/config.js` has every one. **A settings change takes effect when the monitor is next started**, so stop it first with `node bin\netmon.js stop`, and start it again with `node bin\netmon.js start` when a stage says to. Changing a setting is a change on the PC: it needs your yes, and the way back is to put the old value back.

`router.host` is the router's **inside** address: the address you use to open the router's own page from its own network. An empty `router.host` means "not set yet". It does not mean your house is a pass-through house, and nothing is read from it. Never put the house's outside address there; the monitor refuses it.

## First: six look-ups only you can do

They decide how wide the risks below are. Each is a look at a page, not a change. Write the answers in your own notes, not here.

1. **On the gateway's own pages: is anything passed or forwarded to the router?** Look for IP passthrough, port forwarding and a DMZ entry. A private outside address on the router does not prove that nothing is. If passthrough is on, this is a house where the gateway passes its outside address to the router: the router's outside side is the internet, and the monitor will not use it. Also look: is any port forwarded to the PC itself? If one is, stages 3 and 4 wait until it is gone. This is a look only. Changing anything on the gateway is a separate step: it needs your yes first, and a way back written down before it is done.
2. **What else is on the gateway's side?** Only the PC and the router, or also the gateway's own Wi-Fi and guests?
3. **Can the gateway give the PC and the router fixed addresses,** so that no other device can take theirs? (A look. Setting them is a gateway change, and yours.)
4. **Is there an always-on device on the router's own network** that could run a small collector instead?
5. **On the router's own pages: is the admin page switched on for the outside (WAN) side, and is SSH set to inside only or off?** In a passthrough house, "on for the outside" means the router's sign-in page faces the internet and anyone can try passwords on it. Nothing in this test needs it on. Whether it stays on is your setting and your decision. It is listed here only so that you see it once with your own eyes. While you are there, read whether the router has an admin-access list, and whether it limits the inside as well as the outside. (Not confirmed. Do not change that list: on this firmware a list could lock you out of your own router.)
6. **Is the PC meant to stay on the router's own network as well as on its cable?** While it is, the sign-in or the push, and the live log, can run inside that network. If the second connection is dropped, they stop by themselves and the saved log is what remains. Three things to know before you decide:
   - While the PC is on both networks, every program on it that listens on all of its addresses faces both networks.
   - The SSH way stays off in this arrangement, as in every other.
   - If stage 3 or 4 is running and the second connection is dropped, the router goes on sending to the address the PC had. So clear the router's remote log field and stop the push script **before** you drop the connection. A fixed address for the PC on the router keeps that address from being handed to another device later. Setting it is a router change, and yours to make.

   Also on the router's page: the admin page is reported to accept a plain sign-in as well as the secure one from the inside. The monitor only ever uses the secure one and never opens the plain port. Whether the plain one stays on is your setting. It is listed here only so that you see it once.

## Which ways can run together

From how the monitor starts its readers (`src/app.js`):

- **The saved log** needs nothing running.
- **The live log** (stage 3) runs beside any of the others.
- **The SSH reader, the admin-page sign-in and the push feed are one at a time.** The monitor starts the first of these that is switched on, in that order, and the later ones stay off. With `router.web.enabled` true and `router.host` set, the push feed is **never opened**, even if `router.push.enabled` is true; the push way's note says either "Switched on in the settings, but the listener for the router's numbers is not running." (when the sign-in reader cannot start, for example because no login is saved yet) or that same sentence followed by "The router is already being read another way." (when the reader is running). In both cases push stays shut. So stage 4 begins by switching the sign-in reader off, and its undo says what to turn back on. The SSH reader stays off in this guide.

## Stage 0 decides the path

Stage 0 looks and changes nothing on the router. It does need two settings first, with the monitor stopped, because `node bin\netmon.js router-check` stops at once at level 0 without them. What it prints tells you the path:

| What the report says at level 0 | What it means | Path |
|---|---|---|
| "The router's address is a house address" stopped, with words about a house where the gateway passes its outside address through | `router.host` is empty ("not set yet") or is not an inside address | Set it to the router's inside address and run it again. If you cannot, go to stage 1, then stage 3 (stage 4 is not offered yet). |
| "The router sign-in is switched on": no, "Switched off in the settings" | `router.host` is set but `router.web.enabled` is not true | Set it true for the check, and run it again. |
| "This computer has an address on the router's network": no, with the words "no address on the router's network" | the PC is not on the router's own network right now. This is the pass-through house, or the PC has left the router's Wi-Fi | Stage 2 is closed while that stays so. Go to stage 1, then stage 3 (stage 4 is not offered yet). Before stage 3 you save the address the router sends from with `node bin\netmon.js router-sender`. The check cannot tell you whether the admin page is open to the outside, because it will not connect there. Look-up 5 is how you find out. |
| The same line says "two connections on the router's network" | Two of the PC's connections are on that network, so the monitor will not choose | Disconnect one and run it again. |
| The same line says yes, and level 1 says the secure sign-in page answers | the PC is on the router's own network and can reach the page | Stage 2 is open. Stages 3 and 4 then run inside the router's network, and no separate sender address is set. If one was saved earlier, clear it with `node bin\netmon.js router-sender --clear`. If you typed `router.listenOn` earlier, clear that setting too, since it would be on the wrong network. |
| Level 1 says the sign-in page did not answer | The page is not reachable from the PC | Stage 2 stays closed. Stage 1, then stage 3 (stage 4 is not offered yet). |

Before the certificate is trusted, the check stops at level 2 at the latest, with "none trusted yet" (it can stop earlier, at level 0 or 1, for the reasons in the table). That is expected in stage 0. It is the sign that nothing was sent.

**Stages 3 and 4 both need the router to be able to reach the PC at all.** Nothing here can arrange that, and it is not confirmed for this house. Stage 3's own ten-minute wait is the test. If it fails, the stage is undone and waits. Neither stage starts while the gateway forwards any port to the PC.

## Stage 0. Install and look

- **Needs your yes:** to test on the PC again, and to the two setting changes below. A yes here is not a yes to any later stage.
- **Changes on the router:** none.
- **Changes on the PC:** the current build is put on the PC; `router.host` and `router.web.enabled` are set in `config.json` (see "Where the settings live"); `router-check-report.txt` is written in the data folder.
- **Commands, in order:**
  1. `node bin\netmon.js stop` (with no record left by a keeper it says the monitor is not running if it is not; with one it says the page did not answer and that the keeping has been called off; if `keeper.json` cannot be removed it says so, names the folder and exits with code 1).
  2. In `config.json`: set `router.host` to the router's inside address and `router.web.enabled` to true. If the router's inside address is not known yet, leave `router.host` empty and read the first row of the table above.
  3. `node bin\netmon.js router-check`. With no `--sign-in` it sends no request. Level 0 reads the settings and the PC's own connection list. Level 1 only opens and closes a connection to the router's secure web port and its SSH port. Level 2, before anything is trusted, does not connect: it prints "none trusted yet". After the trust step of stage 2, level 2 fetches the certificate and says only whether it matches the one you trusted; it shows no fingerprint. Level 3 is left out. The report holds no address, hardware address, name or fingerprint.
- **Pass:** you reach one row of the table above, and the report shows no error. Read it with the six look-ups beside it. Level 0 also says whether Windows keeps the PC's two connections apart.
- **Stop if:** no report appears, or the command asks you for a password (it never should), or the report says the record of sign-ins is stopped. Do nothing more and say so.
- **Undo (in this order):** delete `router-check-report.txt`; set `router.web.enabled` back to false in `config.json` unless you are going straight on to stage 2; then start the monitor again with `node bin\netmon.js start` if you want it running. Leave `router.host` set: it does nothing by itself, and stage 2's first step accepts it.
- **Found:**

## Stage 1. Saved log

- **Needs your yes:** you save the router's log from its own admin page yourself and give the file to the check.
- **Changes on the router:** none.
- **Changes on the PC:** `log-unmatched.txt` is written in the data folder, with every address, hardware address and name taken out first.
- **Commands:** `node bin\netmon.js import-log <file> --report`. (`node bin\netmon.js help --all` lists `--report` under Options.)
- **Pass:** events are read in plain words, and fewer than one line in five is "not understood".
- **Stop if:** the program says something private was still in the lines it did not understand (it then saves nothing).
- **Undo (in this order):** delete `log-unmatched.txt` and your saved log file.
- **Gives back:** the cleaned unmatched lines, to extend the log reader. Read the file before giving it to anyone.
- **Found:**

## Stage 2. Sign-in to the router's admin page, only if the page is already reachable

Read this first. If the PC can reach the router's sign-in page, so can every other device on the same network, and any of them could also trip the router's lock-out. When the PC reaches the page over the router's own inside network, those are the devices on that network, as on any home router, and the gateway's side cannot reach it. The sign-in goes to the secure port only, never the plain one, and only from the PC's own address on the router's network. If the PC has no such address, nothing is dialled.

How the monitor behaves, so that you know what to watch:

- **The certificate is trusted by you, not by the monitor.** `router-pin --trust` asks first. You open the router's address in Chrome or Edge on a computer on the router's own network (another computer than the PC is the stronger check, because whatever could fool the PC could fool its browser the same way; if it is the only one, it will do), look at the certificate there, and type or paste the whole fingerprint you see, all 64 characters (colons, spaces and capitals do not matter). It shows the fingerprint the router offers only after yours matched; on a mismatch it shows none of it. Only an exact match is saved. With none saved, nothing is sent to the router at all.
- **The sign-in guard.** The router locks its sign-in page after wrong tries, so the monitor keeps a small record. After two refused tries it stops, and stays stopped, even across restarts, until you save the login again with `node bin\netmon.js router-login`. If the router's refusal is one the monitor does not recognise, it stops after the first. A lock-out the router reports stops it at once. A record it cannot read or save also means stop. After a refused try, stop and check the saved login yourself before anything runs again.
- **Once a minute at most.** Whatever the settings say, the admin-page reader never reads more often than once a minute, one pass at a time. After a pass that fails or is slow it waits twice as long, up to five minutes, and three good passes bring it back.
- **One sign-in, kept.** It signs in once and reuses that session for the whole run, and signs out when the monitor stops. The router allows one admin seat at a time.
- **Freeing the seat.** To sign in to the router yourself, press "Free the router sign-in for 15 minutes" on the Router page (it shows only on the PC itself), or run `node bin\netmon.js router-release` on the PC. The monitor signs out and stays away for 15 minutes (`node bin\netmon.js router-release 30` for longer, up to 240; `node bin\netmon.js router-release 0` takes the sign-in up again, never sooner than a minute after its last sign-in).

- **Needs your yes:** to the sign-in on the router; to typing the login on the PC; to switching the reader on. Also the answers to look-ups 1 to 3 and 6.
- **Changes on the router:** none from the monitor. Its sign-in shows as one admin session.
- **Changes on the PC:** the settings `router.host` and `router.web.enabled` (if stage 0 did not leave them as below); the saved login (kept encrypted for your Windows account); the trusted fingerprint in `config.json`; `router-capture.json` in the data folder.
- **Commands, in order:**
  1. `node bin\netmon.js stop`. Then, in `config.json`, `router.host` is the router's inside address and `router.web.enabled` is true. The trust step needs the host; the check needs both.
  2. `node bin\netmon.js router-login` (it asks the router's admin name, then you type or paste the password, hidden).
  3. `node bin\netmon.js router-pin --trust`, comparing from a device on the router's own network. It says "Saved. The monitor uses it the next time it starts."
  4. `node bin\netmon.js router-check --sign-in`: one sign-in, two reads, a sign-out. It says the admin name it will sign in as and asks first; answer no if that is not the name you use on the router's own page, and save the right one with `node bin\netmon.js router-login`. It stops at once if the monitor is running with the reader on, which is why it was stopped in step 1. Level 2 now says whether the certificate matches the one you trusted.
  5. `node bin\netmon.js router-capture`: one sign-in, one read, a sign-out. The answer is scrubbed (every address, hardware address and name replaced by a made-up one), checked, and only then saved. If the check finds anything private it saves nothing. Read the file before giving it to anyone.
  6. `node bin\netmon.js start` so the monitor runs with the reader on.
- **Pass:** the certificate is trusted by your comparison; the device count matches what the router's own page shows you; bands are readable; the traffic totals rise; the reader holds one session over 30 minutes; and `node bin\netmon.js router-release` (or the button) lets you sign in yourself within a minute. The router does not log successful sign-ins, so its log is not a pass check.
- **Stop if:** the router refuses the sign-in even once. Do not try again until you have checked the saved login. Also stop if the Router page says the router locked the sign-in page, or if the check says the certificate has changed.
- **What Claude on the PC checks, not you:** that sign-ins are never closer than a minute apart, from the sign-in record's last-try time and the monitor's own pace.
- **Undo (in this order):** `node bin\netmon.js stop` (it signs out and saves history); `node bin\netmon.js parts off router-list`; `node bin\netmon.js forget-router-login`; `node bin\netmon.js router-pin --reset`; delete `router-capture.json`. Leave `router.host` set. Stage 0's router check (its third command) accepts that, and says "Switched off in the settings" until you set `router.web.enabled` true again. Start the monitor again with `node bin\netmon.js start` if you want it running.
- **Found:**

## Stage 3. Live log

The router sends each log line to the PC as it is written. This feed has no password, so any device that can reach the PC's address could send lines that look like the router's. The monitor listens on one address only, takes lines only from the one address the router sends from, takes no more than a set number a second, cuts long lines, and marks every event "unverified" on the page, because a live-log line has no way to prove who sent it. An unverified line never turns the page red. The monitor stamps each line with the time it arrived and does not believe the time in the line. It runs beside the other ways.

**Which address it listens on.** It is worked out by itself, from the PC's own list of connections, in these cases:
- the router's inside address is the sender (no separate sender is saved), and the PC has an address on the router's network: it listens on that address;
- a separate sender is saved and it is an inside address: it listens on the PC's address on that network;
- a separate sender is saved and it is an outside address (the pass-through house), and either `gateway.host` is set to the gateway's inside address by hand or `pc.adapter` names the adapter the PC's cable uses: it listens on the PC's address on the gateway's network.

In the pass-through house with `gateway.host` left as "auto" and no `pc.adapter`, the monitor does not guess. It says to set `router.listenOn`. Set `router.listenOn` in `config.json` to this computer's own address on the network the router sends from (in that house, the PC's address on the gateway's network, which you can read by running `ipconfig` in a Windows window: find the entry whose "Default Gateway" line is the gateway's inside address, and use the "IPv4 Address" line of that same entry). If the PC has no matching address, nothing listens and the way says so. Nothing is dialled in any case.

- **Needs your yes:** to one router setting, to one Windows Firewall rule, and to the setting changes on the PC.
- **Changes on the router:** the remote log server field is set to the PC's address and port 5514. On the router's page the port is a field of its own, and it starts at 514. Set both fields and press Apply. With the port left at 514 the router goes on writing its own log and nothing reaches the PC.
- **Changes on the PC:** `router.syslog.enabled` set to true (and `router.listenOn` if the paragraph above says so); in a pass-through house the saved sender; one inbound rule for UDP 5514 from the router's address only, to the one address the listener uses, in any network profile (a newly joined Wi-Fi network is usually filed as Public, and a rule for the Private profile would silently not apply; not confirmed on the PC). Nothing here asks you to change a network's profile.
- **Commands, in order:**
  1. `node bin\netmon.js stop`.
  2. In a pass-through house, `node bin\netmon.js router-sender` (you type the address twice; it is never shown back). `node bin\netmon.js router-sender --check` compares one you type later with the saved one.
  3. If the paragraph above says this house needs it, set `router.listenOn` in `config.json` now. `firewall-rule syslog` below stops with "Set router.listenOn to it" without it.
  4. `node bin\netmon.js firewall-rule list`. It does not show the rules. It prints four commands, three for the Command Prompt and one for PowerShell. You run them yourself, and they should show no program-wide rule for the monitor.
  5. `node bin\netmon.js firewall-rule syslog`. It only **prints** the one command. You run it yourself in an administrator window. In a pass-through house the command holds the router's outside address, on purpose, so that you can run it; Windows keeps that rule.
  6. Run the `firewall-rule list` commands again. They should show exactly the one new rule and no program-wide rule.
  7. Set `router.syslog.enabled` to true in `config.json` (the monitor is still stopped from step 1), then `node bin\netmon.js start`.
- **If Windows shows its own "allow access" box** when the listener starts, choose Cancel. That box would open every port of the program to everyone.
- **Pass:** an event shows on the page, marked unverified, within two minutes of a phone joining the Wi-Fi; and the rule listing shows exactly the one rule and no program-wide rule.
- **Stop if:** nothing arrives within ten minutes. Check the rule listing and the sender address (`router-sender --check`). Do not widen the rule to make it work. If it still does not arrive, clear the router's field again straight away: log lines the gateway does not hand to the PC are unencrypted and may be heading toward the provider instead.
- **Undo (in this order),** and also before the PC leaves the router's network: clear the remote log field on the router; `node bin\netmon.js firewall-rule syslog --remove` (it prints the remove command, which needs no sender to be set; you run it); set `router.syslog.enabled` to false; if you set `router.listenOn` for this, clear it. If you set a sender and no longer need it, `node bin\netmon.js router-sender --clear`. If the sender address ever changes, remove the old rule first and add the new one after.
- **Found:**

## Stage 4. Push

**This stage is not offered yet.** The script the monitor prints asks for the key at a prompt and runs in the foreground, and it ends when the window it was started from hangs up. How to leave it running after the SSH window closes, and after SSH is switched off, has not been settled on the real router. Nothing in this guide invents a way. The rest of the stage is kept so that it is ready when that is known.

The router runs a small read-only script and sends its numbers to the PC. Each post is encrypted and signed with keys worked out from the push key, carries a time stamp, and goes to a listener of its own (`router.push.port`, 8788 unless changed), not the page's port, on the same one address as the live log (the same rules above say when it is worked out and when to set `router.listenOn`). The PC refuses a post that is unsigned, late by more than 5 minutes, repeated, too big, or from another address. The router's clock has to be within 5 minutes of the PC's. It is off until you set `router.push.enabled` to true yourself.

**The push feed only opens when no reader is on.** Switch the sign-in reader off first: set `router.web.enabled` to false (and `router.ssh.enabled` stays false). With it on and `router.host` set, the push feed is never opened. The undo below says what to turn back on.

**How the key may and may not travel to the router.**

- `node bin\netmon.js push-key` makes the key on the PC and shows it once, on the PC's screen.
- The script does not contain the key and the settings file does not hold it. The script asks for it at a hidden prompt on the router when it starts.
- You read it from the PC's screen and type it yourself at that prompt.
- It does not go through a chat, an issue, a comment, an email, a message to yourself, a note or the clipboard, or anything that keeps a copy. Nobody asks you for it.
- If it was seen or kept anywhere by mistake, run `node bin\netmon.js forget-push-key` and make a new one.

- **Needs your yes:** to SSH on the router for the inside only, to running the script, to one Windows Firewall rule, and to the setting changes on the PC.
- **Changes on the router:** SSH switched on for the inside only, for the minutes this needs; a read-only script running from memory. A router restart stops the script, and it has to be started again. If the router has no `openssl` that can do `enc -aes-256-ctr`, `dgst -mac HMAC` and `rand`, the script stops and the router does not send; there is no unprotected way.
- **Changes on the PC:** the push key, saved with the other secrets; one inbound rule for TCP 8788 from the router's address only; `router.web.enabled` set to false and `router.push.enabled` set to true.
- **Commands, in order:**
  1. `node bin\netmon.js stop`, then the two setting changes above in `config.json`.
  2. `node bin\netmon.js push-key`.
  3. `node bin\netmon.js push-script`. It only prints. Compare the SHA-256 it prints with the one the router shows for the pasted file. It also stops with "Waiting for the push key to be made on the PC" if there is no key, and with "Set router.listenOn to it" or a no-address sentence if no listen address can be worked out.
  4. `node bin\netmon.js firewall-rule push` (prints; you run it), then the `firewall-rule list` commands.
  5. `node bin\netmon.js start`.
  6. On the router's own page, opened from a device on the router's own side, you switch SSH on for the inside (LAN) only. The monitor never changes this setting and has no way to read it. Then read the setting back on that page: it must say inside (LAN) only. If it says LAN and WAN, or anything else, switch SSH off at once, stop here and go to the undo below. (Not offered until the open point at the top is settled, like step 7.)
  7. You paste the script from a device on the router's own side and type the key at its prompt. (Not offered until the open point at the top is settled.)
- **Pass:** the router's per-device Wi-Fi speeds arrive and show on the page. The checks on the signature, on a repeated post and on the size of a post are covered by the tests on made-up data, in `test/ingest.test.js`. They cannot be tried from the PC, because the listener checks the sender's address first and the PC is never the sender. The rule listing shows exactly the expected rules. **The check that SSH is not open to the gateway's side** is the one you do yourself, by reading the router's own SSH setting: step 6 above, before the script is started, and again in the undo below, after SSH is switched off. The router check cannot do it in this stage. Step 1 switches `router.web.enabled` off, and then the check stops at level 0 in every house, before it connects to anything. Which line stops it depends on `router.host`. If `router.host` is the router's inside address, the line "The router sign-in is switched on" says no, with the words "Switched off in the settings". If `router.host` is empty or is not an inside address, the line "The router's address is a house address" says stopped. And when the PC has no address on the router's network the check never connects at all, by design. From the PC on the router's own network, inside-only SSH does answer while it is on, so an answer there proves nothing about the gateway's side.
- **Stop if:** the SSH setting you read back in step 6 says anything but inside (LAN) only. Also stop if the router cannot encrypt and sign, or if nothing arrives within ten minutes. The way's note counts posts turned away for coming from another address, but only after half an hour with nothing accepted, so it will not help sooner.
- **Undo (in this order),** and also before the PC leaves the router's network: stop the script on the router (a router restart also stops it); switch SSH off; read the setting again on the router's own page, and it must say off (the page's exact word for off is not confirmed; it may be "No"); remove the firewall rule (`node bin\netmon.js firewall-rule push --remove`, which prints the command; you run it); `node bin\netmon.js stop`; set `router.push.enabled` to false and, if you want the sign-in reader back, `router.web.enabled` to true; `node bin\netmon.js forget-push-key`; then `node bin\netmon.js start`.
- **Found:**

## After each stage

The "not confirmed" table in `docs/asus-gt-be98-pro.md` is filled in with what was found, in general words only: no address, hardware address, name or network name.
