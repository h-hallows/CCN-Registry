import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    environment: 'node',
    /*
     * `.tsx` as well, for the one test that renders a component. The environment stays
     * per-file — `// @vitest-environment happy-dom` in that file — rather than switching
     * the suite, so the other 529 tests keep the `node` environment they pass under.
     * That was the shape NEXT.md asked for when this was deferred, and the reason is the
     * usual one: a devDependency and a config change in exchange for a test-only gain is
     * worth taking in one file at a time.
     */
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    // @h-hallows/core ships TypeScript source with no build step, so it must be transformed
    // rather than treated as an external, prebuilt dependency.
    server: { deps: { inline: [/@h-hallows\/core/] } },
  },
  /*
   * The automatic JSX runtime, because that is what Next compiles this app with.
   *
   * This repository's tsconfig sets `jsx: preserve` and leaves the transform to Next, so
   * vitest's esbuild falls back to the CLASSIC transform — `React.createElement` — and
   * every component here is written for the automatic one and imports no React. The
   * first component test failed with "React is not defined" from inside
   * `components/ActionForm.tsx`, not from the test. Adding an import to the component
   * would have been a change to shipped code to suit the test runner.
   */
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('.', import.meta.url)) },
  },
});
