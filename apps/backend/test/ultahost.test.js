const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const { UltaHostConnector } = require('../dist/connectors/ultahost/ultahost.connector');

const signal = new AbortController().signal;
const hosting = {
  id: 8,
  product_name: 'Linux VPS',
  domain: '',
  amount: '59.94',
  billingcycle: 'Semi-Annually',
  status: 'Active',
  nextduedate: '2027-01-03',
};
const page = (data, offset = 0, total = data.length) => {
  const end = offset + data.length;
  return {
    status: 200,
    data,
    meta: {
      current_offset: offset,
      has_more: end < total,
      next_offset: end < total ? end : null,
      total_records: total,
    },
  };
};

function connector(t, response) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://bill.ultahost.com/client-api/v1');
    assert.equal(config.headers['x-api-key'], 'fixture');
    assert.equal(config.maxRedirects, 0);
    return {
      get: async (path, req) => {
        assert.equal(path, '');
        assert.equal(req.signal, signal);
        return { data: response(req.params) };
      },
    };
  });
  return new UltaHostConnector('fixture');
}

test('syncs account currency, paginated hosting, separate domain IDs and positive paid invoices', async (t) => {
  const c = connector(t, ({ action, status, offset }) => {
    switch (action) {
      case 'get_profile':
        return { status: 200, data: { credit: '0.00', currency_code: 'EUR' } };
      case 'get_services':
        assert.equal(status, 'Active');
        return page([{ ...hosting, id: 8 + offset }], offset, 2);
      case 'get_domains':
        return page([
          {
            id: 8,
            domain: 'example.net',
            registrationperiod: 2,
            recurringamount: '25.50',
            status: 'Active',
          },
        ]);
      case 'get_invoices':
        assert.equal(status, 'Paid');
        return page(
          ['25.00', '0.00'].map((total, id) => ({
            id: id + 1,
            date: '2026-12-01',
            total,
            status: 'Paid',
          })),
        );
      default:
        assert.fail(action);
    }
  });
  const account = await c.fetchAccount(signal);
  assert.equal(account.balance.toString(), '0');
  const services = await c.fetchServices(signal);
  assert.deepEqual(
    services.map((s) => s.externalId),
    ['service:8', 'service:9', 'domain:8'],
  );
  assert.equal(services[0].cost.toString(), '9.99');
  assert.equal(services[0].nextBilling.toISOString(), '2027-01-03T00:00:00.000Z');
  assert.equal(services[2].cost.toString(), '12.75');
  const payments = await c.fetchPayments(signal);
  assert.deepEqual(
    payments.map((p) => [p.externalId, p.amount.toString(), p.currency]),
    [['invoice:1', '25', 'EUR']],
  );
});

test('rejects an incomplete inventory, including failure after loading hosting', async (t) => {
  const c = connector(t, ({ action }) =>
    action === 'get_services'
      ? page([hosting])
      : { ...page([]), meta: { ...page([]).meta, total_records: 2 } },
  );
  await assert.rejects(c.fetchServices(signal), /incomplete get_domains/);
});

test('rejects an error envelope without exposing the body', async (t) => {
  const c = connector(t, () => ({ status: 403, message: 'fixture', data: [] }));
  await assert.rejects(c.fetchServices(signal), {
    message: 'UltaHost: invalid get_services response',
  });
});

test('keeps resources identifiable when optional names are missing', async (t) => {
  const c = connector(t, ({ action }) =>
    action === 'get_services'
      ? page([{ ...hosting, product_name: null }])
      : page([{ id: 8, recurringamount: '12', registrationperiod: 1, status: 'Active' }]),
  );
  const services = await c.fetchServices(signal);
  assert.deepEqual(
    services.map((s) => s.name),
    ['Service #8', 'Domain #8'],
  );
});
