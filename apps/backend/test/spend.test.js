// Unit tests for the per-account daily spend. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const { accountSpend } = require('../dist/common/spend.js');

const HOUR = 3_600_000;
// Mid-afternoon on Jan 31: the window is Jan 1 .. Jan 30, today (Jan 31) is left out.
const NOW = new Date(Date.UTC(2026, 0, 31, 15));
const at = (day, hour = 0) => new Date(Date.UTC(2026, 0, day, hour));
const snap = (balance, date, currency = 'RUB') => ({
  balance: new Decimal(balance),
  currency,
  capturedAt: date,
});
const charge = (amount, date, currency = 'RUB') => ({
  amount: new Decimal(amount),
  currency,
  paymentDate: date,
});

function run(over) {
  const r = accountSpend({
    charges: [],
    firstChargeAt: null,
    snapshots: [],
    balanceCurrency: 'RUB',
    useSnapshots: true,
    days: 30,
    now: NOW,
    ...over,
  });
  return {
    ...r,
    amounts: r.days.map((d) => (d.amount === null ? null : d.amount.toFixed(2))),
    last7d: r.last7d?.toFixed(2) ?? null,
    last30d: r.last30d?.toFixed(2) ?? null,
    perDay: r.perDay?.toFixed(2) ?? null,
  };
}

const dayOf = (r, date) => r.amounts[r.days.findIndex((d) => d.date === date)];

test('a decline is split across the days it spans by overlap', () => {
  // 100 -> 70 from Jan 10 12:00 to Jan 12 00:00 (36h): 10 on Jan 10, 20 on Jan 11.
  const r = run({ snapshots: [snap('100', at(10, 12)), snap('70', at(12))] });
  assert.equal(r.source, 'snapshots');
  assert.equal(r.approximate, false);
  assert.equal(dayOf(r, '2026-01-10'), '10.00');
  assert.equal(dayOf(r, '2026-01-11'), '20.00');
  assert.equal(dayOf(r, '2026-01-09'), null);
  assert.equal(dayOf(r, '2026-01-12'), null);
  assert.equal(r.coveredDays, 2);
  assert.equal(r.last30d, '30.00');
  assert.equal(r.perDay, '20.00'); // 30 over 1.5 covered days
});

test('a top-up interval is estimated from the average rate and marks the result approximate', () => {
  // 100 -> 90 over Jan 20 (10/day), top-up 90 -> 200 over Jan 21, 200 -> 190 over Jan 22.
  const r = run({
    snapshots: [snap('100', at(20)), snap('90', at(21)), snap('200', at(22)), snap('190', at(23))],
  });
  assert.equal(r.approximate, true);
  assert.equal(dayOf(r, '2026-01-20'), '10.00');
  assert.equal(dayOf(r, '2026-01-21'), '10.00');
  assert.equal(dayOf(r, '2026-01-22'), '10.00');
  assert.equal(r.days.find((d) => d.date === '2026-01-21').estimated, true);
  assert.equal(r.days.find((d) => d.date === '2026-01-20').estimated, false);
  assert.equal(r.last30d, '30.00');
  assert.equal(r.last7d, null); // history stops on Jan 23, nothing is known about the last week
});

test('only top-ups give zero spend, still flagged approximate', () => {
  const r = run({ snapshots: [snap('10', at(25)), snap('20', at(26)), snap('30', at(27))] });
  assert.equal(r.source, 'snapshots');
  assert.equal(r.approximate, true);
  assert.equal(r.last30d, '0.00');
  assert.equal(r.perDay, '0.00');
  assert.equal(r.coveredDays, 2);
});

test('charges win over snapshots; refunds lower a day, days without charges are zero', () => {
  const r = run({
    charges: [
      charge('12.50', at(28, 3)),
      charge('7.50', at(28, 20)),
      charge('20', at(29, 1)),
      charge('-5', at(29, 9)), // refund
      charge('99', at(31, 1)), // today: not in the window
    ],
    firstChargeAt: at(1),
    snapshots: [snap('1000', at(1)), snap('0', at(30))],
  });
  assert.equal(r.source, 'charges');
  assert.equal(r.approximate, false);
  assert.equal(dayOf(r, '2026-01-28'), '20.00');
  assert.equal(dayOf(r, '2026-01-29'), '15.00');
  assert.equal(dayOf(r, '2026-01-30'), '0.00');
  assert.equal(dayOf(r, '2026-01-02'), '0.00');
  assert.equal(r.coveredDays, 30);
  assert.equal(r.last30d, '35.00');
  assert.equal(r.perDay, '1.17'); // 35 / 30
});

test('partial coverage: days before the first charge are unknown, perDay uses covered days', () => {
  const r = run({
    charges: [charge('10', at(27, 5)), charge('10', at(30, 5))],
    firstChargeAt: at(27, 5),
  });
  assert.equal(r.coveredDays, 4); // Jan 27..30
  assert.equal(dayOf(r, '2026-01-26'), null);
  assert.equal(dayOf(r, '2026-01-27'), '10.00');
  assert.equal(dayOf(r, '2026-01-28'), '0.00');
  assert.equal(r.last30d, '20.00');
  assert.equal(r.last7d, '20.00');
  assert.equal(r.perDay, '5.00');
});

test('the anchor before the window covers its first days', () => {
  // Anchor on Dec 31 12:00, next snapshot Jan 2 12:00: 48h, 24h of it inside the window.
  const r = run({
    snapshots: [
      snap('100', new Date(Date.UTC(2025, 11, 31, 12))),
      snap('52', at(2, 12)),
      snap('52', at(30, 12)),
    ],
  });
  assert.equal(dayOf(r, '2026-01-01'), '24.00');
  assert.equal(dayOf(r, '2026-01-02'), '12.00'); // the rest of the pair; then the balance stays flat
  assert.equal(r.coveredDays, 30);
  assert.equal(r.days[0].date, '2026-01-01');
});

test('currency: balance currency first, else the most common charge currency', () => {
  const foreignOnly = run({
    charges: [charge('5', at(28), 'USD')],
    firstChargeAt: at(28),
    snapshots: [snap('100', at(28)), snap('90', at(29)), snap('5', at(29), 'USD')],
  });
  // Every charge is in another currency, so the RUB balance history is used.
  assert.equal(foreignOnly.source, 'snapshots');
  assert.equal(foreignOnly.currency, 'RUB');
  assert.equal(foreignOnly.last30d, '10.00');

  const noBalance = run({
    balanceCurrency: null,
    charges: [
      charge('1', at(20), 'USD'),
      charge('2', at(21), 'EUR'),
      charge('3', at(22), 'USD'),
      charge('4', at(23), 'EUR'),
      charge('9', at(24), 'GBP'),
    ],
    firstChargeAt: at(20),
  });
  // USD and EUR tie on count; EUR wins alphabetically, the others are dropped.
  assert.equal(noBalance.currency, 'EUR');
  assert.equal(noBalance.source, 'charges');
  assert.equal(noBalance.last30d, '6.00');
});

test('postpaid accounts and accounts without data have no source', () => {
  const snapshots = [snap('100', at(20)), snap('50', at(25))];
  const postpaid = run({ useSnapshots: false, snapshots });
  assert.equal(postpaid.source, null);
  assert.equal(postpaid.last30d, null);
  assert.equal(postpaid.perDay, null);
  assert.equal(postpaid.coveredDays, 0);
  assert.equal(postpaid.days.length, 30);
  assert.ok(postpaid.days.every((d) => d.amount === null));

  assert.equal(run({}).source, null);
  assert.equal(run({ snapshots: [snap('100', at(20))] }).source, null); // one point is no interval
});

test('days add up to last30d and today is excluded', () => {
  // Uneven split: 10 over 3 days (3.333..) rounds per day, the total is the sum of rounded days.
  const r = run({
    snapshots: [
      snap('100', at(27)),
      snap('90', at(30)),
      snap('90', at(31)),
      snap('0', new Date(NOW.getTime() - HOUR)),
    ],
  });
  assert.equal(r.days.length, 30);
  assert.equal(r.days[29].date, '2026-01-30');
  assert.ok(!r.days.some((d) => d.date === '2026-01-31'));
  const sum = r.days.reduce((acc, d) => (d.amount ? acc.add(d.amount) : acc), new Decimal(0));
  assert.equal(sum.toFixed(2), r.last30d);
  assert.equal(r.last30d, '9.99'); // today's 90 -> 0 drop is outside the window
  assert.equal(dayOf(r, '2026-01-27'), '3.33');
});
