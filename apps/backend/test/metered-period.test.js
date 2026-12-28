// Truth table for the metered-period predicate that keeps daily/hourly services out of the
// upcoming/overdue lists (issue #32: daily auto-debit nagged every day). Run against dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const { isMeteredPeriod } = require('../dist/common/money.js');
const { PERIODS } = require('@infra/shared');

const METERED = new Set(['daily', 'hourly']);

test('daily and hourly are metered, every other period is a dated charge', () => {
  assert.deepEqual(PERIODS.filter(isMeteredPeriod), ['daily', 'hourly']);
  for (const period of PERIODS) {
    assert.equal(isMeteredPeriod(period), METERED.has(period), period);
  }
});

test('covers every period the shared enum defines', () => {
  // A new period value must be classified explicitly, not fall through as "dated".
  assert.deepEqual([...PERIODS].sort(), [
    'daily',
    'hourly',
    'monthly',
    'onetime',
    'quarterly',
    'weekly',
    'yearly',
  ]);
});
