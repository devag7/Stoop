import { defineConfig } from 'vitest/config';

/**
 * Unit tests for the web app's logic, including the pure renderers (`lib/rich-text`).
 * Components that need a browser are covered by the Playwright suite instead.
 *
 * `e2e/` is excluded deliberately: those are Playwright specs, and vitest
 * collecting them produces a confusing cascade of failures about a missing
 * browser rather than the one useful message.
 */
export default defineConfig({
  // Next compiles JSX with the automatic runtime (`jsx: preserve` in tsconfig); vitest
  // has to be told, or a `.tsx` module under test fails with "React is not defined".
  esbuild: { jsx: 'automatic' },
  test: {
    include: ['lib/**/*.test.ts', 'components/**/*.test.ts'],
    exclude: ['e2e/**', 'node_modules/**', '.next/**', '.next-e2e/**'],
  },
});
