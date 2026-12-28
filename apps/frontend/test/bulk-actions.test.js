// Unit tests for renewing services: date math, one payment per renewal, partial failures.
// Node strips the types from the .ts source itself, so no build is needed.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bumpedDate,
  needingSwitch,
  remainingSelection,
  renewalKey,
  renewService,
  runForEach,
} from '../src/pages/services/bulkActions.ts';

const service = (over = {}) => ({
  uuid: 'a',
  period: 'monthly',
  nextBillingAt: '2027-01-01T00:00:00.000Z',
  ...over,
});

/** Records the calls; `failMove` makes the date update fail for those uuids. */
const steps = ({ failPay = [], failMove = [] } = {}) => {
  const calls = [];
  return {
    calls,
    failMove,
    paid: new Set(),
    pay: async (s) => {
      if (failPay.includes(s.uuid)) throw new Error('pay failed');
      calls.push(`pay ${s.uuid}`);
    },
    moveDate: async (s, next) => {
      if (failMove.includes(s.uuid)) throw new Error('move failed');
      calls.push(`move ${s.uuid} ${next.slice(0, 10)}`);
    },
  };
};

test('each period moves by its own step', () => {
  const next = (period) => bumpedDate(service({ period }));
  assert.equal(next('daily'), '2027-01-02T00:00:00.000Z');
  assert.equal(next('weekly'), '2027-01-08T00:00:00.000Z');
  assert.equal(next('monthly'), '2027-02-01T00:00:00.000Z');
  assert.equal(next('quarterly'), '2027-04-01T00:00:00.000Z');
  assert.equal(next('yearly'), '2028-01-01T00:00:00.000Z');
  assert.equal(next('hourly'), '2027-02-01T00:00:00.000Z');
  assert.equal(next('onetime'), '2027-02-01T00:00:00.000Z');
});

test('a month-end date is clamped to the shorter month', () => {
  const s = service({ nextBillingAt: '2027-01-31T00:00:00.000Z' });
  assert.equal(bumpedDate(s), '2027-02-28T00:00:00.000Z');
});

test('the UTC calendar date is kept in any browser timezone', () => {
  const original = process.env.TZ;
  try {
    for (const tz of ['America/Los_Angeles', 'UTC', 'Pacific/Auckland']) {
      process.env.TZ = tz;
      assert.equal(bumpedDate(service()), '2027-02-01T00:00:00.000Z', tz);
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('a service without a billing date is neither paid nor moved', async () => {
  const st = steps();
  await renewService(service({ nextBillingAt: null }), st);
  assert.deepEqual(st.calls, []);
});

test('the payment is recorded before the date moves', async () => {
  const st = steps();
  await renewService(service(), st);
  assert.deepEqual(st.calls, ['pay a', 'move a 2027-02-01']);
});

test('without pay only the date moves', async () => {
  const st = steps();
  await renewService(service(), { ...st, pay: undefined });
  assert.deepEqual(st.calls, ['move a 2027-02-01']);
});

test('a failed payment leaves the date alone and is paid on retry', async () => {
  const st = steps({ failPay: ['a'] });
  await assert.rejects(renewService(service(), st), /pay failed/);
  assert.deepEqual(st.calls, []);
  const retry = { ...steps(), paid: st.paid };
  await renewService(service(), retry);
  assert.deepEqual(retry.calls, ['pay a', 'move a 2027-02-01']);
});

test('a retry after a failed date update does not pay twice', async () => {
  const st = steps({ failMove: ['a'] });
  await assert.rejects(renewService(service(), st), /move failed/);
  st.failMove.length = 0;
  await renewService(service(), st);
  assert.deepEqual(st.calls, ['pay a', 'move a 2027-02-01']);
});

test('a finished renewal does not suppress later payments', async () => {
  const st = steps();
  await renewService(service(), st);
  // The next period, and the same date again after it was moved back by hand.
  await renewService(service({ nextBillingAt: '2027-02-01T00:00:00.000Z' }), st);
  await renewService(service(), st);
  assert.equal(st.calls.filter((c) => c === 'pay a').length, 3);
});

test('one failure does not stop the rest and is reported with its service', async () => {
  const [a, b, c] = ['a', 'b', 'c'].map((uuid) => service({ uuid }));
  const st = steps({ failMove: ['b'] });
  const failed = await runForEach([a, b, c], (s) => renewService(s, st));
  assert.deepEqual(
    failed.map((f) => [f.service.uuid, f.error.message]),
    [['b', 'move failed']],
  );
  assert.deepEqual(st.calls, ['pay a', 'move a 2027-02-01', 'pay b', 'pay c', 'move c 2027-02-01']);
});

test('a renewal paid but not moved is recognisable afterwards', async () => {
  const st = steps({ failMove: ['a'] });
  await assert.rejects(renewService(service(), st));
  assert.ok(st.paid.has(renewalKey(service())));
  assert.ok(!st.paid.has(renewalKey(service({ nextBillingAt: '2027-02-01T00:00:00.000Z' }))));
});

test('only failed and untouched services stay selected', () => {
  const [a, b] = ['a', 'b'].map((uuid) => service({ uuid }));
  const failed = [{ service: b, error: new Error('x') }];
  assert.deepEqual([...remainingSelection(new Set(['a', 'b', 'c']), [a, b], failed)], ['b', 'c']);
  assert.deepEqual([...remainingSelection(new Set(['a', 'b']), [a, b], [])], []);
});

test('bulk on/off skips services already in that state', () => {
  const on = service({ uuid: 'on', isActive: true });
  const off = service({ uuid: 'off', isActive: false });
  assert.deepEqual(needingSwitch([on, off], false), [on]);
  assert.deepEqual(needingSwitch([on, off], true), [off]);
});

test('services are processed one at a time, in order', async () => {
  let running = 0;
  const seen = [];
  const targets = ['a', 'b', 'c'].map((uuid) => service({ uuid }));
  await runForEach(targets, async (s) => {
    running += 1;
    assert.equal(running, 1);
    await new Promise((r) => setTimeout(r, 1));
    running -= 1;
    seen.push(s.uuid);
  });
  assert.deepEqual(seen, ['a', 'b', 'c']);
});
