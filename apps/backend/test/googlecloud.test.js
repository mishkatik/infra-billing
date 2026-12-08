const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const {
  mapGoogleCloudCosts,
  invoiceMonth,
} = require('../dist/connectors/googlecloud/googlecloud.mapper');
const {
  googleCloudCredentialsSchema,
} = require('../dist/connectors/googlecloud/googlecloud.types');

const vm = '//compute.googleapis.com/projects/test-project/zones/us-central1-a/instances/vm1';
const asset = {
  name: vm,
  assetType: 'compute.googleapis.com/Instance',
  displayName: 'vm1',
  location: 'us-central1-a',
};
const row = (...fields) => ({ f: fields.map((v) => ({ v })) });

test('matches resource costs and groups only unmatched costs, including credits', () => {
  const data = mapGoogleCloudCosts(
    [asset],
    [
      row('202611', 'compute', 'Compute', 'USD', vm, '9.25'),
      row('202611', 'compute', 'Compute', 'USD', vm, '-1.25'),
      row('202612', 'compute', 'Compute', 'USD', vm, '4.00'),
      row('202612', 'compute', 'Compute', 'USD', '', '2.50'),
    ],
    '202612',
  );
  const machine = data.services.find((s) => s.name === 'vm1');
  const category = data.services.find((s) => s.meta.category);
  assert.equal(machine.cost.toString(), '8');
  assert.equal(machine.meta.monthToDate, '4.00');
  assert.equal(category.cost.toString(), '2.5');
  assert.equal(data.payments.length, 3);
  assert.equal(
    data.payments.reduce((sum, p) => sum + Number(p.amount), 0),
    14.5,
  );
  assert.equal(new Set(data.payments.map((p) => p.externalId)).size, 3);
  assert.equal(mapGoogleCloudCosts([asset], [], '202612').services[0].cost.toString(), '0');
});

test('rejects incomplete assets and mixed currency instead of syncing partial data', () => {
  assert.throws(() => mapGoogleCloudCosts([{}], [], '202612'));
  assert.throws(() =>
    mapGoogleCloudCosts(
      [],
      [row('202612', 'a', 'A', 'USD', '', '1'), row('202612', 'a', 'A', 'EUR', '', '1')],
      '202612',
    ),
  );
  assert.equal(invoiceMonth(new Date('2027-01-03T00:00:00Z'), -1), '202612');
});

test('requires detailed export and valid project and service account key', () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const token = JSON.stringify({
    type: 'service_account',
    client_email: 'x@test-project.iam.gserviceaccount.com',
    private_key: privateKey,
  });
  const input = {
    projectName: 'test-project',
    accountId: 'billing-project.dataset.gcp_billing_export_resource_v1_A_B_C',
    token,
  };
  assert.equal(googleCloudCredentialsSchema.safeParse(input).success, true);
  assert.equal(
    googleCloudCredentialsSchema.safeParse({
      ...input,
      accountId: 'billing-project.dataset.gcp_billing_export_v1_A_B_C',
    }).success,
    false,
  );
  assert.equal(
    googleCloudCredentialsSchema.safeParse({ ...input, projectName: '' }).success,
    false,
  );
});

test('loads all pages before returning services and caches billing results', async (t) => {
  const assetSdk = require('@googleapis/cloudasset');
  const bigquerySdk = require('@googleapis/bigquery');
  const inventoryCalls = [];
  const billingCalls = [];
  t.mock.method(assetSdk, 'cloudasset', () => ({
    v1: {
      searchAllResources: async (params) => {
        inventoryCalls.push(params);
        return {
          data: params.pageToken ? { results: [asset] } : { results: [], nextPageToken: 'next' },
        };
      },
    },
  }));
  t.mock.method(bigquerySdk, 'bigquery', () => ({
    jobs: {
      query: async (params) => {
        billingCalls.push(params);
        return { data: { jobComplete: false, jobReference: { jobId: 'job1', location: 'EU' } } };
      },
      getQueryResults: async (params) => {
        billingCalls.push(params);
        return {
          data: {
            jobComplete: true,
            rows: [row(invoiceMonth(new Date(), 0), 'compute', 'Compute', 'USD', vm, '1.23')],
          },
        };
      },
    },
  }));
  const { GoogleCloudConnector } = require('../dist/connectors/googlecloud/googlecloud.connector');
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const connector = new GoogleCloudConnector({
    projectName: 'test-project',
    accountId: 'billing-project.dataset.gcp_billing_export_resource_v1_A_B_C',
    token: JSON.stringify({
      type: 'service_account',
      client_email: 'x@test-project.iam.gserviceaccount.com',
      private_key: privateKey,
    }),
  });
  const signal = AbortSignal.timeout(10000);
  assert.equal((await connector.fetchServices(signal))[0].name, 'vm1');
  assert.equal((await connector.fetchPayments(signal))[0].amount.toString(), '1.23');
  assert.equal(inventoryCalls.length, 2);
  assert.equal(inventoryCalls[1].pageToken, 'next');
  assert.equal(billingCalls.length, 2);
  assert.equal(
    billingCalls[0].requestBody.queryParameters.find((p) => p.name === 'project').parameterValue
      .value,
    'test-project',
  );
  assert.equal(billingCalls[1].location, 'EU');
});

test('fails without returning partial inventory if a later page is denied', async (t) => {
  const assetSdk = require('@googleapis/cloudasset');
  const bigquerySdk = require('@googleapis/bigquery');
  t.mock.method(assetSdk, 'cloudasset', () => ({
    v1: {
      searchAllResources: async ({ pageToken }) => {
        if (pageToken) throw Object.assign(new Error('denied'), { response: { status: 403 } });
        return { data: { results: [asset], nextPageToken: 'next' } };
      },
    },
  }));
  let queried = false;
  t.mock.method(bigquerySdk, 'bigquery', () => ({
    jobs: {
      query: async () => {
        queried = true;
      },
    },
  }));
  const { GoogleCloudConnector } = require('../dist/connectors/googlecloud/googlecloud.connector');
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const connector = new GoogleCloudConnector({
    projectName: 'test-project',
    accountId: 'billing-project.dataset.gcp_billing_export_resource_v1_A_B_C',
    token: JSON.stringify({
      type: 'service_account',
      client_email: 'x@test-project.iam.gserviceaccount.com',
      private_key: privateKey,
    }),
  });
  await assert.rejects(connector.fetchServices(AbortSignal.timeout(10000)), /HTTP 403/);
  assert.equal(queried, false);
});

test('keeps ledger identity stable when an asset becomes visible', () => {
  const rows = [row('202612', 'compute', 'Compute', 'USD', vm, '5')];
  const before = mapGoogleCloudCosts([], rows, '202612');
  const after = mapGoogleCloudCosts([asset], rows, '202612');
  assert.equal(before.payments[0].externalId, after.payments[0].externalId);
  assert.notEqual(before.payments[0].serviceExternalId, after.payments[0].serviceExternalId);
});

test('reconciles imported charges atomically within only the requested window', async () => {
  const { PaymentsRepository } = require('../dist/repositories/payments/payments.repository');
  const calls = [];
  const tx = {
    payment: {
      upsert: async (value) => calls.push(['upsert', value]),
      deleteMany: async (value) => calls.push(['delete', value]),
    },
  };
  const repo = new PaymentsRepository({ $transaction: async (run) => run(tx) });
  const from = new Date('2026-11-01T00:00:00Z');
  const to = new Date('2027-01-01T00:00:00Z');
  const row = {
    externalId: 'googlecloud:charge:abc',
    amount: '1.00',
    currency: 'USD',
    type: 'charge',
    description: null,
    paymentDate: from,
    serviceUuid: null,
  };
  await repo.reconcileImportedCharges(
    'account',
    'provider',
    'googlecloud:charge:',
    [row],
    from,
    to,
  );
  assert.equal(calls[0][0], 'upsert');
  assert.equal(calls[1][0], 'delete');
  assert.deepEqual(calls[1][1].where, {
    accountUuid: 'account',
    externalId: { startsWith: 'googlecloud:charge:', notIn: [row.externalId] },
    paymentDate: { gte: from, lt: to },
  });
});
