import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRADING_MODES,
  ENV_NAMES,
  loadExecutionConfig,
  planExecution,
  simulateOrder,
} from '../src/executor.mjs';
import { sizePosition, scaleForLiquidity } from '../src/kelly.mjs';

const NOW = 1_766_660_000_000;
const BASE_INTENT = {
  side: 'buy',
  amountUsd: 10,
  quotePriceUsd: 0.5,
  quoteTimestampMs: NOW - 2_000,
  slippageBps: 100,
};

test('loadExecutionConfig defaults to paper mode and kill switch active', () => {
  const cfg = loadExecutionConfig({});
  assert.equal(cfg.tradingMode, 'paper');
  assert.equal(cfg.killSwitch, true);
  assert.equal(cfg.chain, 'eip155:8453');
  assert.equal(cfg.hasCdpCredentials, false);
  assert.ok(TRADING_MODES.includes(cfg.tradingMode));
  assert.ok(ENV_NAMES.includes('KILL_SWITCH'));
  assert.ok(ENV_NAMES.includes('CDP_API_KEY_ID'));
  assert.ok(ENV_NAMES.includes('CDP_API_KEY_SECRET'));
});

test('loadExecutionConfig never copies secret values into config object', () => {
  const secretValue = 'test-secret-never-store';
  const cfg = loadExecutionConfig({
    CDP_API_KEY_ID: 'key-id-placeholder',
    CDP_API_KEY_SECRET: secretValue,
  });
  assert.equal(cfg.hasCdpCredentials, true);
  assert.equal(JSON.stringify(cfg).includes(secretValue), false);
});

test('KILL_SWITCH blocks execution unless explicitly "false"', () => {
  const cfgDefault = loadExecutionConfig({ TRADING_MODE: 'dry-run' });
  const blocked = planExecution(BASE_INTENT, cfgDefault, { dailyLossUsd: 0, openPositions: 0 }, NOW);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'kill_switch');

  const cfgOn = loadExecutionConfig({ TRADING_MODE: 'dry-run', KILL_SWITCH: '1' });
  assert.equal(planExecution(BASE_INTENT, cfgOn, {}, NOW).reason, 'kill_switch');

  const cfgOff = loadExecutionConfig({ TRADING_MODE: 'dry-run', KILL_SWITCH: 'false' });
  const okPlan = planExecution(BASE_INTENT, cfgOff, { dailyLossUsd: 0, openPositions: 0 }, NOW);
  assert.equal(okPlan.ok, true);
  assert.equal(okPlan.action, 'simulate_order');
});

test('fail-closed guards block trade cap, daily loss, open positions, slippage, and stale quote', () => {
  const cfg = loadExecutionConfig({
    TRADING_MODE: 'dry-run',
    KILL_SWITCH: 'false',
    MAX_TRADE_USD: '25',
    MAX_DAILY_LOSS_USD: '20',
    MAX_OPEN_POSITIONS: '1',
    SLIPPAGE_CAP_BPS: '200',
    MAX_QUOTE_AGE_MS: '30000',
  });

  assert.equal(planExecution({ ...BASE_INTENT, amountUsd: 26 }, cfg, {}, NOW).reason, 'max_trade_usd');
  assert.equal(planExecution(BASE_INTENT, cfg, { dailyLossUsd: 20, openPositions: 0 }, NOW).reason, 'max_daily_loss_usd');
  assert.equal(planExecution(BASE_INTENT, cfg, { dailyLossUsd: 0, openPositions: 1 }, NOW).reason, 'max_open_positions');
  assert.equal(planExecution({ ...BASE_INTENT, slippageBps: 250 }, cfg, {}, NOW).reason, 'slippage_cap_bps');
  assert.equal(
    planExecution({ ...BASE_INTENT, quoteTimestampMs: NOW - 45_000 }, cfg, {}, NOW).reason,
    'fresh_quote'
  );
});

test('live mode refuses broadcast without explicit signer adapter and CDP credentials', () => {
  const cfg = loadExecutionConfig({
    TRADING_MODE: 'live',
    KILL_SWITCH: 'false',
    CDP_API_KEY_ID: 'present',
    CDP_API_KEY_SECRET: 'present',
  });
  const refused = planExecution(BASE_INTENT, cfg, { dailyLossUsd: 0, openPositions: 0 }, NOW);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'live_signer_adapter');
});

test('simulateOrder produces deterministic zero-spend receipt with slippage bounds', () => {
  const cfg = loadExecutionConfig({ TRADING_MODE: 'live', KILL_SWITCH: 'false' });
  const r1 = simulateOrder(BASE_INTENT, cfg, { dailyLossUsd: 0, openPositions: 0 }, NOW);
  const r2 = simulateOrder(BASE_INTENT, cfg, { dailyLossUsd: 0, openPositions: 0 }, NOW);
  assert.deepEqual(r1, r2);
  assert.equal(r1.schema, 'authichain-signal.dry-run-receipt/v1');
  assert.equal(r1.dryRun, true);
  assert.equal(r1.broadcast, false);
  assert.equal(r1.spendUsd, 0);
  assert.equal(r1.ok, true);
  assert.equal(r1.slippageBounds.maxExecutionPriceUsd, 0.505);
});

test('sizePosition clamps inverted minPct > maxPct and DD-Guard never raises risk', () => {
  const sized = sizePosition({
    wins: 4,
    losses: 2,
    grossWinPct: 80,
    grossLossPct: 12,
    consecutiveLosses: 2,
    equity: 100,
    minPct: 0.1,
    maxPct: 0.05,
    defaultPct: 0.05,
  });
  assert.equal(sized.tradable, true);
  assert.ok(sized.pct <= 5, `expected pct <= 5, got ${sized.pct}`);
});

test('scaleForLiquidity never scales pct above sized.pct and removes 8% floor', () => {
  const sized = { pct: 5, usd: 5, formula: 'Half-Kelly', tradable: true };
  const scaled = scaleForLiquidity(sized, 4_000, 15_000);
  assert.ok(scaled.pct <= 5, `expected scaled pct <= 5, got ${scaled.pct}`);
  assert.ok(scaled.pct >= 1, `expected scaled pct >= 1, got ${scaled.pct}`);
});
