import { BASE_USDC, TOKENOMICS_PAY_TO } from "../../../scripts/lib/evm-chains";
import { isPersonalSignBy } from "./eip191";

export const QUICKCHECK_SERVICE_ID = "mcp.a2a.quickcheck.29";
export const QUICKCHECK_PRICE_USD = 29;
export const QUICKCHECK_AMOUNT_ATOMIC = "29000000";
export const QUICKCHECK_ORDER_PATH = "/api/agent-store/quickcheck";
const BASE_CHAIN_ID = "0x2105";
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const ORDER_TTL_MS = 20 * 60 * 1000;
const DELIVERY_LEASE_MS = 90 * 1000;

type D1Result = { success?: boolean; meta?: { changes?: number } };
type D1BoundStatement = {
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<D1Result>;
};
type D1Statement = {
  bind(...values: unknown[]): D1BoundStatement;
};
export type QuickCheckD1 = { prepare(sql: string): D1Statement };

export type QuickCheckEnv = {
  DB?: QuickCheckD1;
  X402_PAY_TO?: string;
  X402_USDC_ASSET?: string;
  RECEIPT_RPC_URL?: string;
};

type OrderStatus =
  | "created"
  | "authorized"
  | "paid"
  | "delivering"
  | "delivered"
  | "delivery_failed";

type QuickCheckOrder = {
  order_id: string;
  protocol: "mcp" | "a2a";
  endpoint_url: string;
  tool_names_json: string;
  buyer_address: string;
  pay_to: string;
  token_address: string;
  amount_atomic: string;
  authorization_message: string;
  authorization_signature: string | null;
  expires_at: string;
  status: OrderStatus;
  payment_tx_hash: string | null;
  payment_block_number: number | null;
  delivery_report_json: string | null;
  delivery_sha256: string | null;
  delivery_error: string | null;
  delivery_attempts: number;
  delivery_lease_until: string | null;
  delivery_lease_token: string | null;
};

type QuickCheckReport = {
  schema: "https://authichain.com/schemas/quickcheck-report/v1";
  service_id: typeof QUICKCHECK_SERVICE_ID;
  protocol: "mcp" | "a2a";
  checked_at: string;
  endpoint: string;
  outcome: "passed" | "partial" | "failed" | "unavailable";
  checks: Record<string, unknown>;
  tools_or_skills: Array<Record<string, unknown>>;
  limitations: string[];
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "CDN-Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeAddress(value: unknown): string | null {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value))
    return null;
  return value.toLowerCase();
}

function normalizeTxHash(value: unknown): string | null {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value))
    return null;
  return value.toLowerCase();
}

/**
 * Restrict paid endpoint probes to public HTTPS DNS names. Redirects are
 * separately refused at fetch time. No buyer credentials or cookies are sent.
 * IP-literal, local, link-local, single-label, and common DNS-rebinding
 * convenience domains are intentionally excluded.
 */
export function normalizePublicEndpoint(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const blockedSuffixes = [
    ".localhost",
    ".local",
    ".internal",
    ".test",
    ".example",
    ".invalid",
    ".onion",
  ];
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== "443") ||
    !host.includes(".") ||
    host.includes(":") ||
    /^\d+(?:\.\d+){0,3}$/.test(host) ||
    host === "localhost" ||
    host === "metadata.google.internal" ||
    blockedSuffixes.some(suffix => host.endsWith(suffix)) ||
    ["nip.io", "sslip.io", "localtest.me", "lvh.me"].some(
      suffix => host === suffix || host.endsWith("." + suffix)
    )
  ) {
    return null;
  }
  url.hash = "";
  return url.toString();
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (!isRecord(value)) return JSON.stringify(value);
  const keys = Object.keys(value).sort();
  return (
    "{" +
    keys
      .map(key => JSON.stringify(key) + ":" + stableJson(value[key]))
      .join(",") +
    "}"
  );
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function buildQuickCheckAuthorizationMessage(input: {
  orderId: string;
  protocol: "mcp" | "a2a";
  endpointUrl: string;
  toolNames: string[];
  buyerAddress: string;
  payTo?: string;
  expiresAt: string;
  nonce: string;
}): string {
  return [
    "AUTHICHAIN QUICKCHECK PURCHASE AUTHORIZATION V1",
    "service_id=" + QUICKCHECK_SERVICE_ID,
    "price_usd=29.00",
    "amount_atomic=" + QUICKCHECK_AMOUNT_ATOMIC,
    "currency=USDC",
    "network=base",
    "chain_id=8453",
    "token=" + BASE_USDC.toLowerCase(),
    "pay_to=" + (input.payTo ?? TOKENOMICS_PAY_TO).toLowerCase(),
    "buyer=" + input.buyerAddress.toLowerCase(),
    "order_id=" + input.orderId,
    "protocol=" + input.protocol,
    "endpoint=" + input.endpointUrl,
    "tool_or_skill_names=" + input.toolNames.join(","),
    "expires_at=" + input.expiresAt,
    "nonce=" + input.nonce,
    "scope=public endpoint discovery and schema diagnostics only; no credentials; no tool invocation; no production writes",
  ].join("\n");
}

function paymentInstructions(order: QuickCheckOrder) {
  return {
    scheme: "base-usdc-transfer",
    network: "Base",
    chain_id: 8453,
    token: order.token_address,
    token_symbol: "USDC",
    token_decimals: 6,
    pay_to: order.pay_to,
    amount_atomic: order.amount_atomic,
    amount_usdc: "29.00",
    exact_amount_required: true,
    transaction: "ERC-20 transfer(address,uint256)",
    buyer_authorization: {
      scheme: "EIP-191 personal_sign",
      message: order.authorization_message,
      signature: order.authorization_signature,
    },
    settlement: {
      submit_to: QUICKCHECK_ORDER_PATH + "/settle",
      field: "transaction_hash",
      required_evidence:
        "Successful Base mainnet receipt, exact USDC Transfer event from the authorized buyer to AuthiChain's treasury, canonical block hash, and Base safe-block inclusion.",
    },
  };
}

async function readBoundedBody(request: Request): Promise<string | null> {
  const claimed = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(claimed) && claimed > MAX_BODY_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function readBoundedResponse(response: Response): Promise<string> {
  const claimed = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(claimed) && claimed > MAX_RESPONSE_BYTES)
    throw new Error("response_too_large");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("response_too_large");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseRpcFrame(text: string, contentType: string): Record<string, unknown> | null {
  if (contentType.toLowerCase().includes("text/event-stream")) {
    const frames = text
      .split(/\r?\n/)
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trim())
      .filter(Boolean);
    for (let i = frames.length - 1; i >= 0; i--) {
      try {
        const value = JSON.parse(frames[i]);
        if (isRecord(value)) return value;
      } catch {
        // Ignore keepalives and non-JSON event data.
      }
    }
    return null;
  }
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

async function safeFetch(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch
): Promise<{ response: Response; text: string }> {
  const response = await fetchImpl(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(7000),
  });
  if (response.status >= 300 && response.status < 400)
    throw new Error("redirect_refused");
  return { response, text: await readBoundedResponse(response) };
}

async function runMcpQuickCheck(
  endpointUrl: string,
  selectedNames: string[],
  fetchImpl: typeof fetch
): Promise<QuickCheckReport> {
  const checkedAt = new Date().toISOString();
  const base = {
    schema: "https://authichain.com/schemas/quickcheck-report/v1" as const,
    service_id: QUICKCHECK_SERVICE_ID,
    protocol: "mcp" as const,
    checked_at: checkedAt,
    endpoint: endpointUrl,
    tools_or_skills: [] as Array<Record<string, unknown>>,
    limitations: [
      "No credentials, cookies, or buyer secrets were sent.",
      "Only MCP initialize and tools/list were requested; no tool was invoked.",
      "The target's readOnlyHint annotations are self-asserted metadata, not a security guarantee.",
    ],
  };
  try {
    const initialize = await safeFetch(
      endpointUrl,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "AuthiChain QuickCheck", version: "1.0.0" },
          },
        }),
      },
      fetchImpl
    );
    if (!initialize.response.ok) {
      return {
        ...base,
        outcome: "failed",
        checks: {
          initialize: "http_error",
          http_status: initialize.response.status,
        },
      };
    }
    const initFrame = parseRpcFrame(
      initialize.text,
      initialize.response.headers.get("content-type") ?? ""
    );
    const initResult = isRecord(initFrame?.result) ? initFrame.result : null;
    if (!initFrame || initFrame.error || !initResult) {
      return {
        ...base,
        outcome: "failed",
        checks: { initialize: "invalid_json_rpc_response" },
      };
    }
    const sessionId = initialize.response.headers.get("Mcp-Session-Id");
    const listHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version":
        typeof initResult.protocolVersion === "string"
          ? initResult.protocolVersion
          : "2025-06-18",
    };
    if (sessionId) listHeaders["Mcp-Session-Id"] = sessionId;
    await safeFetch(
      endpointUrl,
      {
        method: "POST",
        headers: listHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      },
      fetchImpl
    );
    const list = await safeFetch(
      endpointUrl,
      {
        method: "POST",
        headers: listHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      },
      fetchImpl
    );
    if (!list.response.ok) {
      return {
        ...base,
        outcome: "partial",
        checks: {
          initialize: "passed",
          tools_list: "http_error",
          tools_list_http_status: list.response.status,
          server_info: initResult.serverInfo ?? null,
          protocol_version: initResult.protocolVersion ?? null,
        },
      };
    }
    const listFrame = parseRpcFrame(
      list.text,
      list.response.headers.get("content-type") ?? ""
    );
    const listResult = isRecord(listFrame?.result) ? listFrame.result : null;
    const rawTools = Array.isArray(listResult?.tools) ? listResult.tools : null;
    if (!listFrame || listFrame.error || !rawTools) {
      return {
        ...base,
        outcome: "partial",
        checks: {
          initialize: "passed",
          tools_list: "invalid_json_rpc_response",
          server_info: initResult.serverInfo ?? null,
          protocol_version: initResult.protocolVersion ?? null,
        },
      };
    }
    const tools = rawTools.filter(isRecord);
    const selected = selectedNames.length
      ? selectedNames
      : tools.slice(0, 3).map(tool => String(tool.name ?? ""));
    const entries: Array<Record<string, unknown>> = [];
    for (const name of selected.slice(0, 3)) {
      const tool = tools.find(item => item.name === name);
      if (!tool) {
        entries.push({ name, available: false, result: "not_found" });
        continue;
      }
      const schema = isRecord(tool.inputSchema) ? tool.inputSchema : null;
      entries.push({
        name,
        available: true,
        description:
          typeof tool.description === "string"
            ? tool.description.slice(0, 500)
            : null,
        read_only_hint: isRecord(tool.annotations)
          ? tool.annotations.readOnlyHint === true
          : null,
        destructive_hint: isRecord(tool.annotations)
          ? tool.annotations.destructiveHint === true
          : null,
        schema_present: Boolean(schema),
        input_schema_sha256: schema ? await sha256Hex(stableJson(schema)) : null,
      });
    }
    const missing = entries.filter(item => item.available === false).length;
    const schemaMissing = entries.filter(item => item.schema_present === false).length;
    return {
      ...base,
      outcome:
        entries.length === 0 || missing === entries.length
          ? "failed"
          : missing || schemaMissing
            ? "partial"
            : "passed",
      checks: {
        initialize: "passed",
        tools_list: "passed",
        negotiated_protocol_version: initResult.protocolVersion ?? null,
        server_info: initResult.serverInfo ?? null,
        server_capabilities: initResult.capabilities ?? null,
        discovered_tool_count: tools.length,
        inspected_tool_count: entries.length,
        missing_requested_tool_count: missing,
        schemas_missing_count: schemaMissing,
      },
      tools_or_skills: entries,
    };
  } catch (error) {
    return {
      ...base,
      outcome: "unavailable",
      checks: {
        initialize: "unavailable",
        error:
          error instanceof Error
            ? error.message.slice(0, 120)
            : "endpoint_request_failed",
      },
    };
  }
}

async function runA2AQuickCheck(
  endpointUrl: string,
  selectedNames: string[],
  fetchImpl: typeof fetch
): Promise<QuickCheckReport> {
  const checkedAt = new Date().toISOString();
  const base = {
    schema: "https://authichain.com/schemas/quickcheck-report/v1" as const,
    service_id: QUICKCHECK_SERVICE_ID,
    protocol: "a2a" as const,
    checked_at: checkedAt,
    endpoint: endpointUrl,
    tools_or_skills: [] as Array<Record<string, unknown>>,
    limitations: [
      "Only the public Agent Card was retrieved; no A2A task was sent.",
      "No credentials, cookies, or buyer secrets were sent.",
      "Advertised skills and capabilities are self-asserted metadata, not proof of execution.",
    ],
  };
  try {
    const result = await safeFetch(
      endpointUrl,
      { method: "GET", headers: { Accept: "application/json" } },
      fetchImpl
    );
    if (!result.response.ok) {
      return {
        ...base,
        outcome: "failed",
        checks: {
          agent_card: "http_error",
          http_status: result.response.status,
        },
      };
    }
    const card = JSON.parse(result.text) as unknown;
    if (!isRecord(card)) {
      return {
        ...base,
        outcome: "failed",
        checks: { agent_card: "invalid_json_object" },
      };
    }
    const rawSkills = Array.isArray(card.skills) ? card.skills : [];
    const selected = selectedNames.length
      ? selectedNames
      : rawSkills.slice(0, 3).map(skill =>
          isRecord(skill) ? String(skill.id ?? skill.name ?? "") : ""
        );
    const entries: Array<Record<string, unknown>> = [];
    for (const name of selected.slice(0, 3)) {
      const skill = rawSkills.find(
        item =>
          isRecord(item) && (item.id === name || item.name === name)
      );
      if (!isRecord(skill)) {
        entries.push({ name, available: false, result: "not_found" });
        continue;
      }
      entries.push({
        name,
        available: true,
        skill_sha256: await sha256Hex(stableJson(skill)),
      });
    }
    const missing = entries.filter(item => item.available === false).length;
    return {
      ...base,
      outcome:
        entries.length === 0 || missing === entries.length
          ? "failed"
          : missing
            ? "partial"
            : "passed",
      checks: {
        agent_card: "passed",
        name: typeof card.name === "string" ? card.name.slice(0, 160) : null,
        version:
          typeof card.version === "string" ? card.version.slice(0, 80) : null,
        url: typeof card.url === "string" ? card.url.slice(0, 500) : null,
        skill_count: rawSkills.length,
        inspected_skill_count: entries.length,
        missing_requested_skill_count: missing,
        capabilities_present: isRecord(card.capabilities),
      },
      tools_or_skills: entries,
    };
  } catch (error) {
    return {
      ...base,
      outcome: "unavailable",
      checks: {
        agent_card: "unavailable",
        error:
          error instanceof Error
            ? error.message.slice(0, 120)
            : "agent_card_request_failed",
      },
    };
  }
}

export async function runQuickCheck(
  order: Pick<QuickCheckOrder, "protocol" | "endpoint_url" | "tool_names_json">,
  fetchImpl: typeof fetch = fetch
): Promise<QuickCheckReport> {
  const url = normalizePublicEndpoint(order.endpoint_url);
  if (!url) {
    return {
      schema: "https://authichain.com/schemas/quickcheck-report/v1",
      service_id: QUICKCHECK_SERVICE_ID,
      protocol: order.protocol,
      checked_at: new Date().toISOString(),
      endpoint: order.endpoint_url,
      outcome: "failed",
      checks: { endpoint: "rejected_by_public_https_policy" },
      tools_or_skills: [],
      limitations: ["No network request was made to this endpoint."],
    };
  }
  let names: string[] = [];
  try {
    const raw = JSON.parse(order.tool_names_json);
    if (Array.isArray(raw))
      names = raw.filter((value): value is string => typeof value === "string");
  } catch {
    names = [];
  }
  return order.protocol === "mcp"
    ? runMcpQuickCheck(url, names, fetchImpl)
    : runA2AQuickCheck(url, names, fetchImpl);
}

async function rpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch
): Promise<unknown> {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("base_rpc_http_" + response.status);
  const payload = (await response.json()) as unknown;
  if (!isRecord(payload) || payload.error || !("result" in payload))
    throw new Error("base_rpc_response_invalid");
  return payload.result;
}

function toBigInt(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function paddedTopicAddress(address: string): string {
  return "0x" + address.slice(2).toLowerCase().padStart(64, "0");
}

export type BasePaymentEvidence = {
  ok: boolean;
  reason?: string;
  blockNumber?: number;
  blockHash?: string;
  safeBlockNumber?: number;
};

/**
 * Independently read Base mainnet. The buyer's EIP-191 mandate is checked
 * separately; this verifies the actual USDC Transfer log and canonical safe
 * block. A valid signature or submitted tx hash alone never counts as paid.
 */
export async function verifyBaseUsdcTransfer(input: {
  transactionHash: string;
  buyerAddress: string;
  payTo?: string;
  rpcUrl?: string;
  fetchImpl?: typeof fetch;
  expiresAt?: string;
}): Promise<BasePaymentEvidence> {
  const transactionHash = normalizeTxHash(input.transactionHash);
  const buyer = normalizeAddress(input.buyerAddress);
  const payTo = normalizeAddress(input.payTo ?? TOKENOMICS_PAY_TO);
  if (!transactionHash || !buyer || !payTo)
    return { ok: false, reason: "invalid_payment_identifiers" };
  const fetchImpl = input.fetchImpl ?? fetch;
  const rpcUrl = input.rpcUrl ?? "https://mainnet.base.org";
  try {
    const chainId = await rpcCall(rpcUrl, "eth_chainId", [], fetchImpl);
    if (String(chainId).toLowerCase() !== BASE_CHAIN_ID)
      return { ok: false, reason: "wrong_chain" };
    const receipt = await rpcCall(
      rpcUrl,
      "eth_getTransactionReceipt",
      [transactionHash],
      fetchImpl
    );
    if (!isRecord(receipt)) return { ok: false, reason: "receipt_not_found" };
    if (
      String(receipt.status).toLowerCase() !== "0x1" ||
      String(receipt.transactionHash).toLowerCase() !== transactionHash
    ) {
      return { ok: false, reason: "transaction_not_successful" };
    }
    const blockNumber = toBigInt(receipt.blockNumber);
    const blockHash =
      typeof receipt.blockHash === "string" ? receipt.blockHash.toLowerCase() : "";
    if (blockNumber === null || !/^0x[0-9a-f]{64}$/.test(blockHash))
      return { ok: false, reason: "receipt_block_missing" };
    const [canonical, safeBlock] = await Promise.all([
      rpcCall(
        rpcUrl,
        "eth_getBlockByNumber",
        ["0x" + blockNumber.toString(16), false],
        fetchImpl
      ),
      rpcCall(rpcUrl, "eth_getBlockByNumber", ["safe", false], fetchImpl),
    ]);
    if (!isRecord(canonical) || !isRecord(safeBlock))
      return { ok: false, reason: "canonical_or_safe_block_unavailable" };
    const canonicalHash =
      typeof canonical.hash === "string" ? canonical.hash.toLowerCase() : "";
    const safeNumber = toBigInt(safeBlock.number);
    if (canonicalHash !== blockHash || safeNumber === null || safeNumber < blockNumber)
      return { ok: false, reason: "payment_not_in_canonical_safe_block" };

    const logs = Array.isArray(receipt.logs) ? receipt.logs.filter(isRecord) : [];
    const fromTopic = paddedTopicAddress(buyer);
    const toTopic = paddedTopicAddress(payTo);
    const matches = logs.filter(log => {
      const topics = Array.isArray(log.topics) ? log.topics : [];
      if (topics.length < 3) return false;
      return (
        typeof log.address === "string" &&
        log.address.toLowerCase() === BASE_USDC.toLowerCase() &&
        String(topics[0]).toLowerCase() === TRANSFER_TOPIC &&
        String(topics[1]).toLowerCase() === fromTopic &&
        String(topics[2]).toLowerCase() === toTopic &&
        toBigInt(log.data) === BigInt(QUICKCHECK_AMOUNT_ATOMIC)
      );
    });
    if (matches.length !== 1)
      return { ok: false, reason: "exact_usdc_transfer_not_found" };
    const timestamp = toBigInt(canonical.timestamp);
    const expirySeconds = input.expiresAt
      ? Math.floor(Date.parse(input.expiresAt) / 1000)
      : null;
    if (
      timestamp === null ||
      expirySeconds === null ||
      !Number.isFinite(expirySeconds) ||
      timestamp > BigInt(expirySeconds)
    ) {
      return { ok: false, reason: "payment_not_mined_before_authorization_expiry" };
    }
    return {
      ok: true,
      blockNumber: Number(blockNumber),
      blockHash,
      safeBlockNumber: Number(safeNumber),
    };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof Error
          ? error.message.slice(0, 120)
          : "base_rpc_unavailable",
    };
  }
}

async function getOrder(
  db: QuickCheckD1,
  orderId: string
): Promise<QuickCheckOrder | null> {
  return db
    .prepare("SELECT * FROM agent_store_quickcheck_orders WHERE order_id = ?")
    .bind(orderId)
    .first<QuickCheckOrder>();
}

function publicOrder(order: QuickCheckOrder) {
  let report: unknown = null;
  if (order.delivery_report_json) {
    try {
      report = JSON.parse(order.delivery_report_json);
    } catch {
      report = null;
    }
  }
  return {
    order_id: order.order_id,
    service_id: QUICKCHECK_SERVICE_ID,
    status: order.status,
    amount_usdc: "29.00",
    currency: "USDC",
    payment_transaction: order.payment_tx_hash,
    payment_block_number: order.payment_block_number,
    delivery_attempts: order.delivery_attempts,
    delivery_sha256: order.delivery_sha256,
    delivery_report: report,
    delivery_error: order.delivery_error,
  };
}

async function authorizeOrder(
  db: QuickCheckD1,
  input: Record<string, unknown>
): Promise<Response> {
  const orderId = typeof input.order_id === "string" ? input.order_id : "";
  const signature =
    typeof input.signature === "string" ? input.signature : "";
  if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^0x[0-9a-fA-F]{130}$/.test(signature))
    return json({ error: "invalid_order_or_signature" }, 400);
  const order = await getOrder(db, orderId);
  if (!order) return json({ error: "order_not_found" }, 404);
  if (Date.parse(order.expires_at) <= Date.now())
    return json({ error: "authorization_expired", status: order.status }, 410);
  if (!isPersonalSignBy(
    order.authorization_message,
    signature,
    order.buyer_address
  )) {
    return json({ error: "buyer_signature_invalid" }, 401);
  }
  if (order.status === "authorized" && order.authorization_signature === signature) {
    return json({
      status: "authorized",
      order_id: order.order_id,
      payment: paymentInstructions(order),
    });
  }
  if (order.status !== "created")
    return json({ error: "order_not_authorizable", status: order.status }, 409);
  const updated = await db
    .prepare(
      "UPDATE agent_store_quickcheck_orders SET authorization_signature = ?, status = 'authorized', updated_at = ? WHERE order_id = ? AND status = 'created' AND expires_at > ?"
    )
    .bind(signature, new Date().toISOString(), orderId, new Date().toISOString())
    .run();
  if ((updated.meta?.changes ?? 0) !== 1)
    return json({ error: "order_authorization_race_or_expiry" }, 409);
  const saved = await getOrder(db, orderId);
  if (!saved) return json({ error: "order_read_after_authorize_failed" }, 503);
  return json({
    status: "authorized",
    order_id: saved.order_id,
    payment: paymentInstructions(saved),
  });
}

async function claimAndRunDelivery(
  db: QuickCheckD1,
  order: QuickCheckOrder,
  fetchImpl: typeof fetch
): Promise<QuickCheckOrder | null> {
  const now = new Date();
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + DELIVERY_LEASE_MS).toISOString();
  const leaseToken = crypto.randomUUID();
  const claim = await db
    .prepare(
      "UPDATE agent_store_quickcheck_orders SET status = 'delivering', delivery_lease_until = ?, delivery_lease_token = ?, delivery_attempts = delivery_attempts + 1, updated_at = ? WHERE order_id = ? AND (status = 'paid' OR status = 'delivery_failed' OR (status = 'delivering' AND delivery_lease_until < ?))"
    )
    .bind(leaseUntil, leaseToken, nowIso, order.order_id, nowIso)
    .run();
  if ((claim.meta?.changes ?? 0) !== 1) return getOrder(db, order.order_id);
  const claimed = await getOrder(db, order.order_id);
  if (!claimed || claimed.delivery_lease_token !== leaseToken) return claimed;
  try {
    const report = await runQuickCheck(claimed, fetchImpl);
    const serialized = JSON.stringify(report);
    const hash = await sha256Hex(stableJson(report));
    await db
      .prepare(
        "UPDATE agent_store_quickcheck_orders SET status = 'delivered', delivery_report_json = ?, delivery_sha256 = ?, delivery_error = NULL, delivery_lease_until = NULL, delivery_lease_token = NULL, updated_at = ? WHERE order_id = ? AND status = 'delivering' AND delivery_lease_token = ?"
      )
      .bind(serialized, hash, new Date().toISOString(), order.order_id, leaseToken)
      .run();
  } catch (error) {
    const reason =
      error instanceof Error ? error.message.slice(0, 120) : "delivery_failed";
    await db
      .prepare(
        "UPDATE agent_store_quickcheck_orders SET status = 'delivery_failed', delivery_error = ?, delivery_lease_until = NULL, delivery_lease_token = NULL, updated_at = ? WHERE order_id = ? AND status = 'delivering' AND delivery_lease_token = ?"
      )
      .bind(reason, new Date().toISOString(), order.order_id, leaseToken)
      .run();
  }
  return getOrder(db, order.order_id);
}

async function settleOrder(
  db: QuickCheckD1,
  env: QuickCheckEnv,
  input: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<Response> {
  const orderId = typeof input.order_id === "string" ? input.order_id : "";
  const transactionHash = normalizeTxHash(input.transaction_hash);
  if (!/^[0-9a-f-]{36}$/i.test(orderId) || !transactionHash)
    return json({ error: "invalid_order_or_transaction_hash" }, 400);
  const order = await getOrder(db, orderId);
  if (!order) return json({ error: "order_not_found" }, 404);
  if (
    !order.authorization_signature ||
    !isPersonalSignBy(
      order.authorization_message,
      order.authorization_signature,
      order.buyer_address
    )
  ) {
    return json({ error: "signed_buyer_authorization_required" }, 401);
  }
  if (
    order.payment_tx_hash &&
    order.payment_tx_hash.toLowerCase() !== transactionHash
  ) {
    return json({ error: "order_already_paid_with_different_transaction" }, 409);
  }
  if (!order.payment_tx_hash && order.status !== "authorized")
    return json({ error: "order_not_authorized", status: order.status }, 409);

  const evidence = await verifyBaseUsdcTransfer({
    transactionHash,
    buyerAddress: order.buyer_address,
    payTo: order.pay_to,
    rpcUrl: env.RECEIPT_RPC_URL || "https://mainnet.base.org",
    fetchImpl,
    expiresAt: order.expires_at,
  });
  if (!evidence.ok)
    return json(
      {
        error: "payment_not_independently_verified",
        settled: false,
        reason: evidence.reason,
        order_id: orderId,
      },
      402
    );

  if (!order.payment_tx_hash) {
    try {
      const settled = await db
        .prepare(
          "UPDATE agent_store_quickcheck_orders SET status = 'paid', payment_tx_hash = ?, payment_block_number = ?, updated_at = ? WHERE order_id = ? AND status = 'authorized' AND authorization_signature = ? AND payment_tx_hash IS NULL"
        )
        .bind(
          transactionHash,
          evidence.blockNumber ?? null,
          new Date().toISOString(),
          orderId,
          order.authorization_signature
        )
        .run();
      if ((settled.meta?.changes ?? 0) !== 1) {
        const afterRace = await getOrder(db, orderId);
        if (
          !afterRace ||
          afterRace.payment_tx_hash?.toLowerCase() !== transactionHash
        ) {
          return json({ error: "order_settlement_race_or_duplicate_tx" }, 409);
        }
      }
    } catch {
      const priorUse = await db
        .prepare(
          "SELECT order_id FROM agent_store_quickcheck_orders WHERE payment_tx_hash = ?"
        )
        .bind(transactionHash)
        .first<{ order_id: string }>();
      if (priorUse && priorUse.order_id !== orderId)
        return json(
          { error: "payment_transaction_already_claimed", settled: false },
          409
        );
      return json(
        {
          error: "payment_verified_but_order_ledger_write_pending",
          payment_verified: true,
          order_recorded: false,
          delivery_triggered: false,
          retry_same_order_and_transaction: true,
        },
        503
      );
    }
  }
  const paid = await getOrder(db, orderId);
  if (!paid) return json({ error: "paid_order_read_failed", settled: true }, 503);
  if (paid.status === "delivered")
    return json({ status: "delivered", ...publicOrder(paid) });
  const afterDelivery = await claimAndRunDelivery(db, paid, fetchImpl);
  if (!afterDelivery)
    return json({ error: "delivery_state_unavailable", settled: true }, 503);
  const isDelivered = afterDelivery.status === "delivered";
  return json(
    {
      status: afterDelivery.status,
      settled: true,
      delivery_triggered: isDelivered || afterDelivery.status === "delivering",
      ...publicOrder(afterDelivery),
    },
    200
  );
}

async function orderStatus(
  db: QuickCheckD1,
  input: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<Response> {
  const orderId = typeof input.order_id === "string" ? input.order_id : "";
  const signature =
    typeof input.signature === "string" ? input.signature : "";
  const order = await getOrder(db, orderId);
  if (!order) return json({ error: "order_not_found" }, 404);
  if (
    !order.authorization_signature ||
    signature !== order.authorization_signature ||
    !isPersonalSignBy(
      order.authorization_message,
      signature,
      order.buyer_address
    )
  ) {
    return json({ error: "buyer_authorization_required" }, 401);
  }
  let current = order;
  if (
    current.status === "paid" ||
    current.status === "delivery_failed" ||
    (current.status === "delivering" &&
      Date.parse(current.delivery_lease_until ?? "") <= Date.now())
  ) {
    const result = await claimAndRunDelivery(db, current, fetchImpl);
    if (result) current = result;
  }
  return json({ ...publicOrder(current) });
}

export async function tryHandleQuickCheckOrders(
  request: Request,
  env: QuickCheckEnv = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  if (
    pathname !== QUICKCHECK_ORDER_PATH &&
    pathname !== QUICKCHECK_ORDER_PATH + "/authorize" &&
    pathname !== QUICKCHECK_ORDER_PATH + "/settle" &&
    pathname !== QUICKCHECK_ORDER_PATH + "/status"
  ) {
    return null;
  }
  if (request.method === "OPTIONS")
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  if (request.method !== "POST")
    return json({ error: "method_not_allowed" }, 405);
  const db = env.DB;
  if (!db)
    return json(
      {
        error: "quickcheck_purchase_unavailable",
        detail: "The order database binding is not configured.",
        settled: false,
      },
      503
    );
  const bodyText = await readBoundedBody(request);
  if (bodyText === null) return json({ error: "request_too_large" }, 413);
  let input: unknown;
  try {
    input = JSON.parse(bodyText);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!isRecord(input)) return json({ error: "object_body_required" }, 400);

  const configuredPayTo = env.X402_PAY_TO?.trim();
  if (
    (configuredPayTo && configuredPayTo.toLowerCase() !== TOKENOMICS_PAY_TO.toLowerCase()) ||
    (env.X402_USDC_ASSET &&
      env.X402_USDC_ASSET.toLowerCase() !== BASE_USDC.toLowerCase())
  ) {
    return json(
      {
        error: "quickcheck_payment_configuration_mismatch",
        settled: false,
      },
      503
    );
  }

  const fetcher = fetchImpl;
  if (pathname === QUICKCHECK_ORDER_PATH) {
    const protocol =
      input.protocol === "a2a" ? "a2a" : input.protocol === "mcp" ? "mcp" : null;
    const endpointUrl = normalizePublicEndpoint(input.endpoint_url);
    const buyerAddress = normalizeAddress(input.buyer_address);
    const rawNames = input.tool_names;
    const toolNames =
      rawNames === undefined
        ? []
        : Array.isArray(rawNames)
          ? rawNames
              .filter((value): value is string => typeof value === "string")
              .map(value => value.trim())
          : null;
    if (!protocol || !endpointUrl || !buyerAddress || toolNames === null)
      return json(
        {
          error:
            "protocol_mcp_or_a2a_endpoint_url_buyer_address_and_valid_tool_names_required",
        },
        400
      );
    if (
      toolNames.length > 3 ||
      toolNames.some(name => !name || name.length > 128) ||
      new Set(toolNames).size !== toolNames.length
    ) {
      return json({ error: "maximum_three_unique_tool_or_skill_names" }, 400);
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ORDER_TTL_MS).toISOString();
    const orderId = crypto.randomUUID();
    const payTo = TOKENOMICS_PAY_TO.toLowerCase();
    const message = buildQuickCheckAuthorizationMessage({
      orderId,
      protocol,
      endpointUrl,
      toolNames,
      buyerAddress,
      payTo,
      expiresAt,
      nonce: crypto.randomUUID(),
    });
    const createdAt = now.toISOString();
    try {
      const count = await db
        .prepare(
          "SELECT COUNT(*) AS total FROM agent_store_quickcheck_orders WHERE buyer_address = ? AND created_at > ?"
        )
        .bind(buyerAddress, new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString())
        .first<{ total: number }>();
      if (Number(count?.total ?? 0) >= 10)
        return json({ error: "buyer_daily_order_limit_reached" }, 429);
      const order: QuickCheckOrder = {
        order_id: orderId,
        protocol,
        endpoint_url: endpointUrl,
        tool_names_json: JSON.stringify(toolNames),
        buyer_address: buyerAddress,
        pay_to: payTo,
        token_address: BASE_USDC.toLowerCase(),
        amount_atomic: QUICKCHECK_AMOUNT_ATOMIC,
        authorization_message: message,
        authorization_signature: null,
        expires_at: expiresAt,
        status: "created",
        payment_tx_hash: null,
        payment_block_number: null,
        delivery_report_json: null,
        delivery_sha256: null,
        delivery_error: null,
        delivery_attempts: 0,
        delivery_lease_until: null,
        delivery_lease_token: null,
      };
      await db
        .prepare(
          "INSERT INTO agent_store_quickcheck_orders (order_id, protocol, endpoint_url, tool_names_json, buyer_address, pay_to, token_address, amount_atomic, authorization_message, expires_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?)"
        )
        .bind(
          order.order_id,
          order.protocol,
          order.endpoint_url,
          order.tool_names_json,
          order.buyer_address,
          order.pay_to,
          order.token_address,
          order.amount_atomic,
          order.authorization_message,
          order.expires_at,
          createdAt,
          createdAt
        )
        .run();
      return json(
        {
          status: "payment_required",
          http_status: 402,
          order_id: orderId,
          service_id: QUICKCHECK_SERVICE_ID,
          price_usd: QUICKCHECK_PRICE_USD,
          amount_usdc: "29.00",
          amount_atomic: QUICKCHECK_AMOUNT_ATOMIC,
          payment: {
            network: "Base",
            chain_id: 8453,
            token: BASE_USDC,
            pay_to: payTo,
            scheme: "base-usdc-transfer",
          },
          buyer_authorization: {
            scheme: "EIP-191 personal_sign",
            message,
            expires_at: expiresAt,
          },
          next_steps: [
            "Sign the exact buyer_authorization.message with buyer_address using personal_sign.",
            "POST /api/agent-store/quickcheck/authorize with order_id and signature.",
            "Send exactly 29.00 USDC on Base to payment.pay_to from buyer_address.",
            "POST /api/agent-store/quickcheck/settle with order_id and transaction_hash.",
          ],
          limits: [
            "No credentials or cookies are collected or forwarded.",
            "MCP checks initialize, tools/list, and up to three selected tool schemas; it does not invoke tools.",
            "A2A checks the public Agent Card only; it does not submit a task.",
            "No production writes or external side effects are performed by AuthiChain.",
          ],
        },
        402
      );
    } catch {
      return json({ error: "quickcheck_order_store_unavailable", settled: false }, 503);
    }
  }

  if (pathname === QUICKCHECK_ORDER_PATH + "/authorize")
    return authorizeOrder(db, input);
  if (pathname === QUICKCHECK_ORDER_PATH + "/settle")
    return settleOrder(db, env, input, fetcher);
  return orderStatus(db, input, fetcher);
}
