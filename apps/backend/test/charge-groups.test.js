// Folding daily charges into monthly rows on the payments page. Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Decimal } = require('decimal.js');
const { collapseCharges } = require('../dist/common/charge-groups.js');

const ACC = '11111111-1111-4111-8111-111111111111';
const PROV = '22222222-2222-4222-8222-222222222222';
const SRV = '33333333-3333-4333-8333-333333333333';

let seq = 0;
const pay = (date, over = {}) => ({
  uuid: `p-${++seq}`,
  providerUuid: PROV,
  accountUuid: ACC,
  serviceUuid: SRV,
  type: 'charge',
  currency: 'RUB',
  description: null,
  externalId: null,
  createdAt: new Date(date),
  updatedAt: new Date(date),
  ...over,
  amount: new Decimal(over.amount ?? '2.42'),
  amountOverride: over.amountOverride ? new Decimal(over.amountOverride) : null,
  paymentDate: new Date(date),
});

test('folds 3+ charges of a service in a month, keeps the rest in place', () => {
  const rows = [
    pay('2026-12-03T00:00:00Z'),
    pay('2026-12-02T12:00:00Z', { type: 'topup', amount: '500' }),
    pay('2026-12-02T00:00:00Z', { amountOverride: '1.00' }),
    pay('2026-12-01T00:00:00Z'),
    pay('2026-11-30T00:00:00Z'),
    pay('2026-11-29T00:00:00Z'),
  ];
  const out = collapseCharges(rows);
  assert.equal(out.length, 4);
  const [group, topup, ...november] = out;
  assert.equal(group.month, '2026-12');
  assert.equal(group.count, 3);
  assert.equal(group.amount, '5.84'); // the override counts instead of the recorded amount
  assert.deepEqual(
    group.items.map((p) => p.paymentDate),
    ['2026-12-03T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
  );
  assert.equal(topup.type, 'topup');
  // Only two charges in November: below the threshold, shown as they are.
  assert.deepEqual(
    november.map((p) => p.count ?? 'row'),
    ['row', 'row'],
  );
});

test('services and currencies never share a group', () => {
  const other = '44444444-4444-4444-8444-444444444444';
  const rows = [
    pay('2026-12-05T00:00:00Z'),
    pay('2026-12-05T00:00:00Z', { serviceUuid: other }),
    pay('2026-12-04T00:00:00Z', { currency: 'USD' }),
    pay('2026-12-04T00:00:00Z'),
    pay('2026-12-03T00:00:00Z', { serviceUuid: other }),
    pay('2026-12-03T00:00:00Z'),
    pay('2026-12-02T00:00:00Z', { serviceUuid: other }),
  ];
  const out = collapseCharges(rows);
  assert.deepEqual(
    out.map((r) => (r.count ? `${r.serviceUuid}:${r.count}` : r.currency)),
    [`${SRV}:3`, `${other}:3`, 'USD'],
  );
});
