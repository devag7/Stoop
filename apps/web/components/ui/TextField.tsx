'use client';

import { cn } from '@stoop/ui';
import { type InputHTMLAttributes, type Ref, useId } from 'react';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  /** Shown under the field, and announced to screen readers as the error. */
  error?: string;
  /** Shown under the field when there is no error. */
  hint?: string;
  /** Text pinned inside the left edge — e.g. a URL prefix on a slug field. */
  prefix?: string;
  /** To focus or check the input from outside (React 19 passes it as a prop). */
  ref?: Ref<HTMLInputElement>;
}

export function TextField({
  label,
  error,
  hint,
  prefix,
  ref,
  className,
  required,
  ...props
}: TextFieldProps) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-primary">
        {label}
        {required ? (
          <span className="ml-0.5 text-danger" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>

      <div
        className={cn(
          'flex items-center rounded-md border bg-surface',
          'focus-within:ring-2 focus-within:ring-accent/25',
          error ? 'border-danger-border' : 'border-border-default focus-within:border-accent',
        )}
      >
        {prefix ? (
          <span className="select-none border-border-subtle border-r py-1.5 pr-2 pl-2.5 font-mono text-tertiary text-xs">
            {prefix}
          </span>
        ) : null}
        <input
          ref={ref}
          id={id}
          required={required}
          // aria-invalid drives the screen-reader announcement; the border
          // colour alone would tell a sighted user only.
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            'h-9 w-full min-w-0 bg-transparent px-2.5 text-base text-primary',
            'placeholder:text-tertiary focus:outline-none',
            prefix && 'pl-2',
            className,
          )}
          {...props}
        />
      </div>

      {error ? (
        <p id={`${id}-error`} className="text-danger text-sm" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-tertiary">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
