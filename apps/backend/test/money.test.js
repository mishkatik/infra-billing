// Unit tests for cost normalization and billing period stepping. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const Decimal = require('decimal.js');
const { PERIODS } = require('@infra/shared');
const { monthlyCost, periodStep } = require('../dist/common/money.js');

test('monthlyCost normalizes each period to a monthly value', () => {
  assert.equal(monthlyCost(new Decimal('1200'), 'monthly').toString(), '1200');
  assert.equal(monthlyCost(new Decimal('1200'), 'yearly').toString(), '100');
  assert.equal(monthlyCost(new Decimal('300'), 'quarterly').toString(), '100');
  assert.equal(monthlyCost(new Decimal('1'), 'weekly').toString(), '4.3452380952380952381'); // 730/168
  assert.equal(
    monthlyCost(new Decimal('7'), 'weekly').toDecimalPlaces(10).toString(),
    monthlyCost(new Decimal('1'), 'daily').toDecimalPlaces(10).toString(),
  );
  assert.equal(monthlyCost(new Decimal('100'), 'weekly').toFixed(2), '434.52');
  assert.equal(monthlyCost(new Decimal('1'), 'hourly').toString(), '730');
  assert.equal(monthlyCost(new Decimal('1'), 'daily').toString(), '30.416666666666666667'); // 730/24
  assert.equal(monthlyCost(new Decimal('5000'), 'onetime').toString(), '0');
});

test('periodStep returns the expected step for every billing period', () => {
  assert.deepEqual(periodStep('monthly'), { n: 1, u: 'month' });
  assert.deepEqual(periodStep('hourly'), { n: 1, u: 'month' });
  assert.deepEqual(periodStep('quarterly'), { n: 3, u: 'month' });
  assert.deepEqual(periodStep('weekly'), { n: 1, u: 'week' });
  assert.deepEqual(periodStep('daily'), { n: 1, u: 'day' });
  assert.deepEqual(periodStep('yearly'), { n: 1, u: 'year' });
  assert.equal(periodStep('onetime'), null);

  for (const period of PERIODS) {
    assert.notEqual(periodStep(period), undefined, period);
  }

  const step = periodStep('weekly');
  assert.equal(dayjs('2026-12-01').add(step.n, step.u).format('YYYY-MM-DD'), '2026-12-08');
});

test('weekly forecast loop produces 4 charges across January 2027 starting Jan 4', () => {
  const step = periodStep('weekly');
  const start = dayjs('2027-01-01');
  const end = dayjs('2027-02-01');
  let d = dayjs('2027-01-04');
  const dates = [];
  while (d.isBefore(end)) {
    if (!d.isBefore(start)) dates.push(d.format('YYYY-MM-DD'));
    d = d.add(step.n, step.u);
  }
  assert.deepEqual(dates, ['2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']);
});
