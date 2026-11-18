import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The image runs the server from `/app`, not from `apps/web`, and Next loads
 * `next.config.ts` from there (`registerWebApp`). A config that Next can only
 * load from its own directory built fine, passed every other test, and made
 * the published image crash on boot. This loads it the same way, from this
 * package's directory.
 */
describe('the web app config', () => {
  it('loads when the process runs from another directory, as in the image', async () => {
    const webDir = resolve(__dirname, '../../web');
    expect(process.cwd()).not.toBe(webDir);

    const { default: loadConfig } = await import('next/dist/server/config.js');
    const { PHASE_PRODUCTION_SERVER } = await import('next/constants.js');
    const config = await loadConfig(PHASE_PRODUCTION_SERVER, webDir, { silent: true });

    expect(typeof config.rewrites).toBe('function');
    // Generous on purpose: what this checks is *that* the config loads, not how
    // fast. On its own it takes about 0.4 s; the first load of Next's config
    // loader is a heavy import, and with turbo running a dozen suites at once
    // it went past vitest's 5 s default (Nov 18).
  }, 30_000);
});
