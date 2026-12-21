/**
 * Independent Nano mainnet send-block verification.
 *
 * Checkout/provider state identifies a candidate block; this module checks
 * that exact hash against Nano RPC and fails closed unless the chain reports
 * a confirmed send to the configured merchant address for the exact raw amount.
 */
export type NanoBlockInfo = {
  block_account?: unknown;
  amount?: unknown;
  confirmed?: unknown;
  subtype?: unknown;
  contents?: unknown;
};

export type NanoSendProofInput = {
  blockHash: string;
  expectedReceiveAddress: string;
  expectedAmountRaw: string;
  blockInfo: NanoBlockInfo;
};

export type NanoSendProof =
  | {
      verified: true;
      blockHash: string;
      amountRaw: string;
      sender: string;
      receiver: string;
      confirmed: true;
      subtype: "send";
      source: "nano_rpc_block_info";
    }
  | {
      verified: false;
      reason:
        | "invalid_block_hash"
        | "invalid_expected_amount"
        | "block_not_confirmed"
        | "not_a_send_block"
        | "block_contents_unavailable"
        | "block_account_mismatch"
        | "wrong_destination"
        | "wrong_amount";
    };

const HASH_RE = /^[0-9a-f]{64}$/i;
const RAW_RE = /^(0|[1-9][0-9]*)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks Nano RPC block_info output. We require the decoded destination
 * (link_as_account), not merely the raw link hash; absent/unknown fields fail
 * closed. Confirmation must be explicit and subtype must be send.
 */
export function verifyConfirmedNanoSend(
  input: NanoSendProofInput
): NanoSendProof {
  const blockHash = input.blockHash.trim().toUpperCase();
  if (!HASH_RE.test(blockHash)) {
    return { verified: false, reason: "invalid_block_hash" };
  }

  if (
    typeof input.expectedAmountRaw !== "string" ||
    !RAW_RE.test(input.expectedAmountRaw) ||
    BigInt(input.expectedAmountRaw) <= 0n
  ) {
    return { verified: false, reason: "invalid_expected_amount" };
  }

  if (
    input.blockInfo.confirmed !== true &&
    input.blockInfo.confirmed !== "true"
  ) {
    return { verified: false, reason: "block_not_confirmed" };
  }

  if (String(input.blockInfo.subtype || "").toLowerCase() !== "send") {
    return { verified: false, reason: "not_a_send_block" };
  }

  if (!isRecord(input.blockInfo.contents)) {
    return { verified: false, reason: "block_contents_unavailable" };
  }

  const contents = input.blockInfo.contents;
  if (String(contents.type || "").toLowerCase() !== "state") {
    return { verified: false, reason: "block_contents_unavailable" };
  }

  const sender = String(input.blockInfo.block_account || "").trim();
  const contentsAccount = String(contents.account || "").trim();
  if (!sender || !contentsAccount || sender !== contentsAccount) {
    return { verified: false, reason: "block_account_mismatch" };
  }

  const receiver = String(contents.link_as_account || "").trim();
  if (!receiver || receiver !== input.expectedReceiveAddress) {
    return { verified: false, reason: "wrong_destination" };
  }

  const amountRaw = String(input.blockInfo.amount || "");
  if (!RAW_RE.test(amountRaw) || amountRaw !== input.expectedAmountRaw) {
    return { verified: false, reason: "wrong_amount" };
  }

  return {
    verified: true,
    blockHash,
    amountRaw,
    sender,
    receiver,
    confirmed: true,
    subtype: "send",
    source: "nano_rpc_block_info",
  };
}

/** Read the authoritative block_info RPC for the candidate hash. */
export async function readNanoBlockInfo(
  blockHash: string,
  options: { fetchImpl?: typeof fetch; apiKey?: string; timeoutMs?: number } = {}
): Promise<NanoBlockInfo> {
  const normalizedHash = blockHash.trim().toUpperCase();
  if (!HASH_RE.test(normalizedHash)) {
    throw new Error("invalid_block_hash");
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 8_000
  );
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (options.apiKey?.trim()) {
      headers.Authorization = "Bearer " + options.apiKey.trim();
    }
    const response = await (options.fetchImpl ?? fetch)(
      "https://rpc.nano.to",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "block_info",
          json_block: "true",
          hash: normalizedHash,
        }),
        redirect: "error",
        signal: controller.signal,
      }
    );
    if (!response.ok) throw new Error("nano_rpc_http_error");
    const parsed = (await response.json()) as unknown;
    if (!isRecord(parsed)) throw new Error("nano_rpc_invalid_response");
    if (parsed.error !== undefined) throw new Error("nano_rpc_rejected_block_info");
    const result = isRecord(parsed.result) ? parsed.result : parsed;
    if (!("confirmed" in result) || !("contents" in result)) {
      throw new Error("nano_rpc_block_info_incomplete");
    }
    return result as NanoBlockInfo;
  } finally {
    clearTimeout(timeout);
  }
}
