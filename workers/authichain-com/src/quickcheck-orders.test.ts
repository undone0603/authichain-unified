import { describe, expect, it, vi } from "vitest";
import { BASE_USDC, TOKENOMICS_PAY_TO } from "../../../scripts/lib/evm-chains";
import {
  buildQuickCheckAuthorizationMessage,
  normalizePublicEndpoint,
  verifyBaseUsdcTransfer,
} from "./quickcheck-orders";

const BUYER = "0x1111111111111111111111111111111111111111";
const TX = "0x" + "2".repeat(64);
const BLOCK_HASH = "0x" + "a".repeat(64);
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

function addressTopic(address: string) {
  return "0x" + address.slice(2).toLowerCase().padStart(64, "0");
}

function rpcMock(overrides: Record<string, unknown> = {}) {
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      method?: string;
      params?: unknown[];
    };
    let result: unknown;
    if (body.method === "eth_chainId") result = "0x2105";
    else if (body.method === "eth_getTransactionReceipt") {
      result = {
        status: "0x1",
        transactionHash: TX,
        blockNumber: "0x64",
        blockHash: BLOCK_HASH,
        logs: [
          {
            address: BASE_USDC,
            topics: [
              TRANSFER_TOPIC,
              addressTopic(BUYER),
              addressTopic(TOKENOMICS_PAY_TO),
            ],
            data: "0x" + BigInt("29000000").toString(16).padStart(64, "0"),
          },
        ],
        ...(overrides.receipt as Record<string, unknown> | undefined),
      };
    } else if (
      body.method === "eth_getBlockByNumber" &&
      body.params?.[0] === "0x64"
    ) {
      result = {
        number: "0x64",
        hash: BLOCK_HASH,
        timestamp: "0x65920000",
        ...(overrides.canonical as Record<string, unknown> | undefined),
      };
    } else if (
      body.method === "eth_getBlockByNumber" &&
      body.params?.[0] === "safe"
    ) {
      result = {
        number: "0x70",
        hash: "0x" + "b".repeat(64),
      };
    }
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as unknown as typeof fetch;
}

describe("Agent Store QuickCheck payment boundary", () => {
  it("allows public HTTPS hostnames and rejects local, IP-literal, and credential-bearing URLs", () => {
    expect(normalizePublicEndpoint("https://agents.example.org/mcp")).toBe(
      "https://agents.example.org/mcp"
    );
    expect(normalizePublicEndpoint("http://agents.example.org/mcp")).toBeNull();
    expect(normalizePublicEndpoint("https://127.0.0.1/mcp")).toBeNull();
    expect(normalizePublicEndpoint("https://localhost/mcp")).toBeNull();
    expect(
      normalizePublicEndpoint("https://user:pass@agents.example.org/mcp")
    ).toBeNull();
    expect(normalizePublicEndpoint("https://agents.example.org/mcp?token=x")).toBeNull();
  });

  it("binds buyer authorization to the endpoint, protocol, price, and treasury", () => {
    const input = {
      orderId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      protocol: "mcp" as const,
      endpointUrl: "https://agents.example.org/mcp",
      toolNames: ["search", "status"],
      buyerAddress: BUYER,
      payTo: TOKENOMICS_PAY_TO,
      expiresAt: "2030-01-01T00:00:00.000Z",
      nonce: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    };
    const message = buildQuickCheckAuthorizationMessage(input);
    expect(message).toContain("amount_atomic=29000000");
    expect(message).toContain("token=" + BASE_USDC.toLowerCase());
    expect(message).toContain("buyer=" + BUYER);
    expect(message).toContain("endpoint=https://agents.example.org/mcp");
    expect(message).toContain("tool_or_skill_names=search,status");
    expect(buildQuickCheckAuthorizationMessage({
      ...input,
      endpointUrl: "https://other.example.org/mcp",
    })).not.toBe(message);
  });

  it("accepts only the exact Base USDC transfer from the signed buyer into treasury at a safe block", async () => {
    const result = await verifyBaseUsdcTransfer({
      transactionHash: TX,
      buyerAddress: BUYER,
      payTo: TOKENOMICS_PAY_TO,
      rpcUrl: "https://mainnet.base.org",
      expiresAt: "2030-01-01T00:00:00.000Z",
      fetchImpl: rpcMock(),
    });
    expect(result.ok).toBe(true);
    expect(result.blockNumber).toBe(100);
    expect(result.safeBlockNumber).toBe(112);
  });

  it("rejects a receipt whose canonical block hash does not match", async () => {
    const result = await verifyBaseUsdcTransfer({
      transactionHash: TX,
      buyerAddress: BUYER,
      payTo: TOKENOMICS_PAY_TO,
      expiresAt: "2030-01-01T00:00:00.000Z",
      fetchImpl: rpcMock({
        canonical: { hash: "0x" + "c".repeat(64) },
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("payment_not_in_canonical_safe_block");
  });

  it("rejects a transaction with the wrong receipt sender", async () => {
    const fetchImpl = rpcMock();
    const original = fetchImpl as unknown as ReturnType<typeof vi.fn>;
    original.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { method?: string; params?: unknown[] };
      let result: unknown;
      if (body.method === "eth_chainId") result = "0x2105";
      else if (body.method === "eth_getTransactionReceipt") {
        result = {
          status: "0x1",
          transactionHash: TX,
          blockNumber: "0x64",
          blockHash: BLOCK_HASH,
          logs: [{
            address: BASE_USDC,
            topics: [
              TRANSFER_TOPIC,
              addressTopic("0x2222222222222222222222222222222222222222"),
              addressTopic(TOKENOMICS_PAY_TO),
            ],
            data: "0x" + BigInt("29000000").toString(16).padStart(64, "0"),
          }],
        };
      } else if (body.params?.[0] === "0x64") result = { number: "0x64", hash: BLOCK_HASH, timestamp: "0x65920000" };
      else if (body.params?.[0] === "safe") result = { number: "0x70", hash: "0x" + "b".repeat(64) };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    });
    const result = await verifyBaseUsdcTransfer({
      transactionHash: TX,
      buyerAddress: BUYER,
      payTo: TOKENOMICS_PAY_TO,
      expiresAt: "2030-01-01T00:00:00.000Z",
      fetchImpl,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("exact_usdc_transfer_not_found");
  });
});
