import { createHash, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";

export const SCHEMA = "authichain.x402.resource-verification.v1";
export const WEIGHTS = { sourceOwnership: 20, officialDocumentation: 15, repositoryActivity: 15, networkEvidence: 25, settlementClaims: 25 };
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && v.trim().length > 0;
const hex = (v, lengths) => typeof v === "string" && lengths.includes(v.length) && /^[a-f0-9]+$/i.test(v);
const digest = b => createHash("sha256").update(b).digest("hex");

export function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

export function preserveEvidence(items = [], observedAt = new Date().toISOString()) {
  if (!Array.isArray(items)) throw new TypeError("evidence_items_must_be_array");
  const ids = new Set();
  return items.map((item, i) => {
    if (ids.has(item?.id)) throw new Error("duplicate_evidence_id:" + item.id);
    ids.add(item?.id);
    if (!record(item) || !text(item.id) || !text(item.kind)) throw new TypeError("invalid_evidence_item_" + i);
    const bytes = Buffer.isBuffer(item.content) ? item.content : Buffer.from(String(item.content ?? ""), "utf8");
    const actual = digest(bytes);
    if (item.sha256 && item.sha256.toLowerCase() !== actual) throw new Error("evidence_hash_mismatch:" + item.id);
    return { id: item.id, kind: item.kind, sourceUrl: item.sourceUrl ?? null, observedAt: item.observedAt ?? observedAt,
      mediaType: item.mediaType ?? "text/plain", byteLength: bytes.length, sha256: actual, contentBase64: bytes.toString("base64") };
  });
}

const indexEvidence = evidence => new Map((evidence ?? []).map(x => [x.id, x]));
const evidenceBytesValid = x => {
  if (!x || !hex(x.sha256, [64]) || typeof x.contentBase64 !== "string") return false;
  try { const bytes=Buffer.from(x.contentBase64,"base64"); return bytes.toString("base64")===x.contentBase64 && digest(bytes)===x.sha256.toLowerCase(); } catch { return false; }
};
const evidenceJson = x => {
  if (!evidenceBytesValid(x)) return null;
  try { return JSON.parse(Buffer.from(x.contentBase64, "base64").toString("utf8")); } catch { return null; }
};
const evidenceOk = (idx, ids, kinds, verifyEvidence) => Array.isArray(ids) && ids.length > 0 && ids.every(id => {
  const x = idx.get(id);
  return evidenceBytesValid(x) && (!kinds || kinds.includes(x.kind)) && typeof verifyEvidence === "function" && verifyEvidence(x) === true;
});
const domain = (ok, reason, points, weight) => ({ status: ok ? "pass" : "fail", reasons: ok ? [] : [reason], points: ok ? points : 0, weight });

export function assessResource(s, evidence, options = {}) {
  if (!record(s) || !text(s.name) || !text(s.url)) throw new TypeError("submission_requires_name_and_url");
  if (!Array.isArray(evidence) || new Set(evidence.map(x => x?.id)).size !== evidence.length) throw new Error("duplicate_or_invalid_evidence_set");
  const idx = indexEvidence(evidence), src = s.source ?? {}, docs = s.documentation ?? {}, act = s.activity ?? {}, net = s.network ?? {};
  const domains = {};
  const verifyEvidence = options.verifyEvidence;
  let repositoryUrl = null;
  try { repositoryUrl = new URL(src.repositoryUrl); } catch {}
  const repositoryPathParts = repositoryUrl?.pathname.split("/").filter(Boolean) ?? [];
  const githubRepoSlug = repositoryUrl?.hostname.toLowerCase()==="github.com" && repositoryPathParts.length===2
    ? repositoryPathParts.join("/").replace(/\.git$/i,"") : null;
  const ownershipProof = Array.isArray(src.ownershipEvidenceIds) && src.ownershipEvidenceIds.some(id=>{
    const item=idx.get(id), proof=evidenceJson(item);
    if (item?.kind==="maintainer_authorization") return !!githubRepoSlug &&
      proof?.repository?.toLowerCase()===githubRepoSlug.toLowerCase() &&
      proof?.checkedCommit?.toLowerCase()===src.commitSha?.toLowerCase() &&
      (proof?.permissions?.admin===true || proof?.permissions?.maintain===true);
    if (item?.kind==="domain_control") return !!repositoryUrl &&
      proof?.domain?.toLowerCase()===repositoryUrl.hostname.toLowerCase() && proof?.verified===true;
    return false;
  });
  const own = repositoryUrl?.protocol==="https:" && hex(src.commitSha, [40,64]) &&
    evidenceOk(idx, src.ownershipEvidenceIds, ["domain_control","maintainer_authorization"], verifyEvidence) && ownershipProof;
  domains.sourceOwnership = domain(own, "repository_commit_or_independent_ownership_proof_missing", 20, 20);
  const normalizeUrl = value => { const href=new URL(value).href; return href.endsWith("/") ? href.slice(0,-1) : href; };
  const docSourcesMatch = Array.isArray(docs.evidenceIds) && docs.evidenceIds.every(id=>{
    try { return docs.urls.some(u=>normalizeUrl(u)===normalizeUrl(idx.get(id)?.sourceUrl)); } catch { return false; }
  });
  const docOk = Array.isArray(docs.urls) && docs.urls.length && docs.urls.every(u => typeof u === "string" && u.startsWith("https://")) &&
    evidenceOk(idx, docs.evidenceIds, ["official_documentation","domain_control","repository_link"], verifyEvidence) && docSourcesMatch;
  domains.officialDocumentation = domain(docOk, "official_https_documentation_and_cross_reference_evidence_missing", 15, 15);
  const activityOk = evidenceOk(idx, act.evidenceIds, ["commit_history","release_history","ci_run"], verifyEvidence) &&
    act.ciConclusion === "success" && hex(act.testedCommitSha,[40,64]) && act.testedCommitSha.toLowerCase() === (src.commitSha ?? "").toLowerCase();
  domains.repositoryActivity = domain(activityOk, "matching_source_activity_and_successful_exact_commit_ci_evidence_missing", 15, 15);
  const rpcRecord = evidenceJson(idx.get(net.rpcEvidenceId));
  const networkOk = Number.isSafeInteger(net.chainId) && net.chainId > 0 && text(net.networkName) && hex(net.transactionHash,[64]) &&
    evidenceOk(idx, [net.rpcEvidenceId], ["rpc_observation","block_explorer_record"], verifyEvidence) &&
    rpcRecord?.chainId === net.chainId && rpcRecord?.transactionHash?.toLowerCase() === net.transactionHash.toLowerCase() &&
    Number.isSafeInteger(rpcRecord?.blockNumber) && rpcRecord.blockNumber > 0;
  domains.networkEvidence = domain(networkOk, "chain_identity_and_independently_retrievable_network_record_missing", 25, 25);

  const claims = Array.isArray(s.settlementClaims) ? s.settlementClaims : [];
  const rejected = [], accepted = [];
  const seenTransactions = new Set(), seenRequests = new Set(), seenReceipts = new Set();
  for (const c of claims) {
    const forbidden = c?.simulated === true || c?.selfTransfer === true || ["api_request","wallet_transfer"].includes(c?.measurementType);
    const receipt = evidenceJson(idx.get(c?.receiptEvidenceId));
    const replayKey = Number.isSafeInteger(c?.chainId) && text(c?.transactionHash) ? c.chainId + ":" + c.transactionHash.toLowerCase() : null;
    const requestKey = text(c?.paymentRequestId) ? c.paymentRequestId : null;
    const receiptKey = text(c?.receiptEvidenceId) ? c.receiptEvidenceId : null;
    const replayed = (replayKey && seenTransactions.has(replayKey)) || (requestKey && seenRequests.has(requestKey)) || (receiptKey && seenReceipts.has(receiptKey));
    if (replayKey) seenTransactions.add(replayKey);
    if (requestKey) seenRequests.add(requestKey);
    if (receiptKey) seenReceipts.add(receiptKey);
    const ok = !replayed && !forbidden && c?.measurementType === "protocol_settlement" && c?.protocolVerified === true && c?.finalized === true &&
      Number.isSafeInteger(c?.chainId) && c.chainId > 0 && hex(c?.transactionHash,[64]) && text(c?.asset) &&
      typeof c?.amount === "string" && Number(c.amount) > 0 && text(c?.paymentRequestId) &&
      evidenceOk(idx,[c?.receiptEvidenceId],["protocol_settlement_receipt"], verifyEvidence) &&
      receipt?.protocol === "x402" && receipt?.status === "settled" && receipt?.finalized === true &&
      receipt?.chainId === c.chainId && receipt?.transactionHash?.toLowerCase() === c.transactionHash.toLowerCase() &&
      receipt?.asset === c.asset && receipt?.amount === c.amount && receipt?.paymentRequestId === c.paymentRequestId;
    if (ok) accepted.push(c); else rejected.push(c?.id ?? "unnamed_claim");
  }
  const settlementOk = s.settlementClaimed !== true || (claims.length > 0 && rejected.length === 0);
  domains.settlementClaims = domain(settlementOk, "unsupported_or_unreconciled_settlement_claims:" + rejected.join(","), 25, 25);
  const score = Object.values(domains).reduce((n,d) => n + d.points, 0);
  const eligible = Object.values(domains).every(d => d.status === "pass") && score >= 85;
  return {
    schema: SCHEMA, resource: { name:s.name, url:s.url, category:s.category ?? "unspecified" }, reviewedAt:options.reviewedAt ?? new Date().toISOString(),
    score, domains, settlement:{ claimed:s.settlementClaimed === true, verifiedClaimCount:accepted.length, rejectedClaimIds:rejected, measurementDefinition:s.measurementDefinition ?? null },
    status:eligible ? "verified_eligible" : "unverified",
    findings:Object.values(domains).flatMap(d => d.reasons),
    evidence:(evidence ?? []).map(({id,kind,sha256,byteLength,sourceUrl,observedAt,collectorId,collectorOperator,collectorAttestation}) => ({id,kind,sha256,byteLength,sourceUrl,observedAt,...(collectorId?{collectorId}:{}),...(collectorOperator?{collectorOperator}:{}),...(collectorAttestation?{collectorAttestation}:{})})),
    listing:{publishable:false,reason:"independent_appraisal_required"}
  };
}

export function createManifest(a, source = {}) {
  const body = { schema:SCHEMA, manifestVersion:1, resource:a.resource, reviewedAt:a.reviewedAt, score:a.score,
    domains:a.domains, settlement:a.settlement, status:a.status, findings:a.findings, evidence:a.evidence, source };
  return { ...body, digest:digest(Buffer.from(canonicalJson(body),"utf8")) };
}

export function signManifest(manifest, { privateKeyPem, keyId }) {
  if (!text(privateKeyPem) || !text(keyId)) throw new Error("signing_key_and_key_id_required");
  const body = { ...manifest }; delete body.signature;
  const value = cryptoSign(null, Buffer.from(canonicalJson(body),"utf8"), privateKeyPem).toString("base64");
  return { ...body, signature:{algorithm:"Ed25519",keyId,value} };
}

export function verifyManifestSignature(manifest, publicKeyPem) {
  if (!manifest?.signature || manifest.signature.algorithm !== "Ed25519" || !text(publicKeyPem)) return false;
  const body = { ...manifest }, sig = body.signature; delete body.signature;
  const claimedDigest = body.digest; delete body.digest;
  if (!hex(claimedDigest,[64]) || digest(Buffer.from(canonicalJson(body),"utf8")) !== claimedDigest) return false;
  body.digest = claimedDigest;
  try { return cryptoVerify(null,Buffer.from(canonicalJson(body),"utf8"),publicKeyPem,Buffer.from(sig.value,"base64")); } catch { return false; }
}

export function approveListing(manifest, appraisal, publicKeyPem) {
  const signatureOk = verifyManifestSignature(manifest,publicKeyPem);
  const appraisalOk = appraisal?.independentOfOperator === true && appraisal?.decision === "approve" &&
    text(appraisal?.reviewerId) && appraisal?.manifestDigest === manifest?.digest;
  const eligible = manifest?.status === "verified_eligible" && signatureOk && appraisalOk;
  return { publishable:eligible, status:eligible ? "verified" : "unverified",
    reasons:[...(!signatureOk?["valid_manifest_signature_required"]:[]),...(!appraisalOk?["independent_appraisal_bound_to_manifest_required"]:[]),
      ...(manifest?.status !== "verified_eligible"?["all_verification_gates_must_pass"]:[])] };
}

export function detectRecheckTriggers(previous,current) {
  const changed = [];
  const compare = (name,a,b) => { if (canonicalJson(a ?? null) !== canonicalJson(b ?? null)) changed.push(name); };
  compare("source",previous?.source,current?.source);
  compare("documentation",previous?.documentation,current?.documentation);
  compare("repository_activity",previous?.activity,current?.activity);
  compare("network",previous?.network,current?.network);
  compare("settlement",previous?.settlementClaims,current?.settlementClaims);
  compare("settlement_measurement",previous?.measurementDefinition,current?.measurementDefinition);
  compare("evidence",previous?.evidence,current?.evidence);
  compare("collector_configuration",previous?.collectorConfiguration,current?.collectorConfiguration);
  return { recheckRequired:changed.length>0, changedDomains:changed };
}

import { createHash, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";

export const SCHEMA = "authichain.x402.resource-verification.v1";
export const WEIGHTS = { sourceOwnership: 20, officialDocumentation: 15, repositoryActivity: 15, networkEvidence: 25, settlementClaims: 25 };
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && v.trim().length > 0;
const hex = (v, lengths) => typeof v === "string" && lengths.includes(v.length) && /^[a-f0-9]+$/i.test(v);
const digest = b => createHash("sha256").update(b).digest("hex");

export function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

export function preserveEvidence(items = [], observedAt = new Date().toISOString()) {
  if (!Array.isArray(items)) throw new TypeError("evidence_items_must_be_array");
  const ids = new Set();
  return items.map((item, i) => {
    if (ids.has(item?.id)) throw new Error("duplicate_evidence_id:" + item.id);
    ids.add(item?.id);
    if (!record(item) || !text(item.id) || !text(item.kind)) throw new TypeError("invalid_evidence_item_" + i);
    const bytes = Buffer.isBuffer(item.content) ? item.content : Buffer.from(String(item.content ?? ""), "utf8");
    const actual = digest(bytes);
    if (item.sha256 && item.sha256.toLowerCase() !== actual) throw new Error("evidence_hash_mismatch:" + item.id);
    return { id: item.id, kind: item.kind, sourceUrl: item.sourceUrl ?? null, observedAt: item.observedAt ?? observedAt,
      mediaType: item.mediaType ?? "text/plain", byteLength: bytes.length, sha256: actual, contentBase64: bytes.toString("base64") };
  });
}

const indexEvidence = evidence => new Map((evidence ?? []).map(x => [x.id, x]));
const evidenceBytesValid = x => {
  if (!x || !hex(x.sha256, [64]) || typeof x.contentBase64 !== "string") return false;
  try { const bytes=Buffer.from(x.contentBase64,"base64"); return bytes.toString("base64")===x.contentBase64 && digest(bytes)===x.sha256.toLowerCase(); } catch { return false; }
};
const evidenceJson = x => {
  if (!evidenceBytesValid(x)) return null;
  try { return JSON.parse(Buffer.from(x.contentBase64, "base64").toString("utf8")); } catch { return null; }
};
const evidenceOk = (idx, ids, kinds, verifyEvidence) => Array.isArray(ids) && ids.length > 0 && ids.every(id => {
  const x = idx.get(id);
  return evidenceBytesValid(x) && (!kinds || kinds.includes(x.kind)) && typeof verifyEvidence === "function" && verifyEvidence(x) === true;
});
const domain = (ok, reason, points, weight) => ({ status: ok ? "pass" : "fail", reasons: ok ? [] : [reason], points: ok ? points : 0, weight });

export function assessResource(s, evidence, options = {}) {
  if (!record(s) || !text(s.name) || !text(s.url)) throw new TypeError("submission_requires_name_and_url");
  if (!Array.isArray(evidence) || new Set(evidence.map(x => x?.id)).size !== evidence.length) throw new Error("duplicate_or_invalid_evidence_set");
  const idx = indexEvidence(evidence), src = s.source ?? {}, docs = s.documentation ?? {}, act = s.activity ?? {}, net = s.network ?? {};
  const domains = {};
  const verifyEvidence = options.verifyEvidence;
  const own = text(src.repositoryUrl) && hex(src.commitSha, [40,64]) && evidenceOk(idx, src.ownershipEvidenceIds, ["domain_control","maintainer_authorization"], verifyEvidence);
  domains.sourceOwnership = domain(own, "repository_commit_or_independent_ownership_proof_missing", 20, 20);
  const docOk = Array.isArray(docs.urls) && docs.urls.length && docs.urls.every(u => typeof u === "string" && u.startsWith("https://")) &&
    evidenceOk(idx, docs.evidenceIds, ["official_documentation","domain_control","repository_link"], verifyEvidence);
  domains.officialDocumentation = domain(docOk, "official_https_documentation_and_cross_reference_evidence_missing", 15, 15);
  const activityOk = evidenceOk(idx, act.evidenceIds, ["commit_history","release_history","ci_run"], verifyEvidence) &&
    act.ciConclusion === "success" && hex(act.testedCommitSha,[40,64]) && act.testedCommitSha.toLowerCase() === (src.commitSha ?? "").toLowerCase();
  domains.repositoryActivity = domain(activityOk, "matching_source_activity_and_successful_exact_commit_ci_evidence_missing", 15, 15);
  const rpcRecord = evidenceJson(idx.get(net.rpcEvidenceId));
  const networkOk = Number.isSafeInteger(net.chainId) && net.chainId > 0 && text(net.networkName) && hex(net.transactionHash,[64]) &&
    evidenceOk(idx, [net.rpcEvidenceId], ["rpc_observation","block_explorer_record"], verifyEvidence) &&
    rpcRecord?.chainId === net.chainId && rpcRecord?.transactionHash?.toLowerCase() === net.transactionHash.toLowerCase() &&
    Number.isSafeInteger(rpcRecord?.blockNumber) && rpcRecord.blockNumber > 0;
  domains.networkEvidence = domain(networkOk, "chain_identity_and_independently_retrievable_network_record_missing", 25, 25);

  const claims = Array.isArray(s.settlementClaims) ? s.settlementClaims : [];
  const rejected = [], accepted = [];
  const seenTransactions = new Set(), seenRequests = new Set(), seenReceipts = new Set();
  for (const c of claims) {
    const forbidden = c?.simulated === true || c?.selfTransfer === true || ["api_request","wallet_transfer"].includes(c?.measurementType);
    const receipt = evidenceJson(idx.get(c?.receiptEvidenceId));
    const replayKey = Number.isSafeInteger(c?.chainId) && text(c?.transactionHash) ? c.chainId + ":" + c.transactionHash.toLowerCase() : null;
    const requestKey = text(c?.paymentRequestId) ? c.paymentRequestId : null;
    const receiptKey = text(c?.receiptEvidenceId) ? c.receiptEvidenceId : null;
    const replayed = (replayKey && seenTransactions.has(replayKey)) || (requestKey && seenRequests.has(requestKey)) || (receiptKey && seenReceipts.has(receiptKey));
    if (replayKey) seenTransactions.add(replayKey);
    if (requestKey) seenRequests.add(requestKey);
    if (receiptKey) seenReceipts.add(receiptKey);
    const ok = !replayed && !forbidden && c?.measurementType === "protocol_settlement" && c?.protocolVerified === true && c?.finalized === true &&
      Number.isSafeInteger(c?.chainId) && c.chainId > 0 && hex(c?.transactionHash,[64]) && text(c?.asset) &&
      typeof c?.amount === "string" && Number(c.amount) > 0 && text(c?.paymentRequestId) &&
      evidenceOk(idx,[c?.receiptEvidenceId],["protocol_settlement_receipt"], verifyEvidence) &&
      receipt?.protocol === "x402" && receipt?.status === "settled" && receipt?.finalized === true &&
      receipt?.chainId === c.chainId && receipt?.transactionHash?.toLowerCase() === c.transactionHash.toLowerCase() &&
      receipt?.asset === c.asset && receipt?.amount === c.amount && receipt?.paymentRequestId === c.paymentRequestId;
    if (ok) accepted.push(c); else rejected.push(c?.id ?? "unnamed_claim");
  }
  const settlementOk = s.settlementClaimed !== true || (claims.length > 0 && rejected.length === 0);
  domains.settlementClaims = domain(settlementOk, "unsupported_or_unreconciled_settlement_claims:" + rejected.join(","), 25, 25);
  const score = Object.values(domains).reduce((n,d) => n + d.points, 0);
  const eligible = Object.values(domains).every(d => d.status === "pass") && score >= 85;
  return {
    schema: SCHEMA, resource: { name:s.name, url:s.url, category:s.category ?? "unspecified" }, reviewedAt:options.reviewedAt ?? new Date().toISOString(),
    score, domains, settlement:{ claimed:s.settlementClaimed === true, verifiedClaimCount:accepted.length, rejectedClaimIds:rejected, measurementDefinition:s.measurementDefinition ?? null },
    status:eligible ? "verified_eligible" : "unverified",
    findings:Object.values(domains).flatMap(d => d.reasons),
    evidence:(evidence ?? []).map(({id,kind,sha256,byteLength,sourceUrl,observedAt}) => ({id,kind,sha256,byteLength,sourceUrl,observedAt})),
    listing:{publishable:false,reason:"independent_appraisal_required"}
  };
}

export function createManifest(a, source = {}) {
  const body = { schema:SCHEMA, manifestVersion:1, resource:a.resource, reviewedAt:a.reviewedAt, score:a.score,
    domains:a.domains, settlement:a.settlement, status:a.status, findings:a.findings, evidence:a.evidence, source };
  return { ...body, digest:digest(Buffer.from(canonicalJson(body),"utf8")) };
}

export function signManifest(manifest, { privateKeyPem, keyId }) {
  if (!text(privateKeyPem) || !text(keyId)) throw new Error("signing_key_and_key_id_required");
  const body = { ...manifest }; delete body.signature;
  const value = cryptoSign(null, Buffer.from(canonicalJson(body),"utf8"), privateKeyPem).toString("base64");
  return { ...body, signature:{algorithm:"Ed25519",keyId,value} };
}

export function verifyManifestSignature(manifest, publicKeyPem) {
  if (!manifest?.signature || manifest.signature.algorithm !== "Ed25519" || !text(publicKeyPem)) return false;
  const body = { ...manifest }, sig = body.signature; delete body.signature;
  const claimedDigest = body.digest; delete body.digest;
  if (!hex(claimedDigest,[64]) || digest(Buffer.from(canonicalJson(body),"utf8")) !== claimedDigest) return false;
  body.digest = claimedDigest;
  try { return cryptoVerify(null,Buffer.from(canonicalJson(body),"utf8"),publicKeyPem,Buffer.from(sig.value,"base64")); } catch { return false; }
}

export function approveListing(manifest, appraisal, publicKeyPem) {
  const signatureOk = verifyManifestSignature(manifest,publicKeyPem);
  const appraisalOk = appraisal?.independentOfOperator === true && appraisal?.decision === "approve" &&
    text(appraisal?.reviewerId) && appraisal?.manifestDigest === manifest?.digest;
  const eligible = manifest?.status === "verified_eligible" && signatureOk && appraisalOk;
  return { publishable:eligible, status:eligible ? "verified" : "unverified",
    reasons:[...(!signatureOk?["valid_manifest_signature_required"]:[]),...(!appraisalOk?["independent_appraisal_bound_to_manifest_required"]:[]),
      ...(manifest?.status !== "verified_eligible"?["all_verification_gates_must_pass"]:[])] };
}

export function detectRecheckTriggers(previous,current) {
  const changed = [];
  const compare = (name,a,b) => { if (canonicalJson(a ?? null) !== canonicalJson(b ?? null)) changed.push(name); };
  compare("source",previous?.source,current?.source);
  compare("documentation",previous?.documentation,current?.documentation);
  compare("repository_activity",previous?.activity,current?.activity);
  compare("network",previous?.network,current?.network);
  compare("settlement",previous?.settlementClaims,current?.settlementClaims);
  compare("settlement_measurement",previous?.measurementDefinition,current?.measurementDefinition);
  return { recheckRequired:changed.length>0, changedDomains:changed };
}

export function renderCustomerReport(m) {
  const lines = ["# AuthiChain x402 Resource Verification Report","",
    "- Resource: " + m.resource.name, "- URL: " + m.resource.url, "- Reviewed: " + m.reviewedAt,
    "- Status: " + m.status, "- Score: " + m.score + "/100", "- Manifest SHA-256: " + m.digest,"",
    "## Domain results","","| Domain | Result | Points | Findings |","|---|---|---:|---|"];
  for (const [name,d] of Object.entries(m.domains)) lines.push("| "+name+" | "+d.status+" | "+d.points+"/"+d.weight+" | "+(d.reasons.join("; ")||"None")+" |");
  lines.push("","## Settlement assessment","",
    "- Claimed: "+m.settlement.claimed,"- Verified protocol settlements: "+m.settlement.verifiedClaimCount,
    "- Rejected claim identifiers: "+(m.settlement.rejectedClaimIds.join(", ")||"None"),
    "- Measurement definition: "+(m.settlement.measurementDefinition??"Not supplied"),"","## Evidence","");
  for (const e of m.evidence) lines.push("- "+e.id+" ("+e.kind+"): SHA-256 "+e.sha256+", "+e.byteLength+" bytes");
  lines.push("","## Limitations","","This report is limited to the evidence and scope recorded in this manifest. A verified result is not a security audit, financial guarantee, protocol endorsement, or guarantee of future operation.",
    "","## Listing decision","","Publication requires a valid manifest signature and independent appraisal bound to this exact manifest digest.","");
  return lines.join("\n");
}
