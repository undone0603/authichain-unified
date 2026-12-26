# A2A Agent Card Ed25519 signing

## Dedicated key identity

A separate Ed25519 keypair was generated offline for A2A Agent Card signatures.
It is not the CD-23 receipt-signing key (1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI).

Public JWK:

    {
      "kty": "OKP",
      "crv": "Ed25519",
      "x": "zSDjm6pgsW6g0zBdZJzfnb2voxkLD0T8IUY_JSCtfaU",
      "kid": "Kye8EB2ZDSjHwvWc847QKVvHpr9PHbKxjev585kNc0w",
      "use": "sig",
      "alg": "EdDSA"
    }

The kid is the RFC 7638 thumbprint of the public JWK. The new key is staged
for publication only at https://authichain.com/.well-known/jwks.json.
The legacy https://authichain.com/protocol/jwks.json key set is deliberately
unchanged. No private JWK d value is present in source or JWKS output.

## Private-key handling

The PKCS#8 PEM private key was generated in the offline working environment and
stored outside the repository with file mode 0600 and parent-directory mode
0700. It must remain offline until an explicit production signing deployment
is approved. Do not commit it, paste it into source, or reuse it for x402
receipts, attestations, or any other signing purpose.

## Signing and verification rules

The Worker signing helper stays disabled (AGENT_CARD_PRODUCTION_SIGNING_ENABLED
= false) and is not wired into the public Agent Card route in this change.

Before enabling it, fetch the actual served Agent Card and JWKS and run the
independent verifier against those exact HTTPS URLs:

    python scripts/verify-a2a-agent-card-jws.py \
      --card-url https://authichain.com/.well-known/agent-card.json \
      --jwks-url https://authichain.com/.well-known/jwks.json \
      --expected-kid Kye8EB2ZDSjHwvWc847QKVvHpr9PHbKxjev585kNc0w

The verifier fetches the response bytes itself, records SHA-256 hashes for both
documents, validates the JWK thumbprint and protected JWS header, applies an
independent A2A Protobuf field-presence/default projection, performs RFC 8785
JCS serialization, and verifies Ed25519. It rejects redirects and requires HTTPS.
Loopback HTTP is only allowed with the explicit --allow-local-http test flag.

A loopback staging test was run on 2026-12-26 against an ephemeral HTTP server.
The Python verifier independently validated the Node/WebCrypto-generated
signature over the served staging Card and JWKS bytes:

- Card body: 1,463 bytes; SHA-256 64569a88e972576b42e0fcee3f0b4989ccc731a23562ab6998a44ad1c3995f4e
- JWKS body: 168 bytes; SHA-256 8c33b0ccbf5555869425fc5a7006f7b839ca0e643548afdfacb1b15fa0d624bb
- Result: Ed25519 signature verified; private material absent from JWKS.
- The fixture also exercised Protobuf default omission, explicit optional false values,
  IEEE-754 number formatting boundaries, and UTF-16 object-key ordering.

This is a staging-fixture result only. It does not assert that the currently served
production Agent Card is signed or that the new JWK has been deployed. The public
route remains unchanged until the new JWK is published, the live served bytes pass
the independent verifier, and the subsequent signing-route change is separately
reviewed.