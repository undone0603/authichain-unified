#!/usr/bin/env bash
# Fetch NIST ACVP-Server ML-DSA (FIPS 204) sample vectors at a pinned commit (sparse, ~30 MB).
set -euo pipefail
SHA="${ACVP_SHA:-3adf0837732eab0f801b387692b2db2166687208}"
DEST="${1:-$(dirname "$0")/acvp-server}"
rm -rf "$DEST"
git init -q "$DEST"
git -C "$DEST" remote add origin https://github.com/usnistgov/ACVP-Server.git
git -C "$DEST" config core.sparseCheckout true
printf '%s\n' gen-val/json-files/ML-DSA-keyGen-FIPS204/ gen-val/json-files/ML-DSA-sigGen-FIPS204/ gen-val/json-files/ML-DSA-sigVer-FIPS204/ > "$DEST/.git/info/sparse-checkout"
git -C "$DEST" fetch -q --depth 1 --filter=blob:none origin "$SHA"
git -C "$DEST" checkout -q FETCH_HEAD
echo "ACVP-Server vectors at $(git -C "$DEST" rev-parse HEAD) in $DEST"
