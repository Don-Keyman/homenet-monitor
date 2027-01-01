// A made-up house that behaves like a real one, so the dashboard can be shaped before anything is installed.
// Every number here is invented. Rates are bytes per second; link speeds are bits per second.
// No Node-only imports: the preview page runs this file in the browser.
import { makeBrief, routerGap } from '../analyst.js';
import { mergeSettings, RULE_KINDS } from '../settings.js';
import { labelDevices } from '../device-names.js';
import { whatThen } from '../then.js';

/** Made-up answers to "What was wrong then?": three stories that take turns every ten minutes, so the page can show each kind. */
export function thenSample(at) {
  const MIN = 60e3; const m0 = Math.floor(at / MIN) * MIN; const story = Math.floor(at / (10 * MIN)) % 3;
  const mins = Array.from({ length: 11 }, (_, i) => m0 + (i - 5) * MIN);
  const hit = (i) => i >= 4 && i <= 6;
  const ping = mins.map((ts, i) => ({ ts, down: story === 1 && hit(i) ? 18 : 60, up: story === 1 && hit(i) ? 42 : 0 }));
  const pingms = mins.map((ts, i) => ({ ts, down: story === 0 && hit(i) ? 190 + i * 9 : 9, up: story === 0 && hit(i) ? 412 : 17 }));
  const internet = mins.map((ts, i) => ({ ts, down: (story === 0 ? 38 : 11) * 125000, up: (story === 0 && hit(i) ? 19 : 1.2) * 125000 }));
  const top = story === 0 ? [{ id: 'd-laptop', down: 2.1 * 125000, up: 17.5 * 125000 }, { id: 'd-tv', down: 24 * 125000, up: 0.4 * 125000 }] : [{ id: 'd-tv', down: 9 * 125000, up: 0.2 * 125000 }];
  const events = story === 2 ? [{ ts: m0 - MIN, title: 'iPad left the 6 GHz Wi-Fi and joined again' }, { ts: m0 + MIN, title: 'iPad left the 6 GHz Wi-Fi and joined again' }] : [];
  return { ...whatThen({ at, ping, pingms, internet, top, events, ranMin: 11 }), sample: true };
}

function hash(n) {
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d); n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}
/** Smooth repeatable noise in 0..1. */
/**
 * Made-up API credit use for the month so far, in the shape the real reader gives: one figure a day, and what each model cost,
 * the dearest first, with "Other" for what has no model. Every number here is invented. It is the same all day, so the sample page does not flicker.
 */
export function claudeUsageSample(now) {
  const d = new Date(now); const y = d.getFullYear(); const m = d.getMonth(); const today = d.getDate();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const days = [];
  for (let i = 1; i <= today; i++) {
    const r = hash(y * 372 + m * 31 + i); const busy = hash(y * 372 + m * 31 + i + 500) > 0.55;
    days.push({ day: i, usd: Math.round((busy ? 1.5 + r * 5.5 : r * 0.9) * 100) / 100 });
  }
  const used = Math.round(days.reduce((a, x) => a + x.usd, 0) * 100) / 100;
  const part = (f) => Math.round(used * f * 100) / 100;
  const by = [{ label: 'Claude Opus 5.5', usd: part(0.71) }, { label: 'Claude Haiku 5.5', usd: part(0.24) }];
  by.push({ label: 'Other', usd: Math.round((used - by[0].usd - by[1].usd) * 100) / 100 });
  return { sample: true, year: y, month: m + 1, daysInMonth, creditUsd: 100, usedUsd: used, days, by, tokens: { in: Math.round(used * 190000), out: Math.round(used * 21000) }, asOf: now };
}

/** A made-up internet report card for the sample page: the last 30 days of a steady line with two outages. */
export function lineReportSample(now) {
  const DAY = 86400e3;
  return { sample: true, from: now - 30 * DAY, to: now, watchedMin: 42810, spanMin: 43200, answered: 2567290, lost: 1430, upPct: 99.94, outages: 2, longest: { ts: now - 9 * DAY - 3 * 3600e3, seconds: 1020 }, strayLost: 290, slowMin: 38, worstMs: 412,
    strays: [[9.5, 1], [31.6, 2], [33.4, 1], [80, 1], [148.2, 3], [300.7, 1], [455, 1], [610.3, 2]].map(([h, lost]) => ({ ts: Math.floor((now - h * 3600e3) / 60e3) * 60e3, lost })),
    troubles: [[2.2 * 24, 'slow', 7, 180], [9 * 24 + 3, 'out', 1020], [13.4 * 24, 'slow', 22, 412], [21.3 * 24, 'out', 120], [26.1 * 24, 'slow', 9, 240]].map(([h, kind, n, worstMs]) => (kind === 'out' ? { ts: Math.floor((now - h * 3600e3) / 60e3) * 60e3, kind, seconds: n } : { ts: Math.floor((now - h * 3600e3) / 60e3) * 60e3, kind, minutes: n, worstMs })) };
}

/**
 * A made-up stream report card for the sample page: one session going and four evenings before it, one of them bumpy.
 * Every one was watched under the paired name "Living room". `watch` is the devices that name stands for: with the living room TV
 * among them, each hiccup the picture was asked for again at says what the router saw of its Wi-Fi.
 */
export function streamReportSample(now, watch = []) {
  const at = (h) => Math.floor((now - h * 3600e3) / 60e3) * 60e3;
  const tv = watch.includes('d-tv');
  const saw = (rssi, linkMbps, left) => (tv ? { wifi: [{ id: 'd-tv', rssi, signal: rssi >= -55 ? 'strong' : rssi >= -67 ? 'good' : rssi >= -75 ? 'fair' : 'weak', linkMbps, ...left }] } : {});
  const ran = (pc, usual) => ({ pc, own: 0.3, usual, high: pc - usual >= 20 });
  const hic = (h, kind, cause, busy, n = 1, lost = 0, seen = {}) => ({ ts: at(h), kind, n, busy, cause: tv && seen.wifi && cause === 'unknown' && (seen.wifi[0].left || seen.wifi[0].signal === 'weak') ? 'wifi' : cause, ...(cause === 'network' ? { lost, slow: false } : {}), ...seen });
  const row = (from, to, how, hiccups = []) => ({ start: at(from), end: to === null ? null : at(to), how, detail: true, more: 0, who: 'Living room', watch, hiccups });
  return { sample: true, sessions: [
    row(1.4, null, null, [hic(0.6, 'lost', 'unknown', ran(24, 19), 1, 0, saw(-52, 1201))]),
    row(27.5, 24.9, 'left'),
    row(51, 47.8, 'left', [hic(50.2, 'lost', 'network', ran(23, 21), 4, 12, saw(-54, 1201)), hic(49.1, 'lost', 'unknown', ran(20, 21), 1, 0, saw(-79, 216)), hic(48.6, 'lost', 'unknown', ran(22, 21), 2, 0, saw(-61, 864, { left: 'left', leftAt: at(48.6) - 9e3 })), hic(48.3, 'screen', 'pc', ran(91, 21))]),
    row(75.2, 74.1, 'lost', [hic(74.1, 'lost', 'network', ran(18, 17), 2, 31, saw(-58, 866))]),
    row(99.6, 97, 'left'),
    row(123.3, 121.9, 'host', [hic(122.6, 'send', 'pc', ran(64, 22))]),
  ] };
}

/** A made-up list of devices that keep dropping off Wi-Fi, for the sample page: the last 7 days. */
export function wifiDropsSample(now) {
  const at = (hours) => hours.map((h) => Math.floor((now - h * 3600e3) / 60e3) * 60e3);
  const row = (id, drops, hours) => ({ id, drops, last: at(hours)[0], times: at(hours) });
  return { sample: true, from: now - 7 * 86400e3, to: now, devices: [
    row('d-speaker', 14, [0.2, 0.3, 3.1, 21.5, 22, 26.4, 47, 50.2, 71.3, 98]), row('d-bell', 6, [5.5, 29.8, 30, 77.2, 120.4, 141]), row('d-plug', 3, [52.6, 100.1, 150.3]),
  ] };
}

function noise(seed, x) {
  const i = Math.floor(x); const f = x - i;
  const a = hash(seed * 7919 + i); const b = hash(seed * 7919 + i + 1);
  return a + (b - a) * f * f * (3 - 2 * f);
}
const MB = 125000; // one megabit per second, in bytes per second

// What each kind of activity looks like over time: (seed, seconds) -> [down, up] in bytes/sec.
const PROFILES = {
  stream: (s, t, mbps) => {
    const on = noise(s + 1, t / 1500) > 0.42 ? 1 : 0;
    const chunk = 0.55 + 0.9 * Math.pow(noise(s + 2, t / 9), 2);
    return [on * mbps * MB * chunk + 4e3, on * mbps * MB * 0.02 + 1e3];
  },
  browse: (s, t, peak) => {
    const burst = Math.pow(noise(s + 3, t / 14), 5);
    return [burst * peak * MB + 3e3 * noise(s, t / 5), burst * peak * MB * 0.08 + 1.5e3];
  },
  call: (s, t) => {
    const on = noise(s + 4, t / 1300) > 0.4 ? 1 : 0;
    return [on * (2.2 + noise(s, t / 6)) * MB + 5e3, on * (1.8 + 0.8 * noise(s + 9, t / 6)) * MB + 3e3];
  },
  game: (s, t) => {
    const patch = noise(s + 5, t / 2600) > 0.7 ? 1 : 0;
    return [patch * (60 + 30 * noise(s, t / 20)) * MB + (0.9 + 0.5 * noise(s + 1, t / 4)) * MB, 0.35 * MB + 0.2 * MB * noise(s + 2, t / 4)];
  },
  camera: (s, t) => [6e3 + 4e3 * noise(s, t / 7), (1.1 + 0.5 * Math.pow(noise(s + 6, t / 40), 3) * 3) * MB],
  idle: (s, t) => [1.2e3 + 9e3 * Math.pow(noise(s, t / 30), 6), 600 + 3e3 * Math.pow(noise(s + 1, t / 30), 6)],
  pc: (s, t) => {
    const backup = noise(s + 7, t / 2100) > 0.36 ? 1 : 0;
    const burst = Math.pow(noise(s + 3, t / 16), 4);
    return [burst * 46 * MB + 0.6 * MB * noise(s, t / 8) + 8e3, backup * (36 + 5 * noise(s + 8, t / 11)) * MB + burst * 2 * MB + 6e3];
  },
};

const HOUR = 3600e3;
const DEVICES = [
  { id: 'd-tv', name: 'Living room TV', kind: 'tv', floor: 'up', via: 'router', conn: '5 GHz', rssi: -52, ip: '192.168.50.21', mac: '02:5e:10:00:a1:21', p: ['stream', 21], age: 400, talking: [['Netflix (nflxvideo.net)', 'secure web'], ['Amazon cloud (amazonaws.com)', 'secure web']] },
  { id: 'd-ipad', name: 'iPad', kind: 'tablet', floor: 'up', via: 'router', conn: '6 GHz', rssi: -47, ip: '192.168.50.34', mac: '02:5e:10:00:a1:34', priv: true, p: ['stream', 5], age: 380, talking: [['Google (1e100.net)', 'secure web'], ['Apple (apple.com)', 'secure web'], ['203.0.113.80', 'secure web']] },
  { id: 'd-iphone', name: 'iPhone', kind: 'phone', floor: 'up', via: 'router', conn: '6 GHz', rssi: -58, ip: '192.168.50.35', mac: '02:5e:10:00:a1:35', priv: true, p: ['browse', 9], age: 400, talking: [['Apple (apple.com)', 'secure web'], ['Meta (fbcdn.net)', 'secure web'], ['Apple (apple.com)', 'port 5223']] },
  { id: 'd-laptop', name: 'Work laptop', kind: 'laptop', floor: 'up', via: 'router', conn: '6 GHz', rssi: -61, ip: '192.168.50.40', mac: '02:5e:10:00:a1:40', p: ['call'], age: 210, talking: [['Zoom (zoom.us)', 'port 8801'], ['Microsoft (office.com)', 'secure web'], ['Amazon cloud (amazonaws.com)', 'secure web']] },
  { id: 'd-ps', name: 'PlayStation', kind: 'console', floor: 'up', via: 'router', conn: 'Wired', rssi: null, ip: '192.168.50.12', mac: '02:5e:10:00:a1:12', p: ['game'], age: 390, talking: [['PlayStation (playstation.net)', 'secure web'], ['Akamai delivery network (akamaitechnologies.com)', 'web']] },
  { id: 'd-speaker', name: 'Bedroom speaker', kind: 'speaker', floor: 'up', via: 'router', conn: '2.4 GHz', rssi: -72, ip: '192.168.50.51', mac: '02:5e:10:00:a1:51', p: ['idle'], age: 300, talking: [['Spotify (spotify.com)', 'secure web'], ['Amazon cloud (amazonaws.com)', 'secure web']] },
  { id: 'd-thermo', name: 'Thermostat', kind: 'iot', floor: 'up', via: 'router', conn: '2.4 GHz', rssi: -64, ip: '192.168.50.52', mac: '02:5e:10:00:a1:52', p: ['idle'], age: 400, talking: [['Google (1e100.net)', 'secure web']] },
  { id: 'd-bell', name: 'Doorbell camera', kind: 'camera', floor: 'up', via: 'router', conn: '2.4 GHz', rssi: -69, ip: '192.168.50.53', mac: '02:5e:10:00:a1:53', p: ['camera'], age: 350, talking: [['Amazon cloud (amazonaws.com)', 'secure web']] },
  { id: 'd-printer', name: 'Printer', kind: 'printer', floor: 'up', via: 'router', conn: '2.4 GHz', rssi: -66, ip: '192.168.50.60', mac: '02:5e:10:00:a1:60', p: ['idle'], age: 400, offline: true, talking: [] },
  { id: 'd-new', name: 'Unnamed device', kind: 'unknown', floor: 'up', via: 'router', conn: '5 GHz', rssi: -63, ip: '192.168.50.97', mac: '06:3a:c4:00:00:97', priv: true, p: ['browse', 4], fresh: 41, talking: [['Apple (apple.com)', 'secure web'], ['198.51.100.23', 'secure web']] },
  { id: 'd-pc', name: 'PC', kind: 'pc', floor: 'down', via: 'gateway', conn: 'Wired', rssi: null, ip: '192.168.1.67', mac: '02:5e:10:00:b2:67', p: ['pc'], age: 400, link: 2.5e9, talking: [['onedrive.live.com', 'secure web'], ['googlevideo.com', 'secure web'], ['github.com', 'secure web']] },
  { id: 'd-ktv', name: 'Kitchen TV', kind: 'tv', floor: 'down', via: 'gateway', conn: '5 GHz', rssi: -55, ip: '192.168.1.80', mac: '02:5e:10:00:b2:80', p: ['stream', 7], age: 400, talking: [] },
  { id: 'd-ipad2', name: 'iPad', kind: 'tablet', floor: 'down', via: 'gateway', conn: '5 GHz', rssi: -68, ip: '192.168.1.84', mac: '02:00:00:00:b2:84', priv: true, p: ['browse', 3], age: 95, talking: [] },
  { id: 'd-plug', name: 'Espressif Inc', kind: 'iot', floor: 'up', via: 'router', conn: '2.4 GHz', rssi: -71, ip: '192.168.50.54', mac: '02:00:00:00:a1:54', p: ['idle'], age: 60, talking: [['Amazon cloud (amazonaws.com)', 'secure web']] },
  { id: 'd-vac', name: 'Robot vacuum', kind: 'iot', floor: 'down', via: 'gateway', conn: '2.4 GHz', rssi: -70, ip: '192.168.1.91', mac: '02:5e:10:00:b2:91', p: ['idle'], age: 120, talking: [] },
];

const PROGRAMS = [
  { name: 'OneDrive', label: 'OneDrive', desc: 'Microsoft OneDrive file sync', conns: 9, remotes: [['onedrive.live.com', 443, 5], ['storage.live.com', 443, 3], ['login.microsoftonline.com', 443, 1]], listening: [] },
  { name: 'chrome', label: 'Chrome', desc: 'Google Chrome', conns: 23, remotes: [['googlevideo.com', 443, 6], ['github.com', 443, 4], ['youtube.com', 443, 3], ['claude.ai', 443, 2], ['mtalk.google.com', 5228, 1]], listening: [] },
  { name: 'steam', label: 'Steam', desc: 'Steam client', conns: 6, remotes: [['steampowered.com', 443, 3], ['steamcontent.com', 443, 2], ['steamserver.net', 27021, 1]], listening: [27036] },
  { name: 'Discord', label: 'Discord', desc: 'Discord', conns: 4, remotes: [['gateway.discord.gg', 443, 2], ['discord.media', 443, 2]], listening: [] },
  { name: 'svchost', label: 'Windows services', desc: 'Windows Update, time sync and other system services', conns: 7, remotes: [['windowsupdate.com', 443, 3], ['microsoft.com', 443, 3], ['time.windows.com', 123, 1]], listening: [135, 5040] },
  { name: 'claude', label: 'Claude', desc: 'Claude desktop app', conns: 3, remotes: [['claude.ai', 443, 2], ['anthropic.com', 443, 1]], listening: [] },
  { name: 'node', label: 'This monitor', desc: 'The network monitor itself, serving this page to your devices', conns: 2, remotes: [['192.168.1.254', 80, 1], ['192.168.50.1', 443, 1]], inside: true, listening: [8787] },
];
const WHAT = { 443: 'secure web', 5228: 'Google push', 123: 'time sync', 27021: 'Steam', 80: 'web', 27036: 'Steam streaming', 135: 'Windows networking', 5040: 'Windows networking', 8787: 'this dashboard' };

// Things that happened before you opened the page: [minutes ago, source, kind, severity, title, detail, device id]
const PAST = [
  [2, 'router', 'wifi-join', 'info', 'iPad joined 6 GHz Wi-Fi, strong signal', 'It moved over from 5 GHz. The router steered it to the faster band.', 'd-ipad'],
  [7, 'pc', 'program', 'info', 'OneDrive on the PC started a large upload', 'About 36 Mbps going out since then.', 'd-pc'],
  [12, 'router', 'wifi-leave', 'notice', 'Bedroom speaker dropped off 2.4 GHz Wi-Fi and came back', 'Three short drops in ten minutes. Its signal is only fair.', 'd-speaker', 3],
  [26, 'router', 'login-fail', 'warn', 'Someone outside tried to sign in to the router 15 times and failed', 'From one address on the internet over two minutes. The router blocked them. This is common background noise, but it means the sign-in page can be reached from outside.', null, 15],
  [35, 'syslog', 'wifi-join', 'info', 'Work laptop joined 6 GHz Wi-Fi again', 'Heard in the router\'s live log.', 'd-laptop', 1, true],
  [41, 'router', 'new-device', 'notice', 'A device I have not seen before joined 5 GHz Wi-Fi', 'It uses a private Wi-Fi address, like a phone or tablet does by default.', 'd-new'],
  [58, 'gateway', 'port-up', 'info', 'The cable from the gateway to the Wi-Fi router is linked at 5 Gbps', 'Same speed as every check today.', null],
  [73, 'router', 'dhcp', 'info', 'Work laptop was given its address again', 'Routine renewal.', 'd-laptop'],
  [96, 'router', 'fw-drop', 'info', 'The router turned away 212 unsolicited connection attempts from the internet', 'Normal background scanning. Nothing got through.', null, 212],
  [131, 'router', 'wifi-join', 'info', 'Work laptop joined 6 GHz Wi-Fi, good signal', '', 'd-laptop'],
  [164, 'pc', 'listener', 'info', 'Steam on the PC started listening for other devices in the house', 'Port 27036, used for streaming games to other rooms.', 'd-pc'],
  [205, 'router', 'firmware', 'info', 'The router checked for new firmware and found none', '', null],
  [322, 'router', 'wifi-channel', 'info', 'The router moved its 5 GHz Wi-Fi to a quieter channel', 'It does this by itself when a neighbour gets noisy.', null],
  [480, 'gateway', 'wan-up', 'info', 'Internet connection checked: up all night', '', null],
];
// Small things that keep happening while you watch.
const LIVE = [
  ['router', 'dhcp', 'info', 'Thermostat was given its address again', 'Routine renewal.', 'd-thermo'],
  ['router', 'wifi-steer', 'info', 'The router moved iPhone to a stronger Wi-Fi band', '', 'd-iphone'],
  ['router', 'fw-drop', 'info', 'The router turned away a few unsolicited connection attempts', 'Normal background scanning.', null],
  ['pc', 'program', 'info', 'Chrome on the PC opened a connection to github.com', '', 'd-pc'],
  ['router', 'wifi-join', 'info', 'iPhone joined 6 GHz Wi-Fi, good signal', '', 'd-iphone'],
  ['gateway', 'wifi-join', 'info', 'Robot vacuum reconnected to the gateway Wi-Fi', '', 'd-vac'],
];

const SIGNAL = (r) => (r == null ? null : r >= -55 ? 'strong' : r >= -67 ? 'good' : r >= -75 ? 'fair' : 'weak');

export function createDemo({ start = Date.now() } = {}) {
  const acked = new Set(); const names = new Map(); const kinds = new Map();
  const watch = new Set(['d-tv']); // the sample house watches its stream on the living room TV
  const KIND_OK = ['phone', 'tablet', 'laptop', 'pc', 'tv', 'console', 'speaker', 'camera', 'printer', 'iot'];
  const BASE = { rules: Object.fromEntries(RULE_KINDS.map((k) => [k, true])), heavyUploadMbps: 20, heavyUploadMinutes: 5, staleSec: 90, expectedLinkMbps: 2500 };
  let settings = mergeSettings(BASE, {});
  const seedOf = (d) => DEVICES.indexOf(d) * 31 + 7;
  const rate = (d, tMs) => {
    if (d.offline) return [0, 0];
    if (d.fresh && tMs < start - d.fresh * 60e3) return [0, 0];
    const [kind, arg] = d.p;
    return PROFILES[kind](seedOf(d), tMs / 1000, arg);
  };
  const sumRate = (list, tMs) => list.reduce((acc, d) => { const r = rate(d, tMs); acc[0] += r[0]; acc[1] += r[1]; return acc; }, [0, 0]);
  const groups = {
    internet: DEVICES,
    pc: DEVICES.filter((d) => d.id === 'd-pc'),
    router: DEVICES.filter((d) => d.via === 'router'),
    gwwifi: DEVICES.filter((d) => d.via === 'gateway' && d.conn !== 'Wired'),
  };
  let dayCache = { key: null, per: null };
  function today(now) {
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    const key = Math.floor(now / 60e3);
    if (dayCache.key === key) return dayCache.per;
    const per = new Map(DEVICES.map((d) => [d.id, [0, 0]]));
    const step = 180e3;
    for (let t = midnight.getTime(); t < now; t += step) {
      const hour = new Date(t).getHours() + new Date(t).getMinutes() / 60;
      const awake = hour < 6.5 ? 0.02 : hour < 9 ? 0.15 : 0.3; // the house is quiet overnight, and nobody streams all day
      for (const d of DEVICES) {
        const r = rate(d, t); const acc = per.get(d.id);
        const k = d.kind === 'camera' || d.kind === 'iot' ? 1 : awake;
        acc[0] += r[0] * k * step / 1000; acc[1] += r[1] * k * step / 1000;
      }
    }
    dayCache = { key, per };
    return per;
  }

  // The router counts traffic for each radio, for its cabled ports as one figure, and for its internet port.
  // The sample has two 6 GHz radios, as the real model does: the work laptop sits on the second.
  function routerGroups(devices, links) {
    const on = (pick) => devices.filter((d) => d.via === 'router' && d.online && d.hasRate && pick(d)).reduce((a, d) => [a[0] + d.down, a[1] + d.up], [0, 0]);
    const g = (id, band, r) => ({ id, band, down: Math.round(r[0]), up: Math.round(r[1]) });
    const router = links.find((l) => l.id === 'router');
    const wifi = on(() => true);
    return [
      g('wl0', '2.4 GHz', on((d) => d.conn === '2.4 GHz')),
      g('wl1', '5 GHz', on((d) => d.conn === '5 GHz')),
      g('wl2', '6 GHz', on((d) => d.conn === '6 GHz' && d.id !== 'd-laptop')),
      g('wl3', '6 GHz', on((d) => d.id === 'd-laptop')),
      g('wired', null, [Math.max(0, router.down - wifi[0]), Math.max(0, router.up - wifi[1])]),
      g('internet', null, [router.down, router.up]),
    ];
  }

  function snapshot(now = Date.now(), boxes = 2) {
    const STEP = 10e3; const N = 180;
    const end = Math.floor(now / STEP) * STEP;
    const hist = {}; for (const g of Object.keys(groups)) hist[g] = { down: [], up: [] };
    // The sample house has a game stream from the PC to a device on the router, about 50 Mbps, going through the gateway. It is not internet traffic.
    // It is most of what the PC sends, so the figure follows the PC's own upload.
    const pcRaw = DEVICES.find((d) => d.id === 'd-pc');
    const insideAt = (t) => Math.round(0.85 * rate(pcRaw, t)[1]);
    hist.inside = { down: [], up: [] };
    for (let i = N - 1; i >= 0; i--) {
      const t = end - i * STEP;
      for (const g of Object.keys(groups)) { const r = sumRate(groups[g], t); hist[g].down.push(Math.round(r[0])); hist[g].up.push(Math.round(r[1])); }
      hist.inside.down.push(insideAt(t)); hist.inside.up.push(0);
      hist.internet.up[hist.internet.up.length - 1] = Math.max(0, hist.internet.up[hist.internet.up.length - 1] - insideAt(t)); // the internet figure does not count it
    }
    const inside = insideAt(now);
    const per = today(now);
    const devices = DEVICES.map((d) => {
      const [down, up] = rate(d, now);
      const spark = []; for (let i = 29; i >= 0; i--) { const r = rate(d, now - i * 10e3); spark.push(Math.round(r[0] + r[1])); }
      const firstSeen = d.fresh ? start - d.fresh * 60e3 : start - d.age * 24 * HOUR;
      const day = per.get(d.id);
      // The real router keeps no byte count for a device cabled into it, so the sample does not pretend to have one.
      const measured = !(d.via === 'router' && d.conn === 'Wired');
      return {
        id: d.id, mac: d.mac, name: names.get(d.id) || d.name, listed: d.name, named: names.has(d.id), kind: kinds.get(d.id) || d.kind, floor: d.floor, via: d.via, conn: d.conn,
        rssi: d.rssi, signal: SIGNAL(d.rssi), ip: d.ip, online: !d.offline, hasRate: measured, down: measured ? Math.round(down) : 0, up: measured ? Math.round(up) : 0,
        todayDown: measured ? Math.round(day[0]) : null, todayUp: measured ? Math.round(day[1]) : null, spark: measured ? spark : [], firstSeen,
        lastSeen: d.offline ? start - 19 * HOUR : now, isNew: !!d.fresh && !names.has(d.id) && !acked.has('a-new'),
        privateMac: !!d.priv, linkBps: d.link || null,
        talking: d.talking.map(([host, what]) => ({ host, what })),
      };
    });
    const labels = labelDevices(devices); // twins get their numbers and the unnamed are marked, as in the real monitor
    const link = (id, label, linkBps, note) => {
      const h = hist[id]; const [down, up] = sumRate(groups[id], now);
      return { id, label, linkBps, note, down: Math.round(down), up: Math.round(up), spark: h.down.slice(-30), sparkUp: h.up.slice(-30) };
    };
    const links = [
      { ...link('internet', 'Internet', null, 'The line into the gateway'), measured: true },
      link('pc', 'Gateway to the PC', 2.5e9, 'Cable, linked at 2.5 Gbps'),
      link('router', 'Gateway to the Wi-Fi router', 5e9, 'Cable, linked at 5 Gbps'),
      link('gwwifi', 'Gateway Wi-Fi', null, 'Devices on the gateway\'s own Wi-Fi'),
    ];
    // The stream goes in at the PC's port (already in the PC's upload) and out at the router's port, so both ports count it; the internet figure does not.
    links[0].up = Math.max(0, links[0].up - inside); links[2].down += inside;
    const mins = (now - start) / 60e3;
    const events = PAST.map((e, i) => ({ id: 'p' + i, ts: start - e[0] * 60e3, source: e[1], kind: e[2], severity: e[3], title: e[4], detail: e[5], device: e[6] || null, count: e[7] || 1, ...(e[8] === true ? { unverified: true } : {}) }));
    for (let k = 1; k <= Math.floor(mins / 0.75) && k < 200; k++) {
      if (hash(k * 101) > 0.55) continue;
      const e = LIVE[Math.floor(hash(k * 211) * LIVE.length)];
      events.push({ id: 'l' + k, ts: start + k * 45e3, source: e[0], kind: e[1], severity: e[2], title: e[3], detail: e[4], device: e[5], count: 1 });
    }
    events.sort((a, b) => b.ts - a.ts);
    for (const e of events) { const as = e.device && (names.get(e.device) || (labels.get(e.device) || {}).to); if (as) { const d = DEVICES.find((x) => x.id === e.device); e.title = e.title.split(d.name).join(as); } }

    const pcDev = devices.find((d) => d.id === 'd-pc');
    const newDev = devices.find((d) => d.id === 'd-new');
    const alerts = [
      { id: 'a-login', severity: 'warn', kind: 'login-fail', ts: start - 26 * 60e3, title: 'Someone outside tried to sign in to the router 15 times and failed',
        detail: 'The router blocked them. It is worth turning off sign-in from the internet in the router\'s settings if you do not use it.', device: null },
      { id: 'a-new', severity: 'notice', kind: 'new-device', ts: newDev.firstSeen, title: `${newDev.name === 'Unnamed device' ? 'A new device' : newDev.name} joined the router's Wi-Fi 41 minutes before you opened this`,
        detail: 'If it is yours, give it a name and it will be treated as known.', device: 'd-new' },
    ];
    if (pcDev.up > settings.heavyUploadMbps * MB) alerts.push({ id: 'a-up', severity: 'info', kind: 'heavy-upload', ts: start - 7 * 60e3, title: 'The PC has been sending a lot out', detail: `Steady upload, about ${Math.round(pcDev.up / MB)} Mbps. OneDrive has the most connections open.`, device: 'd-pc' });
    for (let i = alerts.length - 1; i >= 0; i--) if (!settings.rules[alerts[i].kind]) alerts.splice(i, 1);
    for (const a of alerts) a.acked = acked.has(a.id) || (a.id === 'a-new' && names.has('d-new'));

    const programs = PROGRAMS.map((p) => {
      const wob = Math.round(2 * noise(p.conns, now / 20e3));
      const remotes = p.remotes.map(([host, port, conns]) => ({ host, port, what: WHAT[port] || `port ${port}`, conns, inside: !!p.inside }));
      return { name: p.name, label: p.label, desc: p.desc, conns: p.conns + wob, outside: p.inside ? 0 : p.conns + wob, inside: p.inside ? p.conns : 0, remotes, listening: p.listening.map((port) => ({ port, what: WHAT[port] || `port ${port}` })) };
    }).sort((a, b) => b.conns - a.conns);

    const net = hist.internet;
    const peakDown = Math.max(...net.down); const peakAt = end - (N - 1 - net.down.indexOf(peakDown)) * STEP;
    const tot = [...per.values()].reduce((a, v) => [a[0] + v[0], a[1] + v[1]], [0, 0]);
    const snap = {
      ts: now, mode: 'demo', title: 'Home network', floors: { up: 'on the router', down: 'on the gateway' },
      sources: [
        { id: 'pc', label: 'PC', status: 'sample', note: 'Adapter speed and program connections' },
        { id: 'gateway', label: 'Gateway', status: 'sample', note: 'Per-port and Wi-Fi counters from its status page' },
        { id: 'router', label: 'Wi-Fi router', status: 'sample', note: 'Devices, signal, per-device traffic and logs' },
      ],
      links, history: { stepSec: STEP / 1000, end, series: hist }, devices, programs,
      pc: { nic: { name: 'Ethernet', linkBps: 2.5e9, errors: 0, discards: 0 }, down: pcDev.down, up: pcDev.up },
      // What the gateway's status page gives for its four cabled ports.
      gatewayPorts: [
        { name: 'Port 1', up: true, linkMbps: 2500, role: 'pc' },
        { name: 'Port 2', up: true, linkMbps: 5000, role: 'router' },
        { name: 'Port 3', up: true, linkMbps: 100, role: null, holds: ['Office printer'], more: 0 },
        { name: 'Port 4', up: false, linkMbps: null, role: null },
      ],
      router: { model: 'ASUS GT-BE98 Pro', reportedModel: 'GT-BE98_PRO', firmware: '3.0.0.6.102_00000', cpuPct: Math.round(6 + 9 * noise(3, now / 30e3)), memPct: 41, uptimeDays: 12, wan: 'up',
        bands: { wl0: '2.4 GHz', wl1: '5 GHz', wl2: '6 GHz', wl3: '6 GHz' }, groups: routerGroups(devices, links),
        // Two ways work in the sample house; the rest are off, as in a house that has set up nothing else.
        ways: [
          { id: 'log', state: 'ok', note: 'Read a saved router log', lastAt: start - 3 * 60e3 },
          { id: 'web', state: 'ok', note: 'Signed in to the router\'s admin page', lastAt: now - 20e3 },
          { id: 'syslog', state: 'off', note: 'Not switched on', lastAt: null },
          { id: 'push', state: 'off', note: 'Not switched on', lastAt: null },
          { id: 'ssh', state: 'off', note: 'Not switched on', lastAt: null },
        ] },
      self: { since: start - 3 * 86400e3, memBytes: 262e6, appBytes: 74e6, readerBytes: 188e6, cpuPct: 0.3 + 0.2 * noise(4, now / 30e3), cores: 8, diskBytes: 96e6, keepDays: 30, days: 27 },
      events, alerts, settings: { ...settings, rules: { ...settings.rules } },
      totals: { todayDown: Math.round(tot[0]), todayUp: Math.max(0, Math.round(tot[1] - 0.85 * per.get('d-pc')[1])), todayInside: Math.round(0.85 * per.get('d-pc')[1]), peakDown, peakAt, counted: 'internet' },
      internet: { measured: true, upWorkedOut: true, inside: { known: true, rate: inside, from: 'pc', to: 'router' } },
      claudeUsage: claudeUsageSample(now), lineReport: lineReportSample(now), wifiDrops: wifiDropsSample(now), streamReport: streamReportSample(now, [...watch]), watch: [...watch],
    };
    if (boxes === 1) oneBox(snap);
    snap.routerGap = routerGap(snap);
    snap.brief = makeBrief(snap);
    return snap;
  }

  // The same house as a stranger's might be: one box, a router of a make the monitor has no reader for. Only this computer
  // is measured there, so everything a gateway or a router reader would have given is taken out, never shown as zero.
  function oneBox(snap) {
    const pc = snap.devices.find((d) => d.id === 'd-pc'); const h = snap.history.series.pc; const day = today(snap.ts).get('d-pc');
    const off = { down: 0, up: 0, known: false, linkBps: null, spark: [], sparkUp: [] };
    const peakDown = Math.max(...h.down);
    Object.assign(pc, { floor: 'up', via: 'router', ip: '192.168.50.67' });
    snap.programs.forEach((p) => { p.remotes = p.remotes.filter((r) => r.port !== 80); }); // no gateway to ask in this house
    Object.assign(snap, {
      boxes: 1, parts: { pc: 'on', gateway: 'none', router: 'unread' }, devices: [pc], gatewayPorts: [], internet: undefined, claudeUsage: undefined, lineReport: undefined, wifiDrops: undefined, streamReport: undefined,
      links: [{ id: 'internet', label: 'Internet', ...off }, { ...snap.links.find((l) => l.id === 'pc'), label: 'Router to the PC' }, { id: 'router', label: 'Router', ...off }],
      history: { ...snap.history, series: { pc: h } },
      sources: [snap.sources[0], { id: 'router', label: 'Router', status: 'off', note: 'A make the monitor cannot read yet, so only this computer is measured' }],
      router: { model: 'Another make', listing: false, lastLook: null, ways: snap.router.ways.map((w) => ({ ...w, state: 'off', note: 'Not switched on', lastAt: null })) },
      events: snap.events.filter((e) => e.source === 'pc'), alerts: snap.alerts.filter((a) => a.device === 'd-pc'),
      totals: { todayDown: Math.round(day[0]), todayUp: Math.round(day[1]), todayInside: 0, peakDown, peakAt: snap.history.end - (h.down.length - 1 - h.down.indexOf(peakDown)) * snap.history.stepSec * 1000, counted: 'pc' },
    });
  }

  /** A made-up past for the longer chart ranges, in the same shape the live app answers with. */
  function history(link, hours, now = Date.now()) {
    const group = groups[link]; if (!group) return { link, hours, bucketSec: 0, unit: 'bytes per second', points: [] };
    const span = hours * HOUR; const size = Math.max(10e3, Math.ceil(span / 120 / 10e3) * 10e3);
    const end = Math.floor(now / size) * size; const points = [];
    const quiet = (t) => { // the house sleeps at night and is half empty by day; the last half hour matches the live chart
      const d = new Date(t); const h = d.getHours() + d.getMinutes() / 60;
      const day = h < 6 ? 0.04 : h < 8 ? 0.04 + (h - 6) * 0.2 : h < 17 ? 0.45 : h < 18.5 ? 0.45 + (h - 17) * 0.36 : h < 23 ? 1 : 1 - (h - 23) * 0.96;
      const recent = Math.max(0, Math.min(1, 1 - (now - t - 30 * 60e3) / (30 * 60e3)));
      return Math.max(day, recent);
    };
    for (let t = end - Math.floor(span / size) * size; t <= end; t += size) {
      let down = 0; let up = 0; let peakDown = 0; let peakUp = 0; const n = 6;
      for (let k = 0; k < n; k++) {
        const at = t + (k / n) * size; let r = [0, 0];
        for (const d of group) { const x = rate(d, at); const q = d.kind === 'camera' || d.kind === 'iot' ? 1 : quiet(at); r[0] += x[0] * q; r[1] += x[1] * q; }
        down += r[0]; up += r[1]; peakDown = Math.max(peakDown, r[0]); peakUp = Math.max(peakUp, r[1]);
      }
      points.push({ at: new Date(t).toISOString(), in_avg: Math.round(down / n), out_avg: Math.round(up / n), in_peak: Math.round(peakDown), out_peak: Math.round(peakUp) });
    }
    return { link, hours, bucketSec: size / 1000, unit: 'bytes per second', points };
  }

  // How busy the house is at a given time of day. The last half hour before `now` matches the live chart.
  const quietAt = (t, now) => {
    const d = new Date(t); const h = d.getHours() + d.getMinutes() / 60;
    const day = h < 6 ? 0.04 : h < 8 ? 0.04 + (h - 6) * 0.2 : h < 17 ? 0.45 : h < 18.5 ? 0.45 + (h - 17) * 0.36 : h < 23 ? 1 : 1 - (h - 23) * 0.96;
    return Math.max(day, Math.max(0, Math.min(1, 1 - (now - t - 30 * 60e3) / (30 * 60e3))));
  };

  /** One device's made-up past, in the shape the live app answers with. */
  function device(id, hours, now = Date.now()) {
    const d = DEVICES.find((x) => x.id === id);
    const measured = d && !(d.via === 'router' && d.conn === 'Wired');
    if (!d || !measured) return { id, hours, bucketSec: 0, unit: 'bytes per second', points: [], days: [], events: [] };
    const always = d.kind === 'camera' || d.kind === 'iot';
    const span = hours * HOUR; const size = Math.max(60e3, Math.ceil(span / 120 / 60e3) * 60e3);
    const end = Math.floor(now / size) * size; const points = [];
    for (let t = end - Math.floor(span / size) * size; t <= end; t += size) {
      let down = 0; let up = 0; let peakDown = 0; let peakUp = 0; const n = 6;
      for (let k = 0; k < n; k++) {
        const at = t + (k / n) * size; const x = rate(d, at); const q = always ? 1 : quietAt(at, now);
        down += x[0] * q; up += x[1] * q; peakDown = Math.max(peakDown, x[0] * q); peakUp = Math.max(peakUp, x[1] * q);
      }
      points.push({ at: new Date(t).toISOString(), in_avg: Math.round(down / n), out_avg: Math.round(up / n), in_peak: Math.round(peakDown), out_peak: Math.round(peakUp) });
    }
    const days = []; const key = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const todayTotals = today(now).get(id);
    for (let i = 6; i >= 0; i--) {
      const noon = new Date(now); noon.setHours(12, 0, 0, 0); noon.setDate(noon.getDate() - i);
      if (i === 0) { days.push({ day: key(noon), down: Math.round(todayTotals[0]), up: Math.round(todayTotals[1]) }); continue; }
      if (d.fresh) { days.push({ day: key(noon), down: 0, up: 0 }); continue; }
      // A full made-up day: the device's typical rate, a share of the day awake, and some day-to-day wobble.
      let dn = 0; let u = 0; const base = noon.getTime() - 12 * HOUR;
      for (let k = 0; k < 48; k++) { const at = base + k * 1800e3; const x = rate(d, at); const q = always ? 1 : 0.3 * quietAt(at, at + 2 * HOUR); dn += x[0] * q * 1800; u += x[1] * q * 1800; }
      const wob = 0.6 + 0.8 * hash(seedOf(d) * 13 + noon.getDate());
      days.push({ day: key(noon), down: Math.round(dn * wob), up: Math.round(u * wob) });
    }
    const events = snapshot(now).events.filter((e) => e.device === id).slice(0, 20);
    return { id, hours, bucketSec: size / 1000, unit: 'bytes per second', points, days, events };
  }

  return {
    snapshot, history, device, lookBack: thenSample, // never "then": an object with a then() is taken for a promise
    unack(id) { acked.delete(id); },
    setKind(id, kind) { if (KIND_OK.includes(kind)) kinds.set(id, kind); else kinds.delete(id); },
    setWatch(id, on) { if (on) watch.add(id); else watch.delete(id); },
    settings(patch) { settings = patch && patch.reset ? mergeSettings(BASE, {}) : mergeSettings(settings, patch); return { ...settings, rules: { ...settings.rules } }; },
    ack(id) { acked.add(id); },
    rename(id, name) { if (name && name.trim()) names.set(id, name.trim().slice(0, 40)); else names.delete(id); },
  };
}
