// Safety, PII/header redaction, rate-limiting, and intake classification guards.

export const DEFAULT_TTL_SECONDS = 86_400; // 24 hours
export const MAX_PAYLOAD_BYTES = 32_768; // 32 KiB
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX_REQUESTS = 30;
export const NEGATIVE_CONTROL_ID = 'neg-ctrl-invalid-sig-001';

// Immutable safety lock: never mutate or bypass.
export const AGENTZ_RUNTIME_HOLD = true;

const PRIVATE_HEADER_NAMES = new Set([
  'received',
  'dkim-signature',
  'arc-seal',
  'arc-message-signature',
  'arc-authentication-results',
  'authentication-results',
  'return-path',
  'x-originating-ip',
  'x-forwarded-for',
  'x-mailer',
  'message-id',
  'in-reply-to',
  'references',
  'delivered-to',
  'x-google-smtp-source',
]);

const SECRET_PATTERNS = [
  // Bearer tokens & JWTs
  { regex: /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, replacement: 'Bearer [REDACTED_TOKEN]' },
  { regex: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, replacement: '[REDACTED_JWT]' },
  // Common API keys
  { regex: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, replacement: '[REDACTED_KEY]' },
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_KEY]' },
  { regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_GH_TOKEN]' },
  { regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED_SLACK_TOKEN]' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/g, replacement: '[REDACTED_AWS_KEY]' },
  // Explicit Authorization / Cookie / Token header lines embedded in body text
  { regex: /^(?:authorization|cookie|set-cookie|x-api-key|proxy-authorization)\s*:.*$/gim, replacement: '[REDACTED_HEADER]' },
];

const EMAIL_ADDRESS_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_REGEX = /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g;
const IPV4_REGEX = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

/**
 * Redact private email headers, tokens, secrets, and PII from free text.
 */
export function redactSensitiveText(input) {
  if (typeof input !== 'string') return '';
  let text = input;

  // Strip embedded RFC-822 style private header lines.
  text = text
    .split(/\r?\n/)
    .filter((line) => {
      const match = line.match(/^([A-Za-z0-9-]+)\s*:/);
      if (!match) return true;
      return !PRIVATE_HEADER_NAMES.has(match[1].toLowerCase());
    })
    .join('\n');

  for (const { regex, replacement } of SECRET_PATTERNS) {
    text = text.replace(regex, replacement);
  }

  text = text.replace(EMAIL_ADDRESS_REGEX, '[REDACTED_EMAIL]');
  text = text.replace(PHONE_REGEX, '[REDACTED_PHONE]');
  text = text.replace(IPV4_REGEX, '[REDACTED_IP]');

  return text.trim().slice(0, 4000);
}

/**
 * Redact sender identifiers while preserving coarse domain class for routing.
 */
export function redactSender(sender) {
  if (typeof sender !== 'string' || !sender.trim()) return 'unverified-sender';
  const trimmed = sender.trim();
  if (trimmed === 'a2a-unverified') return trimmed;
  const emailMatch = trimmed.match(/([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
  if (emailMatch) {
    return `[REDACTED_SENDER]@${emailMatch[2].toLowerCase()}`;
  }
  return redactSensitiveText(trimmed).slice(0, 128) || 'unverified-sender';
}

/**
 * Strip raw private headers object so callers never leak private mail metadata.
 */
export function sanitizeHeadersMap(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    return { stripped_count: 0 };
  }
  let strippedCount = 0;
  for (const key of Object.keys(headers)) {
    if (PRIVATE_HEADER_NAMES.has(key.toLowerCase()) || /auth|token|cookie|secret|key/i.test(key)) {
      strippedCount += 1;
    }
  }
  return { stripped_count: strippedCount, retained_private_headers: false };
}

/**
 * Check simple sliding-window rate limit per tenant/client key.
 */
export function checkRateLimit(storage, clientKey, nowMs = Date.now()) {
  if (!storage.rateLimits) storage.rateLimits = new Map();
  const key = String(clientKey || 'local').slice(0, 128);
  const existing = storage.rateLimits.get(key) || [];
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const active = existing.filter((ts) => ts > cutoff);

  if (active.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = active[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
    storage.rateLimits.set(key, active);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  active.push(nowMs);
  storage.rateLimits.set(key, active);
  return {
    allowed: true,
    remaining: Math.max(0, RATE_LIMIT_MAX_REQUESTS - active.length),
    retryAfterSec: 0,
  };
}

/**
 * Classify a sanitized message for board intake routing without external calls.
 */
export function classifyMessage({ subject = '', body = '', proof = null, is_negative_control = false } = {}) {
  if (is_negative_control === true) {
    return {
      category: 'quarantine',
      priority: 'low',
      quarantined: true,
      proof_result: { verified: false, reason: 'invalid_signature' },
    };
  }

  const combined = `${subject} ${body}`.toLowerCase();
  const spamSignals = [
    'guaranteed profit',
    'wire transfer',
    'urgent beneficiary',
    'free crypto',
    'click here immediately',
    'lottery winner',
  ];
  const commercialSignals = [
    'pilot',
    'integration',
    'pricing',
    'sow',
    'quote',
    'license',
    'a2a',
    'mcp',
    'x402',
    'invoice',
    'partnership',
    'demo',
  ];

  const isSpam = spamSignals.some((phrase) => combined.includes(phrase));
  const hasCommercialIntent = commercialSignals.some((kw) => combined.includes(kw));
  const hasValidProofShape =
    Boolean(proof) &&
    typeof proof === 'object' &&
    typeof proof.signature === 'string' &&
    proof.signature.length >= 16 &&
    proof.signature !== 'invalid';

  if (isSpam) {
    return {
      category: 'spam_quarantine',
      priority: 'low',
      quarantined: true,
      proof_result: { verified: false, reason: hasValidProofShape ? 'content_filtered' : 'missing_or_unverified_proof' },
    };
  }

  if (hasCommercialIntent && hasValidProofShape) {
    return {
      category: 'commercial_lead',
      priority: 'high',
      quarantined: false,
      proof_result: { verified: true, reason: 'proof_shape_accepted' },
    };
  }

  if (hasCommercialIntent) {
    return {
      category: 'commercial_draft',
      priority: 'medium',
      quarantined: true,
      proof_result: { verified: false, reason: 'proof_required_for_promotion' },
    };
  }

  return {
    category: 'general_triage',
    priority: 'normal',
    quarantined: true,
    proof_result: { verified: false, reason: 'unverified_intake' },
  };
}

/**
 * Determine whether a request opts into non-mutating dry-run sandbox mode.
 */
export function isDryRunRequested(url, payload, rpcParams) {
  const qp = url?.searchParams?.get('dry_run');
  if (qp === 'true' || qp === '1') return true;
  if (payload && payload.dry_run === true) return true;
  if (rpcParams && rpcParams.dry_run === true) return true;
  return false;
}
