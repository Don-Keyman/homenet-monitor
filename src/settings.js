// The alert settings a person can change from the page. Pure, so the sample page can use it too.
// Nothing here can change the router, the gateway or Windows: it only decides what this app flags.

/** Every kind of "look at this" card, in the order the page lists them. */
export const RULE_KINDS = ['new-device', 'login-fail', 'wan-down', 'slow-link', 'nic-errors', 'heavy-upload', 'source'];

/** Smallest and largest value accepted for each number. Zero for expectedLinkMbps means "any speed is fine". */
export const LIMITS = {
  heavyUploadMbps: [1, 10000],
  heavyUploadMinutes: [1, 240],
  staleSec: [30, 3600],
  expectedLinkMbps: [0, 100000],
};

/** Defaults taken from the config, in the shape the page uses. */
export function baseSettings(cfg) {
  return {
    rules: Object.fromEntries(RULE_KINDS.map((k) => [k, true])),
    heavyUploadMbps: cfg.alerts.heavyUploadMbps || 20,
    heavyUploadMinutes: cfg.alerts.heavyUploadMinutes || 5,
    staleSec: cfg.alerts.staleSec || 90,
    expectedLinkMbps: cfg.pc.expectedLinkMbps || 0,
  };
}

/** Folds a change into the current settings. Anything unknown or out of range is ignored or pulled into range. */
export function mergeSettings(current, patch) {
  const out = { ...current, rules: { ...current.rules } };
  const p = patch && typeof patch === 'object' ? patch : {};
  if (p.rules && typeof p.rules === 'object') {
    for (const k of RULE_KINDS) if (typeof p.rules[k] === 'boolean') out.rules[k] = p.rules[k];
  }
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (p[k] == null || p[k] === '') continue;
    const n = Number(p[k]);
    if (!Number.isFinite(n)) continue;
    out[k] = Math.min(hi, Math.max(lo, Math.round(n)));
  }
  return out;
}
