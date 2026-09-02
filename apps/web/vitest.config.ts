import { defineConfig } from 'vitest/config';

/**
 * Unit tests for the web app's non-React logic.
 *
 * `e2e/` is excluded deliberately: those are Playwright specs, and vitest
 * collecting them produces a confusing cascade of failures about a missing
 * browser rather than the one useful message.
 */
export default defineConfig({
  test: {
    include: ['lib/**/*.test.ts', 'components/**/*.test.ts'],
    exclude: ['e2e/**', 'node_modules/**', '.next/**', '.next-e2e/**'],
  },
});
