export const config = {
  runtime: 'edge',
};

const PROJECT_ID = 'amosrise-73898';
const COLLECTION_NAME = 'articles';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unwrapFirestoreValue(val) {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(unwrapFirestoreValue);
  }
  if ('mapValue' in val) {
    const out = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = unwrapFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function toIsoDate(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export default async function handler(req) {
  const url = new URL(req.url);
  const origin = `${url.protocol}//${url.host}`;
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

  const staticRoutes = [
    { loc: `${origin}/`, priority: '1.0', changefreq: 'daily' },
    { loc: `${origin}/privacy.html`, priority: '0.3', changefreq: 'monthly' },
    { loc: `${origin}/disclosure.html`, priority: '0.3', changefreq: 'monthly' },
  ];

  const articleUrls = [];
  const seenLocs = new Set(staticRoutes.map((r) => r.loc));
  let fetchSucceeded = false;

  try {
    const res = await fetch(`${baseUrl}:runQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: COLLECTION_NAME }],
          orderBy: [
            { field: { fieldPath: 'publishedAt' }, direction: 'DESCENDING' },
          ],
          limit: 500,
        },
      }),
    });

    if (res.ok) {
      fetchSucceeded = true;
      const rows = await res.json();
      for (const row of Array.isArray(rows) ? rows : []) {
        const doc = row.document;
        if (!doc?.fields) continue;

        const fields = {};
        for (const [k, v] of Object.entries(doc.fields)) {
          fields[k] = unwrapFirestoreValue(v);
        }

        // Skip drafts/unpublished; allow docs where status is 'published' or omitted
        if (fields.status && String(fields.status).toLowerCase() !== 'published') {
          continue;
        }

        const docId = (doc.name || '').split('/').pop() || '';
        const slug = String(fields.slug || docId).trim();
        if (!slug) continue;

        const loc = `${origin}/article/${encodeURIComponent(slug)}`;
        if (seenLocs.has(loc)) continue;
        seenLocs.add(loc);

        const lastmod =
          toIsoDate(fields.updatedAt) ||
          toIsoDate(fields.publishedAt) ||
          toIsoDate(fields.createdAt);

        articleUrls.push({
          loc,
          lastmod,
          priority: '0.8',
          changefreq: 'weekly',
        });
      }
    } else {
      console.error('Sitemap Firestore error:', res.status, await res.text());
    }
  } catch (err) {
    console.error('Sitemap query failed:', err);
  }

  const staticXml = staticRoutes
    .map(
      (r) => `  <url>
    <loc>${escapeXml(r.loc)}</loc>
    <changefreq>${r.changefreq}</changefreq>
    <priority>${r.priority}</priority>
  </url>`
    )
    .join('\n');

  const articleXml = articleUrls
    .map(
      (a) => `  <url>
    <loc>${escapeXml(a.loc)}</loc>${a.lastmod ? `\n    <lastmod>${escapeXml(a.lastmod)}</lastmod>` : ''}
    <changefreq>${a.changefreq}</changefreq>
    <priority>${a.priority}</priority>
  </url>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${staticXml}
${articleXml}
</urlset>`;

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': fetchSucceeded
        ? 'public, s-maxage=3600, stale-while-revalidate=86400'
        : 'public, s-maxage=60',
    },
  });
}
