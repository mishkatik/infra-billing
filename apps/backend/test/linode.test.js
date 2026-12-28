// Unit tests for the Linode (Akamai) connector mapping, shaped after the official OpenAPI spec
// (linode/linode-api-docs openapi.json). Money is USD; lists use page/pages pagination.
const test = require('node:test');
const assert = require('node:assert/strict');
const { LinodeConnector } = require('../dist/connectors/linode/linode.connector.js');

// Postpaid: account `balance` is the amount owed (positive); 200 owed → stored as net -200.
const ACCOUNT = { balance: 200, balance_uninvoiced: 145 };
// Two pages to exercise the page/pages pagination loop.
const INSTANCES_P1 = {
  data: [
    {
      id: 12345,
      label: 'web-1',
      region: 'us-east',
      type: 'g6-standard-1',
      status: 'running',
      ipv4: ['203.0.113.5'],
      image: 'linode/debian12',
      specs: { vcpus: 2, memory: 4096, disk: 81920 },
    },
  ],
  page: 1,
  pages: 2,
  results: 2,
};
const INSTANCES_P2 = {
  data: [{ id: 67890, label: '', region: 'de-fra', type: 'g6-nanode-1', status: 'running' }],
  page: 2,
  pages: 2,
  results: 2,
};
// g6-standard-1 carries a us-east region override (12) that must beat its base monthly (10).
const TYPES = {
  data: [
    {
      id: 'g6-standard-1',
      price: { hourly: 0.015, monthly: 10 },
      region_prices: [{ id: 'us-east', hourly: 0.018, monthly: 12 }],
    },
    { id: 'g6-nanode-1', price: { hourly: 0.0075, monthly: 5 } },
  ],
  page: 1,
  pages: 1,
};
const REGIONS = {
  data: [
    { id: 'us-east', country: 'us' },
    { id: 'de-fra', country: 'de' },
  ],
  page: 1,
  pages: 1,
};
const PAYMENTS = { data: [{ id: 111, date: '2026-06-01T10:00:00', usd: 50 }], page: 1, pages: 1 };
const INVOICES = {
  data: [{ id: 222, date: '2026-06-01T00:00:00', label: 'Invoice', total: 12.5 }],
  page: 1,
  pages: 1,
};

function makeConnector(overrides = {}) {
  const conn = new LinodeConnector('token');
  // Order matters: more specific account paths are matched before the bare "/account".
  const routes = {
    '/account/payments': PAYMENTS,
    '/account/invoices': INVOICES,
    '/account': ACCOUNT,
    '/linode/types': TYPES,
    '/linode/instances': null, // page-dependent, resolved below
    '/regions': REGIONS,
    ...overrides,
  };
  conn.http = {
    get: async (url, config) => {
      const hit = Object.keys(routes).find((path) => url.includes(path));
      let value = hit ? routes[hit] : { data: [], page: 1, pages: 1 };
      if (url.includes('/linode/instances') && !(value instanceof Error)) {
        value = (config?.params?.page ?? 1) === 1 ? INSTANCES_P1 : INSTANCES_P2;
      }
      if (value instanceof Error) throw value;
      return { data: value };
    },
  };
  return conn;
}

test('fetchAccount: net position (owed → negative) + USD', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '-200'); // 200 owed → -200 net
  assert.equal(acc.currency, 'USD');
});

test('fetchServices: pagination, region-price override, region→country, vps type', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2); // both pages collected

  const a = svcs[0];
  assert.equal(a.externalId, '12345');
  assert.equal(a.name, 'web-1');
  assert.equal(a.type, 'vps');
  assert.equal(a.period, 'monthly');
  assert.equal(a.currency, 'USD');
  assert.equal(a.cost.toString(), '12'); // us-east override beats base 10
  assert.equal(a.countryCode, 'US'); // region country uppercased
  assert.equal(a.meta.region, 'us-east');
  assert.equal(a.meta.vcpus, 2);

  const b = svcs[1];
  assert.equal(b.externalId, '67890');
  assert.equal(b.name, 'linode-67890'); // empty label → fallback
  assert.equal(b.cost.toString(), '5'); // base monthly (no region override)
  assert.equal(b.countryCode, 'DE');
});

test('fetchServices: types/regions failure is best-effort (cost + country unset)', async () => {
  const conn = makeConnector({ '/linode/types': new Error('down'), '/regions': new Error('down') });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2); // instances still returned
  assert.equal(svcs[0].cost, undefined);
  assert.equal(svcs[0].countryCode, undefined);
});

test('fetchPayments: payments → topup, invoices → charge, namespaced ids', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(pays.length, 2);

  const topup = pays.find((p) => p.type === 'topup');
  assert.equal(topup.externalId, 'payment:111');
  assert.equal(topup.amount.toString(), '50');
  assert.equal(topup.currency, 'USD');
  assert.equal(topup.date.toISOString(), '2026-06-01T10:00:00.000Z'); // naive → UTC

  const charge = pays.find((p) => p.type === 'charge');
  assert.equal(charge.externalId, 'invoice:222');
  assert.equal(charge.amount.toString(), '12.5');
  assert.equal(charge.description, 'Invoice');
});

test('fetchPayments: one ledger failing does not drop the other', async () => {
  const conn = makeConnector({ '/account/invoices': new Error('boom') });
  const pays = await conn.fetchPayments(new AbortController().signal);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].type, 'topup'); // payments survived
});
