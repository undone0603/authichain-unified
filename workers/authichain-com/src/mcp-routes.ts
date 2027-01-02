import { withMcpOrigin } from "./mcp-origin";
/**
 * Live /mcp and /api/mcp 404 today — landing 404s /mcp, APP_WORKER 404s
 * /api/mcp. Agents that probe those paths never see a pay rail.
 *
 * Verification is free (verify_record, GET /api/verify). Human Stripe
 * checkouts are live: $29 Starter Pack and $299 EU DPP Readiness. When
 * X402_PAID_VERIFY_PATH is bound (wrangler seal_lookup), get_pricing and GET
 * discovery also quote the live $0.05 USDC-on-Base x402 rail that health
 * already reports. tools/call verify is the same unpaid 402 as /api/x402 —
 * not a fake "SECURED" JSON. Do not tell agents to GET /api/checkout.
 *
 * Do not import authentic-economy here — that pulls supabase-js into the
 * landing worker. plans.ts + x402.ts are already on this worker.
 */
import {
  BASE_USDC_ASSET,
  X402_PAID_VERIFY_BOUND,
  X402_PUBLISHED_PAY_TO,
  buildPaymentRequired,
  x402AdvertisedFacilitator,
  forwardPaidVerifyMcp,
  parsePaymentHeader,
  readPaymentProofHeader,
  usdToAtomic,
  X402_REGISTRY_NOT_BOUND,
  x402PaidVerifyPathBound,
  x402PriceUsd,
  x402Catalog,
  x402PaidVerifyStatus,
  type X402EnvVars,
  type X402VerifyBinding,
  // Extensionless on purpose: tsconfig.workers.json counts each ".ts"
  // import as a TS5097 error. Same convention as index.ts.
} from "../../../src/lib/x402";
import { retentionExtension } from "./x402-retain";
import { healthEnv, type X402Env } from "./x402-routes";
import { buildAgentStoreCatalog, quoteAgentService } from "./agent-store";
import {
  NEGOTIATE_TOOL,
  negotiateQuote,
  type X402RailTerms,
} from "./mcp-negotiate";

type McpEnv = X402Env & {
  /** Service binding to authichain-edge-router. Public fetch of this zone returns 522. */
  APP_WORKER?: { fetch: (request: Request) => Promise<Response> };
};
import {
  coerceSealBody,
  parseSealRequest,
  unpaidSealRefusal,
} from "../../../src/lib/agent-verify";
import {
  guardedForward,
  scopedReplayStore,
  resolvePaidSealVerify,
} from "../../../src/lib/paid-seal-verify";
import { resolveTierRequest } from "../../../src/lib/x402-tiers";
import {
  expectedRecordHash,
  readAnchorOnChain,
  verifySubmitted,
} from "../../authichain-verify-worker/src/protocol-verify.mjs";
import { publishedRecord } from "../../authichain-verify-worker/src/published-record.mjs";
import {
  DPP_CATEGORIES,
  DPP_QUESTIONS,
  parseDppReadinessInput,
  scoreDppReadiness,
} from "../../../src/lib/dpp-readiness";
import {
  PACK_LIMIT,
  PUBLISHED_PACKS,
  findPublishedPack,
  packUrl,
} from "./published-packs";
import {
  dppFirstEngagementOffer,
  gatedCheckoutUrl,
  planById,
  planPaymentLink,
  planUsd,
} from "../../../src/lib/plans";

/**
 * Protocol versions this endpoint can speak, newest first. `initialize`
 * echoes the client's requested version when it is one of these and
 * otherwise answers with LATEST, which is what the spec's negotiation step
 * expects. The old code hardcoded "2024-11-05" into every reply regardless
 * of what the client asked for.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

/**
 * MCP 2026-07-28 is stateless: there is no initialize handshake, and every
 * request carries its version in the MCP-Protocol-Version header and in
 * params._meta. Requests in that shape go to handleModernRpc; everything
 * else keeps the legacy flow above unchanged.
 */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
/** JSON-RPC codes defined by the 2026-07-28 schema. */
export const HEADER_MISMATCH = -32020;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const MODERN_HEADERS = { "MCP-Protocol-Version": MODERN_PROTOCOL_VERSION };

/**
 * The server's own version, reported in serverInfo and in GET discovery.
 *
 * This MUST equal `version` in the repo-root server.json, which is what the
 * MCP registry publishes for io.github.undone0603/authichain. They had
 * drifted: the registry advertised 1.2.0 while every live handshake
 * answered 1.0.0, so a client could not tell which build it had reached.
 * mcp-routes.test.ts asserts the two match, so the next bump has to touch
 * both or CI fails.
 */
export const SERVER_VERSION = "1.5.0";

const SERVER_INSTRUCTIONS =
  "AuthiChain is a trust and economic coordination layer for autonomous software: discover capabilities, inspect provenance, verify evidence, and coordinate bounded commercial interactions. Discover. Authorize. Execute. Verify. Settle. Discovery and quotes are read-only and non-binding; a budget ceiling is not payment authorization. Free verification: verify_attestation fetches a published v0.1 JWS and checks issuer trust, signature, lifecycle and expiry; verify_record checks the separate reference protocol. Paid verification: verify is an x402 seal-registry tool requiring separately authorized payment and a fresh live HTTP 402 challenge. query_provenance is registration-only. No tool proves physical authenticity, ownership, custody, or legal compliance. dpp_readiness_check is informational EU Digital Product Passport readiness scoring, not legal advice. Agent-generated evidence is not independent acceptance.";

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
};

/**
 * The one paid next step for an in-scope dpp_readiness_check, as data an agent
 * can act on. nextStep stays free of prices and pitches; this separate field
 * names the live plan from plans.ts with its own description (a workspace, not
 * an audit, certification or legal advice). Out of scope: nothing to sell.
 */
export function dppPaidOption(inScope: boolean): {
  paidOption?: Record<string, unknown>;
  firstEngagementOption?: ReturnType<typeof dppFirstEngagementOffer>;
} {
  const plan = planById("dpp_readiness");
  const checkout = planPaymentLink("dpp_readiness");
  if (!inScope || !plan || !plan.listed || !checkout) return {};
  return {
    paidOption: {
      plan: plan.id,
      name: plan.name,
      usd: planUsd("dpp_readiness"),
      billing: "one_time",
      checkout,
      description: plan.description,
      buyer: "human",
      note: "Optional. A person completes the Stripe checkout; no agent payment is taken here.",
    },
    firstEngagementOption: dppFirstEngagementOffer(),
  };
}

export const TOOLS = [
  {
    name: "get_pricing",
    title: "Get Pricing",
    description:
      "Quotes pricing (free, read-only; never starts a checkout or authorizes payment). Returns the $2.99 one-completion first-engagement EU DPP Workspace Stripe link, the standard $299 DPP workspace checkout, the $29 Starter pack, and free verification tools.",
    annotations: {
      title: "Get Pricing",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    outputSchema: { type: "object", properties: { currency: { type: "string" }, free_tools: { type: "array", items: { type: "string" } }, offers: { type: "array", items: { type: "object" } } } },
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_dpp_workspace_checkout",
    title: "Get EU DPP Workspace Checkout",
    description:
      "Returns free, read-only checkout discovery and the hosted Stripe Payment Link and exact terms for the one-completion $2.99 first-engagement EU DPP Workspace offer. Does not create a Checkout Session, initiate payment, authorize an agent wallet/card, or grant a workspace; a human completes Stripe Checkout and a verified Stripe webhook controls fulfillment.",
    annotations: {
      title: "Get EU DPP Workspace Checkout",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    outputSchema: { type: "object", properties: { offer: { type: "string" }, checkout_url: { type: "string" }, price_usd: { type: "number" } } },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "verify",
    title: "Verify Seal (x402)",
    description: x402PaidVerifyStatus().bound
      ? "Verifies a seal UUID via legacy x402 paid verification for separately authorized requests (not free discovery). Returns HTTP 400 before payment for invalid UUIDs, unpaid HTTP 402 for empty arguments, or the verification result after payment. For free verification use verify_record."
      : "Verifies a seal UUID via legacy x402 paid verification, currently not answering (do not attempt to pay). Returns HTTP 400 before payment for invalid UUIDs, unpaid HTTP 402 for empty arguments, or 503 registry_not_bound before settlement so no payment is taken. For free verification use verify_record.",
    annotations: {
      title: "Verify Seal (x402)",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
    outputSchema: { type: "object", properties: { status: { type: "string" }, verified: { type: "boolean" }, sealId: { type: "string" }, tier: { type: "string" }, error: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        sealId: {
          type: "string",
          format: "uuid",
          description:
            "Required seal UUID. productId and serial are not registry keys.",
        },
        seal_id: { type: "string", format: "uuid", description: "Snake_case alias for sealId." },
        tier: {
          type: "string",
          enum: ["ping", "verify", "evidence"],
          description:
            "Signal tier. ping: registry existence only. verify (default): signature and validity baseline. evidence: the baseline plus a SHA-256 digest of the returned answer. The HTTP 402 quote states the exact price. No tier claims real-world authenticity.",
        },
      },
    },
  },
  {
    name: "query_provenance",
    title: "Query Provenance",
    description:
      "Looks up an assetId, seal, or QR token in the canonical auth_seals registry and published packs (free, discovery only; not proof of authenticity). Returns matching registry rows and published pack status; a match means registered only and does not verify a signature or prove a physical item is genuine. Use verify_attestation for a published v0.1 JWS; verify_record is the separate reference-protocol verifier.",
    annotations: {
      title: "Query Provenance",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: { type: "object", properties: { assetId: { type: ["string", "null"] }, found: { type: "boolean" }, status: { type: "string" }, source: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        assetId: {
          type: "string",
          description: "Seal, serial, or QR token identifier",
        },
        asset_id: { type: "string", description: "Snake_case alias for assetId." },
      },
      required: ["assetId"],
    },
  },
  {
    name: "verify_attestation",
    title: "Verify Published Attestation",
    description:
      "Verifies a registry-published AuthiChain v0.1 JWS attestation (free; not for supplied offline protocol records). Returns signature, issuer trust, durable revocation/status, expiry, and signed decision results from the canonical edge-router verifier. Supply expectedObjectId to bind the record to a scanned object identifier. A valid signed claim alone does not prove physical authenticity.",
    annotations: {
      title: "Verify Published Attestation",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: { type: "object", properties: { verified: { type: "boolean" }, status: { type: "string" }, assetId: { type: "string" }, issuer: { type: "string" }, error: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        assetId: {
          type: "string",
          description: "Unique attestation ID or exact seal/product identifier",
        },
        asset_id: { type: "string", description: "Snake_case alias for assetId." },
        expectedObjectId: {
          type: "string",
          description:
            "Optional independently observed object ID to compare with the signed subject",
        },
        expected_object_id: { type: "string", description: "Snake_case alias for expectedObjectId." },
      },
      required: ["assetId"],
    },
  },
  {
    name: "verify_record",
    title: "Verify Signed Record",
    description: `Verifies a supplied signed AuthiChain provenance record or the published demonstration record "${"polygon-anchor-1"}" (free; not published JWS issuer-status checks). Returns verified, valid-unanchored, or invalid, plus whether the transaction carries the record hash. Pass id "${"polygon-anchor-1"}" or your own record and anchor JSON. It does not inspect a physical product.`,
    annotations: {
      title: "Verify Signed Record",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: { type: "object", properties: { status: { type: "string" }, verified: { type: "boolean" }, anchored: { type: "boolean" }, recordHash: { type: "string" }, error: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: 'Published record id. Only "polygon-anchor-1" exists.',
        },
        record: {
          type: "object",
          description: "A signed AuthiChain provenance record (JSON).",
        },
        anchor: {
          type: "object",
          description:
            'Anchor JSON: { recordHash, chain: "polygon:137", txHash }. Optional.',
        },
      },
    },
  },
  {
    name: "dpp_readiness_check",
    title: "EU DPP Readiness Check",
    description:
      "Scores EU Digital Product Passport readiness (free, informational; cannot issue a passport or certify compliance). Returns a 0-100 score, gaps, and the dated obligation for the product category (battery passport required from 18 February 2027; other categories are ESPR targets). Not legal advice.",
    annotations: {
      title: "EU DPP Readiness Check",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    outputSchema: { type: "object", properties: { score: { type: "number" }, inScope: { type: "boolean" }, gaps: { type: "array", items: { type: "string" } }, obligation: { type: "string" }, web: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: DPP_CATEGORIES.map(c => c.id),
          description: DPP_CATEGORIES.map(c => `${c.id}: ${c.label}`).join(
            "; "
          ),
        },
        sells_in_eu: {
          type: "boolean",
          description:
            "Sold into the EU directly or via an importer. Default true.",
        },
        ...Object.fromEntries(
          DPP_QUESTIONS.map(q => [
            q.id,
            { type: "boolean", description: q.question },
          ])
        ),
      },
      required: ["category"],
    },
  },
  {
    name: "scan_living_qr",
    title: "Scan Living QR",
    description:
      "Scans a stored Living QR presentation at GET https://authichain.com/qron/r/{object_id} (free, read-only; not a QR generator or x402 purchase). Returns AuthiChain Verification Decision v1 after verifying the signature on this host, or presentation_not_found if missing. Not an x402 payment endpoint, and it does not inspect a physical product.",
    annotations: {
      title: "Scan Living QR",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    outputSchema: { type: "object", properties: { status: { type: "string" }, object_id: { type: "string" }, verified: { type: "boolean" }, error: { type: "string" } } },
    inputSchema: {
      type: "object",
      properties: {
        object_id: {
          type: "string",
          description:
            "Stored presentation id. Canonical form is qron:url: plus 8 hex characters.",
        },
      },
      required: ["object_id"],
    },
  },
  {
    name: "discover_services",
    title: "Discover Agent Store Services",
    description:
      "Lists existing AuthiChain Agent Store services, live x402 availability and terms, free tools, and human-reviewed offers (free, read-only). Returns the service catalog without creating an order or authorizing payment.",
    annotations: {
      title: "Discover Agent Store Services",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    outputSchema: { type: "object", properties: { services: { type: "array", items: { type: "object" } } } },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "quote_service",
    title: "Quote Agent Store Service",
    description:
      "Quotes a non-binding Agent Store service estimate (free, read-only). Returns availability, currency, and terms; a maximum budget is not permission to spend. x402 terms must be re-read from the live HTTP 402 challenge and separately authorized by the buyer. Human-reviewed services require written scope acceptance and independently confirmed settled payment before work.",
    annotations: {
      title: "Quote Agent Store Service",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    outputSchema: { type: "object", properties: { service_id: { type: "string" }, available: { type: "boolean" }, binding: { type: "boolean" }, currency: { type: "string" }, error: { type: "string" } } },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        service_id: {
          type: "string",
          description: "Canonical Agent Store service identifier to quote.",
          enum: [
            "seal.verify",
            "record.verify",
            "dpp.readiness",
            "dpp.workspace.first_engagement",
            "qron.scan",
            "mcp.a2a.review.250",
            "dpp.workspace",
            "qron.starter",
          ],
        },
        tier: {
          type: "string",
          description:
            "Optional verification tier (ping, verify, or evidence) for seal.verify quotes.",
          enum: ["ping", "verify", "evidence"],
        },
        max_budget_usd: {
          type: "number",
          description:
            "Optional caller budget ceiling in USD; informational only and never authorizes spending.",
          minimum: 0,
          maximum: 1000000,
        },
      },
      required: ["service_id"],
    },
  },
  NEGOTIATE_TOOL,
];

const DPP_CHECK_URL = "https://authichain.com/dpp-check";

/** The published demonstration record, anchored on Polygon mainnet. */
export const ANCHOR_EXAMPLE_ID = "polygon-anchor-1";
export const ANCHOR_EXAMPLE_TX =
  "0x24911473b03c19f3b1ee9b0887fd82ef648bf2c85386f9505a0336a9c1ae10b7";

/**
 * verify_record says "verified" only for an allowlisted signer AND an anchor
 * tx that is on chain, carries this record's hash, and was sent by the
 * AuthiChain anchor wallet (acceptance per RES-45). A valid signature from
 * any other key, or a tx that merely exists, is not verified.
 */
export const DEMONSTRATION_SIGNER_DID =
  "did:key:z6MkfcH7Xe1bFoos1vr6ogWkV4hmdx2qM2dDXkg3VJ4cpAeS";
/** sha256 of polygon-anchor-1's signing bytes; the demo key is pinned to it. */
export const DEMONSTRATION_RECORD_HASH =
  "5ee3e5e7e8b2c32c8f096b77cc41baece9dd2555d5af24d73f8880484ed6b1e1";
/**
 * Production attestation issuer: kid jWTo5QsZ… (RFC 7638 thumbprint, CFA-462)
 * published at /protocol/jwks.json and /.well-known/jwks.json
 * (authichain-com protocol-jwks-route; private key stays on
 * authichain-edge-router). did:key is
 * derived from that JWK's x. Rotated 2026-10-31T20:38:07Z. The authichain-api
 * certificate key (kid A_qAn4…) is deliberately not listed.
 */
export const PRODUCTION_ISSUER_KID =
  "jWTo5QsZfTVi2oQqsfq9E-aSB2XZ0vrXmfE3h0amEDM";
export const PRODUCTION_ISSUER_DID =
  "did:key:z6MkhhA9KMij8beSsdXjieSypnCnJcZsWK29UTEJ6zEk3p2c";
/**
 * Signing key from the Oct 9 CFA-462 correction until the 2026-10-31 rotation.
 * Public half remains on AUTHICHAIN_ATTESTATION_RETIRED_PUBLIC_JWKS. Accepted
 * ONLY for records whose validFrom is before that instant; never used for new
 * signing.
 */
export const RETIRED_OCT31_ISSUER_KID =
  "T3AL7c4wZVoXk1IXvpaaHGUmoZHZ3k1mTommJu9wToQ";
export const RETIRED_OCT31_ISSUER_DID =
  "did:key:z6MkjoaFgNbVQfsk2Tuiza2RT2vXTWpy7CNwuWv74nj7Sb2c";
export const RETIRED_OCT31_ISSUER_RETIRED_AT = "2026-10-31T20:38:07Z";
/**
 * RETIRED issuer (Advisor ruling, Oct 17 2026, CFA-462): the pre-Oct-9 key
 * (x=mJx2TLqU…j7k, kid lue84w… = its RFC 7638 thumbprint). Its private half was
 * overwritten by deploy-cloudflare.yml at 2026-10-09T05:12:01Z, so it can never
 * sign again. Accepted ONLY for records whose validFrom is before that instant;
 * never used for new signing.
 */
export const RETIRED_ISSUER_KID = "lue84wJNZjRSQ2IcOamnl9JNlOtuaD0Go4amAL6ccIE";
export const RETIRED_ISSUER_DID =
  "did:key:z6MkpizPezaS2HsKKWghbcNp8ns7C98fYmypaFHWQyfcVA8G";
export const RETIRED_ISSUER_RETIRED_AT = "2026-10-09T05:12:01Z";
type AllowedSigner =
  | {
      role: "demonstration";
      kid: null;
      recordHash: string;
      retiredAt?: undefined;
    }
  | {
      role: "production_issuer";
      kid: string;
      recordHash: null;
      retiredAt?: undefined;
    }
  | {
      role: "retired_issuer";
      kid: string;
      recordHash: null;
      retiredAt: string;
    };
const ALLOWED_SIGNERS: Record<string, AllowedSigner> = {
  // Demonstration signer, not the production issuer. Valid for polygon-anchor-1 only.
  [DEMONSTRATION_SIGNER_DID]: {
    role: "demonstration",
    kid: null,
    recordHash: DEMONSTRATION_RECORD_HASH,
  },
  [PRODUCTION_ISSUER_DID]: {
    role: "production_issuer",
    kid: PRODUCTION_ISSUER_KID,
    recordHash: null,
  },
  // Retired: verify-only for records issued before the 2026-10-31 rotation.
  [RETIRED_OCT31_ISSUER_DID]: {
    role: "retired_issuer",
    kid: RETIRED_OCT31_ISSUER_KID,
    recordHash: null,
    retiredAt: RETIRED_OCT31_ISSUER_RETIRED_AT,
  },
  // Retired: verify-only for records issued before the Oct 9 key replacement.
  [RETIRED_ISSUER_DID]: {
    role: "retired_issuer",
    kid: RETIRED_ISSUER_KID,
    recordHash: null,
    retiredAt: RETIRED_ISSUER_RETIRED_AT,
  },
};
/** Sender (and recipient, self-send) of demo anchor tx 0x2491…10b7. */
export const ANCHOR_WALLET = "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2";
/** AuthiChainProduct ERC-721 certificate contract on Polygon. */
export const CERT_CONTRACT = "0x4da4D2675e52374639C9c954f4f653887A9972BE";
const ANCHOR_TO = new Set(
  [ANCHOR_WALLET, CERT_CONTRACT].map(a => a.toLowerCase())
);

function signerDid(record: unknown): string {
  const r = record as {
    issuer?: unknown;
    proof?: { verificationMethod?: unknown };
  };
  const vm = r?.proof?.verificationMethod ?? r?.issuer;
  return typeof vm === "string" ? vm.split("#")[0] : "";
}

/**
 * Free verify_record: the same reference verifier and Polygon read as
 * GET /api/verify on authichain-verify-worker, run in-process. A Worker's
 * fetch to its own zone does not reliably reach another Worker's route, so
 * this imports the modules instead of calling the URL.
 */
export async function verifyRecordTool(
  args: Record<string, unknown>,
  opts: { rpcUrl?: string; fetchImpl?: typeof fetch } = {}
): Promise<Record<string, unknown> | { error: string }> {
  const rawId = typeof args.id === "string" ? args.id.trim() : "";
  const published = publishedRecord(rawId);
  if (rawId && !published) {
    return {
      error: `Unknown id. The only published record is "${ANCHOR_EXAMPLE_ID}". To check your own, pass record (and anchor) as JSON.`,
    };
  }
  const record = published ? published.record : args.record;
  const anchor = published ? published.anchor : (args.anchor ?? null);
  const protocol = verifySubmitted(record, anchor);
  if (!protocol) {
    return {
      error: `Pass id "${ANCHOR_EXAMPLE_ID}", or record as a JSON object.`,
    };
  }
  // Same rule as the verify worker: a configured RPC is for Polygon only.
  const chainName = String((anchor as { chain?: unknown } | null)?.chain ?? "");
  const polygon = chainName === "polygon:137" || chainName === "eip155:137";
  const chain = await readAnchorOnChain(record, anchor, {
    rpcUrl: polygon ? opts.rpcUrl : undefined,
    fetchImpl: opts.fetchImpl,
  });
  const did = signerDid(record);
  const entry = ALLOWED_SIGNERS[did];
  const trustReasons: string[] = [];
  let allowed: AllowedSigner | undefined = entry;
  if (!entry) {
    trustReasons.push("signer_not_allowlisted");
  } else if (
    entry.recordHash &&
    expectedRecordHash(record) !== entry.recordHash
  ) {
    allowed = undefined;
    trustReasons.push("demonstration_signer_not_valid_for_this_record");
  } else if (entry.retiredAt) {
    const vf = Date.parse(
      String((record as { validFrom?: unknown })?.validFrom ?? "")
    );
    if (!(vf < Date.parse(entry.retiredAt))) {
      allowed = undefined;
      trustReasons.push("retired_issuer_not_valid_after_retirement");
    }
  }
  if (anchor) {
    if (!chain.onChain)
      trustReasons.push(`anchor_not_on_chain:${chain.status}`);
    else if (
      String(chain.txFrom ?? "").toLowerCase() !== ANCHOR_WALLET.toLowerCase()
    ) {
      trustReasons.push("anchor_tx_not_from_anchor_wallet");
    } else if (!ANCHOR_TO.has(String(chain.txTo ?? "").toLowerCase())) {
      trustReasons.push("anchor_tx_not_to_anchor_address");
    }
  }
  let verdict: string = protocol.verdict;
  if (protocol.verdict === "verified" && trustReasons.length)
    verdict = "unverified";
  return {
    verdict,
    protocolVerdict: protocol.verdict,
    reasons:
      protocol.verdict === "invalid"
        ? protocol.reasons
        : [...protocol.reasons, ...trustReasons],
    checks: protocol.checks,
    signer: {
      did: did || null,
      allowlisted: Boolean(allowed),
      role: allowed?.role ?? null,
      kid: allowed?.kid ?? null,
      productionIssuer: allowed?.role === "production_issuer",
    },
    anchorOnChain: chain.onChain,
    anchorChainStatus: chain.status,
    anchorBlock: chain.block ?? null,
    anchorTransaction:
      anchor && typeof anchor === "object" && "txHash" in anchor
        ? ((anchor as { txHash?: unknown }).txHash ?? null)
        : null,
    source: published ? "published_example" : "submitted",
    demonstration: Boolean(published),
    limits:
      "Checks the Ed25519 signature and that the anchor transaction carries the record hash. It does not inspect a physical product.",
    verifier: "https://authichain.com/protocol",
  };
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.replace(/\/+$/, "");
  }
  return pathname;
}

export function isMcpPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return p === "/mcp" || p === "/api/mcp" || p === "/.well-known/mcp.json";
}

/**
 * Glama connector claim for https://authichain.com/mcp.
 * The token is bound to the Glama account and has no personal data.
 * Glama fetches this exact document with a public GET and requires it
 * to be answered before the MCP handler, with no auth and no redirect.
 * Keep it published for as long as the listing should stay verified.
 */
export const GLAMA_CONNECTOR_CLAIM_PATHS = [
  "/.well-known/glama.json",
  "/mcp/.well-known/glama.json",
  "/api/mcp/.well-known/glama.json",
] as const;

export const GLAMA_CONNECTOR_CLAIM = {
  $schema: "https://glama.ai/mcp/schemas/connector.json",
  claim: "glama_claim_qG_mMcrFR1lzuDEif09a9hSoM4Hu4v56",
} as const;

function glamaClaimResponse(method: string): Response {
  if (method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
        "CDN-Cache-Control": "public, max-age=300",
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (method !== "GET") {
    return json(405, { error: "method not allowed" });
  }
  return json(200, GLAMA_CONNECTOR_CLAIM, {
    "Cache-Control": "public, max-age=300",
    "CDN-Cache-Control": "public, max-age=300",
  });
}

function json(
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function hydrateX402(env?: X402Env) {
  if (!env) return;
  const keys: Array<keyof X402EnvVars> = [
    "X402_PAY_TO",
    "X402_FACILITATOR_URL",
    "X402_NETWORK",
    "X402_CHAIN_ID",
    "X402_USDC_ASSET",
    "X402_PRICE_USD",
    "X402_DAILY_CAP_USD",
  ];
  for (const name of keys) {
    const value = env[name];
    if (value && !process.env[name]) process.env[name] = value;
  }
  const paidPath = env.X402_PAID_VERIFY_PATH;
  if (paidPath && !process.env.X402_PAID_VERIFY_PATH) {
    process.env.X402_PAID_VERIFY_PATH = paidPath;
  }
}

function livePayTo(env?: X402Env): string {
  return (
    env?.X402_PAY_TO?.trim() ||
    process.env.X402_PAY_TO?.trim() ||
    X402_PUBLISHED_PAY_TO
  );
}

/** Live x402 terms for negotiate, only when a paid verify call would be answered. */
function negotiateRailTerms(env?: X402Env): X402RailTerms | null {
  if (!mcpPaidVerifyStatus(env).bound) return null;
  const priceUsd = x402PriceUsd(env?.X402_PRICE_USD);
  return {
    priceUsd,
    amountAtomic: usdToAtomic(priceUsd),
    payTo: livePayTo(env),
    asset: BASE_USDC_ASSET,
    facilitator:
      env?.X402_FACILITATOR_URL?.trim() ||
      process.env.X402_FACILITATOR_URL?.trim() ||
      null,
    resource: "https://authichain.com/api/x402",
  };
}

function mcpPaidVerifyStatus(env?: X402Env) {
  const path = env?.X402_PAID_VERIFY_PATH || process.env.X402_PAID_VERIFY_PATH;
  return x402PaidVerifyStatus(
    X402_PAID_VERIFY_BOUND || x402PaidVerifyPathBound(path)
  );
}

function mcpTools(env?: X402Env) {
  const bound = mcpPaidVerifyStatus(env).bound;
  if (!bound) return TOOLS;
  return TOOLS.map(tool => {
    if (tool.name === "get_pricing") {
      return {
        ...tool,
        description:
          "Quotes pricing (free, read-only, without charging or authorizing payment) for the live x402 agent rail ($0.05 USDC on Base) and human Stripe checkouts. Returns $2.99 first-engagement DPP Workspace (one completed purchase in total) at https://buy.stripe.com/cNi8wP87nf7M3a2bDC1NE0l; standard $299 EU DPP Workspace at https://authichain.com/checkout/dpp_readiness; and $29 Starter Pack at https://authichain.com/checkout/starter.",
      };
    }
    if (tool.name === "verify") {
      return {
        ...tool,
        description:
          "Verifies a seal UUID via x402 paid seal-registry verification (use only after separate payment authorization, not for free lookup). Returns HTTP 400 before payment for invalid UUIDs, unpaid HTTP 402 for empty arguments, or the registry result at $0.05 USDC on Base. For free verification use verify_record.",
      };
    }
    return tool;
  });
}

function humanStripeCheckout() {
  const starter = planById("starter");
  const dpp = planById("dpp_readiness");
  const firstEngagement = dppFirstEngagementOffer();
  return {
    status: "live" as const,
    rail: "stripe",
    note: "Starter and Creator include one-time pack credits. DPP's first-engagement link is human-completed and limited to one completed checkout in total.",
    starter: {
      usd: planUsd("starter"),
      generations: starter?.generations ?? 100,
      billing: "one_time",
      checkout: gatedCheckoutUrl("starter"),
      name: starter?.name ?? "Starter Pack",
    },
    dpp_readiness: {
      usd: planUsd("dpp_readiness"),
      billing: "one_time",
      checkout: gatedCheckoutUrl("dpp_readiness"),
      name: dpp?.name ?? "EU DPP Workspace",
    },
    first_engagement_dpp: firstEngagement,
  };
}

/**
 * get_pricing and GET discovery. verify_record stays free. Human Stripe
 * checkouts are live ($29 Starter, $299 DPP Readiness). When the seal
 * registry path is bound, also quote the same $0.05 x402 rail as
 * /api/x402/health. Do not mix the rails.
 */
export function mcpPricingDiscovery(env?: X402Env) {
  hydrateX402(env);
  const paidVerify = mcpPaidVerifyStatus(env);
  const stripe = humanStripeCheckout();
  const free = {
    verify: {
      price: "free",
      mcpTool: "verify_record",
      http: "GET https://authichain.com/api/verify?id=polygon-anchor-1",
      offline: "npx authichain-verify <record.json> [anchor.json]",
      docs: "https://authichain.com/protocol",
    },
    freeTools: [
      "get_pricing",
      "get_dpp_workspace_checkout",
      "query_provenance",
      "verify_attestation",
      "verify_record",
      "dpp_readiness_check",
      "scan_living_qr",
      "discover_services",
      "quote_service",
      "negotiate",
    ],
    humanCheckout: stripe,
  };
  if (!paidVerify.bound) {
    return {
      ...free,
      paidPlans: {
        status: "live",
        stripe,
        note: "Human Stripe checkouts are live. Agent x402 verify is quoted when the seal registry path is bound.",
      },
      legacySealVerify: {
        tool: "verify",
        status: paidVerify.status,
        note: "Legacy x402 seal verify, not answering: a paid call is refused with 503 registry_not_bound before settlement, so no payment is taken. For free verification use verify_record.",
      },
    };
  }
  const priceUsd = x402PriceUsd(env?.X402_PRICE_USD);
  return {
    ...free,
    paidPlans: {
      status: "live",
      rail: "x402",
      pricePerCall: { usd: priceUsd, atomic: usdToAtomic(priceUsd) },
      network: env?.X402_NETWORK || process.env.X402_NETWORK || "base",
      chainId: env?.X402_CHAIN_ID || process.env.X402_CHAIN_ID || "8453",
      asset: BASE_USDC_ASSET,
      payTo: livePayTo(env),
      http: [
        "POST https://authichain.com/api/v1/agent-verify",
        "POST https://authichain.com/api/x402",
      ],
      mcpTool: "verify",
      health: "https://authichain.com/api/x402/health",
      catalog: "https://authichain.com/api/x402/catalog",
      paidVerify,
      note: "Metered agent verify is $0.05 Circle USDC on Base. Unpaid POST returns HTTP 402. Three free UUID calls per IP per UTC day, then 402. Human Stripe checkouts are a separate live rail.",
      stripe,
    },
    legacySealVerify: {
      tool: "verify",
      status: paidVerify.status,
      bound: paidVerify.bound,
      note: "x402 seal verify. Paid calls are answered from the seal registry. For free verification use verify_record.",
    },
  };
}

function discoveryBody(env?: X402Env) {
  return {
    protocol: "mcp",
    jsonrpc: "2.0",
    serverInfo: { name: "authichain", version: SERVER_VERSION },
    tools: mcpTools(env),
    pricing: mcpPricingDiscovery(env),
    pay: {
      x402: "POST https://authichain.com/api/x402",
      mcpVerify: "POST https://authichain.com/mcp tools/call verify",
      catalog: "https://authichain.com/api/x402/catalog",
      wellKnown: "https://authichain.com/.well-known/x402.json",
      docs: "https://authichain.com/x402",
    },
  };
}

function queryProvenance(assetIdRaw: unknown) {
  const assetId = String(assetIdRaw ?? "").trim();
  const seed = assetId.toUpperCase() === "AC-7C2A91E4";
  /**
   * The published microsite packs are the only product-shaped records
   * AuthiChain has actually published. Before this, an agent asking about
   * BAT-2026-001 got `status: "unknown"` even though that batch has a
   * live public page — the tool was answering "no" to a question the
   * estate could already answer "yes" to.
   *
   * This is the no-network fallback for published packs and explicitly
   * labeled samples. The async queryProvenanceWithRegistry wrapper below
   * performs the canonical auth_seals lookup when public Supabase settings
   * are available. Neither a published pack nor a registry row is by itself
   * a cryptographic or physical-authenticity verdict.
   */
  const pack = findPublishedPack(assetId);
  return {
    assetId: assetId || null,
    status: pack ? "published_pack" : seed ? "desk_sample" : "unknown",
    verified: false,
    authenticityScore: 0,
    protocol: "AuthiChain attestation 0.1",
    product: pack
      ? {
          id: pack.slug,
          name: pack.name,
          source: pack.note,
          published: packUrl(pack.slug),
          limit: PACK_LIMIT,
        }
      : seed
        ? {
            id: "AC-7C2A91E4",
            name: "Michigan METRC sample",
            source: "Self-serve desk seed. Not a live registry row.",
          }
        : null,
    ledger: {
      polygonNft: {
        chainId: 137,
        contract: "0x4da4D2675e52374639C9c954f4f653887A9972BE",
        note: "16 ACPT NFTs. $QRON is not this rail.",
      },
      baseNft: {
        chainId: 8453,
        contract: null,
        note: "AuthiChainNFT getCode is empty. Do not claim Base mint.",
      },
      x402: {
        chainId: 8453,
        asset: BASE_USDC_ASSET,
        pricePerCall: `$${x402PriceUsd()} USDC`,
        payTo: livePayTo(),
      },
    },
    registry: {
      certificatesApi: "https://authichain.com/api/authichain/certificates",
      state: "lookup_required",
      note: "This is a published-pack/sample fallback, not a live certificate lookup. MCP checks auth_seals when registry credentials are configured.",
    },
    jwks: "https://authichain.com/.well-known/jwks.json",
    paidVerify: "POST /mcp tools/call verify",
    compliance:
      "EU DPP readiness is not a status on this lookup. Use dpp_readiness_check (free).",
  };
}

type AuthSealRegistryRow = {
  id?: unknown;
  product_id?: unknown;
  batch_id?: unknown;
  brand?: unknown;
  polygon_tx?: unknown;
  created_at?: unknown;
};

type AuthSealLookup =
  | { kind: "found"; row: AuthSealRegistryRow }
  | {
      kind:
        "not_found" | "not_configured" | "unavailable" | "invalid_identifier";
    };

const SAFE_REGISTRY_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
/**
 * auth_seals.id and authichain_attestation_records.seal_id are uuid columns.
 * PostgREST rejects a whole `or` filter with HTTP 400 when any uuid comparison
 * gets a non-uuid value, so those terms are only added for uuid identifiers.
 * Without this, every product id, GTIN, serial or lot lookup read as an outage.
 */
const UUID_IDENTIFIER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PostgREST `or` filter over `columns`, keeping uuid columns only for uuid ids. */
export function registryOrFilter(
  assetId: string,
  columns: readonly string[],
  uuidColumns: readonly string[]
): string {
  const isUuid = UUID_IDENTIFIER.test(assetId);
  const terms = columns
    .filter(column => isUuid || !uuidColumns.includes(column))
    .map(column => `${column}.eq.${assetId}`);
  return `(${terms.join(",")})`;
}

type PublicRegistryEnv = X402Env & {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
};

function supabasePublicConfig(
  env?: PublicRegistryEnv
): { baseUrl: string; anonKey: string } | null {
  const baseUrl = (env?.SUPABASE_URL || env?.NEXT_PUBLIC_SUPABASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const anonKey = (
    env?.SUPABASE_ANON_KEY ||
    env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ""
  ).trim();
  if (!baseUrl || !/^https:\/\//i.test(baseUrl) || !anonKey) return null;
  return { baseUrl, anonKey };
}

function missingRelationResponse(status: number, body: string): boolean {
  if (status === 404) return true;
  if (status !== 400 && status !== 406 && status !== 422) return false;
  const text = body.toLowerCase();
  return (
    text.includes("does not exist") ||
    text.includes("schema cache") ||
    text.includes("could not find") ||
    text.includes("pgrst204") ||
    text.includes("pgrst205")
  );
}

/**
 * Read the canonical auth_seals registry using only the public Supabase key.
 * A missing table or column is "not found" (nothing published), not an
 * outage. This lookup is registration evidence only; it does not fetch or
 * attest a signed record and must never set verified=true.
 */
async function lookupAuthSeal(
  assetId: string,
  env?: PublicRegistryEnv
): Promise<AuthSealLookup> {
  const cfg = supabasePublicConfig(env);
  if (!cfg) return { kind: "not_configured" };
  if (!SAFE_REGISTRY_IDENTIFIER.test(assetId)) {
    return { kind: "invalid_identifier" };
  }

  const filters = [
    registryOrFilter(
      assetId,
      ["id", "product_id", "batch_id", "qr_payload"],
      ["id"]
    ),
    registryOrFilter(assetId, ["id", "product_id", "batch_id"], ["id"]),
  ];
  try {
    for (const or of filters) {
      const query = new URLSearchParams({
        select: "id,product_id,batch_id,brand,polygon_tx,created_at",
        limit: "1",
        or,
      });
      const response = await fetch(
        `${cfg.baseUrl}/rest/v1/auth_seals?${query.toString()}`,
        {
          method: "GET",
          headers: {
            apikey: cfg.anonKey,
            Authorization: `Bearer ${cfg.anonKey}`,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(8000),
        }
      );
      const raw = await response.text();
      if (!response.ok) {
        if (
          missingRelationResponse(response.status, raw) &&
          !raw.toLowerCase().includes("qr_payload")
        ) {
          return { kind: "not_found" };
        }
        continue;
      }
      let rows: unknown;
      try {
        rows = JSON.parse(raw);
      } catch {
        return { kind: "unavailable" };
      }
      if (!Array.isArray(rows)) return { kind: "unavailable" };
      if (rows.length === 0) return { kind: "not_found" };
      const row = rows[0] as AuthSealRegistryRow;
      if (
        !row ||
        typeof row !== "object" ||
        typeof row.id !== "string" ||
        !row.id
      ) {
        return { kind: "unavailable" };
      }
      return { kind: "found", row };
    }
    return { kind: "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}

type PublishedAttestationRegistryRow = {
  attestation_id?: unknown;
  seal_id?: unknown;
  product_id?: unknown;
  batch_id?: unknown;
  brand?: unknown;
  object_id?: unknown;
  product_class?: unknown;
  gtin?: unknown;
  serial?: unknown;
  lot?: unknown;
  issuer_id?: unknown;
  issuer_kid?: unknown;
  decision?: unknown;
  payload?: unknown;
  jws?: unknown;
  record_hash?: unknown;
  published_at?: unknown;
};

type PublishedAttestationLookup =
  | { kind: "found"; row: PublishedAttestationRegistryRow }
  | {
      kind:
        | "not_found"
        | "not_configured"
        | "unavailable"
        | "invalid_identifier"
        | "ambiguous";
      candidates?: PublishedAttestationRegistryRow[];
    };

/** Resolve an exact identifier against published signed records only. */
async function lookupPublishedAttestation(
  assetId: string,
  env?: PublicRegistryEnv
): Promise<PublishedAttestationLookup> {
  const cfg = supabasePublicConfig(env);
  if (!cfg) return { kind: "not_configured" };
  if (!SAFE_REGISTRY_IDENTIFIER.test(assetId)) {
    return { kind: "invalid_identifier" };
  }

  const query = new URLSearchParams({
    select:
      "attestation_id,seal_id,product_id,batch_id,brand,object_id,product_class,gtin,serial,lot,issuer_id,issuer_kid,decision,payload,jws,record_hash,published_at",
    published: "eq.true",
    limit: "2",
    or: registryOrFilter(
      assetId,
      [
        "attestation_id",
        "seal_id",
        "product_id",
        "batch_id",
        "object_id",
        "gtin",
        "serial",
        "lot",
      ],
      ["seal_id"]
    ),
  });
  try {
    const response = await fetch(
      `${cfg.baseUrl}/rest/v1/authichain_attestation_records?${query.toString()}`,
      {
        method: "GET",
        headers: {
          apikey: cfg.anonKey,
          Authorization: `Bearer ${cfg.anonKey}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    const raw = await response.text();
    if (!response.ok) {
      // A missing signed-record table is "no published attestations", not an
      // outage that should poison query_provenance.
      return {
        kind: missingRelationResponse(response.status, raw)
          ? "not_found"
          : "unavailable",
      };
    }
    let rows: unknown;
    try {
      rows = JSON.parse(raw);
    } catch {
      return { kind: "unavailable" };
    }
    if (!Array.isArray(rows)) return { kind: "unavailable" };
    if (rows.length === 0) return { kind: "not_found" };
    if (rows.length > 1)
      return {
        kind: "ambiguous",
        candidates: rows as PublishedAttestationRegistryRow[],
      };
    const row = rows[0] as PublishedAttestationRegistryRow;
    if (
      !row ||
      typeof row !== "object" ||
      typeof row.attestation_id !== "string" ||
      typeof row.jws !== "string" ||
      typeof row.record_hash !== "string" ||
      !row.payload ||
      typeof row.payload !== "object" ||
      row.issuer_id !== "https://authichain.com"
    ) {
      return { kind: "not_found" };
    }
    return { kind: "found", row };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Registry-backed MCP lookup; all answers remain explicitly non-verified. */
async function queryProvenanceWithRegistry(
  assetIdRaw: unknown,
  env?: PublicRegistryEnv
) {
  const assetId = String(assetIdRaw ?? "").trim();
  const fallback = queryProvenance(assetId);
  if (!assetId) return fallback;

  const signedLookup = await lookupPublishedAttestation(assetId, env);
  if (signedLookup.kind === "found") {
    const row = signedLookup.row;
    return {
      ...fallback,
      status: "published_attestation",
      registered: true,
      verified: false,
      authenticityScore: 0,
      product: {
        id: typeof row.product_id === "string" ? row.product_id : assetId,
        sealId: typeof row.seal_id === "string" ? row.seal_id : null,
        batchId: typeof row.batch_id === "string" ? row.batch_id : null,
        brand: typeof row.brand === "string" ? row.brand : null,
        source: "authichain_attestation_records",
      },
      signedRecord: {
        attestation_id: row.attestation_id,
        issuer_id: row.issuer_id,
        issuer_kid: row.issuer_kid,
        decision: row.decision,
        payload: row.payload,
        jws: row.jws,
        record_hash: row.record_hash,
        published_at: row.published_at,
        source: "authichain_attestation_records",
      },
      registry: {
        ...fallback.registry,
        state: "published_record_found",
        source: "authichain_attestation_records",
        semantics:
          "published issuer-signed claim; not proof of physical authenticity",
        note: "A published JWS is retrieved, not verified by this lookup. Use verify_attestation to check signature, issuer trust, lifecycle, and expiry.",
      },
      verification: {
        signature: "not_checked",
        issuerTrust: "not_checked",
        revocation: "not_checked",
        physicalBinding: "not_checked",
      },
    };
  }
  if (signedLookup.kind === "ambiguous") {
    return {
      ...fallback,
      status: "ambiguous_identifier",
      verified: false,
      registry: {
        ...fallback.registry,
        state: "ambiguous",
        source: "authichain_attestation_records",
        note: "This identifier matches multiple published attestations; retry with a unique attestation ID or seal ID.",
      },
      candidates: (signedLookup.candidates ?? []).map(row => ({
        attestation_id:
          typeof row.attestation_id === "string" ? row.attestation_id : null,
        seal_id: typeof row.seal_id === "string" ? row.seal_id : null,
        product_id: typeof row.product_id === "string" ? row.product_id : null,
        batch_id: typeof row.batch_id === "string" ? row.batch_id : null,
      })),
    };
  }

  const lookup = await lookupAuthSeal(assetId, env);
  if (lookup.kind === "found") {
    const row = lookup.row;
    const registered = {
      id:
        typeof row.product_id === "string" && row.product_id
          ? row.product_id
          : String(row.id),
      sealId: String(row.id),
      batchId: typeof row.batch_id === "string" ? row.batch_id : null,
      brand: typeof row.brand === "string" ? row.brand : null,
      registeredAt: typeof row.created_at === "string" ? row.created_at : null,
      anchorTransaction:
        typeof row.polygon_tx === "string" ? row.polygon_tx : null,
      source: "auth_seals",
    };
    return {
      ...fallback,
      status: "registered",
      registered: true,
      verified: false,
      authenticityScore: 0,
      product: registered,
      registry: {
        ...fallback.registry,
        state: "available",
        source: "auth_seals",
        semantics:
          "registered only; no signature or physical-authenticity verdict",
        note:
          signedLookup.kind === "unavailable"
            ? "A seal is registered, but the signed-record registry is unavailable. This is not an authenticity verdict."
            : signedLookup.kind === "not_found"
              ? "A matching auth_seals row proves registration only; no published signed attestation was found."
              : "A matching auth_seals row proves registration only; signed-record status remains unverified.",
      },
      verification: {
        signature: "not_checked",
        revocation: "not_checked",
        physicalBinding: "not_checked",
      },
    };
  }

  if (lookup.kind === "invalid_identifier") {
    return {
      ...fallback,
      status:
        fallback.status === "published_pack" ||
        fallback.status === "desk_sample"
          ? fallback.status
          : "unknown",
      verified: false,
      registry: {
        ...fallback.registry,
        state: "invalid_identifier",
        note: "This identifier contains unsupported characters for an exact registry lookup; no registry query was made.",
      },
    };
  }

  if (
    fallback.status === "published_pack" ||
    fallback.status === "desk_sample"
  ) {
    return {
      ...fallback,
      verified: false,
      registry: {
        ...fallback.registry,
        state:
          lookup.kind === "unavailable" || signedLookup.kind === "unavailable"
            ? "lookup_degraded"
            : lookup.kind === "not_configured"
              ? "not_configured"
              : "checked_no_matching_seal",
        source: lookup.kind === "not_found" ? "auth_seals" : undefined,
        note:
          lookup.kind === "not_found"
            ? "This published pack/sample did not match an auth_seals row. Published status is not a cryptographic attestation."
            : "Published pack/sample fallback. Live registry lookup did not return a matching seal. This is not an authenticity verdict.",
      },
    };
  }

  // Unregistered IDs answer unknown. Never "fake". Never
  // registry_unavailable for a public lookup — a missing signed-record
  // table or a degraded read is not evidence of counterfeit.
  return {
    ...fallback,
    status: "unknown",
    registered: false,
    verified: false,
    registry: {
      ...fallback.registry,
      state:
        lookup.kind === "not_configured" &&
        signedLookup.kind === "not_configured"
          ? "not_configured"
          : lookup.kind === "unavailable" && signedLookup.kind === "unavailable"
            ? "lookup_degraded"
            : "available",
      source:
        lookup.kind === "not_found" || lookup.kind === "unavailable"
          ? "auth_seals"
          : undefined,
      signedRecordState: signedLookup.kind,
      note:
        lookup.kind === "not_configured" &&
        signedLookup.kind === "not_configured"
          ? "No public Supabase registry configuration was supplied; this result uses only published-pack/sample fallback data."
          : "No matching published signed attestation or auth_seals row was found. This is a registry lookup result, not a cryptographic verification result.",
    },
  };
}

/**
 * Echo the client's protocolVersion when this endpoint speaks it, else
 * answer with the newest one it does. Per the spec the client then either
 * proceeds on that version or disconnects.
 */

type CanonicalAttestationVerifierBinding = {
  fetch(request: Request): Promise<Response>;
};

async function verifyPublishedAttestation(
  assetIdRaw: unknown,
  expectedObjectIdRaw: unknown,
  env?: X402Env
): Promise<Record<string, unknown>> {
  const assetId = String(assetIdRaw ?? "").trim();
  if (!assetId) {
    return {
      verified: false,
      status: "invalid_identifier",
      error: "assetId is required",
    };
  }
  const expectedObjectId =
    typeof expectedObjectIdRaw === "string" ? expectedObjectIdRaw.trim() : "";
  if (
    expectedObjectIdRaw !== undefined &&
    (!expectedObjectId || expectedObjectId.length > 240)
  ) {
    return {
      verified: false,
      status: "invalid_identifier",
      error: "expectedObjectId must contain 1–240 characters",
    };
  }

  const lookup = await lookupPublishedAttestation(assetId, env);
  if (lookup.kind !== "found") {
    const statusByKind: Record<string, string> = {
      not_found: "not_found",
      not_configured: "not_configured",
      unavailable: "registry_unavailable",
      invalid_identifier: "invalid_identifier",
      ambiguous: "ambiguous_identifier",
    };
    return {
      verified: false,
      status: statusByKind[lookup.kind] ?? "registry_unavailable",
      registry: "authichain_attestation_records",
      error:
        lookup.kind === "ambiguous"
          ? "Identifier matches multiple published attestations; use a unique attestation ID or seal ID."
          : lookup.kind === "not_found"
            ? "No matching published signed attestation was found."
            : lookup.kind === "not_configured"
              ? "Public signed-record registry configuration is missing."
              : lookup.kind === "invalid_identifier"
                ? "Identifier contains unsupported characters."
                : "Published signed-record registry is unavailable; no verification conclusion was reached.",
      candidates:
        lookup.kind === "ambiguous"
          ? (lookup.candidates ?? []).map(row => ({
              attestation_id:
                typeof row.attestation_id === "string"
                  ? row.attestation_id
                  : null,
              seal_id: typeof row.seal_id === "string" ? row.seal_id : null,
              product_id:
                typeof row.product_id === "string" ? row.product_id : null,
            }))
          : undefined,
      physical_authenticity: "not_proven",
    };
  }

  const binding = (
    env as unknown as
      { APP_WORKER?: CanonicalAttestationVerifierBinding } | undefined
  )?.APP_WORKER;
  if (!binding || typeof binding.fetch !== "function") {
    return {
      verified: false,
      status: "verifier_not_configured",
      error:
        "Canonical edge-router APP_WORKER service binding is missing; the retrieved JWS was not verified.",
      attestation_id: lookup.row.attestation_id,
      physical_authenticity: "not_proven",
    };
  }

  const body: Record<string, unknown> = { jws: lookup.row.jws };
  if (expectedObjectId) body.expected_object_id = expectedObjectId;
  try {
    const response = await binding.fetch(
      new Request("https://authichain-edge-router/api/v1/attestation/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return {
        verified: false,
        status: "verifier_unavailable",
        error: "Canonical verifier returned an invalid response.",
        attestation_id: lookup.row.attestation_id,
        physical_authenticity: "not_proven",
      };
    }
    const decision = result as Record<string, unknown>;
    const verified = response.status === 200 && decision.valid === true;
    return {
      verified,
      status: verified ? "verified_signed_claim" : "not_verified",
      attestation_id: lookup.row.attestation_id,
      product_id: lookup.row.product_id,
      seal_id: lookup.row.seal_id,
      record_hash: lookup.row.record_hash,
      verification: {
        valid: decision.valid === true,
        decision: decision.decision ?? null,
        cryptographic_status: decision.cryptographic_status ?? null,
        issuer_status: decision.issuer_status ?? null,
        claim_status: decision.claim_status ?? null,
        reasons: Array.isArray(decision.reasons) ? decision.reasons : [],
        expected_object_id_checked: Boolean(expectedObjectId),
      },
      physicalBinding: expectedObjectId
        ? decision.valid === true
          ? "matched_by_canonical_verifier"
          : "not_confirmed"
        : "not_checked",
      physical_authenticity: "not_proven",
      semantics:
        "The canonical verifier evaluated the issuer-signed claim and lifecycle. This does not prove the physical item is genuine or that a label/QR has not been copied.",
    };
  } catch {
    return {
      verified: false,
      status: "verifier_unavailable",
      error:
        "The canonical edge-router verifier could not be reached; no verification conclusion was reached.",
      attestation_id: lookup.row.attestation_id,
      physical_authenticity: "not_proven",
    };
  }
}

export function negotiateProtocolVersion(params: unknown): string {
  const asked = (params as { protocolVersion?: unknown } | undefined)
    ?.protocolVersion;
  return typeof asked === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked)
    ? asked
    : LATEST_PROTOCOL_VERSION;
}

function rpcResult(id: unknown, result: unknown): Response {
  return json(200, { jsonrpc: "2.0", id: id ?? null, result });
}

function rpcError(id: unknown, message: string, code = -32601): Response {
  return json(200, {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });
}

async function unpaidOrRefusedVerify(
  request: Request,
  env: X402Env | undefined,
  rawArgs: Record<string, unknown>,
  id: unknown,
  verifyApp?: X402VerifyBinding
): Promise<Response> {
  hydrateX402(env);
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  const resource = new URL(request.url).toString();
  // `tier` selects the price; it is not a seal argument, so strip it before
  // the seal-UUID checks (otherwise {tier:"ping"} would be refused as a bad seal).
  const { tier: tierArg, dry_run: dryArg, ...args } = rawArgs;
  const dryQuery = new URL(request.url).searchParams.get("dry_run");
  const isDry =
    dryArg === true ||
    dryArg === "true" ||
    dryQuery === "true" ||
    dryQuery === "1";
  const verifyUsd = x402PriceUsd(env?.X402_PRICE_USD);
  const tierReq = resolveTierRequest(
    typeof tierArg === "string" ? tierArg : resource,
    verifyUsd
  );
  if (!tierReq.ok) return json(tierReq.status, tierReq.body);
  const priceUsd = tierReq.priceUsd;
  if (!payTo) {
    return json(503, {
      error: "payments_not_configured",
      status: "not_configured",
      health: "/api/x402/health",
    });
  }

  const required = buildPaymentRequired({
    resource,
    priceUsd,
    payTo,
    description: "AuthiChain MCP verify",
    facilitator: x402AdvertisedFacilitator(),
    extraExtensions: retentionExtension(),
  });
  if (isDry) {
    // Free rehearsal of tools/call verify: same argument checks as the
    // unpaid path and the same quote. Never reads the registry, uses a free
    // call or settles; an attached payment proof is ignored and unspent.
    const refusal = unpaidSealRefusal(args);
    let errors: unknown[] = [];
    if (refusal) errors = [refusal.body];
    else if (Object.keys(args).length > 0) {
      const parsed = parseSealRequest(coerceSealBody(args));
      if (!parsed.ok) errors = [parsed.body];
    }
    const dry = {
      dryRun: true,
      charged: false,
      settled: false,
      tool: "verify",
      tier: tierReq.tier,
      priceUsd,
      valid: errors.length === 0,
      errors,
      paymentProofIgnored: Boolean(
        readPaymentProofHeader(name => request.headers.get(name))
      ),
      accepts: required.v2.accepts,
      next: "Call tools/call verify again without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE.",
    };
    return rpcResult(id, {
      content: [{ type: "text", text: JSON.stringify(dry, null, 2) }],
      structuredContent: dry,
    });
  }
  const proofHeader = readPaymentProofHeader(name => request.headers.get(name));
  const proof = parsePaymentHeader(proofHeader);
  if (!proof || !proofHeader) {
    const refusal = unpaidSealRefusal(args);
    if (refusal) return json(refusal.status, refusal.body);
    // HTTP quote crawlers get 402 for probe JSON with no sealId. This MCP
    // tool still refuses a non-empty argument that is not a seal UUID
    // before payment. Empty arguments stay the unpaid 402 quote.
    if (Object.keys(args).length > 0) {
      const parsed = parseSealRequest(coerceSealBody(args));
      if (!parsed.ok) return json(parsed.status, parsed.body);
    }
    return json(402, required.v2, required.headers);
  }

  const decision = await resolvePaidSealVerify({
    hasVerifyApp: Boolean(verifyApp),
    proofHeader,
    bodyText: JSON.stringify(args),
    resource,
    priceUsd,
    tier: tierReq.tier,
    verifyPriceUsd: verifyUsd,
    payTo,
    description: "AuthiChain MCP verify",
    facilitator: x402AdvertisedFacilitator(),
    extraExtensions: retentionExtension(),
    env,
    replayStore: scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com"),
  });
  if (decision.action === "answer") {
    if (decision.status !== 200) {
      return json(decision.status, decision.body, decision.headers);
    }
    const headers: Record<string, string> = { ...decision.headers };
    return json(
      200,
      {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(decision.body, null, 2),
            },
          ],
          structuredContent: decision.body,
        },
      },
      headers
    );
  }
  if (decision.action === "forward" && verifyApp) {
    // VERIFY_APP settles: guard the replay at this edge (CFA-343/351).
    return guardedForward({
      proofHeader,
      replayStore: scopedReplayStore(env?.X402_REPLAY_KV, "authichain-com"),
      sealId: typeof args.sealId === "string" ? args.sealId : null,
      forward: () =>
        forwardPaidVerifyMcp(verifyApp, request, proofHeader, args, id),
    });
  }
  // No registry lookup is bound here: refuse before settlePayment() so the
  // agent is never charged for an answer that cannot be real.
  return json(503, X402_REGISTRY_NOT_BOUND);
}

async function handleRpc(
  request: Request,
  env?: McpEnv,
  verifyApp?: X402VerifyBinding
): Promise<Response> {
  let body: {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return rpcError(null, "invalid JSON", -32700);
  }
  if (isModernRequest(request, body)) {
    return handleModernRpc(request, body, env, verifyApp);
  }
  const method = body.method ?? "";
  const id = body.id;

  /**
   * A JSON-RPC notification has no `id` member at all — not `id: null`,
   * which is a request with a null id. The transport spec requires a bare
   * 202 with no body for one. This endpoint used to answer
   * notifications/initialized with a full `result` object carrying
   * `id: null`, which is a protocol violation: strict clients (Claude's
   * remote connector among them) reject a response to a notification and
   * the session never finishes its handshake.
   */
  const isNotification =
    !Object.prototype.hasOwnProperty.call(body, "id") ||
    method.startsWith("notifications/");
  if (isNotification) {
    return new Response(null, {
      status: 202,
      headers: {
        "Cache-Control": "private, no-store",
        "Access-Control-Allow-Origin": "*",
        "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
      },
    });
  }

  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: negotiateProtocolVersion(body.params),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "authichain", version: SERVER_VERSION },
      instructions: SERVER_INSTRUCTIONS,
    });
  }

  // Liveness utility from the base protocol: an empty result, no side effects.
  if (method === "ping") {
    return rpcResult(id, {});
  }

  if (method === "tools/list") {
    hydrateX402(env);
    return rpcResult(id, { tools: mcpTools(env) });
  }

  if (method === "tools/call") {
    const params = (body.params ?? {}) as {
      name?: string;
      arguments?: Record<string, unknown>;
    };
    const name = params.name ?? "";
    if (name === "discover_services") {
      const catalog = buildAgentStoreCatalog(await x402Catalog(healthEnv(env)));
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(catalog, null, 2) }],
        structuredContent: catalog,
      });
    }
    if (name === "quote_service") {
      const x402 = await x402Catalog(healthEnv(env));
      const quote = quoteAgentService(
        params.arguments ?? {},
        buildAgentStoreCatalog(x402),
        x402
      );
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(quote.body, null, 2) }],
        structuredContent: quote.body,
        ...(quote.isError ? { isError: true } : {}),
      });
    }
    if (name === "negotiate") {
      const quote = negotiateQuote(
        params.arguments ?? {},
        negotiateRailTerms(env)
      );
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(quote.body, null, 2) }],
        structuredContent: quote.body,
        ...(quote.isError ? { isError: true } : {}),
      });
    }
    if (name === "get_dpp_workspace_checkout") {
      const offer = dppFirstEngagementOffer();
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(offer, null, 2) }],
        structuredContent: offer,
      });
    }
    if (name === "get_pricing" || name === "authichain_get_pricing") {
      hydrateX402(env);
      return rpcResult(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(mcpPricingDiscovery(env), null, 2),
          },
        ],
      });
    }
    if (name === "verify" || name === "authichain_verify_product") {
      const rawArgs = params.arguments ?? {};
      const args = rawArgs.sealId === undefined && rawArgs.seal_id !== undefined ? { ...rawArgs, sealId: rawArgs.seal_id } : rawArgs;
      return unpaidOrRefusedVerify(
        request,
        env,
        args,
        id,
        verifyApp
      );
    }
    if (name === "query_provenance" || name === "authichain_query_provenance") {
      const args = params.arguments ?? {};
      const assetId = args.assetId ?? args.asset_id ?? args.sealId ?? args.seal_id ?? args.serial ?? args.id;
      return rpcResult(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              await queryProvenanceWithRegistry(assetId, env),
              null,
              2
            ),
          },
        ],
      });
    }
    if (name === "verify_attestation") {
      const args = params.arguments ?? {};
      const result = await verifyPublishedAttestation(
        args.assetId ?? args.asset_id ?? args.sealId ?? args.seal_id ?? args.id,
        args.expectedObjectId ?? args.expected_object_id,
        env
      );
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        ...("verified" in result && result.verified !== true
          ? { isError: true }
          : {}),
      });
    }
    if (name === "verify_record") {
      const result = await verifyRecordTool(params.arguments ?? {}, {
        rpcUrl: (env as { POLYGON_RPC_URL?: string } | undefined)
          ?.POLYGON_RPC_URL,
      });
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        ...("error" in result ? { isError: true } : {}),
      });
    }
    if (name === "scan_living_qr") {
      const binding = env?.APP_WORKER;
      const fetchImpl: typeof fetch = binding
        ? (input, init) => binding.fetch(new Request(input, init))
        : globalThis.fetch;
      const result = await scanLivingQr(params.arguments ?? {}, fetchImpl);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result.body) }],
        ...(result.isError ? { isError: true } : {}),
      });
    }
    if (name === "dpp_readiness_check") {
      const args = params.arguments ?? {};
      const input = parseDppReadinessInput(k => args[k]);
      if (!input) {
        return rpcResult(id, {
          content: [
            {
              type: "text",
              text: `category is required, one of: ${DPP_CATEGORIES.map(c => c.id).join(", ")}`,
            },
          ],
          isError: true,
        });
      }
      // Live Stripe SKUs are listed on get_pricing; this tool still never pitches an audit.
      const result = scoreDppReadiness(input, { offerAudit: false });
      return rpcResult(id, {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                ...result,
                web: DPP_CHECK_URL,
                ...dppPaidOption(result.inScope),
              },
              null,
              2
            ),
          },
        ],
      });
    }
    return rpcResult(id, {
      content: [
        {
          type: "text",
          text: "Unknown tool. Use discover_services and quote_service (free, read-only Agent Store discovery/quotes), negotiate (free, non-binding capability quote), verify_attestation, verify_record, get_pricing, dpp_readiness_check, scan_living_qr, query_provenance, or verify (legacy x402).",
        },
      ],
      isError: true,
    });
  }

  return rpcError(id, `Method not found: ${method}`);
}

type RpcBody = {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: unknown;
};

function objectOrUndefined(
  value: unknown
): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A request is modern when either its header or its _meta says so. */
function isModernRequest(request: Request, body: RpcBody): boolean {
  if (request.headers.get("MCP-Protocol-Version") === MODERN_PROTOCOL_VERSION) {
    return true;
  }
  const meta = objectOrUndefined(objectOrUndefined(body?.params)?._meta);
  return meta?.["io.modelcontextprotocol/protocolVersion"] !== undefined;
}

function modernError(
  status: number,
  id: unknown,
  code: number,
  message: string,
  data?: unknown
): Response {
  return json(
    status,
    {
      jsonrpc: "2.0",
      id: typeof id === "string" || typeof id === "number" ? id : null,
      error: { code, message, ...(data === undefined ? {} : { data }) },
    },
    MODERN_HEADERS
  );
}

/** Header values may use the spec's `=?base64?...?=` sentinel for non-ASCII. */
export function decodeMcpHeaderValue(value: string | null): string | null {
  if (value === null) return null;
  const m = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(value);
  if (!m) return value;
  try {
    const bytes = Uint8Array.from(atob(m[1]), c => c.charCodeAt(0));
    // Workers' TextDecoder options type has no `fatal`, so decode leniently
    // and treat a replacement character as malformed UTF-8.
    const decoded = new TextDecoder().decode(bytes);
    return decoded.includes("\uFFFD") ? null : decoded;
  } catch {
    return null;
  }
}

/** Add resultType to a legacy JSON-RPC result and mark the response modern. */
async function asModernResponse(res: Response): Promise<Response> {
  const headers = new Headers(res.headers);
  headers.set("MCP-Protocol-Version", MODERN_PROTOCOL_VERSION);
  const text = await res.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return new Response(text, { status: res.status, headers });
  }
  const frame = objectOrUndefined(payload);
  const result = objectOrUndefined(frame?.result);
  if (frame && result && !("resultType" in result)) {
    frame.result = { resultType: "complete", ...result };
  }
  return new Response(JSON.stringify(payload), { status: res.status, headers });
}

/**
 * MCP 2026-07-28 adapter. Validates the per-request headers and _meta the
 * spec requires, answers server/discover and tools/list directly, and runs
 * tools/call through the same legacy dispatcher (with _meta removed) so tool
 * behaviour, payment checks and x402 refusals are identical in both eras.
 */
async function handleModernRpc(
  request: Request,
  body: RpcBody,
  env?: McpEnv,
  verifyApp?: X402VerifyBinding
): Promise<Response> {
  const id = body.id;
  const method = typeof body.method === "string" ? body.method : "";
  const params = objectOrUndefined(body.params);
  const meta = objectOrUndefined(params?._meta);
  const headerVersion = request.headers.get("MCP-Protocol-Version");
  const metaVersion = meta?.["io.modelcontextprotocol/protocolVersion"];

  if (
    !headerVersion ||
    typeof metaVersion !== "string" ||
    headerVersion !== metaVersion
  ) {
    return modernError(
      400,
      id,
      HEADER_MISMATCH,
      "Header mismatch: MCP-Protocol-Version header and _meta protocolVersion must both be present and equal"
    );
  }
  if (metaVersion !== MODERN_PROTOCOL_VERSION) {
    return modernError(
      400,
      id,
      UNSUPPORTED_PROTOCOL_VERSION,
      "Unsupported protocol version",
      {
        supported: [MODERN_PROTOCOL_VERSION, ...SUPPORTED_PROTOCOL_VERSIONS],
        requested: metaVersion,
      }
    );
  }
  if (!method || request.headers.get("Mcp-Method") !== method) {
    return modernError(
      400,
      id,
      HEADER_MISMATCH,
      "Header mismatch: Mcp-Method header must equal the request method"
    );
  }
  if (!Object.prototype.hasOwnProperty.call(body, "id")) {
    return new Response(null, {
      status: 202,
      headers: {
        "Cache-Control": "private, no-store",
        "Access-Control-Allow-Origin": "*",
        ...MODERN_HEADERS,
      },
    });
  }
  if (
    body.jsonrpc !== "2.0" ||
    (typeof id !== "string" && typeof id !== "number")
  ) {
    return modernError(400, id, -32600, "Invalid Request");
  }
  if (
    !objectOrUndefined(meta?.["io.modelcontextprotocol/clientCapabilities"])
  ) {
    return modernError(
      400,
      id,
      -32602,
      "Invalid params: _meta io.modelcontextprotocol/clientCapabilities is required"
    );
  }

  if (method === "server/discover") {
    return json(
      200,
      {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          supportedVersions: [
            MODERN_PROTOCOL_VERSION,
            ...SUPPORTED_PROTOCOL_VERSIONS,
          ],
          capabilities: { tools: { listChanged: false } },
          instructions: SERVER_INSTRUCTIONS,
          ttlMs: 0,
          cacheScope: "public",
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "authichain",
              version: SERVER_VERSION,
            },
          },
        },
      },
      MODERN_HEADERS
    );
  }

  if (method === "tools/list") {
    hydrateX402(env);
    // The list depends only on server configuration, never on the caller.
    return json(
      200,
      {
        jsonrpc: "2.0",
        id,
        result: {
          resultType: "complete",
          tools: mcpTools(env),
          ttlMs: 0,
          cacheScope: "public",
        },
      },
      MODERN_HEADERS
    );
  }

  if (method === "tools/call") {
    const name = typeof params?.name === "string" ? params.name : "";
    if (
      !name ||
      decodeMcpHeaderValue(request.headers.get("Mcp-Name")) !== name
    ) {
      return modernError(
        400,
        id,
        HEADER_MISMATCH,
        "Header mismatch: Mcp-Name header must equal params.name"
      );
    }
    const { _meta: _ignored, ...legacyParams } = params ?? {};
    const headers = new Headers(request.headers);
    headers.delete("MCP-Protocol-Version");
    headers.delete("Mcp-Method");
    headers.delete("Mcp-Name");
    const legacy = await handleRpc(
      new Request(request.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params: legacyParams,
        }),
      }),
      env,
      verifyApp
    );
    return asModernResponse(legacy);
  }

  // initialize, ping and notifications/initialized do not exist in 2026-07-28.
  return modernError(404, id, -32601, `Method not found: ${method}`);
}

const LIVING_QR_OBJECT_ID = /^qron:url:[0-9a-f]{8}$/;
const LIVING_QR_SCAN_ORIGIN = "https://authichain.com";
const LIVING_QR_DECISION_FIELDS = [
  "valid",
  "decision",
  "decision_contract",
  "cryptographic_status",
  "status",
  "error",
  "overall_valid",
] as const;

/** Public Decision v1 scan. The object id never chooses the host. */
export async function scanLivingQr(
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<{ isError: boolean; body: Record<string, unknown> }> {
  const objectId = String(args.object_id ?? args.objectId ?? "").trim();
  if (!LIVING_QR_OBJECT_ID.test(objectId)) {
    return {
      isError: true,
      body: {
        valid: false,
        decision: "indeterminate",
        decision_contract: "AuthiChain Verification Decision v1",
        error: "object_id_invalid",
        expected: "qron:url: plus 8 hex characters",
      },
    };
  }
  const scan = `${LIVING_QR_SCAN_ORIGIN}/qron/r/${encodeURIComponent(objectId)}`;
  try {
    const res = await fetchImpl(scan, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "authichain-suggestions-probe",
      },
      signal: AbortSignal.timeout(15000),
    });
    const parsed = await res.json().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        isError: true,
        body: {
          object_id: objectId,
          scan,
          http_status: res.status,
          valid: false,
          decision: "indeterminate",
          decision_contract: "AuthiChain Verification Decision v1",
          error: "qron_resolve_unreachable",
        },
      };
    }
    const source = parsed as Record<string, unknown>;
    const body: Record<string, unknown> = {
      object_id: objectId,
      scan,
      http_status: res.status,
    };
    for (const key of LIVING_QR_DECISION_FIELDS) {
      if (key in source) body[key] = source[key];
    }
    return { isError: false, body };
  } catch {
    return {
      isError: true,
      body: {
        object_id: objectId,
        scan,
        valid: false,
        decision: "indeterminate",
        decision_contract: "AuthiChain Verification Decision v1",
        error: "qron_resolve_unreachable",
      },
    };
  }
}

async function tryHandleMcpUnchecked(
  request: Request,
  env: McpEnv = {},
  verifyApp?: X402VerifyBinding
): Promise<Response | null> {
  const pathname = normalizePath(new URL(request.url).pathname);
  if ((GLAMA_CONNECTOR_CLAIM_PATHS as readonly string[]).includes(pathname)) {
    return glamaClaimResponse(request.method);
  }
  if (!isMcpPath(pathname)) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
        // Accept and MCP-Protocol-Version are sent by spec-conformant
        // clients on every call; omitting them here failed the preflight
        // for any browser-side MCP client before the request was made.
        "Access-Control-Allow-Headers":
          "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID, X-PAYMENT, PAYMENT-SIGNATURE",
        "Access-Control-Expose-Headers":
          "MCP-Protocol-Version, Mcp-Session-Id, WWW-Authenticate",
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  if (request.method === "HEAD") {
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "private, no-store",
        "CDN-Cache-Control": "no-store",
      },
    });
  }

  if (request.method === "GET") {
    /**
     * A spec client GETs the endpoint with Accept: text/event-stream to
     * open a server-initiated stream. This server has none — every reply
     * is the direct response to a POST — and the spec's answer for that
     * is 405, not a body of the wrong media type. Plain GETs (curl, the
     * registry crawler, a browser) still get the discovery JSON.
     */
    const accept = request.headers.get("Accept") ?? "";
    if (accept.includes("text/event-stream")) {
      return json(405, {
        error: "sse_stream_not_supported",
        note: "This endpoint answers each POST directly and opens no server-initiated stream. POST JSON-RPC to the same URL.",
      });
    }
    hydrateX402(env);
    return json(200, discoveryBody(env));
  }

  if (request.method === "POST") {
    return handleRpc(request, env, verifyApp);
  }

  return json(405, { error: "method not allowed" });
}

export async function tryHandleMcp(
  request: Request,
  env: McpEnv = {},
  verifyApp?: X402VerifyBinding
): Promise<Response | null> {
  if (!isMcpPath(new URL(request.url).pathname))
    return tryHandleMcpUnchecked(request, env, verifyApp);
  return withMcpOrigin(request, () =>
    tryHandleMcpUnchecked(request, env, verifyApp)
  );
}
