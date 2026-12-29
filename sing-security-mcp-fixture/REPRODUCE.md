# Reproduce

## Requirements

- **Node.js v22.24.0** (pinned in `.nvmrc`; `package.json` declares `22.x`). Determinism was verified on v22.24.0, Linux arm64 only (LIMITATIONS L-09).
- Git and `sha256sum` (or `shasum -a 256` on macOS).
- No `npm install`, no network after the clone, no accounts, no credentials.

## Commands

The pinned commit is the full 40-hex SHA given in the cover email. A file cannot contain the SHA of the commit that contains it (L-06), so it is not written here.

```sh
git clone https://github.com/undone0603/authichain-unified.git
cd authichain-unified
git checkout <PINNED_40_HEX_SHA>          # detached HEAD at the pinned commit
cd sing-security-mcp-fixture
node --version                            # expect v22.24.0

# 1. Offline preflight (no processes, no network)
node preflight.mjs                        # expect "state": "PREFLIGHT_OK", exit 0

# 2. Capture to a fresh file and hash it
node capture.mjs --out /tmp/manifest.json
sha256sum /tmp/manifest.json              # or: shasum -a 256 /tmp/manifest.json

# 3. Compare with the published manifest
sha256sum evidence/manifest.json
cat evidence/manifest.sha256
cmp /tmp/manifest.json evidence/manifest.json && echo IDENTICAL

# 4. Determinism and variant tests
node --test test/determinism.test.mjs     # expect 34 pass, 0 fail
```

## Expected output

Expected SHA-256 of `evidence/manifest.json` (canonical JSON, 16125 bytes, no trailing newline):

```
e32470b70a2e51bdda161a47ad9d8169c5b139b092a597586c56a878246d4229
```

`node capture.mjs --out /tmp/manifest.json` prints (the last block is for the operator's notes and is not hashed; it will show your platform):

```json
{
  "manifest": "<relative path to /tmp/manifest.json>",
  "manifestSha256": "e32470b70a2e51bdda161a47ad9d8169c5b139b092a597586c56a878246d4229",
  "bytes": 16125,
  "overall": "HOLD",
  "variant": "baseline",
  "operatorNotes_notHashed": { "node": "v22.24.0", "platform": "linux", "arch": "arm64" }
}
```

Other values in the baseline manifest a reviewer can check directly:

| Field | Expected value |
| --- | --- |
| `protocolVersion.negotiated` | `2025-11-25` |
| `tools.count` | `4` |
| `tools.toolsetSha256` | `43ec2561a9dc53a45e6c651a6e1605055c7a6baea28c152164b45bf829957ded` |
| `sourceDigests` `fixture/server.mjs` | `2e07be0e425299175b9979007a486830dea9a9c90db03b6f0a38bcc5e384048b` |
| `sourceDigests` `capture.mjs` | `72ac6794702bc282941078709c69934ef1efca7ff71498f7b1038c16c570c27f` |
| `sourceDigests` `lib/canonical.mjs` | `87719773a06e8107c906640ca2b16166ffccb48bc5238a564b5c1c9db19d453e` |
| `overall` | `HOLD` (REPRO-1 HOLD, ID-1 HOLD, AUTH-2 INCONCLUSIVE; all other checks PASS) |

`node --test test/determinism.test.mjs` ends with:

```
# tests 34
# suites 0
# pass 34
# fail 0
```

To read the manifest: `node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync('evidence/manifest.json','utf8')),null,2))"`.

## Variants (for C2 and C3 only)

```sh
node capture.mjs --out /tmp/drift.json --variant drift                 # echo_text and toolset fingerprints change
node capture.mjs --out /tmp/omit.json --variant omit-version           # VER-1 INCONCLUSIVE
node capture.mjs --out /tmp/unsup.json --variant unsupported-version   # VER-1 FAIL, overall FAIL
```

## If your hash differs

1. Check `node --version` and that the checkout has LF line endings (`git config core.autocrlf` should not convert; `.gitattributes` forces LF).
2. Compare `sourceDigests` in your manifest with the table above. A different digest means the source bytes differ.
3. Diff the pretty-printed manifests field by field. Every difference is a finding for C1; please note it with your Node version and platform.
