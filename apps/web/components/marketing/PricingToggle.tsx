'use client';

import { cn } from '@stoop/ui';
import { type ReactNode, useState } from 'react';

/**
 * Monthly or yearly, switching which of two server-rendered price grids shows.
 * Both are in the page, so the prices are readable without JavaScript.
 */
export function PricingToggle({ monthly, yearly }: { monthly: ReactNode; yearly: ReactNode }) {
  const [annual, setAnnual] = useState(false);
  return (
    <div className="flex flex-col gap-10">
      <fieldset className="flex w-fit items-center gap-1 rounded-full border border-border-default bg-surface p-1">
        <legend className="sr-only">Billing period</legend>
        {[
          { value: false, label: 'Monthly' },
          { value: true, label: 'Yearly, 20% off' },
        ].map((option) => (
          <button
            aria-pressed={annual === option.value}
            className={cn(
              'h-9 rounded-full px-4 font-semibold text-sm transition-colors duration-fast',
              annual === option.value
                ? 'bg-chrome text-on-chrome'
                : 'text-secondary hover:text-primary',
            )}
            key={option.label}
            onClick={() => setAnnual(option.value)}
            type="button"
          >
            {option.label}
          </button>
        ))}
      </fieldset>
      <div className={annual ? 'hidden' : undefined}>{monthly}</div>
      <div className={annual ? undefined : 'hidden'}>{yearly}</div>
    </div>
  );
}
