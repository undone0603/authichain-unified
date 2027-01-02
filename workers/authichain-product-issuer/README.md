# AuthiChain Remote Product Issuer

Status: **non-production implementation / HOLD until authority and appraiser keys are provisioned**.

This is a separate remote service for issuing product claims. It does not use AgentZ's operational key or the existing central product-attestation key. The Worker is deliberately disabled in wrangler.toml and has no deployed endpoint as part of this change.

## What the service does

- Publishes its own Ed25519 public key at /.well-known/jwks.json.
- Publishes issuer metadata at /protocol/issuer.json.
- Requires a narrowly scoped owner-root delegation signed by a separately pinned owner root key.
- Requires an independent appraiser's signed JWT bound to the exact product subject and exact evidence digest.
- Accepts evidence bytes, computes SHA-256 itself, and refuses an appraisal whose signed digest does not match those bytes.
- Issues an EdDSA compact JWS only after every authorization and appraisal check passes.
- Uses an idempotency key and D1 record/event storage. Lifecycle events are append-only.
- Preserves verified, warning, and blocked decisions from the independent appraisal; the issuer does not upgrade a warning or blocked result.

A signature proves who signed a particular statement and that its signed bytes have not changed. It does not prove a physical object is genuine by itself.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | /health | Readiness; returns HOLD until all key and authorization requirements pass |
| GET | /.well-known/jwks.json | Public product-issuer key only |
| GET | /protocol/issuer.json | Issuer metadata and declared capabilities |
| POST | /v1/issue | Authenticated, independently appraised product claim issuance |
| GET | /v1/records/:attestation_id | Fetch issued JWS and current lifecycle view |

POST /v1/issue requires a bearer API token and JSON body:

- attestation_id: stable, unique record identifier.
- idempotency_key: caller-generated retry key.
- subject: provider-scoped product object ID, plus optional GTIN/serial/lot.
- evidence: 1–50 artifacts, each with id, type, content_base64, and optional HTTPS reference URI.
- appraisal_jws: independent appraiser JWT covering subject_sha256, evidence_sha256, sub, iss, aud, decision, iat, exp, and jti.

The service hashes decoded evidence bytes itself. Each artifact is limited to 512 KiB and the combined evidence to 4 MiB. The service stores evidence metadata and digests, not uploaded document contents. The sender retains the original bytes for independent reproduction.

## Owner delegation contract

PRODUCT_ISSUER_PUBLIC_JWK must be the public Ed25519 JWK corresponding to PRODUCT_ISSUER_PRIVATE_KEY_B64. The Worker imports the private key as non-extractable and proves it matches the configured public key with a fresh challenge; it never exports the private key. PRODUCT_ISSUER_AUTHORITY_JWS must be a compact EdDSA JWT signed by the private key corresponding to PRODUCT_ISSUER_OWNER_ROOT_PUBLIC_JWK. The JWT header must use typ=AUTHICHAIN-OWNER-GRANT+JWT; its kid must be the RFC 7638 thumbprint of the pinned root JWK.

Required claims:

| Claim | Required value |
|---|---|
| iss | PRODUCT_ISSUER_OWNER_ROOT_DID |
| sub | PRODUCT_ISSUER_DID |
| aud | PRODUCT_ISSUER_ID |
| scope | exactly ["product:issue"] |
| allow_redelegation | false |
| product_attestation_signing | true |
| payment_authorization | false |
| contract_authority | false |
| deployment_authority | false |
| jti, iat, exp | unique ID, current issue time, expiry no more than 90 days |

This grant does not authorize payments, contracts, deployment, or redelegation. It is not created by this Worker. The owner must sign it outside AgentZ and keep the root private key out of the Worker.

## Independent appraiser contract

PRODUCT_ISSUER_APPRAISER_JWKS is a JSON JWKS whose keys include an issuer field identifying the appraiser DID. Each key must be a public Ed25519 OKP JWK with a unique kid and no private d value.

The appraisal JWS must use alg=EdDSA, typ=AC-INDEPENDENT-APPRAISAL+JWT, and a kid in that allowlist. Its signed claims must bind:

- iss to the DID attached to the selected trusted appraiser key;
- aud to PRODUCT_ISSUER_ID;
- sub to the exact subject.object_id;
- subject_sha256 to SHA-256 of the canonical subject;
- evidence_sha256 to SHA-256 of the issuer-normalized, byte-hashed evidence list;
- decision to verified, warning, or blocked;
- iat to the last 24 hours, exp to a future time no more than one hour after iat, and jti to a unique identifier.

The issuer refuses its own key, the owner root key, and AgentZ's key as appraiser keys. It also refuses an appraiser claiming the issuer's or AgentZ's DID.

## Local checks

From the repository root:

    pnpm --filter authichain-product-issuer test
    pnpm --filter authichain-product-issuer type-check
    pnpm --filter authichain-product-issuer build

The tests use ephemeral keys and an in-memory D1 adapter. They do not create or rotate persistent keys, use production secrets, write to the real D1 database, or contact live endpoints.

## Not yet in production

The current repository branch does not provision a live owner root, product-issuer signing key, matching public JWK, owner grant, or external appraiser keys. It does not alter the production issuer, production AgentZ runtime, existing Cloudflare Worker secrets, D1 database, trust registry, or DNS. PRODUCT_ISSUER_ENABLED defaults to false.

Before any production activation: independently verify the owner DID/key binding; provision a new product-issuer key in an isolated secret store; obtain the owner's exact capability grant; onboard appraiser keys with independent evidence of control; apply the additive D1 migration; test live JWKS/signature/expiry/revocation behavior; and obtain owner approval for deployment and trust-registry activation. A production appraiser trust registry and revocation endpoint are still required before treating this service as a general-purpose product trust service.
