// Cloudflare Worker for Spam-to-A2A Board Intake & Triage.
// Extends the existing spam-to-a2a-worker.js core (d9c1e18f-83f1-451a-a571-2fbf8b4a5ca0)
// with Grade-A A2A discovery, commercial offer ladder, redaction, and dry-run guards.

import {
  AGENT_HELLO_CORS_HEADERS,
  AGENT_HELLO_PATH,
  buildAgentHello,
} from './agent-hello.mjs';
import {
  DEFAULT_BASE_URL,
  DEFAULT_CONTACT,
  buildAgentCard,
  buildLlmsTxt,
  buildOfferLadder,
  buildOpenApiSchema,
  buildX402Catalog,
} from './commercial.mjs';
import {
  AGENTZ_RUNTIME_HOLD,
  DEFAULT_TTL_SECONDS,
  MAX_PAYLOAD_BYTES,
  NEGATIVE_CONTROL_ID,
  checkRateLimit,
  classifyMessage,
  isDryRunRequested,
  redactSender,
  redactSensitiveText,
  sanitizeHeadersMap,
} from './safety.mjs';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function textResponse(text, status = 200, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...CORS_HEADERS,
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function rpcError(id, code, message) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  };
}

export function createMemoryStore() {
  const entries = new Map();
  return {
    mode: 'memory',
    rateLimits: new Map(),
    async put(entry) {
      entries.set(entry.id, entry);
    },
    async getCounts() {
      let quarantine = 0;
      let promoted = 0;
      let negativeControl = 0;
      let negCtrl = null;
      for (const e of entries.values()) {
        if (e.is_negative_control) {
          negativeControl += 1;
          if (e.id === NEGATIVE_CONTROL_ID) negCtrl = e;
        }
        if (e.quarantined) quarantine += 1;
        else promoted += 1;
      }
      return {
        total: entries.size,
        quarantine,
        promoted,
        negative_control: negativeControl,
        negCtrl,
      };
    },
  };
}

const DEFAULT_STORE = createMemoryStore();

function resolveStorage(env, fallbackStore) {
  if (env && env.BOARD_KV && typeof env.BOARD_KV.put === 'function') {
    return {
      mode: 'kv',
      rateLimits: fallbackStore.rateLimits,
      async put(entry) {
        await env.BOARD_KV.put(`entry:${entry.id}`, JSON.stringify(entry), {
          expirationTtl: DEFAULT_TTL_SECONDS,
        });
      },
      async getCounts() {
        return fallbackStore.getCounts();
      },
    };
  }
  return fallbackStore;
}

function generateEntryId(isNegativeControl, nowMs) {
  if (isNegativeControl) return NEGATIVE_CONTROL_ID;
  const rand = Math.random().toString(36).slice(2, 10);
  return `draft-${nowMs}-${rand}`;
}

export async function ingestPayload(payload, storage, nowMs = Date.now(), { dryRun = false } = {}) {
  const isNegCtrl = payload?.is_negative_control === true;
  const sender = redactSender(payload?.sender);
  const subject = redactSensitiveText(payload?.subject ?? 'Inbound message intake').slice(0, 240);
  const body = redactSensitiveText(payload?.body ?? '');
  const headersSummary = sanitizeHeadersMap(payload?.headers);
  const classification = classifyMessage({
    subject,
    body,
    proof: payload?.proof,
    is_negative_control: isNegCtrl,
  });

  const entry = {
    id: dryRun ? `dry-run-${nowMs}` : generateEntryId(isNegCtrl, nowMs),
    created_at: new Date(nowMs).toISOString(),
    dry_run: dryRun,
    sender,
    subject,
    body_preview: body.slice(0, 280),
    headers_redacted: headersSummary,
    category: classification.category,
    priority: classification.priority,
    quarantined: classification.quarantined,
    proof_result: classification.proof_result,
    is_negative_control: isNegCtrl,
    external_calls: false,
    auto_reply: false,
    runtime_hold: AGENTZ_RUNTIME_HOLD,
  };

  if (!dryRun) {
    await storage.put(entry);
  }
  return entry;
}

export async function handleA2ARpc(rpcBody, storage, nowMs = Date.now(), { url = null } = {}) {
  if (!rpcBody || typeof rpcBody !== 'object' || Array.isArray(rpcBody)) {
    return rpcError(null, -32600, 'Invalid Request: expected JSON object');
  }
  const { jsonrpc, id = null, method, params } = rpcBody;
  if (jsonrpc !== '2.0' || typeof method !== 'string') {
    return rpcError(id, -32600, 'Invalid Request: jsonrpc 2.0 and method required');
  }

  if (method === 'message/send') {
    const message = params?.message;
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return rpcError(id, -32602, 'Invalid params: message object is required');
    }
    const textParts = Array.isArray(message.parts)
      ? message.parts
          .filter((p) => p && typeof p === 'object' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n')
      : typeof message.text === 'string'
        ? message.text
        : '';

    const dryRun = isDryRunRequested(url, message, params);
    const entry = await ingestPayload(
      {
        sender: message.sender ?? message.from ?? message.role ?? 'a2a-unverified',
        subject: message.subject ?? 'A2A message/send intake',
        body: textParts,
        headers: message.headers,
        proof: params?.proof ?? message.proof,
        is_negative_control: params?.is_negative_control === true,
      },
      storage,
      nowMs,
      { dryRun }
    );

    return {
      jsonrpc: '2.0',
      id,
      result: {
        storage: dryRun ? 'none' : storage.mode,
        dry_run: dryRun,
        task: entry,
        a2a_state: entry.quarantined ? 'input-required' : 'submitted',
        runtime_hold: AGENTZ_RUNTIME_HOLD,
      },
    };
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

function getClientKey(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local'
  );
}

export function createWorker(fallbackStore = DEFAULT_STORE) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const storage = resolveStorage(env, fallbackStore);
      const baseUrl = String(env.PUBLIC_BASE_URL || url.origin || DEFAULT_BASE_URL).replace(/\/$/, '');
      const priceUsd = Number(env.X402_PRICE_USD || 0.05);
      const contact = String(env.AGENT_CONTACT || DEFAULT_CONTACT);

      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers:
            url.pathname === AGENT_HELLO_PATH
              ? { ...AGENT_HELLO_CORS_HEADERS, 'access-control-max-age': '86400' }
              : CORS_HEADERS,
        });
      }

      // L0 Hello (PR #3021 l0/1.0 pattern)
      if (url.pathname === AGENT_HELLO_PATH) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return jsonResponse({ error: 'method_not_allowed' }, 405, {
            Allow: 'GET, HEAD, OPTIONS',
          });
        }
        const hello = buildAgentHello({
          mode: 'paid_x402',
          priceUsd,
          dryRunEndpoint: `${baseUrl}/ingest?dry_run=true`,
          echo: url.searchParams.get('echo'),
          contact,
        });
        return new Response(request.method === 'HEAD' ? null : JSON.stringify(hello, null, 2), {
          status: 200,
          headers: {
            ...AGENT_HELLO_CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            ...SECURITY_HEADERS,
          },
        });
      }

      // A2A v1.0 Agent Card
      if (
        request.method === 'GET' &&
        (url.pathname === '/.well-known/agent-card.json' || url.pathname === '/.well-known/agent.json')
      ) {
        return jsonResponse(buildAgentCard({ baseUrl, priceUsd, contact }));
      }

      // x402 v2 Bazaar discoverable catalog
      if (
        request.method === 'GET' &&
        (url.pathname === '/.well-known/x402' || url.pathname === '/.well-known/x402.json')
      ) {
        return jsonResponse(
          buildX402Catalog({ baseUrl, priceUsd, payTo: env.X402_PAY_TO || null })
        );
      }

      // Machine-readable llms.txt
      if (
        request.method === 'GET' &&
        (url.pathname === '/llms.txt' || url.pathname === '/.well-known/llms.txt')
      ) {
        return textResponse(buildLlmsTxt(baseUrl));
      }

      // OpenAPI 3.1 schema
      if (request.method === 'GET' && url.pathname === '/openapi.json') {
        return jsonResponse(buildOpenApiSchema(baseUrl));
      }

      // Structured offer ladder
      if (request.method === 'GET' && url.pathname === '/offer') {
        return jsonResponse(buildOfferLadder(baseUrl));
      }

      if (request.method === 'GET' && url.pathname === '/health') {
        const countsObj = await storage.getCounts();
        const negCtrl = countsObj.negCtrl;
        return jsonResponse({
          ok: true,
          service: 'spam-to-a2a-board',
          storage: storage.mode,
          runtime_hold: AGENTZ_RUNTIME_HOLD,
          external_calls: false,
          auto_reply: false,
          ttl_seconds: DEFAULT_TTL_SECONDS,
          max_payload_bytes: MAX_PAYLOAD_BYTES,
          negative_control_id: NEGATIVE_CONTROL_ID,
          negative_control_active:
            Boolean(negCtrl) &&
            negCtrl.quarantined === true &&
            negCtrl.proof_result?.reason === 'invalid_signature',
          counts: {
            total: countsObj.total,
            quarantine: countsObj.quarantine,
            promoted: countsObj.promoted,
            negative_control: countsObj.negative_control,
          },
        });
      }

      if (request.method === 'POST' && url.pathname === '/ingest') {
        const rl = checkRateLimit(storage, getClientKey(request));
        if (!rl.allowed) {
          return jsonResponse(
            { ok: false, error: 'rate_limit_exceeded', retry_after_seconds: rl.retryAfterSec },
            429,
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const contentLength = Number(request.headers.get('Content-Length') || 0);
        if (contentLength > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            { ok: false, error: 'payload_too_large', max_bytes: MAX_PAYLOAD_BYTES },
            413
          );
        }

        const rawText = await request.text();
        const actualBytes = new TextEncoder().encode(rawText).byteLength;
        if (actualBytes > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            { ok: false, error: 'payload_too_large', max_bytes: MAX_PAYLOAD_BYTES },
            413
          );
        }

        const contentType = request.headers.get('Content-Type') || '';
        let payload;
        if (contentType.includes('application/json')) {
          try {
            payload = JSON.parse(rawText);
          } catch {
            return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return jsonResponse({ ok: false, error: 'expected_json_object' }, 400);
          }
        } else {
          payload = { body: rawText };
        }

        const dryRun = isDryRunRequested(url, payload, null);
        const entry = await ingestPayload(payload, storage, Date.now(), { dryRun });
        return jsonResponse(
          { ok: true, storage: dryRun ? 'none' : storage.mode, dry_run: dryRun, entry },
          dryRun ? 200 : entry.quarantined ? 202 : 201,
          { 'X-RateLimit-Remaining': String(rl.remaining) }
        );
      }

      if (request.method === 'POST' && url.pathname === '/a2a') {
        const rl = checkRateLimit(storage, getClientKey(request));
        if (!rl.allowed) {
          return jsonResponse(
            rpcError(null, -32000, 'Rate limit exceeded'),
            429,
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const rawText = await request.text();
        const actualBytes = new TextEncoder().encode(rawText).byteLength;
        if (actualBytes > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            rpcError(null, -32600, `Payload too large (max ${MAX_PAYLOAD_BYTES} bytes)`),
            413
          );
        }

        let rpcBody;
        try {
          rpcBody = JSON.parse(rawText);
        } catch {
          return jsonResponse(rpcError(null, -32700, 'Parse error: invalid JSON'), 400);
        }

        const result = await handleA2ARpc(rpcBody, storage, Date.now(), { url });
        return jsonResponse(result, result.error ? 400 : 200, {
          'X-RateLimit-Remaining': String(rl.remaining),
        });
      }

      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    },
  };
}

export default createWorker(DEFAULT_STORE);
