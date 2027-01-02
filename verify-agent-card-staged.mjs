#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const RECEIPT_ONLY_KID = "1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI";
const SCOPE = "protocol_exchange_verification_only";
const A2A_OPTIONAL_CAPABILITY_BOOLS = new Set(["streaming", "pushNotifications", "extendedAgentCard"]);

function parseArgs(argv) {
  const args = { selfTest: false, canon: "a2a-1.0", customX402Mode: "preserve", out: "./staged-a2a-out" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--self-test") args.selfTest = true;
    else if (a === "--card") args.card = argv[++i];
    else if (a === "--jwk") args.jwk = argv[++i];
    else if (a === "--signature") args.signature = argv[++i];
    else if (a === "--private-key-pkcs8") args.privateKeyPkcs8 = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--canon") args.canon = argv[++i];
    else if (a === "--custom-x402-mode") args.customX402Mode = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (args.canon !== "a2a-1.0" && args.canon !== "jcs-only") {
    throw new Error(`Invalid --canon value: ${args.canon} (expected a2a-1.0 or jcs-only)`);
  }
  if (args.customX402Mode !== "preserve" && args.customX402Mode !== "omit" && args.customX402Mode !== "error") {
    throw new Error(`Invalid --custom-x402-mode value: ${args.customX402Mode} (expected preserve, omit, or error)`);
  }
  return args;
}

function parseJsonStrictNoDuplicates(text, label) {
  let i = 0;
  const len = text.length;
  function skipWs() {
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i++;
      else break;
    }
  }
  function parseString() {
    if (text[i] !== '"') throw new Error(`${label}: expected '"' at offset ${i}`);
    const start = i;
    i++;
    while (i < len) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        if (text[i - 1] === "u") i += 4;
      } else if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i));
      } else {
        i++;
      }
    }
    throw new Error(`${label}: unterminated JSON string starting at offset ${start}`);
  }
  function parseValue(path) {
    skipWs();
    if (i >= len) throw new Error(`${label}: unexpected end of JSON at ${path}`);
    const ch = text[i];
    if (ch === "{") return parseObject(path);
    if (ch === "[") return parseArray(path);
    if (ch === '"') { parseString(); return; }
    while (i < len) {
      const c = text[i];
      if (c === "," || c === "}" || c === "]" || c === " " || c === "\t" || c === "\n" || c === "\r") break;
      i++;
    }
  }
  function parseArray(path) {
    i++; skipWs();
    if (text[i] === "]") { i++; return; }
    let idx = 0;
    while (i < len) {
      parseValue(`${path}[${idx}]`);
      idx++; skipWs();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "]") { i++; return; }
      throw new Error(`${label}: expected ',' or ']' at offset ${i} (${path})`);
    }
    throw new Error(`${label}: unterminated array at ${path}`);
  }
  function parseObject(path) {
    i++; skipWs();
    if (text[i] === "}") { i++; return; }
    const seen = new Set();
    while (i < len) {
      skipWs();
      const key = parseString();
      if (seen.has(key)) {
        const dupPath = path === "$" ? key : `${path}.${key}`;
        throw new Error(`${label}: duplicate JSON key "${key}" at ${dupPath}`);
      }
      seen.add(key); skipWs();
      if (text[i] !== ":") throw new Error(`${label}: expected ':' after key "${key}" at offset ${i}`);
      i++;
      const childPath = path === "$" ? key : `${path}.${key}`;
      parseValue(childPath); skipWs();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "}") { i++; return; }
      throw new Error(`${label}: expected ',' or '}' at offset ${i} (${path})`);
    }
    throw new Error(`${label}: unterminated object at ${path}`);
  }
  parseValue("$"); skipWs();
  if (i !== len) throw new Error(`${label}: trailing content after JSON value at offset ${i}`);
  return JSON.parse(text);
}

function base64urlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64urlDecode(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
}

function decodePkcs8KeyBytes(rawBytes) {
  const asText = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
  if (asText.includes("-----BEGIN ENCRYPTED PRIVATE KEY-----")) {
    throw new Error("Encrypted PKCS#8 private keys are not supported directly; decrypt in memory before passing");
  }
  if (asText.includes("-----BEGIN PRIVATE KEY-----")) {
    const match = asText.match(/-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/);
    if (!match) throw new Error("Malformed PEM PKCS#8 private key (missing END marker)");
    const b64 = match[1].replace(/\s+/g, "");
    return { format: "pem_pkcs8", derBytes: Uint8Array.from(atob(b64), ch => ch.charCodeAt(0)) };
  }
  if (asText.includes("-----BEGIN ")) {
    throw new Error("Unsupported PEM key header; expected PKCS#8 '-----BEGIN PRIVATE KEY-----'");
  }
  return { format: "raw_der_pkcs8", derBytes: new Uint8Array(rawBytes) };
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}

function canonicalizeJcs(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("JCS does not permit non-finite numbers");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => {
      if (item === undefined) throw new Error("JCS does not permit undefined array items");
      return canonicalizeJcs(item);
    }).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => {
      const item = value[key];
      if (item === undefined) throw new Error("JCS does not permit undefined object values");
      return `${JSON.stringify(key)}:${canonicalizeJcs(item)}`;
    }).join(",")}}`;
  }
  throw new Error("JCS accepts JSON values only");
}

function normalizeA2a10Card(unsignedCard, customX402Mode) {
  const card = structuredClone(unsignedCard);
  const preservedOptionalBools = [];
  const omittedDefaultFields = [];
  const nonStandardFieldsDetected = [];
  if (card.capabilities && typeof card.capabilities === "object") {
    for (const key of A2A_OPTIONAL_CAPABILITY_BOOLS) {
      if (Object.prototype.hasOwnProperty.call(card.capabilities, key)) {
        preservedOptionalBools.push({ path: `capabilities.${key}`, value: card.capabilities[key], reason: "a2a_1_0_optional_bool_preserved" });
      }
    }
    if (Array.isArray(card.capabilities.extensions)) {
      card.capabilities.extensions.forEach((ext, idx) => {
        if (ext && typeof ext === "object" && ext.required === false) {
          delete ext.required;
          omittedDefaultFields.push({ path: `capabilities.extensions[${idx}].required`, value: false, reason: "a2a_1_0_non_optional_bool_default_omitted" });
        }
      });
    }
  }
  if (Array.isArray(card.securityRequirements)) {
    card.securityRequirements.forEach((req, idx) => {
      if (req && typeof req === "object" && Object.prototype.hasOwnProperty.call(req, "x402")) {
        nonStandardFieldsDetected.push({ path: `securityRequirements[${idx}].x402`, value: req.x402, action: customX402Mode, reason: "non_standard_security_requirement_field_expected_schemes" });
        if (customX402Mode === "error") throw new Error(`Non-standard field securityRequirements[${idx}].x402 rejected by --custom-x402-mode error`);
        if (customX402Mode === "omit") delete req.x402;
      }
    });
  }
  return { normalized: card, preservedOptionalBools, omittedDefaultFields, nonStandardFieldsDetected };
}

async function computeRfc7638Thumbprint(jwk) {
  const thumbprintInput = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(thumbprintInput)));
  return base64urlEncode(digest);
}

async function assertValidKeyMetadata(jwk) {
  if (!jwk || typeof jwk !== "object") throw new Error("Public JWK object is required");
  if (typeof jwk.kid !== "string") throw new Error("JWK kid string is required");
  const trimmedKid = jwk.kid.trim();
  if (!trimmedKid) throw new Error("Agent Card signing kid is required");
  if (jwk.kid !== trimmedKid) throw new Error("Agent Card signing kid must not have leading or trailing whitespace");
  if (trimmedKid === RECEIPT_ONLY_KID) throw new Error(`receipt signing kid (${RECEIPT_ONLY_KID}) is not eligible for Agent Card signing`);
  if (jwk.alg !== "EdDSA") throw new Error(`unsupported Agent Card signing algorithm: ${jwk.alg} (expected EdDSA)`);
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") throw new Error(`JWK must be OKP/Ed25519 (got ${jwk.kty}/${jwk.crv})`);
  if (typeof jwk.x !== "string" || !jwk.x.trim()) throw new Error("JWK public coordinate 'x' is required");
  if ("d" in jwk) throw new Error("Refusing public JWK input that contains private key parameter 'd'");
  const rfc7638Thumbprint = await computeRfc7638Thumbprint(jwk);
  if (trimmedKid !== rfc7638Thumbprint) throw new Error(`JWK kid (${trimmedKid}) does not match RFC 7638 thumbprint (${rfc7638Thumbprint})`);
  return { kid: trimmedKid, rfc7638Thumbprint };
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.card) throw new Error("--card <path-to-agent-card.json> is required");

  const rawCardBytes = readFileSync(resolve(args.card));
  const rawCardSha256 = await sha256Hex(rawCardBytes);
  const parsedCard = parseJsonStrictNoDuplicates(new TextDecoder().decode(rawCardBytes), "agent-card");

  const { signatures: _excluded, ...unsignedCard } = parsedCard;
  const hadSignaturesField = Object.prototype.hasOwnProperty.call(parsedCard, "signatures");

  const a2aNormalized = normalizeA2a10Card(unsignedCard, args.customX402Mode);
  const canonicalJcsOnly = canonicalizeJcs(unsignedCard);
  const canonicalA2a10 = canonicalizeJcs(a2aNormalized.normalized);
  const selectedCanonical = args.canon === "a2a-1.0" ? canonicalA2a10 : canonicalJcsOnly;
  const selectedBytes = new TextEncoder().encode(selectedCanonical);

  const jcsOnlySha256 = await sha256Hex(new TextEncoder().encode(canonicalJcsOnly));
  const a2a10Sha256 = await sha256Hex(new TextEncoder().encode(canonicalA2a10));
  const selectedSha256 = await sha256Hex(selectedBytes);
  const payloadB64u = base64urlEncode(selectedBytes);

  let publicJwk, publicKey, signatureObj, keyMode, rfc7638Thumbprint;
  let privateKeyFormat = null;

  if (args.selfTest) {
    keyMode = "ephemeral_in_memory_self_test";
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const exported = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const derivedKid = await computeRfc7638Thumbprint(exported);
    publicJwk = { kty: "OKP", crv: "Ed25519", x: exported.x, kid: derivedKid, use: "sig", alg: "EdDSA" };
    ({ rfc7638Thumbprint } = await assertValidKeyMetadata(publicJwk));
    publicKey = pair.publicKey;
    const protectedB64u = base64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "EdDSA", typ: "JOSE", kid: publicJwk.kid })));
    const sigBytes = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(`${protectedB64u}.${payloadB64u}`)));
    signatureObj = { protected: protectedB64u, signature: base64urlEncode(sigBytes) };
  } else {
    if (!args.jwk) throw new Error("--jwk <public-jwk.json> is required outside --self-test mode");
    publicJwk = parseJsonStrictNoDuplicates(readFileSync(resolve(args.jwk), "utf8"), "public-jwk");
    ({ rfc7638Thumbprint } = await assertValidKeyMetadata(publicJwk));
    publicKey = await crypto.subtle.importKey("jwk", publicJwk, { name: "Ed25519" }, true, ["verify"]);
    if (args.signature) {
      keyMode = "external_signature_verification";
      signatureObj = parseJsonStrictNoDuplicates(readFileSync(resolve(args.signature), "utf8"), "signature");
    } else if (args.privateKeyPkcs8) {
      keyMode = "offline_dedicated_pkcs8_sign_and_verify";
      const decoded = decodePkcs8KeyBytes(readFileSync(resolve(args.privateKeyPkcs8)));
      privateKeyFormat = decoded.format;
      const privateKey = await crypto.subtle.importKey("pkcs8", decoded.derBytes, { name: "Ed25519" }, false, ["sign"]);
      if (privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519") {
        throw new Error("Resolved private key must be an Ed25519 private key");
      }
      const protectedB64u = base64urlEncode(new TextEncoder().encode(JSON.stringify({ alg: "EdDSA", typ: "JOSE", kid: publicJwk.kid })));
      const sigBytes = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(`${protectedB64u}.${payloadB64u}`)));
      signatureObj = { protected: protectedB64u, signature: base64urlEncode(sigBytes) };
    } else {
      throw new Error("Provide either --signature <sig.json> or --private-key-pkcs8 <key.pk8>");
    }
  }

  const header = parseJsonStrictNoDuplicates(new TextDecoder().decode(base64urlDecode(signatureObj.protected)), "protected-header");
  if (header.alg !== "EdDSA") throw new Error(`Protected header alg must be EdDSA (got ${header.alg})`);
  if (header.typ !== "JOSE") throw new Error(`Protected header typ must be JOSE (got ${header.typ})`);
  if (header.kid !== publicJwk.kid) throw new Error(`Protected header kid (${header.kid}) does not match JWK kid (${publicJwk.kid})`);

  const verifyInput = new TextEncoder().encode(`${signatureObj.protected}.${payloadB64u}`);
  const verified = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, base64urlDecode(signatureObj.signature), verifyInput);
  const tamperedPayload = new TextEncoder().encode(`${signatureObj.protected}.${payloadB64u}x`);
  const tamperRejected = !(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, base64urlDecode(signatureObj.signature), tamperedPayload));

  const nowIso = new Date().toISOString();
  const manifest = {
    schema: "authichain.a2a.agent_card_staged_manifest.v2",
    scope: SCOPE,
    generated_at: nowIso,
    key_mode: keyMode,
    private_key_format: privateKeyFormat,
    kid: publicJwk.kid,
    rfc7638_thumbprint: rfc7638Thumbprint,
    kid_matches_rfc7638: publicJwk.kid === rfc7638Thumbprint,
    alg: "EdDSA",
    crv: "Ed25519",
    receipt_key_rejected_kid: RECEIPT_ONLY_KID,
    canonicalization_mode: args.canon,
    custom_x402_mode: args.customX402Mode,
    signatures_field_excluded: true,
    input_card_had_signatures_field: hadSignaturesField,
    digests: {
      raw_card_bytes: rawCardBytes.length,
      raw_card_sha256: rawCardSha256,
      canonical_jcs_only_sha256: jcsOnlySha256,
      canonical_a2a_1_0_sha256: a2a10Sha256,
      selected_canonical_bytes: selectedBytes.length,
      selected_canonical_sha256: selectedSha256,
    },
    preserved_optional_bools: a2aNormalized.preservedOptionalBools,
    omitted_default_fields: a2aNormalized.omittedDefaultFields,
    non_standard_fields_detected: a2aNormalized.nonStandardFieldsDetected,
    flattened_jws_signature: signatureObj,
  };
  const verification = {
    schema: "authichain.a2a.agent_card_staged_verification.v2",
    scope: SCOPE,
    note: "Protocol exchange verification only — NOT independent third-party acceptance, production enablement, or a sale.",
    verified_at: nowIso,
    status: verified && tamperRejected ? "PASS" : "FAIL",
    checks: {
      no_duplicate_json_keys: true,
      kid_trimmed_and_non_empty: publicJwk.kid === publicJwk.kid.trim() && publicJwk.kid.length > 0,
      kid_not_receipt_only_key: publicJwk.kid !== RECEIPT_ONLY_KID,
      kid_matches_rfc7638_thumbprint: publicJwk.kid === rfc7638Thumbprint,
      alg_eddsa_ed25519: header.alg === "EdDSA" && publicJwk.crv === "Ed25519",
      typ_jose: header.typ === "JOSE",
      header_kid_matches_jwk: header.kid === publicJwk.kid,
      signatures_excluded: true,
      ed25519_signature_verified: verified,
      tampered_payload_rejected: tamperRejected,
    },
    canonicalization_mode: args.canon,
    custom_x402_mode: args.customX402Mode,
    digests: manifest.digests,
    preserved_optional_bools_count: a2aNormalized.preservedOptionalBools.length,
    omitted_default_fields_count: a2aNormalized.omittedDefaultFields.length,
    non_standard_fields_count: a2aNormalized.nonStandardFieldsDetected.length,
  };

  const outDir = resolve(args.out);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  writeFileSync(join(outDir, "verification.json"), JSON.stringify(verification, null, 2) + "\n", "utf8");
  console.log(JSON.stringify({
    status: verification.status,
    scope: verification.scope,
    key_mode: manifest.key_mode,
    private_key_format: manifest.private_key_format,
    kid: manifest.kid,
    canonicalization_mode: manifest.canonicalization_mode,
    custom_x402_mode: manifest.custom_x402_mode,
    preserved_optional_bools_count: a2aNormalized.preservedOptionalBools.length,
    omitted_default_fields_count: a2aNormalized.omittedDefaultFields.length,
    non_standard_fields_count: a2aNormalized.nonStandardFieldsDetected.length,
    out_dir: outDir,
  }, null, 2));
  if (verification.status !== "PASS") process.exit(1);
}

run().catch(err => {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
});
