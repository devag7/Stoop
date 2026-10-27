import { edition } from '@/lib/edition';
import { CONTACT_EMAIL } from '@/lib/marketing';
import { absoluteUrl } from '@/lib/site';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/** How long the file is valid. RFC 9116 asks for less than a year. */
const VALID_DAYS = 180;

/**
 * Where to report a security problem with the hosted service (RFC 9116). A
 * self-hosted install's contact is whoever runs it, so it has none.
 */
export function GET() {
  if (edition() === 'self-host') notFound();
  const expires = new Date(Date.now() + VALID_DAYS * 24 * 60 * 60 * 1000);
  expires.setUTCHours(0, 0, 0, 0);
  const body = [
    `Contact: mailto:${CONTACT_EMAIL}`,
    `Expires: ${expires.toISOString()}`,
    'Preferred-Languages: en',
    `Canonical: ${absoluteUrl('/.well-known/security.txt')}`,
    `Policy: ${absoluteUrl('/contact')}`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
