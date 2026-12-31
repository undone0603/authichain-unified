# AuthiChain identity and public routing contract

Status: source-level contract; public deployment still requires independent live verification.

## One identifier per security role

These identities are intentionally distinct. Do not copy one private key between protocols to make their identifiers match.

| Role | Identifier / public source | Authority |
| --- | --- | --- |
| Root agent-issuer DID (did:web:authichain.com) | workers/authichain-com/src/bot-identities.ts → BOT_IDENTITIES.issuer; served at /.well-known/did.json | AuthiChain agent identity records and DID document |
| Attestation issuer | PRODUCTION_ISSUER_DID and PRODUCTION_ISSUER_KID in workers/authichain-com/src/mcp-routes.ts; public key in workers/authichain-com/src/protocol-jwks-route.ts | AuthiChain Attestation Contract v0.1; /protocol/issuer.json + /protocol/jwks.json |
| Receipt verification | RECEIPT_PUBLIC_KID / RECEIPT_PUBLIC_X in workers/authichain-com/src/protocol-jwks-route.ts | Receipt verification only; private half remains in Worker secret |
| A2A Agent Card signing | Dedicated key and distinct kid, not enabled until independently verified | A2A Agent Card signature profile; see docs/security/A2A_AGENT_CARD_CRYPTO_AGILITY.md |
| MCP Registry DNS namespace proof | Dedicated Ed25519 public key in the apex DNS TXT record using the Registry's v=MCPv1; k=ed25519; p=... format | Registry namespace ownership only; this DNS record has no kid field |

The root did:web document is not the Attestation Contract issuer document. The attestation issuer is a separate did:key identity whose RFC 7638 thumbprint is its JWK kid. Receipt verification, Agent Card signing, and MCP Registry namespace proof are separate roles again.

## Canonical public route ownership

The authichain-com Worker is the public authority for these paths:

- GET /.well-known/did.json → tryHandleBotIdentity
- GET /.well-known/jwks.json → tryHandleProtocolJwks
- GET /protocol/jwks.json → tryHandleProtocolJwks
- GET /protocol/issuer.json → tryHandleProtocolJwks

The two JWKS URLs return the same protocol key set. /protocol/issuer.json identifies only the attestation issuer key; the receipt key in the JWKS is not thereby promoted to an issuer key.

The authichain-com Wrangler route table explicitly owns the public JWKS/issuer paths, and workers/authichain-com/src/index.ts intercepts them before the APP_WORKER proxy. The root DID path is intercepted by the bot-identity handler before that proxy too.

The legacy Next.js src/app/.well-known/jwks.json/route.ts publisher has been removed because it independently derived a one-key JWKS from runtime environment variables and could disagree with the canonical Worker key set. worker-app/jwks.ts remains an internal service implementation for app-worker tests/service-bound use; it is not the public host's route owner.

## Verification gates before claiming the deployment is repaired

1. Fetch all five public paths directly (`/.well-known/did.json`, `/.well-known/http-message-signatures-directory`, `/.well-known/jwks.json`, `/protocol/jwks.json`, `/protocol/issuer.json`) and preserve status, headers, body, timestamp, and SHA-256.
2. Confirm /.well-known/did.json publishes the expected root did:web verification method and that its public key verifies the generated agent-issuer signatures.
3. Confirm the attestation kid in /protocol/issuer.json exists in both public JWKS paths and its RFC 7638 thumbprint matches the public JWK.
4. Confirm receipt kid is present only as a receipt-verification key and is not used as the attestation issuer.
5. Independently verify any Agent Card signature with its dedicated key and the exact served card bytes.
6. Read the apex DNS TXT record and verify Registry namespace ownership independently; do not infer it from DID/JWKS, and do not expect a kid in the DNS value.

No DNS, Worker secret, production route, or deployment change is authorized by this source change.
