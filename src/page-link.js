// The page's own address: where the commands knock to see whether the monitor is up, and the link they print for a person to open.
import { isIP } from 'node:net';
import { hostOk } from './server.js';

/** Where to knock to see if the monitor is up: its own address, or this computer when it listens on every adapter. */
export const selfHost = (bind) => (/^(0\.0\.0\.0|::)$/.test(bind) ? '127.0.0.1' : bind);
export const onlyHere = (bind) => /^((::ffff:)?127\.|::1$|localhost$)/i.test(String(bind));
/** An address as a link holds it: an IPv6 one stands in brackets. */
export const inLink = (address) => (isIP(address) === 6 ? `[${address}]` : address);
/** The name this computer opens the page by: localhost, but the address itself when the settings name one, for the page answers at no other. */
export const hereAt = (cfg) => (onlyHere(selfHost(cfg.bind)) ? 'localhost' : inLink(cfg.bind));
/** A sentence to say under the link when the page would turn away the address it holds (a name nobody put in allowHosts), or null. */
export const linkProblem = (cfg) => (hostOk(hereAt(cfg), cfg.allowHosts || []) ? null
  : `The page turns "${cfg.bind}" away as it stands. Add that name to "allowHosts" in config.json, or set "bind" to this computer's house address, then start the monitor again.`);
