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
  await connector.fetchPayments(signal);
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
  await assert.rejects(connector.fetchPayments(signal), /invalid consumption response/);

  connector.http.get = async () => ({ data: { consumptions: [], next_page_token: 'loop' } });
  await assert.rejects(connector.fetchPayments(signal), /repeated pagination token/);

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
    projectName: null,
    hasToken: true,
    hasSecretKey: true,
  });
  assert.deepEqual(service.reveal('cloudru', edited), {
    token: credentials.token,
    secretKey: credentials.secretKey,
  });
  assert.equal(service.buildCredentials('cloudru', {}, edited), null);
});

test('reads the balance and lists VMs with attached disk and IP costs, detached ones and buckets', async () => {
  const connector = new CloudRuConnector({ ...credentials, tenantId: 'tenant' });
  const signal = new AbortController().signal;
  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const row = (id, resource_id, amount_nds, d) => ({
    id,
    resource_id,
    amount_nds,
    servname: 'x',
    usedate: `${day(d)}T00:00:00Z`,
  });
  connector.http.post = async () => ({ data: { access_token: 'session-token' } });
  const lists = {
    vms: [{ id: 'vm1', name: 'web', state: 'running', flavor: { name: 'small', cpu: 1, ram: 1 } }],
    disks: [
      { id: 'disk1', name: 'web-disk', vms: [{ id: 'vm1' }] },
      { id: 'disk2', name: 'spare', size: 20, vms: [] },
    ],
    'floating-ips': [{ id: 'ip1', ip_address: '203.0.113.5', vm: { id: 'vm1' } }],
  };
  let s3Auth;
  connector.http.get = async (url, config) => {
    if (url.startsWith('https://billing.api.cloud.ru/v1/agreement/contract')) {
      return { data: { active: true, balance: '38.59' } };
    }
    if (url === 'https://organization.api.cloud.ru/v3/projects') {
      return { data: { projects: [{ id: 'p1', name: 'Main' }], next_page_token: '' } };
    }
    if (url === 'https://organization.api.cloud.ru/v2/consumption') {
      return {
        data: {
          consumptions: [
            row('a', 'vm1', 2, 2),
            row('b', 'vm1', 1, 3), // vm1's creation day is skipped: 2/day → 60
            row('c', 'disk1', 0.5, 2), // 15
            row('d', 'ip1', 0.1, 2), // 3
            row('e', 'disk2', 1, 2), // 30
            row('f', 'tenant.media', 0.01, 2), // 0.3
            row('g', 'vm1', 100, 40), // older than the 30-day cost window
          ],
        },
      };
    }
    if (url === 'https://s3.cloud.ru/') {
      s3Auth = config.headers.Authorization;
      return {
        status: 200,
        data: '<ListAllMyBucketsResult><Buckets><Bucket><Name>media</Name></Bucket></Buckets></ListAllMyBucketsResult>',
      };
    }
    const path = url.replace('https://compute.api.cloud.ru/api/v1/', '');
    assert.equal(config.params.project_id, 'p1');
    return { data: { items: lists[path], total: lists[path].length } };
  };

  const account = await connector.fetchAccount(signal);
  assert.equal(account.balance.toString(), '38.59');
  const services = await connector.fetchServices(signal);
  const byId = Object.fromEntries(services.map((s) => [s.externalId, s]));
  assert.deepEqual(Object.keys(byId).sort(), ['disk2', 'tenant.media', 'vm1']);
  assert.equal(byId.vm1.cost.toString(), '78');
  assert.equal(byId.vm1.type, 'vps');
  assert.equal(byId.vm1.nextBilling, null);
  assert.deepEqual(byId.vm1.meta.ips, []);
  assert.equal(byId.disk2.cost.toString(), '30');
  assert.equal(byId['tenant.media'].name, 'media');
  assert.equal(byId['tenant.media'].cost.toString(), '0.3');
  assert.match(
    s3Auth,
    /^AWS4-HMAC-SHA256 Credential=tenant:key-id\/\d{8}\/ru-central-1\/s3\/aws4_request/,
  );
});
