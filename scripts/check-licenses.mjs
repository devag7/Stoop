#!/usr/bin/env node
/**
 * License policy gate.
 *
 * SprintWire ships under Apache-2.0 and owns 100% of its copyright. A single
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
]);

/**
 * Packages allowed past the gate despite an unrecognized license field, with
 * the reason. Every entry needs a human to have checked the actual LICENSE
 * file. Keep this short — it is a list of exceptions, not a second allowlist.
 */
const EXCEPTIONS = new Map([
  // e.g. ['some-pkg', 'Dual MIT/Apache-2.0; SPDX field is malformed upstream'],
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

let raw;
try {
  raw = execFileSync('pnpm', ['licenses', 'list', '--json', '--prod'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
} catch (error) {
  console.error('Could not read the dependency licenses.');
  console.error(error.stderr?.toString() ?? error.message);
  process.exit(1);
}

if (!raw.trim()) {
  console.log('No production dependencies to check.');
  process.exit(0);
}

const byLicense = JSON.parse(raw);
const violations = [];

for (const [license, packages] of Object.entries(byLicense)) {
  if (isAllowed(license)) continue;
  for (const pkg of packages) {
    if (EXCEPTIONS.has(pkg.name)) continue;
    violations.push({
      name: pkg.name,
      versions: (pkg.versions ?? []).join(', '),
      license,
    });
  }
}

if (violations.length === 0) {
  const count = Object.values(byLicense).reduce((n, list) => n + list.length, 0);
  console.log(`License policy passed — ${count} production packages, all permissive.`);
  process.exit(0);
}

console.error('\nLicense policy failed.\n');
console.error('These production dependencies are not under a permissive license:\n');
for (const v of violations) {
  console.error(`  ${v.name}@${v.versions}  —  ${v.license}`);
}
console.error(`
SprintWire is Apache-2.0 and must stay free of copyleft in its production tree.

To resolve, in order of preference:
  1. Replace the package with a permissively licensed equivalent.
  2. Move it to devDependencies if it is only used at build or test time.
  3. If the SPDX field is wrong and the real LICENSE file is permissive, add
     the package to EXCEPTIONS in scripts/check-licenses.mjs with the reason.

See docs/PROJECT.md section 3.
`);
process.exit(1);
