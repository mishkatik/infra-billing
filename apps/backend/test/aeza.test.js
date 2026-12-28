// Unit tests for the Aeza connector mapping, shaped after the live OpenAPI spec
// (my.aeza.net/api/v2/docs-json). Money is in minor units (÷100); lists wrap as { items, total }.
const test = require('node:test');
const assert = require('node:assert/strict');
const { AezaConnector } = require('../dist/connectors/aeza/aeza.connector.js');
const { mapTerm } = require('../dist/connectors/aeza/aeza.mapper.js');
const {
  AEZA_DEFAULT_BASE_URL,
  normalizeAezaBaseUrl,
  parseAezaCredentials,
} = require('../dist/connectors/aeza/aeza.types.js');

const ACCOUNT = { balance: 150000, currency: 'RUB' }; // 1500.00 RUB, prepaid
const SERVICES = {
  items: [
    {
      id: 1,
      name: 'web-1',
      ip: '1.2.3.4',
      price: 50000, // 500.00
      paymentTerm: 'month',
      expiresAt: '2026-07-01T00:00:00.000Z',
      status: 'active',
      typeSlug: 'vps',
      locationCode: 'de',
      productName: 'SWE-PROMO',
      autoProlong: true,
    },
    {
      id: 2,
      name: 'mydomain',
      price: 120000,
      paymentTerm: 'year',
      status: 'active',
      typeSlug: 'domain',
      locationCode: 'nl',
    },
    {
      id: 3,
      name: 'lifetime',
      price: 990000,
      paymentTerm: 'eternal',
      status: 'active',
      typeSlug: 'vps',
    },
    // status=deleted → must be skipped.
    { id: 4, name: 'gone', price: 10000, paymentTerm: 'month', status: 'deleted', typeSlug: 'vps' },
  ],
  total: 4,
};
const TRANSACTIONS = {
  items: [
    // Top-up → individual payment.
    {
      id: 101,
      amount: 150000,
      type: 'replenishment',
      status: 'performed',
      performedAt: '2026-06-15T10:00:00.000Z',
    },
    // Two charges on 06-15 (one a free hourly prolong) → summed into one daily entry of 500.
    {
      id: 102,
      amount: 50000,
      type: 'prolong',
      status: 'performed',
      performedAt: '2026-06-15T08:00:00.000Z',
      serviceId: 1,
    },
    {
      id: 103,
      amount: 0,
      type: 'prolong',
      status: 'performed',
      performedAt: '2026-06-15T09:00:00.000Z',
      serviceId: 2,
    },
    // Charge on a different day → its own daily entry of 300.
    {
      id: 104,
      amount: 30000,
      type: 'buy',
      status: 'performed',
      performedAt: '2026-06-16T00:00:00.000Z',
    },
    // A day whose charges net to zero → dropped entirely.
    {
      id: 105,
      amount: 0,
      type: 'prolong',
      status: 'performed',
      performedAt: '2026-06-17T00:00:00.000Z',
    },
    // status=cancelled → must be skipped.
    {
      id: 106,
      amount: 20000,
      type: 'buy',
      status: 'cancelled',
      createdAt: '2026-06-10T00:00:00.000Z',
    },
  ],
  total: 6,
};

function makeConnector(overrides = {}) {
  const conn = new AezaConnector({ token: 'key' });
  const routes = {
    '/accounts/me': ACCOUNT,
    '/services': SERVICES,
    '/billing/transactions': TRANSACTIONS,
    ...overrides,
  };
  conn.http = {
    get: async (url) => {
      const hit = Object.keys(routes).find((path) => url.includes(path));
      const value = hit ? routes[hit] : { items: [], total: 0 };
      if (value instanceof Error) throw value;
      return { data: value };
    },
  };
  return conn;
}

test('fetchAccount: minor units → major, account currency', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '1500'); // 150000 / 100
  assert.equal(acc.currency, 'RUB');
});

test('fetchServices: ÷100 price, term→period, deleted skipped, location→country', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 3); // deleted dropped

  const vps = svcs.find((s) => s.externalId === '1');
  assert.equal(vps.name, 'web-1');
  assert.equal(vps.type, 'vps');
  assert.equal(vps.cost.toString(), '500'); // 50000 / 100
  assert.equal(vps.period, 'monthly'); // month
  assert.equal(vps.countryCode, 'DE'); // locationCode uppercased
  assert.equal(vps.currency, undefined); // left to the sync's account-currency fallback
  assert.equal(vps.nextBilling instanceof Date, true);
  assert.equal(vps.meta.ip, '1.2.3.4');

  const domain = svcs.find((s) => s.externalId === '2');
  assert.equal(domain.type, 'domain');
  assert.equal(domain.cost.toString(), '1200');
  assert.equal(domain.period, 'yearly'); // year
  assert.equal(domain.countryCode, 'NL');

  const lifetime = svcs.find((s) => s.externalId === '3');
  assert.equal(lifetime.cost.toString(), '9900');
  assert.equal(lifetime.period, 'onetime'); // eternal
});

test('fetchPayments: topups individual, charges aggregated per day, zero-day dropped', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  // 1 topup + day 06-15 + day 06-16 (06-17 nets to zero → dropped, 106 cancelled → skipped).
  assert.equal(pays.length, 3);

  const topup = pays.find((p) => p.type === 'topup');
  assert.equal(topup.externalId, 'txn:101');
  assert.equal(topup.amount.toString(), '1500'); // 150000 / 100
  assert.equal(topup.currency, 'RUB'); // from the account

  const day15 = pays.find((p) => p.externalId === 'aeza:day:2026-06-15');
  assert.equal(day15.type, 'charge');
  assert.equal(day15.amount.toString(), '500'); // 50000 + 0, ÷100
  assert.equal(day15.serviceExternalId, undefined); // aggregate isn't tied to a service
  assert.equal(day15.date.toISOString(), '2026-06-15T00:00:00.000Z');

  const day16 = pays.find((p) => p.externalId === 'aeza:day:2026-06-16');
  assert.equal(day16.amount.toString(), '300');

  assert.equal(
    pays.some((p) => p.externalId === 'aeza:day:2026-06-17'),
    false,
  ); // zero-sum dropped
});

test('branch base URL: allowlist, panel-or-API form, default .net', () => {
  assert.equal(normalizeAezaBaseUrl('https://my.aeza.ru'), 'https://my.aeza.ru');
  assert.equal(normalizeAezaBaseUrl('https://my.aeza.ru/'), 'https://my.aeza.ru');
  // The owner may paste the full API URL instead of the panel origin.
  assert.equal(normalizeAezaBaseUrl(' https://My.Aeza.RU/api/v2/ '), 'https://my.aeza.ru');
  assert.equal(normalizeAezaBaseUrl('https://my.aeza.net'), 'https://my.aeza.net');
  // Off-allowlist hosts are refused — they would receive the API key.
  assert.equal(normalizeAezaBaseUrl('https://evil.example.com'), null);
  assert.equal(normalizeAezaBaseUrl('http://my.aeza.ru'), null);
  assert.equal(normalizeAezaBaseUrl('https://my.aeza.ru.evil.com'), null);

  assert.equal(
    new AezaConnector({ token: 'k' }).http.defaults.baseURL,
    `${AEZA_DEFAULT_BASE_URL}/api/v2`,
  );
  assert.equal(
    new AezaConnector({ token: 'k', baseUrl: 'https://my.aeza.ru' }).http.defaults.baseURL,
    'https://my.aeza.ru/api/v2',
  );
  assert.throws(
    () => new AezaConnector({ token: 'k', baseUrl: 'https://evil.example.com' }),
    /baseUrl must be/,
  );
});

test('credentials: JSON { token, baseUrl? } and legacy bare key both parse', () => {
  assert.deepEqual(parseAezaCredentials('{"token":"k","baseUrl":"https://my.aeza.ru"}'), {
    token: 'k',
    baseUrl: 'https://my.aeza.ru',
  });
  // Providers saved before the branch field hold the bare key — no migration.
  assert.deepEqual(parseAezaCredentials('raw-api-key'), { token: 'raw-api-key' });
  // An all-digit key parses as a JSON number, not an object — must stay a token.
  assert.deepEqual(parseAezaCredentials('12345'), { token: '12345' });
});

test('mapTerm: week maps directly to weekly without monthly normalization', () => {
  const mapped = mapTerm('week', 70000);
  assert.equal(mapped.cost.toString(), '700');
  assert.equal(mapped.period, 'weekly');
});
