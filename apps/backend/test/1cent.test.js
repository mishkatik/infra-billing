const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const { OneCentConnector } = require('../dist/connectors/1cent/1cent.connector');

const signal = new AbortController().signal;
const server = {
  id: 'srv-1',
  name: 'web-1',
  productType: 'VPS',
  status: 'ACTIVE',
  tariff: { code: 'start', name: 'Start' },
  datacenter: { code: 'fi-hicpu', name: 'Helsinki' },
  osImage: 'Debian 13',
  ipv4: '192.0.2.1',
  autoRenew: true,
  periodMonths: 1,
  renewalPrice: '300.00',
  expiresAt: '2027-02-10T09:00:00.000Z',
  nextCharge: { amount: '300.00', at: '2027-02-09T09:00:00.000Z' },
};
const row = {
  id: 'tx-1',
  type: 'CHARGE',
  signedAmount: '-300.00',
  description: 'Renewal of web-1',
  serviceId: 'srv-1',
  createdAt: '2027-01-10T09:00:00.000Z',
};

function apiError(status, data, headers = {}) {
  const response = { status, data, headers };
  return new axios.AxiosError('Request failed', 'ERR_BAD_REQUEST', {}, null, response);
}

/** `respond(path, params)` returns the body of a request or an Error to throw. */
function connector(t, respond) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://bill.1cent.host/api');
    assert.equal(config.headers.Authorization, 'Bearer cx_fixture');
    assert.equal(config.maxRedirects, 0);
    return {
      get: async (path, req) => {
        assert.equal(req.signal, signal);
        const body = respond(path, req.params);
        if (body instanceof Error) throw body;
        return { data: body };
      },
    };
  });
  return new OneCentConnector(' cx_fixture\n');
}

test('reads the balance in roubles', async (t) => {
  const c = connector(t, (path) => {
    assert.equal(path, '/account');
    return { balance: '-4.10', role: 'CUSTOMER' };
  });
  const account = await c.fetchAccount(signal);
  assert.equal(account.balance.toString(), '-4.1');
  assert.equal(account.currency, 'RUB');
});

test('maps servers with the price and date of the next renewal', async (t) => {
  const c = connector(t, (path) => {
    assert.equal(path, '/services');
    return [
      server,
      { ...server, id: 'srv-2', autoRenew: false, nextCharge: null, status: 'SUSPENDED' },
      { ...server, id: 'srv-3', periodMonths: 3, renewalPrice: '855.00' },
      { ...server, id: 'srv-4', periodMonths: 6, renewalPrice: '1620.00' },
      { ...server, id: 'srv-5', periodMonths: 12, renewalPrice: null },
      { ...server, id: 'srv-6', productType: 'DEDICATED', datacenter: { code: 'nl' }, name: '' },
      { ...server, id: 'srv-7', periodMonths: undefined },
      { ...server, id: 'srv-8', status: 'DELETED' },
    ];
  });
  const services = await c.fetchServices(signal);
  assert.deepEqual(
    services.map((s) => [
      s.externalId,
      s.name,
      s.type,
      s.countryCode,
      s.cost.toFixed(2),
      s.period,
      s.nextBilling.toISOString().slice(0, 10),
    ]),
    [
      ['srv-1', 'web-1', 'vps', 'FI', '300.00', 'monthly', '2027-02-09'],
      ['srv-2', 'web-1', 'vps', 'FI', '300.00', 'monthly', '2027-02-10'],
      ['srv-3', 'web-1', 'vps', 'FI', '855.00', 'quarterly', '2027-02-09'],
      ['srv-4', 'web-1', 'vps', 'FI', '270.00', 'monthly', '2027-02-09'],
      ['srv-5', 'web-1', 'vps', 'FI', '300.00', 'yearly', '2027-02-09'],
      ['srv-6', 'Start', 'dedicated', 'NL', '300.00', 'monthly', '2027-02-09'],
      ['srv-7', 'web-1', 'vps', 'FI', '300.00', 'monthly', '2027-02-09'],
    ],
  );
  assert.equal(services[0].currency, 'RUB');
  assert.deepEqual(services[0].meta, {
    plan: 'Start',
    status: 'ACTIVE',
    ip: '192.0.2.1',
    os: 'Debian 13',
    location: 'Helsinki',
    autoRenew: true,
    periodMonths: 1,
  });
});

test('leaves the period alone when there is no price', async (t) => {
  const free = { ...server, periodMonths: 12, renewalPrice: null, nextCharge: null };
  const [s] = await connector(t, () => [free]).fetchServices(signal);
  // The sync keeps the stored cost, so a new period would turn a monthly price into a yearly one.
  assert.deepEqual([s.cost, s.period], [undefined, undefined]);
});

test('survives a surprise in an informative field but not in the price or the list', async (t) => {
  const odd = { ...server, status: 1, tariff: 'start', datacenter: null, ipv4: ['192.0.2.1'] };
  const [s] = await connector(t, () => [odd]).fetchServices(signal);
  assert.equal(s.cost.toFixed(2), '300.00');
  assert.equal(s.countryCode, undefined);
  assert.equal(s.meta.ip, null);
  t.mock.restoreAll();
  await assert.rejects(
    connector(t, () => [{ ...server, renewalPrice: 300 }]).fetchServices(signal),
    /unexpected \/services response \(0\.renewalPrice: /,
  );
  t.mock.restoreAll();
  // An empty list here would switch off every server of the account.
  await assert.rejects(
    connector(t, () => ({ items: [] })).fetchServices(signal),
    /unexpected \/services response \(body: /,
  );
});

test('imports top-ups and charges page by page', async (t) => {
  const first = Array.from({ length: 100 }, (_, i) => ({ ...row, id: `tx-${i + 1}` }));
  const pages = [
    first,
    [
      first[99], // a row added meanwhile pushed it to the next page
      { ...row, id: 'tx-101', type: 'DEPOSIT', signedAmount: '+500.00' },
      { ...row, id: 'tx-102', type: 'CREDIT', signedAmount: '+90.00' },
      { ...row, id: 'tx-103', type: 'CREDIT', signedAmount: '-90.00' },
      { ...row, id: 'tx-104', type: 'DEPOSIT', signedAmount: '-500.00' },
      { ...row, id: 'tx-105', signedAmount: '+300.00' },
      { ...row, id: 'tx-106', signedAmount: '0.00' },
      { ...row, id: 'tx-107', createdAt: 'soon' },
      { ...row, id: 'tx-108', serviceId: null, description: null },
    ],
  ];
  const c = connector(t, (path, params) => {
    assert.equal(path, '/account/transactions');
    assert.equal(params.pageSize, 100);
    return { items: pages[params.page - 1], total: 108 };
  });
  const payments = await c.fetchPayments(signal);
  assert.equal(payments.length, 102);
  assert.deepEqual(
    [payments[0], ...payments.slice(-2)].map((p) => [
      p.externalId,
      p.type,
      p.amount.toFixed(2),
      p.currency,
      p.description,
      p.serviceExternalId,
    ]),
    [
      ['transaction:tx-1', 'charge', '300.00', 'RUB', 'Renewal of web-1', 'srv-1'],
      ['transaction:tx-101', 'topup', '500.00', 'RUB', 'Renewal of web-1', undefined],
      ['transaction:tx-108', 'charge', '300.00', 'RUB', undefined, undefined],
    ],
  );
  assert.equal(payments[0].date.toISOString(), row.createdAt);
});

test('passes on the reason the API gives', async (t) => {
  const cases = [
    [apiError(401, { statusCode: 401, message: 'Invalid key' }), '/services: Invalid key'],
    [apiError(422, { message: ['a is wrong', 'b is wrong'] }), '/services: a is wrong; b is wrong'],
    [apiError(502, '<html>Bad gateway</html>'), '/services: HTTP 502'],
    [apiError(500, null), '/services: HTTP 500'],
  ];
  for (const [error, message] of cases) {
    await assert.rejects(connector(t, () => error).fetchServices(signal), {
      message: `1Cent.host: ${message}`,
    });
    t.mock.restoreAll();
  }
});

test('names the browser check without repeating its page', async (t) => {
  const headers = { 'ant-mitigated': 'challenge', 'ant-ray': 'ray-1' };
  const c = connector(t, () => apiError(403, '<!DOCTYPE html>check page', headers));
  await assert.rejects(c.fetchAccount(signal), (e) => {
    assert.match(
      e.message,
      /^1Cent\.host: \/account: the browser check .* \(request id ray-1\)\.$/,
    );
    assert.doesNotMatch(e.message, /DOCTYPE|cx_/);
    return true;
  });
});
