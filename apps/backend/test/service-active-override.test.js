// A service the owner switched off must stay off when the provider keeps returning it; switching
// it back on hands it to sync again. A service that only vanished from the API (not switched off
// by the owner) comes back on when the provider returns it.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SyncService } = require('../dist/sync/sync.service.js');
const { ServicesService } = require('../dist/services/services.service.js');

const provider = { uuid: 'p1', name: 'Hetzner', kind: 'hetzner', faviconLink: null };

function managed(overrides) {
  return {
    uuid: 's1',
    accountUuid: 'a1',
    providerUuid: 'p1',
    externalId: 'srv-1',
    name: 'old name',
    type: 'vps',
    isManaged: true,
    isActive: true,
    nameOverridden: false,
    typeOverridden: false,
    costOverridden: false,
    activeOverridden: false,
    meta: {},
    ...overrides,
  };
}

// In-memory stand-ins for the repositories a sync of one account touches.
function buildSync(services, apiServices) {
  const servicesRepo = {
    findByExternalId: async (accountUuid, externalId) =>
      services.find((s) => s.accountUuid === accountUuid && s.externalId === externalId) ?? null,
    create: async (data) => services.push({ uuid: `s${services.length + 1}`, ...data }),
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
  };
  const run = (status) => ({
    id: 1n,
    accountUuid: 'a1',
    status,
    servicesFound: 0,
    error: null,
    startedAt: new Date(),
    finishedAt: new Date(),
  });
  const accounts = {
    findByUuid: async (uuid) => ({
      uuid,
      providerUuid: 'p1',
      label: null,
      isEnabled: true,
      credentialsEnc: 'token',
      provider,
    }),
    markSynced: async () => {},
    recordSyncError: async (_uuid, message) => assert.fail(message),
  };
  const syncRuns = {
    createRunning: async () => run('running'),
    markOk: async () => run('ok'),
    markError: async () => run('error'),
  };
  const connectors = {
    create: () => ({
      fetchAccount: async () => ({ balance: null, currency: 'EUR' }),
      fetchServices: async () => apiServices,
    }),
  };
  return new SyncService(
    {},
    accounts,
    servicesRepo,
    {},
    {},
    syncRuns,
    {},
    { decrypt: (enc) => enc },
    {},
    connectors,
    {},
  );
}

const fromApi = [
  { externalId: 'srv-1', name: 'new name', type: 'vps', cost: 5, period: 'monthly' },
];

test('sync keeps a service the owner switched off switched off, but still refreshes it', async () => {
  const services = [managed({ isActive: false, activeOverridden: true })];
  assert.equal((await buildSync(services, fromApi).syncAccount('a1')).status, 'ok');
  assert.equal(services[0].isActive, false);
  assert.equal(services[0].activeOverridden, true);
  assert.equal(services[0].name, 'new name');
  assert.equal(services[0].meta.syncedName, 'new name');
});

test('sync switches back on a service that only vanished from the API', async () => {
  const services = [managed({ isActive: false })];
  assert.equal((await buildSync(services, fromApi).syncAccount('a1')).status, 'ok');
  assert.equal(services[0].isActive, true);
});

test('a switched-off service gone from the API stays off', async () => {
  const services = [managed({ isActive: false, activeOverridden: true })];
  assert.equal((await buildSync(services, []).syncAccount('a1')).status, 'ok');
  assert.equal(services[0].isActive, false);
});

test('switching off pins the service against sync, switching on releases it', async () => {
  const row = managed({ cost: 5 });
  const writes = [];
  const servicesRepo = {
    findByUuid: async () => row,
    update: async (_uuid, data) => {
      writes.push(data);
      return Object.assign(row, data);
    },
  };
  const svc = new ServicesService(servicesRepo, {}, {});
  assert.equal((await svc.update('s1', { isActive: false })).isActive, false);
  assert.equal((await svc.update('s1', { isActive: true })).isActive, true);
  assert.deepEqual(writes, [
    { isActive: false, activeOverridden: true },
    { isActive: true, activeOverridden: false },
  ]);
});
