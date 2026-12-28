# AgentZ <-> AuthiChain Interoperability Layer (`v1`)

Decoupled, payment-independent contract connecting **AgentZ** (bounded execution)
and **AuthiChain** (authorization, policy, evidence, and verification).

## Architectural Invariants

- **AuthiChain owns trust:** Evaluates scoped authorization policies, tracks replay nonces and key revocations, and verifies execution receipts completely offline.
- **AgentZ owns execution:** Signs authorization requests, validates decisions, executes within granted scope, and degrades **fail-closed** (`status: "unresolved"`, `queued: true`) on `ConnectionRefusedError`, HTTP `503`, or `TimeoutError`.
- **Strict isolation:** Zero imports between `agentz_adapter`, `authichain_adapter`, `third_party_mock`, and `independent_verifier`, and **zero imports from `agentz/`**.
- **Payment independence:** Every schema and verifier works with zero payment integrations.
- **Honest verification labeling:** Repository self-tests report `independent_verification: false`. Independent verification requires running `independent_verifier/verify.py` outside the executing agent's trust domain.

## Layout

- `schemas/`: Draft 2020-12 JSON Schemas (`additionalProperties: false`, SHA-256 hex, RFC 3339 timestamps, detached signature envelopes):
  - `authorization-request.schema.json`
  - `authorization-decision.schema.json`
  - `execution-receipt.schema.json`
  - `verification-result.schema.json`
- `agentz_adapter/`: Request signer, decision validator, receipt emitter, fail-closed local queue.
- `authichain_adapter/`: Policy evaluator, decision signer, offline receipt verifier (no network sockets).
- `third_party_mock/`: Mock bounded executor that refuses denied/expired/forged decisions.
- `independent_verifier/`: Pure Python stdlib verifier (RFC 8032 Ed25519 + HS256) reading only `schemas/`.
- `tests/test_interop.py`: AST isolation guards, offline socket-blocked E2E tests, and negative controls.

## Quick Verification

```powershell
python -m pytest -v interop/agentz-authichain/tests
```

## License

Required Notice: Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com
