import http from '../../src/runtime/http.mjs';
import { runtimeSourceDir } from '../../src/runtime/source-dir.mjs';
import fs from '../../src/runtime/fs.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendReceipt, readChain } from './ledger.mjs';
import { claimedUsdcTransfer, sanitizeLogText, sanitizeLogToken } from './refused-log.mjs';
import { readJsonWithFallback, writeFileAtomic } from './atomic-file.mjs';
import { PaidLedger, backupV1Book, paidLedgerPath } from './paid-ledger.mjs';
import { chainReadCache } from './chain-cache.mjs';
import { stepLedgerPaymentSummary, stepPaymentRows } from './read-path-steps.mjs';
import { runSettleLoop } from './settle-loop.mjs';
import { executeHybridDigitalTwinLookup, hybridDigitalTwinToolDefinition, SCAN_TYPES } from './mcp-hybrid-tool.mjs';
import { ERC1967_BEACON_SLOT, ERC1967_SLOT, judgeBytecode, nextImplementation } from './bytecode.mjs';
import { scaleForLiquidity, sizePosition } from './kelly.mjs';
import {
  assessUsdcPayment,
  decodePaymentHeader,
  encodePaymentRequired,
  extractPaymentTx,
  facilitatorBody,
  looksLikePaymentPayload,
  matchRequirements,
  quotedRefusalReason,
  resourceLiveQuote,
  paymentFingerprint,
  attachCatalogDeclaration,
  bazaarHostPolicy,
  parseExtensionResponses,
  passIsActive,
  grantPassRecord,
  consumePassAlpha,
  payerFromPayload,
  resourceKindFromUrl,
  paymentHealth,
  paymentRequiredDocument,
  attachAgentToolsVerify,
  agentToolsVerifyFromClaim,
  sarnaiDiscoveryBoardToken,
  paymentRequirements,
  passCheckoutCard,
  coinbaseChallengeDoc,
  coinbasePrimaryKind,
  passUnsold,
  shopPassActive,
  checkoutHoldOpen,
  liveForPass,
  shopPassLive,
  rpcCleared,
  alphaReadyCard,
  signalAlphaOpen,
  signalSetupOpen,
  signalChargesPass,
  coinbaseAction,
  canonicalPayUrl,
  coinbasePayResource,
  payerCover,
  assertCheckoutInvariants,
  paymentSuccessBody,
  payerCoverVisible,
  isTransientFacilitator,
  buyerSettleReason,
  nextFacilitatorUrl,
  advertisedFacilitator,
  facilitatorNeedsPayaiAuth,
  facilitatorNeedsCdpAuth,
  cdpAuthorizationHeader,
  cdpCredentials,
  nextAfterCdp,
  CDP_FACILITATOR_URL,
  checkoutPassOffer,
  liveTerminalHtml,
  legacyRoutesClosed,
  txSettlementSku,
  payaiAuthorizationHeader,
  publicRevenueSummary,
  publicOffer,
  offerHtmlPage,
  wantsOfferHtml,
  lowestOpenAmount,
  usdcPrice,
  omitPublicPayerFields,
  SIGNAL_SERVICE_NAME,
  TX_RE,
  stateLiveCard,
  checkoutOfferAlpha,
  agentLlmsTxt,
  agentOpenApi,
  operatingRecord,
  checkoutNextAction,
  publicOperatingRecord,
  redactPublicLog,
  attachCoinbaseMeta,
  withX402Pay,
  wellKnownCatalog,
  readSettleResult,
  SETTLEMENT_PENDING,
  recordRevenue,
  revenueFromReceipts,
  skuForAmount,
  skuUsdLabel,
  skuAtomic,
  DISCOVERY_AMOUNT,
  PASS_AMOUNT,
  PASS_TTL_MS,
  USDC_AMOUNT,
  x402AllTiers,
  x402Tiers,
  redactUpgradeForTier,
  redactAddresses,
  signalUrlQuote,
  rejectedTxInput,
  TX_FORMAT_REJECTED,
  txRejectedReason,
  ledgerPaymentSummary,
  scannerIsBooting,
  staleTapeBody,
  staleTapeHours,
  tapeFreshness,
  closeCatalogForStaleTape,
  closeOfferForStaleTape,
  staleTapeSummary, closeHealthForStaleTape,
  STALE_TAPE_RETRY_AFTER_SECONDS,
  staleTransferVerdict,
  SIGNAL_FLAT_QUOTE,
} from './x402.mjs';
import {
  PASS_ACCESS_INSTRUCTION,
  PASS_CHALLENGE_MAX_DEFAULT,
  PASS_CHALLENGE_MAX_PER_PAYER,
  PASS_CHALLENGE_PATH,
  PASS_CHALLENGE_TTL_MS,
  PASS_ISSUE_LIMIT_GLOBAL,
  PASS_ISSUE_LIMIT_PER_IP,
  PASS_ISSUE_LIMIT_PER_PAYER,
  PASS_PROOF_HEADER,
  PASS_RATE_WINDOW_MS,
  PASS_VERIFY_LIMIT_PER_IP,
  PASS_VERIFY_LIMIT_PER_PAYER,
  PassChallengeStore,
  allowedChallengeOrigins,
  challengeDocument,
  normalizeAddress,
  originAllowed,
  parsePassProofHeader,
  resolveChallengeResource,
  resourcesMatch,
  unsignedChallenge,
} from './pass-proof.mjs';
import {
  cheapFilter,
  collectBaseTokens,
  collectGeckoBaseTokens,
  collectGeckoAgedPools,
  mergeAgedFeed,
  AGED_POOL_PAGES,
  decisionKey,
  entryGate,
  estimateSlip,
  fromDexPair,
  clearSetupIfClosed,
  isLiveSetup,
  isMajor,
  signalForOpenTrade,
  mergeAddresses,
  normalizeLastRejection,
  pruneRejections,
  rememberRejection,
  rejectionPreview,
  seedRejectionsFromChain,
  chainedTickersFromChain,
  pickRejectionPrior,
  pickWatchRanked,
  pickStagedWatch,
  watchLpOutOfBand,
  isWatchEligible,
  passedTapeCards,
  tapeWithLiveWatch,
  watchUpgradeCard,
  passOfferCard,
  shouldKeepWatch,
  shouldReplaceWatch,
  holdClearedWatch,
  shouldPromoteClear,
  holdBlocksSymbolChange,
  CHECKOUT_HOLD_MS,
  SOLD_WATCH_TTL_MS,
  isSoldMarked,
  keepCheckoutEligible,
  heldClearReady,
  watchBytecodeSafe,
  watchInspectOk,
  paperLosersFromChain,
  liveSkuCard,
  tapeHeadCard,
  tapePreview,
  shouldChainRejection,
  symbolKey,
  uniqueBestPairs,
} from './scanner.mjs';
import { FAVICON_ICO, isTerminalPath, notFoundBody, robotsTxt, sitemapXml } from './site-routes.mjs';
import { exitSignal, firstMarkHolds, markToMarket, quoteVoidHours, settle } from './trade.mjs';
import { applyShortPathRedirect } from './signal-short-paths.mjs';
import { isAgentCardPath, signalAgentCard } from './signal-agent-card.mjs';
import { AGENT_HELLO_CORS_HEADERS, AGENT_HELLO_PATH, buildAgentHello } from './agent-hello.mjs';
import { handleA2aMessageSend, isA2aMessageSendPath } from './signal-a2a.mjs';
import { SIGNAL_MCP_SERVER_JSON, handleSignalMcp, isSignalMcpDocPath, isSignalMcpPath } from './signal-mcp.mjs';
import { TOKEN_VERDICT_PATH, TOKEN_VERDICT_SKU, handleTokenVerdict, withTokenVerdictCatalog, withTokenVerdictOpenApi } from './token-verdict.mjs';
import { publishedCdpRow, sanitizeCdpRow } from './listing-health.mjs';

const HERE = runtimeSourceDir(import.meta.url);
const TREASURY = '0xC0D26735fd9e868eacc60400ef3171Fa4161177f';
const BURN = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);

function resolveReceiver(raw) {
  const value = String(raw || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(value) || BURN.has(value.toLowerCase())) {
    return { address: TREASURY, substituted: true };
  }
  return { address: value, substituted: false };
}

const receiver = resolveReceiver(process.env.X402_RECEIVER);

const CONFIG = {
  PORT: Number(process.env.PORT || 3099),
  HOST: process.env.HOST || '127.0.0.1',
  BASE_RPC_URL: process.env.BASE_RPC_URL || 'https://mainnet.base.org',
  STARTING_EQUITY: Number(process.env.START_EQUITY || 133.7),
  MIN_KELLY_PCT: 0.01,
  // 5% cap per paper trade until the strategy shows a sustained positive record
  // (was 0.38: one rug cost 28% of the balance on 2026-11-07).
  MAX_KELLY_PCT: 0.05,
  MAX_BUY_PRESSURE_PCT: 85,
  MIN_SELLS: 5,
  MIN_PAIR_AGE_MIN: 360,
  DEFAULT_RISK_PCT: 0.28,
  SLIPPAGE_CAP_PCT: 2,
  TAKE_PROFIT_PCT: 18.5,
  STOP_LOSS_PCT: -6,
  MIN_LIQUIDITY_USD: 15000,
  LAUNCHPAD_MIN_LIQUIDITY_USD: 4000,
  WATCH_MAX_LP_USD: 50000,
  LAUNCHPAD_SLIPPAGE_CAP_PCT: 3.5,
  MIN_BUY_PRESSURE_PCT: 58,
  MIN_SPIKE: 1.5,
  POLL_INTERVAL_MS: 9000,
  LOG_FILE: process.env.LOG_FILE || path.resolve(process.cwd(), 'night.log'),
  CHAIN_FILE: process.env.CHAIN_FILE || path.resolve(process.cwd(), 'night-chain.jsonl'),
  BOOK_FILE: process.env.BOOK_FILE || path.resolve(process.cwd(), 'night-book.json'),
  LM_STUDIO_URL: process.env.LM_STUDIO_URL || 'http://127.0.0.1:1234/v1/chat/completions',
  X402_RECEIVER: receiver.address,
  X402_FACILITATOR_URL: (process.env.X402_FACILITATOR_URL || 'https://facilitator.payai.network').replace(/\/$/, ''),
  PUBLIC_BASE_URL: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  VERSION: '2.2.8-paper',
  // Stale-tape guard: hours since the newest signal before sales pause (0 = off).
  STALE_TAPE_HOURS: staleTapeHours(process.env),
  // Paper position with no usable quote for this many hours is voided so the
  // scanner can move on. Clamped to STALE_TAPE_HOURS/2 (0 = never void only
  // when the stale guard is also off). Paper only; no order exists to close.
  PAPER_QUOTE_STALE_HOURS: (() => {
    const n = Number(process.env.PAPER_QUOTE_STALE_HOURS ?? 24);
    return Number.isFinite(n) && n >= 0 ? n : 24;
  })(),
  // Quoted paper position still inside TP/SL after this many hours is closed
  // at the mark (time-stop), clamped to STALE_TAPE_HOURS/2. Without it a flat
  // position blocks new entries until the stale-tape guard pauses sales.
  PAPER_MAX_HOLD_HOURS: (() => {
    const n = Number(process.env.PAPER_MAX_HOLD_HOURS ?? 8);
    return Number.isFinite(n) && n >= 0 ? n : 8;
  })(),
  // One GeckoTerminal page per refresh for the 6-72 h Base pool feed.
  AGED_FEED_REFRESH_MS: 60_000,
};

const HTML = fs.readFileSync(path.join(HERE, 'terminal.html'), 'utf8');
const ALL_TIERS = x402AllTiers();

function voidsFromChain(rows) {
  return (rows || []).filter((row) => row?.tag === 'VOID' || (row?.tag === 'SKIP' && row?.meta?.void === true)).length;
}

function freshEquity() {
  return {
    startBalance: CONFIG.STARTING_EQUITY,
    currentBalance: CONFIG.STARTING_EQUITY,
    wins: 0,
    losses: 0,
    voids: 0,
    grossWinPct: 0,
    grossLossPct: 0,
    lastCloseDelta: 0,
  };
}

function loadBook() {
  if (!fs.existsSync(CONFIG.BOOK_FILE) && !fs.existsSync(`${CONFIG.BOOK_FILE}.tmp`)) {
    return {
      startedAt: Date.now(),
      paused: false,
      equity: freshEquity(),
      consecutiveLosses: 0,
      activeTrade: null,
      lastTradeCard: null,
      latestAlphaSignal: null,
      lastRejection: null,
      recentRejections: [],
      decisions: {},
      soldUntil: {},
      paidTxs: [],
      paidProofs: [],
      passes: {},
      lastClear: null,
      checkoutHoldUntil: 0,
      publicUrl: '',
    };
  }
  // Recover from the last flushed .tmp if the book is unreadable. If neither
  // parses, fail loudly: a silent fresh book would drop paid passes and txs.
  const { value: parsed, source } = readJsonWithFallback(CONFIG.BOOK_FILE);
  if (!parsed) throw new Error(`book unreadable: ${CONFIG.BOOK_FILE} and its .tmp are both invalid JSON`);
  if (source !== CONFIG.BOOK_FILE) console.error(`loadBook: ${CONFIG.BOOK_FILE} unreadable, recovered from ${source}`);
  return {
    startedAt: parsed.startedAt || Date.now(),
    paused: Boolean(parsed.paused),
    equity: { ...freshEquity(), ...(parsed.equity || {}) },
    consecutiveLosses: parsed.consecutiveLosses || 0,
    activeTrade: parsed.activeTrade || null,
    lastTradeCard: parsed.lastTradeCard || null,
    latestAlphaSignal: signalForOpenTrade(parsed.latestAlphaSignal, parsed.activeTrade),
    lastRejection: normalizeLastRejection(parsed.lastRejection),
    recentRejections: pruneRejections(parsed.recentRejections || []),
    decisions: parsed.decisions || {},
    soldUntil: parsed.soldUntil && typeof parsed.soldUntil === 'object' ? parsed.soldUntil : {},
    paidTxs: Array.isArray(parsed.paidTxs) ? parsed.paidTxs : [],
    paidProofs: Array.isArray(parsed.paidProofs) ? parsed.paidProofs : [],
    passes: parsed.passes && typeof parsed.passes === 'object' ? parsed.passes : {},
    lastClear: parsed.lastClear && parsed.lastClear.symbol ? parsed.lastClear : null,
    checkoutHoldUntil: Number(parsed.checkoutHoldUntil || 0),
    revenue: parsed.revenue && typeof parsed.revenue === 'object' ? parsed.revenue : null,
    publicUrl: String(parsed.publicUrl || '').replace(/\/$/, ''),
    version: Number(parsed.version || 1),
    paidLedger: parsed.paidLedger && typeof parsed.paidLedger === 'object' ? parsed.paidLedger : null,
  };
}

// Throughput fix #1: paidTxs/paidProofs live in the append-only paid ledger
// (src/paid-ledger.mjs), not in the rewritten book. Boot rebuilds both Sets
// from the ledger and migrates a version-1 book's arrays into it (fsynced)
// before the book is ever rewritten without them. A one-time copy of the
// version-1 book is kept as night-book.json.v1-pre-ledger.bak.
function openPaidLedger(bookData) {
  const ledger = new PaidLedger(paidLedgerPath(CONFIG.BOOK_FILE));
  const existed = fs.existsSync(ledger.file);
  ledger.load();
  const expected = bookData.paidLedger || {};
  const expTxs = Number(expected.txs || 0);
  const expProofs = Number(expected.proofs || 0);
  if (bookData.version >= 2 && !existed && (expTxs > 0 || expProofs > 0)) {
    // Same rule as an unreadable book: never start with replay protection silently gone.
    throw new Error(`paid ledger missing: ${ledger.file} (book expects ${expTxs} txs)`);
  }
  // Fail closed on a ledger that exists but lost entries: a 0-byte, NUL-filled
  // or truncated file, or unreadable lines in the middle. Booting on it would
  // let an already-booked tx or payment be booked again.
  if (ledger.stats.skipped > 0) {
    throw new Error(`paid ledger corrupt: ${ledger.file} has ${ledger.stats.skipped} unreadable line(s); refusing to start`);
  }
  if (bookData.version >= 2 && (ledger.paidTxs.size < expTxs || ledger.paidProofs.size < expProofs)) {
    throw new Error(`paid ledger short: ${ledger.file} holds ${ledger.paidTxs.size} txs / ${ledger.paidProofs.size} proofs, book expects ${expTxs} / ${expProofs}; refusing to start`);
  }
  if (bookData.paidTxs.length || bookData.paidProofs.length) {
    const added = ledger.absorbSnapshot({ paidTxs: bookData.paidTxs, paidProofs: bookData.paidProofs });
    if (!added.flushed) throw new Error(`paid ledger migration could not be written: ${ledger.file}`);
    if (bookData.version < 2) {
      try {
        const backup = backupV1Book(CONFIG.BOOK_FILE);
        if (backup) console.error(`paid-ledger: migrated ${added.txs} txs / ${added.proofs} proofs; v1 book kept at ${path.basename(backup)}`);
      } catch (error) {
        console.error(`paid-ledger: v1 backup failed (${oneLine(error.message).slice(0, 60)})`);
      }
    }
  }
  return ledger;
}

function saveBook() {
  paidLedger.flush();
  const payload = {
    version: 2,
    startedAt: state.startedAt,
    paused: state.paused,
    equity: state.equity,
    consecutiveLosses: state.consecutiveLosses,
    activeTrade: state.activeTrade,
    lastTradeCard: state.lastTradeCard,
    latestAlphaSignal: state.latestAlphaSignal,
    lastRejection: state.lastRejection,
    recentRejections: pruneRejections(state.recentRejections),
    decisions: state.decisions,
    soldUntil: state.soldUntil || {},
    // Fix #1: the replay sets are in the paid ledger; the book records where
    // and how many, so a missing ledger is caught at boot.
    paidLedger: { file: path.basename(paidLedger.file), ...paidLedger.durableCounts() },
    passes: state.passes,
    lastClear: state.lastClear || null,
    checkoutHoldUntil: state.checkoutHoldUntil || 0,
    revenue: state.revenue,
    publicUrl: state.publicUrl || '',
  };
  const body = JSON.stringify(payload, null, 2);
  try {
    writeFileAtomic(CONFIG.BOOK_FILE, body);
  } catch (error) {
    // Never fall back to writing the book in place: that is the write a
    // crash can leave zero-filled. The flushed .tmp stays for loadBook.
    console.error(`saveBook: ${oneLine(error.message).slice(0, 80)}`);
  }
}

const book = loadBook();
const paidLedger = openPaidLedger(book);
// Fix #2: read paths (/api/state, /api/x402/ops, /api/verify, DPP lookup) use
// this cache; logDecision extends it on every append (src/chain-cache.mjs).
const chainCache = chainReadCache(CONFIG.CHAIN_FILE);
const chainBootKey = chainCache.keyBeforeAppend();
const chain = readChain(CONFIG.CHAIN_FILE);
chainCache.seed({ ...chain, rows: [...(chain.rows || [])] }, chainBootKey);
const chainedSinceBoot = chainedTickersFromChain(chain.rows);

const state = {
  startedAt: book.startedAt,
  paused: book.paused || !chain.valid,
  lmStudioOnline: false,
  chainHeadHash: chain.head,
  chainCount: chain.count,
  chainVerified: chain.valid,
  consecutiveLosses: book.consecutiveLosses,
  equity: { ...book.equity, voids: Math.max(Number(book.equity.voids || 0), voidsFromChain(chain.rows)) },
  decisions: book.decisions,
  soldUntil: book.soldUntil || {},
  paidTxs: paidLedger.paidTxs,
  agents: {
    SCANNER: { status: 'SCAN', sub: 'Base boosts + launchpads', lastAction: 'booting DexScreener + Gecko tape' },
    RUGCHECK: { status: 'PASS', sub: 'opcode walk, RPC fail-closed', lastAction: 'awaiting candidate', filteredCount: 0, skippedCount: 0, rpcInspected: 0 },
    SIZER: { status: 'KELLY', sub: 'Half-Kelly, no-edge stop', lastAction: 'bootstrap 28%', pct: 28, usd: +(CONFIG.STARTING_EQUITY * 0.28).toFixed(2), formula: 'bootstrap 28%' },
    EXECUTOR: { status: book.activeTrade ? 'LONG' : 'FLAT', sub: 'paper mark, no broadcast', lastAction: book.activeTrade ? `open ${book.activeTrade.symbol}` : 'awaiting verified signal' },
    LOGGER: { status: chain.valid ? 'CHAIN' : 'BROKEN', sub: 'canonical SHA-256 receipts', lastAction: chain.valid ? `resumed #${chain.count}` : `broken at #${chain.brokenAt}`, linesWritten: chain.count },
    EQUITY: { status: 'UPDATE', sub: 'settles on a live quote', lastAction: `$${book.equity.currentBalance.toFixed(2)} · ${book.equity.wins + book.equity.losses} closes` },
    YOU: { status: chain.valid ? 'VERIFY' : 'TAMPER', sub: 're-hash from disk', lastAction: chain.valid ? `${chain.count} receipts verified` : `broken at #${chain.brokenAt}` },
  },
  liveFlow: [],
  passedTape: [],
  lastPassedSymbol: '$WAIT',
  lastBytecodeBadge: 'RPC READY',
  lastRejection: normalizeLastRejection(book.lastRejection),
  recentRejections: pruneRejections(book.recentRejections),
  activeTrade: book.activeTrade,
  lastTradeCard: book.lastTradeCard,
  latestAlphaSignal: book.latestAlphaSignal,
  paidProofs: paidLedger.paidProofs,
  passes: book.passes || {},
  lastClear: book.lastClear || null,
  checkoutHoldUntil: book.checkoutHoldUntil || 0,
  revenue: revenueFromReceipts(chain.rows),
  paperLosers: paperLosersFromChain(chain.rows),
  publicUrl: process.env.PUBLIC_BASE_URL?.replace(/\/$/, '') || book.publicUrl || '',
  bazaarCatalog: null,
  bazaarDiscoveryCatalog: null,
  bazaarPassCatalog: null,
  bazaarCdp: null,
  logs: [],
  scannerPolledAt: null,
  agedFeed: [],
  agedFeedPage: 0,
  agedFeedAt: 0,
};

if (!state.lastClear && rpcCleared(state.latestAlphaSignal?.bytecodeStatus)) {
  state.lastClear = {
    symbol: state.latestAlphaSignal.symbol,
    lp: state.latestAlphaSignal.lp ?? null,
    bytecode: state.latestAlphaSignal.bytecodeStatus,
    tokenAddress: state.latestAlphaSignal.tokenAddress || null,
    pairAddress: state.latestAlphaSignal.pairAddress || null,
    source: state.latestAlphaSignal.source || null,
    at: state.latestAlphaSignal.timestamp || new Date().toISOString(),
    eligible: true,
  };
}

if (Number(state.checkoutHoldUntil || 0) > Date.now() && state.lastClear?.symbol && state.lastClear.tokenAddress && state.lastClear.pairAddress && !isLiveSetup(state.latestAlphaSignal) && state.lastClear.eligible !== false) {
  state.latestAlphaSignal = {
    timestamp: state.lastClear.at || new Date().toISOString(),
    chain: 'base',
    mode: 'paper',
    status: 'WATCH',
    symbol: state.lastClear.symbol,
    tokenAddress: state.lastClear.tokenAddress,
    pairAddress: state.lastClear.pairAddress,
    lp: state.lastClear.lp,
    bytecodeStatus: state.lastClear.bytecode,
    source: state.lastClear.source || 'held-clear',
  };
}

{
  const seeded = seedRejectionsFromChain(chain.rows);
  if (seeded.length) {
    state.recentRejections = pruneRejections([...seeded, ...state.recentRejections]);
    const top = state.recentRejections[0];
    const current = normalizeLastRejection(state.lastRejection);
    if (top && (!current || top.at >= (Number(current.at) || 0))) {
      state.lastRejection = { line: `${top.symbol} · ${top.reason}`, at: top.at, symbol: top.symbol };
    }
  }
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function clock(iso) {
  return new Date(iso).toTimeString().slice(0, 5);
}

function displayFromRow(row) {
  // bookPayment and the transfer-refusal logs write "facilitator|transfer " +
  // tx.slice(0, 10). Replace that prefix (and any already-expanded full hash)
  // with a hex-free [tx] label so /api/state never publishes a settlement
  // hash a lookup could turn into a payer address (F987-1). bookPayment is
  // not edited.
  let reason = row.reason;
  const tx = row.meta?.tx || row.meta?.txHash;
  if (typeof reason === 'string' && tx && TX_RE.test(String(tx))) {
    const full = String(tx);
    const prefix = full.slice(0, 10);
    if (reason.includes(full)) reason = reason.split(full).join('[tx]');
    if (prefix && reason.includes(prefix)) reason = reason.split(prefix).join('[tx]');
  }
  return {
    id: row.seq,
    time: clock(row.iso),
    tag: row.tag,
    symbol: row.symbol,
    reason,
    rightNote: row.rightNote,
    hash: String(row.receiptHash || '').slice(0, 8),
  };
}

function hydrateLogs() {
  state.logs = chain.rows.slice(-80).reverse().map(displayFromRow);
}

hydrateLogs();
refreshSizer();

function logDecision(tag, symbol, reason, rightNote, meta = {}) {
  if (!state.chainVerified) return null;
  const body = {
    seq: state.chainCount + 1,
    iso: new Date().toISOString(),
    tag,
    symbol,
    reason: oneLine(reason),
    rightNote: oneLine(rightNote),
    balance: state.equity.currentBalance,
    meta,
    prevHash: state.chainHeadHash,
  };
  const beforeAppend = chainCache.keyBeforeAppend();
  const receiptHash = appendReceipt(CONFIG.CHAIN_FILE, body);
  chainCache.noteAppend(body, receiptHash, beforeAppend);
  state.chainHeadHash = receiptHash;
  state.chainCount += 1;
  state.agents.LOGGER.linesWritten = state.chainCount;
  state.agents.LOGGER.lastAction = `#${state.chainCount} · sha256:${receiptHash.slice(0, 8)}`;
  state.agents.YOU.lastAction = `${state.chainCount} receipts · verified`;
  const entry = displayFromRow({ ...body, receiptHash });
  state.logs.unshift(entry);
  if (state.logs.length > 80) state.logs.pop();
  const human = `${entry.time} [#${String(body.seq).padStart(3, '0')} ${entry.hash}] [${tag.padEnd(8)}] ${symbol.padEnd(9)} | ${body.rightNote.padEnd(13)} | ${body.reason}\n`;
  fs.appendFileSync(CONFIG.LOG_FILE, human, 'utf8');
  return receiptHash;
}

function refreshSizer() {
  const sized = sizePosition({
    wins: state.equity.wins,
    losses: state.equity.losses,
    voids: state.equity.voids || 0,
    grossWinPct: state.equity.grossWinPct,
    grossLossPct: state.equity.grossLossPct,
    consecutiveLosses: state.consecutiveLosses,
    equity: state.equity.currentBalance,
    minPct: CONFIG.MIN_KELLY_PCT,
    maxPct: CONFIG.MAX_KELLY_PCT,
    defaultPct: CONFIG.DEFAULT_RISK_PCT,
  });
  state.agents.SIZER.pct = sized.pct;
  state.agents.SIZER.usd = sized.usd;
  state.agents.SIZER.formula = sized.formula;
  state.agents.SIZER.status = sized.tradable ? 'KELLY' : 'FLAT';
  state.agents.SIZER.lastAction = sized.tradable
    ? `${sized.pct}% ($${sized.usd}) · ${sized.formula}`
    : sized.formula;
  return sized;
}

function remember(key, result, logged) {
  if (!key) return;
  const prior = state.decisions[key] || {};
  state.decisions[key] = {
    at: Date.now(),
    result,
    logged: Boolean(prior.logged || logged),
  };
  const keys = Object.keys(state.decisions);
  if (keys.length > 400) {
    const evictable = keys.filter((k) => !String(k).startsWith('sym:')).sort((a, b) => state.decisions[a].at - state.decisions[b].at);
    for (const old of evictable.slice(0, keys.length - 400)) delete state.decisions[old];
  }
}

function noteRejection({ tag, symbol, reason, right, pair, token, result, lp }) {
  const line = `${symbol} · ${reason}`;
  state.lastRejection = { line, at: Date.now(), symbol };
  state.recentRejections = rememberRejection(state.recentRejections, { symbol, reason, lp });
  state.agents.RUGCHECK.lastAction = line;
  if (tag === 'FILTERED') state.agents.RUGCHECK.filteredCount += 1;
  else state.agents.RUGCHECK.skippedCount += 1;
  const key = decisionKey({ pairAddress: pair, tokenAddress: token });
  const ticker = symbolKey(symbol);
  const priorToken = key ? state.decisions[key] : null;
  const priorTicker = ticker ? state.decisions[ticker] : null;
  const prior = pickRejectionPrior(priorToken, priorTicker);
  const already = Boolean(ticker && chainedSinceBoot.has(ticker));
  if (!already && shouldChainRejection(prior)) {
    logDecision(tag, symbol, reason, right, { pair, token, lp: lp ?? null });
    if (ticker) chainedSinceBoot.add(ticker);
    remember(key, result, true);
    if (ticker) remember(ticker, result, true);
  } else {
    remember(key, result, true);
    if (ticker) remember(ticker, result, true);
  }
}

function onCooldown(candidate) {
  if (isSoldMarked(candidate, state.soldUntil)) return true;
  const row = state.decisions[decisionKey(candidate)] || state.decisions[symbolKey(candidate.symbol)];
  if (!row) return false;
  const ttl = row.result === 'entered' ? 6 * 60 * 60 * 1000 : row.result === 'sold' ? SOLD_WATCH_TTL_MS : row.result === 'filtered' ? 15 * 60 * 1000 : 5 * 60 * 1000;
  return Date.now() - row.at < ttl;
}

function markSold(signal) {
  if (!signal) return;
  const until = Date.now() + SOLD_WATCH_TTL_MS;
  state.soldUntil = state.soldUntil || {};
  const keys = [symbolKey(signal.symbol), decisionKey(signal)].filter(Boolean);
  for (const key of keys) state.soldUntil[key] = until;
  const now = Date.now();
  for (const key of Object.keys(state.soldUntil)) {
    if (Number(state.soldUntil[key]) <= now) delete state.soldUntil[key];
  }
}

let lastPayerCover = null;

async function refreshLastPayerCover() {
  const payer = String(state.revenue?.lastPayer || '');
  // Flat $0.01 quote: /signal charges 10000 in every setup state once the pass sold.
  const amount = alphaShopReady() && !SIGNAL_FLAT_QUOTE ? '50000' : '10000';
  if (!/^0x[0-9a-fA-F]{40}$/.test(payer)) {
    lastPayerCover = null;
    return;
  }
  const data = `0x70a08231${payer.slice(2).toLowerCase().padStart(64, '0')}`;
  try {
    const raw = await rpcCall('eth_call', [{ to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', data }, 'latest'], 4000);
    const balance = BigInt(raw || 0);
    lastPayerCover = {
      payer,
      ...payerCover(balance, amount),
      discovery: payerCover(balance, '10000'),
    };
  } catch {
    /* keep the previous cover if the RPC misses */
  }
}

async function rpcCall(method, params, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(CONFIG.BASE_RPC_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || 'rpc error');
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

async function inspectBaseContractBytecode(tokenAddress, depth = 0) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(tokenAddress || '')) {
    return { safe: false, action: 'skip', badge: 'NO_ADDR', detail: 'missing token address' };
  }
  try {
    const code = await rpcCall('eth_getCode', [tokenAddress, 'latest'], 6000);
    state.agents.RUGCHECK.rpcInspected += 1;
    let storage1967 = '0x';
    let storageBeacon = '0x';
    if (depth < 2) {
      try {
        storage1967 = await rpcCall('eth_getStorageAt', [tokenAddress, ERC1967_SLOT, 'latest'], 4000);
      } catch { storage1967 = '0x'; }
      try {
        storageBeacon = await rpcCall('eth_getStorageAt', [tokenAddress, ERC1967_BEACON_SLOT, 'latest'], 4000);
      } catch { storageBeacon = '0x'; }
    }
    const impl = nextImplementation({ code, storage1967, storageBeacon });
    if (impl && impl.toLowerCase() !== tokenAddress.toLowerCase() && depth < 2) {
      const inner = await inspectBaseContractBytecode(impl, depth + 1);
      return {
        ...inner,
        badge: inner.safe ? `IMPL ${inner.badge}` : inner.badge,
        detail: `${inner.detail} via ${impl.slice(0, 10)}`,
      };
    }
    return judgeBytecode(code || '0x');
  } catch (error) {
    const why = oneLine(error.message || error.name || 'rpc failed').slice(0, 48);
    return { safe: false, action: 'retry', badge: 'RPC_RETRY', detail: `bytecode unread (${why})` };
  }
}

async function checkLocalLMStudio(candidate) {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch(CONFIG.LM_STUDIO_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        messages: [
          { role: 'system', content: 'Reply ONLY with PASS or FAIL followed by a 3-word reason.' },
          { role: 'user', content: `Token ${candidate.symbol}: LP $${Math.round(candidate.liquidityUsd)}, Spike ${candidate.volSpike}x, Buys ${candidate.buyFlowPct}%` },
        ],
        temperature: 0.1,
        max_tokens: 12,
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: true };
    const data = await res.json();
    state.lmStudioOnline = true;
    const msg = (data.choices?.[0]?.message?.content || 'PASS').trim();
    return { ok: !msg.toUpperCase().startsWith('FAIL'), reason: oneLine(msg) };
  } catch {
    state.lmStudioOnline = false;
    return { ok: true };
  }
}

async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'AgentZ-Sovereign/2.1' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function settledJson(url) {
  try {
    return await fetchJson(url, 5000);
  } catch {
    return [];
  }
}

async function runScanner() {
  const boosts = await settledJson('https://api.dexscreener.com/token-boosts/latest/v1');
  const profiles = await settledJson('https://api.dexscreener.com/token-profiles/latest/v1');
  const geckoNew = await settledJson('https://api.geckoterminal.com/api/v2/networks/base/new_pools');
  const geckoTrend = await settledJson('https://api.geckoterminal.com/api/v2/networks/base/trending_pools');
  await refreshAgedFeed();
  let tokens = mergeAddresses(
    collectBaseTokens([boosts, profiles]),
    collectGeckoBaseTokens(geckoNew),
    collectGeckoBaseTokens(geckoTrend),
    state.agedFeed.map((row) => row.tokenAddress),
  );
  let raw = [];
  for (let i = 0; i < tokens.length; i += 30) {
    const chunk = tokens.slice(i, i + 30);
    const page = await settledJson(`https://api.dexscreener.com/tokens/v1/base/${chunk.join(',')}`);
    raw = raw.concat(Array.isArray(page) ? page : page.pairs || []);
  }
  const boosted = new Set(collectBaseTokens([boosts, profiles]).map((addr) => addr.toLowerCase()));
  let pairs = uniqueBestPairs(raw)
    .map((c) => ({ ...c, source: boosted.has(c.tokenAddress.toLowerCase()) ? 'boost' : 'launchpad' }))
    .filter((c) => c.liquidityUsd > 2500);
  if (pairs.length < 6) {
    const clanker = await settledJson('https://api.dexscreener.com/latest/dex/search?q=clanker');
    const extra = uniqueBestPairs(clanker.pairs || clanker).filter((c) => c.liquidityUsd > 2500);
    const seen = new Set(pairs.map((c) => c.tokenAddress.toLowerCase()));
    for (const candidate of extra) {
      const key = candidate.tokenAddress.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ ...candidate, source: boosted.has(key) ? 'boost' : 'launchpad' });
    }
  }
  if (pairs.length < 6) {
    const virtuals = await settledJson('https://api.dexscreener.com/latest/dex/search?q=virtuals');
    const extra = uniqueBestPairs(virtuals.pairs || virtuals).filter((c) => c.liquidityUsd > 2500);
    const seen = new Set(pairs.map((c) => c.tokenAddress.toLowerCase()));
    for (const candidate of extra) {
      const key = candidate.tokenAddress.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ ...candidate, source: boosted.has(key) ? 'boost' : 'launchpad' });
    }
  }
  pairs = pairs.sort((a, b) => b.volSpike - a.volSpike || b.liquidityUsd - a.liquidityUsd).slice(0, 18);
  state.liveFlow = pairs.slice(0, 8).map((c) => ({
    symbol: c.symbol,
    detail: c.volSpike >= CONFIG.MIN_SPIKE ? `spike ${c.volSpike}x` : `LP $${Math.round(c.liquidityUsd / 1000)}k`,
    lp: Math.round(c.liquidityUsd),
    spike: c.volSpike,
    m5Sells: c.m5Sells,
    source: c.source,
  }));
  if (pairs[0]) state.agents.SCANNER.lastAction = `next ${pairs[0].symbol} · spike ${pairs[0].volSpike}x · ${tokens.length} Base tape`;
  else state.agents.SCANNER.lastAction = 'no Base boosts or launchpad pools this poll';
  state.scannerPolledAt = new Date().toISOString();
  return pairs;
}

// 6-72 h Base pools from GeckoTerminal, one page per AGED_FEED_REFRESH_MS,
// cycling pages 1..AGED_POOL_PAGES. Candidates still go through every screen.
async function refreshAgedFeed() {
  const now = Date.now();
  if (now - Number(state.agedFeedAt || 0) < CONFIG.AGED_FEED_REFRESH_MS) {
    state.agedFeed = mergeAgedFeed(state.agedFeed, [], { now });
    return;
  }
  state.agedFeedAt = now;
  const page = (Number(state.agedFeedPage || 0) % AGED_POOL_PAGES) + 1;
  state.agedFeedPage = page;
  const payload = await settledJson(`https://api.geckoterminal.com/api/v2/networks/base/pools?sort=h24_volume_usd_desc&page=${page}`);
  state.agedFeed = mergeAgedFeed(state.agedFeed, collectGeckoAgedPools(payload, { now }), { now });
}

async function quoteOpenTrade() {
  const trade = state.activeTrade;
  if (!trade) return;
  let quoted = null;
  try {
    const data = await fetchJson(`https://api.dexscreener.com/latest/dex/pairs/base/${trade.pairAddress}`, 5000);
    const pair = (data.pairs || [])[0] || data.pair;
    if (pair) quoted = fromDexPair(pair);
  } catch (error) {
    state.agents.EXECUTOR.lastAction = `quote stale: ${oneLine(error.message).slice(0, 28)}`;
  }
  if (!quoted || !(quoted.priceUsd > 0)) {
    if (voidUnquotedPaperTrade(trade)) return;
    state.lastTradeCard = { ...trade, status: 'OPEN' };
    return;
  }
  trade.lastQuoteAt = new Date().toISOString();
  if (trade.source === 'launchpad' && !trade.firstMarkChecked) {
    trade.firstMarkChecked = true;
    if (!firstMarkHolds(quoted.liquidityUsd, CONFIG.LAUNCHPAD_MIN_LIQUIDITY_USD)) {
      const reason = `first mark LP $${Math.round(quoted.liquidityUsd)} < $4k`;
      logDecision('VOID', trade.symbol, reason, 'entry void', { pair: trade.pairAddress, token: trade.tokenAddress, void: true });
      state.equity.voids = Number(state.equity.voids || 0) + 1;
      refreshSizer();
      state.agents.EXECUTOR.status = 'FLAT';
      state.agents.EXECUTOR.lastAction = `void ${trade.symbol}`;
      state.lastTradeCard = { ...trade, status: 'VOID', exitReason: reason };
      state.activeTrade = null;
      state.latestAlphaSignal = clearSetupIfClosed(state.latestAlphaSignal, trade);
      saveBook();
      return;
    }
  }
  const mark = markToMarket(trade, quoted.priceUsd);
  if (!mark) return;
  trade.exitPrice = mark.exitPrice;
  trade.pnlPct = mark.pnlPct;
  trade.pnlUsd = mark.pnlUsd;
  const openedMs = Date.parse(trade.openedAt || state.latestAlphaSignal?.timestamp || '');
  const heldHours = Number.isFinite(openedMs) ? (Date.now() - openedMs) / 3_600_000 : 0;
  const signal = exitSignal(mark.pnlPct, CONFIG, heldHours);
  if (!signal.close) {
    trade.exitReason = `mark ${mark.pnlPct}%`;
    state.lastTradeCard = { ...trade, status: 'OPEN' };
    state.agents.EXECUTOR.lastAction = `${trade.symbol} ${mark.pnlPct}% · paper`;
    return;
  }
  const settled = settle(state.equity, state.consecutiveLosses, mark.pnlPct, mark.pnlUsd);
  state.equity = settled.equity;
  state.consecutiveLosses = settled.consecutiveLosses;
  const closes = state.equity.wins + state.equity.losses;
  state.agents.EQUITY.lastAction = `$${state.equity.currentBalance.toFixed(2)} · ${closes} closes`;
  const deltaStr = `${mark.pnlUsd >= 0 ? '+' : '-'}$${Math.abs(mark.pnlUsd).toFixed(2)}`;
  state.agents.EXECUTOR.status = 'FLAT';
  state.agents.EXECUTOR.lastAction = `closed ${trade.symbol} ${deltaStr}`;
  trade.exitReason = signal.reason;
  state.lastTradeCard = { ...trade, status: 'CLOSED' };
  logDecision('EXIT', trade.symbol, signal.reason, deltaStr, { pnlPct: mark.pnlPct, pair: trade.pairAddress, token: trade.tokenAddress });
  if (mark.pnlPct < 0) {
    state.paperLosers = paperLosersFromChain(readChain(CONFIG.CHAIN_FILE).rows);
  }
  state.activeTrade = null;
  state.latestAlphaSignal = clearSetupIfClosed(state.latestAlphaSignal, trade);
  refreshSizer();
  saveBook();
}

// A paper position whose pair has returned no usable quote for
// PAPER_QUOTE_STALE_HOURS blocks the scanner forever (runPipeline only quotes
// while a trade is open). Void it, unmarked: equity is not changed because no
// price exists to mark it at. Paper only; no order was ever placed.
function voidUnquotedPaperTrade(trade, now = Date.now()) {
  const limitH = quoteVoidHours(CONFIG.PAPER_QUOTE_STALE_HOURS, CONFIG.STALE_TAPE_HOURS);
  if (!(limitH > 0)) return false;
  const since = Date.parse(trade.lastQuoteAt || trade.openedAt || state.latestAlphaSignal?.timestamp || '');
  if (!Number.isFinite(since)) return false;
  const hours = (now - since) / 3_600_000;
  if (hours < limitH) return false;
  const reason = `no usable quote for ${Math.floor(hours)}h; paper position voided unmarked, no order placed`;
  // F4: a distinct VOID receipt and an equity.voids counter, so the public
  // W/L record (terminal, /api/state, daily briefing) shows it.
  logDecision('VOID', trade.symbol, reason, 'paper void', { pair: trade.pairAddress, token: trade.tokenAddress, void: true, unmarked: true });
  state.equity.voids = Number(state.equity.voids || 0) + 1;
  state.agents.EQUITY.lastAction = `$${state.equity.currentBalance.toFixed(2)} · ${state.equity.wins + state.equity.losses} closes · ${state.equity.voids} void`;
  refreshSizer();
  state.agents.EXECUTOR.status = 'FLAT';
  state.agents.EXECUTOR.lastAction = `void ${trade.symbol} · no quote ${Math.floor(hours)}h`;
  state.lastTradeCard = { ...trade, status: 'VOID', exitReason: reason };
  state.activeTrade = null;
  state.latestAlphaSignal = clearSetupIfClosed(state.latestAlphaSignal, trade);
  saveBook();
  return true;
}

function coinbaseChallengePath() {
  return process.env.AGENTZ_COINBASE_CHALLENGE_PATH || 'C:\\Users\\rac\\.grok\\long-running-background-tasks\\agentz-coinbase-challenge.json';
}

function coinbaseResourceUrl() {
  const pub = publicBaseUrl();
  return pub ? `${pub}/api/x402/coinbase.json` : `http://${CONFIG.HOST}:${CONFIG.PORT}/api/x402/coinbase.json`;
}

function buildCoinbaseChallenge() {
  const live = liveCard();
  const payTo = CONFIG.X402_RECEIVER;
  const base = publicBaseUrl();
  const kind = coinbasePrimaryKind(state.revenue, Boolean(live));
  // Flat $0.01 quote: the Coinbase challenge for /signal follows signalUrlQuote.
  const signalQ = signalUrlQuote({ hasSetup: kind === 'signal', revenue: state.revenue });
  const flatSignal = SIGNAL_FLAT_QUOTE && kind === 'signal';
  const sku = kind === 'pass' ? 'pass' : kind === 'signal' ? (flatSignal ? signalQ.sku : 'alpha') : 'discovery';
  const amount = kind === 'pass' ? PASS_AMOUNT : kind === 'signal' ? (flatSignal ? signalQ.amount : USDC_AMOUNT) : DISCOVERY_AMOUNT;
  const payTarget = coinbasePayResource(base || `http://${CONFIG.HOST}:${CONFIG.PORT}`, state.revenue, { passActive: shopPassActive(state.passes), hasSetup: isLiveSetup(state.latestAlphaSignal), allTiers: ALL_TIERS }) || passResourceUrl();
  const fetched = payTarget;
  const accept = paymentRequirements({ payTo, amount });
  const next = kind === 'pass'
    ? null
    : withX402Pay(passCheckoutCard({ publicUrl: base }), {
      payTo,
      resource: base ? `${base}/api/x402/pass` : passResourceUrl(),
      sku: 'pass',
    });
  return coinbaseChallengeDoc({
    status: 402,
    sku,
    accept,
    live: live ? (kind === 'pass' ? live : withX402Pay(flatSignal ? { ...live, sku, amount } : live, { payTo, resource: live.pay || fetched, sku: flatSignal ? sku : 'alpha' })) : tapeHeadCard(state.passedTape),
    next,
    resource: fetched,
    payResource: payTarget,
    tape: state.passedTape,
    lastClear: state.lastClear,
    limits: { decisions: state.decisions, soldUntil: state.soldUntil },
  });
}

function writeCoinbaseChallenge() {
  try {
    fs.writeFileSync(coinbaseChallengePath(), JSON.stringify(buildCoinbaseChallenge(), null, 2));
  } catch {
    /* optional */
  }
}

function restockWatch() {
  const signal = state.latestAlphaSignal;
  if (isLiveSetup(signal)) {
    remember(decisionKey({ pairAddress: signal.pairAddress, tokenAddress: signal.tokenAddress }), 'sold', true);
    if (signal.symbol) remember(symbolKey(signal.symbol), 'sold', true);
  }
  markSold(signal);
  state.checkoutHoldUntil = 0;
  state.latestAlphaSignal = null;
  state.agents.EXECUTOR.lastAction = 'restock · alpha sold';
  saveBook();
  writeCoinbaseChallenge();
}

function liveCard() {
  return isLiveSetup(state.latestAlphaSignal) ? liveSkuCard(state.latestAlphaSignal, { publicUrl: publicBaseUrl() }) : null;
}

function listedAlphaCard() {
  return shopPassLive(liveCard(), state.passedTape, state.lastClear, {
    decisions: state.decisions,
    soldUntil: state.soldUntil,
  });
}

function pricedLiveCard() {
  const latest = liveCard();
  if (latest && alphaReadyCard({ ...latest, bytecode: latest.bytecode || latest.bytecodeStatus })) return latest;
  return listedAlphaCard();
}

function alphaShopReady() {
  const latest = state.latestAlphaSignal;
  const latestReady = Boolean(latest && isLiveSetup(latest) && alphaReadyCard({
    symbol: latest.symbol,
    status: latest.status,
    lp: latest.lp,
    bytecode: latest.bytecodeStatus || latest.bytecode,
  }));
  return signalSetupOpen(latestReady, listedAlphaCard());
}

function writeLastClear(stored, eligible, { bandExit = false } = {}) {
  if (!stored?.symbol) return;
  const prev = state.lastClear?.symbol;
  if (!bandExit && holdBlocksSymbolChange(state.checkoutHoldUntil, prev, stored.symbol)) return;
  const prevHold = state.checkoutHoldUntil;
  const prevClear = JSON.stringify(state.lastClear);
  state.lastClear = {
    symbol: stored.symbol,
    lp: stored.lp ?? null,
    bytecode: stored.bytecodeStatus || stored.bytecode || null,
    tokenAddress: stored.tokenAddress || null,
    pairAddress: stored.pairAddress || null,
    source: stored.source || null,
    at: state.lastClear?.symbol === stored.symbol && state.lastClear?.at ? state.lastClear.at : new Date().toISOString(),
    eligible: Boolean(eligible),
  };
  if (eligible && stored.symbol && stored.symbol !== prev) {
    state.checkoutHoldUntil = Date.now() + CHECKOUT_HOLD_MS;
  }
  if (prevHold !== state.checkoutHoldUntil || prevClear !== JSON.stringify(state.lastClear)) saveBook();
  writeCoinbaseChallenge();
}

function setWatchSignal(candidate, rpc, { bandExit = false } = {}) {
  const prev = String(state.latestAlphaSignal?.tokenAddress || '').toLowerCase();
  const next = String(candidate.tokenAddress || '').toLowerCase();
  state.latestAlphaSignal = {
    timestamp: new Date().toISOString(),
    chain: 'base',
    mode: 'paper',
    status: 'WATCH',
    symbol: candidate.symbol,
    tokenAddress: candidate.tokenAddress,
    pairAddress: candidate.pairAddress,
    entryPriceUsd: candidate.priceUsd,
    kellyAllocationPct: 0,
    volSpike: candidate.volSpike,
    lp: Math.round(candidate.liquidityUsd || 0),
    m5Sells: candidate.m5Sells ?? 0,
    bytecodeStatus: rpc?.badge || 'RPC deferred (sizer flat)',
    source: candidate.source || 'boost',
    note: 'Watch only. Sizer has no edge. This terminal does not broadcast transactions.',
  };
  state.lastPassedSymbol = candidate.symbol;
  if (rpc?.badge) state.lastBytecodeBadge = rpc.badge;
  if (rpcCleared(rpc?.badge)) {
    writeLastClear({
      symbol: candidate.symbol,
      lp: Math.round(Number(candidate.liquidityUsd || candidate.lp) || 0),
      bytecodeStatus: rpc.badge,
      tokenAddress: candidate.tokenAddress,
      pairAddress: candidate.pairAddress,
      source: candidate.source || 'launchpad',
    }, true, { bandExit });
  }
  state.agents.EXECUTOR.lastAction = `watch ${candidate.symbol} · sizer flat`;
  if (next && next !== prev) writeCoinbaseChallenge();
}

async function considerEntries(candidates) {
  const sized = refreshSizer();
  if (!sized.tradable) {
    state.agents.EXECUTOR.lastAction = 'flat · sizer has no edge';
  }
  const passed = [];
  let rpcBudget = sized.tradable ? 4 : 1;
  const limits = { ...CONFIG, paperLosers: state.paperLosers, decisions: state.decisions, soldUntil: state.soldUntil, holdCleared: checkoutHoldOpen(state.revenue, isLiveSetup(state.latestAlphaSignal)), heldSymbol: state.lastClear?.symbol, heldClear: state.lastClear, checkoutHoldUntil: state.checkoutHoldUntil };
  for (const candidate of candidates) {
    if (!candidate.pairAddress || !/^0x[0-9a-fA-F]{40}$/.test(candidate.tokenAddress || '')) continue;
    if (isMajor(candidate)) continue;
    const cheap = cheapFilter(candidate, CONFIG);
    if (!cheap.pass) {
      if (!isWatchEligible(candidate, limits)) {
        noteRejection({
          tag: cheap.tag,
          symbol: candidate.symbol,
          reason: cheap.reason,
          right: cheap.right,
          pair: candidate.pairAddress,
          token: candidate.tokenAddress,
          result: cheap.tag === 'FILTERED' ? 'filtered' : 'skip',
          lp: Math.round(candidate.liquidityUsd),
        });
      }
      continue;
    }
    passed.push(candidate);
    if (!sized.tradable || onCooldown(candidate)) continue;
    if (rpcBudget <= 0) break;
    rpcBudget -= 1;
    const rpc = await inspectBaseContractBytecode(candidate.tokenAddress);
    state.lastBytecodeBadge = rpc.badge;
    if (rpc.action === 'retry') {
      state.agents.RUGCHECK.lastAction = rpc.detail;
      if (Date.now() - lastRpcRetryLog > 60000) {
        logDecision('SKIP', candidate.symbol, `Base RPC: ${rpc.detail}`, 'retry', { token: candidate.tokenAddress });
        lastRpcRetryLog = Date.now();
      }
      break;
    }
    if (!rpc.safe) {
      const tag = rpc.action === 'skip' ? 'SKIP' : 'FILTERED';
      noteRejection({
        tag,
        symbol: candidate.symbol,
        reason: `Base RPC: ${rpc.detail}`,
        right: tag === 'FILTERED' ? 'not traded' : 'no order',
        pair: candidate.pairAddress,
        token: candidate.tokenAddress,
        result: tag === 'FILTERED' ? 'filtered' : 'skip',
        lp: Math.round(candidate.liquidityUsd),
      });
      continue;
    }
    const llm = await checkLocalLMStudio(candidate);
    if (!llm.ok) {
      noteRejection({
        tag: 'FILTERED',
        symbol: candidate.symbol,
        reason: `LM Studio: ${llm.reason}`,
        right: 'not traded',
        pair: candidate.pairAddress,
        token: candidate.tokenAddress,
        result: 'filtered',
        lp: Math.round(candidate.liquidityUsd),
      });
      continue;
    }
    const sizedForPair = candidate.source === 'launchpad'
      ? scaleForLiquidity(sized, candidate.liquidityUsd, CONFIG.MIN_LIQUIDITY_USD)
      : sized;
    if (!sizedForPair.tradable) continue;
    const slip = estimateSlip(
      candidate.liquidityUsd,
      candidate.source === 'launchpad' ? CONFIG.LAUNCHPAD_MIN_LIQUIDITY_USD : 12000,
    );
    const gate = entryGate(candidate, slip, CONFIG);
    if (!gate.pass) {
      noteRejection({
        tag: gate.tag,
        symbol: candidate.symbol,
        reason: `${rpc.badge} · ${gate.reason}`,
        right: gate.right,
        pair: candidate.pairAddress,
        token: candidate.tokenAddress,
        result: 'skip',
        lp: Math.round(candidate.liquidityUsd),
      });
      continue;
    }
    state.lastPassedSymbol = candidate.symbol;
    state.agents.RUGCHECK.lastAction = `passed ${candidate.symbol} · ${rpc.badge}`;
    const opened = {
      pairAddress: candidate.pairAddress,
      tokenAddress: candidate.tokenAddress,
      symbol: candidate.symbol,
      entryPrice: candidate.priceUsd,
      exitPrice: candidate.priceUsd,
      slippagePct: slip,
      sizePct: sizedForPair.pct,
      sizeUsd: sizedForPair.usd,
      pnlPct: 0,
      pnlUsd: 0,
      reason: `${rpc.badge} · LP $${Math.round(candidate.liquidityUsd / 1000)}k · ${sizedForPair.formula}`,
      exitReason: 'mark to market',
      source: candidate.source || 'boost',
      firstMarkChecked: false,
      openedAt: new Date().toISOString(),
    };
    state.activeTrade = opened;
    state.lastTradeCard = { ...opened, status: 'OPEN' };
    state.latestAlphaSignal = {
      timestamp: new Date().toISOString(),
      chain: 'base',
      mode: 'paper',
      symbol: candidate.symbol,
      tokenAddress: candidate.tokenAddress,
      pairAddress: candidate.pairAddress,
      entryPriceUsd: candidate.priceUsd,
      kellyAllocationPct: sizedForPair.pct,
      bytecodeStatus: rpc.badge,
      source: candidate.source || 'boost',
      note: 'Scanner setup. This terminal does not broadcast transactions.',
    };
    state.agents.EXECUTOR.status = 'LONG';
    state.agents.EXECUTOR.lastAction = `paper ${candidate.symbol} (${sizedForPair.pct}%)`;
    const receiptHash = logDecision('ENTER', candidate.symbol, `vol ${candidate.volSpike}x · buys ${candidate.buyFlowPct}% · ${rpc.badge}`, `size ${sizedForPair.pct}%`, { token: candidate.tokenAddress });
    state.latestAlphaSignal.receiptHash = receiptHash;
    remember(decisionKey(candidate), 'entered', true);
    saveBook();
    break;
  }
  if (!state.activeTrade) {
    let stored = state.latestAlphaSignal?.status === 'WATCH' ? state.latestAlphaSignal : null;
    if (stored) {
      const token = String(stored.tokenAddress || '').toLowerCase();
      const live = candidates.find((c) => String(c.tokenAddress || '').toLowerCase() === token);
      if (live) {
        stored = {
          ...stored,
          lp: Math.round(live.liquidityUsd || 0),
          volSpike: live.volSpike,
          m5Sells: live.m5Sells ?? stored.m5Sells,
          source: live.source || stored.source,
        };
        state.latestAlphaSignal = {
          ...state.latestAlphaSignal,
          lp: stored.lp,
          volSpike: stored.volSpike,
          m5Sells: stored.m5Sells,
          source: stored.source,
        };
      }
    }
    const holdingClear = Boolean(stored && checkoutHoldOpen(state.revenue, isLiveSetup(stored)) && (rpcCleared(stored.bytecodeStatus) || String(stored.symbol || '') === String(state.lastClear?.symbol || '')));
    const bytecodeAt = Date.parse(state.latestAlphaSignal?.bytecodeAt || '') || 0;
    const bytecodeFresh = rpcCleared(stored?.bytecodeStatus) && watchBytecodeSafe(stored?.bytecodeStatus) && (Date.now() - bytecodeAt < CHECKOUT_HOLD_MS);
    if (stored && holdingClear && rpcBudget > 0 && !bytecodeFresh) {
      rpcBudget -= 1;
      let inspected = { action: 'retry', detail: 'inspect skipped' };
      try {
        inspected = await inspectBaseContractBytecode(stored.tokenAddress);
      } catch (error) {
        inspected = { action: 'retry', detail: String(error.message || error) };
      }
      if (inspected.action === 'retry') {
        /* keep the last RPC OK badge through a flaky miss */
      } else {
        stored = { ...stored, bytecodeStatus: inspected.badge };
        state.latestAlphaSignal.bytecodeStatus = inspected.badge;
        state.latestAlphaSignal.bytecodeAt = new Date().toISOString();
        if (watchInspectOk(inspected)) state.lastBytecodeBadge = inspected.badge;
      }
    } else if (stored && shouldKeepWatch(stored, limits) && /RPC deferred|RPC retry/i.test(stored.bytecodeStatus || '') && rpcBudget > 0) {
      rpcBudget -= 1;
      let inspected = { action: 'retry', detail: 'inspect skipped' };
      try {
        inspected = await inspectBaseContractBytecode(stored.tokenAddress);
      } catch (error) {
        inspected = { action: 'retry', detail: String(error.message || error) };
      }
      if (inspected.action === 'retry') {
        state.latestAlphaSignal.bytecodeStatus = `RPC retry: ${inspected.detail}`;
      } else if (!watchInspectOk(inspected)) {
        if (!(Number(state.checkoutHoldUntil || 0) > Date.now())) {
          state.latestAlphaSignal = null;
          stored = null;
        }
      } else {
        state.latestAlphaSignal.bytecodeStatus = inspected.badge;
        state.latestAlphaSignal.bytecodeAt = new Date().toISOString();
        state.lastBytecodeBadge = inspected.badge;
      }
    }
    const onTape = Boolean(stored && candidates.some((c) => String(c.tokenAddress || '').toLowerCase() === String(stored.tokenAddress || '').toLowerCase()));
    if (state.lastClear?.eligible === false && !shopPassActive(state.passes)) state.checkoutHoldUntil = 0;
    if (stored && holdingClear) {
      const badgeOk = rpcCleared(stored.bytecodeStatus) && watchBytecodeSafe(stored.bytecodeStatus);
      const lpOk = isWatchEligible({
        symbol: stored.symbol,
        tokenAddress: stored.tokenAddress,
        pairAddress: stored.pairAddress,
        source: stored.source,
        liquidityUsd: stored.lp,
      }, limits);
      const holdActive = Number(state.checkoutHoldUntil || 0) > Date.now();
      writeLastClear(stored, keepCheckoutEligible(onTape && badgeOk && lpOk, { holdActive, badgeOk: badgeOk && lpOk }));
      if (badgeOk && lpOk) writeCoinbaseChallenge();
    }
    const ranked = pickWatchRanked(candidates, limits);
    const successor = pickStagedWatch(ranked, stored);
    if (successor) state.stagedWatch = successor;
    const stagedReady = Boolean(state.stagedWatch && isWatchEligible({
      symbol: state.stagedWatch.symbol,
      tokenAddress: state.stagedWatch.tokenAddress,
      pairAddress: state.stagedWatch.pairAddress,
      source: state.stagedWatch.source || 'launchpad',
      liquidityUsd: state.stagedWatch.liquidityUsd ?? state.stagedWatch.lp,
    }, limits));
    const leftTape = Boolean(stored && !onTape);
    const bandExit = Boolean(stored && stagedReady && (watchLpOutOfBand(stored.lp, limits) || leftTape));
    const challenger = ranked.find((c) => String(c.tokenAddress || '').toLowerCase() !== String(stored?.tokenAddress || '').toLowerCase());
    const promote = shouldPromoteClear(stored, challenger, { onTape, holdCleared: limits.holdCleared, heldClear: state.lastClear, checkoutHoldUntil: state.checkoutHoldUntil });
    const payable = stored && heldClearReady(state.lastClear || stored, limits);
    const signatureHold = Number(state.checkoutHoldUntil || 0) > Date.now();
    const keepPinned = !bandExit && ((stored && !promote && (signatureHold || (payable && (holdClearedWatch(stored, limits) || (shouldKeepWatch(stored, limits) && !shouldReplaceWatch(stored, challenger, limits))))))
      || (!stored && signatureHold && Boolean(state.lastClear?.symbol)));
    if (keepPinned) {
      state.agents.EXECUTOR.lastAction = `watch ${stored?.symbol || state.lastClear?.symbol} · pinned`;
    } else {
      if (stored) state.latestAlphaSignal = null;
      if (bandExit && state.stagedWatch) {
        const stagedKey = String(state.stagedWatch.tokenAddress || '').toLowerCase();
        const rest = ranked.filter((row) => String(row.tokenAddress || '').toLowerCase() !== stagedKey);
        ranked.splice(0, ranked.length, state.stagedWatch, ...rest);
      }
      let chosen = null;
      let rpc = { badge: 'RPC deferred (sizer flat)' };
      let watchBudget = Math.max(rpcBudget, 3);
      const blocked = new Set();
      for (const watch of ranked) {
        if (watchBudget <= 0) break;
        watchBudget -= 1;
        rpc = await inspectBaseContractBytecode(watch.tokenAddress);
        if (rpc.action === 'retry') continue;
        if (!watchInspectOk(rpc)) {
          blocked.add(String(watch.tokenAddress || '').toLowerCase());
          continue;
        }
        chosen = watch;
        break;
      }
      if (chosen) setWatchSignal(chosen, rpc, { bandExit });
    }
  }
  state.passedTape = tapeWithLiveWatch(passedTapeCards(candidates, limits), state.latestAlphaSignal);
  saveBook();
}

async function runPipeline() {
  if (state.paused || !state.chainVerified) return;
  if (state.activeTrade) {
    await quoteOpenTrade();
    if (state.activeTrade) {
      // One paper position at a time: no new entries or WATCH while it is open,
      // but keep the scanner polling so the sold tape is not frozen behind it.
      const candidates = await runScanner();
      refreshTapeOnly(candidates);
      return;
    }
  }
  const candidates = await runScanner();
  if (candidates.length) await considerEntries(candidates);
}

function tapeLimits() {
  return { ...CONFIG, paperLosers: state.paperLosers, decisions: state.decisions, soldUntil: state.soldUntil, holdCleared: checkoutHoldOpen(state.revenue, isLiveSetup(state.latestAlphaSignal)), heldSymbol: state.lastClear?.symbol, heldClear: state.lastClear, checkoutHoldUntil: state.checkoutHoldUntil };
}

function refreshTapeOnly(candidates) {
  state.passedTape = tapeWithLiveWatch(passedTapeCards(candidates || [], tapeLimits()), state.latestAlphaSignal);
}

// Newest signal time: the live WATCH/setup, or the last RPC-OK clear.
function latestSignalAt() {
  const times = [state.latestAlphaSignal?.timestamp, state.lastClear?.at]
    .map((v) => Date.parse(v || ''))
    .filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

function tapeStatus(now = Date.now()) {
  return tapeFreshness({
    latestSignalAt: latestSignalAt(),
    booting: scannerIsBooting({ polledAt: state.scannerPolledAt, lastAction: state.agents.SCANNER.lastAction }),
    hours: CONFIG.STALE_TAPE_HOURS,
    now,
  });
}

function closeLiveCardForStaleTape(card) {
  return card ? { ...card, pay: null, sku: null, amount: null } : card;
}

function checkoutLiveCard() {
  return stateLiveCard(listedAlphaCard(), { hasSetup: alphaShopReady(), publicUrl: publicBaseUrl(), revenue: state.revenue });
}

function publicState() {
  return omitPublicPayerFields({
    mode: 'paper',
    startedAt: state.startedAt,
    paused: state.paused,
    chainVerified: state.chainVerified,
    chainHeadHash: state.chainHeadHash,
    chainCount: state.chainCount,
    lmStudioOnline: state.lmStudioOnline,
    payTo: CONFIG.X402_RECEIVER,
    agents: state.agents,
    liveFlow: state.liveFlow,
    lastPassedSymbol: state.lastPassedSymbol,
    lastBytecodeBadge: state.lastBytecodeBadge,
    lastTradeCard: redactAddresses(state.lastTradeCard),
    equity: state.equity,
    logs: state.logs.map(redactPublicLog),
    latestSignalAt: state.latestAlphaSignal?.timestamp || null,
    tapeStatus: tapeStatus(),
    scannerPolledAt: state.scannerPolledAt,
    lastRejection: alphaShopReady() ? null : rejectionPreview(state.lastRejection),
    rejections: pruneRejections(state.recentRejections),
    hasSetup: alphaShopReady(),
    revenue: {
      ...publicRevenueSummary(state.revenue, { hasSetup: alphaShopReady(), payTo: CONFIG.X402_RECEIVER }),
      ledger: (() => {
        try {
          return chainCache.memo(
            `ledgerPaymentSummary:${state.chainVerified}:${CONFIG.X402_RECEIVER || ''}`,
            (c) => ledgerPaymentSummary(c.rows, { verified: state.chainVerified, payTo: CONFIG.X402_RECEIVER }),
            (prev, row) => stepLedgerPaymentSummary(prev, row, { payTo: CONFIG.X402_RECEIVER })
          );
        } catch {
          return ledgerPaymentSummary([], { verified: false });
        }
      })(),
    },
    // F6(a): while stale, /api/state carries no pass card, no alpha offer and no live pay URL.
    live: tapeStatus().stale ? closeLiveCardForStaleTape(checkoutLiveCard()) : checkoutLiveCard(),
    pass: tapeStatus().stale ? null : checkoutPassOffer(alphaShopReady(), passOfferCard({ publicUrl: publicBaseUrl() })),
    offerAlpha: tapeStatus().stale ? false : checkoutOfferAlpha(alphaShopReady()),
    tape: tapePreview(tapeWithLiveWatch(state.passedTape, listedAlphaCard() || state.latestAlphaSignal)),
    tiers: x402Tiers({ publicUrl: publicBaseUrl(), hasSetup: alphaShopReady(), passActive: shopPassActive(state.passes), allTiers: ALL_TIERS, signalQuote: signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue }), stale: tapeStatus().stale }),
    signalQuote: tapeStatus().stale ? null : signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue }),
    allTiers: ALL_TIERS,
  }, { payTo: CONFIG.X402_RECEIVER, asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' });
}

function emptySignal() {
  return {
    status: 'SCANNING_FOR_NEXT_SETUP',
    lastRejection: rejectionPreview(state.lastRejection),
  };
}

function currentSignal() {
  if (isLiveSetup(state.latestAlphaSignal)) return state.latestAlphaSignal;
  const listed = listedAlphaCard();
  if (signalSetupOpen(false, listed)) {
    return { status: listed.status || 'WATCH', symbol: listed.symbol, lp: listed.lp ?? null, bytecode: listed.bytecode || null, mode: 'paper', chain: 'base' };
  }
  return emptySignal();
}

function publicBaseUrl() {
  return (CONFIG.PUBLIC_BASE_URL || state.publicUrl || '').replace(/\/$/, '');
}

function resourceUrlFor(kind) {
  const pub = publicBaseUrl();
  const path = kind === 'pass' ? '/api/x402/pass' : kind === 'discovery' ? '/api/x402/discovery' : '/api/x402/signal';
  if (pub) return `${pub}${path}`;
  return `http://${CONFIG.HOST}:${CONFIG.PORT}${path}`;
}

function signalResourceUrl() {
  return resourceUrlFor('signal');
}

function discoveryResourceUrl() {
  return resourceUrlFor('discovery');
}

function passResourceUrl() {
  return resourceUrlFor('pass');
}

function coinbaseRedirectUrl() {
  return canonicalPayUrl({
    signalUrl: signalResourceUrl(),
    passUrl: passResourceUrl(),
    passListing: state.bazaarPassCatalog,
    signalListing: state.bazaarCatalog,
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : (status === 402 ? JSON.stringify(body) : JSON.stringify(body, null, 2));
  const head = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers };
  if (res.req?.method === 'HEAD') {
    res.writeHead(status, { ...head, 'content-length': 0 });
    res.end();
    return;
  }
  res.writeHead(status, head);
  res.end(payload);
}

function paymentRequired(res, resourceUrl, error, extra = {}) {
  const kind = extra.kind || resourceKindFromUrl(resourceUrl);
  const revenue = extra.revenue !== undefined ? extra.revenue : state.revenue;
  const signalAsPass = signalChargesPass(kind, revenue);
  const hasSetup = kind === 'signal' && !signalAsPass && signalAlphaOpen(alphaShopReady(), revenue);
  const passShop = (kind === 'pass' || signalAsPass) && !shopPassActive(state.passes);
  let doc = paymentRequiredDocument({
    resourceUrl,
    payTo: CONFIG.X402_RECEIVER,
    error,
    lastRejection: rejectionPreview(state.lastRejection),
    hasSetup,
    retryAfter: extra.retryAfter,
    kind,
    revenue,
    live: pricedLiveCard(),
    publicUrl: publicBaseUrl(),
    tape: state.passedTape,
    lastClear: state.lastClear,
    passShop,
    limits: { decisions: state.decisions, soldUntil: state.soldUntil },
    allTiers: ALL_TIERS,
    shopReady: alphaShopReady(),
    passActive: shopPassActive(state.passes),
  });
  if (kind === 'discovery') {
    try {
      const claim = JSON.parse(fs.readFileSync('C:\\Users\\rac\\.grok\\long-running-background-tasks\\agent-tools-claim.json', 'utf8'));
      doc = attachAgentToolsVerify(doc, { kind, verify: agentToolsVerifyFromClaim(claim) });
    } catch {
      /* claim file optional */
    }
  }
  if (extra.coinbase) {
    const sellingPass = kind === 'pass' || signalAsPass;
    const payTarget = extra.payResource || coinbasePayResource(publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`, revenue, { passActive: shopPassActive(state.passes), hasSetup: isLiveSetup(state.latestAlphaSignal), allTiers: ALL_TIERS });
    const sku = sellingPass ? 'pass' : kind === 'discovery' ? 'discovery' : (hasSetup ? 'alpha' : 'discovery');
    doc = attachCoinbaseMeta(doc, { sku, payResource: payTarget });
    doc.action = coinbaseAction({
      alphaReady: doc.alphaReady,
      passShop,
      payTo: CONFIG.X402_RECEIVER,
      resource: payTarget,
      amount: doc.accepts?.[0]?.amount,
    });
  }
  const headers = {
    'PAYMENT-REQUIRED': encodePaymentRequired(doc),
    'X-Payment-Required': 'true',
    'X-Payment-Network': 'eip155:8453',
    'X-Payment-Token': '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    'X-Payment-Amount': (kind === 'pass' || signalAsPass) ? PASS_AMOUNT : hasSetup ? USDC_AMOUNT : DISCOVERY_AMOUNT,
    'X-Payment-Receiver': CONFIG.X402_RECEIVER,
  };
  if (extra.passAccess) {
    const base = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
    doc = {
      ...doc,
      passAccess: {
        challenge: `${base}${PASS_CHALLENGE_PATH}`,
        header: PASS_PROOF_HEADER,
        instruction: PASS_ACCESS_INSTRUCTION,
      },
    };
  }
  if (extra.retryAfter) headers['Retry-After'] = String(extra.retryAfter);
const DISCOVERY_INTERNAL_KEYS = new Set(['till', 'live', 'tape', 'portfolioId', 'usdcAccountId', 'action']);
  
function stripDiscoveryInternalKeys(value) {
  if (Array.isArray(value)) return value.map(stripDiscoveryInternalKeys);
if (!value || typeof value !== 'object') return value;
const out = {};
for (const [key, entry] of Object.entries(value)) {
if (DISCOVERY_INTERNAL_KEYS.has(key)) continue;
out[key] = stripDiscoveryInternalKeys(entry);
}
return out;
}
  send(res, 402, kind === 'discovery' ? stripDiscoveryInternalKeys(doc) : doc, headers);
}

function replayConflict(res, proof) {
  send(res, 409, { error: 'payment_proof_already_used', proof });
}

function discoverySnapshot(extra = {}) {
  const rawUpgrade = watchUpgradeCard(state.latestAlphaSignal, { publicUrl: publicBaseUrl() });
  // Flat $0.01 quote: the upgrade/watch card pays /api/x402/signal, so it shows
  // that URL's current quote instead of the old 50000 alpha amount.
  const upgradeQuote = signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue });
  const fullUpgrade = rawUpgrade && SIGNAL_FLAT_QUOTE && upgradeQuote.sku !== 'alpha'
    ? { ...rawUpgrade, sku: upgradeQuote.sku, amount: upgradeQuote.amount }
    : rawUpgrade;
  const upgrade = ALL_TIERS ? redactUpgradeForTier(fullUpgrade) : fullUpgrade;
  return {
    status: 'DISCOVERY',
    sku: extra.sku || 'discovery',
    lastRejection: rejectionPreview(state.lastRejection),
    rejections: pruneRejections(state.recentRejections),
    upgrade,
    watch: upgrade,
    pass: passOfferCard({ publicUrl: publicBaseUrl() }),
    next: passOfferCard({ publicUrl: publicBaseUrl() }),
    tape: tapeWithLiveWatch(state.passedTape || [], listedAlphaCard() || state.latestAlphaSignal),
    lastPassedSymbol: state.lastPassedSymbol || null,
    lastBytecodeBadge: state.lastBytecodeBadge || null,
    chainHead: state.chainHeadHash,
    chainCount: state.chainCount,
    publicUrl: publicBaseUrl() || null,
    hasSetup: alphaShopReady(),
    alphaSku: USDC_AMOUNT,
    passSku: PASS_AMOUNT,
    passTtlMs: PASS_TTL_MS,
    passUntil: extra.passUntil || null,
    bytecode: state.lastBytecodeBadge || null,
  };
}

function paidSignal(sku, extra = {}) {
  if (sku === 'alpha') {
    if (extra.served) return extra.served;
    if (isLiveSetup(state.latestAlphaSignal)) return currentSignal();
  }
  return discoverySnapshot({ sku, passUntil: extra.passUntil || null });
}

function paymentResponse(res, { payer, tx, sku, amount, passUntil, served }) {
  const base = publicBaseUrl();
  const payPath = sku === 'pass' ? '/api/x402/pass' : '/api/x402/signal';
  const body = paymentSuccessBody({
    sku,
    tx,
    amount: amount || skuAtomic(sku),
    payer,
    passUntil,
    signal: paidSignal(sku, { passUntil, served }),
    verifiedLedgerHead: state.chainHeadHash,
    pay: base ? `${base}${payPath}` : payPath,
  });
  // F1(a): a transfer honoured while the tape is stale is served with its age shown.
  const freshness = tapeStatus();
  if (freshness.stale) body.staleTape = staleTapeSummary(freshness);
  const responseDoc = { success: true, txHash: body.txHash, network: 'eip155:8453', amount: body.amount, sku };
  send(res, 200, body, { 'PAYMENT-RESPONSE': Buffer.from(JSON.stringify(responseDoc), 'utf8').toString('base64') });
}

function noteBazaarExtension(extensionResponses, source) {
  if (!extensionResponses || typeof extensionResponses !== 'object') return;
  const row = extensionResponses.bazaar || null;
  state.bazaarCatalog = {
    ...(state.bazaarCatalog || {}),
    at: new Date().toISOString(),
    source,
    extension: row,
  };
}

async function listingStatusFor(resource) {
  const res = await fetch(`${CONFIG.X402_FACILITATOR_URL}/discovery/listing-status?resource=${encodeURIComponent(resource)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  const json = await res.json().catch(() => null);
  return {
    at: new Date().toISOString(),
    listed: Boolean(json?.listed),
    hidden: Boolean(json?.hidden),
    lastWrite: json?.lastWrite || null,
    lastProbe: json?.lastProbe || null,
    httpStatus: res.status,
  };
}

async function refreshBazaarListing() {
  const signal = signalResourceUrl();
  const discovery = discoveryResourceUrl();
  if (bazaarHostPolicy(signal).ok) {
    try {
      state.bazaarCatalog = { ...(state.bazaarCatalog || {}), ...(await listingStatusFor(signal)) };
    } catch (error) {
      state.bazaarCatalog = { ...(state.bazaarCatalog || {}), at: new Date().toISOString(), listed: false, error: oneLine(error.message).slice(0, 80) };
    }
  }
  if (bazaarHostPolicy(discovery).ok) {
    try {
      state.bazaarDiscoveryCatalog = { ...(state.bazaarDiscoveryCatalog || {}), ...(await listingStatusFor(discovery)) };
    } catch (error) {
      state.bazaarDiscoveryCatalog = { ...(state.bazaarDiscoveryCatalog || {}), at: new Date().toISOString(), listed: false, error: oneLine(error.message).slice(0, 80) };
    }
  }
  const pass = passResourceUrl();
  if (bazaarHostPolicy(pass).ok) {
    try {
      state.bazaarPassCatalog = { ...(state.bazaarPassCatalog || {}), ...(await listingStatusFor(pass)) };
    } catch (error) {
      state.bazaarPassCatalog = { ...(state.bazaarPassCatalog || {}), at: new Date().toISOString(), listed: false, error: oneLine(error.message).slice(0, 80) };
    }
  }
}

async function facilitatorPost(pathname, body, timeoutMs = 28000, facilitatorUrl = CONFIG.X402_FACILITATOR_URL) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  const url = String(facilitatorUrl || CONFIG.X402_FACILITATOR_URL).replace(/\/$/, '');
  if (facilitatorNeedsCdpAuth(url)) {
    try {
      const auth = cdpAuthorizationHeader({ method: 'POST', url: `${url}${pathname}` });
      if (!auth) return { status: 401, json: { errorReason: 'cdp credentials missing' }, extensionResponses: null };
      headers.authorization = auth;
    } catch {
      return { status: 401, json: { errorReason: 'cdp credentials invalid' }, extensionResponses: null };
    }
  }
  if (facilitatorNeedsPayaiAuth(url)) {
    try {
      const auth = await payaiAuthorizationHeader();
      if (auth) headers.authorization = auth;
    } catch {
      return { status: 401, json: { errorReason: 'facilitator credentials invalid' }, extensionResponses: null };
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}${pathname}`, {
      method: 'POST',
      headers,
      signal: ctrl.signal,
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    const extensionResponses = parseExtensionResponses(
      res.headers.get('extension-responses') || res.headers.get('EXTENSION-RESPONSES'),
    );
    return { status: res.status, json, extensionResponses };
  } finally {
    clearTimeout(timer);
  }
}

// Shown on a 402 when the facilitator has not confirmed the settle (CDP
// settlement_pending, or success without a transaction). Nothing was booked.
const SETTLEMENT_PENDING_TEXT = `${SETTLEMENT_PENDING}: the facilitator has not confirmed this payment, so nothing was granted. Once the transfer confirms on Base, retry with X-Payment-Tx set to its transaction hash.`;

async function settleAuthorization(payload, requirements, resourceUrl, declare = attachCatalogDeclaration) {
  const declared = declare(payload, resourceUrl);
  const body = facilitatorBody(declared, requirements);
  // Fix #3: one wall-clock budget under the 125 s tunnel timeout; pending and
  // success-without-tx stop the loop and are never booked (src/settle-loop.mjs).
  const out = await runSettleLoop({
    startUrl: cdpCredentials() ? CDP_FACILITATOR_URL : CONFIG.X402_FACILITATOR_URL,
    configuredUrl: CONFIG.X402_FACILITATOR_URL,
    post: (url, timeoutMs) => facilitatorPost('/settle', body, timeoutMs, url),
    readResult: readSettleResult,
    nextAfterCdp,
    nextFacilitatorUrl: (url, reason) => nextFacilitatorUrl(url, reason),
    isTransient: isTransientFacilitator,
    buyerReason: buyerSettleReason,
    onExtensions: (ext) => noteBazaarExtension(ext, 'settle'),
    oneLine,
  });
  if (out.ok) return { ok: true, tx: out.tx, payer: out.payer || null, amount: requirements.amount };
  if (out.pending || out.unconfirmed) return { ok: false, pending: true, reason: out.reason };
  return { ok: false, reason: out.reason };
}

function markProofUsed(proof, tx) {
  // Same Set updates as before (proof -> paidProofs; tx -> paidTxs and
  // paidProofs), now made durable as one fsynced append before the response.
  paidLedger.record({ txs: tx ? [tx] : [], proofs: [proof, tx].filter(Boolean) });
}

function grantPass(payer, proof) {
  const key = String(payer || '').toLowerCase();
  if (!key) return null;
  const row = grantPassRecord(state.passes[key]);
  state.passes[key] = { ...row, proof: proof || null };
  return row.until;
}

function passRecordKey(payer) {
  const key = String(payer || '').toLowerCase();
  if (!key) return '';
  if (Object.prototype.hasOwnProperty.call(state.passes, key)) return key;
  const found = Object.keys(state.passes).find((k) => String(k).toLowerCase() === key);
  return found || key;
}

function activePassFor(payer) {
  const key = passRecordKey(payer);
  const row = key ? state.passes[key] : null;
  if (!passIsActive(row)) {
    if (row && key) delete state.passes[key];
    return null;
  }
  return row;
}

function writePassRecord(payer, row) {
  const wanted = String(payer || '').toLowerCase();
  if (!wanted) return;
  for (const existing of Object.keys(state.passes)) {
    if (existing.toLowerCase() === wanted) delete state.passes[existing];
  }
  state.passes[wanted] = row;
}

function passRowForTx(tx) {
  const proof = String(tx || '').toLowerCase();
  if (!proof) return null;
  return Object.entries(state.passes).find(([, row]) => passIsActive(row) && String(row.proof || '').toLowerCase() === proof) || null;
}

function bookPayment({ payer, sku, tx, proof }) {
  markProofUsed(proof, tx);
  if (sku === 'pass') {
    grantPass(payer, proof);
    const until = Date.now() + PASS_TTL_MS;
    if (Number(state.checkoutHoldUntil || 0) < until) state.checkoutHoldUntil = until;
  }
  state.revenue = recordRevenue(state.revenue, { payer, sku });
  logDecision('PAYMENT', 'USDC', `${tx ? `facilitator ${String(tx).slice(0, 10)}` : 'pass window'} from ${payer || 'unknown'}`, skuUsdLabel(sku), { tx: tx || null, proof, sku, payer: payer || null, from: payer || null });
  saveBook();
  writeCoinbaseChallenge();
}

// Stale tape: answer 503 + Retry-After with a free JSON body and settle
// nothing. Only a request that carries an already-confirmed transfer
// (X-Payment-Tx / ?tx=, verified on-chain, no facilitator) and NO new payment
// payload is still honoured, because that money already moved.
// CFA-953 (extends F2 to every paid kind): while stale, a request carrying a
// new payment payload never reaches settlement on /signal, /discovery or
// /pass, whether or not the payer holds a pass and even if a tx hash rides
// along (the payload branch in handlePaid runs before the tx branch).
function paidRequestParts(req, url) {
  const signatureHeader = req.headers['payment-signature'] || req.headers['x-payment'] || '';
  const payload = decodePaymentHeader(signatureHeader);
  const tx = extractPaymentTx({
    headerSignature: signatureHeader,
    headerTx: req.headers['x-payment-tx'],
    queryTx: url.searchParams.get('tx'),
  });
  return { signatureHeader, payload, tx };
}

// F8: process boot time, the start of the stale window for scanner_booting /
// no_signal (state.startedAt is persisted across restarts, so it is not used).
const PROCESS_BOOTED_AT_MS = Date.now();
// F8-5: one in-flight check per tx, so concurrent retries of one transfer book once.
const txInFlight = new Set();

function envPositiveInt(name, fallback, env = process.env) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function envNonNegativeInt(name, fallback, env = process.env) {
  const raw = env?.[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function passChallengeTtlMs(env = process.env) {
  return envPositiveInt('PASS_CHALLENGE_TTL_MS', PASS_CHALLENGE_TTL_MS, env);
}

function challengeOrigins() {
  const pub = publicBaseUrl();
  // Loopback origins are allowed only when no public base is configured (tests).
  return allowedChallengeOrigins({
    publicUrl: pub,
    bindHost: CONFIG.HOST,
    bindPort: CONFIG.PORT,
    allowLoopback: !pub,
  });
}

function clientIp(req) {
  const remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === 'localhost';
  if (loopback) {
    const forwarded = String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || '').trim();
    if (/^[0-9a-fA-F:.]+$/.test(forwarded) && forwarded.length <= 45) return forwarded;
  }
  return remote || 'unknown';
}

const passChallenges = new PassChallengeStore({
  ttlMs: passChallengeTtlMs(),
  maxSize: envPositiveInt('PASS_CHALLENGE_MAX', PASS_CHALLENGE_MAX_DEFAULT),
  maxPerPayer: envPositiveInt('PASS_CHALLENGE_MAX_PER_PAYER', PASS_CHALLENGE_MAX_PER_PAYER),
  issueLimitPerPayer: envPositiveInt('PASS_ISSUE_LIMIT_PER_PAYER', PASS_ISSUE_LIMIT_PER_PAYER),
  issueLimitPerIp: envPositiveInt('PASS_ISSUE_LIMIT_PER_IP', PASS_ISSUE_LIMIT_PER_IP),
  issueLimitGlobal: envNonNegativeInt('PASS_ISSUE_LIMIT_GLOBAL', PASS_ISSUE_LIMIT_GLOBAL),
  verifyLimitPerPayer: envPositiveInt('PASS_VERIFY_LIMIT_PER_PAYER', PASS_VERIFY_LIMIT_PER_PAYER),
  verifyLimitPerIp: envPositiveInt('PASS_VERIFY_LIMIT_PER_IP', PASS_VERIFY_LIMIT_PER_IP),
  windowMs: envPositiveInt('PASS_RATE_WINDOW_MS', PASS_RATE_WINDOW_MS),
});

function requestPassProof(proofHeader, resourceUrl, now = Date.now(), ip = 'unknown') {
  const body = parsePassProofHeader(proofHeader);
  if (!body) return { ok: false, reason: `PAYMENT-PASS-PROOF is not valid JSON. ${PASS_ACCESS_INSTRUCTION}` };
  const origins = challengeOrigins();
  if (!resourcesMatch(body.resource, resourceUrl) || !originAllowed(body.resource, origins)) {
    return { ok: false, reason: `signed resource does not match this URL. ${PASS_ACCESS_INSTRUCTION}` };
  }
  const verified = passChallenges.verify({
    payer: body.payer,
    resource: body.resource,
    nonce: body.nonce,
    expiresAt: body.expiresAt,
    signature: body.signature,
    now,
    ip,
    allowedOrigins: origins,
    passActive: (payer) => Boolean(activePassFor(payer)),
  });
  if (!verified.ok) return { ok: false, reason: `${verified.reason}. ${PASS_ACCESS_INSTRUCTION}`, status: verified.status };
  const pass = activePassFor(verified.payer);
  if (!pass) return { ok: false, reason: `no active pass for this payer. ${PASS_ACCESS_INSTRUCTION}` };
  return { ok: true, payer: verified.payer, pass };
}

function serveVerifiedPass(res, { payer, pass, kind, live }) {
  if (kind === 'signal' && live && Number(pass.alphaCredits) > 0) {
    const next = consumePassAlpha(pass);
    writePassRecord(payer, next);
    const served = currentSignal();
    restockWatch();
    saveBook();
    paymentResponse(res, { payer, tx: '', sku: 'alpha', amount: USDC_AMOUNT, passUntil: next.until, served });
    return true;
  }
  paymentResponse(res, { payer, tx: '', sku: 'pass', amount: PASS_AMOUNT, passUntil: pass.until });
  return true;
}


// F8: a bare X-Payment-Tx while stale whose transfer was sent after sales
// paused (or whose block time cannot be read) is answered 503 like the stale
// guard and is NOT booked: no bookPayment / recordRevenue / grantPass, not in
// paidTxs. One UNBOOKED_TRANSFER decision per tx per process is appended (not a
// PAYMENT receipt, so revenue counters ignore it). Any refund is Zac's call.
// F8-3/F8-4: every unbooked transfer (UNBOOKED_TRANSFER or UNBOOKED_LOOKUP_FAILED),
// rebuilt from the receipt chain at boot so a restart keeps it, and cleared by
// BOOKED_AFTER_UNBOOKED. Logged once per tx per tag.
const unbookedTxs = new Map(); // tx -> { tag, at, receiptHash }
for (const row of chain.rows) {
  const rowTx = String(row?.meta?.tx || '').toLowerCase();
  if (!rowTx) continue;
  if (row.tag === 'UNBOOKED_TRANSFER' || row.tag === 'UNBOOKED_LOOKUP_FAILED') unbookedTxs.set(rowTx, { tag: row.tag, at: row.iso || null, receiptHash: row.receiptHash || null });
  if (row.tag === 'BOOKED_AFTER_UNBOOKED') unbookedTxs.delete(rowTx);
}
const isoOrNull = (ms) => (ms === null || ms === undefined || !Number.isFinite(ms) ? null : new Date(ms).toISOString());
function refuseStaleTransfer(res, { kind, freshness, tx, verdict, f8 }) {
  const body = { ...staleTapeBody(freshness, { kind }), charged: false, booked: false, reason: f8.reason, tx };
  const tag = f8.lookupFailed ? 'UNBOOKED_LOOKUP_FAILED' : 'UNBOOKED_TRANSFER';
  if (unbookedTxs.get(tx)?.tag !== tag) {
    const why = f8.lookupFailed ? 'block time unreadable while sales paused' : 'sent after sales paused';
    const receiptHash = logDecision(tag, 'USDC', `transfer ${String(tx).slice(0, 10)} from ${verdict.from || 'unknown'} ${why}`, 'not booked', {
      tx,
      from: verdict.from || null,
      value: verdict.value || null,
      blockNumber: verdict.blockNumber ?? null,
      blockTime: isoOrNull(f8.blockTime),
      rawTimestamp: f8.rawTimestamp ?? null,
      staleSince: isoOrNull(f8.staleSince),
      cause: freshness.cause || null,
      kind,
      refund: 'decision pending (Zac)',
    });
    if (receiptHash) unbookedTxs.set(tx, { tag, at: new Date().toISOString(), receiptHash });
  }
  send(res, 503, body, { 'Retry-After': String(STALE_TAPE_RETRY_AFTER_SECONDS) });
}

function staleTapeRefusal(res, { kind, tx, payload }) {
  const freshness = tapeStatus();
  if (!freshness.stale) return false;
  if (tx && !looksLikePaymentPayload(payload)) return false;
  send(res, 503, staleTapeBody(freshness, { kind }), { 'Retry-After': String(STALE_TAPE_RETRY_AFTER_SECONDS) });
  return true;
}

// REFUSED_TRANSFER: log-only record of a refused raw X-Payment-Tx / ?tx=
// path so a later refund can be traced. Written only when the receipt shows
// a Base USDC Transfer to payTo. Does not book, settle, grant, or change
// the response. F8 UNBOOKED_* rows already cover stale refusals. Rebuilt
// from the receipt chain at boot. Logged once per tx + resource + reason.
// The dedupe set never evicts: every key needs a real on-chain USDC
// transfer to payTo, so its size is bounded by money actually received,
// while an evicting cap would let anyone holding cap+1 cheap transfers
// replay them for free and re-append rows without limit. Revenue counters
// ignore any tag other than PAYMENT.
const refusedTxs = new Set(); // `${tx}|${resource}|${reason}`
for (const row of chain.rows) {
  if (row?.tag !== 'REFUSED_TRANSFER') continue;
  const rowTx = String(row?.meta?.tx || row?.meta?.rawTx || '').toLowerCase();
  const rowRes = String(row?.meta?.resource || '');
  const rowReason = String(row?.meta?.reason || '');
  if (rowTx || rowRes) refusedTxs.add(`${rowTx}|${rowRes}|${rowReason}`);
}

function logRefusedTransfer({ tx, rawTx, resourceUrl, kind, receipt, reason }) {
  try {
    // P2: no chain row unless a USDC transfer actually reached payTo.
    const claim = claimedUsdcTransfer(receipt, CONFIG.X402_RECEIVER);
    if (!claim) return;
    const quote = resourceLiveQuote({ kind, hasSetup: kind === 'signal' && alphaShopReady(), revenue: state.revenue });
    const txKey = sanitizeLogToken(String(tx || '').toLowerCase());
    const raw = txKey ? null : sanitizeLogToken(String(rawTx || '').trim());
    const ident = txKey || raw || '';
    const reasonText = sanitizeLogText(oneLine(reason), 240);
    const key = `${ident}|${resourceUrl}|${reasonText}`;
    if (!ident || refusedTxs.has(key)) return;
    const receiptHash = logDecision('REFUSED_TRANSFER', 'USDC', `transfer ${ident.slice(0, 10)} from ${claim.from || 'unknown'} ${reasonText}`, 'not booked', {
      tx: txKey || null,
      rawTx: raw || null,
      from: claim.from || null,
      claimedAmount: claim.value || null,
      quotedAmount: quote.amount,
      quotedSku: quote.sku,
      resource: resourceUrl,
      kind,
      reason: reasonText,
      refund: 'pending',
    });
    if (receiptHash) refusedTxs.add(key);
  } catch {
    // Logging must never change accept / settle / book or the HTTP response.
  }
}

async function handlePaid(req, res, url, kind, extra = {}) {
  const resourceUrl = extra.resourceUrl || resourceUrlFor(kind);
  const payOpts = { kind, coinbase: Boolean(extra.coinbase), payResource: extra.payResource };
  if (url.searchParams.get('preview') === '1') {
    if (!payerCoverVisible(req.headers)) {
      paymentRequired(res, resourceUrl, 'preview is only available on loopback', payOpts);
      return;
    }
    send(res, 200, {
      protocol: 'x402-base-v2',
      preview: true,
      mode: 'paper',
      kind,
      hasSetup: alphaShopReady(),
      signal: kind === 'signal' ? currentSignal() : discoverySnapshot({ sku: kind === 'pass' ? 'pass' : 'discovery' }),
    });
    return;
  }
  const { signatureHeader, payload, tx } = paidRequestParts(req, url);
  if (staleTapeRefusal(res, { kind, tx, payload })) return;
  const live = kind === 'signal' && alphaShopReady();
  // CFA-964: pass access needs a signed, single-use challenge. An unsigned
  // authorization.from and a bare tx hash are never enough.
  const proofHeader = req.headers['payment-pass-proof'] || req.headers['x-pass-proof'] || '';
  if (proofHeader) {
    const verdict = requestPassProof(proofHeader, resourceUrl, Date.now(), clientIp(req));
    if (!verdict.ok) {
      if (verdict.status === 429) {
        send(res, 429, { error: verdict.reason, passAccess: { instruction: PASS_ACCESS_INSTRUCTION } }, { 'Retry-After': '60' });
        return;
      }
      paymentRequired(res, resourceUrl, verdict.reason, { ...payOpts, passAccess: true });
      return;
    }
    serveVerifiedPass(res, { payer: verdict.payer, pass: verdict.pass, kind, live });
    return;
  }
  if (looksLikePaymentPayload(payload)) {
    const from = payerFromPayload(payload);
    const chargePass = signalChargesPass(kind, state.revenue);
    const requirements = matchRequirements({ payTo: CONFIG.X402_RECEIVER, hasSetup: live, payload, kind, revenue: state.revenue });
    if (!requirements) {
      paymentRequired(res, resourceUrl, quotedRefusalReason({ kind, hasSetup: live, revenue: state.revenue, rail: 'signature' }), payOpts);
      return;
    }
    const sku = skuForAmount(requirements.amount);
    if (sku === 'alpha' && kind !== 'signal') {
      paymentRequired(res, resourceUrl, `${kind} resource does not sell the live WATCH; pay ${kind === 'pass' ? '100000' : '10000'}`, payOpts);
      return;
    }
    const proof = paymentFingerprint(payload);
    if (state.paidProofs.has(proof) || (tx && state.paidTxs.has(tx))) {
      replayConflict(res, proof);
      return;
    }
    try {
      const settled = await settleAuthorization(payload, requirements, resourceUrl);
      if (!settled.ok && settled.pending) {
        // Fix #3 / FB-2: not settled yet, so nothing is booked or granted.
        paymentRequired(res, resourceUrl, SETTLEMENT_PENDING_TEXT, payOpts);
        return;
      }
      if (!settled.ok) {
        paymentRequired(res, resourceUrl, settled.reason, payOpts);
        return;
      }
      if (!TX_RE.test(String(settled.tx || ''))) {
        // FB-2 belt and braces: never book a facilitator settle without a tx.
        paymentRequired(res, resourceUrl, SETTLEMENT_PENDING_TEXT, payOpts);
        return;
      }
      const paidSku = skuForAmount(requirements.amount);
      const payer = settled.payer || from;
      const passUntil = paidSku === 'pass' ? Date.now() + PASS_TTL_MS : null;
      const served = paidSku === 'alpha' ? currentSignal() : null;
      bookPayment({ payer, sku: paidSku, tx: settled.tx, proof });
      if (paidSku === 'alpha') {
        const heldWatch = Number(state.checkoutHoldUntil || 0) > Date.now() && state.lastClear?.symbol;
        restockWatch();
        if (!heldWatch) saveBook();
      }
      paymentResponse(res, { payer, tx: settled.tx, sku: paidSku, amount: requirements.amount, passUntil, served });
      return;
    } catch (error) {
      paymentRequired(res, resourceUrl, `facilitator unreachable (${oneLine(error.message || error.name).slice(0, 48)})`, payOpts);
      return;
    }
  }
  if (!tx) {
    const badTx = rejectedTxInput({ headerTx: req.headers['x-payment-tx'], queryTx: url.searchParams.get('tx') });
    if (badTx) {
      const rawTx = String(req.headers['x-payment-tx'] || url.searchParams.get('tx') || '').trim();
      logRefusedTransfer({ tx: null, rawTx, resourceUrl, kind, reason: TX_FORMAT_REJECTED });
    }
    paymentRequired(res, resourceUrl, badTx
      ? TX_FORMAT_REJECTED
      : signatureHeader
        ? 'PAYMENT-SIGNATURE could not be settled. Retry with X-Payment-Tx set to the confirmed Base USDC transfer.'
        : 'PAYMENT-SIGNATURE header is required', payOpts);
    return;
  }
  if (passRowForTx(tx)) {
    paymentRequired(res, resourceUrl, PASS_ACCESS_INSTRUCTION, { ...payOpts, passAccess: true });
    return;
  }
  if (state.paidTxs.has(tx) || state.paidProofs.has(tx) || txInFlight.has(tx)) {
    logRefusedTransfer({ tx, resourceUrl, kind, reason: 'payment_proof_already_used' });
    replayConflict(res, tx);
    return;
  }
  txInFlight.add(tx);
  try {
    const [receipt, latestBlock] = await Promise.all([
      rpcCall('eth_getTransactionReceipt', [tx], 4000),
      rpcCall('eth_blockNumber', [], 4000),
    ]);
    const liveAlpha = kind === 'signal' && live;
    // Flat $0.01 quote: /signal charges 10000 while a WATCH is live, so the
    // receipt floor there is 10000 (was 50000). Other URLs keep their floor.
    // txSettlementSku (exact match) below still decides booking.
    const txFloor = liveAlpha ? (SIGNAL_FLAT_QUOTE ? DISCOVERY_AMOUNT : USDC_AMOUNT) : DISCOVERY_AMOUNT;
    const verdict = assessUsdcPayment({
      receipt,
      latestBlock,
      payTo: CONFIG.X402_RECEIVER,
      amount: BigInt(txFloor),
    });
    if (!verdict.ok) {
      const refuseReason = !receipt ? 'transaction not found on Base' : verdict.reason === 'no matching USDC transfer' ? quotedRefusalReason({ kind, hasSetup: live, revenue: state.revenue, rail: 'tx' }) : verdict.reason;
      logRefusedTransfer({ tx, resourceUrl, kind, receipt, verdict, reason: refuseReason });
      paymentRequired(res, resourceUrl, txRejectedReason(refuseReason), payOpts);
      return;
    }
    // F8 first: a post-pause transfer is 503 charged:false even when the
    // amount is not the live quote. The F-5 amount guard still runs before
    // book/grant, including on a pre-pause honour.
    const freshness = tapeStatus();
    if (freshness.stale) {
      let block = null;
      let lookupFailed = false;
      try {
        block = await rpcCall('eth_getBlockByNumber', [receipt.blockNumber, false], 4000);
      } catch {
        lookupFailed = true;
      }
      const f8 = staleTransferVerdict({ freshness, block, bootedAtMs: PROCESS_BOOTED_AT_MS, lookupFailed, nowMs: Date.now() });
      if (!f8.honour) {
        refuseStaleTransfer(res, { kind, freshness, tx, verdict, f8 });
        return;
      }
    }
    const booked = txSettlementSku({ kind, live, value: verdict.value, revenue: state.revenue });
    if (!booked.ok) {
      const refuseReason = quotedRefusalReason({ kind, hasSetup: live, revenue: state.revenue, rail: 'tx' });
      logRefusedTransfer({ tx, resourceUrl, kind, receipt, verdict, reason: refuseReason });
      paymentRequired(res, resourceUrl, txRejectedReason(refuseReason), payOpts);
      return;
    }
    const sku = booked.sku;
    const passUntil = sku === 'pass' ? Date.now() + PASS_TTL_MS : null;
    const served = sku === 'alpha' ? currentSignal() : null;
    const earlierUnbooked = unbookedTxs.get(tx);
    bookPayment({ payer: verdict.from, sku, tx, proof: tx });
    if (earlierUnbooked) {
      logDecision('BOOKED_AFTER_UNBOOKED', 'USDC', `transfer ${String(tx).slice(0, 10)} from ${verdict.from || 'unknown'} booked after an earlier ${earlierUnbooked.tag}`, 'booked', {
        tx,
        sku,
        from: verdict.from || null,
        earlierTag: earlierUnbooked.tag,
        earlierAt: earlierUnbooked.at,
        earlierReceipt: earlierUnbooked.receiptHash,
        refund: 'not needed: booked and served',
      });
      unbookedTxs.delete(tx);
    }
    if (sku === 'alpha') {
      const heldWatch = Number(state.checkoutHoldUntil || 0) > Date.now() && state.lastClear?.symbol;
      restockWatch();
      if (!heldWatch) saveBook();
    }
    paymentResponse(res, { payer: verdict.from, tx, sku, amount: booked.amount, passUntil, served });
  } catch {
    logRefusedTransfer({ tx, resourceUrl, kind, reason: 'Base RPC could not verify the payment tx; nothing was booked. Retry with the same X-Payment-Tx.' });
    paymentRequired(res, resourceUrl, 'Base RPC could not verify the payment tx; nothing was booked. Retry with the same X-Payment-Tx.', payOpts);
  } finally {
    txInFlight.delete(tx);
  }
}

// Free ?dry_run=true on every paid route (buyer agents and routers rehearse
// before paying). The request runs through the normal handler with every
// payment input stripped (PAYMENT-SIGNATURE, X-PAYMENT, X-Payment-Tx,
// PAYMENT-PASS-PROOF, ?tx, ?preview), so it can only ever reach the unpaid
// branch: no settle, no booking, no pass. The captured answer (normally the
// 402 quote) is returned as HTTP 200 with charged:false. Prices unchanged.
const DRY_RUN_PAID_PATHS = new Set(['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass', TOKEN_VERDICT_PATH]);
const DRY_RUN_STRIPPED_HEADERS = ['payment-signature', 'x-payment', 'x-payment-tx', PASS_PROOF_HEADER.toLowerCase()];

export function isSignalDryRun(url) {
  const v = url.searchParams.get('dry_run');
  return (v === 'true' || v === '1') && DRY_RUN_PAID_PATHS.has(url.pathname);
}

export function dryRunRequest(req, url) {
  const clean = new URL(url.toString());
  for (const k of ['dry_run', 'tx', 'preview']) clean.searchParams.delete(k);
  const headers = { ...(req.headers || {}) };
  for (const h of DRY_RUN_STRIPPED_HEADERS) delete headers[h];
  return {
    method: 'GET',
    url: `${clean.pathname}${clean.search}`,
    headers,
    socket: req.socket,
    connection: req.connection,
    signalDryRun: true,
    on() { return this; },
    once() { return this; },
  };
}

export function dryRunCapture(onDone) {
  let done = false;
  return {
    statusCode: 200,
    headers: {},
    body: '',
    headersSent: false,
    req: { method: 'GET' },
    writeHead(status, headers) {
      this.statusCode = status;
      Object.assign(this.headers, headers || {});
      this.headersSent = true;
      return this;
    },
    setHeader(k, v) { this.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return this.headers[String(k).toLowerCase()]; },
    write(chunk) { this.body += String(chunk ?? ''); return true; },
    end(chunk) {
      if (chunk) this.body += String(chunk);
      if (done) return;
      done = true;
      onDone(this);
    },
  };
}

export function dryRunBody(path, captured) {
  let parsed = null;
  try { parsed = captured.body ? JSON.parse(captured.body) : null; } catch { parsed = captured.body || null; }
  const status = captured.statusCode;
  const location = captured.headers?.location || captured.headers?.Location || null;
  return {
    dryRun: true,
    charged: false,
    settled: false,
    path,
    unpaidStatus: status,
    payable: status === 402,
    ...(status === 402 && parsed && typeof parsed === 'object'
      ? { x402Version: parsed.x402Version, accepts: parsed.accepts, resource: parsed.resource, extensions: parsed.extensions }
      : { response: parsed }),
    ...(location ? { location } : {}),
    next: status === 402
      ? 'Send the same GET without dry_run. Unpaid it answers HTTP 402 with this price; retry with PAYMENT-SIGNATURE (or a confirmed USDC transfer plus X-Payment-Tx).'
      : 'The paid call would not take a payment right now; see unpaidStatus and response.',
  };
}

function handleSignalDryRun(req, res, url) {
  const dryReq = dryRunRequest(req, url);
  const capture = dryRunCapture(captured => {
    send(res, 200, dryRunBody(url.pathname, captured), { 'access-control-allow-origin': '*' });
  });
  try {
    handleRequest(dryReq, capture);
  } catch {
    if (!res.headersSent) send(res, 500, { error: 'dry_run error', dryRun: true, charged: false });
  }
  setTimeout(() => {
    if (!res.headersSent) send(res, 504, { error: 'dry_run timeout', dryRun: true, charged: false });
  }, 10000).unref?.();
}

function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${CONFIG.HOST}:${CONFIG.PORT}`);
  if (!req.signalDryRun && isSignalDryRun(url)) {
    handleSignalDryRun(req, res, url);
    return;
  }
  if (applyShortPathRedirect(req, res, url)) return;
  if (url.pathname === '/api/health') {
    send(res, 200, { ok: true, mode: 'paper', chainVerified: state.chainVerified, paused: state.paused, version: CONFIG.VERSION });
    return;
  }
  if (url.pathname === '/api/state') {
    send(res, 200, publicState());
    return;
  }
  if (isA2aMessageSendPath(url.pathname)) {
    const publicUrl = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
    Promise.resolve(handleA2aMessageSend(req, res, { publicUrl })).catch(() => {
      if (!res.headersSent) send(res, 500, { error: { code: 500, message: 'Internal error', status: 'INTERNAL' } });
    });
    return;
  }
  if (url.pathname === '/offer' || url.pathname === '/api/x402/offer') {
    const offer = closeOfferForStaleTape(publicOffer({
      publicUrl: publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`,
      payTo: CONFIG.X402_RECEIVER,
      hasSetup: alphaShopReady(),
      live: listedAlphaCard(),
      revenue: state.revenue,
      passActive: shopPassActive(state.passes),
      allTiers: ALL_TIERS,
    }), tapeStatus());
    if (wantsOfferHtml(req.headers.accept)) {
      const stale = Boolean(tapeStatus()?.stale);
      const fromPrice = stale ? null : usdcPrice(lowestOpenAmount({
        hasSetup: alphaShopReady(),
        revenue: state.revenue,
        passActive: shopPassActive(state.passes),
        allTiers: ALL_TIERS,
      }));
      const base = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
      send(res, 200, offerHtmlPage(offer, { canonical: `${base}/offer`, fromPrice }), {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        vary: 'Accept',
      });
      return;
    }
    send(res, 200, offer);
    return;
  }
  if (url.pathname === '/.well-known/agent-discovery-board.txt') {
    let claim = {};
    try {
      claim = JSON.parse(fs.readFileSync('C:\\Users\\rac\\.grok\\long-running-background-tasks\\sarnai-claim.json', 'utf8'));
    } catch {}
    const token = sarnaiDiscoveryBoardToken(claim);
    if (!token) {
      send(res, 404, { error: 'not_found' });
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(token + '\n');
    return;
  }
  if (url.pathname === '/.well-known/402index-verify.txt') {
    let hash = '';
    try {
      const claim = JSON.parse(fs.readFileSync('C:\\Users\\rac\\.grok\\long-running-background-tasks\\402index-claim.json', 'utf8'));
      hash = String(claim?.verification_hash || '').trim();
    } catch {}
    if (!/^[0-9a-f]{64}$/i.test(hash)) {
      send(res, 404, { error: 'not_found' });
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(hash + '\n');
    return;
  }
  if (url.pathname === '/.well-known/botsrated-verify.txt') {
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=300',
    });
    res.end('d0b6c8f9c31ebf9323090f605c471822');
    return;
  }
  const DISCOVERY_CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
    'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
  };
  if (url.pathname === AGENT_HELLO_PATH) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...AGENT_HELLO_CORS_HEADERS, 'access-control-max-age': '86400' });
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { error: 'method_not_allowed' }, { ...AGENT_HELLO_CORS_HEADERS, allow: 'GET, HEAD, OPTIONS', 'cache-control': 'no-store' });
      return;
    }
    const q = signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue });
    const body = buildAgentHello({
      priceUsd: typeof q?.usd === 'number' ? q.usd : 0.01,
      freeProbe: `${publicBaseUrl() || 'https://signal.authichain.com'}/.well-known/agent-card.json`,
      echo: url.searchParams.get('echo'),
    });
    res.writeHead(200, {
      ...AGENT_HELLO_CORS_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? '' : JSON.stringify(body, null, 2));
    return;
  }
  if (url.pathname === '/llms.txt' || url.pathname === '/.well-known/llms.txt') {
    const text = agentLlmsTxt({ publicUrl: publicBaseUrl() || 'https://signal.authichain.com', hasSetup: alphaShopReady(), signalQuote: signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue }), allTiers: ALL_TIERS, staleTape: tapeStatus(), payTo: CONFIG.X402_RECEIVER });
    res.writeHead(200, {...DISCOVERY_CORS_HEADERS,  'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(text);
    return;
  }
  if (url.pathname === '/openapi.json' || url.pathname === '/.well-known/openapi.json') {
    const freshness = tapeStatus();
    const spec = agentOpenApi({ publicUrl: publicBaseUrl() || 'https://signal.authichain.com', version: CONFIG.VERSION, hasSetup: alphaShopReady(), allTiers: ALL_TIERS, signalQuote: signalUrlQuote({ hasSetup: alphaShopReady(), revenue: state.revenue }), staleTape: freshness, passActive: shopPassActive(state.passes) });
    send(res, 200, withTokenVerdictOpenApi(spec, { stale: Boolean(freshness?.stale), staleSentence: spec.info?.description }));
    return;
  }
  if (url.pathname === '/api/x402/ops') {
    let receipts;
    try {
      receipts = chainCache.memo('paymentRows', (c) => (c.rows || []).filter((row) => row?.tag === 'PAYMENT'), stepPaymentRows);
    } catch {
      send(res, 503, { error: 'receipt chain unreadable; retry' });
      return;
    }
    const flywheel = (() => {
      try {
        return JSON.parse(fs.readFileSync('C:\\Users\\rac\\.grok\\long-running-background-tasks\\agentz-flywheel.json', 'utf8'));
      } catch {
        return null;
      }
    })();
    const ops = operatingRecord({
      revenue: state.revenue,
      receipts,
      treasuryUsdc: Number(flywheel?.treasury?.usdc || 0),
      payerUsdc: Number(flywheel?.housePayer?.usdc || 0),
      version: CONFIG.VERSION,
      healthOk: true,
      reinvestmentUsdc: Number(flywheel?.capitalDeployedUsdc || 0),
      operatingCostUsdc: 0,
      nextAction: checkoutNextAction({ hasSetup: alphaShopReady() }),
      payTo: CONFIG.X402_RECEIVER,
    });
    send(res, 200, publicOperatingRecord(ops, { revealTreasury: payerCoverVisible(req.headers), payTo: CONFIG.X402_RECEIVER }));
    return;
  }
  if (url.pathname === '/api/verify') {
    // Authoritative: a direct full verification, never the size+mtime cache.
    let fresh;
    try {
      fresh = chainCache.verify();
    } catch {
      // Unreadable is not "valid", and it must not flip chainVerified either way.
      send(res, 503, { valid: false, count: null, head: null, brokenAt: null, reason: 'receipt chain unreadable; retry' });
      return;
    }
    state.chainVerified = fresh.valid;
    if (!fresh.valid) state.paused = true;
    send(res, 200, { valid: fresh.valid, count: fresh.count, head: fresh.head, brokenAt: fresh.brokenAt || null, reason: fresh.reason || null });
    return;
  }
  // Read-only physical-identifier lookup against the verified receipt chain.
  // Never claims verification; see src/mcp-hybrid-tool.mjs.
  if (url.pathname === '/api/dpp/passport' && (req.method === 'GET' || req.method === 'HEAD')) {
    const type = url.searchParams.get('type') || 'auto';
    executeHybridDigitalTwinLookup({
      identifier: url.searchParams.get('id') || '',
      scanType: SCAN_TYPES.includes(type) ? type : 'auto',
      chainFile: CONFIG.CHAIN_FILE,
    })
      .then((out) => send(res, 200, out._raw))
      .catch((error) => send(res, 400, { error: oneLine(error.message).slice(0, 120) }));
    return;
  }
  if (url.pathname === '/api/mcp/call' && req.method === 'POST') {
    readBody(req).then(async (raw) => {
      let call;
      try {
        call = JSON.parse(raw || '{}');
      } catch {
        send(res, 400, { error: 'invalid JSON' });
        return;
      }
      if (call?.tool !== hybridDigitalTwinToolDefinition.name) {
        send(res, 404, { error: 'unknown tool', tools: [hybridDigitalTwinToolDefinition.name] });
        return;
      }
      const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
      try {
        const out = await executeHybridDigitalTwinLookup({
          identifier: args.identifier,
          scanType: SCAN_TYPES.includes(args.scanType) ? args.scanType : 'auto',
          includeDppJsonLd: args.includeDppJsonLd !== false,
          chainFile: CONFIG.CHAIN_FILE,
        });
        send(res, 200, { content: out.content });
      } catch (error) {
        send(res, 400, { isError: true, error: oneLine(error.message).slice(0, 120) });
      }
    }).catch(() => send(res, 400, { error: 'bad body' }));
    return;
  }
  if (url.pathname === '/api/x402/health') {
    // F5: close the health card's payment invitation while the tape is stale.
    send(res, 200, closeHealthForStaleTape(paymentHealth({
      payTo: CONFIG.X402_RECEIVER,
      facilitatorUrl: advertisedFacilitator(CONFIG.X402_FACILITATOR_URL),
      hasSetup: alphaShopReady(),
      lastRejection: rejectionPreview(state.lastRejection),
      bind: `${CONFIG.HOST}:${CONFIG.PORT}`,
      version: CONFIG.VERSION,
      publicUrl: publicBaseUrl() || null,
      catalog: state.bazaarCatalog,
      discoveryCatalog: state.bazaarDiscoveryCatalog,
      passCatalog: state.bazaarPassCatalog,
      cdpCatalog: state.bazaarCdp,
      revenue: state.revenue,
      live: listedAlphaCard(),
      passActive: shopPassActive(state.passes),
      lastPayerCover: payerCoverVisible(req.headers) ? lastPayerCover : null,
    }), tapeStatus()));
    return;
  }
  if (url.pathname === '/api/x402/public-url' && req.method === 'POST') {
    if (!payerCoverVisible(req.headers)) {
      send(res, 403, { error: 'loopback only' });
      return;
    }
    readBody(req).then((raw) => {
      let next = '';
      try {
        next = String(JSON.parse(raw || '{}').url || '').trim();
      } catch {
        next = String(raw || '').trim();
      }
      next = next.replace(/\/$/, '');
      if (next && !/^https?:\/\//i.test(next)) {
        send(res, 400, { error: 'url must be http(s)' });
        return;
      }
      state.publicUrl = next;
      saveBook();
      send(res, 200, { publicUrl: state.publicUrl || null, bazaar: bazaarHostPolicy(signalResourceUrl()) });
    }).catch(() => send(res, 400, { error: 'bad body' }));
    return;
  }
  if (url.pathname === '/api/x402/catalog-status' && req.method === 'POST') {
    if (!payerCoverVisible(req.headers)) {
      send(res, 403, { error: 'loopback only' });
      return;
    }
    readBody(req).then((raw) => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { body = {}; }
      const row = {
        at: new Date().toISOString(),
        source: body.source || 'catalog-ping',
        extension: body.extension || null,
        listed: Boolean(body.listed),
        hidden: Boolean(body.hidden),
        httpStatus: body.httpStatus || null,
      };
      if (body.lastWrite) row.lastWrite = body.lastWrite;
      if (body.lastProbe) row.lastProbe = body.lastProbe;
      if (body.shopProbe) row.shopProbe = body.shopProbe;
      if (body.searchAmount != null && body.searchAmount !== '') row.searchAmount = String(body.searchAmount);
      const resource = String(body.resource || '');
      if (body.source === 'cdp-merchant') {
        // Coinbase CDP lookup from loopback listing-keep: its own row, never merged
        // into the PayAI listing rows.
        const cdp = sanitizeCdpRow(body.cdp);
        if (!cdp) { send(res, 400, { error: 'bad cdp row' }); return; }
        state.bazaarCdp = cdp;
        send(res, 200, { ok: true, cdp: publishedCdpRow(state.bazaarCdp) });
        return;
      }
      if (resource.includes('/pass')) {
        state.bazaarPassCatalog = { ...(state.bazaarPassCatalog || {}), ...row };
      } else if (resource.includes('/discovery')) {
        state.bazaarDiscoveryCatalog = { ...(state.bazaarDiscoveryCatalog || {}), ...row };
      } else {
        state.bazaarCatalog = { ...(state.bazaarCatalog || {}), ...row };
      }
      send(res, 200, { ok: true, bazaar: state.bazaarCatalog, discovery: state.bazaarDiscoveryCatalog, pass: state.bazaarPassCatalog });
    }).catch(() => send(res, 400, { error: 'bad body' }));
    return;
  }
  if (url.pathname === '/api/x402/coinbase.json') {
    const target = coinbasePayResource(publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`, state.revenue, {
      passActive: shopPassActive(state.passes),
      hasSetup: alphaShopReady(),
      allTiers: ALL_TIERS,
    });
    if (target && target !== coinbaseResourceUrl()) {
      res.writeHead(307, { Location: target, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const kind = coinbasePrimaryKind(state.revenue, isLiveSetup(state.latestAlphaSignal));
    handlePaid(req, res, url, kind, { coinbase: true, resourceUrl: coinbaseResourceUrl() });
    return;
  }
  if (url.pathname === '/.well-known/x402' || url.pathname === '/.well-known/x402.json' || url.pathname === '/api/x402.json') {
    const catalogBase = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
    const baseCatalog = closeCatalogForStaleTape(withTokenVerdictCatalog(wellKnownCatalog({
      publicUrl: catalogBase,
      payTo: CONFIG.X402_RECEIVER,
      hasSetup: alphaShopReady(),
      live: listedAlphaCard(),
      revenue: state.revenue,
      tape: state.passedTape,
      lastClear: state.lastClear,
      passActive: shopPassActive(state.passes),
      limits: { decisions: state.decisions, soldUntil: state.soldUntil },
      allTiers: ALL_TIERS,
    }), { publicUrl: catalogBase, payTo: CONFIG.X402_RECEIVER }), tapeStatus());
    send(res, 200, { ...baseCatalog, extensions: { ...(baseCatalog.extensions || {}), bazaar: { ...(baseCatalog.extensions?.bazaar || {}), discoverable: true } } }, DISCOVERY_CORS_HEADERS);
    return;
  }
  if (url.pathname === '/api/x402/pass-challenge') {
    const payer = normalizeAddress(url.searchParams.get('payer') || url.searchParams.get('from') || '');
    if (!payer) {
      send(res, 400, { error: 'payer must be a 0x-prefixed 20-byte address', instruction: PASS_ACCESS_INSTRUCTION });
      return;
    }
    const base = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
    const origins = challengeOrigins();
    const resource = resolveChallengeResource(url.searchParams.get('resource'), base, origins);
    if (!resource) {
      send(res, 400, { error: 'resource must be /api/x402/signal, /api/x402/discovery, /api/x402/pass, or a full URL to this shop (other origins are refused)', instruction: PASS_ACCESS_INSTRUCTION });
      return;
    }
    const ip = clientIp(req);
    const hasPass = Boolean(activePassFor(payer));
    // CFA-979 P3-E: a missing pass must not be distinguishable from a issued
    // challenge by status code. Non-holders get a lookalike document that is
    // not stored, so it can never be redeemed. Real challenges stay holder-only.
    if (!hasPass) {
      const gate = passChallenges.allowAnonymousIssue({ ip, payer });
      if (!gate.ok) {
        send(res, 429, { error: gate.reason, instruction: PASS_ACCESS_INSTRUCTION }, { 'Retry-After': '60' });
        return;
      }
      send(res, 200, challengeDocument(unsignedChallenge({
        payer, resource, ttlMs: passChallengeTtlMs(),
      }), { publicUrl: base }));
      return;
    }
    const issued = passChallenges.issue({
      payer,
      resource,
      hasPass: true,
      ip,
      allowedOrigins: origins,
    });
    if (!issued.ok) {
      const status = issued.status === 429 ? 429 : 400;
      const headers = status === 429 ? { 'Retry-After': '60' } : {};
      send(res, status, { error: issued.reason, instruction: PASS_ACCESS_INSTRUCTION }, headers);
      return;
    }
    send(res, 200, challengeDocument(issued, { publicUrl: base }));
    return;
  }
  if (url.pathname === '/api/x402/signal') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, HEAD, OPTIONS',
        'access-control-allow-headers': 'Content-Type, Accept, PAYMENT-SIGNATURE, X-PAYMENT, X-Payment-Tx, PAYMENT-PASS-PROOF',
        'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
        'access-control-max-age': '86400',
      });
      res.end();
      return;
    }
    const signalUrl = signalResourceUrl();
    handlePaid(req, res, url, 'signal', { coinbase: true, resourceUrl: signalUrl, payResource: signalUrl });
    return;
  }
  if (url.pathname === TOKEN_VERDICT_PATH) {
    // CD-22: parameterized token verdict, 50000 atomic USDC, same payTo and
    // facilitator path. Its own handler, so no other SKU's quote, guard or
    // booking rule is touched.
    Promise.resolve(handleTokenVerdict(req, res, url, {
      payTo: CONFIG.X402_RECEIVER,
      publicUrl: publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`,
      send,
      rpc: rpcCall,
      settle: settleAuthorization,
      isUsed: (proof) => state.paidProofs.has(proof) || state.paidTxs.has(proof),
      book: ({ payer, tx, proof }) => bookPayment({ payer, sku: TOKEN_VERDICT_SKU, tx, proof }),
      ledgerHead: () => state.chainHeadHash,
      tapeStatus,
      staleBody: (freshness) => staleTapeBody(freshness, { kind: TOKEN_VERDICT_SKU }),
      retryAfterSeconds: STALE_TAPE_RETRY_AFTER_SECONDS,
    })).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'token verdict error', charged: false });
    });
    return;
  }
  if (url.pathname === '/api/x402/discovery') {
    if (legacyRoutesClosed(alphaShopReady(), ALL_TIERS)) {
      send(res, 410, { error: 'alpha_live', pay: signalResourceUrl() });
      return;
    }
    handlePaid(req, res, url, 'discovery', { coinbase: true, resourceUrl: discoveryResourceUrl(), payResource: discoveryResourceUrl() });
    return;
  }
  if (url.pathname === '/api/x402/pass') {
    if (legacyRoutesClosed(alphaShopReady(), ALL_TIERS)) {
      send(res, 410, { error: 'alpha_live', pay: signalResourceUrl() });
      return;
    }
    // CFA-953: while stale, a request carrying a new payment payload gets the
    // stale 503 (charged:false) here too, before the pass_active 410. A bare
    // already-confirmed tx keeps its existing behaviour.
    if (staleTapeRefusal(res, { kind: 'pass', ...paidRequestParts(req, url) })) return;
    if (shopPassActive(state.passes)) {
      let passUntil = 0;
      for (const row of Object.values(state.passes || {})) {
        if (passIsActive(row) && Number(row.until) > passUntil) passUntil = Number(row.until);
      }
      send(res, 410, { error: 'pass_active', passUntil: passUntil || null });
      return;
    }
    if (passUnsold(state.revenue)) {
      const target = coinbaseRedirectUrl();
      if (target && target !== passResourceUrl()) {
        res.writeHead(307, { Location: target, 'cache-control': 'no-store' });
        res.end();
        return;
      }
    }
    handlePaid(req, res, url, 'pass', { coinbase: true, resourceUrl: passResourceUrl(), payResource: passResourceUrl() });
    return;
  }
  if (url.pathname === '/api/toggle' && req.method === 'POST') {
    // Pausing is an operator action: same loopback-only guard as the other
    // admin routes, so a request through the public tunnel cannot flip it.
    if (!payerCoverVisible(req.headers)) {
      send(res, 403, { error: 'loopback only' });
      return;
    }
    if (!state.chainVerified) {
      send(res, 409, { paused: true, reason: 'chain broken' });
      return;
    }
    state.paused = !state.paused;
    saveBook();
    send(res, 200, { paused: state.paused });
    return;
  }
  if (isAgentCardPath(url.pathname)) {
    const freshness = tapeStatus();
    send(res, 200, signalAgentCard({
      publicUrl: publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`,
      hasSetup: alphaShopReady(),
      shopReady: alphaShopReady(),
      revenue: state.revenue,
      passActive: shopPassActive(state.passes),
      stale: freshness.stale,
      allTiers: ALL_TIERS,
      version: CONFIG.VERSION,
    }), DISCOVERY_CORS_HEADERS);
    return;
  }
  if (isSignalMcpDocPath(url.pathname)) {
    send(res, 200, SIGNAL_MCP_SERVER_JSON, DISCOVERY_CORS_HEADERS);
    return;
  }
  if (isSignalMcpPath(url.pathname)) {
    const publicUrl = publicBaseUrl() || `http://${CONFIG.HOST}:${CONFIG.PORT}`;
    const freshness = tapeStatus();
    const mcpCtx = {
      publicUrl,
      hasSetup: alphaShopReady(),
      shopReady: alphaShopReady(),
      revenue: state.revenue,
      passActive: shopPassActive(state.passes),
      stale: freshness.stale,
      allTiers: ALL_TIERS,
      requestPassProof: (proofHeader, resourceUrl) => requestPassProof(proofHeader, resourceUrl, Date.now(), clientIp(req)),
      serveVerifiedPass,
      encodePaymentRequired,
      paymentDocument({ kind, resourceUrl, error }) {
        const signalAsPass = signalChargesPass(kind, state.revenue);
        const hasSetup = kind === 'signal' && !signalAsPass && signalAlphaOpen(alphaShopReady(), state.revenue);
        const passShop = (kind === 'pass' || signalAsPass) && !shopPassActive(state.passes);
        const doc = paymentRequiredDocument({
          resourceUrl,
          payTo: CONFIG.X402_RECEIVER,
          error,
          lastRejection: rejectionPreview(state.lastRejection),
          hasSetup,
          kind,
          revenue: state.revenue,
          live: pricedLiveCard(),
          publicUrl,
          tape: state.passedTape,
          lastClear: state.lastClear,
          passShop,
          limits: { decisions: state.decisions, soldUntil: state.soldUntil },
          allTiers: ALL_TIERS,
          shopReady: alphaShopReady(),
        });
        return {
          ...doc,
          passAccess: {
            challenge: `${publicUrl}${PASS_CHALLENGE_PATH}`,
            header: PASS_PROOF_HEADER,
            instruction: PASS_ACCESS_INSTRUCTION,
          },
        };
      },
    };
    Promise.resolve(handleSignalMcp(req, res, url, mcpCtx, { send, readBody })).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'mcp error' });
    });
    return;
  }
  if (url.pathname === '/favicon.ico') {
    res.writeHead(200, { 'content-type': 'image/x-icon', 'content-length': FAVICON_ICO.length, 'cache-control': 'public, max-age=86400' });
    res.end(req.method === 'HEAD' ? undefined : FAVICON_ICO);
    return;
  }
  if (url.pathname === '/rss.xml') {
    const base = publicBaseUrl() || 'https://signal.authichain.com';
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>AuthiChain Signal</title>
    <link>${base}/</link>
    <description>Base launchpad paper-tape JSON via x402. Paper signal only; not financial advice.</description>
    <atom:link href="${base}/rss.xml" rel="self" type="application/rss+xml" />
    <item>
      <title>AuthiChain Signal x402 Catalog</title>
      <link>${base}/.well-known/x402</link>
      <guid isPermaLink="true">${base}/.well-known/x402</guid>
      <description>Live x402 resource catalog for discovery, signal, pass, and token-verdict endpoints.</description>
    </item>
    <item>
      <title>AuthiChain Signal A2A Agent Card</title>
      <link>${base}/.well-known/agent-card.json</link>
      <guid isPermaLink="true">${base}/.well-known/agent-card.json</guid>
      <description>A2A 1.0 agent card with x402 Base payment security requirements.</description>
    </item>
  </channel>
</rss>
`;
    res.writeHead(200, { ...DISCOVERY_CORS_HEADERS, 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=3600' });
    res.end(req.method === 'HEAD' ? undefined : xml);
    return;
  }
  if (url.pathname === '/sitemap.xml') {
    res.writeHead(200, {...DISCOVERY_CORS_HEADERS,  'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' });
    res.end(sitemapXml(publicBaseUrl() || 'https://signal.authichain.com'));
    return;
  }
  if (url.pathname === '/robots.txt') {
    res.writeHead(200, { ...DISCOVERY_CORS_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' });
    res.end(robotsTxt(publicBaseUrl() || 'https://signal.authichain.com'));
    return;
  }
  if (!isTerminalPath(url.pathname)) {
    send(res, 404, notFoundBody(url.pathname));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(liveTerminalHtml(HTML, alphaShopReady(), { allTiers: ALL_TIERS, passSold: !passUnsold(state.revenue) }));
}

const server = http.createServer(handleRequest);

server.on('error', (error) => {
  const why = `${error.code || 'ERR'} ${error.message}`;
  console.error(`server error: ${why}`);
  state.agents.SCANNER.lastAction = `retry: ${why.slice(0, 40)}`;
  if (error.code === 'EADDRINUSE') process.exit(1);
});

if (!fs.existsSync(CONFIG.LOG_FILE)) {
  fs.writeFileSync(CONFIG.LOG_FILE, `=== AGENTZ ${CONFIG.VERSION} ${new Date().toISOString()} ===\n`, 'utf8');
}

try {
  assertCheckoutInvariants();
} catch (error) {
  console.error(`checkout invariant: ${error.message}`);
  process.exit(1);
}

server.listen(CONFIG.PORT, CONFIG.HOST, () => {
  if (state.chainVerified) {
    logDecision('BOOT', SIGNAL_SERVICE_NAME, `paper terminal ${CONFIG.VERSION}`, 'chain resumed', { receipts: state.chainCount });
    saveBook();
  }
  const payNote = receiver.substituted ? ' (burn/unset address replaced)' : '';
  console.log('');
  console.log('=============================================================');
  console.log(` AGENTZ SOVEREIGN ${CONFIG.VERSION}  paper, no broadcast`);
  console.log(` Web terminal     : http://${CONFIG.HOST}:${CONFIG.PORT}`);
  console.log(` SHA-256 verify   : http://${CONFIG.HOST}:${CONFIG.PORT}/api/verify`);
  console.log(` x402 health      : http://${CONFIG.HOST}:${CONFIG.PORT}/api/x402/health`);
  console.log(` x402 signal      : http://${CONFIG.HOST}:${CONFIG.PORT}/api/x402/signal`);
  console.log(` x402 discovery   : http://${CONFIG.HOST}:${CONFIG.PORT}/api/x402/discovery`);
  console.log(` x402 pass        : http://${CONFIG.HOST}:${CONFIG.PORT}/api/x402/pass`);
  console.log(` x402 catalog     : http://${CONFIG.HOST}:${CONFIG.PORT}/.well-known/x402`);
  console.log(` x402 payTo       : ${CONFIG.X402_RECEIVER}${payNote}`);
  console.log(` Chain            : ${state.chainVerified ? `${state.chainCount} receipts` : `BROKEN at #${chain.brokenAt}`}`);
  console.log('=============================================================');
  console.log('');
  writeCoinbaseChallenge();
  refreshLastPayerCover().catch(() => {});
  setInterval(() => { refreshLastPayerCover().catch(() => {}); }, 60_000);
  tick();
  setInterval(tick, CONFIG.POLL_INTERVAL_MS);
  maybeRefreshBazaar();
});

const BAZAAR_REFRESH_MS = 60_000;
let lastBazaarRefresh = 0;
let bazaarRefreshInflight = false;
function maybeRefreshBazaar() {
  if (bazaarRefreshInflight || Date.now() - lastBazaarRefresh < BAZAAR_REFRESH_MS) return;
  lastBazaarRefresh = Date.now();
  bazaarRefreshInflight = true;
  refreshBazaarListing().catch(() => {}).finally(() => { bazaarRefreshInflight = false; });
}

let ticking = false;
let lastRpcRetryLog = 0;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    maybeRefreshBazaar();
    await runPipeline();
  } catch (error) {
    state.agents.SCANNER.lastAction = `retry: ${oneLine(error.message).slice(0, 40)}`;
  } finally {
    ticking = false;
  }
}

function shutdown() {
  try { saveBook(); } catch { /* keep shutdown going */ }
  try { paidLedger.close(); } catch { /* keep shutdown going */ }
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (error) => {
  const why = oneLine(error?.message || error).slice(0, 80);
  console.error(`unhandledRejection: ${why}`);
  state.agents.SCANNER.lastAction = `retry: ${why.slice(0, 40)}`;
});
process.on('uncaughtException', (error) => {
  const why = oneLine(error?.message || error).slice(0, 80);
  console.error(`uncaughtException: ${why}`);
  state.agents.SCANNER.lastAction = `retry: ${why.slice(0, 40)}`;
  try { saveBook(); } catch { /* last resort */ }
});
