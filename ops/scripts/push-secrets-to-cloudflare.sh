#!/usr/bin/env bash
# Retired: this legacy command performed broad multi-Worker secret writes.
# Keep the path as a fail-closed compatibility stub so old runbooks and shell
# history cannot accidentally invoke the former bulk operation.
set -euo pipefail

printf '%s\n' \
  'ERROR: bulk Cloudflare secret push is retired and intentionally disabled.' \
  'This command does not read .env, inspect credentials, or invoke Wrangler.' \
  'Use the protected per-Worker workflow documented in' \
  'docs/operations/PROTECTED_SECRET_BINDING.md after separate owner approval.' \
  'For emergency recovery, use a narrowly scoped single-Worker operator session' \
  'with recorded target, credential identity, verification, and rollback.' >&2
exit 78
