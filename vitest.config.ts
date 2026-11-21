import { defineConfig } from 'vitest/config';

// One test run for the UI, bundled plugins and build scripts.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['ui/src/**/*.test.ts', 'plugins/*/src/**/*.test.ts', 'scripts/**/*.test.mjs'],
  },
});
