// Unit tests for the netcup SCP connector mapping.
// The REST API (scp-core) is server-management only: no balance, no price, no billing.
// `GET /servers` is minimal (id/name/nickname/hostname); the connector enriches each server
// from `GET /servers/{id}` (site.city → country, IPs/specs → meta).
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetcupConnector } = require('../dist/connectors/netcup/netcup.connector.js');
const { mapNetcupServer } = require('../dist/connectors/netcup/netcup.mapper.js');

// ServerListMinimal[] — no location/specs.
const LIST = [
  { id: 123456, name: 'v220250601', nickname: 'web-1', hostname: 'web-1.example.com' },
  { id: 123457, name: 'v220250608' },
];
// Server (detail) — adds `site` (city only) + addresses/specs.
const DETAIL = {
  123456: {
    id: 123456,
    name: 'v220250601',
    nickname: 'web-1',
    hostname: 'web-1.example.com',
    site: { id: 2, city: 'Nuremberg' },
    ipv4Addresses: [{ id: 1, ip: '203.0.113.5' }],
  },
  123457: { id: 123457, name: 'v220250608', site: { id: 5, city: 'Vienna' } },
};

// Stub the http client: branch on path between the list and the per-server detail endpoint.
function makeConnector({ list = LIST, detail = (id) => DETAIL[id] } = {}) {
  const conn = new NetcupConnector('refresh-token');
  // Pre-set the access token so ensureAccessToken() short-circuits (no real OAuth call).
  conn.accessToken = 'access-token';
  conn.http = {
    get: async (path, opts) => {
      if (path === '/servers') {
        const offset = opts?.params?.offset ?? 0;
        return { data: typeof list === 'function' ? list(offset) : list };
      }
      return { data: detail(Number(path.split('/').pop())) };
    },
  };
  return conn;
}

test('fetchAccount returns no balance (netcup) + EUR', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'EUR');
});

test('fetchServices enriches each server from the detail endpoint', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);
  const s = svcs[0];
  assert.equal(s.externalId, '123456');
  assert.equal(s.name, 'web-1'); // nickname preferred over the internal name
  assert.equal(s.type, 'vps');
  assert.equal(s.period, 'monthly');
  assert.equal(s.currency, 'EUR');
  assert.equal(s.cost, undefined); // no price in the API
  assert.equal(s.countryCode, 'DE'); // Nuremberg → DE
  assert.equal(s.meta.ipv4Addresses[0].ip, '203.0.113.5'); // detail folded into meta
  assert.equal(svcs[1].countryCode, 'AT'); // Vienna → AT
  assert.equal(svcs[1].name, 'v220250608'); // falls back to the internal name
});

test('fetchServices falls back to the list entry when the detail call fails', async () => {
  const conn = makeConnector({
    detail: () => {
      throw new Error('500');
    },
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);
  assert.equal(svcs[0].name, 'web-1');
  assert.equal(svcs[0].countryCode, undefined); // no detail → no location
});

test('fetchServices tolerates a wrapped { servers: [...] } list response', async () => {
  const conn = makeConnector({ list: () => ({ servers: LIST }) });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);
});

test('fetchServices paginates the list until a short page', async () => {
  const page0 = Array.from({ length: 100 }, (_, i) => ({ id: i, nickname: `s${i}` }));
  const conn = makeConnector({
    list: (offset) => (offset === 0 ? page0 : [{ id: 100, nickname: 's100' }]),
    detail: (id) => ({ id }),
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 101);
});

test('mapNetcupServer maps city → country and leaves it unset when unknown', () => {
  assert.equal(mapNetcupServer({ id: 1, site: { city: 'Nürnberg' } }).countryCode, 'DE');
  assert.equal(mapNetcupServer({ id: 2, site: { city: 'Wien' } }).countryCode, 'AT');
  assert.equal(mapNetcupServer({ id: 3, site: { city: 'Manassas' } }).countryCode, 'US');
  const u = mapNetcupServer({ id: 9, name: 'x', site: { city: 'Atlantis' } });
  assert.equal(u.countryCode, undefined);
  assert.equal(u.externalId, '9');
  assert.equal(u.meta.name, 'x');
});
