// Analytics with several accounts at one provider: balance coverage, top-ups, runway and the
// top-ups-vs-charges spend rule are worked out per account, while spend and monthly cost still
// roll up per provider and the provider's balances are summed per currency.
require('reflect-metadata');
const test = require('node:test');
const assert = require('node:assert/strict');
const Decimal = require('decimal.js').default ?? require('decimal.js');
const { AnalyticsService } = require('../dist/analytics/analytics.service.js');

const DAY = 86_400_000;
const P = {
  uuid: 'p',
  name: 'Acme',
  kind: 'billmgr',
  loginUrl: 'https://p.example',
  faviconLink: null,
  iconName: null,
  iconBg: null,
};
const Q = {
  uuid: 'q',
  name: 'Timeweb',
  kind: 'timeweb',
  loginUrl: null,
  faviconLink: null,
  iconName: null,
  iconBg: null,
};

const acc = (uuid, provider, label, balance) => ({
  uuid,
  providerUuid: provider.uuid,
  label,
  isPostpaid: false,
  balance: new Decimal(balance),
  balanceCurrency: 'RUB',
  provider,
});
// P has three accounts (the original unlabelled one plus two more), Q just one.
const accounts = [
  acc('a', P, null, '100'),
  acc('b', P, 'second', '1000'),
  acc('e', P, 'third', '30'),
  acc('c', Q, null, '50'),
];

const svc = (uuid, account, cost, nextBillingAt) => ({
  uuid,
  name: uuid,
  providerUuid: account.providerUuid,
  accountUuid: account.uuid,
  projectUuid: 'proj',
  type: 'vps',
  countryCode: 'XX',
  meta: {},
  cost: new Decimal(cost),
  currency: 'RUB',
  period: 'monthly',
  nextBillingAt,
  createdAt: new Date(Date.now() - 400 * DAY),
});
const inTwoDays = new Date(Date.now() + 2 * DAY);
const services = [
  svc('s1', accounts[0], '300', inTwoDays), // a: 100 doesn't cover 300
  svc('s2', accounts[1], '300', inTwoDays), // b: 1000 covers it
  svc('s3', accounts[3], '3042', null), // c: undated, ~100/day against a balance of 50
];

const pay = (account, type, amount) => ({
  providerUuid: account.providerUuid,
  accountUuid: account.uuid,
  type,
  amount: new Decimal(amount),
  currency: 'RUB',
  paymentDate: new Date(Date.now() - 10 * DAY),
});
const payments = [
  pay(accounts[0], 'topup', '500'),
  pay(accounts[0], 'charge', '100'), // detail of a's top-up, not extra spend
  pay(accounts[1], 'charge', '70'), // b has no top-ups: its charges are the spend
];

function build({ active = services, ledger = payments, snapshots = [] } = {}) {
  const currency = {
    getEffectiveSettings: async () => ({ baseCurrency: 'RUB', rateSource: 'manual' }),
    getRubRates: async () => new Map(),
    getHistoricalRates: async () => ({ ratesOn: () => new Map() }),
    convert: (amount) => amount,
  };
  return new AnalyticsService(
    { listAll: async () => [P, Q] },
    { listAll: async () => accounts },
    { listAll: async () => [] },
    { listActive: async () => active },
    { listAll: async () => ledger },
    { listSince: async () => snapshots },
    {},
    currency,
  );
}

test('coverage runs per account, not on the provider total', async () => {
  const summary = await build().summary();
  const s1 = summary.upcomingBillings.find((u) => u.serviceUuid === 's1');
  const s2 = summary.upcomingBillings.find((u) => u.serviceUuid === 's2');
  assert.equal(s1.accountUuid, 'a');
  assert.equal(s1.covered, false);
  assert.equal(s1.severity, 'critical');
  assert.equal(s1.accountBalance, '100.00');
  assert.equal(s1.accountBalanceCurrency, 'RUB');
  assert.equal(s2.accountUuid, 'b');
  assert.equal(s2.covered, true);
});

test('the account label is set only when the provider has several accounts', async () => {
  const summary = await build().summary();
  const s1 = summary.upcomingBillings.find((u) => u.serviceUuid === 's1');
  const s2 = summary.upcomingBillings.find((u) => u.serviceUuid === 's2');
  // The original account has no label; '' still tells it apart from a single-account provider.
  assert.equal(s1.accountLabel, '');
  assert.equal(s2.accountLabel, 'second');
  assert.equal(s2.providerName, 'Acme');
  assert.equal(s2.providerLoginUrl, 'https://p.example');
  const runway = summary.balanceRunway.find((r) => r.accountUuid === 'c');
  assert.equal(runway.accountLabel, null); // single-account provider
});

test('the top-up suggestion targets the short account only', async () => {
  const { balanceTopUps } = await build().summary();
  assert.equal(balanceTopUps.length, 1);
  assert.equal(balanceTopUps[0].accountUuid, 'a');
  assert.equal(balanceTopUps[0].providerUuid, 'p');
  assert.equal(balanceTopUps[0].amount, '200.00');
});

test('runway uses only the services of the account itself', async () => {
  const { balanceRunway } = await build().summary();
  // e has no services of its own; with a per-provider fallback it would inherit s1/s2's cost.
  assert.deepEqual(
    balanceRunway.map((r) => [r.accountUuid, r.basis, r.severity]),
    [['c', 'services', 'critical']],
  );
});

test('a dated renewal does not hide metered runway or inflate its snapshot burn', async () => {
  const account = accounts[0];
  const ago = (days) => new Date(inTwoDays.getTime() - (2 + days) * DAY);
  const daily = { ...svc('vm', account, '40', null), period: 'daily' };
  const renewal = { ...pay(account, 'charge', '300'), serviceUuid: 's1', paymentDate: ago(2.5) };
  const snapshots = [
    [3, '700'],
    [2, '300'],
    [0, '100'],
  ].map(([days, balance]) => ({
    accountUuid: account.uuid,
    capturedAt: ago(days),
    balance: new Decimal(balance),
    currency: 'RUB',
  }));
  const { balanceRunway, upcomingBillings } = await build({
    active: [...services, daily],
    ledger: [renewal],
    snapshots,
  }).summary();
  const row = balanceRunway.find((r) => r.accountUuid === account.uuid);
  assert.ok(row);
  assert.equal(row.basis, 'snapshots');
  assert.equal(row.burnPerDay, '100.00');
  assert.equal(row.hoursLeft, 24);
  assert.equal(row.severity, 'critical');
  assert.equal(upcomingBillings.find((b) => b.serviceUuid === 's1').covered, false);
});

test('without history, mixed runway counts only metered tariffs on that account', async () => {
  const account = accounts[0];
  const hourly = { ...svc('vm', account, '2', inTwoDays), period: 'hourly' };
  const { balanceRunway } = await build({ active: [...services, hourly] }).summary();
  const row = balanceRunway.find((r) => r.accountUuid === account.uuid);
  assert.ok(row);
  assert.equal(row.basis, 'services');
  assert.equal(row.burnPerDay, '48.00');
  assert.equal(row.hoursLeft, 50);
  assert.equal(
    balanceRunway.some((r) => r.accountUuid === 'b'),
    false,
  ); // dated only
});

test('charges count as spend only for accounts without top-ups', async () => {
  const summary = await build().summary();
  const p = summary.byProvider.find((b) => b.providerUuid === 'p');
  assert.equal(p.spent, '570.00');
  assert.equal(summary.totalSpent, '570.00');
});

test('byProvider sums account balances per currency', async () => {
  const summary = await build().summary();
  const p = summary.byProvider.find((b) => b.providerUuid === 'p');
  const q = summary.byProvider.find((b) => b.providerUuid === 'q');
  assert.deepEqual(p.balances, [{ amount: '1130.00', currency: 'RUB' }]);
  assert.equal(p.servicesCount, 2);
  assert.deepEqual(q.balances, [{ amount: '50.00', currency: 'RUB' }]);
});
