import { Faq } from '@/components/marketing/Faq';
import { JsonLd } from '@/components/marketing/JsonLd';
import { PricingPlans } from '@/components/marketing/PricingPlans';
import { PLANS_PASSAGE, PRICING_ANSWER, PRICING_FAQ } from '@/lib/content/pricing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/pricing', { ownImage: true });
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
        <PricingPlans />
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          What does Free include?
        </h2>
        <p className="max-w-3xl text-md text-secondary leading-body">{PLANS_PASSAGE}</p>
        <p className="text-sm text-tertiary">Self-hosting is free with everything included.</p>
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
