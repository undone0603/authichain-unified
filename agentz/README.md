# AgentZ: AuthiChain Autonomous Launch

The `agentz/` directory contains the control-plane layer for autonomous operational workflows.

## Core Features

- **Workflow Registry**: Centralized declaration of operational tasks.
- **Operational Modes**: `dry-run`, `confirm`, `auto`.
- **Dependency Resolution**: Automated task ordering.
- **Audit Logging**: Comprehensive run history.

## Getting Started

1. Install AgentZ as a package, pinned to the host lock, from the repo root:
   `pip install -c requirements-agentz.txt -e '.[test]'`.
   This adds an `agentz` command that works from any folder. The editable
   install runs the checkout's code, the same as `python -m agentz.cli` did.
   `requirements-agentz.txt` stays the exact lock for the protected host image.
   The release unit is the wheel: `pip wheel --no-deps .` builds `agentz-<version>.whl`,
   with the version taken from `agentz/__init__.py`.
2. Configure environment variables.
3. List workflows: `python -m agentz.cli list`
4. Credential inventory (names, status, length — never values): `python -m agentz.cli creds --critical`
5. Run a workflow by **registry id**: `python -m agentz.cli run launch_governor --mode dry-run`

`run` defaults to `--mode confirm` and goes through the registry runner (credential preflight + audit log). `run --all --mode auto` is refused.

Repo integration audit (writes nothing in dry-run; `auto` refreshes only `docs/NETWORK.md` and `docs/operations/REPO-INTEGRATION-AUDIT.md`):

```bash
python -m agentz.cli run repo_audit_integrate --mode dry-run
```

Taskmarket (read-only pick; the CLI signs later, this workflow never does):

```bash
python -m agentz.cli run taskmarket_cycle --mode dry-run
```

The picker is `agentz/core/taskmarket.py`. It chooses one open Base USDC worker task and prints the CLI command. It does not claim, submit, stake, or treat the task as Stripe revenue. Procedure: `agentz/knowledge/TASKMARKET.md`.
Power-user product automations (public rails, wait_buyer, X draft pack, OpenClaw handoff; dry-run sends no HTTP):

```bash
python -m agentz.cli run power_user_ops --mode dry-run
```

OpenClaw drop-in: `agentz/openclaw/POWER_USER.md`. Live X publish stays on AgentZ `xurl`, not this CLI.

TinyFish MCP read-only search/fetch (on headless hosts, supply a protected
`TINYFISH_API_KEY`; Node.js/npx is only needed for local OAuth fallback):

```bash
python -m agentz.cli tinyfish search 'Agent2Agent protocol' --dry-run
python -m agentz.cli tinyfish search 'Agent2Agent protocol'
python -m agentz.cli tinyfish fetch_content https://github.com/a2aproject/a2a
```

The optional AgentZ discovery workflow is an **opt-in read-only A2A scout**.
It is disabled by default. Live dispatch still sends **0 outbound messages,
0 comments, and 0 posts**. Search snippets are untrusted; prompt-injection
and any instruction to send or disclose secrets are refused. No hardcoded
secrets, street address, or phone number are stored in this path.

```bash
python -m agentz.cli run tinyfish_a2a_scout --mode dry-run
python -m agentz.cli run tinyfish_a2a_scout --mode confirm
```

Its daemon schedule remains disabled until the host sets
`AGENTZ_TINYFISH_SCOUT_ENABLED=true`, `AGENTZ_TINYFISH_FREE_TIER_CONFIRMED=true`,
secures `TINYFISH_API_KEY`,
and configures `AGENTZ_TINYFISH_SCOUT_STATE_DIR` on a durable mounted volume.
The daemon permits one research _attempt_ per UTC date, without outreach.
If the state volume is missing, it refuses to run.

See [AgentZ + TinyFish MCP](../docs/operations/AGENTZ_TINYFISH_MCP.md) for
OAuth setup and the explicit boundary excluding browser automations and paid actions.

See `../docs/launch-governor.md` and `../docs/technical-reference/` for API and workflow details.


### MCP protocol guidance

Before adding or changing an AgentZ MCP client, read
[Official MCP Protocol Guidance](knowledge/MCP_PROTOCOL_GUIDANCE.md).
It distinguishes the current 2026-07-28 stateless protocol from legacy
handshake servers, records the verified Microsoft Learn documentation route,
and defines AgentZ's discovery, allowlist, authorization, and evidence rules.
A successful MCP test does not establish production deployment or external
business approval.

## Running the API

`uvicorn agentz.api.main:app` from the repo root.

- `AGENT_SECRET` must be set in that shell, to the same value claw holds as
  `AGENTZ_API_KEY`. Without it every token-protected route (including
  `/architect/cycle`) returns 503 on purpose: it fails closed. Optional
  `AGENT_SECRET_READ`, `AGENT_SECRET_RUN`, and `AGENT_SECRET_CREDENTIALS`
  split that bearer into scopes; when only `AGENT_SECRET` is set, behavior
  is unchanged. CORS origins default to the apex hosts in `agentz/api/cors.py`
  (`AGENTZ_CORS_ORIGINS` replaces the list; `*` is refused). SSE clients
  authenticate with `Authorization: Bearer` or an HttpOnly cookie from
  `POST /launch/sse/session` — not `?token=`. On-chain `anchor_identity`
  sign/send stays off unless `AGENTZ_CHAIN_SIGNING_ENABLED=true` and the
  chain, destination, value and gas allowlists pass.

- `/scan` verifies a scan only when the request carries a signed `record`
  (optional `anchor`) per `protocol/SPEC.md`. `agentz/core/signature.py` runs it
  through `protocol/verifier.mjs`, so `node` must be on `PATH` (or set
  `AGENTZ_NODE_BIN`). The signing key must be listed in
  `AGENTZ_TRUSTED_ISSUERS` (comma-separated `did:key`s), and the record's
  `credentialSubject.id` must equal the product's `metadata.subject_id`.
  Anything missing leaves the signature `not_checked` and the scan unverified.
- `$QRON` rewards on `/scan` and redemptions on `/redeem` are simulated and say
  so (`simulated: true`); nothing is minted or burned on-chain.

## Control plane

The read-only deployment control plane is available at `GET /control-plane/state` and returns normalized GitHub, GitLab, Vercel, and optionally Cloudflare Workers/Pages state. It correlates provider commits to the authoritative GitHub `main` commit and emits a conservative release gate: `deploy_eligible`, `blocked`, or `observe_only`.

Cloudflare Worker deployment APIs expose the active deployment and version IDs; Cloudflare Pages deployments expose the trigger branch and commit hash. These APIs are observation-only here. Provider mutations remain in the existing governed workflows.

## Voice + Vision console (local, opt-in, no hosted inference)

AgentZ can take a spoken question with a photo, camera snapshot or shared-screen
frame, analyze that still image with **your local vision-capable model**, and
speak its response in your browser. It is observation-only: no autonomous
browsing, payments, publishing, merges, or deployments are triggered.

1. Run a local OpenAI-compatible **vision** model through LM Studio or a
   compatible local server (an ordinary text-only model cannot see images).
2. Configure these on the machine running AgentZ (do not commit secrets):

   `AGENT_SECRET=<your existing private operator secret>`

   `AGENTZ_VOICE_VISION_ENABLED=true`

   `AGENTZ_VISION_MODEL=<the installed model's exact ID>`

   `AGENTZ_VISION_ENDPOINT=http://127.0.0.1:1234/v1/chat/completions`

   If LM Studio runs on a private LAN host, use its private IP endpoint
   instead. Public hosts and HTTPS cloud inference endpoints are deliberately
   rejected. No new hosted model subscription is required.
3. From the repository root, run:
   `uvicorn agentz.api.main:app --host 127.0.0.1 --port 8000`
4. On the same computer open
   `http://127.0.0.1:8000/agentz/voice-vision`, enter `AGENT_SECRET`
   in the password field, tap **Start speaking**, then **Capture camera** or
   **Capture screen**, then **Observe and respond**. The answer is displayed
   and read aloud. An image file and typed question also work.

The API never echoes the operator secret or local-model token and never
persists uploaded frames. The UI sends one resized still image per request,
not a live video feed. Camera/screen permissions are explicitly user-granted.
Browser speech recognition availability varies; some browsers send audio to
their speech provider. Use typed input if fully local speech transcription is
required. Browser speech synthesis is used for spoken answers. This console
is intentionally localhost-only and disabled unless opted in. The vision
endpoint and tests are at `agentz/api/voice_vision.py` and
`agentz/tests/test_agentz_voice_vision.py`.

## CI scope

CircleCI reports `ci/circleci: agentz-quality-gate` for AgentZ and
`ci/circleci: authichain-quality-gate` for the web app; the required
`ci/circleci: main-quality-gate` passes when both do. A PR that only touches
`agentz/`, `docs/agentz/`, `pyproject.toml` or `requirements-agentz.txt`
skips the AuthiChain jobs, and a PR confined to AuthiChain app roots skips the
AgentZ job. The rules, and what counts as shared, live in
`scripts/ci/ci-scope.mjs`. Anything shared or unclear runs both.


## Owner gift concierge (public research + budgeted returnable workflow)

AgentZ includes a gift-concierge API that uses the existing network-isolated
public browser. It does not call TinyFish, use paid search, inspect browser
history, reuse merchant sessions, or pass operator/payment secrets into the
browser process.

- POST /gifts/research finds public gift ideas from an occasion, optional
  interests, and an optional research budget. Personal context is excluded
  unless the caller explicitly sets owner_context_opt_in=true.
- POST /gifts/snapshot captures a public product page or official returns
  page and returns the exact text snapshot plus SHA-256.
- POST /gifts/intents records a proposed gift, item price, tax, shipping,
  product snapshot, and return-policy snapshot in a private SQLite ledger.
- The owner reviews the exact captured return-policy hash at
  POST /gifts/intents/{id}/returnability-review. Eligibility requires a
  minimum 30-day return window, a full refund of the complete paid total
  (item + tax + original shipping), free return shipping, no restocking fee,
  and no final-sale exclusion. The owner must attest to each condition after
  reading the captured official policy.
- POST /gifts/intents/{id}/approve authorizes one exact product and exact
  delivered total. Alternatively, the owner can issue a short-lived standing
  mandate at POST /gifts/mandate: total budget, per-gift cap, maximum number
  of gifts, exact merchant allowlist, already-reviewed return-policy hashes,
  and expiry (at most 30 days). A zero budget revokes the mandate. No mandate
  is active by default.
- AgentZ can reserve an item under that mandate using
  POST /gifts/intents/{id}/authorize-under-mandate. It cannot edit or extend
  the mandate. Budgets, item caps, count, merchant, policy hash, and expiry
  are enforced by the SQLite ledger.
- GET /gifts/intents/{id}/evidence returns a private evidence packet. No
  paper/gift receipt is placed in the package; the private ledger retains
  product and policy snapshots, hashes, owner authorization, and (after a
  future approved checkout integration) order, payment, tracking, and return
  deadline references.

### Owner and payment boundaries

Set a dedicated AGENT_SECRET_GIFT_OWNER token on the AgentZ host. It is
not interchangeable with AGENT_SECRET, AGENT_SECRET_RUN, or a read token.
Only that dedicated token can approve return terms, approve an exact item,
create/revoke the standing budget, or read private evidence. Do not send this
token to the browser or any shopping site.

Set AGENTZ_GIFT_DB to a private durable path if the AgentZ runtime is
containerized; the default agentz/logs/gift-intents.sqlite3 is local-file
storage and may not survive an ephemeral container replacement. Restrict the
database and parent directory to the AgentZ service account.

Actual checkout is deliberately disabled in this change. The API endpoint
POST /gifts/intents/{id}/purchase returns 503 until a merchant-specific,
reviewed checkout adapter is added. That adapter must use a separate
tokenized payment executor/vault, enforce an exact final total and idempotency,
and never expose a card, bank credential, reusable payment token, or owner
secret to the browser. No payment attempt is made by the current code.

"100% returnable" is implemented as a strict, owner-reviewed policy-eligibility
screen, not a guarantee that a merchant will honor a return. Return windows,
condition requirements, seller discretion, and policy changes can still affect
a real refund. Re-capture and re-review a policy if the merchant changes it.
The evidence ledger is intended to make a no-paper-receipt gift traceable and
returnable; it never fabricates a receipt or claims an order happened without
a real checkout and payment record.

### API scope

- Research, public snapshots and draft creation: AgentZ RUN token.
- Per-item approval, return-policy attestation, standing mandate, and private
  evidence: dedicated owner token only.
- AgentZ mandate reservation: AgentZ RUN token, but only within the owner's
  current mandate.
- Checkout: blocked until the separate adapter exists and passes review.

The parked Cloudflare Containers Worker is not deployed by this feature.
No paid Workers plan, new service, merchant account, or payment credential is
required for the public research and proposal workflow.


### Self-building budget from independently settled external receipts

The owner can optionally configure POST /gifts/budget-builder using the
dedicated gift-owner token. This defines a finite allocation rule; it does not
create money or authorize access to the owner's personal bank or card.

Required controls include:
- A specific Base USDC receiving address and an allowlist of external payer
  wallets. The receiver cannot fund itself; owner/internal wallets should be
  excluded and must not be added to the approved external payer list.
- The percentage of each independently verified incoming settlement to
  allocate (1-25%), a hard total ceiling (maximum $5,000), a per-gift ceiling
  (maximum $1,000), a maximum count of gifts, and an expiry no more than 30
  days out.
- Exact merchant domains and hashes of return policies already captured and
  owner-reviewed for those merchants.
- A minimum 64-confirmation Base finality threshold by default.

AgentZ cannot submit an arbitrary proof object to the public API. The RUN-scoped
POST /gifts/budget/credit-settlement accepts only a Base transaction hash.
AgentZ independently fetches its transaction receipt and block using the
read-only Base RPC verifier, and credits the allocation only if the proof
confirms the Base USDC contract, successful receipt, one transfer to the
owner-configured receiver, EIP-3009 AuthorizationUsed by an allowlisted
external payer, matching block hash, and the configured finality threshold.
A transaction hash can be credited only once. Internal/self-funded transfers,
unlisted payer wallets, other chains, other tokens, and caller-supplied proof
JSON are rejected.

AgentZ can reserve a reviewed proposal within this balance at
POST /gifts/intents/{id}/authorize-from-earned-budget. The ledger counts
approved/purchasing/purchased reservations against the total cap and gift
count. The owner can pause the accumulator at
POST /gifts/budget-builder/disable.

The owner-only GET /gifts/budget-builder/evidence returns every credited
settlement's retained proof summary, transaction/block references and SHA-256.
The standard gift evidence packet also retains the exact private digital
merchant order-receipt snapshot and its SHA-256 when a future approved checkout
adapter is active. That receipt stays out of the delivered gift package.

Synthetic funds are test fixtures only. They test allocation arithmetic,
duplicate rejection, payer allowlists and budget enforcement in local tests.
They are not placed on-chain, are not accepted by the live transaction-hash
endpoint, and are not reported as revenue. No real checkout or transfer occurs
in the current feature branch.

Before any production checkout is enabled, an independently reviewed adapter
must use a separate tokenized payment vault, enforce the exact approved total
and idempotency, save the digital receipt privately, retain an order/payment
reference and return deadline, and reconcile unknown outcomes without retrying
a possibly charged transaction.


### Sim.ai workflow connector package

The least-privilege HTTP contract is in
agentz/integrations/sim-gift-concierge.openapi.yaml. It contains only RUN-scoped
operations for public research, page capture, proposal creation, aggregate
earned-budget status, budget reservation and non-private intent status.

The Sim workflow must use a dedicated AgentZ RUN token stored as a Sim secret.
Never provide AGENT_SECRET_GIFT_OWNER to Sim. Owner-only policy review,
budget-builder setup/revocation, exact item approval and private evidence remain
outside the agent tool list. The API spec's intended host is a deployment
placeholder until the live AgentZ HTTPS origin has been verified.

An owner can approve a specific merchant + exact return-policy SHA-256 pair
once, then include that pair in the earned-budget policy. Subsequent gift
proposals at that merchant may inherit that same reviewed returnability
decision only if the exact policy hash is unchanged and the active owner policy
still allowlists the merchant/hash pair. Any policy change requires a new
owner review and removes the prior per-item approval.


## General AgentZ spend authority

The separate owner-signed spend mandate and reservation ledger are documented
in [spend-authority.md](../docs/agentz/spend-authority.md). This is distinct
from the gift-only mandate. A dedicated Ed25519 owner public key and separate
owner/executor credentials are required. AgentZ may reserve funds within exact
provider, purpose and amount limits without per-transaction approval, but only
a provider-specific executor can make the payment. The API does not top up,
transfer, or execute purchases by itself. TinyFish remains a separate wallet
until a reviewed adapter is connected to the same funded account.
