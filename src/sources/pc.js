// The PC's own traffic: how fast the wired adapter is moving data, and which programs are talking to where.
// A small read-only PowerShell probe (pc-probe.ps1) prints JSON; this file turns it into the monitor's shapes.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { systemExe } from '../win-paths.js';
import { RateTracker, isPrivateIp, portLabel, normMac } from '../util.js';
import { makeErrorLog } from '../error-line.js';

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
const psDate = (s) => { const m = /Date\((\d+)\)/.exec(String(s || '')); return m ? Number(m[1]) : null; };

export function parseLinkSpeed(s) {
  const m = /([\d.]+)\s*([GMK]?)bps/i.exec(String(s || ''));
  if (!m) return null;
  return Number(m[1]) * ({ G: 1e9, M: 1e6, K: 1e3, '': 1 }[m[2].toUpperCase()] || 1);
}

const VIRTUAL = /vEthernet|Loopback|Bluetooth|VMware|VirtualBox|Hyper-V|TAP-|WireGuard|Tailscale/i;

/** Raw probe JSON -> tidy sample. Pure, so it is tested against output captured from the real PC. */
export function parseProbe(raw) {
  const procById = new Map(arr(raw.procs).map((p) => [p.Id, { name: p.ProcessName, desc: p.Description || null }]));
  const dns = new Map();
  for (const d of arr(raw.dns)) if (d.Data && d.Entry && !dns.has(d.Data)) dns.set(d.Data, d.Entry);
  const stats = new Map(arr(raw.stats).map((s) => [s.Name, s]));
  const addrs = new Map(arr(raw.addrs).map((a) => [a.InterfaceAlias, a.IPAddress]));
  // Every default route of an adapter, with its rank: the route's own part plus the adapter's. No rank when either part is not a number.
  const rank = (r) => (typeof r.RouteMetric === 'number' && typeof r.InterfaceMetric === 'number' && Number.isFinite(r.RouteMetric + r.InterfaceMetric) ? r.RouteMetric + r.InterfaceMetric : null);
  const routesOf = new Map();
  for (const r of arr(raw.routes)) routesOf.set(r.InterfaceAlias, [...(routesOf.get(r.InterfaceAlias) || []), { nextHop: r.NextHop, metric: rank(r) }]);
  const ranked = (list) => [...list].sort((a, b) => (a.metric === null) - (b.metric === null) || (a.metric ?? 0) - (b.metric ?? 0));
  const gateOf = (all) => { const list = all && (all.some((r) => r.nextHop !== '0.0.0.0') ? all.filter((r) => r.nextHop !== '0.0.0.0') : all); return gateWith(list); }; // an on-link route is no gateway when there is another
  const gateWith = (list) => (list && list.some((r) => r.metric !== null) ? ranked(list)[0] : list && list.at(-1)); // with no ranks, the last one, as before
  const adapters = arr(raw.adapters).map((a) => {
    const s = stats.get(a.Name) || {};
    // mac is for the monitor's memory only: it is how the monitor knows its own adapters, and it is never saved, logged or shown
    return {
      name: a.Name, desc: a.InterfaceDescription, mac: normMac(a.MacAddress), up: a.Status === 'Up', linkBps: parseLinkSpeed(a.LinkSpeed),
      ip: addrs.get(a.Name) || null, gateway: (gateOf(routesOf.get(a.Name)) || {}).nextHop || null,
      metric: (ranked(routesOf.get(a.Name) || []).find((r) => r.metric !== null) || {}).metric ?? null,
      hardware: typeof a.HardwareInterface === 'boolean' ? a.HardwareInterface : null, routes: routesOf.get(a.Name) || [], virtual: VIRTUAL.test(a.Name) || VIRTUAL.test(a.InterfaceDescription || ''),
      rxBytes: s.ReceivedBytes ?? null, txBytes: s.SentBytes ?? null,
      errors: (s.ReceivedPacketErrors || 0) + (s.OutboundPacketErrors || 0),
      discards: (s.ReceivedDiscardedPackets || 0) + (s.OutboundDiscardedPackets || 0),
    };
  });
  const own = (pid) => procById.get(pid) || { name: pid === 4 ? 'System' : pid === 0 ? 'Idle' : `pid ${pid}`, desc: null };
  const conns = arr(raw.tcp).map((c) => ({
    pid: c.OwningProcess, proc: own(c.OwningProcess).name, desc: own(c.OwningProcess).desc,
    local: c.LocalAddress, lport: c.LocalPort, remote: c.RemoteAddress, rport: c.RemotePort,
    host: dns.get(c.RemoteAddress) || null, since: psDate(c.CreationTime),
  }));
  const listeners = arr(raw.listen).filter((l) => !/^(127\.|::1$)/.test(l.LocalAddress))
    .map((l) => ({ pid: l.OwningProcess, proc: own(l.OwningProcess).name, port: l.LocalPort, addr: l.LocalAddress }));
  const self = raw.self && Number(raw.self.cpuMs) >= 0 ? { ws: Number(raw.self.ws) || 0, cpuMs: Number(raw.self.cpuMs) } : null;
  return { ts: raw.ts, host: raw.host || 'PC', adapters, conns, listeners, self };
}

/** The real adapters that are up: not virtual by name, and not a tunnel when the probe says which adapters are hardware. */
export function realAdapters(adapters) {
  const real = adapters.filter((a) => a.up && !a.virtual);
  return real.some((a) => a.hardware === true) ? real.filter((a) => a.hardware === true) : real;
}

/** The hardware addresses of this computer's real adapters, up or not (a switched-off Wi-Fi adapter still has its address): not virtual, and hardware when the probe says which are. */
export function ownAdapterMacs(adapters) {
  const real = adapters.filter((a) => !a.virtual);
  const hw = real.some((a) => a.hardware === true) ? real.filter((a) => a.hardware === true) : real;
  // An all-zero address, or one with the multicast bit set (the broadcast address too), belongs to no real adapter.
  return hw.map((a) => a.mac).filter((m) => m && m !== '00:00:00:00:00:00' && (parseInt(m.slice(0, 2), 16) & 1) === 0);
}

/** The named adapter; else the one Windows ranks first (lowest metric, none after any with one), ties to the one that has received the most. */
export function pickPrimary(adapters, preferred) {
  if (preferred) { const a = adapters.find((x) => x.name === preferred); if (a) return a; }
  const m = (a) => (typeof a.metric === 'number' ? a.metric : Infinity);
  const real = realAdapters(adapters).sort((a, b) => (m(a) === m(b) ? 0 : m(a) < m(b) ? -1 : 1) || (b.rxBytes || 0) - (a.rxBytes || 0));
  return real[0] || adapters.find((a) => a.up) || null;
}

/** Groups open connections by program, biggest talker first. */
export function groupPrograms(sample, resolve = () => null) {
  const by = new Map();
  for (const c of sample.conns) {
    const loop = c.remote === '127.0.0.1' || c.remote === '::1' || c.remote === c.local;
    if (loop) continue;
    let p = by.get(c.proc);
    if (!p) { p = { name: c.proc, desc: c.desc, conns: 0, outside: 0, inside: 0, remotes: new Map(), listening: [] }; by.set(c.proc, p); }
    p.conns++;
    const priv = isPrivateIp(c.remote);
    if (priv) p.inside++; else p.outside++;
    const host = c.host || resolve(c.remote) || c.remote;
    const key = `${host}|${c.rport}`;
    const r = p.remotes.get(key) || { host, ip: c.remote, port: c.rport, what: portLabel(c.rport), inside: priv, conns: 0, since: c.since };
    r.conns++; if (c.since && (!r.since || c.since < r.since)) r.since = c.since;
    p.remotes.set(key, r);
  }
  for (const l of sample.listeners) {
    const p = by.get(l.proc);
    if (p && !p.listening.includes(l.port)) p.listening.push(l.port);
  }
  return [...by.values()].map((p) => ({ ...p, remotes: [...p.remotes.values()].sort((a, b) => b.conns - a.conns).slice(0, 12) }))
    .sort((a, b) => b.conns - a.conns);
}

const RETRY_MS = 60e3; const RETRY_MAX_MS = 15 * 60e3; // a probe that stopped by itself is started again after a minute, then two, up to fifteen

export class PcSource {
  constructor({ adapter = null, intervalSec = 5, resolve, log = (line) => console.error(line), now = Date.now } = {}) {
    this.adapter = adapter; this.resolve = resolve; this.oneLine = makeErrorLog({ log, now });
    // The probe sleeps this many seconds between samples; 0 would not pause at all. Whole seconds, 1 to 3600, 5 when unreadable.
    const n = typeof intervalSec === 'string' && intervalSec.trim() !== '' ? Number(intervalSec) : typeof intervalSec === 'number' ? intervalSec : NaN;
    this.intervalSec = Number.isNaN(n) ? 5 : Math.min(3600, Math.max(1, Math.round(n)));
    this.rates = new RateTracker(); this.child = null; this.onSample = () => {}; this.onError = () => {};
    this.retry = null; this.retryMs = RETRY_MS;
  }
  /** Feed one probe line (used by start() and by tests). */
  ingest(raw) {
    const s = parseProbe(raw);
    const nic = pickPrimary(s.adapters, this.adapter);
    let down = null; let up = null;
    if (nic && nic.rxBytes != null) {
      down = this.rates.update(`rx:${nic.name}`, nic.rxBytes, s.ts); // kept per adapter, so a change of main adapter gives no false rate
      up = this.rates.update(`tx:${nic.name}`, nic.txBytes, s.ts);
    }
    const out = {
      ts: s.ts, host: s.host,
      nic: nic ? { name: nic.name, desc: nic.desc, linkBps: nic.linkBps, ip: nic.ip, gateway: nic.gateway, errors: nic.errors, discards: nic.discards, rxBytes: nic.rxBytes, txBytes: nic.txBytes } : null,
      downBps: down, upBps: up,
      routes: realAdapters(s.adapters).flatMap((a) => a.routes), // every real adapter's default routes, for finding the gateway
      programs: groupPrograms(s, this.resolve),
      listeners: s.listeners, self: s.self,
      adapterMacs: ownAdapterMacs(s.adapters), // for the monitor only; not part of nic, so it never reaches the page or the tools
    };
    this.onSample(out);
    return out;
  }
  start() {
    if (process.platform !== 'win32') throw new Error('The PC probe only runs on Windows.');
    const script = fileURLToPath(new URL('./pc-probe.ps1', import.meta.url));
    this.child = spawn(systemExe('powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-IntervalSec', String(this.intervalSec), '-ParentPid', String(process.pid)],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.watch(this.child);
  }
  /** Reads the program's output and listens to everything it can say. Apart from start() so a test can hand it a stand-in program. */
  watch(child) {
    // Every one of these stays for the life of the program, so a second error is never unhandled: it is said once in the log (at most a minute apart) and passed on plainly.
    const trouble = (e) => { this.oneLine('The PC probe', e, 'The monitor is going on.'); this.onError(new Error('The PC probe had a problem.')); };
    child.on('error', trouble);
    child.stdout.on('error', trouble); child.stderr.on('error', trouble);
    // The line reader passes its input's errors on as its own, so it needs one too, or the first error on the pipe would be thrown.
    const lines = createInterface({ input: child.stdout }); lines.on('error', trouble);
    lines.on('line', (line) => {
      if (!line.trim().startsWith('{')) return;
      let raw;
      try { raw = JSON.parse(line); } catch { this.onError(new Error('The adapter probe gave an answer that could not be read.')); return; } // the parse error's own words quote part of the line, which may hold a hardware address
      this.retryMs = RETRY_MS; // it is answering, so the next stop waits a minute again
      try { this.ingest(raw); } catch (e) { this.onError(e); }
    });
    child.stderr.on('data', (d) => this.onError(new Error(String(d).trim())));
    child.on('exit', (code) => {
      const mine = this.child === child; if (mine) this.child = null;
      this.onError(new Error(`The PC probe stopped (code ${code})`));
      if (mine) this.again(); // stop() lets go of the program first, so one stopped on purpose stays stopped
    });
  }
  /** Starts the probe again after it stopped by itself. It reads this computer only, so this asks nothing of the gateway or the router. */
  again() {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => { this.retry = null; if (this.child) return; try { this.start(); } catch (e) { this.onError(e); } }, this.retryMs);
    this.retry.unref?.();
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
  }
  stop() { clearTimeout(this.retry); this.retry = null; if (this.child) this.child.kill(); this.child = null; }
}
