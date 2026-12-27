import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveMaxHoldHours, exitSignal } from '../src/trade.mjs';

const cfg = { TAKE_PROFIT_PCT: 18.5, STOP_LOSS_PCT: -6, PAPER_MAX_HOLD_HOURS: 8, STALE_TAPE_HOURS: 24 };

test('flat quoted paper position closes at the mark after the max hold', () => {
  assert.equal(exitSignal(0.42, cfg, 7.9).close, false);
  const s = exitSignal(0.42, cfg, 8);
  assert.equal(s.close, true);
  assert.equal(s.reason, 'time-stop 8h at +0.42%');
  assert.equal(exitSignal(-1.5, cfg, 30).reason, 'time-stop 30h at -1.5%');
});

test('take-profit and stop-loss still win over the time-stop', () => {
  assert.match(exitSignal(19, cfg, 100).reason, /^take-profit/);
  assert.match(exitSignal(-7, cfg, 100).reason, /^stop-loss/);
});

test('max hold is clamped below the stale-tape window so sales never pause behind one position', () => {
  assert.equal(effectiveMaxHoldHours(8, 24), 8);
  assert.equal(effectiveMaxHoldHours(48, 24), 12);
  assert.equal(effectiveMaxHoldHours(0, 24), 12);
  assert.equal(effectiveMaxHoldHours(8, 0), 8);
  assert.equal(effectiveMaxHoldHours(0, 0), 0);
  assert.equal(exitSignal(1, { ...cfg, PAPER_MAX_HOLD_HOURS: 48 }, 12).close, true);
  assert.equal(exitSignal(1, { ...cfg, PAPER_MAX_HOLD_HOURS: 0, STALE_TAPE_HOURS: 0 }, 1000).close, false);
});

test('legacy two-argument calls keep the old behaviour', () => {
  assert.equal(exitSignal(3, { TAKE_PROFIT_PCT: 18.5, STOP_LOSS_PCT: -6 }).close, false);
});
