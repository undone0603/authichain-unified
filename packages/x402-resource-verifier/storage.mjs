/** Thin durable-store adapter. SQL client must use parameterized queries and a server-only credential. */
export function createPostgresEvidenceStore(db) {
  if (typeof db?.query !== "function") throw new Error("parameterized_postgres_client_required");
  return {
    async createSubmission({submissionId,principalId,idempotencyKey,payload,evidence,requestSha256}) {
      await db.query("begin");
      try {
        const prior=await db.query("select submission_id, request_sha256 from public.x402_submissions where owner_id=$1 and idempotency_key=$2 for update",[principalId,idempotencyKey]);
        if (prior.rows.length) {
          if (prior.rows[0].request_sha256 !== requestSha256) { const e=new Error("idempotency_conflict"); e.code="IDEMPOTENCY_CONFLICT"; throw e; }
          await db.query("commit");
          return {submissionId:prior.rows[0].submission_id};
        }
        await db.query("insert into public.x402_submissions(submission_id,owner_id,idempotency_key,request_sha256,payload,status) values($1,$2,$3,$4,$5::jsonb,'received')",[submissionId,principalId,idempotencyKey,requestSha256,JSON.stringify(payload)]);
        for (const item of evidence) {
          await db.query("insert into public.x402_evidence_objects(submission_id,evidence_id,kind,collector_id,collector_operator,attestation_json,source_url,media_type,byte_length,sha256,content_bytes) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11)",[submissionId,item.id,item.kind,item.collectorId,item.collectorOperator,item.collectorAttestation ? JSON.stringify(item.collectorAttestation) : null,item.sourceUrl,item.mediaType,item.byteLength,item.sha256,Buffer.from(item.contentBase64,"base64")]);
        }
        await db.query("commit");
        return {submissionId};
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }
  };
}
