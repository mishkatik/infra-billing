// Unit tests for the Netlen connector mapping, shaped after live API responses
// (https://api.netlen.com.tr/v1). Every response is wrapped in { success, data }; money is USD.
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetlenConnector } = require('../dist/connectors/netlen/netlen.connector.js');

const BALANCE = {
  success: true,
  data: { balance: 0.5, total_deposits: 20.5, total_withdrawals: 20, total_refunds: 0 },
};

const SERVERS = {
  success: true,
  data: [
    {
      server_id: 'SRV0001',
      name: 'web-1',
      description: null,
      status: 'running',
      service: 'active',
      ip_address: '203.0.113.10',
      ipv6_address: '2001:db8::1',
      package: { id: 3, name: 'Cloud - 3', specs: { cpu_cores: 2, ram_mb: 4096, storage_gb: 40 } },
      amount: 7.99, // monthly, USD
      created_at: '2026-02-11 07:00:00',
      next_billing_date: '2026-07-12 00:00:00',
    },
  ],
  pagination: { current_page: 1, per_page: 100, total: 1, total_pages: 1, has_next: false },
};

const TRANSACTIONS = {
  success: true,
  data: [
    {
      id: 1001,
      type: 'deposit',
      amount: 7.99,
      status: 'success',
      description: 'Yenileme faturası (proforma) - 1 hizmet',
      payment_ref: 'NETLEN-RENEW-0000000000001',
      exchange_rate: 46,
      created_at: '2026-06-12 09:00:00',
    },
    {
      id: 1002,
      type: 'withdraw',
      amount: 7.99,
      status: 'success',
      description: 'Yenileme faturası (proforma) - 1 hizmet',
      payment_ref: null,
      exchange_rate: null,
      created_at: '2026-06-12 09:00:00',
    },
    // Non-success and unknown-type rows must be skipped.
    { id: 9001, type: 'deposit', amount: 5, status: 'pending', created_at: '2026-06-13 10:00:00' },
    {
      id: 9002,
      type: 'adjustment',
      amount: 1,
      status: 'success',
      created_at: '2026-06-13 10:00:00',
    },
  ],
  pagination: { current_page: 1, per_page: 100, total: 4, total_pages: 1, has_next: false },
};

function makeConnector(overrides) {
  const conn = new NetlenConnector('k');
  conn.http = {
    get: async (url) => ({
      data:
        overrides?.[url] ??
        (url === '/balance'
          ? BALANCE
          : url === '/servers'
            ? SERVERS
            : url === '/balance/transactions'
              ? TRANSACTIONS
              : { success: true, data: [] }),
    }),
  };
  return conn;
}

test('fetchAccount: balance + USD currency from /balance', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '0.5');
  assert.equal(acc.currency, 'USD');
});

test('fetchServices: maps server, monthly USD amount, next_billing as UTC, no country', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1);
  const s = svcs[0];
  assert.equal(s.externalId, 'SRV0001');
  assert.equal(s.name, 'web-1');
  assert.equal(s.type, 'vps');
  assert.equal(s.cost.toString(), '7.99');
  assert.equal(s.currency, 'USD');
  assert.equal(s.period, 'monthly');
  assert.equal(s.countryCode, undefined); // no location field on the server object
  assert.equal(s.nextBilling instanceof Date, true);
  assert.equal(s.nextBilling.getTime(), new Date('2026-07-12T00:00:00Z').getTime());
});

test('fetchPayments: deposit→topup, withdraw→charge, namespaced id, skips non-success/unknown', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(pays.length, 2); // pending + unknown-type rows filtered out
  const deposit = pays.find((p) => p.externalId === 'txn:1001');
  assert.equal(deposit.type, 'topup');
  assert.equal(deposit.amount.toString(), '7.99');
  assert.equal(deposit.currency, 'USD');
  assert.equal(deposit.date.getTime(), new Date('2026-06-12T09:00:00Z').getTime());
  const withdraw = pays.find((p) => p.externalId === 'txn:1002');
  assert.equal(withdraw.type, 'charge');
  assert.equal(withdraw.serviceExternalId, undefined); // no server id on transactions
});

test('assertOk: surfaces the API error (e.g. NO_IP_WHITELISTED)', async () => {
  const conn = makeConnector({
    '/balance': {
      success: false,
      error: 'No IP addresses whitelisted for this API key.',
      code: 'NO_IP_WHITELISTED',
    },
  });
  await assert.rejects(() => conn.fetchAccount(new AbortController().signal), /NO IP|whitelisted/i);
});
