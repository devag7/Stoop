/**
 * Tailwind v4 is a PostCSS plugin in its own package — there is no
 * `tailwind.config.js` and no `autoprefixer` entry. The theme lives in CSS,
 * in `@sprintwire/ui`.
 *
 * @type {import('postcss-load-config').Config}
 */
const config = {
  plugins: {
    '@tailwindcss/postcss': {},
  },
};

export default config;
