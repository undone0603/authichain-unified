// Credential-free execution planner and dry-run simulator for Base (eip155:8453).
// Strictly $0 spend by default: never broadcasts transactions, never funds wallets,
// and never stores or logs private keys or API secret values.

export const TRADING_MODES = Object.freeze(['paper', 'dry-run', 'live']);

export const ENV_NAMES = Object.freeze([
  'TRADING_MODE',
  'KILL_SWITCH',
  'MAX_TRADE_USD',
  'MAX_DAILY_LOSS_USD',
  'MAX_OPEN_POSITIONS',
  'SLIPPAGE_CAP_BPS',
  'MAX_QUOTE_AGE_MS',
  'CDP_API_KEY_ID',
  'CDP_API_KEY_SECRET',
  'BASE_RPC_URL',
]);

function positiveFinite(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function nonNegativeInt(raw, fallback) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/**
 * Load execution config from env var names only.
 * Never copies or returns secret values (only boolean presence flags).
 */
export function loadExecutionConfig(env = process.env) {
  const rawMode = String(env.TRADING_MODE ?? 'paper').trim().toLowerCase();
  const tradingMode = TRADING_MODES.includes(rawMode) ? rawMode : 'paper';

  // Fail closed: kill switch stays active unless explicitly set to "false".
  const rawKill = String(env.KILL_SWITCH ?? 'true').trim().toLowerCase();
  const killSwitch = rawKill !== 'false';

  const maxTradeUsd = positiveFinite(env.MAX_TRADE_USD, 25);
  const maxDailyLossUsd = positiveFinite(env.MAX_DAILY_LOSS_USD, 25);
  const maxOpenPositions = nonNegativeInt(env.MAX_OPEN_POSITIONS, 1);
  const slippageCapBps = positiveFinite(env.SLIPPAGE_CAP_BPS, 200);
  const maxQuoteAgeMs = positiveFinite(env.MAX_QUOTE_AGE_MS, 30_000);
  const baseRpcUrl = String(env.BASE_RPC_URL || 'https://mainnet.base.org').trim();

  const hasCdpCredentials = Boolean(
    String(env.CDP_API_KEY_ID || '').trim() &&
      String(env.CDP_API_KEY_SECRET || '').trim()
  );

  return Object.freeze({
    chain: 'eip155:8453',
    tradingMode,
    killSwitch,
    maxTradeUsd,
    maxDailyLossUsd,
    maxOpenPositions,
    slippageCapBps,
    maxQuoteAgeMs,
    baseRpcUrl,
    hasCdpCredentials,
  });
}

function computeSlippageBounds(quotePriceUsd, side, slippageBps) {
  const frac = slippageBps / 10_000;
  if (side === 'buy') {
    return {
      slippageBps,
      maxExecutionPriceUsd: +((quotePriceUsd * (1 + frac)).toFixed(8)),
      minExecutionPriceUsd: quotePriceUsd,
    };
  }
  return {
    slippageBps,
    maxExecutionPriceUsd: quotePriceUsd,
    minExecutionPriceUsd: +((quotePriceUsd * (1 - frac)).toFixed(8)),
  };
}

/**
 * Validate an execution intent against all fail-closed safety guards.
 * Never performs network requests, signing, or on-chain broadcasts.
 */
export function planExecution(intent = {}, config = loadExecutionConfig({}), state = {}, nowMs = Date.now(), options = {}) {
  const mode = TRADING_MODES.includes(config.tradingMode) ? config.tradingMode : 'paper';
  const side = String(intent.side || '').trim().toLowerCase();
  const amountUsd = Number(intent.amountUsd);
  const quotePriceUsd = Number(intent.quotePriceUsd);
  const quoteTimestampMs = Number(intent.quoteTimestampMs);
  const requestedSlippageBps =
    intent.slippageBps === undefined ? config.slippageCapBps : Number(intent.slippageBps);

  const dailyLossUsd = Math.max(0, Number(state.dailyLossUsd) || 0);
  const openPositions = Math.max(0, Math.floor(Number(state.openPositions) || 0));
  const quoteAgeMs = Number.isFinite(quoteTimestampMs) ? nowMs - quoteTimestampMs : Number.POSITIVE_INFINITY;

  const checks = [];
  let blockedReason = null;
  const record = (name, passed, detail) => {
    checks.push({ name, passed, detail });
    if (!passed && blockedReason === null) blockedReason = name;
  };

  record('kill_switch', !config.killSwitch, config.killSwitch ? 'KILL_SWITCH is active (must be explicitly "false")' : 'KILL_SWITCH explicitly disabled');
  record('valid_side', side === 'buy' || side === 'sell', `side=${side || 'missing'}`);
  record('valid_amount', Number.isFinite(amountUsd) && amountUsd > 0, `amountUsd=${amountUsd}`);
  record('valid_quote_price', Number.isFinite(quotePriceUsd) && quotePriceUsd > 0, `quotePriceUsd=${quotePriceUsd}`);
  record(
    'max_trade_usd',
    Number.isFinite(amountUsd) && amountUsd > 0 && amountUsd <= config.maxTradeUsd,
    `${amountUsd} <= ${config.maxTradeUsd}`
  );
  record(
    'max_daily_loss_usd',
    dailyLossUsd < config.maxDailyLossUsd,
    `dailyLossUsd=${dailyLossUsd} < ${config.maxDailyLossUsd}`
  );
  record(
    'max_open_positions',
    side !== 'buy' || openPositions < config.maxOpenPositions,
    `openPositions=${openPositions} < ${config.maxOpenPositions}`
  );
  record(
    'slippage_cap_bps',
    Number.isFinite(requestedSlippageBps) &&
      requestedSlippageBps >= 0 &&
      requestedSlippageBps <= config.slippageCapBps,
    `slippageBps=${requestedSlippageBps} <= ${config.slippageCapBps}`
  );
  record(
    'fresh_quote',
    Number.isFinite(quoteTimestampMs) && quoteAgeMs >= -5_000 && quoteAgeMs <= config.maxQuoteAgeMs,
    `quoteAgeMs=${Number.isFinite(quoteAgeMs) ? quoteAgeMs : 'missing'} <= ${config.maxQuoteAgeMs}`
  );

  const hasSignerAdapter = Boolean(options && typeof options.signerAdapter === 'function');
  if (mode === 'live') {
    record(
      'live_signer_adapter',
      hasSignerAdapter,
      hasSignerAdapter ? 'explicit signer adapter provided' : 'refusing live broadcast without explicit signer/router adapter'
    );
    record(
      'cdp_credentials_present',
      config.hasCdpCredentials,
      config.hasCdpCredentials ? 'CDP credential env vars set' : 'CDP_API_KEY_ID / CDP_API_KEY_SECRET not set'
    );
  }

  const ok = blockedReason === null;
  const action =
    !ok ? 'blocked'
      : mode === 'paper' ? 'paper_noop'
        : mode === 'dry-run' ? 'simulate_order'
          : 'ready_for_external_signer';

  const slippageBounds =
    Number.isFinite(quotePriceUsd) && quotePriceUsd > 0 && (side === 'buy' || side === 'sell')
      ? computeSlippageBounds(quotePriceUsd, side, Number.isFinite(requestedSlippageBps) ? requestedSlippageBps : config.slippageCapBps)
      : null;

  return {
    ok,
    mode,
    chain: config.chain,
    action,
    reason: ok ? null : blockedReason,
    checks,
    slippageBounds,
    envStatus: {
      hasCdpCredentials: config.hasCdpCredentials,
      baseRpcConfigured: Boolean(config.baseRpcUrl),
    },
  };
}

/**
 * Deterministic $0-spend dry-run simulator. Always forces mode="dry-run" and broadcast=false.
 */
export function simulateOrder(intent, config = loadExecutionConfig({}), state = {}, nowMs = Date.now()) {
  const dryRunConfig = Object.freeze({ ...config, tradingMode: 'dry-run' });
  const plan = planExecution(intent, dryRunConfig, state, nowMs, {});
  return {
    schema: 'authichain-signal.dry-run-receipt/v1',
    dryRun: true,
    broadcast: false,
    spendUsd: 0,
    evaluatedAtMs: nowMs,
    ...plan,
  };
}
