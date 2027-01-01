import { ledgerPaymentSummary } from './x402.mjs';

// Throughput fix #2: O(1)-per-append steps for the memoized read-path values
// in src/chain-cache.mjs. ledgerPaymentSummary is additive per row, so adding
// the summary of the one appended row gives the same result as recomputing
// over the whole chain (test/throughput-chain-cache.test.mjs checks this).

export function stepLedgerPaymentSummary(prev, row, { payTo } = {}) {
  if (!prev?.verified) return prev;
  const one = ledgerPaymentSummary(
    [row],
    payTo ? { verified: true, payTo } : { verified: true }
  );
  return {
    ...prev,
    receipts: prev.receipts + one.receipts,
    outsideReceipts: prev.outsideReceipts + one.outsideReceipts,
    houseReceipts: prev.houseReceipts + one.houseReceipts,
    unattributedReceipts: prev.unattributedReceipts + one.unattributedReceipts,
  };
}

export function stepPaymentRows(prev, row) {
  if (row?.tag === 'PAYMENT') prev.push(row);
  return prev;
}
