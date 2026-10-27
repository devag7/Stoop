import { JsonLd } from '@/components/marketing/JsonLd';
import { CONTACT_ANSWER, CONTACT_TOPICS } from '@/lib/content/contact';
import { CONTACT_EMAIL, OPERATOR, POSTAL_ADDRESS } from '@/lib/marketing';
import { requireCloud } from '@/lib/require-cloud';
import { pageMetadata } from '@/lib/site';
import { EnvelopeSimple, MapPin } from '@phosphor-icons/react/dist/ssr';
import type { Metadata } from 'next';

export async function generateMetadata(): Promise<Metadata> {
  await requireCloud();
  return pageMetadata('/contact');
}

export default async function ContactPage() {
  await requireCloud();
  return (
    <section className="mx-auto flex max-w-3xl flex-col gap-12 px-4 py-16 sm:px-6">
      <JsonLd path="/contact" type="ContactPage" />
      <div className="flex flex-col gap-3">
        <h1 className="font-brand font-bold text-4xl text-primary tracking-tight sm:text-5xl">
          Contact
        </h1>
        <p className="text-md text-secondary leading-body">{CONTACT_ANSWER}</p>
      </div>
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
      <section className="flex flex-col gap-6">
        <h2 className="font-brand font-bold text-3xl text-primary tracking-tight">
          What can I write to you about?
        </h2>
        <div className="flex flex-col divide-y divide-border-default border-border-default border-y">
          {CONTACT_TOPICS.map((topic) => (
            <div className="flex flex-col gap-1.5 py-5" key={topic.title}>
              <h3 className="font-semibold text-md text-primary">{topic.title}</h3>
              <p className="text-md text-secondary leading-body">{topic.body}</p>
            </div>
          ))}
        </div>
      </section>
    </section>
  );
}
