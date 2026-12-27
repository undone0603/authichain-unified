import test from 'node:test';
import assert from 'node:assert/strict';
import { heldClearExpired, heldClearMaxAgeHours, passOfferDescription, shopPassLive } from '../src/x402.mjs';

const H = 3_600_000;
const held = (ageH) => ({ symbol: '$OLD', lp: 9000, bytecode: 'RPC OK 1KB', tokenAddress: '0x' + 'a'.repeat(40), pairAddress: '0x' + 'b'.repeat(40), source: 'launchpad', at: new Date(Date.now() - ageH * H).toISOString() });
const tape = [{ symbol: '$NEW', lp: 11000, spike: 3, m5Sells: 9, source: 'launchpad' }];

test('max age is half the stale window, 12h by default', () => {
  assert.equal(heldClearMaxAgeHours({ STALE_TAPE_HOURS: 24 }), 12);
  assert.equal(heldClearMaxAgeHours({}), 12);
  assert.equal(heldClearMaxAgeHours({ STALE_TAPE_HOURS: 24, HELD_CLEAR_MAX_AGE_HOURS: 3 }), 3);
});

test('a 206h-old held clear is no longer the catalog head; the current tape head is', () => {
  assert.equal(heldClearExpired(held(206), { STALE_TAPE_HOURS: 24 }), true);
  const live = shopPassLive(null, tape, held(206), { STALE_TAPE_HOURS: 24 });
  assert.equal(live.symbol, '$NEW');
  assert.equal(live.status, 'TAPE');
});

test('a recent held clear still heads the catalog (unchanged behaviour)', () => {
  const live = shopPassLive(null, tape, held(0.3), { STALE_TAPE_HOURS: 24 });
  assert.equal(live.symbol, '$OLD');
});

test('no head at all gives neutral pass wording, never "Head tape head"', () => {
  const live = shopPassLive(null, [], held(206), { STALE_TAPE_HOURS: 24 });
  assert.equal(live, null);
  const d = passOfferDescription(live);
  assert.doesNotMatch(d, /Head/);
  assert.match(d, /^AuthiChain Signal 60-minute tape pass plus one alpha credit, used only if a WATCH goes live within the hour\./);
  assert.match(passOfferDescription({ symbol: '$NEW', lp: 11000, status: 'TAPE' }), /Head \$NEW LP 11000 status TAPE\./);
});
