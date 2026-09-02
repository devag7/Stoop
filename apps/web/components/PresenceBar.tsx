'use client';

import type { PresentUser } from '@/lib/realtime/client';
import { cn } from '@sprintwire/ui';

/**
 * Who else has this open.
 *
 * The smallest thing that makes a shared surface feel shared. It is also the
 * cheapest realtime signal to be wrong about — a stale avatar is mildly
 * embarrassing and nothing more — which is why presence is Valkey-only and
 * ages out on its own rather than being reconciled against anything.
 */

export interface PresenceBarProps {
  users: PresentUser[];
  /** Beyond this, the rest become a count. A team of forty is not forty circles. */
  max?: number;
  className?: string;
}

export function PresenceBar({ users, max = 5, className }: PresenceBarProps) {
  if (users.length === 0) return null;

  const shown = users.slice(0, max);
  const overflow = users.length - shown.length;

  return (
    <div
      className={cn('flex items-center', className)}
      // One label for the group rather than one per avatar: a screen reader
      // reading out six initials in sequence tells you less than the count does,
      // and this is peripheral information either way.
      //
      // biome-ignore lint/a11y/useSemanticElements: the rule suggests
      // `<fieldset>`, which is for grouping form controls. This is a labelled
      // set of avatars, which is what `role="group"` is for.
      role="group"
      aria-label={`${users.length} ${users.length === 1 ? 'person' : 'people'} here`}
    >
      {shown.map((user, index) => (
        <span
          key={user.userId}
          title={user.userId}
          className={cn(
            'flex size-6 items-center justify-center rounded-full border-2 border-surface bg-subtle font-mono text-2xs text-secondary',
            index > 0 && '-ml-2',
          )}
        >
          {initials(user.userId)}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="-ml-2 flex size-6 items-center justify-center rounded-full border-2 border-surface bg-subtle font-mono text-2xs text-tertiary">
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Two characters from the user id.
 *
 * A placeholder, and knowingly one: presence carries ids, not names, because
 * the store holds what the socket knew and the socket knows who connected. When
 * the member list is joined in, this becomes real initials — the shape does not
 * change, only where the letters come from.
 */
function initials(userId: string): string {
  return userId
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 2)
    .toUpperCase();
}
