/**
 * Base Read-Only Evidence API (prototype).
 *
 * Read-only JSON-RPC access for arbitrary transaction-hash evidence and
 * bounded ERC-20 Transfer-event history. This module never signs, sends,
 * simulates, or broadcasts transactions.
 *
 * Important scope boundary: standard JSON-RPC does not provide an indexed
 * "all transactions for address" query. Address history here means ERC-20
 * Transfer logs for a selected token and explicit block range. Native-coin
 * address history and arbitrary-token discovery require an indexer.
 */
export const BASE_CHAIN_ID = 8453;
export const BASE_CHAIN_HEX = "0x2105";
export const BASE_NETWORK = "eip155:8453";
export const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const MAX_LOG_BLOCK_RANGE = 50_000;
export const MAX_TRANSFER_RESULTS = 10_000;

type RpcLog = {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  transactionIndex: string;
  logIndex: string;
  removed?: boolean;
};
type RpcTransaction = Record<string, unknown> & {
  hash: string;
  from: string;
  to: string | null;
  blockNumber: string | null;
  blockHash: string | null;
};
type RpcReceipt = Record<string, unknown> & {
  transactionHash: string;
  status: string;
  blockNumber: string;
  blockHash: string;
  logs: RpcLog[];
};
type RpcBlock = Record<string, unknown> & {
  number: string;
  hash: string;
  timestamp: string;
};
type RpcEnvelope<T> = {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code?: number; message?: string };
};

export class BaseReadError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message = code, status = 502) {
    super(message);
    this.name = "BaseReadError";
    this.code = code;
    this.status = status;
  }
}

export type BaseReadOnlyOptions = {
  rpcUrl?: string;
  /** Optional second HTTPS RPC for independent response comparison. */
  secondaryRpcUrl?: string;
  fetchImpl?: typeof fetch;
};

export type TransferDirection = "in" | "out" | "both";

export type TransferQuery = {
  fromBlock: number;
  toBlock: number;
  tokenAddress?: string;
  direction?: TransferDirection;
};

function validAddress(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value);
}
function validHash(value: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(value);
}
function topicAddress(address: string): string {
  return "0x" + address.slice(2).toLowerCase().padStart(64, "0");
}
function addressFromTopic(topic: string | undefined): string | null {
  if (!topic || !/^0x[0-9a-fA-F]{64}$/.test(topic)) return null;
  return "0x" + topic.slice(-40).toLowerCase();
}
function hexNumber(value: string): number {
  if (!/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new BaseReadError("invalid_rpc_number");
  }
  const n = Number(BigInt(value));
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new BaseReadError("rpc_number_out_of_range");
  }
  return n;
}
function blockTag(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BaseReadError("invalid_block_number", "Block number must be a non-negative safe integer.", 400);
  }
  return "0x" + value.toString(16);
}
function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("invalid");
    }
    return url.toString();
  } catch {
    throw new BaseReadError("invalid_rpc_url", "RPC URL must be HTTPS and contain no embedded credentials.", 500);
  }
}
function transferAmount(data: string): string {
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(data)) {
    throw new BaseReadError("invalid_transfer_log");
  }
  return BigInt(data).toString(10);
}
function stableJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object") {
      return Object.fromEntries(Object.keys(input as Record<string, unknown>).sort()
        .map((key) => [key, normalize((input as Record<string, unknown>)[key])]));
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}
async function sha256Hex(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(stableJson(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return "0x" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
function comparableEvidence(value: {
  state: string; transaction: RpcTransaction | null; receipt: RpcReceipt | null;
  canonicalBlock: boolean | null; block: { number: number; hash: string; timestamp: number } | null;
}): unknown {
  return {
    state: value.state,
    transaction: value.transaction,
    receipt: value.receipt,
    canonicalBlock: value.canonicalBlock,
    block: value.block,
  };
}
function formatUnits(amountAtomic: string, decimals: number): string {
  const value = BigInt(amountAtomic).toString(10).padStart(decimals + 1, "0");
  const whole = value.slice(0, -decimals) || "0";
  const fraction = value.slice(-decimals).replace(/0+$/, "");
  return fraction ? whole + "." + fraction : whole;
}

export class BaseReadOnlyClient {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly secondaryUrl: string | null;
  private requestId = 0;
  private chainCheck?: Promise<void>;

  constructor(options: BaseReadOnlyOptions = {}) {
    this.url = normalizeUrl(options.rpcUrl || "https://mainnet.base.org");
    this.fetchImpl = options.fetchImpl || fetch;
    this.secondaryUrl = options.secondaryRpcUrl ? normalizeUrl(options.secondaryRpcUrl) : null;
  }

  private async rpc<T>(method: string, params: unknown[]): Promise<T> {
    const requestId = ++this.requestId;
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
      });
    } catch {
      throw new BaseReadError("rpc_network_error");
    }
    if (!response.ok) throw new BaseReadError("rpc_http_error", "Base RPC request failed.");
    let body: RpcEnvelope<T>;
    try {
      body = await response.json() as RpcEnvelope<T>;
    } catch {
      throw new BaseReadError("rpc_invalid_json");
    }
    if (body.jsonrpc !== "2.0" || body.id !== requestId) {
      throw new BaseReadError("rpc_invalid_envelope");
    }
    if (body.error) {
      throw new BaseReadError("rpc_error", "Base RPC rejected the read request.");
    }
    if (!("result" in body)) throw new BaseReadError("rpc_missing_result");
    return body.result as T;
  }

  private async assertBase(): Promise<void> {
    if (!this.chainCheck) {
      this.chainCheck = this.rpc<string>("eth_chainId", []).then((id) => {
        if (typeof id !== "string" || !/^0x[0-9a-fA-F]+$/.test(id) || BigInt(id) !== BigInt(BASE_CHAIN_ID)) {
          throw new BaseReadError("wrong_chain", "RPC endpoint is not Base mainnet.", 502);
        }
      }).catch((error) => {
        this.chainCheck = undefined;
        throw error;
      });
    }
    await this.chainCheck;
  }

  async getBlockNumber(): Promise<number> {
    await this.assertBase();
    return hexNumber(await this.rpc<string>("eth_blockNumber", []));
  }

  async getTransactionEvidence(hash: string): Promise<{
    network: string;
    chainId: number;
    transactionHash: string;
    state: "not_found" | "pending" | "succeeded" | "failed";
    headBlock: number;
    confirmations: number;
    transaction: RpcTransaction | null;
    receipt: RpcReceipt | null;
    canonicalBlock: boolean | null;
    block: { number: number; hash: string; timestamp: number } | null;
    crossCheck: {
      status: "not_configured" | "same_provider" | "matched" | "mismatch" | "unavailable";
      primaryHost: string;
      secondaryHost: string | null;
      secondaryEvidence: {
        state: "not_found" | "pending" | "succeeded" | "failed";
        headBlock: number;
        confirmations: number;
        transaction: RpcTransaction | null;
        receipt: RpcReceipt | null;
        canonicalBlock: boolean | null;
        block: { number: number; hash: string; timestamp: number } | null;
      } | null;
    };
    evidenceHash: string;
    source: "Base JSON-RPC";
    readOnly: true;
  }> {
    if (!validHash(hash)) throw new BaseReadError("invalid_transaction_hash", "Expected a 32-byte transaction hash.", 400);
    await this.assertBase();
    const [transaction, receipt, head] = await Promise.all([
      this.rpc<RpcTransaction | null>("eth_getTransactionByHash", [hash]),
      this.rpc<RpcReceipt | null>("eth_getTransactionReceipt", [hash]),
      this.rpc<string>("eth_blockNumber", []),
    ]);
    const headBlock = hexNumber(head);
    let state: "not_found" | "pending" | "succeeded" | "failed";
    let confirmations = 0;
    let canonicalBlock: boolean | null = null;
    let block: { number: number; hash: string; timestamp: number } | null = null;
    if (!transaction && receipt) {
      throw new BaseReadError("rpc_receipt_without_transaction");
    }
    if (!transaction) {
      state = "not_found";
    } else if (!receipt) {
      if (transaction.hash?.toLowerCase() !== hash.toLowerCase()) {
        throw new BaseReadError("rpc_transaction_hash_mismatch");
      }
      state = "pending";
    } else {
      if (transaction.hash?.toLowerCase() !== hash.toLowerCase() || receipt.transactionHash?.toLowerCase() !== hash.toLowerCase()) {
        throw new BaseReadError("rpc_transaction_hash_mismatch");
      }
      if (!transaction.blockNumber || !transaction.blockHash ||
          transaction.blockNumber.toLowerCase() !== receipt.blockNumber.toLowerCase() ||
          transaction.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
        throw new BaseReadError("rpc_transaction_receipt_block_mismatch");
      }
      if (receipt.status !== "0x0" && receipt.status !== "0x1") {
        throw new BaseReadError("rpc_invalid_receipt_status");
      }
      const blockNumber = hexNumber(receipt.blockNumber);
      const blockResult = await this.rpc<RpcBlock | null>("eth_getBlockByNumber", [receipt.blockNumber, false]);
      canonicalBlock = !!blockResult &&
        blockResult.number?.toLowerCase() === receipt.blockNumber.toLowerCase() &&
        blockResult.hash?.toLowerCase() === receipt.blockHash?.toLowerCase();
      confirmations = headBlock >= blockNumber ? headBlock - blockNumber + 1 : 0;
      block = blockResult ? {
        number: blockNumber, hash: blockResult.hash, timestamp: hexNumber(blockResult.timestamp),
      } : null;
      state = receipt.status === "0x1" ? "succeeded" : "failed";
    }
    const evidence = {
      network: BASE_NETWORK, chainId: BASE_CHAIN_ID, transactionHash: hash.toLowerCase(),
      state, headBlock, confirmations, transaction, receipt, canonicalBlock, block,
      source: "Base JSON-RPC" as const, readOnly: true as const,
    };
    let crossCheck: {
      status: "not_configured" | "same_provider" | "matched" | "mismatch" | "unavailable";
      primaryHost: string;
      secondaryHost: string | null;
      secondaryEvidence: {
        state: "not_found" | "pending" | "succeeded" | "failed";
        headBlock: number;
        confirmations: number;
        transaction: RpcTransaction | null;
        receipt: RpcReceipt | null;
        canonicalBlock: boolean | null;
        block: { number: number; hash: string; timestamp: number } | null;
      } | null;
    } = {
      status: "not_configured",
      primaryHost: new URL(this.url).host,
      secondaryHost: this.secondaryUrl ? new URL(this.secondaryUrl).host : null,
      secondaryEvidence: null,
    };
    if (this.secondaryUrl && crossCheck.secondaryHost === crossCheck.primaryHost) {
      crossCheck = { ...crossCheck, status: "same_provider" };
    } else if (this.secondaryUrl) {
      try {
        const secondary = new BaseReadOnlyClient({
          rpcUrl: this.secondaryUrl, fetchImpl: this.fetchImpl,
        });
        const other = await secondary.getTransactionEvidence(hash);
        const same = stableJson(comparableEvidence(evidence)) === stableJson(comparableEvidence(other));
        crossCheck = {
          ...crossCheck,
          status: same ? "matched" : "mismatch",
          secondaryEvidence: {
            state: other.state,
            headBlock: other.headBlock,
            confirmations: other.confirmations,
            transaction: other.transaction,
            receipt: other.receipt,
            canonicalBlock: other.canonicalBlock,
            block: other.block,
          },
        };
      } catch {
        crossCheck = { ...crossCheck, status: "unavailable" };
      }
    }
    const payload = { ...evidence, crossCheck };
    return { ...payload, evidenceHash: await sha256Hex(payload) };
  }

  async getAddressTransfers(address: string, query: TransferQuery): Promise<{
    network: string;
    address: string;
    tokenAddress: string;
    fromBlock: number;
    toBlock: number;
    direction: TransferDirection;
    transfers: Array<{
      transactionHash: string; blockNumber: number; transactionIndex: number;
      logIndex: number; tokenAddress: string; from: string; to: string;
      amountAtomic: string; amount: string | null;
    }>;
    source: "ERC-20 Transfer logs via Base JSON-RPC";
    coverage: "bounded_block_range";
    readOnly: true;
  }> {
    if (!validAddress(address)) throw new BaseReadError("invalid_address", "Expected a 20-byte EVM address.", 400);
    const tokenAddress = (query.tokenAddress || BASE_USDC).toLowerCase();
    if (!validAddress(tokenAddress)) throw new BaseReadError("invalid_token_address", "Expected a 20-byte token contract address.", 400);
    const { fromBlock, toBlock } = query;
    if (!Number.isSafeInteger(fromBlock) || !Number.isSafeInteger(toBlock) ||
        fromBlock < 0 || toBlock < fromBlock || toBlock - fromBlock + 1 > MAX_LOG_BLOCK_RANGE) {
      throw new BaseReadError("invalid_block_range", `Block range must be 1..${MAX_LOG_BLOCK_RANGE} blocks.`, 400);
    }
    const direction = query.direction || "both";
    if (!["in", "out", "both"].includes(direction)) throw new BaseReadError("invalid_direction", "Direction must be in, out, or both.", 400);
    await this.assertBase();
    const padded = topicAddress(address);
    const filters: Promise<RpcLog[]>[] = [];
    if (direction === "in" || direction === "both") {
      filters.push(this.rpc<RpcLog[]>("eth_getLogs", [{
        address: tokenAddress, fromBlock: blockTag(fromBlock), toBlock: blockTag(toBlock),
        topics: [ERC20_TRANSFER_TOPIC, null, padded],
      }]));
    }
    if (direction === "out" || direction === "both") {
      filters.push(this.rpc<RpcLog[]>("eth_getLogs", [{
        address: tokenAddress, fromBlock: blockTag(fromBlock), toBlock: blockTag(toBlock),
        topics: [ERC20_TRANSFER_TOPIC, padded],
      }]));
    }
    const pages = await Promise.all(filters);
    const unique = new Map<string, RpcLog>();
    for (const logs of pages) for (const log of logs || []) {
      if (log.removed) continue;
      if (!validAddress(log.address) || log.address.toLowerCase() !== tokenAddress ||
          !Array.isArray(log.topics) || log.topics.length !== 3 ||
          log.topics[0]?.toLowerCase() !== ERC20_TRANSFER_TOPIC ||
          !validHash(log.transactionHash) ||
          !/^0x[0-9a-fA-F]+$/.test(log.blockNumber) ||
          !/^0x[0-9a-fA-F]+$/.test(log.transactionIndex) ||
          !/^0x[0-9a-fA-F]+$/.test(log.logIndex) ||
          !addressFromTopic(log.topics[1]) || !addressFromTopic(log.topics[2])) {
        throw new BaseReadError("invalid_transfer_log");
      }
      transferAmount(log.data);
      unique.set(log.transactionHash.toLowerCase() + ":" + log.logIndex.toLowerCase(), log);
    }
    const logs = [...unique.values()].sort((a, b) =>
      hexNumber(a.blockNumber) - hexNumber(b.blockNumber) ||
      hexNumber(a.transactionIndex) - hexNumber(b.transactionIndex) ||
      hexNumber(a.logIndex) - hexNumber(b.logIndex));
    if (logs.length > MAX_TRANSFER_RESULTS) {
      throw new BaseReadError("result_limit_exceeded", "Narrow the block range; this query returned too many transfer logs.", 413);
    }
    const isUsdc = tokenAddress === BASE_USDC;
    return {
      network: BASE_NETWORK, address: address.toLowerCase(), tokenAddress,
      fromBlock, toBlock, direction,
      transfers: logs.map((log) => {
        const from = addressFromTopic(log.topics[1]);
        const to = addressFromTopic(log.topics[2]);
        const amountAtomic = transferAmount(log.data);
        return {
          transactionHash: log.transactionHash.toLowerCase(),
          blockNumber: hexNumber(log.blockNumber),
          transactionIndex: hexNumber(log.transactionIndex),
          logIndex: hexNumber(log.logIndex),
          tokenAddress, from: from || "", to: to || "", amountAtomic,
          amount: isUsdc ? formatUnits(amountAtomic, 6) : null,
        };
      }),
      source: "ERC-20 Transfer logs via Base JSON-RPC",
      coverage: "bounded_block_range",
      readOnly: true,
    };
  }
}

export type BaseReadOnlyEnv = {
  BASE_READ_RPC_URL?: string;
  BASE_READ_SECONDARY_RPC_URL?: string;
  BASE_READ_API_TOKEN?: string;
};

function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
function parseBlock(value: string | null): number | null {
  if (value === null) return null;
  if (/^0x[0-9a-fA-F]+$/.test(value)) return hexNumber(value);
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/** GET-only handler mounted by the authichain-com Worker; production remains disabled until configured and approved. */
export async function handleBaseReadOnlyApi(
  request: Request,
  env: BaseReadOnlyEnv,
  options: { fetchImpl?: typeof fetch } = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/base-read/")) return null;
  if (request.method !== "GET") return json(405, { error: "method_not_allowed" });
  if (!env.BASE_READ_API_TOKEN || env.BASE_READ_API_TOKEN.length < 32) return json(503, { error: "api_not_configured" });
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!constantTimeEqual(token, env.BASE_READ_API_TOKEN)) return json(401, { error: "unauthorized" });
  const client = new BaseReadOnlyClient({ rpcUrl: env.BASE_READ_RPC_URL, secondaryRpcUrl: env.BASE_READ_SECONDARY_RPC_URL, fetchImpl: options.fetchImpl });
  try {
    const txMatch = url.pathname.match(/^\/api\/base-read\/v1\/transactions\/(0x[0-9a-fA-F]{64})$/);
    if (txMatch) return json(200, await client.getTransactionEvidence(txMatch[1]));
    const transferMatch = url.pathname.match(/^\/api\/base-read\/v1\/addresses\/(0x[0-9a-fA-F]{40})\/transfers$/);
    if (transferMatch) {
      const fromBlock = parseBlock(url.searchParams.get("fromBlock"));
      const toBlock = parseBlock(url.searchParams.get("toBlock"));
      if (fromBlock === null || toBlock === null) return json(400, { error: "fromBlock_and_toBlock_required" });
      const direction = (url.searchParams.get("direction") || "both") as TransferDirection;
      const tokenAddress = url.searchParams.get("token");
      return json(200, await client.getAddressTransfers(transferMatch[1], {
        fromBlock, toBlock, direction, ...(tokenAddress ? { tokenAddress } : {}),
      }));
    }
    return json(404, { error: "not_found" });
  } catch (error) {
    if (error instanceof BaseReadError) return json(error.status, { error: error.code });
    return json(502, { error: "upstream_unavailable" });
  }
}
