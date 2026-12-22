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

const SHORT = /^\/([pc])\/([0-9a-f]{8})\/?$/i;
// Friend invites: tastelist.app/invite/<token>
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const INVITE = new RegExp(`^\\/(?:invite\\/(${UUID})|i\\/[A-Za-z0-9_.-]{1,40}(?:\\/(${UUID}))?)\\/?$`, 'i');
const INVITE_IMAGE = 'https://tastelist.app/og-invite.png';
// Short invites: tastelist.app/invite/<username> (anything that isn't a full token).
const INVITE_NAME = /^\/invite\/([A-Za-z0-9_.-]{1,40})\/?$/i;
// Link-preview readers (iMessage uses the Facebook and Twitter ones). Used only for /c/ links.
const PREVIEW_BOT = /facebookexternalhit|facebot|twitterbot|slackbot|whatsapp|discordbot|telegrambot|linkedinbot|skypeuripreview|redditbot|embedly|pinterest|applebot|iframely|vkshare|bingpreview|googlebot|opengraph/i;

export default async (request, context) => {
  const url = new URL(request.url);
  if (request.method !== 'GET') return context.next();

  // Friend invites: tastelist.app/invite/<username>, tastelist.app/invite/<token> (and the older /i/<username>/<token>).
  // Preview: "Join Sreya on TasteList" with her personal card image, or the branded fallback.
  const inv = url.pathname.match(INVITE) || url.pathname.match(INVITE_NAME);
  if (inv) {
    let token = inv[1] || inv[2] || '';
    // A username: look up that person's current invite, so the short link works just like the long one.
    if (!new RegExp(`^${UUID}$`, 'i').test(token)) { try { token = (await loadInviteForName(token)) || ''; } catch (_) { token = ''; } }
    let info = null;
    try { info = token ? await loadInvite(token) : null; } catch (_) {}
    const page = await fetch(new URL('/index.html', url.origin));
    let html = await page.text();
    const full = token ? `/?invite=${token}` : '/';
    html = html.replace(/<head([^>]*)>/i, `<head$1><script>history.replaceState(null,'',${JSON.stringify(full)}+location.hash)</script>`);
    const name = info?.first_name || '';
    let image = INVITE_IMAGE;
    // Her card is made by the app from her public favorites; use it only while her profile is public.
    if (info?.valid && info.is_public && info.user_id) {
      const card = `${SUPABASE_URL}/storage/v1/object/public/avatars/${info.user_id}/invite-card.png`;
      try { const head = await fetch(card, { method: 'HEAD' }); if (head.ok) image = card; } catch (_) {}
    }
    html = withPreviewTags(html, {
      title: name ? `Join ${name} on TasteList` : 'Join TasteList',
      description: 'Share what you love, discover what your friends are loving and never forget a recommendation.',
      image, size: [1200, 630], url: url.toString(),
    });
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'public, max-age=300' } });
  }

  // Short links: tastelist.app/p/ef694df2 (the first 8 characters of the post's id).
  const short = url.pathname.match(SHORT);
  if (short) {
    // /c/ links are sent alongside the TasteList image card, so they should NOT unfurl into a second
    // preview: preview readers get "nothing here", people get the post as usual.
    const cardLink = short[1].toLowerCase() === 'c';
    if (cardLink && PREVIEW_BOT.test(request.headers.get('user-agent') || '')) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    let post = null;
    try { post = await loadPost(short[2].toLowerCase(), true); } catch (_) {}
    const page = await fetch(new URL('/index.html', url.origin));
    let html = await page.text();
    // The app reads ?u= and &post=, so switch the address to the full form before the app starts.
    const full = post ? `/?${post.profiles?.username ? `u=${encodeURIComponent(post.profiles.username)}&` : ''}post=${post.id}` : '/';
    html = html.replace(/<head([^>]*)>/i, `<head$1><script>history.replaceState(null,'',${JSON.stringify(full)}+location.hash)</script>`);
    if (post && !cardLink) html = withPreviewTags(html, previewFor(post, url));
    return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8', 'cache-control': 'public, max-age=300' } });
  }

  // Full links: tastelist.app/?u=aditi&post=<id> (older shares).
  const postId = url.searchParams.get('post');
  const page = await context.next();                       // the normal page
  if (url.pathname !== '/' || !postId || !POST_ID.test(postId)) return page;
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

// Runs for the home page (full post links), short post links (/p/ with preview, /c/ without) and invites (/invite/).
export const config = { path: ['/', '/p/*', '/c/*', '/i/*', '/invite/*'] };

async function loadInviteForName(name) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/invite_token_for_username`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ p_username: name }),
  });
  if (!res.ok) return null;
  const t = await res.json();
  return typeof t === 'string' && new RegExp(`^${UUID}$`, 'i').test(t) ? t : null;
}

async function loadInvite(token) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/invite_landing`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ p_token: token }),
  });
  if (!res.ok) return null;
  return await res.json();
}

async function loadPost(id, isShort = false) {
  const select = 'id,type,label,sub,note,art_url,catalog_item,is_private,profiles(username,display_name,avatar_url)';
  // A short code is the start of the id: find the one id in that range.
  const match = isShort ? `id=gte.${id}-0000-0000-0000-000000000000&id=lte.${id}-ffff-ffff-ffff-ffffffffffff` : `id=eq.${id}`;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/activity_feed?${match}&select=${encodeURIComponent(select)}&order=created_at.desc&limit=1`, {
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
  // "Aditi's take on The Rehearsal: “her words…”" (iMessage and Facebook show only the title).
  const subjectTitle = ci.kind === 'currently_into' ? '' : String(subject || '').replace(/:\s*Season\s+\d+.*$/i, '');
  const lead = ci.kind === 'currently_into' ? `What ${who}’s into right now` : subjectTitle ? `${who}’s take on ${subjectTitle}` : `${who} on TasteList`;
  const title = note ? `${lead}: “${clip(note, 160)}”` : lead;
  // Her full words go in the description too: apps with room (Facebook, WhatsApp, Slack) show more of them.
  const description = note ? clip(hideSpoilers(row.note), 300) : clip(fallback, 220);
  return {
    title: clip(title, 200),
    description,
    ...sharpImage(/^https:\/\//.test(image) ? image : (row.profiles?.avatar_url || '')),
    url: url.toString(),
  };
}

// Sharp artwork: ask TMDB and Deezer for a large size (iMessage shows the picture full width).
function sharpImage(src) {
  if (!src) return { image: DEFAULT_IMAGE, size: null };
  if (/image\.tmdb\.org\/t\/p\/[a-z0-9]+\//.test(src)) return { image: src.replace(/\/t\/p\/[a-z0-9]+\//, '/t/p/w780/'), size: null };
  if (/dzcdn\.net\/.*\/\d+x\d+/.test(src)) return { image: src.replace(/\/\d+x\d+(-[^/]*)?(\.\w+)$/, '/1000x1000$1$2'), size: [1000, 1000] };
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
  set('name', 'twitter:card', 'summary_large_image');
  set('name', 'twitter:title', p.title);
  set('name', 'twitter:description', p.description);
  set('name', 'twitter:image', p.image);
  // The default image's size doesn't apply to post artwork; give the real size when we know it.
  html = html.replace(/<meta\s+property="og:image:(width|height)"\s+content="[^"]*"\s*\/?>\n?/gi, '');
  if (p.size) { set('property', 'og:image:width', String(p.size[0])); set('property', 'og:image:height', String(p.size[1])); }
  return html;
}
