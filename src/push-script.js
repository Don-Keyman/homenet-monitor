// The other way to read the router: the router runs the same read-only script itself and sends the answer to the PC.
// This works even when the PC cannot reach the router's sign-in page, because the router is the one that calls.
// Putting this script on the router is a change to the router, so it waits for the owner's yes.
//
// Each post is encrypted and signed with two keys worked out from the push key, so nobody on the way can read the
// readings or post their own. The key is not in the script: the script asks for it at a hidden prompt when it starts.
import { createHash } from 'node:crypto';
import { BUNDLE_SCRIPT } from './sources/router-bundle.js';
import { listenAddressFor, ownNetworks, pushPortProblem } from './config.js';

const ZEROS = (n) => '0'.repeat(n);

/**
 * @param {{pcUrl: string, intervalSec?: number}} o  intervalSec: at least 60 and at most 3600 (the fixed rule: once a minute or slower)
 * @param {{collect?: string, pidFile?: string}} [forTests]  for tests only, which put a made-up reading and their own pid file
 *   in the script; netmon push-script and pushScriptFor never pass it, and no setting or flag reaches it.
 * @returns {string} a shell script for the router. It reads and sends; it does not change any router setting.
 */
export function pushScript(o = {}, { collect = BUNDLE_SCRIPT, pidFile = '/tmp/netmon-push.pid' } = {}) {
  const { pcUrl, intervalSec = 60 } = o;
  if ('token' in o || 'key' in o) throw new Error('The script takes no key. It asks for the key when it starts on the router.');
  if (!/^https?:\/\/[\w.\-:[\]]+$/.test(pcUrl || '')) throw new Error("The PC's address looks wrong.");
  if (/['\\\n\r]/.test(String(pidFile))) throw new Error('The pid file path looks wrong.');
  const every = Math.max(60, Math.min(3600, Math.round(Number(intervalSec)) || 60));
  return `#!/bin/sh
# Home network monitor: sends this router's read-only numbers to the PC, once every ${every} seconds at most.
# It only reads (cat, nvram get, wl assoclist / sta_info) and posts the result, encrypted and signed. It changes no router setting.
# It asks for the push key (the one netmon push-key showed on the PC) when it starts; the key is not kept in this file.
# Its working files are in /tmp, which is memory, not the router's storage.
# To stop it: kill "$(cat ${pidFile})"
URL='${pcUrl}/api/ingest/router'
EVERY=${every}
PIDFILE='${pidFile}'
umask 077

command -v openssl >/dev/null 2>&1 || { echo 'This router has no openssl, so it cannot encrypt and sign what it sends. Stopping.'; exit 1; }
command -v curl >/dev/null 2>&1 || { echo 'This router has no curl, so it cannot send its numbers. Stopping.'; exit 1; }
{ openssl rand -hex 16 && printf 'x' | openssl enc -aes-256-ctr -K ${ZEROS(64)} -iv ${ZEROS(32)} && printf 'x' | openssl dgst -sha256 -mac HMAC -macopt hexkey:${ZEROS(64)}; } >/dev/null 2>&1 \\
  || { echo 'The openssl on this router cannot encrypt and sign what it sends, so the router cannot send its numbers this way. Stopping.'; exit 1; }

# The two keys, worked out from the push key: one to encrypt with, one to sign with.
derive() {
  EK="$(printf '%s' netmon-enc-v1 | openssl dgst -sha256 -hmac "$KEY" | sed 's/^.*= *//')"
  MK="$(printf '%s' netmon-mac-v1 | openssl dgst -sha256 -hmac "$KEY" | sed 's/^.*= *//')"
  [ \${#EK} -eq 64 ] && [ \${#MK} -eq 64 ]
}

# Encrypts the file $1 into $ENC with a fresh random value, then signs the time, that value and the encrypted bytes.
seal() {
  IV="$(openssl rand -hex 16)" || return 1
  [ \${#IV} -eq 32 ] || return 1
  openssl enc -aes-256-ctr -K "$EK" -iv "$IV" -in "$1" -out "$ENC" 2>/dev/null || return 1
  SIG="$( { printf '%s\\n%s\\n' "$TS" "$IV"; cat "$ENC"; } | openssl dgst -sha256 -mac HMAC -macopt "hexkey:$MK" | sed 's/^.*= *//')"
  [ \${#SIG} -eq 64 ]
}

# The wait before the next post: the set pace after an accepted one, twice the last wait after a failed one, up to 15 minutes.
next_wait() {
  if [ "$1" = 200 ]; then WAIT=$EVERY; return; fi
  WAIT=$((WAIT * 2)); CAP=900; [ "$EVERY" -gt "$CAP" ] && CAP=$EVERY
  [ "$WAIT" -gt "$CAP" ] && WAIT=$CAP
  return 0
}

collect() {
${collect}
}

# One copy at a time: a second one would post twice as often and could remove the first one's pid file.
# Asked before the prompt and again just before the pid file is written, so two copies at the prompt cannot both run.
# The number may be left over from a copy that was killed hard and now belong to something else, so the words say both.
only_copy() {
  OTHER="$(cat "$PIDFILE" 2>/dev/null)"
  if [ -f "$PIDFILE" ] && kill -0 "$OTHER" 2>/dev/null; then
    echo "A process with the number in $PIDFILE is running. If ps shows it is this script, stop it first with: kill $OTHER. If it is something else, that file is left over: remove it and start again."
    exit 1
  fi
}
only_copy

# If the prompt is interrupted, the terminal gets its echo back.
trap 'stty echo 2>/dev/null; echo; exit 1' INT TERM HUP
# Typing is hidden first, and only then said to be hidden. At a terminal that cannot hide it, the script stops before it asks.
no_hide() {
  if [ -t 0 ]; then echo; echo 'This terminal cannot hide typing, so the script will not ask for the key here. Stopping.'; exit 1; fi
  return 0
}
printf 'Push key: '
stty -echo 2>/dev/null && printf '(typing stays hidden) ' || no_hide; read -r KEY; stty echo 2>/dev/null; echo
[ "\${#KEY}" -lt 32 ] && { echo 'That key is too short. The push key is at least 32 characters. Stopping.'; exit 1; }
derive || { echo 'The keys could not be worked out from that key. Stopping.'; exit 1; }
KEY=

PLAIN=/tmp/netmon-push.$$.in
ENC=/tmp/netmon-push.$$.out
only_copy
echo $$ > "$PIDFILE"
SLEPT=
# The pid file goes only while it still names this copy. A stop ends the wait at once, not when the wait is over:
# $! is the newest sleep from the moment it starts, and SLEPT the last one that ended by itself. KILL, because a sleep
# that is only just starting can miss a softer stop.
trap 'rm -f "$PLAIN" "$ENC"; if [ "$(cat "$PIDFILE" 2>/dev/null)" = "$$" ]; then rm -f "$PIDFILE"; fi' EXIT
trap 'if [ "$!" != "$SLEPT" ]; then kill -KILL "$!" 2>/dev/null; fi; exit 0' INT TERM HUP

WAIT=$EVERY
while true; do
  TS="$(date +%s)"
  CODE=000
  collect > "$PLAIN" 2>/dev/null
  if seal "$PLAIN"; then
    CODE="$(curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H "X-Netmon-Ts: $TS" -H "X-Netmon-Iv: $IV" -H "X-Netmon-Sig: $SIG" -H 'Content-Type: application/octet-stream' --data-binary @"$ENC" "$URL")"
  fi
  rm -f "$PLAIN" "$ENC"
  next_wait "$CODE"
  sleep "$WAIT" &
  wait "$!"; SLEPT=$!
done
`;
}

/** The SHA-256 of the script text, in hex, for the owner to compare with what he pasted on the router. */
export const pushScriptDigest = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

/**
 * The script netmon push-script prints, with its digest. The PC's address is the one the listener binds, worked out the
 * same way, and the port is the feed's own; nothing is worked out from router.host. Throws the plain sentence when there is none.
 */
export function pushScriptFor(config, { networks = ownNetworks } = {}) {
  const address = listenAddressFor(config, { networks });
  const saved = config.router && config.router.push ? config.router.push.port : undefined;
  const problem = pushPortProblem(saved); if (problem) throw new Error(problem); // the port the monitor itself would refuse
  const port = saved == null ? 8788 : saved;
  const text = pushScript({ pcUrl: `http://${address}:${port}` });
  return { text, digest: pushScriptDigest(text) };
}
