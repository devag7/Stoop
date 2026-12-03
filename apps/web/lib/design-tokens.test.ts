import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `muted` is a background token (`--stp-bg-muted`, a pale paper tone). Used as
 * a text colour (`text-muted`, `placeholder:text-muted`) it is nearly invisible
 * on the reading surface: the assistant's status lines and the search-index
 * notes were unreadable until Dec 3. Secondary text is `text-tertiary`
 * (DESIGN.md). This reads every component and page and fails on the misuse.
 */

const WEB = resolve(__dirname, '..');
const ROOTS = ['app', 'components', 'lib'];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('design tokens', () => {
  it('never uses the muted background token as a text colour', () => {
    const misuse = ROOTS.flatMap((root) => sources(join(WEB, root)))
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .map((line, index) => ({ line, at: `${relative(WEB, file)}:${index + 1}` }))
          .filter(({ line }) => /(^|[\s'"`:])text-muted(?![\w-])/.test(line)),
      )
      .map(({ at }) => at);
    expect(misuse).toEqual([]);
  });
});
