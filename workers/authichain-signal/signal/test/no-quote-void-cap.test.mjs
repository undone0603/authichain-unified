import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteVoidHours } from '../src/trade.mjs';

test('no-quote void is capped at half the stale window', () => {
  assert.equal(quoteVoidHours(24, 24), 12);
  assert.equal(quoteVoidHours(6, 24), 6);
  assert.equal(quoteVoidHours(48, 72), 36);
});

test('0 disables the void only when the stale guard is also off', () => {
  assert.equal(quoteVoidHours(0, 24), 12);
  assert.equal(quoteVoidHours(0, 0), 0);
  assert.equal(quoteVoidHours(24, 0), 24);
});
