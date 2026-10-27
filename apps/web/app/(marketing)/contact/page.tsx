import { CONTACT_EMAIL, OPERATOR, POSTAL_ADDRESS } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { EnvelopeSimple, MapPin } from '@phosphor-icons/react/dist/ssr';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Contact' };

export default async function ContactPage() {
  await requireCloud();
  return (
    <section className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-16 sm:px-6">
      <header className="flex flex-col gap-3">
        <h1 className="font-brand font-bold text-4xl text-primary tracking-tight sm:text-5xl">
          Contact
        </h1>
        <p className="text-md text-secondary leading-body">
          Questions about Stoop, a plan, a payment or your data. A person reads every message and
          replies within two working days.
        </p>
      </header>
      <dl className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-2xl border border-border-default bg-surface p-6">
          <dt className="flex items-center gap-2 font-semibold text-primary">
            <EnvelopeSimple aria-hidden="true" size={20} /> Email
          </dt>
          <dd>
            <a className="text-link text-md hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
          </dd>
        </div>
        <div className="flex flex-col gap-2 rounded-2xl border border-border-default bg-surface p-6">
          <dt className="flex items-center gap-2 font-semibold text-primary">
            <MapPin aria-hidden="true" size={20} /> Operated by
          </dt>
          <dd className="text-md text-secondary">
            {OPERATOR}
            {POSTAL_ADDRESS ? (
              <span className="mt-1 block whitespace-pre-line">{POSTAL_ADDRESS}</span>
            ) : null}
          </dd>
        </div>
      </dl>
    </section>
  );
}
