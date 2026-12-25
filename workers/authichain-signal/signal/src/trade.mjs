export function firstMarkHolds(quotedLp, minLp) {
  return Number(quotedLp) >= Number(minLp);
}

export function markToMarket(trade, price) {
  const px = Number(price);
  if (!(px > 0) || !(trade.entryPrice > 0)) return null;
  const pnlPct = +((((px - trade.entryPrice) / trade.entryPrice) * 100).toFixed(2));
  const pnlUsd = +(((trade.sizeUsd * pnlPct) / 100).toFixed(2));
  return { exitPrice: px, pnlPct, pnlUsd };
}

// Hours a quoted paper position may stay open before a time-stop closes it at
// the mark. Clamped to half the stale-tape window so an open position that
// never reaches TP/SL cannot block new signals long enough to pause sales.
export function effectiveMaxHoldHours(maxHoldHours, staleTapeHours) {
  const hold = Number(maxHoldHours);
  const stale = Number(staleTapeHours);
  const limit = Number.isFinite(hold) && hold > 0 ? hold : 0;
  const cap = Number.isFinite(stale) && stale > 0 ? stale / 2 : 0;
  if (limit && cap) return Math.min(limit, cap);
  return limit || cap;
}

// Hours with no usable quote before an open paper position is voided, clamped
// to half the stale-tape window (Research follow-up, gate e5bc1437): a
// position with no quote must not block new entries long enough to pause sales.
export function quoteVoidHours(paperQuoteStaleHours, staleTapeHours) {
  return effectiveMaxHoldHours(paperQuoteStaleHours, staleTapeHours);
}

export function exitSignal(pnlPct, config, heldHours = 0) {
  if (pnlPct >= config.TAKE_PROFIT_PCT) {
    return { close: true, reason: `take-profit +${pnlPct}%` };
  }
  if (pnlPct <= config.STOP_LOSS_PCT) {
    return { close: true, reason: `stop-loss ${pnlPct}%` };
  }
  const maxHold = effectiveMaxHoldHours(config.PAPER_MAX_HOLD_HOURS, config.STALE_TAPE_HOURS);
  const held = Number(heldHours);
  if (maxHold > 0 && Number.isFinite(held) && held >= maxHold) {
    return { close: true, reason: `time-stop ${Math.floor(held)}h at ${pnlPct >= 0 ? '+' : ''}${pnlPct}%` };
  }
  return { close: false, reason: 'mark to market' };
}

export function settle(equity, consecutiveLosses, pnlPct, pnlUsd) {
  const next = {
    ...equity,
    currentBalance: +(equity.currentBalance + pnlUsd).toFixed(2),
    lastCloseDelta: pnlUsd,
  };
  let streak = consecutiveLosses;
  if (pnlPct >= 0) {
    next.wins += 1;
    next.grossWinPct = +(next.grossWinPct + pnlPct).toFixed(4);
    streak = 0;
  } else {
    next.losses += 1;
    next.grossLossPct = +(next.grossLossPct + Math.abs(pnlPct)).toFixed(4);
    streak += 1;
  }
  return { equity: next, consecutiveLosses: streak, win: pnlPct >= 0 };
}
