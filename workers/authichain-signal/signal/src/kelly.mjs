// Half-Kelly with a floor, a cap, and a hard stop when the sample has no edge.
export function sizePosition({
  wins,
  losses,
  grossWinPct,
  grossLossPct,
  consecutiveLosses,
  equity,
  minPct,
  maxPct,
  defaultPct,
  voids = 0,
}) {
  const total = wins + losses;
  const safeMax = Math.max(0, Number(maxPct) || 0);
  const safeMin = Math.min(Math.max(0, Number(minPct) || 0), safeMax);
  // Voided paper positions (no price to mark) are not sized, but every public
  // win rate counts them in the denominator (Research gate 2026-11-29 F4).
  const v = Math.max(0, Number(voids) || 0);
  let riskPct = defaultPct;
  let formula = 'bootstrap 28%';
  let tradable = true;

  if (wins === 0 && losses >= 3) {
    riskPct = 0;
    tradable = false;
    formula = `no edge (0W/${losses}L${v ? `/${v}V` : ''})`;
  } else if (total >= 3 && wins > 0 && losses > 0) {
    const p = wins / total;
    const q = 1 - p;
    const avgWin = grossWinPct / wins;
    const avgLoss = Math.max(1, grossLossPct / losses);
    const b = avgWin / avgLoss;
    const rawKelly = b > 0 ? (p * b - q) / b : Number.NaN;
    if (!(rawKelly > 0) || !Number.isFinite(rawKelly)) {
      riskPct = 0;
      tradable = false;
      formula = 'no edge (Kelly <= 0)';
    } else {
      riskPct = Math.min(safeMax, Math.max(safeMin, rawKelly * 0.5));
      // F7: W% is the rate sizing actually uses (W/L); the void-inclusive public
      // win rate is shown separately. Sizing is unchanged.
      formula = `Half-Kelly (W:${Math.round(p * 100)}% on ${wins}W/${losses}L${v ? ` · ${v} void, win rate incl voids ${Math.round((wins / (total + v)) * 100)}%` : ''} R:${b.toFixed(1)}x)`;
    }
  }

  if (tradable && consecutiveLosses >= 2) {
    riskPct = Math.min(safeMax, Math.max(safeMin, riskPct * 0.5));
    formula = `DD-Guard (${consecutiveLosses}L streak)`;
  }

  const pct = Math.round(riskPct * 100);
  const usd = +((equity * (pct / 100)).toFixed(2));
  return { pct, usd, formula, tradable };
}

export function scaleForLiquidity(sized, liquidityUsd, fullLp = 15000, minPct = 1) {
  if (!sized?.tradable) return sized;
  const lp = Number(liquidityUsd) || 0;
  const scale = Math.min(1, Math.max(0.25, lp / fullLp));
  const floorPct = Math.min(Math.max(0, Number(minPct) || 0), Math.max(0, sized.pct));
  const pct = Math.min(sized.pct, Math.max(floorPct, Math.round(sized.pct * scale)));
  const usd = +(((sized.usd / Math.max(sized.pct, 1)) * pct).toFixed(2));
  return {
    ...sized,
    pct,
    usd,
    formula: lp >= fullLp ? sized.formula : `${sized.formula} · LP scale ${scale.toFixed(2)}`,
  };
}
