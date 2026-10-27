import { ImageResponse } from 'next/og';

export const size = { width: 180, height: 180 };
export const contentType = 'image/png';

/**
 * The home-screen icon for iPhones, and the raster logo the Organization
 * structured data points at (search engines want a bitmap of at least 112
 * pixels). The same mark as `icon.svg`; colours are the brand's values from
 * DESIGN.md because the renderer cannot read CSS variables.
 */
export default function AppleIcon() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#b3401f',
      }}
    >
      {/* biome-ignore lint/a11y/noSvgWithoutTitle: an image renderer draws a <title> as visible text. */}
      <svg fill="none" height="132" viewBox="0 0 32 32" width="132">
        <path
          d="M7 24h6v-5h6v-5h6V9"
          stroke="#fff"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="3"
        />
      </svg>
    </div>,
    size,
  );
}
