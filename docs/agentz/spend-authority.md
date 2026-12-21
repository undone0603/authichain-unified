# AgentZ spend authority

## Purpose and boundary

This is a general, owner-signed spend authorization mechanism for AgentZ. It
allows AgentZ to reserve a purchase without asking for a per-transaction human
approval **only when a current Ed25519 owner mandate already allows that exact
provider, purpose, currency and amount**.

The API is an authorization ledger, not a payment processor. It does not create
funds, move money, top up a wallet, provide card credentials, or execute a
provider checkout. A provider-specific executor must consume the reservation,
independently check the provider's prepaid balance and checkout amount, and
verify the receipt before posting settlement.

Hard boundaries are non-configurable in v1:

- Existing prepaid balance only. Credit, overdraft and wallet top-up are
  prohibited.
- Auto-reload, recurring charges and transfers are prohibited.
- USD only in v1. Amounts use integer cents; there are no floating-point amounts.
- Total budget is capped at USD 1,000, per-transaction at USD 250, and mandate
  lifetime at seven days.
- Exact lowercase provider domains and a closed purpose vocabulary are
  required. No wildcard providers.
- Revocation blocks new reservations. A settled reservation cannot be released.
- Ambiguous checkout outcomes must remain reserved pending reconciliation;
  never release or retry a transaction whose payment state is unknown.

## Owner key setup

The owner signing key is separate from AgentZ's own identity key. Do not reuse
the AgentZ runtime key, `AGENT_SECRET`, a RUN token, or the gift-owner token.

Generate a dedicated Ed25519 owner key **on an owner-controlled machine** and
keep the private key outside the repository and outside the AgentZ runtime:

```sh
openssl genpkey -algorithm ED25519 -out spend-owner-private.pem
openssl pkey -in spend-owner-private.pem -pubout -out spend-owner-public.pem
```

Configure the public key PEM on the AgentZ host as
`AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM`. The dedicated owner private key remains
under owner custody and is used only to sign mandate payloads.

The payment executor must have a separate Ed25519 identity, with its private
key held outside the AgentZ runtime and outside the repository. Configure only
its public key on AgentZ as `AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM`. This key
signs exact reservation outcome attestations after the adapter verifies the
provider's actual account, transaction state, amount, currency and receipt.
It is not the owner key or AgentZ runtime key.

Also configure two independent API credentials:

- `AGENT_SECRET_SPEND_OWNER`: only the owner can issue, inspect or revoke a
  mandate.
- `AGENT_SECRET_SPEND_EXECUTOR`: only the payment executor can look up
  reservations, record verified settlement or release a reservation after
  proving that no charge occurred.

Neither secret is interchangeable with `AGENT_SECRET`, `AGENT_SECRET_RUN`,
or `AGENT_SECRET_GIFT_OWNER`. Missing configuration fails closed.

## Issue a mandate

Create a JSON payload that conforms exactly to
`authichain.agent-spend-mandate.v1`. Example policy for an existing USD 12
prepaid balance (illustrative only; replace the funding reference with the exact
provider account ID or owner-defined opaque alias; this does not fund or connect an account):

```json
{
  "schema": "authichain.agent-spend-mandate.v1",
  "mandate_id": "owner-20261221-acquisition-01",
  "issuer": "owner",
  "agent_id": "did:web:authichain.com:agents:agentz",
  "currency": "USD",
  "funding_account_ref": "tinyfish:account-main",
  "max_total_minor": 1200,
  "max_daily_minor": 1200,
  "max_per_transaction_minor": 500,
  "max_transactions": 5,
  "provider_allowlist": ["agent.tinyfish.ai"],
  "purpose_allowlist": ["acquisition_research", "checkout_verification"],
  "not_before": "2026-12-21T00:00:00Z",
  "expires_at": "2026-12-22T00:00:00Z",
  "funding_mode": "prepaid_balance",
  "allow_auto_reload": false,
  "allow_recurring": false,
  "allow_transfers": false,
  "allow_credit": false
}
```

All fields and their values are signed. Use the offline helper to produce the
Ed25519 signature:

```sh
python scripts/agentz/sign-spend-mandate.py \
  --payload spend-mandate.json \
  --private-key spend-owner-private.pem
```

Send the emitted `mandate` and `signature_b64` to
`POST /agentz/spend/mandate` with the dedicated owner bearer token. The API
verifies the signature against `AGENTZ_SPEND_OWNER_PUBLIC_KEY_PEM` before it
activates the policy. A new mandate deactivates the previous one. Use
`DELETE /agentz/spend/mandate` to revoke immediately.

## Agent spend cycle

1. AgentZ calls `POST /agentz/spend/reservations` using its RUN token, with
   exact provider domain, approved purpose, amount in integer cents, USD and
   a unique idempotency key.
2. AgentZ atomically reserves the amount against the mandate's total, UTC-day,
   per-transaction and transaction-count limits. A successful response says
   `approval_required=false`, but also `payment_executed=false`.
3. A provider-specific executor uses its separate executor token to fetch
   `GET /agentz/spend/reservations/{reservation_id}`. It must verify the
   active mandate, exact `funding_account_ref`, provider and amount; check
   the available prepaid balance; use the reservation ID as its idempotency
   key; and refuse add-ons, auto-reload, recurring terms, transfers, credit,
   or changed totals.
4. The separately operated executor signs a canonical outcome attestation
   containing the reservation ID, mandate ID, funding account, provider,
   purpose, integer amount, currency, idempotency key, provider transaction
   reference, receipt SHA-256, outcome, and verification timestamp. AgentZ
   verifies this Ed25519 signature using
   `AGENTZ_SPEND_EXECUTOR_PUBLIC_KEY_PEM`.
5. Only after independently verifying a settled provider receipt may the
   executor call `POST /agentz/spend/reservations/{reservation_id}/settle`.
   Only after independently verifying that no charge occurred may it call
   `POST /agentz/spend/reservations/{reservation_id}/release` with a
   signed `not_charged` outcome and reason. Unknown outcomes stay reserved.

The ledger stores the mandate, owner-key fingerprint, reservations, receipt
hashes, executor-attestation hashes and append-only audit events. It does not store card numbers, reusable
payment tokens, bank credentials or raw receipts.

## Current integration status

The policy, API, reservation ledger, and separate TinyFish executor do not automatically bind themselves
to every third-party agent wallet. In particular, the TinyFish connector
wallet is separate from AgentZ's runtime and cannot consume an AgentZ
reservation until a provider-specific executor is implemented and connected
to the same funded account. This PR does not add a wallet, switch accounts,
top up funds, execute purchases, or make a live payment.

The owner must configure the dedicated owner public key and owner API token on
the AgentZ host. The separate executor runs outside the AgentZ API process and
holds its own Ed25519 private key, executor API token, and
`AGENTZ_TINYFISH_SPEND_API_KEY`. The executor's expected account alias is
`AGENTZ_TINYFISH_FUNDING_ACCOUNT_REF`; it must exactly match the signed
`funding_account_ref` in every reservation. The wallet API does not return a
stable provider account ID, so the owner must create the API key while signed
into the intended TinyFish account, retain the key only in the executor's
secret environment, and attest to the alias. Never put the spend API key in
chat, source control, build logs, or the AgentZ API environment.

The executor only starts one strict-mode automation run after an atomic
one-shot claim and a live wallet preflight. It pins the TinyFish run ID and
pre-call wallet snapshot before polling. It settles the actual step cost using
the published TinyFish Agent step rate and checks the before/after wallet delta.
It refuses negative balances, auto-reload, pending top-ups, changed prices,
insufficient pre-funding, wallet deltas that do not reconcile, and changed
funding references. A timeout or ambiguous POST is never retried or released
automatically; it remains reserved for manual reconciliation.

The adapter's current published rate ceiling is USD 0.016 per TinyFish Agent
step, hard capped at 50 steps and 300 seconds per run. This is a rate-derived
reservation ceiling, not authorization to spend: a valid, owner-signed
mandate and a settled, funded balance are both required.

Live spend remains disabled until the correct funded account has been signed
into, a new API key is secured on the executor, the owner and executor keys
are provisioned separately, all required CI passes, and the adapter receives
independent code review.
