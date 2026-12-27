import test from 'node:test';
import assert from 'node:assert/strict';
import { isTerminalPath, notFoundBody, robotsTxt, sitemapXml } from '../src/site-routes.mjs';

test('only terminal paths render the HTML page', () => {
  for (const p of ['/', '/index.html', '/terminal']) assert.equal(isTerminalPath(p), true, p);
  for (const p of ['/health', '/discovery', '/signal', '/api/discovery', '/sitemap.xml', '/wp-login.php', '']) {
    assert.equal(isTerminalPath(p), false, p);
  }
});

test('sitemap is XML and lists only public free pages', () => {
  const xml = sitemapXml('https://signal.authichain.com/');
  assert.match(xml, /^<\?xml/);
  assert.match(xml, /<loc>https:\/\/signal\.authichain\.com\/llms\.txt<\/loc>/);
  assert.doesNotMatch(xml, /api\/x402\/(signal|discovery|pass)/);
});

test('robots names the sitemap and 404 body points to the catalog', () => {
  assert.match(robotsTxt('https://signal.authichain.com'), /Sitemap: https:\/\/signal\.authichain\.com\/sitemap\.xml/);
  const body = notFoundBody('/x'.repeat(200));
  assert.equal(body.error, 'not found');
  assert.equal(body.catalog, '/.well-known/x402');
  assert.ok(body.path.length <= 120);
});
