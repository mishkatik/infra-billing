// Two logins at one hoster are separate accounts of one provider. Their syncs must not step on
// each other: the same external id on both is two services, a charge links to the service of its
// own account, and a service that vanished from one account's API doesn't switch off the other's.
// The merge folds a duplicate provider in by relabelling its accounts before moving them, so the
// moved rows never collide with the target's labels mid-transaction.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SyncService } = require('../dist/sync/sync.service.js');
const { ServicesRepository } = require('../dist/repositories/services/services.repository.js');
const { PaymentsRepository } = require('../dist/repositories/payments/payments.repository.js');
const { ProvidersRepository } = require('../dist/repositories/providers/providers.repository.js');
const { mergedLabels } = require('../dist/providers/provider-rules.js');

const provider = { uuid: 'p1', name: 'Hetzner', kind: 'hetzner', faviconLink: null };

// In-memory stand-ins that honour the same keys as the real repositories.
function build(apiByAccount) {
  const services = [];
  const payments = [];
  const errors = [];
  const accounts = {
    findByUuid: async (uuid) => ({
      uuid,
      providerUuid: provider.uuid,
      label: uuid === 'a1' ? null : 'second',
      isEnabled: true,
      credentialsEnc: uuid,
      provider,
    }),
    updateBalance: async () => {},
    markSynced: async () => {},
    recordSyncError: async (uuid, message) => errors.push(`${uuid}: ${message}`),
  };
  const servicesRepo = {
    findByExternalId: async (accountUuid, externalId) =>
      services.find((s) => s.accountUuid === accountUuid && s.externalId === externalId) ?? null,
    create: async (data) => {
      const row = {
        uuid: `s${services.length + 1}`,
        nameOverridden: false,
        typeOverridden: false,
        costOverridden: false,
        ...data,
      };
      services.push(row);
      return row;
    },
    update: async (uuid, data) =>
      Object.assign(
        services.find((s) => s.uuid === uuid),
        data,
      ),
    deactivateMissing: async (accountUuid, seen) => {
      for (const s of services) {
        if (s.accountUuid === accountUuid && s.isManaged && !seen.includes(s.externalId)) {
          s.isActive = false;
        }
      }
    },
    listExternalIds: async (accountUuid) =>
      services
        .filter((s) => s.accountUuid === accountUuid)
        .map((s) => ({ uuid: s.uuid, externalId: s.externalId })),
  };
  const paymentsRepo = {
    upsertExternal: async (accountUuid, providerUuid, externalId, data) =>
      payments.push({ accountUuid, providerUuid, externalId, ...data }),
  };
  const run = (status, servicesFound = 0, error = null) => ({
    id: 1n,
    accountUuid: 'x',
    status,
    servicesFound,
    error,
    startedAt: new Date(),
    finishedAt: new Date(),
  });
  const syncRuns = {
    createRunning: async () => run('running'),
    markOk: async (_id, found) => run('ok', found),
    markError: async (_id, message) => run('error', 0, message),
  };
  const connectors = {
    // The decrypted "token" is the account uuid, so each account gets its own API answer.
    create: (_kind, token) => ({
      fetchAccount: async () => ({ balance: null, currency: 'EUR' }),
      fetchServices: async () => apiByAccount[token].services,
      fetchPayments: async () => apiByAccount[token].payments ?? [],
    }),
  };
  const crypto = { decrypt: (enc) => enc };
  const svc = new SyncService(
    {},
    accounts,
    servicesRepo,
    paymentsRepo,
    { record: async () => {} },
    syncRuns,
    {},
    crypto,
    {},
    connectors,
    {},
  );
  return { svc, services, payments, errors };
}

const server = (externalId, name) => ({
  externalId,
  name,
  type: 'vps',
  cost: 5,
  period: 'monthly',
  currency: 'EUR',
});

test('the same external id on two accounts is two services, each charge links to its own', async () => {
  const api = {
    a1: { services: [server('srv-1', 'one')] },
    a2: {
      services: [server('srv-1', 'two')],
      payments: [
        {
          externalId: 'expense:1',
          serviceExternalId: 'srv-1',
          amount: 5,
          currency: 'EUR',
          type: 'charge',
          date: new Date('2026-10-01T00:00:00Z'),
        },
      ],
    },
  };
  const { svc, services, payments, errors } = build(api);
  assert.equal((await svc.syncAccount('a1')).status, 'ok');
  assert.equal((await svc.syncAccount('a2')).status, 'ok');
  assert.deepEqual(errors, []);

  assert.equal(services.length, 2);
  assert.deepEqual(
    services.map((s) => [s.accountUuid, s.providerUuid, s.name]),
    [
      ['a1', 'p1', 'one'],
      ['a2', 'p1', 'two'],
    ],
  );
  assert.equal(payments.length, 1);
  assert.equal(payments[0].accountUuid, 'a2');
  assert.equal(payments[0].providerUuid, 'p1');
  assert.equal(payments[0].serviceUuid, services[1].uuid);
});

test("a server gone from one account's API leaves the other account's twin active", async () => {
  const api = {
    a1: { services: [server('srv-1', 'one')] },
    a2: { services: [server('srv-1', 'two')] },
  };
  const { svc, services } = build(api);
  await svc.syncAccount('a1');
  await svc.syncAccount('a2');
  api.a1.services = [];
  await svc.syncAccount('a1');
  assert.deepEqual(
    services.map((s) => [s.accountUuid, s.isActive]),
    [
      ['a1', false],
      ['a2', true],
    ],
  );
});

// The in-memory stubs above mirror the real queries; check the real ones are keyed by account.
function recordingPrisma() {
  const calls = [];
  const model = (name) =>
    new Proxy(
      {},
      {
        get:
          (_t, op) =>
          async (...args) => {
            calls.push([`${name}.${String(op)}`, args[0]]);
            return op === 'findUniqueOrThrow' ? { uuid: 'target', accounts: [] } : null;
          },
      },
    );
  const prisma = {
    service: model('service'),
    payment: model('payment'),
    provider: model('provider'),
    providerAccount: model('providerAccount'),
    $transaction: async (fn) => fn(prisma),
  };
  return { prisma, calls };
}

test('sync lookups and deactivation are scoped to the account', async () => {
  const { prisma, calls } = recordingPrisma();
  const services = new ServicesRepository(prisma);
  const payments = new PaymentsRepository(prisma);
  await services.findByExternalId('a2', 'srv-1');
  await services.deactivateMissing('a2', ['srv-1']);
  await payments.upsertExternal('a2', 'p1', 'expense:1', { amount: '1.00' });
  assert.deepEqual(calls[0][1].where, {
    accountUuid_externalId: { accountUuid: 'a2', externalId: 'srv-1' },
  });
  assert.equal(calls[1][1].where.accountUuid, 'a2');
  assert.deepEqual(calls[2][1].where, {
    accountUuid_externalId: { accountUuid: 'a2', externalId: 'expense:1' },
  });
  assert.equal(calls[2][1].create.providerUuid, 'p1');
});

test('merge relabels the moved accounts before re-parenting them, then drops the source', async () => {
  const { prisma, calls } = recordingPrisma();
  const repo = new ProvidersRepository(prisma);
  await repo.merge('source', 'target', [{ uuid: 'a9', label: 'Acme 2' }], { loginUrl: 'x' });
  assert.deepEqual(
    calls.map(([op]) => op),
    [
      'providerAccount.update',
      'providerAccount.updateMany',
      'provider.update',
      'provider.delete',
      'provider.findUniqueOrThrow',
    ],
  );
  assert.deepEqual(calls[0][1], { where: { uuid: 'a9' }, data: { label: 'Acme 2' } });
  assert.deepEqual(calls[1][1], {
    where: { providerUuid: 'source' },
    data: { providerUuid: 'target' },
  });
  assert.deepEqual(calls[3][1], { where: { uuid: 'source' } });
});

test('merged labels stay within the 64-character API limit, suffix included', () => {
  const long = 'x'.repeat(80);
  const [first, second] = mergedLabels(
    long,
    [
      { uuid: 'a1', label: null },
      { uuid: 'a2', label: long },
    ],
    [],
  );
  assert.equal(first.label, 'x'.repeat(64));
  assert.equal(second.label, `${'x'.repeat(60)} (2)`);
});

// A synced price is a cost in a period and a currency. The form's restore button puts all three
// back, so a hand-priced monthly service must not get a daily figure as its monthly price.
test('sync records the synced price with its period and currency, even when overridden', async () => {
  const daily = { externalId: 'srv-9', name: 'nine', type: 'vps', cost: 93, period: 'daily' };
  const { svc, services } = build({ a1: { services: [daily] }, a2: { services: [] } });
  services.push({
    uuid: 's0',
    accountUuid: 'a1',
    providerUuid: 'p1',
    externalId: 'srv-9',
    isManaged: true,
    nameOverridden: false,
    typeOverridden: false,
    costOverridden: true,
    cost: 3000,
    period: 'monthly',
    currency: 'RUB',
    meta: {},
  });
  assert.equal((await svc.syncAccount('a1')).status, 'ok');
  const s = services.find((x) => x.uuid === 's0');
  // The owner's price stays...
  assert.equal(s.cost, 3000);
  assert.equal(s.period, 'monthly');
  assert.equal(s.currency, 'RUB');
  // ...and the provider's one is on record as a whole.
  assert.equal(s.meta.syncedCost, '93.00');
  assert.equal(s.meta.syncedPeriod, 'daily');
  assert.equal(s.meta.syncedCurrency, 'EUR'); // no currency from the connector → the account's
});
