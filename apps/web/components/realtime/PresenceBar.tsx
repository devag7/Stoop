'use client';

import { Avatar } from '@/components/ui/Avatar';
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
  /**
   * userId → display name, when the surface has it.
   *
   * Presence carries ids, because the socket knows who connected and not what
   * they are called. A caller that has the member list to hand passes it and
   * the row shows real initials; one that does not gets the id's, which is a
   * placeholder and looks like one.
   */
  names?: Map<string, string>;
  className?: string;
}

export function PresenceBar({ users, max = 5, names, className }: PresenceBarProps) {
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
        <Avatar
          className={cn('rounded-full ring-2 ring-surface', index > 0 && '-ml-1.5')}
          id={user.userId}
          key={user.userId}
          name={names?.get(user.userId) ?? user.userId}
          size="sm"
        />
      ))}
      {overflow > 0 ? (
        <span className="-ml-1.5 flex size-6 items-center justify-center rounded-full bg-muted font-semibold text-[10px] text-secondary ring-2 ring-surface">
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}
