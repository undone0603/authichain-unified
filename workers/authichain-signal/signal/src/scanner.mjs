export const IGNORED_SYMBOLS = new Set([
  'WETH', 'ETH', 'BASE', 'USDC', 'USDT', 'DAI', 'CBBTC', 'USDBC', 'EURC', 'WSTETH', 'CBETH',
  'WBTC', 'WEETH', 'RETH', 'TBTC', 'BTC', 'BTCB', 'SOL',
  'AERO', 'VIRTUAL',
]);

export const IGNORED_ADDRESSES = new Set([
  '0x4200000000000000000000000000000000000006', // WETH
  '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', // USDC
  '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', // USDbC
  '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', // cbBTC
  '0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22', // cbETH
  '0x50c5725949a6f0c72e6c4a641f24049a917db0cb', // DAI on Base
  '0x940181a94a35a4569e4529a3cdfb74e38fd98631', // AERO
  '0x0b3e328455c4059eeb9e3f84b554c05116e3f3c5', // VIRTUAL
].map((addr) => addr.toLowerCase()));

export function isMajor(candidate) {
  const bare = String(candidate.symbol || '').replace(/^\$/, '').toUpperCase();
  if (IGNORED_SYMBOLS.has(bare)) return true;
  const token = String(candidate.tokenAddress || '').toLowerCase();
  return IGNORED_ADDRESSES.has(token);
}

export function asList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.pairs)) return payload.pairs;
  return [];
}

export const REJECTION_TTL_MS = 15 * 60 * 1000;
export const IDLE_REJECTION = 'idle · no Base boost or profile this poll';

export function geckoTokenAddress(id) {
  const value = String(id || '');
  const idx = value.lastIndexOf('_0x');
  const addr = idx >= 0 ? value.slice(idx + 1) : value;
  return /^0x[0-9a-fA-F]{40}$/.test(addr) ? addr : '';
}

export function collectGeckoBaseTokens(payload) {
  const seen = new Set();
  const out = [];
  for (const row of payload?.data || []) {
    const addr = geckoTokenAddress(row?.relationships?.base_token?.data?.id);
    if (!addr) continue;
    const key = addr.toLowerCase();
    if (seen.has(key) || IGNORED_ADDRESSES.has(key)) continue;
    seen.add(key);
    out.push(addr);
  }
  return out;
}

// Base pools 6-72 h old (Research brief 2026-11-29, blocker 1). The rug screen
// (RUG_DEFAULTS: pair age >= 360 min, >= 5 sells, buys < 85%) and the $4k-$50k
// LP band reject every brand-new pool, and boosts/profiles rarely carry Base, so
// the scanner starved. This feed only supplies candidates; it does not relax
// any screen. Source: GeckoTerminal /networks/base/pools sorted by 24 h volume
// (the free API does not sort by age and caps new_pools at 10 pages, ~3 h).
export const AGED_POOL_MIN_HOURS = 6;
export const AGED_POOL_MAX_HOURS = 72;
export const AGED_POOL_CAP = 40;
export const AGED_POOL_PAGES = 10;

export function collectGeckoAgedPools(payload, { now = Date.now(), minHours = AGED_POOL_MIN_HOURS, maxHours = AGED_POOL_MAX_HOURS } = {}) {
  const out = [];
  const seen = new Set();
  for (const row of payload?.data || []) {
    const addr = geckoTokenAddress(row?.relationships?.base_token?.data?.id);
    if (!addr) continue;
    const key = addr.toLowerCase();
    if (seen.has(key) || IGNORED_ADDRESSES.has(key)) continue;
    const created = Date.parse(row?.attributes?.pool_created_at || '');
    if (!Number.isFinite(created)) continue;
    const ageHours = (now - created) / 3_600_000;
    if (ageHours < minHours || ageHours > maxHours) continue;
    seen.add(key);
    out.push({ tokenAddress: addr, poolCreatedAt: new Date(created).toISOString() });
  }
  return out;
}

/** Merge fresh rows into the cache, drop rows that aged past maxHours, newest first, capped. */
export function mergeAgedFeed(cache, rows, { now = Date.now(), maxHours = AGED_POOL_MAX_HOURS, cap = AGED_POOL_CAP } = {}) {
  const byKey = new Map();
  for (const row of [...(rows || []), ...(cache || [])]) {
    const addr = String(row?.tokenAddress || '');
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
    const key = addr.toLowerCase();
    if (byKey.has(key)) continue;
    const created = Date.parse(row.poolCreatedAt || '');
    if (!Number.isFinite(created) || (now - created) / 3_600_000 > maxHours) continue;
    byKey.set(key, { tokenAddress: addr, poolCreatedAt: new Date(created).toISOString() });
  }
  return [...byKey.values()]
    .sort((a, b) => Date.parse(b.poolCreatedAt) - Date.parse(a.poolCreatedAt))
    .slice(0, cap);
}

export function mergeAddresses(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const addr of list || []) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr || '')) continue;
      const key = addr.toLowerCase();
      if (seen.has(key) || IGNORED_ADDRESSES.has(key)) continue;
      seen.add(key);
      out.push(addr);
    }
  }
  return out;
}

export function normalizeLastRejection(raw, now = Date.now()) {
  if (!raw) return null;
  if (typeof raw === 'string') return { line: raw, at: 0 };
  const line = String(raw.line || '').trim();
  if (!line) return null;
  return { line, at: Number(raw.at) || now };
}

export function rejectionPreview(lastRejection, now = Date.now()) {
  const row = normalizeLastRejection(lastRejection, now);
  if (!row || now - row.at > REJECTION_TTL_MS) return IDLE_REJECTION;
  return row.line;
}

export function pruneRejections(list, now = Date.now()) {
  const seen = new Set();
  const out = [];
  for (const row of list || []) {
    const at = Number(row?.at) || 0;
    if (!row || now - at > REJECTION_TTL_MS) continue;
    const key = String(row.symbol || row.line || '').replace(/^\$/, '').toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      symbol: row.symbol || null,
      reason: row.reason || row.line || '',
      lp: row.lp ?? null,
      at,
    });
    if (out.length >= 8) break;
  }
  return out;
}

export function rememberRejection(list, row, now = Date.now()) {
  const next = [{
    symbol: row.symbol || null,
    reason: row.reason || '',
    lp: row.lp ?? null,
    at: now,
  }, ...(Array.isArray(list) ? list : [])];
  return pruneRejections(next, now);
}

export function seedRejectionsFromChain(rows, now = Date.now()) {
  const acc = [];
  for (let i = (rows || []).length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row?.tag !== 'FILTERED' && row?.tag !== 'SKIP' && row?.tag !== 'VOID') continue;
    const at = Date.parse(row.iso) || 0;
    if (!at || now - at > REJECTION_TTL_MS) continue;
    const lpMatch = String(row.reason || '').match(/LP \$(\d+)/i);
    acc.push({
      symbol: row.symbol || null,
      reason: row.reason || '',
      lp: row.meta?.lp ?? (lpMatch ? Number(lpMatch[1]) : null),
      at,
    });
  }
  return pruneRejections(acc, now);
}

export function isLiveSetup(signal) {
  if (!signal || typeof signal !== 'object') return false;
  if (signal.status === 'SCANNING_FOR_NEXT_SETUP') return false;
  return Boolean(signal.tokenAddress && signal.symbol && signal.pairAddress);
}

export function signalForOpenTrade(signal, trade) {
  if (trade) return isLiveSetup(signal) ? signal : null;
  if (signal?.status === 'WATCH' && isLiveSetup(signal)) return signal;
  return null;
}

export function watchIsFresh(signal, now = Date.now()) {
  if (signal?.status !== 'WATCH' || !isLiveSetup(signal)) return false;
  const at = Date.parse(signal.timestamp);
  return Number.isFinite(at) && now - at < REJECTION_TTL_MS;
}

export function passedTapeCards(candidates, limits) {
  return (candidates || []).filter((c) => {
    if (isHoneypotPrint(c)) return false;
    return isWatchEligible(c, limits);
  }).map((c) => ({
    symbol: c.symbol,
    lp: Math.round(Number(c.liquidityUsd ?? c.lp) || 0),
    spike: Number(c.volSpike ?? c.spike) || 0,
    m5Sells: Number(c.m5Sells) || 0,
    source: c.source || 'boost',
  }));
}

export function tapePreview(tape, n = 6) {
  return (Array.isArray(tape) ? tape : []).slice(0, n).map((row) => ({
    symbol: row.symbol,
    lp: Math.round(Number(row.lp) || 0),
    spike: Number(row.spike) || 0,
    m5Sells: Number(row.m5Sells) || 0,
    source: row.source || 'launchpad',
  })).filter((row) => row.symbol);
}

export function tapeHeadCard(tape) {
  const row = tapePreview(tape, 1)[0];
  if (!row) return null;
  return {
    symbol: row.symbol,
    lp: row.lp ?? null,
    bytecode: row.bytecode || null,
    status: 'WATCH',
  };
}

export function tapeUpgrade(tape) {
  const rows = tapePreview(tape);
  if (!rows.length) return null;
  return rows.reduce((best, row) => (Number(row.spike || 0) > Number(best.spike || 0) ? row : best));
}

export function tapeWithLiveWatch(tape, signal) {
  const cards = Array.isArray(tape) ? [...tape] : [];
  if (!signal?.symbol) return cards;
  const card = {
    symbol: signal.symbol,
    lp: Math.round(Number(signal.lp) || 0),
    spike: Number(signal.volSpike) || 0,
    m5Sells: Number(signal.m5Sells) || 0,
    source: signal.source || 'launchpad',
  };
  const key = symbolKey(card.symbol);
  return [card, ...cards.filter((row) => symbolKey(row.symbol) !== key)];
}

export function watchUpgradeCard(signal, { publicUrl } = {}) {
  if (!isLiveSetup(signal)) return null;
  const base = String(publicUrl || '').replace(/\/$/, '');
  return {
    sku: 'alpha',
    amount: '50000',
    pay: `${base}/api/x402/signal`,
    status: signal.status || 'ENTER',
    symbol: signal.symbol,
    tokenAddress: signal.tokenAddress,
    pairAddress: signal.pairAddress,
    spike: signal.volSpike ?? null,
    lp: signal.lp ?? null,
    m5Sells: signal.m5Sells ?? null,
    bytecode: signal.bytecodeStatus || null,
  };
}

export function passOfferCard({ publicUrl } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  return {
    sku: 'pass',
    amount: '100000',
    pay: `${base}/api/x402/pass`,
    ttlMs: 60 * 60 * 1000,
    alphaCredits: 1,
    includes: ['tape', 'alpha'],
    note: '60-minute tape + one live alpha',
  };
}

export const WATCH_MIN_LP_USD = 4000;
export const WATCH_MAX_LP_USD = 50000;

export function paperLosersFromChain(rows) {
  const symbols = new Set();
  const pairs = new Set();
  const tokens = new Set();
  for (const row of rows || []) {
    if (row?.tag !== 'EXIT') continue;
    const pnl = Number(row.meta?.pnlPct);
    if (!(pnl < 0)) continue;
    if (row.symbol) symbols.add(symbolKey(row.symbol));
    const pair = String(row.meta?.pair || '').toLowerCase();
    if (pair) pairs.add(pair);
    const token = String(row.meta?.token || '').toLowerCase();
    if (token) tokens.add(token);
  }
  return { symbols, pairs, tokens };
}

export function isPaperLoser(candidate, losers) {
  if (!losers) return false;
  if (candidate?.symbol && losers.symbols?.has(symbolKey(candidate.symbol))) return true;
  const pair = String(candidate?.pairAddress || '').toLowerCase();
  if (pair && losers.pairs?.has(pair)) return true;
  const token = String(candidate?.tokenAddress || '').toLowerCase();
  if (token && losers.tokens?.has(token)) return true;
  return false;
}

export const SOLD_WATCH_TTL_MS = 15 * 60 * 1000;

export function isSoldWatch(candidate, decisions, now = Date.now()) {
  if (!decisions) return false;
  const row = decisions[decisionKey(candidate)] || decisions[symbolKey(candidate.symbol)];
  if (!row || row.result !== 'sold') return false;
  return now - Number(row.at || 0) < SOLD_WATCH_TTL_MS;
}

export function isSoldMarked(candidate, soldUntil, now = Date.now()) {
  if (!soldUntil || !candidate) return false;
  const keys = [symbolKey(candidate.symbol), decisionKey(candidate)].filter(Boolean);
  return keys.some((key) => Number(soldUntil[key] || 0) > now);
}

export function isWatchEligible(candidate, limits = {}) {
  if (!candidate?.pairAddress || !/^0x[0-9a-fA-F]{40}$/.test(candidate.tokenAddress || '')) return false;
  if (isMajor(candidate)) return false;
  if (candidate.source !== 'launchpad') return false;
  if (isPaperLoser(candidate, limits.paperLosers)) return false;
  if (isSoldWatch(candidate, limits.decisions, limits.now)) return false;
  if (isSoldMarked(candidate, limits.soldUntil, limits.now)) return false;
  const lp = Number(candidate.liquidityUsd ?? candidate.lp) || 0;
  const min = Number(limits.LAUNCHPAD_MIN_LIQUIDITY_USD ?? limits.WATCH_MIN_LP_USD) || WATCH_MIN_LP_USD;
  const max = Number(limits.WATCH_MAX_LP_USD) || WATCH_MAX_LP_USD;
  return lp >= min && lp <= max;
}

export function pickWatchRanked(candidates, limits = {}) {
  return (candidates || [])
    .filter((candidate) => isWatchEligible(candidate, limits))
    .sort((a, b) => Number(b.volSpike || 0) - Number(a.volSpike || 0));
}

export function pickWatchCandidate(candidates, limits = {}) {
  return pickWatchRanked(candidates, limits)[0] || null;
}

export function watchLpOutOfBand(lp, limits = {}) {
  const n = Number(lp);
  if (!Number.isFinite(n) || n <= 0) return false;
  const min = Number(limits.WATCH_MIN_LP_USD) || WATCH_MIN_LP_USD;
  const max = Number(limits.WATCH_MAX_LP_USD) || WATCH_MAX_LP_USD;
  return n < min || n > max;
}

export function pickStagedWatch(ranked, current) {
  const cur = String(current?.tokenAddress || '').toLowerCase();
  return (ranked || []).find((row) => String(row.tokenAddress || '').toLowerCase() !== cur) || null;
}

export function watchBytecodeSafe(badge) {
  const s = String(badge || '');
  if (!s) return true;
  if (/watch blocked|SELFDESTRUCT|unverified|NO_ADDR|TRUNCATED|BLACKLIST|EOA\/EMPTY/i.test(s)) return false;
  if (/PROXY 0\.0KB/i.test(s)) return false;
  return true;
}

export function watchInspectOk(rpc) {
  if (!rpc || rpc.action === 'retry') return false;
  if (rpc.safe === false) return false;
  return watchBytecodeSafe(rpc.badge);
}

export function shouldKeepWatch(stored, limits = {}, now = Date.now()) {
  if (!watchIsFresh(stored, now)) return false;
  if (!isWatchEligible({
    symbol: stored.symbol,
    tokenAddress: stored.tokenAddress,
    pairAddress: stored.pairAddress,
    source: stored.source,
    liquidityUsd: stored.lp,
  }, limits)) return false;
  return watchBytecodeSafe(stored.bytecodeStatus);
}

export function holdClearedWatch(stored, limits = {}) {
  if (!limits.holdCleared || !stored) return false;
  const held = limits.heldClear || {
    symbol: stored.symbol,
    lp: stored.lp,
    bytecode: stored.bytecodeStatus || stored.bytecode,
    tokenAddress: stored.tokenAddress,
    pairAddress: stored.pairAddress,
    source: stored.source,
  };
  const payable = heldClearReady(held, limits);
  if (limits.heldSymbol && String(stored.symbol || '') === String(limits.heldSymbol || '')) return payable;
  return /RPC OK/i.test(String(stored.bytecodeStatus || stored.bytecode || '')) && payable;
}

export const CHECKOUT_HOLD_MS = 60 * 60 * 1000;

export function nextCheckoutHoldUntil(currentUntil, now = Date.now(), ms = CHECKOUT_HOLD_MS) {
  const until = Number(currentUntil || 0);
  if (until > now) return until;
  return now + ms;
}

export function keepCheckoutEligible(eligible, { holdActive, badgeOk } = {}) {
  if (eligible) return true;
  return Boolean(holdActive && badgeOk);
}

export function holdBlocksSymbolChange(checkoutHoldUntil, prevSymbol, nextSymbol, now = Date.now()) {
  if (!(Number(checkoutHoldUntil || 0) > now)) return false;
  if (!prevSymbol || !nextSymbol) return false;
  return symbolKey(prevSymbol) !== symbolKey(nextSymbol);
}

export function shouldPromoteClear(stored, challenger, { onTape, holdCleared, heldClear, checkoutHoldUntil, now } = {}) {
  if (!holdCleared || !stored || !challenger) return false;
  if (heldClearReady(heldClear || stored, { holdCleared, heldClear })) return false;
  const holdUntil = Number(checkoutHoldUntil || 0);
  if (holdUntil && (now || Date.now()) < holdUntil) return false;
  if (onTape) return false;
  return String(challenger.tokenAddress || '').toLowerCase() !== String(stored.tokenAddress || '').toLowerCase();
}

export function heldClearReady(held, limits = {}) {
  if (!held?.symbol) return false;
  if (held.eligible === false) return false;
  const at = Date.parse(held.at || held.timestamp || '');
  if (Number.isFinite(at) && (limits.now || Date.now()) - at >= REJECTION_TTL_MS) return false;
  if (isSoldWatch(held, limits.decisions, limits.now) || isSoldMarked(held, limits.soldUntil, limits.now)) return false;
  const badge = held.bytecode || held.bytecodeStatus || '';
  if (!/RPC OK/i.test(String(badge))) return false;
  if (!watchBytecodeSafe(badge)) return false;
  if (held.tokenAddress || held.pairAddress) {
    return isWatchEligible({
      symbol: held.symbol,
      tokenAddress: held.tokenAddress,
      pairAddress: held.pairAddress,
      source: held.source || 'launchpad',
      liquidityUsd: held.lp,
    }, limits);
  }
  return true;
}

export function shouldReplaceWatch(stored, challenger, limits = {}, now = Date.now()) {
  if (holdClearedWatch(stored, limits)) return false;
  if (!shouldKeepWatch(stored, limits, now)) return true;
  if (!challenger) return false;
  if (String(challenger.tokenAddress || '').toLowerCase() === String(stored.tokenAddress || '').toLowerCase()) return false;
  const storedSpike = Number(stored.volSpike || 0);
  const nextSpike = Number(challenger.volSpike || 0);
  if (/RPC deferred|RPC retry/i.test(String(stored.bytecodeStatus || ''))) return nextSpike > storedSpike;
  return storedSpike > 0 && nextSpike >= storedSpike * 2;
}

export function liveSkuCard(signal, { publicUrl } = {}) {
  if (!isLiveSetup(signal)) return null;
  const base = String(publicUrl || '').replace(/\/$/, '');
  const card = {
    symbol: signal.symbol,
    lp: signal.lp ?? null,
    bytecode: signal.bytecodeStatus || null,
    amount: '50000',
    sku: 'alpha',
    status: signal.status || 'ENTER',
  };
  if (base) card.pay = `${base}/api/x402/signal`;
  return card;
}

export function clearSetupIfClosed(signal, closed) {
  if (!isLiveSetup(signal) || !closed) return signal || null;
  const sameSymbol = symbolKey(signal.symbol) === symbolKey(closed.symbol);
  const sameToken = String(signal.tokenAddress || '').toLowerCase() === String(closed.tokenAddress || '').toLowerCase();
  if (sameSymbol || sameToken) return null;
  return signal;
}

export function collectBaseTokens(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const item of asList(list)) {
      const chain = String(item.chainId || item.chain || item.token?.chainId || '').toLowerCase();
      if (chain !== 'base') continue;
      const addr = String(item.tokenAddress || item.token?.address || item.address || '');
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
      const key = addr.toLowerCase();
      if (seen.has(key) || IGNORED_ADDRESSES.has(key)) continue;
      seen.add(key);
      out.push(addr);
    }
  }
  return out;
}

export function uniqueBestPairs(rawPairs) {
  const byToken = new Map();
  for (const pair of rawPairs || []) {
    if (String(pair.chainId || '').toLowerCase() !== 'base') continue;
    if (!String(pair.baseToken?.symbol || '').trim()) continue;
    const candidate = fromDexPair(pair);
    if (!candidate.symbol || !candidate.tokenAddress || isMajor(candidate)) continue;
    const key = candidate.tokenAddress.toLowerCase();
    const prev = byToken.get(key);
    if (!prev || candidate.liquidityUsd > prev.liquidityUsd) byToken.set(key, candidate);
  }
  const bySymbol = new Map();
  for (const candidate of byToken.values()) {
    const prev = bySymbol.get(candidate.symbol);
    if (!prev || candidate.liquidityUsd > prev.liquidityUsd) bySymbol.set(candidate.symbol, candidate);
  }
  return [...bySymbol.values()];
}

export function symbolKey(symbol) {
  const bare = String(symbol || '').replace(/^\$/, '').toUpperCase();
  return bare ? `sym:${bare}` : '';
}

export function shouldChainRejection(prior) {
  if (!prior) return true;
  return prior.logged === false;
}

export function pickRejectionPrior(tokenRow, tickerRow) {
  if (tickerRow?.logged) return tickerRow;
  return tokenRow || tickerRow || null;
}

export function chainedTickersFromChain(rows) {
  const set = new Set();
  const list = Array.isArray(rows) ? rows : [];
  let boot = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i]?.tag === 'BOOT') {
      boot = i;
      break;
    }
  }
  const start = boot < 0 ? 0 : boot + 1;
  for (let i = start; i < list.length; i += 1) {
    const tag = list[i]?.tag;
    if (tag !== 'FILTERED' && tag !== 'SKIP' && tag !== 'VOID') continue;
    const key = symbolKey(list[i].symbol);
    if (key) set.add(key);
  }
  return set;
}

export function decisionKey({ pairAddress, tokenAddress }) {
  const token = String(tokenAddress || '').toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(token)) return token;
  return String(pairAddress || '').toLowerCase();
}

export function normalizeSymbol(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  return cleaned ? `$${cleaned}` : '';
}

export function volumeSpike(m5, h1) {
  const five = Number(m5) || 0;
  const hour = Number(h1) || 0;
  const baseline = hour / 12;
  if (baseline > 0) return +((five / baseline).toFixed(2));
  return five > 0 ? 99 : 0;
}

export function buyFlow(buys, sells) {
  const b = Number(buys) || 0;
  const s = Number(sells) || 0;
  if (b + s <= 0) return 0;
  return Math.round((b / (b + s)) * 100);
}

export function fromDexPair(p) {
  const m5tx = p.txns?.m5;
  const h1tx = p.txns?.h1;
  const m5Buys = Number(m5tx?.buys) || 0;
  const m5Sells = Number(m5tx?.sells) || 0;
  const h1Buys = Number(h1tx?.buys) || 0;
  const h1Sells = Number(h1tx?.sells) || 0;
  const m5n = m5Buys + m5Sells;
  const useM5 = m5n >= 4;
  const trapFromHour = m5Sells < 3;
  return {
    pairAddress: p.pairAddress || '',
    tokenAddress: p.baseToken?.address || '',
    symbol: normalizeSymbol(p.baseToken?.symbol),
    priceUsd: Number(p.priceUsd) || 0,
    liquidityUsd: Number(p.liquidity?.usd) || 0,
    fdv: Number(p.fdv) || 0,
    volSpike: volumeSpike(p.volume?.m5, p.volume?.h1),
    buyFlowPct: useM5 ? buyFlow(m5Buys, m5Sells) : buyFlow(h1Buys, h1Sells),
    sells: trapFromHour ? h1Sells : m5Sells,
    m5Sells,
    m5Buys,
    trapBuyFlowPct: trapFromHour ? buyFlow(h1Buys, h1Sells) : buyFlow(m5Buys, m5Sells),
    pairAgeMin: pairAgeMinutes(p.pairCreatedAt),
  };
}

export function isHoneypotPrint(c) {
  const sells = Number(c.sells) || 0;
  if (sells < 3) return false;
  const flow = Number(c.trapBuyFlowPct ?? c.buyFlowPct) || 0;
  return flow > 95;
}

export function minLiquidity(c, config) {
  if (c?.source === 'launchpad') return Number(config.LAUNCHPAD_MIN_LIQUIDITY_USD) || 4000;
  return Number(config.MIN_LIQUIDITY_USD) || 15000;
}

export function slipCap(c, config) {
  if (c?.source === 'launchpad') return Number(config.LAUNCHPAD_SLIPPAGE_CAP_PCT) || 3.5;
  return Number(config.SLIPPAGE_CAP_PCT) || 2;
}

export function estimateSlip(liquidityUsd, floor = 12000) {
  return +((25000 / Math.max(Number(liquidityUsd) || 0, floor)) * 0.85).toFixed(2);
}

/** Minutes since the pair was created (DexScreener pairCreatedAt, ms). null if unknown. */
export function pairAgeMinutes(createdAtMs, now = Date.now()) {
  const at = Number(createdAtMs);
  if (!Number.isFinite(at) || at <= 0) return null;
  return Math.max(0, Math.round((now - at) / 60000));
}

/*
 * Rug/honeypot screens added after the 2026-11-07 paper losses ($1KTO10, $LAPTOP:
 * both -100% within 12 minutes of entry on "buys 92-100%" flow). One-sided buy
 * flow is a honeypot signature, not strength; sell-ability must be shown by real
 * sells; brand-new pairs are where liquidity pulls happen.
 */
export const RUG_DEFAULTS = { MAX_BUY_PRESSURE_PCT: 85, MIN_SELLS: 5, MIN_PAIR_AGE_MIN: 360 };

export function rugScreen(c, config = {}) {
  const maxFlow = Number(config.MAX_BUY_PRESSURE_PCT ?? RUG_DEFAULTS.MAX_BUY_PRESSURE_PCT);
  const minSells = Number(config.MIN_SELLS ?? RUG_DEFAULTS.MIN_SELLS);
  const minAge = Number(config.MIN_PAIR_AGE_MIN ?? RUG_DEFAULTS.MIN_PAIR_AGE_MIN);
  const flow = Number(c.buyFlowPct) || 0;
  const sells = Math.max(Number(c.sells) || 0, Number(c.m5Sells) || 0);
  if (flow >= maxFlow) {
    return { pass: false, tag: 'FILTERED', reason: `one-sided flow ${flow}% buys (honeypot risk)`, right: 'not traded' };
  }
  if (sells < minSells) {
    return { pass: false, tag: 'FILTERED', reason: `only ${sells} sells (sell-ability unproven)`, right: 'not traded' };
  }
  if (c.pairAgeMin != null && c.pairAgeMin < minAge) {
    return { pass: false, tag: 'FILTERED', reason: `pair ${c.pairAgeMin}m old < ${Math.round(minAge / 60)}h min`, right: 'not traded' };
  }
  return { pass: true };
}

export function cheapFilter(c, config) {
  const bare = c.symbol.replace(/^\$/, '');
  if (IGNORED_SYMBOLS.has(bare)) {
    return { pass: false, tag: 'SKIP', reason: `${bare} is quote or stable`, right: 'no order' };
  }
  if (!(c.priceUsd > 0)) {
    return { pass: false, tag: 'SKIP', reason: 'no live price', right: 'no order' };
  }
  const minLp = minLiquidity(c, config);
  if (!(c.liquidityUsd >= minLp)) {
    return { pass: false, tag: 'FILTERED', reason: `LP $${Math.round(c.liquidityUsd)} < $${Math.round(minLp / 1000)}k min`, right: 'not traded' };
  }
  if (c.source === 'launchpad' && (Number(c.m5Sells) || 0) < 1) {
    return { pass: false, tag: 'FILTERED', reason: 'launchpad 0 m5 sells', right: 'not traded' };
  }
  if (isHoneypotPrint(c)) {
    return { pass: false, tag: 'FILTERED', reason: 'honeypot sell-sim fail', right: 'not traded' };
  }
  if (c.buyFlowPct < 33) {
    return { pass: false, tag: 'FILTERED', reason: `dump flow (${100 - c.buyFlowPct}% sells)`, right: 'not traded' };
  }
  if (c.fdv > 0 && c.liquidityUsd > 0 && c.fdv / c.liquidityUsd > 38) {
    return { pass: false, tag: 'FILTERED', reason: `FDV/LP ratio ${Math.round(c.fdv / c.liquidityUsd)}x`, right: 'not traded' };
  }
  return rugScreen(c, config);
}

export function entryGate(c, slip, config) {
  if (c.volSpike < config.MIN_SPIKE) {
    return { pass: false, tag: 'SKIP', reason: `spike ${c.volSpike}x < ${config.MIN_SPIKE}x min`, right: 'no order' };
  }
  const cap = slipCap(c, config);
  if (slip > cap) {
    return { pass: false, tag: 'SKIP', reason: `slip ${slip}% > ${cap.toFixed(1)}% cap`, right: 'no order' };
  }
  if (c.buyFlowPct < config.MIN_BUY_PRESSURE_PCT) {
    return { pass: false, tag: 'SKIP', reason: `flow ${c.buyFlowPct}% < ${config.MIN_BUY_PRESSURE_PCT}% min`, right: 'no order' };
  }
  return { pass: true };
}
