# Baby SI `(s.)` Local Tunnel & Edge Runbook (`$0` Spend)

This runbook connects your local **Ollama / LM Studio** edge runtimes and the AuthiChain dry-run bridge kit using loopback defaults and an optional `$0` Cloudflare Tunnel (`cloudflared`), with `AGENTZ_RUNTIME_HOLD = True` intact and **zero residential street address leakage** in public manifests.

## Guardrails

- Strictly **`$0` spend** (Cloudflare Quick Tunnel / free-tier `cloudflared` only).
- **`AGENTZ_RUNTIME_HOLD = True`** remains set at all times.
- Zero real private keys or API tokens committed or printed.
- Zero touches to `main`, PR `#2990`, PR `#3005`, or billing.
- Keep `ollama` (`127.0.0.1:11434`) and `lm_studio` (`127.0.0.1:1234`) strictly loopback-only; expose only the receipt bridge (`127.0.0.1:8787`) when running an optional tunnel.
- Omit any street address or home coordinates from public manifests (`public_location_label` stays `"Michigan, USA"`).

## 1. Local Verification (PowerShell)

```powershell
cd C:\Users\rac\authichain-unified
python --version
python -m unittest discover -p "test_*.py" -v
```

## 2. Run Bridge & Deliverability Dry-Run Checks (PowerShell)

```powershell
cd C:\Users\rac\authichain-unified
$env:AGENTZ_RUNTIME_HOLD = "true"
python a2a_mcp_x402_bridge.py
python dmarc_resend_adapter.py
```

## 3. Check Local Loopback Services (Ollama / LM Studio)

```powershell
cd C:\Users\rac\authichain-unified
curl.exe -sS http://127.0.0.1:11434/api/tags | Select-Object -First 10
curl.exe -sS http://127.0.0.1:1234/v1/models | Select-Object -First 10
```

## 4. Optional `$0` Cloudflare Quick Tunnel (Receipt Bridge Only)

Only run when you want a temporary public HTTPS URL pointing to `http://127.0.0.1:8787` (never port `11434` or `1234`):

```powershell
cd C:\Users\rac\authichain-unified
cloudflared tunnel --url http://127.0.0.1:8787
```

## 5. Equivalent Bash Commands

```bash
cd C:\Users\rac\authichain-unified
export AGENTZ_RUNTIME_HOLD=true
python3 -m unittest discover -p "test_*.py" -v
python3 a2a_mcp_x402_bridge.py
python3 dmarc_resend_adapter.py
```
