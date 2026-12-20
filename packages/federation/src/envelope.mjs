const PROTOCOL = "authichain-federation/0.1";
const EVENT_TYPES = new Set([
  "intention.defined", "action.reported", "witness.attested",
  "evidence.submitted", "appraisal.recorded", "record.disputed",
  "consent.withdrawn",
]);
const EVIDENCE_CLASSES = new Set([
  "self-reported", "witnessed", "independently evidenced", "disputed", "withdrawn",
]);
const DESTINATIONS = new Set(["activitypub", "matrix", "nostr"]);
const MAX_ENVELOPE_BYTES = 16 * 1024;
const UUID_URN = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^sha256:[a-f0-9]{64}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isDate(value) {
  return typeof value === "string" && ISO_DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}
function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}
function fail(path, message) {
  return { valid: false, errors: [{ path, message }] };
}

export function validateEnvelope(input) {
  if (!isObject(input)) return fail("$", "Envelope must be an object.");
  const allowed = new Set(["protocol", "event_id", "record_id", "event_type", "schema_version", "created_at", "issuer", "evidence", "consent", "payload"]);
  if (!hasOnlyKeys(input, allowed)) return fail("$", "Unknown top-level fields are not allowed.");
  if (input.protocol !== PROTOCOL) return fail("$.protocol", "Unsupported protocol.");
  if (input.schema_version !== "0.1") return fail("$.schema_version", "Unsupported schema version.");
  if (!UUID_URN.test(input.event_id ?? "")) return fail("$.event_id", "Expected a non-identifying UUID URN.");
  if (!UUID_URN.test(input.record_id ?? "")) return fail("$.record_id", "Expected a non-identifying UUID URN.");
  if (!EVENT_TYPES.has(input.event_type)) return fail("$.event_type", "Unknown event type.");
  if (!isDate(input.created_at)) return fail("$.created_at", "Expected an ISO-8601 UTC timestamp.");
  if (!isObject(input.issuer) || !hasOnlyKeys(input.issuer, new Set(["id", "key_id"]))) return fail("$.issuer", "Issuer must contain only id and key_id.");
  if (typeof input.issuer.id !== "string" || input.issuer.id.length < 1 || input.issuer.id.length > 512) return fail("$.issuer.id", "Issuer id is required.");
  if (typeof input.issuer.key_id !== "string" || input.issuer.key_id.length < 1 || input.issuer.key_id.length > 1024) return fail("$.issuer.key_id", "Issuer key_id is required.");
  if (!isObject(input.evidence) || !hasOnlyKeys(input.evidence, new Set(["class", "attestation_uri", "attestation_digest"]))) return fail("$.evidence", "Evidence must contain only class and optional attestation references.");
  if (!EVIDENCE_CLASSES.has(input.evidence.class)) return fail("$.evidence.class", "Unknown evidence class.");
  const requiredClass = {
    "action.reported": "self-reported",
    "witness.attested": "witnessed",
    "record.disputed": "disputed",
    "consent.withdrawn": "withdrawn",
  }[input.event_type];
  if (requiredClass && input.evidence.class !== requiredClass) return fail("$.evidence.class", "Evidence class does not match the event type.");
  if (input.event_type === "intention.defined" && input.evidence.class !== "self-reported") return fail("$.evidence.class", "An intention definition cannot claim corroboration.");
  if (input.evidence.attestation_uri !== undefined) {
    try {
      const url = new URL(input.evidence.attestation_uri);
      if (url.protocol !== "https:") throw new Error();
    } catch { return fail("$.evidence.attestation_uri", "Attestation URI must be HTTPS."); }
  }
  if (input.evidence.attestation_digest !== undefined && !SHA256.test(input.evidence.attestation_digest)) return fail("$.evidence.attestation_digest", "Expected sha256:<64 lowercase hex characters>.");
  if (!isObject(input.consent) || !hasOnlyKeys(input.consent, new Set(["destinations", "purposes", "fields", "granted_at", "expires_at", "consent_receipt"]))) return fail("$.consent", "Consent must be explicit and scoped.");
  if (!Array.isArray(input.consent.destinations) || input.consent.destinations.length === 0 || input.consent.destinations.some((v) => !DESTINATIONS.has(v)) || new Set(input.consent.destinations).size !== input.consent.destinations.length) return fail("$.consent.destinations", "At least one unique supported destination is required.");
  for (const key of ["purposes", "fields"]) {
    const values = input.consent[key];
    if (!Array.isArray(values) || values.length === 0 || values.some((v) => typeof v !== "string" || !v.trim() || v.length > 128) || new Set(values).size !== values.length) return fail("$.consent." + key, "Expected a non-empty array of unique non-empty strings.");
  }
  if (!isDate(input.consent.granted_at)) return fail("$.consent.granted_at", "Expected an ISO-8601 UTC timestamp.");
  if (input.consent.expires_at !== null && !isDate(input.consent.expires_at)) return fail("$.consent.expires_at", "Expected null or an ISO-8601 UTC timestamp.");
  if (input.consent.expires_at !== null && Date.parse(input.consent.expires_at) <= Date.parse(input.consent.granted_at)) return fail("$.consent.expires_at", "Expiry must be later than the grant.");
  if (typeof input.consent.consent_receipt !== "string" || !input.consent.consent_receipt.trim() || input.consent.consent_receipt.length > 512) return fail("$.consent.consent_receipt", "Consent receipt reference is required.");
  if (!isObject(input.payload)) return fail("$.payload", "Payload must be an object.");
  const bytes = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  if (bytes > MAX_ENVELOPE_BYTES) return fail("$", "Envelope exceeds the 16 KiB limit.");
  return { valid: true, errors: [] };
}

/**
 * Return a minimal outbound projection only when a current consent grant covers
 * this destination, purpose, and every requested field. The caller must pass
 * the current consent state; an envelope's historical grant alone is not enough
 * to override a later withdrawal.
 */
export function projectForDestination(envelope, { destination, purpose, fields, now = new Date(), withdrawn = false } = {}) {
  const checked = validateEnvelope(envelope);
  if (!checked.valid) return { allowed: false, reason: "invalid-envelope", errors: checked.errors };
  if (withdrawn || envelope.event_type === "consent.withdrawn" || envelope.evidence.class === "withdrawn") return { allowed: false, reason: "withdrawn" };
  if (!DESTINATIONS.has(destination) || !envelope.consent.destinations.includes(destination)) return { allowed: false, reason: "destination-not-consented" };
  if (typeof purpose !== "string" || !envelope.consent.purposes.includes(purpose)) return { allowed: false, reason: "purpose-not-consented" };
  if (!Array.isArray(fields) || fields.length === 0 || fields.some((field) => !envelope.consent.fields.includes(field))) return { allowed: false, reason: "fields-not-consented" };
  const instant = now instanceof Date ? now.getTime() : Date.parse(now);
  if (!Number.isFinite(instant) || instant < Date.parse(envelope.consent.granted_at)) return { allowed: false, reason: "consent-not-yet-valid" };
  if (envelope.consent.expires_at !== null && instant >= Date.parse(envelope.consent.expires_at)) return { allowed: false, reason: "consent-expired" };
  const payload = Object.fromEntries(fields.filter((field) => Object.hasOwn(envelope.payload, field)).map((field) => [field, envelope.payload[field]]));
  return {
    allowed: true,
    envelope: {
      protocol: envelope.protocol, event_id: envelope.event_id, record_id: envelope.record_id,
      event_type: envelope.event_type, schema_version: envelope.schema_version, created_at: envelope.created_at,
      issuer: { id: envelope.issuer.id, key_id: envelope.issuer.key_id },
      evidence: { class: envelope.evidence.class },
      payload,
    },
  };
}

/** In-memory duplicate guard for offline adapters and conformance tests only. */
export function createEventDeduplicator() {
  const seen = new Set();
  return {
    accept(eventId) {
      if (typeof eventId !== "string" || !UUID_URN.test(eventId)) return false;
      if (seen.has(eventId)) return false;
      seen.add(eventId);
      return true;
    },
    has(eventId) { return seen.has(eventId); },
    get size() { return seen.size; },
  };
}

export const federationConstants = Object.freeze({
  PROTOCOL, MAX_ENVELOPE_BYTES, EVENT_TYPES: [...EVENT_TYPES],
  EVIDENCE_CLASSES: [...EVIDENCE_CLASSES], DESTINATIONS: [...DESTINATIONS],
});
