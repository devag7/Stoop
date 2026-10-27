import { allMarkdown } from '@/lib/content/markdown';
import { edition } from '@/lib/edition';
import { PUBLIC_PAGES } from '@/lib/site';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** Every public page with a Markdown version, in one document (llmstxt.org). */
export function GET() {
  if (edition() === 'self-host') notFound();
  return new Response(allMarkdown(PUBLIC_PAGES), {
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}
