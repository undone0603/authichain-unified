# AgentZ Operator Course (Track C / Modules 3 & 10)

> **Baseline:** `undone0603/authichain-unified` @ `7e5aeb78f`
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Execution Authority (Not Trust Authority)

AgentZ (`agentz/`, 25 subdirectories) owns workflow registry, dependency resolution, `dry-run` / `confirm` / `auto` modes, durable scheduling, leases, replay prevention, recovery, operational audit logs, credential preflight, read-only discovery, and release observation. **AgentZ never certifies its own work as independently verified.**

## 2. Durable Queues, Leases & Recovery (`agentz/cloudflare-mcp/`)

Tested against in-memory `node:sqlite` (`scheduler-recovery.test.mjs`, **`8/8 PASS`**):
1. `CHECK(authorization_class IN ('read_only_public'))` blocks non-read-only writes inside the database schema.
2. Per-task `max_attempts` (`1..10`, default `3`); terminal failure sets `completed_at`.
3. Expired pending tasks emit `expired` event + outcome and are **never fetched** (`expirePending()` is idempotent).
4. Expired running leases recover safely while respecting `max_attempts`.
5. Migration `0003_scheduler_recovery.sql` recovers pre-lease `running` rows once with `outcome='unknown'`.

## 3. Least-Privilege & Operational Conflict Precedence (Module 10)

- **Remediated:** `agentz/core/health.py` (`PR #3034`, `1501eae67`) and `agentz/core/pulse.py` (`PR #3035`, `265e3d3a2`) moved off `SUPABASE_SERVICE_ROLE_KEY` to anon keys + bounded timeouts + live Cloudflare health check.
- **Remaining gap (`CONF-006`):** `agentz/core/credentials.py:44,267`, `agentz/api/billing_webhook.py:35`, `agentz/api/main.py:65`, `agentz/core/governor.py:481`, `agentz/core/grants_pipeline.py:32`.
- **Conflict Precedence:** (1) Law/contracts → (2) Security & auth boundaries → (3) Verified production behavior → (4) Current source → (5) Current tests/CI → (6) Current docs → (7) Historical records (see `docs/NETWORK.md` banner vs July 15 section).
- **Lab:** [`REPRODUCIBLE-LABS/LAB-04-agentz-workflow-authorization-and-leases.md`](REPRODUCIBLE-LABS/LAB-04-agentz-workflow-authorization-and-leases.md).
