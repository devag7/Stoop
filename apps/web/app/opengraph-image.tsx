import { ImageResponse } from 'next/og';

export const alt = 'Stoop: team chat, without the Slack bill';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/**
 * The picture a link to Stoop shows in chats and on social sites. Colours are
 * written out here because an image renderer cannot read CSS variables; they
 * are the brand's own values from DESIGN.md.
 */
export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 80,
        background: '#2a1915',
        color: '#ffffff',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        {/* biome-ignore lint/a11y/noSvgWithoutTitle: an image renderer draws a <title> as visible text; the picture's alt text names it. */}
        <svg fill="none" height="72" viewBox="0 0 32 32" width="72">
          <rect fill="#b3401f" height="32" rx="8" width="32" />
          <path
            d="M7 24h6v-5h6v-5h6V9"
            stroke="#fff"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
          />
        </svg>
        <span style={{ fontSize: 48, fontWeight: 700 }}>Stoop</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <span style={{ fontSize: 84, fontWeight: 700, lineHeight: 1.02, letterSpacing: -2 }}>
          Team chat, without the Slack bill.
        </span>
        <span style={{ fontSize: 32, color: '#d9c5bd' }}>
          Open source. From $4 a person, or free to host yourself.
        </span>
      </div>
    </div>,
    size,
  );
}
