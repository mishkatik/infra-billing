// Unit tests for the Vultr connector mapping, shaped after live API responses
// (https://api.vultr.com/v2). Money is USD; lists use cursor pagination (meta.links.next).
const test = require('node:test');
const assert = require('node:assert/strict');
const { VultrConnector } = require('../dist/connectors/vultr/vultr.connector.js');

const ACCOUNT = {
  account: {
    // Ledger view: negative balance = customer credit; pending_charges bills out of it.
    balance: -50,
    pending_charges: 3.2,
    last_payment_date: '2026-06-01T10:00:00Z',
    last_payment_amount: 10,
  },
};

// Two pages to exercise cursor pagination: page 1 hands back a `next` cursor, page 2 is empty.
const INSTANCES_P1 = {
  instances: [
    {
      id: '22222222-3333-4444-5555-666666666666',
      label: 'web-1',
      main_ip: '203.0.113.5',
      region: 'mex',
      plan: 'vc2-1c-1gb',
      os: 'Ubuntu 24.04 LTS x64',
    },
  ],
  meta: { total: 2, links: { next: 'NEXTCURSOR', prev: '' } },
};

const INSTANCES_P2 = {
  instances: [
    {
      id: '11111111-2222-3333-4444-555555555555',
      label: '', // empty → name falls back to main_ip
      main_ip: '203.0.113.6',
      region: 'ams',
      plan: 'vc2-2c-4gb',
    },
  ],
  meta: { total: 2, links: { next: '', prev: 'PREVCURSOR' } },
};

const PLANS = {
  plans: [
    { id: 'vc2-1c-1gb', monthly_cost: 5, hourly_cost: 0.007, vcpu_count: 1, ram: 1024 },
    { id: 'vc2-2c-4gb', monthly_cost: 20, hourly_cost: 0.03, vcpu_count: 2, ram: 4096 },
  ],
  meta: { links: { next: '' } },
};

const REGIONS = {
  regions: [
    { id: 'mex', city: 'Mexico City', country: 'MX', continent: 'North America' },
    { id: 'ams', city: 'Amsterdam', country: 'NL', continent: 'Europe' },
  ],
  meta: { links: { next: '' } },
};

const BILLING = {
  billing_history: [
    // payment → top-up; the API returns the amount as NEGATIVE.
    {
      id: 123,
      date: '2026-06-01T10:00:00Z',
      type: 'payment',
      amount: -10,
      description: 'Credit Card Payment',
    },
    // invoice → charge; positive.
    {
      id: 456,
      date: '2026-06-02T00:00:00Z',
      type: 'invoice',
      amount: 5.5,
      description: 'Monthly invoice',
    },
  ],
  meta: { links: { next: '' } },
};

function makeConnector(overrides) {
  const conn = new VultrConnector('k');
  conn.http = {
    get: async (url, config) => {
      if (overrides?.[url] !== undefined) return { data: overrides[url] };
      if (url === '/account') return { data: ACCOUNT };
      if (url === '/instances') {
        return { data: config?.params?.cursor ? INSTANCES_P2 : INSTANCES_P1 };
      }
      if (url === '/plans') return { data: PLANS };
      if (url === '/regions') return { data: REGIONS };
      if (url === '/billing/history') return { data: BILLING };
      return { data: { meta: { links: { next: '' } } } };
    },
  };
  return conn;
}

test('fetchAccount: remaining credit = -balance - pending_charges, USD', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '46.8');
  assert.equal(acc.currency, 'USD');
});

test('fetchServices: cursor pagination, plan pricing, vps type, region→country', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2); // accumulated across two cursor pages

  const a = svcs[0];
  assert.equal(a.externalId, '22222222-3333-4444-5555-666666666666');
  assert.equal(a.name, 'web-1');
  assert.equal(a.type, 'vps');
  assert.equal(a.cost.toString(), '5'); // monthly_cost from plan vc2-1c-1gb
  assert.equal(a.currency, 'USD');
  assert.equal(a.period, 'monthly');
  assert.equal(a.countryCode, 'MX'); // region "mex" resolved via /regions

  const b = svcs[1];
  assert.equal(b.name, '203.0.113.6'); // empty label → main_ip
  assert.equal(b.cost.toString(), '20'); // plan vc2-2c-4gb
  assert.equal(b.countryCode, 'NL'); // region "ams" → NL
});

test('fetchServices: unknown region leaves country unset', async () => {
  const conn = makeConnector({ '/regions': { regions: [], meta: { links: { next: '' } } } });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs[0].countryCode, undefined); // no region match → unset (create defaults to XX)
});

test('fetchServices: unpriced when /plans fails (best-effort)', async () => {
  const conn = makeConnector({ '/plans': { plans: undefined, meta: { links: { next: '' } } } });
  // Force /plans to throw to prove instances still map (just without cost).
  const orig = conn.http.get;
  conn.http.get = async (url, config) => {
    if (url === '/plans') throw new Error('boom');
    return orig(url, config);
  };
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 2);
  assert.equal(svcs[0].cost, undefined);
});

test('fetchPayments: payment(neg)→topup with abs amount, invoice→charge, namespaced ids', async () => {
  const pays = await makeConnector().fetchPayments(new AbortController().signal);
  assert.equal(pays.length, 2);

  const topup = pays.find((p) => p.externalId === 'payment:123');
  assert.equal(topup.type, 'topup');
  assert.equal(topup.amount.toString(), '10'); // Math.abs(-10)
  assert.equal(topup.currency, 'USD');
  assert.equal(topup.date.getTime(), new Date('2026-06-01T10:00:00Z').getTime());

  const charge = pays.find((p) => p.externalId === 'invoice:456');
  assert.equal(charge.type, 'charge');
  assert.equal(charge.amount.toString(), '5.5');
  assert.equal(charge.serviceExternalId, undefined); // billing rows carry no instance id
});
