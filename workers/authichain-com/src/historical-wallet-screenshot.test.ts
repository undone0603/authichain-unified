// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  extractTransactionHashes,
  inspectHistoricalWalletScreenshot,
  HISTORICAL_AUTHORIZATION_USED_TOPIC,
  HISTORICAL_TRANSFER_TOPIC,
  HISTORICAL_USDC,
  HISTORICAL_AUTHICHAIN_PAY_TO,
} from "./historical-wallet-screenshot";

const TX = "0x" + "a".repeat(64);
const PAYER = "0x1111111111111111111111111111111111111111";
const BLOCK_HASH = "0x" + "b".repeat(64);
const topic = (address: string) => "0x" + address.slice(2).toLowerCase().padStart(64, "0");
const png = "data:image/png;base64," + btoa(String.fromCharCode(137,80,78,71,13,10,26,10));

function rpcFetch(overrides: Record<string, unknown> = {}) {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body));
    const defaults: Record<string, unknown> = {
      eth_chainId: "0x2105",
      eth_getTransactionReceipt: {
        status: "0x1", transactionHash: TX, blockNumber: "0x64", blockHash: BLOCK_HASH,
        logs: [
          { address: HISTORICAL_USDC, topics: [HISTORICAL_TRANSFER_TOPIC, topic(PAYER), topic(HISTORICAL_AUTHICHAIN_PAY_TO)], data: "0x4c4b40" },
          { address: HISTORICAL_USDC, topics: [HISTORICAL_AUTHORIZATION_USED_TOPIC, topic(PAYER), "0x" + "c".repeat(64)], data: "0x" },
        ],
      },
      eth_getBlockByNumber: { hash: BLOCK_HASH, timestamp: "0x67500000" },
      eth_blockNumber: "0x65",
      eth_getTransactionByHash: { from: "0x2222222222222222222222222222222222222222" },
    };
    const value = Object.prototype.hasOwnProperty.call(overrides, req.method) ? overrides[req.method] : defaults[req.method];
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: value }), { status: 200 });
  });
}

describe("historical wallet screenshot verifier", () => {
  it("extracts unique transaction hashes from caller OCR text", () => {
    expect(extractTransactionHashes(`tx ${TX} repeated ${TX}`)).toEqual([TX]);
  });

  it("hashes the screenshot and independently verifies Base USDC settlement", async () => {
    const result = await inspectHistoricalWalletScreenshot(
      { screenshot_base64: png, ocr_text: `Transaction hash: ${TX}` },
      rpcFetch() as typeof fetch,
    );
    expect(result).toMatchObject({
      verdict: "ONCHAIN_VERIFIED",
      screenshot_type: "image/png",
      ocr_source: "caller_supplied",
      ocr_fidelity_independently_verified: false,
      read_only: true,
    });
    expect((result.transactions as any[])[0]).toMatchObject({
      tx_hash: TX,
      verdict: "ONCHAIN_VERIFIED",
      payer: PAYER,
      amount_atomic: "5000000",
      amount_usdc: "5.000000",
    });
    expect(result.screenshot_sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("does not call RPC or claim success when OCR yields no hash", async () => {
    const fetch = rpcFetch();
    const result = await inspectHistoricalWalletScreenshot(
      { screenshot_base64: png, ocr_text: "No transaction identifier visible" },
      fetch as typeof globalThis.fetch,
    );
    expect(result.verdict).toBe("UNVERIFIED");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects non-image bytes and wrong-chain RPC responses", async () => {
    await expect(inspectHistoricalWalletScreenshot({
      screenshot_base64: btoa("not an image"), ocr_text: TX,
    })).rejects.toThrow(/not a PNG or JPEG/);
    await expect(inspectHistoricalWalletScreenshot(
      { screenshot_base64: png, ocr_text: TX },
      rpcFetch({ eth_chainId: "0x1" }) as typeof fetch,
    )).rejects.toThrow(/chain mismatch/);
  });

  it("keeps a receipt without a matching payment as MISMATCH", async () => {
    const fetch = rpcFetch({
      eth_getTransactionReceipt: {
        status: "0x1", transactionHash: TX, blockNumber: "0x64", blockHash: BLOCK_HASH, logs: [],
      },
    });
    const result = await inspectHistoricalWalletScreenshot(
      { screenshot_base64: png, ocr_text: TX },
      fetch as typeof globalThis.fetch,
    );
    expect((result.transactions as any[])[0].verdict).toBe("MISMATCH");
  });
});
