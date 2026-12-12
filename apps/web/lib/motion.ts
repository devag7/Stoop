/**
 * The motion tokens, as numbers for Motion for React.
 *
 * CSS reads `--stp-duration-*` and `--stp-ease-*` from `packages/ui`'s
 * `tokens.css`; Motion takes seconds and cubic-bezier arrays, so the same
 * values are repeated here once. `motion.test.ts` reads `tokens.css` and fails
 * if the two ever disagree, so a token changes in one place in practice.
 *
 * DESIGN.md "Motion" says when to use which: enter with `easeOut`, move with
 * `easeInOut`, and keep `spring` for the few things that deserve a small
 * reward (a reaction, the send button, a badge). Nothing runs longer than
 * `slow`.
 */

export const DURATION = {
  instant: 0.05,
  fast: 0.12,
  normal: 0.18,
  slow: 0.28,
} as const;

type Bezier = readonly [number, number, number, number];

export const EASE = {
  out: [0.16, 1, 0.3, 1],
  inOut: [0.65, 0, 0.35, 1],
  spring: [0.34, 1.56, 0.64, 1],
} as const satisfies Record<string, Bezier>;

/** A mutable copy, because Motion's `ease` is typed as a mutable tuple. */
export function ease(curve: Bezier): [number, number, number, number] {
  return [curve[0], curve[1], curve[2], curve[3]];
}

/** Something arriving: a fade and a short rise. */
export const ENTER = { duration: DURATION.normal, ease: ease(EASE.out) };

/** Something leaving: quicker than it came, so the page never waits on it. */
export const LEAVE = { duration: DURATION.fast, ease: ease(EASE.out) };

/** A panel sliding in beside the conversation. */
export const PANEL = { duration: DURATION.slow, ease: ease(EASE.out) };

/** A highlight or a stack moving to a new place. */
export const MOVE = { duration: DURATION.fast, ease: ease(EASE.inOut) };

/** A small reward: toasts arriving. */
export const SPRING = { duration: DURATION.normal, ease: ease(EASE.spring) };
