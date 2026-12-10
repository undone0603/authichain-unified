const ITAD_TERMS = [
  "it asset disposition", "itad", "asset disposition", "electronics recycling",
  "electronic waste", "e-waste", "computer recycling", "computer equipment disposal",
  "it equipment recycling", "surplus it equipment", "device return", "asset recovery",
  "data center decommissioning",
];
const EVIDENCE_TERMS = [
  "chain of custody", "chain-of-custody", "custody record", "serialized inventory",
  "serial number", "asset tag", "manifest", "receiving report",
  "certificate of destruction", "destruction certificate", "sanitization certificate",
  "wipe certificate", "downstream vendor", "disposition report", "inventory report",
  "reconciliation", "audit package",
];
const SUBCONTRACT_TERMS = [
  "subcontract", "sub-contractor", "subcontractor", "teaming partner",
  "subcontracting plan", "subcontract opportunity",
];
const RECORDS_WORK_TERMS = [
  "documentation", "records review", "record review", "reconciliation", "reporting",
  "audit package", "evidence package", "document review", "inventory records",
  "closeout records",
];
const PRIVATE_BUYER_ROLES = new Set([
  "prime_procurement", "prime_operations", "subcontract_manager",
  "supplier_manager", "private_buyer",
]);
function normalized(value) {
  return typeof value === "string" ? value.toLowerCase() : "";
}
function containsAny(text, terms) {
  return terms.filter((term) => text.includes(term));
}
function sourceUrl(opp) {
  return opp?.sam_url || opp?.source_url || opp?.raw?.uiLink || opp?.raw?.samUrl || null;
}
function parseDeadline(opp) {
  const rawDeadline = opp?.deadline ?? opp?.due_date ?? opp?.raw?.responseDeadLine ?? null;
  if (!rawDeadline) return { value: null, valid: true };
  const date = new Date(rawDeadline);
  return Number.isNaN(date.getTime()) ? { value: null, valid: false } : { value: date, valid: true };
}
/**
 * A SAM.gov point-of-contact is an agency procurement contact, not a private
 * prime contractor buyer. Promote only a separately verified company contact.
 */
export function classifyBuyingContact(opp) {
  const verified = opp?.raw?.authichain_contact || opp?.authichain_contact || null;
  const email = normalized(verified?.email || opp?.contact_email);
  const provenance = normalized(verified?.provenance || opp?.contact_provenance);
  const role = normalized(verified?.role || opp?.contact_role);
  const company = verified?.company || opp?.contact_company || null;
  if (
    email && company && provenance === "official_company_source" &&
    PRIVATE_BUYER_ROLES.has(role) && !email.endsWith(".gov") && !email.includes("@agency.gov")
  ) {
    return {
      type: "verified_private_company_contact", role, company, email,
      sourceUrl: verified?.source_url || opp?.contact_source_url || null,
    };
  }
  const rawPoc = opp?.raw?.pointOfContact;
  if (
    opp?.source === "sam.gov" || (Array.isArray(rawPoc) && rawPoc.length > 0) ||
    email.endsWith(".gov") || email.includes("@agency.gov")
  ) {
    return {
      type: email || (Array.isArray(rawPoc) && rawPoc.length > 0)
        ? "agency_procurement_contact" : "no_verified_private_buyer",
      role: email || (Array.isArray(rawPoc) && rawPoc.length > 0) ? "government_poc" : "unknown",
      company: opp?.agency || null, email: email || null, sourceUrl: sourceUrl(opp),
    };
  }
  return {
    type: email ? "unverified_contact" : "none",
    role: "unknown", company: null, email: email || null, sourceUrl: null,
  };
}
/**
 * Deterministic event-level screen for the fixed documentation-only ITAD QA offer.
 * This is a sourcing/triage score, not a compliance or bid-eligibility decision.
 */
export function evaluateBuyingEvent(opp, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
  const text = `${normalized(opp?.title)} ${normalized(opp?.description)}`;
  const itadMatches = containsAny(text, ITAD_TERMS);
  const evidenceMatches = containsAny(text, EVIDENCE_TERMS);
  const subcontractMatches = containsAny(text, SUBCONTRACT_TERMS);
  const recordsMatches = containsAny(text, RECORDS_WORK_TERMS);
  const deadline = parseDeadline(opp);
  const source = sourceUrl(opp);
  const contact = classifyBuyingContact(opp);
  const statusText = `${normalized(opp?.status)} ${normalized(opp?.notice_status)} ${normalized(opp?.raw?.activeStatus)}`;
  const cancelled = /\\b(cancelled|canceled|withdrawn|archived)\\b/.test(statusText) ||
    /\\b(solicitation|notice|request for proposal) (has been )?(cancelled|canceled|withdrawn)\\b/.test(text);
  const closed = /\\b(closed|expired|award made)\\b/.test(statusText);
  const expired = Boolean(deadline.value && deadline.value.getTime() < now.getTime());
  const hardStops = [];
  if (!source) hardStops.push("missing_primary_source_url");
  if (cancelled) hardStops.push("cancelled_or_withdrawn_event");
  if (closed) hardStops.push("event_not_open");
  if (expired) hardStops.push("response_deadline_passed");
  if (!deadline.valid) hardStops.push("unparseable_deadline_requires_review");
  if (itadMatches.length === 0) hardStops.push("no_direct_itad_or_device_disposition_need");
  const points = {
    direct_itad_need: itadMatches.length > 0 ? 25 : 0,
    documentation_evidence_need: evidenceMatches.length >= 2 ? 25 : evidenceMatches.length === 1 ? 12 : 0,
    explicit_subcontract_route: subcontractMatches.length > 0 ? 15 : 0,
    live_buying_stage: expired || cancelled || closed ? 0 : deadline.value ? 15 : 6,
    verified_private_buyer_contact: contact.type === "verified_private_company_contact" ? 10 : 0,
    records_only_work_package: recordsMatches.length > 0 && evidenceMatches.length > 0 ? 10 : 0,
  };
  const score = hardStops.length ? 0 : Object.values(points).reduce((sum, value) => sum + value, 0);
  const pursuitGate = contact.type === "verified_private_company_contact" &&
    subcontractMatches.length > 0 && recordsMatches.length > 0;
  const action = hardStops.length || score < 60 ? "skip"
    : score >= 80 && pursuitGate ? "pursue" : "monitor";
  const sourceAgeDays = opp?.ingested_at
    ? Math.max(0, (now.getTime() - new Date(opp.ingested_at).getTime()) / 86_400_000)
    : null;
  const reasons = [
    ...itadMatches.map((term) => `ITAD need: ${term}`),
    ...evidenceMatches.map((term) => `Evidence requirement: ${term}`),
    ...subcontractMatches.map((term) => `Subcontract signal: ${term}`),
    ...recordsMatches.map((term) => `Records-work signal: ${term}`),
    `Contact classification: ${contact.type}${contact.company ? ` (${contact.company})` : ""}`,
    ...hardStops.map((stop) => `Hard stop: ${stop}`),
  ];
  return {
    fit_score: score, recommended_action: action,
    event_class: opp?.raw?.typeOfNotice || opp?.event_class || "SAM.gov notice; specific notice type unverified",
    contact, points,
    matched_terms: { itad: itadMatches, evidence: evidenceMatches, subcontract: subcontractMatches, records_work: recordsMatches },
    hard_stops: hardStops, source_url: source, source_age_days: sourceAgeDays,
    reasoning: reasons.join("; "), key_requirements: reasons,
    human_review_required: action !== "skip" || hardStops.length > 0,
  };
}
export function isVerifiedPrivateBuyerContact(contact) {
  return Boolean(
    contact && contact.type === "verified_private_company_contact" &&
    contact.company && contact.email && PRIVATE_BUYER_ROLES.has(normalized(contact.role)) &&
    contact.sourceUrl
  );
}
