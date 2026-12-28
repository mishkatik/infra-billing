// An account the owner switched off must be refused before anything is written: no SyncRun row,
// no lastSyncError, nothing for the sync-error alert to pick up. Manual providers are refused the
// same way, one guard earlier. Syncing a provider fans out over its enabled accounts only.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SyncService } = require('../dist/sync/sync.service.js');

// The constructor only stores its dependencies, so plain stubs are enough: the guards under test
// run before any other collaborator is touched, and createRunning is the first write after them.
function build(provider, accounts) {
  const started = [];
  const providers = {
    findWithAccounts: async () => ({ ...provider, accounts }),
  };
  const accountsRepo = {
    findByUuid: async (uuid) => {
      const a = accounts.find((x) => x.uuid === uuid);
      return a ? { ...a, provider } : null;
    },
    listSyncable: async () => [],
  };
  const syncRuns = {
    createRunning: async (accountUuid) => {
      started.push(accountUuid);
      throw new Error('stop: createRunning reached');
    },
  };
  const svc = new SyncService(providers, accountsRepo, {}, {}, {}, syncRuns, {}, {}, {}, {}, {});
  return { svc, started };
}

const provider = { uuid: 'p1', name: 'Hetzner', kind: 'hetzner', faviconLink: null };
const account = (uuid, isEnabled) => ({
  uuid,
  providerUuid: 'p1',
  label: uuid === 'a1' ? null : uuid,
  isEnabled,
  credentialsEnc: null,
});

test('a disabled account is refused with 400 before a sync run is created', async () => {
  const { svc, started } = build(provider, [account('a1', false)]);
  await assert.rejects(
    () => svc.syncAccount('a1'),
    (e) => e.getStatus() === 400 && /disabled/.test(e.message),
  );
  assert.deepEqual(started, []);
});

test('an enabled account passes the guard and reaches createRunning', async () => {
  const { svc, started } = build(provider, [account('a1', true)]);
  await assert.rejects(() => svc.syncAccount('a1'), /createRunning reached/);
  assert.deepEqual(started, ['a1']);
});

test('a manual provider is refused regardless of the switch', async () => {
  const manual = { ...provider, kind: 'manual' };
  const { svc, started } = build(manual, [account('a1', false)]);
  await assert.rejects(
    () => svc.syncAccount('a1'),
    (e) => e.getStatus() === 400 && /Manual/.test(e.message),
  );
  await assert.rejects(
    () => svc.syncProvider('p1'),
    (e) => e.getStatus() === 400 && /Manual/.test(e.message),
  );
  assert.deepEqual(started, []);
});

test('syncing a provider runs only its enabled accounts and summarises them', async () => {
  const { svc, started } = build(provider, [
    account('a1', true),
    account('a2', false),
    account('a3', true),
  ]);
  // createRunning throws here, so both enabled accounts count as failed.
  assert.deepEqual(await svc.syncProvider('p1'), { total: 2, ok: 0, failed: 2 });
  assert.deepEqual(started.sort(), ['a1', 'a3']);
});

test('a provider whose accounts are all disabled is refused with 400', async () => {
  const { svc, started } = build(provider, [account('a1', false)]);
  await assert.rejects(
    () => svc.syncProvider('p1'),
    (e) => e.getStatus() === 400 && /disabled/.test(e.message),
  );
  assert.deepEqual(started, []);
});

test('syncAll reports only what listSyncable returns', async () => {
  const { svc } = build(provider, [account('a1', true)]);
  assert.deepEqual(await svc.syncAll(), { total: 0, ok: 0, failed: 0 });
});
