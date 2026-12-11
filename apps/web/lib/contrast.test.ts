import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every text colour on every surface it is used on reads at WCAG AA (4.5:1),
 * in both themes, measured from tokens.css itself.
 *
 * DESIGN.md's contrast table was measured by hand, once. A token changed later
 * would quietly break it. This reads the real values, palette steps and
 * `oklch()` included, and fails on the pair that dropped below.
 */

const TOKENS = readFileSync(join(__dirname, '../../../packages/ui/src/styles/tokens.css'), 'utf8');

/** The custom properties declared inside the block that opens at or after `start`. */
function block(start: number): Map<string, string> {
  if (start < 0) throw new Error('no such block');
  let depth = 0;
  let end = start;
  for (let at = TOKENS.indexOf('{', start); at < TOKENS.length; at += 1) {
    if (TOKENS[at] === '{') depth += 1;
    if (TOKENS[at] === '}') depth -= 1;
    if (depth === 0) {
      end = at;
      break;
    }
  }
  const values = new Map<string, string>();
  for (const match of TOKENS.slice(start, end).matchAll(/(--stp-[\w-]+):\s*([^;]+);/g)) {
    values.set(match[1] as string, (match[2] as string).trim());
  }
  return values;
}

// The palette (oklch steps) and the light theme are the two `:root` blocks;
// the dark theme overrides the light one.
const roots = [...TOKENS.matchAll(/^:root \{/gm)].map((match) => match.index ?? 0);
const palette = block(roots[0] ?? -1);
const light = new Map([...palette, ...block(roots[1] ?? -1)]);
const dark = new Map([...light, ...block(TOKENS.indexOf('[data-theme="dark"] {'))]);

type Rgb = [number, number, number];

function resolve(theme: Map<string, string>, name: string): Rgb {
  let value = theme.get(`--stp-${name}`);
  for (let hops = 0; value?.startsWith('var(') && hops < 5; hops += 1) {
    value = theme.get(value.slice(4, -1).trim());
  }
  if (!value) throw new Error(`no token --stp-${name}`);
  if (value.startsWith('#')) return hex(value);
  if (value.startsWith('oklch(')) return oklch(value);
  throw new Error(`--stp-${name} is ${value}: only opaque hex and oklch are measured`);
}

function hex(value: string): Rgb {
  const digits =
    value.length === 4
      ? [...value.slice(1)].map((digit) => digit + digit).join('')
      : value.slice(1, 7);
  return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16) / 255) as Rgb;
}

/** CSS Color 4: oklch → oklab → linear sRGB → sRGB, clamped. */
function oklch(value: string): Rgb {
  const [l, c, h] = value
    .slice(6, -1)
    .trim()
    .split(/\s+/)
    .map((part) => Number.parseFloat(part)) as [number, number, number];
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_,
    -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_,
    -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_,
  ];
  return linear.map((channel) => {
    const clamped = Math.min(1, Math.max(0, channel));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function ratio(foreground: Rgb, background: Rgb): number {
  const [high, low] = [luminance(foreground), luminance(background)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (high + 0.05) / (low + 0.05);
}

/** Text token → the surfaces it is set on in the product. */
const PAIRS: [string, string[]][] = [
  [
    'text-primary',
    ['bg-surface', 'bg-surface-raised', 'bg-canvas', 'bg-sunken', 'bg-hover', 'bg-selected'],
  ],
  [
    'text-secondary',
    ['bg-surface', 'bg-surface-raised', 'bg-canvas', 'bg-sunken', 'bg-hover', 'bg-selected'],
  ],
  ['text-tertiary', ['bg-surface', 'bg-surface-raised', 'bg-canvas', 'bg-sunken', 'bg-hover']],
  ['text-link', ['bg-surface', 'bg-canvas', 'bg-sunken']],
  // White on brick: buttons. On danger: destructive buttons, the huddle's Leave.
  // On badge: unread counts.
  ['text-on-accent', ['accent', 'accent-hover', 'danger-solid', 'badge']],
  ['accent-subtle-text', ['accent-subtle']],
  ['text-on-chrome', ['bg-chrome', 'bg-rail', 'bg-chrome-raised', 'bg-chrome-selected']],
  ['text-on-chrome-muted', ['bg-chrome', 'bg-rail']],
  ['text-on-chrome-faint', ['bg-chrome', 'bg-rail']],
  ['text-on-tooltip', ['bg-tooltip']],
  ['mention-fg', ['mention-bg']],
  ['mention-self-fg', ['mention-self-bg']],
  ['danger-fg', ['bg-surface', 'danger-bg']],
  ['success-fg', ['bg-surface']],
];

describe('contrast', () => {
  for (const [name, theme] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`every text pair reads at AA (4.5:1) in the ${name} theme`, () => {
      const failing: string[] = [];
      for (const [text, surfaces] of PAIRS) {
        for (const surface of surfaces) {
          const measured = ratio(resolve(theme, text), resolve(theme, surface));
          if (measured < 4.5) failing.push(`${text} on ${surface}: ${measured.toFixed(2)}:1`);
        }
      }
      expect(failing).toEqual([]);
    });
  }

  it('measures a known pair correctly', () => {
    expect(ratio(hex('#000000'), hex('#ffffff'))).toBeCloseTo(21, 5);
    expect(ratio(hex('#767676'), hex('#ffffff'))).toBeCloseTo(4.54, 2);
  });
});
