import { createHash } from "node:crypto";
import { BaseReadOnlyClient } from "../src/base-readonly-api.ts";

const txHash = process.env.BASE_DEMO_TX_HASH;
if (!txHash || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
  throw new Error("Set BASE_DEMO_TX_HASH to the exact 32-byte Base mainnet transaction hash.");
}

const primaryUrl = process.env.BASE_DEMO_PRIMARY_RPC_URL || "https://mainnet.base.org";
const secondaryUrl = process.env.BASE_DEMO_SECONDARY_RPC_URL || "https://base-mainnet.g.alchemy.com/public";
const primaryProvider = process.env.BASE_DEMO_PRIMARY_PROVIDER || "Base public RPC";
const secondaryProvider = process.env.BASE_DEMO_SECONDARY_PROVIDER || "Alchemy public RPC";
if (primaryProvider.trim().toLowerCase() === secondaryProvider.trim().toLowerCase()) {
  throw new Error("Provider labels must identify two distinct operators; labels are operator-supplied and must be independently checked.");
}

const client = new BaseReadOnlyClient({
  rpcUrl: primaryUrl,
  secondaryRpcUrl: secondaryUrl,
});
const evidence = await client.getTransactionEvidence(txHash);
if (evidence.state !== "succeeded") {
  throw new Error(`Transaction is not successful: ${evidence.state}`);
}
if (evidence.canonicalBlock !== true) {
  throw new Error("Primary RPC did not confirm the receipt's canonical block.");
}
if (evidence.crossCheck.status !== "matched") {
  throw new Error(`Second RPC did not match: ${evidence.crossCheck.status}`);
}
const primaryHost = new URL(primaryUrl).host;
const secondaryHost = new URL(secondaryUrl).host;
if (primaryHost === secondaryHost) {
  throw new Error("RPC endpoints resolve to the same hostname; this is not a two-provider demonstration.");
}

const manifest = {
  schema: "authichain.base-payment-demo.v1",
  chainId: 8453,
  network: "Base Mainnet",
  transactionHash: txHash.toLowerCase(),
  primaryProvider,
  primaryHost,
  secondaryProvider,
  secondaryHost,
  providerIndependence: "operator labels are declarations; verify legal/operator ownership independently",
  evidenceHash: evidence.evidenceHash,
};
const demonstrationDigest = "0x" + createHash("sha256")
  .update(JSON.stringify(manifest))
  .digest("hex");

process.stdout.write(JSON.stringify({
  manifest,
  evidence,
  demonstrationDigest,
  retrievedAt: new Date().toISOString(),
  claims: {
    chainReceipt: "verified_against_two_rpc_responses",
    providerIndependence: "not_cryptographically_proven",
    payerIdentity: "not_established_by_chain_receipt",
    applicationSettlement: "requires_separate_agentz_reconciliation",
    deliveryAndBuyerAcceptance: "not_established_by_chain_receipt",
  },
}, null, 2) + "\n");
