import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DURATION, EASE } from './motion';

/**
 * DESIGN.md "Motion", held to account.
 *
 * Motion for React takes numbers, CSS takes tokens, and the two must be the
 * same values or the product moves at two speeds. This reads `tokens.css` and
 * compares. Then it sweeps every component for the rules that are easy to
 * break one line at a time: nothing over 300 ms, and nothing that loops
 * except the few "work in progress" signals listed here.
 */

const WEB = resolve(__dirname, '..');
const TOKENS = readFileSync(resolve(WEB, '../../packages/ui/src/styles/tokens.css'), 'utf8');
const GLOBALS = readFileSync(resolve(WEB, '../../packages/ui/src/styles/globals.css'), 'utf8');

function token(name: string): string {
  const match = TOKENS.match(new RegExp(`--stp-${name}:\\s*([^;]+);`));
  if (!match?.[1]) throw new Error(`--stp-${name} is not in tokens.css`);
  return match[1].trim();
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const FILES = ['app', 'components', 'lib'].flatMap((root) => sources(join(WEB, root)));

function linesMatching(pattern: RegExp): string[] {
  return FILES.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        pattern.test(line) ? [`${relative(WEB, file)}:${index + 1}`] : [],
      ),
  );
}

/** The only places allowed to move forever: each one means "still working". */
const LOOPS_ALLOWED = [
  'components/ui/Button.tsx', // the busy spinner
  'components/huddle/HuddleDock.tsx', // live and connecting dots
  'components/shell/AppShell.tsx', // the sidebar placeholder while channels load
  'components/chat/ChannelView.tsx', // typing dots, only while someone types
  'components/marketing/ChatDemo.tsx', // the demo's typing dots, only while it types
];

describe('motion', () => {
  it('uses the same durations as tokens.css', () => {
    for (const [name, seconds] of Object.entries(DURATION)) {
      expect(token(`duration-${name}`)).toBe(`${Math.round(seconds * 1000)}ms`);
    }
  });

  it('uses the same curves as tokens.css', () => {
    const css = { out: 'ease-out', inOut: 'ease-in-out', spring: 'ease-spring' } as const;
    for (const [name, curve] of Object.entries(EASE)) {
      expect(token(css[name as keyof typeof css])).toBe(`cubic-bezier(${curve.join(', ')})`);
    }
  });

  it('keeps every duration within 300 ms', () => {
    expect(Math.max(...Object.values(DURATION))).toBeLessThanOrEqual(0.3);
    // Tailwind: `duration-500`, `duration-[400ms]`, `duration-[0.4s]`.
    const slow = linesMatching(
      /duration-(?:\[(?:(?:[3-9]\d{2}|\d{4,})(?:\.\d+)?ms|(?:0\.[4-9]|[1-9])\d*s)\]|(?:[4-9]\d{2}|\d{4,})\b)/,
    );
    // Motion: `duration: 0.4` or more, written as a literal.
    const slowMotion = linesMatching(/duration:\s*(?:0\.(?:[4-9]|3[1-9])|[1-9])/);
    expect([...slow, ...slowMotion]).toEqual([]);
  });

  it('loops only where something is still in progress', () => {
    const loops = linesMatching(/animate-(?:pulse|spin|ping|bounce|typing)\b|repeat:\s*Infinity/);
    const outside = loops.filter((at) => !LOOPS_ALLOWED.some((file) => at.startsWith(file)));
    expect(outside).toEqual([]);
  });

  it('defines every one-shot animation in globals.css on the token scale', () => {
    const utilities = [...GLOBALS.matchAll(/@utility (animate-[\w-]+) \{\s*animation: ([^;]+);/g)];
    expect(utilities.length).toBeGreaterThan(0);
    for (const [, name, value] of utilities) {
      if (value?.includes('infinite')) {
        expect(name).toBe('animate-typing');
        continue;
      }
      expect(value, name).toMatch(/var\(--stp-duration-(?:instant|fast|normal|slow)\)/);
    }
  });
});
