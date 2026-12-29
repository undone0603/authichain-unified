import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify as verifySignature } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendReceipt, readChain, verifyLines } from '../src/ledger.mjs';
import { extractEip1167, judgeBytecode, nextImplementation, walkBytecode } from '../src/bytecode.mjs';
import { scaleForLiquidity, sizePosition } from '../src/kelly.mjs';
import {
  assessUsdcPayment,
  decodePaymentHeader,
  DISCOVERY_AMOUNT,
  encodePaymentRequired,
  extractPaymentTx,
  facilitatorBody,
  looksLikePaymentPayload,
  matchRequirements,
  offeredRequirements,
  paymentFingerprint,
  attachCatalogDeclaration,
  bazaarHostPolicy,
  parseExtensionResponses,
  paymentHealth,
  paymentRequiredDocument,
  paymentRequirements,
  passCheckoutCard,
  coinbaseChallengeDoc,
  coinbasePrimaryKind,
  passUnsold,
  liveForPass,
  attachCoinbaseMeta,
  withX402Pay,
  COINBASE_X402_PORTFOLIO,
  COINBASE_X402_USDC_ACCOUNT,
  listingProbeStale,
  needsBazaarIndex,
  skipIdleSignalIndex,
  attachAgentToolsVerify,
  agentToolsVerifyFromClaim,
  sarnaiDiscoveryBoardToken,
  agentBazaarWant,
  agentBazaarNeedsSubmit,
  agentBazaarSubmitAllowed,
  AGENT_BAZAAR_COOLDOWN_MS,
  x402LensWant,
  x402LensNeedsProbe,
  x402LensProbeId,
  x402LensResourceWants,
  checkoutHoldOpen,
  alphaReadyCard,
  canonicalPayUrl,
  resourceKindFromUrl,
  tillFromRevenue,
  wellKnownCatalog,
  readSettleResult,
  readVerifyResult,
  skuForAmount,
  PASS_AMOUNT,
  PASS_TTL_MS,
  passIsActive,
  grantPassRecord,
  consumePassAlpha,
  payerFromReceipt,
  recordRevenue,
  revenueFromReceipts,
  revenueSummary,
  TRANSFER_TOPIC,
  USDC_AMOUNT,
  coinbaseAction,
  coinbasePayResource,
  payerCover,
  assertCheckoutInvariants,
  shopProbeStatus,
  evaluateLiveShop,
  originHealthyDespiteSearch,
  publicRevenueSummary,
  publicOffer,
  bazaarExtension,
  checkoutNextAction,
  compactPaymentRequired,
  allocationPolicy,
  agentLlmsTxt,
  advertisedFacilitator,
  agentOpenApi,
  publishedBazaarRow,
  stateLiveCard,
  checkoutOfferAlpha,
  operatingRecord,
  outsideDaySeries,
  outsideRevenue,
  redactPublicLog,
  payaiCredentials,
  payerCoverVisible,
  assignProbeStamp,
  evaluateBazaarSearch,
  signalSetupOpen,
  chooseCoinbaseAccept,
  PAY_TIMEOUT_SECONDS,
  paymentSuccessBody,
  isTransientFacilitator,
  buyerSettleReason,
  settlementRoute,
  checkoutPassOffer,
  liveTerminalHtml,
  txSettlementSku,
  indexSignalAmount,
  acceptForIndex,
  generatePayAIJwt,
  payaiAuthorizationHeader,
  nextFacilitatorUrl,
  facilitatorNeedsPayaiAuth,
  PAYAI_FACILITATOR_URL,
  XPAY_FACILITATOR_URL,
} from '../src/x402.mjs';
import {
  buyFlow,
  cheapFilter,
  rugScreen,
  pairAgeMinutes,
  clearSetupIfClosed,
  collectBaseTokens,
  collectGeckoBaseTokens,
  decisionKey,
  entryGate,
  estimateSlip,
  fromDexPair,
  IDLE_REJECTION,
  isHoneypotPrint,
  isLiveSetup,
  isMajor,
  signalForOpenTrade,
  mergeAddresses,
  rejectionPreview,
  chainedTickersFromChain,
  pickRejectionPrior,
  pickWatchCandidate,
  pickWatchRanked,
  pickStagedWatch,
  watchLpOutOfBand,
  isWatchEligible,
  passedTapeCards,
  tapeWithLiveWatch,
  tapeHeadCard,
  tapePreview,
  tapeUpgrade,
  isSoldWatch,
  isSoldMarked,
  watchUpgradeCard,
  passOfferCard,
  shouldKeepWatch,
  shouldReplaceWatch,
  holdClearedWatch,
  heldClearReady,
  shouldPromoteClear,
  holdBlocksSymbolChange,
  nextCheckoutHoldUntil,
  keepCheckoutEligible,
  CHECKOUT_HOLD_MS,
  SOLD_WATCH_TTL_MS,
  paperLosersFromChain,
  isPaperLoser,
  liveSkuCard,
  watchBytecodeSafe,
  watchInspectOk,
  watchIsFresh,
  shouldChainRejection,
  uniqueBestPairs,
  volumeSpike,
  pruneRejections,
  rememberRejection,
  seedRejectionsFromChain,
  symbolKey,
} from '../src/scanner.mjs';
import { exitSignal, firstMarkHolds, markToMarket, settle } from '../src/trade.mjs';

const limits = {
  MIN_LIQUIDITY_USD: 15000,
  LAUNCHPAD_MIN_LIQUIDITY_USD: 4000,
  WATCH_MAX_LP_USD: 50000,
  LAUNCHPAD_SLIPPAGE_CAP_PCT: 3.5,
  MIN_BUY_PRESSURE_PCT: 58,
  MIN_SPIKE: 1.5,
  SLIPPAGE_CAP_PCT: 2,
};

test('hash chain survives a second append and catches a flipped byte', () => {
  const file = path.join(os.tmpdir(), `agentz-chain-${Date.now()}.jsonl`);
  const first = { seq: 1, tag: 'BOOT', prevHash: '0'.repeat(64), n: 1 };
  const head = appendReceipt(file, first);
  const second = { seq: 2, tag: 'ENTER', prevHash: head, n: 2 };
  appendReceipt(file, second);
  const ok = readChain(file);
  assert.equal(ok.valid, true);
  assert.equal(ok.count, 2);
  assert.equal(ok.rows[1].prevHash, ok.rows[0].receiptHash);

  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  const tampered = JSON.parse(lines[1]);
  tampered.tag = 'EXIT';
  lines[1] = JSON.stringify(tampered);
  const bad = verifyLines(lines);
  assert.equal(bad.valid, false);
  assert.equal(bad.brokenAt, 2);
  fs.rmSync(file, { force: true });
});

test('bytecode walk ignores PUSH data and flags real opcodes and PUSH4 selectors', () => {
  assert.equal(walkBytecode('0x60ff00').selfdestruct, false);
  assert.equal(walkBytecode('0x6000ff').selfdestruct, true);
  assert.equal(walkBytecode('0x60f400').delegatecall, false);
  const buried = `0x7f${'11'.repeat(10)}fe575a87${'22'.repeat(18)}00`;
  assert.equal(walkBytecode(buried).hasBlacklist, false);
  assert.equal(judgeBytecode(`0x63fe575a87${'00'.repeat(30)}`).badge, 'BLACKLIST');
  assert.equal(judgeBytecode(`0x63fe575a876369fe0e2d${'00'.repeat(30)}`).badge, 'BLACKLIST_TRAP');
  assert.equal(judgeBytecode(`0x6000ff${'00'.repeat(40)}`).badge, 'SELFDESTRUCT');
  assert.equal(judgeBytecode(`0xf4${'00'.repeat(39)}`).safe, true);
  assert.match(judgeBytecode(`0xf4${'00'.repeat(39)}`).badge, /^PROXY/);
  assert.equal(judgeBytecode('0x6000ff').badge, 'EOA/EMPTY');
  const impl = '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453';
  const clone = `0x3d3d373d3d3d363d73${impl.slice(2)}5af43d82803e903d91602b57fd5bf3`;
  assert.equal(extractEip1167(clone), impl);
  assert.equal(nextImplementation({
    code: '0x',
    storage1967: `0x${'00'.repeat(12)}${impl.slice(2)}`,
  }), impl);
});

test('sizer uses half-Kelly, throttles a losing streak, and stops with no edge', () => {
  const kelly = sizePosition({
    wins: 6, losses: 4, grossWinPct: 111, grossLossPct: 24, consecutiveLosses: 0,
    equity: 100, minPct: 0.1, maxPct: 0.38, defaultPct: 0.28,
  });
  assert.equal(kelly.pct, 24);
  assert.equal(kelly.tradable, true);
  assert.match(kelly.formula, /^Half-Kelly/);

  const guarded = sizePosition({
    wins: 0, losses: 1, grossWinPct: 0, grossLossPct: 6, consecutiveLosses: 2,
    equity: 100, minPct: 0.1, maxPct: 0.38, defaultPct: 0.28,
  });
  assert.equal(guarded.pct, 14);
  assert.match(guarded.formula, /^DD-Guard/);

  const dead = sizePosition({
    wins: 1, losses: 9, grossWinPct: 10, grossLossPct: 90, consecutiveLosses: 3,
    equity: 100, minPct: 0.1, maxPct: 0.38, defaultPct: 0.28,
  });
  assert.equal(dead.tradable, false);
  assert.equal(dead.pct, 0);
  const scaled = scaleForLiquidity({ ...kelly, tradable: true }, 5000, 15000);
  assert.equal(scaled.pct, 8);
  assert.match(scaled.formula, /LP scale/);
});

test('scanner does not invent flow or a volume floor', () => {
  assert.equal(volumeSpike(0, 0), 0);
  assert.equal(buyFlow(undefined, undefined), 0);
  const pair = fromDexPair({
    pairAddress: '0xabc',
    baseToken: { symbol: 'weth', address: '0x1' },
    priceUsd: '1',
    liquidity: { usd: 50000 },
    volume: { m5: 0, h1: 120 },
    txns: {},
  });
  assert.equal(pair.symbol, '$WETH');
  assert.equal(pair.buyFlowPct, 0);
  assert.equal(pair.volSpike, 0);
  assert.equal(cheapFilter(pair, limits).pass, false);
  const live = {
    symbol: '$PEPE', priceUsd: 0.01, liquidityUsd: 40000, fdv: 100000, volSpike: 2.4, buyFlowPct: 70,
    sells: 12, m5Sells: 12, pairAgeMin: 720,
  };
  assert.equal(cheapFilter(live, limits).pass, true);
  const openPrint = fromDexPair({
    pairAddress: '0xabc',
    baseToken: { symbol: 'CLANK', address: '0x2222222222222222222222222222222222222222' },
    priceUsd: '1',
    liquidity: { usd: 8000 },
    volume: { m5: 12, h1: 12 },
    txns: { m5: { buys: 8, sells: 0 }, h1: { buys: 8, sells: 0 } },
  });
  assert.equal(openPrint.buyFlowPct, 100);
  assert.equal(openPrint.sells, 0);
  assert.equal(openPrint.m5Sells, 0);
  assert.equal(isHoneypotPrint(openPrint), false);
  assert.equal(cheapFilter({ ...openPrint, source: 'launchpad' }, limits).pass, false);
  // 100% buys with 1 sell: one-sided flow, rejected by the rug screen (was a pass before 2026-11-26)
  assert.equal(cheapFilter({ ...openPrint, source: 'launchpad', m5Sells: 1, liquidityUsd: 8000 }, limits).pass, false);
  assert.equal(isHoneypotPrint({ buyFlowPct: 97, trapBuyFlowPct: 97, sells: 4 }), true);
  assert.equal(entryGate({ ...live, volSpike: 1.1 }, estimateSlip(40000), limits).pass, false);
  assert.equal(entryGate(live, estimateSlip(40000), limits).pass, true);
  const micro = { ...live, source: 'launchpad', liquidityUsd: 5000, m5Sells: 6 };
  assert.equal(cheapFilter(micro, limits).pass, true);
  assert.equal(cheapFilter({ ...micro, m5Sells: 1, sells: 1 }, limits).pass, false); // sell-ability unproven
  assert.equal(cheapFilter({ ...micro, liquidityUsd: 2500 }, limits).pass, false);
  const thinSlip = estimateSlip(5000, 4000);
  assert.equal(entryGate({ ...micro, volSpike: 2.4, buyFlowPct: 70 }, thinSlip, limits).pass, thinSlip <= 3.5);
});

test('live x402 setup dies with the paper trade and does not survive a flat book', () => {
  const live = {
    symbol: '$1KTO10',
    tokenAddress: '0x9BA8C9be74902b36C88e1B949F595f7f67641155',
    pairAddress: '0xA3687C1063864a938D15Ec9De47ef07deAce50dC',
  };
  assert.equal(isLiveSetup(live), true);
  assert.equal(signalForOpenTrade(live, { symbol: '$1KTO10' }), live);
  assert.equal(signalForOpenTrade(live, null), null);
  const watch = { ...live, status: 'WATCH' };
  assert.equal(isLiveSetup(watch), true);
  assert.equal(signalForOpenTrade(watch, null).status, 'WATCH');
  assert.equal(watchIsFresh({ ...watch, timestamp: new Date().toISOString() }), true);
  assert.equal(watchIsFresh({ ...watch, timestamp: new Date(Date.now() - 16 * 60 * 1000).toISOString() }), false);
  assert.equal(clearSetupIfClosed(live, { symbol: '$1KTO10', tokenAddress: live.tokenAddress }), null);
  assert.equal(isLiveSetup(clearSetupIfClosed(live, { symbol: '$XCHAT', tokenAddress: '0xabc' })), true);
});

test('paper marks use the quoted price and settle the book', () => {
  const mark = markToMarket({ entryPrice: 1, sizeUsd: 28 }, 1.185);
  assert.equal(mark.pnlPct, 18.5);
  assert.equal(exitSignal(mark.pnlPct, { TAKE_PROFIT_PCT: 18.5, STOP_LOSS_PCT: -6 }).close, true);
  assert.equal(exitSignal(3, { TAKE_PROFIT_PCT: 18.5, STOP_LOSS_PCT: -6 }).close, false);
  assert.equal(markToMarket({ entryPrice: 1, sizeUsd: 28 }, 0), null);
  const closed = settle(
    { startBalance: 100, currentBalance: 100, wins: 0, losses: 0, grossWinPct: 0, grossLossPct: 0, lastCloseDelta: 0 },
    2, -6, -1.68,
  );
  assert.equal(closed.equity.currentBalance, 98.32);
  assert.equal(closed.equity.losses, 1);
  assert.equal(closed.consecutiveLosses, 3);
});

test('x402 challenge is v2 and a USDC transfer is checked on the receipt', () => {
  const doc = paymentRequiredDocument({
    resourceUrl: 'http://127.0.0.1:3099/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
  });
  assert.equal(doc.x402Version, 2);
  assert.equal(doc.accepts.length, 1);
  assert.equal(doc.accepts[0].amount, PASS_AMOUNT);
  assert.equal(doc.next, undefined);
  assert.equal(doc.accepts[0].network, 'eip155:8453');
  assert.equal(doc.till.payerCount, 0);
  const liveDoc = paymentRequiredDocument({
    resourceUrl: 'http://127.0.0.1:3099/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    revenue: { usdcIn: { pass: 100000 }, payers: {} },
  });
  assert.equal(liveDoc.accepts.length, 1);
  // Flat $0.01 quote (Dec 18 2026): pass sold + WATCH live, /signal charges 10000.
  assert.equal(liveDoc.accepts[0].amount, DISCOVERY_AMOUNT);
  const discoveryDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/discovery',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    kind: 'discovery',
  });
  assert.equal(discoveryDoc.hasSetup, false);
  assert.deepEqual(discoveryDoc.accepts.map((row) => row.amount), [DISCOVERY_AMOUNT]);
  const passDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    kind: 'pass',
  });
  assert.equal(resourceKindFromUrl('https://signal.authichain.com/api/x402/pass'), 'pass');
  assert.equal(passDoc.hasSetup, false);
  assert.deepEqual(passDoc.accepts.map((row) => row.amount), [PASS_AMOUNT]);
  assert.equal(passDoc.resource.tags.includes('pass'), true);
  const signalPass = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'signal',
    revenue: { usdcIn: { pass: 0 }, payers: {} },
    lastClear: { symbol: '$SPACEX', lp: 17014, bytecode: 'RPC OK 3.5KB' },
  });
  assert.equal(signalPass.accepts[0].amount, PASS_AMOUNT);
  assert.equal(signalPass.resource.url, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(signalPass.resource.tags.includes('pass'), false, 'signal tags stay stable and do not follow the sku');
  assert.equal(signalPass.resource.tags.includes('alpha'), false);
  const freshPass = { listed: true, lastProbe: { status: 'alive', httpStatus: 402, at: new Date().toISOString() } };
  const stalePass = { listed: true, lastProbe: { status: 'alive', httpStatus: 402, at: '2026-11-07T13:19:45.618Z' } };
  const freshSignal = { listed: true, lastProbe: { status: 'alive', httpStatus: 402, at: new Date().toISOString() } };
  assert.equal(canonicalPayUrl({
    signalUrl: 'https://signal.authichain.com/api/x402/signal',
    passUrl: 'https://signal.authichain.com/api/x402/pass',
    passListing: freshPass,
    signalListing: stalePass,
  }), 'https://signal.authichain.com/api/x402/pass');
  assert.equal(canonicalPayUrl({
    signalUrl: 'https://signal.authichain.com/api/x402/signal',
    passUrl: 'https://signal.authichain.com/api/x402/pass',
    passListing: stalePass,
    signalListing: freshSignal,
  }), 'https://signal.authichain.com/api/x402/signal');
  assert.equal(canonicalPayUrl({
    signalUrl: 'https://signal.authichain.com/api/x402/signal',
    passUrl: 'https://signal.authichain.com/api/x402/pass',
    passListing: stalePass,
    signalListing: stalePass,
  }), 'https://signal.authichain.com/api/x402/pass');
  assert.equal(needsBazaarIndex({ listed: true, alive: true }), false);
  assert.equal(needsBazaarIndex({ listed: true, alive: false }), true);
  assert.equal(needsBazaarIndex({ listed: false, alive: true }), true);
  assert.equal(needsBazaarIndex({ listed: true, alive: true, amount: '100000' }, { liveAmount: '50000', listedAmount: '100000' }), true);
  assert.equal(needsBazaarIndex({ listed: true, alive: true, amount: '50000' }, { liveAmount: '50000', listedAmount: '50000' }), false);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '10000', advertised: '10000' }), true);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '10000', advertised: '50000' }), false);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '10000', advertised: null }), true);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '50000', advertised: '50000' }), false);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/discovery', amount: '10000', advertised: '10000' }), false);
  assert.equal(agentToolsVerifyFromClaim({ claim_token: 'tok-a' }), 'tok-a');
  assert.equal(agentToolsVerifyFromClaim({ document: { agentToolsVerify: 'tok-b' }, claim_token: 'tok-a' }), 'tok-b');
  assert.equal(agentToolsVerifyFromClaim({}), '');
  assert.equal(sarnaiDiscoveryBoardToken({ token: 'adb-f6f594c17191f9954c9decdaecff8e63875ab8f4' }), 'adb-f6f594c17191f9954c9decdaecff8e63875ab8f4');
  assert.equal(sarnaiDiscoveryBoardToken({ file_content: 'adb-2a7731d730896acc0bd69f6fc99044cd9f995eb6' }), 'adb-2a7731d730896acc0bd69f6fc99044cd9f995eb6');
  assert.equal(sarnaiDiscoveryBoardToken({ token: 'nope' }), '');
  assert.equal(sarnaiDiscoveryBoardToken({}), '');
  assert.equal(attachAgentToolsVerify({ error: 'PAYMENT-SIGNATURE header is required' }, { kind: 'discovery', verify: 'tok-a' }).agentToolsVerify, 'tok-a');
  assert.equal(attachAgentToolsVerify({ error: 'x' }, { kind: 'signal', verify: 'tok-a' }).agentToolsVerify, undefined);
  assert.equal(attachAgentToolsVerify({ error: 'x' }, { kind: 'discovery', verify: '' }).agentToolsVerify, undefined);
  assert.deepEqual(agentBazaarWant({ publicBase: 'https://signal.authichain.com', hasSetup: true, signalAmount: '50000' }), {
    resource: 'https://signal.authichain.com/api/x402/signal',
    amount: '50000',
    serviceName: 'AuthiChain Signal',
  });
  assert.deepEqual(agentBazaarWant({ publicBase: 'https://signal.authichain.com/', hasSetup: false }), {
    resource: 'https://signal.authichain.com/api/x402/signal',
    amount: '100000',
    serviceName: 'AuthiChain Signal',
  });
  assert.equal(agentBazaarNeedsSubmit(null, { resource: 'https://signal.authichain.com/api/x402/signal', amount: '50000' }), true);
  assert.equal(agentBazaarNeedsSubmit([{
    resource: 'https://signal.authichain.com/api/x402/discovery',
    accepts: [{ amount: '10000' }],
    verified: true,
  }], { resource: 'https://signal.authichain.com/api/x402/signal', amount: '50000' }), true);
  assert.equal(agentBazaarNeedsSubmit([{
    resource: 'https://signal.authichain.com/api/x402/signal',
    accepts: [{ amount: '50000' }],
    verified: true,
  }], { resource: 'https://signal.authichain.com/api/x402/signal', amount: '50000' }), false);
  assert.equal(agentBazaarNeedsSubmit([{
    resource: 'https://signal.authichain.com/api/x402/signal',
    accepts: [{ amount: '50000' }],
    verified: false,
  }], { resource: 'https://signal.authichain.com/api/x402/signal', amount: '50000' }), true);
  assert.equal(AGENT_BAZAAR_COOLDOWN_MS, 3 * 60 * 1000);
  assert.equal(agentBazaarSubmitAllowed({}, { amount: '50000' }, 1_000), true);
  assert.equal(agentBazaarSubmitAllowed({ at: 0 }, { amount: '50000' }, 1_000), true);
  assert.equal(agentBazaarSubmitAllowed({
    at: 1_000,
    cooldownMs: AGENT_BAZAAR_COOLDOWN_MS,
  }, { amount: '50000' }, 1_000 + AGENT_BAZAAR_COOLDOWN_MS - 1), false);
  assert.equal(agentBazaarSubmitAllowed({
    at: 1_000,
    cooldownMs: AGENT_BAZAAR_COOLDOWN_MS,
  }, { amount: '50000' }, 1_000 + AGENT_BAZAAR_COOLDOWN_MS), true);
  assert.equal(agentBazaarSubmitAllowed({
    at: 1_000,
    cooldownMs: 15 * 60 * 1000,
    status: 429,
  }, { amount: '50000' }, 1_000 + AGENT_BAZAAR_COOLDOWN_MS), false);
  assert.equal(agentBazaarSubmitAllowed({
    at: 1_000,
    cooldownMs: 15 * 60 * 1000,
    status: 429,
  }, { amount: '50000' }, 1_000 + 15 * 60 * 1000), true);
  const lensWantLive = x402LensWant({ publicBase: 'https://signal.authichain.com', hasSetup: true, signalAmount: '50000' });
  assert.deepEqual(lensWantLive, {
    resource: 'https://signal.authichain.com/api/x402/signal',
    amount: '50000',
    serviceName: 'AuthiChain Signal',
  });
  assert.deepEqual(x402LensWant({ publicBase: 'https://signal.authichain.com/', hasSetup: false }), {
    resource: 'https://signal.authichain.com/api/x402/signal',
    amount: '100000',
    serviceName: 'AuthiChain Signal',
  });
  const lensServiceIdle = {
    status: 'active',
    warnings: [],
    resources: [{
      id: 'agentz-sovereign-signal-authichain-com:10f45fa393abeeeb5b21',
      url: 'https://signal.authichain.com/api/x402/signal',
      lastProbe: { ok: true, statusCode: 402 },
      paymentOptions: [{ amountAtomic: '10000' }],
    }],
  };
  assert.equal(x402LensNeedsProbe(lensServiceIdle, lensWantLive), true);
  assert.equal(x402LensNeedsProbe({
    ...lensServiceIdle,
    resources: [{
      ...lensServiceIdle.resources[0],
      paymentOptions: [{ amountAtomic: '50000' }],
    }],
  }, lensWantLive), false);
  assert.equal(x402LensNeedsProbe({ status: 'unreachable', warnings: [], resources: [] }, lensWantLive), true);
  assert.equal(x402LensProbeId(lensServiceIdle, lensWantLive), 'agentz-sovereign-signal-authichain-com:10f45fa393abeeeb5b21');
  assert.deepEqual(x402LensResourceWants({ publicBase: 'https://signal.authichain.com', hasSetup: true, signalAmount: '50000' }), [
    { resource: 'https://signal.authichain.com/api/x402/signal', amount: '50000', serviceName: 'AuthiChain Signal' },
  ]);
  assert.deepEqual(x402LensResourceWants({ publicBase: 'https://signal.authichain.com/', hasSetup: false }), [
    { resource: 'https://signal.authichain.com/api/x402/discovery', amount: '10000', serviceName: 'AuthiChain Signal' },
    { resource: 'https://signal.authichain.com/api/x402/signal', amount: '100000', serviceName: 'AuthiChain Signal' },
    { resource: 'https://signal.authichain.com/api/x402/pass', amount: '100000', serviceName: 'AuthiChain Signal' },
  ]);
  assert.equal(checkoutHoldOpen({ usdcIn: { pass: 0 } }, false), true);
  assert.equal(checkoutHoldOpen({ usdcIn: { pass: 100000 } }, true), true);
  assert.equal(checkoutHoldOpen({ usdcIn: { pass: 100000 } }, false), false);
  assert.equal(alphaReadyCard({ status: 'WATCH', bytecode: 'RPC OK 3.5KB', lp: 40000 }), true);
  assert.equal(alphaReadyCard({ status: 'WATCH', bytecode: 'IMPL RPC OK 18.1KB', lp: 58812 }), false);
  assert.equal(alphaReadyCard({ status: 'TAPE', bytecode: 'RPC OK 3.5KB', lp: 12000 }), false);
  assert.equal(listingProbeStale({ listed: true, lastProbe: { status: 'alive', httpStatus: 402, at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() } }), true);
  assert.equal(listingProbeStale({ listed: true, lastProbe: { status: 'alive', httpStatus: 402, at: new Date().toISOString() } }), false);
  assert.equal(listingProbeStale({ listed: true, liveAmount: '50000', lastProbe: { status: 'alive', httpStatus: 402, amount: '10000', at: new Date().toISOString() } }), true);
  assert.equal(listingProbeStale({ listed: true, liveAmount: '50000', lastProbe: { status: 'alive', httpStatus: 402, at: new Date().toISOString() } }), true);
  assert.equal(payerCoverVisible({ host: '127.0.0.1:3099' }), true);
  assert.equal(payerCoverVisible({ host: 'localhost:3099' }), true);
  assert.equal(payerCoverVisible({ host: '[::1]:3099' }), true);
  assert.equal(payerCoverVisible({ host: 'signal.authichain.com' }), false);
  assert.equal(payerCoverVisible({ host: '127.0.0.1:3099', 'cf-ray': 'abc', 'x-forwarded-for': '1.2.3.4' }), false);
  assert.equal(evaluateLiveShop({ version: '2.1.57-paper', pkg: '2.1.57', hasSetup: false, passActive: false, passStatus: 402, coinbaseLocation: 'https://signal.authichain.com/api/x402/discovery', signalHasCover: false, firstAmount: '10000' }), true);
  assert.equal(evaluateLiveShop({ version: '2.1.57-paper', pkg: '2.1.57', hasSetup: false, passActive: false, passStatus: 410, coinbaseLocation: 'https://signal.authichain.com/api/x402/signal', signalHasCover: false, firstAmount: '50000' }), false);
  const alphaShop = { version: '2.1.57-paper', pkg: '2.1.57', hasSetup: true, passActive: false, passStatus: 410, discoveryStatus: 410, previewStatus: 402, catalogCount: 3, coinbaseLocation: 'https://signal.authichain.com/api/x402/signal', signalHasCover: false, firstAmount: '10000', passSold: true };
  assert.equal(evaluateLiveShop(alphaShop), true); // flat $0.01 quote
  assert.equal(evaluateLiveShop({ ...alphaShop, discoveryStatus: 402 }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, passStatus: 402 }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, previewStatus: 200 }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, catalogCount: 2 }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, firstAmount: '50000' }), false); // flat $0.01 quote: 50000 is now the wrong amount
  assert.equal(evaluateLiveShop({ ...alphaShop, signalHasCover: true }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, signalNextSku: 'pass' }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, signalNextSku: null }), true);
  assert.equal(evaluateLiveShop({ ...alphaShop, statePassSku: 'pass' }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, statePassSku: null }), true);
  assert.equal(evaluateLiveShop({ ...alphaShop, healthClosedRevenue: true }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, statePayerLong: true }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, stateLogAddress: true }), false);
  assert.equal(evaluateLiveShop({ ...alphaShop, htmlClosedAds: true }), false);
  const seenProbe = new Map();
  const sharedAt = '2026-11-09T00:57:18.220Z';
  const first = assignProbeStamp(
    { lastProbe: { at: sharedAt, status: 'alive', httpStatus: 402 } },
    { path: '/api/x402/discovery', seenProbe, httpStatus: 402, amount: '10000', at: '2026-11-09T01:00:00.000Z' },
  );
  assert.equal(first.lastProbe.at, sharedAt);
  assert.equal(first.lastProbe.amount, undefined);
  assert.equal(first.shopProbe.at, '2026-11-09T01:00:00.000Z');
  assert.equal(first.shopProbe.amount, '10000');
  const second = assignProbeStamp(
    { lastProbe: { at: sharedAt, status: 'gone', httpStatus: 410 } },
    { path: '/api/x402/pass', seenProbe, httpStatus: 410, amount: null, at: '2026-11-09T01:00:05.000Z' },
  );
  assert.equal(second.sharedStamp, true);
  assert.equal(second.lastProbe.at, sharedAt);
  assert.equal(second.lastProbe.status, 'gone');
  assert.equal(second.shopProbe.at, '2026-11-09T01:00:05.000Z');
  assert.equal(second.shopProbe.amount, null);
  assert.equal(second.shopProbe.httpStatus, 410);
  const searchRows = [
    { resource: 'https://signal.authichain.com/api/x402/signal', accepts: [{ amount: '50000' }] },
    { resource: 'https://signal.authichain.com/api/x402/discovery', accepts: [{ amount: '10000' }] },
    { resource: 'https://signal.authichain.com/api/x402/pass', accepts: [{ amount: '100000' }] },
  ];
  const drift = evaluateBazaarSearch(searchRows, { hasSetup: true });
  assert.equal(drift.ok, false);
  assert.equal(drift.extra.length, 2);
  assert.deepEqual(drift.extra.map((row) => row.amount), ['10000', '100000']);
  assert.equal(evaluateBazaarSearch(searchRows, { hasSetup: false }).ok, true);
  assert.equal(originHealthyDespiteSearch(true, drift), true);
  assert.equal(originHealthyDespiteSearch(false, { ok: true, extra: [] }), false);
  const round = JSON.parse(Buffer.from(encodePaymentRequired(doc), 'base64').toString('utf8'));
  assert.equal(round.accepts[0].scheme, 'exact');
  assert.equal(round.till, undefined);
  assert.deepEqual(Object.keys(compactPaymentRequired(doc).extensions.bazaar).sort(), ['info', 'schema']);
  assert.deepEqual(Object.keys(bazaarExtension({ sku: 'alpha' }).bazaar).sort(), ['info', 'schema']);
  assert.equal(bazaarExtension({ sku: 'alpha', symbol: '$SPACEX' }).bazaar.info.output.example.signal.symbol, 'EXAMPLE');
  assert.equal(bazaarExtension({ sku: 'discovery' }).bazaar.info.output.example.signal.symbol, 'EXAMPLE');
  assert.equal(checkoutNextAction({ hasSetup: true }), 'acquire independent $0.05 WATCH buyers; hold surplus');
  assert.equal(checkoutNextAction({ hasSetup: false }), 'acquire independent $0.01 tape buyers; hold surplus');

  const payload = Buffer.from(JSON.stringify({ payload: { settlement: { transaction: `0x${'ab'.repeat(32)}` } } })).toString('base64');
  assert.equal(extractPaymentTx({ headerSignature: payload, headerTx: '', queryTx: '' }), `0x${'ab'.repeat(32)}`);
  assert.equal(extractPaymentTx({ headerSignature: Buffer.from('{}').toString('base64'), headerTx: 'paid', queryTx: '' }), null);

  const payTo = '0xc0d26735fd9e868eacc60400ef3171fa4161177f';
  const from = '0x1111111111111111111111111111111111111111';
  const receipt = {
    status: '0x1',
    blockNumber: '0x10',
    logs: [{
      address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      topics: [TRANSFER_TOPIC, `0x${from.slice(2).padStart(64, '0')}`, `0x${payTo.slice(2).padStart(64, '0')}`],
      data: `0x${(50000n).toString(16).padStart(64, '0')}`,
    }],
  };
  assert.equal(assessUsdcPayment({ receipt, latestBlock: '0x20', payTo }).ok, true);
  assert.equal(assessUsdcPayment({ receipt, latestBlock: '0x400', payTo }).reason, 'payment too old');
  assert.equal(assessUsdcPayment({ receipt: { ...receipt, status: '0x0' }, latestBlock: '0x20', payTo }).ok, false);
  const discReceipt = {
    ...receipt,
    logs: [{ ...receipt.logs[0], data: `0x${(10000n).toString(16).padStart(64, '0')}` }],
  };
  const discSettle = assessUsdcPayment({ receipt: discReceipt, latestBlock: '0x20', payTo, amount: 10000n });
  assert.equal(discSettle.ok, true);
  assert.equal(discSettle.from, from);
  assert.equal(discSettle.value, '10000');
  const unpaidBooks = { payers: {}, usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payments: 0 };
  assert.equal(outsideRevenue(unpaidBooks).payments, 0);
  assert.equal(outsideRevenue(unpaidBooks).usdcInTotal, 0);
  const afterFulfill = recordRevenue(unpaidBooks, { payer: from, sku: 'discovery' });
  assert.equal(outsideRevenue(afterFulfill).payerCount, 1);
  assert.equal(outsideRevenue(afterFulfill).payments, 1);
  assert.equal(outsideRevenue(afterFulfill).usdcInTotal, 10000);
  const houseOnly = recordRevenue({ payers: {}, usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payments: 0 }, {
    payer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
    sku: 'discovery',
  });
  assert.equal(outsideRevenue(houseOnly).payerCount, 0);
  assert.equal(outsideRevenue(houseOnly).usdcInTotal, 0);
  assert.equal(txSettlementSku({ kind: 'discovery', live: false, value: '10000' }).sku, 'discovery');
  // F-2: /signal sells the pass until one sells; tx there books only alpha, so
  // its 402 names PAYMENT-SIGNATURE only. The /pass URL keeps the tx rail.
  assert.equal(doc.fallback.header, 'PAYMENT-SIGNATURE');
  assert.equal(doc.extensions.fallback.query, null);
  const passUrlDoc = paymentRequiredDocument({
    resourceUrl: 'http://127.0.0.1:3099/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
  });
  assert.equal(passUrlDoc.fallback.header, 'X-Payment-Tx');
  assert.equal(passUrlDoc.extensions.fallback.query, 'tx');
});

test('wrapped majors are dropped before a pair is kept', () => {
  assert.equal(isMajor({ symbol: '$CBBTC' }), true);
  assert.equal(isMajor({ symbol: '$BASE' }), true);
  assert.equal(isMajor({ symbol: '$BTCB' }), true);
  assert.equal(isMajor({ symbol: '$AERO' }), true);
  assert.equal(isMajor({ symbol: '$VIRTUAL' }), true);
  assert.equal(isMajor({ symbol: '$AYB', tokenAddress: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf' }), true);
  assert.equal(isMajor({ symbol: '$AYB', tokenAddress: '0x940181a94A35A4569E4529A3CDfB74e38FD98631' }), true);
  assert.equal(isMajor({ symbol: '$AYB', tokenAddress: '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453' }), false);
  assert.equal(fromDexPair({ chainId: 'base', baseToken: { address: '0x1' }, priceUsd: '1' }).symbol, '');
  const tokens = collectBaseTokens([[
    { chainId: 'solana', tokenAddress: '0x1111111111111111111111111111111111111111' },
    { chainId: 'base', tokenAddress: '0x4200000000000000000000000000000000000006' },
    { chainId: 'base', tokenAddress: '0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453' },
    { chainId: 'base', tokenAddress: '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453' },
  ]]);
  assert.deepEqual(tokens, ['0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453']);
  const pairs = uniqueBestPairs([
    {
      chainId: 'base',
      pairAddress: '0xpairweth',
      baseToken: { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006' },
      priceUsd: '1',
      liquidity: { usd: 9e9 },
      volume: { m5: 10, h1: 10 },
      txns: { h1: { buys: 8, sells: 2 } },
    },
    {
      chainId: 'base',
      pairAddress: '0xpairayb-lo',
      baseToken: { symbol: 'AYB', address: '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453' },
      priceUsd: '1',
      liquidity: { usd: 4000 },
      volume: { m5: 10, h1: 10 },
      txns: { h1: { buys: 8, sells: 2 } },
    },
    {
      chainId: 'base',
      pairAddress: '0xpairayb-hi',
      baseToken: { symbol: 'AYB', address: '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453' },
      priceUsd: '1',
      liquidity: { usd: 40000 },
      volume: { m5: 10, h1: 10 },
      txns: { h1: { buys: 8, sells: 2 } },
    },
  ]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].pairAddress, '0xpairayb-hi');
  const unnamed = uniqueBestPairs([{
    chainId: 'base',
    pairAddress: '0xnoname',
    baseToken: { address: '0x2222222222222222222222222222222222222222' },
    priceUsd: '1',
    liquidity: { usd: 80000 },
  }]);
  assert.equal(unnamed.length, 0);
  const namedBase = uniqueBestPairs([{
    chainId: 'base',
    pairAddress: '0xbasepair',
    baseToken: { symbol: 'BASE', address: '0x3333333333333333333333333333333333333333' },
    priceUsd: '1',
    liquidity: { usd: 80000 },
    volume: { m5: 10, h1: 10 },
    txns: { h1: { buys: 8, sells: 2 } },
  }]);
  assert.equal(namedBase.length, 0);
  const sameTicker = uniqueBestPairs([
    {
      chainId: 'base',
      pairAddress: '0xcover-lo',
      baseToken: { symbol: 'COVERE', address: '0xb200000000000000000000127caad2d4e6b9ad94' },
      priceUsd: '1',
      liquidity: { usd: 4000 },
      volume: { m5: 10, h1: 10 },
      txns: { h1: { buys: 8, sells: 2 } },
    },
    {
      chainId: 'base',
      pairAddress: '0xcover-hi',
      baseToken: { symbol: 'COVERE', address: '0xb200000000000000000000f6385fa7d4de13f201' },
      priceUsd: '1',
      liquidity: { usd: 9000 },
      volume: { m5: 10, h1: 10 },
      txns: { h1: { buys: 8, sells: 2 } },
    },
  ]);
  assert.equal(sameTicker.length, 1);
  assert.equal(sameTicker[0].pairAddress, '0xcover-hi');
});

test('only the first rejection is chained; later skips stay off the book', () => {
  assert.equal(shouldChainRejection(undefined), true);
  assert.equal(shouldChainRejection({ result: 'skip' }), false);
  assert.equal(shouldChainRejection({ result: 'skip', logged: true }), false);
  assert.equal(shouldChainRejection({ result: 'skip', logged: false }), true);
  assert.equal(
    decisionKey({ tokenAddress: '0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453', pairAddress: '0xpair' }),
    '0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453',
  );
  assert.equal(symbolKey('$COVERE'), 'sym:COVERE');
  const shadowed = pickRejectionPrior({ result: 'filtered', logged: false }, { result: 'filtered', logged: true });
  assert.equal(shouldChainRejection(shadowed), false);
  const chained = chainedTickersFromChain([
    { tag: 'BOOT', symbol: 'AGENTZ' },
    { tag: 'FILTERED', symbol: '$ALICE' },
    { tag: 'FILTERED', symbol: '$NOTF' },
    { tag: 'ENTER', symbol: '$XCHAT' },
  ]);
  assert.equal(chained.has('sym:ALICE'), true);
  assert.equal(chained.has('sym:NOTF'), true);
  assert.equal(chained.has('sym:XCHAT'), false);
});

test('PAYMENT-SIGNATURE decodes and facilitator bodies round-trip', () => {
  const raw = { x402Version: 2, scheme: 'exact', payload: { signature: '0xsig', authorization: { nonce: '0xabc' } } };
  assert.equal(looksLikePaymentPayload(raw), true);
  assert.equal(looksLikePaymentPayload({ payload: { txHash: `0x${'ab'.repeat(32)}` } }), false);
  assert.deepEqual(decodePaymentHeader(JSON.stringify(raw)).payload.authorization, { nonce: '0xabc' });
  const b64 = Buffer.from(JSON.stringify(raw), 'utf8').toString('base64url');
  assert.equal(decodePaymentHeader(b64).x402Version, 2);
  assert.equal(paymentFingerprint(raw), '0xabc');
  const body = facilitatorBody(raw, { scheme: 'exact', network: 'eip155:8453' });
  assert.equal(body.x402Version, 2);
  assert.equal(body.paymentRequirements.scheme, 'exact');
  assert.equal(readVerifyResult({ isValid: true, payer: '0x1' }).ok, true);
  assert.equal(readVerifyResult({ isValid: false, invalidReason: 'expired' }).reason, 'expired');
  assert.equal(readSettleResult({ success: true, transaction: `0x${'cd'.repeat(32)}` }).ok, true);
  assert.equal(readSettleResult({ success: false, errorReason: 'insufficient_funds' }).ok, false);
});

test('idle book does not count as a payable setup and lastRejection ages out', () => {
  assert.equal(isLiveSetup(null), false);
  assert.equal(isLiveSetup({ status: 'SCANNING_FOR_NEXT_SETUP' }), false);
  assert.equal(isLiveSetup({ symbol: '$AYB', tokenAddress: '0x1', pairAddress: '0x2' }), true);
  const now = 1_700_000_000_000;
  assert.equal(rejectionPreview({ line: '$AYB · spike 0.66x', at: now - 60_000 }, now), '$AYB · spike 0.66x');
  assert.equal(rejectionPreview({ line: '$AYB · spike 0.66x', at: now - 16 * 60 * 1000 }, now), IDLE_REJECTION);
  assert.equal(rejectionPreview('$BASE · LP $2574 < $15k min', now), IDLE_REJECTION);
  const gecko = collectGeckoBaseTokens({
    data: [
      { relationships: { base_token: { data: { id: 'base_0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453' } } } },
      { relationships: { base_token: { data: { id: 'base_0x4200000000000000000000000000000000000006' } } } },
      { relationships: { base_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } } } },
    ],
  });
  assert.deepEqual(gecko, ['0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453']);
  assert.deepEqual(
    mergeAddresses(['0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453'], ['0xb96cfc6f81f85c58a1eccdd9ec2ad940e2cb8453']),
    ['0xB96CFc6f81F85c58a1eCcDd9eC2aD940E2cb8453'],
  );
  const idle = paymentRequiredDocument({
    resourceUrl: 'http://127.0.0.1:3099/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    error: 'NO_LIVE_SETUP',
    lastRejection: IDLE_REJECTION,
    hasSetup: false,
    retryAfter: 9,
  });
  assert.equal(idle.hasSetup, false);
  assert.equal(idle.retryAfter, 9);
  assert.equal(idle.extensions.bazaar.info.input.method, 'GET');
  assert.equal(bazaarHostPolicy('http://127.0.0.1:3099/api/x402/signal').reason, 'resource_host_loopback');
  assert.equal(bazaarHostPolicy('https://agentz.example.com/api/x402/signal').ok, true);
  assert.equal(bazaarHostPolicy('https://foo.trycloudflare.com/api/x402/signal').reason, 'resource_host_ephemeral');
  const health = paymentHealth({
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: false,
    lastRejection: IDLE_REJECTION,
    bind: '127.0.0.1:3099',
    version: '2.1.3-paper',
  });
  assert.equal(health.hasSetup, false);
  assert.equal(health.amount, DISCOVERY_AMOUNT);
  assert.match(health.charge, /X-Payment-Tx/);
  assert.match(health.charge, /10000/);
  assert.match(health.charge, /100000/);
  assert.equal(/50000/.test(health.charge), false);
  assert.equal(health.amounts.alpha, undefined);
  assert.equal(health.amounts.discovery, DISCOVERY_AMOUNT);
  assert.equal(health.amounts.pass, PASS_AMOUNT);
  assert.equal(skuForAmount('10000'), 'discovery');
  assert.equal(skuForAmount('50000'), 'alpha');
  assert.equal(skuForAmount('100000'), 'pass');
  assert.equal(PASS_TTL_MS, 60 * 60 * 1000);
  const watchPick = pickWatchCandidate([
    { symbol: '$SLOW', tokenAddress: '0x1111111111111111111111111111111111111111', pairAddress: '0xaaa', volSpike: 1.6, source: 'launchpad', liquidityUsd: 8000 },
    { symbol: '$FAST', tokenAddress: '0x2222222222222222222222222222222222222222', pairAddress: '0xbbb', volSpike: 4.2, source: 'launchpad', liquidityUsd: 12000 },
    { symbol: '$PAPER', tokenAddress: '0x3333333333333333333333333333333333333333', pairAddress: '0xddd', volSpike: 12, source: 'boost', liquidityUsd: 9053642 },
    { symbol: '$MEGA', tokenAddress: '0x4444444444444444444444444444444444444444', pairAddress: '0xeee', volSpike: 9, source: 'launchpad', liquidityUsd: 9_000_000 },
    { symbol: '$WETH', tokenAddress: '0x4200000000000000000000000000000000000006', pairAddress: '0xccc', volSpike: 99, source: 'launchpad', liquidityUsd: 9000 },
  ], limits);
  assert.equal(watchPick.symbol, '$FAST');
  assert.equal(isWatchEligible({ symbol: '$PAPER', tokenAddress: '0x3333333333333333333333333333333333333333', pairAddress: '0xddd', source: 'boost', liquidityUsd: 9053642 }, limits), false);
  assert.equal(pickWatchCandidate([{ symbol: '$PAPER', tokenAddress: '0x3333333333333333333333333333333333333333', pairAddress: '0xddd', volSpike: 12, source: 'boost', liquidityUsd: 9053642 }], limits), null);
  const clean = passedTapeCards([
    { symbol: '$KEEP', tokenAddress: '0x1111111111111111111111111111111111111111', pairAddress: '0xaaa', priceUsd: 1, liquidityUsd: 8000, volSpike: 2.4, buyFlowPct: 70, m5Sells: 2, source: 'launchpad', fdv: 20000 },
    { symbol: '$SIBYL', tokenAddress: '0x5555555555555555555555555555555555555555', pairAddress: '0xfff', priceUsd: 1, liquidityUsd: 9000, volSpike: 3.1, buyFlowPct: 80, m5Sells: 0, source: 'launchpad', fdv: 400000 },
    { symbol: '$DROP', tokenAddress: '0x2222222222222222222222222222222222222222', pairAddress: '0xbbb', priceUsd: 1, liquidityUsd: 8000000, volSpike: 0, buyFlowPct: 100, m5Sells: 0, source: 'launchpad', fdv: 20000, sells: 0 },
    { symbol: '$MEGA', tokenAddress: '0x4444444444444444444444444444444444444444', pairAddress: '0xeee', priceUsd: 1, liquidityUsd: 29_000_000, volSpike: 12, buyFlowPct: 70, m5Sells: 4, source: 'launchpad', fdv: 40_000_000 },
  ], limits);
  assert.deepEqual(clean.map((row) => row.symbol), ['$KEEP', '$SIBYL']);
  const sibyl = { symbol: '$SIBYL', tokenAddress: '0x5555555555555555555555555555555555555555', pairAddress: '0xfff', priceUsd: 1, liquidityUsd: 9000, volSpike: 3.1, buyFlowPct: 80, m5Sells: 0, source: 'launchpad', fdv: 400000 };
  assert.equal(cheapFilter(sibyl, limits).pass, false);
  assert.equal(isWatchEligible(sibyl, limits), true);
  assert.equal(pickWatchCandidate([sibyl], limits).symbol, '$SIBYL');
  assert.equal(watchBytecodeSafe('watch blocked: SELFDESTRUCT opcode in executable code'), false);
  assert.equal(watchBytecodeSafe('unverified minimal bytecode'), false);
  assert.equal(watchBytecodeSafe('PROXY 0.0KB'), false);
  assert.equal(watchBytecodeSafe('RPC OK 3.5KB'), true);
  assert.equal(watchInspectOk({ safe: false, action: 'fail', badge: 'SELFDESTRUCT', detail: 'SELFDESTRUCT opcode in executable code' }), false);
  assert.equal(watchInspectOk({ safe: true, action: 'pass', badge: 'PROXY 0.0KB' }), false);
  assert.equal(watchInspectOk({ safe: true, action: 'pass', badge: 'RPC OK 3.5KB' }), true);
  const ranked = pickWatchRanked([
    { symbol: '$SLOW', tokenAddress: '0x1111111111111111111111111111111111111111', pairAddress: '0xaaa', volSpike: 1.6, source: 'launchpad', liquidityUsd: 8000 },
    { symbol: '$FAST', tokenAddress: '0x2222222222222222222222222222222222222222', pairAddress: '0xbbb', volSpike: 4.2, source: 'launchpad', liquidityUsd: 12000 },
  ], limits);
  assert.deepEqual(ranked.map((row) => row.symbol), ['$FAST', '$SLOW']);
  const pinned = {
    status: 'WATCH',
    symbol: '$FAST',
    tokenAddress: '0x2222222222222222222222222222222222222222',
    pairAddress: '0xbbb',
    source: 'launchpad',
    lp: 12000,
    timestamp: new Date().toISOString(),
    bytecodeStatus: 'RPC OK 3.5KB',
  };
  assert.equal(shouldKeepWatch(pinned, limits), true);
  assert.equal(shouldKeepWatch({ ...pinned, bytecodeStatus: 'watch blocked: SELFDESTRUCT opcode in executable code' }, limits), false);
  assert.equal(shouldKeepWatch({ ...pinned, lp: 9_000_000 }, limits), false);
  const losers = paperLosersFromChain([
    { tag: 'EXIT', symbol: '$1KTO10', meta: { pnlPct: -100, pair: '0xA3687C1063864a938D15Ec9De47ef07deAce50dC', token: '0x5d1D9C557B0A2475C5B1E6DF2815E79F6e981deA' } },
    { tag: 'EXIT', symbol: '$XCHAT', meta: { pnlPct: 18.7, pair: '0xabc', token: '0xdef' } },
  ]);
  const loserWatch = { symbol: '$1KTO10', tokenAddress: '0x5d1D9C557B0A2475C5B1E6DF2815E79F6e981deA', pairAddress: '0xA3687C1063864a938D15Ec9De47ef07deAce50dC', source: 'launchpad', liquidityUsd: 19000, volSpike: 3.51 };
  assert.equal(isPaperLoser(loserWatch, losers), true);
  assert.equal(isWatchEligible(loserWatch, { ...limits, paperLosers: losers }), false);
  const treg = { symbol: '$TREG', tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', source: 'launchpad', liquidityUsd: 12000, volSpike: 12 };
  assert.equal(isWatchEligible(treg, { ...limits, paperLosers: losers }), true);
  assert.equal(shouldReplaceWatch({ ...pinned, volSpike: 3.51 }, { ...treg, volSpike: 6 }, limits), false);
  assert.equal(shouldReplaceWatch({ ...pinned, volSpike: 3.51 }, { ...treg, volSpike: 7.1 }, limits), true);
  assert.equal(shouldReplaceWatch({ ...pinned, volSpike: 2, bytecodeStatus: 'RPC deferred (sizer flat)' }, { ...treg, volSpike: 12 }, limits), true);
  assert.equal(shouldReplaceWatch({ ...pinned, volSpike: 12, bytecodeStatus: 'RPC deferred (sizer flat)' }, { ...treg, volSpike: 6 }, limits), false);
  assert.equal(holdClearedWatch(pinned, { holdCleared: true }), true);
  assert.equal(holdClearedWatch({ ...pinned, bytecodeStatus: 'watch blocked: SELFDESTRUCT opcode in executable code' }, { holdCleared: true, heldSymbol: '$FAST' }), false);
  assert.equal(holdClearedWatch({ ...pinned, bytecodeStatus: 'watch blocked: SELFDESTRUCT opcode in executable code' }, { holdCleared: true }), false);
  assert.equal(heldClearReady({ symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' }), true);
  assert.equal(heldClearReady({ symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB', at: new Date().toISOString() }), true);
  assert.equal(heldClearReady({ symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB', at: new Date(Date.now() - 20 * 60 * 1000).toISOString() }), false);
  assert.equal(heldClearReady({ symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' }, { soldUntil: { [symbolKey('$PEPKIN')]: Date.now() + 60_000 } }), false);
  assert.equal(heldClearReady({
    symbol: '$PEPKIN',
    lp: 12000,
    bytecode: 'RPC OK 3.5KB',
    tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    source: 'launchpad',
    eligible: false,
  }, limits), false);
  assert.equal(CHECKOUT_HOLD_MS, 60 * 60 * 1000);
  const future = Date.now() + 60_000;
  assert.equal(holdBlocksSymbolChange(future, '$TEVA', '$SPACEX'), true);
  assert.equal(holdBlocksSymbolChange(future, '$TEVA', '$TEVA'), false);
  assert.equal(holdBlocksSymbolChange(Date.now() - 1000, '$TEVA', '$SPACEX'), false);
  assert.equal(keepCheckoutEligible(true, { holdActive: false, badgeOk: true }), true);
  assert.equal(keepCheckoutEligible(false, { holdActive: true, badgeOk: true }), true);
  assert.equal(keepCheckoutEligible(false, { holdActive: true, badgeOk: false }), false);
  assert.equal(keepCheckoutEligible(false, { holdActive: false, badgeOk: true }), false);
  const armedAt = 1_700_000_000_000;
  assert.equal(nextCheckoutHoldUntil(armedAt + 10_000, armedAt), armedAt + 10_000);
  assert.equal(nextCheckoutHoldUntil(armedAt - 1, armedAt), armedAt + CHECKOUT_HOLD_MS);
  assert.equal(shouldPromoteClear(pinned, treg, { onTape: true, holdCleared: true }), false);
  assert.equal(shouldPromoteClear(pinned, treg, { onTape: false, holdCleared: true }), false);
  const rugged = { ...pinned, bytecodeStatus: 'watch blocked: SELFDESTRUCT opcode in executable code' };
  assert.equal(shouldPromoteClear(rugged, treg, { onTape: false, holdCleared: true }), true);
  assert.equal(shouldPromoteClear(rugged, treg, { onTape: false, holdCleared: true, checkoutHoldUntil: Date.now() + CHECKOUT_HOLD_MS }), false);
  assert.equal(shouldPromoteClear(rugged, treg, { onTape: false, holdCleared: true, checkoutHoldUntil: Date.now() - 1 }), true);
  assert.equal(heldClearReady({
    symbol: '$PEPKIN',
    lp: 9_000_000,
    bytecode: 'RPC OK 3.5KB',
    tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    source: 'launchpad',
  }, limits), false);
  assert.equal(shouldReplaceWatch({ ...pinned, volSpike: 3.51 }, { ...treg, volSpike: 7.1 }, { ...limits, holdCleared: true }), false);
  assert.equal(shouldReplaceWatch({ ...pinned, timestamp: new Date(Date.now() - 20 * 60 * 1000).toISOString(), volSpike: 3.51 }, { ...treg, volSpike: 7.1 }, { ...limits, holdCleared: true }), false);
  const liveCard = liveSkuCard({ status: 'WATCH', symbol: '$TREG', tokenAddress: treg.tokenAddress, pairAddress: treg.pairAddress, lp: 12000, bytecodeStatus: 'RPC OK 3.5KB' }, { publicUrl: 'https://signal.authichain.com' });
  assert.equal(liveCard.symbol, '$TREG');
  assert.equal(liveCard.amount, '50000');
  assert.equal(liveCard.sku, 'alpha');
  assert.equal(liveCard.pay, 'https://signal.authichain.com/api/x402/signal');
  const soldLimits = { ...limits, decisions: { [decisionKey(treg)]: { result: 'sold', at: Date.now() } } };
  assert.equal(isSoldWatch(treg, soldLimits.decisions), true);
  assert.equal(isWatchEligible(treg, soldLimits), false);
  const marked = { ...limits, soldUntil: { [symbolKey(treg.symbol)]: Date.now() + SOLD_WATCH_TTL_MS } };
  assert.equal(isSoldMarked(treg, marked.soldUntil), true);
  assert.equal(isWatchEligible(treg, marked), false);
  assert.equal(pickWatchRanked([treg], marked).length, 0);
  const taped = tapeWithLiveWatch([{ symbol: '$HALLUC', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }], { status: 'WATCH', symbol: '$TREG', tokenAddress: treg.tokenAddress, pairAddress: treg.pairAddress, lp: 12000, volSpike: 12, m5Sells: 3, source: 'launchpad' });
  assert.deepEqual(taped.map((row) => row.symbol), ['$TREG', '$HALLUC']);
  const tapeIdle = tapeWithLiveWatch([{ symbol: '$VELVET', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }], { status: 'TAPE', symbol: '$CHUBBY', lp: 15421 });
  assert.deepEqual(tapeIdle.map((row) => row.symbol), ['$CHUBBY', '$VELVET']);
  const granted = grantPassRecord(null, 1_700_000_000_000);
  assert.equal(granted.alphaCredits, 1);
  assert.equal(passIsActive(granted, 1_700_000_000_000 + 1000), true);
  const used = consumePassAlpha(granted, 1_700_000_000_000 + 1000);
  assert.equal(used.alphaCredits, 0);
  assert.equal(consumePassAlpha(used, 1_700_000_000_000 + 1000), null);
  const unpaidLive = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    live: liveCard,
    lastRejection: '$DRB · launchpad 0 m5 sells',
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} },
  });
  assert.equal(unpaidLive.accepts.length, 1);
  // Flat $0.01 quote (Dec 18 2026): pass sold + WATCH live, /signal charges 10000 and
  // the unpaid 402 no longer attaches the alpha print card.
  assert.equal(unpaidLive.accepts[0].amount, DISCOVERY_AMOUNT);
  assert.equal(unpaidLive.live?.x402?.amount === USDC_AMOUNT, false);
  // Flat $0.01 quote: the discovery-style 402 carries the last rejection.
  assert.equal(unpaidLive.lastRejection, '$DRB · launchpad 0 m5 sells');
  assert.equal(unpaidLive.next, undefined);
  assert.equal(String(unpaidLive.resource.description).includes('0.10 pass'), false);
  assert.equal(String(unpaidLive.resource.description).includes('$'+'TREG'), false, 'catalog text carries no tape symbol');
  assert.doesNotMatch(unpaidLive.resource.description, /0\.05 USDC|50000/);
  assert.match(unpaidLive.resource.description, /0\.01 USDC/);
  assert.equal(/50000|100000/.test(unpaidLive.fallback.instruction), false);
  assert.match(unpaidLive.fallback.instruction, /10000/);
  assert.equal(/ENTER/.test(unpaidLive.fallback.instruction), false);
  assert.equal(/50000|100000/.test(unpaidLive.extensions.fallback.instruction), false);
  // Flat $0.01 quote: no alpha print card (with its x402 block) on the unpaid /signal 402.
  assert.equal(unpaidLive.live?.x402, undefined);
  assert.equal(unpaidLive.alphaReady, false);
  assert.equal(unpaidLive.till.usdcInTotal, 0);
  assert.equal(unpaidLive.till.payerCount, 0);
  const heldSignal = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { discovery: 10000, alpha: 50000, pass: 0 }, payers: {} },
  });
  assert.equal(heldSignal.accepts.length, 1);
  assert.equal(heldSignal.accepts[0].amount, PASS_AMOUNT);
  assert.equal(heldSignal.hasSetup, false);
  assert.equal(heldSignal.next, undefined);
  assert.equal(heldSignal.alphaReady, true);
  assert.equal(heldSignal.resource.description.includes('$'+'TREG'), false, 'catalog text carries no tape symbol');
  assert.equal(heldSignal.resource.description.includes('A live WATCH is listed.'), true);
  const unpaidPass = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
  });
  assert.equal(unpaidPass.next, undefined);
  assert.equal(unpaidPass.accepts.length, 1);
  assert.equal(unpaidPass.accepts[0].amount, PASS_AMOUNT);
  assert.equal(unpaidPass.pass.alphaCredits, 1);
  assert.equal(unpaidPass.pass.includes.join(','), 'tape,alpha');
  assert.equal(unpaidPass.pass.x402.amount, PASS_AMOUNT);
  assert.equal(unpaidPass.live.symbol, '$TREG');
  assert.equal(unpaidPass.live.pay, undefined);
  assert.equal(unpaidPass.live.x402, undefined);
  assert.equal(unpaidPass.live.amount, undefined);
  assert.equal(unpaidPass.live.sku, undefined);
  const shopTape = [
    { symbol: '$SPACEX', lp: 19485, spike: 5.32, m5Sells: 4, source: 'launchpad' },
    { symbol: '$HYPE', lp: 6148, spike: 11.49, m5Sells: 3, source: 'launchpad' },
  ];
  const idlePass = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    publicUrl: 'https://signal.authichain.com',
    tape: shopTape,
  });
  assert.equal(idlePass.live.symbol, '$SPACEX');
  assert.equal(idlePass.live.lp, 19485);
  assert.equal(idlePass.live.pay, undefined);
  assert.equal(idlePass.live.amount, undefined);
  assert.equal(idlePass.tape[0].symbol, '$SPACEX');
  assert.equal(idlePass.tape[1].symbol, '$HYPE');
  assert.equal(idlePass.pass.tape[0].symbol, '$SPACEX');
  assert.equal(idlePass.live.status, 'TAPE');
  assert.equal(idlePass.upgrade.symbol, '$HYPE');
  assert.equal(idlePass.upgrade.spike, 11.49);
  assert.equal(tapeHeadCard(shopTape).symbol, '$SPACEX');
  assert.equal(tapePreview(shopTape).length, 2);
  assert.equal(tapeUpgrade(shopTape).symbol, '$HYPE');
  const deferredPass = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: { symbol: '$GM', lp: 7476, bytecode: 'RPC deferred (sizer flat)', status: 'WATCH' },
    tape: shopTape,
    publicUrl: 'https://signal.authichain.com',
  });
  assert.equal(deferredPass.live.status, 'TAPE');
  assert.equal(deferredPass.live.symbol, '$SPACEX');
  assert.equal(deferredPass.live.bytecode, undefined);
  assert.equal(deferredPass.upgrade.symbol, '$HYPE');
  assert.equal(deferredPass.alphaReady, false);
  assert.equal(/\$[A-Z0-9]{2,}/.test(deferredPass.resource.description), false, 'catalog text carries no tape symbol');
  const readyPass = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    lastClear: { symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' },
  });
  assert.equal(readyPass.alphaReady, true);
  assert.equal(readyPass.live.symbol, '$PEPKIN');
  assert.equal(readyPass.resource.description.includes('$'+'PEPKIN'), false, 'catalog text carries no tape symbol');
  assert.equal(readyPass.resource.description.includes('A live WATCH is listed.'), true);
  assert.equal(readyPass.lastClear.symbol, '$PEPKIN');
  const missedHold = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    lastClear: {
      symbol: '$PEPKIN',
      lp: 12000,
      bytecode: 'RPC OK 3.5KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
      eligible: false,
    },
  });
  assert.equal(missedHold.live.symbol, '$PEPKIN');
  assert.equal(missedHold.live.status, 'TAPE');
  assert.equal(missedHold.alphaReady, false);
  const pinnedSame = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    passShop: true,
    live: { symbol: '$SPACEX', lp: 18525, bytecode: 'RPC OK 3.5KB', status: 'WATCH' },
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { pass: 200000 } },
    lastClear: {
      symbol: '$SPACEX',
      lp: 18525,
      bytecode: 'RPC OK 3.5KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
      eligible: false,
    },
  });
  assert.equal(pinnedSame.live.symbol, '$SPACEX');
  assert.equal(pinnedSame.live.status, 'WATCH');
  assert.equal(pinnedSame.live.bytecode, 'RPC OK 3.5KB');
  assert.equal(pinnedSame.alphaReady, true);
  assert.equal(pinnedSame.resource.description.includes('$'+'SPACEX'), false, 'catalog text carries no tape symbol');
  assert.equal(pinnedSame.resource.description.includes('A live WATCH is listed.'), true);
  assert.equal(pinnedSame.action.action, 'coinbase_x402_pay');
  assert.equal(pinnedSame.action.amount, PASS_AMOUNT);
  assert.equal(pinnedSame.action.resource, 'https://signal.authichain.com/api/x402/pass');
  const deadHold = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    lastClear: {
      symbol: '$PEPKIN',
      lp: 9_000_000,
      bytecode: 'RPC OK 3.5KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
    },
  });
  assert.equal(deadHold.live.symbol, '$PEPKIN');
  assert.equal(deadHold.live.status, 'TAPE');
  assert.equal(deadHold.alphaReady, false);
  assert.equal(/\$[A-Z0-9]{2,}/.test(deadHold.resource.description), false, 'catalog text carries no tape symbol');
  const soldReady = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/pass',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'pass',
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { pass: 100000 } },
    lastClear: { symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' },
  });
  assert.equal(soldReady.live.symbol, '$TREG');
  const waiting = coinbaseAction({ alphaReady: false, payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f', resource: 'https://signal.authichain.com/api/x402/coinbase.json' });
  assert.equal(waiting.action, 'wait_rpc_ok');
  const bankedPass = coinbaseAction({ alphaReady: false, passShop: true, payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f', resource: 'https://signal.authichain.com/api/x402/pass', amount: PASS_AMOUNT });
  assert.equal(bankedPass.action, 'wait_rpc_ok');
  const paying = coinbaseAction({ alphaReady: true, payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f', resource: 'https://signal.authichain.com/api/x402/coinbase.json', amount: PASS_AMOUNT });
  assert.equal(paying.action, 'coinbase_x402_pay');
  assert.equal(paying.amount, PASS_AMOUNT);
  assert.equal(paying.payTo, '0xC0D26735fd9e868eacc60400ef3171Fa4161177f');
  assert.equal(unpaidPass.resource.description.includes('$'+'TREG'), false, 'catalog text carries no tape symbol');
  assert.equal(unpaidPass.resource.description.includes('A live WATCH is listed.'), true);
  const passCard = passOfferCard({ publicUrl: 'https://signal.authichain.com' });
  assert.equal(passCard.amount, '100000');
  assert.equal(passCard.pay, 'https://signal.authichain.com/api/x402/pass');
  assert.equal(passCard.sku, 'pass');
  assert.equal(passCard.alphaCredits, 1);
  assert.equal(passCard.note.includes('one live alpha'), true);
  const checkout = passCheckoutCard({ publicUrl: 'https://signal.authichain.com' });
  assert.equal(checkout.alphaCredits, 1);
  const unsoldRev = { usdcIn: { discovery: 10000, alpha: 50000, pass: 0 }, payers: {} };
  const soldPassRev = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
  assert.equal(passUnsold(unsoldRev), true);
  assert.equal(passUnsold(soldPassRev), false);
  assert.equal(coinbasePrimaryKind(unsoldRev, true), 'pass');
  assert.equal(coinbasePrimaryKind(unsoldRev, false), 'pass');
  assert.equal(coinbasePrimaryKind(soldPassRev, true), 'signal');
  assert.equal(coinbasePrimaryKind(soldPassRev, false), 'discovery');
  assert.equal(coinbasePayResource('https://signal.authichain.com', unsoldRev), 'https://signal.authichain.com/api/x402/pass');
  assert.equal(coinbasePayResource('https://signal.authichain.com', unsoldRev, { hasSetup: true }), 'https://signal.authichain.com/api/x402/signal');
  assert.equal(coinbasePayResource('https://signal.authichain.com', unsoldRev, { hasSetup: true, allTiers: true }), 'https://signal.authichain.com/api/x402/pass');
  assert.equal(coinbasePayResource('https://signal.authichain.com', soldPassRev), 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(coinbasePayResource('https://signal.authichain.com', soldPassRev, { passActive: true }), 'https://signal.authichain.com/api/x402/signal');
  assert.equal(coinbasePayResource('https://signal.authichain.com', soldPassRev, { passActive: false }), 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(coinbasePayResource('https://signal.authichain.com', soldPassRev, { passActive: false, hasSetup: true }), 'https://signal.authichain.com/api/x402/signal');
  const short = payerCover(20091n, 50000n);
  assert.equal(short.covers, false);
  assert.equal(short.shortfallAtomic, '29909');
  assert.equal(short.partial, false);
  assert.equal(payerCover(50000n, 50000n).covers, true);
  assert.equal(shopProbeStatus(402), 'alive');
  assert.equal(shopProbeStatus(410), 'closed');
  assert.doesNotThrow(() => assertCheckoutInvariants());
  assert.equal(signalSetupOpen(false, { symbol: '$TEVA', status: 'WATCH', bytecode: 'IMPL RPC OK 14.0KB', lp: 44319 }), true);
  assert.equal(signalSetupOpen(false, { symbol: '$TEVA', status: 'TAPE', lp: 44319 }), false);
  assert.equal(signalSetupOpen(true, null), true);
  const hourLive = { symbol: '$TEVA', status: 'WATCH', bytecode: 'IMPL RPC OK 14.0KB', lp: 44293 };
  const hourSignal = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'signal',
    hasSetup: true,
    live: hourLive,
    publicUrl: 'https://signal.authichain.com',
    revenue: soldPassRev,
  });
  // Flat $0.01 quote (Dec 18 2026).
  assert.equal(hourSignal.accepts[0].amount, DISCOVERY_AMOUNT);
  assert.equal(hourSignal.resource.description.includes('0.10 pass'), false);
  assert.equal(String(hourSignal.resource.description).includes('$'+'TEVA'), false, 'catalog text carries no tape symbol');
  assert.doesNotMatch(hourSignal.resource.description, /0\.05 USDC|50000/);
  assert.match(hourSignal.resource.description, /0\.01 USDC/);
  assert.equal(hourSignal.next, undefined);
  assert.equal(/ENTER/.test(hourSignal.fallback.instruction), false);
  assert.match(hourSignal.fallback.instruction, /Send 10000 \(discovery tape snapshot\)/);
  assert.equal(hourSignal.till.usdcInTotal, 0);
  assert.equal(hourSignal.till.payerCount, 0);
  const hourDiscovery = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/discovery',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'discovery',
    live: hourLive,
    publicUrl: 'https://signal.authichain.com',
    revenue: soldPassRev,
  });
  assert.equal(hourDiscovery.accepts[0].amount, DISCOVERY_AMOUNT);
  // Flat $0.01 quote (Dec 18 2026): the /signal next card follows the 10000 quote.
  assert.equal(hourDiscovery.next.sku, 'discovery');
  assert.equal(hourDiscovery.next.amount, DISCOVERY_AMOUNT);
  assert.equal(hourDiscovery.pass.sku, 'pass');
  assert.equal(hourDiscovery.pass.amount, PASS_AMOUNT);
  const coldSignal = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    kind: 'signal',
    hasSetup: false,
    live: { symbol: '$TEVA', lp: 44293, status: 'TAPE' },
    publicUrl: 'https://signal.authichain.com',
    revenue: soldPassRev,
  });
  assert.equal(coldSignal.accepts[0].amount, DISCOVERY_AMOUNT);
  assert.equal(coldSignal.live.symbol, '$TEVA');
  assert.equal(coldSignal.live.status, 'TAPE');
  assert.equal(/passed bytecode/i.test(coldSignal.resource.description), false);
  assert.match(coldSignal.resource.description, /AuthiChain Signal Base ranked launchpad tape/);
  assert.equal(/Head \$|\$TEVA/.test(coldSignal.resource.description), false, 'catalog text carries no tape symbol');
  assert.equal(coldSignal.extensions.settlement.transfer.header, 'X-Payment-Tx');
  assert.equal(coldSignal.extensions.settlement.signature, undefined);
  assert.equal(watchLpOutOfBand(44293), false);
  assert.equal(watchLpOutOfBand(51000), true);
  assert.equal(watchLpOutOfBand(3000), true);
  assert.equal(pickStagedWatch([
    { tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', symbol: '$TEVA' },
    { tokenAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', symbol: '$NEXT' },
  ], { tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }).symbol, '$NEXT');
  assert.equal(coinbasePayResource('https://signal.authichain.com', soldPassRev, { passActive: false, hasSetup: false }), 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(PAY_TIMEOUT_SECONDS, 180);
  assert.equal(paymentRequirements({ payTo: health.payTo }).maxTimeoutSeconds, 180);
  const mixed = [
    { amount: '100000' },
    { amount: '50000' },
    { amount: '10000' },
  ];
  assert.equal(chooseCoinbaseAccept(mixed, 'https://signal.authichain.com/api/x402/signal').amount, '50000');
  assert.equal(chooseCoinbaseAccept(mixed, 'https://signal.authichain.com/api/x402/pass').amount, '100000');
  const paidBody = paymentSuccessBody({ sku: 'alpha', tx: '0xabc', amount: USDC_AMOUNT, payer: '0x92dd23E0Ef520d30ED1FD10B93586E6188934AE7', verifiedLedgerHead: 'deadbeef' });
  assert.equal(paidBody.tx, '0xabc');
  assert.equal(paidBody.txHash, '0xabc');
  assert.equal(paidBody.amount, USDC_AMOUNT);
  assert.equal(isTransientFacilitator('facilitator unreachable (This operation was aborted)'), true);
  assert.equal(isTransientFacilitator('signal SKU is 10000'), false);
  assert.equal(isTransientFacilitator('free_tier_exhausted: add PAYAI_API_KEY'), false);
  assert.equal(isTransientFacilitator('facilitator credits exhausted'), false);
  assert.equal(buyerSettleReason('free_tier_exhausted: add PAYAI_API_KEY https://merchant.payai.network/top-up'), 'facilitator credits exhausted');
  assert.equal(nextFacilitatorUrl(PAYAI_FACILITATOR_URL, 'free_tier_exhausted'), XPAY_FACILITATOR_URL);
  assert.equal(nextFacilitatorUrl(`${PAYAI_FACILITATOR_URL}/`, 'facilitator credits exhausted'), XPAY_FACILITATOR_URL);
  assert.equal(nextFacilitatorUrl(PAYAI_FACILITATOR_URL, 'invalid nonce'), null);
  assert.equal(nextFacilitatorUrl(XPAY_FACILITATOR_URL, 'free_tier_exhausted'), null);
  assert.equal(nextFacilitatorUrl(PAYAI_FACILITATOR_URL, 'PAYAI_API_KEY required'), XPAY_FACILITATOR_URL);
  assert.equal(facilitatorNeedsPayaiAuth(PAYAI_FACILITATOR_URL), true);
  assert.equal(facilitatorNeedsPayaiAuth(XPAY_FACILITATOR_URL), false);
  assert.equal(facilitatorNeedsPayaiAuth('https://facilitator.xpay.sh/'), false);
  const openPay = settlementRoute('PAYMENT-SIGNATURE header is required', 'discovery');
  assert.equal(openPay.transfer.header, 'X-Payment-Tx');
  assert.match(openPay.transfer.instruction, /10000/);
  assert.equal(openPay.signature, undefined);
  const creditRoute = settlementRoute('facilitator credits exhausted', 'alpha');
  assert.equal(creditRoute.signature, 'unavailable');
  assert.equal(creditRoute.transfer.header, 'X-Payment-Tx');
  assert.match(creditRoute.transfer.instruction, /50000/);
  assert.equal(/10000|100000/.test(creditRoute.transfer.instruction), false);
  assert.equal(/ENTER/.test(creditRoute.transfer.instruction), false);
  assert.match(creditRoute.transfer.instruction, /WATCH alpha print/);
  const creditDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    error: 'facilitator credits exhausted',
    hasSetup: true,
    live: liveCard,
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} },
  });
  // Flat $0.01 quote (Dec 18 2026).
  assert.equal(creditDoc.accepts[0].amount, '10000');
  assert.equal(creditDoc.extensions.settlement.signature, 'unavailable');
  assert.equal(creditDoc.extensions.settlement.transfer.header, 'X-Payment-Tx');
  assert.equal(/50000|100000/.test(creditDoc.extensions.settlement.transfer.instruction), false);
  assert.match(creditDoc.extensions.settlement.transfer.instruction, /10000/);
  assert.equal(creditDoc.extensions.bazaar.info.output.example.sku, 'discovery');
  assert.equal(checkoutPassOffer(true, { sku: 'pass', amount: '100000' }), null);
  assert.equal(checkoutPassOffer(false, { sku: 'pass' }).sku, 'pass');
  const feedHtml = fs.readFileSync(new URL('../src/terminal.html', import.meta.url), 'utf8');
  // Redesigned terminal (2026-11-24): three x402 tier cards. Open/closed state comes from
  // /api/state at runtime (tiers[] or hasSetup), so the HTML itself carries all three endpoints
  // and never a preview link; there are no closed-shop ids left for liveTerminalHtml to strip.
  assert.equal(feedHtml.includes('/api/x402/signal?preview=1'), false);
  for (const p of ['/api/x402/discovery', '/api/x402/signal', '/api/x402/pass']) {
    assert.equal(feedHtml.includes(`data-pay href="${p}"`), true, p);
  }
  assert.equal(feedHtml.includes("fetch(API + '/api/toggle'"), false);
  assert.equal(/method:\s*'POST'/.test(feedHtml), false);
  // Alpha live with the tiers flag off: the 410 routes (discovery, pass) lose their links.
  const livePage = liveTerminalHtml(feedHtml, true);
  assert.equal(livePage.includes('/api/x402/discovery'), false);
  assert.equal(livePage.includes('/api/x402/pass'), false);
  assert.equal(livePage.includes('data-pay href="/api/x402/signal"'), true);
  assert.equal(liveTerminalHtml(feedHtml, true, { allTiers: true }), feedHtml);
  assert.equal(liveTerminalHtml(feedHtml, false), feedHtml);
  assert.equal(indexSignalAmount({ hasSetup: true, passSold: true }), '10000'); // flat $0.01 quote
  assert.equal(indexSignalAmount({ hasSetup: true, passSold: false }), '100000');
  assert.equal(indexSignalAmount({ hasSetup: false, passAtomic: 100000 }), '10000');
  assert.equal(acceptForIndex([{ amount: '50000' }, { amount: '10000' }], '100000'), null);
  assert.equal(acceptForIndex([{ amount: '50000' }, { amount: '10000' }], '50000').amount, '50000');
  const soldRev = { usdcIn: { pass: 100000 }, payers: {} };
  // Flat $0.01 quote (Dec 18 2026): live + pass sold books 10000; 50000 is refused.
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: '50000', revenue: soldRev }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: '10000', revenue: soldRev }).sku, 'discovery');
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: '100000', revenue: soldRev }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: '10000', revenue: soldRev }).sku, 'discovery');
  // F-5: idle + pass sold no longer books alpha from a 50000 transfer
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: '50000', revenue: soldRev }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: '100000', revenue: unsoldRev }).sku, 'pass');
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: '50000', revenue: unsoldRev }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: '100000', revenue: unsoldRev }).ok, false);
  assert.equal(txSettlementSku({ kind: 'pass', live: false, value: '100000' }).sku, 'pass');
  const passLive = liveForPass(liveCard);
  assert.equal(passLive.symbol, '$TREG');
  assert.equal(passLive.pay, undefined);
  assert.equal(passLive.amount, undefined);
  assert.equal(passLive.sku, undefined);
  const cb = coinbaseChallengeDoc({
    status: 402,
    sku: 'pass',
    accept: paymentRequirements({ payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f', amount: PASS_AMOUNT }),
    live: liveCard,
    next: withX402Pay(checkout, { payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f', resource: checkout.pay, sku: 'pass' }),
    resource: 'https://signal.authichain.com/api/x402/pass',
    payResource: 'https://signal.authichain.com/api/x402/pass',
    lastClear: { symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' },
    at: '2026-11-08T00:00:00.000Z',
  });
  assert.equal(cb.sku, 'pass');
  assert.equal(cb.portfolioId, COINBASE_X402_PORTFOLIO);
  assert.equal(cb.usdcAccountId, COINBASE_X402_USDC_ACCOUNT);
  assert.equal(cb.pay.amount, PASS_AMOUNT);
  assert.equal(cb.pay.pay_to, '0xC0D26735fd9e868eacc60400ef3171Fa4161177f');
  assert.equal(cb.accepts.length, 1);
  assert.equal(cb.accepts[0].amount, PASS_AMOUNT);
  assert.equal(cb.live.symbol, '$PEPKIN');
  assert.equal(cb.alphaReady, true);
  assert.equal(cb.resource.url, 'https://signal.authichain.com/api/x402/pass');
  assert.equal(cb.action.resource, 'https://signal.authichain.com/api/x402/pass');
  assert.equal(cb.live.pay, undefined);
  assert.equal(cb.live.amount, undefined);
  assert.equal(cb.pay.resource, 'https://signal.authichain.com/api/x402/pass');
  assert.equal(cb.next, undefined);
  const cbMeta = attachCoinbaseMeta(unpaidPass, { sku: 'pass' });
  assert.equal(cbMeta.sku, 'pass');
  assert.equal(cbMeta.pay.amount, PASS_AMOUNT);
  const upsell = watchUpgradeCard({
    status: 'WATCH',
    symbol: '$MINTCL',
    tokenAddress: '0x3333333333333333333333333333333333333333',
    pairAddress: '0xccc',
    volSpike: 8.06,
    lp: 7398,
    m5Sells: 9,
    bytecodeStatus: 'plain',
  }, { publicUrl: 'https://signal.authichain.com' });
  assert.equal(upsell.amount, '50000');
  assert.equal(upsell.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(upsell.symbol, '$MINTCL');
  const seededPay = revenueFromReceipts([
    { tag: 'PAYMENT', rightNote: '0.05 USDC', iso: '2026-11-07T04:52:52.979Z', meta: { tx: '0x1c2946e1e64a5ff244856496fcf39fdf395a510c7a6bfa6d4a80bac76b15fa55' } },
    { tag: 'PAYMENT', rightNote: '0.01 USDC', iso: '2026-11-07T05:30:27.317Z', meta: { sku: 'discovery', tx: '0x7e179809132eb0c3039f0dfaa64479a76ca54543bdda1a7fd848cb44265367f8' } },
  ]);
  assert.equal(payerFromReceipt({ meta: { tx: '0x7e179809132eb0c3039f0dfaa64479a76ca54543bdda1a7fd848cb44265367f8' } }), '0xd34ea7278e6bd48defe656bbe263aef11101469c');
  assert.equal(revenueSummary(seededPay).payerCount, 2);
  assert.equal(revenueSummary(seededPay).lastPayer, '0xd34ea7278e6bd48defe656bbe263aef11101469c');
  assert.equal(revenueSummary(seededPay).usdcIn.alpha, 50000);
  const idleOffer = offeredRequirements({ payTo: health.payTo, hasSetup: false });
  assert.deepEqual(idleOffer.map((row) => row.amount), [DISCOVERY_AMOUNT]);
  const liveOffer = offeredRequirements({ payTo: health.payTo, hasSetup: true });
  assert.deepEqual(liveOffer.map((row) => row.amount), [USDC_AMOUNT]);
  const discOffer = offeredRequirements({ payTo: health.payTo, hasSetup: true, kind: 'discovery' });
  assert.deepEqual(discOffer.map((row) => row.amount), [DISCOVERY_AMOUNT]);
  const passOffer = offeredRequirements({ payTo: health.payTo, hasSetup: true, kind: 'pass' });
  assert.deepEqual(passOffer.map((row) => row.amount), [PASS_AMOUNT]);
  const till = tillFromRevenue(seededPay);
  assert.equal(till.payerCount, 1);
  assert.equal(till.payments, 1);
  assert.equal(till.lastSku, 'discovery');
  assert.equal(till.lastPayer, '0xd34e…');
  assert.equal(till.usdcInTotal, 10000);
  const houseTill = tillFromRevenue({
    usdcIn: { discovery: 0, alpha: 500000, pass: 0 },
    lastPayer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
    payments: 10,
    payers: {
      '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7': { count: 10, usdcAtomic: 500000, lastSku: 'alpha', lastAt: 2 },
      '0xd34ea7278e6bd48defe656bbe263aef11101469c': { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: 1 },
    },
  }, { hasSetup: true });
  assert.equal(houseTill.payerCount, 1);
  assert.equal(houseTill.payments, 2);
  assert.equal(houseTill.usdcInTotal, 20000);
  assert.equal(houseTill.lastPayer, '0xd34e…');
  const booked = {
    usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 },
    lastPayer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
    payers: {
      '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7': { count: 1, usdcAtomic: 150000, lastSku: 'alpha', lastAt: 2 },
      '0xd34ea7278e6bd48defe656bbe263aef11101469c': { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: 1 },
    },
    payments: 3,
  };
  const pub = publicRevenueSummary(booked, { hasSetup: true });
  assert.equal(pub.lastPayer, '0x92dd…');
  assert.equal(pub.usdcIn.alpha, 50000);
  assert.equal(pub.usdcIn.discovery, undefined);
  assert.equal(pub.usdcIn.pass, undefined);
  assert.equal(pub.usdcInTotal, 50000);
  assert.equal(pub.payments, 1);
  const idlePub = publicRevenueSummary(booked, { hasSetup: false });
  assert.equal(idlePub.payerCount, 1);
  assert.equal(idlePub.payments, 2);
  assert.equal(idlePub.usdcInTotal, 20000);
  assert.equal(idlePub.lastPayer, '0xd34e…');
  assert.equal(idlePub.lastSku, 'discovery');
  assert.equal(idlePub.outside.usdcInTotal, 20000);
  assert.equal(idlePub.usdcIn, undefined);
  assert.equal(revenueSummary(booked).usdcIn.discovery, 10000);
  assert.equal(revenueSummary(booked).usdcIn.pass, 100000);
  const redacted = redactPublicLog({
    reason: 'from 0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
    rightNote: 'tx 0x1111111111111111111111111111111111111111',
  });
  assert.equal(/0x[0-9a-fA-F]{40}/.test(JSON.stringify(redacted)), false);
  assert.equal(redacted.reason, 'from 0x92dd…');
  const payaiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'payai-'));
  const payaiFile = path.join(payaiDir, '.env');
  const prevPayaiId = process.env.PAYAI_API_KEY_ID;
  const prevPayaiSecret = process.env.PAYAI_API_KEY_SECRET;
  delete process.env.PAYAI_API_KEY_ID;
  delete process.env.PAYAI_API_KEY_SECRET;
  try {
    fs.writeFileSync(payaiFile, 'X402_PAYER_KEY=do-not-read\nPAYAI_API_KEY_ID="id-from-file"\nPAYAI_API_KEY_SECRET=\'secret-from-file\'\n');
    const fromFile = payaiCredentials({ file: payaiFile });
    assert.equal(fromFile.keyId, 'id-from-file');
    assert.equal(fromFile.secret, 'secret-from-file');
    assert.equal(JSON.stringify(fromFile).includes('do-not-read'), false);
    process.env.PAYAI_API_KEY_ID = 'env-id';
    process.env.PAYAI_API_KEY_SECRET = 'env-secret';
    const prefer = payaiCredentials({ file: payaiFile });
    assert.equal(prefer.keyId, 'env-id');
    assert.equal(prefer.secret, 'env-secret');
    assert.equal(payaiCredentials({ file: payaiFile, keyId: '', secret: 'x' }), null);
    delete process.env.PAYAI_API_KEY_ID;
    delete process.env.PAYAI_API_KEY_SECRET;
    assert.equal(payaiCredentials({ file: path.join(payaiDir, 'missing.env') }), null);
    fs.writeFileSync(payaiFile, 'X402_PAYER_KEY=do-not-read\n');
    assert.equal(payaiCredentials({ file: payaiFile }), null);
  } finally {
    if (prevPayaiId === undefined) delete process.env.PAYAI_API_KEY_ID;
    else process.env.PAYAI_API_KEY_ID = prevPayaiId;
    if (prevPayaiSecret === undefined) delete process.env.PAYAI_API_KEY_SECRET;
    else process.env.PAYAI_API_KEY_SECRET = prevPayaiSecret;
    fs.rmSync(payaiDir, { recursive: true, force: true });
  }
  const catalog = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: true,
    live: liveCard,
    revenue: unsoldRev,
  });
  // Alpha live, first pass unsold, tiers flag off: /discovery and /pass answer 410, but
  // stay listed (closed). /signal is priced at what that URL charges (the pass, 100000).
  const catalogSignal = catalog.resources.find((r) => r.url.endsWith('/api/x402/signal'));
  const catalogDiscovery = catalog.resources.find((r) => r.url.endsWith('/api/x402/discovery'));
  const catalogPass = catalog.resources.find((r) => r.url.endsWith('/api/x402/pass'));
  assert.equal(catalog.resources.length, 3);
  assert.equal(catalogSignal.amount, PASS_AMOUNT);
  assert.equal(catalogSignal.accepts.length, 1);
  assert.equal(catalogSignal.accepts[0].amount, PASS_AMOUNT);
  assert.equal(catalogSignal.alphaCredits, 1);
  assert.equal(catalogSignal.description.includes('$'+'TREG'), false, 'catalog text carries no tape symbol');
  assert.equal(catalogSignal.description.includes('A live WATCH is listed.'), true);
  assert.equal(catalogSignal.alphaReady, true);
  assert.equal(catalogSignal.live.symbol, '$TREG');
  assert.equal(catalogSignal.live.pay, undefined);
  assert.equal(catalogSignal.live.amount, undefined);
  assert.equal(catalogDiscovery.open, false);
  assert.equal(catalogDiscovery.closedReason, 'alpha_live');
  assert.equal(catalogPass.open, false);
  assert.equal(catalogPass.closedReason, 'alpha_live');
  assert.equal(catalog.payTo, health.payTo);
  const idleCatalog = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: false,
    revenue: unsoldRev,
    tape: shopTape,
  });
  assert.equal(idleCatalog.resources.length, 3);
  const idlePassRow = idleCatalog.resources.find((r) => r.url.endsWith('/api/x402/pass'));
  assert.equal(idlePassRow.live.symbol, '$SPACEX');
  assert.equal(idlePassRow.live.amount, undefined);
  assert.equal(idlePassRow.tape[0].symbol, '$SPACEX');
  assert.equal(idleCatalog.live.symbol, '$SPACEX');
  assert.equal(idleCatalog.live.status, 'TAPE');
  assert.equal(idleCatalog.live.pay, undefined);
  assert.equal(idlePassRow.upgrade.symbol, '$HYPE');
  const heldCatalog = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: true,
    live: { symbol: '$GM', lp: 7476, bytecode: 'RPC deferred (sizer flat)', status: 'WATCH' },
    revenue: unsoldRev,
    tape: shopTape,
    lastClear: { symbol: '$PEPKIN', lp: 12000, bytecode: 'RPC OK 3.5KB' },
  });
  const heldCatalogSignal = heldCatalog.resources.find((r) => r.url.endsWith('/api/x402/signal'));
  assert.equal(heldCatalogSignal.live.symbol, '$PEPKIN');
  assert.equal(heldCatalogSignal.live.status, 'WATCH');
  assert.equal(heldCatalogSignal.alphaReady, true);
  assert.equal(catalog.live.symbol, '$TREG');
  assert.equal(catalog.live.pay, undefined);
  assert.equal(catalog.live.x402, undefined);
  assert.equal(catalog.next.sku, 'pass');
  assert.equal(catalog.next.amount, PASS_AMOUNT);
  assert.equal(catalog.next.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(catalog.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(catalog.next.alphaCredits, 1);
  const catalogSold = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: true,
    live: liveCard,
    revenue: soldPassRev,
    passActive: true,
  });
  const catalogSoldSignal = catalogSold.resources.find((r) => r.url.endsWith('/api/x402/signal'));
  assert.equal(catalogSold.resources.length, 3);
  // Flat $0.01 quote (Dec 18 2026).
  assert.equal(catalogSoldSignal.amount, DISCOVERY_AMOUNT);
  assert.equal(catalogSold.next, undefined);
  assert.equal(catalogSold.live.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(catalogSold.live.x402.amount, DISCOVERY_AMOUNT);
  const catalogSoldExpired = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: true,
    live: liveCard,
    revenue: soldPassRev,
    passActive: false,
  });
  const catalogSoldExpiredSignal = catalogSoldExpired.resources.find((r) => r.url.endsWith('/api/x402/signal'));
  assert.equal(catalogSoldExpired.resources.length, 3);
  assert.equal(catalogSoldExpiredSignal.amount, DISCOVERY_AMOUNT); // flat $0.01 quote
  assert.equal(catalogSoldExpired.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(catalogSoldExpired.next, undefined);
  const catalogSoldExpiredIdle = wellKnownCatalog({
    publicUrl: 'https://signal.authichain.com',
    payTo: health.payTo,
    hasSetup: false,
    revenue: soldPassRev,
    passActive: false,
    live: { symbol: '$CHUBBY', lp: 15421, status: 'TAPE' },
    lastClear: {
      symbol: '$CHUBBY',
      lp: 15421,
      bytecode: 'RPC OK 3.5KB',
      tokenAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      pairAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      source: 'launchpad',
    },
    tape: [{ symbol: '$VELVET', lp: 8000, spike: 2, m5Sells: 4, source: 'launchpad' }],
    limits: { soldUntil: { 'sym:CHUBBY': Date.now() + 60_000 } },
  });
  assert.equal(catalogSoldExpiredIdle.resources.length, 3);
  const idleDiscRow = catalogSoldExpiredIdle.resources.find((r) => r.url.endsWith('/api/x402/discovery'));
  const idlePassSoldRow = catalogSoldExpiredIdle.resources.find((r) => r.url.endsWith('/api/x402/pass'));
  assert.equal(idleDiscRow.url, 'https://signal.authichain.com/api/x402/discovery');
  assert.doesNotMatch(idleDiscRow.description, /Head |\$CHUBBY/);
  assert.equal(String(idleDiscRow.outputSchema?.required || '').includes('sku'), true);
  assert.equal(idlePassSoldRow.url, 'https://signal.authichain.com/api/x402/pass');
  assert.equal(idlePassSoldRow.alphaReady, false);
  assert.equal(String(idlePassSoldRow.description).includes('WATCH/ENTER'), false);
  assert.doesNotMatch(idlePassSoldRow.description, /\$[A-Z0-9]{2,}|status TAPE/);
  assert.equal(idlePassSoldRow.tape[0].symbol, '$CHUBBY');
  assert.equal(catalogSoldExpiredIdle.pay, 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(catalogSoldExpiredIdle.live.x402.amount, DISCOVERY_AMOUNT);
  assert.equal(catalogSoldExpiredIdle.live.x402.sku, 'discovery');
  const idleSignalDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/signal',
    payTo: health.payTo,
    hasSetup: false,
    revenue: soldPassRev,
    publicUrl: 'https://signal.authichain.com',
    live: { symbol: '$CHUBBY', lp: 15421, status: 'TAPE' },
  });
  assert.equal(idleSignalDoc.alphaReady, false);
  assert.doesNotMatch(idleSignalDoc.resource.description, /Head |\$CHUBBY/);
  const idleDiscDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/discovery',
    payTo: health.payTo,
    kind: 'discovery',
    hasSetup: false,
    publicUrl: 'https://signal.authichain.com',
    live: { symbol: '$CHUBBY', lp: 15421, status: 'TAPE' },
  });
  assert.equal(idleDiscDoc.accepts[0].amount, DISCOVERY_AMOUNT);
  assert.doesNotMatch(idleDiscDoc.resource.description, /Head |\$CHUBBY/);
  const idleCb = attachCoinbaseMeta(idleDiscDoc, {
    sku: 'discovery',
    payResource: 'https://signal.authichain.com/api/x402/discovery',
  });
  assert.equal(idleCb.sku, 'discovery');
  assert.equal(idleCb.pay.amount, DISCOVERY_AMOUNT);
  assert.equal(idleCb.pay.resource, 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(coinbaseAction({ alphaReady: false }).action, 'wait_rpc_ok');
  assert.equal(passOfferCard({ publicUrl: 'https://signal.authichain.com' }).sku, 'pass');
  const tillDoc = paymentRequiredDocument({
    resourceUrl: 'https://signal.authichain.com/api/x402/discovery',
    payTo: health.payTo,
    kind: 'discovery',
    revenue: seededPay,
  });
  assert.equal(tillDoc.till.payerCount, 1);
  assert.equal(tillDoc.till.payments, 1);
  assert.equal(tillDoc.till.usdcInTotal, 10000);
  assert.equal(tillDoc.till.lastPayer, undefined);
  assert.equal(tillDoc.till.sku, 'discovery');
  // F-5: idle + no revenue (pass unsold default) does not accept 50000 on /signal
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: false,
    kind: 'signal',
    payload: { accepted: { amount: USDC_AMOUNT }, payload: { authorization: { value: USDC_AMOUNT } } },
  }), null);
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: USDC_AMOUNT }).ok, false);
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: false,
    kind: 'signal',
    revenue: { usdcIn: { pass: 100000 }, payers: {} },
    payload: { accepted: { amount: DISCOVERY_AMOUNT }, payload: { authorization: { value: DISCOVERY_AMOUNT } } },
  }).amount, DISCOVERY_AMOUNT);
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: true,
    kind: 'signal',
    revenue: { usdcIn: { pass: 100000 }, payers: {} },
    payload: { accepted: { amount: USDC_AMOUNT }, payload: { authorization: { value: USDC_AMOUNT } } },
  }), null); // flat $0.01 quote: 50000 is refused on /signal
  const repeatBody = paymentSuccessBody({ sku: 'discovery', tx: '0xabc', amount: DISCOVERY_AMOUNT, pay: 'https://signal.authichain.com/api/x402/signal' });
  assert.equal(repeatBody.repeat.pay, 'https://signal.authichain.com/api/x402/signal');
  assert.match(repeatBody.repeat.note, /no subscription/);
  const stamp = Date.now();
  const kept = rememberRejection([], { symbol: '$AYB', reason: 'LP $2510 < $4k min', lp: 2510 }, stamp);
  assert.equal(kept[0].symbol, '$AYB');
  assert.equal(pruneRejections([{ symbol: '$OLD', reason: 'x', at: stamp - 16 * 60 * 1000 }], stamp).length, 0);
  const seeded = seedRejectionsFromChain([
    { tag: 'FILTERED', symbol: '$OLD', reason: 'LP $2100 < $4k min', iso: new Date(stamp - 16 * 60 * 1000).toISOString() },
    { tag: 'FILTERED', symbol: '$TELEGR', reason: 'LP $5483 < $15k min', iso: new Date(stamp - 60 * 1000).toISOString(), meta: { lp: 5483 } },
    { tag: 'SKIP', symbol: '$WPLS', reason: 'spike 1.42x < 1.5x min', iso: new Date(stamp - 30 * 1000).toISOString() },
    { tag: 'ENTER', symbol: '$XCHAT', reason: 'vol 12x', iso: new Date(stamp).toISOString() },
  ], stamp);
  assert.equal(seeded[0].symbol, '$WPLS');
  assert.equal(seeded[1].symbol, '$TELEGR');
  assert.equal(seeded[1].lp, 5483);
  assert.equal(seeded.length, 2);
  const rev = recordRevenue(null, { payer: '0xD34ea7278e6BD48dEfe656bbe263AeF11101469c', sku: 'discovery' });
  assert.equal(revenueSummary(rev).payerCount, 1);
  assert.equal(revenueSummary(rev).usdcIn.discovery, 10000);
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: false,
    revenue: { usdcIn: { pass: 100000 }, payers: {} },
    payload: { accepted: { amount: DISCOVERY_AMOUNT }, payload: { authorization: { value: DISCOVERY_AMOUNT } } },
  }).amount, DISCOVERY_AMOUNT);
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: false,
    kind: 'signal',
    revenue: { usdcIn: { pass: 100000 }, payers: {} },
    payload: { accepted: { amount: USDC_AMOUNT }, payload: { authorization: { value: USDC_AMOUNT } } },
  }), null);
  assert.equal(matchRequirements({
    payTo: health.payTo,
    hasSetup: false,
    kind: 'discovery',
    payload: { accepted: { amount: USDC_AMOUNT }, payload: { authorization: { value: USDC_AMOUNT } } },
  }), null);
  assert.equal(firstMarkHolds(4000, 4000), true);
  assert.equal(firstMarkHolds(3999, 4000), false);
  const attached = attachCatalogDeclaration(
    { x402Version: 2, extensions: {} },
    'https://signal.authichain.com/api/x402/signal',
  );
  assert.equal(attached.resource.url, 'https://signal.authichain.com/api/x402/signal');
  assert.equal(attached.resource.serviceName, 'AuthiChain Signal');
  assert.equal(attached.extensions.bazaar.info.input.method, 'GET');
  const echoed = attachCatalogDeclaration({
    resource: { url: 'https://signal.authichain.com/api/x402/signal', serviceName: 'Keep Me' },
    extensions: { bazaar: { info: { input: { type: 'http', method: 'GET' } } } },
  }, 'https://other.example/api/x402/signal');
  assert.equal(echoed.resource.serviceName, 'Keep Me');
  assert.equal(parseExtensionResponses(Buffer.from(JSON.stringify({ bazaar: { status: 'processing' } })).toString('base64')).bazaar.status, 'processing');
  const catalogHealth = paymentHealth({
    payTo: health.payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: false,
    lastRejection: IDLE_REJECTION,
    bind: '127.0.0.1:3099',
    version: '2.1.9-paper',
    publicUrl: 'https://signal.authichain.com',
    catalog: { listed: true, source: 'verify' },
    live: { symbol: '$CHUBBY', lp: 15421, status: 'TAPE' },
  });
  assert.equal(catalogHealth.bazaar.listing.listed, true);
  const aligned = publishedBazaarRow({
    searchAmount: '50000',
    shopProbe: { httpStatus: 402, status: 'alive', amount: '10000' },
    lastProbe: { at: '2026-11-10T22:27:35.834Z', status: 'gone', httpStatus: 410 },
  });
  assert.equal(aligned.searchAmount, '10000');
  assert.equal(aligned.lastProbe.httpStatus, 402);
  assert.equal(aligned.lastProbe.status, 'alive');
  assert.equal(aligned.lastProbe.at, '2026-11-10T22:27:35.834Z');
  const idleState = stateLiveCard({ symbol: '$HODLRW', lp: 4009, status: 'TAPE' }, { hasSetup: false, publicUrl: 'https://signal.authichain.com' });
  assert.equal(idleState.pay, 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(idleState.amount, '10000');
  assert.equal(idleState.sku, 'discovery');
  assert.equal(checkoutOfferAlpha(false), false);
  assert.equal(checkoutOfferAlpha(true), true);
  assert.equal(catalogHealth.bazaar.resource, 'https://signal.authichain.com/api/x402/signal');
  assert.match(catalogHealth.bazaar.catalogReason, /\/api\/x402\/signal/);
  assert.equal(catalogHealth.next.sku, 'pass');
  assert.equal(catalogHealth.lastRejection, IDLE_REJECTION);
  assert.equal(catalogHealth.live.x402.amount, DISCOVERY_AMOUNT);
  assert.equal(catalogHealth.live.x402.sku, 'discovery');
  assert.equal(catalogHealth.offer.sku, 'discovery');
  const housePayer = '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7';
  const receiveWallet = '0xc0d26735fd9e868eacc60400ef3171fa4161177f';
  const legacyReceiveWallet = '0x5db511706fb6317cd23a7655f67450c5ac6e6aa2';
  const independentPayer = '0x1111111111111111111111111111111111111111';
  const outsideTill = outsideRevenue({
    payers: {
      [housePayer]: { count: 50, usdcAtomic: 2500000, lastSku: 'alpha', lastAt: 9 },
      [receiveWallet]: { count: 1, usdcAtomic: 50000, lastSku: 'alpha', lastAt: 8 },
      [legacyReceiveWallet]: { count: 2, usdcAtomic: 100000, lastSku: 'alpha', lastAt: 8 },
      [independentPayer]: { count: 3, usdcAtomic: 30000, lastSku: 'discovery', lastAt: 7 },
    },
  });
  assert.equal(outsideTill.payerCount, 1);
  assert.equal(outsideTill.payments, 3);
  assert.equal(outsideTill.usdcInTotal, 30000);
  const tapeOffer = publicOffer({ publicUrl: 'https://signal.authichain.com', payTo: health.payTo, hasSetup: false });
  assert.equal(tapeOffer.pay, 'https://signal.authichain.com/api/x402/discovery');
  assert.equal(tapeOffer.method, 'GET');
  assert.equal(tapeOffer.buy.length, 3);
  assert.match(tapeOffer.buy[2], /X-Payment-Tx/);
  const held = allocationPolicy({ treasuryUsdc: 4, payerUsdc: 6, outsideUsdc: 0.12 });
  assert.equal(held.action, 'hold');
  assert.equal(held.liquidUsdc, 10);
  assert.equal(held.deployableUsdc, 9);
  assert.match(agentLlmsTxt({ publicUrl: 'https://signal.authichain.com' }), /\/offer/);
  assert.match(agentLlmsTxt({ publicUrl: 'https://signal.authichain.com', hasSetup: false }), /No live WATCH is listed/);
  assert.equal(/current RPC-OK WATCH/.test(agentLlmsTxt({ hasSetup: false })), false);
  assert.match(agentLlmsTxt({ hasSetup: true }), /A live RPC-OK WATCH is listed/); // flat $0.01 quote lead
  assert.equal(advertisedFacilitator('https://facilitator.payai.network'), 'https://facilitator.xpay.sh');
  assert.equal(advertisedFacilitator('https://facilitator.xpay.sh'), 'https://facilitator.xpay.sh');
  const liveSpec = agentOpenApi({ publicUrl: 'https://signal.authichain.com', hasSetup: true, version: '2.2.8-paper' });
  assert.equal(liveSpec.info.title, 'AuthiChain Signal');
  assert.deepEqual(liveSpec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: '0.01', max: '0.10' });
  assert.equal(liveSpec.paths['/api/x402/discovery'].get['x-payment-info'], undefined);
  assert.equal(Boolean(liveSpec.paths['/api/x402/discovery'].get.responses['410']), true);
  assert.ok(liveSpec.paths['/api/x402/pass']);
  const idleSpec = agentOpenApi({ publicUrl: 'https://signal.authichain.com', hasSetup: false });
  assert.deepEqual(idleSpec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: '0.01', max: '0.10' });
  assert.deepEqual(idleSpec.paths['/api/x402/discovery'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: '0.01' });
  const paidDay = '2026-11-09T12:00:00.000Z';
  const ops = operatingRecord({
    revenue: {
      payers: {
        [housePayer]: { count: 8, usdcAtomic: 400000, lastSku: 'alpha', lastAt: Date.parse(paidDay) },
        [independentPayer]: { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: Date.parse(paidDay) },
      },
    },
    receipts: [
      { tag: 'PAYMENT', iso: paidDay, meta: { payer: independentPayer, sku: 'discovery', tx: `0x${'ab'.repeat(32)}` }, rightNote: '0.01 USDC' },
      { tag: 'PAYMENT', iso: paidDay, meta: { payer: housePayer, sku: 'alpha', tx: `0x${'cd'.repeat(32)}` }, rightNote: '0.05 USDC' },
    ],
    treasuryUsdc: 4,
    payerUsdc: 6,
    healthOk: true,
    version: 'test-ops',
    operatingCostUsdc: 0,
    now: Date.parse(paidDay),
  });
  assert.equal(ops.independentPayingCustomers, 1);
  assert.equal(ops.outsideTransactions, 2);
  assert.equal(ops.repeatPurchases, 1);
  assert.equal(ops.dailyOutsideRevenue, 0.01);
  assert.equal(ops.dailyNetOperatingIncome, 0.01);
  assert.equal(ops.allocation.action, 'hold');
  assert.equal(ops.sevenDay.find((row) => row.date === '2026-11-09')?.outsideUsd, 0.01);
  assert.equal(outsideDaySeries([
    { tag: 'PAYMENT', iso: paidDay, meta: { payer: housePayer, sku: 'alpha' }, rightNote: '0.05 USDC' },
  ], { now: Date.parse(paidDay) }).today.outsideUsd, 0);
  const healthShaped = operatingRecord({
    revenue: { outside: { payerCount: 7, payments: 9, usdcInTotal: 390000, lastPayer: '0x7391…', lastSku: 'discovery' } },
    receipts: [],
    treasuryUsdc: 4,
    payerUsdc: 6,
    healthOk: true,
    now: Date.parse(paidDay),
  });
  assert.equal(healthShaped.independentPayingCustomers, 7);
  assert.equal(healthShaped.outsideTransactions, 9);
  assert.equal(healthShaped.outside.usdcInTotal, 390000);
  const liveHealth = paymentHealth({
    payTo: health.payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    lastRejection: '$DRB · launchpad 0 m5 sells',
    bind: '127.0.0.1:3099',
    version: '2.1.17-paper',
    publicUrl: 'https://signal.authichain.com',
    live: liveCard,
  });
  assert.equal(liveHealth.live.symbol, '$TREG');
  // Display follows signalUrlQuote: no revenue means the first pass is unsold, so /signal charges the pass.
  assert.equal(liveHealth.amount, PASS_AMOUNT);
  assert.equal(liveHealth.live.amount, PASS_AMOUNT);
  assert.equal(liveHealth.live.sku, 'pass');
  assert.equal(liveHealth.live.x402.amount, PASS_AMOUNT);
  assert.equal(liveHealth.live.x402.sku, 'pass');
  assert.equal(liveHealth.live.x402.pay_to, health.payTo);
  assert.equal(liveHealth.lastRejection, null);
  assert.equal(liveHealth.next, undefined);
  assert.equal(liveHealth.amounts.pass, PASS_AMOUNT);
  assert.equal(liveHealth.amounts.alpha, undefined);
  assert.equal(liveHealth.amounts.discovery, undefined);
  assert.equal(liveHealth.bazaar.discovery, null);
  assert.equal(liveHealth.bazaar.pass, null);
  // F-1: no pass sold, so /signal's 402 charges the pass with PAYMENT-SIGNATURE.
  assert.match(liveHealth.charge, new RegExp(`exactly ${PASS_AMOUNT} Base USDC with PAYMENT-SIGNATURE only`));
  assert.equal(/same 50000|\b10000\b/.test(liveHealth.charge), false);
  assert.equal(/ENTER/.test(liveHealth.charge), false);
  const soldLiveHealth = paymentHealth({
    payTo: health.payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    bind: '127.0.0.1:3099',
    version: '2.1.17-paper',
    publicUrl: 'https://signal.authichain.com',
    live: liveCard,
    revenue: { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} },
  });
  // Flat $0.01 quote (Dec 18 2026).
  assert.equal(/50000|100000/.test(soldLiveHealth.charge), false);
  assert.match(soldLiveHealth.charge, /X-Payment-Tx/);
  assert.match(soldLiveHealth.charge, /10000/);
  assert.equal(/ENTER/.test(soldLiveHealth.charge), false);
  assert.doesNotMatch(soldLiveHealth.charge, /WATCH alpha print/);
  const closedHealth = paymentHealth({
    payTo: health.payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    bind: '127.0.0.1:3099',
    version: '2.1.62-paper',
    publicUrl: 'https://signal.authichain.com',
    revenue: {
      usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 },
      lastPayer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7',
      payers: {},
    },
  });
  assert.equal(closedHealth.revenue.usdcIn.discovery, undefined);
  assert.equal(closedHealth.revenue.usdcIn.pass, undefined);
  assert.equal(closedHealth.revenue.usdcIn.alpha, 50000);
  assert.equal(closedHealth.revenue.usdcInTotal, 50000);
  assert.equal(closedHealth.revenue.payments, 1);
  assert.equal(closedHealth.revenue.lastPayer, undefined);
  assert.equal(closedHealth.passSold, true);
  assert.equal(closedHealth.revenue.usdcIn.pass, undefined);
  const unsoldHealth = paymentHealth({
    payTo: health.payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    publicUrl: 'https://signal.authichain.com',
    revenue: { usdcIn: { discovery: 0, alpha: 50000, pass: 0 }, payers: {} },
  });
  assert.equal(unsoldHealth.passSold, false);
});

test('payai jwt signs an Ed25519 bearer and caches it', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const secret = `payai_sk_${Buffer.from(privateKey.export({ type: 'pkcs8', format: 'der' })).toString('base64')}`;
  const jwt = await generatePayAIJwt('key-1', secret, 1700000000);
  const [jwtHeader, jwtPayload, jwtSig] = jwt.split('.');
  assert.equal(JSON.parse(Buffer.from(jwtHeader, 'base64url').toString()).kid, 'key-1');
  assert.equal(JSON.parse(Buffer.from(jwtPayload, 'base64url').toString()).iss, 'payai-merchant');
  assert.equal(JSON.parse(Buffer.from(jwtPayload, 'base64url').toString()).exp, 1700000120);
  assert.equal(verifySignature(null, Buffer.from(`${jwtHeader}.${jwtPayload}`), publicKey, Buffer.from(jwtSig, 'base64url')), true);
  assert.equal(await payaiAuthorizationHeader({ keyId: '', secret: '' }), null);
  const cached = await payaiAuthorizationHeader({ keyId: 'key-1', secret, nowMs: 1700000000000 });
  const again = await payaiAuthorizationHeader({ keyId: 'key-1', secret, nowMs: 1700000010000 });
  assert.equal(cached, again);
  assert.equal(String(cached).startsWith('Bearer '), true);
});

test('signal copy carries the paper/not-advice/not-affiliated disclaimer', async () => {
  const { SIGNAL_DISCLAIMER, agentLlmsTxt, publicOffer } = await import('../src/x402.mjs');
  assert.match(SIGNAL_DISCLAIMER, /not financial advice/);
  assert.match(SIGNAL_DISCLAIMER, /no order is placed/);
  assert.match(SIGNAL_DISCLAIMER, /Not affiliated/);
  for (const hasSetup of [true, false]) {
    assert.ok(agentLlmsTxt({ hasSetup }).includes(SIGNAL_DISCLAIMER), `llms.txt hasSetup=${hasSetup}`);
  }
  const offer = publicOffer({
    publicUrl: 'https://signal.authichain.com',
    payTo: '0xC0D26735fd9e868eacc60400ef3171Fa4161177f',
    hasSetup: true,
    live: { symbol: '$TEST' },
    revenue: {},
  });
  assert.ok(JSON.stringify(offer).includes(SIGNAL_DISCLAIMER), 'live /offer');
  assert.ok(!JSON.stringify(offer).includes('Not a broadcast order'));
});

test('Coinbase CDP facilitator: fallback, auth matching, and signed JWT', async () => {
  const x = await import('../src/x402.mjs');
  const nodeCrypto = (await import('node:crypto')).default;
  // Fallback: a failed CDP settle goes to the configured facilitator, never loops.
  assert.equal(x.nextAfterCdp(x.CDP_FACILITATOR_URL, 'https://facilitator.payai.network/'), 'https://facilitator.payai.network');
  assert.equal(x.nextAfterCdp('https://facilitator.payai.network', 'https://facilitator.xpay.sh'), null);
  assert.equal(x.nextAfterCdp(x.CDP_FACILITATOR_URL, x.CDP_FACILITATOR_URL), null);
  assert.equal(x.facilitatorNeedsCdpAuth(x.CDP_FACILITATOR_URL + '/settle'), true);
  assert.equal(x.facilitatorNeedsCdpAuth('https://facilitator.payai.network/settle'), false);
  // No credentials anywhere: no header, so settlement stays on the configured rail.
  assert.equal(x.cdpCredentials({ keyId: '', secret: '' }), null);
  assert.equal(x.cdpAuthorizationHeader({ method: 'POST', url: x.CDP_FACILITATOR_URL + '/settle', keyId: '', secret: '' }), null);
  // Signed token: Ed25519 key in CDP's base64 (seed + public) form.
  const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  const secret = Buffer.concat([seed, pub]).toString('base64');
  const auth = x.cdpAuthorizationHeader({ method: 'post', url: x.CDP_FACILITATOR_URL + '/settle', keyId: 'kid-1', secret, nowSec: 1_800_000_000 });
  assert.match(auth, /^Bearer /);
  const [h, p, sig] = auth.slice(7).split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(header.alg, 'EdDSA');
  assert.equal(header.kid, 'kid-1');
  assert.match(header.nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(claims.uris, ['POST api.cdp.coinbase.com/platform/v2/x402/settle']);
  assert.equal(claims.iss, 'cdp');
  assert.equal(claims.exp - claims.nbf, 120);
  assert.equal(nodeCrypto.verify(null, Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url')), true);
});

test('rug screen rejects the 2026-11-07 paper entries that went to zero', () => {
  const base = { symbol: '$X', priceUsd: 0.001, liquidityUsd: 30000, fdv: 200000, volSpike: 12, sells: 6, m5Sells: 6, pairAgeMin: 900 };
  // Real entry flows from night-chain.jsonl: $1KTO10 92% (-100%), $LAPTOP 86% (-100%), $XCHAT 100% (+18.7%)
  for (const [sym, flow] of [['$1KTO10', 92], ['$LAPTOP', 86], ['$XCHAT', 100]]) {
    const r = rugScreen({ ...base, symbol: sym, buyFlowPct: flow });
    assert.equal(r.pass, false, sym);
    assert.match(r.reason, /one-sided flow/);
  }
  assert.equal(rugScreen({ ...base, buyFlowPct: 70 }).pass, true);
  assert.match(rugScreen({ ...base, buyFlowPct: 70, sells: 2, m5Sells: 2 }).reason, /sell-ability unproven/);
  assert.match(rugScreen({ ...base, buyFlowPct: 70, pairAgeMin: 45 }).reason, /pair 45m old/);
  assert.equal(rugScreen({ ...base, buyFlowPct: 70, pairAgeMin: null }).pass, true); // unknown age is not invented
  assert.equal(rugScreen({ ...base, buyFlowPct: 88 }, { MAX_BUY_PRESSURE_PCT: 90 }).pass, true); // config override
});

test('pair age is computed from DexScreener pairCreatedAt and never invented', () => {
  const now = Date.UTC(2026, 10, 26, 12, 0, 0);
  assert.equal(pairAgeMinutes(now - 90 * 60000, now), 90);
  assert.equal(pairAgeMinutes(undefined, now), null);
  assert.equal(pairAgeMinutes(0, now), null);
});
