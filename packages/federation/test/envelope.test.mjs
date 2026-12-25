import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  validateEnvelope, projectForDestination, createEventDeduplicator,
  federationConstants,
} from "../src/envelope.mjs";

const fixturePath = new URL("./fixtures/action-reported.valid.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
const clone = () => structuredClone(fixture);

test("valid fixture conforms to the transport-neutral envelope", () => {
  assert.deepEqual(validateEnvelope(fixture), { valid: true, errors: [] });
  assert.equal(federationConstants.PROTOCOL, "authichain-federation/0.1");
});

test("rejects unknown event types, schema versions, and top-level fields", () => {
  for (const mutate of [
    (value) => { value.event_type = "action.completed"; },
    (value) => { value.schema_version = "9.9"; },
    (value) => { value.private_note = "must not pass"; },
  ]) {
    const value = clone(); mutate(value);
    assert.equal(validateEnvelope(value).valid, false);
  }
});

test("rejects malformed identifiers, timestamps, and evidence classes", () => {
  for (const mutate of [
    (value) => { value.event_id = "alice@example.com"; },
    (value) => { value.created_at = "yesterday"; },
    (value) => { value.created_at = "2026-02-31T12:00:00Z"; },
    (value) => { value.evidence.class = "witnessed"; },
    (value) => { value.evidence.class = "verified"; },
    (value) => { value.evidence.class = "independently evidenced"; },
    (value) => { value.event_type = "witness.attested"; },
    (value) => { value.event_type = "record.disputed"; value.evidence.class = "witnessed"; },
    (value) => { value.evidence.attestation_uri = "http://issuer.example/a"; },
    (value) => { value.evidence.attestation_digest = "sha256:abc"; },
  ]) {
    const value = clone(); mutate(value);
    assert.equal(validateEnvelope(value).valid, false);
  }
});

test("rejects missing or ambiguous consent scope", () => {
  for (const mutate of [
    (value) => { value.consent.destinations = []; },
    (value) => { value.consent.destinations = ["activitypub", "activitypub"]; },
    (value) => { value.consent.purposes = []; },
    (value) => { value.consent.fields = []; },
    (value) => { value.consent.expires_at = "2026-12-20T10:00:00Z"; },
  ]) {
    const value = clone(); mutate(value);
    assert.equal(validateEnvelope(value).valid, false);
  }
});

test("rejects oversized envelopes", () => {
  const value = clone();
  value.payload.summary = "x".repeat(17 * 1024);
  assert.equal(validateEnvelope(value).valid, false);
});

test("consent projection emits only requested, consented fields", () => {
  const result = projectForDestination(fixture, {
    destination: "activitypub", purpose: "project-update",
    fields: ["summary"], now: new Date("2026-12-20T12:30:00Z"),
  });
  assert.equal(result.allowed, true);
  assert.deepEqual(result.envelope.payload, { summary: fixture.payload.summary });
  assert.equal(result.envelope.evidence.class, "self-reported");
  assert.equal("consent" in result.envelope, false);
});

test("no consent, wrong purpose, or unconsented fields fail closed", () => {
  const cases = [
    [{ destination: "matrix", purpose: "project-update", fields: ["summary"] }, "destination-not-consented"],
    [{ destination: "activitypub", purpose: "marketing", fields: ["summary"] }, "purpose-not-consented"],
    [{ destination: "activitypub", purpose: "project-update", fields: ["summary", "private_location"] }, "fields-not-consented"],
    [{ destination: "activitypub", purpose: "project-update", fields: ["summary"], withdrawn: true }, "withdrawn"],
  ];
  for (const [options, reason] of cases) {
    const result = projectForDestination(fixture, { ...options, now: new Date("2026-12-20T12:30:00Z") });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, reason);
  }
});

test("expired and not-yet-valid consent fail closed", () => {
  const value = clone();
  value.consent.expires_at = "2026-12-20T12:15:00Z";
  assert.equal(projectForDestination(value, {
    destination: "activitypub", purpose: "project-update", fields: ["summary"],
    now: new Date("2026-12-20T12:15:00Z"),
  }).reason, "consent-expired");
  assert.equal(projectForDestination(fixture, {
    destination: "activitypub", purpose: "project-update", fields: ["summary"],
    now: new Date("2026-12-20T10:59:59Z"),
  }).reason, "consent-not-yet-valid");
});

test("withdrawal cannot be bypassed by an otherwise valid publication grant", () => {
  const value = clone();
  value.event_type = "consent.withdrawn";
  value.evidence.class = "withdrawn";
  assert.equal(projectForDestination(value, {
    destination: "activitypub", purpose: "project-update", fields: ["summary"],
  }).reason, "withdrawn");
});

test("event deduplicator accepts one canonical event id only once", () => {
  const dedupe = createEventDeduplicator();
  assert.equal(dedupe.accept(fixture.event_id), true);
  assert.equal(dedupe.accept(fixture.event_id), false);
  assert.equal(dedupe.accept("not-an-id"), false);
  assert.equal(dedupe.size, 1);
});

test("formal JSON Schema declares the same protocol and event vocabulary", async () => {
  const schemaPath = new URL("../schema/envelope-0.1.schema.json", import.meta.url);
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  assert.equal(schema.properties.protocol.const, federationConstants.PROTOCOL);
  assert.deepEqual(schema.properties.event_type.enum, federationConstants.EVENT_TYPES);
  assert.deepEqual(schema.properties.evidence.properties.class.enum, federationConstants.EVIDENCE_CLASSES);
});

test("formal JSON Schema preserves runtime event/evidence-class invariants", async () => {
  const schemaPath = new URL("../schema/envelope-0.1.schema.json", import.meta.url);
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  const actual = Object.fromEntries(schema.allOf.map((rule) => [
    rule.if.properties.event_type.const,
    rule.then.properties.evidence.properties.class.const,
  ]));
  assert.deepEqual(actual, {
    "action.reported": "self-reported",
    "witness.attested": "witnessed",
    "record.disputed": "disputed",
    "consent.withdrawn": "withdrawn",
    "intention.defined": "self-reported",
  });
});
