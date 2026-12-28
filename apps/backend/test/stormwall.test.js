// Unit tests for the StormWall connector, shaped after the live OpenAPI spec
// (https://api.stormwall.pro/v3/api/swagger.json). No billing data exists anywhere in the API.
const test = require('node:test');
const assert = require('node:assert/strict');
const { StormwallConnector } = require('../dist/connectors/stormwall/stormwall.connector.js');

// Two-page /v3/services list: page 1 returns fewer rows than requested (advance-by-actual-size
// must still work), page 2 exhausts `total`.
const SERVICES_PAGE1 = {
  status: 'ok',
  payload: {
    total: 3,
    limit: 100,
    offset: 0,
    results: [
      {
        serviceId: 1,
        type: 'service',
        clientName: 'acme',
        createdAt: '2025-01-01T00:00:00Z',
        partnerId: 1,
        customerId: 1,
        billingDay: '2025-01-01',
        productId: 10,
        productName: 'L3/L4 Protection',
        productGroupId: 1,
        productGroupName: 'Network',
        useStormwallDns: false,
        useSsl: false,
        disableFw: false,
        protectedIps: ['1.2.3.4'],
        ipSetName: null,
      },
      {
        serviceId: 2,
        type: 'domain',
        clientName: 'acme',
        createdAt: '2025-01-01T00:00:00Z',
        partnerId: 1,
        customerId: 1,
        billingDay: '2025-02-15',
        productId: 11,
        productName: 'WAF Basic',
        productGroupId: 2,
        productGroupName: 'WAF',
        useStormwallDns: true,
        useSsl: true,
        disableFw: false,
        protectedIps: [],
        ipSetName: null,
      },
    ],
  },
};
const SERVICES_PAGE2 = {
  status: 'ok',
  payload: {
    total: 3,
    limit: 100,
    offset: 2,
    results: [
      {
        serviceId: 3,
        type: 'domain',
        clientName: 'acme',
        createdAt: '2025-01-01T00:00:00Z',
        partnerId: 1,
        customerId: 1,
        billingDay: '2025-03-01',
        productId: 12,
        productName: 'WAF Pro',
        productGroupId: 2,
        productGroupName: 'WAF',
        useStormwallDns: true,
        useSsl: true,
        disableFw: true,
        protectedIps: [],
        ipSetName: 'ipset-1',
      },
    ],
  },
};

const DOMAINS_FOR_2 = {
  status: 'ok',
  payload: {
    total: 2,
    limit: 100,
    offset: 0,
    results: [
      {
        id: 1,
        domain: 'example.com',
        protection: {},
        product: { id: 11, name: 'WAF Basic', groupId: 2, groupName: 'WAF' },
        useStormwallDns: 1,
        withDecryptionSecurity: false,
        isEnterprise: false,
        enabled: true,
        serviceId: 2,
        protectedIps: [],
      },
      {
        id: 2,
        domain: 'example.org',
        protection: {},
        product: { id: 11, name: 'WAF Basic', groupId: 2, groupName: 'WAF' },
        useStormwallDns: 1,
        withDecryptionSecurity: false,
        isEnterprise: false,
        enabled: true,
        serviceId: 2,
        protectedIps: [],
      },
    ],
  },
};
// serviceId 3's domains lookup returns zero results -> must fall back to productName.
const DOMAINS_FOR_3 = { status: 'ok', payload: { total: 0, limit: 100, offset: 0, results: [] } };

// `detail` answers GET /v3/services/{id} by service id with an HTTP status (200 by default); like
// axios, a status the request's validateStatus rejects becomes an error.
function makeConnector(overrides = {}) {
  const conn = new StormwallConnector('key');
  let servicesCall = 0;
  const urls = [];
  conn.urls = urls;
  conn.http = {
    get: async (url, config) => {
      urls.push(url);
      if (url === '/v3/services') {
        servicesCall += 1;
        const pages = overrides.pages ?? [SERVICES_PAGE1, SERVICES_PAGE2];
        return { data: pages[Math.min(servicesCall, pages.length) - 1] };
      }
      const detail = url.match(/^\/v3\/services\/(\d+)$/);
      if (detail) {
        const status = overrides.detail?.[detail[1]] ?? 200;
        const accepts = config?.validateStatus ?? ((s) => s < 300);
        if (!accepts(status)) throw new Error(`StormWall API error (HTTP ${status})`);
        return { status, data: { status: status < 300 ? 'ok' : 'error', payload: {} } };
      }
      if (url === '/v3/domains') {
        const sid = config?.params?.serviceId;
        if (overrides.domainsThrow === sid) throw new Error('boom');
        return {
          data: overrides.domains?.[sid] ?? {
            status: 'ok',
            payload: { total: 0, limit: 100, offset: 0, results: [] },
          },
        };
      }
      throw new Error(`unexpected url ${url}`);
    },
  };
  return conn;
}

test('fetchAccount: no billing endpoint -> balance null, placeholder USD', async () => {
  const acc = await new StormwallConnector('key').fetchAccount(new AbortController().signal);
  assert.equal(acc.balance, null);
  assert.equal(acc.currency, 'USD');
});

test('fetchServices: paginates across pages, maps all types to "other", billingDay -> nextBilling, no cost/currency/period', async () => {
  const svcs = await makeConnector({
    domains: { 2: DOMAINS_FOR_2, 3: DOMAINS_FOR_3 },
  }).fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 3);
  const s1 = svcs.find((s) => s.externalId === '1');
  assert.equal(s1.type, 'other');
  assert.equal(s1.name, 'L3/L4 Protection');
  assert.equal(s1.cost, undefined);
  assert.equal(s1.currency, undefined);
  assert.equal(s1.period, undefined);
  assert.equal(s1.nextBilling.toISOString(), '2025-01-01T00:00:00.000Z');
});

test('fetchServices: type=domain enriches name via /v3/domains, joined with ", "', async () => {
  const svcs = await makeConnector({
    domains: { 2: DOMAINS_FOR_2, 3: DOMAINS_FOR_3 },
  }).fetchServices(new AbortController().signal);
  const s2 = svcs.find((s) => s.externalId === '2');
  assert.equal(s2.name, 'example.com, example.org');
});

test('fetchServices: type=domain falls back to productName on empty domains result', async () => {
  const svcs = await makeConnector({
    domains: { 2: DOMAINS_FOR_2, 3: DOMAINS_FOR_3 },
  }).fetchServices(new AbortController().signal);
  const s3 = svcs.find((s) => s.externalId === '3');
  assert.equal(s3.name, 'WAF Pro');
});

test('fetchServices: type=domain falls back to productName if the enrichment call throws', async () => {
  const svcs = await makeConnector({ domainsThrow: 2 }).fetchServices(new AbortController().signal);
  const s2 = svcs.find((s) => s.externalId === '2');
  assert.equal(s2.name, 'WAF Basic');
});

test('fetchPayments is not implemented (no payment/invoice endpoint in the API)', () => {
  assert.equal(typeof new StormwallConnector('key').fetchPayments, 'undefined');
});

// Live shape: an unpaid service stays in /v3/services (billing day in the past, one row per
// protected object) while /v3/services/{id} and /v3/domains answer 403.
const row = (serviceId, billingDay, createdAt) => ({
  ...SERVICES_PAGE1.payload.results[1],
  serviceId,
  billingDay,
  createdAt,
  productName: 'Website Protection - Personal',
});
const LIVE_PAGE = {
  status: 'ok',
  payload: {
    total: 4,
    limit: 100,
    offset: 0,
    results: [
      row(1001, '2026-12-01', '2026-04-01T03:00:00.000Z'),
      row(1001, '2026-12-01', '2026-04-04T03:00:00.000Z'),
      row(1002, '2026-11-10', '2026-09-10T11:00:00.000Z'),
      row(1002, '2026-11-10', '2026-10-06T20:00:00.000Z'),
    ],
  },
};

test('fetchServices: one service per serviceId, however many protected objects it lists', async () => {
  const conn = makeConnector({ pages: [LIVE_PAGE] });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(svcs.map((s) => s.externalId).sort(), ['1001', '1002']);
  // Each service is checked and enriched once, not once per row.
  assert.equal(conn.urls.filter((u) => u === '/v3/services/1001').length, 1);
  assert.equal(conn.urls.filter((u) => u === '/v3/domains').length, 2);
});

test('fetchServices: a suspended service (403 on its own endpoint) is left out', async () => {
  const conn = makeConnector({ pages: [LIVE_PAGE], detail: { 1002: 403 } });
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['1001'],
  );
  // No domain lookup for a service that is off anyway.
  assert.equal(conn.urls.filter((u) => u === '/v3/domains').length, 1);
});

test('fetchServices: a service gone between the list and its check (404) is left out too', async () => {
  const svcs = await makeConnector({ pages: [LIVE_PAGE], detail: { 1002: 404 } }).fetchServices(
    new AbortController().signal,
  );
  assert.deepEqual(
    svcs.map((s) => s.externalId),
    ['1001'],
  );
});

test('fetchServices: other errors on the status check fail the sync instead of switching off', async () => {
  await assert.rejects(
    makeConnector({ pages: [LIVE_PAGE], detail: { 1002: 500 } }).fetchServices(
      new AbortController().signal,
    ),
    /HTTP 500/,
  );
});
