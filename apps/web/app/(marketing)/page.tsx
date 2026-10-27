import { JsonLd } from '@/components/marketing/JsonLd';
import { Landing } from '@/components/marketing/Landing';
import { Signpost } from '@/components/marketing/Signpost';
import { HOME_FAQ } from '@/lib/content/home';
import { edition } from '@/lib/edition';
import { pageMetadata } from '@/lib/site';
import type { Metadata } from 'next';
import { connection } from 'next/server';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  if (edition() === 'self-host') return {};
  return pageMetadata('/');
}

export default async function HomePage() {
  await connection();
  if (edition() === 'self-host') return <Signpost />;
  return (
    <>
      <JsonLd faq={HOME_FAQ} path="/" />
      <Landing />
    </>
  );
}
