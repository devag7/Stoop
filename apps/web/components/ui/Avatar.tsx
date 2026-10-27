import { cn } from '@stoop/ui';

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
 * The six are warm, earthy hues that sit with the brownstone palette, at a
 * lightness that carries white text at every size here. Deliberately not a random hue: two thirds of the
 * colour wheel fails contrast against white, and "pick any hue" is how an
 * interface ends up with unreadable initials for one unlucky person.
 */

const HUES = [
  'oklch(0.52 0.13 38)', // brick
  'oklch(0.5 0.1 165)', // moss
  'oklch(0.5 0.12 250)', // slate blue
  'oklch(0.53 0.11 70)', // ochre
  'oklch(0.5 0.12 340)', // plum
  'oklch(0.5 0.08 210)', // teal
] as const;

const SIZES = {
  xs: 'size-5 text-[9px] rounded',
  sm: 'size-6 text-[10px] rounded-[5px]',
  md: 'size-7 text-[11px] rounded-md',
  lg: 'size-9 text-[13px] rounded-lg',
  xl: 'size-12 text-base rounded-xl',
  '2xl': 'size-18 text-xl rounded-2xl',
} as const;

/** The presence dot, sized to the avatar it sits on. */
const DOT = {
  xs: 'size-2 -right-0.5 -bottom-0.5 ring-[1.5px]',
  sm: 'size-2.5 -right-0.5 -bottom-0.5 ring-2',
  md: 'size-2.5 -right-0.5 -bottom-0.5 ring-2',
  lg: 'size-3 -right-0.5 -bottom-0.5 ring-2',
  xl: 'size-3.5 -right-0.5 -bottom-0.5 ring-[2.5px]',
  '2xl': 'size-4 right-0 bottom-0 ring-[3px]',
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
  /**
   * Draws the presence dot. `active` is a filled green dot, `away` a hollow
   * ring, so the difference never rests on colour alone. Omit it where
   * presence is unknown rather than guessing.
   */
  presence?: 'active' | 'away';
  /**
   * The colour of whatever the avatar sits on, so the dot's ring cuts it out
   * cleanly — `ring-chrome` in the sidebar, `ring-surface` in content.
   */
  ringClassName?: string;
  className?: string;
}

export function Avatar({
  name,
  id,
  image,
  size = 'md',
  presence,
  ringClassName = 'ring-surface',
  className,
}: AvatarProps) {
  const face = <Face className={className} id={id} image={image} name={name} size={size} />;
  if (!presence) return face;
  return (
    <span className="relative inline-flex shrink-0">
      {face}
      <span
        aria-hidden="true"
        className={cn(
          'absolute rounded-full',
          DOT[size],
          ringClassName,
          presence === 'active'
            ? 'bg-presence'
            : 'bg-transparent shadow-[inset_0_0_0_1.5px_var(--stp-text-tertiary)]',
        )}
      />
    </span>
  );
}

function Face({
  name,
  id,
  image,
  size,
  className,
}: Pick<AvatarProps, 'name' | 'id' | 'image' | 'className'> & { size: keyof typeof SIZES }) {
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
