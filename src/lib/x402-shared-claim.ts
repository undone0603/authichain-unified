import { verifyTypedData } from "ethers";
import {
  BASE_USDC_ASSET,
  x402NetworksEquivalent,
  type PaymentRequirement,
} from "./x402";
import type { GalacticStore, Auth } from "./galactic-settlement";
const types = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};
export function signedBaseClaim(
  header: string,
  r: PaymentRequirement,
  now = Math.floor(Date.now() / 1000)
) {
  if (
    header.length > 24000 ||
    !x402NetworksEquivalent(r.network, "base") ||
    r.asset.toLowerCase() !== BASE_USDC_ASSET.toLowerCase()
  )
    throw Error("unsupported settlement rail");
  const raw = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  if (raw.x402Version !== 1 && raw.x402Version !== 2)
    throw Error("unsupported proof version");
  const a = raw.payload.authorization as Auth;
  if (
    !/^0x[0-9a-f]{40}$/i.test(a.from) ||
    !/^0x[0-9a-f]{64}$/i.test(a.nonce) ||
    a.to.toLowerCase() !== r.payTo.toLowerCase() ||
    a.value !== r.maxAmountRequired ||
    !/^\d+$/.test(a.validAfter) ||
    !/^\d+$/.test(a.validBefore) ||
    BigInt(a.validAfter) >= BigInt(now) ||
    BigInt(a.validBefore) <= BigInt(now) ||
    BigInt(a.validBefore) > BigInt(now + 86400)
  )
    throw Error("invalid signed payment");
  const payer = a.from.toLowerCase();
  if (
    verifyTypedData(
      {
        name: "USD Coin",
        version: "2",
        chainId: 8453,
        verifyingContract: BASE_USDC_ASSET,
      },
      types,
      a,
      raw.payload.signature
    ).toLowerCase() !== payer
  )
    throw Error("payer signature");
  if (raw.payer !== undefined && String(raw.payer).toLowerCase() !== payer)
    throw Error("payer mismatch");
  const declared = raw.accepted?.network ?? raw.network;
  if (typeof declared !== "string" || !x402NetworksEquivalent(declared, "base"))
    throw Error("network mismatch");
  return {
    key: [
      "8453",
      BASE_USDC_ASSET.toLowerCase(),
      payer,
      a.nonce.toLowerCase(),
    ].join(":"),
    payer,
    amountAtomic: a.value,
  };
}
export async function reserveSharedPayment(input: {
  header: string;
  requirement: PaymentRequirement;
  productBinding: string;
  store: Pick<GalacticStore, "claim">;
  now?: number;
}) {
  const proof = signedBaseClaim(input.header, input.requirement, input.now);
  if (!input.productBinding || input.productBinding.length > 4096)
    throw Error("missing product binding");
  return input.store.claim(proof.key, input.productBinding, proof.amountAtomic);
}

/** Candidate adapter: only a newly won permanent claim may invoke settlement.
 * A failed or lost settlement response never releases the claim.
 */
export async function settleSharedPayment(
  input: Parameters<typeof reserveSharedPayment>[0] & {
    settle: (
      header: string,
      requirement: PaymentRequirement
    ) => Promise<unknown>;
  }
) {
  if (!(await reserveSharedPayment(input)))
    return { status: "refused" as const };
  try {
    return {
      status: "attempted" as const,
      settlement: await input.settle(input.header, input.requirement),
    };
  } catch {
    return { status: "uncertain" as const };
  }
}
