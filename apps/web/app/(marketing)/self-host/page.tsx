import { Faq } from '@/components/marketing/Faq';
import { JsonLd } from '@/components/marketing/JsonLd';
import {
  INSTALL_COMMAND,
  INSTALL_STEPS,
  PARTS,
  SELF_HOST_ANSWER,
  SELF_HOST_FAQ,
  SELF_HOST_PASSAGE,
} from '@/lib/content/self-host';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import type { Icon } from '@phosphor-icons/react';
import { Database, HardDrives, Lightning, Package } from '@phosphor-icons/react/dist/ssr';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/self-host');
}

/** One icon per container, in the order `PARTS` lists them. */
const PART_ICONS: Icon[] = [Package, Database, HardDrives, Lightning];

export default async function SelfHostPage() {
  await requireCloud();
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-16 px-4 py-16 sm:px-6">
      <JsonLd faq={SELF_HOST_FAQ} path="/self-host" />
      <div className="flex flex-col gap-4">
        <h1 className="font-brand font-bold text-5xl text-primary tracking-tighter sm:text-6xl">
          Run Stoop yourself.
        </h1>
        <p className="max-w-2xl text-lg text-secondary leading-body">{SELF_HOST_ANSWER}</p>
      </div>

      <section className="flex flex-col gap-4">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          How do I install it?
        </h2>
        <pre className="whitespace-pre-wrap break-all rounded-2xl bg-rail p-5 font-mono text-on-chrome text-sm leading-relaxed">
          <code>{INSTALL_COMMAND}</code>
        </pre>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-md text-secondary leading-body marker:font-semibold marker:text-primary">
          {INSTALL_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          What runs on the server?
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {PARTS.map((part, index) => {
            const PartIcon = PART_ICONS[index] ?? Package;
            return (
              <Part icon={<PartIcon size={22} />} key={part.title} title={part.title}>
                {part.body}
              </Part>
            );
          })}
        </div>
        <p className="text-md text-secondary leading-body">{SELF_HOST_PASSAGE}</p>
      </section>

      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          Questions about self-hosting
        </h2>
        <Faq items={SELF_HOST_FAQ} />
      </section>
    </div>
  );
}

function Part({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex gap-4 rounded-2xl border border-border-default bg-surface p-6">
      <span
        aria-hidden="true"
        className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent-subtle-text"
      >
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold text-md text-primary">{title}</h3>
        <p className="text-secondary text-sm leading-body">{children}</p>
      </div>
    </div>
  );
}
