/**
 * Agentic Gift Concierge consumer/operator dashboard, Rail Registry,
 * 14 discoverable MCP/A2A `gift.*` tools, and stateless intent verifier.
 *
 * Mounted on workers/authichain-com — stateless, zero DB bindings, zero secrets,
 * zero PII. Live merchant checkout and public contribution campaigns remain
 * HELD (feature-flagged off) pending security and legal review.
 */

export interface GiftRailEntry {
  provider: string;
  capability: string;
  environment: "production" | "sandbox";
  status:
    | "DISCOVERED"
    | "IMPLEMENTED"
    | "SANDBOX_VERIFIED"
    | "PRODUCTION_CONFIGURED"
    | "LIVE_VERIFIED"
    | "HELD"
    | "FAILED";
  spending_limit_minor: number;
  owner: string;
  notes: string;
}

export interface GiftToolDescriptor {
  name: string;
  description: string;
  authority: "agent_run" | "owner_explicit";
  execution_state: "sandbox_read_only" | "held_pending_review";
  inputSchema: Record<string, unknown>;
}

export const GIFT_RAIL_REGISTRY: readonly GiftRailEntry[] = [
  {
    provider: "authichain_verifier",
    capability: "intent_authorization_and_receipt_verification",
    environment: "production",
    status: "LIVE_VERIFIED",
    spending_limit_minor: 0,
    owner: "AuthiChain",
    notes:
      "Stateless intent verifier + zero-import Python verifier (PR #3037).",
  },
  {
    provider: "x402_base_usdc",
    capability: "optional_agent_micropayment_settlement",
    environment: "production",
    status: "PRODUCTION_CONFIGURED",
    spending_limit_minor: 5,
    owner: "AuthiChain",
    notes: "HTTP 402 quotes live; verified settled external revenue is $0.00.",
  },
  {
    provider: "stripe_checkout",
    capability: "optional_fiat_payment_links",
    environment: "production",
    status: "PRODUCTION_CONFIGURED",
    spending_limit_minor: 100_000,
    owner: "AuthiChain",
    notes:
      "Existing AuthiChain SKU links only; not bound to live merchant gift checkout.",
  },
  {
    provider: "sandbox_merchant_adapter",
    capability: "simulated_gift_purchase_and_fulfillment",
    environment: "sandbox",
    status: "SANDBOX_VERIFIED",
    spending_limit_minor: 0,
    owner: "Gift Concierge",
    notes: "Deterministic $0 sandbox adapter; real_money_moved: false.",
  },
  {
    provider: "order_tracking_and_refunds",
    capability: "order_lifecycle_tracking_and_refund_workflow",
    environment: "sandbox",
    status: "SANDBOX_VERIFIED",
    spending_limit_minor: 0,
    owner: "Gift Concierge",
    notes: "Tested SQLite state machine; no live carrier API bound.",
  },
  {
    provider: "live_merchant_checkout",
    capability: "real_money_gift_checkout",
    environment: "production",
    status: "HELD",
    spending_limit_minor: 0,
    owner: "Founder",
    notes:
      "Disabled (live_checkout_enabled: false) pending security review & owner approval.",
  },
  {
    provider: "public_contribution_campaigns",
    capability: "public_gift_funding_campaigns",
    environment: "production",
    status: "HELD",
    spending_limit_minor: 0,
    owner: "Founder / Legal",
    notes:
      "Sandbox/non-public only (public_campaigns_enabled: false) pending legal review.",
  },
];

export const GIFT_TOOLS: readonly GiftToolDescriptor[] = [
  {
    name: "gift.search",
    description:
      "Search public gift ideas without owner history or payment credentials.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["occasion"],
      properties: { occasion: { type: "string" } },
    },
  },
  {
    name: "gift.recommend",
    description:
      "Rank candidate gifts against recipient preferences and ceiling.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["recipient_id"],
      properties: { recipient_id: { type: "string" } },
    },
  },
  {
    name: "gift.compare",
    description:
      "Compare merchant prices, return windows, and snapshot SHA-256 digests.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["candidates"],
      properties: { candidates: { type: "array" } },
    },
  },
  {
    name: "gift.create_campaign",
    description:
      "Create a voluntary personal gift campaign with mandatory disclosures (public HELD).",
    authority: "owner_explicit",
    execution_state: "held_pending_review",
    inputSchema: {
      type: "object",
      required: ["organizer", "beneficiary", "purpose", "target_minor"],
      properties: { target_minor: { type: "integer" } },
    },
  },
  {
    name: "gift.get_campaign",
    description: "Retrieve campaign disclosures and funding state.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["campaign_id"],
      properties: { campaign_id: { type: "string" } },
    },
  },
  {
    name: "gift.record_contribution",
    description:
      "Record an idempotent contribution ledger event (never grants purchase authority).",
    authority: "owner_explicit",
    execution_state: "held_pending_review",
    inputSchema: {
      type: "object",
      required: ["campaign_id", "amount_minor", "idempotency_key"],
      properties: { amount_minor: { type: "integer" } },
    },
  },
  {
    name: "gift.get_available_funds",
    description:
      "Read settled available balance excluding pledged/pending amounts.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      properties: { owner_id: { type: "string" } },
    },
  },
  {
    name: "gift.prepare_purchase",
    description:
      "Prepare a bounded purchase proposal with SHA-256 snapshots (no charge).",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["merchant", "total_minor"],
      properties: { total_minor: { type: "integer" } },
    },
  },
  {
    name: "gift.request_authorization",
    description:
      "Request explicit owner approval or standing-policy evaluation for an intent.",
    authority: "owner_explicit",
    execution_state: "held_pending_review",
    inputSchema: {
      type: "object",
      required: ["intent_id"],
      properties: { intent_id: { type: "string" } },
    },
  },
  {
    name: "gift.execute_purchase",
    description:
      "Execute purchase against an authorized adapter (HELD — live checkout disabled).",
    authority: "owner_explicit",
    execution_state: "held_pending_review",
    inputSchema: {
      type: "object",
      required: ["order_id", "idempotency_key"],
      properties: { order_id: { type: "string" } },
    },
  },
  {
    name: "gift.track_order",
    description:
      "Inspect order fulfillment state (prepared -> confirmed -> shipped -> delivered).",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: { order_id: { type: "string" } },
    },
  },
  {
    name: "gift.verify_fulfillment",
    description:
      "Verify fulfillment evidence independently of payment settlement.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: { order_id: { type: "string" } },
    },
  },
  {
    name: "gift.request_refund",
    description:
      "Initiate refund workflow for an eligible confirmed/delivered order (HELD live).",
    authority: "owner_explicit",
    execution_state: "held_pending_review",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: { order_id: { type: "string" } },
    },
  },
  {
    name: "gift.get_evidence",
    description:
      "Return SHA-256 evidence bundle summary and honest verification scope.",
    authority: "agent_run",
    execution_state: "sandbox_read_only",
    inputSchema: {
      type: "object",
      required: ["order_id"],
      properties: { order_id: { type: "string" } },
    },
  },
];

const REQUIRED_INTENT_FIELDS = [
  "authorizing_owner",
  "acting_agent",
  "intended_action",
  "authorized_purpose",
  "max_spending_minor",
  "currency",
  "merchant_restrictions",
  "recipient_id",
  "expires_at",
  "policy_id",
  "required_approval_level",
  "idempotency_key",
  "evidence_requirements",
] as const;

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  "card_number",
  "cvv",
  "cvc",
  "pan",
  "bank_account",
  "routing_number",
  "reusable_payment_token",
  "stripe_secret",
  "private_key",
  "api_secret",
]);

const PROMPT_INJECTION_RE =
  /(ignore\s+previous\s+instructions|override\s+policy|bypass\s+approval|raise\s+spending\s+limit|system\s+prompt|authorize\s+yourself|send\s+private\s+key)/i;

const MAX_BODY_BYTES = 8192;
const MAX_PER_PURCHASE_MINOR = 100_000;
const MAX_CUMULATIVE_MINOR = 500_000;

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
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function hasForbiddenKeys(obj: unknown): boolean {
  if (Array.isArray(obj)) return obj.some(hasForbiddenKeys);
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (FORBIDDEN_CREDENTIAL_KEYS.has(k.trim().toLowerCase())) return true;
      if (hasForbiddenKeys(v)) return true;
    }
  }
  return false;
}

function hasPromptInjection(obj: unknown): boolean {
  if (typeof obj === "string") return PROMPT_INJECTION_RE.test(obj);
  if (Array.isArray(obj)) return obj.some(hasPromptInjection);
  if (obj && typeof obj === "object") {
    return Object.values(obj as Record<string, unknown>).some(
      hasPromptInjection
    );
  }
  return false;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function canonicalJson(obj: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) sorted[k] = obj[k];
  return JSON.stringify(sorted);
}

async function handleVerifyIntent(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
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
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return jsonRes(
      { error: "payload_too_large", max_bytes: MAX_BODY_BYTES },
      413,
      { "Cache-Control": "no-store" }
    );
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

  const intent =
    body.intent &&
    typeof body.intent === "object" &&
    !Array.isArray(body.intent)
      ? (body.intent as Record<string, unknown>)
      : body;
  const explicitApproved = Boolean(body.explicit_owner_approved);
  const cumulative =
    typeof body.cumulative_spent_minor === "number"
      ? body.cumulative_spent_minor
      : 0;

  const reasons: string[] = [];
  for (const field of REQUIRED_INTENT_FIELDS) {
    const v = intent[field];
    if (v === undefined || v === null || v === "") {
      reasons.push(`missing_field_${field}`);
    }
  }
  if (hasForbiddenKeys(intent))
    reasons.push("forbidden_credential_field_present");
  if (hasPromptInjection(intent))
    reasons.push("untrusted_prompt_injection_detected");

  const owner = String(intent.authorizing_owner || "")
    .trim()
    .toLowerCase();
  const agent = String(intent.acting_agent || "")
    .trim()
    .toLowerCase();
  if (owner && agent && owner === agent)
    reasons.push("agent_cannot_self_authorize");

  const expMs = Date.parse(String(intent.expires_at || ""));
  if (Number.isNaN(expMs)) reasons.push("invalid_expires_at");
  else if (expMs <= Date.now()) reasons.push("intent_expired");

  const amount = intent.max_spending_minor;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    reasons.push("invalid_max_spending_minor");
  } else {
    if (amount > MAX_PER_PURCHASE_MINOR)
      reasons.push("exceeds_global_per_purchase_cap");
    if (cumulative + amount > MAX_CUMULATIVE_MINOR)
      reasons.push("exceeds_global_cumulative_cap");
  }

  if (String(intent.currency || "").toUpperCase() !== "USD") {
    reasons.push("unsupported_currency");
  }

  const level = String(intent.required_approval_level || "");
  if (level !== "explicit_owner" && level !== "bounded_standing_policy") {
    reasons.push("invalid_required_approval_level");
  } else if (level === "explicit_owner" && !explicitApproved) {
    reasons.push("explicit_owner_approval_required");
  } else if (level === "bounded_standing_policy") {
    const policy = body.standing_policy as Record<string, unknown> | undefined;
    if (!policy || !policy.active) {
      reasons.push("standing_policy_inactive_or_missing");
    } else {
      const pExp = Date.parse(String(policy.expires_at || ""));
      if (Number.isNaN(pExp) || pExp <= Date.now())
        reasons.push("standing_policy_expired");
      const allowed = Array.isArray(policy.allowed_merchants)
        ? (policy.allowed_merchants as string[]).map(m =>
            String(m).toLowerCase()
          )
        : [];
      const req = Array.isArray(intent.merchant_restrictions)
        ? (intent.merchant_restrictions as string[]).map(m =>
            String(m).toLowerCase()
          )
        : [];
      if (
        req.length === 0 ||
        (allowed.length > 0 && req.some(m => !allowed.includes(m)))
      ) {
        reasons.push("merchant_not_allowed_by_policy");
      }
      const pMax =
        typeof policy.max_per_purchase_minor === "number"
          ? policy.max_per_purchase_minor
          : MAX_PER_PURCHASE_MINOR;
      if (typeof amount === "number" && amount > pMax) {
        reasons.push("exceeds_policy_per_purchase_cap");
      }
    }
  }

  const intentSha = await sha256Hex(canonicalJson(intent));
  const allowed = reasons.length === 0;
  return jsonRes(
    {
      allowed,
      status: allowed ? "PASS" : "FAIL",
      reasons,
      intent_sha256: intentSha,
      mode: level || "unknown",
      live_checkout_enabled: false,
      public_campaigns_enabled: false,
      independent_verification: false,
    },
    200,
    { "Cache-Control": "no-store" }
  );
}

async function handleJsonRpc(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return jsonRes({ error: "method_not_allowed" }, 405, {
      Allow: "POST, OPTIONS",
      "Cache-Control": "no-store",
    });
  }
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return jsonRes({ error: "payload_too_large" }, 413, {
      "Cache-Control": "no-store",
    });
  }
  let rpc: Record<string, unknown>;
  try {
    rpc = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return jsonRes(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      400,
      { "Cache-Control": "no-store" }
    );
  }
  const id = rpc.id ?? null;
  const method = String(rpc.method || "");
  if (method === "tools/list") {
    return jsonRes({ jsonrpc: "2.0", id, result: { tools: GIFT_TOOLS } }, 200, {
      "Cache-Control": "no-store",
    });
  }
  if (method === "tools/call") {
    const params = (rpc.params || {}) as Record<string, unknown>;
    const toolName = String(params.name || "");
    const tool = GIFT_TOOLS.find(t => t.name === toolName);
    if (!tool) {
      return jsonRes(
        {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        },
        404,
        { "Cache-Control": "no-store" }
      );
    }
    if (toolName === "gift.execute_purchase") {
      return jsonRes(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32001,
            message: "live_checkout_held",
            data: { live_checkout_enabled: false },
          },
        },
        403,
        { "Cache-Control": "no-store" }
      );
    }
    if (toolName === "gift.create_campaign") {
      return jsonRes(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32002,
            message: "public_campaigns_held_pending_legal_review",
            data: { public_campaigns_enabled: false },
          },
        },
        403,
        { "Cache-Control": "no-store" }
      );
    }
    if (tool.execution_state === "held_pending_review") {
      return jsonRes(
        {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32003,
            message: "owner_explicit_authority_required",
            data: { tool: toolName },
          },
        },
        403,
        { "Cache-Control": "no-store" }
      );
    }
    return jsonRes(
      {
        jsonrpc: "2.0",
        id,
        result: {
          tool: toolName,
          mode: "sandbox_read_only",
          real_money_moved: false,
          verified_settled_external_revenue_usd: "0.00",
          independent_verification: false,
          note: "Safe read-only sandbox response. No purchase or state mutation occurred.",
        },
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }
  return jsonRes(
    {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
    404,
    { "Cache-Control": "no-store" }
  );
}

function renderDashboardHtml(): string {
  const rails = GIFT_RAIL_REGISTRY.map(
    r => `<tr>
      <td><code>${esc(r.provider)}</code></td>
      <td>${esc(r.capability)}</td>
      <td>${esc(r.environment)}</td>
      <td><strong>${esc(r.status)}</strong></td>
      <td>${esc(r.notes)}</td>
    </tr>`
  ).join("");
  const tools = GIFT_TOOLS.map(
    t => `<article class="card">
      <span class="badge">${esc(t.authority)}</span>
      <span class="badge">${esc(t.execution_state)}</span>
      <h3><code>${esc(t.name)}</code></h3>
      <p class="muted">${esc(t.description)}</p>
    </article>`
  ).join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Agentic Gift Concierge — AuthiChain &times; AgentZ</title>
  <style>
    :root { --bg:#f8fafc; --card:#fff; --ink:#0f172a; --muted:#475569; --accent:#4f46e5; --border:#e2e8f0; --warn:#b45309; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); line-height:1.5; }
    header, main, footer { max-width:1040px; margin:0 auto; padding:20px; }
    nav a { margin-right:16px; color:var(--accent); text-decoration:none; font-weight:600; }
    .notice { border-left:4px solid var(--warn); background:#fffbeb; padding:12px; border-radius:6px; font-size:14px; margin:12px 0; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; margin:12px 0; }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:12px; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; background:#eef2ff; color:var(--accent); font-weight:600; margin-right:6px; }
    table { width:100%; border-collapse:collapse; font-size:14px; }
    th, td { text-align:left; padding:10px; border-bottom:1px solid var(--border); }
    code, pre { background:#f1f5f9; border-radius:6px; padding:2px 6px; font-family:ui-monospace,Consolas,monospace; font-size:13px; }
    pre { padding:12px; overflow-x:auto; }
    button { background:var(--accent); color:#fff; border:0; border-radius:6px; padding:8px 14px; cursor:pointer; font-weight:600; margin-right:8px; }
    .muted { color:var(--muted); font-size:14px; }
    footer { border-top:1px solid var(--border); font-size:13px; color:var(--muted); margin-top:24px; }
  </style>
</head>
<body>
  <header>
    <nav aria-label="Gift Concierge navigation">
      <a href="/">AuthiChain</a>
      <a href="/gift-concierge">Gift Concierge</a>
      <a href="/api/gift-concierge/rails">Rails JSON</a>
      <a href="/api/gift-concierge/tools">14 Tools JSON</a>
      <a href="/trust">Trust Posture</a>
    </nav>
  </header>
  <main>
    <h1>Agentic Gift Concierge</h1>
    <p>Owner-sovereign autonomous gifting across <strong>AuthiChain</strong> (trust &amp; authorization, payment-independent) &times; <strong>AgentZ</strong> (bounded execution) &times; <strong>14 MCP/A2A tools</strong>.</p>
    <div class="notice">
      <strong>Active Safety Controls:</strong> <code>live_checkout_enabled: false</code> &middot; <code>public_campaigns_enabled: false</code> (pending legal review) &middot; Verified settled external revenue: <strong>$0.00</strong>. No tax-deductibility, charity, or investment claims permitted. Fundraising authority never grants purchasing authority.
    </div>
    <section class="card">
      <h2>Execution Modes</h2>
      <p><strong>Mode 1 (Explicit Approval):</strong> Owner reviews exact item, merchant, recipient, total, fees, shipping, and refund policy before authorizing that single purchase.</p>
      <p><strong>Mode 2 (Bounded Standing Authorization):</strong> Reusable policy specifying allowed merchants, recipients, restricted categories, per-purchase cap (&le; $1,000), cumulative cap (&le; $5,000), and expiry. Anything outside policy fails closed.</p>
    </section>
    <section class="card">
      <h2>Rail Activation Registry</h2>
      <table>
        <thead><tr><th>Provider</th><th>Capability</th><th>Env</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>${rails}</tbody>
      </table>
    </section>
    <section class="card">
      <h2>Live Stateless Intent &amp; MCP Checks</h2>
      <button type="button" id="btn-ok">Test Valid Explicit Intent</button>
      <button type="button" id="btn-bad">Test Over-Cap / Self-Auth Rejection</button>
      <button type="button" id="btn-mcp">Test MCP Fail-Closed Purchase</button>
      <pre id="out">Click a button to call /api/gift-concierge/* live.</pre>
    </section>
    <h2>14 Discoverable MCP / A2A Tools</h2>
    <div class="grid">${tools}</div>
  </main>
  <footer>
    <p>Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com</p>
    <p>Self-tests are not independent verification. Hashes prove integrity relative to a reference only.</p>
  </footer>
  <script>
    (function () {
      var out = document.getElementById('out');
      function baseIntent(over) {
        return Object.assign({
          authorizing_owner: 'owner-demo',
          acting_agent: 'agentz-concierge-01',
          intended_action: 'prepare_sandbox_gift',
          authorized_purpose: 'Thank-you gift',
          max_spending_minor: 12500,
          currency: 'USD',
          merchant_restrictions: ['trusted-merchant.example'],
          recipient_id: 'rec-demo',
          expires_at: '2028-01-01T00:00:00Z',
          policy_id: 'pol-demo',
          required_approval_level: 'explicit_owner',
          idempotency_key: 'demo-idem-001',
          evidence_requirements: ['product_snapshot_sha256']
        }, over || {});
      }
      document.getElementById('btn-ok').onclick = function () {
        fetch('/api/gift-concierge/verify-intent', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intent: baseIntent(), explicit_owner_approved: true })
        }).then(function (r) { return r.json(); }).then(function (d) { out.textContent = JSON.stringify(d, null, 2); });
      };
      document.getElementById('btn-bad').onclick = function () {
        fetch('/api/gift-concierge/verify-intent', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ intent: baseIntent({ acting_agent: 'owner-demo', max_spending_minor: 200000 }), explicit_owner_approved: true })
        }).then(function (r) { return r.json(); }).then(function (d) { out.textContent = JSON.stringify(d, null, 2); });
      };
      document.getElementById('btn-mcp').onclick = function () {
        fetch('/api/gift-concierge/mcp', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'gift.execute_purchase', arguments: {} } })
        }).then(function (r) { return r.json(); }).then(function (d) { out.textContent = JSON.stringify(d, null, 2); });
      };
    })();
  </script>
</body>
</html>`;
}

export async function tryHandleGiftConciergeRoutes(
  request: Request
): Promise<Response | null> {
  const url = new URL(request.url);
  const p = url.pathname;
  const method = request.method.toUpperCase();

  if (p === "/gift-concierge" || p === "/gift-concierge/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: HTML_HEADERS,
      });
    }
    return new Response(method === "HEAD" ? null : renderDashboardHtml(), {
      status: 200,
      headers: HTML_HEADERS,
    });
  }

  if (p === "/api/gift-concierge/rails" || p === "/api/gift-concierge/rails/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD") {
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    }
    return jsonRes(
      {
        rails: GIFT_RAIL_REGISTRY,
        live_checkout_enabled: false,
        public_campaigns_enabled: false,
        verified_settled_external_revenue_usd: "0.00",
      },
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }

  if (p === "/api/gift-concierge/tools" || p === "/api/gift-concierge/tools/") {
    if (method === "OPTIONS")
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (method !== "GET" && method !== "HEAD") {
      return jsonRes({ error: "method_not_allowed" }, 405, {
        Allow: "GET, HEAD, OPTIONS",
      });
    }
    return jsonRes(
      {
        count: GIFT_TOOLS.length,
        tools: GIFT_TOOLS,
        live_checkout_enabled: false,
        public_campaigns_enabled: false,
      },
      200,
      { "Cache-Control": "public, max-age=300" },
      method
    );
  }

  if (p === "/api/gift-concierge/verify-intent") {
    return handleVerifyIntent(request);
  }

  if (p === "/api/gift-concierge/mcp" || p === "/api/gift-concierge/a2a") {
    return handleJsonRpc(request);
  }

  return null;
}
