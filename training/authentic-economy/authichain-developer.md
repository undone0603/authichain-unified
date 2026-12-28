# AuthiChain Developer Track

## Learning objectives

- Navigate the canonical repository architecture.
- Explain the identity-to-verification flow.
- Identify issuer, key, status, policy, and evidence dependencies.
- State the limits of a verification result.

## Learning path

1. Read the root [README](../../README.md) and [architecture overview](../../docs/architecture/ARCHITECTURE_OVERVIEW.md).
2. Inspect the implementation under `protocol/`, `packages/`, `workers/`, and relevant `src/` routes.
3. Trace an identifier through resolution and the verification path.
4. Identify the signed claim, issuer key material, status/revocation information, policy, and evidence returned.
5. Locate the tests that cover the behavior being studied.

## Core sequence

**Identify → Resolve → Attest → Verify → Interpret → Act**

- Identify: establish the identifier and its qualifiers.
- Resolve: retrieve the representation or linkset.
- Attest: obtain an attributable signed claim.
- Verify: evaluate signature, issuer, time, status, policy, and evidence available to the verifier.
- Interpret: state the decision and its limitations.
- Act: permit only an action authorized by the applicable policy.

## Required engineering discipline

Do not duplicate the shared trust model in vertical applications. QRON, GovChain, and StrainChain should consume shared trust primitives rather than quietly introducing independent verification semantics.

## Verification checklist

- What identifier and qualifiers were evaluated?
- Which issuer and key identifier were used?
- Was signature validation performed?
- Was time validity evaluated?
- Was status or revocation checked?
- Which policy version was applied?
- What evidence was returned and preserved?
- Which conclusions remain outside the verification scope?

## Lab status

The course describes a reproducible inspection procedure. It is not an assertion that every learner exercise has been executed in this release.
