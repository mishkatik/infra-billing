const test = require('node:test');
const assert = require('node:assert/strict');
const { CloudRuConnector } = require('../dist/connectors/cloudru/cloudru.connector');

const credentials = { accountId: 'contract', token: 'key-id', secretKey: 'key-secret' };

test('authenticates once, follows billing pages and aggregates current non-deleted usage', async () => {
  const connector = new CloudRuConnector(credentials);
  const signal = new AbortController().signal;
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - 2);
  const day = date.toISOString().slice(0, 10);
  const usage = { usedate: `${day}T00:00:00+03:00`, servname: 'Compute', amount_nds: 0.006 };
  let authRequests = 0;
  connector.http.post = async (url, body, config) => {
    authRequests++;
    assert.equal(url, 'https://iam.api.cloud.ru/api/v1/auth/token');
    assert.deepEqual(body, { keyId: credentials.token, secret: credentials.secretKey });
    assert.equal(config.signal, signal);
    return { data: { access_token: 'session-token' } };
  };
  const pages = [
    {
      consumptions: [
        { ...usage, id: 'a' },
        { ...usage, id: 'b' },
      ],
      next_page_token: 'next',
    },
    {
      consumptions: [
        { ...usage, id: 'a' },
        { ...usage, id: 'deleted', is_delete: true, amount_nds: 500 },
        { ...usage, id: 'credit', amount_nds: -0.001 },
      ],
    },
  ];
  let requests = 0;
  connector.http.get = async (url, config) => {
    assert.equal(url, 'https://organization.api.cloud.ru/v2/consumption');
    assert.equal(config.signal, signal);
    assert.equal(config.headers.Authorization, 'Bearer session-token');
    assert.equal(config.params.agreement_id, credentials.accountId);
    assert.equal(config.params['page_filter.page_token'], requests ? 'next' : undefined);
    return { data: pages[requests++] };
  };
  assert.deepEqual(await connector.fetchAccount(signal), { balance: null, currency: 'RUB' });
  const payments = await connector.fetchPayments(signal);
  assert.equal(authRequests, 1);
  assert.equal(requests, 2);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].date.toISOString(), `${day}T00:00:00.000Z`);
  assert.equal(payments[0].amount.toString(), '0.011');
  assert.equal(payments[0].description, 'Compute');
  assert.equal(payments[0].currency, 'RUB');
});

test('rejects malformed or looping billing pages without retaining the failed result', async () => {
  const connector = new CloudRuConnector(credentials);
  const signal = new AbortController().signal;
  connector.http.post = async () => ({ data: { access_token: 'session-token' } });
  connector.http.get = async () => ({ data: {} });
  await assert.rejects(connector.fetchAccount(signal), /invalid consumption response/);

  connector.http.get = async () => ({ data: { consumptions: [], next_page_token: 'loop' } });
  await assert.rejects(connector.fetchAccount(signal), /repeated pagination token/);

  connector.http.get = async () => ({ data: { consumptions: [] } });
  assert.deepEqual(await connector.fetchPayments(signal), []);
});

test('requires complete credentials and preserves stored keys when editing the agreement', () => {
  const { ProviderCredentialsService } = require('../dist/providers/provider-credentials.service');
  const service = new ProviderCredentialsService({
    encrypt: (value) => Buffer.from(value),
    decrypt: (value) => Buffer.from(value).toString(),
  });
  assert.throws(() => service.buildCredentials('cloudru', {}), /Cloud.ru agreement ID/);
  assert.throws(
    () => service.buildCredentials('cloudru', { accountId: 'contract', token: 'key-id' }),
    /Cloud.ru agreement ID/,
  );

  const stored = service.buildCredentials('cloudru', credentials);
  const edited = service.buildCredentials('cloudru', { accountId: ' other-contract ' }, stored);
  assert.deepEqual(service.hints('cloudru', edited), {
    accountId: 'other-contract',
    hasToken: true,
    hasSecretKey: true,
  });
  assert.deepEqual(service.reveal('cloudru', edited), {
    token: credentials.token,
    secretKey: credentials.secretKey,
  });
  assert.equal(service.buildCredentials('cloudru', {}, edited), null);
});
