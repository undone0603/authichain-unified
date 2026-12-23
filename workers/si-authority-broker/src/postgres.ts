import { Client } from "pg";
import type { AuthorityStore, ReceiptInput } from "./service.ts";
import type { BrokerDecision } from "./protocol.ts";
export interface HyperdriveBinding { connectionString:string }
export class PostgresAuthorityStore implements AuthorityStore {
  private readonly hyperdrive:HyperdriveBinding;
  constructor(hyperdrive:HyperdriveBinding) { this.hyperdrive=hyperdrive; }
  async consumeAndRecord(input:ReceiptInput,revocationJtis:string[]) {
    const client=new Client({connectionString:this.hyperdrive.connectionString,connectionTimeoutMillis:5000,query_timeout:5000,statement_timeout:5000});
    await client.connect();
    try {
      await client.query("BEGIN");
      if(revocationJtis.length) {
        await client.query("LOCK TABLE public.si_delegation_revocations IN SHARE MODE");
        const revoked=await client.query(
          "SELECT delegation_jti FROM public.si_delegation_revocations WHERE delegation_jti = ANY($1::text[]) LIMIT 1",
          [revocationJtis]);
        if(revoked.rowCount) {
          const receipt=await this.insertReceipt(client,input,"DENY","delegation revoked");
          await client.query("COMMIT");
          return {status:"revoked" as const,...receipt};
        }
      }
      try {
        await client.query(
          "INSERT INTO public.si_task_nonces (replay_key,task_id,delegation_jti,replay_digest) VALUES ($1,$2,$3,$4)",
          [input.nonceDigest,input.taskId,input.delegationJti,input.nonceDigest]);
      } catch(error) {
        if((error as {code?:string}).code==="23505") {
          await client.query("ROLLBACK");
          return {status:"replay" as const,receiptId:"",receiptDigest:""};
        }
        throw error;
      }
      const receipt=await this.insertReceipt(client,input,input.decision,input.reason);
      await client.query("COMMIT");
      return {status:"recorded" as const,...receipt};
    } catch(error) {
      try { await client.query("ROLLBACK"); } catch { /* retain original failure */ }
      throw error;
    } finally { await client.end(); }
  }


  async appendRevocation(event:{delegationJti:string;ownerSubject:string;ownerKeyId:string;ownerSignature:string;revokedAt:string;reason:string;revocationDigest:string}):Promise<"recorded"|"exists"> {
    const client=new Client({connectionString:this.hyperdrive.connectionString,connectionTimeoutMillis:5000,query_timeout:5000,statement_timeout:5000});
    await client.connect();
    try {
      await client.query(
        "INSERT INTO public.si_delegation_revocations (delegation_jti,owner_subject,owner_key_id,owner_signature,revoked_at,reason,revocation_digest) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [event.delegationJti,event.ownerSubject,event.ownerKeyId,event.ownerSignature,event.revokedAt,event.reason,event.revocationDigest]);
      return "recorded";
    } catch(error) {
      if((error as {code?:string}).code==="23505") return "exists";
      throw error;
    } finally { await client.end(); }
  }

  async consumeDispatch(decision:BrokerDecision,agentSubject:string,nowIso:string):Promise<"consumed"|"replay"|"mismatch"> {
    const client=new Client({connectionString:this.hyperdrive.connectionString,connectionTimeoutMillis:5000,query_timeout:5000,statement_timeout:5000});
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE public.si_delegation_revocations IN SHARE MODE");
      const receipt=await client.query(
        "SELECT id FROM public.si_broker_receipts WHERE id=$1 AND request_id=$2 AND task_id=$3 AND dispatch_id=$4 AND nonce_digest=$5 AND action_digest=$6 AND operation=$7 AND target=$8 AND mode=$9 AND decision='ALLOW' AND agent_subject=$10 AND expires_at=$11::timestamptz AND expires_at > $12::timestamptz AND receipt_digest=$13 AND delegation_jti=$14 AND policy_version=$15 AND NOT EXISTS (SELECT 1 FROM public.si_delegation_revocations r WHERE r.delegation_jti=$16) LIMIT 1",
        [decision.receipt_id,decision.request_id,decision.task_id,decision.dispatch_id,decision.nonce_digest,
         decision.action_digest,decision.operation,decision.target,decision.mode,agentSubject,decision.expires_at,nowIso,
         decision.receipt_digest.replace(/^sha256:/,""),decision.delegation_jti,decision.policy_version,decision.delegation_jti]);
      if(!receipt.rowCount) { await client.query("ROLLBACK"); return "mismatch"; }
      try {
        await client.query(
          "INSERT INTO public.si_broker_dispatch_consumptions (dispatch_id,request_id,receipt_id,task_id,action_digest,agent_subject,consumed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [decision.dispatch_id,decision.request_id,decision.receipt_id,decision.task_id,decision.action_digest,agentSubject,nowIso]);
      } catch(error) {
        if((error as {code?:string}).code==="23505") { await client.query("ROLLBACK"); return "replay"; }
        throw error;
      }
      await client.query("COMMIT");
      return "consumed";
    } catch(error) {
      try { await client.query("ROLLBACK"); } catch { /* retain original failure */ }
      throw error;
    } finally { await client.end(); }
  }

  private async insertReceipt(client:Client,input:ReceiptInput,decision:string,reason:string) {
    const sql="INSERT INTO public.si_broker_receipts "+
      "(request_id,task_id,delegation_jti,nonce_digest,operation,target,mode,action_digest,decision,reason,policy_version,evaluated_at,expires_at,dispatch_id,agent_subject) "+
      "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id,receipt_digest";
    const result=await client.query(sql,[input.requestId,input.taskId,input.delegationJti,input.nonceDigest,
      input.operation,input.target,input.mode,input.actionDigest,decision,reason,input.policyVersion,
      input.evaluatedAt,input.expiresAt,input.dispatchId,input.agentSubject]);
    const row=result.rows[0];
    if(!row||typeof row.receipt_digest!=="string") throw new Error("broker receipt not sealed");
    return {receiptId:String(row.id),receiptDigest:"sha256:"+row.receipt_digest};
  }
}
