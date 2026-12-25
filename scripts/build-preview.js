// Builds one self-contained preview page: the real dashboard with the sample house inlined.
// Usage: node scripts/build-preview.js [out.html]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemblePageSync } from '../src/page.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODS = ['src/util.js', 'src/analyst.js', 'src/sources/router-log.js', 'src/settings.js', 'src/device-names.js', 'src/then.js', 'src/sources/demo.js', 'src/coverage.js']; // dependency order

function wrap(path) {
  const names = [];
  let code = readFileSync(resolve(root, path), 'utf8');
  code = code.replace(/^import\s*\{([^}]+)\}\s*from\s*'([^']+)';?\s*$/gm, (_, what, from) => {
    const target = posix.normalize(posix.join(posix.dirname(path), from));
    if (!MODS.includes(target)) throw new Error(`${path} imports ${from}, which is not in the preview bundle`);
    return `const {${what}} = __m[${JSON.stringify(target)}];`;
  });
  if (/^import\s/m.test(code)) throw new Error(`${path} has an import this script cannot inline`);
  code = code.replace(/^export\s+(async\s+function|function|class|const|let)\s+([A-Za-z0-9_$]+)/gm, (_, kind, name) => { names.push(name); return `${kind} ${name}`; });
  return `__m[${JSON.stringify(path)}] = (function(){\n${code}\nreturn {${names.join(', ')}};\n})();`;
}

const bundle = `<script>\n(function(){\nconst __m = {};\n${MODS.map(wrap).join('\n')}\n` +
  `window.NetmonDemo = { createDemo: __m['src/sources/demo.js'].createDemo, answer: __m['src/analyst.js'].answer, makeBrief: __m['src/analyst.js'].makeBrief, overnightLine: __m['src/analyst.js'].overnightLine, parseLog: __m['src/sources/router-log.js'].parseLog, coverage: __m['src/coverage.js'].coverage };\n})();\n</` + `script>`;
if (bundle.replace(/<\/script>$/, '').includes('</script')) throw new Error('A source file contains a closing script tag');

const page = assemblePageSync(); // web/index.html with the design files' text in it, as the app serves it
if (!page.includes('<!--NETMON_INLINE-->')) throw new Error('web/index.html has lost its inline marker');
const out = resolve(process.argv[2] || resolve(root, 'dist/preview.html'));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, page.replace('<!--NETMON_INLINE-->', () => bundle));
console.log(`Wrote ${out} (${Math.round(Buffer.byteLength(page + bundle) / 1024)} KB)`);
