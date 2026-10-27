#!/usr/bin/env node
/**
 * License policy gate.
 *
 * Stoop ships under Apache-2.0 and owns 100% of its copyright. A single
 * copyleft dependency in the production tree would undermine that — so this
 * fails the build rather than warning. See docs/PROJECT.md §3.
 *
 * Uses pnpm's built-in `licenses list` rather than a third-party checker: one
 * less dependency, and nothing to break when a checker bumps its own engine
 * requirement.
 */

import { execFileSync } from 'node:child_process';

/** Permissive licenses only. Adding to this list is a deliberate decision. */
const ALLOWED = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
  'CC-BY-4.0',
  'PostgreSQL',
  'Python-2.0',
  'BlueOak-1.0.0',
  'MIT-0',
  'Zlib',
  // Fonts. The SIL Open Font License lets a font ship inside any software;
  // its only conditions are on selling or renaming the font file itself.
  'OFL-1.1',

  /**
   * Weak, file-scoped copyleft. Permitted deliberately.
   *
   * MPL-2.0 §3.3 and EPL-2.0 both allow distribution as part of a Larger Work
   * under different terms. The obligation attaches to the individual licensed
   * files: modify one and you publish that file's source. It does not reach
   * our code, and it does not affect Stoop's Apache-2.0 licence.
   *
   * The rule we actually care about is the next list — strong copyleft, which
   * would relicense the whole work.
   *
   * If you ever *fork and modify* an MPL or EPL dependency rather than merely
   * depending on it, that fork's source must be published. Vendor it into its
   * own directory with its original licence header so the boundary stays
   * obvious.
   */
  'MPL-2.0',
  'EPL-2.0',
  'CDDL-1.0',

  /**
   * LGPL — permitted, with obligations we actually meet.
   *
   * This enters through sharp, which dynamically links libvips for image
   * optimization. The LGPL allows linking from differently-licensed software
   * provided the library is unmodified, linked dynamically, its source is
   * available, and recipients can substitute their own build. All four hold,
   * and NOTICE documents them along with how to swap or remove it.
   *
   * The obligation is real, so it is worth restating: if you ever MODIFY an
   * LGPL library rather than merely linking it, that modified source must be
   * published. Do not vendor-and-patch one without saying so here.
   */
  'LGPL-2.1-or-later',
  'LGPL-3.0-or-later',
  'LGPL-2.1',
  'LGPL-3.0',
]);

/**
 * Licences that would relicense Stoop itself. These fail the build no
 * matter where they appear in the tree, including build-time tooling, because
 * a build tool that ends up linked into a shipped artifact carries its terms
 * with it.
 */
const STRONG_COPYLEFT = /^(A?GPL|SSPL|OSL|EUPL|CC-BY-SA|CC-BY-NC)/i;

/**
 * Packages allowed past the gate despite an unrecognized license field, with
 * the reason. Every entry needs a human to have checked the actual LICENSE
 * file. Keep this short — it is a list of exceptions, not a second allowlist.
 */
const EXCEPTIONS = new Map([
  // The package.json says "SIL OPEN FONT LICENSE" instead of the SPDX id;
  // its LICENSE.txt is the SIL Open Font License 1.1 (checked by hand).
  ['geist', 'OFL-1.1 (Vercel Geist fonts); non-SPDX license field'],
]);

function normalize(license) {
  // "(MIT OR Apache-2.0)" passes if every alternative passes.
  const trimmed = license.replace(/^\(|\)$/g, '').trim();
  if (/\s+OR\s+/i.test(trimmed)) {
    return trimmed.split(/\s+OR\s+/i).map((s) => s.trim());
  }
  if (/\s+AND\s+/i.test(trimmed)) {
    return trimmed.split(/\s+AND\s+/i).map((s) => s.trim());
  }
  return [trimmed];
}

function isAllowed(license) {
  const parts = normalize(license);
  // OR: any acceptable alternative is enough. AND: all must be acceptable.
  // Treating both as "every part must pass" is the conservative reading and
  // only ever produces false alarms, never false approvals.
  return parts.every((p) => ALLOWED.has(p));
}

function isStrongCopyleft(license) {
  return normalize(license).some((p) => STRONG_COPYLEFT.test(p));
}

let raw;
try {
  // Note: `--prod` does not filter workspace dev dependencies at the workspace
  // root — typescript, vitest and the rest still appear. So this scans the
  // whole tree, and the policy above is written to be correct under that
  // reading: strong copyleft fails anywhere, weak copyleft is permitted
  // because it cannot relicense our work.
  raw = execFileSync('pnpm', ['licenses', 'list', '--json'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
} catch (error) {
  console.error('Could not read the dependency licenses.');
  console.error(error.stderr?.toString() ?? error.message);
  process.exit(1);
}

if (!raw.trim()) {
  console.log('No dependencies to check.');
  process.exit(0);
}

const byLicense = JSON.parse(raw);
const violations = [];
let weakCopyleftCount = 0;

for (const [license, packages] of Object.entries(byLicense)) {
  const strong = isStrongCopyleft(license);
  if (isAllowed(license) && !strong) {
    if (/^(MPL|EPL|CDDL)/i.test(license)) weakCopyleftCount += packages.length;
    continue;
  }
  for (const pkg of packages) {
    if (EXCEPTIONS.has(pkg.name)) continue;
    violations.push({
      name: pkg.name,
      versions: (pkg.versions ?? []).join(', '),
      license,
      strong,
    });
  }
}

if (violations.length === 0) {
  const count = Object.values(byLicense).reduce((n, list) => n + list.length, 0);
  const note =
    weakCopyleftCount > 0
      ? ` (${weakCopyleftCount} under file-scoped copyleft, which does not affect our licence)`
      : '';
  console.log(`License policy passed — ${count} packages${note}.`);
  process.exit(0);
}

console.error('\nLicense policy failed.\n');
console.error('These dependencies are not compatible with shipping under Apache-2.0:\n');
for (const v of violations) {
  const flag = v.strong ? '  [STRONG COPYLEFT]' : '';
  console.error(`  ${v.name}@${v.versions}  —  ${v.license}${flag}`);
}
console.error(`
Stoop is Apache-2.0 and must stay free of copyleft in its production tree.

To resolve, in order of preference:
  1. Replace the package with a permissively licensed equivalent.
  2. Move it to devDependencies if it is only used at build or test time.
  3. If the SPDX field is wrong and the real LICENSE file is permissive, add
     the package to EXCEPTIONS in scripts/check-licenses.mjs with the reason.

See docs/PROJECT.md section 3.
`);
process.exit(1);
