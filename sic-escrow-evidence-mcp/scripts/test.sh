#!/usr/bin/env bash
# Unit + safety tests. Local only. The safety test starts its own throwaway Anvil (chain id 8453) on
# port 18645 to check the mainnet guard; nothing is sent to any real network.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
[[ -d "${HOME}/.foundry/bin" ]] && export PATH="${HOME}/.foundry/bin:${PATH}"
export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"; export no_proxy="${NO_PROXY}"
npx tsx --test test/manifest.test.ts test/safety.test.ts
