// Unit tests for the VDSina connector (PR #3 + review fixes), shaped after the official
// public_api.pdf response examples.
const test = require('node:test');
const assert = require('node:assert/strict');
const { VdsinaConnector } = require('../dist/connectors/vdsina/vdsina.connector.js');
const {
  mapVdsinaOperation,
  mapVdsinaServer,
} = require('../dist/connectors/vdsina/vdsina.mapper.js');

const ok = (data) => ({ data: { status: 'ok', status_msg: 'ok', data } });

const BALANCE = ok({ real: '1250.50', bonus: '300.00', partner: '0.00' });
const SERVERS = ok([
  { id: 12345, name: 'web-1', status: 'active' },
  { id: 12346, name: 'old-one', status: 'deleted' },
]);
const SERVER_DETAIL = ok({
  id: 12345,
  name: 'web-1',
  status: 'active',
  created: '2026-01-15 10:00:00',
  end: '2026-07-12 10:00:00',
  ip: [{ id: 1, ip: '185.1.2.3', type: 'v4' }],
  datacenter: { id: 1, name: 'Amsterdam', country: 'nl' },
  'server-plan': { id: 7, name: 'Стандарт' },
  'server-group': { id: 2, name: 'VDS' },
  data: {
    cpu: { value: 1, total: 1 },
    ram: { value: 1, total: 1 },
    disk: { value: 10, total: 10 },
  },
});
const PLANS = ok([
  { id: 7, name: 'Стандарт', cost: 20.0, period: 'day', has_params: true },
  { id: 8, name: 'Про', cost: 55.0, period: 'day', has_params: true },
]);
// type: 1 = top-up, -1 = charge; status: 1 = done, 0 = pending; purse: real/bonus/partner.
const OPERATIONS = ok([
  {
    id: 901,
    purse: 'real',
    type: 1,
    status: 1,
    summ: '500.00',
    created: '2026-07-01 12:00:00',
    payment: { type: 'card', name: 'Банковская карта' },
  },
  {
    id: 902,
    purse: 'real',
    type: -1,
    status: 1,
    summ: '-20.00',
    created: '2026-07-02 00:10:00',
    comment: 'Списание за сервер',
    service: { id: 12345 },
  },
  // pending top-up: must be skipped
  { id: 903, purse: 'real', type: 1, status: 0, summ: '100.00', paylink: 'https://pay' },
  // bonus credit: not real money, must be skipped
  { id: 904, purse: 'bonus', type: 1, status: 1, summ: '300.00', created: '2026-07-03 09:00:00' },
]);

function makeConnector(routes, creds = { token: 'TOKEN123' }) {
  const conn = new VdsinaConnector(creds);
  const calls = [];
  conn.http.get = async (url, _config) => {
    calls.push(url);
    for (const [prefix, res] of routes) if (url.startsWith(prefix)) return res;
    throw new Error(`unexpected url ${url}`);
  };
  return { conn, calls };
}

test('fetchAccount: real balance only, RUB for the default .ru branch', async () => {
  const { conn } = makeConnector([['/v1/account.balance', BALANCE]]);
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.balance.toString(), '1250.5'); // bonus/partner ignored
  assert.equal(acc.currency, 'RUB');
});

test('baseUrl picks the branch: .com → USD everywhere, other hosts refused', async () => {
  const com = { token: 'T', baseUrl: 'https://userapi.vdsina.com' };
  const { conn } = makeConnector(
    [
      ['/v1/account.balance', BALANCE],
      ['/v1/operation', OPERATIONS],
    ],
    com,
  );
  assert.equal(conn.http.defaults.baseURL, 'https://userapi.vdsina.com');
  const acc = await conn.fetchAccount(new AbortController().signal);
  assert.equal(acc.currency, 'USD');
  const [payment] = await conn.fetchPayments(new AbortController().signal);
  assert.equal(payment.currency, 'USD');
  // anything but the two official hosts would leak the token elsewhere
  assert.throws(
    () => new VdsinaConnector({ token: 'T', baseUrl: 'https://evil.example.com' }),
    /baseUrl must be/,
  );
});

test('fetchServices: deleted filtered, detail + plan price merged, daily period', async () => {
  const { conn } = makeConnector([
    ['/v1/server-plan/2', PLANS],
    ['/v1/server/12345', SERVER_DETAIL],
    ['/v1/server', SERVERS],
  ]);
  const svcs = await conn.fetchServices(new AbortController().signal);
  assert.equal(svcs.length, 1); // deleted dropped
  const s = svcs[0];
  assert.equal(s.externalId, '12345');
  assert.equal(s.name, 'web-1');
  assert.equal(s.type, 'vps');
  assert.equal(s.countryCode, 'NL');
  assert.equal(s.cost.toString(), '20'); // catalog price (not customized)
  assert.equal(s.period, 'daily'); // "day" → daily, normalization happens downstream
  assert.equal(s.currency, 'RUB');
  // Moscow-time "2026-07-12 10:00:00" → 07:00 UTC
  assert.equal(s.nextBilling.toISOString(), '2026-07-12T07:00:00.000Z');
});

test('fetchServices: customized constructor plan (value != total) → cost left empty', async () => {
  const customized = ok({
    ...SERVER_DETAIL.data.data,
    data: {
      cpu: { value: 1, total: 4 },
      ram: { value: 1, total: 8 },
      disk: { value: 10, total: 10 },
    },
  });
  const { conn } = makeConnector([
    ['/v1/server-plan/2', PLANS],
    ['/v1/server/12345', customized],
    ['/v1/server', SERVERS],
  ]);
  const [s] = await conn.fetchServices(new AbortController().signal);
  // base plan price would understate the real bill; leave it for the owner
  assert.equal(s.cost, undefined);
  assert.equal(s.period, undefined); // no false monthly/daily without a price basis
});

test('fetchServices: plan catalog unavailable → cost and period stay empty, sync survives', async () => {
  const { conn } = makeConnector([
    ['/v1/server-plan/2', Promise.reject(new Error('VDSina: boom'))],
    ['/v1/server/12345', SERVER_DETAIL],
    ['/v1/server', SERVERS],
  ]);
  const [s] = await conn.fetchServices(new AbortController().signal);
  assert.equal(s.cost, undefined);
  assert.equal(s.period, undefined); // regression: used to default to 'monthly'
});

test('fetchPayments: completed real-purse ops only; topup/charge mapped, service linked', async () => {
  const { conn } = makeConnector([['/v1/operation', OPERATIONS]]);
  const items = await conn.fetchPayments(new AbortController().signal);
  assert.deepEqual(
    items.map((i) => i.externalId),
    ['operation:901', 'operation:902'], // pending 903 and bonus 904 dropped
  );
  const [topup, charge] = items;
  assert.equal(topup.type, 'topup');
  assert.equal(topup.amount.toString(), '500');
  assert.equal(topup.currency, 'RUB');
  assert.equal(topup.description, 'Банковская карта');
  assert.equal(charge.type, 'charge');
  assert.equal(charge.amount.toString(), '20'); // abs of -20.00
  assert.equal(charge.serviceExternalId, '12345'); // matches Server.id → linkage works
});

test('mapVdsinaOperation: purse guard keeps rows without the field', () => {
  const p = mapVdsinaOperation(
    { id: 1, type: 1, status: 1, summ: '10', created: '2026-07-01' },
    'RUB',
  );
  assert.equal(p.externalId, 'operation:1');
});

test('mapVdsinaServer: no plan info → no cost, no period, name fallbacks', () => {
  const s = mapVdsinaServer({ id: 5, ip: [{ ip: '10.0.0.1' }] }, 'RUB');
  assert.equal(s.cost, undefined);
  assert.equal(s.period, undefined);
  assert.equal(s.name, '10.0.0.1'); // host/name absent → primary IP
});

test('mapVdsinaServer: single-object ip (live list shape) resolves for the name fallback', () => {
  const s = mapVdsinaServer({ id: 6, ip: { ip: '185.1.2.3', type: 'v4' } }, 'USD');
  assert.equal(s.name, '185.1.2.3');
});

test('errors: envelope status=error throws safe message; AxiosError never leaks the token', async () => {
  const conn = new VdsinaConnector({ token: 'SECRET_TOKEN' });
  // drive the real interceptor with a fake adapter instead of stubbing http.get
  conn.http.defaults.adapter = async (config) => ({
    data: { status: 'error', status_msg: 'Wrong token', data: null },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });
  await assert.rejects(
    () => conn.fetchAccount(new AbortController().signal),
    (e) => {
      assert.match(e.message, /VDSina: Wrong token/);
      assert.ok(!JSON.stringify(e).includes('SECRET_TOKEN'), 'token must not leak via error');
      return true;
    },
  );
});
