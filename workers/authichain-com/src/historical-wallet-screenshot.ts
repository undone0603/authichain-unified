/**
 * Read-only historical wallet screenshot evidence checker.
 *
 * The MCP caller supplies OCR text extracted from the uploaded screenshot.
 * This worker hashes and validates the original PNG/JPEG bytes, extracts
 * transaction hashes from that OCR text, then independently checks Base RPC
 * receipts. OCR fidelity is deliberately NOT certified by this tool.
 */
export const HISTORICAL_BASE_RPC = "https://mainnet.base.org";
export const HISTORICAL_BASE_CHAIN_ID = "0x2105";
export const HISTORICAL_USDC =
  "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const HISTORICAL_AUTHICHAIN_PAY_TO =
  "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2";
export const HISTORICAL_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const HISTORICAL_AUTHORIZATION_USED_TOPIC =
  "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_OCR_CHARS = 100_000;
const MAX_CANDIDATES = 20;
const TX_HASH_RE = /0x[a-fA-F0-9]{64}/g;

type JsonRpcResponse = { result?: any; error?: { message?: string } };

function parseScreenshot(value: unknown): Uint8Array {
  if (typeof value !== "string" || !value) {
    throw new Error("screenshot_base64 is required");
  }
  const match = /^(?:data:(image\/png|image\/jpeg);base64,)?([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new Error("screenshot must be PNG or JPEG base64 (optionally a data URL)");
  const encoded = match[2];
  if (encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) {
    throw new Error("screenshot exceeds the 5 MiB limit");
  }
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    throw new Error("screenshot_base64 is invalid");
  }
  if (!binary.length || binary.length > MAX_IMAGE_BYTES) {
    throw new Error("screenshot must be between 1 byte and 5 MiB");
  }
  const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  const isPng = png.every((b, i) => bytes[i] === b);
  const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!isPng && !isJpeg) throw new Error("file bytes are not a PNG or JPEG image");
  return bytes;
}

function addressFromTopic(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

function isAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value);
}

async function rpc(fetchImpl: typeof fetch, url: string, method: string, params: unknown[]) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`Base RPC HTTP ${response.status}`);
  const body = (await response.json()) as JsonRpcResponse;
  if (body.error) throw new Error(body.error.message || "Base RPC error");
  if (!("result" in body)) throw new Error("Base RPC returned no result");
  return body.result;
}

export function extractTransactionHashes(ocrText: string): string[] {
  return [...new Set(ocrText.match(TX_HASH_RE) ?? [])].slice(0, MAX_CANDIDATES);
}

export async function inspectHistoricalWalletScreenshot(
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  rpcUrl = HISTORICAL_BASE_RPC
): Promise<Record<string, unknown>> {
  const image = parseScreenshot(args.screenshot_base64);
  if (typeof args.ocr_text !== "string" || !args.ocr_text.trim()) {
    throw new Error("ocr_text is required; provide text extracted from the screenshot by the MCP client");
  }
  if (args.ocr_text.length > MAX_OCR_CHARS) throw new Error("ocr_text exceeds 100,000 characters");
  const network = args.network ?? "base";
  if (network !== "base") throw new Error("only Base mainnet (eip155:8453) is supported");
  const recipient = args.expected_recipient ?? HISTORICAL_AUTHICHAIN_PAY_TO;
  if (!isAddress(recipient)) throw new Error("expected_recipient must be an EVM address");
  const expectedPayer = args.expected_payer;
  if (expectedPayer !== undefined && !isAddress(expectedPayer)) {
    throw new Error("expected_payer must be an EVM address");
  }

  const screenshotSha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", image)))
    .map(b => b.toString(16).padStart(2, "0")).join("");
  const hashes = extractTransactionHashes(args.ocr_text);
  const base = {
    network: "base (eip155:8453)",
    screenshot_sha256: screenshotSha256,
    screenshot_bytes: image.byteLength,
    screenshot_type: image[0] === 137 ? "image/png" : "image/jpeg",
    ocr_source: "caller_supplied",
    ocr_fidelity_independently_verified: false,
    extracted_transaction_hashes: hashes,
    candidate_limit: MAX_CANDIDATES,
    read_only: true,
    paid_services_used: false,
    does_not_prove: [
      "that OCR accurately reflects every pixel of the uploaded screenshot",
      "wallet ownership or payer identity",
      "buyer independence, service delivery, or commercial acceptance",
    ],
  };
  if (!hashes.length) {
    return { ...base, verdict: "UNVERIFIED", reason: "no transaction hash could be extracted from supplied OCR text", transactions: [] };
  }

  const chainId = await rpc(fetchImpl, rpcUrl, "eth_chainId", []);
  if (String(chainId).toLowerCase() !== HISTORICAL_BASE_CHAIN_ID) {
    throw new Error(`RPC chain mismatch: expected 8453, received ${String(chainId)}`);
  }
  const transactions: Array<{ tx_hash: string; verdict: string; [key: string]: unknown }> = [];
  for (const txHash of hashes) {
    try {
      const receipt = await rpc(fetchImpl, rpcUrl, "eth_getTransactionReceipt", [txHash]);
      if (!receipt) {
        transactions.push({ tx_hash: txHash, verdict: "NOT_FOUND", reason: "no mined receipt returned by Base RPC" });
        continue;
      }
      const block = await rpc(fetchImpl, rpcUrl, "eth_getBlockByNumber", [receipt.blockNumber, false]);
      const head = Number.parseInt(await rpc(fetchImpl, rpcUrl, "eth_blockNumber", []), 16);
      const blockNumber = Number.parseInt(receipt.blockNumber, 16);
      const confirmations = Number.isFinite(head) ? Math.max(0, head - blockNumber + 1) : 0;
      const tx = await rpc(fetchImpl, rpcUrl, "eth_getTransactionByHash", [txHash]);
      const logs = (receipt.logs ?? []).filter((log: any) =>
        String(log.address).toLowerCase() === HISTORICAL_USDC.toLowerCase()
      );
      const transfers = logs.filter((log: any) =>
        log.topics?.[0]?.toLowerCase() === HISTORICAL_TRANSFER_TOPIC &&
        log.topics?.length === 3 &&
        addressFromTopic(log.topics[2]) === recipient.toLowerCase()
      );
      const transfer = transfers.length === 1 ? transfers[0] : null;
      const payer = transfer ? addressFromTopic(transfer.topics[1]) : null;
      const auths = payer ? logs.filter((log: any) =>
        log.topics?.[0]?.toLowerCase() === HISTORICAL_AUTHORIZATION_USED_TOPIC &&
        log.topics?.length === 3 &&
        addressFromTopic(log.topics[1]) === payer
      ) : [];
      const checks = {
        receipt_transaction_hash_matches: String(receipt.transactionHash ?? "").toLowerCase() === txHash.toLowerCase(),
        receipt_status_success: receipt.status === "0x1",
        block_hash_matches: Boolean(block?.hash) && block.hash === receipt.blockHash,
        block_is_confirmed: confirmations >= 1,
        exactly_one_usdc_transfer_to_recipient: Boolean(transfer),
        payer_authorization_used: auths.length === 1,
        expected_payer_matches: expectedPayer ? payer === String(expectedPayer).toLowerCase() : null,
      };
      const payerMatches = checks.expected_payer_matches !== false;
      const proven = checks.receipt_transaction_hash_matches && checks.receipt_status_success &&
        checks.block_hash_matches &&
        checks.block_is_confirmed && checks.exactly_one_usdc_transfer_to_recipient && checks.payer_authorization_used && payerMatches;
      const mismatch = receipt.status !== "0x1" || transfers.length !== 1 ||
        (expectedPayer !== undefined && payer !== String(expectedPayer).toLowerCase());
      const verdict = proven ? "ONCHAIN_VERIFIED" : mismatch ? "MISMATCH" : "UNVERIFIED";
      const amountAtomic = transfer ? BigInt(transfer.data).toString() : null;
      transactions.push({
        tx_hash: txHash,
        verdict,
        chain_id: 8453,
        block_number: blockNumber,
        block_hash: receipt.blockHash ?? null,
        block_timestamp: block?.timestamp ? new Date(Number.parseInt(block.timestamp, 16) * 1000).toISOString() : null,
        confirmations,
        usdc_contract: HISTORICAL_USDC,
        recipient,
        payer,
        amount_atomic: amountAtomic,
        amount_usdc: amountAtomic === null ? null : (Number(amountAtomic) / 1_000_000).toFixed(6),
        transaction_sender: tx?.from ?? null,
        checks,
        reason: proven ? "Base receipt, canonical block hash, USDC Transfer and payer AuthorizationUsed log all verified" :
          mismatch ? "one or more transaction facts contradict the requested recipient/payer or successful settlement" :
            "required on-chain evidence is incomplete",
      });
    } catch (error) {
      transactions.push({
        tx_hash: txHash,
        verdict: "UNVERIFIED",
        reason: error instanceof Error ? error.message : "Base RPC verification failed",
      });
    }
  }
  const verdict = transactions.some(t => t.verdict === "ONCHAIN_VERIFIED") ? "ONCHAIN_VERIFIED" :
    transactions.some(t => t.verdict === "MISMATCH") ? "MISMATCH" :
      transactions.every(t => t.verdict === "NOT_FOUND") ? "NOT_FOUND" : "UNVERIFIED";
  return { ...base, verdict, transactions };
}
