// Parameterized token verdict (Research brief signal-demand-4000-2026-12-04,
// Action 1; Zac "sell both", Dec 4 2026 2:19 PM ET): the caller passes one
// Base token contract address and gets a paper PASS/FAIL read of that
// contract's bytecode. One price, one rail: exactly 50000 atomic Base USDC
// (0.05) to the same payTo, settled with PAYMENT-SIGNATURE through the same
// facilitator path as the other SKUs. It adds no rail and changes no other
// SKU's price or terms. Paper only: no order is placed.
import { ERC1967_BEACON_SLOT, ERC1967_SLOT, judgeBytecode, nextImplementation } from './bytecode.mjs';
import {
  BASE_USDC,
  NETWORK,
  SIGNAL_DISCLAIMER,
  SIGNAL_SERVICE_NAME,
  VERDICT_AMOUNT,
  X402_PAYMENT_PROTOCOLS,
  decodePaymentHeader,
  encodePaymentRequired,
  looksLikePaymentPayload,
  omitPublicPayerFields,
  paymentFingerprint,
  paymentRequirements,
  payerFromPayload,
  usdcPrice,
} from './x402.mjs';

export const TOKEN_VERDICT_PATH = '/api/x402/token-verdict';
export const TOKEN_VERDICT_SKU = 'verdict';
export const TOKEN_VERDICT_AMOUNT = VERDICT_AMOUNT;
export const TOKEN_VERDICT_PRICE = usdcPrice(TOKEN_VERDICT_AMOUNT);
export const TOKEN_VERDICT_TAGS = ['base', 'token', 'bytecode', 'paper'];
export const TOKEN_ADDRESS_PATTERN = '^0x[0-9a-fA-F]{40}$';
const TOKEN_ADDRESS_RE = new RegExp(TOKEN_ADDRESS_PATTERN);
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
// Example input: Base USDC, the asset every 402 already names (stays visible
// through omitPublicPayerFields, which only lets payTo and the asset through).
export const TOKEN_VERDICT_EXAMPLE_TOKEN = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const TOKEN_VERDICT_MAX_PROXY_DEPTH = 2;

export const TOKEN_VERDICT_DESCRIPTION = `AuthiChain Signal token verdict: pass one Base token contract address as ?token= and get a paper PASS or FAIL read of its bytecode, following EIP-1167, ERC-1967 and beacon proxies. It flags SELFDESTRUCT, an isBlacklisted selector, a tax mutator selector, and empty code. ${TOKEN_VERDICT_PRICE} USDC per token. ${SIGNAL_DISCLAIMER}`;

export const TOKEN_VERDICT_SETTLEMENT_INSTRUCTION = `PAYMENT-SIGNATURE only on this URL: sign an authorization for exactly ${TOKEN_VERDICT_AMOUNT} atomic Base USDC to payTo, then retry the same URL with the same token and PAYMENT-SIGNATURE. X-Payment-Tx is not accepted here; do not send a raw transfer.`;

export const TOKEN_VERDICT_QUERY_SCHEMA = {
  type: 'object',
  required: ['token'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', pattern: TOKEN_ADDRESS_PATTERN, description: 'Base token contract address (0x + 40 hex, case-insensitive).' },
    chain: { type: 'string', enum: ['base'], default: 'base', description: 'Only base (eip155:8453).' },
  },
};

export const TOKEN_VERDICT_RESULT_SCHEMA = {
  type: 'object',
  required: ['token', 'chain', 'network', 'verdict', 'badge', 'detail', 'proxy', 'checkedAt', 'mode', 'disclaimer'],
  additionalProperties: false,
  properties: {
    token: { type: 'string', pattern: '^0x[0-9a-f]{40}$', description: 'The token you asked about, lowercased.' },
    chain: { type: 'string', const: 'base' },
    network: { type: 'string', const: NETWORK },
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    badge: { type: 'string', description: 'Short label, e.g. RPC OK 4.1KB, PROXY 0.0KB, SELFDESTRUCT, BLACKLIST, BLACKLIST_TRAP, EOA/EMPTY, TRUNCATED.' },
    detail: { type: 'string' },
    proxy: {
      type: 'object',
      required: ['followed', 'implementation'],
      additionalProperties: false,
      properties: {
        followed: { type: 'boolean' },
        implementation: { type: ['string', 'null'], pattern: '^0x[0-9a-f]{40}$' },
      },
    },
    checkedAt: { type: 'string', format: 'date-time' },
    mode: { type: 'string', const: 'paper' },
    disclaimer: { type: 'string' },
  },
};

export const TOKEN_VERDICT_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['protocol', 'mode', 'sku', 'amount', 'verdict'],
  additionalProperties: false,
  properties: {
    protocol: { type: 'string', const: 'x402-base-v2' },
    mode: { type: 'string', const: 'paper' },
    sku: { type: 'string', const: TOKEN_VERDICT_SKU },
    tx: { type: ['string', 'null'] },
    txHash: { type: ['string', 'null'] },
    amount: { type: 'string', const: TOKEN_VERDICT_AMOUNT, description: 'Atomic USDC (6 decimals) settled.' },
    verifiedLedgerHead: { type: ['string', 'null'] },
    verdict: TOKEN_VERDICT_RESULT_SCHEMA,
    repeat: { type: 'object' },
  },
};

export const TOKEN_VERDICT_PARAMETERS = [
  { name: 'token', in: 'query', required: true, description: 'Base token contract address to check.', schema: { type: 'string', pattern: TOKEN_ADDRESS_PATTERN }, example: TOKEN_VERDICT_EXAMPLE_TOKEN },
  { name: 'chain', in: 'query', required: false, description: 'Only base.', schema: { type: 'string', enum: ['base'], default: 'base' } },
  { name: 'PAYMENT-SIGNATURE', in: 'header', required: false, description: 'Base64 x402 v2 payment payload for exactly 50000 atomic USDC. Send it on the retry after the 402.', schema: { type: 'string' } },
];

export function tokenVerdictPaymentInfo() {
  return {
    protocols: X402_PAYMENT_PROTOCOLS,
    price: { mode: 'fixed', currency: 'USD', amount: TOKEN_VERDICT_PRICE },
    asset: 'USDC',
    network: NETWORK,
  };
}

export function tokenVerdictResourceUrl(publicUrl) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  return `${base}${TOKEN_VERDICT_PATH}`;
}

export function tokenVerdictRequirements({ payTo }) {
  return paymentRequirements({ payTo, amount: TOKEN_VERDICT_AMOUNT });
}

// Free validation: nothing is quoted against bad input and nothing settles.
export function parseTokenVerdictInput(searchParams) {
  const params = searchParams instanceof URLSearchParams ? searchParams : new URLSearchParams(searchParams || '');
  const raw = String(params.get('token') ?? '').trim();
  const chain = String(params.get('chain') ?? 'base').trim().toLowerCase();
  if (!raw) return { ok: false, missing: true, error: 'token query parameter is required: a 0x-prefixed 20-byte Base token contract address' };
  if (!TOKEN_ADDRESS_RE.test(raw)) return { ok: false, missing: false, error: 'token must be a 0x-prefixed 20-byte hex address' };
  if (raw.toLowerCase() === ZERO_ADDRESS) return { ok: false, missing: false, error: 'token must not be the zero address' };
  if (chain !== 'base' && chain !== NETWORK && chain !== '8453') return { ok: false, missing: false, error: 'chain must be base (eip155:8453); no other chain is supported' };
  return { ok: true, token: raw.toLowerCase(), chain: 'base' };
}

export function tokenVerdictExample() {
  const zeroTx = `0x${'00'.repeat(32)}`;
  return {
    protocol: 'x402-base-v2',
    mode: 'paper',
    sku: TOKEN_VERDICT_SKU,
    tx: zeroTx,
    txHash: zeroTx,
    amount: TOKEN_VERDICT_AMOUNT,
    verifiedLedgerHead: null,
    verdict: {
      token: TOKEN_VERDICT_EXAMPLE_TOKEN.toLowerCase(),
      chain: 'base',
      network: NETWORK,
      verdict: 'PASS',
      badge: 'IMPL RPC OK 0.0KB',
      detail: 'EXAMPLE only; the live call reads the bytecode at request time',
      proxy: { followed: false, implementation: null },
      checkedAt: '2026-01-01T00:00:00.000Z',
      mode: 'paper',
      disclaimer: SIGNAL_DISCLAIMER,
    },
    repeat: { pay: TOKEN_VERDICT_PATH, sku: TOKEN_VERDICT_SKU, interval: 'each call', note: 'Each call is one payment for one token. There is no subscription.' },
  };
}

export function tokenVerdictBazaarExtension() {
  return {
    bazaar: {
      serviceName: SIGNAL_SERVICE_NAME,
      discoverable: true,
      info: {
        input: { type: 'http', method: 'GET', queryParams: { token: TOKEN_VERDICT_EXAMPLE_TOKEN } },
        output: { type: 'json', example: tokenVerdictExample() },
      },
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        required: ['input'],
        properties: {
          input: {
            type: 'object',
            required: ['type', 'method', 'queryParams'],
            additionalProperties: false,
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', const: 'GET' },
              queryParams: TOKEN_VERDICT_QUERY_SCHEMA,
            },
          },
          output: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'json' },
              example: TOKEN_VERDICT_OUTPUT_SCHEMA,
            },
          },
        },
      },
    },
  };
}

export function tokenVerdictResourceDescriptor(resourceUrl) {
  return {
    url: resourceUrl,
    description: TOKEN_VERDICT_DESCRIPTION,
    mimeType: 'application/json',
    serviceName: SIGNAL_SERVICE_NAME,
    tags: TOKEN_VERDICT_TAGS,
  };
}

// Settle-time declaration so a facilitator catalog indexes this URL with its
// own schema, not the /signal one (mirrors attachCatalogDeclaration).
export function attachTokenVerdictDeclaration(payload, resourceUrl) {
  const next = payload && typeof payload === 'object' ? { ...payload } : {};
  next.resource = tokenVerdictResourceDescriptor(resourceUrl);
  next.extensions = { bazaar: tokenVerdictBazaarExtension().bazaar };
  return next;
}

export function tokenVerdictPaymentRequired({ resourceUrl, payTo, error } = {}) {
  const doc = {
    x402Version: 2,
    error: error || 'PAYMENT-SIGNATURE header is required',
    resource: tokenVerdictResourceDescriptor(resourceUrl),
    accepts: [tokenVerdictRequirements({ payTo })],
    extensions: {
      ...tokenVerdictBazaarExtension(),
      settlement: { signature: 'PAYMENT-SIGNATURE', transfer: null, instruction: TOKEN_VERDICT_SETTLEMENT_INSTRUCTION },
    },
    sku: TOKEN_VERDICT_SKU,
    input: { query: TOKEN_VERDICT_QUERY_SCHEMA },
    outputSchema: TOKEN_VERDICT_OUTPUT_SCHEMA,
    mode: 'paper',
    disclaimer: SIGNAL_DISCLAIMER,
  };
  return omitPublicPayerFields(doc, { payTo, asset: BASE_USDC });
}

export function tokenVerdictPaymentHeaders(doc, payTo) {
  return {
    'PAYMENT-REQUIRED': encodePaymentRequired(doc),
    'X-Payment-Required': 'true',
    'X-Payment-Network': NETWORK,
    'X-Payment-Token': '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    'X-Payment-Amount': TOKEN_VERDICT_AMOUNT,
    'X-Payment-Receiver': payTo,
  };
}

// The catalog row for /.well-known/x402.
export function tokenVerdictCatalogRow({ publicUrl, payTo }) {
  const url = tokenVerdictResourceUrl(publicUrl);
  return {
    ...tokenVerdictResourceDescriptor(url),
    sku: TOKEN_VERDICT_SKU,
    amount: TOKEN_VERDICT_AMOUNT,
    open: true,
    accepts: [tokenVerdictRequirements({ payTo })],
    inputSchema: { type: 'http', method: 'GET', queryParams: TOKEN_VERDICT_QUERY_SCHEMA, headers: [TOKEN_VERDICT_PARAMETERS[2]] },
    outputSchema: TOKEN_VERDICT_OUTPUT_SCHEMA,
  };
}

export function tokenVerdictOpenApiPath() {
  return {
    get: {
      summary: `Paper bytecode verdict for one Base token (${TOKEN_VERDICT_PRICE} USDC per call)`,
      description: `Pass ?token=<Base token contract address>. ${TOKEN_VERDICT_AMOUNT} atomic USDC (${TOKEN_VERDICT_PRICE}) per call, fixed. Invalid input answers HTTP 400 and nothing is charged. The 402 is authoritative. ${SIGNAL_DISCLAIMER}`,
      operationId: 'tokenVerdict',
      'x-payment-info': tokenVerdictPaymentInfo(),
      parameters: TOKEN_VERDICT_PARAMETERS,
      responses: {
        200: { description: 'Paid token verdict JSON', content: { 'application/json': { schema: TOKEN_VERDICT_OUTPUT_SCHEMA } } },
        400: { description: 'Invalid token or chain. Free; nothing charged.' },
        402: { description: 'Payment required' },
        405: { description: 'Only GET (and HEAD, which never settles).' },
        503: { description: 'Base RPC could not read the bytecode, or sales are paused. Free; nothing charged; honour Retry-After.' },
      },
    },
  };
}

async function readBytecode(rpc, address, depth) {
  const code = await rpc('eth_getCode', [address, 'latest'], 6000);
  // Research B1 (gate efb7520e): a 200 with result null or no result is not an
  // empty contract. Refuse it here so the caller answers a free 503.
  if (typeof code !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(code)) throw new Error('eth_getCode returned no bytecode result');
  let storage1967 = '0x';
  let storageBeacon = '0x';
  if (depth < TOKEN_VERDICT_MAX_PROXY_DEPTH) {
    // A missing slot read must not fail the verdict; same rule as the scanner.
    try { storage1967 = await rpc('eth_getStorageAt', [address, ERC1967_SLOT, 'latest'], 4000); } catch { storage1967 = '0x'; }
    try { storageBeacon = await rpc('eth_getStorageAt', [address, ERC1967_BEACON_SLOT, 'latest'], 4000); } catch { storageBeacon = '0x'; }
  }
  return { code: code || '0x', storage1967, storageBeacon };
}

// Same checks the scanner runs on every launch (judgeBytecode), following up
// to two proxy hops. Any eth_getCode failure returns ok:false so the caller
// answers 503 before anything settles.
export async function computeTokenVerdict(token, rpc, { now = () => new Date() } = {}) {
  let address = String(token || '').toLowerCase();
  let implementation = null;
  try {
    for (let depth = 0; depth <= TOKEN_VERDICT_MAX_PROXY_DEPTH; depth += 1) {
      const read = await readBytecode(rpc, address, depth);
      const next = depth < TOKEN_VERDICT_MAX_PROXY_DEPTH ? nextImplementation(read) : '';
      if (next && next.toLowerCase() !== address) {
        implementation = next.toLowerCase();
        address = implementation;
        continue;
      }
      const judged = judgeBytecode(read.code);
      return {
        ok: true,
        verdict: {
          token: String(token).toLowerCase(),
          chain: 'base',
          network: NETWORK,
          verdict: judged.safe ? 'PASS' : 'FAIL',
          badge: implementation && judged.safe ? `IMPL ${judged.badge}` : judged.badge,
          detail: judged.detail,
          proxy: { followed: Boolean(implementation), implementation },
          checkedAt: now().toISOString(),
          mode: 'paper',
          disclaimer: SIGNAL_DISCLAIMER,
        },
      };
    }
  } catch {
    return { ok: false, reason: 'Base RPC could not read the token bytecode; nothing was settled or charged. Retry later.' };
  }
  return { ok: false, reason: 'proxy chain too deep; nothing was settled or charged.' };
}

export function tokenVerdictSuccessBody({ tx, verdict, verifiedLedgerHead, publicUrl }) {
  const hash = tx || '';
  return {
    protocol: 'x402-base-v2',
    mode: 'paper',
    sku: TOKEN_VERDICT_SKU,
    tx: hash,
    txHash: hash,
    amount: TOKEN_VERDICT_AMOUNT,
    verifiedLedgerHead: verifiedLedgerHead || null,
    verdict,
    repeat: {
      pay: publicUrl ? tokenVerdictResourceUrl(publicUrl) : TOKEN_VERDICT_PATH,
      sku: TOKEN_VERDICT_SKU,
      interval: 'each call',
      note: 'Each call is one payment for one token. There is no subscription.',
    },
  };
}

// The signed authorization.value is the amount that moves. It must be exactly
// 50000, and accepted.amount (when sent) must agree (same rule as F-5).
export function matchTokenVerdictPayment({ payload, payTo }) {
  const signed = payload?.payload?.authorization?.value;
  const accepted = payload?.accepted?.amount;
  if (signed === undefined || signed === null || signed === '') return null;
  if (accepted !== undefined && accepted !== null && accepted !== '' && String(accepted) !== String(signed)) return null;
  if (String(signed) !== TOKEN_VERDICT_AMOUNT) return null;
  return tokenVerdictRequirements({ payTo });
}

const proofsInFlight = new Set();

// deps: { payTo, publicUrl, send, rpc, settle(payload, requirements, resourceUrl, declare),
//         isUsed(proof), book({ payer, tx, proof }), ledgerHead(), tapeStatus(), staleBody(freshness) }
export async function handleTokenVerdict(req, res, url, deps) {
  const { payTo, send } = deps;
  const resourceUrl = tokenVerdictResourceUrl(deps.publicUrl);
  const method = String(req.method || 'GET').toUpperCase();
  const quote = (error, status = 402) => {
    const doc = tokenVerdictPaymentRequired({ resourceUrl, payTo, error });
    send(res, status, doc, tokenVerdictPaymentHeaders(doc, payTo));
  };
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, { error: 'method_not_allowed', allow: 'GET', charged: false }, { Allow: 'GET, HEAD' });
    return;
  }
  const freshness = deps.tapeStatus ? deps.tapeStatus() : null;
  if (freshness?.stale) {
    send(res, 503, { ...deps.staleBody(freshness), kind: TOKEN_VERDICT_SKU, charged: false }, { 'Retry-After': String(deps.retryAfterSeconds || 900) });
    return;
  }
  const input = parseTokenVerdictInput(url.searchParams);
  const signatureHeader = req.headers['payment-signature'] || req.headers['x-payment'] || '';
  const payload = decodePaymentHeader(signatureHeader);
  const paying = looksLikePaymentPayload(payload);
  if (!input.ok && (!input.missing || paying)) {
    send(res, 400, { error: input.error, charged: false, input: { query: TOKEN_VERDICT_QUERY_SCHEMA } });
    return;
  }
  if (!input.ok) {
    quote('token query parameter is required; PAYMENT-SIGNATURE header is required');
    return;
  }
  if (method === 'HEAD') {
    quote();
    return;
  }
  if (!paying) {
    const rawTx = req.headers['x-payment-tx'] || url.searchParams.get('tx');
    quote(rawTx ? 'X-Payment-Tx is not accepted on this URL; nothing was booked. Use PAYMENT-SIGNATURE.' : (signatureHeader ? 'PAYMENT-SIGNATURE could not be read' : undefined));
    return;
  }
  const requirements = matchTokenVerdictPayment({ payload, payTo });
  if (!requirements) {
    quote(`this URL is quoting exactly ${TOKEN_VERDICT_AMOUNT} (${TOKEN_VERDICT_SKU}); PAYMENT-SIGNATURE must sign exactly that amount. Nothing was settled or booked.`);
    return;
  }
  const proof = paymentFingerprint(payload);
  if (deps.isUsed(proof) || proofsInFlight.has(proof)) {
    send(res, 409, { error: 'payment_proof_already_used', charged: false });
    return;
  }
  proofsInFlight.add(proof);
  try {
    // Read the bytecode before settling: if the RPC is down the buyer pays nothing.
    const computed = await computeTokenVerdict(input.token, deps.rpc);
    if (!computed.ok) {
      send(res, 503, { error: 'rpc_unavailable', reason: computed.reason, charged: false }, { 'Retry-After': '30' });
      return;
    }
    let settled;
    try {
      settled = await deps.settle(payload, requirements, resourceUrl, attachTokenVerdictDeclaration);
    } catch {
      settled = { ok: false, reason: 'facilitator unreachable' };
    }
    if (!settled?.ok) {
      quote(String(settled?.reason || 'settle failed').slice(0, 180));
      return;
    }
    const payer = settled.payer || payerFromPayload(payload);
    deps.book({ payer, tx: settled.tx, proof });
    const body = tokenVerdictSuccessBody({ tx: settled.tx, verdict: computed.verdict, verifiedLedgerHead: deps.ledgerHead ? deps.ledgerHead() : null, publicUrl: deps.publicUrl });
    const responseDoc = { success: true, txHash: body.txHash, network: NETWORK, amount: body.amount, sku: TOKEN_VERDICT_SKU };
    send(res, 200, body, { 'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(responseDoc), 'utf8').toString('base64') });
  } finally {
    proofsInFlight.delete(proof);
  }
}

// /openapi.json: add the token-verdict operation. While the tape is stale the
// shop pauses every paid URL, so the operation is declared free and paused,
// like the other paid paths.
export function withTokenVerdictOpenApi(spec, { stale = false, staleSentence = '' } = {}) {
  if (!spec || typeof spec !== 'object') return spec;
  const path = tokenVerdictOpenApiPath();
  if (stale) {
    delete path.get['x-payment-info'];
    path.get.security = [];
    path.get.summary = 'Sales paused: stale tape';
    path.get.description = staleSentence || 'Sales are paused because the tape is stale.';
  }
  return { ...spec, paths: { ...(spec.paths || {}), [TOKEN_VERDICT_PATH]: path } };
}

// /.well-known/x402: add the token-verdict resource. A stale catalog is closed
// afterwards by closeCatalogForStaleTape, which empties resources.
export function withTokenVerdictCatalog(catalog, { publicUrl, payTo } = {}) {
  if (!catalog || typeof catalog !== 'object') return catalog;
  const row = omitPublicPayerFields(tokenVerdictCatalogRow({ publicUrl, payTo }), { payTo, asset: BASE_USDC });
  return { ...catalog, resources: [...(Array.isArray(catalog.resources) ? catalog.resources : []), row] };
}
