import type { Faq } from '@/lib/content/types';
import { pageGraph, serializeJsonLd } from '@/lib/json-ld';

/** The structured data for one public page. See `lib/json-ld.ts`. */
export function JsonLd({ path, type, faq }: { path: string; type?: string; faq?: Faq[] }) {
  const options: { type?: string; faq?: Faq[] } = {};
  if (type) options.type = type;
  if (faq) options.faq = faq;
  return (
    <script
      // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD built from our own constants, never user input; `<` is escaped.
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(pageGraph(path, options)) }}
      type="application/ld+json"
    />
  );
}
