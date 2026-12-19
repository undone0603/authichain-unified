#!/usr/bin/env bash
# Legacy owner-only provisioning helper for the AgentZ host's AGENT_SECRET master.
# This helper is NOT used by Claw and must never supply a Claw Worker credential.
# Claw uses AGENTZ_BRIDGE_API_KEY, AGENTZ_API_READ_KEY and AGENTZ_API_RUN_KEY.
# Never prints the value.
#
# If secrets.AGENT_SECRET is already set (any non-whitespace), reuse it for the
# owner-controlled local AgentZ host only.
# If empty/whitespace and DEV_TEAM_GITHUB_TOKEN or GH_PAT can write repo
# secrets, mint once, persist with `gh secret set AGENT_SECRET < file`
# (gh has no --body-file; do not put the value on argv via -b "$(cat …)"),
# and write the value to AGENT_SECRET_OUT for an owner-controlled host setup.
# (the Actions UI cannot read the secret back).
# If empty and no PAT, fail — owner must set AGENT_SECRET for host setup
# (do not paste into chat). Do not mint a throwaway key that the next run
# would rotate.
#
# Required: AGENT_SECRET_OUT
# Optional: AGENT_SECRET, DEV_TEAM_GITHUB_TOKEN, GH_PAT
set -euo pipefail

if [ -z "${AGENT_SECRET_OUT:-}" ]; then
  echo "::error::AGENT_SECRET_OUT is required"
  exit 1
fi

umask 077
mkdir -p "$(dirname "$AGENT_SECRET_OUT")"

# A blank / whitespace-only Actions secret must not be exported to the host setup.
# Keep the original value if it has any non-whitespace (do not trim a real key).
if [ -n "${AGENT_SECRET:-}" ] && [ -n "${AGENT_SECRET//[[:space:]]/}" ]; then
  printf '%s' "$AGENT_SECRET" > "$AGENT_SECRET_OUT"
  chmod 600 "$AGENT_SECRET_OUT"
  if [ ! -s "$AGENT_SECRET_OUT" ]; then
    echo "::error::AGENT_SECRET resolved to an empty file"
    exit 1
  fi
  echo "using existing GitHub secret AGENT_SECRET (value not logged)"
  if [ -n "${GITHUB_ENV:-}" ]; then
    echo "minted_agent_secret=false" >> "$GITHUB_ENV"
  fi
  exit 0
fi

if [ -n "${DEV_TEAM_GITHUB_TOKEN:-}" ]; then
  PAT="$DEV_TEAM_GITHUB_TOKEN"
elif [ -n "${GH_PAT:-}" ]; then
  PAT="$GH_PAT"
else
  echo "::error::GitHub secret AGENT_SECRET is empty. Set the owner-only host master under repo Actions secrets (Settings → Secrets and variables → Actions) or use a one-time owner-authorized mint. Never bind this value to Claw."
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "::error::gh CLI is required to persist a minted AGENT_SECRET"
  exit 1
fi

openssl rand -base64 32 | tr -d '\n' > "$AGENT_SECRET_OUT"
chmod 600 "$AGENT_SECRET_OUT"
if [ ! -s "$AGENT_SECRET_OUT" ]; then
  echo "::error::failed to mint AGENT_SECRET"
  exit 1
fi

# Official form: stdin. Do not use --body-file (unsupported on Actions gh)
# or -b "$(cat …)" (secret on the process list).
GH_TOKEN="$PAT" gh secret set AGENT_SECRET --app actions < "$AGENT_SECRET_OUT"
echo "minted AGENT_SECRET and stored it as a repo Actions secret (value not logged)"
echo "the one-day artifact is for owner-controlled local uvicorn setup only; never bind this value to Claw"
if [ -n "${GITHUB_ENV:-}" ]; then
  echo "minted_agent_secret=true" >> "$GITHUB_ENV"
fi
