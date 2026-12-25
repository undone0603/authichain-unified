import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_USDC_ADDRESS,
  DEFAULT_PAYOUT_WALLET,
  TRANSFER_EVENT_TOPIC,
  padAddressTopic,
  formatUsdcAtomic,
  classifySaleTier,
  parseTransferLogs,
  summarizeSalesLogs,
  escapeHtml,
  renderSalesPanelHtml,
  fetchBaseUsdcSales,
} from '../src/sales-panel.mjs';

const TO_TOPIC = padAddressTopic(DEFAULT_PAYOUT_WALLET);
const OTHER_TOPIC = padAddressTopic('0x1111111111111111111111111111111111111111');
const BUYER_TOPIC = padAddressTopic('0x2222222222222222222222222222222222222222');

function makeLog({ toTopic = TO_TOPIC, atomicHex, blockHex, logIndexHex = '0x0', txHash }) {
  return {
    address: BASE_USDC_ADDRESS,
    topics: [TRANSFER_EVENT_TOPIC, BUYER_TOPIC, toTopic],
    data: atomicHex,
    blockNumber: blockHex,
    logIndex: logIndexHex,
    transactionHash: txHash,
  };
}

test('formatUsdcAtomic preserves 6-decimal BigInt precision cleanly', () => {
  assert.equal(formatUsdcAtomic(0n), '0.00');
  assert.equal(formatUsdcAtomic('10000'), '0.01');
  assert.equal(formatUsdcAtomic('100000'), '0.10');
  assert.equal(formatUsdcAtomic('1234567'), '1.234567');
  assert.equal(formatUsdcAtomic('9007199254740993'), '9007199254.740993');
});

test('classifySaleTier handles known, custom, and unclassified amounts', () => {
  assert.equal(classifySaleTier('10000'), 'Signal Discovery ($0.01)');
  assert.equal(classifySaleTier('100000'), 'Signal Pass / Signal ($0.10)');
  assert.equal(classifySaleTier('50000'), 'Unclassified / Custom');
  assert.equal(
    classifySaleTier('50000', { '50000': 'Case Manifest ($0.05)' }),
    'Case Manifest ($0.05)'
  );
});

test('parseTransferLogs filters strictly to Transfer events into PAYOUT_WALLET', () => {
  const logs = [
    makeLog({ atomicHex: '0x2710', blockHex: '0x10', txHash: '0xaaa' }), // 10000 -> $0.01
    makeLog({ toTopic: OTHER_TOPIC, atomicHex: '0x186a0', blockHex: '0x11', txHash: '0xbbb' }), // ignored
    makeLog({ atomicHex: '0x186a0', blockHex: '0x12', txHash: '0xccc' }), // 100000 -> $0.10
  ];
  const parsed = parseTransferLogs(logs, {
    timestampsByBlock: { 18: '2026-12-25T12:00:00Z' },
  });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].txHash, '0xccc');
  assert.equal(parsed[0].amountUsd, '0.10');
  assert.equal(parsed[0].timestamp, '2026-12-25T12:00:00Z');
  assert.equal(parsed[1].txHash, '0xaaa');
  assert.equal(parsed[1].amountUsd, '0.01');
});

test('summarizeSalesLogs handles empty state (0 sales)', () => {
  const summary = summarizeSalesLogs([]);
  assert.equal(summary.readOnly, true);
  assert.equal(summary.totalCalls, 0);
  assert.equal(summary.totalAtomic, '0');
  assert.equal(summary.totalUsd, '0.00');
  assert.equal(summary.latestSale, null);
  assert.deepEqual(summary.byTier, []);
  const html = renderSalesPanelHtml(summary);
  assert.ok(html.includes('No paid calls recorded'));
  assert.ok(html.includes('0 paid calls'));
});

test('renderSalesPanelHtml escapes HTML safely against XSS', () => {
  const xss = '<script>alert("xss")</script>';
  assert.equal(
    escapeHtml(xss),
    '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'
  );
  const html = renderSalesPanelHtml({
    payoutWallet: DEFAULT_PAYOUT_WALLET,
    totalCalls: 1,
    totalUsd: '0.10',
    latestSale: {
      txHash: xss,
      amountUsd: '0.10',
      tier: xss,
      timestamp: xss,
    },
    byTier: [{ tier: xss, count: 1, totalUsd: '0.10' }],
  });
  assert.equal(html.includes('<script>'), false);
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
});

test('fetchBaseUsdcSales sends read-only eth_getLogs request without private keys', async () => {
  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      async json() {
        return {
          jsonrpc: '2.0',
          id: 1,
          result: [
            makeLog({ atomicHex: '0x186a0', blockHex: '0x20', txHash: '0xfeed' }),
            makeLog({ atomicHex: '0x2710', blockHex: '0x21', txHash: '0xbeef' }),
          ],
        };
      },
    };
  };

  const summary = await fetchBaseUsdcSales({
    rpcUrl: 'https://mainnet.base.org',
    fetchImpl: mockFetch,
    fromBlock: '0x1',
    toBlock: 'latest',
  });
  assert.equal(capturedBody.method, 'eth_getLogs');
  assert.equal(capturedBody.params[0].address, BASE_USDC_ADDRESS);
  assert.equal(capturedBody.params[0].topics[0], TRANSFER_EVENT_TOPIC);
  assert.equal(capturedBody.params[0].topics[2], TO_TOPIC);
  assert.equal(summary.totalCalls, 2);
  assert.equal(summary.totalUsd, '0.11');
  assert.equal(summary.latestSale.txHash, '0xbeef');
});
