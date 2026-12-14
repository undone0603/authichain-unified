# AgentZ buyer response capability

Run `python -m agentz.cli capabilities buyer-response lead.json` to classify
supplied public evidence and prepare a human-reviewed response. This is offline:
it does not search, contact prospects, send email/DMs, create checkout, accept
payment, or write to a CRM.

Input JSON contains `prospect`, `contact_route`, `evidence[]`, and optionally
`buyer_authority_confirmed`, `budget_usd`, `explicit_commitment`,
`requested_problem`, `sample_finding`, and `delivery_readiness`.
Evidence kinds are `buyer_request`, `explicit_budget`, `paid_activity`,
`demand_search`, `listing_activity`, and `response_route`. Each item needs
an HTTPS source URL and timezone-aware ISO timestamp. Only evidence no older
than 30 days is used for active classifications.

Searches, listings, traffic, and market volume do not establish a buyer.
Confirmed buyer signal requires a fresh explicit buyer request, confirmed
authority, and explicit budget or commitment evidence. Commitment remains
`not_established` until separately recorded.

The $75/25-record offer and two-business-day turnaround appear only when all
four readiness flags are true: runner, exception report, evidence packaging,
and delivery replay have each passed end-to-end testing. Otherwise the draft
is interest-only and explicitly declines payment and turnaround promises.
Every output is draft-only and requires human review.
