// The router login. The password is typed by the owner into a Windows prompt on the PC, and Windows itself
// encrypts it for that Windows account (DPAPI). This program never prints it, logs it or sends it anywhere
// except to the router's own login page.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { systemExe } from './win-paths.js';
import { retrying } from './router-guard.js';

// The router's two secrets were saved under older names. A file saved under the old name is still the one that is read, until a new one is saved.
const OLD_NAMES = { 'router-login': 'asus-login', 'router-push-key': 'asus-push-key' };
const newFile = (home, name) => join(home, `${name}.secret`);
const oldFile = (home, name) => (OLD_NAMES[name] ? join(home, `${OLD_NAMES[name]}.secret`) : null);
const fileFor = (home, name) => { const f = newFile(home, name); const old = oldFile(home, name); return !existsSync(f) && old && existsSync(old) ? old : f; };
const ps = (script, input) => spawnSync(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script],
  { input, encoding: 'utf8', windowsHide: true });

const envName = (name) => `NETMON_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
// The NETMON_<NAME> environment variable stands in for a saved secret only off Windows, where the tests run. On Windows
// the saved, encrypted one is the only one, so nothing else running as the same user can swap it by setting a variable. (P13)
const fromEnv = (name, platform, env) => (platform !== 'win32' && env[envName(name)] ? env[envName(name)] : null);
// What a prompt says where it cannot ask. A router password that would have waited for its name is read as the router login, so that variable is the one named.
const setInstead = (name) => `On this system set the ${envName(name.startsWith(NEW_LOGIN) ? 'router-login' : name)} environment variable instead.`;

export function hasSecret(home, name, { platform = process.platform, env = process.env } = {}) {
  return existsSync(fileFor(home, name)) || Boolean(fromEnv(name, platform, env));
}

const nameShown = (user) => String(user ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100);
// The prompt's words are fixed. The router user name is shown through an environment variable, so nothing typed or saved
// anywhere can become part of the command: not a quote mark of any kind, not $( ), not a line break.
// PowerShell writes the encrypted file itself, to the path in a second environment variable, and nothing is piped back.
// On one Windows PC the piped form answered "Windows could not store that" for the Claude key, while the same lines
// typed straight into PowerShell worked, so both prompts run them the way that worked.
// Before anything is stored: nothing typed is one refusal, and a character outside plain ASCII is another. In the older kind of Windows
// console window Ctrl+V does not paste at a hidden prompt, it types one such character, and that would be saved as the password. A letter
// with an accent comes back from Windows as a different one, and the router would count that as a wrong password.
// The typed text is looked at inside PowerShell only, where it already is. Then the prompt says how many characters came in, never which.
const SAVE = '; if ($s.Length -eq 0) { exit 3 }'
  + '; $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); $p = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)'
  + '; if ($p -cmatch "[^\\x20-\\x7e]") { exit 4 }; $p = $null'
  + '; Write-Host ("  Received " + $s.Length + " characters. They are not shown.")'
  + '; ConvertFrom-SecureString $s | Set-Content -NoNewline -LiteralPath $env:NETMON_SECRET_FILE';
const PLAIN_ONLY = 'What came in held a character that cannot be kept, so nothing was saved. Only plain letters, digits and signs can, no accented letters.';
/** What to say before a hidden prompt: how to paste into it. */
export const HOW_TO_PASTE = 'To paste, right-click in this window, then press Enter. In some windows Ctrl+V does not paste at a hidden prompt.';
const PROMPT = '$s = Read-Host -AsSecureString -Prompt ("Router admin password for user " + $env:NETMON_ROUTER_USER)' + SAVE;
const KEY_PROMPT = '$s = Read-Host -AsSecureString -Prompt "Claude admin key (it starts with sk-ant-admin)"' + SAVE;
const PUSH_PROMPT = '$s = Read-Host -AsSecureString -Prompt "Push key (the one the push-key command showed on the main PC)"' + SAVE;

/**
 * Asks for the router's admin password (or, with ask: 'key', the Claude admin key) in a console prompt that hides typing,
 * and has Windows store the encrypted form. Must be run by the owner in a terminal on the PC. Nothing is echoed.
 * A saved secret is replaced only once something was typed and stored; a prompt that fails leaves the old one as it was.
 * `platform`, `env` and `run` are there so a test starts no program.
 */
export function promptAndStore(home, name, user, { platform = process.platform, env = process.env, run = spawnSync, ask = 'password' } = {}) {
  if (platform !== 'win32') throw new Error(setInstead(name));
  mkdirSync(home, { recursive: true });
  const shown = nameShown(user);
  const file = newFile(home, name); const before = existsSync(file) ? statSync(file).mtimeMs : null;
  const r = run(systemExe('powershell.exe', { platform, env }), ['-NoProfile', '-Command', ask === 'key' ? KEY_PROMPT : ask === 'push' ? PUSH_PROMPT : PROMPT],
    { stdio: 'inherit', env: { ...env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file } });
  if (r.status === 3) throw new Error('Nothing was typed, so nothing was saved.');
  if (r.status === 4) throw new Error(`${PLAIN_ONLY} Ctrl+V puts in such a character in some windows. To paste, right-click in the window, then press Enter.`);
  const after = existsSync(file) ? statSync(file) : null;
  if (r.status !== 0 || !after || after.size === 0 || after.mtimeMs === before) throw new Error('Windows could not store that.');
}

// The same question in a small window that Windows draws, for the setup screens: a web page is the wrong place for a router password.
// It names the one user the password is for, shows dots, takes a paste, and ends in the same lines as the prompt above.
export const BOX = `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; [Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object Windows.Forms.Form; $f.Text = 'Home network monitor'; $f.FormBorderStyle = 'FixedDialog'; $f.MaximizeBox = $false; $f.MinimizeBox = $false; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true
$f.Font = New-Object Drawing.Font('Segoe UI', 10); $f.AutoScaleMode = 'Font'; $f.ClientSize = New-Object Drawing.Size(440, 190)
$l = New-Object Windows.Forms.Label; $l.UseMnemonic = $false; $l.AutoEllipsis = $true; $l.SetBounds(16, 14, 408, 24); $l.Text = 'Router admin password for user ' + $env:NETMON_ROUTER_USER
$n = New-Object Windows.Forms.Label; $n.UseMnemonic = $false; $n.SetBounds(16, 42, 408, 44); $n.Text = 'The password for the router page itself, not the Wi-Fi password. Type it or paste it.'
$t = New-Object Windows.Forms.TextBox; $t.UseSystemPasswordChar = $true; $t.MaxLength = 200; $t.AccessibleName = $l.Text; $t.SetBounds(16, 92, 408, 28)
$ok = New-Object Windows.Forms.Button; $ok.Text = 'OK'; $ok.DialogResult = 'OK'; $ok.SetBounds(228, 140, 94, 34)
$no = New-Object Windows.Forms.Button; $no.Text = 'Cancel'; $no.DialogResult = 'Cancel'; $no.SetBounds(330, 140, 94, 34)
$f.Controls.AddRange(@($t, $ok, $no, $l, $n)); $f.AcceptButton = $ok; $f.CancelButton = $no; $f.Add_Shown({ $f.Activate(); [void]$t.Focus() })
if ($f.ShowDialog() -ne 'OK') { exit 5 }
$s = New-Object Security.SecureString; foreach ($c in $t.Text.ToCharArray()) { $s.AppendChar($c) }; $t.Text = ''; $f.Dispose()`;

/**
 * Asks for the router's admin password in a window that Windows draws, and has Windows store the encrypted form. Answers with how many
 * characters came in. A window that was closed, or left empty, stores nothing. The window goes when `signal` says so.
 * Not started hidden: Windows would keep the box itself out of sight too. It opens no console of its own, for setup runs in one.
 */
export function askInBox(home, name, user, { platform = process.platform, env = process.env, run = spawn, signal } = {}) {
  if (platform !== 'win32') return Promise.reject(new Error(setInstead(name)));
  mkdirSync(home, { recursive: true }); const shown = nameShown(user); const file = newFile(home, name); rmSync(file, { force: true });
  return new Promise((resolve, reject) => {
    let out = ''; const fail = () => reject(new Error('Windows could not store that, so nothing was saved.'));
    const child = run(systemExe('powershell.exe', { platform, env }), ['-NoProfile', '-STA', '-Command', BOX + SAVE], { stdio: ['ignore', 'pipe', 'ignore'], signal, env: { ...env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file } });
    child.on('error', fail); child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => {
      const got = /Received (\d+) characters/.exec(out);
      if (code === 5) reject(new Error('The box was closed, so nothing was saved.'));
      else if (code === 3) reject(new Error('Nothing was typed, so nothing was saved.'));
      else if (code === 4) reject(new Error(PLAIN_ONLY));
      else if (code !== 0 || !got || !existsSync(file) || statSync(file).size === 0) fail(); else resolve(Number(got[1]));
    });
  });
}

/**
 * Stores a value the program made itself (such as the push key), encrypted for this Windows account. The value goes to
 * Windows on standard input, never on a command line, where other programs could read it.
 */
export function storeSecret(home, name, value, { platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error(setInstead(name));
  if (typeof value !== 'string' || !value || /[\r\n]/.test(value)) throw new Error('That value cannot be stored.');
  mkdirSync(home, { recursive: true });
  const r = ps('$b = [Console]::In.ReadLine(); $s = ConvertTo-SecureString $b -AsPlainText -Force; ConvertFrom-SecureString $s', `${value}\n`);
  if (r.status !== 0 || !String(r.stdout || '').trim()) throw new Error('Windows could not store that.');
  writeFileSync(newFile(home, name), r.stdout.trim());
}

/** Returns the secret for use in one request. Callers must not keep it or log it. */
export function readSecret(home, name, { platform = process.platform, env = process.env } = {}) {
  const e = fromEnv(name, platform, env); if (e) return e;
  const f = fileFor(home, name);
  if (!existsSync(f)) return null;
  if (platform !== 'win32') return null;
  const r = ps('$b = [Console]::In.ReadLine(); $s = ConvertTo-SecureString $b; '
    + '[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))', readFileSync(f, 'utf8'));
  if (r.status !== 0) return null;
  return r.stdout.replace(/\r?\n$/, '');
}

/** When the saved secret's file last changed (its change time), or null when there is none. Cheap; starts nothing. */
export function secretStamp(home, name) { try { return statSync(fileFor(home, name)).ctimeMs; } catch { return null; } }

/** How the name begins that a router password waits under while the admin name it goes with is being saved. */
export const NEW_LOGIN = 'router-login-new';
/**
 * A waiting name for one prompt, and no other. Two prompts can be open at once, the box of the setup screens and a typed netmon router-login:
 * under one shared name the one could move in the password the other had just stored, with its own admin name.
 * What a prompt that was cut off left behind is removed here. A password waits for a moment only, between the prompt and the move, so one that
 * is a minute old belongs to no prompt that is still at work. None of them is ever read: only swapSecret() makes one the login.
 */
export function newLogin(home) { try { forgetWaiting(home, Date.now() - 60e3); } catch { /* left for the next prompt */ } return `${NEW_LOGIN}-${randomBytes(6).toString('hex')}`; }
/** Removes every router password that waits, or only those stored before the time `before`. */
export function forgetWaiting(home, before = Infinity) {
  for (const n of existsSync(home) ? readdirSync(home) : []) {
    const f = join(home, n); const at = n.startsWith(NEW_LOGIN) && n.endsWith('.secret') && statSync(f, { throwIfNoEntry: false });
    if (at && at.mtimeMs < before) rmSync(f, { force: true });
  }
}
/**
 * Puts the secret stored under `from` in the place of `to`, for a password whose name changes with it. The old one is removed first, then `save`
 * keeps the new name, then the new one moves in. So wherever it is cut off, there is no login at all rather than one person's name with
 * another's password, which the router would count as a wrong try.
 */
export function swapSecret(home, from, to, save) {
  try {
    forgetSecret(home, to); save();
    retrying(() => renameSync(newFile(home, from), newFile(home, to)), { codes: ['EPERM', 'EBUSY', 'EACCES'], tries: 10, waitMs: 50 }); // Windows refuses while another program looks at the new file
  } catch {
    try { forgetSecret(home, from); } catch { /* written over by the next try */ }
    throw new Error('The new router login could not be saved. Run netmon router-login again.');
  }
}

/** The one under the older name goes first: with the newer one gone it would be the one that is read. */
export function forgetSecret(home, name) { const old = oldFile(home, name); if (old) rmSync(old, { force: true }); rmSync(newFile(home, name), { force: true }); }
