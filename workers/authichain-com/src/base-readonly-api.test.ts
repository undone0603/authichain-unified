import { describe, expect, it } from "vitest";
import {
  BASE_CHAIN_HEX,
  BASE_USDC,
  BaseReadOnlyClient,
  handleBaseReadOnlyApi,
} from "./base-readonly-api";

function rpcFetch(handler: (method: string, params: unknown[]) => unknown) {
  return async (_input: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
    const result = handler(request.method, request.params);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
}

const hash = "0x" + "a".repeat(64);
const wallet = "0x" + "1".repeat(40);
const payer = "0x" + "2".repeat(40);
const blockHash = "0x" + "b".repeat(64);
const topic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (address: string) => "0x" + address.slice(2).padStart(64, "0");

describe("BaseReadOnlyClient", () => {
  it("refuses an RPC endpoint that is not Base mainnet", async () => {
    const client = new BaseReadOnlyClient({
      fetchImpl: rpcFetch((method) => method === "eth_chainId" ? "0x1" : "0x1"),
    });
    await expect(client.getBlockNumber()).rejects.toMatchObject({ code: "wrong_chain" });
  });

  it("returns a hash-bound transaction, raw receipt, canonical block and confirmations", async () => {
    const tx = { hash, from: payer, to: wallet, blockNumber: "0x10", blockHash };
    const receipt = {
      transactionHash: hash, status: "0x1", blockNumber: "0x10", blockHash, logs: [],
    };
    const block = { number: "0x10", hash: blockHash, timestamp: "0x65" };
    const client = new BaseReadOnlyClient({
      rpcUrl: "https://primary.example",
      secondaryRpcUrl: "https://secondary.example",
      fetchImpl: rpcFetch((method) => {
        if (method === "eth_chainId") return BASE_CHAIN_HEX;
        if (method === "eth_getTransactionByHash") return tx;
        if (method === "eth_getTransactionReceipt") return receipt;
        if (method === "eth_blockNumber") return "0x12";
        if (method === "eth_getBlockByNumber") return block;
        throw new Error("unexpected RPC method " + method);
      }),
    });
    const result = await client.getTransactionEvidence(hash);
    expect(result.state).toBe("succeeded");
    expect(result.confirmations).toBe(3);
    expect(result.canonicalBlock).toBe(true);
    expect(result.crossCheck.status).toBe("matched");
    expect(result.crossCheck.primaryHost).toBe("primary.example");
    expect(result.crossCheck.secondaryHost).toBe("secondary.example");
    expect(result.crossCheck.secondaryEvidence?.receipt).toEqual(receipt);
    expect(result.crossCheck.secondaryEvidence?.transaction).toEqual(tx);
    expect(result.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(result.transaction).toEqual(tx);
    expect(result.receipt).toEqual(receipt);
    expect(result.readOnly).toBe(true);
  });

  it("fails closed when the transaction and receipt disagree on block identity", async () => {
    const tx = { hash, from: payer, to: wallet, blockNumber: "0x10", blockHash };
    const receipt = {
      transactionHash: hash, status: "0x1", blockNumber: "0x10",
      blockHash: "0x" + "c".repeat(64), logs: [],
    };
    const client = new BaseReadOnlyClient({
      fetchImpl: rpcFetch((method) => {
        if (method === "eth_chainId") return BASE_CHAIN_HEX;
        if (method === "eth_getTransactionByHash") return tx;
        if (method === "eth_getTransactionReceipt") return receipt;
        if (method === "eth_blockNumber") return "0x12";
        throw new Error("unexpected RPC method " + method);
      }),
    });
    await expect(client.getTransactionEvidence(hash)).rejects.toMatchObject({
      code: "rpc_transaction_receipt_block_mismatch",
    });
  });

  it("rejects malformed receipt status rather than classifying it as failed", async () => {
    const tx = { hash, from: payer, to: wallet, blockNumber: "0x10", blockHash };
    const receipt = {
      transactionHash: hash, status: "0x2", blockNumber: "0x10", blockHash, logs: [],
    };
    const client = new BaseReadOnlyClient({
      fetchImpl: rpcFetch((method) => {
        if (method === "eth_chainId") return BASE_CHAIN_HEX;
        if (method === "eth_getTransactionByHash") return tx;
        if (method === "eth_getTransactionReceipt") return receipt;
        if (method === "eth_blockNumber") return "0x12";
        throw new Error("unexpected RPC method " + method);
      }),
    });
    await expect(client.getTransactionEvidence(hash)).rejects.toMatchObject({
      code: "rpc_invalid_receipt_status",
    });
  });

  it("retains both providers' raw evidence and detects a raw receipt-field mismatch", async () => {
    const tx = { hash, from: payer, to: wallet, nonce: "0x1", blockNumber: "0x10", blockHash };
    const block = { number: "0x10", hash: blockHash, timestamp: "0x65" };
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
      const host = new URL(String(input)).host;
      const request = JSON.parse(String(init?.body)) as { id: number; method: string };
      let result: unknown;
      if (request.method === "eth_chainId") result = BASE_CHAIN_HEX;
      else if (request.method === "eth_getTransactionByHash") result = tx;
      else if (request.method === "eth_getTransactionReceipt") {
        result = {
          transactionHash: hash, status: "0x1", blockNumber: "0x10", blockHash, logs: [],
          gasUsed: host === "secondary.example" ? "0x5209" : "0x5208",
        };
      } else if (request.method === "eth_blockNumber") result = "0x12";
      else if (request.method === "eth_getBlockByNumber") result = block;
      else throw new Error("unexpected RPC method " + request.method);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    };
    const client = new BaseReadOnlyClient({
      rpcUrl: "https://primary.example",
      secondaryRpcUrl: "https://secondary.example",
      fetchImpl,
    });
    const result = await client.getTransactionEvidence(hash);
    expect(result.crossCheck.status).toBe("mismatch");
    expect(result.crossCheck.secondaryEvidence?.receipt?.gasUsed).toBe("0x5209");
    expect(result.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("returns bounded inbound and outbound ERC-20 transfer logs with decoded USDC units", async () => {
    const log = {
      address: BASE_USDC,
      topics: [topic, pad(payer), pad(wallet)],
      data: "0xf4240",
      blockNumber: "0x20",
      transactionHash: hash,
      transactionIndex: "0x0",
      logIndex: "0x1",
    };
    const seen: unknown[] = [];
    const client = new BaseReadOnlyClient({
      fetchImpl: rpcFetch((method, params) => {
        if (method === "eth_chainId") return BASE_CHAIN_HEX;
        if (method === "eth_getLogs") { seen.push(params[0]); return [log]; }
        throw new Error("unexpected RPC method " + method);
      }),
    });
    const result = await client.getAddressTransfers(wallet, {
      fromBlock: 1, toBlock: 100, direction: "both",
    });
    expect(seen).toHaveLength(2);
    expect(result.transfers).toHaveLength(1);
    expect(result.transfers[0]).toMatchObject({
      from: payer, to: wallet, amountAtomic: "1000000", amount: "1",
      transactionHash: hash,
    });
    expect(result.coverage).toBe("bounded_block_range");
  });

  it("rejects malformed or wrong-contract transfer logs", async () => {
    const invalidLog = {
      address: "0x" + "3".repeat(40),
      topics: [topic, pad(payer), pad(wallet)],
      data: "0xf4240", blockNumber: "0x20", transactionHash: hash,
      transactionIndex: "0x0", logIndex: "0x1",
    };
    const client = new BaseReadOnlyClient({
      fetchImpl: rpcFetch((method) => {
        if (method === "eth_chainId") return BASE_CHAIN_HEX;
        if (method === "eth_getLogs") return [invalidLog];
        throw new Error("unexpected RPC method " + method);
      }),
    });
    await expect(client.getAddressTransfers(wallet, {
      fromBlock: 1, toBlock: 100, direction: "in",
    })).rejects.toMatchObject({ code: "invalid_transfer_log" });
  });

  it("rejects unbounded or excessive address-history ranges before RPC", async () => {
    const client = new BaseReadOnlyClient({ fetchImpl: rpcFetch(() => BASE_CHAIN_HEX) });
    await expect(client.getAddressTransfers(wallet, {
      fromBlock: 0, toBlock: 50_000, direction: "in",
    })).rejects.toMatchObject({ code: "invalid_block_range" });
  });

  it("requires bearer authentication and rejects write methods", async () => {
    const env = { BASE_READ_API_TOKEN: "test-secret-0123456789abcdef0123456789" };
    const unauthorized = await handleBaseReadOnlyApi(
      new Request("https://example.test/api/base-read/v1/transactions/" + hash), env,
    );
    expect(unauthorized?.status).toBe(401);
    const write = await handleBaseReadOnlyApi(
      new Request("https://example.test/api/base-read/v1/transactions/" + hash, {
        method: "POST", headers: { authorization: "Bearer test-secret-0123456789abcdef0123456789" },
      }), env,
    );
    expect(write?.status).toBe(405);
  });

  it("does not intercept unrelated routes", async () => {
    const response = await handleBaseReadOnlyApi(
      new Request("https://example.test/api/x402/health"), {},
    );
    expect(response).toBeNull();
  });
});
