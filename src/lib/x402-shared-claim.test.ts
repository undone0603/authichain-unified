// @vitest-environment node
import { it, expect, vi } from "vitest";
import { Wallet } from "ethers";
import { galacticRequirement } from "./galactic-settlement";
import {
  signedBaseClaim,
  reserveSharedPayment,
  settleSharedPayment,
} from "./x402-shared-claim";
it("shares one authorization claim across products and v1/v2 encodings", async () => {
  const payer = Wallet.createRandom(),
    merchant = Wallet.createRandom();
  const r = galacticRequirement(merchant.address);
  const a = {
    from: payer.address,
    to: merchant.address,
    value: "10000",
    validAfter: "1",
    validBefore: "200",
    nonce: "0x" + "a".repeat(64),
  };
  const types = {
    TransferWithAuthorization: Object.entries({
      from: "address",
      to: "address",
      value: "uint256",
      validAfter: "uint256",
      validBefore: "uint256",
      nonce: "bytes32",
    }).map(([name, type]) => ({ name, type })),
  };
  const signature = await payer.signTypedData(
    {
      name: "USD Coin",
      version: "2",
      chainId: 8453,
      verifyingContract: r.asset,
    },
    types,
    a
  );
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64");
  const raw = {
    x402Version: 2,
    accepted: { network: "eip155:8453" },
    payload: { authorization: a, signature },
  };
  const v1 = encode({ x402Version: 1, network: "base", payload: raw.payload });
  const v2 = encode(raw);
  expect(signedBaseClaim(v1, r, 100)).toEqual(signedBaseClaim(v2, r, 100));
  const seen = new Set<string>();
  const store = {
    claim: vi.fn(async (k: string) => {
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }),
  };
  const results = await Promise.all([
    reserveSharedPayment({
      header: v1,
      requirement: r,
      productBinding: "legacy",
      store,
      now: 100,
    }),
    reserveSharedPayment({
      header: v2,
      requirement: r,
      productBinding: "GALACTIC",
      store,
      now: 100,
    }),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  const count = store.claim.mock.calls.length;
  for (const bad of [
    encode({ ...raw, payer: merchant.address }),
    encode({
      ...raw,
      payload: { authorization: { ...a, value: "10001" }, signature },
    }),
    encode({
      ...raw,
      payload: {
        authorization: a,
        signature: await merchant.signTypedData(
          {
            name: "USD Coin",
            version: "2",
            chainId: 8453,
            verifyingContract: r.asset,
          },
          types,
          a
        ),
      },
    }),
  ]) {
    await expect(
      reserveSharedPayment({
        header: bad,
        requirement: r,
        productBinding: "legacy",
        store,
        now: 100,
      })
    ).rejects.toThrow();
  }
  expect(store.claim.mock.calls.length).toBe(count);
  const isolated = new Set<string>();
  const atomic = {
    claim: async (key: string) => {
      if (isolated.has(key)) return false;
      isolated.add(key);
      return true;
    },
  };
  const settle = vi.fn(async () => {
    throw Error("lost response");
  });
  const req = {
    header: v1,
    requirement: r,
    productBinding: "legacy",
    store: atomic,
    now: 100,
    settle,
  };
  expect(await settleSharedPayment(req)).toEqual({ status: "uncertain" });
  expect(
    await settleSharedPayment({
      ...req,
      header: v2,
      productBinding: "GALACTIC",
    })
  ).toEqual({ status: "refused" });
  expect(settle).toHaveBeenCalledTimes(1);
  expect(() => signedBaseClaim(v2, r, 201)).toThrow();
});
