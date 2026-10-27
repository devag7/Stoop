import type { Faq as FaqItem } from '@/lib/content/types';
import { CaretDown } from '@phosphor-icons/react/dist/ssr';

/**
 * Questions and answers. Each question is an `h3` inside its `<summary>`, so
 * the page outline lists them and a reader of the HTML sees questions, not
 * bare disclosure widgets. The same list feeds the page's FAQPage data.
 */
export function Faq({ items }: { items: FaqItem[] }) {
  return (
    <div className="divide-y divide-border-default border-border-default border-y">
      {items.map((item) => (
        <details className="group py-5" key={item.q}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-primary [&::-webkit-details-marker]:hidden">
            <h3 className="font-semibold text-md">{item.q}</h3>
            <CaretDown
              aria-hidden="true"
              className="shrink-0 text-secondary transition-transform duration-fast group-open:rotate-180"
              size={18}
            />
          </summary>
          <p className="mt-3 max-w-2xl text-md text-secondary leading-body">{item.a}</p>
        </details>
      ))}
    </div>
  );
}
