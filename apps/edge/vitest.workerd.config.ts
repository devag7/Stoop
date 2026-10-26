import { defineConfig } from 'vitest/config';

// Starts `wrangler dev` (real workerd) once and runs the smoke suite against it.
export default defineConfig({
  test: {
    include: ['workerd/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
