const test = require('node:test');
const assert = require('node:assert/strict');
const { AkenaiConnector } = require('../dist/connectors/akenai/akenai.connector.js');

const svc = (o) => ({
  id: 's1',
  hostname: 'web-1',
  plan_name: 'NVMe-2',
  status: 'active',
  power_state: 'active',
  currency: 'USD',
  period_months: 1,
  renewal_minor: 599,
  auto_renew: true,
  location_id: 'loc-nl',
  current_period_end: '2026-12-20T10:00:00Z',
  grace_until: null,
  suspend_reason: null,
  terminated_at: null,
  created_at: '2026-11-20T10:00:00Z',
  ...o,
});
const routes = {
  '/balance': {
    currency: 'USD',
    balance_minor: 1234,
    available_minor: 1234,
    reserved_minor: 0,
    credit_limit_minor: 0,
  },
  '/catalog': { locations: [{ id: 'loc-nl', code: 'ams', name: 'Amsterdam', country: 'nl' }] },
  '/services': {
    items: [
      svc({}),
      svc({ id: 's2', period_months: 6, renewal_minor: 3000 }),
      svc({ id: 's3', period_months: 24, renewal_minor: 10000 }),
      svc({ id: 's4', status: 'terminated', terminated_at: '2026-11-01T00:00:00Z' }),
    ],
  },
};
const pages = {
  '/payments': [
    {
      items: [
        {
          id: 'p1',
          status: 'succeeded',
          provider: 'cryptomus',
          amount_usd_minor: 1000,
          refunded_usd_minor: 0,
          charge_amount: '10.00',
          charge_currency: 'USDT',
          created_at: '2026-11-01T00:00:00Z',
          completed_at: '2026-11-01T00:05:00Z',
        },
        {
          id: 'p2',
          status: 'partially_refunded',
          provider: 'card',
          amount_usd_minor: 2000,
          refunded_usd_minor: 500,
          charge_amount: '1600.00',
          charge_currency: 'RUB',
          created_at: '2026-11-02T00:00:00Z',
          completed_at: null,
        },
      ],
      next_offset: 2,
    },
    {
      items: [
        {
          id: 'p3',
          status: 'failed',
          provider: 'card',
          amount_usd_minor: 500,
          refunded_usd_minor: 0,
          charge_amount: '5',
          charge_currency: 'USD',
          created_at: '2026-11-03T00:00:00Z',
          completed_at: null,
        },
      ],
      next_offset: null,
    },
  ],
  '/invoices': [
    {
      items: [
        {
          id: 'i1',
          number: 'AK-2026-000001',
          kind: 'charge',
          currency: 'USD',
          total_minor: 599,
          paid_at: '2026-11-20T10:00:00Z',
          lines: [{ description: 'NVMe-2', amount_minor: 599, service_id: 's1' }],
        },
        {
          id: 'i2',
          number: 'AK-2026-000002',
          kind: 'credit_note',
          currency: 'USD',
          total_minor: 100,
          paid_at: '2026-11-21T10:00:00Z',
          lines: [],
        },
        {
          id: 'i3',
          number: 'AK-2026-000003',
          kind: 'charge',
          currency: 'USD',
          total_minor: 800,
          paid_at: '2026-11-22T10:00:00Z',
          lines: [
            { description: 'a', amount_minor: 400, service_id: 's1' },
            { description: 'b', amount_minor: 400, service_id: 's2' },
          ],
        },
      ],
      next_offset: null,
    },
  ],
  '/balance/legacy-history': [
    {
      items: [
        {
          id: 'l1',
          kind: 'payment',
          status: 'credited',
          occurred_at: '2026-11-14T18:00:00Z',
          amount: '20.00',
          unpaid: '0.00',
          currency: 'USD',
          method: 'Cryptobot',
          reference: '#1',
          description: 'Top-up via Cryptobot',
          service_id: null,
        },
        {
          id: 'l2',
          kind: 'payment',
          status: 'refunded',
          occurred_at: '2026-11-10T00:00:00Z',
          amount: '5.00',
          unpaid: '0.00',
          currency: 'USD',
          method: 'Cryptobot',
          reference: '#2',
          description: 'x',
          service_id: null,
        },
        {
          id: 'l3',
          kind: 'charge',
          status: null,
          occurred_at: '2026-11-26T00:00:00Z',
          amount: '8.0000',
          unpaid: '1.0000',
          currency: 'USD',
          method: null,
          reference: '#3',
          description: 'PLAN-1',
          service_id: 's1',
        },
        {
          id: 'l4',
          kind: 'credit',
          status: null,
          occurred_at: '2026-11-01T00:00:00Z',
          amount: '2.00',
          unpaid: '0.00',
          currency: 'USD',
          method: null,
          reference: '#4',
          description: 'bonus',
          service_id: null,
        },
      ],
      next_offset: null,
    },
  ],
};
function connector() {
  const c = new AkenaiConnector('ak_x_y');
  c.http.defaults.adapter = async (config) => {
    const url = config.url;
    let data = routes[url];
    if (pages[url]) data = pages[url][config.params.offset ? 1 : 0];
    if (!data) throw new Error(`unexpected ${url}`);
    return { data, status: 200, headers: {}, config };
  };
  return c;
}
const sig = new AbortController().signal;

test('balance in USD from cents', async () => {
  const a = await connector().fetchAccount(sig);
  assert.equal(a.balance.toFixed(2), '12.34');
  assert.equal(a.currency, 'USD');
});

test('services: terminated skipped, periods pro-rated, country from catalog', async () => {
  const s = await connector().fetchServices(sig);
  assert.deepEqual(
    s.map((x) => x.externalId),
    ['s1', 's2', 's3'],
  );
  assert.equal(s[0].cost.toFixed(2), '5.99');
  assert.equal(s[0].period, 'monthly');
  assert.equal(s[0].countryCode, 'NL');
  assert.equal(s[0].nextBilling.toISOString(), '2026-12-20T10:00:00.000Z');
  assert.equal(s[1].period, 'monthly');
  assert.equal(s[1].cost.toFixed(2), '5.00');
  assert.equal(s[2].period, 'yearly');
  assert.equal(s[2].cost.toFixed(2), '50.00');
});

test('payments: settled top-ups net of refunds, charges linked to a single server', async () => {
  const p = await connector().fetchPayments(sig);
  const by = Object.fromEntries(p.map((x) => [x.externalId, x]));
  assert.deepEqual(Object.keys(by).sort(), [
    'invoice:i1',
    'invoice:i3',
    'legacy:l1',
    'legacy:l3',
    'payment:p1',
    'payment:p2',
  ]);
  assert.equal(by['payment:p1'].amount.toFixed(2), '10.00');
  assert.equal(by['payment:p1'].description, '10.00 USDT via cryptomus');
  assert.equal(by['payment:p2'].amount.toFixed(2), '15.00');
  assert.equal(by['invoice:i1'].type, 'charge');
  assert.equal(by['invoice:i1'].serviceExternalId, 's1');
  assert.equal(by['invoice:i3'].serviceExternalId, undefined);
  assert.equal(by['legacy:l1'].type, 'topup');
  assert.equal(by['legacy:l1'].amount.toFixed(2), '20.00');
  assert.equal(by['legacy:l3'].type, 'charge');
  assert.equal(by['legacy:l3'].amount.toFixed(2), '7.00');
  assert.equal(by['legacy:l3'].serviceExternalId, 's1');
});
