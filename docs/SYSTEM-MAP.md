# AuthiChain system map

## Source of truth

`undone0603/authichain-unified` is the canonical code and deployment repository. The `Z-kie/authichain-unified` fork is secondary; sync it only when it has a specific use. Do not treat it as an independent source of truth.

## Components and trust boundaries

| Component | Code | Role |
|---|---|---|
| Network app | `src/`, `client/`, `server/` | Multi-tenant customer and operator surfaces. These are one application, not one app per brand. |
| Trust protocol | `protocol/`, `packages/verifier/` | Shared signed-record and attestation verification. A valid signature proves issuer and integrity, not the physical item's identity or condition. |
| Edge verification | `workers/_shared/estate-canonical-verify.ts` and `workers/*` | Worker adapters route verification to the canonical verifier; adapters and galleries must not invent a positive authenticity result. |
| QRON provenance | `workers/authichain-qron-provenance/` | Registers QRON assets and records mint metadata. Registration or mint status alone is not an authenticity verdict. |
| AgentZ | `agentz/` | Separate Python operations/control plane, not part of the JavaScript app build. Workflow permissions and side effects are governed by `docs/OPERATING_CHARTER.md` and `.github/autonomy.json`; start with dry-run. |
| Action continuity ledger | `src/lib/founder-exit/ledger.ts` | Tracks authorized agent actions, idempotency, evidence, and recovery. It is not the cash/revenue ledger and does not prove a blockchain transaction. |
| Economic records | `public.stripe_events`, `public.profiles`, `public.funnel_events`, `scripts/revenue-operator.ts` | Payment idempotency, entitlement, funnel stages, and revenue classification remain separate records. |
| Chain evidence | `agentz/core/blockchain.py`, `protocol/` | AgentZ can produce a simulated hash when no key is configured; treat an item as anchored only when there is a real transaction and independently checked evidence. The offline protocol verifier does not query chain state. |

## Operating references

- Deployment ownership and topology: `docs/NETWORK.md`, `config/cloudflare-estate.json`, and the deploy workflows. `docs/NETWORK.md` marks parts of its inventory as historical; verify live configuration before deployment changes.
- Capability inventory: `docs/CAPABILITIES.md`.
- Agent autonomy and approval boundaries: `docs/OPERATING_CHARTER.md` and `.github/autonomy.json`.
- Action and revenue evidence boundaries: `docs/AUTONOMOUS_ACTION_LEDGER.md`.

This map describes code ownership and evidence boundaries; it does not assert that every listed surface or workflow is currently deployed or enabled.
