const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { ServerspaceConnector } = require('../dist/connectors/serverspace/serverspace.connector');

const originalCreate = axios.create;

function connector(t, routes, baseUrl) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, `${baseUrl ?? 'https://api.serverspace.io'}/api/v1`);
    assert.equal(config.headers['X-API-KEY'], 'key');
    assert.equal(config.maxRedirects, 0);
    return originalCreate({
      ...config,
      adapter: async (request) => {
        const route = routes[request.url];
        if (!route) throw new Error(`unexpected ${request.url}`);
        return { data: typeof route === 'function' ? route(request) : route };
      },
    });
  });
  return new ServerspaceConnector({ token: 'key', baseUrl });
}

test('baseUrl is limited to the regional Serverspace sites', (t) => {
  assert.ok(connector(t, {}, 'https://api.serverspace.kz'));
  assert.throws(() => new ServerspaceConnector({ token: 'key', baseUrl: 'https://evil.example' }));
  assert.throws(
    () => new ServerspaceConnector({ token: 'key', baseUrl: 'https://api.serverspace.io.evil' }),
  );
});

test('reads the project balance in its own currency', async (t) => {
  const c = connector(t, { '/project': { project: { balance: 1234.56, currency: 'KZT' } } });
  const account = await c.fetchAccount(new AbortController().signal);
  assert.equal(account.balance.toString(), '1234.56');
  assert.equal(account.currency, 'KZT');
});

test('servers and other resources cost what they were charged for the last full day', async (t) => {
  const lastFullDay = new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10);
  const c = connector(t, {
    '/project': { project: { balance: 10, currency: 'EUR' } },
    '/project/services': { services: [{ service: 'vstack' }, { service: 'vmware' }] },
    '/project/consumption/resources': (request) => {
      assert.deepEqual(request.params, { from: lastFullDay, to: lastFullDay });
      return {
        consumption: {
          currency: 'EUR',
          resources: [
            { service: 'vstack', type: 'vstack_server', id: 'l1-1', total: 1.1 },
            { service: 'vstack', type: 'vstack_server', id: 'l1-1', total: 0.2 },
            // deleted server: a charge row without a live server
            { service: 'vstack', type: 'vstack_server', id: 'gone', total: 3 },
            { service: 'vmware', type: 'vmware_server', id: '7', total: 2 },
            { service: 'object_storage', type: 'bucket', id: 'b1', name: 'backups', total: 0.4 },
            { service: 'network', type: 'gateway', id: 'g1', total: 0 },
            { service: 'billing', type: 'ssl_certificate', id: 's1', total: 30 },
          ],
        },
      };
    },
    '/servers': {
      servers: [
        {
          id: 'l1-1',
          name: 'web',
          location_id: 'am2',
          root_password: 'must-not-leak',
          nics: [
            { ip_address: '10.0.0.2', network_type: 'Isolated' },
            { ip_address: '203.0.113.5', network_type: 'PublicShared' },
          ],
        },
      ],
    },
    '/vmware/servers': {
      servers: [{ id: 7, location_id: 3, nics: [{ ip: '198.51.100.7', is_primary: true }] }],
    },
    '/vmware/locations': { locations: [{ id: 3, tech_title: 'KtKz' }] },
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
    ]),
    [
      ['l1-1', 'web', 'vps', 'NL', '1.3', 'daily'],
      ['vmware:7', '198.51.100.7', 'vps', 'KZ', '2', 'daily'],
      ['bucket:b1', 'backups', 'storage', undefined, '0.4', 'daily'],
    ],
  );
  assert.equal(services[0].meta.ip, '203.0.113.5');
  assert.ok(!JSON.stringify(services).includes('must-not-leak'));
});

test('a failed VMware location lookup leaves the server without a country', async (t) => {
  const c = connector(t, {
    '/project': { project: { balance: 0, currency: 'USD' } },
    '/project/services': { services: [{ service: 'vmware' }] },
    '/project/consumption/resources': { consumption: { resources: [] } },
    '/vmware/servers': { servers: [{ id: 1, name: 'x', location_id: 3 }] },
  });
  const [server] = await c.fetchServices(new AbortController().signal);
  assert.equal(server.externalId, 'vmware:1');
  assert.equal(server.countryCode, undefined);
  assert.equal(server.cost, undefined);
});

test('imports one charge per day with consumption for the last year', async (t) => {
  const c = connector(t, {
    '/project/consumption/daily': (request) => {
      const days = (Date.parse(request.params.to) - Date.parse(request.params.from)) / 86_400_000;
      assert.ok(days <= 366, `period of ${days} days`);
      return {
        consumption: {
          currency: 'KZT',
          days: [
            { date: '2026-12-01', total: 145.5 },
            { date: '2026-12-02', total: 0 },
          ],
        },
      };
    },
  });
  const payments = await c.fetchPayments(new AbortController().signal);
  assert.deepEqual(
    payments.map((p) => [
      p.externalId,
      p.type,
      p.amount.toString(),
      p.currency,
      p.date.toISOString(),
    ]),
    [['day:2026-12-01', 'charge', '145.5', 'KZT', '2026-12-01T00:00:00.000Z']],
  );
});
