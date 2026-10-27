import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from '@/components/marketing/og-image';
import { perPersonMonthly } from '@/lib/marketing';

export const alt = 'Stoop: team chat, without the Slack bill';
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

/** The picture a link to Stoop shows in chats and on social sites. */
export default function OpengraphImage() {
  return renderOgImage({
    title: 'Team chat, without the Slack bill.',
    subtitle: `Open source. From ${perPersonMonthly('pro', 'USD', false)} a person, or free to host yourself.`,
  });
}
