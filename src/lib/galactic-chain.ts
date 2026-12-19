// Read-only Base RPC: no wallet, signing, broadcast or settlement.
import { id, zeroPadValue } from "ethers";
import type { Auth } from "./galactic-settlement";
import { BASE_USDC_ASSET } from "./x402";
type Log = {
  address: string;
  topics: string[];
  data: string;
  removed?: boolean;
  transactionHash: string;
  blockHash: string;
  blockNumber: string;
  logIndex: string;
};
type Receipt = {
  transactionHash: string;
  status: string;
  blockHash: string;
  blockNumber: string;
  logs: Log[];
};
type Block = { number: string; hash: string; timestamp: string };
const used = id("AuthorizationUsed(address,bytes32)").toLowerCase();
const transfer = id("Transfer(address,address,uint256)").toLowerCase();
const hash = /^0x[0-9a-f]{64}$/i;
const q = (x: string) => {
  if (!/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(x)) throw Error("invalid quantity");
  return BigInt(x);
};
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
export function baseReadRpc(fetcher: typeof fetch = fetch): Rpc {
  const allow = new Set([
    "eth_chainId",
    "eth_getBlockByNumber",
    "eth_getTransactionReceipt",
    "eth_getLogs",
  ]);
  return async (method, params) => {
    if (!allow.has(method)) throw Error("read-only methods only");
    const r = await fetcher("https://mainnet.base.org", {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw Error("rpc unavailable");
    const j = (await r.json()) as {
      jsonrpc: string;
      id: number;
      error?: unknown;
      result: unknown;
    };
    if (j.jsonrpc !== "2.0" || j.id !== 1 || j.error)
      throw Error("rpc invalid");
    return j.result;
  };
}
export async function reconcileBase(
  a: Auth,
  tx: string,
  rpc: Rpc = baseReadRpc()
) {
  if (!hash.test(tx)) return null;
  if ((await rpc("eth_chainId", [])) !== "0x2105") return null;
  const finalized = (await rpc("eth_getBlockByNumber", [
    "finalized",
    false,
  ])) as Block | null;
  const receipt = (await rpc("eth_getTransactionReceipt", [
    tx,
  ])) as Receipt | null;
  if (
    !finalized ||
    !receipt ||
    receipt.status !== "0x1" ||
    !eq(receipt.transactionHash, tx) ||
    q(receipt.blockNumber) > q(finalized.number)
  )
    return null;
  const block = (await rpc("eth_getBlockByNumber", [
    receipt.blockNumber,
    false,
  ])) as Block | null;
  if (
    !block ||
    !eq(block.hash, receipt.blockHash) ||
    q(block.number) !== q(receipt.blockNumber) ||
    q(block.timestamp) <= BigInt(a.validAfter) ||
    q(block.timestamp) >= BigInt(a.validBefore)
  )
    return null;
  const payer = zeroPadValue(a.from, 32),
    payee = zeroPadValue(a.to, 32);
  const logs = receipt.logs.filter(
    l =>
      !l.removed &&
      eq(l.address, BASE_USDC_ASSET) &&
      eq(l.transactionHash, tx) &&
      eq(l.blockHash, receipt.blockHash) &&
      q(l.blockNumber) === q(receipt.blockNumber)
  );
  const u = logs.filter(
    l =>
      l.topics.length === 3 &&
      eq(l.topics[0], used) &&
      eq(l.topics[1], payer) &&
      eq(l.topics[2], a.nonce) &&
      l.data === "0x"
  );
  const t = logs.filter(
    l =>
      l.topics.length === 3 &&
      eq(l.topics[0], transfer) &&
      eq(l.topics[1], payer) &&
      eq(l.topics[2], payee)
  );
  // Reject ambiguous batched transfers; require the immediately following log.
  if (
    u.length !== 1 ||
    t.length !== 1 ||
    q(t[0].logIndex) !== q(u[0].logIndex) + 1n ||
    !hash.test(t[0].data) ||
    BigInt(t[0].data) !== BigInt(a.value)
  )
    return null;
  return {
    txHash: tx.toLowerCase(),
    blockHash: block.hash,
    blockNumber: receipt.blockNumber,
  };
}
export async function findAuthorization(
  a: Auth,
  from: string,
  to: string,
  rpc: Rpc = baseReadRpc()
) {
  if (
    q(to) < q(from) ||
    q(to) - q(from) > 1999n ||
    (await rpc("eth_chainId", [])) !== "0x2105"
  )
    return null;
  const logs = (await rpc("eth_getLogs", [
    {
      address: BASE_USDC_ASSET,
      fromBlock: from,
      toBlock: to,
      topics: [used, zeroPadValue(a.from, 32), a.nonce],
    },
  ])) as Log[];
  return logs.length === 1 &&
    !logs[0].removed &&
    hash.test(logs[0].transactionHash)
    ? logs[0].transactionHash
    : null;
}
