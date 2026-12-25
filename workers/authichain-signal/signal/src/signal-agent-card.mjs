// Spec-valid A2A Agent Card for AuthiChain Signal.
// A2A Protocol Specification 1.0.0:
//   https://a2a-protocol.org/latest/specification/
// Required AgentCard fields in 1.0.0: name, description, supportedInterfaces,
// version, capabilities, defaultInputModes, defaultOutputModes, skills.
// supportedInterfaces[].protocolBinding / protocolVersion / url are required.
// Official x402 A2A extension URI (v0.2, current in the a2a-x402 repo):
//   https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2
// Historic v0.1 URI (cited in Research's brief and older coinbase/x402 docs):
//   https://github.com/google-a2a/a2a-x402/v0.1
import { CATALOG_LIVE_QUOTE_NOTE, SIGNAL_DISCLAIMER, legacyRoutesClosed, resourceLiveQuote, signalUrlQuote, usdcPrice } from './x402.mjs';
import {
  TOKEN_VERDICT_AMOUNT,
  TOKEN_VERDICT_DESCRIPTION,
  TOKEN_VERDICT_PATH,
  TOKEN_VERDICT_PRICE,
  TOKEN_VERDICT_QUERY_SCHEMA,
  TOKEN_VERDICT_SKU,
  TOKEN_VERDICT_TAGS,
} from './token-verdict.mjs';

export const A2A_SPEC_VERSION = '1.0.0';
export const A2A_SPEC_URL = 'https://a2a-protocol.org/latest/specification/';
export const X402_A2A_EXTENSION_URI = 'https://github.com/google-agentic-commerce/a2a-x402/blob/main/spec/v0.2';
export const X402_A2A_EXTENSION_URI_V01 = 'https://github.com/google-a2a/a2a-x402/v0.1';
export const SIGNAL_AGENT_NAME = 'AuthiChain Signal';
export const SIGNAL_AGENT_VERSION = '2.2.8';
export const AGENT_CARD_PATHS = Object.freeze([
  '/.well-known/agent-card.json',
  '/.well-known/agent.json',
]);

export function isAgentCardPath(pathname) {
  return AGENT_CARD_PATHS.includes(String(pathname || ''));
}

function publicBase(publicUrl) {
  return String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
}

function resourceUrl(base, path) {
  return `${base}${path}`;
}

// Dec 11 cleanup (Zac t420u): agent-card skill descriptions no longer print the
// quoted amount (e.g. the fixed "0.01 USDC" idle figure), because /signal quotes
// 0.05 while a WATCH is live and indexers copy this text. Same note as the
// CD-17 /.well-known/x402 descriptions. The structured amount/price/sku in
// capabilities.extensions[].params.resources are unchanged.

// Skills only for routes that are currently offered (would return a live 402).
// /pass is omitted while it is 410 pass_active or closed by a live WATCH.
// A live WATCH skill is not invented while the shop is in the idle TAPE state.
export function offeredSignalQuotes({
  hasSetup = false,
  revenue,
  passActive = false,
  stale = false,
  allTiers = false,
  shopReady,
} = {}) {
  const ready = shopReady !== undefined ? shopReady : hasSetup;
  const legacyClosed = legacyRoutesClosed(ready, allTiers);
  const signal = signalUrlQuote({ hasSetup: ready, revenue });
  const discovery = resourceLiveQuote({ kind: 'discovery', hasSetup: ready, revenue });
  const pass = resourceLiveQuote({ kind: 'pass', hasSetup: ready, revenue });
  return {
    signal: stale ? null : signal,
    discovery: stale || legacyClosed ? null : discovery,
    pass: stale || legacyClosed || passActive ? null : pass,
  };
}

function skillFor(kind, quote, base) {
  const path = kind === 'discovery' ? '/api/x402/discovery' : kind === 'pass' ? '/api/x402/pass' : '/api/x402/signal';
  const url = resourceUrl(base, path);
  const what = kind === 'pass'
    ? '60-minute tape pass, plus one alpha credit if a WATCH goes live within the hour.'
    : kind === 'discovery'
      ? 'Ranked Base launchpad tape snapshot.'
      : quote.sku === 'pass'
        ? 'Until the first pass sells, this URL sells the 60-minute tape pass.'
        : quote.sku === 'alpha'
          ? 'One RPC-OK WATCH print. No order is placed.'
          : 'Idle Base tape snapshot.';
  return {
    id: kind === 'signal' ? 'signal-tape' : kind === 'discovery' ? 'discovery-tape' : 'tape-pass',
    name: kind === 'signal' ? 'Signal tape' : kind === 'discovery' ? 'Discovery tape' : 'Tape pass',
    description: `${what} Pay on Base via x402 at ${url}, sku ${quote.sku}. ${CATALOG_LIVE_QUOTE_NOTE} ${SIGNAL_DISCLAIMER}`,
    tags: ['x402', 'signal', quote.sku].filter((value, index, all) => all.indexOf(value) === index),
    examples: [`GET ${url}`],
    inputModes: ['application/json'],
    outputModes: ['application/json'],
  };
}

export function signalAgentCard({
  publicUrl = 'https://signal.authichain.com',
  hasSetup = false,
  revenue,
  passActive = false,
  stale = false,
  allTiers = false,
  shopReady,
  version = SIGNAL_AGENT_VERSION,
} = {}) {
  const base = publicBase(publicUrl);
  const quotes = offeredSignalQuotes({ hasSetup, revenue, passActive, stale, allTiers, shopReady });
  const skills = [];
  const resources = [];
  for (const kind of ['signal', 'discovery', 'pass']) {
    const quote = quotes[kind];
    if (!quote) continue;
    const path = quote.path || (kind === 'discovery' ? '/api/x402/discovery' : kind === 'pass' ? '/api/x402/pass' : '/api/x402/signal');
    skills.push(skillFor(kind, quote, base));
    resources.push({
      url: resourceUrl(base, path),
      path,
      sku: quote.sku,
      amount: String(quote.amount),
      price: quote.price || usdcPrice(quote.amount),
    });
  }
  // Token verdict (CD-22) is its own URL and SKU; listed unless the tape is
  // stale (the route answers 503 then). Description and query schema are the
  // route's own constants, so the card cannot drift from the live 402.
  if (!stale) {
    const url = resourceUrl(base, TOKEN_VERDICT_PATH);
    skills.push({
      id: 'token-verdict',
      name: 'Token verdict',
      description: `${TOKEN_VERDICT_DESCRIPTION} GET ${url}?token=<Base token contract address>.`,
      tags: ['x402', 'signal', ...TOKEN_VERDICT_TAGS].filter((value, index, all) => all.indexOf(value) === index),
      examples: [`GET ${url}?token=<Base token contract address>`],
      inputModes: ['application/json'],
      outputModes: ['application/json'],
    });
    resources.push({
      url,
      path: TOKEN_VERDICT_PATH,
      sku: TOKEN_VERDICT_SKU,
      amount: String(TOKEN_VERDICT_AMOUNT),
      price: TOKEN_VERDICT_PRICE,
      queryParams: TOKEN_VERDICT_QUERY_SCHEMA,
    });
  }
  return {
    protocolVersion: '1.0',
    authorization: 'authorized',
    securitySchemes: {
      x402: {
        type: 'http',
        scheme: 'bearer',
        description: 'x402 payment authorization; the live HTTP 402 challenge is authoritative.',
      },
    },
    securityRequirements: [{ x402: [] }],
    name: SIGNAL_AGENT_NAME,
    description: `Paid Base launchpad tape and optional 60-minute pass at ${base}. Amounts are taken from the live x402 quote on each skill URL. ${SIGNAL_DISCLAIMER}`,
    version: String(version),
    documentationUrl: `${base}/offer`,
    provider: {
      organization: 'AuthiChain',
      url: 'https://authichain.com',
    },
    supportedInterfaces: [
      {
        url: `${base}/offer`,
        protocolBinding: 'HTTP+JSON',
        protocolVersion: '1.0',
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [
        {
          uri: X402_A2A_EXTENSION_URI,
          description: 'Supports payments using the x402 protocol for on-chain settlement.',
          required: true,
          params: { resources },
        },
      ],
    },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills,
  };
}
