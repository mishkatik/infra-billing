// Manual payments that an import has since brought in too: matching and the guarded removal.
// Run against the compiled dist.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Decimal } = require('decimal.js');
const { matchDuplicatePayments } = require('../dist/common/duplicate-payments.js');
const { ProviderAccountsService } = require('../dist/providers/provider-accounts.service.js');

const ACC = '11111111-1111-4111-8111-111111111111';
const PROV = '22222222-2222-4222-8222-222222222222';

let seq = 0;
const pay = (over) => ({
  uuid: `p-${++seq}`,
  providerUuid: PROV,
  accountUuid: ACC,
  serviceUuid: null,
  type: 'topup',
  currency: 'RUB',
  description: null,
  externalId: null,
  createdAt: new Date('2026-11-12T00:00:00Z'),
  updatedAt: new Date('2026-11-12T00:00:00Z'),
  ...over,
  amount: new Decimal(over.amount ?? '2000'),
  paymentDate: new Date(over.paymentDate),
});
const imported = (id, over) => pay({ externalId: `sel:txn:primary:${id}`, ...over });

const ids = (pairs) => pairs.map((p) => `${p.manual.uuid}→${p.imported.uuid}`);

test('a manual top-up pairs with the import of the same amount within 3 days', () => {
  const m = pay({ uuid: 'm1', paymentDate: '2026-11-06' }); // a date-only entry
  const i = imported(1, { uuid: 'i1', paymentDate: '2026-11-06T07:15:00Z' });
  assert.deepEqual(ids(matchDuplicatePayments([m], [i])), ['m1→i1']);
});

test('different amount, currency, type or a 4-day gap is not a duplicate', () => {
  const m = pay({ uuid: 'm1', paymentDate: '2026-11-06', amount: '2000.00' });
  const others = [
    imported(1, { paymentDate: '2026-11-06T07:00:00Z', amount: '2000.01' }),
    imported(2, { paymentDate: '2026-11-06T07:00:00Z', currency: 'EUR' }),
    imported(3, { paymentDate: '2026-11-06T07:00:00Z', type: 'charge' }),
    imported(4, { paymentDate: '2026-11-10T00:00:01Z' }),
  ];
  assert.deepEqual(matchDuplicatePayments([m], others), []);
  // 2000 and 2000.00 are the same money.
  const same = imported(5, { uuid: 'i5', paymentDate: '2026-11-08', amount: '2000' });
  assert.deepEqual(ids(matchDuplicatePayments([m], [same])), ['m1→i5']);
});

test('same-sized top-ups days apart pair one-to-one by the closest date', () => {
  // Five equal top-ups in a week, each also entered by hand.
  const days = ['2026-11-03', '2026-11-04', '2026-11-06', '2026-11-07', '2026-11-09'];
  const manual = days.map((d) => pay({ uuid: `m${d.slice(-2)}`, paymentDate: d }));
  const imports = days.map((d, n) =>
    imported(n, { uuid: `i${d.slice(-2)}`, paymentDate: `${d}T18:00:00Z` }),
  );
  assert.deepEqual(ids(matchDuplicatePayments(manual, imports)), [
    'm09→i09',
    'm07→i07',
    'm06→i06',
    'm04→i04',
    'm03→i03',
  ]);
});

test('an import is used once: a second manual entry of the same payment stays', () => {
  const a = pay({ uuid: 'ma', paymentDate: '2026-11-06' });
  const b = pay({ uuid: 'mb', paymentDate: '2026-11-07' });
  const i = imported(1, { uuid: 'i1', paymentDate: '2026-11-06T10:00:00Z' });
  assert.deepEqual(ids(matchDuplicatePayments([b, a], [i])), ['ma→i1']);
});

test('a date-only entry pairs with that day, not the previous evening', () => {
  // Manual entries on the 4th and 6th among imports on the 3rd, 4th, 6th and 7th.
  const m04 = pay({ uuid: 'm04', paymentDate: '2026-11-04' });
  const m06 = pay({ uuid: 'm06', paymentDate: '2026-11-06' });
  const imports = [
    imported(3, { uuid: 'i03', paymentDate: '2026-11-03T18:20:00Z' }),
    imported(4, { uuid: 'i04', paymentDate: '2026-11-04T19:10:00Z' }),
    imported(6, { uuid: 'i06', paymentDate: '2026-11-06T07:15:00Z' }),
    imported(7, { uuid: 'i07', paymentDate: '2026-11-07T19:40:00Z' }),
  ];
  assert.deepEqual(ids(matchDuplicatePayments([m04, m06], imports)), ['m06→i06', 'm04→i04']);
});

test('a taken import moves to another one when that pairs one more duplicate', () => {
  const a = pay({ uuid: 'ma', paymentDate: '2026-11-05' });
  // Only i1 is close enough to b; a can do with i0 as well.
  const b = pay({ uuid: 'mb', paymentDate: '2026-11-08T10:00:00Z' });
  const i0 = imported(0, { uuid: 'i0', paymentDate: '2026-11-03T12:00:00Z' });
  const i1 = imported(1, { uuid: 'i1', paymentDate: '2026-11-05T13:00:00Z' });
  assert.deepEqual(ids(matchDuplicatePayments([a, b], [i0, i1])), ['mb→i1', 'ma→i0']);
});

function makeService({ manual, imports, account = { uuid: ACC } }) {
  const deleted = [];
  const payments = {
    listForAccount: async (uuid, source) => {
      assert.equal(uuid, ACC);
      return source === 'manual' ? manual : imports;
    },
    deleteManual: async (uuid, uuids) => {
      assert.equal(uuid, ACC);
      deleted.push(...uuids);
      return uuids.length;
    },
  };
  const accounts = { findByUuid: async (uuid) => (uuid === ACC ? account : null) };
  return { svc: new ProviderAccountsService(accounts, null, payments), deleted };
}

test('duplicatePayments returns API-shaped pairs', async () => {
  const m = pay({ uuid: 'm1', paymentDate: '2026-11-06', description: 'SBP' });
  const i = imported(1, { uuid: 'i1', paymentDate: '2026-11-06T07:15:00Z' });
  const { svc } = makeService({ manual: [m], imports: [i] });
  const { items } = await svc.duplicatePayments(ACC);
  assert.equal(items.length, 1);
  assert.equal(items[0].manual.uuid, 'm1');
  assert.equal(items[0].manual.amount, '2000.00');
  assert.equal(items[0].manual.externalId, null);
  assert.equal(items[0].imported.externalId, 'sel:txn:primary:1');
  assert.equal(items[0].imported.paymentDate, '2026-11-06T07:15:00.000Z');
});

test('removal re-checks: only chosen payments that are still duplicates go', async () => {
  const m1 = pay({ uuid: 'm1', paymentDate: '2026-11-06' });
  const m2 = pay({ uuid: 'm2', paymentDate: '2026-11-07', amount: '1500' });
  const lone = pay({ uuid: 'lone', paymentDate: '2026-10-01', amount: '500' }); // cash, no import
  const i1 = imported(1, { uuid: 'i1', paymentDate: '2026-11-06T07:00:00Z' });
  const i2 = imported(2, { uuid: 'i2', paymentDate: '2026-11-07T07:00:00Z', amount: '1500' });
  const { svc, deleted } = makeService({ manual: [m1, m2, lone], imports: [i1, i2] });
  // m2 left unticked; `lone` and the imported row are not duplicates and must survive.
  const res = await svc.removeDuplicatePayments(ACC, ['m1', 'lone', 'i1']);
  assert.deepEqual(res, { deleted: 1 });
  assert.deepEqual(deleted, ['m1']);
});

test('nothing left to remove → no delete call', async () => {
  const { svc, deleted } = makeService({ manual: [], imports: [] });
  assert.deepEqual(await svc.removeDuplicatePayments(ACC, ['m1']), { deleted: 0 });
  assert.deepEqual(deleted, []);
});

test('unknown account → 404', async () => {
  const { svc } = makeService({ manual: [], imports: [] });
  await assert.rejects(
    svc.duplicatePayments('33333333-3333-4333-8333-333333333333'),
    (e) => e.getStatus() === 404,
  );
});
