// Isolated candidate. No public route or production storage binding.
import { verifyMessage, verifyTypedData } from "ethers";
import {
  BASE_USDC_ASSET,
  buildPaymentRequired,
  settlePayment,
  type PaymentRequirement,
} from "./x402";
import { GALACTIC_EVIDENCE } from "./galactic-evidence";
const resource = "https://authichain.com/api/x402/evidence/GALACTIC-001";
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
export type Auth = {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
};
export type RecordBody = { txHash: string; evidence: typeof GALACTIC_EVIDENCE };
export interface GalacticStore {
  // Atomic insert-if-absent, permanent pending on uncertain settlement.
  claim(key: string, binding: string, amountAtomic: string): Promise<boolean>;
  read(key: string, binding: string): Promise<RecordBody | null>;
  complete(key: string, body: RecordBody): Promise<void>;
}
export function galacticRequirement(payTo: string): PaymentRequirement {
  const r = buildPaymentRequired({
    resource,
    priceUsd: GALACTIC_EVIDENCE.priceUsd,
    payTo,
    network: "base",
    asset: BASE_USDC_ASSET,
    description: GALACTIC_EVIDENCE.description,
  }).body.accepts[0];
  // Existing verify-specific schema must not describe this product.
  delete r.outputSchema;
  return r;
}
export function galacticBinding(a: Auth, r: PaymentRequirement) {
  return JSON.stringify([
    "AuthiChain GALACTIC-001 v1",
    resource,
    "eip155:8453",
    r.asset.toLowerCase(),
    a.from.toLowerCase(),
    a.to.toLowerCase(),
    a.value,
    a.nonce.toLowerCase(),
    a.validAfter,
    a.validBefore,
  ]);
}
export function authenticateGalactic(input: {
  header: string;
  bindingSignature: string;
  payTo: string;
}) {
  const r = galacticRequirement(input.payTo);
  const raw = JSON.parse(Buffer.from(input.header, "base64").toString("utf8"));
  const a = raw.payload.authorization as Auth;
  const payer = a.from.toLowerCase();
  const sig = raw.payload.signature;
  if (
    raw.x402Version !== 2 ||
    raw.accepted?.network !== "eip155:8453" ||
    raw.accepted?.scheme !== "exact" ||
    raw.accepted?.asset?.toLowerCase() !== r.asset.toLowerCase() ||
    raw.accepted?.payTo?.toLowerCase() !== r.payTo.toLowerCase() ||
    raw.accepted?.amount !== r.maxAmountRequired ||
    raw.resource?.url !== resource ||
    a.to.toLowerCase() !== r.payTo.toLowerCase() ||
    a.value !== r.maxAmountRequired ||
    !/^0x[0-9a-f]{64}$/i.test(a.nonce)
  )
    throw Error("offer mismatch");
  const domain = {
    name: "USD Coin",
    version: "2",
    chainId: 8453,
    verifyingContract: r.asset,
  };
  if (
    verifyTypedData(domain, types, a, sig).toLowerCase() !== payer ||
    verifyMessage(
      galacticBinding(a, r),
      input.bindingSignature
    ).toLowerCase() !== payer
  )
    throw Error("payer binding");
  const key = [
    "8453",
    r.asset.toLowerCase(),
    payer,
    a.nonce.toLowerCase(),
  ].join(":");
  return { r, a, payer, key, binding: galacticBinding(a, r) };
}
export async function deliverGalactic(input: {
  header: string;
  bindingSignature: string;
  payTo: string;
  store: GalacticStore;
  now?: number;
}) {
  const { r, a, key, binding } = authenticateGalactic(input);
  const old = await input.store.read(key, binding);
  if (old) return { status: "recovery_required" };
  const now = input.now ?? Math.floor(Date.now() / 1000);
  if (
    BigInt(a.validAfter) >= BigInt(now) ||
    BigInt(a.validBefore) <= BigInt(now)
  )
    throw Error("expired authorization");
  if (!(await input.store.claim(key, binding, r.maxAmountRequired)))
    return { status: "pending" };
  // Never release on timeout, exception, or ambiguous outcome.
  const settlement = await settlePayment(input.header, r);
  if (
    !settlement.settled ||
    !settlement.trustless ||
    !/^0x[0-9a-f]{64}$/i.test(settlement.txHash ?? "")
  )
    return { status: "pending" };
  return { status: "pending", txHint: settlement.txHash!.toLowerCase() };
}
