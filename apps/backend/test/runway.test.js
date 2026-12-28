// Unit tests for the balance-runway estimator. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const {
  burnFromSnapshots,
  burnFromMonthlyCost,
  daysOfRunway,
  hoursOfRunway,
} = require('../dist/common/runway.js');

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 10);
const pt = (balance, daysAgo) => ({
  balance: new Decimal(balance),
  capturedAt: new Date(T0 - daysAgo * DAY),
});

test('burnFromSnapshots averages the decline over the declining span', () => {
  // 14.30 -> 12.00 -> 9.50 across 6 days => spent 4.80 over 6 days = 0.80/day
  const burn = burnFromSnapshots([pt('14.30', 6), pt('12.00', 3), pt('9.50', 0)]);
  assert.equal(burn.toFixed(2), '0.80');
});

test('burnFromSnapshots ignores top-up intervals', () => {
  // 10->8 over 2d (spent 2), top-up 8->20 (skipped), 20->18 over 2d (spent 2)
  // total spent 4 over 4 declining days = 1.00/day
  const burn = burnFromSnapshots([pt('10', 6), pt('8', 4), pt('20', 3), pt('18', 1)]);
  assert.equal(burn.toFixed(2), '1.00');
});

test('burnFromSnapshots returns null with too little history', () => {
  assert.equal(burnFromSnapshots([pt('10', 0)]), null); // single snapshot
  // half a day of decline is below minSpanDays(1)
  const half = [
    { balance: new Decimal('10'), capturedAt: new Date(T0) },
    { balance: new Decimal('9'), capturedAt: new Date(T0 + DAY / 2) },
  ];
  assert.equal(burnFromSnapshots(half), null);
});

test('burnFromSnapshots returns null when the balance only grows', () => {
  assert.equal(burnFromSnapshots([pt('5', 4), pt('10', 2), pt('15', 0)]), null);
});

test('burnFromMonthlyCost divides by ~30.42 and rejects non-positive', () => {
  assert.equal(burnFromMonthlyCost(new Decimal('30.42')).toFixed(2), '1.00');
  assert.equal(burnFromMonthlyCost(new Decimal('0')), null);
  assert.equal(burnFromMonthlyCost(new Decimal('-5')), null);
});

test('daysOfRunway floors balance / burn and guards non-positive', () => {
  assert.equal(daysOfRunway(new Decimal('14.30'), new Decimal('0.80')), 17); // 17.875 -> 17
  assert.equal(daysOfRunway(new Decimal('0'), new Decimal('1')), 0);
  assert.equal(daysOfRunway(new Decimal('10'), new Decimal('0')), 0);
});

test('hoursOfRunway floors balance * 24 / burn and guards non-positive', () => {
  assert.equal(hoursOfRunway(new Decimal('14.30'), new Decimal('0.80')), 429); // 429.0
  assert.equal(hoursOfRunway(new Decimal('170.00'), new Decimal('240.50')), 16); // 16.96 -> 16
  assert.equal(hoursOfRunway(new Decimal('0'), new Decimal('1')), 0);
  assert.equal(hoursOfRunway(new Decimal('10'), new Decimal('0')), 0);
});
