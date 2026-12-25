import { staticPageRoutes } from '../lib/page-routes';
import { SITE_URL } from '../lib/site';
import { type SitemapEntry, validateSitemapEntry } from '../lib/sitemap';
import { trainerSitemapEntries } from '../lib/trainers';

import type { APIRoute } from 'astro';

const pageMetadata = import.meta.glob<SitemapEntry | undefined>('./**/*.astro', { import: 'sitemap' });

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function indexablePageEntries() {
  const [pages, trainers] = await Promise.all([
    Promise.all(
      staticPageRoutes.map(async ({ file, route }) => ({
        loc: `${SITE_URL}${route}`,
        ...validateSitemapEntry(file, await pageMetadata[file]()),
      })),
    ),
    trainerSitemapEntries(),
  ]);

  return [
    ...pages,
    ...trainers.map(({ route, ...entry }) => ({ loc: `${SITE_URL}${route}`, ...validateSitemapEntry(route, entry) })),
  ].sort((a, b) => a.loc.localeCompare(b.loc));
}

export const GET: APIRoute = async () => {
  const urls = (await indexablePageEntries())
    .map(
      entry =>
        `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>\n    <lastmod>${entry.updated}</lastmod>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>\n`,
    )
    .join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`;

  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
