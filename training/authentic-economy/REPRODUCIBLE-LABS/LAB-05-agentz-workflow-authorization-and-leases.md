# LAB-05 — AgentZ Workflow Authorization, Leases & Replay Recovery (Scenario #11)

- **Objective:** Prove DB-level `read_only_public` enforcement, retry caps, pre-fetch expiry, and once-only lease recovery.
- **Prerequisites:** Node.js 22+ (`node:sqlite`, `node:test`).
- **Sources:** `agentz/cloudflare-mcp/migrations/{0002_lease_recovery,0003_scheduler_recovery}.sql`, `agentz/cloudflare-mcp/scheduler-recovery.test.mjs`.
- **Setup & Run:** `node --test agentz/cloudflare-mcp/scheduler-recovery.test.mjs`
- **Expected Output:** **`8/8 PASS`**, `fail 0`.
- **Negative Cases:** Inserting `authorization_class='write'` throws SQL `CHECK` error; `max_attempts=0` or `11` rejected; expired task yields `fetched === 0`.
- **Validation:** Verify `0003` recovers legacy rows once with `outcome='unknown'`.
- **Troubleshooting:** Requires Node 22+ built-in `node:sqlite`.
- **Cleanup:** None (`:memory:` SQLite).
- **Instructor & Answer Key:** Enforce authorization invariants inside the schema, not just prompts.
