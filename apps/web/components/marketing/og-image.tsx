import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

/**
 * The link-preview pictures (`opengraph-image.tsx` files).
 *
 * Colours are written out here because the image renderer cannot read CSS
 * variables; they are the brand's own values from DESIGN.md. The headline is
 * set in Bricolage Grotesque, the brand face, from a `.woff` vendored in
 * `assets/fonts` (the renderer cannot read `.woff2`, which is all the
 * Fontsource variable package ships).
 */

export const OG_SIZE = { width: 1200, height: 630 };
export const OG_CONTENT_TYPE = 'image/png';

const FONT_FILE = 'bricolage-grotesque-latin-700-normal.woff';

/**
 * The font file, or `null` when it cannot be found. The working directory is
 * the web app under `next dev`, `next start` and Vercel, and the repository
 * root when the API server hosts Next in the self-hosted image; a missing font
 * falls back to the renderer's own rather than breaking the preview.
 */
async function brandFont(): Promise<ArrayBuffer | null> {
  for (const dir of [
    join(process.cwd(), 'assets/fonts'),
    join(process.cwd(), 'apps/web/assets/fonts'),
  ]) {
    try {
      const file = await readFile(join(dir, FONT_FILE));
      return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
    } catch {
      // Try the next place.
    }
  }
  return null;
}

export async function renderOgImage({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow?: string;
  title: string;
  subtitle: string;
}): Promise<ImageResponse> {
  const font = await brandFont();
  const brand = font ? 'Bricolage Grotesque' : undefined;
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
        <span style={{ fontSize: 48, fontWeight: 700, fontFamily: brand }}>Stoop</span>
        {eyebrow ? (
          <span
            style={{
              marginLeft: 12,
              padding: '8px 18px',
              borderRadius: 999,
              background: '#b3401f',
              fontSize: 26,
              fontWeight: 700,
            }}
          >
            {eyebrow}
          </span>
        ) : null}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
        <span
          style={{
            fontSize: 84,
            fontWeight: 700,
            lineHeight: 1.02,
            letterSpacing: -2,
            fontFamily: brand,
          }}
        >
          {title}
        </span>
        <span style={{ fontSize: 32, color: '#d9c5bd' }}>{subtitle}</span>
      </div>
    </div>,
    {
      ...OG_SIZE,
      ...(font ? { fonts: [{ name: 'Bricolage Grotesque', data: font, weight: 700 }] } : {}),
    },
  );
}
