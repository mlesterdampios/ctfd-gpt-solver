import { withRetry } from '../utils/retry.mjs';

export function makeAbsoluteUrl(baseUrl, maybeRelative) {
  if (!maybeRelative) return null;
  const s = String(maybeRelative);
  if (/^https?:\/\//i.test(s)) return s;
  return new URL(s, baseUrl).toString();
}

export function buildCtfdHeaders(config) {
  const baseUrl = config?.ctfd?.baseUrl;
  if (!baseUrl) throw new Error('ctfd.baseUrl not configured');

  const headers = {
    accept: 'application/json',
    'accept-language': 'en-US,en;q=0.9',
    'cache-control': 'no-cache',
    pragma: 'no-cache',
    // Some CTFd instances require a referer for CSRF
    referer: `${String(baseUrl).replace(/\/$/, '')}/challenges`,
  };

  // Preferred: API token (if your CTFd supports it)
  if (config?.ctfd?.apiToken) {
    headers.authorization = `Token ${config.ctfd.apiToken}`;
  }

  // Fallback: cookie + csrf-token (what your CTFd sync script uses)
  if (config?.ctfd?.cookie) {
    headers.cookie = config.ctfd.cookie;
  }
  if (config?.ctfd?.csrfToken) {
    headers['csrf-token'] = config.ctfd.csrfToken;
  }

  return headers;
}

async function fetchJson(url, { headers, method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...headers,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (_) {
    // keep json null
  }

  if (!res.ok) {
    const hint = json?.message || json?.error || text || res.statusText;
    throw new Error(`CTFd request failed (${res.status}) ${url}: ${String(hint).slice(0, 300)}`);
  }

  return json;
}

export async function fetchChallengesList(config) {
  const baseUrl = String(config?.ctfd?.baseUrl || '').replace(/\/$/, '');
  const headers = buildCtfdHeaders(config);

  const url = `${baseUrl}/api/v1/challenges`;
  const data = await withRetry(() => fetchJson(url, { headers }));

  if (!data?.success) {
    throw new Error(`CTFd returned success=false for ${url}`);
  }

  return data.data || [];
}

export async function fetchChallengeDetails(config, challengeId) {
  const baseUrl = String(config?.ctfd?.baseUrl || '').replace(/\/$/, '');
  const headers = buildCtfdHeaders(config);

  const url = `${baseUrl}/api/v1/challenges/${challengeId}`;
  const data = await withRetry(() => fetchJson(url, { headers }));

  if (!data?.success) {
    throw new Error(`CTFd returned success=false for ${url}`);
  }

  return data.data;
}

export async function headMeta(url, headers) {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers: { ...headers, accept: '*/*' },
    });
    if (!res.ok) return null;

    const etag = res.headers.get('etag') || null;
    const lastModified = res.headers.get('last-modified') || null;
    const contentLength = res.headers.get('content-length') || null;

    return { etag, lastModified, contentLength };
  } catch (_) {
    return null;
  }
}
