import {
  createHash, randomBytes, sign as cryptoSign, verify as cryptoVerify,
  generateKeyPairSync,
} from "node:crypto";

const DOMAIN = "AUTHICHAIN:AHA-1:0.1:";
const b64u = (b) => Buffer.from(b).toString("base64url");
const fromB64u = (s) => Buffer.from(s, "base64url");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Deliberately restrict the v0.1 canonical data model to JSON values with
// safe integers. This avoids cross-runtime float formatting ambiguity.
export function canonicalize(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    assert(Number.isSafeInteger(value), "AHA-1 canonical numbers must be safe integers");
    return String(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  assert(typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype,
    "AHA-1 accepts only plain JSON objects");
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

export function digest(value) {
  return sha256(Buffer.from(canonicalize(value), "utf8"));
}

export function createIdentity(subject) {
  assert(typeof subject === "string" && subject.length > 0, "subject required");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    subject,
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    privateKey,
  };
}

function publicKeyOf(identity) {
  return { key: Buffer.from(identity.publicKey, "base64url"), type: "spki", format: "der" };
}

export function createChallenge({ sessionId, from, to, nonce, issuedAt, expiresAt, binding }) {
  assert(sessionId && from?.subject && from?.publicKey && to?.subject && to?.publicKey, "identity/session fields required");
  assert(typeof nonce === "string" && fromB64u(nonce).length >= 32, "nonce must contain at least 256 bits");
  assert(Number.isSafeInteger(issuedAt) && Number.isSafeInteger(expiresAt) && expiresAt > issuedAt, "invalid challenge interval");
  const transcript = {
    protocol: "AHA-1", version: "0.1.0-draft", sessionId,
    from: { subject: from.subject, publicKey: from.publicKey },
    to: { subject: to.subject, publicKey: to.publicKey },
    nonce, issuedAt, expiresAt, binding,
  };
  const bytes = Buffer.from(DOMAIN + canonicalize(transcript));
  return { transcript, signature: b64u(cryptoSign(null, bytes, from.privateKey)) };
}

export function verifyChallenge(challenge, expected, now, seenNonces = new Set()) {
  const t = challenge?.transcript;
  assert(t?.protocol === "AHA-1" && t.version === "0.1.0-draft", "unsupported protocol");
  assert(t.to.subject === expected.subject && t.to.publicKey === expected.publicKey, "challenge addressed to another identity");
  assert(Number.isSafeInteger(now) && now >= t.issuedAt && now < t.expiresAt, "challenge expired or not yet valid");
  assert(!seenNonces.has(t.nonce), "replayed nonce");
  const bytes = Buffer.from(DOMAIN + canonicalize(t));
  assert(cryptoVerify(null, bytes, publicKeyOf(t.from), fromB64u(challenge.signature)), "invalid challenge signature");
  seenNonces.add(t.nonce);
  return { authenticatedSubject: t.from.subject, keyFingerprint: sha256(fromB64u(t.from.publicKey)) };
}

export function observeCapabilities({ protocol, version, endpointOrigin, tools }) {
  assert(["MCP", "A2A"].includes(protocol), "unsupported capability protocol");
  assert(typeof endpointOrigin === "string" && endpointOrigin.startsWith("https://"), "HTTPS endpoint origin required");
  assert(Array.isArray(tools) && tools.length > 0, "complete tool/skill list required");
  const names = tools.map((t) => t.name);
  assert(names.every((n) => typeof n === "string" && n.length > 0), "tool names required");
  assert(new Set(names).size === names.length, "duplicate tool names");
  const normalizedTools = [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { protocol, version, endpointOrigin, tools: normalizedTools, toolsetDigest: digest({ protocol, version, endpointOrigin, tools: normalizedTools }) };
}

export function signAgreement(agreement, identity) {
  assert(agreement?.protocol === "AHA-1" && agreement.version === "0.1.0-draft", "invalid agreement version");
  const agreementDigest = digest(agreement);
  return { subject: identity.subject, agreementDigest,
    signature: b64u(cryptoSign(null, Buffer.from(DOMAIN + "AGREEMENT:" + agreementDigest), identity.privateKey)) };
}

export function verifyMutualAgreement(agreement, requester, provider, signatures) {
  const d = digest(agreement);
  assert(requester.subject !== provider.subject, "requester and provider must be distinct identities");
  assert(requester.publicKey !== provider.publicKey, "requester and provider must use distinct keys");
  assert(signatures.length === 2, "exactly two party signatures required");
  for (const identity of [requester, provider]) {
    const s = signatures.find((x) => x.subject === identity.subject);
    assert(s?.agreementDigest === d, "missing or mismatched party agreement signature");
    assert(cryptoVerify(null, Buffer.from(DOMAIN + "AGREEMENT:" + d), publicKeyOf(identity), fromB64u(s.signature)), "invalid agreement signature");
  }
  return d;
}

export function issueGrant(grant, issuer) {
  assert(grant?.agreementDigest && grant?.grantId && grant?.actor && grant?.target, "incomplete grant");
  assert(Array.isArray(grant.tools) && grant.tools.length > 0, "tool allowlist required");
  assert(Number.isSafeInteger(grant.expiresAt) && Number.isSafeInteger(grant.maxCalls) && grant.maxCalls > 0, "invalid grant limits");
  const grantDigest = digest(grant);
  return { grant, issuer: issuer.subject, grantDigest,
    signature: b64u(cryptoSign(null, Buffer.from(DOMAIN + "GRANT:" + grantDigest), issuer.privateKey)) };
}

export function verifyGrant({ signedGrant, issuer, parentGrantSigned = null, parentIssuer = null, revoked = new Set(), now, actor, target, tool, callCount = 0 }) {
  const { grant, grantDigest, signature } = signedGrant;
  assert(grantDigest === digest(grant), "grant digest mismatch");
  assert(cryptoVerify(null, Buffer.from(DOMAIN + "GRANT:" + grantDigest), publicKeyOf(issuer), fromB64u(signature)), "invalid grant signature");
  assert(!revoked.has(grant.grantId), "grant revoked");
  assert(now < grant.expiresAt, "grant expired");
  assert(grant.actor === actor && grant.target === target, "actor or target mismatch");
  assert(grant.tools.includes(tool), "tool not authorized");
  assert(callCount < grant.maxCalls, "grant call limit exceeded");
  if (parentGrantSigned) {
    assert(parentIssuer, "parent grant issuer required");
    const parent = parentGrantSigned.grant;
    assert(parentGrantSigned.grantDigest === digest(parent), "parent grant digest mismatch");
    assert(cryptoVerify(null, Buffer.from(DOMAIN + "GRANT:" + parentGrantSigned.grantDigest), publicKeyOf(parentIssuer), fromB64u(parentGrantSigned.signature)), "invalid parent grant signature");
    assert(!revoked.has(parent.grantId), "parent grant revoked");
    assert(parent.actor === grant.actor && parent.target === grant.target, "delegation changes actor or target");
    assert(parent.grantId === grant.parentGrantId, "parent grant mismatch");
    assert(grant.tools.every((t) => parent.tools.includes(t)), "delegation expands tool scope");
    assert(grant.expiresAt <= parent.expiresAt, "delegation expands expiry");
    assert(grant.maxCalls <= parent.maxCalls, "delegation expands call limit");
  } else {
    assert(!grant.parentGrantId, "delegated grant requires parent");
  }
  return true;
}

export function recordExecution({ agreementDigest, grantId, actor, tool, schemaDigest, request, response, timestamp, previousEventDigest = null }, signer) {
  const event = { type: "AHA-1-EXECUTION", agreementDigest, grantId, actor, tool, schemaDigest,
    requestDigest: digest(request), responseDigest: digest(response), timestamp, previousEventDigest };
  const eventDigest = digest(event);
  return { event, eventDigest, signer: signer.subject,
    signature: b64u(cryptoSign(null, Buffer.from(DOMAIN + "EVENT:" + eventDigest), signer.privateKey)) };
}

export function verifyExecution(record, signer) {
  assert(record.eventDigest === digest(record.event), "event digest mismatch");
  assert(record.signer === signer.subject, "unexpected execution signer");
  assert(cryptoVerify(null, Buffer.from(DOMAIN + "EVENT:" + record.eventDigest), publicKeyOf(signer), fromB64u(record.signature)), "invalid execution signature");
  return true;
}

export function verifyFulfillment({ agreementDigest, requiredCriteria, evidence, verifier, providerSubject }) {
  assert(verifier.subject !== providerSubject, "provider cannot independently verify its own fulfillment");
  assert(Array.isArray(requiredCriteria) && requiredCriteria.length > 0, "acceptance criteria required");
  const results = requiredCriteria.map((criterion) => {
    const item = evidence.find((e) => e.criterionId === criterion.id);
    if (!item || item.agreementDigest !== agreementDigest || !item.artifactDigest) return { criterionId: criterion.id, status: "HOLD" };
    return { criterionId: criterion.id, status: item.passed === true ? "PASS" : item.passed === false ? "FAIL" : "HOLD" };
  });
  return { status: results.every((r) => r.status === "PASS") ? "ACCEPTED" : results.some((r) => r.status === "FAIL") ? "REJECTED" : "HOLD",
    verifier: verifier.subject, agreementDigest, results };
}

export function signFulfillmentDecision(decision, verifier) {
  assert(decision?.verifier === verifier.subject, "decision verifier identity mismatch");
  const decisionDigest = digest(decision);
  return { decision, decisionDigest,
    signature: b64u(cryptoSign(null, Buffer.from(DOMAIN + "FULFILLMENT:" + decisionDigest), verifier.privateKey)) };
}

export function verifyFulfillmentDecision(signedDecision, verifier) {
  assert(signedDecision.decisionDigest === digest(signedDecision.decision), "fulfillment decision digest mismatch");
  assert(signedDecision.decision.verifier === verifier.subject, "unexpected fulfillment verifier");
  assert(cryptoVerify(null, Buffer.from(DOMAIN + "FULFILLMENT:" + signedDecision.decisionDigest), publicKeyOf(verifier), fromB64u(signedDecision.signature)), "invalid fulfillment decision signature");
  return true;
}

export function randomNonce() {
  return b64u(randomBytes(32));
}
