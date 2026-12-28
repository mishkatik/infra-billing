// Unit tests for the Cloudflare connector mapping. Verified against a live account (June 2026):
// registrar/domains (no price) + billing/history (Stripe invoices). Currency is USD; lists use the
// CF envelope { success, result, result_info{total_pages} }.
const test = require('node:test');
const assert = require('node:assert/strict');
const { CloudflareConnector } = require('../dist/connectors/cloudflare/cloudflare.connector.js');

// Two pages to exercise the result_info.total_pages pagination loop.
const DOMAINS_P1 = {
  success: true,
  result: [
    {
      name: 'example.com',
      current_registrar: 'Cloudflare',
      registry: 'PIR',
      expires_at: '2027-01-15T12:00:00.000Z',
      auto_renew: true,
      last_known_status: 'registrationActive',
    },
  ],
  result_info: { page: 1, total_pages: 2, per_page: 50, total_count: 2 },
};
const DOMAINS_P2 = {
  success: true,
  result: [
    {
      name: 'example.org',
      current_registrar: 'Cloudflare',
      registry: 'PIR',
      expires_at: '2028-02-02T00:00:00.000Z',
      auto_renew: false,
      last_known_status: 'registrationActive',
    },
  ],
  result_info: { page: 2, total_pages: 2, per_page: 50, total_count: 2 },
};
const BILLING = {
  success: true,
  result: [
    {
      id: 'inv-1',
      type: 'invoice',
      occurred_at: '2026-01-15T12:00:00Z',
      amount: 7.5,
      currency: 'usd',
      receipt_id: 'IN-1001',
      status: 'CLOSED',
      source: 'stripe',
    },
    {
      id: 'pay-1',
      type: 'payment',
      occurred_at: '2026-02-01T00:00:00Z',
      amount: -20,
      currency: 'usd',
    },
    {
      id: 'zero-1',
      type: 'invoice',
      occurred_at: '2026-03-01T00:00:00Z',
      amount: 0,
      currency: 'usd',
    },
  ],
  // billing/history paginates with next_page (no total_pages), unlike registrar lists.
  result_info: { page: 1, per_page: 50, next_page: false },
};
// CF returns an empty registrar list with total_pages:0 — and 400s if you force an explicit page=1.
const DOMAINS_EMPTY = {
  success: true,
  result: [],
  result_info: { page: 0, per_page: 30, total_count: 0, total_pages: 0 },
};

function makeConnector({ billingError = false, domainsEmpty = false } = {}) {
  const conn = new CloudflareConnector({ accountId: 'acct-1', apiToken: 'tok' });
  conn.http = {
    get: async (url, config) => {
      const page = config?.params?.page;
      if (url.includes('/registrar/domains')) {
        if (domainsEmpty) {
          // mirror CF: an explicit page=1 on an empty list is rejected — we must not send it
          if (page != null) throw new Error('must not send page on empty list');
          return { data: DOMAINS_EMPTY };
        }
        return { data: (page ?? 1) === 1 ? DOMAINS_P1 : DOMAINS_P2 };
      }
      if (url.includes('/billing/history')) {
        if (billingError) throw new Error('billing API gone');
        return { data: BILLING };
      }
      return { data: { success: true, result: [], result_info: { total_pages: 0 } } };
    },
  };
  return conn;
}

test('fetchAccount: no balance (postpaid via Stripe), USD', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'USD');
});

test('fetchServices: pagination, domain mapping, no cost (registrar API has no price)', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2); // both pages collected

  const a = svcs[0];
  assert.equal(a.externalId, 'example.com'); // domain name is the stable id
  assert.equal(a.name, 'example.com');
  assert.equal(a.type, 'domain');
  assert.equal(a.period, 'yearly');
  assert.equal(a.currency, 'USD');
  assert.equal(a.cost, undefined); // registrar API returns no price
  assert.equal(a.countryCode, undefined); // domains aren't located
  assert.equal(a.nextBilling.toISOString(), '2027-01-15T12:00:00.000Z');
  assert.equal(a.meta.registrar, 'Cloudflare');
  assert.equal(a.meta.registry, 'PIR');
  assert.equal(a.meta.autoRenew, true);
  assert.equal(a.meta.status, 'registrationActive');

  assert.equal(svcs[1].externalId, 'example.org');
});

test('fetchServices: empty registrar list → [] without sending an explicit page=1', async () => {
  const svcs = await makeConnector({ domainsEmpty: true }).fetchServices(
    new AbortController().signal,
  );
  assert.deepEqual(svcs, []); // no domains, no "Page bigger than the number of pages" error
});

test('fetchPayments: invoice → charge, payment → topup (abs), namespaced ids, zero dropped', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(pays.length, 2); // zero-amount invoice skipped

  const charge = pays.find((p) => p.type === 'charge');
  assert.equal(charge.externalId, 'cf:inv-1');
  assert.equal(charge.amount.toString(), '7.5');
  assert.equal(charge.currency, 'USD'); // "usd" normalized
  assert.equal(charge.description, 'Invoice IN-1001');
  assert.equal(charge.date.toISOString(), '2026-01-15T12:00:00.000Z');

  const topup = pays.find((p) => p.type === 'topup');
  assert.equal(topup.externalId, 'cf:pay-1');
  assert.equal(topup.amount.toString(), '20'); // Math.abs(-20)
});

test('fetchPayments: deprecated billing API failure is graceful (returns [])', async () => {
  const pays = await makeConnector({ billingError: true }).fetchPayments(
    new AbortController().signal,
  );
  assert.deepEqual(pays, []);
});
