import { FREE_INCLUDES } from '@/lib/content/pricing';
import { PLANS, perPersonMonthly } from '@/lib/marketing';
import { Check } from '@phosphor-icons/react/dist/ssr';
import type { PlanId } from '@stoop/shared/plans';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import { button } from './button';

const PLANNED: Exclude<PlanId, 'free'>[] = ['pro', 'business'];

/**
 * Free, which every workspace is on, and the two paid plans, which are planned
 * and not on sale. Free is the one that stands out, because it is the only one
 * anyone can have; the planned plans carry no button and no feature list.
 */
export function PricingPlans() {
  return (
    <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
      <section
        aria-labelledby="plan-free"
        className="flex flex-col gap-6 rounded-2xl border border-transparent bg-chrome p-7 text-on-chrome shadow-xl lg:-my-3 lg:py-10"
      >
        <div className="flex flex-col gap-1">
          <h3 className="font-brand font-bold text-2xl tracking-tight" id="plan-free">
            {PLANS.free.name}
          </h3>
          <p className="text-on-chrome-muted text-sm">Every workspace, for now</p>
        </div>
        <div className="flex flex-col gap-1">
          <p className="font-brand font-bold text-5xl tracking-tighter">Free</p>
          <p className="text-on-chrome-muted text-sm">No card needed</p>
        </div>
        <Link className={cn(button('primary'), 'w-full')} href="/sign-up">
          Start free
        </Link>
        <ul className="flex flex-col gap-2.5">
          {FREE_INCLUDES.map((line) => (
            <li className="flex items-start gap-2.5 text-sm" key={line}>
              <Check
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-on-chrome"
                size={16}
                weight="bold"
              />
              <span className="text-on-chrome">{line}</span>
            </li>
          ))}
        </ul>
      </section>
      {PLANNED.map((plan) => (
        <section
          aria-labelledby={`plan-${plan}`}
          className="flex flex-col gap-6 rounded-2xl border border-border-default bg-surface p-7"
          key={plan}
        >
          <div className="flex flex-col gap-1">
            <h3 className="font-brand font-bold text-2xl tracking-tight" id={`plan-${plan}`}>
              {PLANS[plan].name}
            </h3>
            <p className="text-secondary text-sm">{PLANS[plan].tagline}</p>
          </div>
          <div className="flex flex-col gap-1">
            <p className="flex items-baseline gap-2">
              <span className="font-brand font-bold text-5xl text-tertiary tracking-tighter">
                {perPersonMonthly(plan, 'USD', false)}
              </span>
              <span className="text-secondary text-sm">
                or {perPersonMonthly(plan, 'INR', false)}
              </span>
            </p>
            <p className="text-secondary text-sm">Planned, per person per month</p>
          </div>
          <p className="rounded-lg border border-border-subtle bg-sunken px-4 py-3 font-semibold text-primary text-sm">
            Not on sale yet
          </p>
        </section>
      ))}
    </div>
  );
}
