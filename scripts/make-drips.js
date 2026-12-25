// Makes one tile of uneven paint drips as an SVG data URI, for the masks in web/design/acid.css.
// Usage: node scripts/make-drips.js <seed> <width> <band> <longest drip> <blur> [widest gap]
// The same numbers always give the same shape. The numbers used are beside each mask in acid.css.
let [seed, W, band, maxLen, blur, gap = 46] = process.argv.slice(2).map(Number);
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const f = (n) => +n.toFixed(1);
let d = `M-6 -6V${band}`, x = -6, y = band; // starts and ends off the tile, so the soft edge does not fade the seams
const drips = [];
for (let cx = 10 + rnd() * 14; cx < W - 16; ) {
  const w = 2.2 + rnd() * rnd() * 7;                       // mostly thin, a few fat
  const L = rnd() < .3 ? 3 + rnd() * 5 : 7 + rnd() * rnd() * (maxLen - 7); // a third are only bumps
  drips.push([cx, w, L]); cx += w * 2 + 7 + rnd() * rnd() * gap;           // uneven gaps
}
for (const [cx, w, L] of drips) {
  const fl = w * (.9 + rnd() * .8), yb = band + (rnd() - .5) * 2.4, lean = (rnd() - .5) * 1.6;
  const x0 = cx - w - fl, x1 = cx + w + fl;
  d += `Q${f((x + x0) / 2)} ${f((y + yb) / 2 + (rnd() - .5) * 3)} ${f(x0)} ${f(yb)}`;   // the band's edge wanders between drips
  if (L < w * 2.6) d += `C${f(cx - w)} ${f(yb)} ${f(cx - w)} ${f(yb + L)} ${f(cx + lean)} ${f(yb + L)}S${f(cx + w)} ${f(yb)} ${f(x1)} ${f(yb)}`;
  else {
    const n = w * (.55 + rnd() * .25), by = yb + L - w;      // neck thinner than the bead at the end
    d += `C${f(cx - w)} ${f(yb)} ${f(cx - n)} ${f(yb + fl * .5)} ${f(cx - n)} ${f(yb + fl)}` +
      `C${f(cx - n + lean)} ${f(yb + L * .55)} ${f(cx - w + lean)} ${f(by - w * .9)} ${f(cx - w + lean)} ${f(by)}` +
      `C${f(cx - w + lean)} ${f(by + w * 1.35)} ${f(cx + w + lean)} ${f(by + w * 1.35)} ${f(cx + w + lean)} ${f(by)}` +
      `C${f(cx + w + lean)} ${f(by - w * .9)} ${f(cx + n + lean)} ${f(yb + L * .55)} ${f(cx + n)} ${f(yb + fl)}` +
      `C${f(cx + n)} ${f(yb + fl * .5)} ${f(cx + w)} ${f(yb)} ${f(x1)} ${f(yb)}`;
  }
  x = x1; y = yb;
}
d += `Q${f((x + W) / 2)} ${f(band + 1.5)} ${W + 6} ${band}V-6Z`;
const H = band + maxLen + 4;
const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${W} ${H}' preserveAspectRatio='none'>` +
  (blur ? `<filter id='s' x='-5%' y='-20%' width='110%' height='140%'><feGaussianBlur stdDeviation='${blur}'/></filter>` : '') + `<path${blur ? " filter='url(%23s)'" : ''} d='${d}'/></svg>`;
console.log(`url("data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E')}") /* ${W}x${H} */`);
