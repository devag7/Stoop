import { cn } from '@stoop/ui';
import type { ReactNode } from 'react';

/**
 * The frame every page inside a workspace uses, so a list of threads, a list of
 * documents and a settings form all start the same way a channel does: a 52px
 * bar naming the place, then the content edge to edge.
 *
 * It replaced a centred, document-like column with an eyebrow over a large
 * title. That read as a web page dropped into an app, and it differed from the
 * channel screen right beside it — the one screen people spend all day on.
 */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex h-full min-h-0 flex-col bg-surface', className)}>{children}</div>;
}

export function PageHeader({
  icon,
  title,
  subtitle,
  actions,
  children,
}: {
  /** A Phosphor icon at 20px. */
  icon?: ReactNode;
  title: string;
  /** One quiet line beside the title — a count, a scope. */
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** A second row under the bar: tabs or filters. */
  children?: ReactNode;
}) {
  return (
    <header className="shrink-0 border-border-subtle border-b">
      <div className="flex h-[52px] items-center gap-3 px-5">
        {icon ? (
          <span aria-hidden="true" className="flex text-secondary">
            {icon}
          </span>
        ) : null}
        <h1 className="truncate font-bold text-lg text-primary tracking-tight">{title}</h1>
        {subtitle ? <span className="truncate text-secondary text-sm">{subtitle}</span> : null}
        <span className="flex-1" />
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children ? <div className="flex items-center gap-1 px-4 pb-2">{children}</div> : null}
    </header>
  );
}

/**
 * The scrolling area under the header. `wide` is a full-width list; `form`
 * keeps settings readable at a comfortable measure, left-aligned like the rest
 * of the app rather than floating in the middle of the screen.
 */
export function PageBody({
  children,
  variant = 'wide',
  className,
}: {
  children: ReactNode;
  variant?: 'wide' | 'form';
  className?: string;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          variant === 'form' ? 'flex max-w-3xl flex-col gap-8 px-6 py-6' : 'flex flex-col',
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** A filter chip under the header — "All", "Unread", "Mentions". */
export function PageTab({
  active,
  children,
  onClick,
  href,
  count,
}: {
  active: boolean;
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  count?: number;
}) {
  const className = cn(
    'flex h-7 items-center gap-1.5 rounded-full border px-3 font-semibold text-sm transition-colors duration-fast',
    active
      ? 'border-transparent bg-accent-subtle text-accent-subtle-text'
      : 'border-border-default text-secondary hover:bg-hover hover:text-primary',
  );
  const inner = (
    <>
      {children}
      {count ? (
        <span className="rounded-full bg-badge px-1.5 font-bold text-[11px] text-white leading-4">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </>
  );
  if (href) {
    return (
      <a aria-current={active ? 'page' : undefined} className={className} href={href}>
        {inner}
      </a>
    );
  }
  return (
    <button aria-pressed={active} className={className} onClick={onClick} type="button">
      {inner}
    </button>
  );
}

/** A section heading inside a page body: small, semibold, with a hairline. */
export function PageSection({
  title,
  description,
  children,
  action,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-end justify-between gap-4 border-border-subtle border-b pb-2">
        <div>
          <h2 className="font-semibold text-md text-primary">{title}</h2>
          {description ? <p className="mt-0.5 text-secondary text-sm">{description}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** The row style every full-width list shares. */
export const ROW =
  'flex w-full items-start gap-3 border-border-subtle border-b px-5 py-3 text-left transition-colors duration-fast ease-out hover:bg-hover';
