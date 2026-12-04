/**
 * Cloudflare Pages Function: /api/image-proxy
 * Proxies allowlisted anime poster CDN images with CORS headers so HTML5 Canvas
 * exports (Community Template Share & Discord Recommendations) never fail due to
 * missing Access-Control-Allow-Origin headers on external anime CDNs.
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const ALLOWED_IMAGE_HOST_SUFFIXES = [
  'anilist.co',
  'anili.st',
  'myanimelist.net',
  'kitsu.io',
  'kitsu.app',
  'supabase.co',
  'weserv.nl',
  'wsrv.nl'
];

function isAllowedImageHost(hostname) {
  const host = String(hostname || '').toLowerCase().trim();
  if (!host || host === 'localhost' || /^[0-9.]+$/.test(host) || host.includes(':')) {
    return false;
  }
  return ALLOWED_IMAGE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  try {
    const reqUrl = new URL(context.request.url);
    const rawTarget = String(reqUrl.searchParams.get('url') || '').trim();
    if (!rawTarget || rawTarget.length > 2048) {
      return new Response('Missing or invalid url parameter', { status: 400, headers: CORS_HEADERS });
    }

    let targetUrl;
    try {
      targetUrl = new URL(rawTarget);
    } catch (_) {
      return new Response('Malformed URL', { status: 400, headers: CORS_HEADERS });
    }

    if (targetUrl.protocol !== 'https:' || !isAllowedImageHost(targetUrl.hostname)) {
      return new Response('Disallowed image host', { status: 403, headers: CORS_HEADERS });
    }

    const upstream = await fetch(targetUrl.toString(), {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
        'User-Agent': 'AnimeUniverse-ImageProxy/1.0'
      }
    });

    if (!upstream.ok) {
      return new Response('Upstream image unavailable', { status: upstream.status, headers: CORS_HEADERS });
    }

    const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      return new Response('Upstream resource is not an image', { status: 415, headers: CORS_HEADERS });
    }

    const bytes = await upstream.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > 8 * 1024 * 1024) {
      return new Response('Image size out of bounds', { status: 413, headers: CORS_HEADERS });
    }

    return new Response(bytes, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400'
      }
    });
  } catch (err) {
    return new Response(err?.message || 'Image proxy error', { status: 500, headers: CORS_HEADERS });
  }
}
