# AgentZ buyer response capability

Run `python -m agentz.cli capabilities buyer-response lead.json` to classify
supplied public evidence and prepare a human-reviewed response. This is offline:
it does not search, contact prospects, send email/DMs, create checkout, accept
payment, or write to a CRM. Submitted HTTPS links and summaries are not
independently authenticated by this tool.

Input JSON contains `prospect`, `contact_route`, and `evidence[]`, plus
optional `budget_usd`, `requested_problem`, `sample_finding`, and
`delivery_readiness`. Evidence kinds are `buyer_request`,
`buyer_authority`, `explicit_budget`, `explicit_commitment`,
`paid_activity`, `demand_search`, `listing_activity`, and
`response_route`. Each item needs an HTTPS source URL and timezone-aware
ISO timestamp. Only evidence no older than 30 days is used for active
classifications.

A qualified buyer signal requires separate fresh records for an explicit
buyer request and buyer authority, plus either an explicit budget record with
a finite positive `budget_usd` or an explicit commitment record. This is only
a classification of supplied evidence and remains
`qualified_buyer_signal_pending_independent_verification`; it is not proof
of buyer identity, authority, consent, payment, or acceptance. Caller-supplied
authority/commitment booleans do not qualify.

The paid $75/25-record offer and two-business-day turnaround are deliberately
disabled in this offline version. Caller-supplied readiness booleans are not
independent end-to-end test attestations and cannot unlock payment or delivery
promises. The output remains interest-only until a separately implemented,
independently verifiable delivery attestation is validated. Every output is
draft-only, requires human review, and has sending disabled.
