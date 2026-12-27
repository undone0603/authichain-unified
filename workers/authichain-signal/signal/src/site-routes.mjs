// Public routing helpers: only the terminal paths render HTML; every other
// unknown path is a real 404 so crawlers and x402 indexers do not see a soft
// 404 (402registry 2026-11-10: "A URL that does not exist returns 200 OK").
export const TERMINAL_PATHS = new Set(['/', '/index.html', '/terminal']);

export function isTerminalPath(pathname) {
  return TERMINAL_PATHS.has(String(pathname || ''));
}

export const SITEMAP_PATHS = ['/', '/offer', '/llms.txt', '/openapi.json', '/.well-known/x402', '/.well-known/agent-card.json'];

export function sitemapXml(publicUrl = 'https://signal.authichain.com') {
  const base = String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
  const urls = SITEMAP_PATHS.map((p) => `  <url><loc>${base}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

export function robotsTxt(publicUrl = 'https://signal.authichain.com') {
  const base = String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
  return `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`;
}

export function notFoundBody(pathname) {
  return {
    error: 'not found',
    path: String(pathname || '').slice(0, 120),
    start: '/offer',
    catalog: '/.well-known/x402',
    docs: ['/llms.txt', '/openapi.json'],
  };
}

// x402scan flags a missing /favicon.ico at the API root. 16x16 PNG-in-ICO,
// static bytes, no external fetch.
export const FAVICON_ICO = Buffer.from(
  'AAABAAEAEBAAAAEAIABZAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAQAAAAEAgGAAAAH/P/YQAAACBJREFUeNpj4BZS+E8JZhiGBigdjcOLRw0YGQaMwLwAAMOqfhAtXtLDAAAAAElFTkSuQmCC',
  'base64',
);
