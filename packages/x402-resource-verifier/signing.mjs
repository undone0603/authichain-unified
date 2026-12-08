import { canonicalJson } from "./index.mjs";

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
