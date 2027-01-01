# Security

The monitor runs on one computer inside a house and is meant to be opened from inside that house only. This page says how to report a problem, what the monitor listens on, and what it does and does not protect.

## Reporting a problem

Please do not open a public issue for a security problem. Use **Report a vulnerability** on this repository's **Security** tab: it sends a private report to the maintainers. Say what you did, what happened, and which commit you ran.

This is a spare-time project. Expect a first answer within about two weeks. Fixes land on `main`; there are no older versions to patch.

## What it listens on

- **The page, port 8787.** As installed it answers the computer it runs on and nothing else. Opened to the house (your choice, in setup), it listens on that computer's one house address as well, and other devices must sign in with a passcode.
- **The setup screens, port 8791.** Only while setup is open (`node bin\netmon.js setup screens`, "Change setup" on the page, or the first double-click of `Home network monitor.cmd`). They answer the computer they run on and nothing else.
- **The sample page, port 8790.** Only while `node bin\netmon.js demo` runs, with made-up data. It answers the computer it runs on and nothing else, also when `--bind` is given.
- **Off until you switch them on:** the router's live log (UDP 5514) and the router feed (port 8788). Each listens on one house address and takes messages from one sender address.

The page listens on every address of the computer only when you opened it to the house and the monitor, as it starts, cannot tell which house address to use: for example the computer has more than one, or none yet. It still answers house addresses only, and asks them for the passcode. It opens nothing on your router, and nothing in it is meant to be reached from the internet. It sends nothing home: it asks your gateway and your router, looks up names through the name server your computer already uses, and talks to Anthropic only if you switch a Claude part on.

## What to know before you rely on it

- **The page is plain HTTP.** Once it is opened to the house, the passcode and the sign-in cookie cross your network unencrypted. Someone already on your Wi-Fi who can watch traffic could pick them up. Do not reuse a passcode from anywhere else.
- **The computer it runs on is trusted.** Any program or account on that computer can read the page without the passcode and can stop the monitor. Do not run it on a computer you share with people you would not show the page to.
- **Text from the network is treated as text.** Device names and log lines are written by other devices. The page escapes them, the monitor cleans and cuts them, and the AI helper is told they are data. Lines from the live log are marked unverified, because any device in the house can forge them.
- **The gateway's status page is read over plain HTTP with no sign-in.** A device able to answer in the gateway's place can show the monitor made-up numbers and devices. The monitor limits how much such a page can add; it cannot tell that the page is made up.
- **Saved secrets** (the router password, the push key, a Claude admin key) are encrypted by Windows for your own account and never written to the settings file, a log or the page. Anything running as you on that computer can still read them.
- **The router's certificate is pinned.** You compare its whole fingerprint once; after that, nothing is sent to a router that shows a different one.
- **Code updates for a second PC are off unless you switch them on** (`router.takeCode`). While they are on, whoever holds the push key can replace the program on that PC. Treat the push key like a password, and switch the setting off when you are not updating.
- **The SSH reader** (off by default) remembers whichever identity key answers the first time. Compare it with the router's own before you rely on it: `node bin\netmon.js router-key`.
- **Keep Node.js current.** The monitor uses no packages besides Node itself, so Node's own security fixes are the ones that matter. Use the newest release of Node 22 or 24.
