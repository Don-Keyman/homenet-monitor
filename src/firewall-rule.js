// The one Windows Firewall command the monitor can need, as a line of text for the owner to run himself. This file only builds
// and returns text. Nothing in the app starts the program the line is for, and no test may either.
import { isRouterAddress, isSenderAddress, isHouseAddress } from './util.js';
import { senderOf, listenAddressFor, pageAddressFor, ownAddresses, pageAlsoFrom } from './config.js';

const RULES = { syslog: { protocol: 'UDP', setting: 'syslog', fallback: 5514 }, push: { protocol: 'TCP', setting: 'push', fallback: 8788 }, page: { protocol: 'TCP', fallback: 8787 } };
const ruleOf = (which) => { if (typeof which !== 'string' || !Object.hasOwn(RULES, which)) throw new Error('Say syslog, push or page.'); return RULES[which]; };
const nameOf = (which) => `name="Home network monitor ${which}"`;

export const RUN_YOURSELF = 'Run this yourself in an administrator window. If Windows asks whether to allow access when the monitor starts, choose Cancel: that box would open every port of the program to everyone.';
export const OUTSIDE_WORDS = "This rule names your outside address. It is shown here so you can run it. The monitor does not keep this line anywhere, but Windows keeps the rule, and a pasted command can stay in PowerShell's history file.";
export const SAY_WHICH = 'Say: netmon firewall-rule syslog, netmon firewall-rule push, netmon firewall-rule page or netmon firewall-rule list (add --remove to take a rule away).';

/**
 * The netsh line that adds, or with remove: true deletes, the rule for the live log (UDP) or the router's push (TCP).
 * The rule is for one local address and one sender, in any network profile. Only text built from checked address characters
 * and a checked port number goes into it; anything else is refused. With remove only the rule's name is used, so the undo
 * works with no sender saved.
 * @param {'syslog'|'push'|'page'} which  page: the page's own port, from this computer's network and, with from, from the router's address as well
 * @param {{from?: string, to?: string, port?: number, remove?: boolean}} [o]  to is the address this computer listens on, from the router's
 */
export function firewallRule(which, { from, to, port, remove = false } = {}) {
  const r = ruleOf(which);
  if (remove === true) return `netsh advfirewall firewall delete rule ${nameOf(which)}`;
  if (!isRouterAddress(to)) throw new Error('The firewall rule needs the address this computer listens on.');
  // The page: devices on this computer's own network (Windows works out LocalSubnet itself), and with from, the router's one address too.
  if (which === 'page') {
    if (from !== undefined && from !== null && !isSenderAddress(from)) throw new Error('The firewall rule needs the address the router sends from.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The firewall rule needs a port number from 1 to 65535.');
    return `netsh advfirewall firewall add rule ${nameOf(which)} dir=in action=allow protocol=${r.protocol} localport=${port} localip=${to} remoteip=LocalSubnet${from ? `,${from}` : ''} profile=any`;
  }
  if (!isSenderAddress(from)) throw new Error('The firewall rule needs the address the router sends from.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The firewall rule needs a port number from 1 to 65535.');
  return `netsh advfirewall firewall add rule ${nameOf(which)} dir=in action=allow protocol=${r.protocol} localport=${port} localip=${to} remoteip=${from} profile=any`;
}

/**
 * What `netmon firewall-rule list` prints: words and commands, all fixed text, in this order. The first two commands show the
 * monitor's own rules in full; the last one, for PowerShell, shows any wide rule Windows made for node.exe.
 * @returns {string[]}
 */
export const firewallListLines = () => [
  "Run these yourself. The first three show the monitor's own rules in full; each should name one local address and one port, and one remote address (the page's rule: LocalSubnet, and the router's address if you let devices in through the router). No rules found is fine if you have not added one.",
  `netsh advfirewall firewall show rule ${nameOf('syslog')} verbose`,
  `netsh advfirewall firewall show rule ${nameOf('push')} verbose`,
  `netsh advfirewall firewall show rule ${nameOf('page')} verbose`,
  'This one is for PowerShell. It lists every rule Windows holds for node.exe. A line that says Inbound, Allow and True is a wide rule from the Windows box: remove it in Windows Defender Firewall, under Inbound Rules. A line that says Inbound, Block is what choosing Cancel at that box leaves behind; it is safe to keep, but while it is there Windows also blocks the router\'s messages, because a Block beats an Allow, so remove it in the same place once the narrow rule is added. Nothing listed is fine.',
  "Get-NetFirewallApplicationFilter -Program '*\\node.exe' | Get-NetFirewallRule | Format-Table DisplayName,Direction,Action,Enabled,Profile",
];

/**
 * The lines `netmon firewall-rule` prints: the words, then the command. Reads the settings only; it starts nothing.
 * @param {string} which  syslog, push, page or list
 * @param {{config: object, remove?: boolean, listen?: Function, own?: Function}} o  listen and own are there so a test reads no adapter list
 * @returns {string[]}
 */
export function firewallAdvice(which, { config, remove = false, listen = which === 'page' ? pageAddressFor : listenAddressFor, own = ownAddresses } = {}) {
  if (which === 'list') return firewallListLines();
  if (typeof which !== 'string' || !Object.hasOwn(RULES, which)) throw new Error(SAY_WHICH);
  if (remove) return [RUN_YOURSELF, firewallRule(which, { remove: true })];
  if (which === 'page') {
    const through = pageAlsoFrom(config, { own });
    const line = firewallRule('page', { from: through, to: listen(config), port: config.port ?? RULES.page.fallback });
    const out = ['If you added this rule before, remove that one first: netmon firewall-rule page --remove.',
      through ? "This rule lets in devices on this computer's own network and devices on the router's Wi-Fi, which arrive from the router's one address. Nothing else on the internet can use it: what comes in from outside goes to the router, not to this computer."
        : "This rule lets in devices on this computer's own network only."];
    if (through) out.push(OUTSIDE_WORDS);
    out.push(RUN_YOURSELF, line, 'The page still asks every device but this computer for the passcode.', 'If a phone still cannot open it after this, run netmon firewall-rule list and look for a Block line.');
    return out;
  }
  const from = senderOf(config, { own });
  if (!isSenderAddress(from)) throw new Error('The firewall rule needs the address the router sends from.');
  const to = listen(config);
  const port = ((config.router || {})[RULES[which].setting] || {}).port ?? RULES[which].fallback;
  const line = firewallRule(which, { from, to, port });
  const out = [`If you added this rule before for another address, remove that one first: netmon firewall-rule ${which} --remove.`];
  if (!isHouseAddress(from)) out.push(OUTSIDE_WORDS);
  out.push(RUN_YOURSELF, line, "If the router's messages still do not arrive after this, run netmon firewall-rule list and look for a Block line.");
  return out;
}
