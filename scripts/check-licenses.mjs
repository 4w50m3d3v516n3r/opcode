// Fails if any installed npm package has a license outside the allowlist.
// Rust crates are checked by cargo-deny (deny.toml). See THIRD_PARTY.md.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Python-2.0',
  'MPL-2.0',
  'Unlicense',
  'MIT-0',
]);
// SPDX expressions like "(MIT OR Apache-2.0)": OK if any alternative is allowed.
const ok = (expr) =>
  expr
    .replace(/[()]/g, '')
    .split(/\s+OR\s+/i)
    .some((alt) => alt.split(/\s+AND\s+/i).every((l) => ALLOWED.has(l.trim())));

const root = join(import.meta.dirname, '..', 'node_modules');
const bad = [];
let count = 0;

function visit(dir) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    if (name.startsWith('@')) {
      visit(full);
      continue;
    }
    const pj = join(full, 'package.json');
    if (existsSync(pj)) {
      const pkg = JSON.parse(readFileSync(pj, 'utf8'));
      if (pkg.private) continue; // our own workspace packages
      count++;
      const lic = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type;
      if (!lic || !ok(lic)) bad.push(`${pkg.name}@${pkg.version}: ${lic ?? 'UNKNOWN'}`);
    }
    const nested = join(full, 'node_modules');
    if (existsSync(nested)) visit(nested);
  }
}

visit(root);
if (bad.length) {
  console.error(`License check failed for ${bad.length} of ${count} packages:\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
console.log(`License check passed: ${count} npm packages.`);
