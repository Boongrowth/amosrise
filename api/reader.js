export const config = {
  runtime: 'edge',
};

const PROJECT_ID = 'growth-refinery';
const COLLECTION_NAME = 'articles';
const SITE_NAME = 'AmosRise';
const DEFAULT_COVER = 'https://images.unsplash.com/photo-1461749280684-dccba630e2f6?w=1200&q=80';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeImageUrl(url, fallback = DEFAULT_COVER) {
  if (!url || !String(url).trim()) return fallback;
  try {
    const parsed = new URL(String(url).trim());
    if (parsed.hostname.includes('dropbox.com')) {
      parsed.searchParams.delete('dl');
      parsed.searchParams.set('raw', '1');
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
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
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = unwrapFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function parseFirestoreDoc(docJson) {
  if (!docJson || !docJson.fields) return null;
  const data = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    data[k] = unwrapFirestoreValue(v);
  }
  const nameParts = (docJson.name || '').split('/');
  data.id = nameParts[nameParts.length - 1] || '';
  return data;
}

async function fetchArticleBySlug(slug) {
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

  // 1. Direct lookup by document ID (slug-as-doc-id)
  const directRes = await fetch(`${baseUrl}/${COLLECTION_NAME}/${encodeURIComponent(slug)}`, {
    headers: { Accept: 'application/json' },
  });

  if (directRes.ok) {
    const directJson = await directRes.json();
    const post = parseFirestoreDoc(directJson);
    if (post && (post.status || 'published') === 'published') {
      return post;
    }
  }

  // 2. Fallback structured query by `slug` field
  const queryRes = await fetch(`${baseUrl}:runQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: COLLECTION_NAME }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'slug' },
                  op: 'EQUAL',
                  value: { stringValue: slug },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'status' },
                  op: 'EQUAL',
                  value: { stringValue: 'published' },
                },
              },
            ],
          },
        },
        limit: 1,
      },
    }),
  });

  if (!queryRes.ok) return null;
  const rows = await queryRes.json();
  const match = Array.isArray(rows) ? rows.find((r) => r.document) : null;
  return match ? parseFirestoreDoc(match.document) : null;
}

export default async function handler(req) {
  const url = new URL(req.url);
  const slugParam =
    url.searchParams.get('slug') ||
    url.searchParams.get('id') ||
    url.pathname.match(/\/(?:article|post)\/([^/?#]+)/i)?.[1] ||
    '';
  const slug = decodeURIComponent(slugParam).trim();

  const origin = `${url.protocol}//${url.host}`;
  const canonicalUrl = slug ? `${origin}/article/${encodeURIComponent(slug)}` : `${origin}/reader.html`;
  const readerRedirectUrl = slug
    ? `${origin}/reader.html?id=${encodeURIComponent(slug)}`
    : `${origin}/reader.html`;

  const post = slug ? await fetchArticleBySlug(slug) : null;

  const title = post?.seo?.metaTitle || post?.title || `Article Reader — ${SITE_NAME}`;
  const fullTitle = title.includes(SITE_NAME) ? title : `${title} — ${SITE_NAME}`;
  const description = (
    post?.seo?.metaDescription ||
    post?.excerpt ||
    'Ideas, code, and stories worth sharing on AmosRise.'
  ).slice(0, 160);
  const image = normalizeImageUrl(post?.coverImage, DEFAULT_COVER);
  const authorName =
    typeof post?.author === 'object' && post?.author !== null
      ? post.author.name || SITE_NAME
      : post?.author || SITE_NAME;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="author" content="${escapeHtml(authorName)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">

  <meta property="og:type" content="article">
  <meta property="og:site_name" content="${escapeHtml(SITE_NAME)}">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${escapeHtml(image)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(fullTitle)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${escapeHtml(image)}">
  <meta http-equiv="refresh" content="0;url=${escapeHtml(readerRedirectUrl)}">
</head>
<body>
  <p>Loading <a href="${escapeHtml(readerRedirectUrl)}">${escapeHtml(fullTitle)}</a>...</p>
  <script>window.location.replace(${JSON.stringify(readerRedirectUrl)});</script>
</body>
</html>`;

  return new Response(html, {
    status: post ? 200 : 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=86400',
    },
  });
}
