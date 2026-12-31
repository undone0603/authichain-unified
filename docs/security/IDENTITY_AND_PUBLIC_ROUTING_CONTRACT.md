# AuthiChain identity and public routing contract

Status: source-level contract; public deployment still requires independent live verification.

## One identifier per security role

These identities are intentionally distinct. Do not copy one private key between protocols to make their identifiers match.

| Role | Identifier / public source | Authority |
| --- | --- | --- |
| Root agent-issuer DID (did:web:authichain.com) | BOT_IDENTITIES.issuer: did:key:z6MksGQUHtYbqvuFoQdeznZ6uKEoZkUgMm969a6tqjSjpUy7; RFC 7638 kid 9XiieCT14nGIC0EKkITG4E-0n1JORhT0JnV6gH6ergs; JWK x vmARfMDXu66LNVs20fiJfAaaibbloWfA3s4mPpT0ZZo | Signs AuthiChain agent identity records; served at /.well-known/did.json and published in /.well-known/http-message-signatures-directory |
| Attestation issuer | did:key:z6MkhhA9KMij8beSsdXjieSypnCnJcZsWK29UTEJ6zEk3p2c; RFC 7638 kid jWTo5QsZfTVi2oQqsfq9E-aSB2XZ0vrXmfE3h0amEDM; JWK x MCKE_tTFsmcYVr2PTJgo8X2F3gJTXXrwZev_1UtE5Nk | AuthiChain Attestation Contract v0.1; /protocol/issuer.json and /protocol/jwks.json; signing private key remains on authichain-edge-router |
| Retired attestation verification | RFC 7638 kid T3AL7c4wZVoXk1IXvpaaHGUmoZHZ3k1mTommJu9wToQ; JWK x T36jnq2kRJRxGBhtyGG3PSboG_Vb6f-l8TixLr95vG0 | Retired Oct 31 attestation key retained for verification compatibility; not the current issuer key |
| Receipt and case-manifest signing | RFC 7638 kid 1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI; JWK x sPAYuvnPZ94k7XZfvXG4IOG8NvH8DC9Gxz37CG8X7vg | Signs x402 receipt JWS and case-manifest JWS; private half remains in the RECEIPT_SIGNING_KEY Worker secret |
| A2A Agent Card signing | Dedicated key and distinct kid, not enabled until independently verified | A2A Agent Card signature profile; see docs/security/A2A_AGENT_CARD_CRYPTO_AGILITY.md |
| ML-DSA-87 post-quantum verification | kid mldsa87-prod-1; public material in both protocol JWKS paths when configured | Separate PQ key family; live JWKS reported it as active and the hey-hello manifest advertises it for consent receipts. Confirm the runtime signer/secret binding independently; it does not replace any Ed25519 role |
| MCP Registry DNS namespace proof | Dedicated Ed25519 public key in the authichain.com apex DNS TXT record using v=MCPv1; k=ed25519; p=... | Registry namespace ownership only; the DNS record has no kid field |

The root did:web document is not the Attestation Contract issuer document. The root DID key, attestation issuer key, and receipt key each have different public keys and different RFC 7638 thumbprints. Independently recomputing the thumbprints from their public JWKs reproduces the three kid values above. The MCP Registry apex TXT p= value decodes to a fourth public key and does not match any of those three JWKs. This is expected: Registry namespace proof is not a DID, attestation, receipt, or Agent Card signing key.

The root DID verification method and bot signing keys are exposed through the HTTP Message Signatures key directory. Its current implementation publishes the issuer key plus the keys from BOT_IDENTITIES.bots. That directory is distinct from the protocol-attestation JWKS. The public protocol JWKS contains the current attestation key, the retired Oct 31 attestation key for verification compatibility, the receipt/case-manifest signing key, and ML-DSA-87 material when the PQ signer is configured. /protocol/issuer.json identifies only the current attestation issuer; neither the retired key nor the receipt/case-manifest key is thereby promoted to an issuer key.

## Canonical public route ownership

The authichain-com Worker is the public authority for these paths:

- GET /.well-known/did.json -> tryHandleBotIdentity
- GET /.well-known/http-message-signatures-directory -> tryHandleBotIdentity
- GET /.well-known/jwks.json -> tryHandleProtocolJwks
- GET /protocol/jwks.json -> tryHandleProtocolJwks
- GET /protocol/issuer.json -> tryHandleProtocolJwks

The authichain-com Wrangler route table already binds the JWKS and issuer paths directly to authichain-com. The DID document and HTTP Message Signatures directory previously reached the same Worker through the apex wildcard. This branch adds exact Cloudflare routes for those two paths. Important: the protected CircleCI release uses `wrangler versions upload` followed by version promotion; those operations do not apply route changes. After promotion, the release must run `npx --yes wrangler@4.149.0 triggers deploy --config wrangler.toml --name authichain-com` from `workers/authichain-com` to install the exact routes declared by this same release commit. workers/authichain-com/src/index.ts calls tryHandleBotIdentity and tryHandleProtocolJwks before the APP_WORKER application proxy.

The duplicate Next.js src/app/.well-known/jwks.json/route.ts publisher has been removed because it independently derived a one-key JWKS from runtime environment variables and could disagree with the canonical Worker key set. worker-app/jwks.ts remains an internal service implementation; it is not the public authichain.com route owner.

## Verification gates before claiming the deployment is repaired

1. Fetch all five public paths directly and preserve status, headers, body, timestamp, and SHA-256.
2. Confirm /.well-known/did.json publishes the root did:web verification method and that its public key verifies the generated agent-issuer signatures.
3. Compute the RFC 7638 thumbprint of the DID document public JWK and compare it with the root key kid in the HTTP Message Signatures directory. The DID JWK has no kid field; do not require one. Keep the root DID key separate from the protocol-attestation JWKS.
4. Confirm the attestation kid in /protocol/issuer.json exists in both protocol JWKS paths and its RFC 7638 thumbprint matches the public JWK.
5. Confirm the receipt key in protocol JWKS verifies x402 receipt JWS and case-manifest JWS payloads; it is not the attestation issuer.
6. Confirm the retired Oct 31 attestation key is retained only for verification compatibility and is not selected by /protocol/issuer.json.
7. Confirm the published ML-DSA-87 key id, active/revoked state, and signer/secret binding against the actual runtime configuration; do not infer private-key custody from a public JWKS entry.
8. Independently verify any Agent Card signature with its dedicated key and the exact served card bytes.
7. Read the apex DNS TXT record and verify Registry namespace ownership independently; do not infer it from DID/JWKS, and do not expect a kid in the DNS value.

No DNS, Worker secret, production route, or deployment change is authorized by this source change.


## MCP Registry publication authority

The canonical Registry name is com.authichain/authichain. The current
.github/workflows/mcp-registry-publish.yml uses DNS authentication:
mcp-publisher login dns --domain authichain.com --private-key
$MCP_REGISTRY_PRIVATE_KEY. The public half is the apex TXT proof; the private
half remains in the GitHub Actions secret. GitHub OIDC is not the publisher
mechanism for com.authichain/* (it applies to io.github.* names). The workflow
runs when server.json changes on main or by workflow_dispatch, and uses the
self-hosted Linux ARM64 runner authichain-wsl. A 1.5.0 value in server.json
does not by itself prove that the immutable 1.5.0 Registry version has been
published. Verify the Registry API after a successful publisher run.
