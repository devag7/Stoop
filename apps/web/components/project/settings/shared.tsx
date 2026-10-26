'use client';

import { cn } from '@sprintwire/ui';
import { useState } from 'react';

export const inputClass =
  'rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-primary text-sm outline-none placeholder:text-disabled focus:border-border-accent disabled:opacity-60';

export const textButton =
  'rounded px-1.5 py-1 text-2xs text-tertiary transition-colors duration-fast ease-out hover:bg-hover hover:text-primary disabled:opacity-40';

export function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-10">{children}</div>;
}

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold text-primary text-sm">{title}</h2>
        {description ? <p className="text-tertiary text-xs">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Delete, then a second click on the same spot to mean it.
 *
 * The confirmation says what survives, because the question people have at
 * that moment is "do I lose the tasks", and the answer for a cycle or a module
 * is no.
 */
export function DeleteButton({
  label,
  confirmLabel,
  pending,
  onConfirm,
}: {
  label: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);

  return armed ? (
    <span className="flex items-center gap-1">
      <button
        className="rounded-md bg-danger px-2 py-1 font-medium text-2xs text-on-accent disabled:opacity-50"
        disabled={pending}
        onClick={onConfirm}
        type="button"
      >
        {confirmLabel}
      </button>
      <button className={textButton} onClick={() => setArmed(false)} type="button">
        Keep
      </button>
    </span>
  ) : (
    <button
      aria-label={label}
      className={cn(textButton, 'hover:text-danger')}
      onClick={() => setArmed(true)}
      type="button"
    >
      Delete
    </button>
  );
}

export function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: every caller passes the control as a child, which is what associates it with this label; the rule cannot see through `children`.
    <label className="flex flex-col gap-1">
      <span className="text-2xs text-tertiary">{label}</span>
      {children}
    </label>
  );
}
