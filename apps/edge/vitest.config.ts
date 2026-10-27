import { defineConfig } from 'vitest/config';

// The Durable Object glue imports `cloudflare:workers` and is exercised by the
// hosted end-to-end run; everything with logic in it is tested here, in Node.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
