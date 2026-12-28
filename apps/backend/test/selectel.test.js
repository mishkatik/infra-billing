// Unit tests for the Selectel connector. Keystone auth is bypassed by presetting the cached
// tokens; live endpoint shapes were verified against a real account.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SelectelConnector } = require('../dist/connectors/selectel/selectel.connector.js');

// Real shape: final_sum (kopecks) + lowercase currency "rub".
const BALANCES = { data: { settings: { currency: 'rub' }, billings: [{ final_sum: 50025 }] } };

// Nova /servers/detail — note metadata holds a password hash that must NOT leak into meta.
const NOVA = {
  servers: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'web-1',
      status: 'ACTIVE',
      created: '2026-06-17T08:00:00Z',
      flavor: { id: 'flv-1' },
      image: 'img-1',
      'OS-EXT-AZ:availability_zone': 'ru-6a',
      addresses: { nat: [{ addr: '192.0.2.10' }] },
      metadata: { x_sel_server_password_hash: 'SECRET-HASH' },
    },
  ],
};

// fetchPayments asks for every billable product, so the daily charges cover the whole account.
const PAYMENT_PROVIDER_KEYS = [
  'vpc',
  'serverless',
  'mks',
  'dbaas',
  'storage',
  'cdn',
  'vmware',
  'craas',
  'ones',
  'private_storage',
  'mobfarm',
  'ses',
  'inference',
  'netdisk',
];

// Account-level APIs most tests don't exercise: no dedicated servers, no transactions.
function accountApis(url) {
  if (url.includes('/servers/v2/resource')) {
    return { status: 200, data: { status: 'SUCCESS', item_count: 0, result: [] } };
  }
  if (url.includes('/v2/billing/transactions')) {
    return { status: 200, data: { status: 'success', data: [] } };
  }
  return null;
}

function makeConnector(projectName) {
  const conn = new SelectelConnector({
    accountId: '100001',
    username: 'svc',
    password: 'p',
    projectName,
  });
  conn.accountToken = 'acc-token'; // skip account-scoped Keystone
  conn.projectAuth = {
    token: 'proj-token',
    catalog: [
      {
        type: 'compute',
        endpoints: [
          {
            interface: 'public',
            region: 'ru-6',
            url: 'https://ru-6.cloud.api.selcloud.ru/compute/v2.1/',
          },
        ],
      },
    ],
  };
  conn.http = {
    get: async (url) => {
      const account = accountApis(url);
      if (account) return account;
      if (url.includes('/statistic/consumption')) {
        const q = new URL(url).searchParams;
        if (q.get('group_type') === 'project_object_region_metric') return { data: SERVER_COSTS };
        // Pin the payments request exactly: the consumption helper is shared with service costs.
        assert.equal(q.get('group_type'), 'project');
        assert.equal(q.get('period_group_type'), 'day');
        assert.equal(q.get('locale'), 'ru');
        assert.deepEqual(q.getAll('provider_keys'), PAYMENT_PROVIDER_KEYS);
        const now = new Date();
        const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 3, 1));
        assert.equal(q.get('start'), start.toISOString().slice(0, 19));
        assert.ok(Math.abs(Date.parse(`${q.get('end')}Z`) - Date.now()) < 5000);
        return { data: CONSUMPTION };
      }
      return {
        data: url.includes('/v3/balances')
          ? BALANCES
          : url.includes('/servers/detail')
            ? NOVA
            : { servers: [] },
      };
    },
  };
  return conn;
}

// Cost window rows for the server: the VM itself plus its disk and public IP (parent_id → server).
const SERVER_COSTS = {
  data: [
    {
      provider_key: 'vpc',
      object: { id: '11111111-1111-4111-8111-111111111111', name: 'web-1', parent_id: '' },
      value: 58800,
    },
    {
      provider_key: 'vpc',
      object: {
        id: 'vol-1',
        name: 'disk-for-web-1-#1',
        parent_id: '11111111-1111-4111-8111-111111111111',
      },
      value: 2100,
    },
    {
      provider_key: 'vpc',
      object: {
        id: 'fip-1',
        name: '192.0.2.10',
        parent_id: '11111111-1111-4111-8111-111111111111',
      },
      value: 4200,
    },
    // Unrelated objects of the account.
    {
      provider_key: 'vpc',
      object: { id: 'router-x', name: 'router-1', parent_id: 'p1' },
      value: 4200,
    },
    { provider_key: 'storage', object: { id: 'b-1', name: 'web-1', parent_id: '' }, value: 999 },
  ],
};

// Consumption (kopecks) — aggregated to one charge per day, summing all objects/projects.
const CONSUMPTION = {
  data: [
    {
      value: 100,
      period: '2026-06-01T00:00:00',
      provider_key: 'storage',
      object: { id: 'bucket-1' },
    },
    { value: 40, period: '2026-06-01T00:00:00', provider_key: 'vpc', object: { id: 'srv-x' } },
    {
      value: 222,
      period: '2026-06-02T00:00:00',
      provider_key: 'storage',
      object: { id: 'bucket-1' },
    },
  ],
};

test('fetchAccount: balance from final_sum (kopecks → RUB), currency normalized', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '500.25'); // 50025 kopecks / 100
  assert.equal(acc.currency, 'RUB'); // "rub" → ISO uppercase
});

test('fetchServices: lists cloud servers when a project is set; meta has no password hash', async () => {
  const svcs = await makeConnector('assets').fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  const s = svcs[0];
  assert.equal(s.externalId, '11111111-1111-4111-8111-111111111111');
  assert.equal(s.name, 'web-1');
  assert.equal(s.type, 'vps');
  assert.equal(s.countryCode, 'RU'); // ru-6a → RU
  assert.equal(JSON.stringify(s.meta).includes('password_hash'), false); // sanitized
  assert.equal(s.meta.status, 'ACTIVE');
  // Cost = the VM + its disk + its public IP over 7 days: (58800 + 2100 + 4200) / 7 / 100.
  assert.equal(s.cost.toString(), '93');
  assert.equal(s.period, 'daily');
});

test('fetchPayments: consumption → one charge per day (kopecks → RUB), all objects summed', async () => {
  const items = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(items.length, 2); // two days
  const d1 = items.find((i) => i.externalId === 'sel:day:2026-06-01');
  assert.equal(d1.type, 'charge');
  assert.equal(d1.amount.toString(), '1.4'); // (100 + 40) kopecks / 100, across storage + vpc
  assert.equal(d1.currency, 'RUB');
  assert.equal(d1.serviceExternalId, undefined); // aggregated → not linked to a service
  const d2 = items.find((i) => i.externalId === 'sel:day:2026-06-02');
  assert.equal(d2.amount.toString(), '2.22');
});

// --- S3 buckets: Swift listing per region + per-bucket cost from consumption ---
const {
  foldSwiftContainers,
  mapSelectelBucket,
} = require('../dist/connectors/selectel/selectel.mapper.js');

// Real ru-3 listing shape plus an orphaned segment container.
const SWIFT_RU3 = [
  {
    bytes: 1200000000,
    count: 1200,
    name: 'assets',
    last_modified: '2026-04-20T12:00:00.000000',
    storage_policy_index: 0,
  },
  {
    bytes: 2400000000,
    count: 200,
    name: 'assets_s3multipartuploads',
    last_modified: '2026-05-04T12:00:00.000000',
    storage_policy_index: 0,
  },
  { bytes: 10, count: 1, name: 'logs_segments', last_modified: '2026-01-01T00:00:00.000000' },
  {
    bytes: 50000000,
    count: 48,
    name: 'uploads',
    last_modified: '2026-06-05T12:00:00.000000',
    storage_policy_index: 0,
  },
];

function makeS3Connector({
  consumption = [],
  ru3 = { status: 200, data: SWIFT_RU3 },
  ru6 = { status: 403, data: '' },
} = {}) {
  const conn = new SelectelConnector({
    accountId: '100001',
    username: 'svc',
    password: 'p',
    projectName: 'assets',
  });
  conn.accountToken = 'acc-token';
  conn.projectAuth = {
    token: 'proj-token',
    projectId: 'p1',
    catalog: [
      {
        type: 'object-store',
        endpoints: [
          {
            interface: 'public',
            region: 'ru-3',
            url: 'https://swift.ru-3.storage.selcloud.ru/v1/p1',
          },
          {
            interface: 'public',
            region: 'ru-1',
            url: 'https://swift.ru-1.storage.selcloud.ru/v1/p1/',
          },
          { interface: 'public', region: 'kz-1', url: 'https://swift.kz-1.srvstorage.kz/v1/p1' },
          {
            interface: 'public',
            region: 'ru-6',
            url: 'https://swift.ru-6.storage.selcloud.ru/v1/p1',
          },
          {
            interface: 'public',
            region: 'ru-7',
            url: 'https://swift.ru-7.storage.selcloud.ru/v1/p1',
          },
          {
            interface: 'public',
            region: 'gis-1',
            url: 'https://swift.gis-1.storage.selcloud.ru/v1/p1',
          },
          { interface: 'admin', region: 'ru-3', url: 'https://swift-admin.example/v1/p1' },
        ],
      },
    ],
  };
  // Swift answers per region: S3 on but empty (200 []), not enabled (403), gone (404), empty (204).
  const swift = [
    ['https://swift.ru-3.', ru3],
    ['https://swift.ru-1.', { status: 200, data: [] }],
    ['https://swift.kz-1.', { status: 403, data: '' }],
    ['https://swift.ru-7.', { status: 404, data: '' }],
    ['https://swift.gis-1.', { status: 204, data: '' }],
    ['https://swift.ru-6.', ru6],
  ];
  const urls = [];
  conn.http = {
    get: async (url, config) => {
      urls.push(url);
      const account = accountApis(url);
      if (account) return account;
      const hit = swift.find(([prefix]) => url.startsWith(prefix));
      if (hit) {
        const res = hit[1];
        if (res instanceof Error) throw res;
        // Like axios: a status the request's validateStatus rejects becomes an error.
        const accepts = config?.validateStatus ?? ((status) => status < 300);
        if (!accepts(res.status)) throw new Error(`Request failed with status code ${res.status}`);
        return res;
      }
      if (url.includes('/statistic/consumption')) {
        if (consumption instanceof Error) throw consumption;
        return { data: { data: consumption } };
      }
      throw new Error(`unexpected request ${url}`);
    },
  };
  return { conn, urls };
}

const byName = (svcs, name) => svcs.find((s) => s.name === name);

test('fetchServices: S3 buckets from Swift, segment containers folded into their bucket', async () => {
  const { conn, urls } = makeS3Connector();
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(svcs.map((s) => s.name).sort(), ['assets', 'logs_segments', 'uploads']);
  const a = byName(svcs, 'assets');
  assert.equal(a.externalId, 'bucket:p1:ru-3:assets');
  assert.equal(a.type, 'storage');
  assert.equal(a.countryCode, 'RU');
  assert.equal(a.period, 'daily');
  assert.equal(a.meta.region, 'ru-3');
  assert.equal(a.meta.bytes, 1200000000 + 2400000000); // the panel's size includes segments
  assert.equal(a.meta.objects, 1200); // ...its object count doesn't
  assert.equal(a.meta.lastModified, '2026-04-20T12:00:00.000000');
  // An orphaned segment container is still paid for → its own bucket.
  assert.equal(byName(svcs, 'logs_segments').meta.bytes, 10);
  // Regions answering 403/404/204 were asked and contribute nothing.
  assert.ok(svcs.every((s) => s.meta.region === 'ru-3'));
  assert.ok(urls.includes('https://swift.ru-7.storage.selcloud.ru/v1/p1?format=json'));
  assert.ok(urls.includes('https://swift.gis-1.storage.selcloud.ru/v1/p1?format=json'));
  // Public endpoints only, JSON listing, trailing slash trimmed.
  assert.ok(urls.includes('https://swift.ru-3.storage.selcloud.ru/v1/p1?format=json'));
  assert.ok(urls.includes('https://swift.ru-1.storage.selcloud.ru/v1/p1?format=json'));
  assert.equal(
    urls.some((u) => u.includes('swift-admin')),
    false,
  );
});

test('fetchServices: bucket cost = average daily S3 spend over the last 7 full days', async () => {
  const row = (project, region, name, value, key = 'storage') => ({
    provider_key: key,
    project: { id: project },
    object: { name },
    metric: { region },
    value,
  });
  const { conn, urls } = makeS3Connector({
    consumption: [
      row('p1', 'ru-3', 'assets', 700),
      row('p1', 'ru-3', 'assets_s3multipartuploads', 1400), // segments count toward the bucket
      row('p1', 'ru-3', 'ID project - p1', 7000), // panel/API requests, no bucket
      row('p2', 'ru-3', 'uploads', 7000), // another project
      row('p1', 'ru-1', 'uploads', 7000), // same name in another region
      row('p1', 'ru-3', 'uploads', 7000, 'vpc'), // a server named like the bucket
    ],
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(byName(svcs, 'assets').cost.toString(), '3'); // (700 + 1400) / 7 days / 100
  assert.equal(byName(svcs, 'uploads').cost.toString(), '0');
  assert.equal(byName(svcs, 'logs_segments').cost.toString(), '0');

  const q = new URL(urls.find((u) => u.includes('/statistic/consumption'))).searchParams;
  assert.equal(q.get('group_type'), 'project_object_region_metric');
  assert.equal(q.get('period_group_type'), 'all');
  assert.deepEqual(q.getAll('provider_keys'), PAYMENT_PROVIDER_KEYS);
  // Seven full days in Moscow wall-clock time (the API's zone); the end bound includes the hour
  // stamped at it, so the request stops at 23:59:59 to get exactly 168 hours.
  const moscowMidnight = new Date(Date.now() + 3 * 3600000);
  moscowMidnight.setUTCHours(0, 0, 0, 0);
  assert.equal(q.get('end'), new Date(moscowMidnight.getTime() - 1000).toISOString().slice(0, 19));
  assert.equal(
    q.get('start'),
    new Date(moscowMidnight.getTime() - 7 * 86400000).toISOString().slice(0, 19),
  );
});

test('fetchServices: unreadable consumption → buckets without a cost (the sync keeps the old one)', async () => {
  const { conn } = makeS3Connector({
    consumption: new Error('Request failed with status code 403'),
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 3);
  for (const s of svcs) assert.equal(s.cost, undefined);
});

// One S3 row is enough to mark ru-3 as a region the project pays for.
const PAID_RU3 = [
  {
    provider_key: 'storage',
    project: { id: 'p1' },
    object: { name: 'assets' },
    metric: { region: 'ru-3' },
    value: 700,
  },
];

test('fetchServices: a failing region where the project pays for S3 fails the sync', async () => {
  const { conn } = makeS3Connector({ ru3: { status: 503, data: '' }, consumption: PAID_RU3 });
  await assert.rejects(
    conn.fetchServices(new AbortController().signal),
    /Selectel: object storage ru-3: .*503/,
  );
});

test('fetchServices: no buckets → no consumption request', async () => {
  const { conn, urls } = makeS3Connector({ ru3: { status: 200, data: [] } });
  assert.deepEqual(await conn.fetchServices(new AbortController().signal), []);
  assert.equal(
    urls.some((u) => u.includes('/statistic/consumption')),
    false,
  );
});

test('foldSwiftContainers: nested segment containers fold into the root bucket, in any order', () => {
  const [b, ...rest] = foldSwiftContainers(
    [
      { name: 'a.file-segments', bytes: 3, count: 1 },
      { name: 'a', bytes: 1, count: 5 },
      { name: 'a_segments', bytes: 2, count: 1 },
      { name: 'a_segments_segments', bytes: 4, count: 1 },
    ],
    'ru-1',
  );
  assert.equal(rest.length, 0);
  assert.equal(b.name, 'a');
  assert.equal(b.bytes, 10);
  assert.equal(b.objects, 5);
  assert.deepEqual(b.containers.sort(), [
    'a',
    'a.file-segments',
    'a_segments',
    'a_segments_segments',
  ]);
});

test('mapSelectelBucket: country from the pool prefix (gis pools are in Moscow)', () => {
  const bucket = (region) => ({ region, name: 'x', containers: ['x'], bytes: 0, objects: 0 });
  assert.equal(mapSelectelBucket(bucket('gis-1'), 'p1').countryCode, 'RU');
  assert.equal(mapSelectelBucket(bucket('kz-1'), 'p1').countryCode, 'KZ');
  assert.equal(mapSelectelBucket(bucket('ru-3-56312'), 'p1').countryCode, 'RU');
  assert.equal(mapSelectelBucket(bucket('ru-3'), 'p1').cost, undefined); // no consumption → unset
});

test('fetchServices: an unexpected Swift body fails the listing instead of hiding buckets', async () => {
  const { conn } = makeS3Connector({
    ru3: { status: 200, data: 'assets\nuploads\n' },
    consumption: PAID_RU3,
  });
  await assert.rejects(
    conn.fetchServices(new AbortController().signal),
    /Selectel: object storage ru-3: unexpected listing response/,
  );
});

test('fetchServices: a sync timeout during the cost lookup still fails the sync', async () => {
  const controller = new AbortController();
  const { conn } = makeS3Connector();
  const get = conn.http.get;
  conn.http.get = async (url, opts) => {
    if (url.includes('/statistic/consumption')) {
      controller.abort();
      throw new Error('canceled');
    }
    return get(url, opts);
  };
  await assert.rejects(conn.fetchServices(controller.signal), /canceled/);
});

// --- Cloud costs: routers, young servers, one consumption request for everything ---
function makeCloudConnector({ servers, routers, rows }) {
  const conn = new SelectelConnector({
    accountId: '100002',
    username: 'svc',
    password: 'p',
    projectName: 'Project',
  });
  conn.accountToken = 'acc-token';
  conn.projectAuth = {
    token: 'proj-token',
    projectId: 'p1',
    catalog: [
      {
        type: 'compute',
        endpoints: [
          {
            interface: 'public',
            region: 'ru-3',
            url: 'https://ru-3.cloud.api.selcloud.ru/compute/v2.1',
          },
        ],
      },
      {
        type: 'network',
        endpoints: [
          {
            interface: 'public',
            region: 'ru-3',
            url: 'https://ru-3.cloud.api.selcloud.ru/network',
          },
          {
            interface: 'public',
            region: 'ke-1',
            url: 'https://ke-1.cloud.api.servercore.com/network',
          },
        ],
      },
    ],
  };
  const urls = [];
  conn.http = {
    get: async (url) => {
      urls.push(url);
      const account = accountApis(url);
      if (account) return account;
      if (url.endsWith('/servers/detail')) return { data: { servers } };
      if (url === 'https://ru-3.cloud.api.selcloud.ru/network/v2.0/routers') {
        return { data: { routers } };
      }
      // A failing region is skipped for routers, exactly as for servers.
      if (url.startsWith('https://ke-1.')) throw new Error('Request failed with status code 503');
      if (url.includes('/statistic/consumption')) {
        if (rows instanceof Error) throw rows;
        return { data: { data: rows } };
      }
      throw new Error(`unexpected request ${url}`);
    },
  };
  return { conn, urls };
}

const DAY = 86400000;
// The cost window ends at Moscow midnight (21:00 UTC the day before).
const windowEnd = () => {
  const d = new Date(Date.now() + 3 * 3600000);
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() - 3 * 3600000);
};

test('fetchServices: routers come from Neutron and are priced by their own consumption', async () => {
  const { conn, urls } = makeCloudConnector({
    servers: [],
    routers: [
      { id: 'r-1', name: 'router-1', status: 'ACTIVE', created_at: '2026-06-18T15:00:00Z' },
    ],
    rows: [
      {
        provider_key: 'vpc',
        object: { id: 'r-1', name: 'router-1', parent_id: 'p1' },
        value: 4200,
      },
    ],
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  const r = svcs[0];
  assert.equal(r.externalId, 'r-1');
  assert.equal(r.name, 'router-1');
  assert.equal(r.type, 'other');
  assert.equal(r.countryCode, 'RU');
  assert.equal(r.period, 'daily');
  assert.equal(r.meta.kind, 'router');
  assert.equal(r.cost.toString(), '6'); // 4200 / 7 / 100
  assert.equal(urls.filter((u) => u.includes('/statistic/consumption')).length, 1);
});

test('fetchServices: a server younger than the window is averaged over its own lifetime', async () => {
  const created = new Date(windowEnd().getTime() - 2 * DAY).toISOString();
  const { conn } = makeCloudConnector({
    servers: [{ id: 's-new', name: 'fresh', created }],
    routers: [],
    rows: [
      { provider_key: 'vpc', object: { id: 's-new', name: 'fresh', parent_id: '' }, value: 2000 },
    ],
  });
  const [s] = await conn.fetchServices(new AbortController().signal);
  assert.equal(s.cost.toString(), '10'); // 2000 / 2 days / 100, not / 7
});

test('fetchServices: a server created today has no billed day yet → cost 0', async () => {
  const { conn } = makeCloudConnector({
    servers: [{ id: 's-today', name: 'today', created: new Date().toISOString() }],
    routers: [],
    rows: [],
  });
  const [s] = await conn.fetchServices(new AbortController().signal);
  assert.equal(s.cost.toString(), '0');
});

test('fetchServices: unreadable consumption → servers and routers without a cost', async () => {
  const { conn } = makeCloudConnector({
    servers: [{ id: 's-1', name: 'a', created: '2026-01-01T00:00:00Z' }],
    routers: [{ id: 'r-1', name: 'router-1' }],
    rows: new Error('Request failed with status code 403'),
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);
  for (const s of svcs) {
    assert.equal(s.cost, undefined);
    assert.equal(s.period, 'daily');
  }
});

test('fetchServices: an unreachable region without S3 spend is skipped (local DNS gaps)', async () => {
  const { conn } = makeS3Connector({
    ru6: new Error('getaddrinfo ENOTFOUND swift.ru-6.storage.selcloud.ru'),
    consumption: PAID_RU3,
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(svcs.map((s) => s.name).sort(), ['assets', 'logs_segments', 'uploads']);
  assert.equal(byName(svcs, 'assets').cost.toString(), '1'); // 700 / 7 / 100
});

test('fetchServices: a failing region fails the sync when the S3 spend is unknown', async () => {
  const { conn } = makeS3Connector({
    ru6: new Error('getaddrinfo ENOTFOUND swift.ru-6.storage.selcloud.ru'),
    consumption: new Error('Request failed with status code 403'),
  });
  await assert.rejects(
    conn.fetchServices(new AbortController().signal),
    /Selectel: object storage ru-6: getaddrinfo ENOTFOUND/,
  );
});

// --- Dedicated servers (account-scoped, no project needed) ---
const {
  mapSelectelTransactions,
  resolveDedicatedBilling,
} = require('../dist/connectors/selectel/selectel.mapper.js');

const DEDICATED_UUID = '22222222-2222-4222-8222-222222222222';
const SPB2 = '44444444-4444-4444-8444-444444444444';
const MONTH_PLAN = {
  uuid: '55555555-5555-4555-8555-555555555555',
  name: '1 месяц',
  type: 'month',
  period: 1,
};

// Live shape of a rented server; addition_services is the catalog of add-ons it *could* order.
const DEDICATED = {
  uuid: DEDICATED_UUID,
  service_uuid: '33333333-3333-4333-8333-333333333333',
  info: 'AR44-NVMe',
  created: 1793271600,
  state: 'active',
  location_uuid: SPB2,
  user_desc: 'db-1',
  is_not_prolonged: false,
  service_type: 'serverchip',
  config_name: 'AMD Ryzen 9 7950X: 16 × 4.5GHz, 128 GB DDR5 non-ECC, 2 × 2 TB SSD NVMe M.2',
  billing: {
    currency: 'rub',
    current_price_plan: MONTH_PLAN,
    next_price_plan: MONTH_PLAN,
    price: {
      due_date: 1795950000,
      paid_till: 1795950000,
      amount_due: 20000,
      debt: 0,
      discount: 0,
      setup_fee: 0,
      plan_price: 20000,
      future_price: 20000,
    },
    has_enough_balance: null,
  },
  paid_till: 1795950000,
  project_uuid: '66666666666666666666666666666666',
  addition_services: [
    { uuid: 'ea511736', name: 'Панель управления ISPmanager 6 Lite', price: { month: 330 } },
  ],
  ordered: [],
};

const LOCATIONS = {
  status: 'SUCCESS',
  result: [
    { uuid: SPB2, name: 'SPB-2', description: 'Цветочная 2' },
    { uuid: 'tas-1', name: 'TAS-1' },
  ],
};

const list = (result, item_count = result.length) => ({
  status: 200,
  data: { task_id: 't', status: 'SUCCESS', page: 1, limit: 500, item_count, result },
});

// `pages` answer /servers/v2/resource by page number; an Error is thrown, a response is checked
// against the request's validateStatus like axios does.
function makeDedicatedConnector({ pages = [list([DEDICATED])], locations = LOCATIONS } = {}) {
  const conn = new SelectelConnector({ accountId: '100003', username: 'svc', password: 'p' });
  conn.accountToken = 'acc-token';
  const urls = [];
  conn.http = {
    get: async (url, config) => {
      urls.push(url);
      assert.equal(config.headers['X-Auth-Token'], 'acc-token'); // account-scoped, no project
      if (url.includes('/servers/v2/resource')) {
        const res = pages[Number(new URL(url).searchParams.get('page')) - 1];
        if (res instanceof Error) throw res;
        const accepts = config?.validateStatus ?? ((status) => status < 300);
        if (!accepts(res.status)) throw new Error(`Request failed with status code ${res.status}`);
        return res;
      }
      if (url.endsWith('/servers/v2/location')) {
        if (locations instanceof Error) throw locations;
        return { status: 200, data: locations };
      }
      throw new Error(`unexpected request ${url}`);
    },
  };
  return { conn, urls };
}

test('fetchServices: dedicated servers without a project: plan price, paid-till date, location', async () => {
  const { conn, urls } = makeDedicatedConnector();
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  const s = svcs[0];
  assert.equal(s.externalId, DEDICATED_UUID); // = main_resource_uuid of its transactions
  assert.equal(s.name, 'db-1');
  assert.equal(s.type, 'dedicated');
  assert.equal(s.countryCode, 'RU'); // SPB-2
  assert.equal(s.cost.toString(), '20000'); // whole rubles, not kopecks
  assert.equal(s.currency, 'RUB');
  assert.equal(s.period, 'monthly');
  assert.equal(s.nextBilling.toISOString(), '2026-11-29T11:00:00.000Z');
  assert.deepEqual(s.meta, {
    kind: 'dedicated',
    location: 'SPB-2',
    tariff: 'AR44-NVMe',
    config: DEDICATED.config_name,
    serviceType: 'serverchip',
    state: 'active',
    autoRenew: true,
    created: '2026-10-29T11:00:00.000Z',
  });
  assert.deepEqual(urls, [
    'https://api.selectel.ru/servers/v2/resource?limit=500&page=1',
    'https://api.selectel.ru/servers/v2/location',
  ]);
});

test('resolveDedicatedBilling: plan length → period, unmodelled lengths pro-rated', () => {
  const r = (type, period, price) => {
    const b = resolveDedicatedBilling({ type, period }, price);
    return b && `${b.period} ${b.cost.toString()}`;
  };
  assert.equal(r('month', 1, 20000), 'monthly 20000');
  assert.equal(r('month', 3, 64000), 'quarterly 64000');
  assert.equal(r('month', 6, 126000), 'monthly 21000');
  assert.equal(r('month', 12, 243000), 'yearly 243000');
  assert.equal(r('day', 1, 750), 'daily 750');
  assert.equal(r('day', 30, 21000), 'daily 700');
  assert.equal(r('hour', 1, 30), undefined);
  assert.equal(r('month', 1, null), undefined);
  assert.equal(resolveDedicatedBilling(null, 20000), undefined);
});

test('fetchServices: the next plan and its price win (renewal switched to a year)', async () => {
  const yearly = {
    ...DEDICATED,
    billing: {
      ...DEDICATED.billing,
      next_price_plan: { uuid: 'y', name: '12 месяцев', type: 'month', period: 12 },
      price: { ...DEDICATED.billing.price, future_price: 243000 },
    },
  };
  const { conn } = makeDedicatedConnector({ pages: [list([yearly])] });
  const [s] = await conn.fetchServices(new AbortController().signal);
  assert.equal(s.period, 'yearly');
  assert.equal(s.cost.toString(), '243000');
});

test('fetchServices: dedicated list is paged by 500 up to item_count', async () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ ...DEDICATED, uuid: `srv-${i}` }));
  const { conn, urls } = makeDedicatedConnector({
    pages: [list(many, 501), list([{ ...DEDICATED, uuid: 'srv-500' }], 501)],
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 501);
  assert.equal(urls.filter((u) => u.includes('/servers/v2/resource')).length, 2);
  assert.ok(urls.some((u) => u.endsWith('page=2')));
});

test('fetchServices: a queued dedicated list fails the sync instead of hiding servers', async () => {
  const queued = { status: 202, data: { task_id: 't', status: 'PENDING', progress: 0 } };
  const { conn } = makeDedicatedConnector({ pages: [queued] });
  await assert.rejects(
    conn.fetchServices(new AbortController().signal),
    /Selectel: dedicated servers list is not ready \(PENDING\)/,
  );
});

test('fetchServices: other dedicated errors fail the sync', async () => {
  const { conn } = makeDedicatedConnector({ pages: [{ status: 500, data: '' }] });
  await assert.rejects(conn.fetchServices(new AbortController().signal), /status code 500/);
});

test('fetchServices: no access to dedicated servers (403) keeps the cloud sync working', async () => {
  const { conn, urls } = makeCloudConnector({
    servers: [{ id: 's-1', name: 'a', created: '2026-01-01T00:00:00Z' }],
    routers: [],
    rows: [],
  });
  const get = conn.http.get;
  conn.http.get = async (url, config) => {
    if (url.includes('/servers/v2/resource')) {
      assert.equal(config.validateStatus(403), true);
      urls.push(url);
      return { status: 403, data: { error: 'FORBIDDEN' } };
    }
    return get(url, config);
  };
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['s-1'],
  );
  assert.equal(
    urls.some((u) => u.includes('/servers/v2/location')),
    false,
  );
});

test('fetchServices: deleted and cancelled resources are skipped, colocation is `other`', async () => {
  const { conn } = makeDedicatedConnector({
    pages: [
      list([
        { ...DEDICATED, uuid: 'gone', state: 'deleted' },
        { ...DEDICATED, uuid: 'cancelled', state: 'cancel' },
        { ...DEDICATED, uuid: 'ending', state: 'ending' },
        { ...DEDICATED, uuid: 'rack', service_type: 'colocation', location_uuid: 'tas-1' },
      ]),
    ],
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => `${s.externalId} ${s.type} ${s.countryCode}`),
    ['ending dedicated RU', 'rack other UZ'],
  );
});

test('fetchServices: no live dedicated resources → no locations request', async () => {
  const { conn, urls } = makeDedicatedConnector({ pages: [list([])] });
  assert.deepEqual(await conn.fetchServices(new AbortController().signal), []);
  assert.equal(urls.length, 1);
});

test('fetchServices: unreadable locations → servers without a country', async () => {
  const { conn } = makeDedicatedConnector({ locations: new Error('socket hang up') });
  const [s] = await conn.fetchServices(new AbortController().signal);
  assert.equal(s.countryCode, undefined);
  assert.equal(s.meta.location, undefined);
  assert.equal(s.cost.toString(), '20000');
});

// --- Transactions: top-ups and dedicated charges ---
const DESCRIPTION_SBP = {
  en: 'Faster Payments System T-Bank (QR-code)',
  ru: 'Система быстрых платежей T-Bank (QR-код)',
};

const txn = (over) => ({
  balance: 'main',
  state: 'PAID',
  server_meta: { main_resource_uuid: '' },
  ...over,
});

// Ledger shapes around a dedicated server order.
const TRANSACTIONS = [
  // Dedicated server renewal: kopecks, naive Moscow time, linked to the resource.
  txn({
    created: '2026-10-29T14:00:02.123456',
    dir: 'outgoing',
    transaction_group: 'withdraw',
    transaction_type: 'withdraw',
    price: -2000000,
    description: { en: 'Payment for service', ru: 'Оплата услуги' },
    id_meta: {
      billing: 'seido',
      id: [900000102, 900000103, 900000101],
      service_id: 1397,
      service_name: 'Выделенный сервер AR44-NVMe',
      service_name_en: 'Dedicated server AR44-NVMe',
    },
    server_meta: { main_resource_uuid: DEDICATED_UUID, service_type: 38, service_sub_type: 1 },
  }),
  // The order's hold and its refund cancel out.
  txn({
    created: '2026-10-29T14:00:01.500000',
    dir: 'incoming',
    transaction_group: 'refund',
    transaction_type: 'payment_hold_refund',
    price: 2000000,
    id_meta: { billing: 'seido', id: [900000090], service_name: 'Выделенный сервер AR44-NVMe' },
    server_meta: { main_resource_uuid: DEDICATED_UUID },
  }),
  txn({
    created: '2026-10-29T13:30:00.000000',
    dir: 'outgoing',
    transaction_group: 'manual',
    transaction_type: 'payment_hold',
    price: -2000000,
    id_meta: { billing: 'seido', id: [900000080], service_name: 'Выделенный сервер AR44-NVMe' },
    server_meta: { main_resource_uuid: DEDICATED_UUID },
  }),
  // Top-up.
  txn({
    created: '2026-10-29T13:00:00.500000',
    dir: 'incoming',
    transaction_group: 'payment',
    transaction_type: 'tbank_sbp',
    price: 1500000,
    description: DESCRIPTION_SBP,
    id_meta: { billing: 'primary', id: [900000070], service_name: null },
  }),
  // Daily cloud charge: already imported from consumption.
  txn({
    created: '2026-10-29T00:10:00.000000',
    dir: 'outgoing',
    transaction_group: 'withdraw',
    transaction_type: 'withdraw',
    price: -100000,
    id_meta: { billing: 'seido', id: [900000010], service_name: 'Облачные серверы' },
  }),
  // A credited top-up still awaiting its paperwork, a cancelled one and a bonus credit.
  txn({
    created: '2026-10-13T19:00:00.250000',
    state: 'PRE_PAID',
    dir: 'incoming',
    transaction_group: 'payment',
    transaction_type: 'cloudpayments',
    price: 150000,
    description: { en: 'Bank card', ru: 'Банковская карта' },
    id_meta: { billing: 'primary', id: [950000002] },
  }),
  txn({
    created: '2026-10-12T10:00:00.000000',
    state: 'DELETED',
    dir: 'incoming',
    transaction_group: 'payment',
    transaction_type: 'sbp',
    price: 500000,
    id_meta: { billing: 'primary', id: [950000001] },
  }),
  txn({
    created: '2026-10-11T10:00:00.000000',
    balance: 'bonus',
    dir: 'incoming',
    transaction_group: 'payment',
    transaction_type: 'promo',
    price: 100000,
    id_meta: { billing: 'primary', id: [950000000] },
  }),
];

test('mapSelectelTransactions: top-ups and dedicated charges; cloud, holds, cancelled, bonus skipped', () => {
  const out = mapSelectelTransactions(TRANSACTIONS);
  assert.deepEqual(
    out.map((p) => ({ ...p, amount: p.amount.toString(), date: p.date.toISOString() })),
    [
      {
        externalId: 'sel:txn:seido:900000101', // the smallest id: stable across re-syncs
        type: 'charge',
        amount: '20000',
        currency: 'RUB',
        date: '2026-10-29T11:00:02.123Z', // 14:00 Moscow
        description: 'Выделенный сервер AR44-NVMe',
        serviceExternalId: DEDICATED_UUID,
      },
      {
        externalId: 'sel:txn:primary:900000070',
        type: 'topup',
        amount: '15000',
        currency: 'RUB',
        date: '2026-10-29T10:00:00.500Z',
        description: 'Система быстрых платежей T-Bank (QR-код)',
      },
      {
        externalId: 'sel:txn:primary:950000002',
        type: 'topup',
        amount: '1500',
        currency: 'RUB',
        date: '2026-10-13T16:00:00.250Z',
        description: 'Банковская карта',
      },
    ],
  );
});

test('fetchPayments: daily consumption charges plus the whole transaction history, paged by offset', async () => {
  const conn = makeConnector();
  const consumptionGet = conn.http.get;
  const offsets = [];
  const filler = Array.from({ length: 500 }, (_, i) =>
    txn({
      created: '2026-09-01T00:10:00.000000',
      dir: 'outgoing',
      transaction_group: 'withdraw',
      price: -100,
      id_meta: { billing: 'seido', id: [i] },
    }),
  );
  conn.http.get = async (url, config) => {
    if (!url.includes('/v2/billing/transactions')) return consumptionGet(url, config);
    assert.equal(config.headers['X-Auth-Token'], 'acc-token');
    const q = new URL(url).searchParams;
    assert.equal(q.get('created_from'), '2008-01-01T03:00:00'); // Moscow midnight-ish, naive
    const msk = Date.parse(`${q.get('created_to')}Z`) - 3 * 3600000;
    assert.ok(Math.abs(msk - Date.now()) < 5000);
    assert.equal(q.get('limit'), '500');
    offsets.push(q.get('offset'));
    const data = q.get('offset') === '0' ? filler : TRANSACTIONS;
    return { status: 200, data: { status: 'success', data } };
  };
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.deepEqual(offsets, ['0', '500']);
  assert.deepEqual(
    items.map((p) => `${p.type} ${p.externalId}`),
    [
      'charge sel:day:2026-06-01',
      'charge sel:day:2026-06-02',
      'charge sel:txn:seido:900000101',
      'topup sel:txn:primary:900000070',
      'topup sel:txn:primary:950000002',
    ],
  );
});

test('fetchPayments: an unexpected transactions body fails the import', async () => {
  const conn = makeConnector();
  const get = conn.http.get;
  conn.http.get = async (url, config) =>
    url.includes('/v2/billing/transactions')
      ? { status: 200, data: { status: 'error' } }
      : get(url, config);
  await assert.rejects(
    conn.fetchPayments(new AbortController().signal),
    /Selectel: unexpected transactions response/,
  );
});
