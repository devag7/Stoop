import { pageMarkdown } from '@/lib/content/markdown';
import { edition } from '@/lib/edition';
import { absoluteUrl, pageForMarkdownName } from '@/lib/site';

export const dynamic = 'force-dynamic';

/**
 * The Markdown version of a public page. Reached through rewrites in
 * `next.config.ts`: `/pricing.md`, and `/pricing` itself when the request asks
 * for `Accept: text/markdown`.
 *
 * The response names the HTML page as canonical, so a search engine that finds
 * the Markdown copy credits the page rather than indexing a duplicate.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const page = edition() === 'cloud' ? pageForMarkdownName(name) : null;
  const body = page ? pageMarkdown(page) : null;
  if (!page || !body) {
    return new Response('Not found\n', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  return new Response(body, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      link: `<${absoluteUrl(page.path)}>; rel="canonical"`,
      vary: 'Accept',
      'cache-control': 'public, max-age=300',
    },
  });
}
