// Decides what deserves a "look at this" card. Pure: give it the current picture, get a list back.
import { fmtBits, houseNames, startName, hashId } from './util.js';
import { whenOf } from './analyst.js';

const DAY = 86400e3;

/**
 * @param {object} c { now, devices, events, pc, router, sources, cfg, heavySince: Map<id, ts>, heavyBasis: Map<id, {up}> (optional), expected: {pcLinkBps} }
 * @returns {Array<{id, severity, kind, ts, title, detail, device}>}
 */
export function buildAlerts(c) {
  const out = [];
  const { now, cfg } = c;

  // Devices never seen before. Several on the same box are one card that says how many, not the same words once for each.
  // That card lists them (`devices`, in the order they joined) so the page can open every one, and its id changes whenever they do.
  for (const up of [true, false]) {
    const fresh = c.devices.filter((d) => d.isNew && (d.floor === 'up') === up).sort((a, b) => a.firstSeen - b.firstSeen || (a.id < b.id ? -1 : 1));
    if (!fresh.length) continue;
    const where = up ? 'on the router' : 'on the gateway'; const said = (d) => `${d.name}${d.conn ? ` on ${d.conn}` : ''}`;
    const d = fresh[0]; const last = fresh[fresh.length - 1].firstSeen;
    const same = new Map(); for (const x of fresh) same.set(said(x), (same.get(said(x)) || 0) + 1); // devices that read the same are said once, with how many
    const told = [...same].slice(0, 3); const more = fresh.length - told.reduce((n, [, c]) => n + c, 0);
    out.push(fresh.length === 1 ? {
      id: `new:${d.id}`, severity: 'notice', kind: 'new-device', ts: d.firstSeen, device: d.id,
      title: `A device you have not named joined ${where}`,
      detail: `${said(d)}${d.privateMac ? '. It uses a private Wi-Fi address, which phones and tablets do by default.' : '.'} Name it if you know it.`,
    } : {
      id: `new:${up ? 'up' : 'down'}:${fresh.length}:${last}:${hashId(fresh.map((x) => x.id).join(','))}`, severity: 'notice', kind: 'new-device', ts: last, device: null, devices: fresh.map((x) => x.id),
      title: `${fresh.length} devices you have not named joined ${where}`,
      detail: `${told.map(([words, n]) => (n > 1 ? `${words} (${n} of them)` : words)).join(', ')}${more ? ` and ${more} more` : ''}. Name them if you know them.`,
    });
  }

  // Sign-in attempts on the router that failed.
  const fails = c.events.filter((e) => e.kind === 'login-fail' && e.ts > now - DAY);
  if (fails.length) {
    // Events come newest first. When something that can be believed has reported failed sign-ins, only those count: a live-log
    // line is the sender's own words, so neither its number nor its sentence nor its time reaches the card.
    const believedFails = fails.filter((e) => !e.unverified);
    const sure = believedFails[0];
    const outside = believedFails.some((e) => e.severity === 'alert'); // an unsigned live-log line never makes it red
    const tries = sure ? believedFails.reduce((n, e) => n + (e.count || 1), 0) : fails.length; // each unverified line counts as one, whatever it says; the monitor keeps few enough for this to stay small
    out.push({
      // The id says what the card is made from, so dismissing one never hides another: the live log alone, believed from inside, believed from outside.
      id: `login:${outside ? 'outside' : sure ? 'inside' : 'unverified'}:${dayKey(now)}`, severity: outside ? 'alert' : 'warn', kind: 'login-fail', ts: (sure || fails[0]).ts, device: null,
      title: outside ? 'Someone outside your home tried to sign in to the router' : `Someone tried to sign in to the router and failed${sure ? '' : ' (unverified)'}`,
      detail: sure ? `${tries} failed ${tries === 1 ? 'try' : 'tries'} in the last day. ${sure.title}.`
        : `The live router log, which is unverified, reported failed sign-ins ${tries} ${tries === 1 ? 'time' : 'times'} in the last day.`,
    });
  }

  // Internet link down as far as the router can tell. Events come newest first.
  // A card is red only when something that can be believed says so: the router's own reading, or an event from a source
  // other than the live log. An unsigned live-log "down" alone gives a yellow card, and an unsigned live-log "back" closes
  // only such a card; it never closes an outage that something believed reported.
  const wanEvents = c.events.filter((e) => e.kind === 'wan-down' || e.kind === 'wan-up');
  const believed = wanEvents.find((e) => !e.unverified);
  const routerDown = c.router?.wan === 'down';
  const believedDown = routerDown || (believed && believed.kind === 'wan-down');
  const newest = wanEvents[0];
  const liveDown = !believedDown && newest && newest.kind === 'wan-down' && newest.unverified ? newest : null;
  if (believedDown || liveDown) {
    const wan = believedDown ? (believed && believed.kind === 'wan-down' ? believed : null) : liveDown;
    // A card made from the live log never carries the sender's own sentence; it uses the app's own and says it is unverified.
    // Three different cards, three kinds of id: the live log alone, a believed event, and the router's own reading with no event.
    // A dated reading (the router is not being read now, so this is its last look) is not news about now: a yellow card, and its id comes from the day of the reading (the same id the red card had that day), so a card dismissed while red stays dismissed when it turns yellow, and it keeps its id over midnight.
    const dated = believedDown && !wan && Boolean(c.router?.wanAt) && c.router?.wanDated === true;
    const wanId = believedDown ? (wan ? `wan:event:${wan.ts}` : `wan:router:${dayKey(c.router?.wanAt || now)}`) : `wan:unverified:${wan.ts}`;
    out.push({ id: wanId, severity: believedDown && !dated ? 'alert' : 'warn', kind: 'wan-down', ts: wan?.ts || (dated ? c.router.wanAt : now), device: null,
      title: believedDown ? (dated ? "The router's internet link was down when it was last read" : 'The router has lost its internet link') : 'The live router log says the internet link is down (unverified)',
      detail: believedDown ? (wan?.detail || (c.router?.wanAt ? `The router's last reading, ${whenOf(c.router.wanAt, now)}, said its internet side was down.` : 'The router reports its internet side as down.')) : `This comes only from the live router log, which is unverified. ${c.router?.wan === 'up' ? (c.router.wanAt ? `The router's own reading, ${whenOf(c.router.wanAt, now)}, said the link was up.` : "The router's own reading says the link is up.") : 'Nothing else has reported it.'}` });
  }

  // A cable or port that connected slower than it should.
  const nic = c.pc?.nic;
  const want = (cfg.pc.expectedLinkMbps || 0) * 1e6;
  if (nic?.linkBps && want && nic.linkBps < want * 0.9) {
    out.push({ id: `slowlink:pc:${nic.linkBps}`, severity: 'warn', kind: 'slow-link', ts: now, device: 'd-pc',
      title: `${startName(houseNames(cfg.house).pc)}'s cable connected at ${fmtBits(nic.linkBps / 8)} instead of ${fmtBits(want / 8)}`,
      detail: 'That usually means the cable, the port, or a setting on the adapter. Nothing was changed.' });
  }
  if (nic && (nic.errorsRising || nic.discardsRising)) {
    out.push({ id: `nicerr:${dayKey(now)}`, severity: 'notice', kind: 'nic-errors', ts: now, device: 'd-pc',
      title: `${startName(houseNames(cfg.house).pc)}'s network adapter is reporting errors`, detail: `${nic.errors} errors and ${nic.discards} dropped packets so far, and the count is still going up.` });
  }

  // Somebody sending a lot out for a long time.
  const minMs = (cfg.alerts.heavyUploadMinutes || 5) * 60e3;
  for (const d of c.devices) {
    const since = c.heavySince?.get(d.id);
    if (!since || now - since < minMs) continue;
    const basis = c.heavyBasis?.get(d.id); // set when the check counted only the upload to the internet
    out.push({ id: `upload:${d.id}:${since}`, severity: 'info', kind: 'heavy-upload', ts: since, device: d.id,
      title: `${d.name} has been sending a lot out`,
      detail: `${basis ? 'Steady upload to the internet' : 'Steady upload'}, about ${fmtBits(basis ? basis.up : d.up)}, for ${Math.round((now - since) / 60e3)} minutes.${basis ? ' Traffic moving inside the house is not counted.' : ''}${d.topProgram ? ` ${d.topProgram} has the most connections open.` : ''}` });
  }

  // A reader that has gone quiet.
  for (const s of c.sources) {
    if (s.status !== 'error') continue;
    out.push({ id: `source:${s.id}`, severity: 'notice', kind: 'source', ts: s.since || now, device: null,
      title: s.by ? `${s.by[0].toUpperCase()}${s.by.slice(1)} has stopped sending the router's numbers` : `${s.label} has stopped reporting`, detail: s.note || 'No fresh numbers are arriving from it.' });
  }

  const rank = { alert: 0, warn: 1, notice: 2, info: 3 };
  const off = cfg.alerts.off || {}; // kinds switched off on the Alerts screen
  return out.filter((a) => !off[a.kind]).sort((a, b) => rank[a.severity] - rank[b.severity] || b.ts - a.ts);
}

export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
