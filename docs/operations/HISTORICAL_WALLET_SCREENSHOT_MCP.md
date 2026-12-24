# Historical wallet screenshot verification (MCP)

## Tool

`verify_historical_wallet_screenshot` is a free, read-only tool exposed by the remote AuthiChain MCP server.

Required arguments:

- `screenshot_base64`: original PNG or JPEG bytes, base64-encoded (data URLs are also accepted); maximum decoded size is 5 MiB.
- `ocr_text`: text extracted from that screenshot by the MCP client. AuthiChain does not currently perform OCR in the Worker.

Optional arguments:

- `network`: `base` only (Base mainnet, chain ID 8453).
- `expected_recipient`: defaults to the published AuthiChain x402 payTo address.
- `expected_payer`: optional sender/payer constraint.

## Verification procedure

1. Validate PNG/JPEG magic bytes and enforce the size limit.
2. Compute SHA-256 over the exact uploaded image bytes. The image is not persisted.
3. Extract up to 20 unique 32-byte transaction hashes from caller-supplied OCR text.
4. Read Base chain ID, transaction receipts, canonical blocks, and transactions from the public Base RPC.
5. For each candidate, check successful receipt status, canonical block hash, at least one confirmation, exactly one native USDC Transfer to the expected recipient, and the matching EIP-3009 `AuthorizationUsed(address,bytes32)` event for the payer.
6. Return per-transaction evidence and a conservative verdict.

## Verdicts

- `ONCHAIN_VERIFIED`: all required on-chain checks pass.
- `MISMATCH`: a mined transaction contradicts the requested successful payment/recipient constraints.
- `NOT_FOUND`: Base RPC returned no receipt for the candidate hash.
- `UNVERIFIED`: OCR supplied no candidate, RPC evidence is incomplete, or verification could not be completed.

A transaction's on-chain verification does **not** independently prove that the OCR text accurately reflects the screenshot. The result always sets `ocr_fidelity_independently_verified: false` and records the screenshot SHA-256 as an integrity identifier only. It does not prove wallet ownership, payer identity, buyer independence, service delivery, or commercial acceptance.

## Security and operations

- No wallet keys, signatures, transactions, transfers, payment requests, or database writes.
- No paid RPC or OCR service; uses the public Base RPC endpoint.
- Uploaded image bytes and OCR text are processed in memory only and are not stored by this tool.
- The caller is responsible for obtaining OCR text from the uploaded screenshot and should retain the original image alongside the returned hash.
- Base mainnet native USDC contract: `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`.
- Default AuthiChain payTo: `0x5db511706FB6317cd23A7655F67450c5AC6e6AA2`.

This tool is not a general-purpose multi-chain explorer and must not be used to infer a historical transaction from timestamp proximity alone.
