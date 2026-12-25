// How the router's posts are sealed: encrypted so nobody on the way can read them, and signed so nobody can forge them.
// Two keys are worked out from the one saved push key, one to encrypt and one to sign, the same way the router's script
// does it with openssl. Pure: no files, no network, no clock.
import { createHmac, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';

const hmac = (key, ...parts) => { const h = createHmac('sha256', key); for (const p of parts) h.update(p); return h.digest(); };
const HEX = (n) => new RegExp(`^[0-9a-fA-F]{${n}}$`);
const IV_HEX = HEX(32); const SIG_HEX = HEX(64);

/** The key to encrypt with and the key to sign with, both worked out from the saved push key. */
export function deriveKeys(key) {
  return { enc: hmac(String(key), 'netmon-enc-v1'), mac: hmac(String(key), 'netmon-mac-v1') };
}

/** What is signed: the time, a line break, the random value in hex, a line break, then the encrypted bytes. */
const signature = (mac, ts, ivHex, body) => hmac(mac, `${ts}\n${ivHex}\n`, body);

/** Encrypts and signs one post. */
export function sealPush(key, ts, text, iv = randomBytes(16)) {
  const { enc, mac } = deriveKeys(key);
  const c = createCipheriv('aes-256-ctr', enc, iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  const ivHex = iv.toString('hex');
  return { ts, iv: ivHex, body, sig: signature(mac, ts, ivHex, body).toString('hex') };
}

/** True when the post's signature is right for this key. Compared in constant time; nothing is decrypted. */
export function signedRight(key, { ts, iv, sig, body }) {
  try {
    if (typeof key !== 'string' || !key || !Buffer.isBuffer(body) || !IV_HEX.test(String(iv)) || !SIG_HEX.test(String(sig))) return false;
    const want = signature(deriveKeys(key).mac, ts, String(iv), body);
    return timingSafeEqual(Buffer.from(String(sig), 'hex'), want);
  } catch { return false; }
}

/** The text of a sealed post, or null when anything is wrong with it. The signature is checked first, then it is decrypted. */
export function openPush(key, post) {
  try {
    if (!post || !signedRight(key, post)) return null;
    const d = createDecipheriv('aes-256-ctr', deriveKeys(key).enc, Buffer.from(String(post.iv), 'hex'));
    return Buffer.concat([d.update(post.body), d.final()]).toString('utf8');
  } catch { return null; }
}
