const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js');
const { BadRequestException } = require('@nestjs/common');
const {
  CONNECTOR_METADATA,
  PROVIDER_KINDS,
  connectorMetadataSchema,
  getConnectorMetadata,
  providerKindSupportsPaymentImport,
  vaultUrlSchema,
} = require('@infra/shared');
const { CryptoService } = require('../dist/crypto/crypto.service');
const { syncErrorMessage } = require('../dist/notifications/messages');
const { ProviderAccountsService } = require('../dist/providers/provider-accounts.service');
const { ProviderCredentialsService } = require('../dist/providers/provider-credentials.service');

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

function makeCrypto() {
  return new CryptoService({ encryptionKey: TEST_ENCRYPTION_KEY });
}

test('CONNECTOR_METADATA covers every ProviderKind with valid schemas', () => {
  assert.equal(CONNECTOR_METADATA.length, PROVIDER_KINDS.length);
  const kinds = new Set(CONNECTOR_METADATA.map((c) => c.kind));
  for (const kind of PROVIDER_KINDS) {
    assert.ok(kinds.has(kind), `Missing connector metadata for ${kind}`);
    const meta = getConnectorMetadata(kind);
    connectorMetadataSchema.parse(meta);
    assert.equal(meta.supportsPaymentImport, providerKindSupportsPaymentImport(kind));
    if (kind === 'manual') {
      assert.equal(meta.syncable, false);
      assert.equal(meta.fields.length, 0);
    } else {
      assert.equal(meta.syncable, true);
      assert.ok(
        meta.fields.some((f) => f.required),
        `Syncable connector ${kind} must declare at least one required field`,
      );
    }
  }
});

test('vaultUrlSchema accepts http(s) and empty string, rejects unsafe schemes', () => {
  assert.equal(vaultUrlSchema.safeParse('').success, true);
  assert.equal(vaultUrlSchema.safeParse('https://vault.example.com/?record=abc').success, true);
  assert.equal(vaultUrlSchema.safeParse('http://10.0.0.5:8080/vault').success, true);
  assert.equal(vaultUrlSchema.safeParse('javascript:alert(1)').success, false);
  assert.equal(vaultUrlSchema.safeParse('data:text/html,<h1>x</h1>').success, false);
  assert.equal(vaultUrlSchema.safeParse('ftp://vault.example.com').success, false);
  assert.equal(
    vaultUrlSchema.safeParse(`https://vault.example.com/${'a'.repeat(500)}`).success,
    false,
  );
});

test('testCredentials verifies candidate credentials dry-run without mutating the account', async () => {
  const crypto = makeCrypto();
  const credentials = new ProviderCredentialsService(crypto);
  const storedEnc = crypto.encrypt('old-token');
  let updateCalled = false;
  let seenToken = null;

  const accountsRepo = {
    async findByUuid(uuid) {
      return {
        uuid,
        providerUuid: '00000000-0000-0000-0000-000000000010',
        label: null,
        isEnabled: true,
        isPostpaid: false,
        proxyUrl: null,
        vaultUrl: null,
        credentialsEnc: storedEnc,
        provider: { kind: 'hetzner' },
      };
    },
    async update() {
      updateCalled = true;
      throw new Error('must not update on dry-run');
    },
  };
  const connectors = {
    create(kind, rawToken) {
      assert.equal(kind, 'hetzner');
      seenToken = rawToken;
      return {
        kind: () => 'hetzner',
        async fetchAccount() {
          return { balance: new Decimal('42.50'), currency: 'EUR' };
        },
        async fetchServices() {
          return [];
        },
      };
    },
  };

  const svc = new ProviderAccountsService(accountsRepo, credentials, {}, crypto, connectors);
  const okRes = await svc.testCredentials('00000000-0000-0000-0000-000000000001', {
    token: 'new-candidate-token',
  });
  assert.deepEqual(okRes, { ok: true, balance: '42.50', currency: 'EUR', error: null });
  assert.equal(seenToken, 'new-candidate-token');
  assert.equal(updateCalled, false);

  // Connector error is surfaced cleanly as { ok: false, error } without throwing.
  const failingConnectors = {
    create() {
      return {
        kind: () => 'hetzner',
        async fetchAccount() {
          throw new Error('HTTP 401: Unauthorized');
        },
        async fetchServices() {
          return [];
        },
      };
    },
  };
  const failSvc = new ProviderAccountsService(
    accountsRepo,
    credentials,
    {},
    crypto,
    failingConnectors,
  );
  const failRes = await failSvc.testCredentials('00000000-0000-0000-0000-000000000001', {
    token: 'bad-token',
  });
  assert.deepEqual(failRes, {
    ok: false,
    balance: null,
    currency: null,
    error: 'HTTP 401: Unauthorized',
  });
});

test('update with validateBeforeSave blocks bad credentials and persists valid ones with vaultUrl', async () => {
  const crypto = makeCrypto();
  const credentials = new ProviderCredentialsService(crypto);
  const storedEnc = crypto.encrypt('working-token');
  let persistedData = null;

  const baseRow = {
    uuid: '00000000-0000-0000-0000-000000000002',
    providerUuid: '00000000-0000-0000-0000-000000000020',
    label: 'main',
    isEnabled: true,
    isPostpaid: false,
    proxyUrl: null,
    vaultUrl: null,
    balance: null,
    balanceCurrency: null,
    balanceSyncedAt: null,
    lastSyncAt: null,
    lastSyncError: null,
    credentialsEnc: storedEnc,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    provider: { kind: 'timeweb' },
  };
  const accountsRepo = {
    async findByUuid() {
      return baseRow;
    },
    async update(_uuid, data) {
      persistedData = data;
      return { ...baseRow, ...data };
    },
  };
  const connectors = {
    create(_kind, rawToken) {
      return {
        kind: () => 'timeweb',
        async fetchAccount() {
          if (rawToken === 'invalid-token') throw new Error('HTTP 401');
          return { balance: new Decimal('100.00'), currency: 'RUB' };
        },
        async fetchServices() {
          return [];
        },
      };
    },
  };

  const svc = new ProviderAccountsService(accountsRepo, credentials, {}, crypto, connectors);
  await assert.rejects(
    () =>
      svc.update(baseRow.uuid, {
        token: 'invalid-token',
        validateBeforeSave: true,
      }),
    BadRequestException,
  );
  assert.equal(persistedData, null);

  const updated = await svc.update(baseRow.uuid, {
    token: 'fresh-valid-token',
    vaultUrl: 'https://vault.example.com/?record=123',
    validateBeforeSave: true,
  });
  assert.ok(persistedData?.credentialsEnc);
  assert.equal(crypto.decrypt(persistedData.credentialsEnc), 'fresh-valid-token');
  assert.equal(updated.vaultUrl, 'https://vault.example.com/?record=123');
});

test('syncErrorMessage renders a safe vault link when vaultUrl is http(s) and ignores unsafe schemes', () => {
  const withVault = syncErrorMessage(
    'Hetzner',
    'HTTP 401',
    'https://console.hetzner.com',
    null,
    'https://vault.example.com/?record=abc&tab=1',
  );
  assert.ok(
    withVault.includes(
      '<a href="https://vault.example.com/?record=abc&amp;tab=1">Открыть доступы в хранилище</a>',
    ),
  );

  const unsafeVault = syncErrorMessage(
    'Hetzner',
    'HTTP 401',
    'https://console.hetzner.com',
    null,
    'javascript:alert(1)',
  );
  assert.ok(!unsafeVault.includes('javascript:'));
  assert.ok(!unsafeVault.includes('хранилище'));
});
