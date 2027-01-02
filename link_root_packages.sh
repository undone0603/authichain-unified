#!/usr/bin/env bash
# Safely and idempotently links AuthiChain's real modular packages and pilot assets
# into root-level packages/ paths without duplicating code.
# Verified against undone0603/authichain-unified (main, 7,368 entries):
# no path named autopen / auto-pen / auto_pen / playdough exists on main.
# Never overwrites real directories/files or touches protected PRs/branches.

set -euo pipefail

DRY_RUN=0
REPO_ROOT="${PWD}"
DOWNLOADS_DIR="${HOME}/Downloads"

usage() {
  cat <<'EOF'
Usage: link_root_packages.sh [OPTIONS]

Options:
  --dry-run, -n          Show actions without creating directories or symlinks
  --repo-root <path>     Target repository root (default: current directory)
  --downloads-dir <path> Directory containing optional unpacked artifacts (default: ~/Downloads)
  --help, -h             Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run|-n)
      DRY_RUN=1
      shift
      ;;
    --repo-root)
      REPO_ROOT="${2:?missing value for --repo-root}"
      shift 2
      ;;
    --downloads-dir)
      DOWNLOADS_DIR="${2:?missing value for --downloads-dir}"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! -d "$REPO_ROOT" ]]; then
  echo "ERROR: repo root not found: $REPO_ROOT" >&2
  exit 1
fi

resolve_path() {
  local p="$1"
  if command -v realpath >/dev/null 2>&1; then
    realpath "$p"
  else
    python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$p"
  fi
}

REPO_ROOT="$(resolve_path "$REPO_ROOT")"
if [[ -d "$DOWNLOADS_DIR" ]]; then
  DOWNLOADS_DIR="$(resolve_path "$DOWNLOADS_DIR")"
fi
PACKAGES_DIR="${REPO_ROOT}/packages"

CREATED=0
SKIPPED=0
WARNINGS=0

ensure_packages_dir() {
  if [[ ! -d "$PACKAGES_DIR" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
      echo "[DRY]  would create directory: $PACKAGES_DIR"
    else
      mkdir -p "$PACKAGES_DIR"
    fi
  fi
}

link_first_existing() {
  local name="$1"
  shift
  local link_path="${PACKAGES_DIR}/${name}"
  local target=""

  for candidate in "$@"; do
    if [[ -e "$candidate" ]]; then
      target="$(resolve_path "$candidate")"
      break
    fi
  done

  if [[ -z "$target" ]]; then
    echo "[SKIP] ${name}: target not found"
    SKIPPED=$((SKIPPED + 1))
    return 0
  fi

  if [[ -L "$link_path" ]]; then
    local existing=""
    if [[ -e "$link_path" ]]; then
      existing="$(resolve_path "$link_path")"
    else
      existing="$(readlink "$link_path")"
    fi

    if [[ "$existing" == "$target" ]]; then
      echo "[OK]   ${name}: already linked -> ${target}"
      SKIPPED=$((SKIPPED + 1))
      return 0
    else
      echo "[WARN] ${name}: existing symlink points to '${existing}' (expected '${target}'); leaving unchanged" >&2
      WARNINGS=$((WARNINGS + 1))
      return 0
    fi
  fi

  if [[ -e "$link_path" ]]; then
    echo "[REFUSE] ${name}: '${link_path}' is a real directory or file; refusing to overwrite" >&2
    WARNINGS=$((WARNINGS + 1))
    return 0
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[DRY]  ${name}: would link ${link_path} -> ${target}"
    CREATED=$((CREATED + 1))
  else
    ensure_packages_dir
    ln -s "$target" "$link_path"
    echo "[LINK] ${name}: ${link_path} -> ${target}"
    CREATED=$((CREATED + 1))
  fi
}

if [[ "$DRY_RUN" -eq 1 && ! -d "$PACKAGES_DIR" ]]; then
  echo "[DRY]  would create directory: $PACKAGES_DIR"
fi

# Real verified paths in undone0603/authichain-unified (main)
link_first_existing "x402-core" "${REPO_ROOT}/src/lib"
link_first_existing "authichain-com" "${REPO_ROOT}/workers/authichain-com"
link_first_existing "authichain-signal" "${REPO_ROOT}/workers/authichain-signal"
link_first_existing "dpp-evidence-audit" "${REPO_ROOT}/skills/authichain-dpp-evidence-audit"
link_first_existing "a2a-post-probe" "${REPO_ROOT}/scripts/a2a_post_probe.py"
link_first_existing "a2a-card-evidence-audit" "${REPO_ROOT}/scripts/alliances/a2a-card-evidence-audit.mjs"
link_first_existing "autonomy-probes" "${REPO_ROOT}/scripts/autonomy/probes.mjs"
link_first_existing "estate-discovery" "${REPO_ROOT}/workers/_shared/estate-agent-discovery.ts"

# Optional / external artifacts (skipped cleanly if absent)
link_first_existing "playdough" "${REPO_ROOT}/workers/playdough"
link_first_existing "agent-trade-fair" \
  "${REPO_ROOT}/agent_trade_fair_mvp" \
  "${DOWNLOADS_DIR}/agent_trade_fair_mvp"
link_first_existing "discovery-probe-v2" \
  "${REPO_ROOT}/agent_discovery_probe_v2.py" \
  "${DOWNLOADS_DIR}/agent_discovery_probe_v2.py"

# New Autopen Pilot skill extension
link_first_existing "autopen-pilot" "${REPO_ROOT}/skills/autopen-pilot"

echo ""
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "Dry-run summary: would_create=${CREATED}, skipped/already-ok=${SKIPPED}, warnings=${WARNINGS}"
else
  echo "Summary: created=${CREATED}, skipped/already-ok=${SKIPPED}, warnings=${WARNINGS}"
fi
