// Research gate (#18, TOUCH-ONCE): /offer must advertise exactly what the 402
// at its pay URL charges, in every state. Imports only functions that exist on
// 1046933b so the revert check can run this file against the base offer logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentRequiredDocument, publicOffer, SIGNAL_DISCLAIMER } from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const revenues = {
  'pass unsold': { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} },
  'pass sold': { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} },
  'no revenue arg': undefined,
};
const lives = { WATCH: { symbol: '$T', lp: 20000, bytecode: 'RPC OK 1KB', status: 'WATCH' }, TAPE: { symbol: '$H', lp: 9000, status: 'TAPE' }, none: null };
const kindOf = (url) => url.split('/').pop();
const usd = (atomic) => (Number(atomic) / 1e6).toFixed(Number(atomic) % 10000 ? 6 : 2).replace(/(\.\d\d\d*?)0+$/, '$1');

for (const [rn, revenue] of Object.entries(revenues)) for (const hasSetup of [false, true]) for (const allTiers of [false, true]) for (const [ln, live] of Object.entries(lives)) {
  test(`offer amount = 402 amount at offer.pay (${rn}, setup=${hasSetup}, tiers=${allTiers}, live=${ln})`, () => {
    const offer = publicOffer({ publicUrl: base, payTo, hasSetup, live, revenue, allTiers });
    const doc = paymentRequiredDocument({ resourceUrl: offer.pay, payTo, kind: kindOf(offer.pay), hasSetup, revenue, publicUrl: base, live, tape: [], lastClear: null, allTiers });
    assert.equal(doc.accepts.length, 1);
    assert.equal(offer.amount, doc.accepts[0].amount, 'offer.amount must equal what the 402 at offer.pay charges');
    assert.equal(offer.sku, doc.till.sku, 'offer.sku must equal the 402 sku');
    assert.equal(offer.payTo, doc.accepts[0].payTo);
    assert.ok(offer.description.includes(`${usd(offer.amount)} USDC`), `price text ${offer.description}`);
    assert.ok(offer.buy[0].includes(`amount ${doc.accepts[0].amount}`));
    if (offer.sku !== 'discovery') assert.ok(offer.description.includes(SIGNAL_DISCLAIMER));
    // X-Payment-Tx on /api/x402/signal books only the alpha amount (txSettlementSku), so a pass offer there must not invite a raw transfer.
    if (offer.sku === 'pass' && kindOf(offer.pay) === 'signal') {
      assert.equal(offer.settlement, 'PAYMENT-SIGNATURE');
      assert.equal(/X-Payment-Tx/.test(offer.buy.join(' ')), false);
    }
  });
}
