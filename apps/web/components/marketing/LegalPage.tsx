import { LEGAL_UPDATED } from '@/lib/marketing';
import type { ReactNode } from 'react';

/** A plain, readable page of terms: a title, the date, and numbered sections. */
export function LegalPage({
  title,
  intro,
  sections,
}: {
  title: string;
  intro: ReactNode;
  sections: { heading: string; body: ReactNode }[];
}) {
  return (
    <article className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-16 sm:px-6">
      <header className="flex flex-col gap-3">
        <h1 className="font-brand font-bold text-4xl text-primary tracking-tight sm:text-5xl">
          {title}
        </h1>
        <p className="text-sm text-tertiary">Last updated {LEGAL_UPDATED}</p>
        <div className="text-md text-secondary leading-body">{intro}</div>
      </header>
      <ol className="flex flex-col gap-8">
        {sections.map((section, index) => (
          <li className="flex flex-col gap-2" key={section.heading}>
            <h2 className="font-semibold text-lg text-primary">
              {index + 1}. {section.heading}
            </h2>
            <div className="flex flex-col gap-3 text-md text-secondary leading-body">
              {section.body}
            </div>
          </li>
        ))}
      </ol>
    </article>
  );
}
