# LAB-04 — A2A Agent Card Inspection & Messaging Verification (Scenarios #9, #10)

- **Objective:** Inspect A2A v1.0 Agent Cards, run `l0/1.0` handshake checks, verify A2A client/evidence tests, and identify vendored card drift (`CONF-005`).
- **Prerequisites:** Python 3.11+ w/ `pytest`, optional `curl.exe`.
- **Sources:** `workers/authichain-com/src/discovery-routes.ts`, `workers/authichain-signal/signal/src/signal-agent-card.mjs` (`CONF-005`), `agentz/tests/test_a2a_{client,evidence}.py`.
- **Setup & Run:** `python -m pytest -q agentz/tests/test_a2a_client.py agentz/tests/test_a2a_evidence.py` (plus read-only `GET https://authichain.com/.well-known/agent-card.json` & `GET https://authichain.com/.well-known/agent-hello?echo=lab04`).
- **Expected Output:** All pytest assertions pass (verified inside 27/27 QRON/GovChain/A2A run); `agent-hello` echoes `lab04`.
- **Negative Cases:** Missing `capabilities.extendedAgentCard: false`, legacy `X-PAYMENT` header mismatch (`CONF-005`), or missing `OPTIONS` CORS `ACAO: *`.
- **Validation:** Cite exact header & schema findings; do not patch vendored code directly downstream.
- **Cleanup:** None.
- **Instructor & Answer Key:** Producer must not certify its own A2A evidence bundle.
