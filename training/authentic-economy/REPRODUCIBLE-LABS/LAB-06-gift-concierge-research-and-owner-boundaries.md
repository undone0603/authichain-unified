# LAB-06 — Gift Concierge Research & Owner Approval Boundaries (Scenarios #12, #13)

- **Objective:** Run autonomous public gift research and prove purchasing requires exact owner approval with zero payment credentials exposed.
- **Prerequisites:** Python 3.11+ w/ `pytest`. Zero real cards or spending.
- **Sources:** `agentz/core/gift_concierge.py`, `scripts/verification/gift_concierge_verifier.py` (`PR #3037`), `agentz/tests/test_gift_concierge*.py`.
- **Setup & Run:** `python -m pytest -v scripts/verification/test_gift_concierge_verifier.py agentz/tests/test_gift_concierge.py agentz/tests/test_gift_concierge_api.py`
- **Expected Output:** **`26/26 PASS`** on `origin/main` (open `PR #3038` adds 3 E2E demo tests = `29/29`).
- **Negative Cases:** `+$0.01` tamper, merchant swap, return-policy change, revoked ID, forbidden credential fields (`card_number`, `cvv`, `reusable_payment_token`), and `live_checkout_enabled=True` all fail closed.
- **Validation:** Confirm AST test verifies **zero `agentz` imports** inside `gift_concierge_verifier.py`.
- **Cleanup:** None.
- **Instructor & Answer Key:** Research ≠ purchasing authority; returnability screen ≠ legal refund guarantee.
