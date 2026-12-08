import { canonicalJson } from "./index.mjs";
import { createHash as hashPrimitive, verify as verifyPrimitive } from "node:crypto";
const cryptoPrimitives={createHash:hashPrimitive,verify:verifyPrimitive};

/**
 * Uses a non-exportable KMS/HSM signer. The application receives only a signing capability,
 * key identifier/version, and public-key resolver; private key material never enters this process.
 */
export async function signManifestWithCustody(manifest,{signer,keyId,keyVersion,publicKeyResolver}) {
  if (!signer || typeof signer.sign !== "function" || !keyId || !keyVersion || typeof publicKeyResolver !== "function")
    throw new Error("protected_signer_and_key_metadata_required");
  const body={...manifest}; delete body.signature;
  const { createHash }=await import("node:crypto");
  const claimedDigest=body.digest; delete body.digest;
  const actualDigest=createHash("sha256").update(Buffer.from(canonicalJson(body),"utf8")).digest("hex");
  if (claimedDigest!==actualDigest) throw new Error("manifest_digest_mismatch");
  body.digest=claimedDigest;
  const payload=Buffer.from(canonicalJson(body),"utf8");
  const signature=await signer.sign({keyId,keyVersion,algorithm:"Ed25519",message:payload});
  if (!Buffer.isBuffer(signature) && !(signature instanceof Uint8Array)) throw new Error("custody_signer_returned_invalid_signature");
  const publicKey=await publicKeyResolver({keyId,keyVersion});
  const { verify }=await import("node:crypto");
  if (!verify(null,payload,publicKey,Buffer.from(signature))) throw new Error("custody_signature_self_check_failed");
  return {...body,signature:{algorithm:"Ed25519",keyId,keyVersion,value:Buffer.from(signature).toString("base64"),custody:"external_kms_or_hsm"}};
}

export function createCustodySignerAdapter({signOperation}) {
  if (typeof signOperation !== "function") throw new Error("kms_hsm_sign_operation_required");
  return {sign:({keyId,keyVersion,algorithm,message})=>signOperation({keyId,keyVersion,algorithm,message})};
}

const evidenceAttestationPayload = evidence => canonicalJson({
  schema:"authichain.x402.evidence-attestation.v1",
  collectorId:evidence.collectorId,collectorOperator:evidence.collectorOperator ?? null,id:evidence.id,kind:evidence.kind,sourceUrl:evidence.sourceUrl ?? null,
  observedAt:evidence.observedAt,sha256:evidence.sha256,byteLength:evidence.byteLength
});

export async function attestCollectedEvidence(evidence,{signer,keyId,keyVersion}) {
  const {createHash}=await import("node:crypto");
  const bytes=Buffer.from(evidence.contentBase64 ?? "","base64");
  if (bytes.toString("base64")!==evidence.contentBase64 || bytes.length!==evidence.byteLength || createHash("sha256").update(bytes).digest("hex")!==evidence.sha256)
    throw new Error("evidence_bytes_hash_mismatch");
  if (!evidence.collectorId || !signer || typeof signer.sign!=="function" || !keyId || !keyVersion)
    throw new Error("collector_attestation_custody_required");
  const signature=await signer.sign({keyId,keyVersion,algorithm:"Ed25519",message:Buffer.from(evidenceAttestationPayload(evidence),"utf8")});
  return {...evidence,collectorAttestation:{algorithm:"Ed25519",keyId,keyVersion,value:Buffer.from(signature).toString("base64")}};
}

export function verifyCollectedEvidenceAttestation(evidence,{trustedPublicKeys}) {
  if (!evidence?.collectorAttestation || !evidence.collectorId || !trustedPublicKeys) return false;
  const {createHash,verify}=requireCrypto();
  const bytes=Buffer.from(evidence.contentBase64 ?? "","base64");
  if (bytes.toString("base64")!==evidence.contentBase64 || bytes.length!==evidence.byteLength || createHash("sha256").update(bytes).digest("hex")!==evidence.sha256) return false;
  const a=evidence.collectorAttestation;
  if (a.algorithm!=="Ed25519" || !a.keyId || !a.keyVersion || Buffer.from(a.value ?? "","base64").toString("base64")!==a.value) return false;
  const publicKey=trustedPublicKeys[a.keyId+":"+a.keyVersion];
  if (!publicKey) return false;
  try { return verify(null,Buffer.from(evidenceAttestationPayload(evidence),"utf8"),publicKey,Buffer.from(a.value,"base64")); } catch { return false; }
}

function requireCrypto() {
  // Static import keeps verification synchronous and independent of network access.
  return cryptoPrimitives;
}
