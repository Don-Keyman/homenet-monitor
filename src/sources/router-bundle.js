// One small read-only script that asks the router for everything in one go, and the code that reads its answer.
// The same script is used two ways: The PC runs it over SSH, or the router runs it itself and posts the answer.
// It only reads (cat, nvram get, wl ... assoclist / sta_info). It changes nothing on the router.
import { normMac, isPrivateIp, portLabel } from '../util.js';
import { MAX_CLIENTS } from './router-http.js';
import { splitSections, parseLeases, parseArp, parseCustomClientList, parseConntrack, parseProcNetDev, parseRadios } from './router-parsers.js';

export const BUNDLE_SCRIPT = `
echo '##time'; date +%s
echo '##stat'; head -1 /proc/stat
echo '##mem'; head -5 /proc/meminfo
echo '##uptime'; cat /proc/uptime
echo '##wan'; nvram get wan0_state_t; nvram get wan0_ifname
echo '##netdev'; cat /proc/net/dev
echo '##leases'; cat /var/lib/misc/dnsmasq.leases 2>/dev/null
echo '##arp'; cat /proc/net/arp
echo '##names'; nvram get custom_clientlist
echo '##radios'; for n in 0 1 2 3; do echo "$n $(nvram get wl\${n}_ifname) $(nvram get wl\${n}_nband)"; done
echo '##wl'
for i in $(nvram get wl_ifnames); do
  echo "#if $i"
  for m in $(wl -i $i assoclist 2>/dev/null | awk '{print $2}'); do
    echo "#sta $m"
    wl -i $i sta_info $m 2>/dev/null | grep -E 'tx total bytes|rx data bytes|smoothed rssi|in network'
  done
done
echo '##conntrack'; head -c 300000 /proc/net/nf_conntrack 2>/dev/null
echo '##end'
`.trim();

/** "#if eth6" then "#sta AA:BB.." blocks with a few sta_info lines each. */
export function parseWlStations(text) {
  const out = []; let iface = null; let cur = null;
  for (const line of (text || '').split('\n')) {
    let m;
    if ((m = /^#if (\S+)/.exec(line))) { iface = m[1]; cur = null; continue; }
    if ((m = /^#sta (\S+)/.exec(line)) && normMac(m[1])) { cur = { mac: normMac(m[1]), iface, rssi: null, downBytes: null, upBytes: null, seconds: null }; out.push(cur); continue; }
    if (!cur) continue;
    // The router "transmits" to the device, so the router's tx is the device's download.
    if ((m = /tx total bytes:\s*(\d+)/.exec(line))) cur.downBytes = Number(m[1]);
    else if ((m = /rx data bytes:\s*(\d+)/.exec(line))) cur.upBytes = Number(m[1]);
    else if ((m = /smoothed rssi:\s*(-?\d+)/.exec(line))) cur.rssi = Number(m[1]);
    else if ((m = /in network (\d+) seconds/.exec(line))) cur.seconds = Number(m[1]);
  }
  return out;
}

export function parseCpuStat(text) {
  const n = (text || '').trim().split(/\s+/).slice(1).map(Number).filter((x) => !Number.isNaN(x));
  if (n.length < 4) return null;
  return { idle: n[3] + (n[4] || 0), total: n.reduce((a, b) => a + b, 0) };
}

/**
 * Turns the script's answer into what the Monitor wants.
 * @param {string} text  raw answer
 * @param {{bands?: object, prevCpu?: object, lanPrefix?: string}} ctx
 */
export function readBundle(text, ctx = {}) {
  const s = splitSections(text);
  if (!('time' in s) || !('arp' in s)) throw new Error('The router answered, but not with what was asked for.');
  const ts = Number((s.time || '').trim()) * 1000 || Date.now();
  // The router says which band each radio is on, so that wins over anything set by hand.
  const learned = parseRadios(s.radios || '');
  const bands = { ...(ctx.bands || {}), ...learned };
  const leases = new Map(parseLeases(s.leases || '').map((l) => [l.mac, l]));
  const names = parseCustomClientList(s.names || '');
  const arp = parseArp(s.arp || '');
  const stations = new Map(parseWlStations(s.wl || '').map((x) => [x.mac, x]));
  const wanIf = (s.wan || '').trim().split('\n')[1] || null;

  const flows = parseConntrack(s.conntrack || '');
  const talkByIp = new Map();
  for (const f of flows) {
    if (!f.outbound || !f.dport) continue;
    const m = talkByIp.get(f.src) || new Map();
    const key = `${f.dst}|${f.dport}`; const t = m.get(key) || { host: f.dst, what: portLabel(f.dport), n: 0 };
    t.n++; m.set(key, t); talkByIp.set(f.src, m);
  }

  const clients = new Map();
  const put = (mac, f) => clients.set(mac, { ...(clients.get(mac) || { mac }), ...f });
  for (const a of arp) {
    if (a.iface === wanIf || !isPrivateIp(a.ip)) continue; // the gateway side is not one of the router's own devices
    put(a.mac, { ip: a.ip, online: a.reachable, conn: 'Wired' });
  }
  for (const [mac, l] of leases) if (clients.has(mac) || stations.has(mac)) put(mac, { ip: l.ip, hostname: l.hostname });
  for (const [mac, st] of stations) put(mac, { online: true, conn: bands[st.iface] || 'Wi-Fi', rssi: st.rssi, downBytes: st.downBytes, upBytes: st.upBytes });
  for (const c of clients.values()) {
    if (names.has(c.mac)) c.name = names.get(c.mac);
    const talk = c.ip && talkByIp.get(c.ip);
    if (talk) c.talking = [...talk.values()].sort((a, b) => b.n - a.n).slice(0, 8).map(({ host, what }) => ({ host, what }));
  }

  const cpu = parseCpuStat(s.stat);
  let cpuPct = null;
  if (cpu && ctx.prevCpu && cpu.total > ctx.prevCpu.total) cpuPct = Math.round((1 - (cpu.idle - ctx.prevCpu.idle) / (cpu.total - ctx.prevCpu.total)) * 100);
  const kb = (k) => Number((new RegExp(`${k}:\\s+(\\d+)`).exec(s.mem || '') || [])[1]);
  const total = kb('MemTotal'); const free = kb('MemAvailable') || kb('MemFree');
  const up = Number((s.uptime || '').trim().split(/\s+/)[0]);
  const dev = parseProcNetDev(s.netdev || '');
  const wan = wanIf && dev[wanIf];
  const state = (s.wan || '').trim().split('\n')[0];
  const all = [...clients.values()];
  return {
    ts, clients: all.slice(0, MAX_CLIENTS), cpu, ...(all.length > MAX_CLIENTS ? { truncated: true } : {}),
    info: {
      cpuPct, memPct: total && free ? Math.round((1 - free / total) * 100) : null,
      uptimeDays: Number.isFinite(up) ? Math.floor(up / 86400) : null,
      wan: state === '2' ? 'up' : state ? 'down' : null,
      wanRxBytes: wan ? wan.rxBytes : null, wanTxBytes: wan ? wan.txBytes : null,
      ...(Object.keys(learned).length ? { bands: learned } : {}),
    },
  };
}
