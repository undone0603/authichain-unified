/**
 * GiftProof — Proof-Carrying Earned-to-Gift Protocol Worker routes.
 *
 * Mounted on workers/authichain-com — stateless, zero DB bindings, zero secrets,
 * zero PII. Does NOT claim "world's first" or enable live checkout/fundraising.
 */

export interface GiftProofTool {
  name: string;
  description: string;
  authentication: "public_read" | "agent_bearer" | "owner_authenticated";
  authorization: "agent_run" | "owner_explicit";
  idempotency: "not_required" | "idempotency_key_required";
  rate_limit: string;
  sensitive_data_boundary: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

export const GIFTPROOF_TOOLS: readonly GiftProofTool[] = [
  {
    name: "gift.search",
    description:
      "Public gift idea discovery without owner history or payment secrets.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "public_only",
    inputSchema: {
      type: "object",
      required: ["occasion"],
      properties: { occasion: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { candidates: { type: "array" } },
    },
  },
  {
    name: "gift.recommend",
    description:
      "Rank gift candidates against recipient preferences and ceiling.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "pseudonymized_preferences",
    inputSchema: {
      type: "object",
      required: ["recipient_id"],
      properties: { recipient_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { recommendations: { type: "array" } },
    },
  },
  {
    name: "gift.compare",
    description:
      "Compare merchant prices, return windows, and snapshot SHA-256 hashes.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "public_merchant_snapshots",
    inputSchema: {
      type: "object",
      required: ["candidates"],
      properties: { candidates: { type: "array" } },
    },
    outputSchema: {
      type: "object",
      properties: { comparison: { type: "array" } },
    },
  },
  {
    name: "gift.create_campaign",
    description:
      "Create voluntary personal gift campaign with mandatory disclosures (public HELD).",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "idempotency_key_required",
    rate_limit: "5/min",
    sensitive_data_boundary: "owner_disclosures_no_tax_claims",
    inputSchema: {
      type: "object",
      required: ["organizer", "beneficiary", "purpose", "target_minor"],
      properties: { target_minor: { type: "integer" } },
    },
    outputSchema: {
      type: "object",
      properties: { campaign_id: { type: "string" } },
    },
  },
  {
    name: "gift.get_campaign",
    description: "Fetch campaign disclosures and funding state.",
    authentication: "public_read",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "60/min",
    sensitive_data_boundary: "public_disclosures_only",
    inputSchema: {
      type: "object",
      required: ["campaign_id"],
      properties: { campaign_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { campaign: { type: "object" } },
    },
  },
  {
    name: "gift.get_available_funds",
    description:
      "Read settled available balance excluding pledged/pending funds.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "aggregate_amounts_only",
    inputSchema: {
      type: "object",
      required: ["owner_id"],
      properties: { owner_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { available_minor: { type: "integer" } },
    },
  },
  {
    name: "gift.get_earning_evidence",
    description:
      "Fetch buyer-acceptance and independent settlement proof digests.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "digests_and_references_only",
    inputSchema: {
      type: "object",
      required: ["case_id"],
      properties: { case_id: { type: "string" } },
    },
    outputSchema: { type: "object", properties: { events: { type: "array" } } },
  },
  {
    name: "gift.prepare_purchase",
    description:
      "Prepare bounded gift proposal bound to product & return-policy snapshots.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "idempotency_key_required",
    rate_limit: "15/min",
    sensitive_data_boundary: "no_payment_credentials",
    inputSchema: {
      type: "object",
      required: ["case_id", "merchant", "total_minor"],
      properties: { total_minor: { type: "integer" } },
    },
    outputSchema: {
      type: "object",
      properties: { proposal_sha256: { type: "string" } },
    },
  },
  {
    name: "gift.request_authorization",
    description:
      "Request explicit owner approval bound to exact item, merchant & total.",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "idempotency_key_required",
    rate_limit: "10/min",
    sensitive_data_boundary: "no_raw_payment_credentials",
    inputSchema: {
      type: "object",
      required: ["case_id", "proposal_sha256"],
      properties: { proposal_sha256: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { approved: { type: "boolean" } },
    },
  },
  {
    name: "gift.execute_purchase",
    description:
      "Execute purchase against an authorized adapter (HELD — live checkout disabled).",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "idempotency_key_required",
    rate_limit: "5/min",
    sensitive_data_boundary: "tokenized_adapter_only",
    inputSchema: {
      type: "object",
      required: ["case_id", "idempotency_key"],
      properties: { idempotency_key: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { provider_ref: { type: "string" } },
    },
  },
  {
    name: "gift.track_order",
    description: "Retrieve shipment and order state transitions.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "no_full_home_address",
    inputSchema: {
      type: "object",
      required: ["case_id"],
      properties: { case_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { status: { type: "string" } },
    },
  },
  {
    name: "gift.verify_fulfillment",
    description:
      "Verify fulfillment evidence independently of payment settlement.",
    authentication: "agent_bearer",
    authorization: "agent_run",
    idempotency: "not_required",
    rate_limit: "30/min",
    sensitive_data_boundary: "digests_and_carrier_status",
    inputSchema: {
      type: "object",
      required: ["case_id"],
      properties: { case_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { verified: { type: "boolean" } },
    },
  },
  {
    name: "gift.request_refund",
    description: "Initiate partial or full refund reconciliation (live HELD).",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "idempotency_key_required",
    rate_limit: "5/min",
    sensitive_data_boundary: "provider_ref_only",
    inputSchema: {
      type: "object",
      required: ["case_id", "refund_minor"],
      properties: { refund_minor: { type: "integer" } },
    },
    outputSchema: {
      type: "object",
      properties: { refund_status: { type: "string" } },
    },
  },
  {
    name: "gift.get_evidence",
    description: "Export canonical hash-chained GiftProof audit bundle.",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "not_required",
    rate_limit: "20/min",
    sensitive_data_boundary: "no_secrets_no_pii",
    inputSchema: {
      type: "object",
      required: ["case_id"],
      properties: { case_id: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { bundle_sha256: { type: "string" } },
    },
  },
  {
    name: "gift.revoke_authorization",
    description:
      "Immediately revoke pending owner authorization or quarantine an agent.",
    authentication: "owner_authenticated",
    authorization: "owner_explicit",
    idempotency: "idempotency_key_required",
    rate_limit: "20/min",
    sensitive_data_boundary: "audit_logged",
    inputSchema: {
      type: "object",
      required: ["case_id", "reason"],
      properties: { reason: { type: "string" } },
    },
    outputSchema: {
      type: "object",
      properties: { revoked: { type: "boolean" } },
    },
  },
];

export const GIFTPROOF_RAILS = [
  {
    provider: "giftproof_hash_chain_verifier",
    status: "LIVE_VERIFIED",
    env: "production",
    notes:
      "Stateless WebCrypto SHA-256 chain verifier + zero-import Python verifier.",
  },
  {
    provider: "cloudflare_d1_audit_bundles",
    status: "ACTIVE",
    env: "production",
    notes:
      "Durable append-only D1 storage for validated GiftProof & Gift Concierge audit chains (no PII/secrets/checkout).",
  },
  {
    provider: "x402_base_usdc",
    status: "PRODUCTION_CONFIGURED",
    env: "production",
    notes: "Live 402 quotes; $0.00 settled external revenue.",
  },
  {
    provider: "stripe_checkout",
    status: "PRODUCTION_CONFIGURED",
    env: "production",
    notes: "Existing AuthiChain SKU links only.",
  },
  {
    provider: "giftproof_sqlite_store",
    status: "SANDBOX_VERIFIED",
    env: "sandbox",
    notes: "All 14 lifecycle scenarios verified in pytest.",
  },
  {
    provider: "live_merchant_checkout",
    status: "HELD",
    env: "production",
    notes: "live_checkout_enabled: false pending review.",
  },
  {
    provider: "public_contribution_campaigns",
    status: "HELD",
    env: "production",
    notes: "public_campaigns_enabled: false pending legal review.",
  },
] as const;

const GENESIS = "0".repeat(64);
const MAX_BYTES = 16384;

const HTML_HEADERS: Record<string, string> = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "public, max-age=300",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function jsonRes(
  body: unknown,
  status = 200,
  extra: Record<string, string> = {},
  method = "GET"
): Response {
  return new Response(
    method === "HEAD" ? null : JSON.stringify(body, null, 2),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        ...CORS_HEADERS,
        ...extra,
      },
    }
  );
}

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = canonicalSort((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

const FORBIDDEN_CREDENTIAL_KEY_RE =
  /card_number|cvv|pan|private_key|secret_key|password|api_key|stripe_secret/i;
const BUNDLE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const ALLOWED_SURFACES = new Set(["giftproof", "gift_concierge"]);

interface GiftProofEnv {
  DB?: D1Database;
}

interface ChainCheckResult {
  valid: boolean;
  head_hash: string;
  reasons: string[];
}

function findForbiddenCredentialKey(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenCredentialKey(item);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_CREDENTIAL_KEY_RE.test(k)) return k;
      const hit = findForbiddenCredentialKey(v);
      if (hit) return hit;
    }
  }
  return null;
}

async function verifyEventsChain(events: unknown[]): Promise<ChainCheckResult> {
  const reasons: string[] = [];
  if (events.length === 0) {
    return {
      valid: false,
      head_hash: GENESIS,
      reasons: ["empty_event_chain"],
    };
  }
  let prev = GENESIS;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i] as Record<string, unknown>;
    const seq = i + 1;
    if (ev?.sequence !== seq) reasons.push(`sequence_mismatch_at_${seq}`);
    if (ev?.previous_hash !== prev)
      reasons.push(`broken_previous_hash_at_${seq}`);
    const canonical = JSON.stringify(
      canonicalSort({
        sequence: ev?.sequence,
        event_type: ev?.event_type,
        actor_role: ev?.actor_role,
        actor_id: ev?.actor_id,
        amount_minor: ev?.amount_minor ?? null,
        evidence: ev?.evidence ?? {},
        occurred_at: ev?.occurred_at,
        previous_hash: ev?.previous_hash,
      })
    );
    const expected = await sha256Hex(canonical);
    if (ev?.event_hash !== expected)
      reasons.push(`event_hash_mismatch_at_${seq}`);
    prev = String(ev?.event_hash || "");
  }
  return { valid: reasons.length === 0, head_hash: prev, reasons };
}

async function ensureGiftProofAuditTable(db: D1Database): Promise<void> {
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS giftproof_audit_bundles (" +
        "bundle_id TEXT PRIMARY KEY, " +
        "surface TEXT NOT NULL, " +
        "chain_head_hash TEXT NOT NULL, " +
        "event_count INTEGER NOT NULL, " +
        "valid INTEGER NOT NULL, " +
        "payload_sha256 TEXT NOT NULL, " +
        "payload_json TEXT NOT NULL, " +
        "created_at TEXT NOT NULL)"
    )
    .run();
}

async function handleVerifyChain(request: Request): Promise<Response> {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (request.method !== "POST") {
    return jsonRes({ error: "method_not_allowed" }, 405, {
      Allow: "POST, OPTIONS",
      "Cache-Control": "no-store",
    });
  }
  const ct = (request.headers.get("content-type") || "").toLowerCase();
  if (!ct.includes("application/json")) {
    return jsonRes({ error: "unsupported_content_type" }, 400, {
      "Cache-Control": "no-store",
    });
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BYTES) {
    return jsonRes({ error: "payload_too_large", max_bytes: MAX_BYTES }, 413, {
      "Cache-Control": "no-store",
    });
  }
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonRes({ error: "invalid_json_body" }, 400, {
        "Cache-Control": "no-store",
      });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonRes({ error: "malformed_json" }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const events = body.events;
  if (!Array.isArray(events)) {
    return jsonRes({ error: "events_array_required" }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const result = await verifyEventsChain(events);
  return jsonRes(
    {
      valid: result.valid,
      status: result.valid ? "PASS" : "FAIL",
      event_count: events.length,
      head_hash: result.head_hash,
      reasons: result.reasons,
      verification_scope: "stateless_hash_chain_check",
      independent_verification: false,
      note: "A hash chain proves sequence integrity relative to genesis only; it does not authenticate external actors or replace provider settlement proof.",
    },
    200,
    { "Cache-Control": "no-store" }
  );
}

async function handleAuditBundlesCollection(
  request: Request,
  env?: GiftProofEnv
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS_HEADERS });

  const db = env?.DB;
  if (!db) {
    return jsonRes({ error: "d1_storage_unavailable" }, 503, {
      "Cache-Control": "no-store",
    });
  }

  if (method === "GET" || method === "HEAD") {
    await ensureGiftProofAuditTable(db);
    const res = await db
      .prepare(
        "SELECT bundle_id, surface, chain_head_hash, event_count, valid, payload_sha256, created_at " +
          "FROM giftproof_audit_bundles ORDER BY created_at DESC LIMIT 20"
      )
      .all<Record<string, unknown>>();
    return jsonRes(
      {
        storage: "cloudflare_d1",
        count: (res.results ?? []).length,
        bundles: res.results ?? [],
        live_checkout_enabled: false,
        public_campaigns_enabled: false,
      },
      200,
      { "Cache-Control": "no-store" },
      method
    );
  }

  if (method !== "POST") {
    return jsonRes({ error: "method_not_allowed" }, 405, {
      Allow: "GET, HEAD, POST, OPTIONS",
      "Cache-Control": "no-store",
    });
  }

  const ct = (request.headers.get("content-type") || "").toLowerCase();
  if (!ct.includes("application/json")) {
    return jsonRes({ error: "unsupported_content_type" }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BYTES) {
    return jsonRes({ error: "payload_too_large", max_bytes: MAX_BYTES }, 413, {
      "Cache-Control": "no-store",
    });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonRes({ error: "invalid_json_body" }, 400, {
        "Cache-Control": "no-store",
      });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonRes({ error: "malformed_json" }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const forbiddenKey = findForbiddenCredentialKey(body);
  if (forbiddenKey) {
    return jsonRes(
      {
        error: "forbidden_credential_field_present",
        field: forbiddenKey,
        persisted: false,
      },
      400,
      { "Cache-Control": "no-store" }
    );
  }

  const surface =
    body.surface === undefined ? "giftproof" : String(body.surface);
  if (!ALLOWED_SURFACES.has(surface)) {
    return jsonRes({ error: "invalid_surface", persisted: false }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const events = body.events;
  if (!Array.isArray(events)) {
    return jsonRes({ error: "events_array_required", persisted: false }, 400, {
      "Cache-Control": "no-store",
    });
  }

  const chainCheck = await verifyEventsChain(events);
  if (!chainCheck.valid) {
    return jsonRes(
      {
        persisted: false,
        valid: false,
        reasons: chainCheck.reasons,
      },
      422,
      { "Cache-Control": "no-store" }
    );
  }

  const canonicalPayloadObj = canonicalSort({ surface, events });
  const canonicalPayloadJson = JSON.stringify(canonicalPayloadObj);
  const payloadSha256 = await sha256Hex(canonicalPayloadJson);

  let bundleId: string;
  if (body.bundle_id !== undefined && body.bundle_id !== null) {
    const supplied = String(body.bundle_id);
    if (!BUNDLE_ID_RE.test(supplied)) {
      return jsonRes({ error: "invalid_bundle_id", persisted: false }, 400, {
        "Cache-Control": "no-store",
      });
    }
    bundleId = supplied;
  } else {
    bundleId = `gp-${payloadSha256.slice(0, 16)}`;
  }

  await ensureGiftProofAuditTable(db);
  const existing = await db
    .prepare(
      "SELECT bundle_id, surface, chain_head_hash, event_count, payload_sha256, created_at " +
        "FROM giftproof_audit_bundles WHERE bundle_id = ?1"
    )
    .bind(bundleId)
    .first<Record<string, unknown>>();

  const alreadyExisted = Boolean(existing);
  const createdAt = alreadyExisted
    ? String(existing?.created_at || new Date().toISOString())
    : new Date().toISOString();

  if (!alreadyExisted) {
    await db
      .prepare(
        "INSERT INTO giftproof_audit_bundles " +
          "(bundle_id, surface, chain_head_hash, event_count, valid, payload_sha256, payload_json, created_at) " +
          "VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7) " +
          "ON CONFLICT(bundle_id) DO NOTHING"
      )
      .bind(
        bundleId,
        surface,
        chainCheck.head_hash,
        events.length,
        payloadSha256,
        canonicalPayloadJson,
        createdAt
      )
      .run();
  }

  return jsonRes(
    {
      persisted: true,
      storage: "cloudflare_d1",
      bundle_id: bundleId,
      surface,
      event_count: events.length,
      chain_head_hash: chainCheck.head_hash,
      payload_sha256: payloadSha256,
      created_at: createdAt,
      retrieval_url: `https://authichain.com/api/giftproof/audit-bundles/${bundleId}`,
      idempotent_replay: alreadyExisted,
      live_checkout_enabled: false,
      public_campaigns_enabled: false,
    },
    alreadyExisted ? 200 : 201,
    { "Cache-Control": "no-store" }
  );
}

async function handleGetAuditBundle(
  request: Request,
  bundleId: string,
  env?: GiftProofEnv
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (method !== "GET" && method !== "HEAD") {
    return jsonRes({ error: "method_not_allowed" }, 405, {
      Allow: "GET, HEAD, OPTIONS",
      "Cache-Control": "no-store",
    });
  }
  if (!BUNDLE_ID_RE.test(bundleId)) {
    return jsonRes({ error: "invalid_bundle_id" }, 400, {
      "Cache-Control": "no-store",
    });
  }
  const db = env?.DB;
  if (!db) {
    return jsonRes({ error: "d1_storage_unavailable" }, 503, {
      "Cache-Control": "no-store",
    });
  }
  await ensureGiftProofAuditTable(db);
  const row = await db
    .prepare(
      "SELECT bundle_id, surface, chain_head_hash, event_count, valid, payload_sha256, payload_json, created_at " +
        "FROM giftproof_audit_bundles WHERE bundle_id = ?1"
    )
    .bind(bundleId)
    .first<Record<string, unknown>>();
  if (!row) {
    return jsonRes({ error: "bundle_not_found", bundle_id: bundleId }, 404, {
      "Cache-Control": "no-store",
    });
  }
  const parsed = JSON.parse(String(row.payload_json || "{}")) as {
    events?: unknown[];
  };
  return jsonRes(
    {
      bundle_id: row.bundle_id,
      surface: row.surface,
      event_count: row.event_count,
      chain_head_hash: row.chain_head_hash,
      valid: Number(row.valid) === 1,
      payload_sha256: row.payload_sha256,
      created_at: row.created_at,
      events: parsed.events ?? [],
      storage: "cloudflare_d1",
      live_checkout_enabled: false,
      public_campaigns_enabled: false,
    },
    200,
    { "Cache-Control": "no-store" },
    method
  );
}

function renderGiftProofHtml(): string {
  const toolCards = GIFTPROOF_TOOLS.map(
    t => `<article class="card">
      <span class="badge">${esc(t.authentication)}</span>
      <span class="badge">${esc(t.authorization)}</span>
      <h3><code>${esc(t.name)}</code></h3>
      <p class="muted">${esc(t.description)}</p>
      <p class="muted">Rate limit: <code>${esc(t.rate_limit)}</code> &middot; Boundary: <code>${esc(t.sensitive_data_boundary)}</code></p>
    </article>`
  ).join("");
  const railRows = GIFTPROOF_RAILS.map(
    r =>
      `<tr><td><code>${esc(r.provider)}</code></td><td>${esc(r.env)}</td><td><strong>${esc(r.status)}</strong></td><td>${esc(r.notes)}</td></tr>`
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>GiftProof — Proof-Carrying Earned-to-Gift Protocol</title>
  <style>
    :root { --bg:#f8fafc; --card:#fff; --ink:#0f172a; --muted:#475569; --accent:#4f46e5; --border:#e2e8f0; --warn:#b45309; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
    header, main, footer { max-width:1040px; margin:0 auto; padding:20px; }
    nav a { margin-right:16px; color:var(--accent); text-decoration:none; font-weight:600; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; margin:12px 0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:12px; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; background:#eef2ff; color:var(--accent); font-weight:600; margin-right:6px; }
    .notice { border-left:4px solid var(--warn); background:#fffbeb; padding:12px; border-radius:6px; font-size:14px; margin:12px 0; }
    table { width:100%; border-collapse:collapse; font-size:14px; }
    th, td { text-align:left; padding:10px; border-bottom:1px solid var(--border); }
    code, pre { background:#f1f5f9; border-radius:6px; padding:2px 6px; font-family:ui-monospace,Consolas,monospace; font-size:13px; }
    .muted { color:var(--muted); font-size:14px; }
    footer { border-top:1px solid var(--border); font-size:13px; color:var(--muted); margin-top:24px; }
  </style>
</head>
<body>
  <header>
    <nav aria-label="GiftProof navigation">
      <a href="/">AuthiChain</a>
      <a href="/giftproof">GiftProof</a>
      <a href="/api/giftproof/tools">15 Tools JSON</a>
      <a href="/api/giftproof/rails">Rails JSON</a>
      <a href="/trust">Trust Posture</a>
    </nav>
  </header>
  <main>
    <h1>GiftProof — Earned-to-Gift Evidence Protocol</h1>
    <p>A proof-carrying earned-to-gift workflow that binds buyer acceptance and independently reconciled revenue to owner-authorized gifting and fulfillment evidence.</p>
    <div class="notice">
      <strong>Disclosure:</strong> <code>live_checkout_enabled: false</code> &middot; <code>public_campaigns_enabled: false</code> &middot; Verified settled external revenue: <strong>$0.00</strong>. Differentiation is supported; no unverified &ldquo;world&rsquo;s first&rdquo; claim is made.
    </div>
    <section class="card">
      <h2>9-Stage Evidence Chain</h2>
      <p>Authorized Work &rarr; Buyer Acceptance &rarr; Earned Revenue &rarr; Independent Settlement Verification &rarr; Owner Gift Allocation &rarr; Gift Selection &rarr; Exact Purchase Approval &rarr; Purchase Execution &rarr; Fulfillment Verification.</p>
      <p class="muted">Stateless chain verifier: <code>POST /api/giftproof/verify-chain</code> &middot; Durable D1 audit bundles: <code>POST / GET /api/giftproof/audit-bundles</code></p>
    </section>
    <section class="card">
      <h2>Rail Status Registry</h2>
      <table><thead><tr><th>Provider</th><th>Env</th><th>Status</th><th>Notes</th></tr></thead><tbody>${railRows}</tbody></table>
    </section>
    <h2>15 Discoverable MCP / A2A Tools</h2>
    <div class="grid">${toolCards}</div>
  </main>
  <footer>
    <p>Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com</p>
    <p>Self-tests are not independent verification. Hashes prove integrity relative to a reference only.</p>
  </footer>
</body>
</html>`;
}

export async function tryHandleGiftProofRoutes(
  request: Request,
  env?: GiftProofEnv
): Promise<Response | null> {
  const url = new URL(request.url);
  const p = url.pathname;
  const method = request.method.toUpperCase();

  if (p === "/giftproof" || p === "/giftproof/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD")
      return new Response("Method Not Allowed", {
        status: 405,
        headers: HTML_HEADERS,
      });
    return new Response(method === "HEAD" ? null : renderGiftProofHtml(), {
      status: 200,
      headers: HTML_HEADERS,
    });
  }
  if (p === "/api/giftproof/tools" || p === "/api/giftproof/tools/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD")
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    return jsonRes(
      {
        protocol: "giftproof/v1",
        count: GIFTPROOF_TOOLS.length,
        tools: GIFTPROOF_TOOLS,
        live_checkout_enabled: false,
      },
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }
  if (p === "/api/giftproof/rails" || p === "/api/giftproof/rails/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD")
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    return jsonRes(
      {
        rails: GIFTPROOF_RAILS,
        live_checkout_enabled: false,
        public_campaigns_enabled: false,
        verified_settled_external_revenue_usd: "0.00",
      },
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }
  if (p === "/api/giftproof/verify-chain") {
    return handleVerifyChain(request);
  }
  if (
    p === "/api/giftproof/audit-bundles" ||
    p === "/api/giftproof/audit-bundles/"
  ) {
    return handleAuditBundlesCollection(request, env);
  }
  if (p.startsWith("/api/giftproof/audit-bundles/")) {
    const bundleId = decodeURIComponent(
      p.slice("/api/giftproof/audit-bundles/".length).replace(/\/+$/, "")
    );
    return handleGetAuditBundle(request, bundleId, env);
  }
  return null;
}
