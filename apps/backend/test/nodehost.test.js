const test = require('node:test');
const assert = require('node:assert/strict');
const { NodehostConnector } = require('../dist/connectors/nodehost/nodehost.connector.js');
const { resolveLedgerIds } = require('../dist/common/ledger-identity.js');

const topup = { type: 'topup', amount: 100, method: 'sbp', at: '2026-08-01T10:00:00Z' };
const charge = { type: 'server_charge', amount: -8.5, name: 'web-1', at: '2026-08-02T09:00:00Z' };
const full = [
  { ...charge, serverId: 'srv' },
  { ...topup, ref: 'abc' },
];
async function fetchLedger(data) {
  const c = new NodehostConnector('fixture');
  c.http.defaults.adapter = async (config) => ({
    data: { data },
    status: 200,
    headers: {},
    config,
  });
  return (await c.fetchPayments(new AbortController().signal)).map((p) => ({
    ...p,
    paymentDate: p.date,
    amount: p.amount.toFixed(2),
  }));
}

test('NodeHost imports both documented rows, then promotes their ids in place', async () => {
  const initial = await fetchLedger([topup, charge]);
  assert.equal(initial.length, 2);
  assert.equal(initial[1].serviceExternalId, undefined);
  const records = new Map();
  function apply(rows) {
    for (const { row, lookupId, externalId } of resolveLedgerIds(rows, [...records.values()])) {
      const uuid = records.get(lookupId)?.uuid ?? Symbol();
      records.delete(lookupId);
      records.set(externalId, { ...row, uuid, externalId });
    }
  }
  apply(initial);
  const uuids = [...records.values()].map((p) => p.uuid);
  apply(await fetchLedger([charge, { ...topup, at: '2026-08-01T12:00:00+02:00' }]));
  apply(await fetchLedger(full));
  apply(await fetchLedger(full));
  assert.equal(records.size, 2);
  assert.equal(records.get('topup:abc').uuid, uuids[0]);
  const linked = [...records.values()].find((p) => p.type === 'charge');
  assert.equal(linked.uuid, uuids[1]);
  assert.equal(linked.serviceExternalId, 'srv');
  apply(initial);
  assert.equal(records.size, 2);
  assert.equal(records.get('topup:abc').uuid, uuids[0]);
});

test('NodeHost refuses ambiguous matches, but keeps separately identified same-value payments', async () => {
  const anon = await fetchLedger([topup]);
  const distinct = await fetchLedger([
    { ...topup, ref: 'a' },
    { ...topup, ref: 'b' },
  ]);
  assert.equal(resolveLedgerIds(distinct, []).length, 2);
  assert.throws(() => resolveLedgerIds([...anon, ...anon], []), /duplicate/i);
  assert.throws(() => resolveLedgerIds([...anon, distinct[0]], []), /ambiguous/i);
  assert.throws(() => resolveLedgerIds(distinct, anon), /ambiguous/i);
  assert.throws(() => resolveLedgerIds(anon, distinct), /ambiguous/i);
  const corrected = await fetchLedger([{ ...topup, ref: 'a', amount: 101 }]);
  const matches = resolveLedgerIds([...anon, ...corrected], [distinct[0]]);
  assert.equal(new Set(matches.map((m) => m.externalId)).size, 2);
});

test('NodeHost rejects malformed known entries rather than returning a partial feed', async () => {
  for (const bad of [
    { ...charge, amount: 'bad' },
    { ...charge, at: 'invalid' },
    { ...topup, amount: -1 },
  ]) {
    await assert.rejects(fetchLedger([topup, bad]), /invalid .* entry/);
  }
  assert.equal((await fetchLedger([{ type: 'future_kind' }, charge])).length, 1);
});
