#!/usr/bin/env node
/**
 * Tells IndexNow (Bing, Yandex, Seznam, Naver and others) that the public
 * pages changed, so they recrawl them soon instead of whenever they next pass.
 * Run after a production deploy:
 *
 *   node apps/web/scripts/indexnow-ping.mjs              # https://stoop.devshipit.com
 *   node apps/web/scripts/indexnow-ping.mjs https://...  # another address
 *
 * It reads the URLs from the live sitemap, so it always matches PUBLIC_PAGES.
 * The key is public by design: IndexNow proves ownership by fetching
 * `/<key>.txt` from the same host (`apps/web/public/`). Google does not use
 * IndexNow; for Google, the sitemap in Search Console does this job.
 */

const KEY = '1c5e234d7eabf562e8053ad582072e84';
const site = (process.argv[2] ?? 'https://stoop.devshipit.com').replace(/\/+$/, '');
const host = new URL(site).host;

const sitemap = await fetch(`${site}/sitemap.xml`);
if (!sitemap.ok) {
  console.error(`sitemap.xml returned ${sitemap.status}; is the site live at ${site}?`);
  process.exit(1);
}
const urls = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
if (urls.length === 0) {
  console.error('sitemap.xml lists no pages.');
  process.exit(1);
}

const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host, key: KEY, keyLocation: `${site}/${KEY}.txt`, urlList: urls }),
});
// 200 and 202 both mean accepted; 403 means the key file was not found on the host.
console.log(`IndexNow answered ${response.status} for ${urls.length} URLs.`);
if (response.status !== 200 && response.status !== 202) process.exit(1);
