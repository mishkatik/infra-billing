const test = require('node:test');
const assert = require('node:assert/strict');
const { VkCloudConnector } = require('../dist/connectors/vkcloud/vkcloud.connector');

const credentials = { username: 'me@example.com', password: 'secret', projectId: 'os-project' };
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const catalog = [
  {
    type: 'compute',
    endpoints: [
      { interface: 'public', region: 'RegionOne', url: 'https://infra.mail.ru:8774/v2.1/' },
      // Kazakhstan answers 500 for a Moscow project; the stub throws on any unexpected URL.
      { interface: 'public', region: 'kz', url: 'https://kz.infra.mail.ru:8774/v2.1' },
    ],
  },
  { type: 'compute', endpoints: [{ interface: 'internal', url: 'http://internal:8774/v2.1' }] },
  {
    type: 'network',
    endpoints: [{ interface: 'public', region: 'RegionOne', url: 'https://infra.mail.ru:9696' }],
  },
];

function stub(connector, options = {}) {
  const {
    report = [],
    servers = [],
    floatingips = [],
    ports = [],
    domain = 'users',
    username = credentials.username,
  } = options;
  const calls = { auth: 0, report: 0, urls: [] };
  connector.http.post = async (url, body) => {
    calls.auth++;
    assert.equal(url, 'https://infra.mail.ru/infra/identity/v3/auth/tokens');
    assert.deepEqual(body.auth.identity.password.user, {
      domain: { name: domain },
      name: username,
      password: credentials.password,
    });
    assert.deepEqual(body.auth.scope, { project: { id: credentials.projectId } });
    return {
      headers: { 'x-subject-token': 'tok' },
      data: { token: { project: { id: 'os-project', name: 'mcs42' }, catalog } },
    };
  };
  connector.http.get = async (url, config) => {
    assert.equal(config.headers['X-Auth-Token'], 'tok');
    calls.urls.push(url);
    if (url.endsWith('/balances/amount')) return { data: { base: 1234.5, bonus: 100 } };
    if (url.endsWith('/reports/lite-granular')) {
      calls.report++;
      assert.equal(config.params.timezone, 'UTC');
      return { data: { items: report } };
    }
    if (url === 'https://infra.mail.ru:8774/v2.1/servers/detail') return { data: { servers } };
    if (url === 'https://infra.mail.ru:9696/v2.0/floatingips') return { data: { floatingips } };
    if (url === 'https://infra.mail.ru:9696/v2.0/ports') return { data: { ports } };
    throw new Error(`unexpected ${url}`);
  };
  return calls;
}

const row = (resource_id, money, d, extra = {}) => ({
  pid: 'mcs42',
  usage_day: day(d),
  service_code: 'ias',
  service_name: 'IaaS',
  resource_id,
  resource_type: 'compute',
  money,
  bonus: '0',
  labels: {},
  ...extra,
});

test('balance is the personal account only, PID falls back to the Keystone project name', async () => {
  const connector = new VkCloudConnector(credentials);
  const calls = stub(connector);
  const signal = new AbortController().signal;
  const account = await connector.fetchAccount(signal);
  assert.equal(account.balance.toString(), '1234.5');
  assert.equal(account.currency, 'RUB');
  assert.equal(
    calls.urls[0],
    'https://msk.cloud.vk.ru/billing/public/v1/projects/mcs42/balances/amount',
  );
});

test('service users authenticate in the service-users domain', async () => {
  const username = 'svc-0a96ff52199f405a876183cf2d5e68d8-Bill';
  const connector = new VkCloudConnector({ ...credentials, username });
  const calls = stub(connector, { username, domain: 'service-users' });
  const account = await connector.fetchAccount(new AbortController().signal);
  assert.equal(account.balance.toString(), '1234.5');
  assert.equal(calls.auth, 1);
});

test('VMs carry attached disk and IP cost, other live resources become services', async () => {
  const connector = new VkCloudConnector({ ...credentials, pid: 'mcs7' });
  const calls = stub(connector, {
    servers: [
      {
        id: 'vm1',
        name: 'web',
        status: 'ACTIVE',
        flavor: { id: 'f1' },
        'os-extended-volumes:volumes_attached': [{ id: 'disk1' }],
        addresses: {
          ext: [
            { addr: '10.0.0.5', 'OS-EXT-IPS:type': 'fixed' },
            { addr: '203.0.113.5', 'OS-EXT-IPS:type': 'floating' },
          ],
        },
      },
    ],
    floatingips: [{ id: 'fip1', floating_ip_address: '203.0.113.5' }],
    ports: [
      { id: 'port1', device_id: 'vm1' },
      { id: 'orphan', device_id: null },
    ],
    report: [
      row('vm1', '10', 2),
      row('vm1', '10', 3),
      row('disk1', '2', 2, { resource_type: 'volume' }),
      row('fip1', '1', 2, { resource_type: 'ip_external' }),
      row('port1', '1', 2, { resource_type: 'external_port' }),
      // Paid from the bonus account: priced, but no money charge.
      row('bucket1', '0', 1, {
        bonus: '0.5',
        service_code: 's3h',
        service_name: 'S3',
        resource_type: 'storage',
      }),
      row('gone-disk', '3', 20, { resource_type: 'volume' }),
    ],
  });
  const signal = new AbortController().signal;
  const services = await connector.fetchServices(signal);
  assert.equal(calls.auth, 1);
  assert.ok(calls.urls.some((u) => u.includes('/projects/mcs7/')));

  const vm = services.find((s) => s.externalId === 'vm1');
  // 10 a day + 2 disk + 1 IP + 1 external port, averaged per billed day; daily = metered.
  assert.equal(vm.cost.toString(), '14');
  assert.equal(vm.period, 'daily');
  assert.equal(vm.name, 'web');
  assert.equal(vm.type, 'vps');
  assert.deepEqual(vm.meta.ips, ['10.0.0.5', '203.0.113.5']);

  const bucket = services.find((s) => s.externalId === 'bucket1');
  assert.equal(bucket.type, 'storage');
  assert.equal(bucket.cost.toString(), '0.5');
  assert.ok(!(await connector.fetchPayments(signal)).some((p) => p.description === 'S3'));
  assert.ok(!services.some((s) => ['disk1', 'fip1', 'port1', 'gone-disk'].includes(s.externalId)));

  // The report is shared with fetchPayments within one sync.
  const payments = await connector.fetchPayments(signal);
  assert.equal(calls.report, 1);
  const ias = payments.find(
    (p) => p.date.toISOString().startsWith(day(2)) && p.description === 'IaaS',
  );
  assert.equal(ias.amount.toString(), '14');
  assert.equal(ias.type, 'charge');
  assert.ok(ias.externalId.startsWith('vkcloud:charge:'));
});

test('charges use money only and drop days that round to zero', async () => {
  const connector = new VkCloudConnector(credentials);
  stub(connector, {
    report: [row('vm1', '0.001', 2, { bonus: '50' }), row('vm1', '0.002', 2), row('vm2', '1.5', 3)],
  });
  const payments = await connector.fetchPayments(new AbortController().signal);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount.toString(), '1.5');
});

test('report amounts accept scientific notation', async () => {
  const connector = new VkCloudConnector(credentials);
  stub(connector, {
    report: [
      row('vm1', '1.5E+0', 2, { bonus: '5e-1' }),
      row('bucket1', '0', 2, {
        bonus: '5E-1',
        service_code: 's3h',
        service_name: 'S3',
        resource_type: 'storage',
      }),
    ],
  });
  const signal = new AbortController().signal;
  const payments = await connector.fetchPayments(signal);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].amount.toString(), '1.5');
  const services = await connector.fetchServices(signal);
  const bucket = services.find((s) => s.externalId === 'bucket1');
  assert.equal(bucket.cost.toString(), '0.5');
});

test('credentials: required fields, merge on edit, form field mapping', () => {
  assert.throws(() => new VkCloudConnector({ username: 'x' }), /incomplete credentials/);
  const { ProviderCredentialsService } = require('../dist/providers/provider-credentials.service');
  const service = new ProviderCredentialsService({
    encrypt: (value) => Buffer.from(value),
    decrypt: (value) => Buffer.from(value).toString(),
  });
  assert.throws(() => service.buildCredentials('vkcloud', { username: 'x' }), /VK Cloud/);
  const stored = service.buildCredentials('vkcloud', {
    username: credentials.username,
    password: credentials.password,
    accountId: credentials.projectId,
  });
  const edited = service.buildCredentials('vkcloud', { projectName: 'mcs9' }, stored);
  assert.deepEqual(service.hints('vkcloud', edited), {
    username: credentials.username,
    accountId: credentials.projectId,
    projectName: 'mcs9',
    hasPassword: true,
  });
  assert.deepEqual(service.reveal('vkcloud', edited), { password: credentials.password });
  assert.equal(service.buildCredentials('vkcloud', {}, edited), null);
});

test('daily cost skips the partial creation day', () => {
  const { averageDailyCost } = require('../dist/connectors/common/usage');
  const to = new Date('2026-12-11T00:00:00Z');
  const cost = averageDailyCost(
    [
      // Created mid-day on the 9th: parts of the same day are summed, then the day is dropped.
      { resourceId: 'vm', day: '2026-12-09', amount: '1.81' },
      { resourceId: 'vm', day: '2026-12-09', amount: '9.47' },
      { resourceId: 'vm', day: '2026-12-10', amount: '46.30' },
      // Billed since the window start: the first day may be a full one, kept.
      { resourceId: 's3', day: '2026-11-11', amount: '4' },
      { resourceId: 's3', day: '2026-11-12', amount: '6' },
      // A single day is all there is.
      { resourceId: 'new', day: '2026-12-10', amount: '3' },
    ],
    to,
  );
  assert.equal(cost.get('vm').toString(), '46.3');
  assert.equal(cost.get('s3').toString(), '5');
  assert.equal(cost.get('new').toString(), '3');
});
