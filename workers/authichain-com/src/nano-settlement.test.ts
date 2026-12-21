import { describe, expect, it } from "vitest";
import {
  readNanoBlockInfo,
  verifyConfirmedNanoSend,
  type NanoBlockInfo,
} from "./nano-settlement";

const HASH = "A".repeat(64);
const SENDER = "nano_3sender000000000000000000000000000000000000000000000000000000";
const RECEIVE = "nano_1receive0000000000000000000000000000000000000000000000000000";
const AMOUNT_RAW = "1000000000000000000000000000000";

function block(overrides: Partial<NanoBlockInfo> = {}): NanoBlockInfo {
  return {
    block_account: SENDER,
    amount: AMOUNT_RAW,
    confirmed: "true",
    subtype: "send",
    contents: {
      type: "state",
      account: SENDER,
      link: "B".repeat(64),
      link_as_account: RECEIVE,
      balance: "1000000000000000000000000000000",
    },
    ...overrides,
  };
}

describe("independent Nano confirmed-send verification", () => {
  it("accepts only a confirmed send of the exact raw amount to the merchant", () => {
    expect(
      verifyConfirmedNanoSend({
        blockHash: HASH.toLowerCase(),
        expectedReceiveAddress: RECEIVE,
        expectedAmountRaw: AMOUNT_RAW,
        blockInfo: block(),
      })
    ).toEqual({
      verified: true,
      blockHash: HASH,
      amountRaw: AMOUNT_RAW,
      sender: SENDER,
      receiver: RECEIVE,
      confirmed: true,
      subtype: "send",
      source: "nano_rpc_block_info",
    });
  });

  it.each([
    ["not confirmed", { confirmed: "false" }, "block_not_confirmed"],
    ["receive subtype", { subtype: "receive" }, "not_a_send_block"],
    ["wrong raw amount", { amount: "1000000000000000000000000000001" }, "wrong_amount"],
    [
      "wrong destination",
      {
        contents: {
          type: "state",
          account: SENDER,
          link: "B".repeat(64),
          link_as_account: SENDER,
        },
      },
      "wrong_destination",
    ],
    ["missing decoded destination", { contents: { type: "state", account: SENDER } }, "wrong_destination"],
    ["missing contents", { contents: null }, "block_contents_unavailable"],
    ["block-account mismatch", { block_account: "nano_3other" }, "block_account_mismatch"],
  ] as const)(
    "rejects %s",
    (_label, overrides, reason) => {
      const proof = verifyConfirmedNanoSend({
        blockHash: HASH,
        expectedReceiveAddress: RECEIVE,
        expectedAmountRaw: AMOUNT_RAW,
        blockInfo: block(overrides as Partial<NanoBlockInfo>),
      });
      expect(proof).toEqual({ verified: false, reason });
    }
  );

  it("rejects malformed hashes and non-canonical raw amounts", () => {
    expect(
      verifyConfirmedNanoSend({
        blockHash: "not-a-hash",
        expectedReceiveAddress: RECEIVE,
        expectedAmountRaw: AMOUNT_RAW,
        blockInfo: block(),
      })
    ).toEqual({ verified: false, reason: "invalid_block_hash" });

    expect(
      verifyConfirmedNanoSend({
        blockHash: HASH,
        expectedReceiveAddress: RECEIVE,
        expectedAmountRaw: "01",
        blockInfo: block(),
      })
    ).toEqual({ verified: false, reason: "invalid_expected_amount" });
  });

  it("queries block_info for exactly the supplied hash using json_block", async () => {
    let requestBody: Record<string, unknown> | null = null;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify(block()), { status: 200 });
    }) as typeof fetch;
    const result = await readNanoBlockInfo(HASH, { fetchImpl });
    expect(requestBody).toEqual({
      action: "block_info",
      json_block: "true",
      hash: HASH,
    });
    expect(result.confirmed).toBe("true");
  });

  it("refuses an RPC error even when HTTP status is 200", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "Block not found" }), {
        status: 200,
      })) as typeof fetch;
    await expect(readNanoBlockInfo(HASH, { fetchImpl })).rejects.toThrow(
      "nano_rpc_rejected_block_info"
    );
  });
});
