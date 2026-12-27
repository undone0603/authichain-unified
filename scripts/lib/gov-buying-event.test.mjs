import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyBuyingContact, evaluateBuyingEvent, isVerifiedPrivateBuyerContact } from './gov-buying-event.mjs';
const now = new Date('2026-12-10T12:00:00Z');
const event = (overrides = {}) => ({
  notice_id: 'SYNTH-ITAD-001',
  title: 'IT asset disposition services and electronics recycling',
  description: 'The buyer requires serialized inventory manifests, chain of custody, certificates of destruction, disposition reporting and subcontractor support for a remote records-review work package.',
  deadline: '2026-12-20T17:00:00Z',
  status: 'new',
  source: 'sam.gov',
  sam_url: 'https://sam.gov/opp/SYNTH-ITAD-001/view',
  agency: 'Synthetic Agency',
  contact_email: 'contracting@example.gov',
  raw: { pointOfContact: [{ email: 'contracting@example.gov' }] },
  ...overrides,
});
test('current ITAD notice with documentation and subcontract signals is monitor until a private buyer is verified', () => {
  const result = evaluateBuyingEvent(event(), { now });
  assert.equal(result.fit_score, 90);
  assert.equal(result.recommended_action, 'monitor');
  assert.equal(result.contact.type, 'agency_procurement_contact');
  assert.ok(result.matched_terms.evidence.includes('chain of custody'));
  assert.ok(result.matched_terms.subcontract.includes('subcontractor'));
});
test('generic CMMC/FedRAMP terms cannot manufacture ITAD fit', () => {
  const result = evaluateBuyingEvent(event({
    title: 'CMMC and FedRAMP cybersecurity services',
    description: 'NIST 800-171, zero trust, supply chain risk and FedRAMP readiness support.',
  }), { now });
  assert.equal(result.fit_score, 0);
  assert.equal(result.recommended_action, 'skip');
  assert.ok(result.hard_stops.includes('no_direct_itad_or_device_disposition_need'));
});
test('expired ITAD events hard-stop even with strong keyword match', () => {
  const result = evaluateBuyingEvent(event({ deadline: '2026-12-01T17:00:00Z' }), { now });
  assert.equal(result.fit_score, 0);
  assert.equal(result.recommended_action, 'skip');
  assert.ok(result.hard_stops.includes('response_deadline_passed'));
});
test('canceled or withdrawn events cannot be pursue', () => {
  const result = evaluateBuyingEvent(event({ status: 'cancelled' }), { now });
  assert.equal(result.fit_score, 0);
  assert.ok(result.hard_stops.includes('cancelled_or_withdrawn_event'));
});
test('an agency POC is never classified as a private contractor buyer', () => {
  const contact = classifyBuyingContact(event());
  assert.equal(contact.type, 'agency_procurement_contact');
  assert.equal(isVerifiedPrivateBuyerContact(contact), false);
});
test('a published company contact with a procurement role can qualify as a private buyer', () => {
  const opp = event({
    source: 'prime_source',
    contact_email: 'procurement@prime.example',
    contact_provenance: 'official_company_source',
    contact_role: 'prime_procurement',
    contact_company: 'Example Prime LLC',
    contact_source_url: 'https://prime.example/contact',
    raw: {},
  });
  const contact = classifyBuyingContact(opp);
  assert.equal(contact.type, 'verified_private_company_contact');
  assert.equal(contact.company, 'Example Prime LLC');
  assert.equal(isVerifiedPrivateBuyerContact(contact), true);
  const result = evaluateBuyingEvent(opp, { now });
  assert.equal(result.recommended_action, 'pursue');
});
test('SAM.gov opportunity without a company contact cannot become a private-buyer lead', () => {
  const result = evaluateBuyingEvent(event({ contact_email: null, raw: {} }), { now });
  assert.equal(result.recommended_action, 'monitor');
  assert.equal(result.contact.type, 'no_verified_private_buyer');
  assert.equal(isVerifiedPrivateBuyerContact(result.contact), false);
});
test('unparseable deadlines fail closed', () => {
  const result = evaluateBuyingEvent(event({ deadline: 'not-a-date' }), { now });
  assert.equal(result.fit_score, 0);
  assert.ok(result.hard_stops.includes('unparseable_deadline_requires_review'));
});
