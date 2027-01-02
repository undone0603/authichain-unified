import fs from '../../src/runtime/fs.mjs';
import nodeCrypto from '../../src/runtime/crypto.mjs';
import path from 'node:path';
import { isBazaarBackoffStatus, publishedCdpRow } from './listing-health.mjs';
import { heldClearReady, isSoldMarked, isSoldWatch, symbolKey, tapeHeadCard, tapePreview, tapeUpgrade, tapeWithLiveWatch, WATCH_MIN_LP_USD, WATCH_MAX_LP_USD } from './scanner.mjs';

/** Shown on every signal listing, 402, offer and llms.txt. */
export const SIGNAL_DISCLAIMER =
  'Paper signal, not financial advice; no order is placed. Not affiliated with any company a token name resembles.';

export const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const USDC_AMOUNT = '50000';
export const DISCOVERY_AMOUNT = '10000';
// Flat $0.01 quote on /api/x402/signal (see signalAlphaOpen).
export const SIGNAL_FLAT_QUOTE = true;
export const PASS_AMOUNT = '100000';
export const PASS_TTL_MS = 60 * 60 * 1000;
// CD-22 token verdict (src/token-verdict.mjs): its own SKU and URL, 0.05 USDC.
export const VERDICT_AMOUNT = '50000';

// Human USDC price for an atomic amount (6 decimals), at least 2 decimals:
// 10000 -> '0.01', 50000 -> '0.05', 100000 -> '0.10'. Every description and
// price label derives from the charged amounts above, so text cannot drift.
export function usdcPrice(atomic) {
  const n = Number(atomic);
  if (!Number.isFinite(n) || n < 0) return '0.00';
  const [whole, frac = ''] = (n / 1e6).toFixed(6).split('.');
  const trimmed = frac.replace(/0+$/, '');
  return `${whole}.${trimmed.padEnd(2, '0')}`;
}
export const DISCOVERY_PRICE = usdcPrice(DISCOVERY_AMOUNT);
export const ALPHA_PRICE = usdcPrice(USDC_AMOUNT);
export const PASS_PRICE = usdcPrice(PASS_AMOUNT);
export const VERDICT_PRICE = usdcPrice(VERDICT_AMOUNT);

/** Display name for the /api/x402/signal resource only. One source for the 402, catalog, Bazaar metadata, and listing-keep. */
export const SIGNAL_SERVICE_NAME = 'AuthiChain Signal';
export const DEFAULT_SERVICE_NAME = SIGNAL_SERVICE_NAME;
export const CONTACT_EMAIL = 'authichain@mail.grokbot.com';
export const OPENAPI_GUIDANCE = 'GET /offer first; the 402 response is authoritative.';
export const X402_PAYMENT_PROTOCOLS = [{ x402: {} }];

export const SIGNAL_RESOURCE_TAGS = ['base', 'dex', 'paper'];

export function signalServiceName(kind, resourceUrl) {
  const k = kind || resourceKindFromUrl(resourceUrl);
  const path = String(resourceUrl || '');
  // F25-1: AuthiChain Signal on /signal, /discovery and /pass, in every state.
  if (k === 'signal' || k === 'discovery' || k === 'pass'
    || /\/api\/x402\/(signal|discovery|pass)\/?$/i.test(path)) return SIGNAL_SERVICE_NAME;
  return SIGNAL_SERVICE_NAME;
}

export function stableResourceLead(sku) {
  if (sku === 'pass') return 'AuthiChain Signal 60-minute tape pass plus one alpha credit, used only if a WATCH goes live within the hour.';
  if (sku === 'alpha') return 'AuthiChain Signal paper setup that passed bytecode, liquidity, and flow checks.';
  return 'AuthiChain Signal Base ranked launchpad tape: last rejections, LP, and bytecode.';
}

export function tapeHeadSentence(card) {
  if (!card?.symbol) return '';
  const lp = card.lp != null ? ` LP ${card.lp}` : '';
  return `Head ${card.symbol}${lp} status ${card.status || 'TAPE'}.`;
}

// Catalog record text (resource.description in the 402, /.well-known/x402 and the
// indexers that copy them). It carries no tape symbol: a rotating token name goes
// stale in a third-party index the day after it is written (the CDP row still said
// "Head $SUZY"). The head stays in the response bodies (live, tape) and /offer.
export function resourceDescription(sku, { price, extra } = {}) {
  const parts = [stableResourceLead(sku)];
  if (price) parts.push(`${price} USDC.`);
  if (extra) parts.push(String(extra));
  parts.push(SIGNAL_DISCLAIMER);
  return parts.filter(Boolean).join(' ');
}

// x402scan wants an input and an output schema on every paid operation. These describe the
// paid 200 body the handlers already return; they add no field and change no behaviour.
export const PAID_INPUT_PARAMETERS = [
  { name: 'PAYMENT-SIGNATURE', in: 'header', required: false, description: 'Base64 x402 v2 payment payload. Send it on the retry after the 402.', schema: { type: 'string' } },
  { name: 'X-Payment-Tx', in: 'header', required: false, description: 'Hash of a confirmed Base USDC transfer to payTo, where the 402 offers that fallback.', schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' } },
];

export const PAID_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['protocol', 'mode', 'sku', 'amount'],
  properties: {
    protocol: { type: 'string', const: 'x402-base-v2' },
    mode: { type: 'string', const: 'paper' },
    sku: { type: 'string', enum: ['discovery', 'alpha', 'pass'] },
    tx: { type: ['string', 'null'] },
    txHash: { type: ['string', 'null'] },
    amount: { type: 'string', description: 'Atomic USDC (6 decimals) settled.' },
    verifiedLedgerHead: { type: ['string', 'null'] },
    payer: { type: ['string', 'null'] },
    passUntil: { type: ['number', 'null'] },
    signal: { type: ['object', 'null'] },
    repeat: { type: 'object' },
  },
};

export function signalPaymentInfo() {
  return {
    protocols: X402_PAYMENT_PROTOCOLS,
    price: { mode: 'dynamic', currency: 'USD', min: DISCOVERY_PRICE, max: PASS_PRICE },
    asset: 'USDC',
    network: 'eip155:8453',
  };
}

export function discoveryPaymentInfo() {
  return {
    protocols: X402_PAYMENT_PROTOCOLS,
    price: { mode: 'fixed', currency: 'USD', amount: DISCOVERY_PRICE },
    asset: 'USDC',
    network: 'eip155:8453',
  };
}

export function passPaymentInfo() {
  return {
    protocols: X402_PAYMENT_PROTOCOLS,
    price: { mode: 'fixed', currency: 'USD', amount: PASS_PRICE },
    asset: 'USDC',
    network: 'eip155:8453',
  };
}


export function offerHtmlPage(offer, { canonical, fromPrice } = {}) {
  const title = SIGNAL_SERVICE_NAME;
  const paused = offer?.open === false || offer?.amount == null || fromPrice == null || fromPrice === '';
  const price = paused ? '' : String(fromPrice || (offer?.amount != null ? usdcPrice(offer.amount) : ''));
  const url = String(canonical || offer?.pay || '').trim();
  const description = paused
    ? `${title} is a paper Base USDC x402 service. Sales paused. ${SIGNAL_DISCLAIMER}`
    : `${title} is a paper Base USDC x402 service. Price from $${price}. ${SIGNAL_DISCLAIMER}`;
  const steps = Array.isArray(offer?.buy) && offer.buy.length
    ? offer.buy
    : [
      'GET the payable URL listed below. The 402 response is authoritative.',
      'Pay exactly the amount in that 402 in Base USDC to payTo.',
      'Retry the same URL with PAYMENT-SIGNATURE, or with X-Payment-Tx set to the confirmed transfer hash.',
    ];
  const items = steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('');
  const pay = !paused && offer?.pay ? `<p>Payable URL: <code>${escapeHtml(offer.pay)}</code></p>` : '';
  const sku = !paused && offer?.sku ? `<p>Current SKU: ${escapeHtml(offer.sku)} at ${escapeHtml(usdcPrice(offer.amount))} USDC.</p>` : '';
  const priceLine = paused ? '<p>Sales paused</p>' : `<p>from $${escapeHtml(price)}</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<link rel="canonical" href="${escapeHtml(url)}">
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta name="twitter:card" content="summary">
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${priceLine}
${sku}
${pay}
<h2>How to pay</h2>
<ol>${items}</ol>
<p>${escapeHtml(SIGNAL_DISCLAIMER)}</p>
</body>
</html>
`;
}

export function lowestOpenAmount({ hasSetup = false, revenue, passActive = false, allTiers = false } = {}) {
  const amounts = [Number(signalUrlQuote({ hasSetup, revenue }).amount)];
  if (!legacyRoutesClosed(hasSetup, allTiers)) amounts.push(Number(DISCOVERY_AMOUNT));
  if (!legacyRoutesClosed(hasSetup, allTiers) && !passActive) amounts.push(Number(PASS_AMOUNT));
  return String(Math.min(...amounts.filter((n) => Number.isFinite(n))));
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function wantsOfferHtml(acceptHeader) {
  const raw = String(acceptHeader || '');
  if (!raw || raw === '*/*') return false;
  const parts = raw.split(',').map((part) => {
    const [type, ...params] = part.trim().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const quality = q ? Number(q.slice(2)) : 1;
    return { type: String(type || '').trim().toLowerCase(), quality: Number.isFinite(quality) ? quality : 1 };
  });
  const html = parts.filter((p) => p.type === 'text/html' || p.type === 'application/xhtml+xml');
  const json = parts.filter((p) => p.type === 'application/json');
  const htmlQ = html.length ? Math.max(...html.map((p) => p.quality)) : -1;
  const jsonQ = json.length ? Math.max(...json.map((p) => p.quality)) : -1;
  if (htmlQ < 0) return false;
  if (jsonQ < 0) return true;
  return htmlQ > jsonQ;
}

const ALLOWED_PUBLIC_ADDR = new Set([
  String(BASE_USDC).toLowerCase(),
]);

function allowedPublicAddress(addr, payTo) {
  const key = String(addr || '').toLowerCase();
  if (ALLOWED_PUBLIC_ADDR.has(key)) return true;
  if (payTo && key === String(payTo).toLowerCase()) return true;
  return false;
}

export function isWashPayer(payer, payTo) {
  const a = String(payer || '').toLowerCase();
  if (!a) return false;
  const b = String(payTo || '').toLowerCase();
  if (b && a === b) return true;
  return isHousePayer(a);
}

const PAYER_KEYS = new Set(['lastPayer', 'lastPayerCover', 'payers', 'tokenAddress', 'pairAddress']);

export function omitPublicPayerFields(value, { payTo, asset } = {}, seen = new WeakSet()) {
  const allow = new Set(ALLOWED_PUBLIC_ADDR);
  if (payTo) allow.add(String(payTo).toLowerCase());
  if (asset) allow.add(String(asset).toLowerCase());
  const redactText = (text) => String(text).replace(/0x[0-9a-fA-F]{4,}(?:…)?/gi, (match) => {
    const hex = match.replace(/…$/, '');
    if (/^0x[0-9a-fA-F]{40}$/i.test(hex) && allow.has(hex.toLowerCase())) return hex;
    if (/^0x[0-9a-fA-F]{40}$/i.test(hex)) return '[payer]';
    // Truncated or partial addresses, including buyer-prefix covers, stay out of public bodies.
    // 32-byte values in free text (padded addresses, sig r/s, nonces, /tx/ URLs) are also redacted (F987-3).
    const full = [...allow].find((addr) => addr.startsWith(hex.toLowerCase()));
    return full ? match : '[payer]';
  }).replace(/\[payer\]…/g, '[payer]');
  const walk = (node) => {
    if (node == null) return node;
    if (typeof node === 'string') return redactText(node);
    if (typeof node !== 'object') return node;
    if (seen.has(node)) return node;
    seen.add(node);
    if (Array.isArray(node)) return node.map((item) => walk(item));
    const out = {};
    for (const [key, val] of Object.entries(node)) {
      if (PAYER_KEYS.has(key)) continue;
      if ((key === 'payer' || key === 'from') && typeof val === 'string' && /^0x/i.test(val) && !allow.has(val.toLowerCase())) continue;
      // Keep 32-byte hashes only on tx/txHash keys (bazaar example). Free text is redacted (F987-3).
      if ((key === 'tx' || key === 'txHash') && typeof val === 'string' && TX_RE.test(val)) {
        out[key] = val;
        continue;
      }
      out[key] = walk(val);
    }
    return out;
  };
  return walk(value);
}

export function listingKeepResources({ hasSetup = false, passActive = false, signalAmount, allTiers = false, revenue } = {}) {
  const amount = String(signalAmount || indexSignalAmount({ hasSetup, passSold: revenue ? !passUnsold(revenue) : undefined }) || signalUrlQuote({ hasSetup, revenue }).amount);
  const signal = { path: '/api/x402/signal', amount, serviceName: SIGNAL_SERVICE_NAME };
  if (legacyRoutesClosed(hasSetup, allTiers)) return [signal];
  const rows = [
    { path: '/api/x402/discovery', amount: DISCOVERY_AMOUNT, serviceName: SIGNAL_SERVICE_NAME },
    signal,
  ];
  if (!passActive) rows.push({ path: '/api/x402/pass', amount: PASS_AMOUNT, serviceName: SIGNAL_SERVICE_NAME });
  return rows;
}

// Three-tier shop (Zac, 2026-11-24 01:57 ET: "go live .01, .05, .10 signals").
// Off unless AGENTZ_X402_TIERS=all, so the default single-SKU behaviour and its
// invariants stay exactly as they were.
export function x402AllTiers(env = process.env) {
  return String(env?.AGENTZ_X402_TIERS || '').trim().toLowerCase() === 'all';
}

// While an alpha WATCH is live and the tiers flag is off, /api/x402/discovery
// and /api/x402/pass answer 410 and only /api/x402/signal charges. server.mjs
// routes, the catalog, the terminal page and scripts/x402-rail-pin.mjs all read
// this one condition so they cannot drift apart.
export function legacyRoutesClosed(hasSetup, allTiers = false) {
  return Boolean(hasSetup) && !allTiers;
}

// Public, read-only tier table for /api/state, /offer and the terminal page.
export function x402Tiers({ publicUrl, hasSetup = false, passActive = false, allTiers = false, signalQuote = null, stale = false } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  const at = (p) => (base ? `${base}${p}` : p);
  const tapeOpen = Boolean(allTiers || !hasSetup);
  // With the live quote known, the 0.05 tier is open only when /api/x402/signal
  // actually charges 50000; otherwise that URL is not listed against 0.05.
  const alphaOpen = signalQuote ? signalQuote.sku === 'alpha' : Boolean(hasSetup);
  // F1051-1: under the flat quote, once the pass has sold the alpha tier is closed
  // for good; label it with the existing closed-card reason alpha_live ("Pending ship")
  // instead of pass_first ("Pass first"), and drop its 0.05 price.
  const flatAlphaClosed = SIGNAL_FLAT_QUOTE && Boolean(signalQuote) && signalQuote.sku === 'discovery' && !alphaOpen;
  const alphaClosedReason = alphaOpen ? null : flatAlphaClosed ? 'alpha_live' : hasSetup ? 'pass_first' : 'no_live_watch';
  const rows = [
    { sku: 'discovery', amount: DISCOVERY_AMOUNT, price: DISCOVERY_PRICE, pay: at('/api/x402/discovery'), open: tapeOpen,
      closedReason: tapeOpen ? null : 'alpha_live' },
    { sku: 'alpha', amount: USDC_AMOUNT, price: flatAlphaClosed ? null : ALPHA_PRICE, pay: signalQuote && !alphaOpen ? null : at('/api/x402/signal'), open: alphaOpen,
      closedReason: alphaClosedReason },
    { sku: 'pass', amount: PASS_AMOUNT, price: PASS_PRICE, pay: at('/api/x402/pass'), open: Boolean(tapeOpen && !passActive),
      closedReason: !tapeOpen ? 'alpha_live' : passActive ? 'pass_active' : null, ttlMs: PASS_TTL_MS, alphaCredits: 1 },
  ];
  if (!stale) return rows;
  // Stale tape: nothing is sold. Every tier closes with the same reason.
  // N1: closed rows carry no pay link while stale.
  return rows.map((row) => ({ ...row, open: false, closedReason: STALE_TAPE_REASON, pay: null }));
}

/** /.well-known/x402 while the tape is stale: no payable resources, tiers closed. */
export function closeCatalogForStaleTape(catalog, freshness) {
  if (!freshness?.stale || !catalog) return catalog;
  const { pay, next, signalQuote, ...rest } = catalog;
  return {
    ...rest,
    resources: [],
    open: false,
    closedReason: STALE_TAPE_REASON,
    staleTape: { cause: freshness.cause, latestSignalAt: freshness.latestSignalAt, ageHours: freshness.ageHours, staleTapeHours: freshness.staleTapeHours },
    retryAfterSeconds: STALE_TAPE_RETRY_AFTER_SECONDS,
    ...(Array.isArray(catalog.tiers) ? { tiers: catalog.tiers.map((row) => ({ ...row, open: false, closedReason: STALE_TAPE_REASON, pay: null })) } : {}),
  };
}

/** /offer while the tape is stale: stays HTTP 200 (watchdogs probe it) but offers nothing to pay. */
export function closeOfferForStaleTape(offer, freshness) {
  if (!freshness?.stale || !offer) return offer;
  return {
    ...offer,
    open: false,
    closedReason: STALE_TAPE_REASON,
    pay: null,
    amount: null,
    sku: null,
    settlement: null,
    signalQuote: null,
    description: 'Sales are paused because the tape is stale. Nothing is offered for payment right now.',
    buy: [`Sales are paused because the tape is stale. Paid URLs answer HTTP 503 with Retry-After ${STALE_TAPE_RETRY_AFTER_SECONDS} and charge nothing.`],
    staleTape: { cause: freshness.cause, latestSignalAt: freshness.latestSignalAt, ageHours: freshness.ageHours, staleTapeHours: freshness.staleTapeHours },
    ...(Array.isArray(offer.tiers) ? { tiers: offer.tiers.map((row) => ({ ...row, open: false, closedReason: STALE_TAPE_REASON, pay: null })) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Stale-tape guard (Research brief signal-sales-blockers-2026-11-29, blocker 1).
// When the newest signal is older than STALE_TAPE_HOURS, or the scanner has not
// finished a poll since boot, the shop does not charge. Paid routes answer
// HTTP 503 with Retry-After and a free JSON body (no PAYMENT-REQUIRED, no
// accepts), so no client or indexer can read it as a payable offer.
export const STALE_TAPE_REASON = 'stale_tape';
export const STALE_TAPE_HOURS_DEFAULT = 24;
export const STALE_TAPE_RETRY_AFTER_SECONDS = 900;

// Research gate 2026-11-29 F1(e), exact text.
export const STALE_TAPE_POLICY_LINE = 'Stale tape: when no signal has cleared within the stale-tape window, paid URLs answer HTTP 503 with Retry-After and closedReason stale_tape, and no payment is requested. A transfer already sent is still honoured with X-Payment-Tx and served the stale tape with its age shown.';

/** F1(b) lead sentence. The age form is the gate's exact text; booting / no-signal use the same shape. */
export function staleTapeSentence(f = {}) {
  const limit = f.staleTapeHours ?? STALE_TAPE_HOURS_DEFAULT;
  const why = f.ageHours != null
    ? `newest signal ${f.ageHours}h old, limit ${limit}h`
    : f.cause === 'scanner_booting'
      ? `scanner still booting, limit ${limit}h`
      : `no signal yet, limit ${limit}h`;
  return `Sales are paused: the tape is stale (${why}). Paid URLs answer HTTP 503 with Retry-After ${STALE_TAPE_RETRY_AFTER_SECONDS}. Do not send a transfer now.`;
}

export function staleTapeSummary(f = {}) {
  return { cause: f.cause ?? null, latestSignalAt: f.latestSignalAt ?? null, ageHours: f.ageHours ?? null, staleTapeHours: f.staleTapeHours ?? STALE_TAPE_HOURS_DEFAULT };
}

/** STALE_TAPE_HOURS env: a positive number of hours; 0 turns the guard off; anything else is 24. */
export function staleTapeHours(env = process.env) {
  const raw = env?.STALE_TAPE_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return STALE_TAPE_HOURS_DEFAULT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return STALE_TAPE_HOURS_DEFAULT;
  return n;
}

export function scannerIsBooting({ polledAt, lastAction } = {}) {
  if (!polledAt) return true;
  return /^booting\b/i.test(String(lastAction || ''));
}

/**
 * latestSignalAt: ISO time of the newest signal (WATCH or last RPC-OK clear).
 * Returns { stale, closedReason, cause, latestSignalAt, ageHours, staleTapeHours }.
 */
export function tapeFreshness({ latestSignalAt = null, booting = false, hours = STALE_TAPE_HOURS_DEFAULT, now = Date.now() } = {}) {
  const at = Date.parse(latestSignalAt || '');
  const ageHours = Number.isFinite(at) ? Math.max(0, (now - at) / 3_600_000) : null;
  const base = {
    latestSignalAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
    ageHours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
    staleTapeHours: hours,
  };
  if (!(hours > 0)) return { ...base, stale: false, closedReason: null, cause: null };
  let cause = null;
  if (booting) cause = 'scanner_booting';
  else if (ageHours === null) cause = 'no_signal';
  else if (ageHours > hours) cause = 'signal_older_than_limit';
  return { ...base, stale: Boolean(cause), closedReason: cause ? STALE_TAPE_REASON : null, cause };
}

// F8: while the tape is stale, a bare X-Payment-Tx is honoured only when the
// transfer's block time is before the stale window began. staleSince is
// latestSignalAt + STALE_TAPE_HOURS for signal_older_than_limit, and the
// process boot time for scanner_booting / no_signal. Times are milliseconds.
export const STALE_TRANSFER_REFUSED_REASON = 'transfer sent after sales paused: not booked';
export const STALE_TRANSFER_LOOKUP_FAILED_REASON = 'Base RPC could not read the transfer block time while sales are paused; nothing was booked. Retry with the same X-Payment-Tx.';

// F8-2: a ≤900-block Base transfer is at most ~30 min old, so a block time more than
// an hour old, at or before 0, or more than 5 min ahead of this clock is an RPC
// fault, never a real pre-pause transfer. Treat it as unreadable (fail closed).
export const STALE_TRANSFER_MAX_AGE_MS = 3_600_000;
export const STALE_TRANSFER_FUTURE_SKEW_MS = 300_000;

export function staleWindowStartMs(freshness, { bootedAtMs } = {}) {
  const f = freshness || {};
  if (!f.stale) return null;
  const at = Date.parse(f.latestSignalAt || '');
  const hours = Number(f.staleTapeHours);
  const bySignal = Number.isFinite(at) && Number.isFinite(hours) ? at + hours * 3_600_000 : null;
  const boot = Number(bootedAtMs);
  const byBoot = Number.isFinite(boot) ? boot : null;
  // F8-1: a restart must not open a fresh-looking window. If the persisted
  // signal had already gone stale before this boot, the window began then.
  if (bySignal !== null && (f.cause === 'signal_older_than_limit' || byBoot === null || bySignal < byBoot)) return bySignal;
  return byBoot;
}

/** Block timestamp (hex or number, seconds) -> ms, or null when unreadable or implausible. */
export function blockTimeMs(block, { nowMs = Date.now() } = {}) {
  const raw = block?.timestamp;
  if (raw === undefined || raw === null || raw === '') return null;
  let sec;
  try {
    sec = typeof raw === 'string' ? Number(BigInt(raw)) : Number(raw);
  } catch {
    return null;
  }
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const ms = sec * 1000;
  if (ms < nowMs - STALE_TRANSFER_MAX_AGE_MS || ms > nowMs + STALE_TRANSFER_FUTURE_SKEW_MS) return null;
  return ms;
}

/**
 * F8 decision for a bare-tx payment while stale.
 * Returns { honour: true } when not stale or the transfer predates the window;
 * otherwise { honour: false, reason, lookupFailed, staleSince, blockTime, rawTimestamp }.
 */
export function staleTransferVerdict({ freshness, block, bootedAtMs, lookupFailed = false, nowMs = Date.now() } = {}) {
  if (!freshness?.stale) return { honour: true };
  const staleSince = staleWindowStartMs(freshness, { bootedAtMs });
  const blockTime = lookupFailed ? null : blockTimeMs(block, { nowMs });
  const rawTimestamp = block?.timestamp === undefined || block?.timestamp === null ? null : String(block.timestamp);
  if (blockTime === null || staleSince === null) {
    return { honour: false, lookupFailed: true, reason: STALE_TRANSFER_LOOKUP_FAILED_REASON, staleSince, blockTime, rawTimestamp };
  }
  if (blockTime < staleSince) return { honour: true, staleSince, blockTime };
  return { honour: false, lookupFailed: false, reason: STALE_TRANSFER_REFUSED_REASON, staleSince, blockTime, rawTimestamp };
}

export function staleTapeBody(freshness, { kind = 'signal' } = {}) {
  const f = freshness || {};
  const why = f.cause === 'scanner_booting'
    ? 'The scanner has not finished a poll since the server started.'
    : f.cause === 'no_signal'
      ? 'No signal has cleared yet.'
      : `The newest signal is ${f.ageHours}h old (limit ${f.staleTapeHours}h).`;
  return {
    status: 'CLOSED',
    open: false,
    closedReason: STALE_TAPE_REASON,
    cause: f.cause || null,
    kind,
    charged: false,
    message: `Sales are paused because the tape is stale. ${why} Nothing is charged; retry later.`,
    latestSignalAt: f.latestSignalAt || null,
    ageHours: f.ageHours ?? null,
    staleTapeHours: f.staleTapeHours ?? STALE_TAPE_HOURS_DEFAULT,
    retryAfterSeconds: STALE_TAPE_RETRY_AFTER_SECONDS,
    tape: [],
    mode: 'paper',
    disclaimer: SIGNAL_DISCLAIMER,
  };
}

// ---------------------------------------------------------------------------
// One price per URL (Research brief signal-sales-blockers-2026-11-29, blocker 3).
// What GET /api/x402/signal quotes in its 402 right now. This mirrors
// paymentRequired() in server.mjs exactly and changes no charged amount:
//   - until the first pass sells, the signal URL sells the pass (100000);
//   - after that, 50000 (alpha) while a live WATCH is listed;
//   - otherwise 10000 (discovery).
const SKU_PRICE = { discovery: DISCOVERY_PRICE, alpha: ALPHA_PRICE, pass: PASS_PRICE };

export function signalUrlQuote({ hasSetup = false, revenue } = {}) {
  let sku = 'discovery';
  if (signalChargesPass('signal', revenue)) sku = 'pass';
  else if (signalAlphaOpen(hasSetup, revenue)) sku = 'alpha';
  const amount = sku === 'pass' ? PASS_AMOUNT : sku === 'alpha' ? USDC_AMOUNT : DISCOVERY_AMOUNT;
  return { path: '/api/x402/signal', sku, amount, price: SKU_PRICE[sku] };
}

/** The URL /offer points at and what its 402 charges (see publicOffer). */
export function offerQuote({ hasSetup = false, revenue } = {}) {
  if (hasSetup) return signalUrlQuote({ hasSetup: true, revenue });
  return { path: '/api/x402/discovery', sku: 'discovery', amount: DISCOVERY_AMOUNT, price: SKU_PRICE.discovery };
}

/** Legacy callers that do not pass revenue: same answer as a shop whose first pass has sold. */
export function legacySignalQuote(hasSetup) {
  // Flat $0.01 quote: callers without a live quote are read as discovery (10000).
  const sku = hasSetup && !SIGNAL_FLAT_QUOTE ? 'alpha' : 'discovery';
  return { path: '/api/x402/signal', sku, amount: sku === 'alpha' ? USDC_AMOUNT : DISCOVERY_AMOUNT, price: SKU_PRICE[sku] };
}

export function signalQuoteSentence(quote) {
  const q = quote || legacySignalQuote(false);
  const what = q.sku === 'pass'
    ? '60-minute tape pass; the URL sells the pass until the first pass sells'
    : q.sku === 'alpha'
      ? 'live RPC-OK WATCH alpha print'
      : 'idle tape snapshot';
  return `${q.price} USDC (${q.amount} atomic), sku ${q.sku}: ${what}`;
}

// The 0.01 / 0.10 snapshot must not hand out the 0.05 print's contract or pair
// address while a WATCH is live. Symbol, LP and status are already public on /api/state.
export function redactUpgradeForTier(card) {
  return redactAddresses(card);
}

// Unpaid surfaces (/.well-known/x402 lastClear, /api/state lastTradeCard) must not
// carry the contract or pair address that the paid 0.05 print sells.
export function redactAddresses(card) {
  if (!card || typeof card !== 'object') return card ?? null;
  const { tokenAddress, pairAddress, ...rest } = card;
  return rest;
}
export const PAY_TIMEOUT_SECONDS = 180;
export const NETWORK = 'eip155:8453';
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const TX_RE = /^0x[0-9a-fA-F]{64}$/;
export const DEFAULT_PAY_TO = '0xC0D26735fd9e868eacc60400ef3171Fa4161177f';
export const HOUSE_PAYERS = new Set([
  '0x5db511706fb6317cd23a7655f67450c5ac6e6aa2',
  '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
]);

export function isHousePayer(payer) {
  return HOUSE_PAYERS.has(String(payer || '').toLowerCase());
}

export function listedPaySku(hasSetup) {
  return hasSetup ? 'alpha' : 'discovery';
}

export function paymentFallback(sku = 'discovery') {
  const instruction = sku === 'alpha'
    ? `Send ${USDC_AMOUNT} (live WATCH alpha print) Base USDC to payTo, then retry with X-Payment-Tx set to the confirmed transaction hash.`
    : sku === 'pass'
      ? `Send ${PASS_AMOUNT} (60-minute tape + one live alpha pass) Base USDC to payTo, then retry with X-Payment-Tx set to the confirmed transaction hash.`
      : `Send ${DISCOVERY_AMOUNT} (discovery tape snapshot) Base USDC to payTo, then retry with X-Payment-Tx set to the confirmed transaction hash.`;
  return { header: 'X-Payment-Tx', query: 'tx', instruction };
}

export function settlementRoute(error, sku) {
  const transfer = paymentFallback(sku);
  if (String(error || '') === 'facilitator credits exhausted') {
    return {
      signature: 'unavailable',
      reason: 'facilitator credits exhausted',
      transfer,
    };
  }
  return { transfer };
}

export const PAYMENT_FALLBACK = paymentFallback('discovery');

// F-2 (Research gate 12ec5bf9): until the first pass sells, /api/x402/signal
// sells the pass, but X-Payment-Tx on that URL books only the alpha amount
// (txSettlementSku), so a raw pass transfer there is rejected. Text only: the
// 402 there advertises PAYMENT-SIGNATURE for the pass and no raw-transfer rail.
export function signalPassFallback() {
  return {
    header: 'PAYMENT-SIGNATURE',
    query: null,
    instruction: `PAYMENT-SIGNATURE only for the pass on this URL: sign an authorization for exactly ${PASS_AMOUNT} atomic Base USDC to payTo, then retry with PAYMENT-SIGNATURE. While a WATCH is live, X-Payment-Tx on this URL does not book the pass; do not send a raw transfer.`,
  };
}

export function paymentRequirements({ payTo, amount = USDC_AMOUNT }) {
  return {
    scheme: 'exact',
    network: NETWORK,
    amount: String(amount),
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    payTo,
    maxTimeoutSeconds: PAY_TIMEOUT_SECONDS,
    extra: { name: 'USD Coin', version: '2' },
  };
}

export function offeredRequirements({ payTo, hasSetup, kind = 'signal' }) {
  if (kind === 'pass') return [paymentRequirements({ payTo, amount: PASS_AMOUNT })];
  if (kind === 'discovery') return [paymentRequirements({ payTo, amount: DISCOVERY_AMOUNT })];
  if (hasSetup) return [paymentRequirements({ payTo, amount: USDC_AMOUNT })];
  return [paymentRequirements({ payTo, amount: DISCOVERY_AMOUNT })];
}

export function skuForAmount(amount) {
  const n = BigInt(String(amount || '0'));
  if (n >= BigInt(PASS_AMOUNT)) return 'pass';
  if (n >= BigInt(USDC_AMOUNT)) return 'alpha';
  if (n >= BigInt(DISCOVERY_AMOUNT)) return 'discovery';
  return null;
}

export function resourceLiveQuote({ kind = 'signal', hasSetup = false, revenue } = {}) {
  if (kind === 'pass') return { sku: 'pass', amount: PASS_AMOUNT };
  if (kind === 'discovery') return { sku: 'discovery', amount: DISCOVERY_AMOUNT };
  return signalUrlQuote({ hasSetup, revenue });
}

// F-5: refuse any amount this exact URL is not currently quoting, before
// settle / book / grant. Equality is exact (not a minimum).
export function quotedAmountGuard({ kind = 'signal', hasSetup = false, revenue, amount } = {}) {
  const quote = resourceLiveQuote({ kind, hasSetup, revenue });
  if (String(amount ?? '') === String(quote.amount)) {
    return { ok: true, sku: quote.sku, amount: quote.amount, quote };
  }
  const label = kind === 'signal' ? 'signal' : kind;
  return {
    ok: false,
    sku: null,
    amount: null,
    quote,
    reason: `${label} SKU is ${quote.amount} (${quote.sku})`,
  };
}

export function txSettlementSku({ kind, live, value, revenue }) {
  const guard = quotedAmountGuard({ kind, hasSetup: live, revenue, amount: String(value || '0') });
  if (!guard.ok) return { ok: false, reason: guard.reason };
  // F-2: while a WATCH is live and /signal is selling the pass, a raw
  // transfer on this URL does not book it. Signatures still can.
  if (kind === 'signal' && live && guard.sku === 'pass') {
    return { ok: false, reason: 'X-Payment-Tx on this URL does not book the pass' };
  }
  return { ok: true, sku: guard.sku, amount: guard.amount };
}

export function indexSignalAmount({ hasSetup = false, passSold, passAtomic } = {}) {
  const sold = typeof passSold === 'boolean' ? passSold : Number(passAtomic) > 0;
  if (!sold) return PASS_AMOUNT;
  // Flat $0.01 quote: listing-keep indexes 10000 for /signal in every setup state.
  if (SIGNAL_FLAT_QUOTE) return DISCOVERY_AMOUNT;
  return hasSetup ? USDC_AMOUNT : DISCOVERY_AMOUNT;
}

export function acceptForIndex(accepts, want) {
  const match = (Array.isArray(accepts) ? accepts : []).find((row) => String(row?.amount) === String(want));
  return match || null;
}

export function skuUsdLabel(sku) {
  if (sku === 'verdict') return `${VERDICT_PRICE} USDC`;
  if (sku === 'pass') return `${PASS_PRICE} USDC`;
  if (sku === 'alpha') return `${ALPHA_PRICE} USDC`;
  return `${DISCOVERY_PRICE} USDC`;
}

export function skuAtomic(sku) {
  if (sku === 'verdict') return VERDICT_AMOUNT;
  if (sku === 'pass') return PASS_AMOUNT;
  if (sku === 'alpha') return USDC_AMOUNT;
  return DISCOVERY_AMOUNT;
}

export function matchRequirements({ payTo, hasSetup, payload, kind = 'signal', revenue } = {}) {
  // F-5: the signed authorization.value is the amount that moves. It must be
  // present and equal the live quote, and accepted.amount (when sent) must agree.
  const signed = payload?.payload?.authorization?.value;
  const accepted = payload?.accepted?.amount;
  if (signed === undefined || signed === null || signed === '') return null;
  if (accepted !== undefined && accepted !== null && accepted !== '' && String(accepted) !== String(signed)) return null;
  const guard = quotedAmountGuard({ kind, hasSetup, revenue, amount: String(signed) });
  if (!guard.ok) return null;
  return paymentRequirements({ payTo, amount: guard.amount });
}

// F-5: refusal text names this URL's live quote and whether X-Payment-Tx can book it.
export function quotedRefusalReason({ kind = 'signal', hasSetup = false, revenue, rail = 'signature' } = {}) {
  const q = resourceLiveQuote({ kind, hasSetup, revenue });
  if (rail === 'tx' && kind === 'signal' && hasSetup && q.sku === 'pass') {
    return `this URL is quoting exactly ${q.amount} (${q.sku}) and X-Payment-Tx on this URL does not book it; sign exactly ${q.amount} with PAYMENT-SIGNATURE instead. Nothing was booked.`;
  }
  return rail === 'tx'
    ? `this URL is quoting exactly ${q.amount} (${q.sku}); a transfer of any other amount is not booked. Nothing was booked.`
    : `this URL is quoting exactly ${q.amount} (${q.sku}); PAYMENT-SIGNATURE must sign exactly that amount. Nothing was settled or booked.`;
}

export function payerFromPayload(payload) {
  const from = payload?.payload?.authorization?.from || payload?.payload?.from || '';
  return /^0x[0-9a-fA-F]{40}$/.test(from) ? String(from).toLowerCase() : '';
}

const KNOWN_PAYMENT_PAYERS = {
  '0x1c2946e1e64a5ff244856496fcf39fdf395a510c7a6bfa6d4a80bac76b15fa55': '0x5db511706fb6317cd23a7655f67450c5ac6e6aa2',
  '0x7e179809132eb0c3039f0dfaa64479a76ca54543bdda1a7fd848cb44265367f8': '0xd34ea7278e6bd48defe656bbe263aef11101469c',
};

export function payerFromReceipt(row) {
  const meta = row?.meta && typeof row.meta === 'object' ? row.meta : {};
  for (const cand of [meta.payer, meta.from]) {
    if (/^0x[0-9a-fA-F]{40}$/.test(String(cand || ''))) return String(cand).toLowerCase();
  }
  const tx = String(meta.tx || '').toLowerCase();
  if (KNOWN_PAYMENT_PAYERS[tx]) return KNOWN_PAYMENT_PAYERS[tx];
  const reason = String(row?.reason || '');
  const fromReason = reason.match(/from (0x[0-9a-fA-F]{40})/i);
  if (fromReason) return fromReason[1].toLowerCase();
  return '';
}

export function passIsActive(row, now = Date.now()) {
  return Boolean(row && Number(row.until) > now);
}

export function grantPassRecord(existing, now = Date.now()) {
  const credits = (passIsActive(existing, now) ? Number(existing.alphaCredits) || 0 : 0) + 1;
  return { until: now + PASS_TTL_MS, alphaCredits: credits };
}

export function consumePassAlpha(row, now = Date.now()) {
  if (!passIsActive(row, now) || !(Number(row.alphaCredits) > 0)) return null;
  return { ...row, alphaCredits: Number(row.alphaCredits) - 1 };
}

export function resourceKindFromUrl(resourceUrl) {
  const path = (() => {
    try { return new URL(resourceUrl).pathname.replace(/\/$/, ''); } catch { return String(resourceUrl || ''); }
  })();
  if (path.endsWith('/pass') || path.includes('/x402/pass')) return 'pass';
  if (path.endsWith('/discovery') || path.includes('/discovery')) return 'discovery';
  return 'signal';
}

export const COINBASE_X402_PORTFOLIO = '92df29d8-9fe3-5e35-96c9-9628c816af09';
export const COINBASE_X402_USDC_ACCOUNT = '83c86aee-776c-588f-abd7-f085441e69df';

export function passUnsold(revenue) {
  return !(Number(revenueSummary(revenue).usdcIn?.pass) > 0);
}

export function checkoutHoldOpen(revenue, hasLiveSetup = false) {
  return passUnsold(revenue) || Boolean(hasLiveSetup);
}

export function coinbasePrimaryKind(revenue, hasSetup = false) {
  if (passUnsold(revenue)) return 'pass';
  if (hasSetup) return 'signal';
  return 'discovery';
}

export function liveForPass(liveCard) {
  if (!liveCard) return null;
  return {
    symbol: liveCard.symbol,
    lp: liveCard.lp ?? null,
    bytecode: liveCard.bytecode || null,
    status: liveCard.status || 'WATCH',
  };
}

export function rpcCleared(badge) {
  return /RPC OK/i.test(String(badge || ''));
}

// A held clear older than this is no longer named as the catalog head
// (2026-11-29: "Head $LAPTOP" was advertised for 9 days after its clear).
export function heldClearMaxAgeHours(limits = {}) {
  const explicit = Number(limits.HELD_CLEAR_MAX_AGE_HOURS);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  const stale = Number(limits.STALE_TAPE_HOURS);
  return Number.isFinite(stale) && stale > 0 ? stale / 2 : 12;
}

export function heldClearExpired(held, limits = {}) {
  const at = Date.parse(held?.at || '');
  if (!Number.isFinite(at)) return false;
  const now = limits.now != null && Number.isFinite(Number(limits.now)) ? Number(limits.now) : Date.now();
  return now - at > heldClearMaxAgeHours(limits) * 3_600_000;
}

export function shopPassLive(liveCard, tape, held, limits = {}) {
  if (held?.symbol && heldClearExpired(held, limits)) held = null;
  if (held?.symbol) {
    const sold = isSoldWatch(held, limits.decisions, limits.now) || isSoldMarked(held, limits.soldUntil, limits.now);
    const heldBadge = held.bytecode || held.bytecodeStatus || '';
    if (!sold && heldClearReady(held, limits)) {
      return liveForPass({ symbol: held.symbol, lp: held.lp ?? null, bytecode: heldBadge, status: 'WATCH' });
    }
    const liveBadge = liveCard?.bytecode || liveCard?.bytecodeStatus || '';
    if (!sold && liveCard && symbolKey(liveCard.symbol) === symbolKey(held.symbol) && alphaReadyCard({ ...liveCard, bytecode: liveBadge })) {
      return liveForPass({
        symbol: liveCard.symbol,
        lp: liveCard.lp ?? held.lp ?? null,
        bytecode: liveBadge,
        status: liveCard.status || 'WATCH',
      });
    }
    return { symbol: held.symbol, lp: held.lp ?? null, status: 'TAPE' };
  }
  const badge = liveCard?.bytecode || liveCard?.bytecodeStatus || '';
  if (liveCard && rpcCleared(badge)) return liveForPass(liveCard);
  const head = tapeHeadCard(tape);
  if (!head) return null;
  return { symbol: head.symbol, lp: head.lp ?? null, status: 'TAPE' };
}

export function coinbasePayResource(publicUrl, revenue, { passActive = false, hasSetup = false, allTiers = false } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  if (!base) return null;
  // L1: while /pass is 410 (alpha live, tiers off), Coinbase buyers land on /signal, which charges the same 100000.
  if (legacyRoutesClosed(hasSetup, allTiers)) return `${base}/api/x402/signal`;
  if (passUnsold(revenue)) return `${base}/api/x402/pass`;
  if (passActive || hasSetup) return `${base}/api/x402/signal`;
  return `${base}/api/x402/discovery`;
}

export function payerCover(balanceAtomic, amountAtomic) {
  const balance = BigInt(balanceAtomic ?? 0);
  const amount = BigInt(amountAtomic || 0);
  const covers = amount > 0n && balance >= amount;
  const shortfall = covers || amount === 0n ? 0n : amount - balance;
  return {
    balanceAtomic: balance.toString(),
    amountAtomic: amount.toString(),
    covers,
    shortfallAtomic: shortfall.toString(),
    partial: false,
  };
}

export function shopProbeStatus(code) {
  if (code === 402) return 'alive';
  if (code === 410) return 'closed';
  return 'other';
}

export function assertCheckoutInvariants() {
  const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
  const base = 'https://signal.authichain.com';
  const pay = coinbasePayResource(base, sold, { passActive: false, hasSetup: true });
  if (!String(pay).endsWith('/api/x402/signal')) throw new Error('coinbase_hasSetup_signal');
  const catalog = wellKnownCatalog({
    publicUrl: base,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    revenue: sold,
    passActive: false,
    live: { symbol: '$T', status: 'WATCH', lp: 12000, bytecode: 'RPC OK 1KB' },
  });
  const byPath = (suffix) => (catalog.resources || []).find((row) => String(row.url || '').endsWith(suffix));
  const signalRow = byPath('/api/x402/signal');
  const discoveryRow = byPath('/api/x402/discovery');
  const passRow = byPath('/api/x402/pass');
  // Flat $0.01 quote: with a WATCH live and the pass sold, /signal lists the
  // discovery tape at 10000 and never the 0.05 alpha copy.
  if (String(signalRow?.description || '').includes('$T') || /0\.05|50000/.test(String(signalRow?.description || ''))) throw new Error('catalog_alpha_copy');
  if (String(signalRow?.description || '').split('.')[0].includes('$T')) throw new Error('catalog_alpha_lead');
  if (signalRow?.alphaReady === true) throw new Error('catalog_alpha_ready');
  if (!signalRow || !discoveryRow || !passRow) throw new Error('catalog_lists_three');
  if (signalRow.open !== true || String(signalRow.amount) !== DISCOVERY_AMOUNT) throw new Error('catalog_signal_open_quote');
  if (discoveryRow.open !== false || discoveryRow.closedReason !== 'alpha_live') throw new Error('catalog_discovery_closed');
  if (passRow.open !== false) throw new Error('catalog_pass_closed');
  if (!String(catalog.pay || '').endsWith('/api/x402/signal')) throw new Error('catalog_pay_signal');
  const challenge = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/signal`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    revenue: sold,
    lastPayerCover: { covers: false },
  });
  if (challenge.lastPayerCover) throw new Error('challenge_hides_payer_cover');
  const alphaDoc = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/signal`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    revenue: sold,
    publicUrl: base,
    live: { symbol: '$T', status: 'WATCH', lp: 40000, bytecode: 'RPC OK 1KB' },
  });
  if (alphaDoc.next) throw new Error('signal_hides_closed_pass');
  if (String(alphaDoc.resource?.description || '').includes('0.10 pass')) throw new Error('signal_describes_closed_pass');
  if (!String(alphaDoc.fallback?.instruction || '').includes('10000') || /50000|100000/.test(String(alphaDoc.fallback?.instruction || ''))) throw new Error('signal_fallback_closed_skus');
  if (alphaDoc.accepts?.[0]?.amount !== DISCOVERY_AMOUNT) throw new Error('signal_live_flat_accept');
  if (alphaDoc.till?.usdcInTotal) throw new Error('till_house_alpha');
  if (/ENTER/.test(String(alphaDoc.fallback?.instruction || ''))) throw new Error('signal_fallback_enter');
  const mixedTillRev = {
    usdcIn: { discovery: 10000, alpha: 500000, pass: 100000 },
    lastPayer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
    payments: 12,
    payers: {
      '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7': { count: 10, usdcAtomic: 500000, lastSku: 'alpha', lastAt: 2 },
      '0xd34ea7278e6bd48defe656bbe263aef11101469c': { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: 1 },
    },
  };
  const mixedTillDoc = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/signal`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    revenue: mixedTillRev,
    publicUrl: base,
    live: { symbol: '$T', status: 'WATCH', lp: 40000, bytecode: 'RPC OK 1KB' },
  });
  if (mixedTillDoc.till?.usdcInTotal !== 20000 || mixedTillDoc.till?.payerCount !== 1 || mixedTillDoc.till?.payments !== 2) {
    throw new Error('till_outside');
  }
  if (String(mixedTillDoc.till?.lastPayer || '').startsWith('0x92dd')) throw new Error('till_house_payer');
  if (mixedTillDoc.extensions?.bazaar?.info?.output?.example?.signal?.symbol !== 'EXAMPLE') throw new Error('bazaar_example_symbol');
  if (mixedTillDoc.resource?.serviceName !== SIGNAL_SERVICE_NAME || 'serviceName' in (mixedTillDoc.extensions?.bazaar || {}) || 'discoverable' in (mixedTillDoc.extensions?.bazaar || {})) throw new Error('bazaar_service_name');
  if (checkoutNextAction({ hasSetup: true }) !== 'acquire independent $0.05 WATCH buyers; hold surplus') throw new Error('next_action_watch');
  if (checkoutNextAction({ hasSetup: false }) !== 'acquire independent $0.01 tape buyers; hold surplus') throw new Error('next_action_tape');
  const liveSpec = agentOpenApi({ publicUrl: base, version: '9.9.9-paper', hasSetup: true });
  const dyn = liveSpec.paths?.['/api/x402/signal']?.get?.['x-payment-info']?.price;
  if (!dyn || dyn.mode !== 'dynamic' || dyn.min !== DISCOVERY_PRICE || dyn.max !== PASS_PRICE) throw new Error('openapi_live_price');
  if (JSON.stringify(liveSpec.paths?.['/api/x402/signal']?.get?.['x-payment-info']?.protocols) !== JSON.stringify(X402_PAYMENT_PROTOCOLS)) throw new Error('openapi_protocols');
  if (liveSpec.info?.['x-guidance'] !== OPENAPI_GUIDANCE) throw new Error('openapi_guidance');
  if (liveSpec.info?.contact?.email !== CONTACT_EMAIL) throw new Error('openapi_contact');
  if (!Array.isArray(liveSpec.paths?.['/offer']?.get?.security) || liveSpec.paths['/offer'].get.security.length !== 0) throw new Error('openapi_offer_security');
  if (liveSpec.paths?.['/api/x402/discovery']?.get?.['x-payment-info']) throw new Error('openapi_live_discovery_priced_while_410');
  if (liveSpec.paths?.['/api/x402/pass']?.get?.['x-payment-info']) throw new Error('openapi_live_pass_priced_while_410');
  if (!liveSpec.paths?.['/api/x402/discovery']?.get?.responses?.['402']) throw new Error('openapi_live_discovery_402');
  if (!liveSpec.paths?.['/api/x402/discovery']?.get?.responses?.['410']) throw new Error('openapi_live_discovery_410');
  if (!liveSpec.paths?.['/api/x402/pass']?.get?.responses?.['410']) throw new Error('openapi_pass_410');
  if (!String(liveSpec.paths?.['/api/x402/pass']?.get?.description || '').includes('410 pass_active')) throw new Error('openapi_pass_active');
  const idleSpec = agentOpenApi({ publicUrl: base, hasSetup: false });
  const idlePrice = idleSpec.paths?.['/api/x402/signal']?.get?.['x-payment-info']?.price;
  if (!idlePrice || idlePrice.mode !== 'dynamic') throw new Error('openapi_idle_signal_pay');
  if (idleSpec.paths?.['/api/x402/discovery']?.get?.['x-payment-info']?.price?.amount !== DISCOVERY_PRICE) throw new Error('openapi_idle_discovery_price');
  const liveHealth = paymentHealth({
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    publicUrl: base,
    version: '9.9.9-paper',
  });
  if (liveHealth.next || liveHealth.bazaar?.discovery || liveHealth.bazaar?.pass) throw new Error('health_hides_closed_skus');
  // F-1: liveHealth has no revenue, so the pass is unsold and /signal sells the pass.
  const unsoldCharge = String(liveHealth.charge || '');
  if (!unsoldCharge.includes(`exactly ${PASS_AMOUNT} Base USDC with PAYMENT-SIGNATURE only`) || /same 50000/.test(unsoldCharge) || /\b10000\b/.test(unsoldCharge)) throw new Error('health_charge_unsold_pass');
  const bookedHealth = paymentHealth({
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    publicUrl: base,
    version: '9.9.9-paper',
    revenue: {
      usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 },
      lastPayer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
      payers: {},
    },
  });
  if (bookedHealth.revenue?.usdcIn?.discovery != null || bookedHealth.revenue?.usdcIn?.pass != null) throw new Error('health_closed_revenue');
  if (bookedHealth.revenue?.usdcInTotal !== 50000) throw new Error('health_alpha_total');
  if (bookedHealth.revenue?.lastPayer != null) throw new Error('health_hides_payer');
  if (bookedHealth.passSold !== true) throw new Error('health_pass_sold');
  if (bookedHealth.revenue?.payments !== 1) throw new Error('health_alpha_payments');
  // Flat $0.01 quote: the live booked charge now names 10000; it must not name 50000 or 100000.
  if (!String(bookedHealth.charge || '').includes('10000') || /50000|100000/.test(String(bookedHealth.charge || ''))) throw new Error('health_charge_closed_skus');
  if (!String(bookedHealth.charge || '').includes('X-Payment-Tx') || /50000|100000/.test(String(bookedHealth.charge || ''))) throw new Error('health_charge_transfer');
  if (/ENTER/.test(String(liveHealth.charge || '')) || /ENTER/.test(String(bookedHealth.charge || ''))) throw new Error('health_charge_enter');
  const soldClear = shopPassLive(null, [], {
    symbol: '$T',
    lp: 12000,
    bytecode: 'RPC OK 1KB',
    tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    source: 'launchpad',
  }, { soldUntil: { [symbolKey('$T')]: Date.now() + 60_000 } });
  if (alphaReadyCard(soldClear)) throw new Error('sold_clear_still_live');
  if (indexSignalAmount({ hasSetup: true, passSold: true }) !== '10000') throw new Error('index_signal_alpha');
  if (indexSignalAmount({ hasSetup: true }) !== '100000') throw new Error('index_signal_unsold');
  const soldRev = { usdcIn: { pass: 100000 }, payers: {} };
  const unsoldRev = { usdcIn: { pass: 0 }, payers: {} };
  // Flat $0.01 quote: WATCH live + pass sold books 10000 on /signal; 50000 is refused.
  if (txSettlementSku({ kind: 'signal', live: true, value: '10000', revenue: soldRev }).sku !== 'discovery') throw new Error('tx_live_discovery');
  if (txSettlementSku({ kind: 'signal', live: true, value: '100000', revenue: soldRev }).ok) throw new Error('tx_live_pass');
  if (txSettlementSku({ kind: 'signal', live: true, value: '50000', revenue: soldRev }).ok) throw new Error('tx_live_alpha');
  // F-5: idle + pass sold — /signal quotes discovery; 50000 is not the live quote
  if (txSettlementSku({ kind: 'signal', live: false, value: '50000', revenue: soldRev }).ok) throw new Error('tx_idle_sold_alpha');
  if (txSettlementSku({ kind: 'signal', live: false, value: '100000', revenue: soldRev }).ok) throw new Error('tx_idle_sold_pass');
  if (txSettlementSku({ kind: 'signal', live: false, value: '10000', revenue: soldRev }).sku !== 'discovery') throw new Error('tx_idle_discovery');
  // idle + unsold — /signal quotes the pass; a matching raw transfer may book it
  if (txSettlementSku({ kind: 'signal', live: false, value: '100000', revenue: unsoldRev }).sku !== 'pass') throw new Error('tx_idle_unsold_pass');
  if (txSettlementSku({ kind: 'signal', live: false, value: '50000', revenue: unsoldRev }).ok) throw new Error('tx_idle_unsold_alpha');
  // F-2: WATCH live and /signal selling the pass — X-Payment-Tx does not book it
  if (txSettlementSku({ kind: 'signal', live: true, value: '100000', revenue: unsoldRev }).ok) throw new Error('tx_watch_unsold_pass');
  if (txSettlementSku({ kind: 'signal', live: true, value: '50000', revenue: unsoldRev }).ok) throw new Error('tx_watch_unsold_alpha');
  if (txSettlementSku({ kind: 'pass', live: false, value: '100000' }).sku !== 'pass') throw new Error('tx_pass');
  if (txSettlementSku({ kind: 'discovery', live: false, value: '10000' }).sku !== 'discovery') throw new Error('tx_discovery');
  if (txSettlementSku({ kind: 'discovery', live: false, value: '100000' }).ok) throw new Error('tx_discovery_pass');
  if (acceptForIndex([{ amount: '50000' }, { amount: '10000' }], '100000')) throw new Error('index_accept_fallback');
  const closedPage = liveTerminalHtml('<a id="link-tape" href="/api/x402/discovery"></a><a id="pay-pass" href="/api/x402/pass">PAY 0.10</a>', true);
  if (closedPage.includes('/api/x402/pass') || closedPage.includes('/api/x402/discovery') || closedPage.includes('PAY 0.10')) {
    throw new Error('terminal_closed_ads');
  }
  if (/0x[0-9a-fA-F]{40}/.test(JSON.stringify(redactPublicLog({ reason: 'from 0x92dd23e0ef520d30ed1fd10b93586e6188934ae7' })))) {
    throw new Error('public_log_address');
  }
  if (buyerSettleReason('free_tier_exhausted: add PAYAI_API_KEY https://merchant.payai.network/top-up') !== 'facilitator credits exhausted') {
    throw new Error('buyer_settle_reason');
  }
  if (nextFacilitatorUrl(PAYAI_FACILITATOR_URL, 'free_tier_exhausted') !== XPAY_FACILITATOR_URL) {
    throw new Error('facilitator_fallback');
  }
  if (nextFacilitatorUrl(`${PAYAI_FACILITATOR_URL}/`, 'facilitator credits exhausted') !== XPAY_FACILITATOR_URL) {
    throw new Error('facilitator_fallback_credits');
  }
  if (nextFacilitatorUrl(XPAY_FACILITATOR_URL, 'free_tier_exhausted')) throw new Error('facilitator_fallback_loop');
  if (nextFacilitatorUrl(PAYAI_FACILITATOR_URL, 'invalid nonce')) throw new Error('facilitator_fallback_invalid');
  if (facilitatorNeedsPayaiAuth(XPAY_FACILITATOR_URL)) throw new Error('xpay_no_payai_auth');
  if (!facilitatorNeedsPayaiAuth(PAYAI_FACILITATOR_URL)) throw new Error('payai_auth_required');
  const credited = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/signal`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    error: 'facilitator credits exhausted',
    hasSetup: true,
    revenue: sold,
    publicUrl: base,
    live: { symbol: '$T', status: 'WATCH', lp: 40000, bytecode: 'RPC OK 1KB' },
  });
  const transferNote = String(credited.extensions?.settlement?.transfer?.instruction || '');
  if (credited.extensions?.settlement?.signature !== 'unavailable') throw new Error('settlement_route');
  if (credited.extensions?.settlement?.transfer?.header !== 'X-Payment-Tx') throw new Error('settlement_header');
  if (!transferNote.includes('10000') || /50000|100000/.test(transferNote)) throw new Error('settlement_alpha_only');
  if (credited.accepts?.[0]?.amount !== '10000') throw new Error('settlement_accept');
  if (isTransientFacilitator('free_tier_exhausted')) throw new Error('free_tier_not_retried');
  if (checkoutPassOffer(true, { sku: 'pass' }) || !checkoutPassOffer(false, { sku: 'pass' })) throw new Error('state_pass_offer');
  if (shopProbeStatus(402) !== 'alive') throw new Error('probe_402_alive');
  if (shopProbeStatus(410) !== 'closed') throw new Error('probe_410_closed');
  const cover = payerCover(20091n, 50000n);
  if (cover.covers !== false || cover.shortfallAtomic !== '29909' || cover.partial !== false) throw new Error('payer_shortfall');
  const alphaShop = {
    version: '9.9.9-paper',
    pkg: '9.9.9',
    hasSetup: true,
    passActive: false,
    passStatus: 410,
    discoveryStatus: 410,
    previewStatus: 402,
    catalogCount: 3,
    coinbaseLocation: `${base}/api/x402/signal`,
    signalHasCover: false,
    firstAmount: '10000',
  };
  if (!evaluateLiveShop(alphaShop)) throw new Error('live_shop_alpha');
  if (evaluateLiveShop({ ...alphaShop, healthClosedAds: true })) throw new Error('live_shop_health_ads');
  if (evaluateLiveShop({ ...alphaShop, healthClosedRevenue: true })) throw new Error('live_shop_closed_revenue');
  if (evaluateLiveShop({ ...alphaShop, statePayerLong: true })) throw new Error('live_shop_payer_long');
  if (evaluateLiveShop({ ...alphaShop, stateLogAddress: true })) throw new Error('live_shop_log_address');
  if (evaluateLiveShop({ ...alphaShop, htmlClosedAds: true })) throw new Error('live_shop_html_ads');
  if (evaluateLiveShop({ ...alphaShop, signalFallbackClosed: true })) throw new Error('live_shop_fallback');
  if (evaluateLiveShop({ ...alphaShop, discoveryStatus: 402 })) throw new Error('live_shop_discovery_open');
  if (evaluateLiveShop({ ...alphaShop, previewStatus: 200 })) throw new Error('live_shop_preview_open');
  if (evaluateLiveShop({ ...alphaShop, firstAmount: '50000' })) throw new Error('live_shop_wrong_amount');
  const search = evaluateBazaarSearch([
    { resource: `${base}/api/x402/signal`, accepts: [{ amount: '50000' }] },
    { resource: `${base}/api/x402/discovery`, accepts: [{ amount: '10000' }] },
    { resource: `${base}/api/x402/pass`, accepts: [{ amount: '100000' }] },
  ], { hasSetup: true });
  if (search.ok || search.extra.length !== 2) throw new Error('bazaar_search_closed_skus');
  if (evaluateBazaarSearch([{ resource: `${base}/api/x402/signal`, accepts: [{ amount: '50000' }] }], { hasSetup: true }).ok !== true) {
    throw new Error('bazaar_search_signal_only');
  }
  if (!originHealthyDespiteSearch(true, search)) throw new Error('search_drift_origin');
  if (originHealthyDespiteSearch(false, { ok: true, extra: [] })) throw new Error('search_drift_keeps_origin_fail');
  const soldPassDoc = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/pass`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    passShop: true,
    publicUrl: base,
    revenue: sold,
    live: { symbol: '$T', lp: 12000, status: 'TAPE' },
    lastClear: {
      symbol: '$T',
      lp: 12000,
      bytecode: 'RPC OK 1KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
    },
    limits: { soldUntil: { [symbolKey('$T')]: Date.now() + 60_000 } },
  });
  if (soldPassDoc.alphaReady || alphaReadyCard(soldPassDoc.live)) throw new Error('sold_pass_ready');
  if (soldPassDoc.live?.status !== 'TAPE') throw new Error('sold_pass_tape');
  if (String(soldPassDoc.resource?.description || '').includes('Alpha ready')) throw new Error('sold_pass_copy');
  if (String(soldPassDoc.resource?.description || '').includes('0.05')) throw new Error('sold_pass_print');
  if (soldPassDoc.action?.action !== 'wait_rpc_ok') throw new Error('sold_pass_pay');
  const idleSignal = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/signal`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: false,
    revenue: sold,
    publicUrl: base,
    live: { symbol: '$T', lp: 12000, status: 'TAPE' },
    tape: [{ symbol: '$VELVET', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }],
  });
  const idleDesc = String(idleSignal.resource?.description || '');
  if (/passed bytecode/i.test(idleDesc)) throw new Error('idle_signal_passed');
  if (!idleDesc.startsWith(stableResourceLead('discovery'))) throw new Error('idle_signal_tape');
  if (idleDesc.split('.')[0].includes('$T') || idleDesc.split('.')[0].includes('12000')) throw new Error('idle_signal_lead_live');
  if (idleDesc.includes('$T') || idleDesc.includes('Head ')) throw new Error('idle_signal_head');
  if (idleSignal.alphaReady !== false) throw new Error('idle_signal_alpha_ready');
  if (idleSignal.tape?.[0]?.symbol !== '$T') throw new Error('idle_signal_tape_head');
  const openRoute = idleSignal.extensions?.settlement;
  if (openRoute?.transfer?.header !== 'X-Payment-Tx') throw new Error('open_settlement');
  if (!String(openRoute.transfer.instruction || '').includes('10000')) throw new Error('open_settlement_sku');
  if (openRoute.signature === 'unavailable') throw new Error('open_signature_closed');
  if (idleSignal.accepts?.[0]?.amount !== DISCOVERY_AMOUNT) throw new Error('open_accept');
  const idleHealth = paymentHealth({
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: false,
    lastRejection: '$TIBBIR · launchpad 0 m5 sells',
    publicUrl: base,
    version: '9.9.9-paper',
    revenue: sold,
    live: { symbol: '$T', lp: 12000, status: 'TAPE' },
  });
  if (idleHealth.amounts?.alpha != null) throw new Error('idle_amounts_alpha');
  if (idleHealth.amounts?.discovery !== DISCOVERY_AMOUNT || idleHealth.amounts?.pass !== PASS_AMOUNT) throw new Error('idle_amounts_open');
  const idleCharge = String(idleHealth.charge || '');
  if (!idleCharge.includes('X-Payment-Tx') || !idleCharge.includes('10000') || !idleCharge.includes('100000') || idleCharge.includes('50000')) {
    throw new Error('idle_charge');
  }
  if (idleHealth.lastRejection !== '$TIBBIR · launchpad 0 m5 sells') throw new Error('idle_health_rejection');
  if (idleHealth.live?.x402?.amount !== DISCOVERY_AMOUNT || idleHealth.live?.x402?.sku !== 'discovery') {
    throw new Error('idle_health_live_sku');
  }
  if (idleHealth.offer?.sku !== 'discovery' || idleHealth.offer?.amount !== DISCOVERY_AMOUNT) throw new Error('idle_offer');
  const idleSoldCatalog = wellKnownCatalog({
    publicUrl: base,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: false,
    revenue: sold,
    passActive: false,
    live: { symbol: '$T', lp: 12000, status: 'TAPE' },
    lastClear: {
      symbol: '$T',
      lp: 12000,
      bytecode: 'RPC OK 1KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
    },
    tape: [{ symbol: '$VELVET', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }],
    limits: { soldUntil: { [symbolKey('$T')]: Date.now() + 60_000 } },
  });
  const idlePassRow = (idleSoldCatalog.resources || []).find((row) => String(row.url || '').includes('/pass'));
  if (String(idlePassRow?.description || '').includes('WATCH/ENTER')) throw new Error('idle_catalog_watch');
  if (/\$[A-Z0-9]/.test(String(idlePassRow?.description || ''))) throw new Error('idle_catalog_tape');
  if (idlePassRow?.alphaReady !== false) throw new Error('idle_catalog_ready');
  if (idlePassRow?.tape?.[0]?.symbol !== '$T') throw new Error('idle_catalog_tape_head');
  if (!String(idleSoldCatalog.pay || '').endsWith('/api/x402/discovery')) throw new Error('idle_catalog_pay_discovery');
  if (idleSoldCatalog.live?.x402?.amount !== DISCOVERY_AMOUNT || idleSoldCatalog.live?.x402?.sku !== 'discovery') {
    throw new Error('idle_catalog_live_sku');
  }
  const idleDiscRow = (idleSoldCatalog.resources || []).find((row) => String(row.url || '').includes('/discovery'));
  if (/\$T\b|Head /.test(String(idleDiscRow?.description || ''))) throw new Error('catalog_discovery_head');
  if (!String(idleHealth.bazaar?.resource || '').endsWith('/api/x402/signal')) throw new Error('bazaar_idle_resource');
  if (!String(idleHealth.bazaar?.catalogReason || '').includes('/api/x402/signal')) throw new Error('bazaar_idle_reason');
  const idlePubTill = publicRevenueSummary(mixedTillRev, { hasSetup: false });
  if (idlePubTill.usdcInTotal !== 20000 || idlePubTill.payerCount !== 1 || idlePubTill.payments !== 2) {
    throw new Error('idle_public_till_outside');
  }
  if (String(idlePubTill.lastPayer || '').startsWith('0x92dd')) throw new Error('idle_public_house');
  const idleDiscovery = paymentRequiredDocument({
    resourceUrl: `${base}/api/x402/discovery`,
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'discovery',
    hasSetup: false,
    revenue: sold,
    publicUrl: base,
    live: { symbol: '$T', lp: 12000, status: 'TAPE' },
    tape: [{ symbol: '$VELVET', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }],
  });
  if (idleDiscovery.live?.symbol !== '$T') throw new Error('idle_discovery_live');
  if (idleDiscovery.tape?.[0]?.symbol !== '$T') throw new Error('idle_discovery_tape_head');
  if (idleDiscovery.accepts?.[0]?.amount !== DISCOVERY_AMOUNT) throw new Error('discovery_amount');
  if (/\$T\b|Head /.test(String(idleDiscovery.resource?.description || ''))) throw new Error('idle_discovery_head');
  const idleCb = attachCoinbaseMeta(idleDiscovery, { sku: 'discovery', payResource: `${base}/api/x402/discovery` });
  if (idleCb.sku !== 'discovery' || idleCb.pay?.amount !== DISCOVERY_AMOUNT) throw new Error('discovery_coinbase_meta');
  if (coinbaseAction({ alphaReady: false }).action !== 'wait_rpc_ok') throw new Error('discovery_wait_rpc');
  const mixedOutside = outsideRevenue({
    payers: {
      '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7': { count: 10, usdcAtomic: 500000, lastSku: 'alpha', lastAt: 2 },
      '0xd34ea7278e6bd48defe656bbe263aef11101469c': { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: 1 },
    },
  });
  if (mixedOutside.payments !== 2 || mixedOutside.usdcInTotal !== 20000 || mixedOutside.payerCount !== 1) throw new Error('outside_till');
  const staleHeld = shopPassLive(null, [], {
    symbol: '$T',
    lp: 12000,
    bytecode: 'RPC OK 1KB',
    tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    source: 'launchpad',
    at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
  });
  if (alphaReadyCard(staleHeld) || staleHeld?.status !== 'TAPE') throw new Error('stale_clear_ready');
}

export function chooseCoinbaseAccept(accepts, resourceUrl) {
  const rows = Array.isArray(accepts) ? accepts : [];
  const url = String(resourceUrl || '');
  const byAmount = (amount) => rows.find((row) => String(row.amount) === amount);
  if (url.includes('/api/x402/pass')) return byAmount('100000') || rows[0] || null;
  if (url.includes('/api/x402/signal')) return byAmount('50000') || byAmount('10000') || rows[0] || null;
  if (url.includes('/api/x402/discovery')) return byAmount('10000') || rows[0] || null;
  return byAmount('50000') || byAmount('100000') || byAmount('10000') || rows[0] || null;
}

export function paymentSuccessBody({ sku, tx, amount, payer, passUntil, signal, verifiedLedgerHead, pay } = {}) {
  const hash = tx || '';
  return {
    protocol: 'x402-base-v2',
    mode: 'paper',
    sku,
    tx: hash,
    txHash: hash,
    amount: String(amount || skuAtomic(sku)),
    verifiedLedgerHead: verifiedLedgerHead || null,
    payer: payer || null,
    passUntil: passUntil || null,
    signal: signal || null,
    repeat: {
      pay: pay || null,
      sku: sku || null,
      interval: 'each call',
      note: 'Pay this URL again for a new settlement. Each call is one payment. There is no subscription.',
    },
  };
}

export function buyerSettleReason(reason) {
  const text = String(reason || '');
  if (/free_tier_exhausted|PAYAI_API_KEY|merchant\.payai\.network/i.test(text)) return 'facilitator credits exhausted';
  return text.slice(0, 180);
}

export const PAYAI_FACILITATOR_URL = 'https://facilitator.payai.network';
export const XPAY_FACILITATOR_URL = 'https://facilitator.xpay.sh';

export function facilitatorNeedsPayaiAuth(url) {
  return /facilitator\.payai\.network/i.test(String(url || ''));
}

export function nextFacilitatorUrl(currentUrl, reason, { fallbackUrl } = {}) {
  const text = String(reason || '');
  if (!/free_tier_exhausted|facilitator credits exhausted|PAYAI_API_KEY/i.test(text)) return null;
  const current = String(currentUrl || '').replace(/\/$/, '');
  const fallback = String(fallbackUrl || XPAY_FACILITATOR_URL).replace(/\/$/, '');
  if (!fallback || current === fallback) return null;
  return fallback;
}

// Coinbase CDP x402 facilitator (2026-11-22). Tried first when CDP credentials
// exist so paid calls are indexed in the Coinbase x402 Bazaar; any failure
// falls back to the configured facilitator (PayAI, then XPay). An EIP-3009
// authorization carries a one-time nonce, so a retry can never double-charge.
export const CDP_FACILITATOR_URL = 'https://api.cdp.coinbase.com/platform/v2/x402';

export function facilitatorNeedsCdpAuth(url) {
  return /api\.cdp\.coinbase\.com\/platform\/v2\/x402/i.test(String(url || ''));
}

/** After a failed CDP settle, the configured facilitator is next; otherwise null. */
export function nextAfterCdp(currentUrl, configuredUrl) {
  if (!facilitatorNeedsCdpAuth(currentUrl)) return null;
  const next = String(configuredUrl || '').replace(/\/$/, '');
  return next && !facilitatorNeedsCdpAuth(next) ? next : null;
}

function readCdpEnvFile(file) {
  const found = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return found; }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== 'CDP_API_KEY_ID' && key !== 'CDP_API_KEY_SECRET') continue;
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    found[key] = value;
  }
  return found;
}

export function cdpCredentials({ keyId, secret, file } = {}) {
  const fromFile = (keyId === undefined || secret === undefined)
    ? readCdpEnvFile(file || process.env.PAYAI_ENV_FILE || DEFAULT_PAYER_ENV) : {};
  const id = String(keyId ?? (process.env.CDP_API_KEY_ID || fromFile.CDP_API_KEY_ID || '')).trim();
  const key = String(secret ?? (process.env.CDP_API_KEY_SECRET || fromFile.CDP_API_KEY_SECRET || '')).trim();
  return id && key ? { keyId: id, secret: key.replace(/\\n/g, '\n') } : null;
}

function cdpPrivateKey(secret) {
  if (secret.includes('BEGIN')) return { alg: 'ES256', key: nodeCrypto.createPrivateKey(secret) };
  const raw = Buffer.from(secret, 'base64');
  if (raw.length !== 32 && raw.length !== 64) throw new Error('cdp_secret_format');
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw.subarray(0, 32)]);
  return { alg: 'EdDSA', key: nodeCrypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) };
}

/** Bearer JWT for one CDP request; method and full URL are bound into the token. */
export function cdpAuthorizationHeader({ method, url, keyId, secret, file, nowSec } = {}) {
  const creds = cdpCredentials({ keyId, secret, file });
  if (!creds) return null;
  const { alg, key } = cdpPrivateKey(creds.secret);
  const target = new URL(url);
  const now = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  const b64u = (b) => Buffer.from(b).toString('base64url');
  const header = { alg, kid: creds.keyId, typ: 'JWT', nonce: nodeCrypto.randomBytes(16).toString('hex') };
  const payload = { sub: creds.keyId, iss: 'cdp', nbf: now, exp: now + 120, uris: [`${String(method || 'POST').toUpperCase()} ${target.host}${target.pathname}`] };
  const message = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const signature = alg === 'ES256'
    ? nodeCrypto.sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' })
    : nodeCrypto.sign(null, Buffer.from(message), key);
  return `Bearer ${message}.${b64u(signature)}`;
}

export function isTransientFacilitator(reason) {
  return /abort|timeout|unreachable|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|503|502|429/i.test(String(reason || ''));
}

export function checkoutPassOffer(hasSetup, card) {
  if (hasSetup) return null;
  return card || null;
}

// F1051-1: once the first pass has sold, the flat $0.01 quote closes the 0.05 alpha
// tier for good. Drop that card's pay link and path (same as closed discovery/pass
// cards) and its static $0.05 price, whether or not a WATCH is live.
function closeFlatAlphaCard(html) {
  return html
    .replace(/[ \t]*<div class="t-foot"><a [^>]*data-pay href="\/api\/x402\/signal"[^>]*>[\s\S]*?<\/div>\r?\n?/g, '')
    .replace(/(<article class="tier[^"]*" data-sku="alpha"[\s\S]*?<div class="t-price">)\$0\.05(<small>)/, '$1$2');
}

export function liveTerminalHtml(html, hasSetup, { allTiers = false, passSold = false } = {}) {
  const source = String(html || '');
  const flatAlphaClosed = SIGNAL_FLAT_QUOTE && Boolean(passSold);
  if (!hasSetup) return flatAlphaClosed ? closeFlatAlphaCard(source) : source;
  // 410 routes get no link: drop the pay link and path of the discovery and pass
  // tier cards (the card and its status badge stay; renderTiers null-guards the button).
  const withoutDeadLinks = legacyRoutesClosed(hasSetup, allTiers)
    ? source.replace(/[ \t]*<div class="t-foot"><a [^>]*data-pay href="\/api\/x402\/(?:discovery|pass)"[^>]*>[\s\S]*?<\/div>\r?\n?/g, '')
    : source;
  const out = withoutDeadLinks
    .replace(/<a id="link-tape"[\s\S]*?<\/a>\s*/g, '')
    .replace(/<a id="link-pass"[\s\S]*?<\/a>\s*/g, '')
    .replace(/<a id="pay-pass"[\s\S]*?<\/a>\s*/g, '')
    .replace(/<a id="pay-tape"[\s\S]*?<\/a>\s*/g, '')
    .replace(/[ \t]*const passHref = \(s\.pass && s\.pass\.pay\) \|\| '\/api\/x402\/pass';\r?\n/g, '')
    .replace(/[ \t]*if \(!s\.hasSetup\) \{\r?\n[ \t]*buttons = '<a href="' \+ esc\(passHref\) \+ '" target="_blank" class="action-btn" style="text-decoration:none;">PAY 0\.10 pass \+ alpha<\/a>';\r?\n[ \t]*\}\r?\n/g, '')
    .replace(/showAlpha \? '0\.05 USDC' : '0\.10 USDC'/g, "'0.05 USDC'");
  return flatAlphaClosed ? closeFlatAlphaCard(out) : out;
}

function base64UrlEncode(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

function normalizePayaiSecret(secret) {
  const trimmed = String(secret || '').trim();
  return trimmed.startsWith('payai_sk_') ? trimmed.slice('payai_sk_'.length) : trimmed;
}

let payaiJwtCache = null;

export async function generatePayAIJwt(apiKeyId, apiKeySecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: apiKeyId });
  const payload = JSON.stringify({
    sub: apiKeyId,
    iss: 'payai-merchant',
    iat: nowSeconds,
    exp: nowSeconds + 120,
    jti: crypto.randomUUID(),
  });
  const message = `${base64UrlEncode(Buffer.from(header))}.${base64UrlEncode(Buffer.from(payload))}`;
  const keyBytes = Buffer.from(normalizePayaiSecret(apiKeySecret), 'base64');
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    keyBytes,
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(message));
  return `${message}.${base64UrlEncode(new Uint8Array(signature))}`;
}

const DEFAULT_PAYER_ENV = path.join(
  process.env.USERPROFILE || process.env.HOME || '',
  '.grok',
  'long-running-background-tasks',
  'x402-payer',
  '.env',
);

let defaultPayaiEnv = null;

function parsePayaiEnvFile(file) {
  const found = {};
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return found;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== 'PAYAI_API_KEY_ID' && key !== 'PAYAI_API_KEY_SECRET') continue;
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    found[key] = value;
  }
  return found;
}

function readPayaiEnv(file) {
  if (file) return parsePayaiEnvFile(file);
  if (!defaultPayaiEnv) defaultPayaiEnv = parsePayaiEnvFile(process.env.PAYAI_ENV_FILE || DEFAULT_PAYER_ENV);
  return defaultPayaiEnv;
}

function payaiCredentialValue(explicit, envName, file) {
  if (explicit !== undefined) return String(explicit).trim();
  const fromEnv = String(process.env[envName] || '').trim();
  if (fromEnv) return fromEnv;
  return String(readPayaiEnv(file)[envName] || '').trim();
}

export function payaiCredentials({ keyId, secret, file } = {}) {
  const id = payaiCredentialValue(keyId, 'PAYAI_API_KEY_ID', file);
  const key = payaiCredentialValue(secret, 'PAYAI_API_KEY_SECRET', file);
  if (!id || !key) return null;
  return { keyId: id, secret: key };
}

export async function payaiAuthorizationHeader({ keyId, secret, nowMs, file } = {}) {
  const creds = payaiCredentials({ keyId, secret, file });
  if (!creds) return null;
  const now = Math.floor((nowMs ?? Date.now()) / 1000);
  if (payaiJwtCache && payaiJwtCache.id === creds.keyId && payaiJwtCache.exp - now > 30) return payaiJwtCache.header;
  const jwt = await generatePayAIJwt(creds.keyId, creds.secret, now);
  payaiJwtCache = { id: creds.keyId, exp: now + 120, header: `Bearer ${jwt}` };
  return payaiJwtCache.header;
}

export function shopPassActive(passes, now = Date.now()) {
  return Object.values(passes || {}).some((row) => passIsActive(row, now));
}

// Flat $0.01 quote (Zac go, Dec 18 2026, Research chat t1221u; Research brief
// signal-receipt-sales-reality-2026-12-13 move #2): GET /api/x402/signal always
// quotes 10000 (0.01 USDC) once the first pass has sold, whether or not a live
// WATCH is listed. The old 10000/50000 flip on hasSetup is removed so the live
// 402 and the CDP Bazaar listing always match. hasSetup still drives routing
// (legacyRoutesClosed) and display elsewhere; it no longer sets this price.
export function signalAlphaOpen(hasSetup, revenue) {
  if (SIGNAL_FLAT_QUOTE) return false;
  return Boolean(hasSetup) && !passUnsold(revenue);
}

export function signalSetupOpen(latestIsLive, listedCard) {
  return Boolean(latestIsLive) || alphaReadyCard(listedCard);
}

export function signalChargesPass(kind, revenue) {
  return kind === 'signal' && passUnsold(revenue);
}

export function lpInWatchBand(live, limits = {}) {
  const lp = Number(live?.lp ?? live?.liquidityUsd);
  if (!Number.isFinite(lp)) return false;
  const min = Number(limits.WATCH_MIN_LP_USD) || WATCH_MIN_LP_USD;
  const max = Number(limits.WATCH_MAX_LP_USD) || WATCH_MAX_LP_USD;
  return lp >= min && lp <= max;
}

export function alphaReadyCard(live, limits = {}) {
  return Boolean(live && live.status !== 'TAPE' && rpcCleared(live.bytecode || live.bytecodeStatus) && lpInWatchBand(live, limits));
}

// The "signal is one print" sentence is only true once /api/x402/signal sells
// the alpha print; until the first pass sells that URL charges the pass
// (signalChargesPass), so the sentence is left out rather than misquoted.
export function passOfferDescription(live, { revenue, catalog = false } = {}) {
  const lead = stableResourceLead('pass');
  // catalog: the indexed record (402 resource.description, /.well-known/x402). No tape symbol,
  // for the same reason as resourceDescription; /offer and the body keep the named print.
  if (catalog) {
    const ready = alphaReadyCard(live) ? 'A live WATCH is listed. ' : '';
    return `${lead} ${ready}${PASS_PRICE} USDC holds the tape for 60 minutes. ${SIGNAL_DISCLAIMER}`.replace(/  +/g, ' ');
  }
  if (alphaReadyCard(live)) {
    // Flat $0.01 quote: the one-print sentence names the /signal quote (0.01), not 0.05.
    const print = passUnsold(revenue) ? '' : `The ${SIGNAL_FLAT_QUOTE ? DISCOVERY_PRICE : ALPHA_PRICE} signal is one print of the same name. `;
    return `${lead} Alpha ready: ${live.symbol}. ${PASS_PRICE} USDC holds ${live.symbol} for 60 minutes. ${print}${SIGNAL_DISCLAIMER}`.replace(/  +/g, ' ');
  }
  const head = tapeHeadSentence(live ? { ...live, status: live.status || 'TAPE' } : null);
  return [lead, head, SIGNAL_DISCLAIMER].filter(Boolean).join(' ');
}

export function coinbaseAction({ alphaReady, payTo, resource, amount = PASS_AMOUNT } = {}) {
  const atomic = String(amount || PASS_AMOUNT);
  if (!alphaReady) return { action: 'wait_rpc_ok' };
  return {
    action: 'coinbase_x402_pay',
    amount: atomic,
    payTo: payTo || null,
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    resource: resource || null,
  };
}

export function attachCoinbaseMeta(doc, { sku, payResource } = {}) {
  if (!doc) return null;
  const accept = Array.isArray(doc.accepts) ? doc.accepts[0] : null;
  const resource = payResource || doc.resource?.url || null;
  const resolved = sku || skuForAmount(accept?.amount);
  return {
    ...doc,
    sku: resolved,
    portfolioId: COINBASE_X402_PORTFOLIO,
    usdcAccountId: COINBASE_X402_USDC_ACCOUNT,
    pay: x402PayObject(accept, { resource, sku: resolved }),
  };
}

export function passCheckoutCard({ publicUrl } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  const card = {
    sku: 'pass',
    amount: PASS_AMOUNT,
    ttlMs: PASS_TTL_MS,
    alphaCredits: 1,
    includes: ['tape', 'alpha'],
    note: '60-minute tape + one live alpha',
  };
  if (base) card.pay = `${base}/api/x402/pass`;
  return card;
}

export function x402PayObject(accept, { resource, sku } = {}) {
  if (!accept) return null;
  const amount = String(accept.amount || '');
  return {
    scheme: accept.scheme || 'exact',
    network: accept.network || NETWORK,
    amount,
    max_amount: amount,
    asset: accept.asset || '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    pay_to: accept.payTo || accept.pay_to || null,
    max_timeout_seconds: Math.min(Number(accept.maxTimeoutSeconds || accept.max_timeout_seconds) || 60, 300),
    extra: accept.extra || { name: 'USD Coin', version: '2' },
    x402_version: 2,
    resource: resource || null,
    sku: sku || skuForAmount(amount),
  };
}

export function withX402Pay(card, { payTo, resource, sku } = {}) {
  if (!card) return null;
  const amount = String(card.amount || (sku === 'pass' ? PASS_AMOUNT : sku === 'discovery' ? DISCOVERY_AMOUNT : USDC_AMOUNT));
  const resUrl = resource || card.pay || null;
  return {
    ...card,
    x402: x402PayObject({
      scheme: 'exact',
      network: NETWORK,
      amount,
      asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      payTo,
      maxTimeoutSeconds: PAY_TIMEOUT_SECONDS,
      extra: { name: 'USD Coin', version: '2' },
    }, { resource: resUrl, sku: sku || card.sku }),
  };
}

export function coinbaseChallengeDoc({ status = 402, sku, accept, live, next, resource, payResource, challenge, at, tape, lastClear, limits = {} } = {}) {
  const liveCard = sku === 'pass' ? shopPassLive(live, tape, lastClear, limits) : (live || null);
  const upgrade = sku === 'pass' ? tapeUpgrade(tape) : null;
  const preview = tapePreview(tape);
  const resourceObj = resource && typeof resource === 'object' ? resource : (resource ? { url: resource } : null);
  const payUrl = payResource || resourceObj?.url || (typeof resource === 'string' ? resource : null);
  const doc = {
    at: at || new Date().toISOString(),
    x402Version: 2,
    error: 'PAYMENT-SIGNATURE header is required',
    status,
    sku: sku || null,
    portfolioId: COINBASE_X402_PORTFOLIO,
    usdcAccountId: COINBASE_X402_USDC_ACCOUNT,
    resource: resourceObj,
    live: liveCard,
    pay: x402PayObject(accept, { resource: payUrl, sku }),
    accepts: accept ? [accept] : [],
    challenge: challenge || (accept ? { accepts: [accept] } : null),
  };
  if (preview.length) doc.tape = preview;
  if (upgrade) doc.upgrade = upgrade;
  const ready = alphaReadyCard(liveCard);
  doc.alphaReady = ready;
  doc.action = coinbaseAction({ alphaReady: ready, payTo: accept?.payTo, resource: payUrl, amount: accept?.amount });
  if (sku === 'pass' && lastClear) doc.lastClear = lastClear;
  if (sku !== 'pass' && next) doc.next = next;
  return doc;
}

export function resourceDescriptor(resourceUrl, kind = resourceKindFromUrl(resourceUrl)) {
  const sku = kind === 'pass' ? 'pass' : kind === 'discovery' ? 'discovery' : 'signal';
  const tags = kind === 'pass' ? ['base', 'dex', 'paper', 'pass'] : SIGNAL_RESOURCE_TAGS;
  return {
    url: resourceUrl,
    description: resourceDescription(sku === 'signal' ? 'discovery' : sku, { price: sku === 'discovery' ? DISCOVERY_PRICE : sku === 'pass' ? PASS_PRICE : null }),
    mimeType: 'application/json',
    serviceName: signalServiceName(kind, resourceUrl),
    tags,
  };
}

export const LISTING_PROBE_TTL_MS = 90 * 60 * 1000;

export function listingProbeStale(listing, now = Date.now(), ttl = LISTING_PROBE_TTL_MS) {
  if (!listing?.listed) return true;
  const probe = listing.lastProbe;
  const alive = probe?.status === 'alive' && Number(probe?.httpStatus) === 402;
  if (!alive) return true;
  if (listing?.liveAmount != null && (probe?.amount == null || String(probe.amount) !== String(listing.liveAmount))) return true;
  const at = Date.parse(probe?.at || '');
  if (!Number.isFinite(at)) return true;
  return now - at > ttl;
}

export function needsBazaarIndex(listing, { liveAmount, listedAmount } = {}) {
  if (!listing?.listed || !listing?.alive) return true;
  if (liveAmount != null && listedAmount != null && String(liveAmount) !== String(listedAmount)) return true;
  return false;
}

// /api/x402/signal at the idle 10000 price duplicates /discovery, so a healthy
// signal listing is not re-indexed. A signal listing that is not listed, or whose
// facilitator probe is not alive-402, is NOT skipped: the index run is what makes
// PayAI re-probe the URL. Before 2026-12-11 this skipped unconditionally, so a
// facilitator probe taken during the tunnel outage (down/530 at 04:56:48Z) was
// never refreshed and `alive` stayed false for hours. `listing` is optional so
// callers that pass no listing keep the old answer.
export function skipIdleSignalIndex({ path, amount, advertised, listing = null } = {}) {
  if (String(path || '') !== '/api/x402/signal') return false;
  if (String(amount || '') !== '10000') return false;
  if (listing && (!listing.listed || !listing.alive)) return false;
  const listed = advertised == null || advertised === '' ? null : String(advertised);
  if (listed == null) return true;
  return listed === '10000';
}

export function agentToolsVerifyFromClaim(claim = {}) {
  const fromDoc = claim?.document?.agentToolsVerify;
  if (fromDoc != null && String(fromDoc).trim()) return String(fromDoc).trim();
  const token = claim?.claim_token || claim?.token;
  return token ? String(token).trim() : '';
}

export function sarnaiDiscoveryBoardToken(claim = {}) {
  const token = String(claim?.token || claim?.file_content || '').trim();
  return /^adb-[0-9a-f]{40}$/i.test(token) ? token : '';
}

export function attachAgentToolsVerify(doc, { kind, verify } = {}) {
  const next = doc && typeof doc === 'object' ? { ...doc } : {};
  if (String(kind || '') !== 'discovery') return next;
  const token = String(verify || '').trim();
  if (!token) return next;
  next.agentToolsVerify = token;
  return next;
}

export function agentBazaarWant({ publicBase, hasSetup, signalAmount } = {}) {
  const base = String(publicBase || '').replace(/\/$/, '');
  if (!base) return null;
  return { resource: `${base}/api/x402/signal`, amount: String(signalAmount || indexSignalAmount({ hasSetup })), serviceName: SIGNAL_SERVICE_NAME };
}

export function agentBazaarNeedsSubmit(rows, want) {
  const resource = String(want?.resource || '');
  const amount = String(want?.amount || '');
  if (!resource || !amount) return false;
  const list = Array.isArray(rows) ? rows : [];
  return !list.some((row) => (
    String(row?.resource || '') === resource
    && String(row?.accepts?.[0]?.amount || row?.amount || '') === amount
    && row?.verified !== false
  ));
}

export const AGENT_BAZAAR_COOLDOWN_MS = 3 * 60 * 1000;

export function agentBazaarSubmitAllowed(stamp, want, now = Date.now()) {
  const at = Number(stamp?.at) || 0;
  if (!at) return true;
  const elapsed = Number(now) - at;
  if (!Number.isFinite(elapsed) || elapsed < 0) return true;
  const requested = Number(stamp?.cooldownMs);
  // 429, 5xx and network errors carry their own (longer) backoff; every other
  // status is held to the 3 minute cooldown.
  const backoff = isBazaarBackoffStatus(stamp?.status);
  const wait = Number.isFinite(requested) && requested > 0
    ? (backoff ? requested : Math.min(requested, AGENT_BAZAAR_COOLDOWN_MS))
    : AGENT_BAZAAR_COOLDOWN_MS;
  return elapsed >= wait;
}

export function x402LensWant({ publicBase, hasSetup, signalAmount } = {}) {
  return agentBazaarWant({ publicBase, hasSetup, signalAmount });
}

export function x402LensResourceWants({ publicBase, hasSetup, signalAmount, passActive = false, allTiers = false } = {}) {
  const base = String(publicBase || '').replace(/\/$/, '');
  if (!base) return [];
  return listingKeepResources({ hasSetup, passActive, signalAmount, allTiers }).map((row) => ({
    resource: `${base}${row.path}`,
    amount: row.amount,
    serviceName: row.serviceName,
  }));
}

export function x402LensProbeId(service, want) {
  const resource = String(want?.resource || '');
  if (!resource) return null;
  const rows = Array.isArray(service?.resources) ? service.resources : [];
  const row = rows.find((item) => String(item?.url || '') === resource);
  return row?.id || null;
}

export function x402LensNeedsProbe(service, want) {
  const resource = String(want?.resource || '');
  const amount = String(want?.amount || '');
  if (!resource || !amount) return false;
  if (!service || service.status !== 'active') return true;
  if (Array.isArray(service.warnings) && service.warnings.length) return true;
  const rows = Array.isArray(service.resources) ? service.resources : [];
  return !rows.some((row) => {
    const urlOk = String(row?.url || '') === resource;
    const probeOk = row?.lastProbe?.ok === true;
    const codeOk = Number(row?.lastProbe?.statusCode) === 402;
    const amountOk = String(row?.paymentOptions?.[0]?.amountAtomic || '') === amount;
    return urlOk && probeOk && codeOk && amountOk;
  });
}

export function canonicalPayUrl({ signalUrl, passUrl, passListing, signalListing, now = Date.now() } = {}) {
  if (passUrl && !listingProbeStale(passListing, now)) return passUrl;
  if (signalUrl && !listingProbeStale(signalListing, now)) return signalUrl;
  return passUrl || signalUrl || null;
}

export function paidResponseExample({ sku = 'discovery', symbol = '' } = {}) {
  const head = 'EXAMPLE';
  // Fields match paymentSuccessBody plus the signal object the paid handler already returns.
  // Addresses are zeroed; no real payer or tx is used.
  const zeroTx = `0x${'00'.repeat(32)}`;
  const zeroAddr = '0x0000000000000000000000000000000000000000';
  return {
    protocol: 'x402-base-v2',
    mode: 'paper',
    sku,
    tx: zeroTx,
    txHash: zeroTx,
    amount: skuAtomic(sku),
    verifiedLedgerHead: null,
    payer: zeroAddr,
    passUntil: sku === 'pass' ? 0 : null,
    signal: { symbol: head, chain: 'base', mode: 'paper', status: sku === 'alpha' ? 'WATCH' : 'TAPE' },
    repeat: {
      pay: sku === 'discovery' ? '/api/x402/discovery' : '/api/x402/signal',
      sku,
      interval: 'each call',
      note: 'Pay this URL again for a new settlement. Each call is one payment. There is no subscription.',
    },
  };
}

export function bazaarExtension({ sku = 'discovery', symbol = '' } = {}) {
  const example = paidResponseExample({ sku, symbol });
  const info = {
    input: { type: 'http', method: 'GET' },
    output: {
      type: 'json',
      example,
    },
  };
  return {
    bazaar: {
      info,
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        required: ['input'],
        properties: {
          input: {
            type: 'object',
            required: ['type', 'method'],
            additionalProperties: false,
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', const: 'GET' },
            },
          },
          output: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'json' },
              example: {
                type: 'object',
                required: ['protocol', 'mode', 'sku', 'amount'],
                properties: {
                  protocol: { type: 'string', const: 'x402-base-v2' },
                  mode: { type: 'string', const: 'paper' },
                  sku: { type: 'string', enum: ['discovery', 'alpha', 'pass'] },
                  tx: { type: ['string', 'null'] },
                  txHash: { type: ['string', 'null'] },
                  amount: { type: 'string' },
                  verifiedLedgerHead: { type: ['string', 'null'] },
                  payer: { type: ['string', 'null'] },
                  passUntil: { type: ['number', 'null'] },
                  signal: { type: ['object', 'null'] },
                  repeat: { type: 'object' },
                },
              },
            },
          },
        },
      },
    },
    fallback: paymentFallback(sku),
  };
}

export function attachCatalogDeclaration(payload, resourceUrl) {
  const next = payload && typeof payload === 'object' ? { ...payload } : {};
  const declared = resourceDescriptor(resourceUrl);
  const existing = next.resource;
  if (existing && typeof existing === 'object' && existing.url) {
    next.resource = { ...declared, ...existing, url: String(existing.url) };
  } else if (typeof existing === 'string' && /^https?:\/\//i.test(existing)) {
    next.resource = { ...declared, url: existing };
  } else {
    next.resource = declared;
  }
  const bazaar = bazaarExtension().bazaar;
  const ext = next.extensions && typeof next.extensions === 'object' ? next.extensions : {};
  next.extensions = { bazaar: ext.bazaar?.info ? ext.bazaar : bazaar };
  return next;
}

export function parseExtensionResponses(header) {
  if (!header) return null;
  const raw = String(header).trim();
  for (const text of [raw, Buffer.from(raw, 'base64').toString('utf8')]) {
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object') return json;
    } catch {
      continue;
    }
  }
  return null;
}

export function bazaarHostPolicy(resourceUrl) {
  try {
    const host = new URL(resourceUrl).hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1') {
      return { ok: false, reason: 'resource_host_loopback' };
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      return { ok: false, reason: 'resource_host_ip_literal' };
    }
    if (/(trycloudflare\.com|ngrok-free\.app|ngrok\.io|serveo\.net|loca\.lt)$/.test(host)) {
      return { ok: false, reason: 'resource_host_ephemeral' };
    }
    return { ok: true, reason: null };
  } catch {
    return { ok: false, reason: 'resource_url_invalid' };
  }
}

export function tillFromRevenue(revenue, { hasSetup = false, payTo = DEFAULT_PAY_TO } = {}) {
  const fromPayers = outsideRevenue(revenue, { payTo });
  if (fromPayers.payerCount || fromPayers.payments || fromPayers.usdcInTotal) return fromPayers;
  const nested = revenue?.outside;
  if (nested && typeof nested === 'object') {
    return {
      payerCount: Number(nested.payerCount || 0),
      payments: Number(nested.payments || 0),
      usdcInTotal: Number(nested.usdcInTotal || 0),
      lastPayer: nested.lastPayer || null,
      lastSku: nested.lastSku || null,
    };
  }
  return fromPayers;
}

// CD-17 (Research, Dec 6): /.well-known/x402 descriptions no longer carry the
// fixed 0.01 USDC figure (idle /signal row and the /discovery row), because
// /signal quotes 0.05 while a WATCH is live and indexers copy this text. Every
// Signal row says the live 402 quotes the amount. The alpha row keeps its
// 0.05 figure (assertCheckoutInvariants catalog_alpha_copy). amount/accepts on
// each row are unchanged.
export const CATALOG_LIVE_QUOTE_NOTE = 'The live 402 quotes the amount.';

export function wellKnownCatalog({ publicUrl, payTo, hasSetup, live: liveCard, revenue, tape, lastClear, passActive = false, limits = {}, allTiers = false }) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  const holdPass = passUnsold(revenue);
  const routesClosed = legacyRoutesClosed(hasSetup, allTiers);
  const discoveryOpen = !routesClosed;
  const passOpen = !routesClosed && !passActive;
  const quote = signalUrlQuote({ hasSetup, revenue });
  const passAtSignal = holdPass && routesClosed;
  const signalUrl = `${base}/api/x402/signal`;
  const discoveryUrl = `${base}/api/x402/discovery`;
  const passUrl = `${base}/api/x402/pass`;
  const passLive = shopPassLive(liveCard, tape, (holdPass || passOpen) ? lastClear : null, limits);
  const preview = tapePreview(tapeWithLiveWatch(tape, passLive || liveCard));
  const upgrade = tapeUpgrade(tape);
  const discoveryHead = liveCard || passLive;

  const decoratePass = (row, { open }) => {
    const kind = resourceKindFromUrl(row.url);
    const next = {
      ...row,
      sku: 'pass',
      open,
      alphaCredits: 1,
      includes: ['tape', 'alpha'],
      description: passOfferDescription(passLive || discoveryHead, { revenue, catalog: true }),
      tags: kind === 'pass' ? ['base', 'dex', 'paper', 'pass'] : SIGNAL_RESOURCE_TAGS,
      serviceName: signalServiceName(kind, row.url),
    };
    if (open) {
      next.amount = PASS_AMOUNT;
      next.accepts = offeredRequirements({ payTo, hasSetup: false, kind: 'pass' });
    } else {
      next.accepts = [];
      next.closedReason = routesClosed ? 'alpha_live' : 'pass_active';
    }
    if ((holdPass || open) && passLive) next.live = passLive;
    if (preview.length) next.tape = preview;
    if (upgrade && (holdPass || open)) next.upgrade = upgrade;
    if (holdPass || open) next.alphaReady = alphaReadyCard(passLive);
    if (holdPass && lastClear) next.lastClear = redactAddresses(lastClear);
    return next;
  };

  const signalRow = quote.sku === 'pass'
    ? decoratePass({ ...resourceDescriptor(signalUrl, 'signal') }, { open: true })
    : {
      ...resourceDescriptor(signalUrl, 'signal'),
      description: quote.sku === 'alpha'
        ? resourceDescription('alpha', { price: ALPHA_PRICE, extra: CATALOG_LIVE_QUOTE_NOTE })
        : resourceDescription(quote.sku, { extra: CATALOG_LIVE_QUOTE_NOTE }),
      tags: SIGNAL_RESOURCE_TAGS,
      serviceName: SIGNAL_SERVICE_NAME,
      sku: quote.sku,
      amount: quote.amount,
      open: true,
      accepts: offeredRequirements({ payTo, hasSetup: quote.sku === 'alpha', kind: quote.sku === 'discovery' ? 'discovery' : 'signal' }),
      ...(quote.sku === 'alpha' ? { alphaReady: alphaReadyCard(liveCard) } : {}),
    };
  if (quote.sku === 'alpha' && liveCard?.symbol) {
    signalRow.description = resourceDescription('alpha', { price: ALPHA_PRICE, extra: CATALOG_LIVE_QUOTE_NOTE });
  }

  const discoveryRow = {
    ...resourceDescriptor(discoveryUrl, 'discovery'),
    description: resourceDescription('discovery', { extra: CATALOG_LIVE_QUOTE_NOTE }),
    tags: SIGNAL_RESOURCE_TAGS,
    serviceName: SIGNAL_SERVICE_NAME,
    sku: 'discovery',
    open: discoveryOpen,
    accepts: discoveryOpen ? offeredRequirements({ payTo, hasSetup: false, kind: 'discovery' }) : [],
    ...(discoveryOpen ? { amount: DISCOVERY_AMOUNT } : { closedReason: 'alpha_live' }),
  };

  const passRow = decoratePass({ ...resourceDescriptor(passUrl, 'pass') }, { open: passOpen });

  const resources = [discoveryRow, signalRow, passRow].map((row) => ({ ...row, inputSchema: { type: 'http', method: 'GET', headers: PAID_INPUT_PARAMETERS }, outputSchema: PAID_OUTPUT_SCHEMA }));
  const catalog = {
    x402Version: 2,
    protocol: 'x402-base-v2',
    network: NETWORK,
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    payTo,
    resources,
  };
  catalog.signalQuote = { url: `${base}${quote.path}`, sku: quote.sku, amount: quote.amount, price: quote.price };
  if (allTiers) catalog.tiers = x402Tiers({ publicUrl: base, hasSetup, passActive, allTiers, signalQuote: quote });
  if (holdPass && passLive) {
    catalog.live = passLive;
  } else if (liveCard) {
    const liveResource = liveCard.pay || `${base}/api/x402/${hasSetup ? 'signal' : 'discovery'}`;
    // Flat $0.01 quote: a live card that pays /api/x402/signal shows that URL's
    // current quote, so it cannot advertise 50000 while the 402 charges 10000.
    const paysSignal = SIGNAL_FLAT_QUOTE && !passUnsold(revenue) && String(liveResource).replace(/\/$/, '').endsWith('/api/x402/signal');
    catalog.live = withX402Pay(paysSignal ? { ...liveCard, sku: quote.sku, amount: quote.amount } : liveCard, {
      payTo,
      resource: liveResource,
      sku: paysSignal ? quote.sku : listedPaySku(hasSetup),
    });
  }
  if (base && holdPass && routesClosed) {
    catalog.next = withX402Pay({ ...passCheckoutCard({ publicUrl: base }), pay: signalUrl }, { payTo, resource: signalUrl, sku: 'pass' });
  } else if (base && passOpen) {
    catalog.next = withX402Pay({ ...passCheckoutCard({ publicUrl: base }), pay: passUrl }, { payTo, resource: passUrl, sku: 'pass' });
  }
  if (base && !holdPass && hasSetup) catalog.pay = signalUrl;
  else if (base && holdPass) catalog.pay = passAtSignal ? signalUrl : passUrl;
  else if (base) catalog.pay = discoveryUrl;
  return omitPublicPayerFields(catalog, { payTo, asset: BASE_USDC });
}

export function paymentRequiredDocument({ resourceUrl, payTo, error, lastRejection, hasSetup, retryAfter, kind, revenue, live: liveCard, publicUrl, tape, lastClear, passShop = false, limits = {}, allTiers = false, shopReady, passActive = false } = {}) {
  const resourceKind = kind || resourceKindFromUrl(resourceUrl);
  const routesClosed = legacyRoutesClosed(shopReady ?? hasSetup, allTiers);
  const asPass = signalChargesPass(resourceKind, revenue);
  const live = resourceKind === 'signal' && !asPass && signalAlphaOpen(hasSetup, revenue);
  const offeredSku = (asPass || resourceKind === 'pass') ? 'pass' : (live ? 'alpha' : 'discovery');
  const base = String(publicUrl || '').replace(/\/$/, '');
  const named = resourceKind === 'signal' || resourceKind === 'discovery';
  const doc = {
    x402Version: 2,
    error: error || 'PAYMENT-SIGNATURE header is required',
    resource: resourceDescriptor(resourceUrl, resourceKind),
    accepts: offeredRequirements({ payTo, hasSetup: live, kind: asPass ? 'pass' : resourceKind }),
    fallback: paymentFallback(offeredSku),
    extensions: bazaarExtension({ sku: offeredSku, symbol: liveCard?.symbol }),
    hasSetup: live,
    partial: false,
    till: { ...tillFromRevenue(revenue, { hasSetup: live }), sku: offeredSku },
  };
  if (named) {
    doc.resource.serviceName = SIGNAL_SERVICE_NAME;
    doc.resource.tags = SIGNAL_RESOURCE_TAGS;
  }
  if (resourceKind === 'pass' || asPass) {
    const passLive = shopPassLive(liveCard, tape, (passUnsold(revenue) || passShop) ? lastClear : null, limits);
    if (passLive) doc.live = passLive;
    const preview = tapePreview(tapeWithLiveWatch(tape, passLive || liveCard));
    if (preview.length) doc.tape = preview;
    const upgrade = tapeUpgrade(tape);
    if (upgrade) doc.upgrade = upgrade;
    doc.alphaReady = alphaReadyCard(passLive);
    doc.resource = {
      ...doc.resource,
      description: passOfferDescription(passLive, { revenue, catalog: true }),
      tags: resourceKind === 'pass' ? ['base', 'dex', 'paper', 'pass'] : SIGNAL_RESOURCE_TAGS,
      serviceName: signalServiceName(resourceKind, resourceUrl),
    };
    if (lastClear) doc.lastClear = redactAddresses(lastClear);
    // L2: when /pass is 410, the /signal 402 body's pass.pay and pass.x402.resource
    // point at /signal (same 100000 amount). Amount and payTo are unchanged.
    const passClosed = routesClosed || passActive;
    const passUrl = base ? `${base}/api/x402/${passClosed && asPass ? 'signal' : (passClosed ? 'signal' : 'pass')}` : null;
    const passCard = passCheckoutCard({ publicUrl: base });
    if (passUrl) passCard.pay = passUrl;
    doc.pass = withX402Pay(passCard, {
      payTo,
      resource: passUrl,
      sku: 'pass',
    });
    if (preview.length) doc.pass.tape = preview;
    if (passShop) {
      doc.action = coinbaseAction({
        alphaReady: doc.alphaReady,
        passShop: true,
        payTo,
        resource: resourceUrl,
        amount: doc.accepts?.[0]?.amount,
      });
    }
  } else if (liveCard && live) {
    doc.live = withX402Pay(liveCard, {
      payTo,
      resource: liveCard.pay || (base ? `${base}/api/x402/signal` : null),
      sku: 'alpha',
    });
    doc.alphaReady = alphaReadyCard(liveCard);
  }
  const passClosed = routesClosed || passActive;
  if (!asPass && resourceKind !== 'pass' && base && !live) {
    // Never point next.pay at a 410 /pass. When /pass is open, it stays the upgrade card.
    if (!passClosed) {
      doc.next = withX402Pay(passCheckoutCard({ publicUrl: base }), {
        payTo,
        resource: `${base}/api/x402/pass`,
        sku: 'pass',
      });
    } else if (passUnsold(revenue) || signalUrlQuote({ hasSetup: shopReady ?? hasSetup, revenue }).sku === 'pass') {
      doc.next = withX402Pay(passCheckoutCard({ publicUrl: base }), {
        payTo,
        resource: `${base}/api/x402/signal`,
        sku: 'pass',
      });
    }
  }
  if (resourceKind === 'discovery' && alphaReadyCard(liveCard) && base) {
    // Display only (tiers-on discovery 402): the /signal next card uses the same
    // quote the /signal 402 charges. accepts[] on this URL is unchanged.
    const signalQuote = signalUrlQuote({ hasSetup: true, revenue });
    doc.pass = doc.next;
    doc.next = withX402Pay({
      sku: signalQuote.sku,
      amount: signalQuote.amount,
      symbol: liveCard.symbol,
      status: liveCard.status || 'WATCH',
      pay: `${base}/api/x402/signal`,
    }, { payTo, resource: `${base}/api/x402/signal`, sku: signalQuote.sku });
  }
  if (resourceKind === 'signal' && !live && liveCard?.status === 'TAPE' && liveCard.symbol) {
    doc.live = { symbol: liveCard.symbol, lp: liveCard.lp ?? null, status: 'TAPE' };
  }
  if (resourceKind === 'signal' && live && liveCard?.symbol) {
    doc.resource = {
      ...doc.resource,
      description: resourceDescription('alpha', { price: ALPHA_PRICE }),
      tags: SIGNAL_RESOURCE_TAGS,
      serviceName: SIGNAL_SERVICE_NAME,
    };
  }
  if (resourceKind === 'signal' && !live && !asPass) {
    doc.resource = {
      ...doc.resource,
      description: resourceDescription('discovery', { price: DISCOVERY_PRICE }),
      tags: SIGNAL_RESOURCE_TAGS,
      serviceName: SIGNAL_SERVICE_NAME,
    };
    doc.alphaReady = false;
    const preview = tapePreview(tapeWithLiveWatch(tape, liveCard));
    if (preview.length) doc.tape = preview;
  }
  if (resourceKind === 'discovery') {
    if (liveCard?.symbol && !doc.live) {
      doc.live = { symbol: liveCard.symbol, lp: liveCard.lp ?? null, status: liveCard.status || 'TAPE' };
    }
    const preview = tapePreview(tapeWithLiveWatch(tape, liveCard));
    if (preview.length) doc.tape = preview;
    doc.resource = {
      ...doc.resource,
      description: resourceDescription('discovery', { price: DISCOVERY_PRICE }),
      tags: SIGNAL_RESOURCE_TAGS,
      serviceName: SIGNAL_SERVICE_NAME,
    };
  }
  if (lastRejection && !doc.live) doc.lastRejection = lastRejection;
  if (retryAfter) doc.retryAfter = retryAfter;
  const route = settlementRoute(doc.error, offeredSku);
  if (asPass) {
    // F-2: text only. What this URL accepts, settles and books is unchanged.
    const passFallback = signalPassFallback();
    doc.fallback = passFallback;
    if (doc.extensions) doc.extensions = { ...doc.extensions, fallback: passFallback };
    if (route) route.transfer = passFallback;
  }
  if (route) doc.extensions = { ...doc.extensions, settlement: route };
  return omitPublicPayerFields(doc, { payTo, asset: BASE_USDC });
}

export function emptyRevenue() {
  return {
    payers: {},
    usdcIn: { discovery: 0, alpha: 0, pass: 0 },
    lastPayer: null,
    lastSku: null,
    lastAt: null,
    payments: 0,
  };
}

export function recordRevenue(revenue, { payer, sku, at = Date.now() }) {
  const next = revenue && typeof revenue === 'object' ? revenue : emptyRevenue();
  const key = String(payer || '').toLowerCase();
  const atomic = Number(skuAtomic(sku));
  const usdcIn = { discovery: 0, alpha: 0, pass: 0, ...(next.usdcIn || {}) };
  if (usdcIn[sku] == null) usdcIn[sku] = 0;
  usdcIn[sku] += atomic;
  const payers = { ...(next.payers || {}) };
  const prevUnattributed = next.unattributed && typeof next.unattributed === 'object' ? next.unattributed : { count: 0, usdcAtomic: 0 };
  let unattributed = prevUnattributed;
  if (key) {
    const prior = payers[key] || { count: 0, usdcAtomic: 0 };
    payers[key] = { count: prior.count + 1, usdcAtomic: prior.usdcAtomic + atomic, lastSku: sku, lastAt: at };
  } else {
    // A verified payment whose payer could not be read (e.g. a facilitator
    // settle without a payer field) still counts toward payments and USDC in.
    unattributed = {
      count: Number(prevUnattributed.count || 0) + 1,
      usdcAtomic: Number(prevUnattributed.usdcAtomic || 0) + atomic,
      lastSku: sku,
      lastAt: at,
    };
  }
  return {
    payers,
    unattributed,
    usdcIn,
    lastPayer: key || next.lastPayer || null,
    lastSku: sku || next.lastSku || null,
    lastAt: at,
    payments: Number(next.payments || 0) + 1,
  };
}

export function revenueSummary(revenue) {
  const row = revenue && typeof revenue === 'object' ? revenue : emptyRevenue();
  const usdcIn = { discovery: 0, alpha: 0, pass: 0, ...(row.usdcIn || {}) };
  const usdcInTotal = Number(usdcIn.discovery || 0) + Number(usdcIn.alpha || 0) + Number(usdcIn.pass || 0) + Number(usdcIn.verdict || 0);
  return {
    payerCount: Object.keys(row.payers || {}).length,
    payments: Number(row.payments || 0),
    usdcIn,
    usdcInTotal,
    lastPayer: row.lastPayer || null,
    lastSku: row.lastSku || null,
    lastAt: row.lastAt || null,
  };
}

/**
 * Ledger counter for /api/state: verified PAYMENT receipts only. When the
 * receipt chain does not verify, nothing is counted.
 */
export function ledgerPaymentSummary(rows, { verified = false, payTo = DEFAULT_PAY_TO } = {}) {
  if (!verified) return { verified: false, receipts: 0, outsideReceipts: 0, houseReceipts: 0, unattributedReceipts: 0, source: 'receipt chain did not verify' };
  let receipts = 0;
  let houseReceipts = 0;
  let unattributedReceipts = 0;
  for (const row of rows || []) {
    if (row?.tag !== 'PAYMENT') continue;
    receipts += 1;
    const payer = payerFromReceipt(row);
    if (!payer) unattributedReceipts += 1;
    else if (isWashPayer(payer, payTo)) houseReceipts += 1;
  }
  return {
    verified: true,
    receipts,
    outsideReceipts: receipts - houseReceipts - unattributedReceipts,
    houseReceipts,
    unattributedReceipts,
    source: 'verified PAYMENT receipts in the SHA-256 receipt chain',
  };
}

export function revenueFromReceipts(rows) {
  let acc = emptyRevenue();
  for (const row of rows || []) {
    if (row?.tag !== 'PAYMENT') continue;
    const sku = row.meta?.sku || (String(row.rightNote || '').includes('0.10') ? 'pass' : String(row.rightNote || '').includes('0.05') ? 'alpha' : 'discovery');
    acc = recordRevenue(acc, { payer: payerFromReceipt(row), sku, at: Date.parse(row.iso) || Date.now() });
  }
  return acc;
}

export function shortPayer(payer) {
  const text = String(payer || '');
  if (!/^0x[0-9a-fA-F]{40}$/i.test(text)) return text || null;
  return `${text.slice(0, 6)}…`;
}

export function outsideRevenue(revenue, { payTo = DEFAULT_PAY_TO } = {}) {
  const payers = revenue?.payers || {};
  let payments = 0;
  let usdcInTotal = 0;
  let lastAt = 0;
  let lastPayer = null;
  let lastSku = null;
  let payerCount = 0;
  for (const [addr, row] of Object.entries(payers)) {
    if (isWashPayer(addr, payTo)) continue;
    payerCount += 1;
    payments += Number(row.count || 0);
    usdcInTotal += Number(row.usdcAtomic || 0);
    if (Number(row.lastAt || 0) >= lastAt) {
      lastAt = Number(row.lastAt || 0);
      lastPayer = addr;
      lastSku = row.lastSku || null;
    }
  }
  // F3: payments with no readable payer are NOT outside buyers (they may be
  // house tests). They are shown beside the outside totals, never inside them.
  const unattributed = {
    count: Number(revenue?.unattributed?.count || 0),
    usdcAtomic: Number(revenue?.unattributed?.usdcAtomic || 0),
  };
  return {
    unattributed,
    payerCount,
    payments,
    usdcInTotal,
    lastPayer: shortPayer(lastPayer),
    lastSku,
  };
}

export function publicRevenueSummary(revenue, { hasSetup = false, payTo = DEFAULT_PAY_TO } = {}) {
  const summary = revenueSummary(revenue);
  const lastPayer = shortPayer(summary.lastPayer);
  const outside = tillFromRevenue(revenue, { hasSetup, payTo });
  if (!hasSetup) {
    return {
      lastPayer: outside.lastPayer,
      lastSku: outside.lastSku,
      payments: outside.payments,
      payerCount: outside.payerCount,
      usdcInTotal: outside.usdcInTotal,
      outside,
    };
  }
  const alpha = Number(summary.usdcIn?.alpha || 0);
  return {
    ...summary,
    lastPayer,
    usdcIn: { alpha },
    usdcInTotal: alpha,
    payments: Math.floor(alpha / Number(USDC_AMOUNT)),
    outside,
  };
}

export function publicOffer({ publicUrl, payTo, hasSetup, live, revenue, passActive = false, allTiers = false } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  // One price per URL: sku, amount, pay and the price text all come from the
  // quote the 402 at `pay` charges. With a live WATCH that is /api/x402/signal,
  // which sells the pass (PASS_AMOUNT) until the first pass sells, then the
  // alpha print (USDC_AMOUNT). Idle, it is the discovery tape (DISCOVERY_AMOUNT).
  const quote = offerQuote({ hasSetup, revenue });
  const { sku, amount, price } = quote;
  const path = quote.path;
  const symbol = live?.symbol || '';
  const pay = base ? `${base}${path}` : path;
  const offer = {
    product: sku === 'alpha'
      ? 'AuthiChain Signal paper setup'
      : sku === 'pass' ? 'AuthiChain Signal 60-minute tape pass' : 'AuthiChain Signal Base ranked launchpad tape',
    description: sku === 'alpha'
      ? [stableResourceLead('alpha'), tapeHeadSentence(live), `${price} USDC on Base. Settle with PAYMENT-SIGNATURE or X-Payment-Tx.`, SIGNAL_DISCLAIMER].filter(Boolean).join(' ')
      : sku === 'pass'
        ? `${stableResourceLead('pass')} ${price} USDC on Base. Until the first pass sells, the Signal URL sells this pass. Settle with PAYMENT-SIGNATURE only; X-Payment-Tx on this URL does not book the pass, so do not send a raw transfer for it. ${SIGNAL_DISCLAIMER}`
        : `Ranked Base launchpad tape, last rejections, LP, and bytecode. ${price} USDC on Base. Settle with PAYMENT-SIGNATURE or a confirmed USDC transfer plus X-Payment-Tx. No API key. ${SIGNAL_DISCLAIMER}`,
    amount,
    sku,
    pay,
    method: 'GET',
    payTo: payTo || null,
    network: NETWORK,
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    settlement: sku === 'pass' ? 'PAYMENT-SIGNATURE' : 'X-Payment-Tx',
    buy: sku === 'pass'
      ? [
        `GET ${pay} returns HTTP 402 with amount ${amount}.`,
        `Sign a PAYMENT-SIGNATURE authorization for exactly ${amount} atomic Base USDC to payTo on eip155:8453. Do not send a raw transfer.`,
        `Retry GET ${pay} with PAYMENT-SIGNATURE.`,
      ]
      : [
        `GET ${pay} returns HTTP 402 with amount ${amount}.`,
        `Pay exactly ${amount} atomic Base USDC to payTo on eip155:8453.`,
        `Retry GET ${pay} with PAYMENT-SIGNATURE, or with X-Payment-Tx set to the confirmed transfer hash.`,
      ],
    outside: outsideRevenue(revenue, { payTo }),
    signalQuote: (() => { const q = signalUrlQuote({ hasSetup, revenue }); return { url: base ? `${base}${q.path}` : q.path, sku: q.sku, amount: q.amount, price: q.price }; })(),
    ...(allTiers ? { tiers: x402Tiers({ publicUrl: base, hasSetup, passActive, allTiers, signalQuote: signalUrlQuote({ hasSetup, revenue }) }) } : {}),
  };
  return omitPublicPayerFields(offer, { payTo, asset: BASE_USDC });
}

export const OPERATING_RESERVE_USDC = 1;

export function allocationPolicy({ treasuryUsdc = 0, payerUsdc = 0, outsideUsdc = 0 } = {}) {
  const liquid = Number(treasuryUsdc) + Number(payerUsdc);
  const reserve = OPERATING_RESERVE_USDC;
  const deployable = Math.max(0, liquid - reserve);
  return {
    liquidUsdc: liquid,
    operatingReserveUsdc: reserve,
    deployableUsdc: deployable,
    outsideUsdc: Number(outsideUsdc) || 0,
    action: 'hold',
    reason: 'no authorized positive-return acquisition channel',
  };
}

export function advertisedFacilitator(configured) {
  const url = String(configured || PAYAI_FACILITATOR_URL).replace(/\/$/, '');
  if (url === PAYAI_FACILITATOR_URL) return XPAY_FACILITATOR_URL;
  return url;
}

export function agentLlmsTxt({ publicUrl = 'https://signal.authichain.com', hasSetup = false, signalQuote = null, allTiers = false, staleTape = null, payTo = null } = {}) {
  // F989-3: show the receiver the live 402 quotes (the server passes CONFIG.X402_RECEIVER); the constant is only a fallback.
  const payToLine = /^0x[0-9a-fA-F]{40}$/.test(String(payTo || '')) ? String(payTo) : '0xC0D26735fd9e868eacc60400ef3171Fa4161177f';
  const base = String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
  const quote = signalQuote || legacySignalQuote(hasSetup);
  if (staleTape?.stale) {
    // F1 (Research gate 2026-11-29): no payment invitation while stale.
    return [
      '# AuthiChain Signal',
      SIGNAL_DISCLAIMER,
      `Origin: ${base}`,
      staleTapeSentence(staleTape),
      '',
      `Start: GET ${base}/offer`,
      `Catalog: GET ${base}/.well-known/x402`,
      '',
      STALE_TAPE_POLICY_LINE,
    ].join('\n');
  }
  // The lead follows what /api/x402/signal actually quotes (quote.sku), so it
  // never names the alpha print price while that URL still sells the pass.
  const lead = hasSetup && quote.sku === 'alpha'
    ? `The payable SKU is the current RPC-OK WATCH print at ${quote.price} USDC. x402 v2 exact. No API key.`
    : hasSetup && quote.sku === 'pass'
      ? `A live RPC-OK WATCH is listed. Until the first pass sells, the Signal URL sells the 60-minute tape pass at ${quote.price} USDC. x402 v2 exact. No API key.`
      : hasSetup && quote.sku === 'discovery'
        ? `A live RPC-OK WATCH is listed. The payable SKU is the tape snapshot on /api/x402/signal at ${quote.price} USDC (${quote.amount} atomic). x402 v2 exact. No API key.`
        : `The payable SKU is the idle tape at ${DISCOVERY_PRICE} USDC on /api/x402/discovery. No live WATCH is listed. x402 v2 exact. No API key.`;
  return [
    '# AuthiChain Signal',
    SIGNAL_DISCLAIMER,
    `Origin: ${base}`,
    lead,
    '',
    `Start: GET ${base}/offer`,
    `Catalog: GET ${base}/.well-known/x402`,
    `Idle tape: GET ${base}/api/x402/discovery — ${DISCOVERY_PRICE} USDC (${DISCOVERY_AMOUNT} atomic). HTTP 410 while a live WATCH is listed.`,
    `Signal URL: GET ${base}/api/x402/signal — quote right now: ${signalQuoteSentence(quote)}. Its 402 is authoritative.`,
    ...(allTiers ? [`Tape pass: GET ${base}/api/x402/pass — ${PASS_PRICE} USDC (${PASS_AMOUNT} atomic). HTTP 410 while another pass is active.`] : []),
    '',
    'Network eip155:8453. Asset USDC 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913.',
    `Pay to ${payToLine}.`,
    'Settle with PAYMENT-SIGNATURE or a confirmed USDC Transfer plus X-Payment-Tx.',
    'Use /offer for the currently payable URL and amount.',
    `Token verdict: GET ${base}/api/x402/token-verdict?token=0x<40 hex> — ${usdcPrice(VERDICT_AMOUNT)} USDC (${VERDICT_AMOUNT} atomic). Paper bytecode verdict for one Base token.`,
    `Free rehearsal: add ?dry_run=true (or &dry_run=true) to any paid URL above. It answers HTTP 200 with the unpaid quote and charged:false; payment headers are ignored and nothing settles.`,
    `Agent card: ${base}/.well-known/agent-card.json  OpenAPI: ${base}/openapi.json  MCP: ${base}/mcp`,
    STALE_TAPE_POLICY_LINE,
  ].join('\n');
}

export function utcDate(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function outsidePaymentEvents(receipts, { payTo = DEFAULT_PAY_TO } = {}) {
  const events = [];
  for (const row of receipts || []) {
    if (row?.tag !== 'PAYMENT') continue;
    const payer = payerFromReceipt(row);
    if (!payer || isWashPayer(payer, payTo)) continue;
    const sku = row.meta?.sku || (String(row.rightNote || '').includes('0.10') ? 'pass' : String(row.rightNote || '').includes('0.05') ? 'alpha' : 'discovery');
    const at = Date.parse(row.iso) || 0;
    events.push({
      payer,
      sku,
      atomic: Number(skuAtomic(sku)),
      at,
      tx: row.meta?.tx || null,
      day: utcDate(at || Date.now()),
    });
  }
  return events;
}

export function outsideDaySeries(receipts, { now = Date.now(), days = 7, operatingCostUsdc = 0, payTo = DEFAULT_PAY_TO } = {}) {
  const events = outsidePaymentEvents(receipts, { payTo });
  const byDay = new Map();
  for (const ev of events) {
    const row = byDay.get(ev.day) || { date: ev.day, usdcAtomic: 0, payments: 0, payers: new Set() };
    row.usdcAtomic += ev.atomic;
    row.payments += 1;
    row.payers.add(ev.payer);
    byDay.set(ev.day, row);
  }
  const series = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = utcDate(now - i * 86400000);
    const row = byDay.get(date) || { date, usdcAtomic: 0, payments: 0, payers: new Set() };
    const outsideUsd = row.usdcAtomic / 1e6;
    series.push({
      date,
      outsideUsd,
      netUsd: outsideUsd - Number(operatingCostUsdc || 0),
      payments: row.payments,
      payerCount: row.payers.size,
    });
  }
  const today = series[series.length - 1] || { date: utcDate(now), outsideUsd: 0, netUsd: 0, payments: 0, payerCount: 0 };
  const sevenDayNet = series.reduce((sum, row) => sum + row.netUsd, 0);
  return { today, days: series, sevenDayNet };
}

export function repeatPurchaseCount(revenue, { payTo = DEFAULT_PAY_TO } = {}) {
  let n = 0;
  for (const [addr, row] of Object.entries(revenue?.payers || {})) {
    if (isWashPayer(addr, payTo)) continue;
    if (Number(row.count || 0) > 1) n += 1;
  }
  return n;
}

export function checkoutNextAction({ hasSetup = false } = {}) {
  return hasSetup
    ? `acquire independent $${ALPHA_PRICE} WATCH buyers; hold surplus`
    : `acquire independent $${DISCOVERY_PRICE} tape buyers; hold surplus`;
}

export function operatingRecord({
  revenue,
  receipts = [],
  treasuryUsdc = 0,
  payerUsdc = 0,
  version = null,
  healthOk = false,
  nextAction = checkoutNextAction(),
  reinvestmentUsdc = 0,
  operatingCostUsdc = 0,
  now = Date.now(),
  payTo = DEFAULT_PAY_TO,
} = {}) {
  const fromPayers = outsideRevenue(revenue, { payTo });
  const outside = fromPayers.payerCount || fromPayers.payments
    ? fromPayers
    : {
        payerCount: Number(revenue?.outside?.payerCount || 0),
        payments: Number(revenue?.outside?.payments || 0),
        usdcInTotal: Number(revenue?.outside?.usdcInTotal || 0),
        lastPayer: revenue?.outside?.lastPayer || null,
        lastSku: revenue?.outside?.lastSku || null,
      };
  const allocation = allocationPolicy({
    treasuryUsdc,
    payerUsdc,
    outsideUsdc: outside.usdcInTotal / 1e6,
  });
  const series = outsideDaySeries(receipts, { now, operatingCostUsdc, payTo });
  const repeats = repeatPurchaseCount(revenue, { payTo });
  return {
    independentPayingCustomers: outside.payerCount,
    outsideTransactions: outside.payments,
    dailyOutsideRevenue: series.today.outsideUsd,
    dailyNetOperatingIncome: series.today.netUsd,
    sevenDayNetIncome: series.sevenDayNet,
    sevenDay: series.days,
    repeatPurchases: repeats,
    repeatPurchaseRate: outside.payerCount ? repeats / outside.payerCount : 0,
    conversionRate: null,
    operatingCosts: Number(operatingCostUsdc || 0),
    deployableTreasurySurplus: allocation.deployableUsdc,
    reinvestmentExpenditures: Number(reinvestmentUsdc || 0),
    incrementalReturns: 0,
    runtimeHealth: Boolean(healthOk),
    nextHighestValueAction: nextAction,
    allocation,
    outside,
    version,
  };
}

export function publicOperatingRecord(ops, { revealTreasury = false, payTo } = {}) {
  if (!ops || typeof ops !== 'object') return null;
  const next = { ...ops };
  if (!revealTreasury) {
    next.deployableTreasurySurplus = null;
    if (next.allocation) {
      next.allocation = { action: next.allocation.action, reason: next.allocation.reason };
    }
  }
  return omitPublicPayerFields(next, { payTo, asset: BASE_USDC });
}

export function agentOpenApi({ publicUrl = 'https://signal.authichain.com', version = '2.2.8-paper', hasSetup = false, allTiers = false, signalQuote = null, staleTape = null, passActive = false } = {}) {
  const base = String(publicUrl || 'https://signal.authichain.com').replace(/\/$/, '');
  const quote = signalQuote || legacySignalQuote(hasSetup);
  const passMinutes = Math.round(PASS_TTL_MS / 60000);
  const paidJsonContent = { content: { 'application/json': { schema: PAID_OUTPUT_SCHEMA } } };
  const signalGet = {
    summary: quote.sku === 'pass'
      ? 'Signal URL sells the 60-minute tape pass until the first pass sells'
      : quote.sku === 'alpha'
        ? 'Live RPC-OK WATCH print'
        : 'Signal URL stays payable',
    description: quote.sku === 'pass'
      ? `The 402 quote right now is ${quote.amount} atomic USDC (${quote.price}), sku pass. After the first pass sells it quotes ${SIGNAL_FLAT_QUOTE ? `${DISCOVERY_AMOUNT} (${DISCOVERY_PRICE}) whether or not a live WATCH is listed` : `${USDC_AMOUNT} (${ALPHA_PRICE}) while a live WATCH is listed, otherwise ${DISCOVERY_AMOUNT} (${DISCOVERY_PRICE})`}. Settle the pass with PAYMENT-SIGNATURE. While a WATCH is live, X-Payment-Tx on this URL does not book the pass; do not send a raw transfer for it.`
      : quote.sku === 'alpha'
        ? `${quote.amount} atomic USDC (${quote.price}) while alpha-ready. Settle with X-Payment-Tx.`
        : `This URL stays payable when the shop is idle. The quote is ${quote.amount} atomic USDC (${quote.price}). Settle with PAYMENT-SIGNATURE or X-Payment-Tx.`,
    operationId: 'signal',
    'x-payment-info': signalPaymentInfo(),
    parameters: PAID_INPUT_PARAMETERS,
    responses: {
      402: { description: 'Payment required' },
      200: { description: quote.sku === 'pass' ? 'Paid pass JSON' : quote.sku === 'alpha' ? 'Paid signal JSON' : 'Paid tape JSON', ...paidJsonContent },
    },
  };
  const paths = {
    '/offer': {
      get: {
        summary: 'Currently payable SKU, amount, payTo, and X-Payment-Tx settlement',
        operationId: 'offer',
        security: [],
        responses: { 200: { description: 'Offer card' } },
      },
    },
    '/api/x402/signal': { get: signalGet },
    '/api/x402/discovery': {
      get: {
        summary: 'Ranked Base launchpad tape snapshot',
        description: `Payable at ${DISCOVERY_AMOUNT} atomic USDC (${DISCOVERY_PRICE}) when idle. HTTP 410 while a live WATCH is listed and the tiers flag is off.`,
        operationId: 'discoveryTape',
        'x-payment-info': discoveryPaymentInfo(),
        parameters: PAID_INPUT_PARAMETERS,
        responses: {
          402: { description: 'Payment required' },
          410: { description: 'Hidden while a live WATCH is listed' },
          200: { description: 'Paid tape JSON', ...paidJsonContent },
        },
      },
    },
    '/api/x402/pass': {
      get: {
        summary: '60-minute tape pass plus one alpha credit if a WATCH goes live within the hour',
        description: `Payable at ${PASS_AMOUNT} atomic USDC (${PASS_PRICE}).`,
        operationId: 'tapePass',
        'x-payment-info': passPaymentInfo(),
        parameters: PAID_INPUT_PARAMETERS,
        responses: {
          402: { description: 'Payment required' },
          410: { description: 'pass_active: another pass is already active' },
          200: { description: 'Paid pass JSON', ...paidJsonContent },
        },
      },
    },
  };
  paths['/api/x402/pass'].get.summary = `${passMinutes}-minute tape pass plus one alpha credit if a WATCH goes live within the hour`;
  paths['/api/x402/pass'].get.description = `Payable at ${PASS_AMOUNT} atomic USDC (${PASS_PRICE}). A ${passMinutes}-minute pass. HTTP 410 pass_active while one is active, and HTTP 410 alpha_live while a live WATCH is listed and the tiers flag is off. Settle with PAYMENT-SIGNATURE or X-Payment-Tx.`;

  const staleTape503 = { description: 'Sales paused: stale tape (closedReason stale_tape). Free JSON, nothing charged; honour Retry-After.' };
  const stale = Boolean(staleTape?.stale);
  const discoveryOpen = !legacyRoutesClosed(hasSetup, allTiers);
  const passOpen = discoveryOpen && !passActive;
  const paidPaths = ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass'];
  for (const path of paidPaths) {
    if (paths[path]?.get) paths[path].get.responses = { ...paths[path].get.responses, 503: staleTape503 };
  }
  if (!discoveryOpen && paths['/api/x402/discovery']?.get) { delete paths['/api/x402/discovery'].get['x-payment-info']; paths['/api/x402/discovery'].get.security = []; }
  if (!passOpen && paths['/api/x402/pass']?.get) { delete paths['/api/x402/pass'].get['x-payment-info']; paths['/api/x402/pass'].get.security = []; }
  if (stale) {
    for (const path of paidPaths) {
      const row = paths[path]?.get;
      if (!row) continue;
      delete row['x-payment-info'];
      row.security = [];
      row.summary = 'Sales paused: stale tape';
      row.description = staleTapeSentence(staleTape);
    }
    if (paths['/offer']?.get) paths['/offer'].get.summary = 'Offer card (sales paused while the tape is stale)';
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'AuthiChain Signal',
      version,
      description: stale ? staleTapeSentence(staleTape) : hasSetup
        ? 'The payable SKU is the current RPC-OK WATCH print. x402 v2 exact on Base USDC. Settle with X-Payment-Tx. No API key.'
        : `The payable SKU is the idle tape at ${DISCOVERY_PRICE} USDC on /api/x402/discovery. No live WATCH is listed. Settle with X-Payment-Tx. No API key.`,
      'x-guidance': OPENAPI_GUIDANCE,
      contact: { email: CONTACT_EMAIL },
    },
    servers: [{ url: base }],
    paths,
  };
}

export function redactPublicText(value) {
  // Do not shorten the first 40 hex of a 32-byte tx hash (0x + 64 hex).
  return String(value ?? '').replace(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/gi, (match) => shortPayer(match));
}

export function redactPublicLog(row) {
  if (!row || typeof row !== 'object') return row;
  const next = { ...row };
  for (const [key, value] of Object.entries(next)) {
    if (typeof value === 'string') next[key] = redactPublicText(value);
  }
  return next;
}

export function payerCoverVisible(headers = {}) {
  const raw = String(headers.host || '').trim().toLowerCase();
  const name = raw.startsWith('[')
    ? raw.slice(1, raw.indexOf(']') > 0 ? raw.indexOf(']') : raw.length)
    : raw.replace(/:\d+$/, '');
  const local = name === '127.0.0.1' || name === 'localhost' || name === '::1';
  if (!local) return false;
  const tunnel = ['cf-ray', 'cf-connecting-ip', 'x-forwarded-for', 'x-forwarded-host']
    .some((key) => String(headers[key] || '').trim());
  return !tunnel;
}

export function assignProbeStamp(listing, { path, seenProbe, httpStatus, amount, at }) {
  const stamp = listing?.lastProbe?.at || '';
  const sharedStamp = Boolean(stamp && seenProbe?.has(stamp) && seenProbe.get(stamp) !== path);
  if (stamp && !sharedStamp) seenProbe?.set(stamp, path);
  const measured = amount == null || amount === '' ? null : String(amount);
  const when = at || new Date().toISOString();
  const status = shopProbeStatus(httpStatus);
  const shopProbe = { at: when, httpStatus, status, source: 'shop', amount: measured };
  const lastProbe = listing?.lastProbe || null;
  return { shopProbe, lastProbe, sharedStamp };
}

export function searchAcceptAmount(rows, resourcePath) {
  const path = String(resourcePath || '');
  const row = (rows || []).find((item) => String(item?.resource || '').endsWith(path));
  const amount = row?.accepts?.[0]?.amount;
  return amount == null || amount === '' ? null : String(amount);
}

export function evaluateBazaarSearch(rows, { hasSetup = false } = {}) {
  if (!hasSetup) return { ok: true, extra: [] };
  const extra = [];
  for (const item of rows || []) {
    const resource = String(item?.resource || '');
    if (!resource.includes('signal.authichain.com')) continue;
    if (!resource.includes('/api/x402/discovery') && !resource.includes('/api/x402/pass')) continue;
    extra.push({ resource, amount: item?.accepts?.[0]?.amount == null ? null : String(item.accepts[0].amount) });
  }
  return { ok: extra.length === 0, extra };
}

export function originHealthyDespiteSearch(originOk, drift) {
  if (!originOk) return false;
  if (drift && drift.ok === false) return true;
  return true;
}

// What scripts/x402-rail-pin.mjs expects of the live shop. The mode comes from
// the same conditions server.mjs routes on (legacyRoutesClosed, signalUrlQuote,
// coinbasePayResource), so a healthy server is never reported as a mismatch:
//   - alpha live, tiers flag off  -> /pass and /discovery 410, catalog still lists
//     all three URLs (closed rows marked), and firstAmount is the live /signal quote
//     (100000 pass until the first pass sells, then 50000 alpha);
//   - alpha live, tiers flag on   -> /discovery and /pass stay up (402);
//   - no alpha live               -> all three URLs stay listed; firstAmount is the
//     live /signal quote (100000 pass unsold, 10000 discovery after the pass sells).
// `passSold` is health.passSold; a caller that omits it is read as a shop whose first pass has sold.
export function evaluateLiveShop({ version, pkg, hasSetup, passActive, passStatus, coinbaseLocation, signalHasCover, firstAmount, catalogCount, discoveryStatus, previewStatus, signalNextSku, statePassSku, healthClosedAds, signalFallbackClosed, healthClosedRevenue, statePayerLong, stateLogAddress, htmlClosedAds, allTiers = false, passSold = true }) {
  if (!String(version || '').startsWith(String(pkg || ''))) return false;
  if (signalHasCover) return false;
  const revenue = { usdcIn: { pass: passSold ? Number(PASS_AMOUNT) : 0 } };
  const wantLocation = new URL(coinbasePayResource('https://shop.invalid', revenue, { passActive: Boolean(passActive), hasSetup: Boolean(hasSetup), allTiers: Boolean(allTiers) })).pathname;
  if (!String(coinbaseLocation || '').includes(wantLocation)) return false;
  const countOk = catalogCount == null || Number(catalogCount) === 3;
  if (legacyRoutesClosed(hasSetup, allTiers)) {
    const quote = signalUrlQuote({ hasSetup: true, revenue });
    return countOk
      && passStatus === 410
      && discoveryStatus === 410
      && previewStatus !== 200
      && String(firstAmount) === quote.amount
      && (signalNextSku == null || signalNextSku === '')
      && (statePassSku == null || statePassSku === '')
      && !healthClosedAds
      && !signalFallbackClosed
      && !healthClosedRevenue
      && !statePayerLong
      && !stateLogAddress
      && !htmlClosedAds;
  }
  if (hasSetup) {
    // tiers flag on: the 0.01 and 0.10 URLs are sold alongside /signal
    return countOk
      && discoveryStatus === 402
      && (passActive ? passStatus === 410 : passStatus === 402);
  }
  const quote = signalUrlQuote({ hasSetup: false, revenue });
  if (String(firstAmount) !== quote.amount) return false;
  if (!countOk) return false;
  if (discoveryStatus !== undefined && discoveryStatus !== 402) return false;
  return passActive ? passStatus === 410 : passStatus === 402;
}

export function publishedBazaarRow(row) {
  if (!row || typeof row !== 'object') return row ?? null;
  const shop = row.shopProbe;
  if (!shop || shop.httpStatus == null) return row;
  const next = { ...row };
  if (shop.amount != null && String(next.searchAmount ?? '') !== String(shop.amount)) {
    next.searchAmount = String(shop.amount);
  }
  const probe = next.lastProbe && typeof next.lastProbe === 'object' ? next.lastProbe : null;
  if (probe && Number(probe.httpStatus) !== Number(shop.httpStatus)) {
    // Keep what the facilitator itself last saw: the overlay below shows the
    // shop's own probe, which would otherwise hide a facilitator-side down/530.
    next.facilitatorProbe = { at: probe.at ?? null, status: probe.status ?? null, httpStatus: probe.httpStatus ?? null };
    next.lastProbe = {
      ...probe,
      status: shop.status || (Number(shop.httpStatus) === 402 ? 'alive' : probe.status),
      httpStatus: shop.httpStatus,
      amount: shop.amount != null ? String(shop.amount) : probe.amount,
    };
  }
  return next;
}

export function stateLiveCard(card, { hasSetup = false, publicUrl = '', revenue } = {}) {
  if (!card) return card;
  const base = publicUrl ? String(publicUrl).replace(/\/$/, '') : '';
  if (hasSetup) {
    // Display only: sku/amount come from signalUrlQuote, the same function the
    // /signal 402 uses. A buyer who signs the card amount is not refused.
    const quote = signalUrlQuote({ hasSetup: true, revenue });
    return {
      ...card,
      pay: base ? `${base}${quote.path}` : quote.path,
      sku: quote.sku,
      amount: quote.amount,
    };
  }
  return {
    ...card,
    pay: base ? `${base}/api/x402/discovery` : '/api/x402/discovery',
    sku: 'discovery',
    amount: DISCOVERY_AMOUNT,
  };
}

// F5 (Research re-gate 2026-11-29): /api/x402/health invites no payment while
// the tape is stale. `ok` is left unchanged because watchdogs read it.
export function closeHealthForStaleTape(health, freshness) {
  if (!freshness?.stale || !health) return health;
  // F23-1: also close the live card (pay/sku/amount/x402). Display only.
  const live = health.live ? { ...health.live, pay: null, sku: null, amount: null, x402: undefined } : health.live;
  const bazaar = health.bazaar ? { ...health.bazaar } : health.bazaar;
  if (bazaar) {
    delete bazaar.amount;
    delete bazaar.sku;
  }
  return { ...health, amount: null, amounts: null, next: null, live, bazaar,
    charge: staleTapeSentence(freshness),
    offer: closeOfferForStaleTape(health.offer, freshness),
    open: false, closedReason: STALE_TAPE_REASON, staleTape: staleTapeSummary(freshness) };
}

export function checkoutOfferAlpha(hasSetup) {
  return Boolean(hasSetup);
}

export function paymentHealth({ payTo, facilitatorUrl, hasSetup, lastRejection, bind, version, publicUrl, catalog, discoveryCatalog, passCatalog, cdpCatalog = null, revenue, live: liveCard, passActive = false, lastPayerCover = null }) {
  const base = publicUrl ? String(publicUrl).replace(/\/$/, '') : '';
  const resourceUrl = base ? `${base}/api/x402/signal` : null;
  const discoveryUrl = base ? `${base}/api/x402/discovery` : null;
  const passUrl = base ? `${base}/api/x402/pass` : null;
  const bazaarResource = hasSetup ? resourceUrl : discoveryUrl;
  const host = bazaarResource ? bazaarHostPolicy(bazaarResource) : { ok: false, reason: 'resource_host_loopback' };
  const summary = publicRevenueSummary(revenue, { hasSetup });
  // Display only: the live /signal card follows signalUrlQuote, so it cannot
  // show 50000 while /signal still charges 100000 (first pass unsold).
  const quote = signalUrlQuote({ hasSetup, revenue });
  const health = {
    ok: true,
    protocol: 'x402-base-v2',
    version: version || 'paper',
    network: NETWORK,
    amount: hasSetup ? quote.amount : DISCOVERY_AMOUNT,
    amounts: hasSetup ? { [quote.sku]: quote.amount } : { discovery: DISCOVERY_AMOUNT, pass: PASS_AMOUNT },
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    payTo,
    facilitator: facilitatorUrl,
    hasSetup: Boolean(hasSetup),
    lastRejection: hasSetup ? null : (lastRejection || null),
    bind,
    publicUrl: publicUrl || null,
    revenue: summary,
    passActive: Boolean(passActive),
    passSold: Number(revenue?.usdcIn?.pass) > 0,
    lastPayerCover: lastPayerCover || null,
    bazaar: {
      declared: true,
      resource: bazaarResource,
      discovery: hasSetup ? null : discoveryUrl,
      pass: hasSetup ? null : passUrl,
      catalogHostOk: host.ok,
      catalogReason: host.ok
        ? 'GET 402 on /api/x402/signal is indexable'
        : host.reason,
      listing: publishedBazaarRow(catalog || null),
      discoveryListing: hasSetup ? null : publishedBazaarRow(discoveryCatalog || null),
      passListing: hasSetup ? null : publishedBazaarRow(passCatalog || null),
      // Coinbase CDP discovery, reported on its own: listing.listed is PayAI's
      // answer and says nothing about CDP. null until listing-keep reports.
      cdp: publishedCdpRow(cdpCatalog || null),
    },
    // F-1: with a live WATCH and no pass sold, /api/x402/signal's 402 charges the
    // pass (PASS_AMOUNT, PAYMENT-SIGNATURE), not the alpha amount. Text only.
    charge: hasSetup && passUnsold(revenue)
      ? `Until the first pass sells, /api/x402/signal sells the 60-minute tape pass for exactly ${PASS_AMOUNT} Base USDC with PAYMENT-SIGNATURE only. X-Payment-Tx on that URL does not book the pass; do not send a raw transfer for it.`
      : hasSetup && SIGNAL_FLAT_QUOTE
      ? `/api/x402/signal sells the tape snapshot for exactly ${DISCOVERY_AMOUNT} Base USDC: sign exactly ${DISCOVERY_AMOUNT} with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly ${DISCOVERY_AMOUNT} and retry that URL with X-Payment-Tx. Any other amount is refused and not booked.`
      : hasSetup
      ? `/api/x402/signal sells the live WATCH alpha print for exactly ${USDC_AMOUNT} Base USDC: sign exactly ${USDC_AMOUNT} with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly ${USDC_AMOUNT} and retry that URL with X-Payment-Tx. Any other amount is refused and not booked.`
      : passUnsold(revenue)
      ? `/api/x402/signal and /api/x402/pass each sell the 60-minute tape pass for exactly ${PASS_AMOUNT} Base USDC; /api/x402/discovery sells the tape snapshot for exactly ${DISCOVERY_AMOUNT}. Sign exactly that URL's amount with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly that amount and retry the same URL with X-Payment-Tx. Each URL refuses any other amount and books nothing for it.`
      : `/api/x402/signal and /api/x402/discovery sell the tape snapshot for exactly ${DISCOVERY_AMOUNT} Base USDC; /api/x402/pass sells the 60-minute tape pass for exactly ${PASS_AMOUNT}. Sign exactly that URL's amount with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly that amount and retry the same URL with X-Payment-Tx. Each URL refuses any other amount and books nothing for it.`,
  };
  if (liveCard) {
    const liveResource = liveCard.pay || (base ? `${base}/api/x402/${hasSetup ? 'signal' : 'discovery'}` : null);
    // Flat $0.01 quote: any health live card that pays /api/x402/signal shows
    // that URL's current quote (a listed card can outlive hasSetup).
    const flatSignal = SIGNAL_FLAT_QUOTE && !passUnsold(revenue) && String(liveResource || '').replace(/\/$/, '').endsWith('/api/x402/signal');
    health.live = withX402Pay(hasSetup || flatSignal
      ? { ...liveCard, sku: quote.sku, amount: quote.amount, pay: liveResource }
      : liveCard, {
      payTo,
      resource: liveResource,
      sku: hasSetup || flatSignal ? quote.sku : listedPaySku(hasSetup),
    });
  }
  health.offer = publicOffer({ publicUrl, payTo, hasSetup, live: liveCard, revenue });
  if (base && !hasSetup && !passActive) {
    health.next = withX402Pay(passCheckoutCard({ publicUrl: base }), {
      payTo,
      resource: `${base}/api/x402/pass`,
      sku: 'pass',
    });
  }
  health.bazaar = {
    ...health.bazaar,
    resource: resourceUrl,
    amount: quote.amount,
    sku: quote.sku,
    serviceName: SIGNAL_SERVICE_NAME,
  };
  return omitPublicPayerFields(health, { payTo, asset: BASE_USDC });
}

export function compactPaymentRequired(doc) {
  if (!doc || typeof doc !== 'object') return {};
  const bazaar = doc.extensions?.bazaar;
  const settlement = doc.extensions?.settlement;
  const extensions = {};
  if (bazaar) {
    extensions.bazaar = {
      info: bazaar.info,
      schema: bazaar.schema,
    };
  }
  if (settlement) extensions.settlement = settlement;
  const next = {
    x402Version: doc.x402Version,
    error: doc.error,
    resource: doc.resource,
    accepts: doc.accepts,
  };
  if (Object.keys(extensions).length) next.extensions = extensions;
  return next;
}

export function encodePaymentRequired(doc) {
  return Buffer.from(JSON.stringify(compactPaymentRequired(doc)), 'utf8').toString('base64');
}

export function decodePaymentHeader(header) {
  if (!header) return null;
  const raw = String(header).trim();
  for (const text of [raw, Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')]) {
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object') return json;
    } catch {
      continue;
    }
  }
  return null;
}

export function looksLikePaymentPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  const inner = payload.payload && typeof payload.payload === 'object' ? payload.payload : payload;
  if (inner.authorization && typeof inner.authorization === 'object') return true;
  if (payload.scheme === 'exact' && inner.signature) return true;
  return false;
}

export function extractPaymentTx({ headerSignature, headerTx, queryTx }) {
  if (TX_RE.test(headerTx || '')) return headerTx.toLowerCase();
  if (TX_RE.test(queryTx || '')) return queryTx.toLowerCase();
  const json = decodePaymentHeader(headerSignature);
  const tx = json?.payload?.txHash || json?.payload?.transaction || json?.payload?.settlement?.transaction;
  if (TX_RE.test(tx || '')) return String(tx).toLowerCase();
  return null;
}

/** Raw X-Payment-Tx / ?tx= value that was sent but is not a valid tx hash. */
export function rejectedTxInput({ headerTx, queryTx }) {
  for (const raw of [headerTx, queryTx]) {
    const value = String(raw ?? '').trim();
    if (value && !TX_RE.test(value)) return true;
  }
  return false;
}

export const TX_FORMAT_REJECTED = 'X-Payment-Tx rejected: not a 0x-prefixed 32-byte transaction hash. Send the confirmed Base USDC transfer hash.';

export function txRejectedReason(reason) {
  return `X-Payment-Tx rejected: ${String(reason || 'transfer could not be verified')}`;
}

export function paymentFingerprint(payload) {
  const nonce = payload?.payload?.authorization?.nonce
    || payload?.payload?.signature
    || payload?.signature
    || JSON.stringify(payload);
  return String(nonce).toLowerCase();
}

export function facilitatorBody(paymentPayload, requirements) {
  return {
    x402Version: Number(paymentPayload?.x402Version) || 2,
    paymentPayload,
    paymentRequirements: requirements,
  };
}

export function readVerifyResult(json) {
  if (!json || typeof json !== 'object') return { ok: false, reason: 'facilitator verify returned no body' };
  if (json.isValid === true) return { ok: true, payer: json.payer || null };
  return { ok: false, reason: json.invalidReason || json.invalidMessage || json.error || 'payment invalid' };
}

export const SETTLEMENT_PENDING = 'settlement_pending';
export const SETTLEMENT_NO_TX = 'settlement reported success without a transaction';

// FB-2 (#24 advisory) and throughput fix #3: a settle counts as paid only when
// the facilitator reports success AND returns a 0x+64-hex transaction. CDP's
// `settlement_pending` is pending (never failed, never granted), whatever the
// success flag says. success:true with no tx is `unconfirmed`, not paid.
export function readSettleResult(json) {
  if (!json || typeof json !== 'object') return { ok: false, reason: 'facilitator settle returned no body' };
  const raw = json.transaction || json.txHash || json.settlement?.transaction || '';
  const tx = TX_RE.test(raw) ? String(raw).toLowerCase() : '';
  const pending = [json.errorReason, json.error, json.invalidReason, json.status, json.settlement?.status]
    .some((v) => v === SETTLEMENT_PENDING);
  if (pending) return { ok: false, pending: true, tx, payer: json.payer || null, reason: SETTLEMENT_PENDING };
  if (json.success === true || (json.success !== false && tx)) {
    if (!tx) return { ok: false, unconfirmed: true, tx: '', payer: json.payer || null, reason: SETTLEMENT_NO_TX };
    return { ok: true, tx, payer: json.payer || null };
  }
  return { ok: false, reason: json.errorReason || json.error || json.invalidReason || 'settlement failed' };
}

function asNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value) return Number(BigInt(value));
  return Number.NaN;
}

function topicAddress(topic) {
  if (!topic) return '';
  const hex = String(topic).toLowerCase().replace(/^0x/, '');
  if (hex.length < 40) return '';
  return `0x${hex.slice(-40)}`;
}

// Confirmed Base USDC Transfer to payTo of at least `amount` atomic units.
// maxAgeBlocks keeps an old unrelated transfer from unlocking the route.
export function assessUsdcPayment({ receipt, latestBlock, payTo, amount = 50000n, maxAgeBlocks = 900 }) {
  const status = receipt?.status;
  const success = status === '0x1' || status === '0x01' || status === 1;
  if (!success) return { ok: false, reason: 'tx not successful' };

  const txBlock = asNumber(receipt.blockNumber);
  const head = asNumber(latestBlock);
  if (!Number.isFinite(txBlock) || !Number.isFinite(head)) return { ok: false, reason: 'block unknown' };
  if (txBlock > head) return { ok: false, reason: 'payment block ahead of head' };
  if (head - txBlock > maxAgeBlocks) return { ok: false, reason: 'payment too old' };

  const want = String(payTo || '').toLowerCase();
  for (const log of receipt.logs || []) {
    if (String(log.address || '').toLowerCase() !== BASE_USDC) continue;
    const topics = log.topics || [];
    if (String(topics[0] || '').toLowerCase() !== TRANSFER_TOPIC) continue;
    if (topicAddress(topics[2]) !== want) continue;
    let value = 0n;
    try {
      value = BigInt(log.data);
    } catch {
      continue;
    }
    if (value >= amount) {
      return { ok: true, from: topicAddress(topics[1]), value: value.toString(), blockNumber: txBlock };
    }
  }
  return { ok: false, reason: 'no matching USDC transfer' };
}
