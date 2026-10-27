import type { MetadataRoute } from 'next';

/** Lets Stoop be installed from the browser, which is how iPhones get it. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Stoop',
    short_name: 'Stoop',
    description: 'Open-source team chat.',
    start_url: '/w',
    display: 'standalone',
    background_color: '#faf7f2',
    theme_color: '#2a1915',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
