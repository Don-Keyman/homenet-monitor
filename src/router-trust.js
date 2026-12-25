// netmon router-pin --trust: the owner compares the router's security certificate himself, and only a typed match saves it.
// Nothing is saved from what the router shows alone, and nothing but the certificate is ever read: no sign-in, no request.
import { fetchFingerprint } from './sources/router-http.js';
import { isRouterAddress } from './util.js';
import { dialFrom, ownNetworks } from './config.js';

const plain = (s) => String(s || '').replace(/[:\s]/g, '').toUpperCase();

/**
 * Reads the certificate the router shows, holds it back, asks for the whole fingerprint as the owner sees it elsewhere,
 * and shows it only after the answer matched. It saves only on an exact match of all 64 characters.
 * The answer is taken before the fingerprint is shown, so it cannot be copied from the same screen.
 * @param {{host: string, port: number, localAddress: string, before?: () => void, show: (fp: string, matched: boolean) => void,
 *   ask: () => Promise<string>, save: (pin: string) => void, houseAddress?: (h: string) => boolean}} o
 *   localAddress is required: the connection is made from it. before runs just ahead of ask and is given no fingerprint.
 */
export async function trustCertificate({ host, port, localAddress, before = () => {}, show, ask, save, houseAddress = isRouterAddress }) {
  if (!localAddress) throw new Error('The address to connect from is missing.');
  if (!houseAddress(host)) return { saved: false, why: 'not-house' };
  const fp = await fetchFingerprint({ host, port, localAddress });
  if (!fp) return { saved: false, why: 'no-certificate' };
  const full = plain(fp);
  before();
  const typed = plain(await ask());
  const matched = typed.length === 64 && typed === full;
  show(fp, matched);
  if (!matched) return { saved: false, why: 'no-match' };
  save(full);
  return { saved: true };
}

const WORDS = "Now open the router's page on a phone or computer that is on the router's own network, look at its certificate there (the padlock, then the certificate's SHA-256 fingerprint), and type or paste the whole fingerprint you see there (all 64 characters). Colons and spaces do not matter, and neither do capitals or small letters. The router's own fingerprint is shown only after you answer, and only if it matches.";

/** The whole of `netmon router-pin --trust`, so that a test can call it. */
export async function trustRouter({ config, print, ask, save, networks = ownNetworks, houseAddress = isRouterAddress }) {
  const dial = dialFrom(config, { networks, houseAddress });
  if (dial.stop) { print(dial.stop); return { saved: false, why: 'stopped' }; }
  const result = await trustCertificate({
    host: config.router.host, port: config.router.web.port, localAddress: dial.from, ask, save, houseAddress,
    before: () => print(WORDS),
    show: (fp, matched) => { if (matched) print(`The router showed this certificate fingerprint: ${fp}\nWhat you typed matches it.`); },
  });
  if (result.saved) print('Saved. Restart the monitor so it uses it.');
  else if (result.why === 'no-match') print('What you typed did not match what the router showed, so nothing was saved. The whole fingerprint, all 64 characters, must match. A mismatch can mean a typing or copying slip, or a different device answering as the router. The router\'s own fingerprint is not shown here, so that it cannot be copied from this screen. Compare again with the other device before you run the trust step again.');
  else if (result.why === 'no-certificate') print('The router did not show a security certificate, so nothing was saved.');
  else print("The router's address is not a house address, so nothing was done.");
  return result;
}
