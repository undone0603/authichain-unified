export const AGENT_HELLO_PATH = '/.well-known/agent-hello';

export const AGENT_HELLO_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
};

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
  priceUsd = 0.01,
  freeProbe = 'https://signal.authichain.com/.well-known/agent-card.json',
  echo = null,
  contact = 'undone.k@gmail.com',
} = {}) {
  return {
    hello: 'l0/1.0',
    mode,
    read_only: true,
    accepts: ['GET', 'POST'],
    protocols: { a2a: '1.0', mcp: '2.2.8', x402: '2' },
    free_probe: freeProbe,
    price_usd: priceUsd,
    nonce_echo: sanitizeEchoNonce(echo),
    cors: true,
    contact,
    next_step: 'Call free_probe first; use x402 v2 Base USDC only after verifying price_usd.',
  };
}
