import { CONTACT_EMAIL, SLACK_PRICES, perPersonMonthly } from '@/lib/marketing';
import {
  ArrowRight,
  At,
  BookmarkSimple,
  ChatCircleText,
  FileText,
  FlowArrow,
  Headphones,
  MagnifyingGlass,
  Sparkle,
} from '@phosphor-icons/react/dist/ssr';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Faq } from './Faq';
import { PricingPlans } from './PricingPlans';
import { ProductShot } from './ProductShot';
import { button } from './button';

const INSTALL =
  'curl -fsSL https://raw.githubusercontent.com/devag7/stoop/main/infra/install.sh | bash';

/**
 * The home page of the hosted product.
 *
 * One idea per section, in the order a buyer asks: what is it, what does it
 * cost against what I pay now, what does it do, can I run it myself, how much,
 * and the questions left over. Every picture of the product is a screenshot of
 * the product.
 */
export function Landing() {
  return (
    <>
      {/* Hero: the claim, the two actions, and the app itself. */}
      <section className="relative overflow-hidden">
        <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 pt-16 sm:px-6 md:pt-24">
          <div className="flex max-w-3xl flex-col gap-6">
            <h1 className="font-brand font-bold text-5xl text-primary leading-[1.02] tracking-tighter sm:text-6xl lg:text-7xl">
              Team chat, without the Slack bill.
            </h1>
            <p className="max-w-2xl text-lg text-secondary leading-body">
              Channels, threads, huddles, docs and an assistant that knows your conversations. From{' '}
              {perPersonMonthly('pro', 'USD', false)} a person, or free forever if you host it
              yourself.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Link className={button('primary', 'lg')} href="/sign-up">
                Start free
                <ArrowRight aria-hidden="true" size={18} weight="bold" />
              </Link>
              <Link className={button('secondary', 'lg')} href="/pricing">
                See pricing
              </Link>
            </div>
            <p className="text-sm text-tertiary">
              No card needed · Open source under Apache-2.0 · Pay in ₹ or $
            </p>
          </div>
          <div className="relative z-10 -mb-24 md:-mb-40">
            <ProductShot
              alt="Stoop: the #design channel with a thread open beside it"
              height={1800}
              name="channel"
              priority
              sizes="(min-width: 1152px) 1104px, 100vw"
              width={2880}
            />
          </div>
        </div>
      </section>

      {/* The price, against what most teams pay now. */}
      <section className="border-border-subtle border-y bg-sunken pt-36 pb-16 md:pt-52">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_1.4fr] lg:items-center">
          <div className="flex flex-col gap-3">
            <h2 className="font-brand font-bold text-4xl text-primary leading-tight tracking-tight">
              Less than half of what you pay now.
            </h2>
            <p className="text-md text-secondary leading-body">
              The same everyday features at a price a growing team does not have to think about.
            </p>
          </div>
          <div className="grid gap-px overflow-hidden rounded-2xl border border-border-default bg-border-default sm:grid-cols-2">
            <PriceCompare
              plan="Pro"
              slack={`$${SLACK_PRICES.pro.toFixed(2)}`}
              stoop={perPersonMonthly('pro', 'USD', false)}
            />
            <PriceCompare
              plan="Business"
              slack={`$${SLACK_PRICES.businessPlus}`}
              slackPlan="Business+"
              stoop={perPersonMonthly('business', 'USD', false)}
            />
            <p className="bg-surface px-6 py-3 text-tertiary text-xs sm:col-span-2">
              Per person per month, billed monthly. Slack&apos;s list prices from slack.com/pricing,{' '}
              {SLACK_PRICES.checkedOn}.
            </p>
          </div>
        </div>
      </section>

      {/* What it does: one large picture, then the rest as a dense grid. */}
      <section className="scroll-mt-20 py-24" id="features">
        <div className="mx-auto flex max-w-6xl flex-col gap-14 px-4 sm:px-6">
          <div className="max-w-2xl">
            <h2 className="font-brand font-bold text-4xl text-primary leading-tight tracking-tight sm:text-5xl">
              Everything a team says, in one place.
            </h2>
          </div>

          <div className="grid gap-4 lg:grid-cols-6">
            <Tile
              className="lg:col-span-4 lg:row-span-2"
              icon={<ChatCircleText size={22} />}
              title="Conversations that stay organised"
            >
              <div className="grid flex-1 gap-8 sm:grid-cols-[1fr_200px]">
                <div className="flex flex-col gap-6">
                  <p>
                    Channels for every team and topic, threads so side conversations do not bury the
                    main one, and DMs for everything else. Reactions, pins, drafts that survive
                    closing the tab, and messages you can schedule.
                  </p>
                  <ul className="mt-auto flex flex-col gap-3 text-sm">
                    <Point icon={<At size={18} />}>
                      Mentions highlighted, yours in a warmer colour
                    </Point>
                    <Point icon={<BookmarkSimple size={18} />}>
                      Save for later, with a reminder
                    </Point>
                    <Point icon={<MagnifyingGlass size={18} />}>
                      Search with <code className="font-mono text-xs">from:@ada in:#design</code>
                    </Point>
                  </ul>
                </div>
                <div className="hidden sm:block">
                  <ProductShot
                    alt="Stoop on a phone"
                    className="rounded-[22px] border-4 shadow-lg"
                    height={1688}
                    name="phone"
                    sizes="200px"
                    width={780}
                  />
                </div>
              </div>
            </Tile>
            <Tile className="lg:col-span-2" icon={<Headphones size={22} />} title="Huddles">
              <p>
                Talk and share a screen in one click, right from the channel. Audio goes between
                browsers directly, not through our servers.
              </p>
            </Tile>
            <Tile
              className="lg:col-span-2"
              icon={<Sparkle size={22} />}
              title="An assistant that reads the room"
            >
              <p>
                Ask what you missed, find the decision, draft the reply. It never changes anything
                without your yes, and Claude can work in your workspace over MCP.
              </p>
            </Tile>
            <Tile
              className="lg:col-span-3"
              icon={<FileText size={22} />}
              title="Docs, written together"
            >
              <p>
                Notes, specs and runbooks next to the conversation, edited live by everyone at once.
              </p>
            </Tile>
            <Tile
              className="lg:col-span-3"
              icon={<FlowArrow size={22} />}
              title="Workflows and Later"
            >
              <p>
                Simple automations for the things you do by hand every week, and a to-do list made
                of the messages you mean to come back to.
              </p>
            </Tile>
          </div>
        </div>
      </section>

      {/* Self-host: the open-source promise, made concrete. */}
      <section className="bg-chrome py-24 text-on-chrome">
        <div className="mx-auto grid max-w-6xl gap-12 px-4 sm:px-6 lg:grid-cols-2 lg:items-center">
          <div className="flex flex-col gap-5">
            <h2 className="font-brand font-bold text-4xl leading-tight tracking-tight sm:text-5xl">
              Or run it yourself, free.
            </h2>
            <p className="max-w-lg text-lg text-on-chrome-muted leading-body">
              Every feature, no seat limits, your server, your data. Four containers on any Linux
              box with Docker: the app, Postgres, Valkey and file storage.
            </p>
            <div>
              <Link className={button('secondary')} href="/self-host">
                Read the self-host guide
              </Link>
            </div>
          </div>
          <div className="overflow-hidden rounded-2xl border border-border-on-chrome bg-rail">
            <p className="border-border-on-chrome border-b px-5 py-3 font-mono text-on-chrome-faint text-xs">
              One command
            </p>
            <pre className="whitespace-pre-wrap break-all px-5 py-5 font-mono text-on-chrome text-sm leading-relaxed">
              <code>{INSTALL}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Pricing teaser. */}
      <section className="py-24">
        <div className="mx-auto flex max-w-6xl flex-col gap-12 px-4 sm:px-6">
          <div className="flex flex-col gap-3">
            <h2 className="font-brand font-bold text-4xl text-primary leading-tight tracking-tight sm:text-5xl">
              Simple pricing.
            </h2>
            <p className="text-md text-secondary">
              Pay per person, monthly or yearly with 20% off.{' '}
              <Link className="font-semibold text-link hover:underline" href="/pricing">
                Compare every plan
              </Link>
            </p>
          </div>
          <PricingPlans />
        </div>
      </section>

      {/* Questions left over. */}
      <section className="border-border-subtle border-t py-24">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 sm:px-6 lg:grid-cols-[1fr_2fr]">
          <div className="flex flex-col gap-3">
            <h2 className="font-brand font-bold text-4xl text-primary leading-tight tracking-tight">
              Questions
            </h2>
            <p className="text-md text-secondary">
              Something else?{' '}
              <a
                className="font-semibold text-link hover:underline"
                href={`mailto:${CONTACT_EMAIL}`}
              >
                {CONTACT_EMAIL}
              </a>
            </p>
          </div>
          <Faq />
        </div>
      </section>

      {/* The last word. */}
      <section className="px-4 pb-24 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col items-start gap-6 rounded-2xl bg-accent px-8 py-14 text-on-accent sm:px-14">
          <h2 className="max-w-2xl font-brand font-bold text-4xl leading-tight tracking-tight sm:text-5xl">
            Bring the team. Keep the budget.
          </h2>
          <Link
            className="inline-flex h-12 items-center gap-2 rounded-lg bg-surface px-6 font-semibold text-md text-primary shadow-xs transition-transform duration-fast active:scale-[0.98]"
            href="/sign-up"
          >
            Start free
            <ArrowRight aria-hidden="true" size={18} weight="bold" />
          </Link>
        </div>
      </section>
    </>
  );
}

function PriceCompare({
  plan,
  slack,
  slackPlan,
  stoop,
}: {
  plan: string;
  slack: string;
  slackPlan?: string;
  stoop: string;
}) {
  return (
    <div className="flex flex-col gap-4 bg-surface px-6 py-7">
      <p className="font-semibold text-primary text-sm">{plan}</p>
      <div className="flex items-end gap-6">
        <div>
          <p className="font-brand font-bold text-5xl text-accent tracking-tighter">{stoop}</p>
          <p className="mt-1 text-secondary text-sm">Stoop {plan}</p>
        </div>
        <div className="pb-1">
          <p className="font-brand font-bold text-2xl text-tertiary tracking-tight line-through decoration-2">
            {slack}
          </p>
          <p className="mt-1 text-sm text-tertiary">Slack {slackPlan ?? plan}</p>
        </div>
      </div>
    </div>
  );
}

function Tile({
  icon,
  title,
  children,
  className,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`flex flex-col gap-3 rounded-2xl border border-border-default bg-surface p-7 text-md text-secondary leading-body ${className ?? ''}`}
    >
      <span
        aria-hidden="true"
        className="flex size-11 items-center justify-center rounded-xl bg-accent-subtle text-accent-subtle-text"
      >
        {icon}
      </span>
      <h3 className="font-brand font-bold text-2xl text-primary tracking-tight">{title}</h3>
      {children}
    </section>
  );
}

function Point({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 text-primary">
      <span aria-hidden="true" className="flex text-accent">
        {icon}
      </span>
      <span>{children}</span>
    </li>
  );
}
