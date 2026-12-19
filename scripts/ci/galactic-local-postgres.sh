#!/usr/bin/env bash
# Reproduction only; refuses an occupied local port. No production credential.
set -euo pipefail
cd "$(dirname "$0")/../.."
if ss -ltnH 'sport = :5432' | grep -q .; then echo LOCAL_TEST_PORT_OCCUPIED >&2; exit 3; fi
docker image inspect postgres:17-alpine >/dev/null
name="galactic-ci-$$"
pw="$(python3 -c 'import secrets;print(secrets.token_hex(24))')"
docker run --pull never --rm -d --name "$name" -p 127.0.0.1:5432:5432 -e POSTGRES_USER=dpp_ci -e POSTGRES_DB=dpp_ci -e POSTGRES_PASSWORD="$pw" postgres:17-alpine >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
ready=false
for i in $(seq 1 45); do
 if docker exec -e PGPASSWORD="$pw" "$name" psql -h 127.0.0.1 -X -qAt -v ON_ERROR_STOP=1 -U dpp_ci -d dpp_ci -c 'SELECT 1' 2>/dev/null | grep -qx 1; then ready=true; break; fi
 sleep 1
done
test "$ready" = true
docker exec -e PGPASSWORD="$pw" "$name" psql -h 127.0.0.1 -X -qAt -v ON_ERROR_STOP=1 -U dpp_ci -d dpp_ci -c 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;'
env -u SUPABASE_SERVICE_ROLE_KEY CIRCLECI=true DPP_ISOLATED_POSTGRES=true DPP_TEST_DATABASE_URL="postgresql://dpp_ci:$pw@127.0.0.1:5432/dpp_ci" node scripts/ci/galactic-isolated-postgres.mjs
echo EXACT_CI_POSTGRES_HARNESS_PASS
