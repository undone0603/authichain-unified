import { createHash, randomUUID } from "node:crypto";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const json = (value,status=200) => new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
/** Web-standard authenticated intake. Authenticator and durable store are mandatory injected dependencies. */
export function createSubmissionIntake({ authenticate, store, operatorId, maxBodyBytes = 2_000_000 }) {
  if (typeof authenticate !== "function" || typeof store?.createSubmission !== "function" || typeof operatorId !== "string" || !operatorId.trim()) throw new Error("authenticated_durable_store_and_operator_required");
  return async function handle(request) {
    if (request.method !== "POST") return json({error:"method_not_allowed"},405);
    const principal = await authenticate(request);
    if (!principal?.id) return json({error:"unauthorized"},401);
    if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") || "")) return json({error:"application_json_required"},415);
    const idempotencyKey = request.headers.get("idempotency-key");
    if (!idempotencyKey || idempotencyKey.length > 128) return json({error:"idempotency_key_required"},400);
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > maxBodyBytes) return json({error:"payload_too_large"},413);
    const reader=request.body?.getReader();
    if (!reader) return json({error:"request_body_required"},400);
    const chunks=[]; let total=0;
    while (true) {
      const part=await reader.read();
      if (part.done) break;
      total+=part.value.byteLength;
      if (total>maxBodyBytes) { await reader.cancel(); return json({error:"payload_too_large"},413); }
      chunks.push(Buffer.from(part.value));
    }
    const raw=Buffer.concat(chunks,total);
    let payload;
    try { payload=JSON.parse(raw.toString("utf8")); } catch { return json({error:"invalid_json"},400); }
    if (!payload || typeof payload !== "object" || Array.isArray(payload) || !payload.submission || typeof payload.submission !== "object" || Array.isArray(payload.submission) || !Array.isArray(payload.evidence)) return json({error:"submission_and_evidence_required"},400);
    const evidence = [];
    const evidenceIds = new Set();
    for (const [i,item] of payload.evidence.entries()) {
      if (!item || typeof item.id !== "string" || !item.id.trim() || typeof item.kind !== "string" || !item.kind.trim() || typeof item.contentBase64 !== "string" || evidenceIds.has(item.id)) return json({error:"invalid_or_duplicate_evidence_"+i},400);
      evidenceIds.add(item.id);
      const bytes=Buffer.from(item.contentBase64,"base64");
      if (bytes.toString("base64") !== item.contentBase64 || bytes.length > 1_000_000) return json({error:"invalid_evidence_encoding_or_size_"+i},400);
      const actual=sha256(bytes);
      if (item.sha256 && item.sha256.toLowerCase() !== actual) return json({error:"evidence_hash_mismatch_"+i},422);
      evidence.push({id:item.id,kind:item.kind,collectorId:item.collectorId || null,collectorOperator:item.collectorOperator || null,collectorAttestation:item.collectorAttestation || null,mediaType:item.mediaType || "application/octet-stream",sourceUrl:item.sourceUrl || null,byteLength:bytes.length,sha256:actual,contentBase64:item.contentBase64});
    }
    const submissionId=randomUUID();
    try {
      const result=await store.createSubmission({submissionId,principalId:principal.id,operatorId,idempotencyKey,payload:payload.submission,evidence,requestSha256:sha256(raw)});
      return json({submissionId:result.submissionId || submissionId,status:"received",evidenceCount:evidence.length},202);
    } catch (error) {
      if (error?.code === "IDEMPOTENCY_CONFLICT") return json({error:"idempotency_key_conflict"},409);
      throw error;
    }
  };
}
