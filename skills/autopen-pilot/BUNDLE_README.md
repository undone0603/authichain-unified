# Autopen Pilot Bundle (v1.0.1 — Grounded on Verified Repo Base)

Verified against `undone0603/authichain-unified` (`main`, 7,368 entries): **no path named `autopen`, `auto-pen`, `auto_pen`, `pentest`, or `playdough` exists** in the repo, GitHub Issues/PRs, Drive, or Keep. This bundle extends the real existing modules instead of duplicating them:

- `src/lib/x402.ts` (`packages/x402-core`)
- `workers/authichain-com` including merged `src/pilot-page.ts` from PR `#3068` (`packages/authichain-com`)
- `workers/authichain-signal` (`packages/authichain-signal`)
- `skills/authichain-dpp-evidence-audit` (`packages/dpp-evidence-audit`)
- `scripts/a2a_post_probe.py` (`packages/a2a-post-probe`)
- `scripts/alliances/a2a-card-evidence-audit.mjs` (`packages/a2a-card-evidence-audit`)
- `scripts/autonomy/probes.mjs` (`packages/autonomy-probes`)
- `workers/_shared/estate-agent-discovery.ts` (`packages/estate-discovery`)

Optional targets (`workers/playdough`, `agent_trade_fair_mvp`, `agent_discovery_probe_v2.py`) skip cleanly when absent.

## Quick Start (PowerShell)

```powershell
cd C:\Users\rac\authichain-unified.worktrees\self-building-core; tar -xzf C:\Users\rac\Downloads\autopen_pilot_bundle.tar.gz --strip-components=1; .\link_root_packages.ps1 -WhatIf
```

## Quick Start (POSIX)

```bash
chmod +x ./link_root_packages.sh
./link_root_packages.sh --dry-run --repo-root .
./link_root_packages.sh --repo-root .
```
