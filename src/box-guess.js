// Which make the first box on the way out looks like, from what Windows already holds: the address this computer routes through and
// that box's hardware address. Nothing is sent to the box. It is a guess the owner confirms in setup.

// The first six characters of a hardware address say who made the box. ASUSTek's, from the public maker list (2026-12).
const ASUS = new Set('000C6E 000EA6 00112F 0011D8 0013D4 0015F2 001731 0018F3 001A92 001BFC 001D60 001E8C 001FC6 002215 002354 00248C 002618 00E018 04421A 049226 04D4C4 04D9F5 08606E 086266 08BFB8 0C9D92 107B44 107C61 10BF48 10C37B 14DAE9 14DDA9 1831BF 1C872C 1CB72C 20CF30 244BFE 2C4D54 2C56DC 2CFDA1 305A3A 3085A9 30C599 3497F6 382C4A 38D547 3C7C3F 40167E 40B076 4440AB 485B39 4CEDFB 50465D 50EBF6 5404A6 54A050 581122 6045CB 60A44C 60CF84 704D7B 708BCD 74D02B 7824AF 7C10C9 88D7F6 90E6BA 9C5C8E A036BC A0AD9F A85E45 AC220B AC9E17 B06EBF B082E2 BCAEC5 BCBF2E BCEE7B BCFCE7 C86000 C87F54 CC28AA D017C2 D45D64 D850E6 E03F49 E0CB4E E89C25 F02F74 F07959 F46D04 F832E4 FC3497 FCC233'.split(' '));

/** 'asus', 'att' or null for a box with this hardware address (any spelling) at this address. */
export function guessBox({ mac, ip } = {}) {
  if (ASUS.has(String(mac || '').replace(/[^0-9a-f]/gi, '').slice(0, 6).toUpperCase())) return 'asus';
  // shortcut: AT&T's gateways are told by the address they use, which a few other makes share; add maker prefixes if it guesses wrong
  if (/^192\.168\.\d{1,3}\.254$/.test(String(ip || ''))) return 'att'; // .254 on any 192.168 network: the owner may have changed the third number
  return null;
}

/** What will work in a house whose first box is of this kind, in two plain lines for setup. */
export function whatWorks(kind) {
  if (kind === 'asus') return ['It looks like an ASUS router.', 'What can work here: this computer\'s own numbers, and every device on the router and its Wi-Fi once you have run netmon setup router.'];
  if (kind === 'att') return ['It looks like an AT&T gateway.', 'What can work here: this computer\'s own numbers and the gateway\'s device list and line, with nothing more to set up.'];
  return ['It is of a make the monitor does not know.', 'What can work here: this computer\'s own numbers. The rest of the house is not read unless the box is an AT&T gateway or an ASUS router.'];
}
