'use client';

import { cn } from '@sprintwire/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';

/**
 * A link to one work item, from wherever its title is shown.
 *
 * The workspace comes from the URL rather than from a prop. Every layout that
 * lists work — board, list, table, calendar, timeline — would otherwise need the
 * slug threaded through it for the single purpose of building this href, and a
 * layout that forgot to take it is a layout whose items cannot be opened. That
 * was every layout: until this existed, a task could not be opened from any
 * project view at all.
 */
export function ItemLink({
  id,
  children,
  className,
  stretched = false,
}: {
  id: string;
  children: ReactNode;
  className?: string;
  /**
   * Cover the nearest positioned ancestor with the link's hit area, so the whole
   * card opens the item while the markup stays one real, focusable link. The
   * ancestor must be `relative`, and anything inside it that has to stay
   * clickable on its own — a drag handle — must sit above with `relative z-10`.
   */
  stretched?: boolean;
}) {
  const params = useParams<{ workspaceSlug: string }>();

  return (
    <Link
      className={cn(
        'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus-ring',
        stretched && 'after:absolute after:inset-0 after:content-[""]',
        className,
      )}
      href={`/w/${params.workspaceSlug}/i/${id}`}
    >
      {children}
    </Link>
  );
}
