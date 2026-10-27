import { LEGAL_UPDATED } from '@/lib/marketing';
import { publicPage } from '@/lib/site';
import type { ReactNode } from 'react';
import { JsonLd } from './JsonLd';

/** A plain, readable page of terms: a title, the date, and numbered sections. */
export function LegalPage({
  path,
  intro,
  sections,
}: {
  /** The page's entry in `PUBLIC_PAGES`, which also names it. */
  path: string;
  intro: ReactNode;
  sections: { heading: string; body: ReactNode }[];
}) {
  return (
    <article className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-16 sm:px-6">
      <JsonLd path={path} />
      <div className="flex flex-col gap-3">
        <h1 className="font-brand font-bold text-4xl text-primary tracking-tight sm:text-5xl">
          {publicPage(path).name}
        </h1>
        <p className="text-sm text-tertiary">Last updated {LEGAL_UPDATED}</p>
        <div className="text-md text-secondary leading-body">{intro}</div>
      </div>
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
