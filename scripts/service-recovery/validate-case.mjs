#!/usr/bin/env node
// Structural and provenance preflight only. This is not merchant verification,
// signature verification, independent acceptance, or a production intake API.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const HASH = /^[a-f0-9]{64}$/i;
const DATE = value => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const URI = value => { try { return new URL(value).protocol === 'https:'; } catch { return false; } };

export function validateCase(c) {
  const errors = [];
  const add = (ok, code) => { if (!ok) errors.push(code); };
  add(!!c && typeof c === 'object' && !Array.isArray(c), 'case_object_required');
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { state:'rejected', errors };
  add(c.schema === 'authichain-service-recovery-case/v1', 'unsupported_schema');
  add(typeof c.caseId === 'string' && c.caseId.length >= 3, 'case_id_required');
  add(c.caseType === 'receiptless_service_recovery', 'wrong_case_type');
  add(DATE(c.createdAt), 'created_at_required');
  add(!!c.subject && typeof c.subject.merchant === 'string' && !!c.subject.merchant.trim(), 'merchant_required');
  add(!!c.subject && typeof c.subject.product === 'string' && !!c.subject.product.trim(), 'product_required');
  add(Array.isArray(c.events) && c.events.length > 0, 'events_required');
  add(Array.isArray(c.evidence), 'evidence_array_required');
  add(['open','resolved_customer_reported','merchant_confirmed','inconclusive'].includes(c.resolutionStatus), 'invalid_resolution_status');
  if (!Array.isArray(c.evidence)) return { state:'rejected', errors };

  const ids = new Set();
  const evidenceIds = new Set();
  let merchantEvidence = false;
  for (const e of c.evidence) {
    if (!e || typeof e !== 'object') { errors.push('evidence_object_required'); continue; }
    add(typeof e.id === 'string' && !!e.id.trim() && !evidenceIds.has(e.id), 'evidence_id_missing_or_duplicate');
    if (typeof e.id === 'string') evidenceIds.add(e.id);
    add(['customer_submitted','agentz_generated','merchant_platform_confirmed','independent_third_party'].includes(e.class), 'invalid_evidence_class');
    add(typeof e.mediaType === 'string' && !!e.mediaType.trim(), 'media_type_required');
    add(typeof e.sha256 === 'string' && HASH.test(e.sha256), 'evidence_sha256_required');
    add(DATE(e.observedAt), 'evidence_observed_at_required');
    add(['customer','agentz','authichain','independent_third_party'].includes(e.collectedBy), 'invalid_collector');
    add(typeof e.sourceDescription === 'string' && !!e.sourceDescription.trim(), 'source_description_required');
    if (e.class === 'agentz_generated') {
      add(e.collectedBy === 'agentz', 'agentz_evidence_collector_mismatch');
      add(!!e.agentzRecord && URI(e.agentzRecord.recordUri), 'agentz_record_reference_required');
      add(!!e.agentzRecord && typeof e.agentzRecord.issuerDid === 'string' && !!e.agentzRecord.issuerDid, 'agentz_issuer_required');
      add(!!e.agentzRecord && ['absent','valid_unanchored','invalid','not_checked'].includes(e.agentzRecord.signatureStatus), 'agentz_signature_state_required');
    } else {
      add(e.collectedBy !== 'agentz', 'agentz_output_must_not_be_mislabeled');
    }
    if (e.class === 'merchant_platform_confirmed') {
      merchantEvidence = true;
      add(!!e.merchantVerification && URI(e.merchantVerification.sourceUri), 'merchant_confirmation_source_required');
      add(!!e.merchantVerification && DATE(e.merchantVerification.verifiedAt), 'merchant_confirmation_time_required');
      add(!!e.merchantVerification && typeof e.merchantVerification.verifier === 'string' && !!e.merchantVerification.verifier.trim(), 'merchant_verifier_attribution_required');
    } else {
      add(!e.merchantVerification, 'merchant_verification_cannot_be_attached_to_other_evidence_class');
    }
  }

  if (Array.isArray(c.events)) {
    for (const event of c.events) {
      add(!!event && typeof event.eventId === 'string' && !!event.eventId.trim() && !ids.has(event.eventId), 'event_id_missing_or_duplicate');
      if (event && typeof event.eventId === 'string') ids.add(event.eventId);
      add(!!event && DATE(event.occurredAt), 'event_timestamp_required');
      add(!!event && ['order_placed','product_received','quality_issue_reported','receipt_unavailable_reported','replacement_provided','loyalty_reconciliation_pending','other'].includes(event.eventType), 'invalid_event_type');
      add(!!event && ['customer','merchant','platform','agentz','authichain','unknown'].includes(event.actor), 'invalid_event_actor');
      add(!!event && typeof event.description === 'string' && !!event.description.trim(), 'event_description_required');
      add(!!event && Array.isArray(event.evidenceRefs), 'event_evidence_refs_required');
      if (event && Array.isArray(event.evidenceRefs)) for (const ref of event.evidenceRefs) add(evidenceIds.has(ref) || (Array.isArray(c.evidence) && c.evidence.some(x=>x?.id===ref)), 'event_references_unknown_evidence');
    }
  }
  if (c.resolutionStatus === 'merchant_confirmed') add(merchantEvidence, 'merchant_confirmed_resolution_requires_merchant_evidence');

  const a = c.appraisal;
  add(!!a && typeof a === 'object', 'appraisal_required');
  if (a && typeof a === 'object') {
    add(['pending','accepted','rejected','inconclusive'].includes(a.status), 'invalid_appraisal_status');
    if (a.status === 'accepted') {
      add(['authichain_appraiser','independent_reviewer'].includes(a.reviewerType), 'acceptance_requires_non_agentz_reviewer');
      add(typeof a.reviewerId === 'string' && !!a.reviewerId.trim(), 'acceptance_reviewer_identity_required');
      add(DATE(a.decisionAt), 'acceptance_timestamp_required');
      add(Array.isArray(a.reviewedEvidenceRefs) && a.reviewedEvidenceRefs.length > 0, 'acceptance_evidence_refs_required');
      if (Array.isArray(a.reviewedEvidenceRefs)) for (const ref of a.reviewedEvidenceRefs) add(evidenceIds.has(ref), 'appraisal_references_unknown_evidence');
      add(!c.evidence.some(e => e?.class === 'agentz_generated' && e?.agentzRecord?.signatureStatus === 'invalid'), 'invalid_agentz_signature_blocks_acceptance');
    }
  }
  return { state: errors.length ? 'incomplete' : 'review_required', errors,
    acceptanceGranted: false,
    note: 'Preflight checks structure and declared provenance only. AuthiChain appraisal and any merchant/platform confirmation remain separate human-verifiable steps.' };
}

function selfTest() {
  const c = {schema:'authichain-service-recovery-case/v1',caseId:'demo-001',caseType:'receiptless_service_recovery',createdAt:'2026-12-15T17:16:00-05:00',
    subject:{merchant:'Example Merchant',product:'Apple pie'},
    events:[{eventId:'e1',eventType:'order_placed',occurredAt:'2026-12-15T17:16:00-05:00',actor:'customer',description:'Customer reports placing an order.',evidenceRefs:['p1']}],
    evidence:[{id:'p1',class:'customer_submitted',mediaType:'image/webp',sha256:createHash('sha256').update('fixture').digest('hex'),observedAt:'2026-12-15T17:16:00-05:00',collectedBy:'customer',sourceDescription:'Illustrative customer-provided artifact.'}],
    resolutionStatus:'resolved_customer_reported',appraisal:{status:'pending'}};
  if (validateCase(c).state !== 'review_required') throw Error('valid customer-evidence case should reach review_required');
  const agentz = structuredClone(c);
  agentz.evidence.push({id:'a1',class:'agentz_generated',mediaType:'application/json',sha256:'a'.repeat(64),observedAt:'2026-12-15T18:00:00Z',collectedBy:'agentz',sourceDescription:'AgentZ extraction output.',agentzRecord:{recordUri:'https://example.org/agentz-record',issuerDid:'did:key:zExample',signatureStatus:'valid_unanchored'}});
  if (validateCase(agentz).state !== 'review_required') throw Error('properly attributed AgentZ evidence should pass structural preflight');
  const spoof = structuredClone(agentz); spoof.appraisal={status:'accepted',reviewerType:'agentz',reviewerId:'agentz',decisionAt:'2026-12-15T18:00:00Z',reviewedEvidenceRefs:['p1','a1']};
  if (!validateCase(spoof).errors.includes('acceptance_requires_non_agentz_reviewer')) throw Error('AgentZ must not accept its own evidence');
  const falseMerchant = structuredClone(c); falseMerchant.resolutionStatus='merchant_confirmed';
  if (!validateCase(falseMerchant).errors.includes('merchant_confirmed_resolution_requires_merchant_evidence')) throw Error('merchant-confirmed outcome requires merchant evidence');
  const crossClass = structuredClone(c); crossClass.evidence[0].collectedBy='agentz';
  if (!validateCase(crossClass).errors.includes('agentz_output_must_not_be_mislabeled')) throw Error('AgentZ output cannot be mislabeled as customer evidence');
  const badHash = structuredClone(c); badHash.evidence[0].sha256='bad';
  if (!validateCase(badHash).errors.includes('evidence_sha256_required')) throw Error('invalid digest must fail');
  console.log('6 service-recovery preflight tests passed; acceptance remains ungranted');
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) { console.error('usage: node scripts/service-recovery/validate-case.mjs case.json'); process.exit(2); }
  try { const result = validateCase(JSON.parse(readFileSync(process.argv[2], 'utf8'))); console.log(JSON.stringify(result,null,2)); process.exit(result.state === 'rejected' || result.state === 'incomplete' ? 1 : 0); }
  catch (error) { console.error('invalid_input:',error.message); process.exit(2); }
}
