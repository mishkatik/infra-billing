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

test('imports every server page and maps the paid-through date', async (t) => {
  const signal = new AbortController().signal;
  const pages = [];
  const connector = connectorWithAdapter(t, async (request) => {
    assert.equal(request.url, '/v2/servers');
    assert.equal(request.signal, signal);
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
              ]
            : [{ virtual_server_id: 43, user_comment: ' ', paid_till: null }],
        pagination: { next_page: page === 1 ? 2 : null },
      },
    };
  });
  const services = await connector.fetchServices(signal);
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(
    services.map(({ externalId, name, type, nextBilling }) => ({
      externalId,
      name,
      type,
      nextBilling,
    })),
    [
      {
        externalId: '42',
        name: 'Worker',
        type: 'vps',
        nextBilling: new Date('2027-01-02T07:00:00Z'),
      },
      { externalId: '43', name: 'ruvds-43', type: 'vps', nextBilling: null },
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
