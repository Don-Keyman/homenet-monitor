// Where Windows keeps the programs the app starts. A program started by its bare name is looked for in the folder the app
// was started from first, so on Windows each one is started by its full path under the system folder instead.
const WHERE = {
  'powershell.exe': 'WindowsPowerShell\\v1.0\\powershell.exe',
  'cmd.exe': 'cmd.exe',
  'ping.exe': 'PING.EXE',
  'ssh.exe': 'OpenSSH\\ssh.exe',
  'ssh-keygen.exe': 'OpenSSH\\ssh-keygen.exe',
};

// A drive letter, a colon, a backslash and a plain folder path under it: no network path, no relative path, no "..".
const plainFolder = (v) => typeof v === 'string' && /^[A-Za-z]:(\\[^\\/:*?"<>|\r\n]+)+\\?$/.test(v) && !v.split('\\').includes('..');

/**
 * The full path of a Windows program under %SystemRoot%\System32 on Windows, and the bare name anywhere else.
 * `platform` and `env` are there so the Windows answer can be tested on another system.
 * @param {'powershell.exe'|'cmd.exe'|'ping.exe'|'ssh.exe'|'ssh-keygen.exe'} name
 */
export function systemExe(name, { platform = process.platform, env = process.env } = {}) {
  if (!Object.hasOwn(WHERE, name)) throw new Error(`No full path is known for ${name}.`);
  if (platform !== 'win32') return name;
  const root = [env.SystemRoot, env.windir].find(plainFolder) ?? 'C:\\Windows';
  return `${root.replace(/\\+$/, '')}\\System32\\${WHERE[name]}`;
}

/**
 * Takes PSModulePath out of the environment, so no Windows PowerShell the app starts inherits it. Started from PowerShell 7,
 * the app is handed a PSModulePath that names PowerShell 7's module folders; Windows PowerShell then cannot load its own
 * security module, and nothing can be saved to or read from the encrypted secrets. Without the variable it builds its own list.
 */
export function dropPsModulePath(env = process.env) {
  for (const k of Object.keys(env)) if (k.toLowerCase() === 'psmodulepath') delete env[k];
  return env;
}
