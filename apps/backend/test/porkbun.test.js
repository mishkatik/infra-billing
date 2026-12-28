// Unit tests for the Porkbun connector mapping, shaped after the official OpenAPI spec
// (https://porkbun.com/api/json/v3/spec).
const test = require('node:test');
const assert = require('node:assert/strict');
const { PorkbunConnector } = require('../dist/connectors/porkbun/porkbun.connector.js');

// Real shapes: every response carries `status`; balance is an integer in cents; pricing renewal
// is a dollar string; domain flag fields (securityLock/whoisPrivacy/autoRenew/notLocal) are 1/0.
const BALANCE = { status: 'SUCCESS', balance: 1234, display: '$12.34' };
const PRICING = {
  status: 'SUCCESS',
  pricing: {
    com: { registration: '9.73', renewal: '11.06', transfer: '9.73' },
    io: { registration: '32.50', renewal: '32.50', transfer: '32.50' },
  },
};
const LISTALL = {
  status: 'SUCCESS',
  count: 3,
  domains: [
    {
      domain: 'example.com',
      status: 'ACTIVE',
      tld: 'com',
      createDate: '2021-01-15 10:00:00',
      expireDate: '2027-01-15 10:00:00',
      securityLock: 1,
      whoisPrivacy: 1,
      autoRenew: 1,
      notLocal: 0,
    },
    {
      domain: 'mysite.io',
      status: 'ACTIVE',
      tld: 'io',
      createDate: '2022-03-01 08:00:00',
      expireDate: '2026-03-01 08:00:00',
      securityLock: 0,
      whoisPrivacy: 0,
      autoRenew: 0,
      notLocal: 0,
    },
    // A TLD missing from the pricing map → cost must stay unset (owner edits it).
    { domain: 'rare.xyz', status: 'ACTIVE', tld: 'xyz', expireDate: '2025-12-01 00:00:00' },
  ],
};

function makeConnector(overrides = {}) {
  const conn = new PorkbunConnector({ apiKey: 'pk1_x', secretApiKey: 'sk1_x' });
  const routes = {
    '/account/balance': BALANCE,
    '/pricing/get': PRICING,
    '/domain/listAll': LISTALL,
    ...overrides,
  };
  // balance/listAll are GET, pricing is POST — route both by the URL substring.
  const respond = async (url) => {
    const hit = Object.keys(routes).find((path) => url.includes(path));
    const value = hit ? routes[hit] : { status: 'SUCCESS' };
    if (value instanceof Error) throw value;
    return { data: value };
  };
  conn.http = { get: respond, post: respond };
  return conn;
}

test('fetchAccount: cents → USD balance', async () => {
  const acc = await makeConnector().fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '12.34'); // 1234 cents / 100
  assert.equal(acc.currency, 'USD');
});

test('fetchAccount: ERROR envelope throws a readable error', async () => {
  const conn = makeConnector({
    '/account/balance': { status: 'ERROR', message: 'Invalid API keys' },
  });
  await assert.rejects(() => conn.fetchAccount(new AbortController().signal), /Invalid API keys/);
});

test('fetchServices: maps domains with yearly USD renewal price from pricing', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 3);

  const com = svcs[0];
  assert.equal(com.externalId, 'example.com');
  assert.equal(com.name, 'example.com');
  assert.equal(com.type, 'domain');
  assert.equal(com.period, 'yearly');
  assert.equal(com.currency, 'USD');
  assert.equal(com.cost.toString(), '11.06'); // com renewal
  assert.equal(com.meta.tld, 'com');
  assert.equal(com.nextBilling instanceof Date, true);
  // "2027-01-15 10:00:00" parsed as UTC.
  assert.equal(com.nextBilling.toISOString(), '2027-01-15T10:00:00.000Z');

  assert.equal(svcs[1].cost.toString(), '32.5'); // io renewal (Decimal drops the trailing zero)
});

test('fetchServices: TLD missing from pricing → cost unset', async () => {
  const svcs = await makeConnector().fetchServices(new AbortController().signal);
  const xyz = svcs[2];
  assert.equal(xyz.externalId, 'rare.xyz');
  assert.equal(xyz.cost, undefined);
});

test('fetchServices: pricing failure is best-effort (domains still returned, cost unset)', async () => {
  const conn = makeConnector({ '/pricing/get': new Error('pricing down') });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 3);
  assert.equal(svcs[0].cost, undefined); // no pricing → no cost
});

test('fetchServices: listAll ERROR envelope throws', async () => {
  const conn = makeConnector({ '/domain/listAll': { status: 'ERROR', message: 'IP_NOT_ALLOWED' } });
  await assert.rejects(() => conn.fetchServices(new AbortController().signal), /IP_NOT_ALLOWED/);
});

test('fetchServices: expired domain moved off ACTIVE (AUCTION) is skipped, its TLD not priced', async () => {
  const conn = makeConnector({
    '/domain/listAll': {
      status: 'SUCCESS',
      domains: [
        ...LISTALL.domains,
        {
          domain: 'gone.house',
          status: 'AUCTION',
          tld: 'house',
          expireDate: '2026-10-01 10:00:00',
        },
      ],
    },
  });
  let pricedTlds;
  const get = conn.http.get;
  conn.http.post = async (url, body) => {
    pricedTlds = body.tlds;
    return get(url);
  };
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['example.com', 'mysite.io', 'rare.xyz'],
  );
  assert.equal(pricedTlds.includes('house'), false);
});

test('fetchServices: ACTIVE past expiry (grace) and non-ACTIVE before expiry are kept', async () => {
  const conn = makeConnector({
    '/domain/listAll': {
      status: 'SUCCESS',
      domains: [
        { domain: 'grace.com', status: 'ACTIVE', tld: 'com', expireDate: '2020-01-01 00:00:00' },
        { domain: 'moving.io', status: 'PENDING', tld: 'io', expireDate: '2099-01-01 00:00:00' },
      ],
    },
  });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['grace.com', 'moving.io'],
  );
  assert.equal(svcs[0].meta.status, 'ACTIVE');
  assert.equal(svcs[1].meta.status, 'PENDING');
});
