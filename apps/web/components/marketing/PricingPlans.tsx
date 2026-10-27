import { CONTACT_EMAIL, PLANS, perPersonMonthly } from '@/lib/marketing';
import { Check } from '@phosphor-icons/react/dist/ssr';
import type { PlanId } from '@stoop/shared/plans';
import { cn } from '@stoop/ui';
import Link from 'next/link';
import { button } from './button';

/** What each plan adds, in words a buyer reads — derived from the entitlements, not restated. */
function highlights(plan: PlanId): string[] {
  const e = PLANS[plan].entitlements;
  const lines: string[] = [];
  lines.push(
    e.historyDays === null ? 'Unlimited message history' : `${e.historyDays} days of history`,
  );
  lines.push(
    e.huddleParticipants > 2 ? `Huddles for up to ${e.huddleParticipants}` : '1:1 huddles',
  );
  const gb = e.storage.bytes / 1024 ** 3;
  lines.push(e.storage.perSeat ? `${gb} GB storage per person` : `${gb} GB storage in total`);
  lines.push(
    e.maxWorkflows === null
      ? 'Unlimited workflows and docs'
      : `${e.maxWorkflows} workflows, ${e.maxDocs} docs`,
  );
  if (e.guests) lines.push('Guest accounts');
  if (e.scheduledAgents) lines.push('Scheduled AI agents');
  if (e.auditLog) lines.push('Audit log and data export');
  if (e.prioritySupport) lines.push('Priority support');
  lines.push('AI assistant with your own key, Claude over MCP');
  return lines;
}

const ORDER: PlanId[] = ['free', 'pro', 'business'];

/**
 * The three plans side by side. Pro is the one most teams want, so it is the
 * one that stands out; the other two are quieter on purpose.
 */
export function PricingPlans({ yearly = false }: { yearly?: boolean }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
      {ORDER.map((plan) => {
        const featured = plan === 'pro';
        return (
          <section
            aria-labelledby={`plan-${plan}`}
            className={cn(
              'flex flex-col gap-6 rounded-2xl border p-7',
              featured
                ? 'border-transparent bg-chrome text-on-chrome shadow-xl lg:-my-3 lg:py-10'
                : 'border-border-default bg-surface',
            )}
            key={plan}
          >
            <div className="flex flex-col gap-1">
              <h3 className="font-brand font-bold text-2xl tracking-tight" id={`plan-${plan}`}>
                {PLANS[plan].name}
              </h3>
              <p className={cn('text-sm', featured ? 'text-on-chrome-muted' : 'text-secondary')}>
                {PLANS[plan].tagline}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              {plan === 'free' ? (
                <p className="font-brand font-bold text-5xl tracking-tighter">Free</p>
              ) : (
                <p className="flex items-baseline gap-2">
                  <span className="font-brand font-bold text-5xl tracking-tighter">
                    {perPersonMonthly(plan, 'USD', yearly)}
                  </span>
                  <span
                    className={cn('text-sm', featured ? 'text-on-chrome-muted' : 'text-secondary')}
                  >
                    or {perPersonMonthly(plan, 'INR', yearly)}
                  </span>
                </p>
              )}
              <p className={cn('text-sm', featured ? 'text-on-chrome-muted' : 'text-secondary')}>
                {plan === 'free'
                  ? 'For as long as you like'
                  : `per person per month${yearly ? ', billed yearly' : ''}`}
              </p>
            </div>
            <Link
              className={cn(button(featured ? 'primary' : 'secondary'), 'w-full')}
              href={
                plan === 'business'
                  ? `mailto:${CONTACT_EMAIL}?subject=Stoop%20Business`
                  : '/sign-up'
              }
            >
              {plan === 'free' ? 'Start free' : plan === 'pro' ? 'Start with Pro' : 'Talk to us'}
            </Link>
            <ul className="flex flex-col gap-2.5">
              {highlights(plan).map((line) => (
                <li className="flex items-start gap-2.5 text-sm" key={line}>
                  <Check
                    aria-hidden="true"
                    className={cn('mt-0.5 shrink-0', featured ? 'text-on-chrome' : 'text-accent')}
                    size={16}
                    weight="bold"
                  />
                  <span className={featured ? 'text-on-chrome' : 'text-primary'}>{line}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
