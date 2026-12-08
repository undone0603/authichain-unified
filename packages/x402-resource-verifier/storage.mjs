/** Thin durable-store adapter. SQL client must use parameterized queries and a server-only credential. */
export function createPostgresEvidenceStore(db,{verifyManifest}={}) {
  if (typeof db?.query !== "function") throw new Error("parameterized_postgres_client_required");
  return {
    async createSubmission({submissionId,principalId,operatorId,idempotencyKey,payload,evidence,requestSha256}) {
      await db.query("begin");
      try {
        const prior=await db.query("select submission_id, request_sha256 from public.x402_submissions where owner_id=$1 and idempotency_key=$2 for update",[principalId,idempotencyKey]);
        if (prior.rows.length) {
          if (prior.rows[0].request_sha256 !== requestSha256) { const e=new Error("idempotency_conflict"); e.code="IDEMPOTENCY_CONFLICT"; throw e; }
          await db.query("commit");
          return {submissionId:prior.rows[0].submission_id};
        }
        await db.query("insert into public.x402_submissions(submission_id,owner_id,operator_id,idempotency_key,request_sha256,payload,status) values($1,$2,$3,$4,$5,$6::jsonb,'received')",[submissionId,principalId,operatorId,idempotencyKey,requestSha256,JSON.stringify(payload)]);
        for (const item of evidence) {
          await db.query("insert into public.x402_evidence_objects(submission_id,evidence_id,kind,collector_id,collector_operator,attestation_json,source_url,media_type,byte_length,sha256,content_bytes) values($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11)",[submissionId,item.id,item.kind,item.collectorId,item.collectorOperator,item.collectorAttestation ? JSON.stringify(item.collectorAttestation) : null,item.sourceUrl,item.mediaType,item.byteLength,item.sha256,Buffer.from(item.contentBase64,"base64")]);
        }
        await db.query("commit");
        return {submissionId};
      } catch (error) {
        await db.query("rollback");
        if (error?.code==="23505") error.code="IDEMPOTENCY_CONFLICT";
        throw error;
      }
    },
    async getEvidence({submissionId}) {
      const result=await db.query(
        "select evidence_id as id,kind,collector_id as \"collectorId\",collector_operator as \"collectorOperator\",attestation_json as \"collectorAttestation\",source_url as \"sourceUrl\",media_type as \"mediaType\",byte_length as \"byteLength\",sha256,content_bytes as bytes from public.x402_evidence_objects where submission_id=$1 order by evidence_id",
        [submissionId]
      );
      return result.rows.map(({bytes,...row})=>({...row,contentBase64:Buffer.from(bytes).toString("base64")}));
    },
    async getManifest({submissionId,manifestDigest}) {
      const result=await db.query(
        "select manifest_json,signature_json from public.x402_manifests where submission_id=$1 and manifest_digest=$2",
        [submissionId,manifestDigest]
      );
      if (!result.rows.length) return null;
      return {...result.rows[0].manifest_json,signature:result.rows[0].signature_json};
    },
    async saveManifest({submissionId,manifest}) {
      if (!manifest?.digest || !manifest?.signature?.value || manifest.signature.algorithm!=="Ed25519" || typeof verifyManifest!=="function" || await verifyManifest(manifest)!==true)
        throw new Error("verified_signed_manifest_required");
      const manifestJson={...manifest}; delete manifestJson.signature;
      const result=await db.query(
        "insert into public.x402_manifests(submission_id,manifest_version,manifest_digest,manifest_json,signature_json,signing_key_id) values($1,$2,$3,$4::jsonb,$5::jsonb,$6) returning manifest_id",
        [submissionId,manifest.manifestVersion,manifest.digest,JSON.stringify(manifestJson),JSON.stringify(manifest.signature),manifest.signature.keyId]
      );
      return result.rows[0];
    },
    async recordSettlementObservations({submissionId,observations}) {
      await db.query("begin");
      try {
        for (const o of observations) {
          const tx=o.transactionHash.startsWith("0x")?o.transactionHash:"0x"+o.transactionHash;
          await db.query(
            "insert into public.x402_settlement_observations(chain_id,transaction_hash,payment_request_id,submission_id,receipt_sha256) values($1,$2,$3,$4,$5)",
            [o.chainId,tx,o.paymentRequestId,submissionId,o.receiptSha256]
          );
        }
        await db.query("commit");
      } catch (error) { await db.query("rollback"); throw error; }
    },
    async createAppraisal({submissionId,manifestDigest,reviewerId,decision,rationale,independenceAttested}) {
      if (independenceAttested!==true || !["approve","reject","request_changes"].includes(decision) || !rationale)
        throw new Error("complete_independent_appraisal_required");
      const result=await db.query(
        `insert into public.x402_appraisals(submission_id,manifest_digest,reviewer_id,decision,independence_attested,rationale)
         select $1,$2,$3,$4,true,$5
         where exists(select 1 from public.x402_reviewers r where r.user_id=$3 and r.active)
           and exists(select 1 from public.x402_submissions s where s.submission_id=$1 and s.owner_id<>$3 and s.operator_id<>$3)
           and exists(select 1 from public.x402_manifests m where m.submission_id=$1 and m.manifest_digest=$2)
         returning appraisal_id`,
        [submissionId,manifestDigest,reviewerId,decision,rationale]
      );
      if (!result.rows.length) throw new Error("independent_reviewer_or_manifest_check_failed");
      return result.rows[0];
    },
    async publishListing({submissionId,manifestDigest,reviewerId,manifest}) {
      if (typeof verifyManifest!=="function" || manifest?.digest!==manifestDigest || await verifyManifest(manifest)!==true) throw new Error("verified_exact_manifest_required");
      const approval=await db.query("select 1 from public.x402_appraisals a join public.x402_reviewers r on r.user_id=a.reviewer_id and r.active join public.x402_submissions s on s.submission_id=a.submission_id where a.submission_id=$1 and a.manifest_digest=$2 and a.reviewer_id=$3 and a.reviewer_id<>s.owner_id and a.decision='approve' and a.independence_attested=true",[submissionId,manifestDigest,reviewerId]);
      if (!approval.rows.length) throw new Error("independent_approval_for_exact_manifest_required");
      const result=await db.query(
        `insert into public.x402_listings(submission_id,manifest_digest,status,published_by,published_at)
         values($1,$2,'published',$3,now())
         on conflict(submission_id) do update set manifest_digest=excluded.manifest_digest,status='published',
           published_by=excluded.published_by,published_at=now()
         returning submission_id,manifest_digest,status,published_at`,
        [submissionId,manifestDigest,reviewerId]
      );
      return result.rows[0];
    }
  };
}
