import { Faq } from '@/components/marketing/Faq';
import { JsonLd } from '@/components/marketing/JsonLd';
import { PricingPlans } from '@/components/marketing/PricingPlans';
import { PricingToggle } from '@/components/marketing/PricingToggle';
import { PLANS_PASSAGE, PRICING_ANSWER, PRICING_FAQ } from '@/lib/content/pricing';
import { PLANS } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import { Check, Minus } from '@phosphor-icons/react/dist/ssr';
import type { Entitlements, PlanId } from '@stoop/shared/plans';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/pricing', { ownImage: true });
}

const ORDER: PlanId[] = ['free', 'pro', 'business'];
const GB = 1024 ** 3;

/** Every row of the comparison, read from the plan catalogue. */
const ROWS: { label: string; value: (e: Entitlements) => ReactNode }[] = [
  {
    label: 'Message history',
    value: (e) => (e.historyDays === null ? 'Unlimited' : `${e.historyDays} days`),
  },
  { label: 'People in a huddle', value: (e) => String(e.huddleParticipants) },
  {
    label: 'File storage',
    value: (e) => `${e.storage.bytes / GB} GB${e.storage.perSeat ? ' per person' : ' total'}`,
  },
  {
    label: 'Workflows',
    value: (e) => (e.maxWorkflows === null ? 'Unlimited' : String(e.maxWorkflows)),
  },
  { label: 'Docs', value: (e) => (e.maxDocs === null ? 'Unlimited' : String(e.maxDocs)) },
  { label: 'Guest accounts', value: (e) => e.guests },
  { label: 'Scheduled AI agents', value: (e) => e.scheduledAgents },
  { label: 'Audit log', value: (e) => e.auditLog },
  { label: 'Data export', value: (e) => e.dataExport },
  { label: 'Custom roles', value: (e) => e.customRoles },
  { label: 'Priority support', value: (e) => e.prioritySupport },
];

function Cell({ value }: { value: ReactNode }) {
  if (value === true)
    return <Check aria-label="Included" className="text-accent" size={18} weight="bold" />;
  if (value === false)
    return <Minus aria-label="Not included" className="text-tertiary" size={18} />;
  return <span className="text-primary">{value}</span>;
}

export default async function PricingPage() {
  await requireCloud();
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-20 px-4 py-16 sm:px-6">
      <JsonLd faq={PRICING_FAQ} path="/pricing" />
      <div className="flex max-w-3xl flex-col gap-4">
        <h1 className="font-brand font-bold text-5xl text-primary tracking-tighter sm:text-6xl">
          Stoop pricing
        </h1>
        <p className="text-lg text-secondary leading-body">{PRICING_ANSWER}</p>
      </div>

      <section aria-labelledby="plans" className="flex flex-col gap-6">
        <h2 className="sr-only" id="plans">
          Plans
        </h2>
        <PricingToggle monthly={<PricingPlans />} yearly={<PricingPlans yearly />} />
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          What does each plan include?
        </h2>
        <p className="max-w-3xl text-md text-secondary leading-body">{PLANS_PASSAGE}</p>
        <div className="overflow-x-auto rounded-2xl border border-border-default bg-surface">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead>
              <tr className="border-border-default border-b">
                <th className="px-5 py-4 font-semibold text-secondary" scope="col">
                  <span className="sr-only">Feature</span>
                </th>
                {ORDER.map((plan) => (
                  <th
                    className="px-5 py-4 font-brand font-bold text-lg text-primary"
                    key={plan}
                    scope="col"
                  >
                    {PLANS[plan].name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr className="border-border-subtle border-b last:border-0" key={row.label}>
                  <th className="px-5 py-3.5 font-medium text-secondary" scope="row">
                    {row.label}
                  </th>
                  {ORDER.map((plan) => (
                    <td className="px-5 py-3.5" key={plan}>
                      <Cell value={row.value(PLANS[plan].entitlements)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-tertiary">
          Taxes are added where the law requires them. Self-hosting is free with everything
          included.
        </p>
      </section>

      <section className="grid gap-10 lg:grid-cols-[1fr_2fr]">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          Questions about pricing
        </h2>
        <Faq items={PRICING_FAQ} />
      </section>
    </div>
  );
}
