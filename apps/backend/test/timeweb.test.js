// Unit tests for the Timeweb connector mapping.
const test = require('node:test');
const assert = require('node:assert/strict');
const { TimewebConnector } = require('../dist/connectors/timeweb/timeweb.connector.js');

const FINANCES = { finances: { balance: '1234.56', currency: 'RUB' } };
const PRESETS = { server_presets: [{ id: 4803, price: 1800, location: 'ru-3' }] };
const SERVERS = {
  servers: [
    { id: 101, name: 'vps-msk', location: 'ru-1', preset_id: 4803, cpu: 2, ram: 2048 },
    { id: 102, name: 'vps-custom', location: 'nl-1', configurator_id: 7, preset_id: null },
  ],
};

function makeConnector() {
  const conn = new TimewebConnector('dummy');
  // Replace the internal axios instance with a fixture-returning stub.
  conn.http = {
    get: async (url) => ({
      data: url.includes('finances') ? FINANCES : url.includes('presets') ? PRESETS : SERVERS,
    }),
  };
  return conn;
}

test('fetchAccount parses balance as Decimal (not float) + currency', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '1234.56');
  assert.equal(acc.currency, 'RUB');
});

test('fetchServices maps servers + preset pricing (monthly tariff)', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);

  // Preset-based server → monthly tariff price + tariff meta.
  assert.equal(svcs[0].externalId, '101');
  assert.equal(svcs[0].type, 'vps');
  assert.equal(svcs[0].period, 'monthly');
  assert.equal(svcs[0].countryCode, 'RU'); // preset location ru-3 -> RU
  assert.equal(svcs[0].cost.toString(), '1800');
  assert.equal(svcs[0].meta._tariff.priceMonthly, 1800);
  assert.equal(svcs[0].meta._tariff.priceHourly, 2.47); // 1800 / 730

  // Configurator-based server (no preset) → cost left unset (owner edits).
  assert.equal(svcs[1].externalId, '102');
  assert.equal(svcs[1].cost, undefined);
});
