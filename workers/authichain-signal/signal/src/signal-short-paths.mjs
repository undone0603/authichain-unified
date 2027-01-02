// Short-path redirects for crawlers and older catalogs that still call
// /signal, /discovery or /pass. Canonical payable URLs stay under /api/x402/*.
export const SHORT_PATH_MAP = Object.freeze({
  '/signal': '/api/x402/signal',
  '/discovery': '/api/x402/discovery',
  '/pass': '/api/x402/pass',
});

export function normalizeShortPath(pathname) {
  const raw = String(pathname || '');
  if (!raw) return '';
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed || '/';
}

export function shortPathLocation(pathname, search = '') {
  const key = normalizeShortPath(pathname);
  const target = SHORT_PATH_MAP[key];
  if (!target) return null;
  const query = String(search || '');
  return `${target}${query}`;
}

export function shortPathRedirect(method, pathname, search = '') {
  const location = shortPathLocation(pathname, search);
  if (!location) return null;
  const verb = String(method || 'GET').toUpperCase();
  const status = verb === 'GET' || verb === 'HEAD' ? 301 : 308;
  return { status, location };
}

export function applyShortPathRedirect(req, res, url) {
  const redirect = shortPathRedirect(req.method, url.pathname, url.search);
  if (!redirect) return false;
  res.writeHead(redirect.status, {
    Location: redirect.location,
    'cache-control': 'no-store',
  });
  res.end();
  return true;
}
