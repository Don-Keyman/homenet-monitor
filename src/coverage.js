// Exactly what this monitor can and cannot see, from each spot in the house, and what each part needs before it works.
// One list, used by the page, the README and the AI helper, so they never disagree.

// gate: what has to be true before the row works.
//   run    = the app is running on the PC          file  = you save a log from the router page and hand it over
//   login  = you type the router login on the PC    ssh   = SSH is switched on at the router (a router setting)
//   syslog = the router is told to send its log to the PC (a router setting)
//   key    = an Anthropic key on the PC (paid)      connect = you add the connector to a Claude app
//   later  = not built yet                          never = cannot be seen from here
import { inHouseWords } from './util.js';

export const COVERAGE = [
  { area: 'PC', gate: 'run', what: 'How fast the PC is pulling data in and sending it out', how: "Read from the PC's wired adapter every 5 seconds." },
  { area: 'PC', gate: 'run', what: "The PC's cable speed, errors and dropped packets", how: 'Flags a cable that connects slower than the speed you set under "What it flags" on the page. Until you set one, any speed is fine.' },
  { area: 'PC', gate: 'run', what: 'Which programs on the PC have connections open, and to where', how: 'Program name, how many connections, the site or address, and the kind of traffic. Site names come from what Windows has looked up recently. Otherwise you see who runs the address or who holds its address block, such as Cloudflare or Amazon, and failing that the address itself.' },
  { area: 'PC', gate: 'run', what: 'Which programs on the PC accept incoming connections', how: 'Lists every listening port that is not local-only.' },
  { area: 'PC', gate: 'later', what: 'How much data each program on the PC moves', how: 'Windows only gives this to an administrator-level tracer. It is the next stage, not in this version.' },

  { area: 'Gateway', gate: 'run', what: 'Everything going up and down the cable to the Wi-Fi router, as one total', how: "Read from the gateway's status page once a minute. This is everything on the router combined." },
  { area: 'Gateway', gate: 'run', what: "Each device on the gateway's own Wi-Fi: speed in and out, band, signal", how: 'The gateway counts these per device. The name is the one each device gave the gateway when it joined. A device that gave none shows as having no name until you name it.' },
  { area: 'Gateway', gate: 'run', what: 'Link speed and errors on each gateway port', how: 'Shows if the cable to the router or to the PC dropped to a slower speed.' },
  { area: 'Gateway', gate: 'run', what: 'A whole-house in and out figure', how: "The PC's adapter plus the router cable plus gateway Wi-Fi. Traffic between the PC and devices on the router is counted in it too, so it can read a little high." },
  { area: 'Gateway', gate: 'never', what: 'Which device on the router is behind the traffic on the router cable', how: 'The gateway only sees the router. That detail has to come from the Wi-Fi router.' },

  { area: 'Wi-Fi router', gate: 'file', what: 'What happened, in plain words, from a saved router log', how: 'Wi-Fi joins and leaves, failed sign-ins to the router, internet link drops, restarts, ports opened by devices. Works today with no change to the router.' },
  { area: 'Wi-Fi router', gate: 'login', what: 'Who is connected to the router: name, band, signal, link speed, guest network, online or not', how: "Read from the router's own device list over its secure admin page, once a minute at most and slower after a failed or slow read. Also router load, memory, firmware, uptime, and a traffic total for each radio and for the cabled ports as one figure. No router setting changes. It only works if the PC can reach the router's sign-in page, which is not certain from the gateway side." },
  { area: 'Wi-Fi router', gate: 'ssh', what: 'Speed in and out for each Wi-Fi device on the router', how: 'The router keeps byte counts per Wi-Fi device. Either the PC reads them over SSH, or the router sends them to the PC. The second way works even if the PC cannot reach the router.' },
  { area: 'Wi-Fi router', gate: 'ssh', what: 'What each device on the router is talking to', how: "Addresses and the kind of traffic, from the router's connection table. Where an address has a public name on record, the company is shown, such as Netflix or Google. That is who runs the address, not the exact site." },
  { area: 'Wi-Fi router', gate: 'syslog', what: 'Router events the moment they happen', how: 'The router sends each log line to the PC as it is written.' },
  { area: 'Wi-Fi router', gate: 'later', what: 'Speed for devices cabled into the Wi-Fi router', how: 'The router does not count these per device unless its Traffic Analyzer is on, which has its own terms to accept. A switch that copies the router cable to the PC is the other way.' },
  { area: 'Wi-Fi router', gate: 'later', what: 'Site names for devices on the router', how: 'Needs the router to log its name look-ups. Possible, heavier on the router, not in this version.' },

  { area: 'Everywhere', gate: 'run', what: 'History, daily totals per device, and alerts', how: '30 minutes live on screen, 30 days kept on the PC. Alerts for a new device, failed router sign-ins, a lost internet link, a slow cable, a long heavy upload, and a reader going quiet.' },
  { area: 'Everywhere', gate: 'never', what: 'What is inside the traffic', how: 'Nearly all of it is encrypted. This shows who, where and how much, never the content.' },

  { area: 'AI helper', gate: 'run', what: 'Plain-words summary and answers to typed questions', how: 'Built in, no account, works from the live numbers.' },
  { area: 'AI helper', gate: 'key', what: 'Claude answering in the Ask tab, looking things up as it goes', how: 'Needs an Anthropic key on the PC and one small install. Each question costs a little.' },
  { area: 'AI helper', gate: 'connect', what: 'Asking about the network from your Claude apps on the PC', how: 'A read-only connector ships with the app.' },
];

export const GATE_LABEL = {
  run: 'Works once it runs on the PC', file: 'Works today from a saved log', login: 'Needs your router login, typed on the PC', ssh: 'Needs SSH switched on at the router',
  syslog: 'Needs a log setting on the router', key: 'Needs an Anthropic key', connect: 'Needs adding to a Claude app', later: 'Not in this version', never: 'Cannot be seen',
};

/**
 * @param {{mode: string, on?: object}} o  on: which gates are live right now, e.g. { run: true, login: false }
 * @param {object|null} [o.config]  the settings. A part that is switched off in them is left out of the list: its rows would
 *   promise something this install was told not to do. A part that is only not set up yet stays, with what it needs.
 * @returns {Array} rows with state: 'on' | 'sample' | 'waiting' | 'later' | 'never'
 */
export function coverage({ mode = 'demo', on = {}, names = null, config = null } = {}) {
  const c = config || {}; const f = c.features || {}; const off = (x) => Boolean(x) && x.enabled === false;
  const gone = (r) => (r.area === 'PC' && off(c.pc)) || (r.area === 'Gateway' && off(c.gateway)) || (r.gate === 'file' && f.savedLog === false)
    || (r.area === 'AI helper' && (r.gate === 'connect' ? f.connector === false : f.ask === false));
  // area stays as written: the page files rows under it. What is read aloud takes the house's own names.
  return COVERAGE.filter((r) => !gone(r)).map((r, i) => ({
    id: `c${i}`, ...r, what: inHouseWords(r.what, names), how: inHouseWords(r.how, names), label: inHouseWords(GATE_LABEL[r.gate], names),
    state: r.gate === 'later' || r.gate === 'never' ? r.gate : mode === 'demo' ? 'sample' : on[r.gate] ? 'on' : 'waiting',
  }));
}
