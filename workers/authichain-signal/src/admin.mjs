// Operator routes for the PC -> Worker state move (and back, for rollback).
// All need `Authorization: Bearer <SIGNAL_ADMIN_TOKEN>`. Without that secret
// set, every /__signal-admin path is a plain 404, so the surface does not
// exist on a deploy that never configured it.
//
//   GET  /__signal-admin/status                state flags and stored files
//   PUT  /__signal-admin/file/<name>?part=<n>  upload one file in parts:
//                                              part=0 replaces, part>0 appends
//   POST /__signal-admin/commit                mark imported, boot, report chain
//   GET  /__signal-admin/file/<name>           download a file (rollback)
//   POST /__signal-admin/reopen                stop serving until a new commit
//
// Uploads are refused once the server has booted in this isolate: its state
// is in memory, so a file changed under it would be overwritten or ignored.
import { VirtualFs } from './runtime/virtual-fs.mjs';
import { CLAIM_FILES, STATE_FILES, importPath } from './runtime/signal-app.mjs';

export const ADMIN_PREFIX = '/__signal-admin';
const NO_STORE = { 'cache-control': 'no-store' };

export function isAdminPath(pathname) {
  return pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`);
}

export function migratingResponse(request) {
  const body = { error: 'signal_migrating', detail: 'AuthiChain Signal is moving hosts. Nothing was charged. Retry in a few minutes.', charged: false };
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body, null, 2), {
    status: 503,
    headers: { 'content-type': 'application/json; charset=utf-8', 'retry-after': '120', ...NO_STORE },
  });
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text))));
}

export async function tokenMatches(given, expected) {
  if (!expected || String(expected).length < 24 || !given) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function json(status, body) {
  return new Response(JSON.stringify(body, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE } });
}

function fileName(pathname) {
  const name = decodeURIComponent(pathname.slice(`${ADMIN_PREFIX}/file/`.length));
  return importPath(name) ? name : null;
}

function storedFiles(store) {
  return [...STATE_FILES, ...CLAIM_FILES].map((name) => {
    const meta = store.meta(importPath(name));
    return { name, size: meta ? meta.size : null };
  });
}

/**
 * @param {Request} request
 * @param {{ env: any, store: any, booted: () => boolean, bootError: () => string|null, boot: () => Promise<void>, vfs: () => any }} ctx
 */
export async function adminRoute(request, ctx) {
  const url = new URL(request.url);
  const expected = ctx.env.SIGNAL_ADMIN_TOKEN;
  if (!expected) return new Response('Not found', { status: 404, headers: NO_STORE });
  const auth = request.headers.get('authorization') || '';
  const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!(await tokenMatches(given, expected))) return json(401, { error: 'unauthorized' });

  const { store } = ctx;
  const ready = store.getFlag('ready') === '1';
  const path = url.pathname;

  if (path === `${ADMIN_PREFIX}/status` && request.method === 'GET') {
    return json(200, { ready, booted: ctx.booted(), bootError: ctx.bootError(), committedAt: store.getFlag('committedAt'), files: storedFiles(store) });
  }

  if (path.startsWith(`${ADMIN_PREFIX}/file/`)) {
    const name = fileName(path);
    if (!name) return json(404, { error: 'unknown state file', files: [...STATE_FILES, ...CLAIM_FILES] });
    const full = importPath(name);
    const vfs = new VirtualFs(store);
    if (request.method === 'GET') {
      if (!vfs.existsSync(full)) return json(404, { error: 'not stored', name });
      return new Response(vfs.exportFile(full), { status: 200, headers: { 'content-type': 'application/octet-stream', ...NO_STORE } });
    }
    if (request.method === 'PUT') {
      if (ready || ctx.booted()) {
        return json(409, { error: 'state is live; POST /__signal-admin/reopen, redeploy the Worker so no copy is running, then upload again' });
      }
      const part = Number(url.searchParams.get('part') || 0);
      if (!Number.isInteger(part) || part < 0) return json(400, { error: 'part must be a non-negative integer' });
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (part === 0) vfs.writeFileSync(full, bytes);
      else {
        if (!vfs.existsSync(full)) return json(409, { error: 'part 0 missing', name });
        vfs.appendFileSync(full, bytes);
      }
      return json(200, { ok: true, name, part, size: store.meta(full)?.size ?? 0 });
    }
    return json(405, { error: 'GET or PUT' });
  }

  if (path === `${ADMIN_PREFIX}/commit` && request.method === 'POST') {
    const fresh = url.searchParams.get('fresh') === 'start-with-empty-history';
    const files = storedFiles(store);
    const has = (n) => files.find((f) => f.name === n)?.size !== null;
    if (!fresh && !(has('night-book.json') && has('night-chain.jsonl'))) {
      return json(409, { error: 'upload night-book.json and night-chain.jsonl (and night-book.paid.jsonl when the PC has one) first, or commit with ?fresh=start-with-empty-history', files });
    }
    store.setFlag('ready', '1');
    store.setFlag('committedAt', new Date().toISOString());
    try {
      await ctx.boot();
    } catch {
      return json(500, { ready: true, booted: false, bootError: ctx.bootError(), files });
    }
    return json(200, { ready: true, booted: true, files });
  }

  if (path === `${ADMIN_PREFIX}/reopen` && request.method === 'POST') {
    store.setFlag('ready', '0');
    return json(200, { ready: false, booted: ctx.booted(), note: ctx.booted() ? 'redeploy the Worker before uploading: this isolate still holds the old state in memory' : 'upload, then commit' });
  }

  return json(404, { error: 'unknown admin route' });
}
