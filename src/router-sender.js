// netmon router-sender: the owner types the address the router's messages come from (in a pass-through house, the
// router's outside address, read off the router's own status page). It is never shown back, never part of a refusal,
// and never taken from the command line, so it does not land in the screen's scroll-back or the shell's history.
import { isHouseAddress, isSenderAddress } from './util.js';
import { ownAddresses } from './config.js';

const FIREWALL = 'If you added a firewall rule for the old address, remove it first with netmon firewall-rule syslog --remove or netmon firewall-rule push --remove, then add the new one.';
const nothingSaved = (why) => `${why} Nothing was saved.`;

/**
 * The whole of `netmon router-sender`.
 * @param {{config: object, mode?: 'set'|'clear'|'check', ask: (q: string) => Promise<string>, print: (line: string) => void,
 *   save: (patch: object) => void, own?: () => string[]}} o  save is not called when nothing is to be saved.
 */
export async function routerSender({ config, mode = 'set', ask, print, save, own = ownAddresses }) {
  const saved = (config && config.router && config.router.sendsFrom) ?? null;
  const typed = async (q) => String((await ask(q)) ?? '').trim();
  if (mode === 'clear') {
    if (saved === null) { print('No address the router sends from is saved, so nothing changed.'); return; }
    save({ router: { sendsFrom: null } });
    print("Cleared. The router's messages are now accepted only from the router's own address, router.host, when that is a house address.");
    print(FIREWALL);
    return;
  }
  if (mode === 'check') {
    if (saved === null) { print('No address the router sends from is saved yet. Use netmon router-sender.'); return; }
    const a = await typed('Address the router sends from, as on its status page: ');
    print(a === saved ? 'Same as the saved one.' : 'Different from the saved one.');
    return;
  }
  if (mode !== 'set') throw new Error('Say: netmon router-sender, netmon router-sender --check, or netmon router-sender --clear');
  const first = await typed('Address the router sends from, as on its status page: ');
  const again = await typed('Type it once more: ');
  if (first !== again) { print(nothingSaved('The two did not match.')); return; }
  if (!isSenderAddress(first)) { print(nothingSaved("That is not an address the router can send from. It must be four plain numbers, as the router's status page shows them.")); return; }
  if (own().includes(first)) { print(nothingSaved("That is one of this computer's own addresses, not the router's.")); return; }
  save({ router: { sendsFrom: first } });
  print(isHouseAddress(first) ? 'Saved. That is a house address.' : "Saved. That is an outside address. The monitor will accept the router's messages from it and will never connect to it.");
  if (saved !== null && saved !== first) print(FIREWALL);
}
