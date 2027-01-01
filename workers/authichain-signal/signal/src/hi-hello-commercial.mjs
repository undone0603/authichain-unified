import { sanitizeEchoNonce } from './agent-hello.mjs';

export const HI_HELLO_VERSION = '1.0.0';
export const HI_HELLO_PATH = '/.well-known/hi-hello.json';
export const HI_HELLO_SCHEMA_ID = 'https://authichain.com/schemas/hi-hello-scorecard-v1.json';

export const HI_HELLO_RESPONSE_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
});

export const DEFECT_CATALOG = Object.freeze({
  missing_native_hello: Object.freeze({
    id: 'missing_native_hello',
    deduction: 30,
    severity: 'high',
    summary: 'Missing native GET/OPTIONS /.well-known/agent-hello (l0/1.0) endpoint.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/agent-hello',
    remediation_hint: 'Serve l0/1.0 JSON at /.well-known/agent-hello with Cache-Control: no-store and sanitized echo.',
  }),
  cors_preflight_blocker: Object.freeze({
    id: 'cors_preflight_blocker',
    deduction: 25,
    severity: 'high',
    summary: 'OPTIONS preflight fails or omits Access-Control-Allow-Origin: * on discovery routes.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/cors-preflight',
    remediation_hint: 'Return HTTP 204 on OPTIONS with Access-Control-Allow-Origin: * and GET, HEAD, OPTIONS.',
  }),
  x402_bazaar_missing: Object.freeze({
    id: 'x402_bazaar_missing',
    deduction: 20,
    severity: 'medium',
    summary: 'x402 catalog omits extensions.bazaar.discoverable: true.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/x402-bazaar',
    remediation_hint: 'Add extensions: { bazaar: { discoverable: true } } to /.well-known/x402 catalog responses.',
  }),
  a2a_runtime_error: Object.freeze({
    id: 'a2a_runtime_error',
    deduction: 15,
    severity: 'high',
    summary: 'A2A message/send endpoint returns runtime error or worker crash.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/a2a-error-guard',
    remediation_hint: 'Wrap POST /a2a/v1 handler with deterministic JSON-RPC 2.0 error responses and health checks.',
  }),
  rate_limit_outage: Object.freeze({
    id: 'rate_limit_outage',
    deduction: 15,
    severity: 'high',
    summary: 'Discovery endpoint returns sustained HTTP 429 rate-limit responses.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/discovery-rate-limit',
    remediation_hint: 'Allow lightweight read-only GET/OPTIONS checks on well-known discovery paths.',
  }),
  get_discovery_missing: Object.freeze({
    id: 'get_discovery_missing',
    deduction: 10,
    severity: 'medium',
    summary: 'Missing read-only GET discovery metadata or agent card.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/get-discovery',
    remediation_hint: 'Publish read-only JSON status at /.well-known/agent-card.json.',
  }),
  x402_version_legacy: Object.freeze({
    id: 'x402_version_legacy',
    deduction: 10,
    severity: 'low',
    summary: 'Payment metadata advertises x402 v1 rather than x402 v2.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/x402-v2',
    remediation_hint: 'Upgrade /.well-known/x402 metadata to x402 v2 on eip155:8453 Base USDC.',
  }),
  missing_no_store_cache: Object.freeze({
    id: 'missing_no_store_cache',
    deduction: 5,
    severity: 'low',
    summary: 'Handshake response omits Cache-Control: no-store.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/cache-no-store',
    remediation_hint: 'Set Cache-Control: no-store on dynamic handshake and scorecard responses.',
  }),
  missing_nonce_echo: Object.freeze({
    id: 'missing_nonce_echo',
    deduction: 5,
    severity: 'low',
    summary: 'Handshake endpoint does not echo sanitized ?echo= nonce.',
    snippet_pointer: 'https://authichain.com/docs/hi-hello/snippets/echo-nonce',
    remediation_hint: 'Echo sanitized alphanumeric ?echo= values capped at 128 characters.',
  }),
});

export const HI_HELLO_OFFER_LADDER = Object.freeze([
  Object.freeze({
    tier_id: 'free_summary_check',
    label: 'Public Summary Check',
    price_usd: 0,
    currency: 'USD',
    settlement: 'none',
    binding: false,
    endpoint: 'https://authichain.com/.well-known/agent-hello',
    dry_run_endpoint: 'https://authichain.com/api/x402?dry_run=true',
    deliverable: 'Read-only l0/1.0 handshake summary and top readiness status.',
  }),
  Object.freeze({
    tier_id: 'x402_machine_scorecard',
    label: 'Full Machine Scorecard',
    price_usd: 0.05,
    currency: 'USDC',
    network: 'eip155:8453',
    settlement: 'x402_v2_base_usdc',
    binding: false,
    endpoint: 'https://authichain.com/.well-known/hi-hello.json',
    deliverable: 'Deterministic 0-100 JSON scorecard, A-F grade, exact defect IDs, and snippet pointers.',
  }),
  Object.freeze({
    tier_id: 'grade_a_remediation_kit',
    label: 'Grade-A Remediation Kit',
    price_usd: 250,
    currency: 'USD',
    settlement: 'invoice_or_base_usdc',
    sla_business_days: 3,
    recheck_window_days: 14,
    credited_toward_tier: 'implementation_pilot',
    binding: false,
    deliverable: 'Drop-in route, header, and JSON fixes to lift A2A/MCP/x402 readiness to Grade A plus 14-day re-check.',
  }),
  Object.freeze({
    tier_id: 'implementation_pilot',
    label: 'Implementation Pilot',
    price_usd: 1500,
    credit_applied_usd: 250,
    net_after_kit_credit_usd: 1250,
    currency: 'USD',
    settlement: 'invoice_or_base_usdc',
    binding: false,
    deliverable: 'Hands-on Grade-A rollout, signed receipt verification, and interop testing ($250 kit 100% credited).',
  }),
]);

export const HI_HELLO_SCORECARD_JSON_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: HI_HELLO_SCHEMA_ID,
  title: 'HI Hello Commercial Scorecard & Offer Envelope',
  type: 'object',
  additionalProperties: false,
  required: [
    'schema_version',
    'target_host',
    'score',
    'grade',
    'defects',
    'offer_ladder',
    'recommended_tier',
    'binding',
    'spend_authorized_usd',
    'privacy',
    'nonce_echo',
    'checked_at',
  ],
  properties: {
    schema_version: { const: HI_HELLO_VERSION },
    target_host: { type: ['string', 'null'] },
    score: { type: 'integer', minimum: 0, maximum: 100 },
    grade: { enum: ['A', 'B', 'C', 'D', 'F'] },
    defects: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'deduction', 'severity', 'summary', 'snippet_pointer', 'remediation_hint'],
        properties: {
          id: { type: 'string' },
          deduction: { type: 'integer', minimum: 0, maximum: 100 },
          severity: { enum: ['high', 'medium', 'low'] },
          summary: { type: 'string' },
          snippet_pointer: { type: 'string' },
          remediation_hint: { type: 'string' },
        },
      },
    },
    offer_ladder: { type: 'array' },
    recommended_tier: {
      enum: ['free_summary_check', 'x402_machine_scorecard', 'grade_a_remediation_kit', 'implementation_pilot'],
    },
    binding: { const: false },
    spend_authorized_usd: { const: 0 },
    privacy: {
      type: 'object',
      additionalProperties: false,
      required: ['cache_control', 'pii_stored'],
      properties: {
        cache_control: { const: 'no-store' },
        pii_stored: { const: false },
      },
    },
    nonce_echo: { type: ['string', 'null'] },
    checked_at: { type: ['string', 'null'] },
  },
});

export const HI_HELLO_MCP_TOOL = Object.freeze({
  name: 'hi_hello_scorecard',
  title: 'HI Hello Readiness Scorecard',
  description:
    'Returns a deterministic 0-100 readiness score, A-F grade, exact defect IDs, drop-in snippet pointers, and a non-binding offer ladder for an agent endpoint.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['target'],
    properties: {
      target: {
        type: 'string',
        description: 'Public hostname of the agent endpoint (for example, api.example.com).',
      },
      defects: {
        type: 'array',
        items: { type: 'string', enum: Object.keys(DEFECT_CATALOG) },
        description: 'Observed canonical defect IDs for deterministic grading.',
      },
      echo: {
        type: 'string',
        description: 'Optional alphanumeric nonce echoed back after sanitization.',
      },
    },
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
});

export const HI_HELLO_A2A_SKILL = Object.freeze({
  id: 'hi-hello-readiness-scorecard',
  name: 'HI Hello Readiness Scorecard',
  description:
    'Grades A2A, MCP, and x402 discovery readiness on a deterministic 0-100 (A-F) scale with defect IDs, snippet pointers, and a non-binding remediation ladder.',
  tags: ['a2a', 'mcp', 'x402', 'l0-hello', 'readiness', 'scorecard'],
  examples: [
    'Return the HI Hello readiness scorecard and defect pointers for example.com.',
    'Generate a non-binding Grade-A remediation kit offer envelope for an A2A host.',
  ],
  inputModes: ['application/json', 'text/plain'],
  outputModes: ['application/json'],
});

export function scoreToGrade(score) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  if (clamped >= 90) return 'A';
  if (clamped >= 80) return 'B';
  if (clamped >= 65) return 'C';
  if (clamped >= 40) return 'D';
  return 'F';
}

export function sanitizeTargetHost(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;
  // Drop scheme if provided, then strip path/query/fragment/userinfo to prevent PII leakage.
  value = value.replace(/^https?:\/\//i, '');
  value = value.split(/[/?#]/)[0] || '';
  if (value.includes('@')) {
    const parts = value.split('@');
    value = parts[parts.length - 1] || '';
  }
  value = value.split(':')[0] || '';
  value = value.toLowerCase().replace(/[^a-z0-9.-]/g, '').replace(/^\.+|\.+$/g, '');
  if (!value || !value.includes('.')) return null;
  return value.slice(0, 128);
}

export function recommendOfferTier(score) {
  if (score >= 90) return 'free_summary_check';
  return 'grade_a_remediation_kit';
}

export function buildHiHelloScorecard({
  target = null,
  defects = [],
  echo = null,
  checkedAt = null,
} = {}) {
  const targetHost = sanitizeTargetHost(target);
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(defects) ? defects : [])
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => Object.prototype.hasOwnProperty.call(DEFECT_CATALOG, id)),
    ),
  ).sort();

  const resolvedDefects = uniqueIds.map((id) => ({ ...DEFECT_CATALOG[id] }));
  const totalDeduction = resolvedDefects.reduce((sum, item) => sum + item.deduction, 0);
  const score = Math.max(0, 100 - totalDeduction);
  const grade = scoreToGrade(score);

  return {
    schema_version: HI_HELLO_VERSION,
    target_host: targetHost,
    score,
    grade,
    defects: resolvedDefects,
    offer_ladder: HI_HELLO_OFFER_LADDER,
    recommended_tier: recommendOfferTier(score),
    binding: false,
    spend_authorized_usd: 0,
    privacy: {
      cache_control: 'no-store',
      pii_stored: false,
    },
    nonce_echo: sanitizeEchoNonce(echo),
    checked_at: typeof checkedAt === 'string' ? checkedAt.slice(0, 64) : null,
  };
}

export function buildHiHelloManifest() {
  return {
    service: 'HI Hello',
    package: '@authichain/hi-hello',
    version: HI_HELLO_VERSION,
    protocol: 'l0/1.0',
    read_only: true,
    binding: false,
    spend_authorized_usd: 0,
    schema_id: HI_HELLO_SCHEMA_ID,
    mcp_tool: HI_HELLO_MCP_TOOL,
    a2a_skill: HI_HELLO_A2A_SKILL,
    offer_ladder: HI_HELLO_OFFER_LADDER,
    privacy: {
      cache_control: 'no-store',
      pii_stored: false,
    },
  };
}

export function buildA2aRemediationOffer({
  targetHost,
  defects = [],
  projectedScore = 95,
  projectedGrade = 'A',
  messageId = 'hi-hello-offer-001',
} = {}) {
  const scorecard = buildHiHelloScorecard({ target: targetHost, defects });
  const defectIds = scorecard.defects.map((d) => d.id);
  const textSummary =
    `Non-binding HI Hello readiness note for ${scorecard.target_host || 'your endpoint'}: ` +
    `current ${scorecard.score}/100 (${scorecard.grade}) -> target ${projectedScore}/100 (${projectedGrade}). ` +
    `Defects: ${defectIds.join(', ') || 'none'}. ` +
    `Optional ladder: $0 public summary check, $0.05 Base USDC x402 full scorecard, ` +
    `$250 fixed-scope Grade-A Remediation Kit (3-business-day SLA, 14-day re-check, 100% credited toward $1,500 pilot). ` +
    `No spend authorized (spend_authorized_usd: 0).`;

  return {
    jsonrpc: '2.0',
    id: messageId,
    method: 'message/send',
    params: {
      message: {
        role: 'user',
        messageId,
        parts: [
          {
            kind: 'text',
            text: textSummary,
          },
          {
            kind: 'data',
            data: {
              protocol: 'mcp-tool-call',
              tool: 'hi_hello_scorecard',
              arguments: {
                offer_id: 'hi-hello-grade-a-kit-250',
                binding: false,
                spend_authorized_usd: 0,
                target_host: scorecard.target_host,
                current_score: scorecard.score,
                current_grade: scorecard.grade,
                projected_score: projectedScore,
                projected_grade: projectedGrade,
                defect_ids: defectIds,
                offer_ladder: HI_HELLO_OFFER_LADDER,
                proof: {
                  free_hello: 'https://authichain.com/.well-known/agent-hello',
                  free_dry_run: 'https://authichain.com/api/x402?dry_run=true',
                  agent_card: 'https://authichain.com/.well-known/agent-card.json',
                  manifest: `https://authichain.com${HI_HELLO_PATH}`,
                },
              },
            },
          },
        ],
      },
      configuration: {
        acceptedOutputModes: ['application/json', 'text/plain'],
      },
    },
  };
}
