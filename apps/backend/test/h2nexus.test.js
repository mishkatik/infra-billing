const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const Decimal = require('decimal.js');
const { H2NexusConnector } = require('../dist/connectors/h2nexus/h2nexus.connector');
const { h2Period } = require('../dist/connectors/h2nexus/h2nexus.mapper');

const signal = new AbortController().signal;
const server = {
  id: 123,
  kind: 'vds',
  name: 'edge-01',
  hostname: 'vm123',
  plan: 'HRED-16',
  status: 'active',
  suspend_reason: '',
  created_on: '2026-01-05',
  expires_at: '2026-02-05T00:00:00Z',
  auto_renew: false,
  period_unit: 'month',
  period_months: 1,
  cost: '24.0000',
  location: 'Helsinki',
  location_country: 'FI',
  ipv4: '192.0.2.1',
  os: 'Debian 12',
  vcpu: 8,
  ram_mib: 16384,
  disk_gib: 240,
};
const payment = {
  id: 7,
  number: 'pfx/7',
  status: 'paid',
  amount: '12.6000',
  credited: '12.0000',
  paid_at: '2026-01-05T10:00:00Z',
  method: 'Bank card',
};
const charge = {
  id: 9,
  charged_on: '2026-01-05',
  amount: '12.0000',
  operation: 'renewal',
  description: 'Telematic services - HRED-16 #123 (192.0.2.1, host)\n, Month',
  service_id: 123,
};

function connector(t, respond) {
  t.mock.method(axios, 'create', (config) => {
    assert.equal(config.baseURL, 'https://api.h2.nexus');
    assert.equal(config.headers.Authorization, 'Bearer h2k_fixture');
    return {
      get: async (path, req) => {
        assert.equal(req.signal, signal);
        return { data: respond(path, req.params) };
      },
    };
  });
  return new H2NexusConnector(' h2k_fixture\n');
}

test('maps the balance', async (t) => {
  const c = connector(t, () => ({ balance: '-1.5000', currency: 'USD' }));
  const account = await c.fetchAccount(signal);
  assert.equal(account.balance.toString(), '-1.5');
  assert.equal(account.currency, 'USD');
});

test('maps live servers and skips deleted and unpaid ones', async (t) => {
  const c = connector(t, () => [
    server,
    { ...server, id: 2, kind: 'dedicated', status: 'suspended', suspend_reason: 'nonpayment' },
    { ...server, id: 3, status: 'processing', expires_at: null, location_country: '' },
    { ...server, id: 4, status: 'deleted' },
    { ...server, id: 5, status: 'ordered' },
    { ...server, id: 6, status: 'suspended', suspend_reason: 'deleting' },
  ]);
  const services = await c.fetchServices(signal);
  assert.deepEqual(
    services.map((s) => [s.externalId, s.type]),
    [
      ['123', 'vps'],
      ['2', 'dedicated'],
      ['3', 'vps'],
    ],
  );
  const [first, , processing] = services;
  assert.equal(first.name, 'edge-01');
  assert.equal(first.cost.toFixed(2), '24.00');
  assert.equal(first.period, 'monthly');
  assert.equal(first.countryCode, 'FI');
  assert.equal(first.nextBilling.toISOString(), '2026-02-05T00:00:00.000Z');
  assert.equal(processing.nextBilling, null);
  assert.equal(processing.countryCode, undefined);
});

test('maps billing periods', () => {
  const at = (unit, months) => {
    const { period, cost } = h2Period(unit, months, new Decimal(120));
    return [period, cost.toString()];
  };
  assert.deepEqual(at('month', 1), ['monthly', '120']);
  assert.deepEqual(at('month', 3), ['quarterly', '120']);
  assert.deepEqual(at('month', 6), ['monthly', '20']);
  assert.deepEqual(at('month', 12), ['yearly', '120']);
  assert.deepEqual(at('month', 24), ['yearly', '60']);
  assert.deepEqual(at('day', 0), ['daily', '120']);
});

test('imports paid top-ups with the commission and charges without refunds', async (t) => {
  const c = connector(t, (path, params) => {
    if (path === '/billing/payments') {
      assert.equal(params.status, 'paid');
      return [payment, { ...payment, id: 8, status: 'new', paid_at: null }];
    }
    return [
      charge,
      { ...charge, id: 10, amount: '0.6000', description: 'Commission', service_id: 0 },
      { ...charge, id: 11, amount: '-5.0000' },
    ];
  });
  const rows = await c.fetchPayments(signal);
  assert.deepEqual(
    rows.map((r) => [r.externalId, r.type, r.amount.toFixed(2), r.serviceExternalId]),
    [
      ['payment:7', 'topup', '12.60', undefined],
      ['charge:9', 'charge', '12.00', '123'],
      ['charge:10', 'charge', '0.60', undefined],
    ],
  );
  assert.equal(rows[1].description, 'Telematic services - HRED-16 #123 (192.0.2.1, host), Month');
});

test('walks every page and drops rows repeated by a shift', async (t) => {
  const all = Array.from({ length: 250 }, (_, i) => ({ ...server, id: i + 1 }));
  const offsets = [];
  const c = connector(t, (_path, { limit, offset }) => {
    offsets.push(offset);
    return offset ? all.slice(offset - 1) : all.slice(0, limit);
  });
  assert.equal((await c.fetchServices(signal)).length, 250);
  assert.deepEqual(offsets, [0, 200]);
});

test('fails on a malformed list instead of deactivating services', async (t) => {
  const c = connector(t, () => ({ items: [] }));
  await assert.rejects(c.fetchServices(signal), /H2NEXUS: unexpected \/services response/);
});

test('names the API error and hints at the key address list', async (t) => {
  const c = connector(t, () => {
    throw new axios.AxiosError('Request failed', 'ERR_BAD_REQUEST', {}, null, {
      status: 403,
      data: { code: 'api_key_ip_denied', error: 'The API key is not allowed from this address' },
    });
  });
  await assert.rejects(c.fetchAccount(signal), (e) => {
    assert.match(e.message, /not allowed from this address \(api_key_ip_denied\); add the address/);
    assert.doesNotMatch(e.message, /h2k_/);
    return true;
  });
});
