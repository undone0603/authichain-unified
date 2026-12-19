#!/usr/bin/env bash
# Bind Claw's distinct bridge-caller, AgentZ read, and AgentZ run credentials.
#
# AGENTZ_API_URL is always bound (secret-only; a plaintext [vars] value makes
# wrangler secret put fail 10053). The three credentials are all-or-nothing:
#   AGENTZ_BRIDGE_API_KEY -> Worker binding AGENTZ_BRIDGE_API_KEY (Claw inbound auth)
#   AGENTZ_API_READ_KEY   -> Worker binding AGENTZ_API_READ_KEY (upstream GET)
#   AGENTZ_API_RUN_KEY    -> Worker binding AGENTZ_API_RUN_KEY (upstream POST)
#
# The AgentZ master AGENT_SECRET is deliberately never read or bound to Claw.
# The credentials-scope key is owner-controlled and is not bound to this Worker.
#
# Missing credentials are a warning + skip, preserving the $0 deploy path.
# Optional: WRANGLER_BIN (tests), AGENTZ_API_URL, WORKER_NAME.
# Never prints secret values.
set -euo pipefail

WORKER_NAME="${WORKER_NAME:-authichain-openclaw}"
AGENTZ_API_URL="${AGENTZ_API_URL:-https://agentz.authichain.com}"

put_secret() {
  local binding="$1"
  local value="$2"
  if [ -n "${WRANGLER_BIN:-}" ]; then
    printf '%s' "$value" | "$WRANGLER_BIN" secret put "$binding" --name "$WORKER_NAME"
  else
    printf '%s' "$value" | npx wrangler secret put "$binding" --name "$WORKER_NAME"
  fi
}

put_secret AGENTZ_API_URL "$AGENTZ_API_URL"

missing=()
for name in AGENTZ_BRIDGE_API_KEY AGENTZ_API_READ_KEY AGENTZ_API_RUN_KEY; do
  if [ -z "${!name:-}" ]; then missing+=("$name"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  printf '::warning::Missing %s — skipping all Claw bridge/read/run credential binds on %s. Worker deploy remains available on the $0 path.\n' "${missing[*]}" "$WORKER_NAME"
  exit 0
fi

put_secret AGENTZ_BRIDGE_API_KEY "$AGENTZ_BRIDGE_API_KEY"
put_secret AGENTZ_API_READ_KEY "$AGENTZ_API_READ_KEY"
put_secret AGENTZ_API_RUN_KEY "$AGENTZ_API_RUN_KEY"
echo "bound AgentZ bridge, read, and run credentials on ${WORKER_NAME}; values not logged"
