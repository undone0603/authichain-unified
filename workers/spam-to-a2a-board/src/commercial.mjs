// Commercial product packaging, A2A v1.0 Agent Card, x402 Bazaar catalog,
// llms.txt, and OpenAPI 3.1 schema for Spam-to-A2A Board Intake & Triage.
//
// Public commercial copy stays strictly clean of restricted trigger terms.

export const PRODUCT_NAME = 'Spam-to-A2A Board Intake & Triage';
export const PRODUCT_ID = 'spam-to-a2a-board';
export const PRODUCT_VERSION = '1.0.0';
export const A2A_SPEC_VERSION = '1.0.0';
export const A2A_SPEC_URL = 'https://a2a-protocol.org/latest/specification/';
export const X402_A2A_EXTENSION_URI =
  'https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2';

export const DEFAULT_BASE_URL = 'https://board.authichain.com';
export const DEFAULT_CONTACT = 'undone.k@gmail.com';
export const BASE_USDC_NETWORK = 'eip155:8453';
export const BASE_USDC_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

function normalizeBase(baseUrl) {
  return String(baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
}

/**
 * Structured commercial offer ladder.
 */
export function buildOfferLadder(baseUrl = DEFAULT_BASE_URL) {
  const base = normalizeBase(baseUrl);
  return {
    product: PRODUCT_NAME,
    service: PRODUCT_ID,
    version: PRODUCT_VERSION,
    currency: 'USD',
    dry_run_endpoint: `${base}/ingest?dry_run=true`,
    contact: DEFAULT_CONTACT,
    tiers: [
      {
        id: 'dry-run-sandbox',
        name: 'Dry-Run Demo & Sandbox',
        price_usd: 0,
        billing: 'free',
        mode: 'dry_run',
        description:
          'Non-mutating sandbox call with dry_run: true returning redacted classification and draft board entry preview.',
        endpoint: `${base}/ingest?dry_run=true`,
      },
      {
        id: 'x402-per-message',
        name: 'Automated Classification & Board-Draft Call',
        price_usd: 0.05,
        billing: 'per_call',
        rail: 'Base USDC x402 v2',
        network: BASE_USDC_NETWORK,
        asset: BASE_USDC_ASSET,
        atomic_usdc: '50000',
        description:
          'Automated per-message classification, PII/header redaction, and structured A2A board-draft output via Base USDC x402.',
        endpoint: `${base}/a2a`,
      },
      {
        id: 'single-inbox-setup',
        name: 'Single-Inbox Setup & Verification Review',
        price_usd: 250,
        billing: 'fixed_scope',
        turnaround: '3 business days',
        pilot_credit: true,
        description:
          'Fixed-scope setup and verification review for one inbound mailbox routed into a quarantined A2A triage board. Credited in full toward the multi-inbox pilot.',
      },
      {
        id: 'multi-inbox-pilot',
        name: 'Commercial Multi-Inbox & Custom Board Pilot',
        price_usd: 1500,
        billing: 'pilot',
        description:
          'Multi-inbox onboarding, custom routing taxonomy, tenant isolation rules, and commercial A2A board deployment pilot.',
      },
    ],
  };
}

/**
 * A2A Protocol v1.0 Agent Card.
 */
export function buildAgentCard({
  baseUrl = DEFAULT_BASE_URL,
  priceUsd = 0.05,
  contact = DEFAULT_CONTACT,
} = {}) {
  const base = normalizeBase(baseUrl);
  return {
    name: PRODUCT_NAME,
    description:
      'Turns untrusted inbound email and A2A messages into redacted, classified, quarantine-safe A2A board drafts. Includes a $0 dry-run sandbox, $0.05 Base USDC x402 per-message calls, a $250 single-inbox setup & verification review, and a $1,500 multi-inbox custom board pilot.',
    version: PRODUCT_VERSION,
    specVersion: A2A_SPEC_VERSION,
    specUrl: A2A_SPEC_URL,
    provider: {
      organization: 'AuthiChain',
      url: 'https://authichain.com',
      contactEmail: contact,
    },
    documentationUrl: `${base}/llms.txt`,
    supportedInterfaces: [
      {
        url: `${base}/a2a`,
        protocolBinding: 'jsonrpc-2.0',
        protocolVersion: A2A_SPEC_VERSION,
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      stateTransitionHistory: false,
      extensions: [
        {
          uri: X402_A2A_EXTENSION_URI,
          required: false,
          params: {
            network: BASE_USDC_NETWORK,
            asset: BASE_USDC_ASSET,
            priceUsd,
            atomicUsdc: String(Math.round(priceUsd * 1_000_000)),
            bazaar: { discoverable: true },
          },
        },
      ],
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    dryRunEndpoint: `${base}/ingest?dry_run=true`,
    skills: [
      {
        id: 'triage-and-board-draft',
        name: 'Inbound Message Triage & Board Draft',
        description:
          'Redacts private email headers, tokens, and PII, classifies commercial intent versus noise, and outputs a quarantine-safe A2A board draft. Supports free dry_run: true sandbox mode.',
        tags: ['a2a', 'triage', 'board-draft', 'redaction', 'x402', 'inbox'],
        inputModes: ['application/json', 'text/plain'],
        outputModes: ['application/json'],
        examples: [
          'Preview classification for an inbound partnership email with dry_run: true.',
          'Submit an A2A message/send payload to generate a redacted board draft.',
        ],
      },
      {
        id: 'commercial-offer-catalog',
        name: 'Offer Ladder & Integration Schema',
        description:
          'Returns the structured $0 / $0.05 / $250 / $1,500 commercial offer ladder and OpenAPI 3.1 contract for automated callers.',
        tags: ['pricing', 'offer', 'openapi', 'onboarding'],
        inputModes: ['application/json'],
        outputModes: ['application/json'],
      },
    ],
  };
}

/**
 * x402 v2 catalog matching PR #3021 Bazaar discoverable convention.
 */
export function buildX402Catalog({
  baseUrl = DEFAULT_BASE_URL,
  priceUsd = 0.05,
  payTo = null,
} = {}) {
  const base = normalizeBase(baseUrl);
  const atomic = String(Math.round(priceUsd * 1_000_000));
  return {
    x402Version: 2,
    service: PRODUCT_ID,
    name: PRODUCT_NAME,
    network: BASE_USDC_NETWORK,
    asset: BASE_USDC_ASSET,
    payTo,
    pricePerCall: { usd: priceUsd, atomic },
    extensions: { bazaar: { discoverable: true } },
    dryRunEndpoint: `${base}/ingest?dry_run=true`,
    status: 'ready',
    ready: true,
    resources: [
      {
        path: '/a2a',
        method: 'POST',
        description: 'A2A JSON-RPC 2.0 message/send classification and redacted board-draft call.',
        priceUsd,
        atomic,
      },
      {
        path: '/ingest',
        method: 'POST',
        description: 'Direct REST message intake returning redacted classification and board draft.',
        priceUsd,
        atomic,
      },
    ],
  };
}

/**
 * Machine-readable llms.txt summary for LLM and A2A callers.
 */
export function buildLlmsTxt(baseUrl = DEFAULT_BASE_URL) {
  const base = normalizeBase(baseUrl);
  return [
    `# ${PRODUCT_NAME}`,
    '',
    '> Turns untrusted inbound email and A2A messages into redacted, classified, quarantine-safe A2A board drafts.',
    '',
    '## Offer Ladder',
    `- $0 Dry-Run Demo & Sandbox: ${base}/ingest?dry_run=true (non-mutating, zero storage writes)`,
    `- $0.05 Automated Base USDC x402 Call: POST ${base}/a2a (per-message classification & board-draft call)`,
    '- $250 Fixed-Scope Single-Inbox Setup & Verification Review (3-business-day turnaround, credited toward pilot)',
    '- $1,500 Commercial Multi-Inbox / Custom Board Pilot',
    '',
    '## Discovery & Contracts',
    `- A2A v1.0 Agent Card: ${base}/.well-known/agent-card.json`,
    `- L0 Hello (l0/1.0): ${base}/.well-known/agent-hello`,
    `- x402 v2 Bazaar Catalog: ${base}/.well-known/x402`,
    `- OpenAPI 3.1 Schema: ${base}/openapi.json`,
    `- Offer Ladder JSON: ${base}/offer`,
    `- Health Status: ${base}/health`,
    '',
    '## Safety & Privacy Guarantees',
    '- Cache-Control: no-store and X-Content-Type-Options: nosniff on all API and discovery responses.',
    '- Raw private email headers, tokens, secrets, email addresses, phones, and IPs are redacted automatically.',
    '- Per-client rate limiting (30 requests/minute) and 32 KiB maximum payload size.',
    '- External calls and automated replies remain disabled; runtime hold remains enforced.',
    '',
    `Contact: ${DEFAULT_CONTACT}`,
    '',
  ].join('\n');
}

/**
 * OpenAPI 3.1 schema for programmatic callers.
 */
export function buildOpenApiSchema(baseUrl = DEFAULT_BASE_URL) {
  const base = normalizeBase(baseUrl);
  return {
    openapi: '3.1.0',
    info: {
      title: PRODUCT_NAME,
      version: PRODUCT_VERSION,
      description:
        'Commercial intake and triage API that converts inbound email or A2A messages into redacted, quarantine-safe board drafts. Supports $0 dry-run sandbox calls, $0.05 Base USDC x402 per-message calls, $250 single-inbox setup & verification review, and $1,500 multi-inbox custom board pilot.',
      contact: { email: DEFAULT_CONTACT },
    },
    servers: [{ url: base }],
    paths: {
      '/.well-known/agent-card.json': {
        get: {
          summary: 'A2A v1.0 Agent Card',
          responses: { 200: { description: 'Agent Card JSON' } },
        },
      },
      '/.well-known/agent-hello': {
        get: {
          summary: 'L0 Hello (l0/1.0) greeting with sanitized echo parameter',
          parameters: [
            {
              name: 'echo',
              in: 'query',
              required: false,
              schema: { type: 'string', maxLength: 128 },
            },
          ],
          responses: { 200: { description: 'L0 Hello JSON' } },
        },
        options: {
          summary: 'CORS preflight',
          responses: { 204: { description: 'No Content' } },
        },
      },
      '/offer': {
        get: {
          summary: 'Structured commercial offer ladder',
          responses: { 200: { description: 'Offer ladder JSON' } },
        },
      },
      '/health': {
        get: {
          summary: 'Service status and queue counts',
          responses: { 200: { description: 'Health status JSON' } },
        },
      },
      '/ingest': {
        post: {
          summary: 'Ingest or dry-run classify a single inbound message',
          parameters: [
            {
              name: 'dry_run',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Set true for a $0 non-mutating sandbox draft preview.',
            },
          ],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    sender: { type: 'string' },
                    subject: { type: 'string' },
                    body: { type: 'string' },
                    headers: { type: 'object', additionalProperties: { type: 'string' } },
                    proof: { type: 'object' },
                    dry_run: { type: 'boolean' },
                    is_negative_control: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: 'Dry-run sandbox draft preview (no storage write)' },
            201: { description: 'Promoted board draft created' },
            202: { description: 'Quarantined board draft created' },
            400: { description: 'Invalid request payload' },
            413: { description: 'Payload too large' },
            429: { description: 'Rate limit exceeded' },
          },
        },
      },
      '/a2a': {
        post: {
          summary: 'A2A JSON-RPC 2.0 endpoint supporting message/send',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['jsonrpc', 'method'],
                  properties: {
                    jsonrpc: { type: 'string', const: '2.0' },
                    id: { type: ['string', 'number', 'null'] },
                    method: { type: 'string', enum: ['message/send'] },
                    params: {
                      type: 'object',
                      properties: {
                        dry_run: { type: 'boolean' },
                        is_negative_control: { type: 'boolean' },
                        proof: { type: 'object' },
                        message: {
                          type: 'object',
                          properties: {
                            sender: { type: 'string' },
                            subject: { type: 'string' },
                            text: { type: 'string' },
                            parts: {
                              type: 'array',
                              items: {
                                type: 'object',
                                properties: { text: { type: 'string' } },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: { description: 'JSON-RPC 2.0 result' },
            400: { description: 'JSON-RPC 2.0 error' },
            413: { description: 'Payload too large' },
            429: { description: 'Rate limit exceeded' },
          },
        },
      },
    },
  };
}
