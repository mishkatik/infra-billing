const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { GigahostConnector } = require('../dist/connectors/gigahost/gigahost.connector');

const originalCreate = axios.create;

function connector(t, routes) {
  const calls = [];
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://api.gigahost.no/api/v0');
    assert.equal(config.headers.Authorization, 'Bearer flux_live_test');
    assert.equal(config.maxRedirects, 0);
    return originalCreate({
      ...config,
      adapter: async (request) => {
        calls.push(request.url);
        const route = routes[request.url];
        if (!route) throw new Error(`unexpected ${request.url}`);
        return { data: typeof route === 'function' ? route(request) : route };
      },
    });
  });
  return { connector: new GigahostConnector('flux_live_test'), calls };
}

const invoice = (id, fields) => ({
  inv_id: id,
  inv_number: `N${id}`,
  inv_bookdate: '1733900000',
  inv_total_vat: '125.00',
  inv_currency: 'NOK',
  inv_paid: '1',
  inv_topup: '0',
  inv_credit: '0',
  inv_credited: '0',
  services: [{ srv_id: '10' }, { srv_id: null }],
  ...fields,
});

const invoices = [
  invoice('1'),
  invoice('2', { inv_topup: '1', services: [] }),
  invoice('3', { inv_paid: '0' }),
  invoice('4', { inv_credited: '1' }),
  invoice('5', { inv_credit: '1' }),
];

function billing(extra) {
  return {
    data: { billing: { payment_type: 'card' }, credit: null, orders: [], invoices, ...extra },
  };
}

test('a card-paying account has no balance and its paid invoices are top-ups', async (t) => {
  const { connector: c, calls } = connector(t, { '/billing': billing() });
  const signal = new AbortController().signal;
  assert.deepEqual(await c.fetchAccount(signal), { balance: null, currency: 'NOK' });
  const payments = await c.fetchPayments(signal);
  assert.deepEqual(
    payments.map((p) => [p.externalId, p.type, p.amount.toString(), p.serviceExternalId]),
    [
      ['invoice:1', 'topup', '125', '10'],
      ['invoice:2', 'topup', '125', undefined],
    ],
  );
  assert.equal(payments[0].date.toISOString(), '2024-12-11T06:53:20.000Z');
  assert.deepEqual(calls, ['/billing'], 'one /billing request serves balance and payments');
});

test('an account paying from credit: credit is the balance, only top-ups are top-ups', async (t) => {
  const credit = [
    { credit_amount: '300.50', credit_currency: 'NOK' },
    { credit_amount: '20', credit_currency: 'NOK' },
    { credit_amount: '5', credit_currency: 'EUR' },
  ];
  const { connector: c } = connector(t, {
    '/billing': billing({ billing: { payment_type: 'credit' }, credit }),
  });
  const signal = new AbortController().signal;
  const account = await c.fetchAccount(signal);
  assert.equal(account.balance.toString(), '320.5');
  assert.equal(account.currency, 'NOK');
  const payments = await c.fetchPayments(signal);
  assert.deepEqual(
    payments.map((p) => [p.externalId, p.type]),
    [
      ['invoice:1', 'charge'],
      ['invoice:2', 'topup'],
    ],
  );
});

test('servers take their price from the order and other subscriptions become services', async (t) => {
  const orders = [
    {
      order_id: '1',
      order_status: 'active',
      order_billing_type: 'recurring',
      order_billing_cycle: '1',
      order_total: '600',
      order_currency: 'NOK',
      order_billing_date: '01.02.2027',
      products: [{ srv_id: '10' }, { srv_id: '11' }],
    },
    {
      order_id: '2',
      order_status: 'active',
      order_billing_type: 'recurring',
      order_billing_cycle: '12',
      order_total: '150',
      order_currency: 'NOK',
      order_billing_date: '15.03.2027',
      products: [{ srv_id: '0', product_name: 'example.no', op_type: 'domain' }],
    },
    {
      order_id: '3',
      order_status: 'cancelled',
      order_billing_type: 'recurring',
      order_billing_cycle: '1',
      order_total: '99',
      products: [],
    },
  ];
  const hourly = [
    { srv_id: '12', rate_hourly: '1', monthly_cap: '500', currency: 'NOK' },
    { srv_id: '12', rate_hourly: '0.1', monthly_cap: null, currency: 'NOK' },
  ];
  const pages = {
    1: {
      meta: { total_pages: 2 },
      data: [
        {
          srv_id: 10,
          srv_name: 'db',
          srv_type: 'dedicated',
          datacenter: { region_name: 'Sandefjord', region_country: 'Norge' },
          // /billing already moved its date a period ahead; the server's own order did not.
          order: { order_id: '1', order_billing_date: '01.01.2027' },
        },
        { srv_id: '11', srv_primary_ip: '192.0.2.1', order: { order_id: '1' } },
      ],
    },
    2: { meta: { total_pages: 2 }, data: [{ srv_id: '12', srv_type: 'vps' }] },
  };
  const { connector: c } = connector(t, {
    '/billing': billing({ orders, hourly }),
    '/servers': (request) => pages[request.params.page],
  });
  const services = await c.fetchServices(new AbortController().signal);
  assert.deepEqual(
    services.map((s) => [
      s.externalId,
      s.name,
      s.type,
      s.countryCode,
      s.cost?.toString(),
      s.period,
      s.nextBilling?.toISOString().slice(0, 10),
    ]),
    [
      ['10', 'db', 'dedicated', 'NO', '300', 'monthly', '2027-01-01'],
      ['11', '192.0.2.1', 'vps', undefined, '300', 'monthly', '2027-02-01'],
      // 730 h × 1 capped at 500, plus 730 h × 0.1 uncapped.
      ['12', 'gh-12', 'vps', undefined, '573', 'monthly', undefined],
      ['order:2', 'example.no', 'other', undefined, '150', 'yearly', '2027-03-15'],
    ],
  );
});

test('an API error carries the status and message but not the key', async (t) => {
  t.mock.method(axios, 'create', (config) =>
    originalCreate({
      ...config,
      adapter: async (request) => {
        const err = new axios.AxiosError('bad', 'ERR_BAD_REQUEST', request);
        err.response = { status: 401, data: { meta: { message: 'Invalid API key' } } };
        throw err;
      },
    }),
  );
  const failing = new GigahostConnector('flux_live_secret');
  await assert.rejects(failing.fetchAccount(new AbortController().signal), (e) => {
    assert.equal(e.message, 'Gigahost: /billing: HTTP 401: Invalid API key');
    assert.ok(!JSON.stringify(e).includes('flux_live_secret'));
    return true;
  });
});
