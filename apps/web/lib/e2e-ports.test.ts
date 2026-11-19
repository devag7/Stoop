import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every port an e2e stack listens on must be safe from the kernel's ephemeral
 * range (32768-60999 on Linux), where any outgoing connection can be holding
 * it when a stack starts. CI reserves the ranges in `E2E_RESERVED_PORTS`
 * (.github/workflows/ci.yml); a new port outside them would quietly reopen the
 * "address already in use" failure, so this reads the stack files and checks.
 */

const ROOT = resolve(__dirname, '../../..');
const EPHEMERAL = { from: 32768, to: 60999 };
const STACK_FILES = [
  'apps/web/e2e/env.ts',
  'apps/web/e2e/docker-compose.e2e.yml',
  'apps/web/e2e/hosted/docker-compose.hosted.yml',
  'apps/web/playwright.config.ts',
  'apps/web/playwright.fresh.config.ts',
  'apps/web/playwright.hosted.config.ts',
];

const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

function reservedRanges(ci: string): Array<[number, number]> {
  const line = ci.match(/^\s*E2E_RESERVED_PORTS:\s*(\S+)\s*$/m);
  if (!line?.[1]) throw new Error('E2E_RESERVED_PORTS is missing from ci.yml');
  return line[1].split(',').map((part) => {
    const [from, to = from] = part.split('-').map(Number);
    return [from as number, to as number];
  });
}

function unsafePorts(sources: string[], reserved: Array<[number, number]>): number[] {
  const ports = new Set<number>();
  for (const source of sources) {
    for (const match of source.matchAll(/\b(\d{4,5})\b/g)) ports.add(Number(match[1]));
  }
  return [...ports]
    .filter((port) => port >= EPHEMERAL.from && port <= EPHEMERAL.to)
    .filter((port) => !reserved.some(([from, to]) => port >= from && port <= to))
    .sort((a, b) => a - b);
}

describe('e2e stack ports', () => {
  const reserved = reservedRanges(read('.github/workflows/ci.yml'));

  it('are all reserved in CI or below the ephemeral range', () => {
    expect(unsafePorts(STACK_FILES.map(read), reserved)).toEqual([]);
  });

  it('would catch a new port outside the reserved ranges', () => {
    expect(unsafePorts(['port(55432, 41234)'], reserved)).toEqual([41234]);
  });

  it('reserves every range CI is told to', () => {
    expect(reserved.length).toBeGreaterThan(0);
    for (const [from, to] of reserved) expect(from).toBeLessThanOrEqual(to);
  });
});
