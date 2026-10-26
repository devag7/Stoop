import { cn } from '@sprintwire/ui';

/**
 * A person, at whatever size the surface needs.
 *
 * One component rather than the four near-copies that had grown up in the
 * message list, the presence bar, the huddle roster and the user menu — each
 * with its own `initials()` and its own grey square, so the same colleague was
 * a different shape in every one of them.
 *
 * ## The colour is derived, not stored
 *
 * A hash of the identity picks one of six hues. That makes it stable — the same
 * person is the same colour on every screen and after every reload, with
 * nothing to migrate and no column to keep in sync — and it makes a wall of
 * avatars scannable, which a wall of identical grey squares is not.
 *
 * The six are the product's own palette, at a lightness that carries white
 * text at every size here. Deliberately not a random hue: two thirds of the
 * colour wheel fails contrast against white, and "pick any hue" is how an
 * interface ends up with unreadable initials for one unlucky person.
 */

const HUES = [
  'oklch(0.556 0.145 243)', // the accent blue
  'oklch(0.556 0.132 160)', // green
  'oklch(0.556 0.148 11)', // red
  'oklch(0.556 0.126 83)', // amber
  'oklch(0.556 0.148 300)', // violet
  'oklch(0.556 0.118 200)', // teal
] as const;

const SIZES = {
  xs: 'size-5 text-[9px] rounded',
  sm: 'size-6 text-[10px] rounded-[5px]',
  md: 'size-7 text-[11px] rounded-md',
  lg: 'size-9 text-[13px] rounded-lg',
} as const;

export interface AvatarProps {
  /** What to show, and what to derive the colour from when there is no `id`. */
  name: string | null | undefined;
  /**
   * The stable identity. Preferred over the name for the colour, so somebody
   * changing their display name does not change colour under their colleagues.
   */
  id?: string | null;
  image?: string | null;
  size?: keyof typeof SIZES;
  className?: string;
}

export function Avatar({ name, id, image, size = 'md', className }: AvatarProps) {
  const label = name?.trim() || 'Unknown';

  if (image) {
    return (
      <img
        alt=""
        aria-hidden="true"
        className={cn('shrink-0 object-cover', SIZES[size], className)}
        src={image}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center font-semibold text-white leading-none',
        SIZES[size],
        className,
      )}
      style={{ backgroundColor: HUES[hash(id ?? label) % HUES.length] }}
      title={label}
    >
      {initials(label)}
    </span>
  );
}

/**
 * Up to two letters: initials from a real name, the first two characters
 * otherwise.
 *
 * An id falls back to two characters of itself, which is not meaningful and is
 * not meant to be — it is a placeholder for the case where the caller has an id
 * and no name, and the fix is to pass the name.
 */
export function initials(value: string): string {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
  }
  return value
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 2)
    .toUpperCase();
}

/**
 * FNV-1a, 32 bit.
 *
 * Any stable hash would do; this one is four lines and has no dependency. What
 * matters is that it is deterministic across reloads and across machines — a
 * colour that changed on refresh would be worse than no colour at all.
 */
function hash(value: string): number {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193);
  }
  return Math.abs(result);
}
