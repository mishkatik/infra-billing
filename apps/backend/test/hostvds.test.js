// Unit tests for the HostVDS / CloudCore connector. Response shapes follow live answers of the
// public billing API (regions, plans) and the account's Nova (2026-11-06).
const test = require('node:test');
const assert = require('node:assert/strict');
const { HostvdsConnector } = require('../dist/connectors/hostvds/hostvds.connector.js');
const {
  mapHostvdsPayments,
  mapHostvdsServer,
  matchPlan,
  nextMarker,
} = require('../dist/connectors/hostvds/hostvds.mapper.js');
const { HOSTVDS_BRANDS } = require('../dist/connectors/hostvds/hostvds.types.js');

const HOSTVDS = HOSTVDS_BRANDS['https://hostvds.com'];
const CLOUDCORE = HOSTVDS_BRANDS['https://cloudcore.ru'];

const REGIONS = [
  {
    region: 'eu-west2',
    backend: 'openstack',
    country_code: 'fr',
    city_code: 'paris',
    currency: 'eur',
  },
  {
    region: 'us-east',
    backend: 'openstack',
    country_code: 'us',
    city_code: 'dallas',
    currency: 'usd',
  },
  { region: 'k8s-1', backend: 'mnfst', country_code: 'nl', currency: 'eur' },
];
const PLANS_EU = [
  { name: 'HostVDS-1', flavor_uuid: 'f5ea1bc8', kind: 'standard', monthly: 1.49, currency: 'eur' },
  { name: 'highload-1', flavor_uuid: '55ebf072', kind: 'highload', monthly: 4.99, currency: 'eur' },
];
const PLANS_US = [
  {
    name: 'r640-2x6130',
    flavor_uuid: 'b64deffe',
    kind: 'baremetal',
    monthly: 395.0,
    currency: 'usd',
  },
];
const SERVER = {
  id: 'srv-1',
  name: 'web-1',
  status: 'ACTIVE',
  created: '2026-11-06T07:00:00Z',
  flavor: { id: '55ebf072' },
  addresses: {
    'Internet-01': [
      { addr: '203.0.113.5', version: 4 },
      { addr: '2001:db8::5', version: 6 },
    ],
  },
  metadata: { admin_pass_hash: 'secret' },
};

function makeConnector(routes, creds = { username: 'hostvds-u', password: 'pw' }) {
  const conn = new HostvdsConnector(creds);
  const calls = [];
  conn.token = 'TOKEN';
  conn.http.get = async (url, config) => {
    calls.push({ url, params: config?.params, headers: config?.headers });
    for (const [match, res] of routes) {
      if (typeof match === 'function' ? match(url, config) : url === match) return { data: res };
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { conn, calls };
}

test('mapHostvdsServer: plan by flavor uuid → monthly price in the region currency', () => {
  const s = mapHostvdsServer(SERVER, REGIONS[0], PLANS_EU, HOSTVDS);
  assert.equal(s.externalId, 'srv-1');
  assert.equal(s.name, 'web-1');
  assert.equal(s.type, 'vps');
  assert.equal(s.countryCode, 'FR');
  assert.equal(s.cost.toString(), '4.99');
  assert.equal(s.currency, 'EUR');
  assert.equal(s.period, 'monthly');
  assert.deepEqual(s.meta.ipv4, ['203.0.113.5']);
  assert.deepEqual(s.meta.ipv6, ['2001:db8::5']);
  assert.equal(s.meta.plan, 'highload-1');
  assert.equal(s.meta.metadata, undefined); // server metadata never leaks into meta
  assert.ok(!JSON.stringify(s.meta).includes('secret'));
});

test('mapHostvdsServer: retired flavor → no cost, currency still the region one', () => {
  const retired = { ...SERVER, flavor: { id: 'gone' } };
  const s = mapHostvdsServer(retired, REGIONS[0], PLANS_EU, HOSTVDS);
  assert.equal(s.cost, undefined);
  assert.equal(s.currency, 'EUR');
  assert.equal(matchPlan(retired, PLANS_EU), undefined);
});

test('mapHostvdsServer: the paid network plan from metadata adds to the price', () => {
  // Shape of the live eu-north3 HostVDS-1 plan (2026-11-06): default network free, unlimited paid.
  const plans = [
    {
      name: 'HostVDS-1',
      flavor_uuid: 'b2234042',
      monthly: 1.49,
      currency: 'eur',
      extra_opts: {
        network_opts: {
          'default-50': { monthly_price: 0 },
          'unlim-shared-100': { monthly_price: 0.49 },
        },
      },
    },
  ];
  const at = (networkPlan) => ({
    ...SERVER,
    flavor: { id: 'b2234042' },
    metadata: { os_distro: 'debian', kind: 'standard', network_plan: networkPlan },
  });
  const free = mapHostvdsServer(at('default-50'), REGIONS[0], plans, HOSTVDS);
  assert.equal(free.cost.toString(), '1.49');
  assert.equal(free.meta.networkPlan, 'default-50');
  assert.equal(free.meta.os_distro, undefined); // only network_plan is read from metadata
  assert.equal(
    mapHostvdsServer(at('unlim-shared-100'), REGIONS[0], plans, HOSTVDS).cost.toString(),
    '1.98',
  );
  // an option the catalog doesn't know would understate the bill → no price
  assert.equal(mapHostvdsServer(at('unlim-5000'), REGIONS[0], plans, HOSTVDS).cost, undefined);
});

test('mapHostvdsServer: baremetal plan → dedicated; CloudCore prices are RUB', () => {
  const metal = { ...SERVER, flavor: { id: 'b64deffe' } };
  assert.equal(mapHostvdsServer(metal, REGIONS[1], PLANS_US, HOSTVDS).type, 'dedicated');
  const ru = { region: 'ru-central', backend: 'openstack', country_code: 'ru', currency: 'usd' };
  const plans = [{ name: 'highload-1', flavor_uuid: '55ebf072', monthly: 499.0, currency: 'usd' }];
  const s = mapHostvdsServer(SERVER, ru, plans, CLOUDCORE);
  assert.equal(s.currency, 'RUB'); // the plans API labels CloudCore's RUB prices "usd"
  assert.equal(s.cost.toString(), '499');
});

test('nextMarker: next link marker, none on the last page', () => {
  const links = [
    {
      rel: 'next',
      href: 'https://os-api.hostvds.com/eu-west2/compute/v2.1/servers/detail?limit=300&marker=abc-1',
    },
  ];
  assert.equal(nextMarker(links), 'abc-1');
  assert.equal(nextMarker([]), undefined);
  assert.equal(nextMarker(undefined), undefined);
});

test('baseUrl picks the brand; other hosts are refused', async () => {
  const cc = new HostvdsConnector({
    username: 'u',
    password: 'p',
    baseUrl: 'https://cloudcore.ru/',
  });
  const acc = await cc.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'RUB');
  const hv = new HostvdsConnector({ username: 'u', password: 'p' });
  assert.equal((await hv.fetchAccount(new AbortController().signal)).currency, 'USD');
  assert.throws(
    () =>
      new HostvdsConnector({ username: 'u', password: 'p', baseUrl: 'https://evil.example.com' }),
    /baseUrl must be/,
  );
});

test('fetchServices: openstack regions only, plans fetched only where servers exist', async () => {
  const { conn, calls } = makeConnector([
    ['https://hostvds.com/api/regions/', REGIONS],
    ['https://os-api.hostvds.com/eu-west2/compute/v2.1/servers/detail', { servers: [SERVER] }],
    ['https://os-api.hostvds.com/us-east/compute/v2.1/servers/detail', { servers: [] }],
    [
      (url, cfg) => url === 'https://hostvds.com/api/plans/' && cfg.params.region === 'eu-west2',
      PLANS_EU,
    ],
  ]);
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  assert.equal(svcs[0].cost.toString(), '4.99');
  const urls = calls.map((c) => c.url);
  assert.ok(!urls.some((u) => u.includes('k8s-1'))); // non-openstack backend skipped
  assert.equal(urls.filter((u) => u.endsWith('/api/plans/')).length, 1); // empty region: no plans
  const nova = calls.find((c) => c.url.includes('/eu-west2/compute/'));
  assert.equal(nova.headers['X-Auth-Token'], 'TOKEN');
});

test('fetchServices: pages through servers_links', async () => {
  const page2 = { ...SERVER, id: 'srv-2', name: 'web-2' };
  const { conn } = makeConnector([
    ['https://hostvds.com/api/regions/', [REGIONS[0]]],
    [
      (url, cfg) => url.endsWith('/servers/detail') && !cfg.params.marker,
      {
        servers: [SERVER],
        servers_links: [
          {
            rel: 'next',
            href: 'https://os-api.hostvds.com/eu-west2/compute/v2.1/servers/detail?marker=srv-1',
          },
        ],
      },
    ],
    [
      (url, cfg) => url.endsWith('/servers/detail') && cfg.params.marker === 'srv-1',
      { servers: [page2] },
    ],
    ['https://hostvds.com/api/plans/', PLANS_EU],
  ]);
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['srv-1', 'srv-2'],
  );
});

test('fetchServices: a failed region fails the sync; failed plans leave servers unpriced', async () => {
  const failing = makeConnector([
    ['https://hostvds.com/api/regions/', REGIONS.slice(0, 2)],
    ['https://os-api.hostvds.com/eu-west2/compute/v2.1/servers/detail', { servers: [SERVER] }],
    ['https://hostvds.com/api/plans/', PLANS_EU],
  ]);
  // us-east has no route → the stub throws, the whole fetch must reject
  await assert.rejects(failing.conn.fetchServices(new AbortController().signal));

  const noPlans = makeConnector([
    ['https://hostvds.com/api/regions/', [REGIONS[0]]],
    ['https://os-api.hostvds.com/eu-west2/compute/v2.1/servers/detail', { servers: [SERVER] }],
  ]);
  noPlans.conn.logger.warn = () => {};
  const [s] = await noPlans.conn.fetchServices(new AbortController().signal);
  assert.equal(s.cost, undefined);
  assert.equal(s.currency, 'EUR');
});

test('keystone: 401 → readable login error, token from X-Subject-Token', async () => {
  const conn = new HostvdsConnector({ username: 'hostvds-u', password: 'pw' });
  let body;
  conn.http.post = async (url, b) => {
    body = b;
    assert.equal(url, 'https://os-api.hostvds.com/identity/v3/auth/tokens');
    return { status: 401, headers: {}, data: {} };
  };
  await assert.rejects(conn.keystone(new AbortController().signal), /invalid OpenStack login/);
  assert.equal(body.auth.scope.project.name, 'hostvds-u'); // project = login, Default domain
  assert.equal(body.auth.identity.password.user.domain.name, 'Default');

  conn.http.post = async () => ({ status: 201, headers: { 'x-subject-token': 'TKN' }, data: {} });
  assert.equal(await conn.keystone(new AbortController().signal), 'TKN');
});

// Ledger rows shaped after the live account (2026-11-06): amounts in USD, +03:00 timestamps
// with microseconds, one invoice per server product per billing run.
const LEDGER = [
  {
    uuid: 'r1',
    amount: 10,
    kind: 'refill',
    status: 'ok',
    created: '2025-10-01T09:00:00.250000+03:00',
    message: 'Cryptocurrency payment',
    product: null,
  },
  {
    uuid: 'i1',
    amount: 0.2996666666666667,
    kind: 'invoice',
    status: 'ok',
    created: '2025-10-16T01:50:00.250000+03:00',
    message: 'Service invoice',
    product: { type: 'instance', external_id: 'srv-1', external_name: 'web-1' },
  },
  {
    uuid: 'i2',
    amount: 0.0516,
    kind: 'invoice',
    status: 'ok',
    created: '2025-10-16T01:50:01.000001+03:00',
    message: 'Network invoice',
    product: { type: 'traffic', external_id: 'srv-1', external_name: "web-1's traffic" },
  },
  // 23:54 MSK on the 16th is still the 16th in Moscow (20:54Z)
  {
    uuid: 'i3',
    amount: 0.0008194444,
    kind: 'invoice',
    status: 'ok',
    created: '2025-10-16T23:54:00.500000+03:00',
    product: { type: 'ip', external_id: 'srv-1', external_name: "web-1's ip" },
  },
  // 00:10 MSK on the 17th is the 16th in UTC but the next Moscow day
  {
    uuid: 'i4',
    amount: 0.3,
    kind: 'invoice',
    status: 'ok',
    created: '2025-10-17T00:10:00+03:00',
    product: { type: 'traffic', external_id: 'srv-1', external_name: "web-1's traffic" },
  },
  // sub-cent day of another server: rounds to nothing
  {
    uuid: 'i5',
    amount: 0.0016,
    kind: 'invoice',
    status: 'ok',
    created: '2026-01-15T23:50:00.500000+03:00',
    product: { type: 'traffic', external_id: 'srv-2', external_name: "web's traffic" },
  },
  {
    uuid: 'r2',
    amount: 5,
    kind: 'refill',
    status: 'pending',
    created: '2025-10-02T10:00:00+03:00',
  },
];

test('mapHostvdsPayments: top-ups as is, charges summed per server per Moscow day', () => {
  const out = mapHostvdsPayments(LEDGER, 'USD');
  const byId = Object.fromEntries(out.map((p) => [p.externalId, p]));
  assert.deepEqual(Object.keys(byId).sort(), [
    'charge:2025-10-16:srv-1',
    'charge:2025-10-17:srv-1',
    'refill:r1',
  ]);
  const topup = byId['refill:r1'];
  assert.equal(topup.type, 'topup');
  assert.equal(topup.amount.toString(), '10');
  assert.equal(topup.currency, 'USD');
  assert.equal(topup.description, 'Cryptocurrency payment');
  assert.equal(topup.date.toISOString(), '2025-10-01T06:00:00.250Z');
  const day = byId['charge:2025-10-16:srv-1'];
  assert.equal(day.type, 'charge');
  assert.equal(day.amount.toString(), '0.35'); // 0.29967 + 0.0516 + 0.00082
  assert.equal(day.serviceExternalId, 'srv-1');
  assert.equal(day.description, 'web-1'); // instance name, not "web-1's traffic"
  assert.equal(day.date.toISOString(), '2025-10-16T20:54:00.500Z'); // latest row of the day
  assert.equal(byId['charge:2025-10-17:srv-1'].description, 'web-1'); // suffix stripped
});

function billingConnector(posts, gets = {}, extra = {}) {
  const conn = new HostvdsConnector({
    username: 'hostvds-u',
    password: 'pw',
    email: 'me@example.com',
    webPassword: 'web',
    ...extra,
  });
  const calls = [];
  conn.logger.warn = () => {};
  conn.http.post = async (url, body, config) => {
    calls.push({ method: 'POST', url, body, headers: config?.headers });
    const res = posts[url.replace('https://hostvds.com/api/', '')];
    if (!res) throw new Error(`unexpected POST ${url}`);
    return typeof res === 'function' ? res(body) : res;
  };
  conn.http.get = async (url, config) => {
    calls.push({ method: 'GET', url, params: config?.params, headers: config?.headers });
    const res = gets[url.replace('https://hostvds.com/api/', '')];
    if (!res) throw new Error(`unexpected GET ${url}`);
    return { data: typeof res === 'function' ? res(config) : res };
  };
  return { conn, calls };
}

const LOGIN_OK = {
  status: 200,
  headers: { 'set-cookie': ['sessionid__=S1; Path=/; HttpOnly', 'csrftoken__=C1; Path=/'] },
  data: { uuid: 'c1', balance: 10.25, balance_eur: 9.15 },
};

test('fetchAccount: no website sign-in → no balance and no request', async () => {
  const { conn, calls } = makeConnector([]);
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'USD');
  assert.deepEqual(await conn.fetchPayments(new AbortController().signal), []);
  assert.equal(calls.length, 0);
});

test('website sign-in: balance from the login, one login per sync, ledger then logout', async () => {
  const pages = [LEDGER.slice(0, 4), LEDGER.slice(4)];
  const { conn, calls } = billingConnector(
    { 'login/': LOGIN_OK, 'logout/': { status: 200, headers: {}, data: {} } },
    {
      'transactions/': (cfg) => ({
        count: LEDGER.length,
        results: pages[cfg.params.offset === 0 ? 0 : 1],
      }),
    },
  );
  const signal = new AbortController().signal;
  const acc = await conn.fetchAccount(signal);
  assert.equal(acc.balance.toString(), '10.25');
  assert.equal(acc.currency, 'USD');
  await conn.fetchAccount(signal); // a phase retry reuses the session
  const payments = await conn.fetchPayments(signal);
  assert.equal(payments.length, 3);
  const logins = calls.filter((c) => c.url.endsWith('/login/'));
  assert.equal(logins.length, 1);
  assert.deepEqual(logins[0].body, { email: 'me@example.com', password: 'web' }); // no fingerprint
  const ledger = calls.filter((c) => c.url.endsWith('/transactions/'));
  assert.deepEqual(
    ledger.map((c) => c.params.offset),
    [0, 4],
  );
  assert.match(ledger[0].headers.Cookie, /sessionid__=S1/);
  const logout = calls.at(-1);
  assert.ok(logout.url.endsWith('/logout/'));
  assert.equal(logout.headers['X-CSRFToken'], 'C1');
});

test('website sign-in: wrong password fails the sync, a retry does not log in again', async () => {
  const { conn, calls } = billingConnector({
    'login/': {
      status: 400,
      headers: {},
      data: { non_field_errors: ['Incorrect email or password'] },
    },
  });
  const signal = new AbortController().signal;
  await assert.rejects(conn.fetchAccount(signal), /rejected — Incorrect email or password/);
  await assert.rejects(conn.fetchAccount(signal), /Incorrect email or password/);
  assert.equal(calls.length, 1);
});

test('website sign-in: rate limit or a challenge page → no balance, servers unaffected', async () => {
  const { conn } = billingConnector({
    'login/': { status: 429, headers: {}, data: '<html>429 Too Many Requests</html>' },
  });
  const signal = new AbortController().signal;
  assert.equal((await conn.fetchAccount(signal)).balance, null);
  assert.deepEqual(await conn.fetchPayments(signal), []);
});

test('website sign-in: TOTP step with the stored secret; without it the sync fails', async () => {
  const challenge = {
    status: 200,
    headers: {},
    data: { totp_required: true, totp_challenge: 'ch1' },
  };
  const { conn, calls } = billingConnector(
    { 'login/': challenge, 'totp/verify/': LOGIN_OK },
    {},
    { totpSecret: 'JBSWY3DPEHPK3PXP' },
  );
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '10.25');
  const verify = calls.find((c) => c.url.endsWith('/totp/verify/'));
  assert.equal(verify.body.totp_challenge, 'ch1');
  assert.match(verify.body.code, /^\d{6}$/);

  const noSecret = billingConnector({ 'login/': challenge });
  await assert.rejects(
    noSecret.conn.fetchAccount(new AbortController().signal),
    /asks for a 2FA code/,
  );
});
