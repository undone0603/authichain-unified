# Independent reproduction: AlgoVoi Ltd (2026-12-24)

**Artifact:** synthetic MCP evidence fixture `sing-security-mcp-fixture/`
**Pinned commit:** `a69c518e87304bf35f56763ec23e008a0ca3cdfa` (branch `review/sing-security-mcp-fixture`)
**Published manifest SHA-256:** `061ddccc0efcfab7169258aaf82c311fb72759efe344162fa0c18d66ce3ee703` (15,345 bytes, overall result HOLD by design)

## Who reran it

Chris Hopley / AlgoVoi Ltd, independently of AuthiChain, following `REPRODUCE.md` at the pinned commit.

## What was reported (2026-12-24)

| Platform | Node | Result |
|---|---|---|
| Windows 11 Pro x64 (AMD64, Intel N100) | v22.24.0 | SHA-256 `061ddccc…ee703`, 15,345 bytes |
| Debian GNU/Linux 12 x86_64 (Docker, networking disabled) | v22.24.0 | SHA-256 `061ddccc…ee703`, 15,345 bytes |

- Two runs byte-identical; `PREFLIGHT_OK`; 8 checks pass, 0 fail.
- Source digests matched those listed in `REPRODUCE.md`.

## Scope and limits

This records that a third party reran a frozen artifact and got the same bytes. It is a reproduction of a deterministic build output only. It is not a certification, an audit, a security assessment, or an endorsement of AuthiChain by AlgoVoi Ltd or anyone else, and it makes no claim about any system other than this synthetic fixture.

Attribution as "Chris Hopley / AlgoVoi Ltd" is published with his written consent (2026-12-24).
