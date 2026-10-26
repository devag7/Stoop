import { Avatar } from '@/components/ui/Avatar';
import { cn } from '@sprintwire/ui';

export interface AvatarStackProps {
  people: { userId: string; name: string; image: string | null }[];
  max?: number;
  className?: string;
}

/**
 * The people on something, overlapped.
 *
 * The ring is in the surface colour, which is what makes three faces read as
 * one group instead of three things; the names go in a tooltip and to screen
 * readers once, rather than as a run of initials.
 */
export function AvatarStack({ people, max = 3, className }: AvatarStackProps) {
  if (people.length === 0) return null;

  const shown = people.slice(0, max);
  const overflow = people.length - shown.length;
  const names = people.map((person) => person.name).join(', ');

  return (
    <span className={cn('flex shrink-0 items-center', className)} title={names}>
      <span className="sr-only">Assigned to {names}</span>
      {shown.map((person, index) => (
        <Avatar
          className={cn('rounded-full ring-2 ring-surface', index > 0 && '-ml-1.5')}
          id={person.userId}
          image={person.image}
          key={person.userId}
          name={person.name}
          size="xs"
        />
      ))}
      {overflow > 0 ? (
        <span
          aria-hidden="true"
          className="-ml-1.5 flex size-5 items-center justify-center rounded-full bg-muted font-bold text-[9px] text-secondary ring-2 ring-surface"
        >
          +{overflow}
        </span>
      ) : null}
    </span>
  );
}
