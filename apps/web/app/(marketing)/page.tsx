import { FAQ } from '@/components/marketing/Faq';
import { Landing } from '@/components/marketing/Landing';
import { Signpost } from '@/components/marketing/Signpost';
import { edition, siteUrl } from '@/lib/edition';
import { PRICES, perPersonMonthly } from '@/lib/marketing';
import type { Metadata } from 'next';
import { connection } from 'next/server';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  if (edition() === 'self-host') return {};
  const url = siteUrl();
  return {
    title: { absolute: 'Stoop: open-source team chat, without the Slack bill' },
    description: `Channels, threads, huddles, docs and an AI assistant for ${perPersonMonthly('pro', 'USD', false)} a person a month, or free forever when you host it yourself.`,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      url,
      siteName: 'Stoop',
      title: 'Team chat, without the Slack bill',
      description: 'Open-source team chat with huddles, docs and an AI assistant.',
    },
    twitter: { card: 'summary_large_image' },
  };
}

export default async function HomePage() {
  await connection();
  if (edition() === 'self-host') return <Signpost />;

  // Structured data for search engines: what the product is, what it costs,
  // and the questions the page answers. Built from the same constants the page
  // renders, so the two cannot disagree.
  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Stoop',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web, Android',
      url: siteUrl(),
      offers: [
        { '@type': 'Offer', name: 'Free', price: '0', priceCurrency: 'USD' },
        {
          '@type': 'Offer',
          name: 'Pro',
          price: String(PRICES.pro.USD.monthly / 100),
          priceCurrency: 'USD',
        },
        {
          '@type': 'Offer',
          name: 'Business',
          price: String(PRICES.business.USD.monthly / 100),
          priceCurrency: 'USD',
        },
      ],
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQ.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    },
  ];

  return (
    <>
      <script
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD built from our own constants, never user input.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
        type="application/ld+json"
      />
      <Landing />
    </>
  );
}
