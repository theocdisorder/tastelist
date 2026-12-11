// TasteList link previews (Netlify Edge Function)
// Put this file in your repo at: netlify/edge-functions/post-previews.js
// When a link like https://tastelist.app/?u=aditi&post=<id> is opened, by a person or by the
// iMessage / WhatsApp / Slack preview reader, this fills the page's preview tags with that post:
// "Aditi on TasteList", her words, and the artwork. Everything else passes straight through unchanged.
//
// It reads posts with the same public key the app uses, so it can only see what a signed-out
// visitor could see: posts from public profiles. Private posts get the normal TasteList preview.

const SUPABASE_URL = 'https://dqjsenstzcmbsvmmtypd.supabase.co';
const SUPABASE_KEY = 'sb_publishable_T3tizMfDuTlY9VIbpU--nw_URMN0B1-';
const POST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_IMAGE = 'https://tastelist.app/og-image.png';

export default async (request, context) => {
  const url = new URL(request.url);
  const postId = url.searchParams.get('post');
  const page = await context.next();                       // the normal page
  if (request.method !== 'GET' || !postId || !POST_ID.test(postId)) return page;
  if (!(page.headers.get('content-type') || '').includes('text/html')) return page;

  let post = null;
  try { post = await loadPost(postId); } catch (_) {}
  if (!post) return page;

  const html = await page.text();
  const headers = new Headers(page.headers);
  headers.delete('content-length');
  headers.set('cache-control', 'public, max-age=300');
  return new Response(withPreviewTags(html, previewFor(post, url)), { status: page.status, headers });
};

// Runs only for the home page address, which is where post links point.
export const config = { path: '/' };

async function loadPost(id) {
  const select = 'id,type,label,sub,note,art_url,catalog_item,is_private,profiles(username,display_name,avatar_url)';
  const res = await fetch(`${SUPABASE_URL}/rest/v1/activity_feed?id=eq.${id}&select=${encodeURIComponent(select)}&limit=1`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, Accept: 'application/json' },
  });
  if (!res.ok) return null;
  const rows = await res.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  return row && !row.is_private ? row : null;
}

function firstName(p) {
  const full = String(p?.display_name || '').trim();
  return full ? full.split(/\s+/)[0] : (p?.username || 'A friend');
}
function clip(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}
const hideSpoilers = t => String(t || '').replace(/\|\|[\s\S]+?\|\|/g, '[spoiler]');

function previewFor(row, url) {
  const who = firstName(row.profiles);
  const ci = row.catalog_item || {};
  const note = clip(hideSpoilers(row.note), 220);
  let about = '', image = '', fallback = '';
  if (ci.kind === 'text_post') {
    const a = ci.attachment || {};
    about = a.title || '';
    image = a.art || row.art_url || '';
    fallback = about ? `${who} posted about ${about}${a.year ? ` (${a.year})` : ''}.` : `${who} shared a post on TasteList.`;
  } else if (ci.kind === 'currently_into') {
    const items = (ci.items || []).filter(i => i && i.title);
    image = (items.find(i => i.art) || {}).art || '';
    const names = items.slice(0, 4).map(i => i.title);
    fallback = names.length ? `${String(ci.heading || '').trim() || 'Currently into'}: ${names.join(', ')}${items.length > 4 ? ' and more' : ''}.` : `What ${who} is into right now.`;
  } else {
    about = row.label || ci.title || '';
    image = row.art_url || ci.art || '';
    fallback = [row.sub, row.label].filter(Boolean).join(': ') || `${who} on TasteList`;
  }
  // Like X: the post's own words go in the title, since iMessage and Facebook show only the title.
  const subject = ci.kind === 'currently_into' ? 'Currently into' : about;
  const title = note
    ? `${who} on TasteList: “${clip(note, 180)}”`
    : subject ? `${who} on TasteList: ${subject}` : `${who} on TasteList`;
  // Her full words go in the description too: apps with room (Facebook, WhatsApp, Slack) show more of them.
  const description = note ? clip(hideSpoilers(row.note), 300) : clip(fallback, 220);
  return {
    title: clip(title, 200),
    description,
    ...smallImage(/^https:\/\//.test(image) ? image : (row.profiles?.avatar_url || '')),
    url: url.toString(),
  };
}

// A small picture makes apps use their compact layout: a thumbnail beside more lines of text,
// instead of a big picture with one line of text under it.
function smallImage(src) {
  if (!src) return { image: DEFAULT_IMAGE, size: null };
  if (/image\.tmdb\.org\/t\/p\/[a-z0-9]+\//.test(src)) return { image: src.replace(/\/t\/p\/[a-z0-9]+\//, '/t/p/w185/'), size: [185, 278] };
  if (/dzcdn\.net\/.*\/\d+x\d+/.test(src)) return { image: src.replace(/\/\d+x\d+(-[^/]*)?(\.\w+)$/, '/250x250$1$2'), size: [250, 250] };
  if (/books\.google|googleusercontent\.com\/books/.test(src)) return { image: src.replace(/zoom=\d/, 'zoom=1'), size: null };
  return { image: src, size: null };
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function withPreviewTags(html, p) {
  const set = (attr, key, value) => {
    const re = new RegExp(`<meta\\s+${attr}="${key}"\\s+content="[^"]*"\\s*/?>`, 'i');
    const tag = `<meta ${attr}="${key}" content="${esc(value)}">`;
    html = re.test(html) ? html.replace(re, tag) : html.replace(/<\/head>/i, `${tag}\n</head>`);
  };
  html = html.replace(/<title>[^<]*<\/title>/i, `<title>${esc(p.title)}</title>`);
  set('name', 'description', p.description);
  set('property', 'og:title', p.title);
  set('property', 'og:description', p.description);
  set('property', 'og:type', 'article');
  set('property', 'og:url', p.url);
  set('property', 'og:image', p.image);
  set('property', 'og:image:alt', p.title);
  set('name', 'twitter:card', 'summary');
  set('name', 'twitter:title', p.title);
  set('name', 'twitter:description', p.description);
  set('name', 'twitter:image', p.image);
  // The default image's size doesn't apply to post artwork; give the small size when we know it.
  html = html.replace(/<meta\s+property="og:image:(width|height)"\s+content="[^"]*"\s*\/?>\n?/gi, '');
  if (p.size) { set('property', 'og:image:width', String(p.size[0])); set('property', 'og:image:height', String(p.size[1])); }
  return html;
}
