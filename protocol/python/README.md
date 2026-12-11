# authichain-verify (Python)

Python port of the [`authichain-verify`](https://www.npmjs.com/package/authichain-verify) offline reference verifier for the AuthiChain Verification Specification v0.1.0 ([`../SPEC.md`](../SPEC.md)). Apache-2.0. Its cryptographic dependency is [`cryptography`](https://pypi.org/project/cryptography/).

Not on PyPI yet. Install from a checkout:

```bash
pip install ./protocol/python
authichain-verify protocol/examples/record.json
# {"verdict": "valid-unanchored", ...}
```

## Check a seal against a JWKS

Pass any JWKS you hold with `--jwks`. The repo's public test fixture shows it:

```bash
authichain-verify --jwks protocol/examples/attestation-fixture.jwks.json protocol/examples/attestation-fixture.jws
# verdict "valid-offline"; attestation-fixture-tampered.jws gives "invalid" / "signature_invalid"
authichain-verify --jwks your-jwks.json record.json   # record, signer pinned to the JWKS
```

```python
import json
from authichain_verify import verify_attestation_jws, verify_record

jwks = json.load(open("protocol/examples/attestation-fixture.jwks.json"))
print(verify_attestation_jws(open("protocol/examples/attestation-fixture.jws").read(), jwks)["verdict"])   # valid-offline | invalid
print(verify_record(json.load(open("protocol/examples/record.json")))["verdict"])          # verified | valid-unanchored | invalid
```

Same checks, verdicts, reason strings and exit codes as the JS CLI (exit 0 for `verified` / `valid-unanchored` / `valid-offline`, 1 for `invalid`, 2 for usage; `ALLOW_TESTNET=1` accepts testnet anchors). A seal check does not cover live revocation, and a valid signature does not by itself prove the physical item in hand is the one the seal names.

## Experimental ML-DSA record verifier (opt-in prototype)

The Python package also exposes a separate experimental FIPS 204 ML-DSA path. It is **not** wired into `authichain-verify`, `protocol/verifier.mjs`, the production record verifier, AgentZ delegation, revocation, or execution. Existing Ed25519 behavior is unchanged.

Only these exact suite labels are accepted: `ML-DSA-44`, `ML-DSA-65`, and `ML-DSA-87`. The prototype rejects `EdDSA`, ECDSA labels, unknown suites, mixed/extra proof fields, malformed encodings, and trust-key mismatches. It never falls back to a classical algorithm. The FIPS 204 context string `authichain-record-v1` is included both as a signed proof field and as the ML-DSA context parameter.

A caller must supply a locally curated trust map; no network key discovery or implicit trust occurs:

```python
from authichain_verify import verify_mldsa_record

trusted_keys = {
    "urn:authichain:key:issuer-ml-dsa-44:2026-01": {
        "issuer": "did:example:issuer",
        "cryptosuite": "ML-DSA-44",
        "publicKeyHex": "<lowercase raw ML-DSA-44 public key hex>",
    }
}
result = verify_mldsa_record(record, trusted_keys)
# valid-unanchored | invalid
```

The proof must use `type: "AuthiChainMLDSAProof2026"`, the exact `cryptosuite`, `proofPurpose: "assertionMethod"`, the fixed context, a trusted `verificationMethod`, and a base58btc `proofValue`. The signature covers the same AuthiChain canonical signing bytes as the existing Python verifier, including proof metadata except `proofValue`.

A `valid-unanchored` result means only that the supplied key verified the record signature and its validity window passed. It does **not** establish issuer enrollment, an on-chain anchor, live revocation, independent acceptance, or physical-product truth. No production verifier, service, AgentZ authority, or runtime path consumes this result.

The prototype requires `cryptography>=48,<49`; older providers fail closed. Independent known-answer cases are pinned from C2SP/Wycheproof in `tests/vectors/wycheproof_mldsa_verify_subset.json`. This subset is interoperability/regression evidence, not FIPS validation or certification.

## Tests

```bash
cd protocol/python && PYTHONPATH=src python3 -m unittest discover -s tests
cd .. && PYTHONPATH=python/src node conformance/run.mjs --strict -- python3 -m authichain_verify
```

The regular Python unit tests port the existing JS verifier/JWS tests and run the 28 existing conformance fixtures. ML-DSA known-answer, tamper, and record-schema tests run when the declared provider is available.
