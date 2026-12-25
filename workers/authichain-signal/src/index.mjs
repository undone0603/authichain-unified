// AuthiChain Signal on Cloudflare Workers (moved off the home PC tunnel).
//
// One SQLite-backed Durable Object ("signal") runs the vendored Node server
// (signal/src/server.mjs) unchanged: its state files live in the object's
// SQLite storage through a synchronous node:fs stand-in, its HTTP handler is
// fed Fetch Requests, and its setInterval loops run from the object's alarm.
// The Worker in front only forwards every request to that one object, so all
// state (book, paid ledger, receipt chain, pass challenges) stays in one place,
// exactly like the single PC process.
//
// Operator routes (/__signal-admin/*) need the SIGNAL_ADMIN_TOKEN secret and
// are answered before the server is involved. See README.md for the cutover.
import { DurableObject } from 'cloudflare:workers';
import terminalHtml from '../signal/src/terminal.html';
import { SqlStore } from './runtime/sql-store.mjs';
import { SIGNAL_ENV_DEFAULTS, applyEnvDefaults, bindSignalStore, bootSignalAppOnce, signalAppBooted } from './runtime/signal-app.mjs';
import { adminRoute, isAdminPath, migratingResponse } from './admin.mjs';

const OBJECT_NAME = 'signal';
const DEFAULT_TICK_SECONDS = 60;

function tickMs(env) {
  const n = Number(env.SIGNAL_TICK_SECONDS || DEFAULT_TICK_SECONDS);
  // Alarms below 10 s would keep the object awake (and billed) nonstop.
  return Math.max(10, Number.isFinite(n) ? n : DEFAULT_TICK_SECONDS) * 1000;
}

export class SignalShop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.store = new SqlStore(ctx.storage.sql);
    // The server boots once per isolate (signal-app.mjs keeps it at module
    // scope). A new instance in the same isolate, after a reset or eviction,
    // reuses it and only points it at this instance's storage.
    bindSignalStore(this.store);
    this.app = null;
    this.bootError = null;
  }

  /** Ready = state imported from the PC (or an explicit fresh start). */
  isReady() {
    return this.store.getFlag('ready') === '1';
  }

  async boot() {
    try {
      if (!signalAppBooted()) applyEnvDefaults(process.env, this.env);
      const app = await bootSignalAppOnce({
        store: this.store,
        terminalHtml,
        importServer: () => import('../signal/src/server.mjs'),
      });
      this.app = app;
      this.bootError = null;
      return app;
    } catch (error) {
      // A failed boot (for example the paid ledger refusing to start short)
      // fails closed and stays visible on /__signal-admin/status; it never
      // falls back to a fresh book. The isolate's boot cache is cleared on
      // rejection, so the next request or alarm tries again.
      this.bootError = String(error?.message || error).slice(0, 300);
      throw error;
    }
  }

  async ensureAlarm() {
    const current = await this.ctx.storage.getAlarm();
    if (current === null) await this.ctx.storage.setAlarm(Date.now() + tickMs(this.env));
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (isAdminPath(url.pathname)) {
      return adminRoute(request, {
        env: this.env,
        store: this.store,
        booted: () => signalAppBooted(),
        bootError: () => this.bootError,
        boot: async () => { await this.boot(); await this.ensureAlarm(); },
        vfs: () => this.app?.vfs || null,
      });
    }
    if (!this.isReady()) return migratingResponse(request);
    let app;
    try {
      app = await this.boot();
    } catch {
      return Response.json({ error: 'signal boot failed', reason: this.bootError }, { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '300' } });
    }
    this.ctx.waitUntil(this.ensureAlarm());
    return app.fetch(request);
  }

  async alarm() {
    if (!this.isReady()) return; // no alarm until the state is imported
    try {
      const app = await this.boot();
      await app.runDue();
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + tickMs(this.env));
    }
  }
}

// 402 Index domain-ownership file. The PC read its hash from a local claim
// file that was never imported into the object's store, so the hash is
// carried as the INDEX402_VERIFICATION_HASH var (the SHA-256 of the claim
// token, never the token) and answered here, byte-for-byte as the PC did.
// Unset or malformed var = fall through to the server (its own claim file).
export const INDEX402_VERIFY_PATH = '/.well-known/402index-verify.txt';

export function index402Verify(request, env) {
  if (new URL(request.url).pathname !== INDEX402_VERIFY_PATH) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const hash = String(env?.INDEX402_VERIFICATION_HASH || '').trim();
  if (!/^[0-9a-f]{64}$/i.test(hash)) return null;
  return new Response(request.method === 'HEAD' ? null : hash + '\n', {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const verify = index402Verify(request, env);
    if (verify) return verify;
    const stub = env.SIGNAL_SHOP.get(env.SIGNAL_SHOP.idFromName(OBJECT_NAME));
    return stub.fetch(request);
  },
};

export { SIGNAL_ENV_DEFAULTS };
