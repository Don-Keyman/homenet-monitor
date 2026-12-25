// Which devices still need a name from the owner, and how devices that share a name are told apart until they have one.
// No Node-only imports: the sample page runs this file in the browser.

// Names that are only a maker's: what a router shows when a device reports no name of its own.
const MAKERS = new Set(['apple', 'samsung', 'google', 'amazon', 'sony', 'lg', 'microsoft', 'intel', 'espressif', 'tp-link', 'asus', 'roku', 'nintendo', 'dell', 'hp',
  'lenovo', 'xiaomi', 'huawei', 'netgear', 'belkin', 'sonos', 'ring', 'nest', 'tuya', 'murata', 'azurewave', 'realtek', 'broadcom', 'texas instruments', 'hon hai',
  'liteon', 'wyze', 'philips', 'ecobee', 'motorola', 'ubiquiti', 'bose', 'vizio', 'tcl', 'hisense']);
const COMPANY = /[\s,.]+(inc|incorporated|corp|corporation|co|ltd|limited|llc|gmbh|technologies|technology|electronics|international|systems)\.?$/i;

/** Whether a name is only a maker's name, such as "Samsung" or "Espressif Inc". `maker` is what the router said made the device, when it said. */
export function makerOnly(name, maker) {
  const n = String(name || '').trim().toLowerCase(); if (!n) return false;
  if (maker && n === String(maker).trim().toLowerCase()) return true;
  if (MAKERS.has(n)) return true;
  if (!COMPANY.test(n)) return false;
  let bare = n; while (COMPANY.test(bare)) bare = bare.replace(COMPANY, ''); // "espressif inc." and "acme co., ltd." are a maker and nothing else
  return bare.split(/\s+/).length <= 3;
}

/**
 * Finishes the names of a device list, in place. Each device comes in with `listed` (the name it has without the owner's own; absent for this computer's
 * own row) and `named` (true when the owner gave it a name). Going out:
 * - devices that share a listed name and that the owner has not named are numbered in a steady order (first seen, then id): "iPad 1", "iPad 2".
 *   Only the unnamed ones are counted, so the numbers close up when one gets a name, and a single one left shows its plain name.
 * - `needsName` is true for a device the owner has not named whose listed name is shared, is only a maker's name, or is "Unnamed device".
 * - `named` stays only when true, and `listed` is taken off.
 * "Unnamed device" is never numbered: the page and the helper word it by how it connects.
 * @param {Array<object>} devices
 * @param {{since?: (d: object) => number|null}} [o]  the time a device was first seen, for the order; null sorts last
 * @returns {Map<string, {from: string, to: string}>} by device id, for each device whose shown name got a number
 */
export function labelDevices(devices, { since = (d) => d.firstSeen } = {}) {
  const groups = new Map();
  for (const d of devices) {
    if (typeof d.listed !== 'string' || !d.listed || d.self || d.id === 'd-pc') continue;
    const k = d.listed.trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const at = (d) => { const v = since(d); return Number.isFinite(v) ? v : Infinity; };
  const labels = new Map(); const shared = new Set();
  for (const [k, list] of groups) {
    if (list.length < 2 || k === 'unnamed device') continue;
    for (const d of list) shared.add(d.id);
    const open = list.filter((d) => !d.named); if (open.length < 2) continue; // one left on its own has nothing to be counted against
    open.sort((a, b) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    open.forEach((d, i) => {
      const to = `${d.listed} ${i + 1}`;
      labels.set(d.id, { from: d.listed, to }); d.name = to;
    });
  }
  for (const d of devices) {
    const mine = d.self || d.id === 'd-pc' || typeof d.listed !== 'string';
    if (!mine && !d.named && (shared.has(d.id) || d.listed === 'Unnamed device' || makerOnly(d.listed, d.maker))) d.needsName = true;
    if (!d.named) delete d.named;
    delete d.listed;
  }
  return labels;
}
