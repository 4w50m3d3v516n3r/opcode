// Generates docs/api/README.md from the plugin API typings
// (plugin-api/src/index.ts), using their doc comments.
//   node scripts/gen-api-docs.mjs          write the file
//   node scripts/gen-api-docs.mjs --check  fail if it is out of date (CI)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'plugin-api', 'src', 'index.ts');
const OUT = join(ROOT, 'docs', 'api', 'README.md');

const source = ts.createSourceFile(SRC, readFileSync(SRC, 'utf8'), ts.ScriptTarget.Latest, true);

function docOf(node) {
  const parts = (node.jsDoc ?? []).map((d) => {
    const c = typeof d.comment === 'string' ? d.comment : (d.comment ?? []).map((x) => x.text ?? '').join('');
    return c.trim();
  });
  return parts
    .filter(Boolean)
    .join('\n\n')
    .replace(/\{@link ([^}]+)\}/g, '`$1`');
}

const text = (node) => node.getText(source).replace(/\s+/g, ' ').trim();

const API_VERSION = /API_VERSION = '([^']+)'/.exec(source.text)?.[1] ?? '?';

const NAMESPACES = [];
const TYPES = [];
for (const stmt of source.statements) {
  if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
    const name = stmt.name.text;
    const entry = { name, doc: docOf(stmt), members: [], alias: null };
    if (ts.isInterfaceDeclaration(stmt)) {
      for (const m of stmt.members) {
        const sig = text(m).replace(/;$/, '');
        entry.members.push({ sig, doc: docOf(m) });
      }
    } else entry.alias = text(stmt.type);
    (name.endsWith('Api') ? NAMESPACES : TYPES).push(entry);
  }
}

const lines = [
  '# Opcode plugin API reference',
  '',
  `API version **${API_VERSION}**. Generated from \`plugin-api/src/index.ts\` by`,
  '`scripts/gen-api-docs.mjs`; do not edit by hand. The guide is',
  '[`docs/PLUGIN_GUIDE.md`](../PLUGIN_GUIDE.md).',
  '',
  '## Namespaces',
  '',
];
const section = (e) => {
  lines.push(`### \`${e.name}\``, '');
  if (e.doc) lines.push(e.doc, '');
  if (e.alias) lines.push('```ts', `type ${e.name} = ${e.alias};`, '```', '');
  for (const m of e.members) {
    lines.push(`- \`${m.sig}\``);
    if (m.doc) lines.push(`  ${m.doc.replace(/\n/g, '\n  ')}`);
  }
  if (e.members.length) lines.push('');
};
for (const e of NAMESPACES) section(e);
lines.push('## Types', '');
for (const e of TYPES) section(e);
const md = `${lines
  .join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim()}\n`;

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(OUT, 'utf8');
  } catch {}
  if (current !== md) {
    console.error('docs/api/README.md is out of date: run node scripts/gen-api-docs.mjs');
    process.exit(1);
  }
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, md);
  console.log(`wrote ${OUT} (${NAMESPACES.length} namespaces, ${TYPES.length} types)`);
}
