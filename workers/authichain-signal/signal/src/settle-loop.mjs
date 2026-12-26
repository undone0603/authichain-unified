// Throughput fix #3 (Research brief signal-throughput-ceiling-2026-12-04,
// approved by Zac Dec 4 2026, with FB-2 from the #24 advisory folded in).
//
// The old loop ran up to 5 attempts x 28 s plus 0.4+0.8+1.2+1.6 s backoff =
// 144 s, longer than Cloudflare's 125 s proxy read timeout, so a buyer could
// get a 524 while Signal still settled and booked the sale. Now every attempt
// and every backoff fits inside one wall-clock budget (SETTLE_BUDGET_MS).
//
// Outcomes:
//  - ok:true only when the facilitator reports success AND a 0x+64-hex tx
//    (readSettleResult enforces FB-2: success:true without a tx is not paid).
//  - pending:true on CDP `settlement_pending`. The loop stops at once: no
//    retry and no failover (the authorization may already be on its way to
//    the chain), and the caller grants nothing.
//  - unconfirmed:true on success without a tx. Same handling as pending.
//  - ok:false otherwise, with the same failover order as before
//    (CDP -> configured facilitator -> XPay on credits exhausted).

export const SETTLE_BUDGET_MS = 110_000; // 15 s under the 125 s tunnel timeout
export const SETTLE_ATTEMPT_TIMEOUT_MS = 28_000;
export const SETTLE_MAX_ATTEMPTS = 5;
export const SETTLE_MIN_ATTEMPT_MS = 2_000;

export const SETTLE_BUDGET_REASON = 'settle time budget exhausted';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} o
 * @param {string} o.startUrl                 first facilitator URL
 * @param {string} o.configuredUrl            CONFIG.X402_FACILITATOR_URL
 * @param {(url:string, timeoutMs:number)=>Promise<{json:any, extensionResponses?:any}>} o.post
 * @param {(json:any)=>object} o.readResult   readSettleResult
 * @param {(url:string, configured:string)=>string|null} o.nextAfterCdp
 * @param {(url:string, reason:string)=>string|null} o.nextFacilitatorUrl
 * @param {(reason:string)=>boolean} o.isTransient
 * @param {(reason:string)=>string} o.buyerReason
 * @param {(ext:any)=>void} [o.onExtensions]
 * @param {(msg:string)=>string} [o.oneLine]
 */
export async function runSettleLoop({
  startUrl,
  configuredUrl,
  post,
  readResult,
  nextAfterCdp,
  nextFacilitatorUrl,
  isTransient,
  buyerReason,
  onExtensions = () => {},
  oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim(),
  now = Date.now,
  sleep = defaultSleep,
  budgetMs = SETTLE_BUDGET_MS,
  attemptTimeoutMs = SETTLE_ATTEMPT_TIMEOUT_MS,
  maxAttempts = SETTLE_MAX_ATTEMPTS,
  minAttemptMs = SETTLE_MIN_ATTEMPT_MS,
}) {
  const deadline = now() + budgetMs;
  let lastReason = 'settle failed';
  let url = startUrl;
  let attempts = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const remaining = deadline - now();
    if (remaining < minAttemptMs) {
      if (!attempts) lastReason = SETTLE_BUDGET_REASON;
      break;
    }
    attempts += 1;
    try {
      const settled = await post(url, Math.min(attemptTimeoutMs, remaining));
      onExtensions(settled?.extensionResponses);
      const settle = readResult(settled?.json);
      if (settle.ok) {
        return { ok: true, tx: settle.tx, payer: settle.payer || null, attempts, url };
      }
      if (settle.pending || settle.unconfirmed) {
        return {
          ok: false,
          pending: Boolean(settle.pending),
          unconfirmed: Boolean(settle.unconfirmed),
          tx: settle.tx || '',
          reason: settle.reason,
          attempts,
          url,
        };
      }
      lastReason = buyerReason(settle.reason);
      const afterCdp = nextAfterCdp(url, configuredUrl);
      if (afterCdp) {
        url = afterCdp;
        continue;
      }
      const next = nextFacilitatorUrl(url, settle.reason || lastReason);
      if (next) {
        url = next;
        continue;
      }
      if (!isTransient(settle.reason) && !isTransient(lastReason)) return { ok: false, reason: lastReason, attempts, url };
    } catch (error) {
      lastReason = `facilitator unreachable (${oneLine(error?.message || error?.name).slice(0, 48)})`;
      const afterCdp = nextAfterCdp(url, configuredUrl);
      if (afterCdp) {
        url = afterCdp;
        continue;
      }
    }
    const backoff = 400 * (attempt + 1);
    // Never sleep into the time the next attempt would need.
    if (deadline - now() - backoff < minAttemptMs) break;
    await sleep(backoff);
  }
  return { ok: false, reason: buyerReason(lastReason), attempts, url };
}
