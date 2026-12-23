# Superseded by SI remote broker conformance v2

This v1 note is retained as historical context only. The current authority and scheduler contract is documented in [`SI_REMOTE_BROKER_CONFORMANCE_V2.md`](./SI_REMOTE_BROKER_CONFORMANCE_V2.md). In particular, reusable standing delegation is a separately owner-signed, revocable JWS; each scheduled task has its own owner-signed single-use task grant; and the broker consumes both the task-grant JTI and the AgentZ request JTI. Do not implement or deploy v1 semantics.
