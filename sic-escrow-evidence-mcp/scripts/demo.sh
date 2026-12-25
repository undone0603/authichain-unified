#!/usr/bin/env bash
# One-command local demo: fetches siccfo/sic-escrow at a pinned commit, starts Anvil, deploys the
# repo's MockUSDC + SICEscrow with its own script/DeployLocal.s.sol, then runs the two-agent
# evidence-manifest flow through sic-escrow-mcp. Local Anvil only. Writes demo-output.txt.
#
# The deployer key below is Anvil account #0 from the Foundry book. It is public and has no value.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
[[ -d "${HOME}/.foundry/bin" ]] && export PATH="${HOME}/.foundry/bin:${PATH}"

SIC_REPO="https://github.com/siccfo/sic-escrow.git"
SIC_COMMIT="${SIC_COMMIT:-834b12def092c0008672f57defca35391e0a1e04}"
SIC_DIR="${SIC_ESCROW_DIR:-${ROOT}/.cache/sic-escrow}"
PORT="${SIC_DEMO_PORT:-18545}"
RPC="http://127.0.0.1:${PORT}"
ANVIL_DEPLOYER_KEY="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
OUT="${ROOT}/demo-output.txt"
# Keep local RPC traffic off any HTTP proxy configured in the environment.
export NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,${NO_PROXY}}"
export no_proxy="${NO_PROXY}"

for cmd in git forge anvil cast node npm; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Missing ${cmd}. Install Foundry (https://getfoundry.sh) and Node.js 20+." >&2; exit 1; }
done

if [[ ! -d "${SIC_DIR}/.git" ]]; then
  echo "Fetching sic-escrow @ ${SIC_COMMIT}"
  git clone -q "${SIC_REPO}" "${SIC_DIR}"
fi
git -C "${SIC_DIR}" -c advice.detachedHead=false checkout -q "${SIC_COMMIT}"
# Foundry deps at the versions pinned in sic-escrow's foundry.lock.
if [[ ! -d "${SIC_DIR}/lib/forge-std" ]]; then
  git -c advice.detachedHead=false clone -q --depth 1 --branch v1.11.0 https://github.com/foundry-rs/forge-std.git "${SIC_DIR}/lib/forge-std"
fi
if [[ ! -d "${SIC_DIR}/lib/openzeppelin-contracts" ]]; then
  git -c advice.detachedHead=false clone -q --depth 1 --branch v5.3.0 https://github.com/OpenZeppelin/openzeppelin-contracts.git "${SIC_DIR}/lib/openzeppelin-contracts"
fi
[[ -d node_modules ]] || npm install --no-fund --no-audit

if timeout 1 bash -c "echo >/dev/tcp/127.0.0.1/${PORT}" 2>/dev/null; then
  echo "Port ${PORT} is already in use. Set SIC_DEMO_PORT to another port." >&2
  exit 1
fi

ANVIL_PID=""
cleanup() { [[ -n "${ANVIL_PID}" ]] && kill "${ANVIL_PID}" 2>/dev/null || true; }
trap cleanup EXIT

echo "Starting Anvil on ${RPC} (chain id 31337)"
anvil --host 127.0.0.1 --port "${PORT}" --chain-id 31337 --silent > /tmp/sic-evidence-anvil.log 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 100); do cast chain-id --rpc-url "${RPC}" >/dev/null 2>&1 && break; sleep 0.1; done
[[ "$(cast chain-id --rpc-url "${RPC}")" == "31337" ]] || { echo "Anvil not ready" >&2; exit 1; }

echo "Deploying MockUSDC + SICEscrow with sic-escrow's script/DeployLocal.s.sol"
(
  cd "${SIC_DIR}"
  rm -rf broadcast/DeployLocal.s.sol
  PRIVATE_KEY="${ANVIL_DEPLOYER_KEY}" forge script script/DeployLocal.s.sol:DeployLocal \
    --rpc-url "${RPC}" --broadcast --non-interactive 2>&1 | grep -E "USDC|ESCROW|FEE_RECIPIENT|ARBITER|POSTER|MAX_|ONCHAIN EXECUTION|Error" || true
)
unset PRIVATE_KEY

echo "Running the two-agent evidence-manifest flow"
SIC_RPC_URL="${RPC}" SIC_ESCROW_DIR="${SIC_DIR}" npx tsx src/demo.ts 2>&1 | tee "${OUT}"
status="${PIPESTATUS[0]}"
echo "Output saved to demo-output.txt"
exit "${status}"
