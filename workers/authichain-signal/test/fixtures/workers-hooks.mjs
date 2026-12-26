// Node module hooks so test/*.test.mjs can import src/index.mjs outside
// workerd: `cloudflare:workers` becomes a minimal DurableObject base class and
// `*.html` imports become a default-exported string (wrangler's Text rule).
import { readFile } from 'node:fs/promises';

const CF_URL = 'authichain-test:cloudflare-workers';
const CF_SOURCE = `export class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}`;

export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: CF_URL, shortCircuit: true };
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url === CF_URL) return { format: 'module', source: CF_SOURCE, shortCircuit: true };
  if (url.startsWith('file:') && url.endsWith('.html')) {
    const text = await readFile(new URL(url), 'utf8');
    return { format: 'module', source: `export default ${JSON.stringify(text)};`, shortCircuit: true };
  }
  return next(url, context);
}
