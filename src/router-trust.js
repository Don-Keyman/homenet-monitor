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
  if (!matched) return { saved: false, why: 'no-match', typed: typed.length };
  save(full);
  return { saved: true };
}

/**
 * Said before the ask: where the fingerprint is found. A browser shows it, and no page of the router does.
 * The clicks are those of Chrome and Edge on a computer, for a certificate the browser does not trust.
 */
export const howToFind = (host, port) => `The code to type is the fingerprint of the router's certificate. Your web browser shows it.
No page of the router does, so there is nothing to look for in the router's own menus.

  1. On a computer that is on the router's own network, open Chrome or Edge and go to:
       https://${host}:${port}
     Another computer than this one is the stronger check: whatever could fool this one could
     fool its browser the same way. If this is the only one, it will do.
     The browser may warn that the connection is not private. That is expected for a router.
     There is no need to go past the warning or to sign in, and it does not matter which page comes up.
  2. Click "Not secure" at the left end of the address bar.
  3. Chrome: click "Certificate is not valid".
     Edge: click "Your connection to this site isn't secure", then the small certificate picture
     at the top of that box.
  4. A window opens. Under "SHA-256 Fingerprints" copy the line named "Certificate",
     not the one named "Public Key".

Now type or paste the whole fingerprint from that line (all 64 characters). To paste, right-click in this window.
Colons and spaces do not matter, and neither do capitals or small letters.
The router's own fingerprint is shown here only after you answer, and only if it matches.
A phone's browser usually cannot show this, so use a computer.`;

/** What to look at when the router's secure page does not answer. The menu names are the ones most ASUS routers use. */
export const notAnswering = (where) => `Open ${where} in your browser. If that does not open either, check the address and the port. If both are right, the router's secure page may be switched off. On most ASUS routers it is under Administration, System, as HTTPS or BOTH, and its port is shown there too. Changing it is your own choice.`;
const NOT_ANSWERING = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET']);

/** The whole of `netmon router-pin --trust`, so that a test can call it. */
export async function trustRouter({ config, print, ask, save, networks = ownNetworks, houseAddress = isRouterAddress }) {
  const dial = dialFrom(config, { networks, houseAddress });
  if (dial.stop) { print(dial.stop); return { saved: false, why: 'stopped' }; }
  let result;
  try { result = await trustCertificate({
    host: config.router.host, port: config.router.web.port, localAddress: dial.from, ask, save, houseAddress,
    before: () => print(howToFind(config.router.host, config.router.web.port)),
    show: (fp, matched) => { if (matched) print(`The router showed this certificate fingerprint: ${fp}\nWhat you typed matches it.`); },
  }); } catch (e) {
    if (!e || (e.kind !== 'slow' && !NOT_ANSWERING.has(e.code))) throw e;
    print(`The router did not answer at that address, so nothing was saved. ${notAnswering(`https://${config.router.host}:${config.router.web.port}`)}`);
    return { saved: false, why: 'no-answer' };
  }
  if (result.saved) print('Saved. The monitor uses it the next time it starts.');
  // The router's own fingerprint is never shown after a wrong answer, so that it cannot be copied from this screen.
  else if (result.why === 'no-match') print(result.typed !== 64 ? `That was ${result.typed} characters, and the fingerprint has 64, so nothing was saved. Copy the whole line and try again.`
    : 'What you typed did not match what the router showed, so nothing was saved. The usual reason is copying the line named "Public Key": the right one is named "Certificate". If it is the right line and still does not match, stop: a different device may be answering as the router.');
  else if (result.why === 'no-certificate') print('The router did not show a security certificate, so nothing was saved.');
  else print("The router's address is not a house address, so nothing was done.");
  return result;
}
