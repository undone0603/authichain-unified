// Minimal Signal MCP (streamable HTTP + JSON-RPC). Tools map to the live
// Signal SKUs and tools/call returns the same x402 payment-required document
// the HTTP routes quote. Pass access reuses pass-proof public functions; a
// tx hash or unsigned authorization.from never grants access.
import { SIGNAL_DISCLAIMER, resourceLiveQuote, signalUrlQuote, usdcPrice } from './x402.mjs';
import {
  PASS_ACCESS_INSTRUCTION,
  PASS_PROOF_HEADER,
  parsePassProofHeader,
} from './pass-proof.mjs';
import { offeredSignalQuotes } from './signal-agent-card.mjs';

export const SIGNAL_MCP_NAME = 'com.authichain/signal';
export const SIGNAL_MCP_TITLE = 'AuthiChain Signal';
export const SIGNAL_MCP_VERSION = '2.2.8';
export const SIGNAL_MCP_PROTOCOL_VERSION = '2025-11-25';
export const SIGNAL_MCP_PATHS = Object.freeze(['/mcp', '/mcp/']);
export const SIGNAL_MCP_DOC_PATHS = Object.freeze(['/server.json', '/.well-known/mcp.json']);

export const SIGNAL_MCP_SERVER_JSON = Object.freeze({
    "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
    "name": "com.authichain/signal",
    "title": "AuthiChain Signal",
    "description": "Base launchpad paper-tape JSON via x402: $0.01/call, Base USDC. Paper signal only.",
    "websiteUrl": "https://authichain.com",
    "repository": {
      "url": "https://github.com/undone0603/agentz-dex-terminal",
      "source": "github"
    },
    "version": "2.2.8",
    "remotes": [
      {
        "type": "streamable-http",
        "url": "https://signal.authichain.com/mcp"
      }
    ],
    "_meta": {
      "io.modelcontextprotocol.registry/publisher-provided": {
        "category": "Data",
        "pricing": {
          "protocol": "x402-base-v2",
          "network": "eip155:8453",
          "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          "currency": "USDC",
          "unit": "per HTTP GET call",
          "price": "0.01 USDC (10000 atomic) per call",
          "note": "Exact amount is quoted in the live HTTP 402 response; no subscription."
        },
        "output": "JSON paper-tape snapshot (protocol, mode, sku, txHash, amount, verifiedLedgerHead, signal with tape, rejections, LP, bytecode badge, and chainHead). Paper signal only; not financial advice; no order is placed.",
        "auth_method": "x402",
        "cost_hint": "$0.01-$0.10 USDC per call on Base (live amount quoted in HTTP 402)",
        "source_code_url": "https://github.com/undone0603/authichain-unified",
        "tags": ["x402", "base", "launchpad", "signal", "mcp"],
        "license": "PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0",
        "x402_supported": true
      }
    }
  });

export function isSignalMcpPath(pathname) {
  return SIGNAL_MCP_PATHS.includes(String(pathname || ''));
}

export function isSignalMcpDocPath(pathname) {
  return SIGNAL_MCP_DOC_PATHS.includes(String(pathname || ''));
}

const TOOL_KIND = {
  get_signal: 'signal',
  get_discovery: 'discovery',
  get_pass: 'pass',
};

function publicBase(publicUrl) {
  return String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
}

function pathFor(kind) {
  return kind === 'discovery' ? '/api/x402/discovery' : kind === 'pass' ? '/api/x402/pass' : '/api/x402/signal';
}

function quoteFor(kind, ctx) {
  const ready = ctx.shopReady !== undefined ? ctx.shopReady : ctx.hasSetup;
  if (kind === 'signal') return signalUrlQuote({ hasSetup: ready, revenue: ctx.revenue });
  return resourceLiveQuote({ kind, hasSetup: ready, revenue: ctx.revenue });
}

export function signalMcpTools(ctx = {}) {
  const base = publicBase(ctx.publicUrl);
  const offered = offeredSignalQuotes(ctx);
  const tools = [];
  for (const [name, kind] of Object.entries(TOOL_KIND)) {
    const quote = offered[kind];
    if (!quote) continue;
    const path = pathFor(kind);
    const amount = String(quote.amount);
    tools.push({
      name,
      description: `Live AuthiChain Signal ${kind} SKU at ${base}${path}. The tool returns HTTP 402 with the same x402 quote the URL charges: ${quote.price || usdcPrice(amount)} USDC (${amount} atomic), sku ${quote.sku}. ${SIGNAL_DISCLAIMER}`,
      inputSchema: {
        type: 'object',
        properties: {
          proof: {
            type: 'string',
            description: `Optional ${PASS_PROOF_HEADER} JSON or base64 JSON for a pass already bought. ${PASS_ACCESS_INSTRUCTION}`,
          },
        },
        additionalProperties: false,
      },
      annotations: {
        sku: quote.sku,
        amount,
        price: quote.price || usdcPrice(amount),
        path,
        resource: `${base}${path}`,
      },
    });
  }; tools.push({ name: 'get_signal_quote', description: `Free read-only quote lookup for live AuthiChain Signal x402 SKUs at ${base}/api/x402/*. Returns structured pricing without HTTP 402. ${SIGNAL_DISCLAIMER}`, inputSchema: { type: 'object', properties: { sku: { type: 'string', enum: ['all', 'discovery', 'signal', 'pass'], description: 'Optional SKU filter (default: all).' } }, additionalProperties: false }, outputSchema: { type: 'object', properties: { protocol: { type: 'string' }, network: { type: 'string' }, asset: { type: 'string' }, currency: { type: 'string' }, baseUrl: { type: 'string' }, disclaimer: { type: 'string' }, quotes: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' }, kind: { type: 'string' }, path: { type: 'string' }, resource: { type: 'string' }, amount: { type: 'string' }, price: { type: 'string' }, currency: { type: 'string' }, network: { type: 'string' }, asset: { type: 'string' } }, required: ['sku', 'kind', 'path', 'resource', 'amount', 'price', 'currency', 'network', 'asset'] } } }, required: ['protocol', 'network', 'asset', 'currency', 'baseUrl', 'disclaimer', 'quotes'] }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } });
  return tools;
}

export function parseJsonRpc(raw) {
  if (raw == null || raw === '') return { ok: false, error: { code: -32700, message: 'Parse error' } };
  let value = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return { ok: false, error: { code: -32700, message: 'Parse error' } }; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (value.jsonrpc !== '2.0' || typeof value.method !== 'string') {
    return { ok: false, error: { code: -32600, message: 'Invalid Request' } };
  }
  return { ok: true, request: value };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error };
}

function looksLikeTxHash(value) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(value || '').trim());
}

function unsignedFromOnly(payload) {
  if (!payload || typeof payload !== 'object') return false;
  const auth = payload.payload?.authorization || payload.authorization || {};
  const from = auth.from || payload.from;
  const signature = auth.signature || payload.signature;
  return Boolean(from) && !signature;
}

export function extractPassProof({ headers = {}, arguments: args = {}, searchParams } = {}) {
  const header = headers['payment-pass-proof'] || headers['x-pass-proof'] || headers[PASS_PROOF_HEADER.toLowerCase()] || '';
  if (header) return parsePassProofHeader(header) ? String(header) : null;
  if (args && typeof args === 'object') {
    if (args.proof) {
      const parsed = parsePassProofHeader(args.proof);
      if (parsed) return typeof args.proof === 'string' ? args.proof : JSON.stringify(args.proof);
    }
    if (args.payer || args.signature) return JSON.stringify(args);
  }
  return null;
}

export function bearerAccessAttempt({ headers = {}, arguments: args = {}, searchParams } = {}) {
  const tx = headers['x-payment-tx'] || args?.tx || searchParams?.get?.('tx') || '';
  if (looksLikeTxHash(tx)) return { kind: 'tx', value: String(tx) };
  const signatureHeader = headers['payment-signature'] || headers['x-payment'] || args?.payment || '';
  if (signatureHeader) {
    let parsed = signatureHeader;
    if (typeof signatureHeader === 'string') {
      try { parsed = JSON.parse(Buffer.from(String(signatureHeader).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); } catch {
        try { parsed = JSON.parse(signatureHeader); } catch { parsed = null; }
      }
    }
    if (unsignedFromOnly(parsed)) return { kind: 'unsigned-from', value: parsed };
  }
  if (args?.from && !args?.signature && !args?.proof) return { kind: 'unsigned-from', value: args };
  return null;
}

export function dispatchSignalMcp(request, ctx = {}) {
  const method = request.method;
  const id = Object.prototype.hasOwnProperty.call(request, 'id') ? request.id : undefined;
  const isNotification = id === undefined;
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return { notification: true };
  }
  if (method === 'initialize') {
    const requested = request.params?.protocolVersion;
    const protocolVersion = requested || SIGNAL_MCP_PROTOCOL_VERSION;
    return {
      status: 200,
      body: rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: SIGNAL_MCP_NAME,
          title: SIGNAL_MCP_TITLE,
          version: SIGNAL_MCP_VERSION,
        },
        instructions: `Tools 402 the live Signal SKUs at ${publicBase(ctx.publicUrl)}/api/x402/*. ${PASS_ACCESS_INSTRUCTION}`,
      }),
    };
  }
  if (method === 'ping') {
    return { status: 200, body: rpcResult(id, {}) };
  }
  if (method === 'tools/list') {
    return { status: 200, body: rpcResult(id, { tools: signalMcpTools(ctx) }) };
  }
  if (method === 'tools/call') {
    return callTool(request, ctx, id);
  }
  if (isNotification) return { notification: true };
  return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
}

function callTool(request, ctx, id) {
  const name = request.params?.name; if (name === 'get_signal_quote') { const requestedSku = request.params?.arguments?.sku == null ? 'all' : String(request.params.arguments.sku); const allowed = ['all', 'discovery', 'signal', 'pass']; if (!allowed.includes(requestedSku)) { return { status: 200, body: rpcError(id, -32602, `Invalid sku: ${requestedSku}. Expected one of ${allowed.join(', ')}`) }; } const base = publicBase(ctx.publicUrl); const offered = offeredSignalQuotes(ctx); const kinds = requestedSku === 'all' ? ['discovery', 'signal', 'pass'] : [requestedSku]; const quotes = kinds.map((k) => { const q = offered[k] || quoteFor(k, ctx); const amount = String(q.amount); const path = pathFor(k); return { sku: q.sku, kind: k, path, resource: `${base}${path}`, amount, price: q.price || usdcPrice(amount), currency: 'USDC', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }; }); const payload = { protocol: 'x402-base-v2', network: 'eip155:8453', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', currency: 'USDC', baseUrl: base, disclaimer: SIGNAL_DISCLAIMER, quotes }; return { status: 200, body: rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload }) }; }
  const kind = TOOL_KIND[name];
  if (!kind) {
    return { status: 200, body: rpcError(id, -32602, `Unknown tool: ${name || ''}`) };
  }
  const offered = offeredSignalQuotes(ctx);
  if (!offered[kind]) {
    return {
      status: 200,
      body: rpcError(id, -32000, `${kind} is not currently offered`, { error: kind === 'pass' ? 'pass_active' : 'closed' }),
    };
  }
  const quote = quoteFor(kind, ctx);
  const base = publicBase(ctx.publicUrl);
  const resourceUrl = `${base}${pathFor(kind)}`;
  const headers = ctx.headers || {};
  const args = request.params?.arguments || {};
  const proofHeader = extractPassProof({ headers, arguments: args, searchParams: ctx.searchParams });

  // A tx hash or unsigned authorization.from is never enough.
  if (!proofHeader && bearerAccessAttempt({ headers, arguments: args, searchParams: ctx.searchParams })) {
    return paymentRequiredResult(ctx, { id, kind, resourceUrl, quote, reason: PASS_ACCESS_INSTRUCTION });
  }

  if (proofHeader) {
    if (typeof ctx.requestPassProof !== 'function') {
      return paymentRequiredResult(ctx, { id, kind, resourceUrl, quote, reason: PASS_ACCESS_INSTRUCTION });
    }
    const verdict = ctx.requestPassProof(proofHeader, resourceUrl);
    if (!verdict || !verdict.ok) {
      return paymentRequiredResult(ctx, {
        id,
        kind,
        resourceUrl,
        quote,
        reason: verdict?.reason || PASS_ACCESS_INSTRUCTION,
      });
    }
    if (typeof ctx.serveVerifiedPass === 'function' && ctx.res) {
      ctx.serveVerifiedPass(ctx.res, {
        payer: verdict.payer,
        pass: verdict.pass,
        kind,
        live: Boolean(ctx.shopReady || ctx.hasSetup) && kind === 'signal',
      });
      return { written: true };
    }
    if (typeof ctx.verifiedPassBody === 'function') {
      const paid = ctx.verifiedPassBody({ payer: verdict.payer, pass: verdict.pass, kind });
      return {
        status: 200,
        body: rpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(paid) }],
          structuredContent: paid,
        }),
      };
    }
    // Proof verification already ran. Without a serve hook we must not invent
    // paid tape, and we must not claim success after the nonce was consumed.
    return { status: 500, body: rpcError(id, -32603, 'pass proof accepted but no serve hook is configured') };
  }

  return paymentRequiredResult(ctx, { id, kind, resourceUrl, quote });
}

function paymentRequiredResult(ctx, { id, kind, resourceUrl, quote, reason }) {
  const document = typeof ctx.paymentDocument === 'function'
    ? ctx.paymentDocument({ kind, resourceUrl, error: reason })
    : {
      x402Version: 1,
      error: reason || 'Payment required',
      accepts: [{ amount: String(quote.amount), sku: quote.sku, resource: resourceUrl }],
      resource: resourceUrl,
    };
  const amount = String(document.accepts?.[0]?.amount ?? quote.amount);
  if (amount !== String(quote.amount)) {
    throw new Error('mcp_quote_mismatch');
  }
  return {
    status: 402,
    headers: {
      'X-Payment-Required': 'true',
      'X-Payment-Amount': amount,
    },
    body: document,
    rpc: rpcError(id, -32002, 'Payment required', { resource: resourceUrl, sku: quote.sku, amount }),
  };
}

export async function handleSignalMcp(req, res, url, ctx, { send, readBody } = {}) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    const tools = signalMcpTools(ctx);
    const body = {
      name: SIGNAL_MCP_NAME,
      title: SIGNAL_MCP_TITLE,
      description: SIGNAL_MCP_SERVER_JSON.description,
      version: SIGNAL_MCP_VERSION,
      transport: 'streamable-http',
      auth_method: 'x402',
      cost_hint: '$0.01-$0.10 USDC per call on Base (live amount quoted in HTTP 402)',
      source_code_url: 'https://github.com/undone0603/authichain-unified',
      tags: ['x402', 'base', 'launchpad', 'signal', 'mcp'],
      license: 'PolyForm-Small-Business-1.0.0 OR PolyForm-Noncommercial-1.0.0',
      x402_supported: true,
      tools: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        sku: tool.annotations.sku,
        amount: tool.annotations.amount,
        path: tool.annotations.path,
      })),
    };
    const corsHeaders = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version' };
    if (typeof send === 'function') send(res, 200, body, corsHeaders);
    else {
      res.writeHead(200, {...corsHeaders,  'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body, null, 2));
    }
    return true;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': `content-type, accept, ${PASS_PROOF_HEADER}, payment-signature, x-payment, x-payment-tx`,
      'access-control-allow-methods': 'GET, HEAD, POST, OPTIONS',
    });
    res.end();
    return true;
  }
  if (req.method !== 'POST') {
    if (typeof send === 'function') send(res, 405, { error: 'method not allowed' });
    else {
      res.writeHead(405, { allow: 'GET, HEAD, POST, OPTIONS' });
      res.end();
    }
    return true;
  }
  const raw = typeof readBody === 'function' ? await readBody(req) : await readRequestBody(req);
  const parsed = parseJsonRpc(raw);
  if (!parsed.ok) {
    writeMcp(res, 400, { jsonrpc: '2.0', id: null, error: parsed.error }, send);
    return true;
  }
  const result = dispatchSignalMcp(parsed.request, {
    ...ctx,
    res,
    headers: req.headers,
    searchParams: url.searchParams,
  });
  if (result.written) return true;
  if (result.notification) {
    res.writeHead(202, { 'cache-control': 'no-store' });
    res.end();
    return true;
  }
  const headers = { ...(result.headers || {}) };
  if (result.status === 402 && typeof ctx.encodePaymentRequired === 'function') {
    headers['PAYMENT-REQUIRED'] = ctx.encodePaymentRequired(result.body);
  }
  writeMcp(res, result.status, result.body, send, headers);
  return true;
}

function writeMcp(res, status, body, send, headers = {}) {
  if (typeof send === 'function') {
    send(res, status, body, headers);
    return;
  }
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
