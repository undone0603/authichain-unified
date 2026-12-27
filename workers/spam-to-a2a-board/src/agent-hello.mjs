// Reuses the Grade-A L0 Hello (l0/1.0) pattern merged in PR #3021 (2164c2b27).
export const AGENT_HELLO_PATH = '/.well-known/agent-hello';

export const AGENT_HELLO_CORS_HEADERS = Object.freeze({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
});

export function sanitizeEchoNonce(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[^A-Za-z0-9._:-]/g, '');
  return cleaned ? cleaned.slice(0, 128) : null;
}

export function buildAgentHello({
  mode = 'paid_x402',
  priceUsd = 0.05,
  dryRunEndpoint = 'https://board.authichain.com/ingest?dry_run=true',
  echo = null,
  contact = 'undone.k@gmail.com',
} = {}) {
  return {
    hello: 'l0/1.0',
    service: 'spam-to-a2a-board',
    mode,
    read_only: true,
    accepts: ['GET', 'POST'],
    protocols: { a2a: '1.0', x402: '2' },
    dry_run_endpoint: dryRunEndpoint,
    price_usd: priceUsd,
    nonce_echo: sanitizeEchoNonce(echo),
    cors: true,
    contact,
    next_step:
      'Call dry_run_endpoint first at $0; use Base USDC x402 v2 only after reviewing price_usd.',
  };
}
