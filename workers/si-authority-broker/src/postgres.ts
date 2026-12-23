import { Client } from "pg";
import type { AuthorityStore, ReceiptInput } from "./service.ts";
export interface HyperdriveBinding { connectionString:string }
export class PostgresAuthorityStore implements AuthorityStore {
  constructor(private readonly hyperdrive:HyperdriveBinding) {}
  async consumeAndRecord(input:ReceiptInput,revocationJtis:string[]) {
    const client=new Client({connectionString:this.hyperdrive.connectionString});
    await client.connect();
    try {
      await client.query("BEGIN");
      if(revocationJtis.length) {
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
