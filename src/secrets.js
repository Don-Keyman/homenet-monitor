// The router login. The password is typed by the owner into a Windows prompt on the PC, and Windows itself
// encrypts it for that Windows account (DPAPI). This program never prints it, logs it or sends it anywhere
// except to the router's own login page.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { systemExe } from './win-paths.js';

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

export function hasSecret(home, name, { platform = process.platform, env = process.env } = {}) {
  return existsSync(fileFor(home, name)) || Boolean(fromEnv(name, platform, env));
}

// The prompt's words are fixed. The router user name is shown through an environment variable, so nothing typed or saved
// anywhere can become part of the command: not a quote mark of any kind, not $( ), not a line break.
// PowerShell writes the encrypted file itself, to the path in a second environment variable, and nothing is piped back.
// On one Windows PC the piped form answered "Windows could not store that" for the Claude key, while the same lines
// typed straight into PowerShell worked, so both prompts run them the way that worked.
// Before anything is stored: nothing typed is one refusal, and a character no key types is another. In the older kind of Windows
// console window Ctrl+V does not paste at a hidden prompt, it types one such character, and that would be saved as the password.
// The typed text is looked at inside PowerShell only, where it already is. Then the prompt says how many characters came in, never which.
const SAVE = '; if ($s.Length -eq 0) { exit 3 }'
  + '; $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); $p = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b); [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)'
  + '; if ($p -match "[\\x00-\\x1f\\x7f]") { exit 4 }; $p = $null'
  + '; Write-Host ("  Received " + $s.Length + " characters. They are not shown.")'
  + '; ConvertFrom-SecureString $s | Set-Content -NoNewline -LiteralPath $env:NETMON_SECRET_FILE';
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
  if (platform !== 'win32') throw new Error(`On this system set the ${envName(name)} environment variable instead.`);
  mkdirSync(home, { recursive: true });
  const shown = String(user ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100);
  const file = newFile(home, name); const before = existsSync(file) ? statSync(file).mtimeMs : null;
  const r = run(systemExe('powershell.exe', { platform, env }), ['-NoProfile', '-Command', ask === 'key' ? KEY_PROMPT : ask === 'push' ? PUSH_PROMPT : PROMPT],
    { stdio: 'inherit', env: { ...env, NETMON_ROUTER_USER: shown, NETMON_SECRET_FILE: file } });
  if (r.status === 3) throw new Error('Nothing was typed, so nothing was saved.');
  if (r.status === 4) throw new Error('What came in held a character that no key types, so nothing was saved. Ctrl+V does that in some windows. To paste, right-click in the window, then press Enter.');
  const after = existsSync(file) ? statSync(file) : null;
  if (r.status !== 0 || !after || after.size === 0 || after.mtimeMs === before) throw new Error('Windows could not store that.');
}

/**
 * Stores a value the program made itself (such as the push key), encrypted for this Windows account. The value goes to
 * Windows on standard input, never on a command line, where other programs could read it.
 */
export function storeSecret(home, name, value, { platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error(`On this system set the ${envName(name)} environment variable instead.`);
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

export function forgetSecret(home, name) { rmSync(newFile(home, name), { force: true }); const old = oldFile(home, name); if (old) rmSync(old, { force: true }); }
