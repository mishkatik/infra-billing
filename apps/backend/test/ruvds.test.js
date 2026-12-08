const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { RuvdsConnector } = require('../dist/connectors/ruvds/ruvds.connector');

function connectorWithAdapter(t, adapter) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://api.ruvds.com');
    assert.equal(config.headers.Authorization, 'Bearer test-token');
    assert.equal(config.maxRedirects, 0);
    return originalCreate({ ...config, adapter });
  });
  return new RuvdsConnector('test-token');
}

const originalCreate = axios.create;

test('reads the cash balance in RUB without losing a negative amount', async (t) => {
  const signal = new AbortController().signal;
  const connector = connectorWithAdapter(t, async (request) => {
    assert.equal(request.url, '/v2/balance');
    assert.deepEqual(request.params, { type: 'default', currency_id: 1 });
    assert.equal(request.signal, signal);
    return { data: { amount: -12.34, currency: 1, type: 'default' } };
  });
  const account = await connector.fetchAccount(signal);
  assert.equal(account.balance.toString(), '-12.34');
  assert.equal(account.currency, 'RUB');
});

test('imports every server page with its price and paid-through date', async (t) => {
  const signal = new AbortController().signal;
  const pages = [];
  const costs = {
    42: { cost_rub: 600, payment_period: 4 },
    43: { cost_rub: 0, payment_period: 1 },
    44: { cost_rub: 320, payment_period: 2 },
  };
  const connector = connectorWithAdapter(t, async (request) => {
    assert.equal(request.signal, signal);
    const cost = request.url.match(/^\/v2\/servers\/(\d+)\/cost$/);
    if (cost) {
      if (cost[1] === '45') throw new axios.AxiosError('boom', undefined, request);
      return { data: costs[cost[1]] };
    }
    assert.equal(request.url, '/v2/servers');
    assert.equal(request.params.get_paid_till, true);
    const { page } = request.params;
    pages.push(page);
    return {
      data: {
        servers:
          page === 1
            ? [
                {
                  virtual_server_id: 42,
                  user_comment: ' Worker ',
                  paid_till: '2027-01-02T10:00:00+03:00',
                },
                { virtual_server_id: 99, status: 'deleted' },
              ]
            : [
                { virtual_server_id: 43, user_comment: ' ', paid_till: null },
                { virtual_server_id: 44, paid_till: '2027-03-01T12:00:00' },
                { virtual_server_id: 45 },
              ],
        pagination: { next_page: page === 1 ? 2 : null },
      },
    };
  });
  const services = await connector.fetchServices(signal);
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(
    services.map(({ externalId, name, cost, currency, period, nextBilling }) => ({
      externalId,
      name,
      cost: cost?.toString(),
      currency,
      period,
      nextBilling,
    })),
    [
      {
        externalId: '42',
        name: 'Worker',
        cost: '100',
        currency: 'RUB',
        period: 'monthly',
        nextBilling: new Date('2027-01-02T07:00:00Z'),
      },
      {
        externalId: '43',
        name: 'ruvds-43',
        cost: undefined,
        currency: undefined,
        period: undefined,
        nextBilling: null,
      },
      {
        externalId: '44',
        name: 'ruvds-44',
        cost: '320',
        currency: 'RUB',
        period: 'monthly',
        nextBilling: new Date('2027-03-01T12:00:00Z'),
      },
      {
        externalId: '45',
        name: 'ruvds-45',
        cost: undefined,
        currency: undefined,
        period: undefined,
        nextBilling: undefined,
      },
    ],
  );
});

test('imports the cash ledger across pages with stable ids for identical rows', async (t) => {
  const signal = new AbortController().signal;
  const connector = connectorWithAdapter(t, async (request) => {
    assert.equal(request.url, '/v2/payments');
    assert.equal(request.params.type, 'default');
    const charge = {
      dt: '2026-11-01T00:00:00',
      direction: 2,
      amount: 320,
      currency: 1,
      type: 'default',
    };
    return {
      data:
        request.params.page === 1
          ? {
              payments: [
                {
                  dt: '2026-10-30T12:00:00Z',
                  direction: 1,
                  amount: 1000,
                  currency: 1,
                  type: 'default',
                  pay_source: 'Card',
                },
                charge,
                charge,
              ],
              pagination: { next_page: 2 },
            }
          : {
              payments: [
                {
                  dt: '2026-11-02T00:00:00Z',
                  direction: 1,
                  amount: 50,
                  currency: 1,
                  type: 'bonus',
                },
              ],
              pagination: { next_page: null },
            },
    };
  });
  const payments = await connector.fetchPayments(signal);
  assert.deepEqual(
    payments.map(({ externalId, type, amount, currency, date, description }) => ({
      externalId,
      type,
      amount: amount.toString(),
      currency,
      date: date.toISOString(),
      description,
    })),
    [
      {
        externalId: 'topup:RUB:2026-10-30T12:00:00.000Z:1000.00:1',
        type: 'topup',
        amount: '1000',
        currency: 'RUB',
        date: '2026-10-30T12:00:00.000Z',
        description: 'Card',
      },
      {
        externalId: 'charge:RUB:2026-11-01T00:00:00.000Z:320.00:1',
        type: 'charge',
        amount: '320',
        currency: 'RUB',
        date: '2026-11-01T00:00:00.000Z',
        description: undefined,
      },
      {
        externalId: 'charge:RUB:2026-11-01T00:00:00.000Z:320.00:2',
        type: 'charge',
        amount: '320',
        currency: 'RUB',
        date: '2026-11-01T00:00:00.000Z',
        description: undefined,
      },
    ],
  );
});

test('rejects malformed server lists rather than treating them as empty', async (t) => {
  const connector = connectorWithAdapter(t, async () => ({ data: {} }));
  await assert.rejects(
    connector.fetchServices(new AbortController().signal),
    /RUVDS: invalid server list/,
  );
});

test('does not expose credentials or API response bodies on HTTP failure', async (t) => {
  const connector = connectorWithAdapter(t, async (request) => {
    throw new axios.AxiosError('test-token', undefined, request, undefined, {
      status: 401,
      data: { message: 'test-token' },
    });
  });
  await assert.rejects(connector.fetchAccount(new AbortController().signal), {
    message: 'RUVDS: HTTP 401',
  });
});
