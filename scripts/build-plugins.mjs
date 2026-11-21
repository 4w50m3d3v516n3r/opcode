// Bundles each plugin's src/main.ts into dist/main.js (one ESM file, ADR-003).
//   node scripts/build-plugins.mjs [--watch]
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins');
const watch = process.argv.includes('--watch');

const entries = readdirSync(root)
  .map((name) => ({ name, entry: join(root, name, 'src', 'main.ts') }))
  .filter((p) => existsSync(p.entry));

for (const { name, entry } of entries) {
  const options = {
    entryPoints: [entry],
    outfile: join(root, name, 'dist', 'main.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: !watch,
    sourcemap: watch ? 'inline' : false,
    legalComments: 'none',
    logLevel: 'warning',
  };
  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    console.log(`watching ${name}`);
  } else {
    const t0 = performance.now();
    await esbuild.build(options);
    console.log(`${name}: dist/main.js (${(performance.now() - t0).toFixed(0)} ms)`);
  }
}
