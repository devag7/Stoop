import { Faq } from '@/components/marketing/Faq';
import { JsonLd } from '@/components/marketing/JsonLd';
import { button } from '@/components/marketing/button';
import {
  COMPARE_ROWS,
  SLACK_ALT_ANSWER,
  SLACK_ALT_FAQ,
  SLACK_ALT_WHY,
  SLACK_STILL_BETTER,
} from '@/lib/content/slack-alternative';
import { SLACK_PRICES } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import type { Metadata } from 'next';
import Link from 'next/link';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/slack-alternative');
}

/**
 * Stoop against Slack, for people searching for a Slack alternative.
 *
 * It answers the question in the first paragraph, shows the comparison as a
 * table, and says plainly where Slack is still the better choice: a page that
 * only praises itself is neither believed by readers nor quoted by assistants.
 */
export default async function SlackAlternativePage() {
  await requireCloud();
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-20 px-4 py-16 sm:px-6">
      <JsonLd faq={SLACK_ALT_FAQ} path="/slack-alternative" />
      <div className="flex max-w-3xl flex-col gap-6">
        <p className="font-semibold text-accent text-sm">Stoop vs Slack</p>
        <h1 className="font-brand font-bold text-5xl text-primary leading-[1.05] tracking-tighter sm:text-6xl">
          An open-source Slack alternative, free for now.
        </h1>
        <p className="text-lg text-secondary leading-body">{SLACK_ALT_ANSWER}</p>
        <div className="flex flex-wrap items-center gap-3">
          <Link className={button('primary', 'lg')} href="/sign-up">
            Start free
            <ArrowRight aria-hidden="true" size={18} weight="bold" />
          </Link>
          <Link className={button('secondary', 'lg')} href="/pricing">
            See pricing
          </Link>
        </div>
      </div>

      <section className="grid gap-8 lg:grid-cols-[1fr_1.6fr]">
        <h2 className="font-brand font-bold text-3xl text-primary leading-tight tracking-tight sm:text-4xl">
          Why do teams switch from Slack?
        </h2>
        <div className="flex flex-col gap-4 text-md text-secondary leading-body">
          {SLACK_ALT_WHY.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary leading-tight tracking-tight sm:text-4xl">
          How does Stoop compare with Slack?
        </h2>
        {/* Phones: one card per row, so neither column hides off-screen. */}
        <dl className="flex flex-col divide-y divide-border-subtle rounded-2xl border border-border-default bg-surface sm:hidden">
          {COMPARE_ROWS.map((row) => (
            <div className="flex flex-col gap-2 px-5 py-4 text-sm" key={row.label}>
              <dt className="font-semibold text-primary">{row.label}</dt>
              <dd className="flex gap-2 text-primary">
                <span className="w-12 shrink-0 font-semibold text-accent">Stoop</span>
                <span>{row.stoop}</span>
              </dd>
              <dd className="flex gap-2 text-secondary">
                <span className="w-12 shrink-0 font-semibold">Slack</span>
                <span>{row.slack}</span>
              </dd>
            </div>
          ))}
        </dl>
        <div className="hidden overflow-x-auto rounded-2xl border border-border-default bg-surface sm:block">
          <table className="w-full min-w-[640px] text-left text-sm">
            <caption className="sr-only">
              Stoop and Slack compared on price, history, calls, hosting, AI and integrations
            </caption>
            <thead>
              <tr className="border-border-default border-b">
                <th className="px-5 py-4 font-semibold text-secondary" scope="col">
                  <span className="sr-only">Feature</span>
                </th>
                <th className="px-5 py-4 font-brand font-bold text-lg text-primary" scope="col">
                  Stoop
                </th>
                <th className="px-5 py-4 font-brand font-bold text-lg text-primary" scope="col">
                  Slack
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARE_ROWS.map((row) => (
                <tr
                  className="border-border-subtle border-b align-top last:border-0"
                  key={row.label}
                >
                  <th className="px-5 py-3.5 font-medium text-secondary" scope="row">
                    {row.label}
                  </th>
                  <td className="px-5 py-3.5 text-primary">{row.stoop}</td>
                  <td className="px-5 py-3.5 text-secondary">{row.slack}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-sm text-tertiary">
          Prices per person per month in US dollars. Stoop&apos;s paid plans are planned and not on
          sale yet. Slack&apos;s plans as published on slack.com/pricing, {SLACK_PRICES.checkedOn}.
        </p>
      </section>

      <section className="flex flex-col gap-8">
        <div className="flex max-w-2xl flex-col gap-3">
          <h2 className="font-brand font-bold text-3xl text-primary leading-tight tracking-tight sm:text-4xl">
            Where is Slack still the better choice?
          </h2>
          <p className="text-md text-secondary leading-body">
            Stoop is young. If any of these is how your team works, Slack is worth what it costs.
          </p>
        </div>
        <div className="grid gap-px overflow-hidden rounded-2xl border border-border-default bg-border-default sm:grid-cols-2">
          {SLACK_STILL_BETTER.map((item) => (
            <div className="flex flex-col gap-2 bg-surface p-6" key={item.title}>
              <h3 className="font-semibold text-md text-primary">{item.title}</h3>
              <p className="text-secondary text-sm leading-body">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="grid gap-10 lg:grid-cols-[1fr_2fr]">
        <h2 className="font-brand font-bold text-3xl text-primary leading-tight tracking-tight">
          Questions about switching
        </h2>
        <Faq items={SLACK_ALT_FAQ} />
      </section>
    </div>
  );
}
