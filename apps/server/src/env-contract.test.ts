import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Every setting the installer advertises is consumed by something.
 *
 * §10 of CONTEXT.md records this failing once already: three settings were
 * offered in `.env.example` and in compose, and reached nothing. An operator
 * sets one, believes it took effect, and finds out much later that it never
 * did — which is worse than the setting being absent, because absence is
 * discoverable and this is not.
 *
 * "Consumed" is deliberately loose. Roughly half of these are infrastructure
 * only — image tags, resource limits, Postgres tuning, port bindings — and it
 * would be wrong to demand application code read `POSTGRES_WORK_MEM`. What
 * matters is that *something* on the far side of the promise picks it up:
 * application source, compose, the entrypoint, or the installer. A name that
 * appears in `.env.example` and nowhere else is a promise to nobody.
 *
 * `VALKEY_PASSWORD` is the case that shows why the loose rule is the right
 * one: no application code mentions it, and it is correctly wired — compose
 * threads it into the `VALKEY_URL` the app does read. A stricter test would
 * have failed on a variable that works.
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const REPO = resolve(HERE, '../../..');

const EXAMPLE = join(REPO, 'infra/.env.example');

/** Where a setting could legitimately be picked up. */
const SEARCH_ROOTS = ['apps', 'packages', 'infra', '.github'];

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.next-e2e',
  '.turbo',
  'test-results',
  'playwright-report',
]);

const SEARCH_EXTENSIONS = ['.ts', '.tsx', '.yml', '.yaml', '.sh', '.json', '.sql'];

function filesUnder(root: string): string[] {
  const absolute = join(REPO, root);
  let entries: string[];
  try {
    entries = readdirSync(absolute);
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    if (SKIP_DIRS.has(entry)) return [];
    const path = join(absolute, entry);
    const relative = join(root, entry);
    if (statSync(path).isDirectory()) return filesUnder(relative);
    return SEARCH_EXTENSIONS.some((extension) => entry.endsWith(extension)) ? [path] : [];
  });
}

/** The corpus, read once — per-variable grepping over the tree is minutes. */
const CORPUS = SEARCH_ROOTS.flatMap(filesUnder)
  .filter((path) => path !== EXAMPLE)
  .map((path) => readFileSync(path, 'utf8'));

const ADVERTISED = readFileSync(EXAMPLE, 'utf8')
  .split('\n')
  .map((line) => /^([A-Z][A-Z0-9_]*)=/.exec(line.trim())?.[1])
  .filter((name): name is string => Boolean(name));

describe('the environment contract', () => {
  it('found the example file and some settings in it', () => {
    // A wrong path would make the sweep below a loop over nothing, which is
    // the worst outcome for a test like this: it is green.
    expect(ADVERTISED.length).toBeGreaterThan(30);
    expect(CORPUS.length).toBeGreaterThan(100);
  });

  it('advertises no setting that nothing reads', () => {
    const orphaned = ADVERTISED.filter((name) => !CORPUS.some((text) => text.includes(name)));

    // If this fails: either wire the setting up, or delete it from
    // `.env.example`. Do not leave it there — an operator who sets it will
    // believe it took effect.
    expect(orphaned).toEqual([]);
  });

  it('names each setting once, because a duplicate is two answers', () => {
    // Two assignments to one name in a `.env` file means the last one wins,
    // silently, and the one an operator edited may not be the last one.
    const seen = new Set<string>();
    const duplicated = ADVERTISED.filter((name) => !seen.add(name));
    expect(duplicated).toEqual([]);
  });

  it('ships no value for anything that must be a secret', () => {
    // A default that works is a default nobody changes. Every one of these has
    // to be blank in the example and `${VAR:?…}` in compose, so a
    // half-configured install refuses to boot rather than running on a
    // password that is in a public repository.
    const secrets = [
      'POSTGRES_PASSWORD',
      'STOOP_API_PASSWORD',
      'AUTH_DB_PASSWORD',
      'VALKEY_PASSWORD',
      'MINIO_ROOT_PASSWORD',
      'BETTER_AUTH_SECRET',
      'AUTH_JWT_SECRET',
      'SMTP_PASSWORD',
      'GITHUB_CLIENT_SECRET',
      'GOOGLE_CLIENT_SECRET',
      'ENCRYPTION_MASTER_KEY',
    ];
    const text = readFileSync(EXAMPLE, 'utf8');

    const prefilled = secrets.filter((name) => {
      const assigned = new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1];
      return assigned !== undefined && assigned.trim() !== '';
    });

    expect(prefilled).toEqual([]);
  });
});
