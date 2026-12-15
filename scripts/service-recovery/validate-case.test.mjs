import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCase } from './validate-case.mjs';
import { createHash } from 'node:crypto';

const digest = createHash('sha256').update('fixture').digest('hex');
const base = () => ({
  schema:'authichain-service-recovery-case/v1', caseId:'test-case-001', caseType:'receiptless_service_recovery',
  createdAt:'2026-12-15T17:16:00-05:00', subject:{merchant:'Example Merchant',product:'Apple pie'},
  events:[{eventId:'evt-1',eventType:'order_placed',occurredAt:'2026-12-15T17:16:00-05:00',actor:'customer',description:'Customer reports an order.',evidenceRefs:['cust-1']}],
  evidence:[{id:'cust-1',class:'customer_submitted',mediaType:'image/webp',sha256:digest,observedAt:'2026-12-15T17:16:00-05:00',collectedBy:'customer',sourceDescription:'Customer-supplied photo.'}],
  resolutionStatus:'resolved_customer_reported', appraisal:{status:'pending'}
});

test('customer evidence remains reviewable without merchant confirmation',()=>assert.equal(validateCase(base()).state,'review_required'));
test('AgentZ-generated evidence requires AgentZ attribution and record reference',()=>{
 const c=base(); c.evidence.push({id:'agent-1',class:'agentz_generated',mediaType:'application/json',sha256:'a'.repeat(64),observedAt:'2026-12-15T18:00:00Z',collectedBy:'agentz',sourceDescription:'AgentZ extraction.',agentzRecord:{recordUri:'https://example.org/record',issuerDid:'did:key:zExample',signatureStatus:'valid_unanchored'}});
 assert.equal(validateCase(c).state,'review_required');
});
test('AgentZ cannot issue AuthiChain acceptance',()=>{
 const c=base(); c.appraisal={status:'accepted',reviewerType:'agentz',reviewerId:'agentz',decisionAt:'2026-12-15T18:00:00Z',reviewedEvidenceRefs:['cust-1']};
 assert.ok(validateCase(c).errors.includes('acceptance_requires_non_agentz_reviewer'));
});
test('merchant-confirmed resolution requires separate merchant evidence',()=>{
 const c=base(); c.resolutionStatus='merchant_confirmed';
 assert.ok(validateCase(c).errors.includes('merchant_confirmed_resolution_requires_merchant_evidence'));
});
test('AgentZ output cannot be mislabeled as customer-submitted',()=>{
 const c=base(); c.evidence[0].collectedBy='agentz';
 assert.ok(validateCase(c).errors.includes('agentz_output_must_not_be_mislabeled'));
});
test('invalid evidence digest is rejected',()=>{
 const c=base(); c.evidence[0].sha256='not-a-digest';
 assert.ok(validateCase(c).errors.includes('evidence_sha256_required'));
});
test('acceptance requires a named non-AgentZ reviewer and reviewed evidence',()=>{
 const c=base(); c.appraisal={status:'accepted',reviewerType:'authichain_appraiser',reviewerId:'reviewer-1',decisionAt:'2026-12-15T18:00:00Z',reviewedEvidenceRefs:['cust-1']};
 assert.equal(validateCase(c).state,'review_required');
 assert.equal(validateCase(c).acceptanceGranted,false);
});
