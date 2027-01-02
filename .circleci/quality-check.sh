#!/usr/bin/env bash
# Invoked under GNU timeout by config.yml. One deadline covers setup and checks.
set -euo pipefail

task="${1:?missing quality check name}"
case "$task" in
  quality|typecheck-ratchet|test-workers|test-other|build|extras|agentz|gha-parity|contracts) ;;
  *) echo "Unknown quality check: $task" >&2; exit 2 ;;
esac

test "$(git rev-parse HEAD)" = "${CIRCLE_SHA1:?missing pipeline revision}"
# Skip only when scripts/ci/ci-scope.mjs proves the non-main diff cannot
# affect this task (archive-only, or the other product only); errors run full.
if [ "$task" != "quality" ]; then
  scope="$(node scripts/ci/ci-scope.mjs "$task")" || scope="full"
  if [ "$scope" = "skip" ]; then
    echo "Scoped CI fast path: $task not affected by the diff at exact HEAD"
    exit 0
  fi
fi
# Keep Corepack shims in the unprivileged user's PATH.
mkdir -p "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"
corepack enable --install-directory "$HOME/.local/bin"
corepack prepare pnpm@10.28.2 --activate
pnpm config set store-dir ~/.pnpm-store
# The AgentZ task is Python plus dependency-free node:test suites.
if [ "$task" != "agentz" ]; then
  pnpm install --frozen-lockfile --prefer-offline
fi

case "$task" in
  quality)
    node --test scripts/ci/ci-scope.test.mjs scripts/ci/check-secrets-format.test.mjs
    node --test scripts/ci/retired-secret-push.test.mjs
    pnpm check
    pnpm lint:ci
    node scripts/check-workflow-cannot-fail.mjs
    node scripts/ci/check-deploy-invariants.mjs
    node scripts/ci/check-node-test-runners.mjs
    node --test scripts/ci/check-node-test-runners.test.mjs
    # Mirror GitHub Actions Windows path safety in the existing offline gate.
    bash scripts/check-windows-paths.sh
    # Mirrors GitHub's gitleaks PR/push tree scan; SHA-pinned binary.
    bash .circleci/gitleaks-check.sh
    # Run x402's offline receipt and signed-delivery tests on the exact CircleCI SHA.
    # The static runner check alone does not execute these tests.
    node --test scripts/growth/x402-authenticated.test.mjs scripts/growth/x402-base-receipt.test.mjs scripts/growth/x402-reconcile.test.mjs workers/first-dollar-desk/src/facilitator-match.test.mjs workers/first-dollar-desk/src/onchain-cursor.test.mjs workers/first-dollar-desk/src/receipt-merge.test.mjs scripts/x402-inbound-receipts.test.mjs
    # Full payment-to-product fulfillment evidence chain; no credentials or network calls.
    node --test scripts/autonomy/fulfillment-private-report.test.mjs scripts/autonomy/full-chain-reconciliation.test.mjs
    # Independent negative-case tests for the human-free production release policy.
    node --test scripts/ci/autonomous-release-gate.test.mjs
    # CircleCI deploy pipeline credential boundary (.circleci/deploy.yml); offline.
    node --test scripts/ci/circleci-deploy-config.test.mjs
    # Bounded synthetic peer negative fixture: no network, keys, or payments.
    node --test scripts/alliances/peer-subject-binding-fixture.test.mjs
    # Descriptor-only A2A audit: no remote tasks, credentials, or paid calls.
    node --test scripts/alliances/a2a-card-evidence-audit.test.mjs
    # 2026 CycloneDX 1.6 SBOM generator self-tests (zero dependencies).
    node --test scripts/security/generate-sbom-2026.test.mjs
    ;;
  typecheck-ratchet) node scripts/typecheck-ratchet.mjs ;;
  gha-parity)
    # GitHub Actions cannot gate this repo: hosted runners are billing-locked
    # and the self-hosted laptop runners are offline, so these checks queued
    # forever. Run the same credential-free commands here on the exact SHA.
    # lint.yml (lint job) checks not already in the quality task.
    for f in scripts/autonomy/*.mjs; do
      node --check "$f"
    done
    node scripts/check-wrangler-durable-objects.mjs
    # scripts/ci/fork-runner-guard-scan.py (run by pr-runner-boundaries) needs PyYAML.
    if ! python3 -c 'import yaml' 2>/dev/null; then
      sudo apt-get update -qq
      sudo env DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends python3-yaml
    fi
    # lint.yml (test job): node:test suites with no workspace runner.
    node --experimental-strip-types --test scripts/autonomy/*.test.mjs scripts/ci/*.test.mjs scripts/agent-adoption/*.test.mjs agentz/reqbin-rest-mcp/test/reqbin-rest.test.mjs agentz/autonomy/task_execution_v01.test.mjs scripts/alliances/a2a-card-evidence-audit.test.mjs scripts/alliances/peer-subject-binding-fixture.test.mjs scripts/growth/x402-authenticated.test.mjs scripts/growth/x402-base-receipt.test.mjs scripts/growth/x402-reconcile.test.mjs scripts/__tests__/verify-demand.test.mjs protocol/qfs/envelope.test.mjs scripts/lib/b2b-send-policy.test.ts src/lib/generation-seal.test.ts worker-app/cron-dispatch.test.ts workers/authichain-verify-worker/src/protocol-verify.test.mjs workers/authichain-verify-worker/src/published-record.test.mjs workers/signal-edge/test/signal-edge.test.mjs sing-security-mcp-fixture/test/determinism.test.mjs workers/first-dollar-desk/src/facilitator-match.test.mjs workers/first-dollar-desk/src/onchain-cursor.test.mjs workers/first-dollar-desk/src/receipt-merge.test.mjs scripts/x402-inbound-receipts.test.mjs
    pnpm exec tsx --test protocol/qfs/envelope.test.mjs scripts/agent-identity/sign-evidence.test.mjs scripts/lib/b2b-send-policy.test.ts worker-app/cron-dispatch.test.ts workers/authichain-verify-worker/src/agent-d1-concurrency.node-test.mjs scripts/ops/merge-train.test.mjs packages/federation/test/envelope.test.mjs
    # honest-launch-gate.yml: claim regression only; live probes stay on its schedule.
    HONEST_GATE_LIVE=0 node scripts/launch/honest-launch-gate.mjs
    # vercel-deploy-guard.yml
    node scripts/guard-vercel-deploy.mjs --run
    # trust-lab.yml
    node protocol/adversarial/run.mjs --strict
    # aha-1-conformance.yml
    node --check protocol/aha-1/index.mjs
    node --check protocol/aha-1/index.test.mjs
    node --test protocol/aha-1/index.test.mjs
    # federation-conformance.yml
    node --check packages/federation/src/envelope.mjs
    node --test packages/federation/test/*.test.mjs
    # supabase-baseline.yml (offline history coverage; live drift needs a DB secret)
    node scripts/verify-supabase-baseline.mjs --run
    # autonomy-reconcile.yml check job (offline classification only, no API calls)
    node --test scripts/autonomy/reconcile-manifest.test.mjs
    node scripts/autonomy/reconcile.mjs --check
    # buyer-signals.yml verify-pr (syntax only; the collector never runs here)
    node --check scripts/growth/buyer-signals.mjs
    # cloudflare-estate-audit.yml (static config audit, no Cloudflare calls)
    node scripts/cloudflare/audit-estate.mjs
    # nightstamp-scan-gate.yml
    pnpm exec tsx scripts/nightstamp-scan-gate.ts
    # build-workers.yml: wrangler --dry-run of changed Workers, blank credentials.
    if [ "${CIRCLE_BRANCH:-}" = "main" ]; then
      GITHUB_EVENT_NAME=push node scripts/ci/build-workers.mjs
    else
      git fetch --quiet --no-tags --depth=1 origin main
      GITHUB_EVENT_NAME=pull_request node scripts/ci/build-workers.mjs
    fi
    ;;
  contracts)
    # contract-tests.yml / lint.yml: Hardhat suite (local in-process chain only).
    pnpm test:contracts
    ;;
  test-workers)
    pnpm test --filter='./workers/*' --continue=dependencies-successful
    ;;
  test-other)
    # Atomic checkout grants MUST pass against two separate PostgreSQL clients.
    # Avoid Vitest's conditional describe.skip when local server binaries are absent.
    # This container uses an unprivileged user and an ephemeral 127.0.0.1 cluster.
    # Job 14957 died at exit 124 with no output after the pnpm install line:
    # `apt-get update -qq` stalled on the package mirror and quietly consumed the
    # whole 1800s budget, which left authichain-quality-gate and main-quality-gate
    # not_run and blocked every merge on the repo. Bound the acquire phase so a
    # dead mirror fails in minutes with a named cause instead of eating the gate.
    export APT_ACQUIRE_OPTS="-o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 -o Acquire::Retries=3"
    echo "APT_PROOF_START $(date -u +%H:%M:%SZ)"
    if ! timeout 420 sudo apt-get update -qq $APT_ACQUIRE_OPTS; then
      echo "FAIL: apt-get update did not finish within 420s (package mirror unreachable)" >&2
      exit 1
    fi
    echo "APT_PROOF_UPDATE_OK $(date -u +%H:%M:%SZ)"
    # This suite starts its own cluster; skip Debian's redundant system cluster.
    if ! timeout 600 bash -c '
      set -euo pipefail
      sudo env DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends postgresql-common $APT_ACQUIRE_OPTS
      printf "create_main_cluster = false\n" | sudo tee /etc/postgresql-common/createcluster.conf >/dev/null
      sudo env DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends postgresql-16 $APT_ACQUIRE_OPTS
    '; then
      echo "FAIL: PostgreSQL server package install did not finish within 600s" >&2
      exit 1
    fi
    echo "APT_PROOF_INSTALL_OK $(date -u +%H:%M:%SZ)"
    if [ "$(id -u)" -eq 0 ]; then
      echo "FAIL: initdb cannot run as root; use the unprivileged CircleCI Docker user" >&2
      exit 1
    fi
    PG_BINDIR=""
    for dir in /usr/lib/postgresql/*/bin; do
      if [ -x "$dir/initdb" ] && [ -x "$dir/postgres" ]; then
        PG_BINDIR="$dir"
      fi
    done
    if [ -z "$PG_BINDIR" ]; then
      echo "FAIL: PostgreSQL initdb/postgres server binaries missing" >&2
      exit 1
    fi
    export PG_BINDIR CATALOG_GRANT_PG_REQUIRED=1
    echo "CATALOG_PG_PROOF_HEAD $(git rev-parse HEAD)"
    echo "CATALOG_PG_PROOF_SERVER $("$PG_BINDIR/postgres" --version)"
    sha256sum supabase/migrations/20261115180000_atomic_catalog_session_grants.sql
    # This MUST run five tests; absent binaries, skips, or failing assertions fail CI.
    pnpm exec vitest run src/lib/catalog-session-grant.concurrency.pg.test.ts --reporter=verbose
    # The Node executor has an ephemeral, synthetic PostgreSQL sidecar.
    # Exercise actual committed PL/pgSQL and concurrency before wider tests.
    node scripts/ci/dpp-isolated-postgres-replay.mjs
    pnpm --filter agent-browser exec playwright install --with-deps chromium
    pnpm test --filter='!./workers/*' --continue=dependencies-successful
    # The root Vitest suites are excluded from turbo test --filter='!.'.
    # GitHub's hosted lint job also runs them; do not silently skip here.
    pnpm exec vitest run
    ;;
  build)
    pnpm build
    # The verifier is a separate Vite/Workers Static Assets app and is not
    # included in the root Next.js build. Validate the exact deploy artifact.
    pnpm --dir apps/verifier-web build
    ;;
  extras)
    node scripts/check-drizzle-migrations.mjs
    ;;
  agentz)
    # Isolated synthetic Task Execution v0.1 acceptance and adversarial regressions.
    node --experimental-strip-types --test agentz/autonomy/task_execution_v01.test.mjs
    sudo apt-get update
    sudo apt-get install --yes --no-install-recommends python3-venv
    python3 -m venv /tmp/agentz-ci-venv
    /tmp/agentz-ci-venv/bin/python -m pip install -r requirements-agentz.txt
    mkdir -p /tmp/pytest-results
    # Mirror the GitHub AgentZ Autonomous CI and MCP focused verification.
    # agentz/tests includes browser guard, TinyFish, MCP, and local
    # voice+vision tests. Explicitly run on the exact CircleCI source SHA.
    export PYTHONPATH="$PWD"
    export TINYFISH_API_KEY=""
    export AGENTZ_TINYFISH_SCOUT_ENABLED=""
    # Offline integration contract for the self-hosted protected-origin workflow.
    # Executes its actual embedded probe against fake HTTP responses: no network,
    # production credentials, Cloudflare calls, or external service dependencies.
    /tmp/agentz-ci-venv/bin/python scripts/ops/test_agentz_health_only_workflow.py
    /tmp/agentz-ci-venv/bin/python -m pytest -q agentz/tests --junitxml=/tmp/pytest-results/agentz.xml
    /tmp/agentz-ci-venv/bin/python -m pytest -q interop/agentz-authichain/tests scripts/verification/test_buyer_verify_standalone.py
    PYTHONPATH="$PWD/protocol/python/src" /tmp/agentz-ci-venv/bin/python -m unittest discover -s protocol/python/tests -v
    # compliance-audit.yml: dry-run must be refused while the isolated capability broker is absent.
    if /tmp/agentz-ci-venv/bin/python -m agentz.workflows.runner --handler authichain_compliance_audit --mode dry-run; then
      echo "FAIL: compliance audit dry-run reached a handler without the isolated capability broker" >&2
     exit 1
    else
      rc=$?
     if [ "$rc" -ne 2 ]; then
       echo "FAIL: expected exit code 2 from firewall refusal, got $rc" >&2
       exit "$rc"
     fi
    fi
    echo "PASS: compliance audit dry-run is refused (exit 2) while the broker is absent"
    /tmp/agentz-ci-venv/bin/python - <<'PY'
from agentz.mcp_browser_server import mcp
assert mcp is not None, "AgentZ MCP server failed to import"
print("AgentZ MCP registration smoke: PASS")
PY
    # GitHub's tinyfish-offline also proves a dry run cannot turn into a
    # real network call when credentials are absent. Preserve that property.
    if /tmp/agentz-ci-venv/bin/python -m agentz.cli run tinyfish_a2a_scout --mode dry-run; then
      echo "FAIL: dry-run reached a handler without the isolated capability broker" >&2
      exit 1
    fi
    echo "PASS: dry-run is refused before handler dispatch while the broker is absent"
    if /tmp/agentz-ci-venv/bin/python -m agentz.cli run tinyfish_a2a_scout --mode confirm; then
      echo "FAIL: TinyFish scout accepted live mode without credentials" >&2
      exit 1
    fi
    echo "PASS: live scout is refused (containment or missing key; see next step for the key)"
    /tmp/agentz-ci-venv/bin/python - <<'PY'
import json
from agentz.core.runner import DEFAULT_AUDIT_LOG
rows = DEFAULT_AUDIT_LOG.read_text(encoding="utf-8").splitlines()
assert rows, "AgentZ wrote no run audit"
last = json.loads(rows[-1])
assert last["workflow_id"] == "tinyfish_a2a_scout", last
assert last["status"] == "blocked", last
print("PASS: audit records a blocked TinyFish live attempt")
PY
    # The #2792 containment gate refuses every live run before the credential
    # preflight, so the CLI check above no longer proves the key gate. Stub
    # only the admission function in this test process (production code is
    # unchanged), then assert the refusal is the missing-credential one.
    /tmp/agentz-ci-venv/bin/python - <<'PY'
import os, tempfile
from pathlib import Path
from agentz.core import runner, delegation, execution_boundary
from agentz.core.credentials import check_all
from agentz.core.modes import Mode

wf = runner.load_registry()["tinyfish_a2a_scout"]
assert wf.requires == ["tinyfish_api_key"], wf.requires
# Test-only seam: isolate credential preflight from the independent broker/authority gates.
runner.live_dispatch_denial = lambda *a, **k: None
delegation.execution_authority_denial = lambda *a, **k: None
execution_boundary.live_execution_boundary_denial = lambda *a, **k: None
log = Path(tempfile.mkdtemp()) / "runs.jsonl"
res = runner.execute(wf, Mode.CONFIRM, verbose=False, audit_log_path=log)
assert res.status == "blocked", res
assert res.notes.startswith("missing credentials:") and "tinyfish_api_key" in res.notes, res.notes
print("PASS: missing TinyFish key blocks live scout for the key reason")
# Expected-config control: with a key present the preflight is satisfied.
os.environ["TINYFISH_API_KEY"] = "ci-fixture-not-a-secret-0000"
present, missing = check_all(wf.requires)
assert present == ["tinyfish_api_key"] and not missing, (present, missing)
print("PASS: credential preflight accepts a present key")
PY
    # The wheel is the AgentZ release unit. Prove it builds, carries its data
    # files, and runs outside the repo with no PYTHONPATH, against the pins.
    rm -rf /tmp/agentz-wheel /tmp/agentz-site
    /tmp/agentz-ci-venv/bin/python -m pip wheel --no-deps --wheel-dir /tmp/agentz-wheel .
    /tmp/agentz-ci-venv/bin/python -m pip install --no-deps --target /tmp/agentz-site /tmp/agentz-wheel/agentz-*.whl
    (cd /tmp && env -u PYTHONPATH PYTHONPATH=/tmp/agentz-site /tmp/agentz-ci-venv/bin/python - <<'PY'
import importlib.resources as r, agentz
assert agentz.__file__.startswith("/tmp/agentz-site/"), agentz.__file__
for f in ("workflows/registry.yaml", "capabilities/registry.yaml", "core/schema.sql",
          "api/voice_vision_console.html", "goals/backlog.yaml"):
    assert r.files("agentz").joinpath(f).is_file(), f"wheel is missing agentz/{f}"
assert not r.files("agentz").joinpath("tests").is_dir(), "tests must not ship in the wheel"
print("AgentZ wheel", agentz.__version__, "data files: PASS")
PY
    cd /tmp && env -u PYTHONPATH PYTHONPATH=/tmp/agentz-site /tmp/agentz-ci-venv/bin/python -m agentz.cli list >/dev/null)
    echo "AgentZ wheel CLI outside the repo: PASS"
    # Real AgentZ edge/scheduler integration tests on the exact CircleCI SHA.
    # Credential-free and never deploys.
    node --test agentz/cloudflare-mcp/worker-runtime.test.mjs agentz/cloudflare-mcp/automation-integration.test.mjs agentz/cloudflare-mcp/memory-recovery.test.mjs agentz/cloudflare-mcp/scheduler-recovery.test.mjs agentz/cloudflare-mcp/binding-preflight.test.mjs
    ;;
esac
