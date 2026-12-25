/**
 * Agent-readiness rails for the paid x402 routes on authichain.com.
 *
 * - RFC 9457 problem details: every non-402 error from the paid routes is
 *   rewritten to application/problem+json. The original members (`error`,
 *   `detail`, `settled`, ...) are kept as extension members, so a client that
 *   branched on `error` keeps working. A string `status` member that clashed
 *   with the RFC's numeric `status` moves to `state`.
 *   402 is NOT rewritten: x402 clients read that body (x402Version/accepts[])
 *   and the PAYMENT-REQUIRED header, and its wire shape must not change.
 * - Idempotency-Key (draft-ietf-httpapi-idempotency-key-header) on POST: a 2xx
 *   answer is stored for 24h in the replay KV. A retry with the same key, the
 *   same body and the same payment proof gets the stored answer back with
 *   `Idempotent-Replayed: true` and is not settled again. The same key with a
 *   different request is 422 idempotency_key_reused. KV is eventually
 *   consistent, so two concurrent first attempts are not deduplicated here;
 *   the payment replay guard (409 payment_proof_already_used) still stops a
 *   second settlement of the same proof.
 * - RateLimit / RateLimit-Policy (draft-ietf-httpapi-ratelimit-headers) for
 *   the one quota this route has: the free daily allowance per client IP on
 *   the verify tier. Past it the call is paid (402), never 429.
 * - dry_run=true on POST validates the request and quotes the price. It never
 *   reads the registry, never claims a free call and never settles, even when
 *   a payment proof is attached.
 */
import { createHash } from "node:crypto";

export const PROBLEM_JSON = "application/problem+json";
export const PROBLEM_BASE = "https://authichain.com/problems/";
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed";
export const IDEMPOTENCY_TTL_SECONDS = 86_400;
export const RATE_LIMIT_POLICY_NAME = "free-verify";
const FREE_CALLS_HEADER = "X-Free-Calls-Remaining";

const STATUS_TITLES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Content Too Large",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

export type ProblemCode = {
  status: number;
  title: string;
  detail: string;
};

/**
 * Stable error codes the paid verify routes answer. Each has a type URI
 * under https://authichain.com/problems/<code>. Codes not listed here (for
 * example ones a forwarded registry answer carries) get type about:blank.
 */
export const PROBLEM_CODES: Record<string, ProblemCode> = {
  seal_id_required: {
    status: 400,
    title: "sealId is required",
    detail: "Send sealId (a seal UUID). No payment was taken.",
  },
  seal_id_not_uuid: {
    status: 400,
    title: "sealId is not a UUID",
    detail:
      "Seal ids are UUIDs; this value cannot exist in the registry. No payment was taken.",
  },
  seal_id_nil: {
    status: 400,
    title: "sealId is the nil UUID",
    detail: "The nil UUID is never a registered seal. No payment was taken.",
  },
  unknown_tier: {
    status: 400,
    title: "Unknown tier",
    detail: "tier must be one of ping, verify or evidence.",
  },
  invalid_idempotency_key: {
    status: 400,
    title: "Invalid Idempotency-Key",
    detail:
      "Idempotency-Key must be 1 to 255 visible ASCII characters. Nothing was looked up or charged.",
  },
  method_not_allowed: {
    status: 405,
    title: "Method not allowed",
    detail: "This path does not accept that HTTP method.",
  },
  payment_proof_already_used: {
    status: 409,
    title: "Payment proof already used",
    detail: "This payment proof was already used. Sign a new payment.",
  },
  a2a_request_too_large: {
    status: 413,
    title: "A2A request too large",
    detail: "The A2A JSON-RPC body is over 64 KiB.",
  },
  idempotency_key_reused: {
    status: 422,
    title: "Idempotency-Key reused for a different request",
    detail:
      "This Idempotency-Key was already used with a different body, path or payment proof. Use a new key. Nothing was charged.",
  },
  internal_error: {
    status: 500,
    title: "Internal error",
    detail:
      "The call failed before an answer was returned. Retry with the same Idempotency-Key and payment proof.",
  },
  payments_not_configured: {
    status: 503,
    title: "Payments not configured",
    detail: "No payTo is configured, so no payment is requested.",
  },
  registry_not_bound: {
    status: 503,
    title: "Registry not bound",
    detail:
      "Seal registry lookup is not bound on this path. Refused before settlement; no payment was taken.",
  },
  registry_unavailable: {
    status: 503,
    title: "Registry unavailable",
    detail: "The seal registry read failed. Nothing was settled.",
  },
  replay_store_unavailable: {
    status: 503,
    title: "Replay store unavailable",
    detail:
      "The payment replay guard could not be read, so the call fails closed before settlement.",
  },
  spend_ledger_unavailable: {
    status: 503,
    title: "Spend ledger unavailable",
    detail:
      "The per-payer daily spend ledger could not be read, so the call fails closed before settlement.",
  },
  // Drift Witness (url / sha256 bodies). All refused before settlement.
  url_invalid: {
    status: 400,
    title: "url is not valid",
    detail:
      "url must be an absolute https URL of at most 2048 characters. No payment was taken.",
  },
  url_not_https: {
    status: 400,
    title: "url is not https",
    detail: "Only https URLs are fetched. No payment was taken.",
  },
  url_port_not_allowed: {
    status: 400,
    title: "url port not allowed",
    detail:
      "Only the standard https port (443) is fetched. No payment was taken.",
  },
  url_host_not_allowed: {
    status: 400,
    title: "url host not allowed",
    detail:
      "Private, loopback, link-local and reserved hosts (literal or resolved), and URLs with credentials, are not fetched. No payment was taken.",
  },
  url_host_unresolvable: {
    status: 400,
    title: "url host does not resolve",
    detail: "The host has no A or AAAA record. No payment was taken.",
  },
  sha256_invalid: {
    status: 400,
    title: "sha256 is not valid",
    detail: "sha256 must be 64 hexadecimal characters. No payment was taken.",
  },
  label_invalid: {
    status: 400,
    title: "label is not valid",
    detail:
      "label must be 1 to 200 printable characters. No payment was taken.",
  },
  witness_input_conflict: {
    status: 400,
    title: "Send one of url or sha256",
    detail: "Send exactly one of url or sha256. No payment was taken.",
  },
  receipt_not_found: {
    status: 404,
    title: "Receipt not found",
    detail: "No Drift Witness receipt has that id.",
  },
  witness_body_too_large: {
    status: 413,
    title: "Witnessed body too large",
    detail:
      'The URL\'s response body is over 5 MB. Hash it yourself and send {"sha256": ...}. No payment was taken.',
  },
  witness_fetch_failed: {
    status: 502,
    title: "URL fetch failed",
    detail: "The URL could not be fetched. No payment was taken.",
  },
  witness_too_many_redirects: {
    status: 502,
    title: "Too many redirects",
    detail: "The URL redirected more than 3 times. No payment was taken.",
  },
  witness_fetch_timeout: {
    status: 504,
    title: "URL fetch timed out",
    detail: "The URL did not answer within 10 s. No payment was taken.",
  },
  witness_store_unavailable: {
    status: 503,
    title: "Observation store unavailable",
    detail:
      "The Drift Witness observation store could not be read, so the call fails closed before settlement.",
  },
  witness_dns_unavailable: {
    status: 503,
    title: "DNS check unavailable",
    detail:
      "The host could not be checked against private address ranges, so it was not fetched. No payment was taken.",
  },
  case_input_invalid: {
    status: 400,
    title: "Case Manifest input is not valid",
    detail:
      "The body must be JSON with files[{name, sha256}] and optional events and claims; field says which value failed. No payment was taken.",
  },
  case_body_too_large: {
    status: 413,
    title: "Case Manifest body too large",
    detail: "The JSON body is over 256 KB. No payment was taken.",
  },
  case_limits_exceeded: {
    status: 413,
    title: "Case Manifest limits exceeded",
    detail:
      "At most 200 files, 500 events, 200 claims and 50 file references per item. No payment was taken.",
  },
  receipt_signing_not_configured: {
    status: 503,
    title: "Receipt signing not configured",
    detail:
      "Signed receipts are not configured on this deployment, so the call fails closed before settlement.",
  },
};

export function problemTypeFor(code: string | undefined): string {
  return code && PROBLEM_CODES[code] ? PROBLEM_BASE + code : "about:blank";
}

/** Build an RFC 9457 body, keeping the caller's own members as extensions. */
export function problemBody(
  status: number,
  body: Record<string, unknown> = {}
): Record<string, unknown> {
  const code = typeof body.error === "string" ? body.error : undefined;
  const known = code ? PROBLEM_CODES[code] : undefined;
  const { status: original, ...rest } = body;
  const detail =
    typeof body.detail === "string"
      ? body.detail
      : typeof body.message === "string"
        ? body.message
        : known?.detail;
  return {
    type: problemTypeFor(code),
    title: known?.title ?? STATUS_TITLES[status] ?? "Error",
    status,
    ...(detail ? { detail } : {}),
    ...rest,
    ...(original !== undefined && original !== status
      ? { state: original }
      : {}),
  };
}

export function problemResponse(
  status: number,
  body: Record<string, unknown>,
  headers?: HeadersInit
): Response {
  const h = new Headers(headers);
  h.set("Content-Type", PROBLEM_JSON);
  if (!h.has("Cache-Control")) h.set("Cache-Control", "private, no-store");
  return new Response(JSON.stringify(problemBody(status, body)), {
    status,
    headers: h,
  });
}

/**
 * Rewrite a JSON error answer (4xx/5xx other than 402) as problem+json.
 * Anything else (success, 402, HEAD, non-JSON bodies) passes through.
 */
export async function toProblemResponse(res: Response): Promise<Response> {
  if (res.status < 400 || res.status === 402 || !res.body) return res;
  const ct = (res.headers.get("Content-Type") || "").toLowerCase();
  if (ct.includes("problem+json") || !ct.includes("json")) return res;
  let parsed: unknown;
  try {
    parsed = await res.clone().json();
  } catch {
    return res;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return res;
  }
  return problemResponse(
    res.status,
    parsed as Record<string, unknown>,
    res.headers
  );
}

// ------------------------------------------------------------ rate limits

function secondsToNextUtcMidnight(now: Date): number {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1
  );
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function appendExposed(h: Headers, names: string[]): void {
  const current = (h.get("Access-Control-Expose-Headers") || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  for (const n of names) {
    if (!current.some(c => c.toLowerCase() === n.toLowerCase()))
      current.push(n);
  }
  h.set("Access-Control-Expose-Headers", current.join(", "));
}

/**
 * Adds RateLimit-Policy when the free allowance is armed, and RateLimit when
 * this answer knows the caller's remaining free calls.
 */
export function withRateLimitHeaders(
  res: Response,
  freeLimit: number,
  now: Date = new Date()
): Response {
  if (freeLimit <= 0) return res;
  const h = new Headers(res.headers);
  const reset = secondsToNextUtcMidnight(now);
  h.set(
    "RateLimit-Policy",
    `"${RATE_LIMIT_POLICY_NAME}";q=${freeLimit};w=86400`
  );
  const exposed = ["RateLimit-Policy"];
  const remaining = res.headers.get(FREE_CALLS_HEADER);
  if (remaining !== null && /^\d+$/.test(remaining.trim())) {
    h.set(
      "RateLimit",
      `"${RATE_LIMIT_POLICY_NAME}";r=${remaining.trim()};t=${reset}`
    );
    exposed.push("RateLimit", FREE_CALLS_HEADER);
  }
  appendExposed(h, exposed);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: h,
  });
}

// ------------------------------------------------------------ idempotency

export type IdempotencyStore = {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    opts?: { expirationTtl?: number }
  ): Promise<void>;
};

type StoredAnswer = {
  fp: string;
  status: number;
  headers: Array<[string, string]>;
  body: string;
};

/** Accepts a bare token or an RFC 8941 sf-string ("..."). */
export function parseIdempotencyKey(raw: string): string | null {
  let v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    v = v.slice(1, -1);
  }
  if (v.length < 1 || v.length > 255) return null;
  if (!/^[\x21-\x7e]+$/.test(v)) return null;
  return v;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function withIdempotency(
  request: Request,
  rawKey: string,
  store: IdempotencyStore | null | undefined,
  proofHeader: string | null,
  handler: () => Promise<Response>
): Promise<Response> {
  const key = parseIdempotencyKey(rawKey);
  if (!key) {
    return problemResponse(400, {
      error: "invalid_idempotency_key",
      settled: false,
    });
  }
  if (!store) return handler();
  const url = new URL(request.url);
  const body = await request.clone().text();
  const fp = sha256(
    [request.method, url.pathname, url.search, proofHeader ?? "", body].join(
      "\n"
    )
  );
  const storeKey = `idem:${sha256(key)}`;
  let prior: StoredAnswer | null = null;
  try {
    const raw = await store.get(storeKey);
    prior = raw ? (JSON.parse(raw) as StoredAnswer) : null;
  } catch {
    prior = null;
  }
  if (prior) {
    if (prior.fp !== fp) {
      return problemResponse(422, {
        error: "idempotency_key_reused",
        settled: false,
      });
    }
    const h = new Headers(prior.headers);
    h.set(IDEMPOTENT_REPLAYED_HEADER, "true");
    appendExposed(h, [IDEMPOTENT_REPLAYED_HEADER]);
    return new Response(prior.body, { status: prior.status, headers: h });
  }
  const res = await handler();
  if (res.status < 200 || res.status > 299) return res;
  const text = await res.text();
  const headers: Array<[string, string]> = [];
  res.headers.forEach((v, k) => {
    if (k.toLowerCase() !== "set-cookie") headers.push([k, v]);
  });
  try {
    await store.put(
      storeKey,
      JSON.stringify({ fp, status: res.status, headers, body: text }),
      { expirationTtl: IDEMPOTENCY_TTL_SECONDS }
    );
  } catch {
    // The answer is still delivered; only the replay copy is missing.
  }
  return new Response(text, { status: res.status, headers: res.headers });
}

// ------------------------------------------------------------ dry run

export function isDryRun(url: URL): boolean {
  const v = (url.searchParams.get("dry_run") || "").trim().toLowerCase();
  return v === "true" || v === "1";
}
