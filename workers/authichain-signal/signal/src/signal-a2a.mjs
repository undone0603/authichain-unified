// Minimal A2A 1.0 REST (HTTP+JSON binding) endpoint for AuthiChain Signal.
//
// The agent card declares supportedInterfaces[0] = { url: <base>/offer,
// protocolBinding: "HTTP+JSON", protocolVersion: "1.0" }. A2A 1.0 HTTP+JSON
// clients (including a2a-sdk 1.1.2, used by a2aregistry.org's smoke test) send a
// message with POST <interface url>/message:send, i.e. POST /offer/message:send.
//
// This endpoint is free and read-only. It returns a fixed informational
// SendMessageResponse that points callers at the paid x402 routes. It never
// reads or returns paid tape, WATCH, or token data, never quotes a price, and
// never touches payment, settlement, or ledger code.
import crypto from 'node:crypto';

export const A2A_MESSAGE_SEND_PATH = '/offer/message:send';
export const A2A_MAX_BODY_BYTES = 64 * 1024;

export function isA2aMessageSendPath(pathname) {
  return String(pathname || '') === A2A_MESSAGE_SEND_PATH;
}

function a2aError(code, message, status) {
  return { error: { code, message, status } };
}

export function a2aInfoText(publicUrl) {
  const base = String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
  return `AuthiChain Signal is live. This A2A reply is free and read-only. For the paid tape, GET ${base}/api/x402/signal returns HTTP 402 with the live x402 quote; pay via x402 (PAYMENT-SIGNATURE or X-Payment-Tx) and retry. Paper signal, not financial advice.`;
}

function contextIdFrom(body) {
  const value = body && typeof body === 'object' && body.message && typeof body.message === 'object'
    ? body.message.contextId
    : undefined;
  if (typeof value === 'string' && value.length > 0 && value.length <= 128) return value;
  return crypto.randomUUID();
}

export function a2aSendMessageResponse(body, publicUrl) {
  return {
    message: {
      messageId: crypto.randomUUID(),
      contextId: contextIdFrom(body),
      role: 'ROLE_AGENT',
      parts: [{ text: a2aInfoText(publicUrl) }],
    },
  };
}

function readCappedBody(req, limit) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => resolve(tooLarge ? { tooLarge: true } : { raw: Buffer.concat(chunks).toString('utf8') }));
    req.on('error', () => resolve({ raw: '' }));
  });
}

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(res.req?.method === 'HEAD' ? undefined : payload);
}

export async function handleA2aMessageSend(req, res, { publicUrl } = {}) {
  if (req.method !== 'POST') {
    sendJson(res, 405, a2aError(405, 'Method not allowed; use POST', 'UNIMPLEMENTED'), { allow: 'POST' });
    return;
  }
  const read = await readCappedBody(req, A2A_MAX_BODY_BYTES);
  if (read.tooLarge) {
    sendJson(res, 400, a2aError(400, 'Request body too large', 'INVALID_ARGUMENT'));
    return;
  }
  let body;
  try {
    body = JSON.parse(read.raw);
  } catch {
    sendJson(res, 400, a2aError(400, 'Invalid JSON body', 'INVALID_ARGUMENT'));
    return;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, a2aError(400, 'Invalid JSON body', 'INVALID_ARGUMENT'));
    return;
  }
  sendJson(res, 200, a2aSendMessageResponse(body, publicUrl));
}
