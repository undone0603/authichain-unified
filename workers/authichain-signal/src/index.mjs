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
import { isAgentCardPath } from '../signal/src/signal-agent-card.mjs';
import { JWKS_PATH, TrackRecord, handleTrackRecord, isTrackRecordPath, withTrackRecordLinks } from './track-record.mjs';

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
    // Signed, publicly scored track record (src/track-record.mjs): its own
    // append-only tables in the same SQLite database, outside the server.
    this.track = new TrackRecord(ctx.storage.sql, { env });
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
    if (isTrackRecordPath(url.pathname)) {
      // Free and read-only; answers even while the shop is migrating.
      return handleTrackRecord(request, this.track, {
        upstreamJwks: async () => (url.pathname === JWKS_PATH && this.isReady() && signalAppBooted() && this.app ? this.app.fetch(request) : null),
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
    const response = await app.fetch(request);
    // A successful paid answer gets its receipt (headers only; body, status
    // and the server's headers pass through unchanged). Discovery documents
    // get the free track-record links.
    const receipted = await this.track.recordPaid(request, response, { waitUntil: (p) => this.ctx.waitUntil(p) });
    return withTrackRecordLinks(request, receipted, { base: this.env.PUBLIC_BASE_URL, isAgentCardPath });
  }

  /** Cron trigger: score the outcomes that have come due (small bounded batch). */
  async scoreTrackRecord() {
    return this.track.scoreDue();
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

export const AGENTPEERING_VERIFY_PATH = '/.well-known/agentpeering-verify';
export const AGENTPEERING_VERIFY_TOKEN = 'ap-verify-5add84407d856522097de9af7f3d28dd';
export const AGENT_TOOLS_VERIFY_PATH = '/.well-known/agent-tools-verify.txt';
export const AGENT_TOOLS_VERIFY_TOKEN = 'atc_SRP_RCSMdUNGlh0Bll2F-hhAGtfDqBdS';
export const AGENT_HELLO_PATH = '/.well-known/agent-hello';

export function agentPeeringVerify(request) {
  if (new URL(request.url).pathname !== AGENTPEERING_VERIFY_PATH) return null;
  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    'cache-control': 'public, max-age=300',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  if (request.method !== 'GET') return null;
  return new Response(AGENTPEERING_VERIFY_TOKEN, { status: 200, headers });
}

export function agentToolsVerify(request) {
  if (new URL(request.url).pathname !== AGENT_TOOLS_VERIFY_PATH) return null;
  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    'cache-control': 'public, max-age=300',
    'x-content-type-options': 'nosniff',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  if (request.method !== 'GET') return null;
  return new Response(AGENT_TOOLS_VERIFY_TOKEN, { status: 200, headers });
}

export function agentHelloEdge(request) {
  const url = new URL(request.url);
  if (url.pathname !== AGENT_HELLO_PATH) return null;
  const headers = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
  if (request.method !== 'GET') return null;
  const rawEcho = url.searchParams.get('echo') ?? '';
  const echo = rawEcho.replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 128);
  return Response.json(
    {
      hello: 'l0/1.0',
      service: 'authichain-signal',
      mode: 'paid_x402',
      read_only: true,
      accepts: ['GET'],
      protocols: { a2a: '1.0', mcp: '2025-06-18', x402: '2' },
      free_probe: 'https://signal.authichain.com/offer',
      price_usd: 0.01,
      nonce_echo: echo || null,
      cors: true,
      contact: 'undone.k@gmail.com',
      next_step: 'Inspect free_probe and /.well-known/x402 before using Base USDC x402 v2.',
    },
    { status: 200, headers }
  );
}

export function optionsPreflightCors(request) {
  if (request.method !== 'OPTIONS') return null;
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith('/api/x402/') && !pathname.startsWith('/.well-known/')) return null;
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
      'access-control-allow-headers': 'Content-Type, Accept, PAYMENT-SIGNATURE, X-PAYMENT, X-Payment-Tx, MCP-Protocol-Version',
      'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
      'access-control-max-age': '86400',
    },
  });
}

export default {
  async fetch(request, env) {
    const peering = agentPeeringVerify(request);
    if (peering) return peering;
    const agentTools = agentToolsVerify(request);
    if (agentTools) return agentTools;
    const hello = agentHelloEdge(request);
    if (hello) return hello;
    const preflight = optionsPreflightCors(request);
    if (preflight) return preflight;
    const verify = index402Verify(request, env);
    if (verify) return verify;
    const stub = env.SIGNAL_SHOP.get(env.SIGNAL_SHOP.idFromName(OBJECT_NAME));
    return stub.fetch(request);
  },
  // wrangler.toml [triggers] crons: score track-record outcomes. Reads free
  // prices only; never trades, never places an order.
  async scheduled(_controller, env, ctx) {
    const stub = env.SIGNAL_SHOP.get(env.SIGNAL_SHOP.idFromName(OBJECT_NAME));
    ctx.waitUntil(stub.scoreTrackRecord().then((report) => console.log(JSON.stringify({ trackRecord: 'scored', ...report }))));
  },
};

export { SIGNAL_ENV_DEFAULTS };
