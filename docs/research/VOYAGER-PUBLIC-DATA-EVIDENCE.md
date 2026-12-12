# Voyager Public Data Evidence Collector

**Status:** proposed AgentZ read-only research capability; implemented on a feature branch, not merged or deployed.

## Purpose and boundary

This tool retrieves public Voyager 1 and Voyager 2 ephemerides from the NASA/JPL Horizons API and writes a self-contained, SHA-256-verifiable evidence bundle.

It does **not**:
- connect to either spacecraft;
- use the Deep Space Network;
- send commands or uplinks;
- access onboard telemetry or engineering data;
- establish NASA endorsement, mission acceptance, or root cause of any spacecraft anomaly.

Horizons ephemerides are public trajectory calculations. They are not spacecraft telemetry.

## Recovered historical execution

The original relay record for `VOYAGER-OBS-001` was recovered from:

- Job ID: `d680051d-3bd0-41e2-a169-6591e28fc081`
- Enqueued: 2026-11-28 19:28:33 -0500
- Completed: 2026-11-28 23:06:57 -0500
- Authorization: owner-authorized
- Exit code: `0`
- Command: read-only Python request to `https://ssd.jpl.nasa.gov/api/horizons.api`
- Targets: Voyager 1 (`-31`) and Voyager 2 (`-32`)
- Date interval: 2026-11-28 through 2026-11-29
- Returned response sizes: 8,294 bytes and 8,480 bytes
- Horizons ephemeris markers: present for both targets
- Output recorded a retrieval timestamp and SHA-256 calculation for each response.

The relay's current fetch view redacts the original response SHA-256 values. The historical queue output is therefore evidence that the API retrieval ran and returned ephemerides, but it is not a substitute for archived original response bytes and independently recomputable original response hashes. The original command hash identifies the queued command, not the returned data.

## Run it

Requires Python 3.11+ and network access to the public JPL Horizons API. No API key or paid service is required.

From the repository root:

```bash
python -m agentz.voyager_public_data collect \
  --out evidence/voyager \
  --start-date 2026-11-28 \
  --days 1
```

The command creates a new timestamped directory under `evidence/voyager/` containing:
- `voyager1.horizons.txt` — exact response bytes for Voyager 1;
- `voyager2.horizons.txt` — exact response bytes for Voyager 2;
- `manifest.json` — query parameters, retrieval times, HTTP status, byte counts, hashes, marker checks, limitations and collection status;
- `SHA256SUMS` — hashes for both raw responses and the manifest.

The command exits `0` only when both responses have HTTP 200 and contain the Horizons ephemeris start/end markers. Partial responses are preserved and reported; incomplete collection exits `2`.

## Independently verify a bundle

Transfer the complete timestamped directory without modifying its contents, then run:

```bash
python -m agentz.voyager_public_data verify evidence/voyager/voyager-<UTC-RUN-ID>
```

The verifier:
1. checks every file listed in `SHA256SUMS`;
2. checks each raw response against the SHA-256 and byte count in `manifest.json`;
3. checks that the checksum inventory matches the manifest artifact inventory;
4. rejects unsafe artifact paths and tampered/missing files;
5. reports integrity verification separately from collection completeness.

A successful verification establishes byte integrity relative to the supplied manifest and checksum list. It does not prove the source is truthful, that the API is authoritative for every scientific use, or that NASA independently accepted the result. For stronger custody, a second party should obtain the bundle directly, independently recompute the hashes, retain the original files, and sign its own receipt.

## Offline tests

Run without network access:

```bash
python -m unittest agentz.tests.test_voyager_public_data -v
```

Tests use mocked HTTP responses and cover complete collection, partial collection, tamper detection, invalid inputs, and path traversal rejection. They do not demonstrate live NASA API availability.

## Reproducibility notes

- Preserve the exact bundle; do not normalize line endings or reserialize raw Horizons responses.
- Re-running the same query later may return different bytes if JPL revises its underlying ephemeris solution or response formatting. Compare the newly retrieved response as a new observation; do not overwrite an earlier bundle.
- The date interval and request parameters are recorded in each manifest.
- The SHA-256 checksums provide integrity, not independent custody. A separate reviewer should recompute them and record an attributable receipt.
- Keep credentials out of this workflow. The collector is intentionally unauthenticated and read-only.

## Trust classification

| Claim | Status |
|---|---|
| Historical public Horizons API request executed | Supported by recovered relay job record |
| Historical API returned both ephemerides | Supported by recovered relay output |
| Historical original raw response bytes are archived here | No |
| New collector can retrieve and hash public ephemerides | Implemented; requires runtime tests |
| Independent third-party reproduction/receipt | Not yet obtained |
| Physical Voyager connection or telemetry access | Not attempted / not established |
| NASA endorsement or mission acceptance | Not claimed |
