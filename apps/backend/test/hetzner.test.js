// Unit tests for the Hetzner connector mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const { HetznerConnector } = require('../dist/connectors/hetzner/hetzner.connector.js');

const SERVERS = {
  servers: [
    {
      id: 42,
      name: 'web-1',
      status: 'running',
      server_type: {
        id: 22,
        name: 'cx22',
        prices: [
          {
            location: 'hel1',
            price_hourly: { net: '0.0060', gross: '0.0071400' },
            price_monthly: { net: '3.79', gross: '4.5101' },
          },
          {
            location: 'fsn1',
            price_hourly: { net: '0.0063', gross: '0.0074970' },
            price_monthly: { net: '3.92', gross: '4.6648' },
          },
        ],
      },
      datacenter: { location: { name: 'fsn1', country: 'DE' } },
    },
  ],
  meta: { pagination: { next_page: null } },
};

function makeConnector() {
  const conn = new HetznerConnector('dummy');
  conn.http = { get: async () => ({ data: SERVERS }) };
  return conn;
}

test('fetchAccount returns no balance (Hetzner) + EUR', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'EUR');
});

test('fetchServices maps server + monthly price for its location', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  const s = svcs[0];
  assert.equal(s.externalId, '42');
  assert.equal(s.type, 'vps');
  assert.equal(s.period, 'monthly');
  assert.equal(s.currency, 'EUR');
  assert.equal(s.countryCode, 'DE');
  // Picks the fsn1 price (server's datacenter location), gross monthly.
  assert.equal(s.cost.toString(), '4.6648');
  assert.equal(s.meta._tariff.serverType, 'cx22');
  assert.equal(s.meta._tariff.priceHourly, '0.0074970');
});
