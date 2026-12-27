// Read-only Base USDC paid-calls sales panel.
// Strictly $0 spend: uses public Base RPC eth_getLogs only.
// Zero private keys, zero signing, zero wallet writes, zero transactions.

export const BASE_USDC_ADDRESS = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
export const DEFAULT_PAYOUT_WALLET = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
export const DEFAULT_BASE_RPC_URL = 'https://mainnet.base.org';
export const TRANSFER_EVENT_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export const DEFAULT_TIER_MAP = Object.freeze({
  '10000': 'Signal Discovery ($0.01)',
  '100000': 'Signal Pass / Signal ($0.10)',
});

function normalizeAddress(addr) {
  const s = String(addr || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(s)) {
    throw new Error(`Invalid EVM address: ${addr}`);
  }
  return s;
}

export function padAddressTopic(addr) {
  const normalized = normalizeAddress(addr);
  return '0x' + '0'.repeat(24) + normalized.slice(2);
}

function unpadTopicAddress(topic) {
  const s = String(topic || '').trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(s)) return null;
  return '0x' + s.slice(26);
}

/**
 * Format atomic 6-decimal USDC (BigInt or numeric string) cleanly.
 * Always shows at least 2 decimal places and up to 6 when non-zero sub-cents exist.
 */
export function formatUsdcAtomic(atomic) {
  const raw = BigInt(atomic ?? 0);
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const whole = abs / 1_000_000n;
  const fracFull = (abs % 1_000_000n).toString().padStart(6, '0');
  const trimmed = fracFull.replace(/0+$/, '');
  const frac = trimmed.length < 2 ? fracFull.slice(0, 2) : trimmed;
  return `${negative ? '-' : ''}${whole.toString()}.${frac}`;
}

export function classifySaleTier(atomicAmount, tierMap = DEFAULT_TIER_MAP) {
  const key = BigInt(atomicAmount ?? 0).toString();
  if (tierMap && Object.prototype.hasOwnProperty.call(tierMap, key)) {
    return tierMap[key];
  }
  return 'Unclassified / Custom';
}

export function parseTransferLogs(logs = [], options = {}) {
  const payoutWallet = normalizeAddress(options.payoutWallet || DEFAULT_PAYOUT_WALLET);
  const expectedToTopic = padAddressTopic(payoutWallet);
  const tierMap = options.tierMap || DEFAULT_TIER_MAP;
  const timestampsByBlock = options.timestampsByBlock || {};

  const sales = [];
  for (const log of logs) {
    if (!log || !Array.isArray(log.topics) || log.topics.length < 3) continue;
    const eventTopic = String(log.topics[0] || '').toLowerCase();
    const toTopic = String(log.topics[2] || '').toLowerCase();
    if (eventTopic !== TRANSFER_EVENT_TOPIC || toTopic !== expectedToTopic) continue;

    let amountBig;
    try {
      const dataHex = log.data && log.data !== '0x' ? log.data : '0x0';
      amountBig = BigInt(dataHex);
    } catch {
      continue;
    }

    const blockNumber = log.blockNumber ? Number(BigInt(log.blockNumber)) : null;
    const timestamp =
      log.timestamp ??
      (blockNumber !== null ? (timestampsByBlock[blockNumber] ?? timestampsByBlock[String(blockNumber)] ?? null) : null);

    sales.push({
      txHash: String(log.transactionHash || ''),
      blockNumber,
      logIndex: log.logIndex ? Number(BigInt(log.logIndex)) : 0,
      from: unpadTopicAddress(log.topics[1]) || '',
      to: payoutWallet,
      amountAtomic: amountBig.toString(),
      amountUsd: formatUsdcAtomic(amountBig),
      tier: classifySaleTier(amountBig, tierMap),
      timestamp: timestamp ? String(timestamp) : null,
    });
  }

  sales.sort((a, b) => {
    const bd = (b.blockNumber ?? 0) - (a.blockNumber ?? 0);
    if (bd !== 0) return bd;
    return (b.logIndex ?? 0) - (a.logIndex ?? 0);
  });

  return sales;
}

export function summarizeSalesLogs(logs = [], options = {}) {
  const payoutWallet = normalizeAddress(options.payoutWallet || DEFAULT_PAYOUT_WALLET);
  const sales = parseTransferLogs(logs, { ...options, payoutWallet });
  const recentLimit = Number.isInteger(options.recentLimit) && options.recentLimit > 0 ? options.recentLimit : 10;

  let totalAtomic = 0n;
  const byTierMap = new Map();

  for (const sale of sales) {
    const amt = BigInt(sale.amountAtomic);
    totalAtomic += amt;
    const prev = byTierMap.get(sale.tier) || { tier: sale.tier, count: 0, totalAtomic: 0n };
    prev.count += 1;
    prev.totalAtomic += amt;
    byTierMap.set(sale.tier, prev);
  }

  const byTier = Array.from(byTierMap.values()).map((entry) => ({
    tier: entry.tier,
    count: entry.count,
    totalAtomic: entry.totalAtomic.toString(),
    totalUsd: formatUsdcAtomic(entry.totalAtomic),
  }));

  const latest = sales.length > 0 ? sales[0] : null;

  return {
    schema: 'authichain-signal.base-usdc-sales/v1',
    readOnly: true,
    chain: 'eip155:8453',
    tokenAddress: BASE_USDC_ADDRESS,
    payoutWallet,
    totalCalls: sales.length,
    totalAtomic: totalAtomic.toString(),
    totalUsd: formatUsdcAtomic(totalAtomic),
    latestSale: latest
      ? {
          txHash: latest.txHash,
          blockNumber: latest.blockNumber,
          timestamp: latest.timestamp,
          from: latest.from,
          amountAtomic: latest.amountAtomic,
          amountUsd: latest.amountUsd,
          tier: latest.tier,
        }
      : null,
    byTier,
    recentSales: sales.slice(0, recentLimit),
  };
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function renderSalesPanelHtml(summary) {
  const s = summary || summarizeSalesLogs([]);
  const totalCalls = Number(s.totalCalls) || 0;
  const totalUsd = escapeHtml(s.totalUsd || '0.00');
  const wallet = escapeHtml(s.payoutWallet || DEFAULT_PAYOUT_WALLET);
  const latest = s.latestSale;

  const latestHtml = latest
    ? `<div><strong>Latest:</strong> $${escapeHtml(latest.amountUsd)} — ${escapeHtml(latest.tier)} · <code>${escapeHtml(latest.txHash)}</code>${latest.timestamp ? ` (${escapeHtml(latest.timestamp)})` : ''}</div>`
    : '<div><strong>Latest:</strong> No paid calls recorded in scanned range.</div>';

  const tierRows = Array.isArray(s.byTier) && s.byTier.length > 0
    ? s.byTier
        .map(
          (row) =>
            `<tr><td>${escapeHtml(row.tier)}</td><td>${Number(row.count) || 0}</td><td>$${escapeHtml(row.totalUsd)}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="3">0 paid calls</td></tr>';

  return `<section class="ac-sales-panel" data-chain="eip155:8453" data-read-only="true">
  <h3>Base USDC Paid Calls (Read-Only)</h3>
  <p>Wallet: <code>${wallet}</code></p>
  <div class="ac-sales-metrics">
    <span><strong>Total Calls:</strong> ${totalCalls}</span>
    <span><strong>Total USDC:</strong> $${totalUsd}</span>
  </div>
  ${latestHtml}
  <table>
    <thead><tr><th>Tier</th><th>Calls</th><th>USDC</th></tr></thead>
    <tbody>${tierRows}</tbody>
  </table>
</section>`;
}

/**
 * Fetch ERC-20 Transfer logs into PAYOUT_WALLET via public Base RPC eth_getLogs.
 * Strictly read-only, $0 spend, zero signing/wallet writes.
 */
export async function fetchBaseUsdcSales(options = {}) {
  const env = options.env || (typeof process !== 'undefined' ? process.env : {});
  const rpcUrl = String(options.rpcUrl || env.BASE_RPC_URL || DEFAULT_BASE_RPC_URL).trim();
  const payoutWallet = normalizeAddress(options.payoutWallet || env.PAYOUT_WALLET || DEFAULT_PAYOUT_WALLET);
  const fromBlock = options.fromBlock || '0x0';
  const toBlock = options.toBlock || 'latest';
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const response = await fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_getLogs',
      params: [
        {
          address: BASE_USDC_ADDRESS,
          fromBlock,
          toBlock,
          topics: [TRANSFER_EVENT_TOPIC, null, padAddressTopic(payoutWallet)],
        },
      ],
    }),
  });

  if (!response.ok) {
    throw new Error(`Base RPC HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (payload.error) {
    throw new Error(`Base RPC error: ${payload.error.message || 'unknown'}`);
  }
  const logs = Array.isArray(payload.result) ? payload.result : [];
  return summarizeSalesLogs(logs, {
    payoutWallet,
    tierMap: options.tierMap,
    timestampsByBlock: options.timestampsByBlock,
    recentLimit: options.recentLimit,
  });
}
