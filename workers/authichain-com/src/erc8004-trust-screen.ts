/**
 * ERC-8004 trust screen (read-only, Arc).
 *
 * Given an EVM address (the x402 payer, or a counterparty the request names)
 * and/or an ERC-8004 agentId, read the canonical ERC-8004 registries on Arc
 * over public JSON-RPC eth_call (no keys, no wallet, no writes, no gas) and
 * return a typed screen:
 *
 *   status  PASS | HOLD | INCONCLUSIVE
 *   reasons explicit codes (TRUST_SCREEN_REASONS), never a guessed pass
 *
 * Sources (verified 2026-12-23):
 *   - Network details: https://docs.arc.io/arc/references/connect-to-arc
 *     mainnet chain 5042, https://rpc.mainnet.arc.io; testnet chain 5042002,
 *     https://rpc.testnet.arc.io (eth_chainId on each RPC returns these).
 *   - Registry addresses: https://docs.arc.io/arc/references/contract-addresses
 *     (section "AI agents / ERC-8004"). On mainnet, the Reputation and
 *     Validation registries' getIdentityRegistry() both return the Identity
 *     Registry below, and all three report getVersion() "2.0.0".
 *   - View functions: https://eips.ethereum.org/EIPS/eip-8004
 *
 * Scope limits (stated in every result as `unknowns`):
 *   - ERC-8004 has no on-chain "agent by wallet" lookup. An address is
 *     screened by ERC-721 balanceOf (does it own any agent). Its agentId is
 *     only known when the caller passes one; we then check the address is
 *     the agent's owner or its verified agentWallet. eth_getLogs scans are
 *     not used: the Arc public RPC refuses log ranges of even 10,000 blocks.
 *   - Reputation getSummary is read over every client that left feedback
 *     (getClients), so it is not Sybil-filtered by trusted reviewers.
 *   - The agent registration file at agentURI is not fetched.
 *
 * Failure policy: any RPC error, rate limit or timeout resolves to
 * INCONCLUSIVE with rpc_unavailable / rpc_timeout. screenTrust never throws,
 * so it cannot block or break the paid flow it is attached to.
 */

// ------------------------------------------------------------- constants

export const TRUST_SCREEN_TYPE = "authichain.erc8004.trust-screen";
export const TRUST_SCREEN_VERSION = "erc8004-trust-screen/0.1";
export const TRUST_SCREEN_PATH = "/api/v1/trust-screen";
export const TRUST_SCREEN_TIMEOUT_MS = 2500;
export const TRUST_SCREEN_CACHE_TTL_MS = 60_000;
export const TRUST_SCREEN_FAILURE_CACHE_TTL_MS = 10_000;
export const TRUST_SCREEN_CACHE_MAX = 500;
/** Cap on clients passed to Reputation getSummary (gas of the eth_call). */
export const TRUST_SCREEN_MAX_CLIENTS = 100;
/** ERC-8004 validation responses are 0..100; at or above this is a pass. */
export const VALIDATION_PASS_THRESHOLD = 50;

export type ArcNetworkName = "arc-mainnet" | "arc-testnet";

export type ArcNetwork = {
  name: ArcNetworkName;
  chainId: number;
  caip2: string;
  rpcUrl: string;
  explorer: string;
  identityRegistry: string;
  reputationRegistry: string;
  validationRegistry: string;
  source: string;
};

const ARC_ADDRESSES_SOURCE =
  "https://docs.arc.io/arc/references/contract-addresses";

export const ARC_NETWORKS: Record<ArcNetworkName, ArcNetwork> = {
  "arc-mainnet": {
    name: "arc-mainnet",
    chainId: 5042,
    caip2: "eip155:5042",
    rpcUrl: "https://rpc.mainnet.arc.io",
    explorer: "https://explorer.arc.io",
    identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
    validationRegistry: "0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58",
    source: ARC_ADDRESSES_SOURCE,
  },
  "arc-testnet": {
    name: "arc-testnet",
    chainId: 5042002,
    caip2: "eip155:5042002",
    rpcUrl: "https://rpc.testnet.arc.io",
    explorer: "https://explorer.testnet.arc.io",
    identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    validationRegistry: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272",
    source: ARC_ADDRESSES_SOURCE,
  },
};

export const DEFAULT_ARC_NETWORK: ArcNetworkName = "arc-mainnet";

/**
 * 4-byte selectors (keccak256 of the signature). The test suite recomputes
 * each one with @noble/hashes so a typo cannot ship.
 */
export const SELECTORS = {
  "balanceOf(address)": "0x70a08231",
  "ownerOf(uint256)": "0x6352211e",
  "tokenURI(uint256)": "0xc87b56dd",
  "getAgentWallet(uint256)": "0x00339509",
  "getClients(uint256)": "0x42dd519c",
  "getSummary(uint256,address[],string,string)": "0x81bbba58",
  "getAgentValidations(uint256)": "0x8d5d0c2d",
  "getSummary(uint256,address[],string)": "0x1b7cabd6",
} as const;

export const TRUST_SCREEN_REASONS = [
  "invalid_input",
  "rpc_unavailable",
  "rpc_timeout",
  "not_registered",
  "agent_not_found",
  "registered",
  "agent_id_unresolved",
  "address_is_agent_owner",
  "address_is_agent_wallet",
  "address_not_bound_to_agent",
  "no_feedback",
  "feedback_positive",
  "feedback_neutral",
  "negative_reputation", "reputation_truncated",
  "no_validations",
  "validation_pending",
  "validation_passed",
  "validation_failed",
  "no_passed_validation",
] as const;

export type TrustScreenReason = (typeof TRUST_SCREEN_REASONS)[number];
export type TrustScreenStatus = "PASS" | "HOLD" | "INCONCLUSIVE";

export const TRUST_SCREEN_UNKNOWNS = [
  "agent_wallet_reverse_lookup_unavailable",
  "reputation_not_sybil_filtered",
  "registration_file_not_fetched",
  "not_a_safety_or_truth_verdict",
] as const;

export const TRUST_SCREEN_RULE =
  "PASS needs a registered agent (bound to the address when one is given), a passed validation from the configured trustedValidators allowlist (trusted-validator summary average response >= 50 from at least one response), no pending validation and no negative signal. Unfiltered validation values are only used for pending-request checks, not PASS/HOLD verdicts, and an empty or omitted trustedValidators allowlist fails closed to INCONCLUSIVE. Reputation feedback is reported but never passes on its own: summaries mix tags and scales and are not Sybil-filtered. Unregistered, unknown agentId, unbound address, a negative feedback summary or a failed trusted-validator validation is HOLD. Anything else, including any RPC failure, is INCONCLUSIVE.";

// ----------------------------------------------------------- input / types

export type TrustScreenInput = {
  address?: string | null;
  agentId?: string | number | bigint | null;
  network?: ArcNetworkName;
};

export type TrustScreenResult = {
  type: typeof TRUST_SCREEN_TYPE;
  version: typeof TRUST_SCREEN_VERSION;
  status: TrustScreenStatus;
  reasons: TrustScreenReason[];
  subject: { address: string | null; agentId: string | null };
  network: {
    name: ArcNetworkName;
    chainId: number;
    caip2: string;
    rpcUrl: string;
  };
  registries: {
    identity: string;
    reputation: string;
    validation: string;
    source: string;
  };
  blockNumber: string | null;
  identity: {
    /** true / false when read; null when not read (no RPC, bad input). */
    registered: boolean | null;
    ownedAgentCount: string | null;
    agentId: string | null;
    agentRegistry: string;
    owner: string | null;
    agentWallet: string | null;
    agentURI: string | null;
  };
  reputation: {
    clientCount: number;
    clientsSummarized: number;
    count: string;
    summaryValue: string;
    summaryValueDecimals: number;
  } | null;
  validation: {
    requestCount: number;
    count: string;
    averageResponse: number;
  } | null;
  checkedAt: string;
  rule: string;
  unknowns: string[];
  error?: string;
};

export type TrustScreenOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
  /** Set false to bypass the in-memory cache (tests). Default true. */
  cache?: boolean;
  /** Override the RPC URL (tests). The registry addresses never change. */
  rpcUrl?: string;
  /** Allowlist of trusted ERC-8004 validator addresses. Empty/omitted fails closed. */
  trustedValidators?: string[];
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const AGENT_ID_RE = /^(0|[1-9][0-9]{0,77})$/;
const UINT256_MAX = (1n << 256n) - 1n;

export type ParsedTrustInput =
  | {
      ok: true;
      address: string | null;
      agentId: bigint | null;
      network: ArcNetworkName;
    }
  | { ok: false; detail: string };

/** Validate an address / agentId pair. At least one is required. */
export function parseTrustScreenInput(input: {
  address?: unknown;
  agentId?: unknown;
  network?: unknown;
}): ParsedTrustInput {
  const network =
    input.network === undefined ||
    input.network === null ||
    input.network === ""
      ? DEFAULT_ARC_NETWORK
      : input.network;
  if (network !== "arc-mainnet" && network !== "arc-testnet") {
    return { ok: false, detail: "network must be arc-mainnet or arc-testnet." };
  }
  let address: string | null = null;
  if (
    input.address !== undefined &&
    input.address !== null &&
    input.address !== ""
  ) {
    if (
      typeof input.address !== "string" ||
      !ADDRESS_RE.test(input.address.trim())
    ) {
      return {
        ok: false,
        detail: "address must be a 0x-prefixed 20-byte hex address.",
      };
    }
    address = input.address.trim().toLowerCase();
  }
  let agentId: bigint | null = null;
  if (
    input.agentId !== undefined &&
    input.agentId !== null &&
    input.agentId !== ""
  ) {
    const raw =
      typeof input.agentId === "bigint"
        ? input.agentId.toString()
        : typeof input.agentId === "number" &&
            Number.isSafeInteger(input.agentId)
          ? String(input.agentId)
          : typeof input.agentId === "string"
            ? input.agentId.trim()
            : "";
    if (!AGENT_ID_RE.test(raw) || BigInt(raw) > UINT256_MAX) {
      return {
        ok: false,
        detail: "agentId must be a non-negative decimal integer (uint256).",
      };
    }
    agentId = BigInt(raw);
  }
  if (address === null && agentId === null) {
    return {
      ok: false,
      detail: "Send address=0x... and/or agentId=<decimal>.",
    };
  }
  return { ok: true, address, agentId, network };
}

// ------------------------------------------------------------ ABI helpers

const word = (n: bigint): string => n.toString(16).padStart(64, "0");
const addrWord = (a: string): string =>
  a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

export function encodeCall(selector: string, ...words: string[]): string {
  return selector + words.join("");
}

/** getSummary(uint256 agentId, address[] clients, string "", string "") */
export function encodeReputationSummary(
  agentId: bigint,
  clients: string[]
): string {
  const n = BigInt(clients.length);
  const offArr = 0x80n;
  const offTag1 = offArr + 32n * (1n + n);
  const offTag2 = offTag1 + 32n;
  return (
    SELECTORS["getSummary(uint256,address[],string,string)"] +
    word(agentId) +
    word(offArr) +
    word(offTag1) +
    word(offTag2) +
    word(n) +
    clients.map(addrWord).join("") +
    word(0n) +
    word(0n)
  );
}

/** getSummary(uint256 agentId, address[] validators = [], string tag = "") */
export function encodeValidationSummary(
  agentId: bigint,
  validators: string[] = []
): string {
  const n = BigInt(validators.length);
  const offArr = 0x60n;
  const offTag = offArr + 32n * (1n + n);
  return (
    SELECTORS["getSummary(uint256,address[],string)"] +
    word(agentId) +
    word(offArr) +
    word(offTag) +
    word(n) +
    validators.map(addrWord).join("") +
    word(0n)
  );
}

class AbiError extends Error {}

function words(hex: string): string[] {
  const h = hex.replace(/^0x/, "");
  if (h.length % 64 !== 0) throw new AbiError("abi: unaligned return data");
  const out: string[] = [];
  for (let i = 0; i < h.length; i += 64) out.push(h.slice(i, i + 64));
  return out;
}

function wordAt(ws: string[], i: number): bigint {
  if (i < 0 || i >= ws.length) throw new AbiError("abi: short return data");
  return BigInt(`0x${ws[i]}`);
}

export function decodeUint(hex: string, index = 0): bigint {
  return wordAt(words(hex), index);
}

export function decodeInt(hex: string, index = 0): bigint {
  const v = decodeUint(hex, index);
  return v >= 1n << 255n ? v - (1n << 256n) : v;
}

export function decodeAddress(hex: string, index = 0): string {
  const v = decodeUint(hex, index);
  if (v >> 160n !== 0n) throw new AbiError("abi: not an address");
  return `0x${v.toString(16).padStart(40, "0")}`;
}

/** First return value as a dynamic string. */
export function decodeString(hex: string): string {
  const ws = words(hex);
  const off = Number(wordAt(ws, 0)) / 32;
  const len = Number(wordAt(ws, off));
  const h = ws
    .slice(off + 1)
    .join("")
    .slice(0, len * 2);
  if (h.length !== len * 2) throw new AbiError("abi: short string");
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++)
    bytes[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder().decode(bytes);
}

/** First return value as a dynamic array of 32-byte words. */
export function decodeWordArray(hex: string): string[] {
  const ws = words(hex);
  const off = Number(wordAt(ws, 0)) / 32;
  const len = Number(wordAt(ws, off));
  if (off + 1 + len > ws.length) throw new AbiError("abi: short array");
  return ws.slice(off + 1, off + 1 + len);
}

export function decodeAddressArray(hex: string): string[] {
  return decodeWordArray(hex).map(w => `0x${w.slice(24)}`);
}

// --------------------------------------------------------------- JSON-RPC

type RpcCall = { to: string; data: string } | { method: "eth_blockNumber" };
type RpcAnswer =
  | { ok: true; result: string }
  | { ok: false; reverted: boolean; message: string };

class RpcUnavailable extends Error {
  constructor(
    message: string,
    readonly timeout = false
  ) {
    super(message);
  }
}

function isRevert(
  err: { code?: number; message?: string } | undefined
): boolean {
  const m = String(err?.message ?? "").toLowerCase();
  return (
    err?.code === 3 || m.includes("execution reverted") || m.includes("revert")
  );
}

/** One JSON-RPC batch. Transport, HTTP, rate-limit or shape errors throw RpcUnavailable. */
async function rpcBatch(
  url: string,
  calls: RpcCall[],
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<RpcAnswer[]> {
  const body = calls.map((c, id) =>
    "method" in c
      ? { jsonrpc: "2.0", id, method: c.method, params: [] }
      : {
          jsonrpc: "2.0",
          id,
          method: "eth_call",
          params: [{ to: c.to, data: c.data }, "latest"],
        }
  );
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    const timedOut =
      signal.aborted ||
      (err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError"));
    throw new RpcUnavailable(
      timedOut ? "rpc timeout" : "rpc network error",
      timedOut
    );
  }
  if (!res.ok) throw new RpcUnavailable(`rpc http ${res.status}`);
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    throw new RpcUnavailable(
      signal.aborted ? "rpc timeout" : "rpc bad json",
      signal.aborted
    );
  }
  if (!Array.isArray(parsed))
    throw new RpcUnavailable("rpc batch not supported");
  const byId = new Map<
    number,
    { result?: unknown; error?: { code?: number; message?: string } }
  >();
  for (const r of parsed) {
    if (
      r &&
      typeof r === "object" &&
      typeof (r as { id?: unknown }).id === "number"
    ) {
      byId.set((r as { id: number }).id, r as never);
    }
  }
  return calls.map((_, id) => {
    const r = byId.get(id);
    if (!r) throw new RpcUnavailable("rpc missing batch answer");
    if (r.error) {
      // A revert is an answer (e.g. ownerOf on an unknown id). Anything
      // else (rate limit, internal error) means the chain was not read.
      if (!isRevert(r.error))
        throw new RpcUnavailable(`rpc error ${r.error.code ?? ""}`.trim());
      return {
        ok: false,
        reverted: true,
        message: String(r.error.message ?? "reverted"),
      };
    }
    if (typeof r.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(r.result)) {
      throw new RpcUnavailable("rpc bad result");
    }
    return { ok: true, result: r.result };
  });
}

function must(a: RpcAnswer): string {
  if (!a.ok) throw new RpcUnavailable("unexpected revert");
  return a.result;
}

// ------------------------------------------------------------------ cache

const cache = new Map<string, { expires: number; result: TrustScreenResult }>();

export function clearTrustScreenCache(): void {
  cache.clear();
}

function normalizeValidators(list?: string[]): string[] {
  if (!list || list.length === 0) return [];
  const seen = new Set<string>();
  for (const v of list) {
    if (typeof v === "string" && ADDRESS_RE.test(v.trim())) {
      seen.add(v.trim().toLowerCase());
    }
  }
  return Array.from(seen).sort();
}

function cacheKey(
  p: Extract<ParsedTrustInput, { ok: true }>,
  trustedValidators: string[]
): string {
  return `${p.network}|${p.address ?? ""}|${p.agentId?.toString() ?? ""}|${trustedValidators.join(",")}`;
}

function cachePut(
  key: string,
  result: TrustScreenResult,
  ttl: number,
  now: number
) {
  if (cache.size >= TRUST_SCREEN_CACHE_MAX) {
    // Drop the oldest insertion (Map keeps insertion order).
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, { expires: now + ttl, result });
}

// ------------------------------------------------------------------ screen

function base(
  net: ArcNetwork,
  subject: { address: string | null; agentId: string | null },
  checkedAt: string,
  rpcUrl: string
): TrustScreenResult {
  return {
    type: TRUST_SCREEN_TYPE,
    version: TRUST_SCREEN_VERSION,
    status: "INCONCLUSIVE",
    reasons: [],
    subject,
    network: { name: net.name, chainId: net.chainId, caip2: net.caip2, rpcUrl },
    registries: {
      identity: net.identityRegistry,
      reputation: net.reputationRegistry,
      validation: net.validationRegistry,
      source: net.source,
    },
    blockNumber: null,
    identity: {
      registered: null,
      ownedAgentCount: null,
      agentId: subject.agentId,
      agentRegistry: `${net.caip2}:${net.identityRegistry}`,
      owner: null,
      agentWallet: null,
      agentURI: null,
    },
    reputation: null,
    validation: null,
    checkedAt,
    rule: TRUST_SCREEN_RULE,
    unknowns: [...TRUST_SCREEN_UNKNOWNS],
  };
}

/** Decide status from the reasons gathered. Pure; exported for tests. */
export function decideStatus(reasons: TrustScreenReason[]): TrustScreenStatus {
  const has = (r: TrustScreenReason) => reasons.includes(r);
  if (has("invalid_input") || has("rpc_unavailable") || has("rpc_timeout")) {
    return "INCONCLUSIVE";
  }
  if (
    has("not_registered") ||
    has("agent_not_found") ||
    has("address_not_bound_to_agent") ||
    has("negative_reputation") ||
    has("validation_failed")
  ) {
    return "HOLD";
  }
  if (has("agent_id_unresolved") || has("validation_pending") || has("reputation_truncated"))
    return "INCONCLUSIVE";
  // Feedback alone never passes: only a validator attestation does.
  return has("registered") && has("validation_passed")
    ? "PASS"
    : "INCONCLUSIVE";
}

/**
 * Screen one address and/or agentId against the Arc ERC-8004 registries.
 * Never throws; a failure is INCONCLUSIVE.
 */
export async function screenTrust(
  input: TrustScreenInput,
  opts: TrustScreenOptions = {}
): Promise<TrustScreenResult> {
  const now = opts.now ?? (() => new Date());
  const parsed = parseTrustScreenInput(input);
  const checkedAt = now().toISOString();
  if (!parsed.ok) {
    return inconclusiveResult(input, "invalid_input", parsed.detail, now());
  }
  const useCache = opts.cache !== false;
  const trustedValidators = normalizeValidators(opts.trustedValidators);
  const key = cacheKey(parsed, trustedValidators);
  const t = now().getTime();
  if (useCache) {
    const hit = cache.get(key);
    if (hit && hit.expires > t) return hit.result;
    if (hit) cache.delete(key);
  }
  const result = await screenUncached(parsed, opts, checkedAt);
  if (useCache) {
    const failed =
      result.reasons.includes("rpc_unavailable") ||
      result.reasons.includes("rpc_timeout");
    cachePut(
      key,
      result,
      failed ? TRUST_SCREEN_FAILURE_CACHE_TTL_MS : TRUST_SCREEN_CACHE_TTL_MS,
      t
    );
  }
  return result;
}

async function screenUncached(
  p: Extract<ParsedTrustInput, { ok: true }>,
  opts: TrustScreenOptions,
  checkedAt: string
): Promise<TrustScreenResult> {
  const net = ARC_NETWORKS[p.network];
  const rpcUrl = opts.rpcUrl ?? net.rpcUrl;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? TRUST_SCREEN_TIMEOUT_MS);
  const agentIdStr = p.agentId?.toString() ?? null;
  const trustedValidators = normalizeValidators(opts.trustedValidators);
  const r = base(
    net,
    { address: p.address, agentId: agentIdStr },
    checkedAt,
    rpcUrl
  );
  const reasons: TrustScreenReason[] = [];
  try {
    // Round 1: everything that does not depend on another answer.
    const calls: RpcCall[] = [{ method: "eth_blockNumber" }];
    const idx: Record<string, number> = {};
    const add = (name: string, c: RpcCall) => {
      idx[name] = calls.length;
      calls.push(c);
    };
    if (p.address) {
      add("balanceOf", {
        to: net.identityRegistry,
        data: encodeCall(SELECTORS["balanceOf(address)"], addrWord(p.address)),
      });
    }
    if (p.agentId !== null) {
      const id = word(p.agentId);
      add("ownerOf", {
        to: net.identityRegistry,
        data: encodeCall(SELECTORS["ownerOf(uint256)"], id),
      });
      add("tokenURI", {
        to: net.identityRegistry,
        data: encodeCall(SELECTORS["tokenURI(uint256)"], id),
      });
      add("agentWallet", {
        to: net.identityRegistry,
        data: encodeCall(SELECTORS["getAgentWallet(uint256)"], id),
      });
      add("clients", {
        to: net.reputationRegistry,
        data: encodeCall(SELECTORS["getClients(uint256)"], id),
      });
      add("validations", {
        to: net.validationRegistry,
        data: encodeCall(SELECTORS["getAgentValidations(uint256)"], id),
      });
      add("valSummary", {
        to: net.validationRegistry,
        data: encodeValidationSummary(p.agentId),
      });
      if (trustedValidators.length > 0) {
        add("trustedValSummary", {
          to: net.validationRegistry,
          data: encodeValidationSummary(p.agentId, trustedValidators),
        });
      }
    }
    const a = await rpcBatch(rpcUrl, calls, fetchImpl, signal);
    r.blockNumber = BigInt(must(a[0])).toString();

    if (p.address) {
      const owned = decodeUint(must(a[idx.balanceOf]));
      r.identity.ownedAgentCount = owned.toString();
      if (p.agentId === null) {
        r.identity.registered = owned > 0n;
        if (owned === 0n) reasons.push("not_registered");
        else
          reasons.push(
            "registered",
            "address_is_agent_owner",
            "agent_id_unresolved"
          );
      }
    }

    if (p.agentId !== null) {
      const owner = a[idx.ownerOf];
      if (!owner.ok) {
        // ERC721NonexistentToken: no such agent.
        r.identity.registered = false;
        reasons.push("agent_not_found");
      } else {
        r.identity.registered = true;
        r.identity.owner = decodeAddress(owner.result);
        const uri = a[idx.tokenURI];
        r.identity.agentURI = uri.ok ? decodeString(uri.result) : null;
        const wallet = a[idx.agentWallet];
        const w = wallet.ok ? decodeAddress(wallet.result) : null;
        r.identity.agentWallet = w && /^0x0{40}$/.test(w) ? null : w;
        reasons.push("registered");
        if (p.address) {
          if (p.address === r.identity.owner)
            reasons.push("address_is_agent_owner");
          else if (p.address === r.identity.agentWallet)
            reasons.push("address_is_agent_wallet");
          else reasons.push("address_not_bound_to_agent");
        }

        // Validation registry.
        const reqs = decodeWordArray(must(a[idx.validations]));
        const vs = must(a[idx.valSummary]);
        const vCount = decodeUint(vs, 0);
        const vAvg = Number(decodeUint(vs, 1));
        r.validation = {
          requestCount: reqs.length,
          count: vCount.toString(),
          averageResponse: vAvg,
        };
        const trustedVs =
          trustedValidators.length > 0
            ? must(a[idx.trustedValSummary])
            : null;
        const tvCount = trustedVs ? decodeUint(trustedVs, 0) : 0n;
        const tvAvg = trustedVs ? Number(decodeUint(trustedVs, 1)) : 0;
        if (reqs.length === 0) reasons.push("no_validations");
        else if (vCount === 0n) reasons.push("validation_pending");
        else if (trustedValidators.length > 0 && tvCount > 0n && tvAvg >= VALIDATION_PASS_THRESHOLD && vCount < BigInt(reqs.length))
          reasons.push("validation_pending");
        else if (trustedValidators.length === 0 || tvCount === 0n) {
          // Fail closed: require a configured trusted validator before emitting validation_passed.
        } else if (tvAvg >= VALIDATION_PASS_THRESHOLD)
          reasons.push("validation_passed");
        else reasons.push("validation_failed");

        // Reputation registry. getSummary needs a non-empty client list.
        const clients = decodeAddressArray(must(a[idx.clients]));
        if (clients.length === 0) {
          r.reputation = {
            clientCount: 0,
            clientsSummarized: 0,
            count: "0",
            summaryValue: "0",
            summaryValueDecimals: 0,
          };
          reasons.push("no_feedback");
        } else {
          const used = clients.slice(0, TRUST_SCREEN_MAX_CLIENTS);
          const [s] = await rpcBatch(
            rpcUrl,
            [
              {
                to: net.reputationRegistry,
                data: encodeReputationSummary(p.agentId, used),
              },
            ],
            fetchImpl,
            signal
          );
          const sum = must(s);
          const count = decodeUint(sum, 0);
          const value = decodeInt(sum, 1);
          const decimals = Number(decodeUint(sum, 2));
          r.reputation = {
            clientCount: clients.length,
            clientsSummarized: used.length,
            count: count.toString(),
            summaryValue: value.toString(),
            summaryValueDecimals: decimals,
          };
          if (count === 0n) reasons.push("no_feedback");
          else if (value < 0n) reasons.push("negative_reputation");
          else if (value > 0n) reasons.push("feedback_positive");
          else reasons.push("feedback_neutral"); if (used.length < clients.length) reasons.push("reputation_truncated");
        }
      }
    }
  } catch (err) {
    const timeout =
      err instanceof RpcUnavailable ? err.timeout : signal.aborted;
    r.reasons = [timeout ? "rpc_timeout" : "rpc_unavailable"];
    r.status = "INCONCLUSIVE";
    r.error =
      err instanceof RpcUnavailable || err instanceof AbiError
        ? err.message
        : "screen failed";
    return r;
  }
  r.status = decideStatus(reasons);
  if (
    r.status === "INCONCLUSIVE" &&
    !reasons.includes("agent_id_unresolved") &&
    !reasons.includes("validation_pending") && !reasons.includes("reputation_truncated")
  ) {
    reasons.push("no_passed_validation");
  }
  r.reasons = reasons;
  return r;
}

/** An INCONCLUSIVE result for a screen that could not run. */
export function inconclusiveResult(
  input: TrustScreenInput,
  reason: "rpc_unavailable" | "rpc_timeout" | "invalid_input",
  detail: string,
  now: Date = new Date()
): TrustScreenResult {
  const net =
    ARC_NETWORKS[
      input.network === "arc-testnet" ? "arc-testnet" : DEFAULT_ARC_NETWORK
    ];
  const r = base(
    net,
    {
      address: typeof input.address === "string" ? input.address : null,
      agentId:
        !(typeof input.agentId === "string" || typeof input.agentId === "number" || typeof input.agentId === "bigint")
          ? null
          : String(input.agentId),
    },
    now.toISOString(),
    net.rpcUrl
  );
  r.reasons = [reason];
  r.error = detail;
  return r;
}

// -------------------------------------------------------- receipt helper
export function parseTrustedValidators(raw?: string): string[] { if (!raw) return []; return raw.split(",").map(s => s.trim()).filter(s => /^0x[0-9a-fA-F]{40}$/.test(s)).map(s => s.toLowerCase()); }

export type TrustScreenRunner = (
  input: TrustScreenInput, env?: TrustScreenEnv, opts?: TrustScreenOptions
) => Promise<TrustScreenResult>;

export const liveTrustScreen: TrustScreenRunner =(input, env, opts) => screenTrust(input, { ...opts, trustedValidators: opts?.trustedValidators ?? parseTrustedValidators(env?.ERC8004_TRUSTED_VALIDATORS) });

export type ReceiptTrustScreen = {
  version: typeof TRUST_SCREEN_VERSION;
  basis: string;
  payer: TrustScreenResult;
  counterparty?: TrustScreenResult;
};

export const RECEIPT_TRUST_SCREEN_BASIS =
  "Read-only ERC-8004 lookup on Arc mainnet, after settlement. payer is the x402 settlement payer address (settled on its own network; the same address is looked up on Arc). counterparty is the address and/or agentId the request named. Advisory only: it never changes price, payTo or settlement.";

/**
 * Build the receipt's trust_screen block. Never throws and never takes
 * longer than the screen's own timeout (plus a small guard).
 */
export async function receiptTrustScreen(
  runner: TrustScreenRunner,
  payer: string,
  counterparty: { address?: unknown; agentId?: unknown } | null, env?: TrustScreenEnv
): Promise<ReceiptTrustScreen> {
  const safe = async (input: TrustScreenInput): Promise<TrustScreenResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const guard = new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), TRUST_SCREEN_TIMEOUT_MS + 1000);
      });
      const out = await Promise.race([runner(input, env), guard]);
      return (
        out ?? inconclusiveResult(input, "rpc_timeout", "screen timed out")
      );
    } catch {
      return inconclusiveResult(input, "rpc_unavailable", "screen failed");
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const tasks: Array<Promise<TrustScreenResult>> = [safe({ address: payer })];
  if (counterparty) {
    tasks.push(
      safe({
        address: counterparty.address as string | null | undefined,
        agentId: counterparty.agentId as string | number | null | undefined,
      })
    );
  }
  const [p, c] = await Promise.all(tasks);
  return {
    version: TRUST_SCREEN_VERSION,
    basis: RECEIPT_TRUST_SCREEN_BASIS,
    payer: p,
    ...(c ? { counterparty: c } : {}),
  };
}

/**
 * The counterparty an agent-verify body names, if any: `counterparty`
 * (0x address) and/or `counterpartyAgentId`. Malformed values are kept so
 * the screen reports invalid_input; they never refuse the paid call.
 */
export function counterpartyFromBody(
  body: Record<string, unknown> | null | undefined
): { address?: unknown; agentId?: unknown } | null {
  if (!body || typeof body !== "object") return null;
  const address = body.counterparty;
  const agentId = body.counterpartyAgentId;
  const present = (v: unknown) => v !== undefined && v !== null && v !== "";
  if (!present(address) && !present(agentId)) return null;
  return {
    ...(present(address) ? { address } : {}),
    ...(present(agentId) ? { agentId } : {}),
  };
}

// ------------------------------------------------------- free GET endpoint

export type TrustScreenEnv = { ERC8004_TRUST_SCREEN?: string; ERC8004_TRUSTED_VALIDATORS?: string };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...CORS,
      ...headers,
    },
  });
}

/**
 * GET /api/v1/trust-screen?address=0x...&agentId=<n>&network=arc-mainnet
 * Free and read-only. Results are cached for 60 s (10 s for RPC failures)
 * in the isolate and marked cacheable for shared caches.
 */
export async function tryHandleTrustScreen(
  request: Request,
  env?: TrustScreenEnv,
  opts?: TrustScreenOptions
): Promise<Response | null> {
  const url = new URL(request.url);
  if (
    url.pathname !== TRUST_SCREEN_PATH &&
    url.pathname !== `${TRUST_SCREEN_PATH}/`
  ) {
    return null;
  }
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse(
      405,
      { error: "method_not_allowed", detail: "GET only." },
      { Allow: "GET, HEAD, OPTIONS" }
    );
  }
  if ((env?.ERC8004_TRUST_SCREEN ?? "").toLowerCase() === "off") {
    return jsonResponse(
      503,
      { error: "trust_screen_disabled" },
      { "Cache-Control": "no-store" }
    );
  }
  const q = url.searchParams;
  const parsed = parseTrustScreenInput({
    address: q.get("address"),
    agentId: q.get("agentId") ?? q.get("agent_id"),
    network: q.get("network"),
  });
  if (!parsed.ok) {
    return jsonResponse(
      400,
      {
        error: "invalid_input",
        detail: parsed.detail,
        example: `${TRUST_SCREEN_PATH}?address=0x0000000000000000000000000000000000000000`,
      },
      { "Cache-Control": "no-store" }
    );
  }
  const result = await screenTrust(
    {
      address: parsed.address,
      agentId: parsed.agentId,
      network: parsed.network,
    },
    { ...opts, trustedValidators: opts?.trustedValidators ?? parseTrustedValidators(env?.ERC8004_TRUSTED_VALIDATORS) }
  );
  const failed =
    result.reasons.includes("rpc_unavailable") ||
    result.reasons.includes("rpc_timeout");
  const maxAge = Math.floor(
    (failed ? TRUST_SCREEN_FAILURE_CACHE_TTL_MS : TRUST_SCREEN_CACHE_TTL_MS) /
      1000
  );
  const res = jsonResponse(200, result, {
    "Cache-Control": `public, max-age=${maxAge}, s-maxage=${maxAge}`,
  });
  return request.method === "HEAD"
    ? new Response(null, { status: 200, headers: res.headers })
    : res;
}
