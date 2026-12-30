const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const { TubeHostingConnector } = require('../dist/connectors/tubehosting/tubehosting.connector');
const { parseTubeHostingCredentials } = require('../dist/connectors/tubehosting/tubehosting.types');
const { ProviderCredentialsService } = require('../dist/providers/provider-credentials.service');

const signal = new AbortController().signal;
const API_KEY = 'th_fixture';
const LOGIN = { username: 'user@example.com', password: 'fixture-password' };

function connector(t, stored, respond) {
  const calls = [];
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://api.tube-hosting.com');
    return {
      request: async (req) => {
        assert.equal(req.signal, signal);
        calls.push([req.method, req.url, req.headers?.Authorization]);
        return { status: 200, ...respond(req) };
      },
    };
  });
  return { calls, c: new TubeHostingConnector(parseTubeHostingCredentials(stored)) };
}

test('reads the balance with an API key and never logs in', async (t) => {
  const { c, calls } = connector(t, ` ${API_KEY}\n`, () => ({ data: { balance: -1250 } }));
  const account = await c.fetchAccount(signal);
  assert.equal(account.balance.toFixed(2), '-12.50');
  assert.equal(account.currency, 'EUR');
  assert.deepEqual(calls, [['get', '/me', `Bearer ${API_KEY}`]]);
});

test('a rejected API key fails at once with the API message', async (t) => {
  const { c, calls } = connector(t, API_KEY, () => ({
    status: 401,
    data: { success: false, message: 'Invalid API key', statusCode: 401 },
  }));
  await assert.rejects(c.fetchServices(signal), {
    message: 'Tube-Hosting: GET /servicegroups/currents failed (HTTP 401): Invalid API key',
  });
  assert.equal(calls.length, 1);
});

test('maps service groups and skips ended ones', async (t) => {
  const group = (id, status) => ({
    id,
    metaData: { name: `SG-${id}`, status, runtime: '2026-02-05T00:00:00Z' },
    groupData: {
      price: null,
      runtimeInterval: 2592000,
      services: [
        { type: 'IPV4BUNDLE', price: 1000, description: null },
        { type: 'DEDICATED', price: 32000, description: 'edge-01' },
      ],
    },
  });
  const { c } = connector(t, API_KEY, () => ({ data: [group(1, 'ACTIVE'), group(2, 'DELETED')] }));
  const services = await c.fetchServices(signal);
  assert.equal(services.length, 1);
  const [s] = services;
  assert.deepEqual(
    [s.externalId, s.name, s.type, s.cost.toFixed(2), s.period],
    ['1', 'SG-1 (edge-01)', 'dedicated', '330.00', 'monthly'],
  );
  assert.equal(s.nextBilling.toISOString(), '2026-02-05T00:00:00.000Z');
});

const charge = (id, groupId) => ({
  id,
  time: '2026-01-05T10:00:00Z',
  payment: null,
  balanceChange: { successful: true },
  invoice: {
    id,
    items: [{ position: 0, unitPrice: 32000, quantity: 1, serviceGroupId: groupId }],
  },
});
const topup = {
  id: 9,
  time: '2026-01-04T10:00:00Z',
  payment: { id: 90, method: 'PAYPAL', amount: 64000, status: 'PAID' },
  invoice: null,
};
// Group 1 is listed; group 2 is billed but not listed, `hidden` is what reading it returns.
const ledger = (hidden) => (req) => {
  if (req.url === '/servicegroups/currents') {
    return { data: [{ id: 1, metaData: { name: 'SG-1', status: 'ACTIVE' } }] };
  }
  if (req.url === '/servicegroups/2/current') return hidden;
  assert.equal(req.url, '/payments');
  return { data: { count: 3, items: [[charge(1, 1), charge(2, 2)], [topup]][req.params.page] } };
};
const ids = (rows) => rows.map((r) => [r.externalId, r.type, r.amount.toFixed(2)]);

test('an unlimited key imports the whole ledger, ended services included', async (t) => {
  const { c } = connector(t, API_KEY, ledger({ data: { id: 2 } }));
  assert.deepEqual(ids(await c.fetchPayments(signal)), [
    ['invoice:1:0', 'charge', '320.00'],
    ['invoice:2:0', 'charge', '320.00'],
    ['payment:90', 'topup', '640.00'],
  ]);
});

test('a key limited to selected services imports only their charges', async (t) => {
  const { c } = connector(t, API_KEY, ledger({ status: 403, data: {} }));
  const rows = await c.fetchPayments(signal);
  assert.deepEqual(ids(rows), [['invoice:1:0', 'charge', '320.00']]);
  assert.equal(rows[0].serviceExternalId, '1');
});

test('does not guess the key limit when the check itself fails', async (t) => {
  const { c } = connector(t, API_KEY, ledger({ status: 500, data: {} }));
  await assert.rejects(c.fetchPayments(signal), /HTTP 500/);
});

test('a stored panel login still signs in and renews the session on 401', async (t) => {
  let expired = true;
  const { c, calls } = connector(t, JSON.stringify(LOGIN), (req) => {
    if (req.url === '/login') {
      assert.deepEqual(req.data, { mail: LOGIN.username, password: LOGIN.password, token: null });
      return { data: { accessToken: 'a1', refreshToken: 'r1', userData: { twoFADevices: [] } } };
    }
    if (req.url === '/refreshSession') return { data: { accessToken: 'a2', refreshToken: 'r2' } };
    if (expired) {
      expired = false;
      return { status: 401, data: {} };
    }
    return { data: { balance: 100 } };
  });
  assert.equal((await c.fetchAccount(signal)).balance.toString(), '1');
  assert.deepEqual(calls, [
    ['post', '/login', undefined],
    ['get', '/me', 'Bearer a1'],
    ['post', '/refreshSession', undefined],
    ['get', '/me', 'Bearer a2'],
  ]);
});

test('stores the API key and never reveals an old panel login as one', () => {
  const service = new ProviderCredentialsService({
    encrypt: (s) => Buffer.from(s),
    decrypt: (b) => Buffer.from(b).toString(),
  });
  const login = Buffer.from(JSON.stringify(LOGIN));
  assert.equal(service.hints('tubehosting', login).hasToken, false);
  assert.deepEqual(service.reveal('tubehosting', login), {});
  // A blank key on edit keeps the stored login.
  assert.equal(service.buildCredentials('tubehosting', {}, login), null);

  const key = service.buildCredentials('tubehosting', { token: API_KEY }, login);
  assert.equal(key.toString(), API_KEY);
  assert.equal(service.hints('tubehosting', key).hasToken, true);
  assert.deepEqual(service.reveal('tubehosting', key), { token: API_KEY });
});
